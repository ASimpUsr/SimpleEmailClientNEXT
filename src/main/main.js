const { app, BrowserWindow, ipcMain, shell, clipboard, dialog } = require('electron');
const path = require('path');
const { initConfig, getConfig, setConfig, getBaseDataPath, ensureBaseDir } = require('./config');
const { initI18n, t, getAllStrings } = require('./i18n');
const { registerMailHandlers, detectBrokenAccounts, removeAccountById, markAccountBroken } = require('./mail/handlers');
const { closeAllClients } = require('./mail/imap');

const fs = require('fs');
const os = require('os');

let mainWindow = null;
let settingsWindow = null;
let previewWindow = null;

function getLogPath() {
  const base = getBaseDataPath();
  return path.join(base, 'logs', 'secx-error.log');
}

process.on('uncaughtException', (err) => {
  const msg = `[uncaughtException ${new Date().toISOString()}] ${err && err.stack ? err.stack : String(err)}\n`;
  try { fs.appendFileSync(getLogPath(), msg); } catch (e) { /* ignore */ }
  console.error('UncaughtException:', err);
});

process.on('unhandledRejection', (reason) => {
  const msg = `[unhandledRejection ${new Date().toISOString()}] ${reason && reason.stack ? reason.stack : String(reason)}\n`;
  try { fs.appendFileSync(getLogPath(), msg); } catch (e) { /* ignore */ }
  console.error('UnhandledRejection:', reason);
});


// 单实例锁
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', (event, commandLine) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

// 在 createMainWindow 之前补充
function getWindowBounds() {
  const cfg = getConfig();
  return cfg.windowBounds || { width: 1100, height: 720 };
}

let boundsSaveTimer = null;
function saveWindowBounds() {
  if (!mainWindow) return;
  // resize/move 高频触发，防抖 300ms 再落盘，避免拖动窗口时同步写盘造成卡顿
  if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
  boundsSaveTimer = setTimeout(() => {
    boundsSaveTimer = null;
    if (mainWindow) setConfig('windowBounds', mainWindow.getBounds());
  }, 300);
}

function flushWindowBounds() {
  if (boundsSaveTimer) {
    clearTimeout(boundsSaveTimer);
    boundsSaveTimer = null;
  }
  if (mainWindow) setConfig('windowBounds', mainWindow.getBounds());
}

// 检测凭据无法解密的账户，弹窗让用户选择“忽略”或“清空账户”，避免卡启动/静默失败
async function handleBrokenAccounts() {
  let broken;
  try {
    broken = await detectBrokenAccounts();
  } catch (e) {
    console.error('检测账户凭据失败:', e && e.message ? e.message : e);
    return;
  }
  if (!broken || broken.length === 0) return;
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const names = broken.map((b) => b.email).join('\n');
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: '登录凭据无法解密',
    message: '以下账户的登录凭据无法解密，可能因系统环境变化或应用升级导致：',
    detail: names + '\n\n请选择「清空账户」删除后重新登录，或「忽略」暂时跳过该账户。',
    buttons: ['忽略', '清空账户'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  });

  for (const b of broken) {
    if (response === 1) {
      removeAccountById(b.id);
    } else {
      markAccountBroken(b.id);
    }
  }

  // 通知渲染进程刷新账户列表
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('mail:accounts-changed');
  }
}

function createMainWindow() {
  const bounds = getWindowBounds();
  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: 800,
    minHeight: 560,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    },
    icon: path.join(__dirname, '../../assets/icon.png')
  });

  mainWindow.setMenuBarVisibility(false);
  // 开发模式通过 query 传入 dev 标志，渲染层据此加载带警告的开发版 Vue
  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'), {
    query: process.argv.includes('--dev') ? { dev: '1' } : {}
  });

  // 首屏渲染完成后再显示窗口，避免白屏，降低 LCP
  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });

  // 页面加载完成、渲染进程挂载并注册事件监听后，再检测损坏账户并弹窗
  mainWindow.webContents.once('did-finish-load', () => {
    setTimeout(() => handleBrokenAccounts(), 500);
  });

  // 邮件正文 iframe 因 sandbox 无 allow-same-origin 而跨源，渲染进程无法访问其 contentDocument，
  // 因此 iframe 内的右键由主进程捕获后转发给渲染进程显示菜单
  mainWindow.webContents.on('context-menu', (event, params) => {
    const frame = event.frame || params.frame;
    const mainFrame = mainWindow && mainWindow.webContents ? mainWindow.webContents.mainFrame : null;
    if (frame && mainFrame && frame !== mainFrame) {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('mail:iframe-contextmenu', { x: params.x, y: params.y });
      }
    }
  });

  // 记忆窗口状态
  mainWindow.on('resize', saveWindowBounds);
  mainWindow.on('move', saveWindowBounds);
  mainWindow.on('close', flushWindowBounds);

  if (process.argv.includes('--dev')) {
    mainWindow.webContents.openDevTools();
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function openSettingsWindow() {
  if (mainWindow) {
    mainWindow.webContents.send('settings:show');
  }
}

function openPreviewWindow(message) {
  if (!message) return;

  if (previewWindow && !previewWindow.isDestroyed()) {
    previewWindow.focus();
    previewWindow.webContents.send('mail:preview-data', message);
    return;
  }

  previewWindow = new BrowserWindow({
    width: 900,
    height: 700,
    minWidth: 700,
    minHeight: 520,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  previewWindow.setMenuBarVisibility(false);
  previewWindow.loadFile(path.join(__dirname, '../renderer/preview.html'));

  previewWindow.once('ready-to-show', () => {
    previewWindow.show();
  });

  previewWindow.webContents.on('did-finish-load', () => {
    if (!previewWindow.isDestroyed()) {
      previewWindow.webContents.send('mail:preview-data', message);
    }
  });

  previewWindow.on('closed', () => {
    previewWindow = null;
  });
}

// === IPC 注册 ===
// 返回脱敏后的配置：账户仅保留 id/email/type，避免密码、Token、服务器信息泄露给渲染进程
function getPublicConfig() {
  const config = getConfig();
  return {
    ...config,
    accounts: (config.accounts || []).map(a => ({
      id: a.id,
      email: a.email,
      type: a.type
    }))
  };
}

ipcMain.handle('config:get', () => getPublicConfig());
ipcMain.handle('config:set', (_, key, value) => {
  setConfig(key, value);
  
  // 通知所有窗口
  const windows = BrowserWindow.getAllWindows();
  if (key === 'general.language') {
    initI18n();
    windows.forEach(w => w.webContents.send('i18n:changed'));
  }
  if (key.startsWith('general.theme')) {
    windows.forEach(w => w.webContents.send('theme:changed'));
  }
  return true;
});
ipcMain.handle('i18n:t', (_, key) => t(key));
ipcMain.handle('i18n:getAll', () => getAllStrings());
ipcMain.handle('window:openSettings', () => openSettingsWindow());
ipcMain.handle('window:openPreview', (_, message) => openPreviewWindow(message));
ipcMain.handle('app:getVersion', () => app.getVersion());

// 外链协议白名单：仅允许 http/https/mailto，阻断 javascript:/file: 等危险协议
function isSafeExternalUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:';
  } catch (e) {
    return false;
  }
}

// 打开外部链接（仅放行 http/https/mailto，阻断 javascript: 等危险协议）
ipcMain.handle('open-external', async (_, url) => {
  try {
    if (!isSafeExternalUrl(url)) {
      return { error: 'Blocked URL' };
    }
    await shell.openExternal(url);
    return true;
  } catch (e) {
    return { error: e.message };
  }
});

// 剪贴板操作
ipcMain.handle('clipboard:readText', () => clipboard.readText());
ipcMain.handle('clipboard:writeText', (_, text) => clipboard.writeText(String(text || '')));

// 文件对话框
ipcMain.handle('dialog:selectFiles', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '所有文件', extensions: ['*'] }
    ]
  });
  if (result.canceled) return [];
  return result.filePaths;
});

ipcMain.handle('dialog:selectImage', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile'],
    filters: [
      { name: '图片文件', extensions: ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp'] }
    ]
  });
  if (result.canceled) return null;
  return result.filePaths[0];
});

ipcMain.handle('dialog:selectFolder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory']
  });
  if (result.canceled) return null;
  return result.filePaths[0];
});

ipcMain.handle('file:read', async (_, filePath) => {
  try {
    const buffer = fs.readFileSync(filePath);
    return buffer.toString('base64');
  } catch (e) {
    return null;
  }
});

ipcMain.handle('file:getInfo', async (_, filePath) => {
  try {
    const stats = fs.statSync(filePath);
    return {
      name: path.basename(filePath),
      path: filePath,
      size: stats.size,
      ext: path.extname(filePath).toLowerCase()
    };
  } catch (e) {
    return null;
  }
});

function sanitizeFilename(name) {
  return name.replace(/[<>:"/\\|?*]/g, '_');
}

// 将 base64 内容分块解码并流式写入文件，避免一次性 Buffer 造成大附件内存峰值与主进程阻塞
function writeBase64ToFile(base64, filePath, onProgress) {
  return new Promise((resolve, reject) => {
    const writeStream = fs.createWriteStream(filePath);
    writeStream.on('error', reject);
    writeStream.on('finish', resolve);

    const CHUNK_CHARS = 4 * 1024 * 1024; // 每块 4MB 字符，解码后约 3MB 字节
    const total = base64.length;
    let offset = 0;
    let writtenBytes = 0;

    function writeNext() {
      if (offset >= total) {
        writeStream.end();
        return;
      }
      const end = Math.min(offset + CHUNK_CHARS, total);
      let buf;
      try {
        buf = Buffer.from(base64.slice(offset, end), 'base64');
      } catch (e) {
        reject(e);
        return;
      }
      offset = end;
      writtenBytes += buf.length;
      if (onProgress) onProgress(writtenBytes);
      if (!writeStream.write(buf)) {
        writeStream.once('drain', writeNext);
      } else {
        setImmediate(writeNext);
      }
    }
    writeNext();
  });
}

ipcMain.handle('attachment:autoDownload', async (_, attachment) => {
  try {
    const accountId = sanitizeFilename(attachment.accountId || 'unknown');
    const destDir = path.join(getBaseDataPath(), 'attachment', accountId);
    if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
    const filePath = path.join(destDir, sanitizeFilename(attachment.filename));

    if (!fs.existsSync(filePath)) {
      const content = attachment.content || '';
      // base64 字符数 * 3 / 4 估算解码后的字节数，用于进度展示
      const totalBytes = Math.floor(content.length * 3 / 4);
      await writeBase64ToFile(content, filePath, (writtenBytes) => {
        const progress = totalBytes > 0 ? Math.min(100, Math.floor((writtenBytes / totalBytes) * 100)) : 100;
        mainWindow?.webContents.send('attachment:progress', {
          id: attachment.id,
          progress,
          total: totalBytes,
          loaded: writtenBytes
        });
      });
    }

    shell.openPath(filePath);
    return { success: true, path: filePath };
  } catch (e) {
    return { error: e.message };
  }
});

ipcMain.handle('attachment:checkCache', async (_, attachment) => {
  try {
    const accountId = sanitizeFilename(attachment.accountId || 'unknown');
    const destDir = path.join(getBaseDataPath(), 'attachment', accountId);
    const filePath = path.join(destDir, sanitizeFilename(attachment.filename));
    if (fs.existsSync(filePath)) {
      return { cached: true, path: filePath };
    }
    return { cached: false };
  } catch (e) {
    return { cached: false, error: e.message };
  }
});

ipcMain.handle('attachment:openFolder', async (_, attachment) => {
  try {
    const accountId = sanitizeFilename(attachment.accountId || 'unknown');
    const destDir = path.join(getBaseDataPath(), 'attachment', accountId);
    if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
    shell.openPath(destDir);
    return { success: true };
  } catch (e) {
    return { error: e.message };
  }
});

ipcMain.handle('attachment:saveAs', async (_, attachment) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    defaultPath: sanitizeFilename(attachment.filename),
    filters: [{ name: '所有文件', extensions: ['*'] }]
  });
  if (result.canceled) return { canceled: true };
  try {
    await writeBase64ToFile(attachment.content || '', result.filePath);
    return { success: true, path: result.filePath };
  } catch (e) {
    return { error: e.message };
  }
});

ipcMain.handle('attachment:download', async (_, attachment) => {
  try {
    const accountId = sanitizeFilename(attachment.accountId || 'unknown');
    const destDir = path.join(getBaseDataPath(), 'attachment', accountId);
    if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
    const filePath = path.join(destDir, sanitizeFilename(attachment.filename));

    if (!fs.existsSync(filePath)) {
      await writeBase64ToFile(attachment.content || '', filePath);
    }
    return { success: true, path: filePath };
  } catch (e) {
    return { error: e.message };
  }
});

app.whenReady().then(() => {
  initConfig();
  initI18n();
  registerMailHandlers();

  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

let isQuitting = false;
app.on('before-quit', (event) => {
  if (isQuitting) return;
  event.preventDefault();
  isQuitting = true;
  // 等待所有 IMAP 连接正常关闭后再真正退出，避免连接悬挂
  Promise.resolve(closeAllClients())
    .catch(() => {})
    .finally(() => {
      app.quit();
    });
});

// 外链用系统浏览器打开
app.on('web-contents-created', (_, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });
});
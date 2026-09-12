const { app, BrowserWindow, ipcMain, protocol, shell, clipboard, dialog } = require('electron');
const path = require('path');
const { initConfig, getConfig, setConfig, getBaseDataPath, ensureBaseDir } = require('./config');
const { initI18n, t, getAllStrings } = require('./i18n');
const { encrypt, decrypt } = require('./security');
const { registerMailHandlers } = require('./mail/handlers');

const fs = require('fs');
const os = require('os');

let mainWindow = null;
let mailtoWindow = null;
let settingsWindow = null;
let previewWindow = null;
let refreshTimer = null;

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

function startAutoRefresh() {
  stopAutoRefresh();
  const cfg = getConfig();
  if (!cfg.general.autoRefresh || !cfg.accounts.length) return;

  const interval = Math.max(60, cfg.general.refreshInterval) * 1000;
  refreshTimer = setInterval(() => {
    if (mainWindow) {
      mainWindow.webContents.send('mail:auto-refresh');
    }
  }, interval);
}

function stopAutoRefresh() {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
}


// 单实例锁，处理 mailto 协议
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', (event, commandLine) => {
    const mailtoArg = commandLine.find(arg => arg.startsWith('mailto:'));
    if (mailtoArg) openMailtoWindow(mailtoArg);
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

function saveWindowBounds() {
  if (!mainWindow) return;
  const bounds = mainWindow.getBounds();
  setConfig('windowBounds', bounds);
}

function createMainWindow() {
  const bounds = getWindowBounds();
  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: 800,
    minHeight: 560,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    },
    icon: path.join(__dirname, '../../assets/icon.png')
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  // 记忆窗口状态
  mainWindow.on('resize', saveWindowBounds);
  mainWindow.on('move', saveWindowBounds);
  mainWindow.on('close', saveWindowBounds);

  if (process.argv.includes('--dev')) {
    mainWindow.webContents.openDevTools();
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
    stopAutoRefresh();
  });
}

function openMailtoWindow(mailtoUrl) {
  if (!getConfig().general.mailtoEnabled) return;

  if (mailtoWindow) {
    mailtoWindow.focus();
    mailtoWindow.webContents.send('mailto-data', mailtoUrl);
    return;
  }

  mailtoWindow = new BrowserWindow({
    width: 560,
    height: 480,
    resizable: true,
    parent: mainWindow,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mailtoWindow.setMenuBarVisibility(false);
  mailtoWindow.loadFile(path.join(__dirname, '../renderer/mailto.html'));
  mailtoWindow.webContents.on('did-finish-load', () => {
    mailtoWindow.webContents.send('mailto-data', mailtoUrl);
  });

  mailtoWindow.on('closed', () => { mailtoWindow = null; });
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
      nodeIntegration: getConfig().security.allowMailJavaScript,
      sandbox: !getConfig().security.allowMailJavaScript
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
ipcMain.handle('config:get', () => getConfig());
ipcMain.handle('config:set', (_, key, value) => {
  setConfig(key, value);
  
  // 配置变更时重启定时器
  if (key.startsWith('general.autoRefresh') || key.startsWith('general.refreshInterval')) {
    startAutoRefresh();
  }
  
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
ipcMain.handle('security:encrypt', (_, data) => encrypt(data));
ipcMain.handle('security:decrypt', (_, data) => decrypt(data));
ipcMain.handle('window:openSettings', () => openSettingsWindow());
ipcMain.handle('window:openPreview', (_, message) => openPreviewWindow(message));
ipcMain.handle('app:getVersion', () => app.getVersion());
// 打开外部链接
ipcMain.handle('open-external', async (_, url) => {
  try {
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

ipcMain.handle('attachment:autoDownload', async (_, attachment) => {
  try {
    const sender = sanitizeFilename(attachment.sender || 'unknown');
    const destDir = path.join(getBaseDataPath(), 'attachment', sender);
    if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
    const filePath = path.join(destDir, sanitizeFilename(attachment.filename));

    if (!fs.existsSync(filePath)) {
      const contentBuffer = Buffer.from(attachment.content, 'base64');
      const totalSize = contentBuffer.length;

      if (totalSize > 0) {
        const chunkSize = 1024 * 1024;

        await new Promise((resolve, reject) => {
          let written = 0;
          const writeStream = fs.createWriteStream(filePath);
          writeStream.on('error', reject);
          writeStream.on('finish', resolve);

          function writeChunk() {
            let ok = true;
            while (ok && written < totalSize) {
              const end = Math.min(written + chunkSize, totalSize);
              const chunk = contentBuffer.slice(written, end);
              written = end;
              const progress = Math.floor((written / totalSize) * 100);
              mainWindow?.webContents.send('attachment:progress', {
                id: attachment.id,
                progress,
                total: totalSize,
                loaded: written
              });
              if (written < totalSize) {
                ok = writeStream.write(chunk);
              } else {
                writeStream.end(chunk);
                return;
              }
            }
            if (!ok) {
              writeStream.once('drain', writeChunk);
            }
          }
          writeChunk();
        });
      } else {
        fs.writeFileSync(filePath, contentBuffer);
      }
    }

    shell.openPath(filePath);
    return { success: true, path: filePath };
  } catch (e) {
    return { error: e.message };
  }
});

ipcMain.handle('attachment:checkCache', async (_, attachment) => {
  try {
    const sender = sanitizeFilename(attachment.sender || 'unknown');
    const destDir = path.join(getBaseDataPath(), 'attachment', sender);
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
    const sender = sanitizeFilename(attachment.sender || 'unknown');
    const destDir = path.join(getBaseDataPath(), 'attachment', sender);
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
    const buffer = Buffer.from(attachment.content, 'base64');
    fs.writeFileSync(result.filePath, buffer);
    return { success: true, path: result.filePath };
  } catch (e) {
    return { error: e.message };
  }
});

ipcMain.handle('attachment:download', async (_, attachment) => {
  try {
    const sender = sanitizeFilename(attachment.sender || 'unknown');
    const destDir = path.join(getBaseDataPath(), 'attachment', sender);
    if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
    const filePath = path.join(destDir, sanitizeFilename(attachment.filename));

    if (!fs.existsSync(filePath)) {
      const buffer = Buffer.from(attachment.content, 'base64');
      fs.writeFileSync(filePath, buffer);
    }
    return { success: true, path: filePath };
  } catch (e) {
    return { error: e.message };
  }
});

// 注册 mailto 协议
ipcMain.handle('mailto:register', () => {
  if (process.platform === 'win32') {
    app.setAsDefaultProtocolClient('mailto');
  }
  return true;
});
ipcMain.handle('mailto:unregister', () => {
  if (process.platform === 'win32') {
    app.removeAsDefaultProtocolClient('mailto');
  }
  return true;
});
ipcMain.handle('mailto:isRegistered', () => {
  return app.isDefaultProtocolClient('mailto');
});

app.whenReady().then(() => {
  initConfig();
  initI18n();
  registerMailHandlers();

  // 处理启动时的 mailto 参数
  const mailtoArg = process.argv.find(arg => arg.startsWith('mailto:'));
  if (mailtoArg && getConfig().general.mailtoEnabled) {
    openMailtoWindow(mailtoArg);
  }

  createMainWindow();
  
  // 在主窗口创建后启动自动刷新
  startAutoRefresh();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// 外链用系统浏览器打开
app.on('web-contents-created', (_, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
});
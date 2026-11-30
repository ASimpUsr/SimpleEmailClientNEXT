const { ipcMain } = require('electron');
const { getConfig, setConfig } = require('../config');
const { encrypt, decrypt } = require('../security');
const imap = require('./imap');
const smtp = require('./smtp');
const graph = require('./graph');
const cache = require('./cache');

function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}

function getAccountById(id) {
  const config = getConfig();
  return config.accounts.find(a => a.id === id);
}

async function decryptAccount(account) {
  if (!account) return account;
  if (account.type === 'graph') {
    const acc = { ...account };
    if (getConfig().security.encryptCredentials) {
      const at = await decrypt(account.accessToken);
      const rt = await decrypt(account.refreshToken);
      acc.accessToken = at;
      acc.refreshToken = rt;
      // 原本非空的加密凭据解密后为空，说明凭据已损坏（无法解密）
      if (account.accessToken && !at) acc.decryptFailed = true;
      if (account.refreshToken && !rt) acc.decryptFailed = true;
    }
    return acc;
  }
  return account;
}

// 检测所有 Graph 账户中凭据无法解密的账户，供启动时弹窗提示
async function detectBrokenAccounts() {
  const config = getConfig();
  if (!config.security.encryptCredentials) return [];
  const broken = [];
  for (const a of config.accounts) {
    if (a.type !== 'graph') continue;
    // 已被用户“忽略”过的账户不再重复提醒
    if (a.broken) continue;
    const at = await decrypt(a.accessToken);
    const rt = await decrypt(a.refreshToken);
    if ((a.accessToken && !at) || (a.refreshToken && !rt)) {
      broken.push({ id: a.id, email: a.email });
    }
  }
  return broken;
}

// 删除账户并清理其缓存
function removeAccountById(id) {
  const config = getConfig();
  const idx = config.accounts.findIndex(a => a.id === id);
  if (idx === -1) return false;
  config.accounts.splice(idx, 1);
  setConfig('accounts', config.accounts);
  try {
    cache.clearAccount(id);
  } catch (err) {
    console.warn('清理账户缓存失败:', err && err.message ? err.message : err);
  }
  return true;
}

// 标记账户凭据损坏（忽略），前端将跳过该账户
function markAccountBroken(id) {
  const config = getConfig();
  const idx = config.accounts.findIndex(a => a.id === id);
  if (idx === -1) return false;
  config.accounts[idx] = { ...config.accounts[idx], broken: true };
  setConfig('accounts', config.accounts);
  return true;
}

async function saveOAuthAccount(result) {
  const config = getConfig();
  const account = { ...result.account, id: generateId() };

  if (config.security.encryptCredentials && account.accessToken) {
    account.accessToken = await encrypt(account.accessToken);
    account.refreshToken = await encrypt(account.refreshToken);
  }

  config.accounts.push(account);
  setConfig('accounts', config.accounts);
  return { success: true, accountId: account.id };
}

function registerMailHandlers() {
  // 账户管理
  ipcMain.handle('mail:listAccounts', () => {
    const config = getConfig();
    return config.accounts.map(a => ({
      id: a.id,
      email: a.email,
      type: a.type,
      broken: !!a.broken
    }));
  });

  ipcMain.handle('mail:addAccount', async (_, accountData) => {
    const config = getConfig();
    const account = { ...accountData, id: generateId() };
    
    // 加密密码
    if (config.security.encryptCredentials && account.password) {
      account.password = await encrypt(account.password);
    }
    
    config.accounts.push(account);
    setConfig('accounts', config.accounts);
    return account.id;
  });

  ipcMain.handle('mail:removeAccount', (_, id) => {
    removeAccountById(id);
    return true;
  });

  // Microsoft 登录
  ipcMain.handle('mail:microsoft:login', async () => {
    const result = await graph.startMicrosoftLogin();
    if (result.success) return await saveOAuthAccount(result);
    return result;
  });

  // 文件夹列表
  ipcMain.handle('mail:listFolders', async (_, accountId) => {
    const account = getAccountById(accountId);
    if (!account) throw new Error('账户不存在');
    
    if (account.type === 'graph') {
      return await graph.listFolders(await decryptAccount(account));
    } else {
      return await imap.listFolders(account);
    }
  });

  // 邮件列表
  ipcMain.handle('mail:listMessages', async (_, accountId, folder, page = 1, pageSize = 30) => {
    const account = getAccountById(accountId);
    if (!account) throw new Error('账户不存在');
    
    let messages;
    if (account.type === 'graph') {
      messages = await graph.listMessages(await decryptAccount(account), folder, page, pageSize);
    } else {
      messages = await imap.listMessages(account, folder, page, pageSize);
    }
    
    // 拉取成功后自动写入缓存，供离线查看
    try {
      cache.saveMessages(accountId, folder, messages);
    } catch (err) {
      console.warn('邮件缓存写入失败:', err && err.message ? err.message : err);
    }
    
    return messages;
  });

  // 读取缓存的邮件元数据（离线时使用）
  ipcMain.handle('mail:getCachedMessages', (_, accountId, folder, limit = 50, offset = 0) => {
    try {
      return cache.getCachedMessages(accountId, folder, limit, offset);
    } catch (err) {
      console.warn('邮件缓存读取失败:', err && err.message ? err.message : err);
      return [];
    }
  });

  // 缓存统计信息
  ipcMain.handle('mail:getCacheStats', () => {
    try {
      return cache.getCacheStats();
    } catch (err) {
      console.warn('缓存统计失败:', err && err.message ? err.message : err);
      return { count: 0, size: 0 };
    }
  });

  // 重置缓存
  ipcMain.handle('mail:clearCache', () => {
    try {
      cache.clearCache();
      return { success: true };
    } catch (err) {
      console.warn('缓存重置失败:', err && err.message ? err.message : err);
      return { success: false };
    }
  });

  // 邮件详情
  ipcMain.handle('mail:getMessage', async (_, accountId, uid, folder) => {
    const account = getAccountById(accountId);
    if (!account) throw new Error('账户不存在');
    
    if (account.type === 'graph') {
      return await graph.getMessage(await decryptAccount(account), uid, folder);
    } else {
      return await imap.getMessage(account, uid, folder || 'INBOX');
    }
  });

  // 发送邮件
  ipcMain.handle('mail:sendMail', async (_, accountId, mail) => {
    const account = getAccountById(accountId);
    if (!account) throw new Error('账户不存在');
    
    if (account.type === 'graph') {
      return await graph.sendMail(await decryptAccount(account), mail);
    } else {
      return await smtp.sendMail(account, mail);
    }
  });

  // 删除邮件
  ipcMain.handle('mail:deleteMessage', async (_, accountId, uid, folder) => {
    const account = getAccountById(accountId);
    if (!account) throw new Error('账户不存在');
    
    let result;
    if (account.type === 'graph') {
      result = await graph.deleteMessage(await decryptAccount(account), uid);
    } else {
      result = await imap.deleteMessage(account, uid, folder || 'INBOX');
    }
    // 删除成功后同步清理缓存，避免离线时仍显示已删除邮件
    try {
      cache.removeMessage(accountId, uid);
    } catch (err) {
      console.warn('清理邮件缓存失败:', err && err.message ? err.message : err);
    }
    return result;
  });

  // 移动邮件
  ipcMain.handle('mail:moveMessage', async (_, accountId, uid, folder, destination) => {
    const account = getAccountById(accountId);
    if (!account) throw new Error('账户不存在');
    
    let result;
    if (account.type === 'imap') {
      result = await imap.moveMessage(account, uid, folder || 'INBOX', destination);
    } else if (account.type === 'graph') {
      result = await graph.moveMessage(await decryptAccount(account), uid, destination);
    } else {
      throw new Error('当前账户类型不支持移动邮件');
    }
    // 移动成功后清理原文件夹缓存，避免离线时仍在旧文件夹显示
    try {
      cache.removeMessage(accountId, uid);
    } catch (err) {
      console.warn('清理邮件缓存失败:', err && err.message ? err.message : err);
    }
    return result;
  });

  // 获取单个附件内容（Graph 按需下载）
  ipcMain.handle('mail:getAttachmentContent', async (_, accountId, messageId, attachmentId) => {
    const account = getAccountById(accountId);
    if (!account) throw new Error('账户不存在');
    if (account.type === 'graph') {
      return await graph.getAttachmentContent(await decryptAccount(account), messageId, attachmentId);
    }
    return null;
  });

  // 搜索邮件
  ipcMain.handle('mail:searchMessages', async (_, accountId, folder, query, page = 1, pageSize = 30) => {
    const account = getAccountById(accountId);
    if (!account) throw new Error('账户不存在');
    
    if (account.type === 'graph') {
      return await graph.searchMessages(await decryptAccount(account), folder, query, page, pageSize);
    } else {
      return await imap.searchMessages(account, folder, query, page, pageSize);
    }
  });

  // 更新账户
  ipcMain.handle('mail:updateAccount', async (_, id, updates) => {
    const config = getConfig();
    const index = config.accounts.findIndex(a => a.id === id);
    if (index === -1) throw new Error('账户不存在');

    if (updates.password && config.security.encryptCredentials) {
      updates.password = await encrypt(updates.password);
    }

    config.accounts[index] = { ...config.accounts[index], ...updates };
    setConfig('accounts', config.accounts);
    return true;
  });
}

module.exports = { registerMailHandlers, detectBrokenAccounts, removeAccountById, markAccountBroken };
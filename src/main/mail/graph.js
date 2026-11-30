const { Client } = require('@microsoft/microsoft-graph-client');
const { shell, BrowserWindow } = require('electron');
const { getConfig, setConfig } = require('../config');
const { encrypt } = require('../security');

const CLIENT_ID = '7fb58687-b9e5-49e4-835b-30205891e533';
const REDIRECT_URI = 'https://login.microsoftonline.com/common/oauth2/nativeclient';
const SCOPES = ['Mail.Read', 'Mail.Send', 'Mail.ReadWrite', 'offline_access'];

// 用户取消登录时的错误标记（前端据此静默处理，不弹错误提示）
const USER_CANCELLED = '__USER_CANCELLED__';
// 账户凭据解密失败标记（前端据此静默处理，不误报登录失效）
const ACCOUNT_BROKEN = '__ACCOUNT_BROKEN__';

async function startMicrosoftLogin() {
  const config = getConfig();
  
  const authUrl = `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?` +
    `client_id=${CLIENT_ID}` +
    `&response_type=code` +
    `&redirect_uri=${encodeURIComponent(REDIRECT_URI)}` +
    `&scope=${encodeURIComponent(SCOPES.join(' '))}` +
    `&response_mode=query` +
    `&prompt=select_account`;

  return new Promise((resolve, reject) => {
    const authWindow = new BrowserWindow({
      width: 480,
      height: 640,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        partition: 'microsoft-auth'
      }
    });

    authWindow.setMenuBarVisibility(false);

    const ses = authWindow.webContents.session;
    if (!config.security.microsoftLoginSSL) {
      ses.setCertificateVerifyProc((_, callback) => callback(0));
    }

    // 清除上次登录遗留的会话，强制重新选择账户，支持多账户登录
    ses.clearStorageData({ storages: ['cookies', 'localstorage'] })
      .then(() => authWindow.loadURL(authUrl))
      .catch(() => authWindow.loadURL(authUrl));

    let completed = false;

    // 用 will-navigate 捕获重定向，比 will-redirect 更可靠
    authWindow.webContents.on('will-navigate', (_, url) => {
      if (url.startsWith(REDIRECT_URI)) {
        completed = true;
        const code = new URL(url).searchParams.get('code');
        authWindow.close();
        if (code) {
          exchangeToken(code).then(resolve).catch(reject);
        } else {
          reject(new Error('授权失败：未获取到授权码'));
        }
      }
    });

    // 兜底：地址栏变化也检测
    authWindow.webContents.on('did-navigate', (_, url) => {
      if (url.startsWith(REDIRECT_URI) && !completed) {
        completed = true;
        const code = new URL(url).searchParams.get('code');
        authWindow.close();
        if (code) {
          exchangeToken(code).then(resolve).catch(reject);
        } else {
          reject(new Error('授权失败'));
        }
      }
    });

    authWindow.on('closed', () => {
      if (!completed) {
        reject(new Error(USER_CANCELLED));
      }
    });
  });
}

async function exchangeToken(code) {
  const response = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      scope: SCOPES.join(' '),
      code: code,
      redirect_uri: REDIRECT_URI,
      grant_type: 'authorization_code'
    })
  });

  const data = await response.json();
  if (data.error) throw new Error(data.error_description);

  // 获取用户信息
  const client = Client.init({
    authProvider: (done) => done(null, data.access_token)
  });

  const user = await client.api('/me').get();
  
  return {
    success: true,
    account: {
      type: 'graph',
      email: user.mail || user.userPrincipalName,
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: Date.now() + data.expires_in * 1000
    }
  };
}

// 记录正在刷新中的 token 请求，避免并发触发多次 refresh_token（Microsoft refresh token 是轮换的，并发刷新会导致失败）
const refreshing = new Map();

async function ensureToken(account) {
  // 凭据解密失败时不要误报为“登录状态已失效”，由主进程弹窗引导用户处理
  if (account.decryptFailed) {
    throw new Error(ACCOUNT_BROKEN);
  }

  const hasValidToken = account.accessToken && account.expiresAt && Date.now() < account.expiresAt - 60000;
  if (hasValidToken) return account.accessToken;

  if (!account.refreshToken) {
    throw new Error('登录状态已失效，请重新登录该账户');
  }

  const key = account.id || account.email;
  const pending = refreshing.get(key);
  if (pending) return pending;

  const p = (async () => {
    // 刷新 token
    const response = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        scope: SCOPES.join(' '),
        refresh_token: account.refreshToken,
        grant_type: 'refresh_token'
      })
    });

    const data = await response.json();
    if (data.error) throw new Error('登录状态已失效，请重新登录该账户');

    account.accessToken = data.access_token;
    account.refreshToken = data.refresh_token || account.refreshToken;
    account.expiresAt = Date.now() + data.expires_in * 1000;

    const config = getConfig();
    const idx = config.accounts.findIndex(a => a.id === account.id || a.email === account.email);
    if (idx !== -1) {
      const stored = {
        ...config.accounts[idx],
        accessToken: account.accessToken,
        refreshToken: account.refreshToken,
        expiresAt: account.expiresAt
      };
      if (config.security.encryptCredentials) {
        stored.accessToken = await encrypt(account.accessToken);
        stored.refreshToken = await encrypt(account.refreshToken);
      }
      config.accounts[idx] = stored;
      setConfig('accounts', config.accounts);
    }

    return data.access_token;
  })();

  refreshing.set(key, p);
  try {
    return await p;
  } finally {
    if (refreshing.get(key) === p) refreshing.delete(key);
  }
}

function createClient(account) {
  return Client.init({
    authProvider: async (done) => {
      try {
        const token = await ensureToken(account);
        done(null, token);
      } catch (e) {
        done(e, null);
      }
    }
  });
}

async function listFolders(account) {
  const client = createClient(account);
  const result = await client.api('/me/mailFolders').get();
  return result.value.map(f => ({
    name: f.displayName,
    path: f.id
  }));
}

function mapGraphMessage(m) {
  const received = new Date(m.receivedDateTime).getTime();
  return {
    uid: m.id,
    subject: m.subject,
    from: m.from?.emailAddress?.address || '',
    date: new Date(m.receivedDateTime).toLocaleString(),
    received: Number.isFinite(received) ? received : 0
  };
}

function buildMessageQuery(client, folderId, options = {}) {
  const offset = Math.max(0, (options.page ? (options.page - 1) * options.pageSize : 0));
  let query = client.api(`/me/mailFolders/${folderId}/messages`);

  if (options.search) {
    query = query.search(options.search);
  }
  query = query.orderby('receivedDateTime desc').top(options.pageSize || 30);

  if (offset > 0) {
    query.skip(offset);
  }
  return query;
}

async function listMessages(account, folderId, page = 1, pageSize = 30) {
  const client = createClient(account);
  const result = await buildMessageQuery(client, folderId, { page, pageSize }).get();
  return result.value.map(mapGraphMessage);
}

async function searchMessages(account, folderId, searchQuery, page = 1, pageSize = 30) {
  const client = createClient(account);
  const result = await buildMessageQuery(client, folderId, { page, pageSize, search: searchQuery }).get();
  return result.value.map(mapGraphMessage);
}

async function getMessage(account, messageId, folderId) {
  const client = createClient(account);
  const rawId = messageId || '';
  
  // 如果没有 messageId，获取最近的邮件
  if (!rawId) {
    const result = await client
      .api('/me/messages')
      .select('id,subject,from,receivedDateTime,body')
      .orderby('receivedDateTime desc')
      .top(1)
      .get();
    
    if (result.value && result.value.length > 0) {
      const first = result.value[0];
      let attachments = [];
      try {
        const attResult = await client.api('/me/messages/' + first.id + '/attachments').select('id,name,size,contentType').get();
        attachments = (attResult.value || []).map(att => ({
          id: att.id,
          filename: att.name,
          contentType: att.contentType,
          size: att.size
        }));
      } catch (err) {}
      
      return {
        uid: first.id,
        subject: first.subject,
        from: first.from?.emailAddress?.address || '',
        date: new Date(first.receivedDateTime).toLocaleString(),
        html: first.body?.contentType === 'html' ? first.body.content : '',
        text: first.body?.contentType === 'text' ? first.body.content : '',
        attachments
      };
    }
    throw new Error('无法获取邮件详情');
  }
  
  const candidates = [];
  if (rawId) {
    candidates.push(rawId);
    const trimmed = rawId.replace(/^['"]|['"]$/g, '').trim();
    if (trimmed && trimmed !== rawId) candidates.push(trimmed);
    const encoded = encodeURIComponent(trimmed);
    if (encoded && encoded !== rawId) candidates.push(encoded);
  }

  const tryFetch = async (path) => {
    const m = await client.api(path).get();
    let attachments = [];
    try {
      const attResult = await client.api(path + '/attachments').select('id,name,size,contentType').get();
      attachments = (attResult.value || []).map(att => ({
        id: att.id,
        filename: att.name,
        contentType: att.contentType,
        size: att.size
      }));
    } catch (err) {
      console.warn('Failed to fetch attachments:', err && err.message || err);
    }
    return {
      uid: m.id,
      subject: m.subject,
      from: m.from?.emailAddress?.address || '',
      date: new Date(m.receivedDateTime).toLocaleString(),
      html: m.body?.contentType === 'html' ? m.body.content : '',
      text: m.body?.contentType === 'text' ? m.body.content : '',
      attachments
    };
  };

  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      return await tryFetch(`/me/messages/${candidate}`);
    } catch (err) {
      if (!/malformed|invalid|not found|notfound/i.test(err?.message || '')) throw err;
    }

    if (folderId) {
      try {
        return await tryFetch(`/me/mailFolders/${folderId}/messages/${candidate}`);
      } catch (err) {
        if (!/malformed|invalid|not found|notfound/i.test(err?.message || '')) throw err;
      }
    }
  }

  // 兜底：查找匹配 ID 的邮件
  try {
    const result = await client
      .api('/me/messages')
      .select('id,subject,from,receivedDateTime,body')
      .top(5)
      .get();
    const first = result.value?.find(item => item.id === rawId || item.id === encodeURIComponent(rawId));
    if (first) {
      let attachments = [];
      try {
        const attResult = await client.api('/me/messages/' + first.id + '/attachments').select('id,name,size,contentType').get();
        attachments = (attResult.value || []).map(att => ({
          id: att.id,
          filename: att.name,
          contentType: att.contentType,
          size: att.size
        }));
      } catch (err) {}
      return {
        uid: first.id,
        subject: first.subject,
        from: first.from?.emailAddress?.address || '',
        date: new Date(first.receivedDateTime).toLocaleString(),
        html: first.body?.contentType === 'html' ? first.body.content : '',
        text: first.body?.contentType === 'text' ? first.body.content : '',
        attachments: attachments.map(att => ({
          filename: att.name,
          content: att.contentBytes,
          contentType: att.contentType,
          size: att.size
        }))
      };
    }
  } catch (err) {
    console.warn('Graph fallback lookup failed', err);
  }

  throw new Error('无法获取邮件详情');
}

async function sendMail(account, mail) {
  const client = createClient(account);
  const message = {
    message: {
      subject: mail.subject,
      body: {
        contentType: 'HTML',
        content: mail.body
      },
      toRecipients: [
        { emailAddress: { address: mail.to } }
      ]
    },
    saveToSentItems: true
  };

  // 添加附件
  if (mail.attachments && mail.attachments.length > 0) {
    message.message.attachments = mail.attachments.map(att => {
      const item = {
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: att.filename,
        contentBytes: att.content,
        contentType: att.contentType || getContentType(att.filename)
      };
      if (att.cid) {
        item.contentId = att.cid;
        item.isInline = true;
      }
      return item;
    });
  }

  await client.api('/me/sendMail').post(message);
  return true;
}

function getContentType(filename) {
  const ext = filename.split('.').pop().toLowerCase();
  const types = {
    'jpg': 'image/jpeg',
    'jpeg': 'image/jpeg',
    'png': 'image/png',
    'gif': 'image/gif',
    'pdf': 'application/pdf',
    'doc': 'application/msword',
    'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'xls': 'application/vnd.ms-excel',
    'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'txt': 'text/plain',
    'zip': 'application/zip'
  };
  return types[ext] || 'application/octet-stream';
}

async function deleteMessage(account, messageId) {
  const client = createClient(account);
  await client.api(`/me/messages/${messageId}`).delete();
  return true;
}

async function moveMessage(account, messageId, destinationFolderId) {
  const client = createClient(account);
  // Graph move API: POST /me/messages/{id}/move with { destinationId }
  const res = await client.api(`/me/messages/${messageId}/move`).post({ destinationId: destinationFolderId });
  // 返回移动后的基本信息
  return {
    uid: res.id,
    subject: res.subject,
    from: res.from?.emailAddress?.address || '',
    date: new Date(res.receivedDateTime).toLocaleString()
  };
}

async function getAttachmentContent(account, messageId, attachmentId) {
  const client = createClient(account);
  const att = await client.api(`/me/messages/${messageId}/attachments/${attachmentId}`).get();
  return {
    filename: att.name,
    content: att.contentBytes,
    contentType: att.contentType
  };
}

module.exports = {
  startMicrosoftLogin,
  listFolders,
  listMessages,
  searchMessages,
  getMessage,
  getAttachmentContent,
  sendMail,
  deleteMessage,
  moveMessage
};
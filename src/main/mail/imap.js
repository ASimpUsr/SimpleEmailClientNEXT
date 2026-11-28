const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const { decrypt } = require('../security');
const { getConfig } = require('../config');

// 网易邮箱域名列表
const NETEASE_DOMAINS = ['163.com', '126.com', 'yeah.net', 'netease.com', 'vip.163.com'];

function isNeteaseEmail(email) {
  const domain = email.split('@')[1]?.toLowerCase();
  return NETEASE_DOMAINS.includes(domain);
}

async function createImapClient(account) {
  const config = getConfig();
  const password = config.security.encryptCredentials ? await decrypt(account.password) : account.password;
  
  const options = {
    host: account.imap.host,
    port: account.imap.port,
    secure: account.imap.port === 993,
    auth: {
      user: account.email,
      pass: password
    },
    logger: false
  };

  // 网易邮箱必须发送客户端 ID，否则拦截登录
  if (isNeteaseEmail(account.email)) {
    options.id = {
      name: 'SimpleEmailClientX',
      version: '1.0.0',
      vendor: 'ASimpUsr'
    };
  }

  return new ImapFlow(options);
}

// 按账户复用已连接的 ImapFlow，避免每次操作重复握手
const clients = new Map();
// 记录正在建立中的连接，避免并发请求重复握手、互相覆盖
const connecting = new Map();

async function getConnectedClient(account) {
  const key = account.id || `${account.email}:${account.imap.host}`;
  const existing = clients.get(key);

  if (existing && existing.usable) {
    return existing;
  }

  // 已有连接建立流程进行中，直接复用其结果
  const pending = connecting.get(key);
  if (pending) {
    return pending;
  }

  const p = (async () => {
    // 旧的不可用连接先清理
    const old = clients.get(key);
    if (old) {
      clients.delete(key);
      try { await old.close(); } catch (err) { /* ignore */ }
    }

    const client = await createImapClient(account);

    // 断开或出错后移除缓存，下次操作自动重建
    client.on('close', () => {
      if (clients.get(key) === client) clients.delete(key);
    });
    client.on('error', () => {
      if (clients.get(key) === client) clients.delete(key);
    });

    await client.connect();
    clients.set(key, client);
    return client;
  })();

  connecting.set(key, p);
  try {
    return await p;
  } finally {
    if (connecting.get(key) === p) connecting.delete(key);
  }
}

// 关闭所有复用连接（应用退出时调用）
async function closeAllClients() {
  const arr = Array.from(clients.values());
  clients.clear();
  for (const client of arr) {
    try { await client.close(); } catch (err) { /* ignore */ }
  }
}

async function listFolders(account) {
  const client = await getConnectedClient(account);
  const tree = await client.listTree();
  const folders = [];
  
  function traverse(node, pathPrefix = '') {
    if (node.path) {
      folders.push({
        name: node.name,
        path: node.path,
        delimiter: node.delimiter
      });
    }
    if (node.folders) {
      node.folders.forEach(child => traverse(child, node.path));
    }
  }
  traverse(tree);
  return folders;
}

async function listMessages(account, folder, page = 1, pageSize = 30) {
  const client = await getConnectedClient(account);
  const lock = await client.getMailboxLock(folder);
  try {
    const total = client.mailbox.exists;
    const start = Math.max(1, total - (page * pageSize) + 1);
    const end = total - ((page - 1) * pageSize);
    
    if (start > end) return [];
    
    const messages = [];
    for await (const msg of client.fetch(`${start}:${end}`, {
      envelope: true,
      uid: true,
      internalDate: true
    })) {
      messages.push({
        uid: msg.uid.toString(),
        subject: msg.envelope.subject,
        from: msg.envelope.from?.[0]?.address || '',
        date: msg.internalDate?.toLocaleString() || '',
        received: msg.internalDate?.getTime() || 0
      });
    }
    return messages.reverse();
  } finally {
    lock.release();
  }
}

async function getMessage(account, uid, folder = 'INBOX') {
  const client = await getConnectedClient(account);
  const lock = await client.getMailboxLock(folder);
  try {
    const { content } = await client.download(uid);
    const parsed = await simpleParser(content);
    
    return {
      uid: uid,
      subject: parsed.subject || '',
      from: parsed.from?.text || '',
      date: parsed.date?.toLocaleString() || '',
      html: parsed.html || '',
      text: parsed.text || '',
      attachments: (parsed.attachments || []).map(att => ({
        filename: att.filename,
        content: att.content ? att.content.toString('base64') : '',
        contentType: att.contentType,
        size: att.size
      }))
    };
  } finally {
    lock.release();
  }
}

async function deleteMessage(account, uid, folder = 'INBOX') {
  const client = await getConnectedClient(account);
  const lock = await client.getMailboxLock(folder);
  try {
    await client.messageDelete(uid);
    return true;
  } finally {
    lock.release();
  }
}

async function moveMessage(account, uid, folder = 'INBOX', destination) {
  const client = await getConnectedClient(account);
  const lock = await client.getMailboxLock(folder);
  try {
    await client.messageMove(uid, destination);
    return true;
  } finally {
    lock.release();
  }
}

async function searchMessages(account, folder, query, page = 1, pageSize = 30) {
  const client = await getConnectedClient(account);
  const lock = await client.getMailboxLock(folder);
  try {
    const searchResults = await client.search({ text: query, uid: true });
    if (!searchResults || searchResults.length === 0) return [];
    
    const start = Math.max(0, searchResults.length - (page * pageSize));
    const end = searchResults.length - ((page - 1) * pageSize);
    const pageUids = searchResults.slice(start, end);
    
    if (pageUids.length === 0) return [];
    
    const messages = [];
    for await (const msg of client.fetch({ uid: pageUids }, {
      envelope: true,
      uid: true,
      internalDate: true
    })) {
      messages.push({
        uid: msg.uid.toString(),
        subject: msg.envelope.subject,
        from: msg.envelope.from?.[0]?.address || '',
        date: msg.internalDate?.toLocaleString() || '',
        received: msg.internalDate?.getTime() || 0
      });
    }
    return messages.reverse();
  } finally {
    lock.release();
  }
}

module.exports = {
  listFolders,
  listMessages,
  searchMessages,
  getMessage,
  deleteMessage,
  moveMessage,
  closeAllClients,
  isNeteaseEmail
};
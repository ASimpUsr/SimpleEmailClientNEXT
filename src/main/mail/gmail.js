const { shell } = require('electron');
const { google } = require('googleapis');
const { OAuth2Client } = require('google-auth-library');

const CLIENT_ID = '55893521942-no99mvtu2a9pj5ui8oeeaaucq554dgjv.apps.googleusercontent.com';
const REDIRECT_URI = 'http://localhost';
const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.labels'
];

let serverInstance = null;

async function startGmailLogin() {
  const oauth2Client = new google.auth.OAuth2(CLIENT_ID, '', REDIRECT_URI);

  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    redirect_uri: REDIRECT_URI,
    prompt: 'consent'
  });

  await shell.openExternal(authUrl);

  return new Promise((resolve, reject) => {
    const http = require('http');
    
    serverInstance = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url, `http://localhost`);
        const code = url.searchParams.get('code');
        
        res.end('<html><body><h1>登录成功</h1><p>请关闭此窗口返回应用</p></body></html>');
        serverInstance.close();
        serverInstance = null;
        
        if (!code) {
          reject(new Error('授权失败：未获取到授权码'));
          return;
        }

        const { tokens } = await oauth2Client.getToken(code);
        oauth2Client.setCredentials(tokens);
        
        const gmail = google.gmail({ version: 'v1', auth: oauth2Client });
        const profile = await gmail.users.getProfile({ userId: 'me' });
        
        resolve({
          success: true,
          account: {
            type: 'gmail',
            email: profile.data.emailAddress,
            accessToken: tokens.access_token,
            refreshToken: tokens.refresh_token,
            expiresAt: tokens.expiry_date || (Date.now() + 3600 * 1000)
          }
        });
      } catch (err) {
        reject(err);
      }
    });
    
    serverInstance.listen(0, () => {
      const port = serverInstance.address().port;
      oauth2Client.redirectUri = `http://localhost:${port}`;
    });
  });
}

async function getGmailClient(account) {
  const oauth2Client = new OAuth2Client(CLIENT_ID, '', REDIRECT_URI);
  oauth2Client.setCredentials({
    access_token: account.accessToken,
    refresh_token: account.refreshToken
  });
  
  if (Date.now() >= account.expiresAt - 60000) {
    const { credentials } = await oauth2Client.refreshAccessToken();
    account.accessToken = credentials.access_token;
    account.expiresAt = credentials.expiry_date;
  }
  
  return google.gmail({ version: 'v1', auth: oauth2Client });
}

async function listFolders(account) {
  const gmail = await getGmailClient(account);
  const response = await gmail.users.labels.list({ userId: 'me' });
  
  return response.data.labels.map(label => ({
    id: label.id,
    name: label.name,
    type: 'system'
  }));
}

async function listMessages(account, folder = 'INBOX', page = 1, pageSize = 30) {
  const gmail = await getGmailClient(account);
  
  let labelId = 'INBOX';
  if (folder !== 'INBOX') {
    const labels = await gmail.users.labels.list({ userId: 'me' });
    const label = labels.data.labels.find(l => l.name === folder);
    if (label) labelId = label.id;
  }
  
  const response = await gmail.users.messages.list({
    userId: 'me',
    labelIds: [labelId],
    maxResults: pageSize,
    pageToken: page > 1 ? String(page) : undefined
  });
  
  const messages = await Promise.all(
    (response.data.messages || []).map(async (msg) => {
      const detail = await gmail.users.messages.get({ id: msg.id, userId: 'me', format: 'metadata', metadataHeaders: ['From', 'Subject', 'Date'] });
      const headers = detail.data.payload?.headers || [];
      return {
        uid: msg.id,
        from: headers.find(h => h.name === 'From')?.value || '',
        subject: headers.find(h => h.name === 'Subject')?.value || '',
        date: headers.find(h => h.name === 'Date')?.value || '',
        snippet: detail.data.snippet || ''
      };
    })
  );
  
  return {
    messages,
    nextPageToken: response.data.nextPageToken
  };
}

async function searchMessages(account, folder = 'INBOX', query, page = 1, pageSize = 30) {
  const gmail = await getGmailClient(account);
  
  let labelId = 'INBOX';
  if (folder !== 'INBOX') {
    const labels = await gmail.users.labels.list({ userId: 'me' });
    const label = labels.data.labels.find(l => l.name === folder);
    if (label) labelId = label.id;
  }
  
  const response = await gmail.users.messages.list({
    userId: 'me',
    labelIds: [labelId],
    q: query,
    maxResults: pageSize,
    pageToken: page > 1 ? String(page) : undefined
  });
  
  const messages = await Promise.all(
    (response.data.messages || []).map(async (msg) => {
      const detail = await gmail.users.messages.get({ id: msg.id, userId: 'me', format: 'metadata', metadataHeaders: ['From', 'Subject', 'Date'] });
      const headers = detail.data.payload?.headers || [];
      return {
        uid: msg.id,
        from: headers.find(h => h.name === 'From')?.value || '',
        subject: headers.find(h => h.name === 'Subject')?.value || '',
        date: headers.find(h => h.name === 'Date')?.value || '',
        snippet: detail.data.snippet || ''
      };
    })
  );
  
  return {
    messages,
    nextPageToken: response.data.nextPageToken
  };
}

async function getMessage(account, uid, folder) {
  const gmail = await getGmailClient(account);
  const response = await gmail.users.messages.get({ id: uid, userId: 'me', format: 'full' });
  
  const headers = response.data.payload?.headers || [];
  const parts = response.data.payload?.parts || [];
  
  let html = '';
  let text = '';
  
  if (response.data.payload?.body?.data) {
    const body = Buffer.from(response.data.payload.body.data, 'base64').toString('utf-8');
    if (response.data.payload.mimeType === 'text/html') {
      html = body;
    } else {
      text = body;
    }
  }
  
  for (const part of parts) {
    if (part.mimeType === 'text/html' && part.body?.data) {
      html = Buffer.from(part.body.data, 'base64').toString('utf-8');
    } else if (part.mimeType === 'text/plain' && part.body?.data) {
      text = Buffer.from(part.body.data, 'base64').toString('utf-8');
    }
  }
  
  const attachments = [];
  for (const part of parts) {
    if (part.filename && part.body?.attachmentId) {
      const att = await gmail.users.messages.attachments.get({
        id: part.body.attachmentId,
        messageId: uid,
        userId: 'me'
      });
      attachments.push({
        filename: part.filename,
        content: att.data.data,
        contentType: part.mimeType,
        size: parseInt(part.body.size || 0)
      });
    }
  }
  
  return {
    uid: response.data.id,
    from: headers.find(h => h.name === 'From')?.value || '',
    to: headers.find(h => h.name === 'To')?.value || '',
    subject: headers.find(h => h.name === 'Subject')?.value || '',
    date: headers.find(h => h.name === 'Date')?.value || '',
    html,
    text,
    attachments
  };
}

async function sendMail(account, mail) {
  const gmail = await getGmailClient(account);
  
  const msg = [
    `From: ${account.email}`,
    `To: ${mail.to}`,
    `Subject: ${mail.subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=UTF-8',
    '',
    mail.body
  ].join('\n');
  
  const encoded = Buffer.from(msg).toString('base64url');
  
  await gmail.users.messages.send({
    userId: 'me',
    requestBody: { raw: encoded }
  });
  
  return { success: true };
}

async function deleteMessage(account, uid) {
  const gmail = await getGmailClient(account);
  await gmail.users.messages.trash({ id: uid, userId: 'me' });
  return { success: true };
}

module.exports = {
  startGmailLogin,
  listFolders,
  listMessages,
  searchMessages,
  getMessage,
  sendMail,
  deleteMessage
};
const nodemailer = require('nodemailer');
const path = require('path');
const { decrypt } = require('../security');
const { getConfig } = require('../config');
const { isNeteaseEmail } = require('./imap');

const contentTypeMap = new Map([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.gif', 'image/gif'],
  ['.pdf', 'application/pdf'],
  ['.doc', 'application/msword'],
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.xls', 'application/vnd.ms-excel'],
  ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['.ppt', 'application/vnd.ms-powerpoint'],
  ['.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ['.zip', 'application/zip'],
  ['.rar', 'application/x-rar-compressed'],
  ['.txt', 'text/plain']
]);

async function sendMail(account, mail) {
  const config = getConfig();
  const password = config.security.encryptCredentials ? await decrypt(account.password) : account.password;

  const transporterOptions = {
    host: account.smtp.host,
    port: account.smtp.port,
    secure: account.smtp.port === 465,
    auth: {
      user: account.email,
      pass: password
    }
  };

  if (isNeteaseEmail(account.email)) {
    transporterOptions.tls = { ciphers: 'SSLv3' };
  }

  const transporter = nodemailer.createTransport(transporterOptions);

  const mailOptions = {
    from: account.email,
    to: mail.to,
    subject: mail.subject,
    html: mail.body || mail.text,
    text: mail.text || null
  };

  // 添加附件
  if (mail.attachments && mail.attachments.length > 0) {
    mailOptions.attachments = mail.attachments.map(att => {
      const item = {
        filename: att.filename,
        content: att.content,
        encoding: att.encoding || 'base64',
        contentType: att.contentType || getContentType(att.filename)
      };
      if (att.cid) {
        item.cid = att.cid;
        item.contentDisposition = 'inline';
      }
      return item;
    });
  }

  try {
    await transporter.sendMail(mailOptions);
    return true;
  } finally {
    // 用完即关闭连接，避免 SMTP 连接/事件监听器泄漏
    transporter.close();
  }
}

function getContentType(filename) {
  const ext = path.extname(filename).toLowerCase();
  return contentTypeMap.get(ext) || 'application/octet-stream';
}

module.exports = { sendMail };
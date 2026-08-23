const nodemailer = require('nodemailer');
const { decrypt } = require('../security');
const { getConfig } = require('../config');
const { isNeteaseEmail } = require('./imap');
const fs = require('fs');
const path = require('path');

async function sendMail(account, mail) {
  const config = getConfig();
  const password = config.security.encryptCredentials ? decrypt(account.password) : account.password;

  const transporterOptions = {
    host: account.smtp.host,
    port: account.smtp.port,
    secure: account.smtp.port === 465,
    auth: {
      user: account.email,
      pass: password
    }
  };

  // 网易邮箱兼容
  if (isNeteaseEmail(account.email)) {
    transporterOptions.tls = {
      ciphers: 'SSLv3'
    };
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
    mailOptions.attachments = mail.attachments.map(att => ({
      filename: att.filename,
      content: att.content,
      encoding: att.encoding || 'base64',
      contentType: att.contentType || getContentType(att.filename)
    }));
  }

  await transporter.sendMail(mailOptions);
  return true;
}

function getContentType(filename) {
  const ext = path.extname(filename).toLowerCase();
  const types = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.pdf': 'application/pdf',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xls': 'application/vnd.ms-excel',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.ppt': 'application/vnd.ms-powerpoint',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.zip': 'application/zip',
    '.rar': 'application/x-rar-compressed',
    '.txt': 'text/plain'
  };
  return types[ext] || 'application/octet-stream';
}

module.exports = { sendMail };
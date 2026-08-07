let currentAccountId = null;
let currentFolder = 'INBOX';
let currentMessages = [];
let currentPage = 1;
let hasMore = true;
let currentPageSize = 50;
let pageCache = new Map();
let knownMaxPage = 1;
let isLoadingPage = false;
let selectedMessage = null;
let refreshTimer = null;
let currentTheme = 'system';
let pendingAttachments = [];

// 缓存常用 DOM 元素
const domCache = {};

function $(id) {
  if (!domCache[id]) {
    domCache[id] = document.getElementById(id);
  }
  return domCache[id];
}

function createContextMenu() {
  const menu = document.createElement('div');
  menu.className = 'context-menu';
  menu.style.display = 'none';
  document.body.appendChild(menu);
  document.addEventListener('click', () => { menu.style.display = 'none'; });
  document.addEventListener('contextmenu', (e) => {
    if (!e.target.closest('.context-menu')) {
      menu.style.display = 'none';
    }
  });
  return menu;
}

const appContextMenu = createContextMenu();

async function openExternalLink(url) {
  if (!url) return;
  await window.secxAPI.openExternal(url);
}

async function copyToClipboard(text) {
  if (!text) return;
  await window.secxAPI.clipboardWriteText(text);
}

async function pasteFromClipboardIntoActive() {
  const txt = await window.secxAPI.clipboardReadText();
  const el = document.activeElement;
  if (!el) return;
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
    const start = el.selectionStart || 0;
    const end = el.selectionEnd || 0;
    const v = el.value || '';
    el.value = v.slice(0, start) + txt + v.slice(end);
    el.selectionStart = el.selectionEnd = start + txt.length;
    el.focus();
  } else if (el.isContentEditable) {
    document.execCommand('insertText', false, txt);
  }
}

function showContextMenuAt(menu, x, y, items) {
  menu.innerHTML = '';
  items.forEach(it => {
    const div = document.createElement('div');
    div.className = 'item' + (it.disabled ? ' disabled' : '');
    div.textContent = it.label;
    if (!it.disabled) div.addEventListener('click', () => { it.click(); menu.style.display = 'none'; });
    menu.appendChild(div);
  });
  
  const menuWidth = 160;
  const menuHeight = items.length * 32;
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;
  
  if (x + menuWidth > viewportWidth) x = viewportWidth - menuWidth - 10;
  if (y + menuHeight > viewportHeight) y = viewportHeight - menuHeight - 10;
  
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';
  menu.style.display = 'block';
}

function setupAutoRefresh() {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
  
  window.secxAPI.getConfig().then(config => {
    if (config.general.autoRefresh && currentAccountId) {
      const interval = (config.general.refreshInterval || 300) * 1000;
      refreshTimer = setInterval(() => {
        if (currentAccountId) {
          loadMessages();
        }
      }, interval);
    }
  });
}

document.addEventListener('contextmenu', async (e) => {
  const target = e.target;
  if (target.closest('.modal') || target.closest('.settings-panel')) return;
  
  const mailItem = target.closest && target.closest('.mail-item');
  const accountItem = target.closest && target.closest('.account-item');
  
  if (mailItem) {
    e.preventDefault();
    const uid = mailItem.dataset.uid;
    document.querySelectorAll('.mail-item').forEach(m => m.classList.remove('active'));
    mailItem.classList.add('active');
    const items = [
      { label: '预览', click: async () => {
        const detail = await window.secxAPI.mail.getMessage(currentAccountId, uid, currentFolder);
        if (detail) window.secxAPI.openPreview(detail);
      }},
      { label: '删除', click: async () => {
        if (!confirm('确定删除这封邮件？')) return;
        try {
          await window.secxAPI.mail.deleteMessage(currentAccountId, uid);
          await loadMessages();
          document.getElementById('mailContent').innerHTML = '';
        } catch (err) { alert('删除失败：' + err.message); }
      }},
      { label: '移动', click: () => {
        const folders = document.getElementById('folderTree');
        if (!folders) return;
        const moveItems = [];
        Array.from(folders.children).forEach(f => {
          const fname = f.dataset.path;
          if (fname && fname !== currentFolder) {
            moveItems.push({ label: f.textContent.trim(), click: async () => {
              try {
                await window.secxAPI.mail.moveMessage(currentAccountId, uid, fname);
                await loadMessages();
              } catch (err) { alert('移动失败：' + err.message); }
            }});
          }
        });
        if (moveItems.length > 0) {
          showContextMenuAt(appContextMenu, e.clientX + 50, e.clientY, moveItems);
        }
      }}
    ];
    showContextMenuAt(appContextMenu, e.clientX, e.clientY, items);
    return;
  }
  
  if (accountItem) {
    e.preventDefault();
    const accountId = accountItem.dataset.id;
    const items = [
      { label: '删除账户', click: async () => {
        if (!confirm('确定删除此账户？')) return;
        try {
          await window.secxAPI.mail.removeAccount(accountId);
          await loadAccounts();
        } catch (err) { alert('删除失败：' + err.message); }
      }}
    ];
    showContextMenuAt(appContextMenu, e.clientX, e.clientY, items);
    return;
  }
  
  const anchor = target.closest && target.closest('a');
  const hasSelection = String(window.getSelection()).trim().length > 0;
  const items = [];
  
  if (anchor && anchor.href) {
    items.push({ label: '在浏览器中打开', click: () => openExternalLink(anchor.href) });
    items.push({ label: '复制链接', click: () => copyToClipboard(anchor.href) });
  }
  items.push({ label: '复制', disabled: !hasSelection, click: async () => { const s = String(window.getSelection()); await copyToClipboard(s); } });
  items.push({ label: '粘贴', click: pasteFromClipboardIntoActive });
  items.push({ label: '全选', click: () => document.execCommand('selectAll') });

  e.preventDefault();
  showContextMenuAt(appContextMenu, e.clientX, e.clientY, items);
});

document.addEventListener('DOMContentLoaded', async () => {
  const config = await window.secxAPI.getConfig();
  currentPageSize = config.general.mailPageSize || 50;
  currentTheme = config.general.theme || 'system';
  
  applyTheme(currentTheme);
  await applyI18n();
  await loadAccounts();
  bindEvents();
  loadSettingsValues();
  
  window.secxAPI.onI18nChanged(() => applyI18n());
  window.secxAPI.onThemeChanged(async () => {
    const cfg = await window.secxAPI.getConfig();
    currentTheme = cfg.general.theme || 'system';
    applyTheme(currentTheme);
  });
  window.secxAPI.onSettingsShow(() => {
    document.getElementById('settingsPanel').classList.remove('hidden');
    loadSettingsValues();
  });
});

function applyTheme(theme) {
  const isDark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.body.classList.toggle('dark', isDark);
  
  if (theme === 'system') {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
      if (currentTheme === 'system') {
        document.body.classList.toggle('dark', e.matches);
      }
    });
  }
}

async function applyI18n() {
  const elements = document.querySelectorAll('[data-i18n]');
  for (const el of elements) {
    const key = el.getAttribute('data-i18n');
    const fallbackText = el.textContent.trim();
    const translated = await window.secxAPI.t(key);
    el.textContent = translated === key ? fallbackText : translated;
  }

  const titleElements = document.querySelectorAll('[data-i18n-title]');
  for (const el of titleElements) {
    const key = el.getAttribute('data-i18n-title');
    const fallbackTitle = el.getAttribute('title') || '';
    const translated = await window.secxAPI.t(key);
    el.setAttribute('title', translated === key ? fallbackTitle : translated);
  }

  document.title = await window.secxAPI.t('appName');
  document.getElementById('appTitle').textContent = await window.secxAPI.t('appName');
}

function loadSettingsValues() {
  window.secxAPI.getConfig().then(config => {
    document.getElementById('settingLanguage').value = config.general.language || 'system';
    document.getElementById('settingTheme').value = config.general.theme || 'system';
    document.getElementById('settingAutoRefresh').checked = config.general.autoRefresh !== false;
    document.getElementById('settingRefreshInterval').value = config.general.refreshInterval || 300;
    document.getElementById('settingMailPageSize').value = config.general.mailPageSize || 30;
    document.getElementById('settingMailto').checked = config.general.mailtoEnabled || false;
    document.getElementById('settingDevTools').checked = config.general.allowDevTools || false;
    document.getElementById('settingEncryptCred').checked = config.security.encryptCredentials !== false;
    document.getElementById('settingMicrosoftSSL').checked = config.security.microsoftLoginSSL || false;
    document.getElementById('settingMailJS').checked = config.security.allowMailJavaScript || false;
  });
}

function bindEvents() {
  document.getElementById('btnAddAccount').addEventListener('click', () => {
    document.getElementById('accountModal').classList.remove('hidden');
  });

  document.getElementById('btnCloseAccountModal').addEventListener('click', () => {
    document.getElementById('accountModal').classList.add('hidden');
  });

  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      document.querySelectorAll('.tab-content').forEach(c => c.classList.add('hidden'));
      document.getElementById('tab' + btn.dataset.tab.charAt(0).toUpperCase() + btn.dataset.tab.slice(1)).classList.remove('hidden');
    });
  });

  document.getElementById('btnMicrosoftLogin').addEventListener('click', async () => {
    try {
      const result = await window.secxAPI.mail.startMicrosoftLogin();
      if (result.success) {
        await loadAccounts();
        document.getElementById('accountModal').classList.add('hidden');
      }
    } catch (e) {
      alert('登录失败：' + e.message);
    }
  });

  document.getElementById('btnSaveCustom').addEventListener('click', async () => {
    const account = {
      type: 'imap',
      email: document.getElementById('inputEmail').value.trim(),
      password: document.getElementById('inputPassword').value,
      imap: {
        host: document.getElementById('inputImapServer').value.trim(),
        port: parseInt(document.getElementById('inputImapPort').value)
      },
      smtp: {
        host: document.getElementById('inputSmtpServer').value.trim(),
        port: parseInt(document.getElementById('inputSmtpPort').value)
      }
    };
    await window.secxAPI.mail.addAccount(account);
    await loadAccounts();
    document.getElementById('accountModal').classList.add('hidden');
  });

  document.getElementById('btnRefresh').addEventListener('click', loadMessages);

  document.getElementById('btnCompose').addEventListener('click', () => {
    pendingAttachments = [];
    renderAttachments();
    document.getElementById('composeTo').value = '';
    document.getElementById('composeSubject').value = '';
    document.getElementById('composeBody').value = '';
    document.getElementById('composeModal').classList.remove('hidden');
  });

  document.getElementById('btnAddAttachment').addEventListener('click', async () => {
    const files = await window.secxAPI.selectFiles();
    if (files && files.length > 0) {
      for (const filePath of files) {
        const info = await window.secxAPI.getFileInfo(filePath);
        if (info) {
          const content = await window.secxAPI.readFile(filePath);
          if (content) {
            pendingAttachments.push({
              filename: info.name,
              path: info.path,
              size: info.size,
              content: content,
              contentType: getContentType(info.name)
            });
          }
        }
      }
      renderAttachments();
    }
  });

  document.getElementById('btnSendMail').addEventListener('click', async () => {
    if (!currentAccountId) { alert('请先选择账户'); return; }
    const to = document.getElementById('composeTo').value.trim();
    const subject = document.getElementById('composeSubject').value;
    const body = document.getElementById('composeBody').value;
    
    if (!to) { alert('请输入收件人'); return; }
    
    const btn = document.getElementById('btnSendMail');
    btn.disabled = true;
    btn.textContent = '发送中...';
    
    const mail = {
      to: to,
      subject: subject,
      body: body,
      attachments: pendingAttachments.map(att => ({
        filename: att.filename,
        content: att.content,
        contentType: att.contentType
      }))
    };
    
    try {
      await window.secxAPI.mail.sendMail(currentAccountId, mail);
      alert('发送成功');
      document.getElementById('composeModal').classList.add('hidden');
      pendingAttachments = [];
    } catch (e) {
      alert('发送失败：' + e.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '发送';
    }
  });

  document.getElementById('btnCancelSend').addEventListener('click', () => {
    document.getElementById('composeModal').classList.add('hidden');
    pendingAttachments = [];
  });

  document.getElementById('btnDelete').addEventListener('click', async () => {
    const selected = document.querySelector('.mail-item.active');
    if (!selected) return;
    const uid = selected.dataset.uid;
    if (!confirm('确定删除这封邮件？')) return;
    try {
      await window.secxAPI.mail.deleteMessage(currentAccountId, uid);
      await loadMessages();
      document.getElementById('mailContent').innerHTML = '';
    } catch (e) {
      alert('删除失败：' + e.message);
    }
  });

  document.getElementById('btnMove').addEventListener('click', async () => {
    const selected = document.querySelector('.mail-item.active');
    if (!selected) { alert('请先选择邮件'); return; }
    try {
      const folders = await window.secxAPI.mail.listFolders(currentAccountId);
      const select = document.getElementById('moveFolderSelect');
      select.innerHTML = '';
      folders.forEach(f => {
        const opt = document.createElement('option');
        opt.value = f.path;
        opt.textContent = f.name;
        select.appendChild(opt);
      });
      document.getElementById('moveModal').classList.remove('hidden');
    } catch (e) {
      alert('无法加载文件夹：' + e.message);
    }
  });

  document.getElementById('btnCancelMove').addEventListener('click', () => {
    document.getElementById('moveModal').classList.add('hidden');
  });

  document.getElementById('btnConfirmMove').addEventListener('click', async () => {
    const selected = document.querySelector('.mail-item.active');
    if (!selected) return;
    const uid = selected.dataset.uid;
    const dest = document.getElementById('moveFolderSelect').value;
    try {
      await window.secxAPI.mail.moveMessage(currentAccountId, uid, dest);
      document.getElementById('moveModal').classList.add('hidden');
      await loadMessages();
      document.getElementById('mailContent').innerHTML = '';
    } catch (e) {
      alert('移动失败：' + e.message);
    }
  });

  document.getElementById('btnSettings').addEventListener('click', () => {
    loadSettingsValues();
    document.getElementById('settingsPanel').classList.remove('hidden');
  });

  document.getElementById('btnCloseSettings').addEventListener('click', () => {
    document.getElementById('settingsPanel').classList.add('hidden');
  });

  document.getElementById('btnSettingsCancel').addEventListener('click', () => {
    document.getElementById('settingsPanel').classList.add('hidden');
    loadSettingsValues();
  });

  document.getElementById('btnSettingsSave').addEventListener('click', async () => {
    const settings = {
      'general.language': document.getElementById('settingLanguage').value,
      'general.theme': document.getElementById('settingTheme').value,
      'general.autoRefresh': document.getElementById('settingAutoRefresh').checked,
      'general.refreshInterval': parseInt(document.getElementById('settingRefreshInterval').value) || 300,
      'general.mailPageSize': parseInt(document.getElementById('settingMailPageSize').value) || 30,
      'general.mailtoEnabled': document.getElementById('settingMailto').checked,
      'general.allowDevTools': document.getElementById('settingDevTools').checked,
      'security.encryptCredentials': document.getElementById('settingEncryptCred').checked,
      'security.microsoftLoginSSL': document.getElementById('settingMicrosoftSSL').checked,
      'security.allowMailJavaScript': document.getElementById('settingMailJS').checked
    };

    for (const [key, value] of Object.entries(settings)) {
      await window.secxAPI.setConfig(key, value);
    }

    currentTheme = settings['general.theme'];
    applyTheme(currentTheme);
    currentPageSize = settings['general.mailPageSize'];
    setupAutoRefresh();
    
    document.getElementById('settingsPanel').classList.add('hidden');
  });

  document.querySelectorAll('.settings-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.settings-tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.settings-tab-panel').forEach(p => p.classList.add('hidden'));
      tab.classList.add('active');
      document.getElementById('settings' + tab.dataset.tab.charAt(0).toUpperCase() + tab.dataset.tab.slice(1)).classList.remove('hidden');
    });
  });

  document.getElementById('btnPrevPage').addEventListener('click', () => {
    if (currentPage > 1) goToPage(currentPage - 1);
  });
  document.getElementById('btnNextPage').addEventListener('click', () => {
    if (hasMore || currentPage < knownMaxPage) goToPage(currentPage + 1);
  });

  document.getElementById('btnAbout').addEventListener('click', async () => {
    document.getElementById('aboutVersion').textContent = await window.secxAPI.getAppVersion();
    document.getElementById('aboutModal').classList.remove('hidden');
  });
  document.getElementById('btnCloseAbout').addEventListener('click', () => {
    document.getElementById('aboutModal').classList.add('hidden');
  });
}

function renderAttachments() {
  const list = document.getElementById('attachmentList');
  list.innerHTML = '';
  pendingAttachments.forEach((att, index) => {
    const div = document.createElement('div');
    div.className = 'attachment-item';
    div.innerHTML = `
      <span class="name" title="${att.filename}">${att.filename}</span>
      <span class="size">${formatSize(att.size)}</span>
      <span class="remove" data-index="${index}">&times;</span>
    `;
    div.querySelector('.remove').addEventListener('click', (e) => {
      const idx = parseInt(e.target.dataset.index);
      pendingAttachments.splice(idx, 1);
      renderAttachments();
    });
    list.appendChild(div);
  });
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

async function loadAccounts() {
  const accounts = await window.secxAPI.mail.listAccounts();
  const list = document.getElementById('accountList');
  list.innerHTML = '';
  
  accounts.forEach(acc => {
    const li = document.createElement('li');
    li.className = 'account-item';
    li.textContent = acc.email;
    li.dataset.id = acc.id;
    if (acc.id === currentAccountId) li.classList.add('active');
    li.addEventListener('click', () => selectAccount(acc.id));
    list.appendChild(li);
  });

  if (accounts.length > 0 && !currentAccountId) {
    selectAccount(accounts[0].id);
  }
}

async function selectAccount(accountId) {
  currentAccountId = accountId;
  document.querySelectorAll('#accountList li').forEach(li => {
    li.classList.toggle('active', li.dataset.id === accountId);
  });
  await loadFolders();
  await loadMessages();
  setupAutoRefresh();
}

async function loadFolders() {
  const folders = await window.secxAPI.mail.listFolders(currentAccountId);
  const tree = document.getElementById('folderTree');
  tree.innerHTML = '';
  
  folders.forEach(folder => {
    const li = document.createElement('li');
    li.textContent = folder.name;
    li.dataset.path = folder.path;
    if (folder.path === currentFolder) li.classList.add('active');
    li.addEventListener('click', () => {
      currentFolder = folder.path;
      document.querySelectorAll('#folderTree li').forEach(l => l.classList.remove('active'));
      li.classList.add('active');
      loadMessages();
    });
    tree.appendChild(li);
  });
}

async function loadMessages() {
  if (!currentAccountId) return;
  currentPage = 1;
  currentMessages = [];
  hasMore = true;
  pageCache.clear();
  knownMaxPage = 1;

  const list = document.getElementById('mailList');
  list.innerHTML = `<div style="padding:20px;text-align:center;color:#888;">${await window.secxAPI.t('common.loading')}</div>`;
  renderPagination();

  await goToPage(1);
}

async function goToPage(pageNumber) {
  if (pageNumber < 1 || isLoadingPage) return;
  if (pageNumber > 1 && !hasMore && pageNumber > knownMaxPage) return;

  isLoadingPage = true;
  const list = document.getElementById('mailList');
  list.innerHTML = `<div style="padding:20px;text-align:center;color:#888;">${await window.secxAPI.t('common.loading')}</div>`;
  renderPagination();

  try {
    const cachedMessages = pageCache.get(pageNumber);
    if (cachedMessages) {
      currentPage = pageNumber;
      currentMessages = cachedMessages;
      renderMessages(cachedMessages);
      renderPagination();
      return;
    }

    const result = await window.secxAPI.mail.listMessages(currentAccountId, currentFolder, pageNumber, currentPageSize);
    const messages = result.messages || result;
    pageCache.set(pageNumber, messages);
    currentPage = pageNumber;
    currentMessages = messages;

    if (messages.length === 0) {
      hasMore = false;
      knownMaxPage = Math.max(1, pageNumber - 1);
    } else if (messages.length < currentPageSize) {
      hasMore = false;
      knownMaxPage = Math.max(knownMaxPage, pageNumber);
    } else {
      hasMore = true;
      knownMaxPage = Math.max(knownMaxPage, pageNumber);
    }

    renderMessages(messages);
  } catch (e) {
    list.innerHTML = `<div style="padding:20px;color:#d13438;">加载失败：${e.message}</div>`;
  } finally {
    isLoadingPage = false;
    renderPagination();
  }
}

async function renderMessages(messages) {
  const list = document.getElementById('mailList');
  list.innerHTML = '';

  if (!messages.length) {
    list.innerHTML = `<div style="padding:20px;text-align:center;color:#888;">${await window.secxAPI.t('common.noMessages')}</div>`;
    return;
  }

  const noSenderText = await window.secxAPI.t('common.noSender');
  const noSubjectText = await window.secxAPI.t('common.noSubject');

  messages.forEach(msg => {
    const div = document.createElement('div');
    div.className = 'mail-item';
    div.dataset.uid = msg.uid;
    div.innerHTML = `
      <div class="from">${escapeHtml(msg.from || noSenderText)}</div>
      <div class="subject">${escapeHtml(msg.subject || noSubjectText)}</div>
      <div class="date">${msg.date || ''}</div>
    `;
    div.addEventListener('click', () => {
      document.querySelectorAll('.mail-item').forEach(m => m.classList.remove('active'));
      div.classList.add('active');
      selectedMessage = msg;
      loadMessageDetail(msg.uid);
    });

    div.addEventListener('dblclick', async () => {
      const detail = await window.secxAPI.mail.getMessage(currentAccountId, msg.uid, currentFolder);
      if (!detail) {
        alert('无法获取邮件详情');
        return;
      }
      window.secxAPI.openPreview(detail);
    });
    list.appendChild(div);
  });
}

function renderPagination() {
  const paginationBar = document.getElementById('paginationBar');
  const paginationNumbers = document.getElementById('paginationNumbers');
  const prevBtn = document.getElementById('btnPrevPage');
  const nextBtn = document.getElementById('btnNextPage');

  if (!paginationBar || !paginationNumbers || !prevBtn || !nextBtn) return;

  const totalPages = Math.max(1, knownMaxPage);
  if (totalPages <= 1 && !hasMore) {
    paginationBar.style.display = 'none';
    return;
  }

  paginationBar.style.display = 'flex';
  prevBtn.disabled = currentPage <= 1;
  nextBtn.disabled = !hasMore && currentPage >= totalPages;

  paginationNumbers.innerHTML = '';
  const pages = [];

  if (totalPages <= 7) {
    for (let i = 1; i <= totalPages; i++) pages.push(i);
  } else {
    pages.push(1);
    if (currentPage > 3) pages.push('ellipsis-start');
    const start = Math.max(2, currentPage - 1);
    const end = Math.min(totalPages - 1, currentPage + 1);
    for (let i = start; i <= end; i++) pages.push(i);
    if (currentPage < totalPages - 2) pages.push('ellipsis-end');
    pages.push(totalPages);
  }

  pages.forEach(page => {
    if (page === 'ellipsis-start' || page === 'ellipsis-end') {
      const ellipsis = document.createElement('span');
      ellipsis.className = 'pagination-ellipsis';
      ellipsis.textContent = '…';
      paginationNumbers.appendChild(ellipsis);
      return;
    }

    const btn = document.createElement('button');
    btn.className = 'pagination-number';
    if (page === currentPage) btn.classList.add('active');
    btn.textContent = page;
    btn.addEventListener('click', () => goToPage(page));
    paginationNumbers.appendChild(btn);
  });
}

async function loadMessageDetail(uid) {
  try {
    const msg = await window.secxAPI.mail.getMessage(currentAccountId, uid, currentFolder);
    console.log('Mail detail loaded, attachments:', msg.attachments);
    document.getElementById('mailSubject').textContent = msg.subject || '';
    document.getElementById('mailFrom').textContent = msg.from || '';
    document.getElementById('mailDate').textContent = msg.date || '';
    
    const contentEl = document.getElementById('mailContent');
    const config = await window.secxAPI.getConfig();

    let attachmentsHtml = '';
    if (msg.attachments && msg.attachments.length > 0) {
      attachmentsHtml = '<div class="attachments" style="margin-bottom:12px;"><strong>附件：</strong><ul style="list-style:none;padding:0;margin:4px 0;">';
      msg.attachments.forEach((att, idx) => {
        attachmentsHtml += `<li style="padding:4px 0;"><a href="#" class="attachment-link" data-index="${idx}" onclick="return false;" style="color:#0066cc;cursor:pointer;text-decoration:underline;">📎 ${escapeHtml(att.filename)} (${formatSize(att.size)})</a></li>`;
      });
      attachmentsHtml += '</ul></div>';
    }
    
    contentEl.innerHTML = attachmentsHtml;
    
    // 使用事件委托
    contentEl.addEventListener('click', async (e) => {
      const link = e.target.closest('.attachment-link');
      if (!link) return;
      
      e.preventDefault();
      const idx = parseInt(link.dataset.index);
      const att = msg.attachments[idx];
      if (!att) return;
      
      link.textContent = '下载中...';
      try {
        const result = await window.secxAPI.downloadAttachment(att);
        if (result === true) {
          link.textContent = '✅ 已下载';
        } else if (result && result.error) {
          link.textContent = '📎 ' + att.filename + ' (' + formatSize(att.size) + ')';
          alert('下载失败: ' + result.error);
        } else {
          link.textContent = '📎 ' + att.filename + ' (' + formatSize(att.size) + ')';
        }
      } catch (err) {
        link.textContent = '📎 ' + att.filename + ' (' + formatSize(att.size) + ')';
        alert('下载失败: ' + err.message);
      }
      setTimeout(() => {
        link.textContent = '📎 ' + att.filename + ' (' + formatSize(att.size) + ')';
      }, 2000);
    });

    const iframe = document.createElement('iframe');
    iframe.sandbox = config.security.allowMailJavaScript ? 'allow-same-origin' : '';
    iframe.style.width = '100%';
    iframe.style.height = 'calc(100% - 20px)';
    iframe.style.border = 'none';
    
    if (!config.general.allowDevTools) {
      iframe.addEventListener('contextmenu', e => e.preventDefault());
    }

    const body = msg.html || msg.text || '<p>无内容</p>';
    const isDark = document.body.classList.contains('dark');
    const bgColor = isDark ? '#1e1e1e' : '#fff';
    const textColor = isDark ? '#e0e0e0' : '#333';
    const linkColor = isDark ? '#4da6ff' : '#0066cc';
    
    // 深色模式适配：尝试覆盖邮件内的背景色
    const doc = `<!DOCTYPE html><html><head><meta charset="UTF-8"><base target="_blank"><style>
      body{font-family:sans-serif;margin:0;padding:16px;word-wrap:break-word;background:${bgColor};color:${textColor};}
      body table, body td, body tr, body div {background:${bgColor} !important;color:${textColor} !important;}
      body a {color:${linkColor} !important;}
      img{max-width:100%;}
      a{color:${linkColor};}
    </style></head><body>${body}</body></html>`;
    iframe.srcdoc = doc;
    contentEl.innerHTML = attachmentsHtml;
    contentEl.appendChild(iframe);
  } catch (e) {
    document.getElementById('mailContent').innerHTML = `<div style="padding:20px;color:#d13438;">无法预览邮件：${e.message}</div>`;
  }
}

function formatSize(bytes) {
  if (!bytes || bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

function escapeHtml(text) {
  if (!text) return '';
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}
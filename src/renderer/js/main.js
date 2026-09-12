let currentAccountId = null;
let currentFolder = 'INBOX';
let currentMessages = [];
let currentPage = 1;
let currentMailUid = null;
let currentPageSize = 50;
let hasMore = true;
let pageCache = new Map();
let knownMaxPage = 1;
let isLoadingPage = false;
let selectedMessage = null;
let refreshTimer = null;
let currentTheme = 'system';
let pendingAttachments = [];
let searchQuery = '';
let starredMessages = new Set();
let squireEditor = null;
let i18nCache = null;
let configCache = null;
let messageCache = new Map();

async function loadI18nCache() {
  i18nCache = await window.secxAPI.getAllStrings();
  return i18nCache;
}

async function loadConfigCache() {
  configCache = await window.secxAPI.getConfig();
  return configCache;
}

function $t(key) {
  if (!i18nCache) return key;
  const keys = key.split('.');
  let cur = i18nCache;
  for (const k of keys) {
    if (cur == null) return key;
    cur = cur[k];
  }
  return (cur != null) ? String(cur) : key;
}

// 缓存常用 DOM 元素
const domCache = {};

function $(id) {
  if (!domCache[id]) {
    domCache[id] = document.getElementById(id);
  }
  return domCache[id];
}

// 加载星标
async function loadStarred() {
  const arr = configCache?.general?.starredMessages;
  starredMessages = new Set(arr || []);
}

async function saveStarred() {
  await window.secxAPI.setConfig('general.starredMessages', [...starredMessages]);
}

function toggleStar(uid) {
  if (starredMessages.has(uid)) {
    starredMessages.delete(uid);
  } else {
    starredMessages.add(uid);
  }
  saveStarred();
  updateStarIcon();
  const selected = document.querySelector('.mail-item.active');
  if (selected && selected.dataset.uid === uid) {
    selected.classList.toggle('starred', starredMessages.has(uid));
  }
}

function updateStarIcon() {
  const icon = document.getElementById('starIcon');
  if (!icon) return;
  const uid = currentMailUid;
  if (uid && starredMessages.has(uid)) {
    icon.src = 'assets/star-filled.svg';
  } else {
    icon.src = 'assets/star.svg';
  }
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
  const mailContent = target.closest && target.closest('#mailContent');
  
  if (mailContent && currentMailUid) {
    e.preventDefault();
    const isStarred = starredMessages.has(currentMailUid);
    const items = [
      { label: isStarred ? (await window.secxAPI.t('context.unstar')) : (await window.secxAPI.t('context.star')), click: () => {
        toggleStar(currentMailUid);
      }},
      { label: await window.secxAPI.t('context.delete'), click: async () => {
        if (!confirm(await window.secxAPI.t('confirm.deleteMail'))) return;
        try {
          await window.secxAPI.mail.deleteMessage(currentAccountId, currentMailUid);
          removeMessageFromList(currentMailUid);
          document.getElementById('mailContent').innerHTML = '';
        } catch (err) { alert((await window.secxAPI.t('mail.deleteFailed')) + '：' + err.message); }
      }},
      { label: await window.secxAPI.t('context.previewNewWindow'), click: async () => {
        const detail = await window.secxAPI.mail.getMessage(currentAccountId, currentMailUid, currentFolder);
        if (detail) window.secxAPI.openPreview(detail);
      }}
    ];
    showContextMenuAt(appContextMenu, e.clientX, e.clientY, items);
    return;
  }
  
  if (mailItem) {
    e.preventDefault();
    const uid = mailItem.dataset.uid;
    const isStarred = starredMessages.has(uid);
    document.querySelectorAll('.mail-item').forEach(m => m.classList.remove('active'));
    mailItem.classList.add('active');
    const items = [
      { label: isStarred ? (await window.secxAPI.t('context.unstar')) : (await window.secxAPI.t('context.star')), click: () => {
        toggleStar(uid);
      }},
      { label: await window.secxAPI.t('context.preview'), click: async () => {
        const detail = await window.secxAPI.mail.getMessage(currentAccountId, uid, currentFolder);
        if (detail) window.secxAPI.openPreview(detail);
      }},
      { label: await window.secxAPI.t('context.delete'), click: async () => {
        if (!confirm(await window.secxAPI.t('confirm.deleteMail'))) return;
        try {
          await window.secxAPI.mail.deleteMessage(currentAccountId, uid);
          removeMessageFromList(uid);
          document.getElementById('mailContent').innerHTML = '';
        } catch (err) { alert((await window.secxAPI.t('mail.deleteFailed')) + '：' + err.message); }
      }},
      { label: await window.secxAPI.t('context.move'), click: () => {
        const folders = document.getElementById('folderTree');
        if (!folders) return;
        const moveItems = [];
        Array.from(folders.children).forEach(f => {
          const fname = f.dataset.path;
          if (fname && fname !== currentFolder) {
            moveItems.push({ label: f.textContent.trim(), click: async () => {
              try {
                await window.secxAPI.mail.moveMessage(currentAccountId, uid, fname);
                removeMessageFromList(uid);
              } catch (err) { alert((await window.secxAPI.t('mail.moveFailed')) + '：' + err.message); }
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
      { label: await window.secxAPI.t('context.deleteAccount'), click: async () => {
        if (!confirm(await window.secxAPI.t('confirm.deleteAccount'))) return;
        try {
          await window.secxAPI.mail.removeAccount(accountId);
          await loadAccounts();
        } catch (err) { alert((await window.secxAPI.t('mail.deleteFailed')) + '：' + err.message); }
      }}
    ];
    showContextMenuAt(appContextMenu, e.clientX, e.clientY, items);
    return;
  }
  
  const anchor = target.closest && target.closest('a');
  const hasSelection = String(window.getSelection()).trim().length > 0;
  const items = [];
  
  if (anchor && anchor.href) {
    items.push({ label: await window.secxAPI.t('context.openInBrowser'), click: () => openExternalLink(anchor.href) });
    items.push({ label: await window.secxAPI.t('context.copyLink'), click: () => copyToClipboard(anchor.href) });
  }
  items.push({ label: await window.secxAPI.t('common.copy'), disabled: !hasSelection, click: async () => { const s = String(window.getSelection()); await copyToClipboard(s); } });
  items.push({ label: await window.secxAPI.t('common.paste'), click: pasteFromClipboardIntoActive });
  items.push({ label: await window.secxAPI.t('common.selectAll'), click: () => document.execCommand('selectAll') });

  e.preventDefault();
  showContextMenuAt(appContextMenu, e.clientX, e.clientY, items);
});

document.addEventListener('DOMContentLoaded', async () => {
  const [config] = await Promise.all([window.secxAPI.getConfig(), loadI18nCache()]);
  configCache = config;
  currentPageSize = config.general.mailPageSize || 50;
  currentTheme = config.general.theme || 'system';
  
  await loadStarred();
  applyTheme(currentTheme);
  await applyI18n();
  await loadAccounts();
  bindEvents();
  loadSettingsValues();
  setupAttachmentDownload();
  
  window.secxAPI.onI18nChanged(async () => {
    await loadI18nCache();
    applyI18n();
  });
  window.secxAPI.onThemeChanged(async () => {
    configCache = await window.secxAPI.getConfig();
    currentTheme = configCache.general.theme || 'system';
    applyTheme(currentTheme);
    if (currentMailUid) {
      loadMessageDetail(currentMailUid);
    }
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
  const elements = Array.from(document.querySelectorAll('[data-i18n]'));
  elements.forEach(el => {
    const key = el.getAttribute('data-i18n');
    const fallbackText = el.textContent.trim();
    const translated = $t(key);
    el.textContent = translated === key ? fallbackText : translated;
  });

  const titleElements = Array.from(document.querySelectorAll('[data-i18n-title]'));
  titleElements.forEach(el => {
    const key = el.getAttribute('data-i18n-title');
    const fallbackTitle = el.getAttribute('title') || '';
    const translated = $t(key);
    el.setAttribute('title', translated === key ? fallbackTitle : translated);
  });

  document.title = $t('appName');
  document.getElementById('appTitle').textContent = $t('appName');
}

function loadSettingsValues() {
  const applyConfig = (config) => {
    document.getElementById('settingLanguage').value = config.general.language || 'system';
    document.getElementById('settingTheme').value = config.general.theme || 'system';
    document.getElementById('settingAutoRefresh').checked = config.general.autoRefresh !== false;
    document.getElementById('settingRefreshInterval').value = config.general.refreshInterval || 300;
    document.getElementById('settingMailPageSize').value = config.general.mailPageSize || 30;
    document.getElementById('settingMailto').checked = config.general.mailtoEnabled || false;
    document.getElementById('settingEncryptCred').checked = config.security.encryptCredentials !== false;
    document.getElementById('settingMicrosoftSSL').checked = config.security.microsoftLoginSSL || false;
    document.getElementById('settingMailJS').checked = config.security.allowMailJavaScript || false;
    document.getElementById('settingUserDataPath').value = config.general.userDataPath || '';
  };
  if (configCache) {
    applyConfig(configCache);
  } else {
    window.secxAPI.getConfig().then(applyConfig);
  }
}

function bindEvents() {
  // 账户栏收缩/展开
  let accountsExpanded = true;
  document.getElementById('btnToggleAccounts').addEventListener('click', () => {
    accountsExpanded = !accountsExpanded;
    const list = document.getElementById('accountList');
    const icon = document.querySelector('#btnToggleAccounts img');
    if (accountsExpanded) {
      list.style.display = '';
      icon.style.transform = 'rotate(0deg)';
    } else {
      list.style.display = 'none';
      icon.style.transform = 'rotate(-90deg)';
    }
  });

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

let loginCancelled = false;

  // 使用事件委托处理取消按钮
  document.getElementById('tabQuick').addEventListener('click', (e) => {
    if (e.target.id === 'btnCancelMicrosoft' || e.target.id === 'btnCancelGmail') {
      loginCancelled = true;
    }
  });

  async function handleMicrosoftLogin() {
    const area = document.getElementById('microsoftLoginArea');
    const gmailArea = document.getElementById('gmailLoginArea');
    const customTab = document.getElementById('tabCustom');
    const originalContent = area.innerHTML;
    const gmailOriginal = gmailArea.innerHTML;
    
    loginCancelled = false;
    area.innerHTML = `<div style="display:flex;align-items:center;gap:10px;padding:12px 0;"><span>${await window.secxAPI.t('login.microsoftLogging')}</span><button id="btnCancelMicrosoft" class="secondary-btn" style="margin-left:auto;">${await window.secxAPI.t('common.cancel')}</button></div>`;
    gmailArea.style.visibility = 'hidden';
    customTab.style.visibility = 'hidden';
    
    try {
      const result = await window.secxAPI.mail.startMicrosoftLogin();
      if (loginCancelled) {
        document.getElementById('accountModal').classList.add('hidden');
        return;
      }
      if (result.success) {
        await loadAccounts();
        document.getElementById('accountModal').classList.add('hidden');
      }
    } catch (e) {
      if (!loginCancelled) alert((await window.secxAPI.t('mail.loginFailed')) + '：' + e.message);
    } finally {
      area.innerHTML = originalContent;
      gmailArea.style.visibility = '';
      customTab.style.visibility = '';
      document.getElementById('btnMicrosoftLogin').addEventListener('click', handleMicrosoftLogin);
    }
  }
  
  async function handleGmailLogin() {
    const area = document.getElementById('gmailLoginArea');
    const microsoftArea = document.getElementById('microsoftLoginArea');
    const customTab = document.getElementById('tabCustom');
    const originalContent = area.innerHTML;
    const microsoftOriginal = microsoftArea.innerHTML;
    
    loginCancelled = false;
    area.innerHTML = `<div style="display:flex;align-items:center;gap:10px;padding:12px 0;"><span>${await window.secxAPI.t('login.gmailLogging')}</span><button id="btnCancelGmail" class="secondary-btn" style="margin-left:auto;">${await window.secxAPI.t('common.cancel')}</button></div>`;
    microsoftArea.style.visibility = 'hidden';
    customTab.style.visibility = 'hidden';
    
    try {
      const result = await window.secxAPI.mail.startGmailLogin();
      if (loginCancelled) {
        document.getElementById('accountModal').classList.add('hidden');
        return;
      }
      if (result.success) {
        await loadAccounts();
        document.getElementById('accountModal').classList.add('hidden');
      }
    } catch (e) {
      if (!loginCancelled) alert((await window.secxAPI.t('mail.loginFailed')) + '：' + e.message);
    } finally {
      area.innerHTML = originalContent;
      microsoftArea.style.visibility = '';
      customTab.style.visibility = '';
      document.getElementById('btnGmailLogin').addEventListener('click', handleGmailLogin);
    }
  }

  document.getElementById('btnMicrosoftLogin').addEventListener('click', handleMicrosoftLogin);
  document.getElementById('btnGmailLogin').addEventListener('click', handleGmailLogin);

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

  // 搜索
  let searchTimeout;
  document.getElementById('btnToggleSearch').addEventListener('click', () => {
    const box = document.getElementById('searchBox');
    const input = document.getElementById('searchInput');
    if (box.style.display === 'none') {
      box.style.display = '';
      input.focus();
    } else {
      box.style.display = 'none';
      searchQuery = '';
      input.value = '';
      filterMessages('');
    }
  });
  document.getElementById('searchInput').addEventListener('input', (e) => {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
      searchQuery = e.target.value.trim().toLowerCase();
      filterMessages(searchQuery);
    }, 200);
  });
  document.getElementById('btnClearSearch').addEventListener('click', () => {
    const input = document.getElementById('searchInput');
    searchQuery = '';
    input.value = '';
    filterMessages('');
    document.getElementById('searchBox').style.display = 'none';
  });

  // 键盘快捷键
  document.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable) return;
    if (e.ctrlKey && e.key === 'f') {
      e.preventDefault();
      const box = document.getElementById('searchBox');
      box.style.display = '';
      document.getElementById('searchInput').focus();
    }
    if (e.ctrlKey && e.key === 'n') {
      e.preventDefault();
      document.getElementById('btnCompose').click();
    }
    if (e.key === 'F5' || (e.ctrlKey && e.key === 'r')) {
      e.preventDefault();
      loadMessages();
    }
    if (e.key === 'Delete' && currentMailUid) {
      e.preventDefault();
      document.getElementById('btnDelete').click();
    }
  });

  function createSquireEditor() {
    const editor = new Squire(document.getElementById('composeBody'), {
      blockTag: 'DIV',
      sanitizeToDOMFragment: (html) => {
        const frag = document.createDocumentFragment();
        const div = document.createElement('div');
        div.innerHTML = html;
        while (div.firstChild) {
          frag.appendChild(div.firstChild);
        }
        return frag;
      },
      tagAttributes: {
        blockquote: { style: 'border-left: 2px solid #ccc; padding-left: 8px; color: #666;' }
      }
    });
    editor.addEventListener('pathChange', () => {
      updateToolbarState();
    });
    return editor;
  }

  document.getElementById('btnCompose').addEventListener('click', async () => {
    pendingAttachments = [];
    renderAttachments();
    document.getElementById('composeTo').value = '';
    document.getElementById('composeSubject').value = '';
    try {
      if (!squireEditor) {
        squireEditor = createSquireEditor();
      } else {
        squireEditor.setHTML('');
      }
      updateToolbarState();
    } catch (e) {
      console.error('Squire init failed:', e);
      alert((await window.secxAPI.t('editor.initFailed')) + '：' + e.message);
      return;
    }
    document.getElementById('composeModal').classList.remove('hidden');
  });

  // 更新工具栏按钮激活状态
  function updateToolbarState() {
    if (!squireEditor) return;
    const path = squireEditor.getPath();
    const parts = path.split('>');
    const tagMap = {
      bold: 'B', italic: 'I', underline: 'U', strikeThrough: 'S',
      insertUnorderedList: 'UL', insertOrderedList: 'OL', code: 'CODE',
      increaseQuote: 'BLOCKQUOTE', subscript: 'SUB', superscript: 'SUP'
    };
    document.querySelectorAll('.toolbar-btn[data-command]').forEach(btn => {
      const cmd = btn.dataset.command;
      const tag = tagMap[cmd];
      if (tag && parts.includes(tag)) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });
  }

  // 切换格式（先检查当前状态，再决定添加/移除）
  function toggleFormat(cmd) {
    const path = squireEditor.getPath();
    const parts = path.split('>');
    const tagMap = {
      bold: 'B', italic: 'I', underline: 'U', strikeThrough: 'S',
      code: 'CODE', subscript: 'SUB', superscript: 'SUP'
    };
    const removeMap = {
      bold: 'removeBold', italic: 'removeItalic', underline: 'removeUnderline',
      strikeThrough: 'removeStrikethrough', code: 'removeCode',
      subscript: 'removeSubscript', superscript: 'removeSuperscript'
    };
    const tag = tagMap[cmd];
    if (tag && parts.includes(tag)) {
      squireEditor[removeMap[cmd]]();
    } else {
      squireEditor[cmd]();
    }
  }

  // 编辑器工具栏
  document.querySelectorAll('.toolbar-btn[data-command]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      if (!squireEditor) return;
      const cmd = btn.dataset.command;
      switch (cmd) {
        case 'bold': case 'italic': case 'underline': case 'strikeThrough':
        case 'code': case 'subscript': case 'superscript':
          toggleFormat(cmd);
          break;
        case 'justifyLeft': squireEditor.setTextAlignment('left'); break;
        case 'justifyCenter': squireEditor.setTextAlignment('center'); break;
        case 'justifyRight': squireEditor.setTextAlignment('right'); break;
        case 'insertUnorderedList': squireEditor.makeUnorderedList(); break;
        case 'insertOrderedList': squireEditor.makeOrderedList(); break;
        case 'increaseQuote': squireEditor.increaseQuoteLevel(); break;
        case 'decreaseQuote': squireEditor.decreaseQuoteLevel(); break;
        case 'foreColor': {
          const c = prompt(await window.secxAPI.t('editor.foreColorPrompt'), '#000000');
          if (c) squireEditor.setTextColour(c);
          break;
        }
        case 'hiliteColor': {
          const c = prompt(await window.secxAPI.t('editor.hiliteColorPrompt'), '#ffff00');
          if (c) squireEditor.setHighlightColour(c);
          break;
        }
        case 'insertHR': squireEditor.insertHTML('<hr>'); break;
        case 'removeFormat': squireEditor.removeAllFormatting(); break;
      }
      squireEditor.focus();
      updateToolbarState();
    });
  });

  document.getElementById('btnInsertLink').addEventListener('click', async () => {
    const url = prompt(await window.secxAPI.t('editor.linkPrompt'), 'https://');
    if (url && squireEditor) {
      squireEditor.makeLink(url);
      squireEditor.focus();
    }
  });

  document.getElementById('btnInsertImage').addEventListener('click', async () => {
    const files = await window.secxAPI.selectFiles();
    if (files && files.length > 0 && squireEditor) {
      const content = await window.secxAPI.readFile(files[0]);
      if (content) {
        const ext = files[0].split('.').pop().toLowerCase();
        const mimeMap = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
        const mime = mimeMap[ext] || 'image/png';
        const imgSrc = `data:${mime};base64,${content}`;
        squireEditor.insertImage(imgSrc);
        squireEditor.focus();
      }
    }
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
    console.log('btnSendMail clicked');
    if (!currentAccountId) { alert(await window.secxAPI.t('mail.selectAccount')); return; }
    const to = document.getElementById('composeTo').value.trim();
    const subject = document.getElementById('composeSubject').value;
    const body = squireEditor ? squireEditor.getHTML() : '';
    
    console.log('to:', to, 'subject:', subject, 'body:', body);
    
    if (!to) { alert(await window.secxAPI.t('mail.noRecipient')); return; }
    
    const btn = document.getElementById('btnSendMail');
    const btnOriginalHTML = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = await window.secxAPI.t('mail.sending');
    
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
      console.log('Sending mail:', mail);
      await window.secxAPI.mail.sendMail(currentAccountId, mail);
      alert(await window.secxAPI.t('mail.sendSuccess'));
      document.getElementById('composeModal').classList.add('hidden');
      pendingAttachments = [];
    } catch (e) {
      console.error('Send failed:', e);
      alert((await window.secxAPI.t('mail.sendFailed')) + '：' + e.message);
    } finally {
      btn.disabled = false;
      btn.innerHTML = btnOriginalHTML;
    }
  });

  document.getElementById('btnCancelSend').addEventListener('click', () => {
    closeComposeModal();
  });

  document.getElementById('btnDelete').addEventListener('click', async () => {
    const selected = document.querySelector('.mail-item.active');
    if (!selected) return;
    const uid = selected.dataset.uid;
    if (!confirm(await window.secxAPI.t('confirm.deleteMail'))) return;
    try {
      await window.secxAPI.mail.deleteMessage(currentAccountId, uid);
      removeMessageFromList(uid);
      document.getElementById('mailContent').innerHTML = '';
    } catch (e) {
      alert((await window.secxAPI.t('mail.deleteFailed')) + '：' + e.message);
    }
  });

  document.getElementById('btnStar').addEventListener('click', () => {
    if (!currentMailUid) return;
    toggleStar(currentMailUid);
  });

  document.getElementById('btnMove').addEventListener('click', async () => {
    const selected = document.querySelector('.mail-item.active');
    if (!selected) { alert(await window.secxAPI.t('mail.selectMail')); return; }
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
      alert((await window.secxAPI.t('mail.moveLoadFailed')) + '：' + e.message);
    }
  });

  document.getElementById('btnReply').addEventListener('click', async () => {
    const selected = document.querySelector('.mail-item.active');
    if (!selected) return;
    const uid = selected.dataset.uid;
    try {
      const msg = await window.secxAPI.mail.getMessage(currentAccountId, uid);
      const fromAddress = typeof msg.from === 'string' ? msg.from : (msg.from?.[0]?.address || '');
      document.getElementById('composeTo').value = fromAddress;
      document.getElementById('composeSubject').value = 'Re: ' + (msg.subject || '');
      if (!squireEditor) {
        squireEditor = createSquireEditor();
      }
      squireEditor.setHTML('<br><br><blockquote style="border-left:2px solid #ccc;padding-left:8px;color:#666;">' + (msg.html || msg.text || '') + '</blockquote>');
      updateToolbarState();
      document.getElementById('composeModal').classList.remove('hidden');
    } catch (e) {
      alert((await window.secxAPI.t('mail.loadFailed')) + '：' + e.message);
    }
  });

  document.getElementById('btnForward').addEventListener('click', async () => {
    const selected = document.querySelector('.mail-item.active');
    if (!selected) return;
    const uid = selected.dataset.uid;
    try {
      const msg = await window.secxAPI.mail.getMessage(currentAccountId, uid);
      document.getElementById('composeTo').value = '';
      document.getElementById('composeSubject').value = 'Fwd: ' + (msg.subject || '');
      if (!squireEditor) {
        squireEditor = createSquireEditor();
      }
      squireEditor.setHTML('<br><br><blockquote style="border-left:2px solid #ccc;padding-left:8px;color:#666;">' + (msg.html || msg.text || '') + '</blockquote>');
      updateToolbarState();
      document.getElementById('composeModal').classList.remove('hidden');
    } catch (e) {
      alert((await window.secxAPI.t('mail.loadFailed')) + '：' + e.message);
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
      removeMessageFromList(uid);
      document.getElementById('mailContent').innerHTML = '';
    } catch (e) {
      alert((await window.secxAPI.t('mail.moveFailed')) + '：' + e.message);
    }
  });

  document.getElementById('btnSettings').addEventListener('click', () => {
    loadSettingsValues();
    document.getElementById('settingsPanel').classList.remove('hidden');
  });

  document.getElementById('btnCloseSettings').addEventListener('click', () => {
    document.getElementById('settingsPanel').classList.add('hidden');
    loadSettingsValues();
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
      'security.encryptCredentials': document.getElementById('settingEncryptCred').checked,
      'security.microsoftLoginSSL': document.getElementById('settingMicrosoftSSL').checked,
      'security.allowMailJavaScript': document.getElementById('settingMailJS').checked,
      'general.userDataPath': document.getElementById('settingUserDataPath').value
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
  document.getElementById('btnCloseAboutHeader').addEventListener('click', () => {
    document.getElementById('aboutModal').classList.add('hidden');
  });
  document.getElementById('btnCloseAbout').addEventListener('click', () => {
    document.getElementById('aboutModal').classList.add('hidden');
  });
  document.getElementById('linkRelease').addEventListener('click', (e) => {
    e.preventDefault();
    window.secxAPI.openExternal('https://github.com/ASimpUsr/SimpleEmailClientNEXT/releases');
  });

  document.getElementById('btnSelectUserDataPath').addEventListener('click', async () => {
    try {
      const folder = await window.secxAPI.selectFolder();
      if (folder) document.getElementById('settingUserDataPath').value = folder;
    } catch (e) { /* ignore */ }
  });

  document.getElementById('btnCloseCompose').addEventListener('click', () => {
    closeComposeModal();
  });

  // Esc 关闭弹窗 / 设置面板
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const panelIds = ['settingsPanel', 'accountModal', 'composeModal', 'aboutModal', 'moveModal'];
    for (const id of panelIds) {
      const el = document.getElementById(id);
      if (!el.classList.contains('hidden')) {
        if (id === 'composeModal') { closeComposeModal(); e.preventDefault(); break; }
        el.classList.add('hidden');
        if (id === 'settingsPanel') loadSettingsValues();
        e.preventDefault();
        break;
      }
    }
  });

  // 点击遮罩关闭弹窗
  document.getElementById('settingsPanel').addEventListener('click', function(e) {
    if (e.target === this) { this.classList.add('hidden'); loadSettingsValues(); }
  });
  document.getElementById('accountModal').addEventListener('click', function(e) {
    if (e.target === this) this.classList.add('hidden');
  });
  document.getElementById('aboutModal').addEventListener('click', function(e) {
    if (e.target === this) this.classList.add('hidden');
  });
  document.getElementById('moveModal').addEventListener('click', function(e) {
    if (e.target === this) this.classList.add('hidden');
  });
}

function hasComposeContent() {
  const hasBody = squireEditor && squireEditor.getHTML().replace(/<[^>]*>/g, '').trim().length > 0;
  const hasSubject = !!document.getElementById('composeSubject').value.trim();
  const hasRecipient = !!document.getElementById('composeTo').value.trim();
  return hasBody || hasSubject || hasRecipient || pendingAttachments.length > 0;
}

async function closeComposeModal() {
  if (hasComposeContent()) {
    const confirmed = confirm(await window.secxAPI.t('compose.closeConfirm') || '确定放弃当前编辑的邮件？');
    if (!confirmed) return;
  }
  document.getElementById('composeModal').classList.add('hidden');
  pendingAttachments = [];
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

function removeMessageFromList(uid) {
  currentMessages = currentMessages.filter(m => m.uid !== uid);
  pageCache.forEach((messages, page) => {
    pageCache.set(page, messages.filter(m => m.uid !== uid));
  });
  currentMailUid = null;
  updateStarIcon();
  renderMessages(currentMessages);
  renderPagination();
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
    list.innerHTML = `<div style="padding:20px;color:#d13438;">${await window.secxAPI.t('error.loadFailed')}：${e.message}</div>`;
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
  const frag = document.createDocumentFragment();

  messages.forEach(msg => {
    const div = document.createElement('div');
    div.className = 'mail-item';
    const isStarred = starredMessages.has(msg.uid);
    if (isStarred) div.classList.add('starred');
    div.dataset.uid = msg.uid;

    const fromEl = document.createElement('div');
    fromEl.className = 'from';
    fromEl.textContent = (isStarred ? '⭐ ' : '') + (msg.from || noSenderText);

    const subjectEl = document.createElement('div');
    subjectEl.className = 'subject';
    subjectEl.textContent = msg.subject || noSubjectText;

    const dateEl = document.createElement('div');
    dateEl.className = 'date';
    dateEl.textContent = msg.date || '';

    div.appendChild(fromEl);
    div.appendChild(subjectEl);
    div.appendChild(dateEl);
    frag.appendChild(div);
  });

  list.appendChild(frag);

  list.onclick = function(e) {
    const item = e.target.closest('.mail-item');
    if (!item) return;
    document.querySelectorAll('.mail-item').forEach(m => m.classList.remove('active'));
    item.classList.add('active');
    selectedMessage = messages.find(m => m.uid === item.dataset.uid);
    if (selectedMessage) loadMessageDetail(selectedMessage.uid);
  };

  list.ondblclick = async function(e) {
    const item = e.target.closest('.mail-item');
    if (!item) return;
    const uid = item.dataset.uid;
    const detail = await window.secxAPI.mail.getMessage(currentAccountId, uid, currentFolder);
    if (!detail) {
      alert(await window.secxAPI.t('mail.detailFailed'));
      return;
    }
    window.secxAPI.openPreview(detail);
  };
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

let activeLoadUid = null;

async function loadMessageDetail(uid) {
  currentMailUid = uid;
  activeLoadUid = uid;
  updateStarIcon();

  const contentEl = document.getElementById('mailContent');
  const subjectEl = document.getElementById('mailSubject');
  const fromEl = document.getElementById('mailFrom');
  const dateEl = document.getElementById('mailDate');

  const cached = messageCache.get(uid);
  if (cached) {
    if (activeLoadUid !== uid) return;
    renderMessageDetail(cached, contentEl, subjectEl, fromEl, dateEl);
    return;
  }

  subjectEl.textContent = $t('common.loading');
  fromEl.textContent = '';
  dateEl.textContent = '';
  contentEl.innerHTML = `<div class="mail-loading"></div>`;

  try {
    const msg = await window.secxAPI.mail.getMessage(currentAccountId, uid, currentFolder);
    messageCache.set(uid, msg);
    if (activeLoadUid !== uid) return;
    console.log('Mail detail loaded, attachments:', msg.attachments);
    renderMessageDetail(msg, contentEl, subjectEl, fromEl, dateEl);
  } catch (e) {
    if (activeLoadUid !== uid) return;
    contentEl.innerHTML = `<div style="padding:20px;color:#d13438;">${$t('error.previewFailed')}: ${e.message}</div>`;
  }
}

function renderMessageDetail(msg, contentEl, subjectEl, fromEl, dateEl) {
  subjectEl.textContent = msg.subject || '';
  fromEl.textContent = msg.from || '';
  dateEl.textContent = msg.date || '';

  let attachmentsHtml = '';
  if (msg.attachments && msg.attachments.length > 0) {
    attachmentsHtml = `<div class="attachments" style="margin-bottom:12px;"><strong>${$t('mail.attachmentsCount')}:</strong><ul style="list-style:none;padding:0;margin:4px 0;">`;
    msg.attachments.forEach((att, idx) => {
      attachmentsHtml += `<li style="padding:4px 0;"><a href="#" class="attachment-link" data-index="${idx}" onclick="return false;" style="color:#0066cc;cursor:pointer;text-decoration:underline;">📎 ${escapeHtml(att.filename)} (${formatSize(att.size)})</a></li>`;
    });
    attachmentsHtml += '</ul></div>';
  }

  const iframe = document.createElement('iframe');
  const cfg = configCache || {};
  iframe.sandbox = (cfg.security && cfg.security.allowMailJavaScript) ? 'allow-same-origin' : '';
  iframe.style.width = '100%';
  iframe.style.height = 'calc(100% - 20px)';
  iframe.style.border = 'none';
  iframe.addEventListener('contextmenu', e => e.preventDefault());

  const body = msg.html || msg.text || `<p>${$t('common.noContent')}</p>`;
  const isDark = document.body.classList.contains('dark');
  const bgColor = isDark ? '#1e1e20' : '#fff';
  const textColor = isDark ? '#e0e0e0' : '#333';
  const linkColor = isDark ? '#4da6ff' : '#0066cc';

  const doc = `<!DOCTYPE html><html><head><meta charset="UTF-8"><base target="_blank"><style>
    body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;margin:0;padding:16px;word-wrap:break-word;background:${bgColor};color:${textColor};}
    img{max-width:100%;}
    a{color:${linkColor};}
  </style></head><body>${body}</body></html>`;
  iframe.srcdoc = doc;
  contentEl.innerHTML = attachmentsHtml;
  contentEl.appendChild(iframe);
}

function getAttachmentSender() {
  const from = document.getElementById('mailFrom').textContent;
  const match = from.match(/<?([^>\s]+@[^>\s]+)>?/);
  return match ? match[1] : from || '';
}

async function resolveAttachmentContent(att) {
  if (att.content) return att;
  const msg = messageCache.get(currentMailUid);
  const result = await window.secxAPI.mail.getAttachmentContent(currentAccountId, msg.uid, att.id);
  if (result && result.content) {
    const full = { ...att, content: result.content, contentType: result.contentType };
    const idx = msg.attachments.findIndex(a => a === att);
    if (idx >= 0) msg.attachments[idx] = full;
    return full;
  }
  return null;
}

function setupAttachmentDownload() {
  const contentEl = document.getElementById('mailContent');

  function cleanupProgress(link, originalText, listener) {
    if (listener) listener();
    const bar = link.parentNode?.querySelector('.attachment-progress');
    if (bar) bar.remove();
    link.textContent = originalText;
  }

  contentEl.addEventListener('click', async (e) => {
    const link = e.target.closest('.attachment-link');
    if (!link) return;
    e.preventDefault();
    const idx = parseInt(link.dataset.index);

    const msg = messageCache.get(currentMailUid);
    let att = msg ? msg.attachments[idx] : null;
    if (!att) return;

    const originalText = link.textContent;
    const sender = getAttachmentSender();

    const progressBar = document.createElement('div');
    progressBar.className = 'attachment-progress';
    link.parentNode.appendChild(progressBar);

    const unsub = window.secxAPI.onAttachmentProgress((data) => {
      if (data.id === att.id) {
        progressBar.style.width = data.progress + '%';
        link.textContent = originalText + ' (' + data.progress + '%)';
      }
    });

    try {
      const cache = await window.secxAPI.checkAttachmentCache({ filename: att.filename, sender });
      if (cache.cached) {
        window.secxAPI.autoDownloadAttachment({ filename: att.filename, sender, content: '' });
        cleanupProgress(link, originalText, unsub);
        return;
      }

      att = await resolveAttachmentContent(att);
      if (!att) throw new Error('无法获取附件');
      const result = await window.secxAPI.autoDownloadAttachment({ ...att, sender });
      if (result.error) {
        alert($t('mail.downloadFailed') + ': ' + result.error);
      }
    } catch (err) {
      alert($t('mail.downloadFailed') + ': ' + err.message);
    }
    setTimeout(() => cleanupProgress(link, originalText, unsub), 1500);
  });

  contentEl.addEventListener('contextmenu', async (e) => {
    const link = e.target.closest('.attachment-link');
    if (!link) return;
    e.preventDefault();
    const idx = parseInt(link.dataset.index);

    const msg = messageCache.get(currentMailUid);
    const att = msg ? msg.attachments[idx] : null;
    if (!att) return;

    const menu = document.createElement('div');
    menu.className = 'context-menu';
    menu.style.cssText = 'position:fixed;z-index:9999;background:#fff;border:1px solid #ccc;border-radius:6px;box-shadow:0 4px 16px rgba(0,0,0,0.15);padding:4px 0;min-width:150px;';
    menu.style.left = e.clientX + 'px';
    menu.style.top = e.clientY + 'px';

    const tOpenFolder = $t('attachment.openFolder');
    const tSaveAs = $t('attachment.saveAs');

    const items = [
      { text: tOpenFolder, action: async () => { await window.secxAPI.openAttachmentFolder({ ...att, sender: getAttachmentSender() }); } },
      { text: tSaveAs, action: async () => {
        const full = await resolveAttachmentContent(att);
        if (full) await window.secxAPI.saveAttachmentAs({ ...full, sender: getAttachmentSender() });
      } }
    ];

    items.forEach(item => {
      const div = document.createElement('div');
      div.className = 'context-menu-item';
      div.style.cssText = 'padding:8px 16px;cursor:pointer;font-size:13px;';
      div.textContent = item.text;
      div.addEventListener('mouseenter', () => { div.style.background = '#f0f0f0'; });
      div.addEventListener('mouseleave', () => { div.style.background = ''; });
      div.addEventListener('click', () => { item.action(); closeContextMenu(); });
      menu.appendChild(div);
    });

    document.body.appendChild(menu);
    closeContextMenu = () => { if (menu.parentNode) menu.remove(); };
    document.addEventListener('click', closeContextMenu, { once: true });
    document.addEventListener('contextmenu', closeContextMenu, { once: true });
  });
}

let closeContextMenu = () => {};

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

// 本地搜索过滤
function filterMessages(query) {
  if (!query) {
    renderMessages(currentMessages);
    return;
  }
  const filtered = currentMessages.filter(msg => {
    const from = (msg.from || '').toLowerCase();
    const subject = (msg.subject || '').toLowerCase();
    return from.includes(query) || subject.includes(query);
  });
  renderMessages(filtered);
}
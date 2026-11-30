(function () {
  'use strict';

  // 非响应式的模块级状态（避免 Vue proxy 影响大对象/Map 性能）
  let squireEditor = null;
  let activeLoadUid = null;
  let refreshTimer = null;
  let loginCancelled = false;
  let modalDownOnBackdrop = false;

  // 清理 Electron IPC 错误前缀，返回友好的错误信息
  function cleanIpcError(e) {
    const msg = e && e.message ? e.message : String(e || '');
    return msg.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '');
  }

  // HTML 转义，避免插入链接时注入恶意内容
  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // 将正文中的 data: URL 图片提取为内联附件，并替换为 cid 引用
  // 采用字符串正则替换而非 DOM 解析，避免设置 img.src 时触发 cid: 加载请求
  function extractInlineImages(html) {
    const images = [];
    const source = html || '';
    let idx = 0;
    const result = source.replace(
      /src=(["']?)data:(image\/[a-zA-Z0-9.+-]+);base64,([^"'\s>]+)\1/gi,
      (full, quote, mime, content) => {
        const subtype = (mime.split('/')[1] || 'png')
          .replace('jpeg', 'jpg')
          .replace('svg+xml', 'svg');
        const cid = `inline${idx}@secx`;
        images.push({ cid, mime, content, filename: `inline-${idx}.${subtype}` });
        idx++;
        return `src=${quote}cid:${cid}${quote}`;
      }
    );
    return { html: result, images };
  }

  const pageCache = new Map();
  const messageCache = new Map();
  // 缓存上限：邮件详情（含附件 base64）最占内存，限制条数防止长时间运行内存无限增长
  const PAGE_CACHE_LIMIT = 20;
  const MESSAGE_CACHE_LIMIT = 20;

  // 简单 LRU：命中时移到末尾，保证最久未访问的条目被优先淘汰
  function cacheGet(map, key) {
    if (!map.has(key)) return undefined;
    const value = map.get(key);
    map.delete(key);
    map.set(key, value);
    return value;
  }

  function cacheSet(map, key, value, limit) {
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    while (map.size > limit) {
      const oldestKey = map.keys().next().value;
      map.delete(oldestKey);
    }
  }

  const { createApp } = Vue;

  createApp({
    data() {
      return {
        i18n: null,
        config: null,

        // 账户 / 文件夹
        accounts: [],
        currentAccountId: null,
        currentFolder: 'INBOX',
        folders: [],
        accountsExpanded: true,

        // 邮件列表
        messages: [],
        currentPage: 1,
        currentPageSize: 50,
        hasMore: true,
        knownMaxPage: 1,
        offlineMode: false,
        listError: '',
        selectedUid: null,
        starred: {},
        searchQuery: '',
        searchBoxVisible: false,

        // 邮件详情
        currentMessage: null,
        currentMailUid: null,
        loadingDetail: false,
        detailError: '',
        attProgress: {},
        remoteBlocked: false,

        // 主题
        currentTheme: 'system',
        isDark: false,

        // 弹窗状态
        showSettings: false,
        settingsTab: 'general',
        showMoveModal: false,
        moveFolderList: [],
        moveFolderSelect: '',
        showAccountModal: false,
        accountTab: 'quick',
        microsoftLogging: false,
        showComposeModal: false,
        showAboutModal: false,
        aboutVersion: '',
        sending: false,

        // 设置项
        settingLanguage: 'system',
        settingTheme: 'system',
        settingAutoRefresh: true,
        settingRefreshInterval: 300,
        settingMailPageSize: 30,
        settingEncryptCred: true,
        settingMicrosoftSSL: false,
        settingMailJS: false,
        settingUserDataPath: '',
        cacheStats: { count: 0, size: 0 },

        // 添加账户表单
        inputEmail: '',
        inputPassword: '',
        inputUseSSL: false,
        inputImapServer: '',
        inputImapPort: 993,
        inputSmtpServer: '',
        inputSmtpPort: 465,

        // 写邮件
        composeTo: '',
        composeSubject: '',
        pendingAttachments: [],

        // 右键菜单
        contextMenu: { visible: false, x: 0, y: 0, items: [] },

        // 编辑器工具栏激活状态
        editorActive: {
          bold: false,
          italic: false,
          underline: false,
          strikeThrough: false,
          insertUnorderedList: false,
          insertOrderedList: false,
          code: false,
          increaseQuote: false,
          subscript: false,
          superscript: false
        }
      };
    },

    computed: {
      filteredMessages() {
        if (!this.searchQuery) return this.messages;
        const q = this.searchQuery.toLowerCase();
        return this.messages.filter((m) => {
          const from = (m.from || '').toLowerCase();
          const subject = (m.subject || '').toLowerCase();
          return from.includes(q) || subject.includes(q);
        });
      },

      currentFolderName() {
        const f = this.folders.find((f) => f.path === this.currentFolder);
        return f ? f.name : this.currentFolder;
      },

      paginationVisible() {
        const totalPages = Math.max(1, this.knownMaxPage);
        return !(totalPages <= 1 && !this.hasMore);
      },

      paginationItems() {
        const totalPages = Math.max(1, this.knownMaxPage);
        const current = Math.min(Math.max(1, this.currentPage || 1), totalPages);
        const pages = [];
        if (totalPages <= 7) {
          for (let i = 1; i <= totalPages; i++) pages.push(i);
          return pages;
        }
        // 形如 < 1 ... 9 10 11 ... >
        pages.push(1);
        if (current > 4) pages.push('ellipsis');
        const start = Math.max(2, current - 1);
        const end = Math.min(totalPages - 1, current + 1);
        for (let i = start; i <= end; i++) pages.push(i);
        if (current < totalPages - 3) pages.push('ellipsis');
        pages.push(totalPages);
        return pages;
      },

      mailHtml() {
        const msg = this.currentMessage;
        if (!msg) return '';
        let body = msg.html;
        if (!body) {
          body = '<p style="white-space:pre-wrap;">' + this.escapeHtml(msg.text || this.t('common.noContent')) + '</p>';
        }
        // 远程内容未放行时用 CSP 屏蔽（防跟踪像素/远程图片/样式）
        const csp = this.remoteBlocked && this.hasRemoteContent
          ? '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data: cid:; style-src \'unsafe-inline\'; font-src data:;">'
          : '';
        return (
          '<!DOCTYPE html><html><head><meta charset="UTF-8">' + csp + '<base target="_blank"><style>' +
          ':root{color-scheme:light;}' +
          'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;margin:0;padding:16px;word-wrap:break-word;background:#fff;color:#333;}' +
          'img{max-width:100%;}' +
          'a{color:#0066cc;}' +
          '</style></head><body>' + body + '</body></html>'
        );
      },

      hasRemoteContent() {
        const msg = this.currentMessage;
        if (!msg || !msg.html) return false;
        return /(?:src|href)\s*=\s*["']?https?:\/\//i.test(msg.html) ||
          /url\(\s*["']?https?:\/\//i.test(msg.html) ||
          /@import\s+["']https?:\/\//i.test(msg.html);
      },

      remoteBannerVisible() {
        return this.remoteBlocked && this.hasRemoteContent;
      },

      iframeSandbox() {
        const cfg = this.config || {};
        // allow-popups：让邮件里的 target=_blank 链接能触发，主进程 setWindowOpenHandler 会强制转系统浏览器
        // 允许 JS 时只加 allow-scripts，绝不加 allow-same-origin（保持 opaque origin 隔离，防 sandbox 逃逸）
        return cfg.security && cfg.security.allowMailJavaScript
          ? 'allow-popups allow-scripts'
          : 'allow-popups';
      },

      linkColor() {
        return this.isDark ? '#4da6ff' : '#0066cc';
      },

      editorButtons() {
        return [
          { cmd: 'bold', icon: 'assets/bold.svg', title: 'editor.bold' },
          { cmd: 'italic', icon: 'assets/italic.svg', title: 'editor.italic' },
          { cmd: 'underline', icon: 'assets/underline.svg', title: 'editor.underline' },
          { cmd: 'strikeThrough', icon: 'assets/strikethrough.svg', title: 'editor.strikeThrough' },
          { sep: true },
          { cmd: 'justifyLeft', icon: 'assets/align-left.svg', title: 'editor.justifyLeft' },
          { cmd: 'justifyCenter', icon: 'assets/align-center.svg', title: 'editor.justifyCenter' },
          { cmd: 'justifyRight', icon: 'assets/align-right.svg', title: 'editor.justifyRight' },
          { sep: true },
          { cmd: 'insertUnorderedList', icon: 'assets/list-bullet.svg', title: 'editor.insertUnorderedList' },
          { cmd: 'insertOrderedList', icon: 'assets/list-number.svg', title: 'editor.insertOrderedList' },
          { sep: true },
          { cmd: 'subscript', icon: 'assets/subscript.svg', title: 'editor.subscript' },
          { cmd: 'superscript', icon: 'assets/superscript.svg', title: 'editor.superscript' },
          { sep: true },
          { cmd: 'foreColor', icon: 'assets/text-color.svg', title: 'editor.foreColor' },
          { cmd: 'hiliteColor', icon: 'assets/highlight.svg', title: 'editor.hiliteColor' },
          { sep: true },
          { cmd: 'insertHR', icon: 'assets/hr.svg', title: 'editor.insertHR' },
          { cmd: 'increaseQuote', icon: 'assets/indent.svg', title: 'editor.increaseQuote' },
          { cmd: 'decreaseQuote', icon: 'assets/outdent.svg', title: 'editor.decreaseQuote' },
          { cmd: 'code', icon: 'assets/code.svg', title: 'editor.code' }
        ];
      }
    },

    watch: {
      isDark: {
        immediate: true,
        handler(val) {
          document.body.classList.toggle('dark', val);
        }
      },
      inputUseSSL(val) {
        if (val) {
          if (!this.inputImapPort || this.inputImapPort === 143) this.inputImapPort = 993;
          if (!this.inputSmtpPort || this.inputSmtpPort === 25) this.inputSmtpPort = 465;
        } else {
          if (!this.inputImapPort || this.inputImapPort === 993) this.inputImapPort = 143;
          if (!this.inputSmtpPort || this.inputSmtpPort === 465) this.inputSmtpPort = 25;
        }
      }
    },

    methods: {
      // ---------- 国际化 ----------
      t(key) {
        if (!this.i18n) return key;
        const keys = key.split('.');
        let cur = this.i18n;
        for (const k of keys) {
          if (cur == null) return key;
          cur = cur[k];
        }
        return cur != null ? String(cur) : key;
      },

      // ---------- 工具 ----------
      formatSize(bytes) {
        if (bytes == null) return '0 B';
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        return (bytes / 1024 / 1024).toFixed(1) + ' MB';
      },

      escapeHtml(str) {
        return String(str == null ? '' : str)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      },

      showRemoteContent() {
        this.remoteBlocked = false;
      },

      getContentType(filename) {
        const ext = filename.split('.').pop().toLowerCase();
        const types = {
          jpg: 'image/jpeg',
          jpeg: 'image/jpeg',
          png: 'image/png',
          gif: 'image/gif',
          pdf: 'application/pdf',
          doc: 'application/msword',
          docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          xls: 'application/vnd.ms-excel',
          xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          txt: 'text/plain',
          zip: 'application/zip'
        };
        return types[ext] || 'application/octet-stream';
      },

      async openExternalLink(url) {
        if (!url) return;
        await window.secxAPI.openExternal(url);
      },

      async copyToClipboard(text) {
        if (!text) return;
        await window.secxAPI.clipboardWriteText(text);
      },

      async pasteFromClipboardIntoActive() {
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
      },

      // ---------- 主题 ----------
      applyTheme() {
        const theme = this.currentTheme;
        this.isDark =
          theme === 'dark' ||
          (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
      },

      // ---------- 星标 ----------
      async loadStarred() {
        const arr = (this.config && this.config.general && this.config.general.starredMessages) || [];
        this.starred = {};
        arr.forEach((uid) => {
          this.starred[uid] = true;
        });
      },

      saveStarred() {
        window.secxAPI.setConfig('general.starredMessages', Object.keys(this.starred));
      },

      toggleStar(uid) {
        if (!uid) return;
        if (this.starred[uid]) {
          delete this.starred[uid];
        } else {
          this.starred[uid] = true;
        }
        this.saveStarred();
      },

      // ---------- 账户 ----------
      async loadAccounts() {
        const accounts = await window.secxAPI.mail.listAccounts();
        this.accounts = accounts;
        // 凭据损坏的账户仅展示（点击时提示），不参与自动选择
        const usable = accounts.filter((a) => !a.broken);

        const stillExists = usable.some((a) => a.id === this.currentAccountId);
        if (!stillExists) {
          this.currentAccountId = null;
          this.currentFolder = 'INBOX';
          this.messages = [];
          this.currentMessage = null;
          this.currentMailUid = null;
          this.selectedUid = null;
        }

        if (usable.length > 0 && !this.currentAccountId) {
          this.selectAccount(usable[0].id);
        } else if (usable.length === 0) {
          this.folders = [];
          this.messages = [];
        }
      },

      async selectAccount(accountId) {
        const acc = this.accounts.find((a) => a.id === accountId);
        if (acc && acc.broken) {
          alert(this.t('mail.accountBroken'));
          return;
        }
        this.currentAccountId = accountId;
        await Promise.all([this.loadFolders(), this.loadMessages()]);
        this.setupAutoRefresh();
      },

      async loadFolders() {
        try {
          this.folders = await window.secxAPI.mail.listFolders(this.currentAccountId);
        } catch (e) {
          this.folders = [];
        }
      },

      selectFolder(path) {
        if (this.currentFolder === path) return;
        this.currentFolder = path;
        this.selectedUid = null;
        this.currentMessage = null;
        this.currentMailUid = null;
        this.loadMessages();
      },

      // ---------- 邮件列表 ----------
      async loadMessages() {
        if (!this.currentAccountId) return;
        const accountId = this.currentAccountId;
        const folder = this.currentFolder;
        this.currentPage = 1;
        this.messages = [];
        this.hasMore = true;
        this.pageCacheClear();
        this.knownMaxPage = 1;
        this.listError = '';

        // 启动/刷新时优先加载缓存元数据，构建在后台进行
        try {
          const cached = await window.secxAPI.mail.getCachedMessages(
            accountId,
            folder,
            this.currentPageSize
          );
          if (this.currentAccountId !== accountId || this.currentFolder !== folder) return;
          if (Array.isArray(cached) && cached.length) {
            this.messages = cached;
            pageCache.set(1, cached);
          } else {
            this.messages = [];
          }
        } catch (e) {
          if (this.currentAccountId !== accountId || this.currentFolder !== folder) return;
          this.messages = [];
        }

        // 后台拉取远程并增量更新列表
        if (this.currentAccountId !== accountId || this.currentFolder !== folder) return;
        await this.fetchPage(1);
      },

      pageCacheClear() {
        pageCache.clear();
      },

      async goToPage(pageNumber) {
        if (typeof pageNumber !== 'number' || !Number.isFinite(pageNumber)) return;
        if (pageNumber < 1) return;
        if (pageNumber > 1 && !this.hasMore && pageNumber > this.knownMaxPage) return;

        const cached = cacheGet(pageCache, pageNumber);
        if (cached) {
          this.currentPage = pageNumber;
          this.messages = cached;
          return;
        }
        await this.fetchPage(pageNumber);
      },

      async fetchPage(pageNumber) {
        const accountId = this.currentAccountId;
        const folder = this.currentFolder;
        this.listError = '';
        try {
          const result = await window.secxAPI.mail.listMessages(
            accountId,
            folder,
            pageNumber,
            this.currentPageSize
          );
          // 切换账户/文件夹后丢弃过期结果，避免串数据
          if (this.currentAccountId !== accountId || this.currentFolder !== folder) return;
          const messages = result.messages || result;

          // 与新拉取列表比对，有变化（新邮件）才更新，避免无意义刷新
          const isNewPage = this.currentPage !== pageNumber;
          const changed = isNewPage || !this.sameUidList(this.messages, messages);
          if (changed) {
            cacheSet(pageCache, pageNumber, messages, PAGE_CACHE_LIMIT);
            this.currentPage = pageNumber;
            this.messages = messages;
          }

          this.updatePagination(messages, pageNumber);
          this.offlineMode = false;
        } catch (e) {
          const msg = cleanIpcError(e);
          if (msg.includes('登录状态已失效')) {
            this.listError = msg;
          } else if (msg.includes('__ACCOUNT_BROKEN__')) {
            // 凭据损坏的账户已由主进程弹窗处理，这里静默降级，不误报登录失效
            this.listError = '';
          }
          // 无法联网：回退到缓存分页读取，保证已缓存页仍可离线浏览
          await this.loadCachedPage(accountId, folder, pageNumber);
        }
      },

      async loadCachedPage(accountId, folder, pageNumber) {
        try {
          const offset = Math.max(0, (pageNumber - 1) * this.currentPageSize);
          const cached = await window.secxAPI.mail.getCachedMessages(
            accountId,
            folder,
            this.currentPageSize,
            offset
          );
          if (this.currentAccountId !== accountId || this.currentFolder !== folder) return;
          const messages = Array.isArray(cached) ? cached : [];
          cacheSet(pageCache, pageNumber, messages, PAGE_CACHE_LIMIT);
          this.currentPage = pageNumber;
          this.messages = messages;
          this.knownMaxPage = Math.max(this.knownMaxPage, pageNumber);
          this.hasMore = messages.length >= this.currentPageSize;
          this.offlineMode = true;
        } catch (err) {
          this.offlineMode = true;
        }
      },

      sameUidList(a, b) {
        if (!Array.isArray(a) || !Array.isArray(b)) return false;
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
          if (String(a[i].uid) !== String(b[i].uid)) return false;
        }
        return true;
      },

      updatePagination(messages, pageNumber) {
        if (messages.length === 0) {
          this.hasMore = false;
          this.knownMaxPage = Math.max(1, pageNumber - 1);
        } else if (messages.length < this.currentPageSize) {
          this.hasMore = false;
          this.knownMaxPage = Math.max(this.knownMaxPage, pageNumber);
        } else {
          this.hasMore = true;
          this.knownMaxPage = Math.max(this.knownMaxPage, pageNumber);
        }
      },

      selectMessage(msg) {
        this.selectedUid = msg.uid;
        this.loadMessageDetail(msg.uid);
      },

      async openPreviewByMessage(msg) {
        const detail = await window.secxAPI.mail.getMessage(
          this.currentAccountId,
          msg.uid,
          this.currentFolder
        );
        if (!detail) {
          alert(this.t('mail.detailFailed'));
          return;
        }
        window.secxAPI.openPreview({ ...detail, accountId: this.currentAccountId });
      },

      removeMessageFromList(uid) {
        this.messages = this.messages.filter((m) => m.uid !== uid);
        pageCache.forEach((msgs, page) => {
          pageCache.set(
            page,
            msgs.filter((m) => m.uid !== uid)
          );
        });
        if (this.currentMailUid === uid) {
          this.currentMailUid = null;
          this.currentMessage = null;
        }
        if (this.selectedUid === uid) {
          this.selectedUid = null;
        }
      },

      // ---------- 邮件详情 ----------
      async loadMessageDetail(uid) {
        this.currentMailUid = uid;
        activeLoadUid = uid;
        this.detailError = '';

        const cached = cacheGet(messageCache, uid);
        if (cached) {
          if (activeLoadUid !== uid) return;
          this.currentMessage = cached;
          this.remoteBlocked = true;
          this.loadingDetail = false;
          return;
        }

        this.loadingDetail = true;
        try {
          const msg = await window.secxAPI.mail.getMessage(
            this.currentAccountId,
            uid,
            this.currentFolder
          );
          if (msg && msg.attachments) {
            msg.attachments.forEach((att, i) => {
              if (!att.id) att.id = 'att-' + i + '-' + (att.filename || 'file');
            });
          }
          cacheSet(messageCache, uid, msg, MESSAGE_CACHE_LIMIT);
          if (activeLoadUid !== uid) return;
          this.currentMessage = msg;
          this.remoteBlocked = true;
        } catch (e) {
          if (activeLoadUid !== uid) return;
          this.detailError = this.t('error.previewFailed') + ': ' + cleanIpcError(e);
        } finally {
          if (activeLoadUid === uid) {
            this.loadingDetail = false;
          }
        }
      },

      async deleteMessage(uid) {
        if (!window.confirm(this.t('confirm.deleteMail'))) return;
        try {
          await window.secxAPI.mail.deleteMessage(
            this.currentAccountId,
            uid,
            this.currentFolder
          );
          this.removeMessageFromList(uid);
        } catch (e) {
          alert(this.t('mail.deleteFailed') + '：' + cleanIpcError(e));
        }
      },

      deleteSelected() {
        if (!this.selectedUid) return;
        this.deleteMessage(this.selectedUid);
      },

      // ---------- 附件 ----------
      getAttachmentAccountId() {
        return this.currentAccountId || '';
      },

      async resolveAttachmentContent(att) {
        if (att.content) return att;
        const msg = this.currentMessage;
        if (!msg) return null;
        const result = await window.secxAPI.mail.getAttachmentContent(
          this.currentAccountId,
          msg.uid,
          att.id
        );
        if (result && result.content) {
          const full = { ...att, content: result.content, contentType: result.contentType };
          const idx = msg.attachments.findIndex((a) => a === att);
          if (idx >= 0) msg.attachments[idx] = full;
          return full;
        }
        return null;
      },

      async downloadAttachment(att) {
        const key = att.id || att.filename;
        const accountId = this.getAttachmentAccountId();
        this.attProgress[key] = 0;
        try {
          const cache = await window.secxAPI.checkAttachmentCache({ filename: att.filename, accountId });
          if (cache.cached) {
            await window.secxAPI.autoDownloadAttachment({ filename: att.filename, accountId, content: '' });
            this.attProgress[key] = 100;
            return;
          }
          const full = await this.resolveAttachmentContent(att);
          if (!full) throw new Error(this.t('mail.downloadFailed'));
          const result = await window.secxAPI.autoDownloadAttachment({ ...full, accountId });
          if (result && result.error) {
            alert(this.t('mail.downloadFailed') + ': ' + result.error);
          } else {
            this.attProgress[key] = 100;
          }
        } catch (err) {
          alert(this.t('mail.downloadFailed') + ': ' + cleanIpcError(err));
        }
      },

      onAttachmentContextMenu(e, att) {
        e.preventDefault();
        this.showContextMenuAt(e.clientX, e.clientY, [
          {
            label: this.t('attachment.openFolder'),
            action: async () => {
              await window.secxAPI.openAttachmentFolder({ ...att, accountId: this.getAttachmentAccountId() });
            }
          },
          {
            label: this.t('attachment.saveAs'),
            action: async () => {
              const full = await this.resolveAttachmentContent(att);
              if (full) await window.secxAPI.saveAttachmentAs({ ...full, accountId: this.getAttachmentAccountId() });
            }
          }
        ]);
      },

      // 邮件正文 iframe 因 sandbox 无 allow-same-origin 而跨源，无法直接监听其内部右键；
      // 右键改由主进程 context-menu 事件捕获后转发（见 init 中的 onMailIframeContextMenu）。

      // ---------- 移动邮件 ----------
      async openMoveModal() {
        if (!this.selectedUid) {
          alert(this.t('mail.selectMail'));
          return;
        }
        try {
          const folders = await window.secxAPI.mail.listFolders(this.currentAccountId);
          this.moveFolderList = folders.filter((f) => f.path !== this.currentFolder);
          this.moveFolderSelect = this.moveFolderList.length ? this.moveFolderList[0].path : '';
          this.showMoveModal = true;
        } catch (e) {
          alert(this.t('mail.moveLoadFailed') + '：' + cleanIpcError(e));
        }
      },

      async confirmMove() {
        if (!this.selectedUid || !this.moveFolderSelect) return;
        const uid = this.selectedUid;
        const dest = this.moveFolderSelect;
        try {
          await window.secxAPI.mail.moveMessage(
            this.currentAccountId,
            uid,
            this.currentFolder,
            dest
          );
          this.showMoveModal = false;
          this.removeMessageFromList(uid);
        } catch (e) {
          alert(this.t('mail.moveFailed') + '：' + cleanIpcError(e));
        }
      },

      // ---------- 回复 / 转发 ----------
      async replyMessage() {
        if (!this.selectedUid) return;
        await this.openComposeWithQuote(true);
      },

      async forwardMessage() {
        if (!this.selectedUid) return;
        await this.openComposeWithQuote(false);
      },

      async openComposeWithQuote(isReply) {
        const uid = this.selectedUid;
        try {
          const msg = await window.secxAPI.mail.getMessage(
            this.currentAccountId,
            uid,
            this.currentFolder
          );
          const fromAddress =
            typeof msg.from === 'string'
              ? msg.from
              : (msg.from && msg.from[0] && msg.from[0].address) || '';
          this.pendingAttachments = [];
          this.composeTo = isReply ? fromAddress : '';
          this.composeSubject = (isReply ? 'Re: ' : 'Fwd: ') + (msg.subject || '');
          this.showComposeModal = true;
          await this.$nextTick();
          const ed = this.ensureEditor();
          if (!ed) {
            alert(this.t('editor.initFailed'));
            return;
          }
          ed.setHTML(
            '<br><br><blockquote style="border-left:2px solid #ccc;padding-left:8px;color:#666;">' +
              (msg.html || msg.text || '') +
              '</blockquote>'
          );
          this.updateToolbarState();
        } catch (e) {
          alert(this.t('mail.loadFailed') + '：' + cleanIpcError(e));
        }
      },

      // ---------- 写邮件 ----------
      ensureEditor() {
        if (squireEditor) return squireEditor;
        const el = this.$refs.composeBody;
        if (!el) return null;
        try {
          squireEditor = new window.Squire(el, {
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
          squireEditor.addEventListener('pathChange', () => this.updateToolbarState());
          return squireEditor;
        } catch (e) {
          console.error('Squire init failed:', e);
          squireEditor = null;
          return null;
        }
      },

      async openCompose() {
        this.pendingAttachments = [];
        this.composeTo = '';
        this.composeSubject = '';
        this.showComposeModal = true;
        await this.$nextTick();
        const ed = this.ensureEditor();
        if (!ed) {
          alert(this.t('editor.initFailed'));
          return;
        }
        try {
          ed.setHTML('');
        } catch (e) {
          alert(this.t('editor.initFailed') + '：' + cleanIpcError(e));
          return;
        }
        this.updateToolbarState();
      },

      hasComposeContent() {
        const hasBody =
          squireEditor && squireEditor.getHTML().replace(/<[^>]*>/g, '').trim().length > 0;
        return (
          !!hasBody ||
          !!this.composeSubject.trim() ||
          !!this.composeTo.trim() ||
          this.pendingAttachments.length > 0
        );
      },

      onModalMouseDown(e) {
        modalDownOnBackdrop = e.target === e.currentTarget;
      },

      onModalBackdropClick() {
        if (!modalDownOnBackdrop) return;
        modalDownOnBackdrop = false;
        this.closeCompose();
      },

      closeCompose() {
        if (this.hasComposeContent()) {
          const confirmed = window.confirm(this.t('compose.closeConfirm'));
          if (!confirmed) return;
        }
        this.showComposeModal = false;
        this.pendingAttachments = [];
      },

      updateToolbarState() {
        const ed = squireEditor;
        if (!ed) return;
        const parts = ed.getPath().split('>');
        const tagMap = {
          bold: 'B',
          italic: 'I',
          underline: 'U',
          strikeThrough: 'S',
          insertUnorderedList: 'UL',
          insertOrderedList: 'OL',
          code: 'CODE',
          increaseQuote: 'BLOCKQUOTE',
          subscript: 'SUB',
          superscript: 'SUP'
        };
        for (const cmd in tagMap) {
          this.editorActive[cmd] = parts.includes(tagMap[cmd]);
        }
      },

      toggleFormat(cmd) {
        const ed = squireEditor;
        if (!ed) return;
        const parts = ed.getPath().split('>');
        const tagMap = {
          bold: 'B',
          italic: 'I',
          underline: 'U',
          strikeThrough: 'S',
          code: 'CODE',
          subscript: 'SUB',
          superscript: 'SUP'
        };
        const removeMap = {
          bold: 'removeBold',
          italic: 'removeItalic',
          underline: 'removeUnderline',
          strikeThrough: 'removeStrikethrough',
          code: 'removeCode',
          subscript: 'removeSubscript',
          superscript: 'removeSuperscript'
        };
        // Squire 实际方法名：添加删除线为 strikethrough（全小写 t），与 cmd 名不一致
        const addMap = {
          bold: 'bold',
          italic: 'italic',
          underline: 'underline',
          strikeThrough: 'strikethrough',
          code: 'code',
          subscript: 'subscript',
          superscript: 'superscript'
        };
        const tag = tagMap[cmd];
        if (tag && parts.includes(tag)) {
          ed[removeMap[cmd]]();
        } else {
          ed[addMap[cmd]]();
        }
      },

      editorCommand(cmd) {
        const ed = squireEditor;
        if (!ed) return;
        switch (cmd) {
          case 'bold':
          case 'italic':
          case 'underline':
          case 'strikeThrough':
          case 'code':
          case 'subscript':
          case 'superscript':
            this.toggleFormat(cmd);
            break;
          case 'justifyLeft':
            ed.setTextAlignment('left');
            break;
          case 'justifyCenter':
            ed.setTextAlignment('center');
            break;
          case 'justifyRight':
            ed.setTextAlignment('right');
            break;
          case 'insertUnorderedList':
            ed.makeUnorderedList();
            break;
          case 'insertOrderedList':
            ed.makeOrderedList();
            break;
          case 'increaseQuote':
            ed.increaseQuoteLevel();
            break;
          case 'decreaseQuote':
            ed.decreaseQuoteLevel();
            break;
          case 'foreColor': {
            this.pickColor('#000000', (c) => {
              if (c) ed.setTextColor(c);
              ed.focus();
              this.updateToolbarState();
            });
            return;
          }
          case 'hiliteColor': {
            this.pickColor('#ffff00', (c) => {
              if (c) ed.setHighlightColor(c);
              ed.focus();
              this.updateToolbarState();
            });
            return;
          }
          case 'insertHR':
            ed.insertHTML('<hr>');
            break;
          case 'removeFormat':
            ed.removeAllFormatting();
            ed.setTextAlignment(null);
            break;
        }
        ed.focus();
        this.updateToolbarState();
      },

      pickColor(defaultColor, callback) {
        const input = document.createElement('input');
        input.type = 'color';
        input.value = defaultColor;
        input.style.position = 'fixed';
        input.style.left = '50%';
        input.style.top = '50%';
        input.style.width = '1px';
        input.style.height = '1px';
        input.style.opacity = '0';
        input.style.pointerEvents = 'none';
        input.style.transform = 'translate(-50%, -50%)';
        document.body.appendChild(input);

        let done = false;
        const finish = (value) => {
          if (done) return;
          done = true;
          if (input.parentNode) input.parentNode.removeChild(input);
          if (value) callback(value);
        };
        input.addEventListener('change', () => finish(input.value));
        input.addEventListener('cancel', () => finish(null));
        input.click();
      },

      promptLink(urlValue, textValue, callback) {
        const overlay = document.createElement('div');
        overlay.className = 'modal';
        overlay.style.zIndex = '2000';

        const content = document.createElement('div');
        content.className = 'modal-content';

        const urlGroup = document.createElement('div');
        urlGroup.className = 'form-group';
        const urlLabel = document.createElement('label');
        urlLabel.textContent = this.t('editor.linkUrl');
        const urlInput = document.createElement('input');
        urlInput.type = 'text';
        urlInput.value = urlValue;
        urlGroup.appendChild(urlLabel);
        urlGroup.appendChild(urlInput);
        content.appendChild(urlGroup);

        const textGroup = document.createElement('div');
        textGroup.className = 'form-group';
        const textLabel = document.createElement('label');
        textLabel.textContent = this.t('editor.linkText');
        const textInput = document.createElement('input');
        textInput.type = 'text';
        textInput.value = textValue;
        textGroup.appendChild(textLabel);
        textGroup.appendChild(textInput);
        content.appendChild(textGroup);

        const actions = document.createElement('div');
        actions.className = 'modal-actions';
        const cancelBtn = document.createElement('button');
        cancelBtn.className = 'secondary-btn';
        cancelBtn.textContent = this.t('common.cancel');
        const okBtn = document.createElement('button');
        okBtn.className = 'primary-btn';
        okBtn.textContent = this.t('common.confirm');
        actions.appendChild(cancelBtn);
        actions.appendChild(okBtn);
        content.appendChild(actions);

        overlay.appendChild(content);
        document.body.appendChild(overlay);

        let done = false;
        const finish = (result) => {
          if (done) return;
          done = true;
          if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
          if (result) callback(result);
        };
        const submit = () => finish({ url: urlInput.value, text: textInput.value });
        const onKeydown = (e) => {
          if (e.key === 'Enter') submit();
          else if (e.key === 'Escape') finish(null);
        };

        cancelBtn.addEventListener('click', () => finish(null));
        overlay.addEventListener('click', (e) => {
          if (e.target === overlay) finish(null);
        });
        okBtn.addEventListener('click', submit);
        urlInput.addEventListener('keydown', onKeydown);
        textInput.addEventListener('keydown', onKeydown);

        urlInput.focus();
        urlInput.select();
      },

      insertLink() {
        const ed = squireEditor;
        if (!ed) return;
        const selectedText = String(window.getSelection ? window.getSelection() : '').trim();
        this.promptLink('https://', selectedText, (result) => {
          let url = String(result.url || '').trim();
          const text = String(result.text || '').trim();
          if (!url) return;
          // 阻止 javascript:/data:/vbscript: 等危险协议，避免富文本中的链接被用于执行脚本
          if (/^(javascript|data|vbscript):/i.test(url)) {
            url = '#';
          } else if (!/^(https?:\/\/|mailto:)/i.test(url)) {
            url = 'https://' + url;
          }
          if (text && text !== selectedText) {
            ed.insertHTML('<a href="' + escapeHtml(url) + '">' + escapeHtml(text) + '</a>');
          } else {
            ed.makeLink(url);
          }
          ed.focus();
        });
      },

      async insertImage() {
        const ed = squireEditor;
        if (!ed) return;
        const files = await window.secxAPI.selectFiles();
        if (files && files.length > 0) {
          const content = await window.secxAPI.readFile(files[0]);
          if (content) {
            const ext = files[0].split('.').pop().toLowerCase();
            const mimeMap = {
              png: 'image/png',
              jpg: 'image/jpeg',
              jpeg: 'image/jpeg',
              gif: 'image/gif',
              webp: 'image/webp',
              svg: 'image/svg+xml'
            };
            const mime = mimeMap[ext] || 'image/png';
            ed.insertImage('data:' + mime + ';base64,' + content);
            ed.focus();
          }
        }
      },

      async addAttachment() {
        const files = await window.secxAPI.selectFiles();
        if (files && files.length > 0) {
          for (const filePath of files) {
            const info = await window.secxAPI.getFileInfo(filePath);
            if (info) {
              const content = await window.secxAPI.readFile(filePath);
              if (content) {
                this.pendingAttachments.push({
                  filename: info.name,
                  path: info.path,
                  size: info.size,
                  content: content,
                  contentType: this.getContentType(info.name)
                });
              }
            }
          }
        }
      },

      removeAttachment(idx) {
        this.pendingAttachments.splice(idx, 1);
      },

      async sendMail() {
        if (!this.currentAccountId) {
          alert(this.t('mail.selectAccount'));
          return;
        }
        const to = this.composeTo.trim();
        const subject = this.composeSubject;
        const rawBody = squireEditor ? squireEditor.getHTML() : '';
        if (!to) {
          alert(this.t('mail.noRecipient'));
          return;
        }

        this.sending = true;
        const extracted = extractInlineImages(rawBody);
        const mail = {
          to,
          subject,
          body: extracted.html,
          attachments: [
            ...this.pendingAttachments.map((att) => ({
              filename: att.filename,
              content: att.content,
              contentType: att.contentType
            })),
            ...extracted.images.map((img) => ({
              filename: img.filename,
              content: img.content,
              contentType: img.mime,
              cid: img.cid
            }))
          ]
        };
        try {
          await window.secxAPI.mail.sendMail(this.currentAccountId, mail);
          alert(this.t('mail.sendSuccess'));
          this.showComposeModal = false;
          this.pendingAttachments = [];
        } catch (e) {
          console.error('Send failed:', e);
          alert(this.t('mail.sendFailed') + '：' + cleanIpcError(e));
        } finally {
          this.sending = false;
        }
      },

      // ---------- 添加账户 ----------
      openAccountModal() {
        this.showAccountModal = true;
      },

      async saveCustomAccount() {
        const account = {
          type: 'imap',
          email: this.inputEmail,
          password: this.inputPassword,
          imap: {
            host: this.inputImapServer,
            port: this.inputImapPort
          },
          smtp: {
            host: this.inputSmtpServer,
            port: this.inputSmtpPort
          }
        };
        await window.secxAPI.mail.addAccount(account);
        await this.loadAccounts();
        this.showAccountModal = false;
      },

      async startMicrosoftLogin() {
        this.microsoftLogging = true;
        loginCancelled = false;
        try {
          const result = await window.secxAPI.mail.startMicrosoftLogin();
          if (loginCancelled) {
            this.showAccountModal = false;
            return;
          }
          if (result && result.success) {
            await this.loadAccounts();
            this.showAccountModal = false;
          }
        } catch (e) {
          const cancelled = e && e.message && e.message.includes('__USER_CANCELLED__');
          if (cancelled || loginCancelled) {
            // 用户取消登录，静默处理，不显示任何提示
          } else {
            alert(this.t('mail.loginFailed') + '：' + cleanIpcError(e));
          }
        } finally {
          this.microsoftLogging = false;
        }
      },

      cancelMicrosoftLogin() {
        loginCancelled = true;
        this.microsoftLogging = false;
      },

      // ---------- 设置 ----------
      loadSettingsValues() {
        const g = (this.config && this.config.general) || {};
        const s = (this.config && this.config.security) || {};
        this.settingLanguage = g.language || 'system';
        this.settingTheme = g.theme || 'system';
        this.settingAutoRefresh = g.autoRefresh !== false;
        this.settingRefreshInterval = g.refreshInterval || 300;
        this.settingMailPageSize = g.mailPageSize || 30;
        this.settingEncryptCred = s.encryptCredentials !== false;
        this.settingMicrosoftSSL = s.microsoftLoginSSL || false;
        this.settingMailJS = s.allowMailJavaScript || false;
        this.settingUserDataPath = g.userDataPath || '';
      },

      openSettings() {
        this.loadSettingsValues();
        this.showSettings = true;
        this.loadCacheStats();
      },

      loadCacheStats() {
        window.secxAPI.mail.getCacheStats()
          .then((stats) => {
            if (stats) this.cacheStats = stats;
          })
          .catch(() => {});
      },

      async resetCache() {
        await window.secxAPI.mail.clearCache();
        await this.loadCacheStats();
      },

      closeSettings() {
        this.showSettings = false;
        this.loadSettingsValues();
      },

      async selectUserDataPath() {
        try {
          const folder = await window.secxAPI.selectFolder();
          if (folder) this.settingUserDataPath = folder;
        } catch (e) {
          // 用户取消选择
        }
      },

      async saveSettings() {
        const settings = {
          'general.language': this.settingLanguage,
          'general.theme': this.settingTheme,
          'general.autoRefresh': this.settingAutoRefresh,
          'general.refreshInterval': parseInt(this.settingRefreshInterval) || 300,
          'general.mailPageSize': parseInt(this.settingMailPageSize) || 30,
          'security.encryptCredentials': this.settingEncryptCred,
          'security.microsoftLoginSSL': this.settingMicrosoftSSL,
          'security.allowMailJavaScript': this.settingMailJS,
          'general.userDataPath': this.settingUserDataPath
        };

        for (const [key, value] of Object.entries(settings)) {
          await window.secxAPI.setConfig(key, value);
        }

        this.config = await window.secxAPI.getConfig();
        this.currentTheme = settings['general.theme'];
        this.currentPageSize = settings['general.mailPageSize'];
        this.applyTheme();
        this.setupAutoRefresh();
        this.showSettings = false;
      },

      // ---------- 关于 ----------
      async openAbout() {
        this.aboutVersion = await window.secxAPI.getAppVersion();
        this.showAboutModal = true;
      },

      openReleasePage() {
        window.secxAPI.openExternal('https://github.com/ASimpUsr/SimpleEmailClientNEXT/releases');
      },

      // ---------- 搜索 ----------
      toggleSearch() {
        if (this.searchBoxVisible) {
          this.clearSearch();
        } else {
          this.searchBoxVisible = true;
          this.$nextTick(() => {
            const input = this.$refs.searchInput;
            if (input) input.focus();
          });
        }
      },

      clearSearch() {
        this.searchQuery = '';
        this.searchBoxVisible = false;
        if (this.currentAccountId) this.loadMessages();
      },

      // 服务端搜索：调用 IMAP SEARCH / Graph search，全库检索而非仅当前列表
      async performServerSearch() {
        const q = (this.searchQuery || '').trim();
        if (!q) {
          this.clearSearch();
          return;
        }
        if (!this.currentAccountId) return;
        try {
          const result = await window.secxAPI.mail.searchMessages(
            this.currentAccountId,
            this.currentFolder,
            q,
            1,
            this.currentPageSize || 50
          );
          this.messages = result || [];
          this.hasMore = false;
          this.knownMaxPage = 1;
          this.currentPage = 1;
        } catch (e) {
          alert(this.t('mail.loadFailed') + ': ' + cleanIpcError(e));
        }
      },

      // ---------- 右键菜单 ----------
      showContextMenuAt(x, y, items) {
        const menuWidth = 160;
        const menuHeight = items.length * 32;
        const viewportWidth = window.innerWidth;
        const viewportHeight = window.innerHeight;
        if (x + menuWidth > viewportWidth) x = viewportWidth - menuWidth - 10;
        if (y + menuHeight > viewportHeight) y = viewportHeight - menuHeight - 10;
        if (x < 10) x = 10;
        if (y < 10) y = 10;
        this.contextMenu = { visible: true, x, y, items };
      },

      runContextItem(item) {
        this.contextMenu.visible = false;
        if (item.disabled) return;
        if (item.action) item.action();
      },

      showMailContentMenu(x, y) {
        const uid = this.currentMailUid;
        if (!uid) return;
        const isStarred = this.starred[uid];
        this.showContextMenuAt(x, y, [
          {
            label: isStarred ? this.t('context.unstar') : this.t('context.star'),
            action: () => this.toggleStar(uid)
          },
          {
            label: this.t('context.delete'),
            action: () => this.deleteMessage(uid)
          },
          {
            label: this.t('context.previewNewWindow'),
            action: async () => {
              const detail = await window.secxAPI.mail.getMessage(
                this.currentAccountId,
                uid,
                this.currentFolder
              );
              if (detail) window.secxAPI.openPreview(detail);
            }
          }
        ]);
      },

      onMailItemContextMenu(e, msg) {
        e.preventDefault();
        const uid = msg.uid;
        this.selectedUid = uid;
        const isStarred = this.starred[uid];
        this.showContextMenuAt(e.clientX, e.clientY, [
          {
            label: isStarred ? this.t('context.unstar') : this.t('context.star'),
            action: () => this.toggleStar(uid)
          },
          {
            label: this.t('context.preview'),
            action: async () => {
              const detail = await window.secxAPI.mail.getMessage(
                this.currentAccountId,
                uid,
                this.currentFolder
              );
              if (detail) window.secxAPI.openPreview(detail);
            }
          },
          {
            label: this.t('context.delete'),
            action: () => this.deleteMessage(uid)
          },
          {
            label: this.t('context.move'),
            action: () => this.showMoveSubmenu(uid, e.clientX, e.clientY)
          }
        ]);
      },

      showMoveSubmenu(uid, x, y) {
        const moveItems = this.folders
          .filter((f) => f.path && f.path !== this.currentFolder)
          .map((f) => ({
            label: f.name,
            action: async () => {
              try {
                await window.secxAPI.mail.moveMessage(
                  this.currentAccountId,
                  uid,
                  this.currentFolder,
                  f.path
                );
                this.removeMessageFromList(uid);
              } catch (err) {
                alert(this.t('mail.moveFailed') + '：' + cleanIpcError(err));
              }
            }
          }));
        if (moveItems.length > 0) {
          this.showContextMenuAt(x + 50, y, moveItems);
        }
      },

      onAccountContextMenu(e, acc) {
        e.preventDefault();
        this.showContextMenuAt(e.clientX, e.clientY, [
          {
            label: this.t('context.deleteAccount'),
            action: async () => {
              if (!window.confirm(this.t('confirm.deleteAccount'))) return;
              try {
                await window.secxAPI.mail.removeAccount(acc.id);
                await this.loadAccounts();
              } catch (err) {
                alert(this.t('mail.deleteFailed') + '：' + cleanIpcError(err));
              }
            }
          }
        ]);
      },

      handleGlobalContextMenu(e) {
        const target = e.target;
        if (target.closest && target.closest('.modal')) return;
        if (target.closest && target.closest('.settings-panel')) return;
        if (
          target.closest &&
          (target.closest('.mail-item') ||
            target.closest('.account-item') ||
            target.closest('.attachment-link'))
        ) {
          return;
        }

        const mailContent = target.closest && target.closest('.mail-content');
        if (mailContent && this.currentMailUid) {
          e.preventDefault();
          this.showMailContentMenu(e.clientX, e.clientY);
          return;
        }

        const anchor = target.closest && target.closest('a');
        const selection = window.getSelection ? String(window.getSelection()) : '';
        const hasSelection = selection.trim().length > 0;
        const items = [];
        if (anchor && anchor.href) {
          items.push({
            label: this.t('context.openInBrowser'),
            action: () => this.openExternalLink(anchor.href)
          });
          items.push({
            label: this.t('context.copyLink'),
            action: () => this.copyToClipboard(anchor.href)
          });
        }
        items.push({
          label: this.t('common.copy'),
          disabled: !hasSelection,
          action: async () => {
            await this.copyToClipboard(String(window.getSelection()));
          }
        });
        items.push({
          label: this.t('common.paste'),
          action: () => this.pasteFromClipboardIntoActive()
        });
        items.push({
          label: this.t('common.selectAll'),
          action: () => document.execCommand('selectAll')
        });

        e.preventDefault();
        this.showContextMenuAt(e.clientX, e.clientY, items);
      },

      // ---------- 键盘 ----------
      handleKeydown(e) {
        if (e.key === 'Escape') {
          if (this.contextMenu.visible) {
            this.contextMenu.visible = false;
          }
          if (this.showComposeModal) {
            this.closeCompose();
            e.preventDefault();
            return;
          }
          if (this.showSettings) {
            this.closeSettings();
            e.preventDefault();
            return;
          }
          if (this.showAccountModal) {
            this.showAccountModal = false;
            e.preventDefault();
            return;
          }
          if (this.showMoveModal) {
            this.showMoveModal = false;
            e.preventDefault();
            return;
          }
          if (this.showAboutModal) {
            this.showAboutModal = false;
            e.preventDefault();
            return;
          }
          return;
        }

        if (
          e.target &&
          (e.target.tagName === 'INPUT' ||
            e.target.tagName === 'TEXTAREA' ||
            e.target.isContentEditable)
        ) {
          return;
        }
        if (e.ctrlKey && e.key === 'f') {
          e.preventDefault();
          this.searchBoxVisible = true;
          this.$nextTick(() => {
            const input = this.$refs.searchInput;
            if (input) input.focus();
          });
        } else if (e.ctrlKey && e.key === 'n') {
          e.preventDefault();
          this.openCompose();
        } else if (e.key === 'F5' || (e.ctrlKey && e.key === 'r')) {
          e.preventDefault();
          this.loadMessages();
        } else if (e.key === 'Delete' && this.currentMailUid) {
          e.preventDefault();
          this.deleteSelected();
        }
      },

      // ---------- 自动刷新 ----------
      setupAutoRefresh() {
        if (refreshTimer) {
          clearInterval(refreshTimer);
          refreshTimer = null;
        }
        window.secxAPI.getConfig().then((config) => {
          // 异步回调到达时先清掉可能已由更晚调用设置的旧定时器，避免竞态下泄漏
          if (refreshTimer) {
            clearInterval(refreshTimer);
            refreshTimer = null;
          }
          if (config.general.autoRefresh && this.currentAccountId) {
            const interval = (config.general.refreshInterval || 300) * 1000;
            refreshTimer = setInterval(() => {
              if (this.currentAccountId) {
                this.loadMessages();
              }
            }, interval);
          }
        });
      },

      // ---------- 初始化 ----------
      async init() {
        const [config, i18n] = await Promise.all([
          window.secxAPI.getConfig(),
          window.secxAPI.getAllStrings()
        ]);
        this.config = config;
        this.i18n = i18n;
        this.currentPageSize = (config.general && config.general.mailPageSize) || 50;
        this.currentTheme = (config.general && config.general.theme) || 'system';

        await this.loadStarred();
        this.applyTheme();
        this.loadSettingsValues();
        await this.loadAccounts();

        this.unsubProgress = window.secxAPI.onAttachmentProgress((data) => {
          if (data && data.id != null) {
            this.attProgress[data.id] = data.progress;
          }
        });

        window.secxAPI.onI18nChanged(async () => {
          this.i18n = await window.secxAPI.getAllStrings();
        });

        window.secxAPI.onThemeChanged(async () => {
          this.config = await window.secxAPI.getConfig();
          this.currentTheme = (this.config.general && this.config.general.theme) || 'system';
          this.applyTheme();
          if (this.currentMailUid) {
            this.loadMessageDetail(this.currentMailUid);
          }
        });

        window.secxAPI.onSettingsShow(() => {
          this.loadSettingsValues();
          this.showSettings = true;
        });

        // 主进程处理完损坏账户（忽略/清空）后，刷新账户列表
        window.secxAPI.onAccountsChanged(() => {
          this.loadAccounts();
        });

        // 邮件正文 iframe（跨源 sandbox）内的右键由主进程捕获后转发，在此显示邮件内容菜单
        window.secxAPI.onMailIframeContextMenu((data) => {
          if (data && this.currentMailUid) {
            this.showMailContentMenu(data.x, data.y);
          }
        });

        // 修复：系统主题跟随只注册一次，避免每次 applyTheme 重复绑定
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
          if (this.currentTheme === 'system') {
            this.isDark = e.matches;
          }
        });

        document.addEventListener('contextmenu', (e) => this.handleGlobalContextMenu(e));
        document.addEventListener('click', () => {
          if (this.contextMenu.visible) this.contextMenu.visible = false;
        });
        document.addEventListener('keydown', (e) => this.handleKeydown(e));

        this.setupAutoRefresh();
      }
    },

    mounted() {
      this.init();
    }
  }).mount('#app');
})();
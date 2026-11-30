const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('secxAPI', {
  // 配置
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (key, value) => ipcRenderer.invoke('config:set', key, value),

  // 多语言
  t: (key) => ipcRenderer.invoke('i18n:t', key),
  getAllStrings: () => ipcRenderer.invoke('i18n:getAll'),

  // 窗口
  openSettings: () => ipcRenderer.invoke('window:openSettings'),
  openPreview: (message) => ipcRenderer.invoke('window:openPreview', message),
  getAppVersion: () => ipcRenderer.invoke('app:getVersion'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  clipboardReadText: () => ipcRenderer.invoke('clipboard:readText'),
  clipboardWriteText: (text) => ipcRenderer.invoke('clipboard:writeText', text),
  
  // 文件选择
  selectFiles: () => ipcRenderer.invoke('dialog:selectFiles'),
  selectImage: () => ipcRenderer.invoke('dialog:selectImage'),
  selectFolder: () => ipcRenderer.invoke('dialog:selectFolder'),
  
  // 读取文件
  readFile: (path) => ipcRenderer.invoke('file:read', path),
  getFileInfo: (path) => ipcRenderer.invoke('file:getInfo', path),

  // 附件操作
  downloadAttachment: (attachment) => ipcRenderer.invoke('attachment:download', attachment),
  autoDownloadAttachment: (attachment) => ipcRenderer.invoke('attachment:autoDownload', attachment),
  checkAttachmentCache: (attachment) => ipcRenderer.invoke('attachment:checkCache', attachment),
  openAttachmentFolder: (attachment) => ipcRenderer.invoke('attachment:openFolder', attachment),
  saveAttachmentAs: (attachment) => ipcRenderer.invoke('attachment:saveAs', attachment),
  onAttachmentProgress: (callback) => {
    const handler = (_, data) => callback(data);
    ipcRenderer.on('attachment:progress', handler);
    return () => ipcRenderer.removeListener('attachment:progress', handler);
  },

  onI18nChanged: (callback) => ipcRenderer.on('i18n:changed', callback),
  onThemeChanged: (callback) => ipcRenderer.on('theme:changed', callback),
  onSettingsShow: (callback) => ipcRenderer.on('settings:show', callback),
  onMailPreviewData: (callback) => ipcRenderer.on('mail:preview-data', (_, message) => callback(message)),
  onAccountsChanged: (callback) => ipcRenderer.on('mail:accounts-changed', callback),
  onMailIframeContextMenu: (callback) => ipcRenderer.on('mail:iframe-contextmenu', (_, data) => callback(data)),

  // 邮件操作
  mail: {
    listAccounts: () => ipcRenderer.invoke('mail:listAccounts'),
    addAccount: (acc) => ipcRenderer.invoke('mail:addAccount', acc),
    removeAccount: (id) => ipcRenderer.invoke('mail:removeAccount', id),
    listFolders: (accId) => ipcRenderer.invoke('mail:listFolders', accId),
    listMessages: (accId, folder, page, pageSize) => ipcRenderer.invoke('mail:listMessages', accId, folder, page, pageSize),
    getCachedMessages: (accId, folder, limit, offset) => ipcRenderer.invoke('mail:getCachedMessages', accId, folder, limit, offset),
    getCacheStats: () => ipcRenderer.invoke('mail:getCacheStats'),
    clearCache: () => ipcRenderer.invoke('mail:clearCache'),
    getMessage: (accId, uid, folder) => ipcRenderer.invoke('mail:getMessage', accId, uid, folder),
    sendMail: (accId, mail) => ipcRenderer.invoke('mail:sendMail', accId, mail),
    deleteMessage: (accId, uid, folder) => ipcRenderer.invoke('mail:deleteMessage', accId, uid, folder),
    moveMessage: (accId, uid, folder, dest) => ipcRenderer.invoke('mail:moveMessage', accId, uid, folder, dest),
    searchMessages: (accId, folder, query, page, pageSize) => ipcRenderer.invoke('mail:searchMessages', accId, folder, query, page, pageSize),
    getAttachmentContent: (accId, msgId, attId) => ipcRenderer.invoke('mail:getAttachmentContent', accId, msgId, attId),

    // Microsoft 登录
    startMicrosoftLogin: () => ipcRenderer.invoke('mail:microsoft:login')
  }
});
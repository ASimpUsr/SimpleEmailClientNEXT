const fs = require('fs');
const path = require('path');
const os = require('os');
const { app } = require('electron');

let configData = null;
let configPath = null;
let baseDataPath = null;
let savePending = false;

const defaultConfig = {
  general: {
    language: 'system',
    theme: 'system',
    autoRefresh: true,
    refreshInterval: 300,
    mailPageSize: 30,
    mailtoEnabled: false,
    userDataPath: ''
  },
  security: {
    encryptCredentials: true,
    microsoftLoginSSL: false,
    allowMailJavaScript: false
  },
  accounts: []
};

function getConfigPath() {
  if (!configPath) {
    configPath = path.join(app.getPath('userData'), 'secx-config.json');
  }
  return configPath;
}

function getDefaultBaseDataPath() {
  return path.join(os.homedir(), 'Documents', 'SECNEXT');
}

function getBaseDataPath() {
  if (baseDataPath) return baseDataPath;
  const cfg = getConfig();
  baseDataPath = cfg.general.userDataPath || getDefaultBaseDataPath();
  return baseDataPath;
}

function ensureBaseDir() {
  const base = getBaseDataPath();
  const dirs = [base, path.join(base, 'attachment'), path.join(base, 'accKey'), path.join(base, 'logs')];
  dirs.forEach(dir => {
    try {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    } catch (e) { /* ignore */ }
  });
}

function loadConfig() {
  try {
    const raw = fs.readFileSync(getConfigPath(), 'utf-8');
    configData = JSON.parse(raw);
  } catch (e) {
    configData = structuredClone(defaultConfig);
  }
}

function saveConfig() {
  if (savePending) return;
  savePending = true;

  const doSave = () => {
    try {
      fs.writeFileSync(getConfigPath(), JSON.stringify(configData, null, 2), 'utf-8');
    } catch (e) {
      console.error('Failed to save config:', e.message);
    } finally {
      savePending = false;
    }
  };

  if (typeof setImmediate === 'function') {
    setImmediate(doSave);
  } else {
    setTimeout(doSave, 0);
  }
}

function getByPath(obj, keyPath) {
  const keys = keyPath.split('.');
  let current = obj;
  for (const key of keys) {
    if (current == null || typeof current !== 'object') return undefined;
    current = current[key];
  }
  return current;
}

function setByPath(obj, keyPath, value) {
  const keys = keyPath.split('.');
  let current = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    if (current[keys[i]] == null || typeof current[keys[i]] !== 'object') {
      current[keys[i]] = {};
    }
    current = current[keys[i]];
  }
  current[keys[keys.length - 1]] = value;
}

function deleteByPath(obj, keyPath) {
  const keys = keyPath.split('.');
  let current = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    if (current[keys[i]] == null || typeof current[keys[i]] !== 'object') return;
    current = current[keys[i]];
  }
  delete current[keys[keys.length - 1]];
}

function initConfig() {
  loadConfig();
  ensureBaseDir();
}

function getConfig() {
  if (!configData) loadConfig();
  return configData;
}

function setConfig(keyPath, value) {
  if (!configData) loadConfig();

  if (value === undefined || value === null) {
    deleteByPath(configData, keyPath);
  } else {
    setByPath(configData, keyPath, value);
  }
  saveConfig();

  if (keyPath === 'general.language') {
    const { initI18n } = require('./i18n');
    initI18n();
  }
  if (keyPath === 'general.userDataPath') {
    baseDataPath = null;
    ensureBaseDir();
  }
  return true;
}

module.exports = { initConfig, getConfig, setConfig, getBaseDataPath, ensureBaseDir, defaultConfig };
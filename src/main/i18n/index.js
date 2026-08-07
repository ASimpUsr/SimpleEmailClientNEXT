const i18next = require('i18next');
const { app } = require('electron');
const { getConfig } = require('../config');
const zhCN = require('./zh-CN.json');
const en = require('./en.json');

const resources = {
  'zh-CN': { translation: zhCN },
  'en': { translation: en }
};

const i18nConfig = {
  supportedLngs: ['en', 'zh-CN'],
  fallbackLng: 'en',
  resources
};

function getLanguage() {
  let lang = getConfig().general.language;

  if (Array.isArray(lang)) {
    lang = lang.find(item => typeof item === 'string' && item) || lang[0];
  }
  if (typeof lang !== 'string') {
    lang = lang?.toString() || '';
  }

  if (lang === 'system' || !lang) {
    const locale = app?.getLocale?.() || process.env.LANG;
    lang = locale || 'en';
  }

  lang = lang.trim().toLowerCase();
  if (lang.startsWith('zh')) return 'zh-CN';
  if (lang.startsWith('en')) return 'en';
  return 'en';
}

function initI18n() {
  try {
    i18next.init({
      lng: getLanguage(),
      ...i18nConfig
    });
  } catch (err) {
    console.error('Failed to init i18n:', err);
    i18next.init({ lng: 'en', ...i18nConfig });
  }
}

function t(key) {
  if (!i18next.isInitialized) initI18n();
  return i18next.t(key);
}

module.exports = { initI18n, t };
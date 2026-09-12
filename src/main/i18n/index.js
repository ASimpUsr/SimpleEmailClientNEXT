const { app } = require('electron');
const { getConfig } = require('../config');
const zhCN = require('./zh-CN.json');
const en = require('./en.json');

const resources = {
  'zh-CN': zhCN,
  'en': en
};

const translationCache = new Map();
let currentLang = 'en';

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

function resolveKey(obj, keyPath) {
  const keys = keyPath.split('.');
  let current = obj;
  for (const key of keys) {
    if (current == null || typeof current !== 'object') return undefined;
    current = current[key];
  }
  return current;
}

function initI18n() {
  currentLang = getLanguage();
  translationCache.clear();
}

function t(key) {
  if (!currentLang) initI18n();
  const cacheKey = `${currentLang}:${key}`;
  if (translationCache.has(cacheKey)) return translationCache.get(cacheKey);

  const translation = resources[currentLang] || resources['en'];
  let value = resolveKey(translation, key);
  if (value === undefined || value === null) {
    value = resolveKey(resources['en'], key);
  }
  const result = (value !== undefined && value !== null) ? String(value) : key;
  translationCache.set(cacheKey, result);
  return result;
}

function getAllStrings() {
  if (!currentLang) initI18n();
  return structuredClone(resources[currentLang] || resources['en']);
}

module.exports = { initI18n, t, getAllStrings };
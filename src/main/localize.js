'use strict';

// Minimal main-process localization: reads the renderer dictionaries
// (src/renderer/i18n/*.json) synchronously and serves the "main" section.
// The fallback argument is the original Turkish string, so Turkish output
// stays identical even if a dictionary file is missing a key.

const fs = require('node:fs');
const path = require('node:path');

const cache = new Map();
let currentLanguage = 'en';

function dictionaryFor(code) {
  const normalized = /^[a-z]{2}(-[a-zA-Z]{2})?$/.test(String(code || '')) ? String(code) : 'en';
  if (cache.has(normalized)) {
    return cache.get(normalized);
  }
  let dictionary = {};
  try {
    const file = path.join(__dirname, '..', 'renderer', 'i18n', `${normalized}.json`);
    dictionary = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
  } catch {
    dictionary = {};
  }
  cache.set(normalized, dictionary);
  return dictionary;
}

function setLanguage(code) {
  currentLanguage = /^[a-z]{2}(-[a-zA-Z]{2})?$/.test(String(code || '')) ? String(code) : 'en';
}

function getLanguage() {
  return currentLanguage;
}

function readPath(source, keyPath) {
  return String(keyPath || '').split('.').reduce((value, part) => (
    value && Object.prototype.hasOwnProperty.call(value, part) ? value[part] : undefined
  ), source);
}

function tr(key, fallback, vars) {
  const value = readPath(dictionaryFor(currentLanguage), key);
  let text = typeof value === 'string' ? value : (fallback || key);
  for (const [name, replacement] of Object.entries(vars || {})) {
    text = text.split(`{${name}}`).join(String(replacement));
  }
  return text;
}

module.exports = {
  setLanguage,
  getLanguage,
  tr
};

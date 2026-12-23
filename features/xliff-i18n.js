'use strict';

const fs = require('fs');
const path = require('path');

const TRANSLATE_DIR = path.join(__dirname, '..', 'translate');

function decodeXmlEntities(text) {
  return String(text || '').replace(
    /&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|quot|apos|amp));/gi,
    (match, hex, dec, named) => {
      if (hex !== undefined) {
        const cp = parseInt(hex, 16);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
          ? String.fromCodePoint(cp)
          : '';
      }
      if (dec !== undefined) {
        const cp = parseInt(dec, 10);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
          ? String.fromCodePoint(cp)
          : '';
      }
      switch (named.toLowerCase()) {
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        case 'amp':
          return '&';
        default:
          return match;
      }
    }
  );
}

function stripInnerXmlTags(raw) {
  return String(raw || '').replace(/<[^>]+>/g, '');
}

/**
 * Parse a PiGallery2-style XLIFF 1.2 file (`translate/messages.<locale>.xlf`).
 * Uses <target> when non-empty, falling back to <source>.
 */
function parseXliffFile(filePath) {
  const xml = fs.readFileSync(filePath, 'utf8');
  const messages = Object.create(null);
  const unitRe = /<trans-unit\b[^>]*\bid=["']([^"']+)["'][^>]*>([\s\S]*?)<\/trans-unit>/gi;
  let match;
  while ((match = unitRe.exec(xml)) !== null) {
    const id = decodeXmlEntities(match[1].trim());
    const body = match[2];
    if (!id) continue;
    const targetMatch = body.match(/<target\b[^>]*>([\s\S]*?)<\/target>/i);
    const sourceMatch = body.match(/<source\b[^>]*>([\s\S]*?)<\/source>/i);
    const rawTarget = targetMatch ? decodeXmlEntities(stripInnerXmlTags(targetMatch[1])) : '';
    const rawSource = sourceMatch ? decodeXmlEntities(stripInnerXmlTags(sourceMatch[1])) : '';
    const chosen = rawTarget.trim() !== '' ? rawTarget : rawSource;
    if (chosen !== '') {
      messages[id] = chosen;
    }
  }
  return messages;
}

let cachedCatalogs = null;

/**
 * Load all `translate/messages.<locale>.xlf` files from disk (cached per process).
 */
function loadCatalogs() {
  if (cachedCatalogs) return cachedCatalogs;
  const catalogs = Object.create(null);
  try {
    const entries = fs.readdirSync(TRANSLATE_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const m = entry.name.match(/^messages\.([a-zA-Z0-9_-]+)\.xlf$/);
      if (!m) continue;
      const locale = m[1].toLowerCase();
      try {
        catalogs[locale] = parseXliffFile(path.join(TRANSLATE_DIR, entry.name));
      } catch {
        // Skip malformed translation files without crashing the extension
      }
    }
  } catch {
    // translate/ directory missing
  }
  cachedCatalogs = catalogs;
  return catalogs;
}

function clearI18nCache() {
  cachedCatalogs = null;
}

/**
 * Resolve translations for a given locale (`pt-BR` -> `pt` -> `en` -> first available),
 * matching PiGallery2's ExtensionContextService.translate fallback order.
 */
function getMessagesForLocale(locale) {
  const catalogs = loadCatalogs();
  const hasCatalog = (key) =>
    Boolean(key && Object.prototype.hasOwnProperty.call(catalogs, key));
  const base = hasCatalog('en') ? catalogs.en : {};
  const cleaned = String(locale || 'en').trim().toLowerCase().replace(/_/g, '-');
  const raw = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/.test(cleaned) ? cleaned : 'en';
  const lang = raw.split('-')[0];
  const langCatalog = hasCatalog(lang) ? catalogs[lang] : {};
  const exactCatalog = hasCatalog(raw) ? catalogs[raw] : {};
  return {
    locale: hasCatalog(raw) ? raw : hasCatalog(lang) ? lang : 'en',
    availableLocales: Object.keys(catalogs).sort(),
    messages: {
      ...base,
      ...langCatalog,
      ...exactCatalog,
    },
  };
}

/**
 * Build a PiGallery2 `LocalizedText` map (`{ en: '...', de: '...', ... }`) for
 * a given translation unit id across all loaded XLIFF files.
 */
function getLocalizedMap(unitId, fallbackText) {
  const catalogs = loadCatalogs();
  const out = {};
  for (const [loc, msgs] of Object.entries(catalogs)) {
    if (
      Object.prototype.hasOwnProperty.call(msgs, unitId) &&
      typeof msgs[unitId] === 'string' &&
      msgs[unitId].trim() !== ''
    ) {
      out[loc] = msgs[unitId];
    }
  }
  if (!out.en && fallbackText) {
    out.en = fallbackText;
  }
  return Object.keys(out).length > 0 ? out : fallbackText || '';
}

module.exports = {
  clearI18nCache,
  getLocalizedMap,
  getMessagesForLocale,
  loadCatalogs,
  parseXliffFile,
};

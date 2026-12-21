'use strict';

const fs = require('fs/promises');
const path = require('path');
const { SidecarNamingMode } = require('../config');
const {
  dedupeHierarchicalAndFlat,
  extractEmbeddedXmpFromFile,
  normalizeHierarchicalTag,
  normalizeStarRating,
  parseXmpXml,
} = require('./xmp-parser');
const { reconcileTags } = require('./xmp-sidecar');

const TAXONOMY_PAGE_SIZE = 1000;
const TAXONOMY_MAX_PAGES = 20;
const EMBEDDED_BUDGET_PER_REQUEST = 40;
const EMBEDDED_TIME_BUDGET_MS = 350;
const EMBEDDED_CONCURRENCY = 6;
const MAX_CACHE_ENTRIES = 20000;

const VIDEO_EXTENSIONS = [
  '.mp4',
  '.webm',
  '.ogv',
  '.ogg',
  '.avi',
  '.mkv',
  '.mov',
  '.wmv',
  '.flv',
  '.mts',
  '.m2ts',
  '.mpg',
  '.mpeg',
  '.3gp',
  '.m4v',
  '.vob',
  '.divx',
  '.xvid',
  '.ts',
];

const sidecarCache = new Map();
const embeddedCache = new Map();
let disposed = false;
let warmupRunning = false;

function isPhotoFilename(name) {
  const lower = String(name || '').toLowerCase();
  return !VIDEO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function normalizeRelativeDir(directory) {
  if (!directory) return '';
  return [directory.path || '', directory.name || '']
    .join('/')
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
    .join('/');
}

function resolveInsideRoot(root, relPath) {
  const absRoot = path.resolve(root);
  const absTarget = relPath ? path.resolve(absRoot, relPath) : absRoot;
  if (absTarget !== absRoot && !absTarget.startsWith(absRoot + path.sep)) {
    return null;
  }
  return absTarget;
}

function capCache(map) {
  while (map.size > MAX_CACHE_ENTRIES) {
    const firstKey = map.keys().next().value;
    if (firstKey === undefined) break;
    map.delete(firstKey);
  }
}

function clearTaxonomyCaches() {
  disposed = true;
  sidecarCache.clear();
  embeddedCache.clear();
}

function resetTaxonomyCacheState() {
  disposed = false;
}

function invalidateMediaTaxonomyCache(absSidecarPath, absImagePath) {
  if (absSidecarPath) sidecarCache.delete(absSidecarPath);
  if (absImagePath) embeddedCache.delete(absImagePath);
}

function extractMediaKeywords(media, delimiter) {
  const raw = media && media.metadata && media.metadata.keywords;
  if (!Array.isArray(raw)) return [];
  const hier = [];
  const flat = [];
  for (const item of raw) {
    const norm = normalizeHierarchicalTag(String(item), delimiter);
    if (!norm) continue;
    if (norm.includes(delimiter)) {
      hier.push(norm);
    } else {
      flat.push(norm);
    }
  }
  return dedupeHierarchicalAndFlat(hier, flat, delimiter);
}

function extractMediaRating(media) {
  return normalizeStarRating(media && media.metadata && media.metadata.rating);
}

/**
 * Syncs updated keywords and star rating immediately to the PiGallery2 DB via the
 * official projection-checked IExtensionMediaRepository.save() API, which also
 * automatically invalidates the affected directory cache.
 */
async function syncMediaMetadataToDb(
  extension,
  repository,
  media,
  keywords,
  rating
) {
  const cleanKeywords = Array.from(
    new Set(
      keywords
        .map((k) => String(k).replace(/,/g, ' ').trim())
        .filter(Boolean)
    )
  );

  media.metadata.keywords = cleanKeywords;

  if (rating !== undefined) {
    media.metadata.rating = normalizeStarRating(rating) ?? 0;
  }

  await repository.save(media);

  extension.Logger.info(
    `Synced PiGallery2 DB for "${media.name}": ${cleanKeywords.length} keywords${
      rating !== undefined ? `, rating: ${rating}★` : ''
    }`
  );
}

async function readDirEntryLookup(dirPath, requestDirCache) {
  if (requestDirCache.has(dirPath)) {
    return requestDirCache.get(dirPath);
  }
  let lookup = null;
  try {
    const entries = await fs.readdir(dirPath);
    lookup = new Map();
    for (const entry of entries) {
      if (entry.toLowerCase().endsWith('.xmp')) {
        lookup.set(entry.toLowerCase(), entry);
      }
    }
  } catch {
    lookup = null;
  }
  requestDirCache.set(dirPath, lookup);
  return lookup;
}

function findMatchingSidecarName(fileName, xmpLookup, preferredMode) {
  if (!xmpLookup || xmpLookup.size === 0) return null;
  const parsed = path.parse(fileName);
  const appendName = `${parsed.base}.xmp`;
  const replaceName = `${parsed.name}.xmp`;
  const ordered =
    preferredMode === SidecarNamingMode.ReplaceExtension
      ? [replaceName, appendName]
      : [appendName, replaceName];
  for (const candidate of ordered) {
    const matched = xmpLookup.get(candidate.toLowerCase());
    if (matched) return matched;
  }
  return null;
}

async function readParsedSidecarCached(sidecarPath, delim) {
  const stat = await fs.stat(sidecarPath);
  const cached = sidecarCache.get(sidecarPath);
  if (
    cached &&
    cached.delim === delim &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.size === stat.size
  ) {
    return cached.parsed;
  }
  const raw = await fs.readFile(sidecarPath, 'utf8');
  const parsed = parseXmpXml(raw, delim);
  sidecarCache.set(sidecarPath, {
    delim,
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    parsed,
  });
  capCache(sidecarCache);
  return parsed;
}

async function readEmbeddedXmpCached(absImagePath, fileSize, delim) {
  const cached = embeddedCache.get(absImagePath);
  if (cached && cached.delim === delim && cached.fileSize === fileSize) {
    return cached.parsed;
  }
  const raw = await extractEmbeddedXmpFromFile(
    absImagePath,
    256 * 1024,
    128 * 1024
  );
  const parsed = parseXmpXml(raw, delim);
  const compact = {
    hierarchicalTags: parsed.hierarchicalTags,
    flatTags: parsed.flatTags,
  };
  embeddedCache.set(absImagePath, {
    delim,
    fileSize,
    parsed: compact,
  });
  capCache(embeddedCache);
  return compact;
}

function splitHierAndFlat(tags, delim) {
  const hier = [];
  const flat = [];
  for (const t of tags) {
    if (t.includes(delim)) hier.push(t);
    else flat.push(t);
  }
  return { hier, flat };
}

function scheduleBackgroundEmbeddedWarmup(tasks, delim) {
  if (disposed || warmupRunning || tasks.length === 0) return;
  warmupRunning = true;
  setImmediate(async () => {
    try {
      let idx = 0;
      const worker = async () => {
        while (!disposed && idx < tasks.length) {
          const task = tasks[idx++];
          try {
            await readEmbeddedXmpCached(task.absImagePath, task.fileSize, delim);
          } catch {
            // Skip unreadable file
          }
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(3, tasks.length) }, () => worker())
      );
    } finally {
      warmupRunning = false;
    }
  });
}

/**
 * Collects the tag taxonomy and usage counts across all media visible to the
 * requesting user's session (respecting allow/block lists and sharing projections).
 *
 * Reads .xmp sidecars on disk (via per-directory readdir + mtime cache) and
 * embedded hierarchical XMP packets so existing gallery tags reflect their full
 * Lightroom/digiKam hierarchy even before PiGallery2 re-indexes folders.
 */
async function collectGalleryTaxonomyForSession(extension, session) {
  const counts = new Map();
  const cfg = extension.config.getConfig();
  const delim = cfg.hierarchyDelimiter || '|';
  const readRoot = path.resolve(extension.paths.ImageFolder);
  const writeRoot =
    cfg.sourceWriteRootOverride && cfg.sourceWriteRootOverride.trim()
      ? path.resolve(cfg.sourceWriteRootOverride.trim())
      : readRoot;

  const requestDirCache = new Map();
  const pendingEmbedded = [];
  const itemsToResolve = [];

  try {
    const repo = extension.gallery.getMediaRepository(session);
    for (let page = 0; page < TAXONOMY_MAX_PAGES; page++) {
      const batch = await repo.find(undefined, {
        skip: page * TAXONOMY_PAGE_SIZE,
        take: TAXONOMY_PAGE_SIZE,
      });
      if (batch.length === 0) break;

      for (const item of batch) {
        const dbKeywords = extractMediaKeywords(item, delim);
        if (!isPhotoFilename(item.name)) {
          itemsToResolve.push({ item, dbKeywords, sidecar: null, absImagePath: null });
          continue;
        }

        const relDir = normalizeRelativeDir(item.directory);
        const absSidecarDir = resolveInsideRoot(writeRoot, relDir);
        const absReadDir = resolveInsideRoot(readRoot, relDir);
        const absImagePath = absReadDir ? path.join(absReadDir, item.name) : null;

        let sidecar = null;
        if (absSidecarDir) {
          const xmpLookup = await readDirEntryLookup(absSidecarDir, requestDirCache);
          const sidecarName = findMatchingSidecarName(
            item.name,
            xmpLookup,
            cfg.sidecarNaming
          );
          if (sidecarName) {
            try {
              sidecar = await readParsedSidecarCached(
                path.join(absSidecarDir, sidecarName),
                delim
              );
            } catch {
              sidecar = null;
            }
          }
        }

        if (
          !sidecar &&
          writeRoot !== readRoot &&
          absReadDir &&
          absReadDir !== absSidecarDir
        ) {
          const xmpLookup = await readDirEntryLookup(absReadDir, requestDirCache);
          const sidecarName = findMatchingSidecarName(
            item.name,
            xmpLookup,
            cfg.sidecarNaming
          );
          if (sidecarName) {
            try {
              sidecar = await readParsedSidecarCached(
                path.join(absReadDir, sidecarName),
                delim
              );
            } catch {
              sidecar = null;
            }
          }
        }

        const entry = {
          item,
          dbKeywords,
          sidecar,
          absImagePath,
          fileSize:
            item.metadata && typeof item.metadata.fileSize === 'number'
              ? item.metadata.fileSize
              : null,
          embedded: null,
        };

        if (absImagePath && (!sidecar || !sidecar.hasKeywordSection)) {
          const cachedEmb = embeddedCache.get(absImagePath);
          if (
            cachedEmb &&
            cachedEmb.delim === delim &&
            cachedEmb.fileSize === entry.fileSize
          ) {
            entry.embedded = cachedEmb.parsed;
          } else if (dbKeywords.some((k) => !k.includes(delim))) {
            pendingEmbedded.push(entry);
          }
        }

        itemsToResolve.push(entry);
      }

      if (batch.length < TAXONOMY_PAGE_SIZE) break;
    }
  } catch (err) {
    extension.Logger.warn('Taxonomy lookup failed:', err);
  }

  if (pendingEmbedded.length > 0) {
    const startMs = Date.now();
    let idx = 0;
    const limit = Math.min(pendingEmbedded.length, EMBEDDED_BUDGET_PER_REQUEST);

    const worker = async () => {
      while (idx < limit && Date.now() - startMs < EMBEDDED_TIME_BUDGET_MS) {
        const entry = pendingEmbedded[idx++];
        try {
          entry.embedded = await readEmbeddedXmpCached(
            entry.absImagePath,
            entry.fileSize,
            delim
          );
        } catch {
          // Ignore unreadable image headers
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(EMBEDDED_CONCURRENCY, limit) }, () => worker())
    );

    if (idx < pendingEmbedded.length) {
      scheduleBackgroundEmbeddedWarmup(
        pendingEmbedded
          .slice(idx)
          .map((e) => ({ absImagePath: e.absImagePath, fileSize: e.fileSize })),
        delim
      );
    }
  }

  for (const entry of itemsToResolve) {
    let resolvedTags = entry.dbKeywords;

    if (entry.embedded) {
      const dbSplit = splitHierAndFlat(entry.dbKeywords, delim);
      resolvedTags = dedupeHierarchicalAndFlat(
        [...entry.embedded.hierarchicalTags, ...dbSplit.hier],
        [...entry.embedded.flatTags, ...dbSplit.flat],
        delim
      );
    }

    if (entry.sidecar && entry.sidecar.rawXml) {
      resolvedTags = reconcileTags({
        embeddedTags: resolvedTags,
        sidecar: entry.sidecar,
        strategy: cfg.conflictStrategy,
        delimiter: delim,
      }).activeTags;
    }

    for (const tag of resolvedTags) {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }

  return counts;
}

module.exports = {
  extractMediaKeywords,
  extractMediaRating,
  syncMediaMetadataToDb,
  collectGalleryTaxonomyForSession,
  clearTaxonomyCaches,
  resetTaxonomyCacheState,
  invalidateMediaTaxonomyCache,
};

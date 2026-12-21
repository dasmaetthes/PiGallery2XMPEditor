'use strict';

const fs = require('fs/promises');
const path = require('path');
const { SidecarNamingMode, XmpConflictStrategy } = require('../config');
const {
  dedupeHierarchicalAndFlat,
  extractEmbeddedXmpFromFile,
  normalizeHierarchicalTag,
  normalizeStarRating,
  parseXmpXml,
} = require('./xmp-parser');
const { reconcileTags } = require('./xmp-sidecar');

const TAXONOMY_PAGE_SIZE = 1000;
const TAXONOMY_MAX_PAGES = 200;
const EMBEDDED_BUDGET_PER_REQUEST = 300;
const EMBEDDED_TIME_BUDGET_MS = 1200;
const EMBEDDED_CONCURRENCY = 8;
const WARMUP_CONCURRENCY = 4;
const MAX_CACHE_ENTRIES = 100000;
const CACHE_SCHEMA_VERSION = 2;
const CACHE_FILE_PATH = path.join(
  __dirname,
  '..',
  'data',
  'xmp-taxonomy-cache.json'
);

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
let diskCacheLoaded = false;
let diskCacheDirty = false;
let flushTimer = null;
let warmupRunning = false;
let warmupQueuePending = 0;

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

async function loadDiskCacheOnce() {
  if (diskCacheLoaded) return;
  diskCacheLoaded = true;
  try {
    const raw = await fs.readFile(CACHE_FILE_PATH, 'utf8');
    const json = JSON.parse(raw);
    if (!json || json.version !== CACHE_SCHEMA_VERSION) return;
    if (json.embedded && typeof json.embedded === 'object') {
      for (const [filePath, entry] of Object.entries(json.embedded)) {
        if (!entry || typeof entry !== 'object') continue;
        embeddedCache.set(filePath, {
          delim: entry.d || '|',
          fileSize: entry.s ?? null,
          parsed: {
            hierarchicalTags: Array.isArray(entry.h) ? entry.h : [],
            flatTags: Array.isArray(entry.f) ? entry.f : [],
          },
        });
      }
      capCache(embeddedCache);
    }
  } catch {
    // Cache file may not exist yet on first run
  }
}

async function flushDiskCacheNow() {
  if (!diskCacheDirty) return;
  diskCacheDirty = false;
  try {
    await fs.mkdir(path.dirname(CACHE_FILE_PATH), { recursive: true });
    const embeddedObj = {};
    for (const [filePath, entry] of embeddedCache.entries()) {
      embeddedObj[filePath] = {
        d: entry.delim,
        s: entry.fileSize,
        h: entry.parsed.hierarchicalTags,
        f: entry.parsed.flatTags,
      };
    }
    const payload = JSON.stringify({
      version: CACHE_SCHEMA_VERSION,
      embedded: embeddedObj,
    });
    const tmpPath = `${CACHE_FILE_PATH}.tmp.${process.pid}`;
    await fs.writeFile(tmpPath, payload, 'utf8');
    await fs.rename(tmpPath, CACHE_FILE_PATH);
  } catch {
    // Non-fatal: cache remains in memory if extension folder is read-only
  }
}

function scheduleDiskCacheFlush() {
  diskCacheDirty = true;
  if (disposed || flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushDiskCacheNow();
  }, 3000);
  if (flushTimer.unref) flushTimer.unref();
}

async function stopAndFlushTaxonomyCaches() {
  disposed = true;
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  await flushDiskCacheNow();
  sidecarCache.clear();
  embeddedCache.clear();
  diskCacheLoaded = false;
  warmupQueuePending = 0;
}

function clearTaxonomyCaches() {
  disposed = true;
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  sidecarCache.clear();
  embeddedCache.clear();
  diskCacheLoaded = false;
  diskCacheDirty = false;
  warmupQueuePending = 0;
}

function resetTaxonomyCacheState() {
  disposed = false;
}

function invalidateMediaTaxonomyCache(absSidecarPath, absImagePath) {
  if (absSidecarPath) sidecarCache.delete(absSidecarPath);
  if (absImagePath) {
    if (embeddedCache.delete(absImagePath)) {
      scheduleDiskCacheFlush();
    }
  }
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
    512 * 1024,
    256 * 1024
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
  scheduleDiskCacheFlush();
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
  warmupQueuePending = tasks.length;
  setImmediate(async () => {
    try {
      let idx = 0;
      let scannedSinceFlush = 0;
      const worker = async () => {
        while (!disposed && idx < tasks.length) {
          const task = tasks[idx++];
          try {
            await readEmbeddedXmpCached(task.absImagePath, task.fileSize, delim);
            scannedSinceFlush++;
            if (scannedSinceFlush >= 500) {
              scannedSinceFlush = 0;
              await flushDiskCacheNow();
            }
          } catch {
            // Skip unreadable file
          } finally {
            warmupQueuePending = Math.max(0, tasks.length - idx);
          }
        }
      };
      await Promise.all(
        Array.from(
          { length: Math.min(WARMUP_CONCURRENCY, tasks.length) },
          () => worker()
        )
      );
      if (!disposed) {
        await flushDiskCacheNow();
      }
    } finally {
      warmupQueuePending = 0;
      warmupRunning = false;
    }
  });
}

/**
 * Starts a gentle background warmup of the file-keyed XMP taxonomy cache on
 * extension startup so large digiKam galleries have their complete hierarchy
 * ready immediately when a user opens the tag editor.
 */
function startBackgroundTaxonomyWarmup(extension) {
  if (disposed) return;
  setTimeout(async () => {
    if (disposed || warmupRunning) return;
    try {
      await loadDiskCacheOnce();
      if (disposed) return;
      const cfg = extension.config.getConfig();
      const delim = cfg.hierarchyDelimiter || '|';
      const readRoot = path.resolve(extension.paths.ImageFolder);
      const repo = extension.gallery.getMediaRepository(
        extension.gallery.systemSession()
      );
      const taggedTasks = [];
      const untaggedTasks = [];

      for (let page = 0; page < TAXONOMY_MAX_PAGES; page++) {
        if (disposed) return;
        const batch = await repo.find(undefined, {
          skip: page * TAXONOMY_PAGE_SIZE,
          take: TAXONOMY_PAGE_SIZE,
        });
        if (batch.length === 0) break;

        for (const item of batch) {
          if (!isPhotoFilename(item.name)) continue;
          const relDir = normalizeRelativeDir(item.directory);
          const absReadDir = resolveInsideRoot(readRoot, relDir);
          if (!absReadDir) continue;
          const absImagePath = path.join(absReadDir, item.name);
          const fileSize =
            item.metadata && typeof item.metadata.fileSize === 'number'
              ? item.metadata.fileSize
              : null;
          const cached = embeddedCache.get(absImagePath);
          if (
            cached &&
            cached.delim === delim &&
            cached.fileSize === fileSize
          ) {
            continue;
          }
          const hasKeywords =
            Array.isArray(item.metadata && item.metadata.keywords) &&
            item.metadata.keywords.length > 0;
          if (hasKeywords) {
            taggedTasks.push({ absImagePath, fileSize });
          } else {
            untaggedTasks.push({ absImagePath, fileSize });
          }
        }

        if (batch.length < TAXONOMY_PAGE_SIZE) break;
      }

      const allTasks = [...taggedTasks, ...untaggedTasks];
      if (allTasks.length > 0 && !disposed) {
        extension.Logger.info(
          `XMP taxonomy background warmup queued: ${taggedTasks.length} tagged + ${untaggedTasks.length} other photos.`
        );
        scheduleBackgroundEmbeddedWarmup(allTasks, delim);
      }
    } catch (err) {
      extension.Logger.debug('Background XMP taxonomy warmup skipped:', err);
    }
  }, 1500).unref?.();
}

/**
 * Canonicalizes tag casing across the gallery and folds unambiguous flat tags
 * (e.g. from IPTC/dc:subject on flat-only or video items) into their matching
 * hierarchical paths so they do not duplicate or float outside their hierarchy.
 */
function reconcileGalleryTaxonomyCounts(rawCounts, delimiter) {
  // 1. Canonicalize case-insensitive paths, preferring the highest-count spelling
  const byLowerPath = new Map();
  for (const [tag, count] of rawCounts.entries()) {
    const key = tag.toLowerCase();
    const existing = byLowerPath.get(key);
    if (!existing) {
      byLowerPath.set(key, { canonical: tag, bestCount: count, total: count });
    } else {
      existing.total += count;
      if (count > existing.bestCount) {
        existing.canonical = tag;
        existing.bestCount = count;
      }
    }
  }

  // Build canonical segment spelling from hierarchical paths so parent nodes share casing
  const canonicalSegmentByPath = new Map();
  const hierEntries = [];
  const flatEntries = [];

  for (const entry of byLowerPath.values()) {
    if (entry.canonical.includes(delimiter)) {
      hierEntries.push(entry);
    } else {
      flatEntries.push(entry);
    }
  }

  // Sort by highest total count first so most common casing wins for shared ancestors
  hierEntries.sort((a, b) => b.total - a.total);

  const normalizedHierCounts = new Map();
  for (const entry of hierEntries) {
    const parts = entry.canonical.split(delimiter);
    const rebuilt = [];
    let prefixLower = '';
    for (const part of parts) {
      prefixLower = prefixLower
        ? `${prefixLower}${delimiter}${part.toLowerCase()}`
        : part.toLowerCase();
      let seg = canonicalSegmentByPath.get(prefixLower);
      if (!seg) {
        seg = part;
        canonicalSegmentByPath.set(prefixLower, seg);
      }
      rebuilt.push(seg);
    }
    const finalPath = rebuilt.join(delimiter);
    normalizedHierCounts.set(
      finalPath,
      (normalizedHierCounts.get(finalPath) || 0) + entry.total
    );
  }

  // 2. Index every leaf and ancestor path of all hierarchical tags
  const leafToHierPaths = new Map();
  const ancestorToHierPaths = new Map();
  const rootNamesLower = new Map();

  for (const hPath of normalizedHierCounts.keys()) {
    const parts = hPath.split(delimiter);
    rootNamesLower.set(parts[0].toLowerCase(), parts[0]);

    const leafLower = parts[parts.length - 1].toLowerCase();
    if (!leafToHierPaths.has(leafLower)) {
      leafToHierPaths.set(leafLower, new Set());
    }
    leafToHierPaths.get(leafLower).add(hPath);

    for (let i = 1; i < parts.length - 1; i++) {
      const segLower = parts[i].toLowerCase();
      const ancestorPath = parts.slice(0, i + 1).join(delimiter);
      if (!ancestorToHierPaths.has(segLower)) {
        ancestorToHierPaths.set(segLower, new Set());
      }
      ancestorToHierPaths.get(segLower).add(ancestorPath);
    }
  }

  // 3. Reconcile flat tags against the known hierarchy
  const finalCounts = new Map(normalizedHierCounts);

  for (const flat of flatEntries) {
    const lower = flat.canonical.toLowerCase();

    // Exact match to a root node name: merge into that root node's canonical casing
    if (rootNamesLower.has(lower)) {
      const canonicalRoot = rootNamesLower.get(lower);
      finalCounts.set(
        canonicalRoot,
        (finalCounts.get(canonicalRoot) || 0) + flat.total
      );
      continue;
    }

    // Unique leaf match (e.g. flat "Dasha" when only "Personen|Familie|Dasha" exists)
    const leafMatches = leafToHierPaths.get(lower);
    if (leafMatches && leafMatches.size === 1) {
      const target = Array.from(leafMatches)[0];
      finalCounts.set(target, (finalCounts.get(target) || 0) + flat.total);
      continue;
    }

    // Unique non-root ancestor match (e.g. flat "Familie" when only "Personen|Familie" exists)
    const ancMatches = ancestorToHierPaths.get(lower);
    if (ancMatches && ancMatches.size === 1) {
      const target = Array.from(ancMatches)[0];
      finalCounts.set(target, (finalCounts.get(target) || 0) + flat.total);
      continue;
    }

    // Otherwise keep as standalone top-level tag (never guess when ambiguous)
    finalCounts.set(
      flat.canonical,
      (finalCounts.get(flat.canonical) || 0) + flat.total
    );
  }

  return finalCounts;
}

/**
 * Collects the tag taxonomy and usage counts across all media visible to the
 * requesting user's session (respecting allow/block lists and sharing projections).
 *
 * Reads .xmp sidecars on disk (via per-directory readdir + mtime cache) and
 * embedded hierarchical XMP packets (with fast JPEG APP1/ExtendedXMP marker
 * reading and persistent cache) so existing digiKam/Lightroom hierarchies are
 * accurately represented for the entire gallery.
 */
async function collectGalleryTaxonomyForSession(extension, session) {
  await loadDiskCacheOnce();

  const rawCounts = new Map();
  const cfg = extension.config.getConfig();
  const delim = cfg.hierarchyDelimiter || '|';
  const readRoot = path.resolve(extension.paths.ImageFolder);
  const writeRoot =
    cfg.sourceWriteRootOverride && cfg.sourceWriteRootOverride.trim()
      ? path.resolve(cfg.sourceWriteRootOverride.trim())
      : readRoot;

  const requestDirCache = new Map();
  const pendingTagged = [];
  const pendingUntagged = [];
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
          itemsToResolve.push({
            item,
            dbKeywords,
            sidecar: null,
            absImagePath: null,
            embedded: null,
          });
          continue;
        }

        const relDir = normalizeRelativeDir(item.directory);
        const absSidecarDir = resolveInsideRoot(writeRoot, relDir);
        const absReadDir = resolveInsideRoot(readRoot, relDir);
        const absImagePath = absReadDir ? path.join(absReadDir, item.name) : null;

        let sidecar = null;
        if (absSidecarDir) {
          const xmpLookup = await readDirEntryLookup(
            absSidecarDir,
            requestDirCache
          );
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
          const xmpLookup = await readDirEntryLookup(
            absReadDir,
            requestDirCache
          );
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

        const sidecarFullyAuthoritative =
          sidecar &&
          sidecar.hasKeywordSection &&
          (sidecar.authoritativeKeywords ||
            cfg.conflictStrategy === XmpConflictStrategy.SidecarWins) &&
          sidecar.hierarchicalTags.length > 0;

        if (absImagePath && !sidecarFullyAuthoritative) {
          const cachedEmb = embeddedCache.get(absImagePath);
          if (
            cachedEmb &&
            cachedEmb.delim === delim &&
            cachedEmb.fileSize === entry.fileSize
          ) {
            entry.embedded = cachedEmb.parsed;
          } else if (dbKeywords.length > 0) {
            pendingTagged.push(entry);
          } else if (!sidecar) {
            pendingUntagged.push(entry);
          }
        }

        itemsToResolve.push(entry);
      }

      if (batch.length < TAXONOMY_PAGE_SIZE) break;
    }
  } catch (err) {
    extension.Logger.warn('Taxonomy lookup failed:', err);
  }

  const pendingAll = [...pendingTagged, ...pendingUntagged];
  let remainingPending = pendingAll.length;

  if (pendingAll.length > 0) {
    const startMs = Date.now();
    let idx = 0;
    const limit = Math.min(pendingAll.length, EMBEDDED_BUDGET_PER_REQUEST);

    const worker = async () => {
      while (idx < limit && Date.now() - startMs < EMBEDDED_TIME_BUDGET_MS) {
        const entry = pendingAll[idx++];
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
      Array.from({ length: Math.min(EMBEDDED_CONCURRENCY, limit) }, () =>
        worker()
      )
    );

    remainingPending = Math.max(0, pendingAll.length - idx);
    if (idx < pendingAll.length) {
      scheduleBackgroundEmbeddedWarmup(
        pendingAll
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
      rawCounts.set(tag, (rawCounts.get(tag) || 0) + 1);
    }
  }

  const counts = reconcileGalleryTaxonomyCounts(rawCounts, delim);
  const pendingCount = Math.max(remainingPending, warmupQueuePending);

  return {
    counts,
    complete: pendingCount === 0,
    pendingCount,
  };
}

module.exports = {
  extractMediaKeywords,
  extractMediaRating,
  syncMediaMetadataToDb,
  collectGalleryTaxonomyForSession,
  reconcileGalleryTaxonomyCounts,
  startBackgroundTaxonomyWarmup,
  stopAndFlushTaxonomyCaches,
  clearTaxonomyCaches,
  resetTaxonomyCacheState,
  invalidateMediaTaxonomyCache,
};

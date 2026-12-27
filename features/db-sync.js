'use strict';

const {
  dedupeFaceRegions,
  dedupeHierarchicalAndFlat,
  getTagLeaf,
  normalizeFaceRegion,
  normalizeHierarchicalTag,
  normalizeStarRating,
  toFlatKeywords,
} = require('./xmp-parser');

const TAXONOMY_PAGE_SIZE = 500;
const TAXONOMY_MAX_PAGES = 50;
const TAXONOMY_INITIAL_BUDGET_MS = 180;
const TAXONOMY_BG_DELAY_MS = 80;
const TAXONOMY_CACHE_TTL_MS = 15 * 60 * 1000;
const TAXONOMY_CACHE_MAX_SESSIONS = 32;

const taxonomyCache = new Map();
const taxonomyInFlight = new Map();
const taxonomyBgTimers = new Set();
let taxonomyGeneration = 0;

const KNOWN_HIERARCHIES_MAX = 5000;
const knownHierarchiesBySession = new Map();

function getSessionCacheKey(session, delimiter) {
  const proj =
    session && typeof session.projectionKey === 'string'
      ? session.projectionKey
      : session && session.user && session.user.id !== undefined
      ? `user:${session.user.id}:${session.user.role}`
      : 'default';
  return `${proj}::${delimiter}`;
}

function getSessionHierarchyMap(session, delimiter, createIfMissing) {
  const key = getSessionCacheKey(session, delimiter);
  let map = knownHierarchiesBySession.get(key);
  if (!map && createIfMissing) {
    if (knownHierarchiesBySession.size >= TAXONOMY_CACHE_MAX_SESSIONS) {
      const oldest = knownHierarchiesBySession.keys().next().value;
      if (oldest !== undefined) knownHierarchiesBySession.delete(oldest);
    }
    map = new Map();
    knownHierarchiesBySession.set(key, map);
  }
  return map || null;
}

function rememberHierarchicalTags(tags, delimiter = '|', session = null) {
  const map = getSessionHierarchyMap(session, delimiter, true);
  for (const raw of Array.isArray(tags) ? tags : []) {
    const norm = normalizeHierarchicalTag(raw, delimiter);
    if (!norm || !norm.includes(delimiter)) continue;
    const leafLower = getTagLeaf(norm, delimiter).toLowerCase();
    if (!leafLower) continue;
    let paths = map.get(leafLower);
    if (!paths) {
      if (map.size >= KNOWN_HIERARCHIES_MAX) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
      paths = new Map();
      map.set(leafLower, paths);
    }
    const pathLower = norm.toLowerCase();
    if (!paths.has(pathLower)) {
      paths.set(pathLower, norm);
    }
  }
}

function expandCountsWithKnownHierarchies(counts, delimiter = '|', session = null) {
  const map = getSessionHierarchyMap(session, delimiter, false);
  const expanded = new Map();
  for (const [tag, count] of counts.entries()) {
    const norm = normalizeHierarchicalTag(tag, delimiter);
    if (!norm) continue;
    if (!norm.includes(delimiter) && map) {
      const known = map.get(norm.toLowerCase());
      if (known && known.size > 0) {
        for (const hPath of known.values()) {
          expanded.set(hPath, (expanded.get(hPath) || 0) + count);
        }
        continue;
      }
    }
    expanded.set(norm, (expanded.get(norm) || 0) + count);
  }
  return expanded;
}

function clearTaxonomyCache() {
  taxonomyGeneration += 1;
  for (const timer of taxonomyBgTimers) {
    clearTimeout(timer);
  }
  taxonomyBgTimers.clear();
  taxonomyCache.clear();
  taxonomyInFlight.clear();
  knownHierarchiesBySession.clear();
}

function updateTaxonomyCacheOnSave(
  session,
  delimiter,
  oldKeywords,
  newKeywords
) {
  const key = getSessionCacheKey(session, delimiter);
  const cached = taxonomyCache.get(key);
  if (!cached) return;

  const oldSet = new Set(toFlatKeywords(Array.isArray(oldKeywords) ? oldKeywords : [], delimiter));
  const newSet = new Set(toFlatKeywords(Array.isArray(newKeywords) ? newKeywords : [], delimiter));

  for (const tag of oldSet) {
    if (!newSet.has(tag)) {
      const next = (cached.counts.get(tag) || 1) - 1;
      if (next <= 0) cached.counts.delete(tag);
      else cached.counts.set(tag, next);
    }
  }
  for (const tag of newSet) {
    if (!oldSet.has(tag)) {
      cached.counts.set(tag, (cached.counts.get(tag) || 0) + 1);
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

function getMediaDimensions(media) {
  const size = media && media.metadata && media.metadata.size;
  if (
    size &&
    Number.isFinite(size.width) &&
    size.width > 0 &&
    Number.isFinite(size.height) &&
    size.height > 0
  ) {
    return { w: size.width, h: size.height, unit: 'pixel' };
  }
  return null;
}

/**
 * Converts PiGallery2 DB pixel-based FaceRegions to normalized center-based MWG-RS boxes.
 */
function extractMediaFaceRegions(media) {
  const faces = media && media.metadata && media.metadata.faces;
  const dims = getMediaDimensions(media);
  if (!Array.isArray(faces) || !dims) return [];
  const out = [];
  for (const f of faces) {
    if (!f || !f.name || !f.box) continue;
    const { left, top, width, height } = f.box;
    if (
      !Number.isFinite(left) ||
      !Number.isFinite(top) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0
    ) {
      continue;
    }
    const norm = normalizeFaceRegion({
      name: f.name,
      x: (left + width / 2) / dims.w,
      y: (top + height / 2) / dims.h,
      w: width / dims.w,
      h: height / dims.h,
    });
    if (norm) out.push(norm);
  }
  return dedupeFaceRegions(out);
}

/**
 * Converts normalized center-based MWG-RS boxes to PiGallery2 pixel-based FaceRegions.
 */
function normalizedFacesToPiGalleryFaces(faceRegions, dims) {
  if (!Array.isArray(faceRegions)) return [];
  if (!dims || !dims.w || !dims.h) {
    return dedupeFaceRegions(faceRegions).map((f) => ({ name: f.name }));
  }
  return dedupeFaceRegions(faceRegions).map((f) => {
    const left = Math.max(
      0,
      Math.min(dims.w - 1, Math.round((f.x - f.w / 2) * dims.w))
    );
    const top = Math.max(
      0,
      Math.min(dims.h - 1, Math.round((f.y - f.h / 2) * dims.h))
    );
    const width = Math.max(
      1,
      Math.min(dims.w - left, Math.round(f.w * dims.w))
    );
    const height = Math.max(
      1,
      Math.min(dims.h - top, Math.round(f.h * dims.h))
    );
    return {
      name: f.name,
      box: { left, top, width, height },
    };
  });
}

/**
 * Syncs updated keywords, star rating, and face regions immediately to the PiGallery2 DB via
 * the official projection-checked IExtensionMediaRepository.save() API, which also
 * automatically invalidates the affected directory cache.
 */
async function syncMediaMetadataToDb(
  extension,
  repository,
  media,
  keywords,
  rating,
  faceRegions = undefined
) {
  rememberHierarchicalTags(keywords, '|');
  // PiGallery2 natively displays and indexes flat leaf keywords (dc:subject),
  // never pipe-delimited hierarchical paths (which live in XMP lr/digiKam tags).
  const cleanKeywords = toFlatKeywords(keywords, '|');

  if (!media.metadata) {
    media.metadata = {};
  }
  media.metadata.keywords = cleanKeywords;

  if (rating !== undefined) {
    media.metadata.rating = normalizeStarRating(rating) ?? 0;
  }

  if (faceRegions !== undefined) {
    const dims = getMediaDimensions(media);
    media.metadata.faces = normalizedFacesToPiGalleryFaces(faceRegions, dims);
  }

  await repository.save(media);

  extension.Logger.info(
    `Synced PiGallery2 DB for "${media.name}": ${cleanKeywords.length} keywords${
      rating !== undefined ? `, rating: ${rating}★` : ''
    }${faceRegions !== undefined ? `, faces: ${faceRegions.length}` : ''}`
  );
}

function getRelativeDirectoryPath(media) {
  if (!media || !media.directory) return '';
  const parts = [media.directory.path || '', media.directory.name || '']
    .join('/')
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.');
  return parts.join('/');
}

/**
 * Fast DB-only lookup of tags used by sibling media in the current photo's
 * directory (~2-5ms, projection-safe).
 */
async function collectFolderTagsForSession(extension, session, media) {
  try {
    if (!extension.gallery || typeof extension.gallery.getDirectory !== 'function') {
      return [];
    }
    const delim = '|';
    const dirPath = getRelativeDirectoryPath(media);
    const dir = await extension.gallery.getDirectory(session, dirPath);
    if (!dir || !Array.isArray(dir.media)) return [];

    const sessionHierarchies = getSessionHierarchyMap(session, delim, false);
    const seen = new Map();
    for (const item of dir.media) {
      for (const tag of extractMediaKeywords(item, delim)) {
        if (tag.includes(delim)) {
          rememberHierarchicalTags([tag], delim, session);
          const lower = tag.toLowerCase();
          if (!seen.has(lower)) seen.set(lower, tag);
        } else {
          const known = sessionHierarchies
            ? sessionHierarchies.get(tag.toLowerCase())
            : null;
          if (known && known.size > 0) {
            for (const hPath of known.values()) {
              const lower = hPath.toLowerCase();
              if (!seen.has(lower)) seen.set(lower, hPath);
            }
          } else {
            const lower = tag.toLowerCase();
            if (!seen.has(lower)) seen.set(lower, tag);
          }
        }
      }
    }
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

function ingestBatchIntoCounts(batch, counts, delimiter) {
  for (const item of batch) {
    const keywords = extractMediaKeywords(item, delimiter);
    for (const tag of keywords) {
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
}

function scheduleBackgroundTaxonomyPages({
  extension,
  repo,
  cacheKey,
  counts,
  delimiter,
  startPage,
  gen,
}) {
  let page = startPage;
  const runNext = () => {
    const timer = setTimeout(async () => {
      taxonomyBgTimers.delete(timer);
      if (gen !== taxonomyGeneration) return;
      const entry = taxonomyCache.get(cacheKey);
      if (!entry || entry.counts !== counts) return;

      try {
        const batch = await repo.find(undefined, {
          skip: page * TAXONOMY_PAGE_SIZE,
          take: TAXONOMY_PAGE_SIZE,
        });
        if (gen !== taxonomyGeneration) return;
        if (batch.length === 0) {
          entry.complete = true;
          return;
        }
        ingestBatchIntoCounts(batch, counts, delimiter);
        entry.updatedAt = Date.now();
        page += 1;
        if (batch.length < TAXONOMY_PAGE_SIZE || page >= TAXONOMY_MAX_PAGES) {
          entry.complete = true;
          return;
        }
        runNext();
      } catch (err) {
        extension.Logger.debug('Background taxonomy slice skipped:', err);
      }
    }, TAXONOMY_BG_DELAY_MS);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    taxonomyBgTimers.add(timer);
  };
  runNext();
}

/**
 * Collects known tag usage counts across media visible to the requesting user's
 * session (cached per official session.projectionKey). Uses a strict initial
 * time budget (~180ms) so requests on Raspberry Pi / NAS never stall, and
 * finishes remaining pages gently in background slices.
 */
async function collectGalleryTaxonomyForSession(extension, session) {
  const delim = '|';
  const cacheKey = getSessionCacheKey(session, delim);
  const now = Date.now();

  const cached = taxonomyCache.get(cacheKey);
  if (cached && now - cached.updatedAt < TAXONOMY_CACHE_TTL_MS) {
    return expandCountsWithKnownHierarchies(cached.counts, delim, session);
  }

  if (taxonomyInFlight.has(cacheKey)) {
    const shared = await taxonomyInFlight.get(cacheKey);
    return expandCountsWithKnownHierarchies(shared, delim, session);
  }

  const gen = taxonomyGeneration;
  const loadPromise = (async () => {
    const counts = new Map();
    try {
      const repo = extension.gallery.getMediaRepository(session);
      const startedAt = Date.now();
      let nextPage = 0;
      let complete = false;

      for (let page = 0; page < TAXONOMY_MAX_PAGES; page++) {
        const batch = await repo.find(undefined, {
          skip: page * TAXONOMY_PAGE_SIZE,
          take: TAXONOMY_PAGE_SIZE,
        });
        nextPage = page + 1;

        if (batch.length === 0) {
          complete = true;
          break;
        }

        ingestBatchIntoCounts(batch, counts, delim);

        if (batch.length < TAXONOMY_PAGE_SIZE) {
          complete = true;
          break;
        }

        if (Date.now() - startedAt >= TAXONOMY_INITIAL_BUDGET_MS) {
          break;
        }
        await new Promise((resolve) => setImmediate(resolve));
      }

      if (gen === taxonomyGeneration) {
        taxonomyCache.set(cacheKey, {
          updatedAt: Date.now(),
          counts,
          complete,
        });
        while (taxonomyCache.size > TAXONOMY_CACHE_MAX_SESSIONS) {
          const oldest = taxonomyCache.keys().next().value;
          if (oldest === undefined) break;
          taxonomyCache.delete(oldest);
        }
        if (!complete && nextPage < TAXONOMY_MAX_PAGES) {
          scheduleBackgroundTaxonomyPages({
            extension,
            repo,
            cacheKey,
            counts,
            delimiter: delim,
            startPage: nextPage,
            gen,
          });
        }
      }
    } catch (err) {
      extension.Logger.debug('Taxonomy lookup skipped:', err);
    }
    return counts;
  })();

  taxonomyInFlight.set(cacheKey, loadPromise);
  try {
    const result = await loadPromise;
    return expandCountsWithKnownHierarchies(result, delim, session);
  } finally {
    taxonomyInFlight.delete(cacheKey);
  }
}

function isTaxonomyCacheComplete(extension, session) {
  const delim = '|';
  const cacheKey = getSessionCacheKey(session, delim);
  const cached = taxonomyCache.get(cacheKey);
  return Boolean(cached && cached.complete);
}

module.exports = {
  extractMediaKeywords,
  extractMediaRating,
  getMediaDimensions,
  extractMediaFaceRegions,
  normalizedFacesToPiGalleryFaces,
  syncMediaMetadataToDb,
  collectFolderTagsForSession,
  collectGalleryTaxonomyForSession,
  isTaxonomyCacheComplete,
  updateTaxonomyCacheOnSave,
  clearTaxonomyCache,
  rememberHierarchicalTags,
  getSessionCacheKey,
};

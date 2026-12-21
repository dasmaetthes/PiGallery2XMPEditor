'use strict';

const {
  dedupeHierarchicalAndFlat,
  normalizeHierarchicalTag,
  normalizeStarRating,
} = require('./xmp-parser');

const TAXONOMY_PAGE_SIZE = 1000;
const TAXONOMY_MAX_PAGES = 200;
const TAXONOMY_CACHE_TTL_MS = 5 * 60 * 1000;
const TAXONOMY_CACHE_MAX_SESSIONS = 32;

const taxonomyCache = new Map();
const taxonomyInFlight = new Map();

function getSessionCacheKey(session, delimiter) {
  const proj =
    session && typeof session.projectionKey === 'string'
      ? session.projectionKey
      : session && session.user && session.user.id !== undefined
      ? `user:${session.user.id}:${session.user.role}`
      : 'default';
  return `${proj}::${delimiter}`;
}

function clearTaxonomyCache() {
  taxonomyCache.clear();
  taxonomyInFlight.clear();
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

  const oldSet = new Set(Array.isArray(oldKeywords) ? oldKeywords : []);
  const newSet = new Set(Array.isArray(newKeywords) ? newKeywords : []);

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

  if (!media.metadata) {
    media.metadata = {};
  }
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

/**
 * Collects known tag usage counts across media visible to the requesting user's
 * session (cached per official session.projectionKey for fast autocomplete & Last 5).
 */
async function collectGalleryTaxonomyForSession(extension, session) {
  const delim = extension.config.getConfig().hierarchyDelimiter || '|';
  const cacheKey = getSessionCacheKey(session, delim);
  const now = Date.now();

  const cached = taxonomyCache.get(cacheKey);
  if (cached && now - cached.updatedAt < TAXONOMY_CACHE_TTL_MS) {
    return new Map(cached.counts);
  }

  if (taxonomyInFlight.has(cacheKey)) {
    const shared = await taxonomyInFlight.get(cacheKey);
    return new Map(shared);
  }

  const loadPromise = (async () => {
    const counts = new Map();
    try {
      const repo = extension.gallery.getMediaRepository(session);
      for (let page = 0; page < TAXONOMY_MAX_PAGES; page++) {
        const batch = await repo.find(undefined, {
          skip: page * TAXONOMY_PAGE_SIZE,
          take: TAXONOMY_PAGE_SIZE,
        });
        if (batch.length === 0) break;

        for (const item of batch) {
          const keywords = extractMediaKeywords(item, delim);
          for (const tag of keywords) {
            counts.set(tag, (counts.get(tag) || 0) + 1);
          }
        }

        if (batch.length < TAXONOMY_PAGE_SIZE) break;
      }

      taxonomyCache.set(cacheKey, {
        updatedAt: Date.now(),
        counts,
      });
      while (taxonomyCache.size > TAXONOMY_CACHE_MAX_SESSIONS) {
        const oldest = taxonomyCache.keys().next().value;
        if (oldest === undefined) break;
        taxonomyCache.delete(oldest);
      }
    } catch (err) {
      extension.Logger.debug('Taxonomy lookup skipped:', err);
    }
    return counts;
  })();

  taxonomyInFlight.set(cacheKey, loadPromise);
  try {
    const result = await loadPromise;
    return new Map(result);
  } finally {
    taxonomyInFlight.delete(cacheKey);
  }
}

module.exports = {
  extractMediaKeywords,
  extractMediaRating,
  syncMediaMetadataToDb,
  collectGalleryTaxonomyForSession,
  updateTaxonomyCacheOnSave,
  clearTaxonomyCache,
};

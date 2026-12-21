'use strict';

const { normalizeHierarchicalTag, normalizeStarRating } = require('./xmp-parser');

const TAXONOMY_PAGE_SIZE = 1000;
const TAXONOMY_MAX_PAGES = 20;

function extractMediaKeywords(media, delimiter) {
  const raw = media && media.metadata && media.metadata.keywords;
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw
        .map((k) => normalizeHierarchicalTag(String(k), delimiter))
        .filter(Boolean)
    )
  );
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

/**
 * Collects the tag taxonomy and usage counts across all media visible to the
 * requesting user's session (respecting allow/block lists and sharing projections).
 */
async function collectGalleryTaxonomyForSession(extension, session) {
  const counts = new Map();
  const delim = extension.config.getConfig().hierarchyDelimiter || '|';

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
  } catch (err) {
    extension.Logger.debug('Taxonomy lookup skipped:', err);
  }

  return counts;
}

module.exports = {
  extractMediaKeywords,
  extractMediaRating,
  syncMediaMetadataToDb,
  collectGalleryTaxonomyForSession,
};

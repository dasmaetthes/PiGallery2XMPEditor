'use strict';

const path = require('path');
const {
  createExtensionError,
  readPhotoXmp,
  writePhotoSidecarXmp,
} = require('./xmp-sidecar');
const {
  normalizeHierarchicalTag,
  normalizeStarRating,
} = require('./xmp-parser');
const {
  collectFolderTagsForSession,
  collectGalleryTaxonomyForSession,
  extractMediaKeywords,
  extractMediaRating,
  isTaxonomyCacheComplete,
  syncMediaMetadataToDb,
  updateTaxonomyCacheOnSave,
} = require('./db-sync');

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

function isPhotoMedia(media) {
  const lower = String((media && media.name) || '').toLowerCase();
  return !VIDEO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

const TAG_ICON_SVG = {
  items:
    '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><circle cx="7" cy="7" r="1.5" fill="currentColor"/>',
  viewBox: '0 0 24 24',
};

let recentTagsHistory = [];

function recordRecentTags(tags, delimiter) {
  for (const raw of tags) {
    const norm = normalizeHierarchicalTag(raw, delimiter);
    if (!norm) continue;
    recentTagsHistory = [
      norm,
      ...recentTagsHistory.filter((t) => t !== norm),
    ].slice(0, 5);
  }
}

function getRelativeMediaPath(media) {
  const rawParts = media.directory
    ? [media.directory.path || '', media.directory.name || '', media.name]
    : [media.name];
  return rawParts
    .join('/')
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.')
    .join('/');
}

const { version: EXTENSION_VERSION } = require('../package.json');

const API_VERSION = 1;
const MAX_TAGS_PER_PHOTO = 500;
const MAX_TAG_LENGTH = 256;
const MAX_BATCH_ITEMS = 100;
const MAX_TAXONOMY_QUERY_LEN = 128;
const MAX_TAXONOMY_LIMIT = 500;

function sanitizeTagArray(raw, fieldName) {
  if (!Array.isArray(raw)) {
    throw createExtensionError(400, `"${fieldName}" must be an array of strings.`);
  }
  if (raw.length > MAX_TAGS_PER_PHOTO) {
    throw createExtensionError(
      400,
      `"${fieldName}" exceeds maximum of ${MAX_TAGS_PER_PHOTO} tags.`
    );
  }
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string' && typeof item !== 'number') {
      throw createExtensionError(400, `"${fieldName}" entries must be strings.`);
    }
    const cleaned = String(item)
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim();
    if (!cleaned) continue;
    if (cleaned.length > MAX_TAG_LENGTH) {
      throw createExtensionError(
        400,
        `Tag exceeds maximum length of ${MAX_TAG_LENGTH} characters.`
      );
    }
    out.push(cleaned);
  }
  return out;
}

function parseOptionalRating(raw, hasKey) {
  if (!hasKey || raw === undefined) return { provided: false, value: undefined };
  if (raw === null || raw === '') return { provided: true, value: 0 };
  if (typeof raw !== 'number' && typeof raw !== 'string') {
    throw createExtensionError(400, '"rating" must be a number between 0 and 5.');
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > 5) {
    throw createExtensionError(400, '"rating" must be a number between 0 and 5.');
  }
  return { provided: true, value: normalizeStarRating(num) };
}

function parseSubmitPayload(raw) {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const hasTags = Object.prototype.hasOwnProperty.call(obj, 'tags') && obj.tags !== undefined;
  const hasAddTags =
    Object.prototype.hasOwnProperty.call(obj, 'addTags') && obj.addTags !== undefined;
  const hasRemoveTags =
    Object.prototype.hasOwnProperty.call(obj, 'removeTags') && obj.removeTags !== undefined;
  const hasRating = Object.prototype.hasOwnProperty.call(obj, 'rating');

  const tags = hasTags ? sanitizeTagArray(obj.tags, 'tags') : undefined;
  const addTags = hasAddTags ? sanitizeTagArray(obj.addTags, 'addTags') : [];
  const removeTags = hasRemoveTags
    ? sanitizeTagArray(obj.removeTags, 'removeTags')
    : [];
  const newlyAdded = Array.isArray(obj.newlyAdded)
    ? sanitizeTagArray(obj.newlyAdded, 'newlyAdded')
    : hasTags
    ? tags
    : addTags;
  const ratingInfo = parseOptionalRating(obj.rating, hasRating);

  return {
    hasTags,
    hasAddTags,
    hasRemoveTags,
    hasRating: ratingInfo.provided,
    tags,
    addTags,
    removeTags,
    newlyAdded,
    rating: ratingInfo.value,
  };
}

function applyIncrementalTagChanges(currentTags, addTags, removeTags, delimiter) {
  const removeSet = new Set(
    removeTags
      .map((t) => normalizeHierarchicalTag(t, delimiter).toLowerCase())
      .filter(Boolean)
  );
  const seen = new Set();
  const next = [];

  for (const raw of currentTags) {
    const norm = normalizeHierarchicalTag(raw, delimiter);
    if (!norm) continue;
    const lower = norm.toLowerCase();
    if (removeSet.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    next.push(norm);
  }
  for (const raw of addTags) {
    const norm = normalizeHierarchicalTag(raw, delimiter);
    if (!norm) continue;
    const lower = norm.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    next.push(norm);
  }
  return next;
}

async function collectGalleryTaxonomy(extension, session, query = {}) {
  const counts = await collectGalleryTaxonomyForSession(extension, session);

  let sorted = Array.from(counts.entries()).sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return a[0].localeCompare(b[0]);
  });

  const cfg = extension.config.getConfig();
  const delim = cfg.hierarchyDelimiter || '|';

  const lastFive = [...recentTagsHistory];
  for (const [tag] of sorted) {
    if (lastFive.length >= 5) break;
    if (!lastFive.includes(tag)) lastFive.push(tag);
  }

  const rawQ = typeof query.q === 'string' ? query.q.trim().slice(0, MAX_TAXONOMY_QUERY_LEN) : '';
  if (rawQ) {
    const qLower = rawQ.toLowerCase();
    const prefix = [];
    const sub = [];
    for (const entry of sorted) {
      const tagLower = entry[0].toLowerCase();
      const parts = tagLower.split(delim);
      const leafLower = parts[parts.length - 1] || tagLower;
      if (tagLower.startsWith(qLower) || leafLower.startsWith(qLower)) {
        prefix.push(entry);
      } else if (tagLower.includes(qLower)) {
        sub.push(entry);
      }
    }
    sorted = [...prefix, ...sub];
  }

  if (query.limit !== undefined && query.limit !== '') {
    const parsedLimit = Number(query.limit);
    if (Number.isFinite(parsedLimit) && parsedLimit > 0) {
      const clamped = Math.min(MAX_TAXONOMY_LIMIT, Math.floor(parsedLimit));
      sorted = sorted.slice(0, clamped);
    }
  }

  return {
    delimiter: delim,
    allTags: sorted.map(([tag]) => tag),
    lastFive: lastFive.slice(0, 5),
    counts: Object.fromEntries(sorted),
    complete: isTaxonomyCacheComplete(extension, session),
  };
}

async function persistMetadataAndSyncDb({
  extension,
  media,
  repository,
  session,
  tags,
  addTags = [],
  removeTags = [],
  newlyAdded = [],
  rating,
}) {
  if (!isPhotoMedia(media)) {
    throw createExtensionError(
      400,
      'XMP sidecar editing is supported for photos only.'
    );
  }

  const config = extension.config.getConfig();
  const delim = config.hierarchyDelimiter || '|';
  const mediaPath = getRelativeMediaPath(media);
  const normalizedRating = normalizeStarRating(rating);

  const existingKeywords = extractMediaKeywords(media, delim);
  const existingRating = extractMediaRating(media);

  let preloadedCurrent = null;
  let targetTags = tags;
  if (targetTags === undefined) {
    preloadedCurrent = await readPhotoXmp(
      extension.paths.ImageFolder,
      mediaPath,
      config,
      existingKeywords,
      existingRating
    );
    targetTags = applyIncrementalTagChanges(
      preloadedCurrent.activeTags,
      addTags,
      removeTags,
      delim
    );
  }

  recordRecentTags(newlyAdded, delim);

  const updated = await writePhotoSidecarXmp(
    extension.paths.ImageFolder,
    mediaPath,
    targetTags,
    config,
    existingKeywords,
    normalizedRating,
    existingRating,
    preloadedCurrent
  );

  let dbSynced = false;
  if (config.immediateDbSync) {
    await syncMediaMetadataToDb(
      extension,
      repository,
      media,
      updated.activeTags,
      normalizedRating !== undefined ? normalizedRating : updated.activeRating
    );
    dbSynced = true;
  }

  if (session) {
    updateTaxonomyCacheOnSave(session, delim, existingKeywords, updated.activeTags);
  }

  return { updated, dbSynced };
}

const registerTagActions = (extension) => {
  const cfg = () => extension.config.getConfig();
  const minRole = Number(cfg().minEditRole) || 4;

  // Discovery endpoint for mobile/external clients (e.g. pigallery2_android).
  // Accessible to any authenticated PiGallery2 session (LimitedGuest = 1) so
  // clients can detect installation and check whether the user has edit rights.
  extension.RESTApi.get.jsonResponse(
    ['/xmp/capabilities'],
    1,
    async ({ user }) => {
      const config = cfg();
      const currentMinRole = Number(config.minEditRole) || 4;
      const userRole = user && typeof user.role === 'number' ? user.role : 0;
      return {
        name: 'PiGallery2XMPEditor',
        version: EXTENSION_VERSION,
        apiVersion: API_VERSION,
        canEdit: userRole >= currentMinRole,
        minEditRole: currentMinRole,
        userRole,
        delimiter: config.hierarchyDelimiter || '|',
        supportsTags: true,
        supportsRating: true,
        supportsBatch: true,
        maxBatchSize: MAX_BATCH_ITEMS,
        endpoints: {
          capabilities: '/xmp/capabilities',
          photo: '/xmp/photo/*mediaPath',
          rating: '/xmp/rating/*mediaPath',
          taxonomy: '/xmp/taxonomy',
          batch: '/xmp/batch',
          preview: '/xmp/preview/*mediaPath',
        },
      };
    }
  );

  // Read XMP metadata (embedded + companion sidecar) for a specific photo
  extension.RESTApi.get.mediaJsonResponse(
    ['/xmp/photo/*mediaPath'],
    minRole,
    false,
    async ({ media, session }) => {
      if (!isPhotoMedia(media)) {
        throw createExtensionError(
          400,
          'XMP sidecar reading is supported for photos only.'
        );
      }
      const config = cfg();
      const delim = config.hierarchyDelimiter || '|';
      const mediaPath = getRelativeMediaPath(media);

      const [resolved, folderTags] = await Promise.all([
        readPhotoXmp(
          extension.paths.ImageFolder,
          mediaPath,
          config,
          extractMediaKeywords(media, delim),
          extractMediaRating(media)
        ),
        collectFolderTagsForSession(extension, session, media),
      ]);

      return {
        delimiter: delim,
        originalPath: mediaPath,
        sidecarFile: path.basename(resolved.sidecarPath),
        origin: resolved.origin,
        conflictStatus: resolved.conflictStatus,
        tags: resolved.activeTags,
        rating: resolved.activeRating ?? 0,
        folderTags,
      };
    }
  );

  // Stream a pre-generated gallery thumbnail for instant tag editor popup preview
  extension.RESTApi.get.mediaRawResponse(
    ['/xmp/preview/*mediaPath'],
    minRole,
    async ({ media, session, res }) => {
      const mediaPath = getRelativeMediaPath(media);
      // Omit minSize to hit the smallest thumbnail already cached by the gallery grid
      const thumbPath = await extension.gallery.getThumbnail(
        session,
        mediaPath
      );
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.sendFile(thumbPath);
    }
  );

  // Return known tags, usage counts, and Last 5 for the requesting user's session.
  // Supports optional ?q=<filter>&limit=<1..500> for fast mobile autocomplete.
  extension.RESTApi.get.jsonResponse(
    ['/xmp/taxonomy'],
    minRole,
    async ({ session, query }) =>
      collectGalleryTaxonomy(extension, session, query)
  );

  const handlePhotoWrite = async ({ media, repository, session, body, query }) => {
    const parsed = parseSubmitPayload(body);
    if (
      !parsed.hasTags &&
      !parsed.hasAddTags &&
      !parsed.hasRemoveTags &&
      !parsed.hasRating
    ) {
      throw createExtensionError(
        400,
        'Provide at least one of "tags", "addTags", "removeTags", or "rating".'
      );
    }

    const { updated, dbSynced } = await persistMetadataAndSyncDb({
      extension,
      media,
      repository,
      session,
      tags: parsed.tags,
      addTags: parsed.addTags,
      removeTags: parsed.removeTags,
      newlyAdded: parsed.newlyAdded,
      rating: parsed.rating,
    });

    const response = {
      saved: true,
      dbSynced,
      originalPath: updated.relativePath,
      sidecarFile: path.basename(updated.sidecarPath),
      origin: updated.origin,
      conflictStatus: updated.conflictStatus,
      tags: updated.activeTags,
      rating: updated.activeRating ?? 0,
    };

    if (query && (query.includeTaxonomy === 'true' || query.includeTaxonomy === '1')) {
      response.taxonomy = await collectGalleryTaxonomy(extension, session);
    }
    return response;
  };

  // Write/update XMP sidecar via REST API (POST or PUT; full or incremental)
  extension.RESTApi.post.mediaJsonResponse(
    ['/xmp/photo/*mediaPath'],
    minRole,
    false,
    handlePhotoWrite
  );
  extension.RESTApi.put.mediaJsonResponse(
    ['/xmp/photo/*mediaPath'],
    minRole,
    false,
    handlePhotoWrite
  );

  // Dedicated star-rating endpoint (0-5; 0 clears rating without modifying tags)
  const handleRatingWrite = async ({ media, repository, session, body }) => {
    const obj = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const ratingInfo = parseOptionalRating(
      obj.rating,
      Object.prototype.hasOwnProperty.call(obj, 'rating')
    );
    if (!ratingInfo.provided) {
      throw createExtensionError(400, 'Missing "rating" (0-5).');
    }

    const { updated, dbSynced } = await persistMetadataAndSyncDb({
      extension,
      media,
      repository,
      session,
      tags: undefined,
      rating: ratingInfo.value,
    });

    return {
      saved: true,
      dbSynced,
      originalPath: updated.relativePath,
      origin: updated.origin,
      rating: updated.activeRating ?? 0,
      tags: updated.activeTags,
    };
  };

  extension.RESTApi.put.mediaJsonResponse(
    ['/xmp/rating/*mediaPath'],
    minRole,
    false,
    handleRatingWrite
  );
  extension.RESTApi.post.mediaJsonResponse(
    ['/xmp/rating/*mediaPath'],
    minRole,
    false,
    handleRatingWrite
  );

  // Batch edit tags and/or star ratings for multiple photos in a single request.
  // All paths are checked against the requesting user's session projection.
  extension.RESTApi.post.jsonResponse(
    ['/xmp/batch'],
    minRole,
    async ({ session, body }) => {
      const obj =
        body && typeof body === 'object' && !Array.isArray(body) ? body : {};
      if (!Array.isArray(obj.items) || obj.items.length === 0) {
        throw createExtensionError(
          400,
          '"items" must be a non-empty array of relative media paths.'
        );
      }

      const uniquePaths = [];
      const seenPaths = new Set();
      for (const rawItem of obj.items) {
        if (typeof rawItem !== 'string') {
          throw createExtensionError(400, '"items" entries must be path strings.');
        }
        const cleaned = rawItem.replace(/\\/g, '/').trim();
        if (!cleaned) continue;
        if (/[\u0000-\u001f\u007f]/.test(cleaned) || cleaned.split('/').includes('..')) {
          throw createExtensionError(400, 'Invalid media path in "items".');
        }
        if (!seenPaths.has(cleaned)) {
          seenPaths.add(cleaned);
          uniquePaths.push(cleaned);
        }
      }
      if (uniquePaths.length === 0) {
        throw createExtensionError(400, '"items" contains no valid media paths.');
      }
      if (uniquePaths.length > MAX_BATCH_ITEMS) {
        throw createExtensionError(
          400,
          `Batch size exceeds maximum of ${MAX_BATCH_ITEMS} items.`
        );
      }

      const parsed = parseSubmitPayload(obj);
      if (
        !parsed.hasTags &&
        !parsed.hasAddTags &&
        !parsed.hasRemoveTags &&
        !parsed.hasRating
      ) {
        throw createExtensionError(
          400,
          'Provide at least one of "tags", "addTags", "removeTags", or "rating".'
        );
      }

      // Projection-checked bulk media lookup (rejects if any path is hidden/missing)
      const mediaList = await extension.gallery.getMediaList(
        session,
        uniquePaths
      );
      const repository = extension.gallery.getMediaRepository(session);

      const results = [];
      let savedCount = 0;
      let failedCount = 0;

      for (const media of mediaList) {
        const mediaPath = getRelativeMediaPath(media);
        try {
          const { updated, dbSynced } = await persistMetadataAndSyncDb({
            extension,
            media,
            repository,
            session,
            tags: parsed.tags,
            addTags: parsed.addTags,
            removeTags: parsed.removeTags,
            newlyAdded: parsed.newlyAdded,
            rating: parsed.rating,
          });
          savedCount += 1;
          results.push({
            path: mediaPath,
            saved: true,
            dbSynced,
            tags: updated.activeTags,
            rating: updated.activeRating ?? 0,
          });
        } catch (err) {
          failedCount += 1;
          results.push({
            path: mediaPath,
            saved: false,
            error:
              err && err.isExtensionError
                ? err.message
                : 'Failed to update photo metadata.',
          });
        }
      }

      return {
        saved: savedCount,
        failed: failedCount,
        results,
      };
    }
  );

  const popupEditorElement = extension.ui.addClientElement(
    'client/xmp-tag-editor.js',
    { minRole }
  );

  extension.ui.addAction({
    id: 'PiGallery2XMPEditor',
    label: 'Edit tags & rating',
    svgIcon: TAG_ICON_SVG,
    target: 'media',
    placements: {
      mediaTile: {
        show: cfg().alwaysShowOverlayButton ? 'always' : 'hover',
      },
      infoPanel: { after: 'keywords' },
      lightbox: {},
    },
    when: {
      media: 'photo',
      minRole,
    },
    action: {
      element: popupEditorElement,
      after: 'reloadContent',
      invalidateDirectory: false,
      handler: async ({ media, data, repository, session }) => {
        const parsed = parseSubmitPayload(data);
        await persistMetadataAndSyncDb({
          extension,
          media,
          repository,
          session,
          tags: parsed.tags ?? [],
          newlyAdded: parsed.newlyAdded,
          rating: parsed.rating,
        });
      },
    },
  });
};

module.exports = {
  registerTagActions,
  parseSubmitPayload,
  applyIncrementalTagChanges,
};

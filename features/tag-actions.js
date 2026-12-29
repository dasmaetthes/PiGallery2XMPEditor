'use strict';

const path = require('path');
const {
  createExtensionError,
  normalizeRelativeMediaPath,
  readPhotoXmp,
  writePhotoSidecarXmp,
} = require('./xmp-sidecar');
const { isOverlappingFaceBox } = require('./face-store');
const {
  dedupeFaceRegions,
  getTagLeaf,
  normalizeFaceRegion,
  normalizeHierarchicalTag,
  normalizeStarRating,
} = require('./xmp-parser');
const {
  collectFolderTagsForSession,
  collectGalleryTaxonomyForSession,
  extractMediaKeywords,
  extractMediaRating,
  getMediaDimensions,
  getSessionCacheKey,
  isTaxonomyCacheComplete,
  rememberHierarchicalTags,
  syncMediaMetadataToDb,
  updateTaxonomyCacheOnSave,
} = require('./db-sync');
const { getLocalizedMap, getMessagesForLocale } = require('./xliff-i18n');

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

function isVideoMedia(media) {
  if (!media) return false;
  if (media.metadata && typeof media.metadata.duration === 'number') {
    return true;
  }
  const lower = String(media.name || '').toLowerCase();
  return VIDEO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function isPhotoMedia(media) {
  return !isVideoMedia(media);
}

async function runWithConcurrency(items, concurrency, workerFn) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const limit = Math.max(1, Math.min(Number(concurrency) || 1, items.length));
  const results = new Array(items.length);
  let nextIndex = 0;

  const runner = async () => {
    while (true) {
      const idx = nextIndex;
      nextIndex += 1;
      if (idx >= items.length) break;
      results[idx] = await workerFn(items[idx], idx);
    }
  };

  const workers = [];
  for (let i = 0; i < limit; i++) {
    workers.push(runner());
  }
  await Promise.all(workers);
  return results;
}

const TAG_ICON_SVG = {
  items:
    '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><circle cx="7" cy="7" r="1.5" fill="currentColor"/>',
  viewBox: '0 0 24 24',
};

const FACE_REVIEW_ICON_SVG = {
  items:
    '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4" fill="none" stroke="currentColor" stroke-width="2"/><polyline points="17 11 19 13 23 9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  viewBox: '0 0 24 24',
};

const STAR_DIGIT_PATHS = {
  1: 'M3.1 8.4 L5.7 6.0 L5.7 18.0 M3.1 18.0 L8.3 18.0',
  2: 'M2.2 8.4 C2.5 6.6 3.8 6.0 5.3 6.0 C7.1 6.0 8.2 7.1 8.2 8.6 C8.2 10.6 5.9 12.6 2.2 18.0 L8.4 18.0',
  3: 'M2.3 7.3 C3.0 6.3 4.1 6.0 5.3 6.0 C7.0 6.0 8.1 7.0 8.1 8.5 C8.1 10.1 7.0 11.3 4.9 11.5 C7.2 11.7 8.4 13.1 8.4 14.9 C8.4 16.8 7.0 18.0 5.1 18.0 C3.7 18.0 2.6 17.4 2.0 16.4',
  4: 'M7.1 18.0 L7.1 6.0 L1.9 14.0 L8.7 14.0',
  5: 'M8.0 6.0 L2.8 6.0 L2.4 11.2 C3.1 10.7 4.0 10.4 5.1 10.4 C7.1 10.4 8.4 11.8 8.4 14.2 C8.4 16.7 7.0 18.0 4.9 18.0 C3.6 18.0 2.6 17.4 2.0 16.5',
};

const STAR_OVERLAY_STAR_PATH =
  'M17.2,6.3 L18.8,10.3 L23.0,10.5 L19.7,13.2 L20.8,17.3 L17.2,15.1 L13.6,17.3 L14.7,13.2 L11.4,10.5 L15.6,10.3 Z';

function buildStarOverlaySvg(rating) {
  const digitPath = STAR_DIGIT_PATHS[rating];
  return {
    viewBox: '0 0 24 24',
    items: `<path fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" d="${digitPath}"/><path fill="#fbbf24" d="${STAR_OVERLAY_STAR_PATH}"/>`,
  };
}

const RECENT_TAGS_MAX_SESSIONS = 64;
const recentTagsBySession = new Map();

function getRecentTagsForSession(session, delimiter = '|') {
  const key = getSessionCacheKey(session, delimiter);
  return recentTagsBySession.get(key) || [];
}

function recordRecentTags(tags, delimiter, session = null) {
  if (!Array.isArray(tags) || tags.length === 0) return;
  const key = getSessionCacheKey(session, delimiter);
  let history = recentTagsBySession.get(key) || [];
  for (const raw of tags) {
    const norm = normalizeHierarchicalTag(raw, delimiter);
    if (!norm) continue;
    history = [norm, ...history.filter((t) => t !== norm)].slice(0, 5);
  }
  if (!recentTagsBySession.has(key) && recentTagsBySession.size >= RECENT_TAGS_MAX_SESSIONS) {
    const oldest = recentTagsBySession.keys().next().value;
    if (oldest !== undefined) recentTagsBySession.delete(oldest);
  }
  recentTagsBySession.set(key, history);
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
const MAX_FACES_PER_PHOTO = 100;
const MAX_PERSON_NAME_LENGTH = 128;
const MAX_FACE_ID_LENGTH = 64;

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

function sanitizeFaceRegions(raw, fieldName = 'faces') {
  if (!Array.isArray(raw)) {
    throw createExtensionError(
      400,
      `"${fieldName}" must be an array of face regions.`
    );
  }
  if (raw.length > MAX_FACES_PER_PHOTO) {
    throw createExtensionError(
      400,
      `"${fieldName}" exceeds maximum of ${MAX_FACES_PER_PHOTO} face regions.`
    );
  }
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw createExtensionError(
        400,
        `"${fieldName}" entries must be objects with { name, x, y, w, h }.`
      );
    }
    const rawName =
      typeof item.name === 'string'
        ? item.name.replace(/[\u0000-\u001f\u007f]/g, '').trim()
        : '';
    if (!rawName) {
      throw createExtensionError(
        400,
        'Each confirmed face region must include a non-empty "name".'
      );
    }
    if (rawName.length > MAX_PERSON_NAME_LENGTH) {
      throw createExtensionError(
        400,
        `Face region name exceeds maximum length of ${MAX_PERSON_NAME_LENGTH} characters.`
      );
    }
    const x = Number(item.x);
    const y = Number(item.y);
    const w = Number(item.w);
    const h = Number(item.h);
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(w) ||
      !Number.isFinite(h) ||
      x < 0 ||
      x > 1 ||
      y < 0 ||
      y > 1 ||
      w < 0.005 ||
      w > 1 ||
      h < 0.005 ||
      h > 1
    ) {
      throw createExtensionError(
        400,
        'Face region coordinates x, y, w, h must be normalized numbers in [0, 1] (with w, h >= 0.005).'
      );
    }
    const norm = normalizeFaceRegion({
      name: rawName,
      x,
      y,
      w,
      h,
    });
    if (!norm) {
      throw createExtensionError(
        400,
        'Face region coordinates x, y, w, h must be normalized numbers in [0, 1].'
      );
    }
    const cleanId =
      typeof item.id === 'string'
        ? item.id.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_FACE_ID_LENGTH)
        : undefined;
    out.push(cleanId ? { ...norm, id: cleanId } : norm);
  }
  return out;
}

function sanitizeDismissFaceIds(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw createExtensionError(
      400,
      '"dismissFaceIds" must be an array of face suggestion IDs.'
    );
  }
  if (raw.length > MAX_FACES_PER_PHOTO) {
    throw createExtensionError(
      400,
      `"dismissFaceIds" exceeds maximum of ${MAX_FACES_PER_PHOTO} IDs.`
    );
  }
  const out = [];
  for (const id of raw) {
    if (typeof id !== 'string' && typeof id !== 'number') {
      throw createExtensionError(400, '"dismissFaceIds" entries must be strings.');
    }
    const cleaned = String(id)
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim();
    if (!cleaned) continue;
    if (cleaned.length > MAX_FACE_ID_LENGTH) {
      throw createExtensionError(400, 'Invalid face suggestion ID.');
    }
    out.push(cleaned);
  }
  return out;
}

function sanitizeFaceReviewDecisions(raw) {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw createExtensionError(
      400,
      '"decisions" must be a non-empty array of face review actions.'
    );
  }
  if (raw.length > MAX_BATCH_ITEMS) {
    throw createExtensionError(
      400,
      `"decisions" exceeds maximum of ${MAX_BATCH_ITEMS} items per request.`
    );
  }
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw createExtensionError(
        400,
        'Each decision must be an object with { id, relativePath, action }.'
      );
    }
    const action = item.action === 'confirm' || item.action === 'dismiss' ? item.action : null;
    if (!action) {
      throw createExtensionError(
        400,
        'Decision "action" must be either "confirm" or "dismiss".'
      );
    }
    const id =
      typeof item.id === 'string'
        ? item.id.replace(/[\u0000-\u001f\u007f]/g, '').trim()
        : '';
    if (!id || id.length > MAX_FACE_ID_LENGTH) {
      throw createExtensionError(400, 'Each decision requires a valid "id".');
    }
    let relPath = '';
    if (typeof item.relativePath === 'string') {
      try {
        relPath = normalizeRelativeMediaPath(item.relativePath);
      } catch {
        relPath = '';
      }
    }
    if (!relPath || /[\u0000-\u001f\u007f]/.test(relPath)) {
      throw createExtensionError(400, 'Invalid "relativePath" in decision.');
    }

    let name = null;
    if (action === 'confirm') {
      name =
        typeof item.name === 'string'
          ? item.name.replace(/[\u0000-\u001f\u007f]/g, '').trim()
          : '';
      if (!name) {
        throw createExtensionError(
          400,
          'Confirmed face decisions require a non-empty "name".'
        );
      }
      if (name.length > MAX_PERSON_NAME_LENGTH) {
        throw createExtensionError(
          400,
          `Person name exceeds maximum length of ${MAX_PERSON_NAME_LENGTH} characters.`
        );
      }
    }

    out.push({ id, relativePath: relPath, action, name });
  }
  return out;
}

function parseSubmitPayload(raw) {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const hasTags = Object.prototype.hasOwnProperty.call(obj, 'tags') && obj.tags !== undefined;
  const hasAddTags =
    Object.prototype.hasOwnProperty.call(obj, 'addTags') && obj.addTags !== undefined;
  const hasRemoveTags =
    Object.prototype.hasOwnProperty.call(obj, 'removeTags') && obj.removeTags !== undefined;
  const hasRating = Object.prototype.hasOwnProperty.call(obj, 'rating');
  const hasFaces =
    (Object.prototype.hasOwnProperty.call(obj, 'faces') && obj.faces !== undefined) ||
    (Object.prototype.hasOwnProperty.call(obj, 'regions') && obj.regions !== undefined);
  const rawFaces =
    obj.faces !== undefined ? obj.faces : obj.regions;
  const hasDismissFaceIds =
    Object.prototype.hasOwnProperty.call(obj, 'dismissFaceIds') &&
    obj.dismissFaceIds !== undefined;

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
  const faces = hasFaces ? sanitizeFaceRegions(rawFaces, 'faces') : undefined;
  const dismissFaceIds = hasDismissFaceIds
    ? sanitizeDismissFaceIds(obj.dismissFaceIds)
    : [];

  return {
    hasTags,
    hasAddTags,
    hasRemoveTags,
    hasRating: ratingInfo.provided,
    hasFaces,
    hasDismissFaceIds,
    tags,
    addTags,
    removeTags,
    newlyAdded,
    rating: ratingInfo.value,
    faces,
    dismissFaceIds,
  };
}

function applyIncrementalTagChanges(currentTags, addTags, removeTags, delimiter) {
  const removeExactSet = new Set();
  const removeLeafSet = new Set();
  for (const raw of removeTags) {
    const norm = normalizeHierarchicalTag(raw, delimiter);
    if (!norm) continue;
    const lower = norm.toLowerCase();
    removeExactSet.add(lower);
    if (!norm.includes(delimiter)) {
      removeLeafSet.add(lower);
    }
  }
  const seen = new Set();
  const coveredLeaves = new Set();
  const next = [];

  for (const raw of currentTags) {
    const norm = normalizeHierarchicalTag(raw, delimiter);
    if (!norm) continue;
    const lower = norm.toLowerCase();
    const leafLower = getTagLeaf(norm, delimiter).toLowerCase();
    if (
      removeExactSet.has(lower) ||
      removeLeafSet.has(leafLower) ||
      seen.has(lower)
    ) {
      continue;
    }
    seen.add(lower);
    if (norm.includes(delimiter)) {
      coveredLeaves.add(leafLower);
    }
    next.push(norm);
  }
  for (const raw of addTags) {
    const norm = normalizeHierarchicalTag(raw, delimiter);
    if (!norm) continue;
    const lower = norm.toLowerCase();
    if (seen.has(lower)) continue;
    if (!norm.includes(delimiter) && coveredLeaves.has(lower)) continue;
    seen.add(lower);
    if (norm.includes(delimiter)) {
      coveredLeaves.add(getTagLeaf(norm, delimiter).toLowerCase());
    }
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

  const delim = '|';

  const lastFive = [...getRecentTagsForSession(session, delim)];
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

const photoWriteLocks = new Map();

async function withPhotoLock(mediaPath, fn) {
  const key = String(mediaPath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/^\.\/+/, '')
    .toLowerCase();
  if (!key) {
    return fn();
  }
  const prev = photoWriteLocks.get(key) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const tail = prev.catch(() => {}).then(() => gate);
  photoWriteLocks.set(key, tail);
  try {
    await prev.catch(() => {});
    return await fn();
  } finally {
    release();
    if (photoWriteLocks.get(key) === tail) {
      photoWriteLocks.delete(key);
    }
  }
}

async function persistMetadataAndSyncDbUnlocked({
  extension,
  faceEngine,
  media,
  mediaPath,
  repository,
  session,
  tags,
  addTags = [],
  removeTags = [],
  newlyAdded = [],
  rating,
  faces = undefined,
  dismissFaceIds = [],
  preloadedCurrent = null,
}) {
  const isPhoto = isPhotoMedia(media);
  const effectiveFaces = faces;
  const effectiveDismissFaceIds = dismissFaceIds;

  const config = extension.config.getConfig();
  const delim = '|';
  const normalizedRating = normalizeStarRating(rating);

  const existingKeywords = extractMediaKeywords(media, delim);
  const existingRating = extractMediaRating(media);

  const dims = getMediaDimensions(media);
  let resolvedCurrent = preloadedCurrent;
  let targetTags = tags;
  if (targetTags === undefined) {
    if (!resolvedCurrent) {
      resolvedCurrent = await readPhotoXmp(
        extension.paths.ImageFolder,
        mediaPath,
        config,
        existingKeywords,
        existingRating,
        dims
      );
    }
      const faceTagsToAdd =
        !isPhoto && Array.isArray(effectiveFaces)
          ? effectiveFaces.map((f) => f && f.name).filter(Boolean)
          : [];
      const combinedAddTags = [...addTags, ...faceTagsToAdd];
      targetTags = applyIncrementalTagChanges(
        resolvedCurrent.activeTags,
        combinedAddTags,
        removeTags,
        delim
      );
      if (faceTagsToAdd.length > 0) {
        recordRecentTags(faceTagsToAdd, delim, session);
      }
    }

    recordRecentTags(newlyAdded, delim, session);
    const updated = await writePhotoSidecarXmp(
      extension.paths.ImageFolder,
      mediaPath,
      targetTags,
      config,
      existingKeywords,
      normalizedRating,
      existingRating,
      resolvedCurrent,
      effectiveFaces !== undefined ? dedupeFaceRegions(effectiveFaces) : undefined,
      dims
    );

    rememberHierarchicalTags(updated.activeTags, delim, session);

    let dbSynced = false;
    if (config.immediateDbSync) {
      await syncMediaMetadataToDb(
        extension,
        repository,
        media,
        updated.activeTags,
        normalizedRating !== undefined ? normalizedRating : updated.activeRating,
        isPhoto && effectiveFaces !== undefined ? updated.activeFaceRegions : undefined,
        session
      );
      dbSynced = true;
    }

    if (session) {
      updateTaxonomyCacheOnSave(session, delim, existingKeywords, updated.activeTags);
    }

    if (
      faceEngine &&
      (effectiveFaces !== undefined ||
        (Array.isArray(effectiveDismissFaceIds) && effectiveDismissFaceIds.length > 0))
    ) {
      faceEngine.onFacesSaved(
        media,
        mediaPath,
        effectiveFaces !== undefined ? effectiveFaces : updated.activeFaceRegions,
        effectiveDismissFaceIds
      );
    }

    return { updated, dbSynced };
}

async function persistMetadataAndSyncDb(params) {
  const { media } = params || {};
  if (!media || !media.name) {
    throw createExtensionError(400, 'Invalid media item.');
  }
  const mediaPath = getRelativeMediaPath(media);
  return withPhotoLock(mediaPath, () =>
    persistMetadataAndSyncDbUnlocked({
      ...params,
      mediaPath,
    })
  );
}

function resolveMinEditRole(raw) {
  if (raw === 3 || raw === '3') return 3;
  if (raw === 4 || raw === '4') return 4;
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (lower === 'user') return 3;
    if (lower === 'admin') return 4;
  }
  const num = Number(raw);
  return num === 3 || num === 4 ? num : 4;
}

const registerTagActions = (extension, options = {}) => {
  const faceEngine = options.faceEngine || null;
  const cfg = () => extension.config.getConfig();
  const minRole = resolveMinEditRole(cfg().minEditRole);
  // Register editable REST routes at User role (3) so lowering minEditRole from 4->3
  // takes effect immediately without restart; enforceCurrentMinRole enforces live config.
  const routeMinRole = 3;
  const enforceCurrentMinRole = (user, session) => {
    const resolvedUser = user || (session && session.user);
    const requiredRole = resolveMinEditRole(cfg().minEditRole);
    if (
      !resolvedUser ||
      typeof resolvedUser.role !== 'number' ||
      resolvedUser.role < requiredRole
    ) {
      throw createExtensionError(
        403,
        'Insufficient permissions for XMP editing.'
      );
    }
  };
  const enforceAdminRole = (user, session) => {
    const resolvedUser = user || (session && session.user);
    if (
      !resolvedUser ||
      typeof resolvedUser.role !== 'number' ||
      resolvedUser.role < 4
    ) {
      throw createExtensionError(
        403,
        'Administrator permissions are required for this action.'
      );
    }
  };

  // Discovery endpoint for mobile/external clients (e.g. pigallery2_android).
  // Accessible to any authenticated PiGallery2 session (LimitedGuest = 1) so
  // clients can detect installation and check whether the user has edit rights.
  extension.RESTApi.get.jsonResponse(
    ['/xmp/capabilities'],
    1,
    async ({ user }) => {
      const config = cfg();
      const currentMinRole = resolveMinEditRole(config.minEditRole);
      const userRole = user && typeof user.role === 'number' ? user.role : 0;
      const faceStatus = faceEngine
        ? faceEngine.getStatus()
        : { enabled: false, status: 'disabled', problem: null };
      return {
        name: 'PiGallery2XMPEditor',
        version: EXTENSION_VERSION,
        apiVersion: API_VERSION,
        canEdit: userRole >= currentMinRole,
        minEditRole: currentMinRole,
        userRole,
        delimiter: '|',
        supportsTags: true,
        supportsRating: true,
        supportsBatch: true,
        supportsFaces: true,
        faceRecognitionEnabled: Boolean(faceStatus.enabled),
        faceStatus: faceStatus.status,
        faceProblem: faceStatus.problem || null,
        maxBatchSize: MAX_BATCH_ITEMS,
        endpoints: {
          capabilities: '/xmp/capabilities',
          photo: '/xmp/photo/*mediaPath',
          rating: '/xmp/rating/*mediaPath',
          faces: '/xmp/faces/*mediaPath',
          facesReview: '/xmp/faces-review',
          facesReviewDecide: '/xmp/faces-review/decide',
          facesReviewRestoreDismissed: '/xmp/faces-review/restore-dismissed',
          people: '/xmp/people',
          taxonomy: '/xmp/taxonomy',
          batch: '/xmp/batch',
          preview: '/xmp/preview/*mediaPath',
        },
      };
    }
  );

  // Read XMP metadata (embedded + companion sidecar) for a specific photo or video
  extension.RESTApi.get.mediaJsonResponse(
    ['/xmp/photo/*mediaPath'],
    routeMinRole,
    false,
    async ({ media, session, user }) => {
      enforceCurrentMinRole(user, session);
      if (!media || !media.name) {
        throw createExtensionError(400, 'Invalid media item.');
      }
      const isPhoto = isPhotoMedia(media);
      const config = cfg();
      const delim = '|';
      const mediaPath = getRelativeMediaPath(media);

      const [resolved, folderTags] = await Promise.all([
        readPhotoXmp(
          extension.paths.ImageFolder,
          mediaPath,
          config,
          extractMediaKeywords(media, delim),
          extractMediaRating(media),
          getMediaDimensions(media)
        ),
        collectFolderTagsForSession(extension, session, media),
      ]);
      rememberHierarchicalTags(resolved.activeTags, delim, session);

      let faces = {
        enabled: false,
        status: 'disabled',
        problem: null,
        regions: [],
        suggestions: [],
      };
      if (faceEngine) {
        if (isPhoto) {
          faces = await faceEngine.getPhotoFacesForSession(session, media, resolved);
        } else {
          const videoFaces = await faceEngine.getPhotoFacesForSession(session, media, resolved);
          if (videoFaces.regions.length > 0 || videoFaces.suggestions.length > 0) {
            faces = videoFaces;
          }
        }
      }

      return {
        delimiter: delim,
        mediaType: isPhoto ? 'photo' : 'video',
        originalPath: mediaPath,
        sidecarFile: path.basename(resolved.sidecarPath),
        origin: resolved.origin,
        conflictStatus: resolved.conflictStatus,
        tags: resolved.activeTags,
        rating: resolved.activeRating ?? 0,
        folderTags,
        faces,
        reloadGalleryAfterSave: config.reloadGalleryAfterSave !== false,
        extensionVersion: EXTENSION_VERSION,
      };
    }
  );

  // Stream a pre-generated gallery thumbnail for instant tag editor popup preview.
  // Accepts optional ?minSize=1280 when the user zooms into the preview for face drawing.
  extension.RESTApi.get.mediaRawResponse(
    ['/xmp/preview/*mediaPath'],
    routeMinRole,
    async ({ media, session, user, query, req, res }) => {
      enforceCurrentMinRole(user, session);
      if (!media || !media.name) {
        throw createExtensionError(400, 'Invalid media item.');
      }
      const mediaPath = getRelativeMediaPath(media);
      const rawMinSize =
        (query && query.minSize !== undefined ? query.minSize : undefined) ??
        (req && req.query && req.query.minSize !== undefined
          ? req.query.minSize
          : undefined);
      const parsedMinSize = Number(rawMinSize);
      const minSize =
        Number.isFinite(parsedMinSize) && parsedMinSize > 0
          ? Math.max(240, Math.min(2000, Math.round(parsedMinSize)))
          : undefined;
      let thumbPath;
      if (minSize) {
        try {
          thumbPath = await extension.gallery.getThumbnail(
            session,
            mediaPath,
            minSize
          );
        } catch {
          thumbPath = await extension.gallery.getThumbnail(session, mediaPath);
        }
      } else {
        // Omit minSize to hit the smallest thumbnail already cached by the gallery grid
        thumbPath = await extension.gallery.getThumbnail(session, mediaPath);
      }
      if (!thumbPath || typeof thumbPath !== 'string') {
        throw createExtensionError(404, 'Preview thumbnail is unavailable.');
      }
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.sendFile(thumbPath);
    }
  );

  // Return known tags, usage counts, and Last 5 for the requesting user's session.
  // Supports optional ?q=<filter>&limit=<1..500> for fast mobile autocomplete.
  extension.RESTApi.get.jsonResponse(
    ['/xmp/taxonomy'],
    routeMinRole,
    async ({ session, user, query }) => {
      enforceCurrentMinRole(user, session);
      return collectGalleryTaxonomy(extension, session, query);
    }
  );

  // Return resolved XLIFF 1.2 translation catalog (translate/messages.<locale>.xlf)
  extension.RESTApi.get.jsonResponse(
    ['/xmp/i18n'],
    routeMinRole,
    async ({ session, user, query }) => {
      enforceCurrentMinRole(user, session);
      const requestedLocale =
        query && typeof query.locale === 'string' ? query.locale : 'en';
      return getMessagesForLocale(requestedLocale);
    }
  );

  // Return known people (projection-safe) for face autocomplete in web & Android clients.
  extension.RESTApi.get.jsonResponse(
    ['/xmp/people'],
    routeMinRole,
    async ({ session, user, query }) => {
      enforceCurrentMinRole(user, session);
      const q =
        query && typeof query.q === 'string'
          ? query.q.trim().slice(0, MAX_TAXONOMY_QUERY_LEN)
          : '';
      const limit =
        query && query.limit !== undefined ? Number(query.limit) : 100;
      const people = faceEngine
        ? await faceEngine.listPeople(session, q, limit)
        : [];
      return { people };
    }
  );

  // Read confirmed MWG-RS face regions + dynamically matched ONNX face suggestions
  extension.RESTApi.get.mediaJsonResponse(
    ['/xmp/faces/*mediaPath'],
    routeMinRole,
    false,
    async ({ media, session, user }) => {
      enforceCurrentMinRole(user, session);
      if (!media || !media.name) {
        throw createExtensionError(400, 'Invalid media item.');
      }
      const config = cfg();
      const delim = '|';
      const mediaPath = getRelativeMediaPath(media);
      const resolved = await readPhotoXmp(
        extension.paths.ImageFolder,
        mediaPath,
        config,
        extractMediaKeywords(media, delim),
        extractMediaRating(media),
        getMediaDimensions(media)
      );
      const faces = faceEngine
        ? await faceEngine.getPhotoFacesForSession(session, media, resolved)
        : {
            enabled: false,
            status: 'disabled',
            problem: null,
            regions: resolved.activeFaceRegions || [],
            suggestions: [],
          };
      return {
        originalPath: mediaPath,
        ...faces,
      };
    }
  );

  // Manually rescan a single photo for new unconfirmed faces
  extension.RESTApi.post.mediaJsonResponse(
    ['/xmp/faces-rescan/*mediaPath'],
    routeMinRole,
    false,
    async ({ media, session, user, body }) => {
      enforceCurrentMinRole(user, session);
      if (!media || !media.name) {
        throw createExtensionError(400, 'Invalid media item.');
      }
      if (!isPhotoMedia(media)) {
        throw createExtensionError(
          400,
          'Face scanning is only supported for photos.'
        );
      }
      if (!faceEngine) {
        throw createExtensionError(400, 'Face recognition engine unavailable.');
      }
      const obj = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
      const confirmedRegions =
        Object.prototype.hasOwnProperty.call(obj, 'regions') && Array.isArray(obj.regions)
          ? sanitizeFaceRegions(obj.regions, 'regions')
          : undefined;
      const config = cfg();
      const delim = '|';
      const mediaPath = getRelativeMediaPath(media);
      try {
        const resolved = await readPhotoXmp(
          extension.paths.ImageFolder,
          mediaPath,
          config,
          extractMediaKeywords(media, delim),
          extractMediaRating(media),
          getMediaDimensions(media)
        );
        await faceEngine.rescanPhoto(media, {
          resolvedXmp: resolved,
          confirmedRegions,
        });
        const faces = await faceEngine.getPhotoFacesForSession(
          session,
          media,
          resolved
        );
        const filteredSuggestions =
          Array.isArray(confirmedRegions) && confirmedRegions.length > 0 && Array.isArray(faces.suggestions)
            ? faces.suggestions.filter(
                (s) => !confirmedRegions.some((c) => isOverlappingFaceBox(s, c))
              )
            : faces.suggestions;
        return {
          rescanned: true,
          originalPath: mediaPath,
          ...faces,
          suggestions: filteredSuggestions,
        };
      } catch (err) {
        if (err && err.isExtensionError) throw err;
        const msg = (err && err.message) || String(err);
        extension.Logger.warn(`Face rescan failed for "${mediaPath}": ${msg}`);
        throw createExtensionError(500, 'Face scan failed.');
      }
    }
  );

  // Save confirmed face regions (standard MWG-RS XMP) and/or dismiss suggestions
  const handleFacesWrite = async ({ media, repository, session, user, body }) => {
    enforceCurrentMinRole(user, session);
    if (!media || !media.name) {
      throw createExtensionError(400, 'Invalid media item.');
    }
    const obj = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const hasRegions =
      (Object.prototype.hasOwnProperty.call(obj, 'regions') && obj.regions !== undefined) ||
      (Object.prototype.hasOwnProperty.call(obj, 'faces') && obj.faces !== undefined);
    const hasDismiss =
      Object.prototype.hasOwnProperty.call(obj, 'dismissFaceIds') &&
      obj.dismissFaceIds !== undefined;

    if (!hasRegions && !hasDismiss) {
      throw createExtensionError(
        400,
        'Provide "regions" (or "faces") and/or "dismissFaceIds".'
      );
    }

    const regions = hasRegions
      ? sanitizeFaceRegions(obj.regions !== undefined ? obj.regions : obj.faces, 'regions')
      : undefined;
    const dismissFaceIds = hasDismiss
      ? sanitizeDismissFaceIds(obj.dismissFaceIds)
      : [];

    try {
      // Dismiss-only update does not need to touch the media's XMP sidecar
      if (regions === undefined) {
        const config = cfg();
        const delim = '|';
        const mediaPath = getRelativeMediaPath(media);
        return await withPhotoLock(mediaPath, async () => {
          const resolved = await readPhotoXmp(
            extension.paths.ImageFolder,
            mediaPath,
            config,
            extractMediaKeywords(media, delim),
            extractMediaRating(media),
            getMediaDimensions(media)
          );
          if (faceEngine) {
            faceEngine.onFacesSaved(
              media,
              mediaPath,
              faceEngine.collectConfirmedRegions(media, resolved),
              dismissFaceIds
            );
          }
          const nextFaces = faceEngine
            ? await faceEngine.getPhotoFacesForSession(session, media, resolved)
            : { enabled: false, status: 'disabled', problem: null, regions: [], suggestions: [] };
          return {
            saved: true,
            dbSynced: false,
            originalPath: mediaPath,
            ...nextFaces,
          };
        });
      }

      const { updated, dbSynced } = await persistMetadataAndSyncDb({
        extension,
        faceEngine,
        media,
        repository,
        session,
        tags: undefined,
        rating: undefined,
        faces: regions,
        dismissFaceIds,
      });

      const nextFaces = faceEngine
        ? await faceEngine.getPhotoFacesForSession(session, media, updated)
        : {
            enabled: false,
            status: 'disabled',
            problem: null,
            regions: updated.activeFaceRegions || [],
            suggestions: [],
          };

      return {
        saved: true,
        dbSynced,
        originalPath: updated.relativePath,
        sidecarFile: path.basename(updated.sidecarPath),
        ...nextFaces,
      };
    } catch (err) {
      if (err && err.isExtensionError) throw err;
      const msg = (err && err.message) || String(err);
      extension.Logger.warn(`Face metadata write failed: ${msg}`);
      throw createExtensionError(500, 'Failed to save face metadata.');
    }
  };

  extension.RESTApi.post.mediaJsonResponse(
    ['/xmp/faces/*mediaPath'],
    routeMinRole,
    false,
    handleFacesWrite
  );
  extension.RESTApi.put.mediaJsonResponse(
    ['/xmp/faces/*mediaPath'],
    routeMinRole,
    false,
    handleFacesWrite
  );

  const handlePhotoWrite = async ({ media, repository, session, user, body, query }) => {
    enforceCurrentMinRole(user, session);
    if (!media || !media.name) {
      throw createExtensionError(400, 'Invalid media item.');
    }
    const parsed = parseSubmitPayload(body);
    if (
      !parsed.hasTags &&
      !parsed.hasAddTags &&
      !parsed.hasRemoveTags &&
      !parsed.hasRating &&
      !parsed.hasFaces &&
      !parsed.hasDismissFaceIds
    ) {
      throw createExtensionError(
        400,
        'Provide at least one of "tags", "addTags", "removeTags", "rating", "faces", or "dismissFaceIds".'
      );
    }

    const isDismissOnly =
      !parsed.hasTags &&
      !parsed.hasAddTags &&
      !parsed.hasRemoveTags &&
      !parsed.hasRating &&
      !parsed.hasFaces &&
      parsed.hasDismissFaceIds;

    try {
      let updated;
      let dbSynced = false;
      if (isDismissOnly) {
        const config = cfg();
        const delim = '|';
        const mediaPath = getRelativeMediaPath(media);
        updated = await withPhotoLock(mediaPath, async () => {
          const resolved = await readPhotoXmp(
            extension.paths.ImageFolder,
            mediaPath,
            config,
            extractMediaKeywords(media, delim),
            extractMediaRating(media),
            getMediaDimensions(media)
          );
          if (faceEngine) {
            if (typeof faceEngine.dismissFacesOnly === 'function') {
              faceEngine.dismissFacesOnly(mediaPath, parsed.dismissFaceIds);
            } else {
              faceEngine.onFacesSaved(
                media,
                mediaPath,
                faceEngine.collectConfirmedRegions(media, resolved),
                parsed.dismissFaceIds
              );
            }
          }
          return resolved;
        });
      } else {
        const savedResult = await persistMetadataAndSyncDb({
          extension,
          faceEngine,
          media,
          repository,
          session,
          tags: parsed.tags,
          addTags: parsed.addTags,
          removeTags: parsed.removeTags,
          newlyAdded: parsed.newlyAdded,
          rating: parsed.rating,
          faces: parsed.faces,
          dismissFaceIds: parsed.dismissFaceIds,
        });
        updated = savedResult.updated;
        dbSynced = savedResult.dbSynced;
      }

      const isPhoto = isPhotoMedia(media);
      let facesPayload = {
        enabled: false,
        status: 'disabled',
        problem: null,
        regions: [],
        suggestions: [],
      };
      if (faceEngine) {
        const nextFaces = await faceEngine.getPhotoFacesForSession(session, media, updated);
        if (isPhoto || nextFaces.regions.length > 0 || nextFaces.suggestions.length > 0) {
          facesPayload = nextFaces;
        }
      }

      const response = {
        saved: true,
        dbSynced,
        mediaType: isPhoto ? 'photo' : 'video',
        originalPath: updated.relativePath,
        sidecarFile: path.basename(updated.sidecarPath),
        origin: updated.origin,
        conflictStatus: updated.conflictStatus,
        tags: updated.activeTags,
        rating: updated.activeRating ?? 0,
        faces: facesPayload,
        reloadGalleryAfterSave: cfg().reloadGalleryAfterSave !== false,
        extensionVersion: EXTENSION_VERSION,
      };

      if (query && (query.includeTaxonomy === 'true' || query.includeTaxonomy === '1')) {
        response.taxonomy = await collectGalleryTaxonomy(extension, session);
      }
      return response;
    } catch (err) {
      if (err && err.isExtensionError) throw err;
      const msg = (err && err.message) || String(err);
      extension.Logger.warn(`Photo metadata write failed: ${msg}`);
      throw createExtensionError(500, 'Failed to save photo metadata.');
    }
  };

  // Write/update XMP sidecar via REST API (POST or PUT; full or incremental)
  extension.RESTApi.post.mediaJsonResponse(
    ['/xmp/photo/*mediaPath'],
    routeMinRole,
    false,
    handlePhotoWrite
  );
  extension.RESTApi.put.mediaJsonResponse(
    ['/xmp/photo/*mediaPath'],
    routeMinRole,
    false,
    handlePhotoWrite
  );

  // Dedicated star-rating endpoint (0-5; 0 clears rating without modifying tags)
  const handleRatingWrite = async ({ media, repository, session, user, body }) => {
    enforceCurrentMinRole(user, session);
    if (!media || !media.name) {
      throw createExtensionError(400, 'Invalid media item.');
    }
    const obj = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const ratingInfo = parseOptionalRating(
      obj.rating,
      Object.prototype.hasOwnProperty.call(obj, 'rating')
    );
    if (!ratingInfo.provided) {
      throw createExtensionError(400, 'Missing "rating" (0-5).');
    }

    try {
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
    } catch (err) {
      if (err && err.isExtensionError) throw err;
      const msg = (err && err.message) || String(err);
      extension.Logger.warn(`Rating write failed: ${msg}`);
      throw createExtensionError(500, 'Failed to save rating.');
    }
  };

  extension.RESTApi.put.mediaJsonResponse(
    ['/xmp/rating/*mediaPath'],
    routeMinRole,
    false,
    handleRatingWrite
  );
  extension.RESTApi.post.mediaJsonResponse(
    ['/xmp/rating/*mediaPath'],
    routeMinRole,
    false,
    handleRatingWrite
  );

  // Batch edit tags and/or star ratings for multiple photos in a single request.
  // All paths are checked against the requesting user's session projection.
  extension.RESTApi.post.jsonResponse(
    ['/xmp/batch'],
    routeMinRole,
    async ({ session, user, body }) => {
      enforceCurrentMinRole(user, session);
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
        if (/[\u0000-\u001f\u007f]/.test(rawItem)) {
          throw createExtensionError(400, 'Invalid media path in "items".');
        }
        let cleaned;
        try {
          cleaned = normalizeRelativeMediaPath(rawItem);
        } catch {
          throw createExtensionError(400, 'Invalid media path in "items".');
        }
        if (!cleaned) continue;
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

      // Projection-checked bulk lookup with binary-split isolation so a single
      // missing or inaccessible path does not abort the entire batch.
      const lookupVisibleMap = async (paths) => {
        if (faceEngine && typeof faceEngine.getVisibleMediaMap === 'function') {
          return faceEngine.getVisibleMediaMap(session, paths);
        }
        const map = new Map();
        const resolveChunk = async (chunk) => {
          if (chunk.length === 0) return;
          try {
            const list = await extension.gallery.getMediaList(session, chunk);
            for (const m of Array.isArray(list) ? list : []) {
              const rel = getRelativeMediaPath(m);
              if (rel) map.set(rel, m);
            }
          } catch {
            if (chunk.length === 1) return;
            const mid = Math.floor(chunk.length / 2);
            await resolveChunk(chunk.slice(0, mid));
            await resolveChunk(chunk.slice(mid));
          }
        };
        await resolveChunk(paths);
        return map;
      };

      const mediaByPath = await lookupVisibleMap(uniquePaths);
      const repository = extension.gallery.getMediaRepository(session);

      const results = new Array(uniquePaths.length);
      let savedCount = 0;
      let failedCount = 0;

      await runWithConcurrency(uniquePaths, 4, async (reqPath, idx) => {
        const media = mediaByPath.get(reqPath);
        if (!media) {
          failedCount += 1;
          results[idx] = {
            path: reqPath,
            saved: false,
            error: 'Media not found or not accessible.',
          };
          return;
        }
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
          results[idx] = {
            path: mediaPath,
            saved: true,
            dbSynced,
            tags: updated.activeTags,
            rating: updated.activeRating ?? 0,
          };
        } catch (err) {
          failedCount += 1;
          results[idx] = {
            path: mediaPath,
            saved: false,
            error:
              err && err.isExtensionError
                ? err.message
                : 'Failed to update photo metadata.',
          };
        }
      });

      return {
        saved: savedCount,
        failed: failedCount,
        results,
      };
    }
  );

  // Pending face confirmation overview (grouped by known person + unknown clusters)
  extension.RESTApi.get.jsonResponse(
    ['/xmp/faces-review'],
    routeMinRole,
    async ({ session, user, query }) => {
      enforceCurrentMinRole(user, session);
      if (!faceEngine) {
        return {
          extensionVersion: EXTENSION_VERSION,
          enabled: false,
          status: 'disabled',
          problem: null,
          totalPending: 0,
          totalMatchedPending: 0,
          totalUnknownPending: 0,
          loadedUnknownPending: 0,
          people: [],
          unknownClusters: [],
          unknownSingles: [],
          knownPeople: [],
        };
      }
      const person =
        query && typeof query.person === 'string'
          ? query.person.trim().slice(0, MAX_PERSON_NAME_LENGTH)
          : undefined;
      const limit =
        query && query.limit !== undefined ? Number(query.limit) : 500;
      const fresh = Boolean(
        query && (query.fresh === '1' || query.fresh === 'true')
      );
      const overview = await faceEngine.getPendingReviewOverview(session, {
        person,
        limit,
        fresh,
      });
      return {
        extensionVersion: EXTENSION_VERSION,
        ...overview,
      };
    }
  );

  // Batch confirm or dismiss pending face suggestions.
  // Writes standard MWG-RS XMP sidecars and syncs DB only for confirmed items.
  extension.RESTApi.post.jsonResponse(
    ['/xmp/faces-review/decide'],
    routeMinRole,
    async ({ session, user, body }) => {
      enforceCurrentMinRole(user, session);
      if (!faceEngine) {
        throw createExtensionError(400, 'Face recognition engine is unavailable.');
      }
      const obj =
        body && typeof body === 'object' && !Array.isArray(body) ? body : {};
      const decisions = sanitizeFaceReviewDecisions(obj.decisions);

      // Group decisions by relativePath so each photo's XMP sidecar is updated atomically once
      const byPath = new Map();
      for (const d of decisions) {
        let group = byPath.get(d.relativePath);
        if (!group) {
          group = { confirms: [], dismissIds: [] };
          byPath.set(d.relativePath, group);
        }
        if (d.action === 'confirm') {
          group.confirms.push(d);
        } else {
          group.dismissIds.push(d.id);
        }
      }

      const uniquePaths = Array.from(byPath.keys());
      // Projection-checked media lookup isolates missing/deleted photos instead of failing the whole batch
      const mediaByPath = await faceEngine.getVisibleMediaMap(session, uniquePaths);

      const repository = extension.gallery.getMediaRepository(session);
      const config = cfg();
      const delim = '|';

      const pathGroups = Array.from(byPath.entries());
      let confirmedCount = 0;
      let dismissedCount = 0;
      let failedCount = 0;
      const results = new Array(pathGroups.length);

      await runWithConcurrency(pathGroups, 4, async ([relPath, group], idx) => {
        const media = mediaByPath.get(relPath);
        if (!media) {
          const failedIds = [
            ...group.confirms.map((c) => c.id),
            ...group.dismissIds,
          ];
          failedCount += failedIds.length;
          results[idx] = {
            relativePath: relPath,
            ok: false,
            succeededIds: [],
            failedIds,
            error: 'Media not found or not accessible.',
          };
          return;
        }

        try {
          await withPhotoLock(relPath, async () => {
            if (group.confirms.length === 0) {
              // Dismiss-only fast path: skip disk/XMP reads and keep prototypes warm
              let actualDismissed = 0;
              if (typeof faceEngine.dismissFacesOnly === 'function') {
                const dismissRes = faceEngine.dismissFacesOnly(relPath, group.dismissIds);
                actualDismissed =
                  dismissRes && Number.isFinite(dismissRes.dismissedCount)
                    ? dismissRes.dismissedCount
                    : 0;
              } else {
                const resolved = await readPhotoXmp(
                  extension.paths.ImageFolder,
                  relPath,
                  config,
                  extractMediaKeywords(media, delim),
                  extractMediaRating(media),
                  getMediaDimensions(media)
                );
                faceEngine.onFacesSaved(
                  media,
                  relPath,
                  faceEngine.collectConfirmedRegions(media, resolved),
                  group.dismissIds
                );
                actualDismissed = group.dismissIds.length;
              }
              dismissedCount += actualDismissed;
              results[idx] = {
                relativePath: relPath,
                ok: true,
                confirmed: 0,
                dismissed: actualDismissed,
                succeededIds: [...group.dismissIds],
                failedIds: [],
              };
              return;
            }

            const resolved = await readPhotoXmp(
              extension.paths.ImageFolder,
              relPath,
              config,
              extractMediaKeywords(media, delim),
              extractMediaRating(media),
              getMediaDimensions(media)
            );
            const existingRegions = faceEngine.collectConfirmedRegions(
              media,
              resolved
            );

            const additions = [];
            const missingConfirmIds = [];
            for (const c of group.confirms) {
              const stored = faceEngine.getStoredFaceById(relPath, c.id);
              if (!stored) {
                missingConfirmIds.push(c.id);
                continue;
              }
              additions.push({
                id: stored.id,
                name: c.name,
                x: stored.x,
                y: stored.y,
                w: stored.w,
                h: stored.h,
              });
            }

            if (additions.length === 0) {
              let actualDismissed = 0;
              if (group.dismissIds.length > 0) {
                if (typeof faceEngine.dismissFacesOnly === 'function') {
                  const dismissRes = faceEngine.dismissFacesOnly(relPath, group.dismissIds);
                  actualDismissed =
                    dismissRes && Number.isFinite(dismissRes.dismissedCount)
                      ? dismissRes.dismissedCount
                      : 0;
                } else {
                  faceEngine.onFacesSaved(
                    media,
                    relPath,
                    existingRegions,
                    group.dismissIds
                  );
                  actualDismissed = group.dismissIds.length;
                }
                dismissedCount += actualDismissed;
              }
              failedCount += missingConfirmIds.length;
              results[idx] = {
                relativePath: relPath,
                ok: group.dismissIds.length > 0 && missingConfirmIds.length === 0,
                confirmed: 0,
                dismissed: actualDismissed,
                succeededIds: [...group.dismissIds],
                failedIds: missingConfirmIds,
              };
              return;
            }

            // Deduplicate overlapping additions and replace any overlapping existing
            // region so concurrent confirmations under different names never duplicate boxes.
            const dedupedAdditions = [];
            const droppedOverlapIds = [];
            for (const add of additions) {
              if (!dedupedAdditions.some((prev) => isOverlappingFaceBox(prev, add))) {
                dedupedAdditions.push(add);
              } else {
                droppedOverlapIds.push(add.id);
              }
            }
            const keptExisting = existingRegions.filter(
              (ex) => !dedupedAdditions.some((add) => isOverlappingFaceBox(ex, add))
            );
            const mergedRegions = [...keptExisting, ...dedupedAdditions];
            await persistMetadataAndSyncDbUnlocked({
              extension,
              faceEngine,
              media,
              mediaPath: relPath,
              repository,
              session,
              tags: undefined,
              rating: undefined,
              faces: mergedRegions,
              dismissFaceIds: group.dismissIds,
              preloadedCurrent: resolved,
            });

            const failedConfirmIds = [...missingConfirmIds, ...droppedOverlapIds];
            confirmedCount += dedupedAdditions.length;
            dismissedCount += group.dismissIds.length;
            failedCount += failedConfirmIds.length;
            results[idx] = {
              relativePath: relPath,
              ok: failedConfirmIds.length === 0,
              confirmed: dedupedAdditions.length,
              dismissed: group.dismissIds.length,
              succeededIds: [
                ...dedupedAdditions.map((a) => a.id),
                ...group.dismissIds,
              ],
              failedIds: failedConfirmIds,
            };
          });
        } catch (err) {
          const failedIds = [
            ...group.confirms.map((c) => c.id),
            ...group.dismissIds,
          ];
          failedCount += failedIds.length;
          results[idx] = {
            relativePath: relPath,
            ok: false,
            succeededIds: [],
            failedIds,
            error:
              err && err.isExtensionError
                ? err.message
                : 'Failed to save face confirmation.',
          };
        }
      });

      return {
        confirmed: confirmedCount,
        dismissed: dismissedCount,
        failed: failedCount,
        results,
      };
    }
  );

  // Restore previously dismissed faces back to pending review ('matched' or 'all')
  extension.RESTApi.post.jsonResponse(
    ['/xmp/faces-review/restore-dismissed'],
    routeMinRole,
    async ({ session, user, body }) => {
      enforceCurrentMinRole(user, session);
      if (!faceEngine) {
        throw createExtensionError(400, 'Face recognition engine is unavailable.');
      }
      const obj =
        body && typeof body === 'object' && !Array.isArray(body) ? body : {};
      const mode = obj.mode === 'all' ? 'all' : 'matched';
      return faceEngine.restoreDismissedFaces(session, mode);
    }
  );

  // Safely prune face-store entries whose photos no longer exist on disk (Admin only)
  extension.RESTApi.post.jsonResponse(
    ['/xmp/faces-review/cleanup'],
    4,
    async ({ session, user }) => {
      enforceAdminRole(user, session);
      if (!faceEngine) {
        throw createExtensionError(400, 'Face recognition engine is unavailable.');
      }
      return faceEngine.pruneOrphanedEntries();
    }
  );

  // Reset a transient worker error so recognition can resume immediately (Admin only)
  extension.RESTApi.post.jsonResponse(
    ['/xmp/faces-review/reset-worker'],
    4,
    async ({ session, user }) => {
      enforceAdminRole(user, session);
      if (!faceEngine) {
        throw createExtensionError(400, 'Face recognition engine is unavailable.');
      }
      return faceEngine.resetWorkerError();
    }
  );

  const popupEditorElement = extension.ui.addClientElement(
    'client/xmp-tag-editor.js',
    { minRole }
  );

  const resolveTileButtonMode = () => {
    const config = cfg();
    const mode = config && config.tileOverlayButtonMode;
    if (mode === 'never' || mode === 'hover' || mode === 'always') {
      return mode;
    }
    if (config && config.alwaysShowOverlayButton === false) {
      return 'hover';
    }
    return 'always';
  };

  const resolveTileStarOverlayMode = () => {
    const config = cfg();
    const mode = config && config.tileStarOverlayMode;
    if (mode === 'never' || mode === 'hover' || mode === 'always') {
      return mode;
    }
    return 'always';
  };

  const placements = {
    lightbox: {},
  };
  if (resolveTileButtonMode() !== 'never') {
    Object.defineProperty(placements, 'mediaTile', {
      enumerable: true,
      configurable: true,
      get: () => {
        const mode = resolveTileButtonMode();
        if (mode === 'never') return undefined;
        return { show: mode === 'hover' ? 'hover' : 'always' };
      },
    });
  }

  const editorActionConfig = {
    element: popupEditorElement,
    invalidateDirectory: false,
    handler: async ({ media, data, repository, session, user }) => {
      enforceCurrentMinRole(user, session);
      if (data && data._alreadySaved === true) {
        return;
      }
      const parsed = parseSubmitPayload(data);
      await persistMetadataAndSyncDb({
        extension,
        faceEngine,
        media,
        repository,
        session,
        tags: parsed.tags,
        addTags: parsed.addTags,
        removeTags: parsed.removeTags,
        newlyAdded: parsed.newlyAdded,
        rating: parsed.rating,
        faces: parsed.faces,
        dismissFaceIds: parsed.dismissFaceIds,
      });
    },
  };
  Object.defineProperty(editorActionConfig, 'after', {
    enumerable: true,
    configurable: true,
    get: () =>
      cfg().reloadGalleryAfterSave === false ? 'none' : 'reloadContent',
  });

  const registerEditorAction = () => {
    extension.ui.addAction({
      id: 'PiGallery2XMPEditor',
      label: 'Edit metadata',
      svgIcon: TAG_ICON_SVG,
      target: 'media',
      placements,
      when: {
        minRole,
      },
      action: editorActionConfig,
    });
  };

  const registerStarBadges = () => {
    if (resolveTileStarOverlayMode() === 'never') {
      return;
    }
    const starPlacements = {};
    Object.defineProperty(starPlacements, 'mediaTile', {
      enumerable: true,
      configurable: true,
      get: () => {
        const mode = resolveTileStarOverlayMode();
        if (mode === 'never') return undefined;
        return { show: mode === 'hover' ? 'hover' : 'always' };
      },
    });
    for (const rating of [1, 2, 3, 4, 5]) {
      extension.ui.addAction({
        id: `star-rating-${rating}`,
        label: `${rating} ★`,
        svgIcon: buildStarOverlaySvg(rating),
        target: 'media',
        placements: starPlacements,
        when: {
          metadata: [{ field: 'rating', comparator: '==', value: rating }],
        },
      });
    }
  };

  // Register any 'always' tile item before 'hover' items so visible badges sit flush at the tile corner.
  if (
    resolveTileStarOverlayMode() === 'always' &&
    resolveTileButtonMode() !== 'always'
  ) {
    registerStarBadges();
    registerEditorAction();
  } else {
    registerEditorAction();
    registerStarBadges();
  }

  if (
    extension.ui &&
    typeof extension.ui.addClientAssets === 'function'
  ) {
    extension.ui.addClientAssets('translate', { minRole });
  }

  // Dedicated PiGallery2 navigation page for confirming newly recognized & unknown faces.
  // Registered unconditionally so it stays discoverable without requiring an extension reload.
  if (
    extension.ui &&
    typeof extension.ui.addPage === 'function'
  ) {
    const faceReviewPageElement = extension.ui.addClientElement(
      'client/face-review-page.js',
      { minRole }
    );
    extension.ui.addPage({
      id: 'face-review',
      element: faceReviewPageElement,
      navLink: {
        name: getLocalizedMap('page.faceReview', 'Face Review'),
        svgIcon: FACE_REVIEW_ICON_SVG,
      },
      when: { minRole },
    });
  }
};

module.exports = {
  registerTagActions,
  parseSubmitPayload,
  applyIncrementalTagChanges,
  sanitizeFaceRegions,
  sanitizeDismissFaceIds,
  sanitizeFaceReviewDecisions,
  withPhotoLock,
};

'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { FaceModelManager } = require('./face-models');
const { FaceWorkerProcess } = require('./face-process');
const { FaceStore, clusterUnknownFaces, isOverlappingFaceBox } = require('./face-store');
const { isAlpineLinux } = require('./face-worker');
const { readPhotoXmp } = require('./xmp-sidecar');
const { dedupeFaceRegions, faceBoxIoU } = require('./xmp-parser');
const { extractMediaFaceRegions, getMediaDimensions } = require('./db-sync');

const IMAGE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.tif',
  '.tiff',
  '.heic',
  '.heif',
  '.avif',
  '.gif',
  '.bmp',
]);

const VIDEO_EXTENSIONS = new Set([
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
]);

function isSupportedPhotoPath(relPath) {
  const ext = path.extname(String(relPath || '')).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
}

function isVideoPathOrMedia(media, relPath) {
  if (media && media.metadata && typeof media.metadata.duration === 'number') {
    return true;
  }
  const candidate = relPath || (media && media.name) || '';
  const ext = path.extname(String(candidate)).toLowerCase();
  return VIDEO_EXTENSIONS.has(ext);
}

function getRelativePathFromMedia(media) {
  if (!media || !media.name) return '';
  const dirPath =
    (media.directory && (media.directory.path || '')) || '';
  const dirName =
    (media.directory && (media.directory.name || '')) || '';
  return path.posix
    .join(dirPath, dirName, media.name)
    .replace(/^\/+/, '')
    .replace(/^\.\//, '');
}

function clampThreshold(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0.54;
  return Math.max(0.2, Math.min(0.95, num));
}

function clampDetectionThreshold(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0.8;
  return Math.max(0.5, Math.min(0.98, num));
}

function isPlausiblePendingFace(entry, minDetScore = 0.8) {
  if (!entry) return false;
  if (Number.isFinite(entry.detScore) && entry.detScore < minDetScore) {
    return false;
  }
  const w = Number(entry.w);
  const h = Number(entry.h);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 0.022 || h < 0.022) {
    return false;
  }
  const normAspect = w / h;
  if (normAspect < 0.25 || normAspect > 4.0) {
    return false;
  }
  return true;
}

function clampThreads(value) {
  const num = Math.round(Number(value));
  if (!Number.isFinite(num)) return 2;
  return Math.max(1, Math.min(4, num));
}

function isOverlappingConfirmedBox(a, b) {
  if (!a || !b) return false;
  if (faceBoxIoU(a, b) >= 0.3) return true;
  const ax1 = a.x - a.w / 2;
  const ax2 = a.x + a.w / 2;
  const ay1 = a.y - a.h / 2;
  const ay2 = a.y + a.h / 2;
  const bx1 = b.x - b.w / 2;
  const bx2 = b.x + b.w / 2;
  const by1 = b.y - b.h / 2;
  const by2 = b.y + b.h / 2;
  const aCenterInB = a.x >= bx1 && a.x <= bx2 && a.y >= by1 && a.y <= by2;
  const bCenterInA = b.x >= ax1 && b.x <= ax2 && b.y >= ay1 && b.y <= ay2;
  if (aCenterInB && bCenterInA) {
    const areaA = Math.max(1e-6, a.w * a.h);
    const areaB = Math.max(1e-6, b.w * b.h);
    const ratio = areaA / areaB;
    return ratio >= 0.25 && ratio <= 4;
  }
  return false;
}

const EMPTY_ARRAY = Object.freeze([]);
const OVERVIEW_CACHE_TTL_MS = 60 * 1000;
const OVERVIEW_CACHE_MAX = 8;
const VISIBILITY_CACHE_TTL_MS = 60 * 1000;
const VISIBILITY_CACHE_MAX_SESSIONS = 4;
const VISIBILITY_CACHE_MAX_PATHS = 25000;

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

class FaceRecognitionEngine {
  constructor(extension, options = {}) {
    this.extension = extension;
    this.logger = extension && extension.Logger ? extension.Logger : console;
    this.models = new FaceModelManager(this.logger, options.modelsDir);
    this.worker = new FaceWorkerProcess(this.logger, options.workerOptions);
    this.store = new FaceStore({
      logger: this.logger,
      dataDir: options.dataDir,
      forceJson: options.forceJson,
    });
    this.jobRunning = false;
    this.lastJobError = null;
    this.alpineUnsupported = isAlpineLinux();
    this.overviewCache = new Map();
    this.overviewInFlight = new Map();
    this.overviewCacheGen = 0;
    this.overviewFreshSeqByKey = new Map();
    this.visibilityCache = new Map();
    this.allowedPersonsCache = new Map();
    this.matchCache = new Map();
  }

  getSessionCacheKey(session) {
    if (!session) return 'anon';
    const user = session.user || {};
    const uid = user.id !== undefined && user.id !== null ? String(user.id) : String(user.name || 'user');
    const role = user.role !== undefined && user.role !== null ? String(user.role) : '';
    let proj = '';
    if (typeof session.projectionKey === 'string') {
      proj = session.projectionKey;
    } else if (session.projectionQuery) {
      try {
        proj = JSON.stringify(session.projectionQuery);
      } catch {
        proj = 'proj';
      }
    }
    return `${uid}|${role}|${proj}`;
  }

  invalidateCachedPath(relativePath) {
    if (!relativePath) return;
    for (const sessionMap of this.visibilityCache.values()) {
      sessionMap.delete(relativePath);
    }
    this.overviewCacheGen += 1;
    this.overviewCache.clear();
  }

  getConfig() {
    const extCfg =
      this.extension &&
      this.extension.config &&
      typeof this.extension.config.getConfig === 'function'
        ? this.extension.config.getConfig()
        : (this.extension && this.extension.config) || {};
    return {
      enableFaceRecognition: Boolean(extCfg.enableFaceRecognition),
      detectNewFacesOnTaggedPhotos: Boolean(extCfg.detectNewFacesOnTaggedPhotos),
      faceDetectionThreshold: clampDetectionThreshold(extCfg.faceDetectionThreshold),
      faceMatchThreshold: clampThreshold(extCfg.faceMatchThreshold),
      faceThreads: clampThreads(extCfg.faceThreads),
      sidecarNaming: extCfg.sidecarNaming || 'append',
      conflictStrategy: extCfg.conflictStrategy || 'merge_preserve_embedded',
    };
  }

  getStatus() {
    const cfg = this.getConfig();
    if (!cfg.enableFaceRecognition) {
      return {
        enabled: false,
        status: 'disabled',
        problem: null,
        workerRecoverable: false,
        detectionThreshold: cfg.faceDetectionThreshold,
        threshold: cfg.faceMatchThreshold,
        threads: cfg.faceThreads,
        stats: null,
      };
    }

    if (this.alpineUnsupported) {
      return {
        enabled: true,
        status: 'unsupported',
        problem:
          'Face recognition requires a glibc/Debian-based PiGallery2 image (Alpine Linux / musl is not supported by onnxruntime-node).',
        workerRecoverable: false,
        detectionThreshold: cfg.faceDetectionThreshold,
        threshold: cfg.faceMatchThreshold,
        threads: cfg.faceThreads,
        stats: null,
      };
    }

    const workerStatus = this.worker.getStatus();
    let status = this.models.status;
    let problem = this.models.lastError || this.lastJobError || null;
    let workerRecoverable = false;

    if (workerStatus.state === 'error') {
      status = 'error';
      problem = workerStatus.error;
      workerRecoverable = Boolean(workerStatus.recoverable);
    } else if (this.jobRunning) {
      status = 'scanning';
    } else if (status === 'idle') {
      const { yunetPath, sfacePath } = this.models.getPaths();
      if (fs.existsSync(yunetPath) && fs.existsSync(sfacePath)) {
        status = 'ready';
      }
    }

    let stats = null;
    try {
      stats = this.store.getStats();
    } catch {
      stats = null;
    }

    return {
      enabled: true,
      status,
      problem,
      workerRecoverable,
      detectionThreshold: cfg.faceDetectionThreshold,
      threshold: cfg.faceMatchThreshold,
      threads: cfg.faceThreads,
      stats,
    };
  }

  async resolveImagePathForInference(media, relativePath) {
    // Prefer PiGallery2's 640px cached thumbnail when available (fast on Raspberry Pi 4!)
    const gallery = this.extension && this.extension.gallery;
    const systemSession =
      this.extension &&
      this.extension.auth &&
      typeof this.extension.auth.getSystemSession === 'function'
        ? this.extension.auth.getSystemSession()
        : null;

    if (
      gallery &&
      typeof gallery.getThumbnail === 'function' &&
      systemSession
    ) {
      try {
        const thumbPath = await gallery.getThumbnail(
          systemSession,
          relativePath,
          640
        );
        if (thumbPath && typeof thumbPath === 'string' && fs.existsSync(thumbPath)) {
          return thumbPath;
        }
      } catch {
        // Fall through to original image path
      }
    }

    // Never feed a raw video file path to sharp/ONNX if thumbnail is unavailable
    if (isVideoPathOrMedia(media, relativePath)) {
      return null;
    }

    const imageFolder =
      this.extension &&
      this.extension.paths &&
      this.extension.paths.ImageFolder;
    const fullPath = this.resolveConfinedImagePath(imageFolder, relativePath);
    if (fullPath && fs.existsSync(fullPath)) return fullPath;
    return null;
  }

  resolveConfinedImagePath(imageFolder, relativePath) {
    if (!imageFolder || !relativePath || typeof relativePath !== 'string') {
      return null;
    }
    const cleaned = relativePath.replace(/\\/g, '/').trim();
    if (!cleaned || /[\u0000-\u001f\u007f]/.test(cleaned)) {
      return null;
    }
    const segments = cleaned.split('/').filter((s) => s.length > 0 && s !== '.');
    if (segments.length === 0 || segments.some((s) => s === '..')) {
      return null;
    }
    const root = path.resolve(imageFolder);
    const resolved = path.resolve(root, ...segments);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      return null;
    }
    return resolved;
  }

  isAdminSession(session) {
    return Boolean(
      session &&
        session.user &&
        typeof session.user.role === 'number' &&
        session.user.role >= 4
    );
  }

  async getAllowedPersonNamesForSession(session) {
    if (this.isAdminSession(session)) {
      return null;
    }
    const gallery = this.extension && this.extension.gallery;
    if (!gallery || typeof gallery.getPersons !== 'function') {
      return null;
    }
    const sessionKey = this.getSessionCacheKey(session);
    const cached = this.allowedPersonsCache.get(sessionKey);
    if (cached && Date.now() - cached.ts < 15000) {
      return cached.allowed;
    }
    const allowed = new Set();
    let succeeded = false;
    try {
      const dbPersons = await gallery.getPersons(session);
      if (Array.isArray(dbPersons)) {
        for (const p of dbPersons) {
          const name = p && typeof p.name === 'string' ? p.name.trim() : '';
          if (name) allowed.add(name.toLowerCase());
        }
      }
      succeeded = true;
    } catch {
      // Fail closed for non-Admin sessions if person projection lookup fails
    }
    if (succeeded) {
      if (this.allowedPersonsCache.size >= VISIBILITY_CACHE_MAX_SESSIONS) {
        const oldestKey = this.allowedPersonsCache.keys().next().value;
        this.allowedPersonsCache.delete(oldestKey);
      }
      this.allowedPersonsCache.set(sessionKey, { ts: Date.now(), allowed });
    }
    return allowed;
  }

  getCachedMatchBucket(threshold, allowedLowerNames, sessionKey) {
    const allowedKey =
      allowedLowerNames instanceof Set
        ? `${sessionKey}:${Array.from(allowedLowerNames).sort().join('\0')}`
        : '*';
    const bucketKey = `${this.store.getPrototypesVersion()}|${threshold}|${allowedKey}`;
    let bucket = this.matchCache.get(bucketKey);
    if (!bucket) {
      if (this.matchCache.size >= 4) {
        const oldestKey = this.matchCache.keys().next().value;
        this.matchCache.delete(oldestKey);
      }
      bucket = new Map();
      this.matchCache.set(bucketKey, bucket);
    }
    return bucket;
  }

  async getFileFingerprint(relativePath) {
    const imageFolder =
      this.extension &&
      this.extension.paths &&
      this.extension.paths.ImageFolder;
    const fullPath = this.resolveConfinedImagePath(imageFolder, relativePath);
    if (!fullPath) return { mtimeMs: 0, fileSize: 0 };
    try {
      const stat = await fsp.stat(fullPath);
      return {
        mtimeMs: stat.mtimeMs || 0,
        fileSize: stat.size || 0,
      };
    } catch {
      return { mtimeMs: 0, fileSize: 0 };
    }
  }

  /**
   * Collect existing confirmed faces for a photo from both XMP (sidecar/embedded)
   * and PiGallery2's DB metadata, normalized to center-based display 0..1 boxes.
   * Sidecar regions override DB; otherwise DB regions are preferred so EXIF-rotated
   * embedded XMP can never produce a duplicate shifted box alongside DB faces.
   */
  collectConfirmedRegions(media, resolvedXmp) {
    const xmpFaces =
      resolvedXmp && Array.isArray(resolvedXmp.activeFaceRegions)
        ? resolvedXmp.activeFaceRegions
        : [];
    const sidecarAuthoritative = Boolean(
      resolvedXmp &&
        resolvedXmp.sidecar &&
        resolvedXmp.sidecar.hasFaceRegionSection
    );

    if (sidecarAuthoritative) {
      return dedupeFaceRegions(xmpFaces);
    }

    const dbFaces = extractMediaFaceRegions(media);
    if (dbFaces.length === 0) {
      return dedupeFaceRegions(xmpFaces);
    }

    // Track per-person count already present in DB faces (DB already reflects
    // embedded XMP via PiGallery2 MetadataLoader with full EXIF orientation).
    const dbNameCounts = new Map();
    for (const df of dbFaces) {
      const k = df.name.toLowerCase();
      dbNameCounts.set(k, (dbNameCounts.get(k) || 0) + 1);
    }
    const usedXmpCounts = new Map();
    const extras = [];
    for (const xf of xmpFaces) {
      const k = xf.name.toLowerCase();
      const seen = usedXmpCounts.get(k) || 0;
      const inDb = dbNameCounts.get(k) || 0;
      if (seen < inDb) {
        usedXmpCounts.set(k, seen + 1);
        continue;
      }
      if (dbFaces.some((df) => faceBoxIoU(df, xf) >= 0.35)) {
        continue;
      }
      extras.push(xf);
    }
    return dedupeFaceRegions([...dbFaces, ...extras]);
  }

  /**
   * Analyse a single photo during the PiGallery2 MediaJob:
   * - If the photo already has confirmed faces (XMP/DB), ONLY extracts embeddings
   *   for those known faces and NEVER detects new pending faces on that photo.
   * - If the photo has NO existing faces, runs YuNet+SFace and stores unlabeled
   *   detected faces as 'pending' suggestions.
   * - NEVER writes to .xmp sidecars automatically.
   */
  async processMediaInJob(media) {
    const cfg = this.getConfig();
    if (!cfg.enableFaceRecognition) return;
    if (this.alpineUnsupported) {
      throw new Error(
        'Face recognition is unsupported on Alpine Linux (requires Debian/glibc PiGallery2 image).'
      );
    }

    const relativePath = getRelativePathFromMedia(media);
    if (!relativePath || !isSupportedPhotoPath(relativePath)) return;

    const requireFullScan = Boolean(cfg.detectNewFacesOnTaggedPhotos);
    const { mtimeMs, fileSize } = await this.getFileFingerprint(relativePath);
    if (this.store.isPhotoScanned(relativePath, mtimeMs, fileSize, requireFullScan)) {
      return;
    }

    const { yunetPath, sfacePath } = await this.models.ensureModels();
    const inferenceImagePath = await this.resolveImagePathForInference(
      media,
      relativePath
    );
    if (!inferenceImagePath) return;

    const imageFolder =
      this.extension &&
      this.extension.paths &&
      this.extension.paths.ImageFolder;
    let resolvedXmp = null;
    if (imageFolder) {
      try {
        resolvedXmp = await readPhotoXmp(
          imageFolder,
          relativePath,
          cfg,
          (media.metadata && media.metadata.keywords) || [],
          media.metadata ? media.metadata.rating : undefined,
          getMediaDimensions(media)
        );
      } catch {
        resolvedXmp = null;
      }
    }

    const existingConfirmed = this.collectConfirmedRegions(media, resolvedXmp);
    if (existingConfirmed.length > 0 && !cfg.detectNewFacesOnTaggedPhotos) {
      // Photo already has confirmed faces: learn their embeddings only — do NOT look for new faces.
      const boxes = existingConfirmed.map((r, idx) => ({
        id: `existing_${idx}`,
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
      }));
      const embedRes = await this.worker.embedBoxes(
        yunetPath,
        sfacePath,
        cfg.faceThreads,
        inferenceImagePath,
        boxes
      );
      const embList = Array.isArray(embedRes && embedRes.results)
        ? embedRes.results
        : [];
      const storeEntries = existingConfirmed.map((region, i) => {
        const found = embList.find((e) => e.id === `existing_${i}`);
        return {
          source: 'xmp',
          status: 'confirmed',
          personName: region.name,
          x: region.x,
          y: region.y,
          w: region.w,
          h: region.h,
          detScore: 1.0,
          embedding: found && found.aligned !== false ? found.embedding : null,
        };
      });
      this.store.storeScanResults(relativePath, storeEntries);
      this.store.markPhotoScanned(relativePath, mtimeMs, fileSize, false);
      return;
    }

    // Run YuNet detection (either no existing faces yet, or detectNewFacesOnTaggedPhotos is enabled)
    const extraBoxes = existingConfirmed.map((r, idx) => ({
      id: `existing_${idx}`,
      x: r.x,
      y: r.y,
      w: r.w,
      h: r.h,
    }));
    const analysis = await this.worker.analyseImage(
      yunetPath,
      sfacePath,
      cfg.faceThreads,
      inferenceImagePath,
      extraBoxes,
      { scoreThreshold: cfg.faceDetectionThreshold }
    );

    const detectedFaces = Array.isArray(analysis && analysis.faces)
      ? analysis.faces
      : [];
    const extraEmbeddings = Array.isArray(analysis && analysis.extraEmbeddings)
      ? analysis.extraEmbeddings
      : [];

    const storeEntries = this.mergeScanEntriesWithLiveStore(
      relativePath,
      existingConfirmed,
      detectedFaces,
      extraEmbeddings
    );
    this.store.storeScanResults(relativePath, storeEntries);
    this.store.markPhotoScanned(relativePath, mtimeMs, fileSize, true);
  }

  mergeScanEntriesWithLiveStore(
    relativePath,
    baseConfirmed,
    detectedFaces,
    extraEmbeddings
  ) {
    const liveEntries = this.store.getFacesForPhoto(relativePath);
    const liveConfirmed = liveEntries.filter((e) => e.status === 'confirmed');
    const liveDismissed = liveEntries.filter((e) => e.status === 'dismissed');

    const usedLiveIds = new Set();
    const mergedConfirmed = [];

    for (let i = 0; i < baseConfirmed.length; i++) {
      const region = baseConfirmed[i];
      const found = extraEmbeddings.find((e) => e.id === `existing_${i}`);
      const freshEmb = found && found.aligned !== false ? found.embedding : null;
      const liveMatch = liveConfirmed.find(
        (lc) => !usedLiveIds.has(lc.id) && faceBoxIoU(lc, region) >= 0.45
      );
      if (liveMatch) {
        usedLiveIds.add(liveMatch.id);
        mergedConfirmed.push({
          id: liveMatch.id,
          source: liveMatch.source || 'xmp',
          status: 'confirmed',
          personName: liveMatch.personName || region.name,
          x: liveMatch.x,
          y: liveMatch.y,
          w: liveMatch.w,
          h: liveMatch.h,
          detScore: liveMatch.detScore ?? 1.0,
          embedding: liveMatch.embedding || freshEmb,
        });
      } else {
        mergedConfirmed.push({
          source: 'xmp',
          status: 'confirmed',
          personName: region.name,
          x: region.x,
          y: region.y,
          w: region.w,
          h: region.h,
          detScore: 1.0,
          embedding: freshEmb,
        });
      }
    }

    // Preserve any faces confirmed concurrently while ONNX inference was running
    for (const lc of liveConfirmed) {
      if (!usedLiveIds.has(lc.id)) {
        mergedConfirmed.push({
          id: lc.id,
          source: lc.source || 'manual',
          status: 'confirmed',
          personName: lc.personName,
          x: lc.x,
          y: lc.y,
          w: lc.w,
          h: lc.h,
          detScore: lc.detScore ?? 1.0,
          embedding: lc.embedding,
        });
      }
    }

    const storeEntries = [...mergedConfirmed];
    for (const det of detectedFaces) {
      if (mergedConfirmed.some((c) => isOverlappingConfirmedBox(det, c))) {
        continue;
      }
      if (liveDismissed.some((d) => isOverlappingFaceBox(det, d))) {
        continue;
      }
      storeEntries.push({
        source: 'detected',
        status: 'pending',
        personName: null,
        x: det.x,
        y: det.y,
        w: det.w,
        h: det.h,
        detScore: det.score,
        embedding: det.embedding,
      });
    }
    return storeEntries;
  }

  /**
   * Manually rescan a single photo for new faces (e.g. from the Edit metadata modal).
   * Uses the original higher-resolution image when available so smaller faces in
   * group shots are detected, and surfaces any unconfirmed faces not overlapping
   * already-confirmed regions. Never writes to .xmp sidecars automatically.
   */
  async rescanPhoto(media, options = {}) {
    const cfg = this.getConfig();
    if (!cfg.enableFaceRecognition) {
      throw Object.assign(
        new Error('Face recognition is disabled in extension settings.'),
        { status: 400, isExtensionError: true }
      );
    }
    if (this.alpineUnsupported) {
      throw Object.assign(
        new Error(
          'Face recognition is unsupported on Alpine Linux (requires Debian/glibc PiGallery2 image).'
        ),
        { status: 400, isExtensionError: true }
      );
    }

    const relativePath = getRelativePathFromMedia(media);
    if (!relativePath || !isSupportedPhotoPath(relativePath)) {
      throw Object.assign(
        new Error('Face scanning is only supported for photos.'),
        { status: 400, isExtensionError: true }
      );
    }

    this.worker.resetCircuitBreaker();
    this.lastJobError = null;
    const { yunetPath, sfacePath } = await this.models.ensureModels();
    const imageFolder =
      this.extension &&
      this.extension.paths &&
      this.extension.paths.ImageFolder;

    const fullOriginal = this.resolveConfinedImagePath(imageFolder, relativePath);
    const hasOriginal = Boolean(fullOriginal && fs.existsSync(fullOriginal));
    const thumbOrFallback = await this.resolveImagePathForInference(
      media,
      relativePath
    );

    const attempts = [];
    if (hasOriginal) {
      attempts.push({ imagePath: fullOriginal, maxSide: 1280, label: 'original@1280' });
      attempts.push({ imagePath: fullOriginal, maxSide: 640, label: 'original@640' });
    }
    if (thumbOrFallback && thumbOrFallback !== fullOriginal) {
      attempts.push({ imagePath: thumbOrFallback, maxSide: 640, label: 'thumbnail@640' });
    }
    if (attempts.length === 0) {
      throw Object.assign(
        new Error('Could not locate photo file for face scanning.'),
        { status: 404, isExtensionError: true }
      );
    }

    let resolvedXmp = options.resolvedXmp || null;
    if (!resolvedXmp && imageFolder) {
      try {
        resolvedXmp = await readPhotoXmp(
          imageFolder,
          relativePath,
          cfg,
          (media.metadata && media.metadata.keywords) || [],
          media.metadata ? media.metadata.rating : undefined,
          getMediaDimensions(media)
        );
      } catch {
        resolvedXmp = null;
      }
    }

    const savedConfirmed = this.collectConfirmedRegions(media, resolvedXmp);
    const extraBoxes = savedConfirmed.map((r, idx) => ({
      id: `existing_${idx}`,
      x: r.x,
      y: r.y,
      w: r.w,
      h: r.h,
    }));

    let analysis = null;
    let lastErr = null;
    for (let i = 0; i < attempts.length; i++) {
      const attempt = attempts[i];
      try {
        analysis = await this.worker.analyseImage(
          yunetPath,
          sfacePath,
          cfg.faceThreads,
          attempt.imagePath,
          extraBoxes,
          {
            maxSide: attempt.maxSide,
            scoreThreshold: cfg.faceDetectionThreshold,
          }
        );
        break;
      } catch (err) {
        lastErr = err;
        const msg = (err && err.message) || String(err);
        if (this.logger && i < attempts.length - 1) {
          this.logger.warn(
            `Face rescan (${attempt.label}) failed on "${relativePath}": ${msg}; retrying with fallback...`
          );
        }
        // Fatal runtime/environment errors won't be resolved by retrying another image size
        if (
          msg.includes('Alpine Linux') ||
          msg.includes('onnxruntime-node') ||
          msg.includes('shut down')
        ) {
          break;
        }
      }
    }

    if (!analysis) {
      const reason =
        (lastErr && lastErr.message) || 'Face recognition worker failed.';
      if (this.logger) {
        this.logger.warn(`Face rescan failed on "${relativePath}": ${reason}`);
      }
      throw Object.assign(new Error(reason), {
        status: 500,
        isExtensionError: true,
      });
    }

    const detectedFaces = Array.isArray(analysis && analysis.faces)
      ? analysis.faces
      : [];
    const extraEmbeddings = Array.isArray(analysis && analysis.extraEmbeddings)
      ? analysis.extraEmbeddings
      : [];

    // Merge synchronously with live store right before saving so concurrent
    // confirmations, renames, or dismissals made during ONNX inference are preserved.
    const storeEntries = this.mergeScanEntriesWithLiveStore(
      relativePath,
      savedConfirmed,
      detectedFaces,
      extraEmbeddings
    );
    this.store.storeScanResults(relativePath, storeEntries);
    const { mtimeMs, fileSize } = await this.getFileFingerprint(relativePath);
    this.store.markPhotoScanned(relativePath, mtimeMs, fileSize, true);

    const facesResult = this.getPhotoFaces(media, resolvedXmp);
    const activeConfirmed = Array.isArray(options.confirmedRegions)
      ? options.confirmedRegions
      : null;

    if (activeConfirmed && activeConfirmed.length > 0) {
      facesResult.suggestions = facesResult.suggestions.filter(
        (s) => !activeConfirmed.some((c) => isOverlappingConfirmedBox(s, c))
      );
    }

    return facesResult;
  }

  /**
   * Register the official PiGallery2 MediaJob for background face learning & detection.
   */
  registerJob() {
    if (
      !this.extension ||
      !this.extension.jobs ||
      typeof this.extension.jobs.addMediaJob !== 'function'
    ) {
      const jobKeys =
        this.extension && this.extension.jobs && typeof this.extension.jobs === 'object'
          ? Object.keys(this.extension.jobs).join(', ')
          : 'none';
      this.logger.warn(
        `PiGallery2 extension.jobs.addMediaJob is unavailable (jobs keys: ${jobKeys}); face recognition job not registered.`
      );
      return;
    }

    try {
      this.extension.jobs.addMediaJob({
        name: 'Scan and Learn Faces',
        description:
          'Learns people from existing XMP/DB face regions and detects unlabeled faces as suggestions (never writes XMP automatically). Requires "enableFaceRecognition" in extension settings.',
        filter: async (batch) => {
          const cfg = this.getConfig();
          if (!cfg.enableFaceRecognition || this.alpineUnsupported) {
            return [];
          }
          if (!Array.isArray(batch) || batch.length === 0) return [];
          const requireFullScan = Boolean(cfg.detectNewFacesOnTaggedPhotos);
          const checks = await runWithConcurrency(batch, 16, async (media) => {
            const rel = getRelativePathFromMedia(media);
            if (!rel || !isSupportedPhotoPath(rel)) return null;
            const { mtimeMs, fileSize } = await this.getFileFingerprint(rel);
            if (!this.store.isPhotoScanned(rel, mtimeMs, fileSize, requireFullScan)) {
              return media;
            }
            return null;
          });
          return checks.filter(Boolean);
        },
        process: async (media) => {
          this.jobRunning = true;
          this.lastJobError = null;
          try {
            await this.processMediaInJob(media);
          } catch (err) {
            this.lastJobError = (err && err.message) || String(err);
            this.logger.warn(
              `Face job failed on ${media && media.name}: ${this.lastJobError}`
            );
            throw err;
          } finally {
            this.jobRunning = false;
          }
        },
      });
      this.logger.info('Registered MediaJob "Scan and Learn Faces".');
    } catch (err) {
      this.logger.warn(
        `Failed to register MediaJob "Scan and Learn Faces": ${(err && err.message) || err}`
      );
    }
  }

  /**
   * Return confirmed face regions + dynamically matched pending suggestions for
   * a photo. Runs in < 1ms using cached embeddings + in-memory person prototypes.
   */
  getPhotoFaces(media, resolvedXmp) {
    const statusInfo = this.getStatus();
    const relativePath =
      (resolvedXmp && resolvedXmp.relativePath) ||
      getRelativePathFromMedia(media);

    const confirmedRegions = this.collectConfirmedRegions(media, resolvedXmp).map(
      (r, idx) => ({
        id: `confirmed_${idx}`,
        name: r.name,
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
        status: 'confirmed',
      })
    );

    if (!statusInfo.enabled) {
      return {
        ...statusInfo,
        regions: confirmedRegions,
        suggestions: [],
      };
    }

    const allowedLowerNames =
      arguments.length >= 3 && arguments[2] instanceof Set ? arguments[2] : null;
    const stored = relativePath ? this.store.getFacesForPhoto(relativePath) : [];
    const dismissedRegions = stored.filter((e) => e.status === 'dismissed');
    const suggestions = [];
    for (const entry of stored) {
      if (entry.status !== 'pending') continue;
      if (!isPlausiblePendingFace(entry, statusInfo.detectionThreshold)) {
        continue;
      }
      if (dismissedRegions.some((d) => isOverlappingFaceBox(entry, d))) {
        continue;
      }
      if (confirmedRegions.some((c) => isOverlappingConfirmedBox(entry, c))) {
        continue;
      }

      const match = entry.embedding
        ? this.store.matchEmbedding(
            entry.embedding,
            statusInfo.threshold,
            allowedLowerNames
          )
        : { suggestedName: null, confidence: 0, candidates: [] };

      suggestions.push({
        id: entry.id,
        x: entry.x,
        y: entry.y,
        w: entry.w,
        h: entry.h,
        status: match.suggestedName ? 'suggested' : 'unknown',
        suggestedName: match.suggestedName,
        confidence: match.confidence,
        candidates: match.candidates,
        detScore: Math.round((entry.detScore || 0) * 1000) / 1000,
      });
    }

    return {
      ...statusInfo,
      regions: confirmedRegions,
      suggestions,
    };
  }

  async getPhotoFacesForSession(session, media, resolvedXmp) {
    const cfg = this.getConfig();
    if (!cfg.enableFaceRecognition) {
      return this.getPhotoFaces(media, resolvedXmp, null);
    }
    const relativePath =
      (resolvedXmp && resolvedXmp.relativePath) ||
      getRelativePathFromMedia(media);
    if (!relativePath || !this.store.hasPendingFacesForPhoto(relativePath)) {
      return this.getPhotoFaces(media, resolvedXmp, null);
    }
    const allowedLowerNames = await this.getAllowedPersonNamesForSession(session);
    return this.getPhotoFaces(media, resolvedXmp, allowedLowerNames);
  }

  /**
   * Fast dismiss-only path that skips reading XMP sidecars and avoids
   * invalidating learned person prototypes or match caches.
   */
  dismissFacesOnly(relativePath, dismissedFaceIds = []) {
    const cfg = this.getConfig();
    if (!cfg.enableFaceRecognition || !Array.isArray(dismissedFaceIds) || dismissedFaceIds.length === 0) {
      return { dismissedCount: 0, updatedCount: 0 };
    }
    const res = this.store.dismissFacesById(relativePath, dismissedFaceIds);
    let totalDismissed = res.dismissedCount;
    let totalUpdated = res.updatedCount;

    if (totalDismissed < dismissedFaceIds.length) {
      const targetNorm = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
      const altIdsByPath = new Map();
      for (const dimId of dismissedFaceIds) {
        const found = this.store.getFaceByIdAnyPath(dimId);
        if (!found || found.status === 'dismissed') continue;
        const foundNorm = String(found.relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
        if (foundNorm === targetNorm && found.relativePath !== relativePath) {
          let list = altIdsByPath.get(found.relativePath);
          if (!list) {
            list = [];
            altIdsByPath.set(found.relativePath, list);
          }
          list.push(dimId);
        }
      }
      for (const [altPath, ids] of altIdsByPath.entries()) {
        const altRes = this.store.dismissFacesById(altPath, ids);
        totalDismissed += altRes.dismissedCount;
        totalUpdated += altRes.updatedCount;
        if (altRes.updatedCount > 0) {
          this.invalidateCachedPath(altPath);
        }
      }
    }

    if (totalUpdated > 0) {
      this.invalidateCachedPath(relativePath);
    }
    return { dismissedCount: totalDismissed, updatedCount: totalUpdated };
  }

  /**
   * Called ONLY after the user explicitly saves/confirms face edits.
   * Updates face-store prototypes immediately and extracts embeddings for newly
   * drawn manual face boxes in the background when face recognition is enabled.
   */
  onFacesSaved(media, relativePath, confirmedRegions, dismissedFaceIds = []) {
    const cfg = this.getConfig();
    if (!cfg.enableFaceRecognition) return;

    const { missingEmbeddingBoxes, dismissedCount } = this.store.applyUserEdits(
      relativePath,
      confirmedRegions,
      dismissedFaceIds
    );

    // Fallback: if any dismissed or confirmed face ID was stored under a slightly
    // different path normalization for the same photo, update it under its stored key too.
    const targetNorm = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    const altPathsToUpdate = new Map();
    if (
      Array.isArray(dismissedFaceIds) &&
      dismissedFaceIds.length > 0 &&
      dismissedCount < dismissedFaceIds.length
    ) {
      for (const dimId of dismissedFaceIds) {
        const found = this.store.getFaceByIdAnyPath(dimId);
        if (!found || found.status === 'dismissed') continue;
        const foundNorm = String(found.relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
        if (foundNorm === targetNorm && found.relativePath !== relativePath) {
          let bucket = altPathsToUpdate.get(found.relativePath);
          if (!bucket) {
            bucket = { confirms: [], dismissIds: [] };
            altPathsToUpdate.set(found.relativePath, bucket);
          }
          bucket.dismissIds.push(dimId);
        }
      }
    }
    if (Array.isArray(confirmedRegions) && confirmedRegions.length > 0) {
      for (const region of confirmedRegions) {
        if (!region || !region.id) continue;
        const found = this.store.getFaceByIdAnyPath(region.id);
        if (!found || found.status === 'confirmed') continue;
        const foundNorm = String(found.relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
        if (foundNorm === targetNorm && found.relativePath !== relativePath) {
          let bucket = altPathsToUpdate.get(found.relativePath);
          if (!bucket) {
            bucket = { confirms: [], dismissIds: [] };
            altPathsToUpdate.set(found.relativePath, bucket);
          }
          bucket.confirms.push(region);
        }
      }
    }
    for (const [altPath, bucket] of altPathsToUpdate.entries()) {
      this.store.applyUserEdits(
        altPath,
        bucket.confirms.length > 0 ? bucket.confirms : confirmedRegions,
        bucket.dismissIds
      );
      this.invalidateCachedPath(altPath);
    }
    this.allowedPersonsCache.clear();
    this.invalidateCachedPath(relativePath);

    const { yunetPath, sfacePath } = this.models.getPaths();
    const modelsAvailable =
      this.models.status === 'ready' ||
      (fs.existsSync(yunetPath) && fs.existsSync(sfacePath));
    if (
      missingEmbeddingBoxes.length > 0 &&
      !this.alpineUnsupported &&
      modelsAvailable
    ) {
      this.resolveImagePathForInference(media, relativePath)
        .then((imgPath) => {
          if (!imgPath) return null;
          return this.worker.embedBoxes(
            yunetPath,
            sfacePath,
            cfg.faceThreads,
            imgPath,
            missingEmbeddingBoxes
          );
        })
        .then((res) => {
          if (res && Array.isArray(res.results) && res.results.length > 0) {
            const boxById = new Map(missingEmbeddingBoxes.map((b) => [b.id, b]));
            const alignedResults = res.results
              .filter((r) => r && r.aligned !== false && r.embedding)
              .map((r) => {
                const orig = boxById.get(r.id);
                return orig
                  ? { ...r, x: orig.x, y: orig.y, w: orig.w, h: orig.h }
                  : r;
              });
            if (alignedResults.length > 0) {
              this.store.updateFaceEmbeddings(relativePath, alignedResults);
            }
          }
        })
        .catch((err) => {
          this.logger.debug(
            `Background embedding for manual face box skipped: ${err.message}`
          );
        });
    }
  }

  /**
   * List known people (projection-safe via extension.gallery.getPersons(session)
   * merged with learned people in face-store when the user is an Admin or has
   * access).
   */
  async listPeople(session, query = '', limit = 100) {
    const q = String(query || '').trim().toLowerCase();
    const maxItems = Math.max(1, Math.min(500, Number(limit) || 100));
    const map = new Map(); // lowerName -> { name, count }

    const isAdmin = this.isAdminSession(session);
    const gallery = this.extension && this.extension.gallery;
    const hasGalleryPersons = Boolean(
      gallery && typeof gallery.getPersons === 'function'
    );
    if (hasGalleryPersons) {
      try {
        const dbPersons = await gallery.getPersons(session);
        if (Array.isArray(dbPersons)) {
          for (const p of dbPersons) {
            const name = p && typeof p.name === 'string' ? p.name.trim() : '';
            if (!name) continue;
            const key = name.toLowerCase();
            map.set(key, {
              name,
              count: Number(p.count) || 0,
            });
          }
        }
      } catch {
        // Non-Admin sessions fail closed rather than falling back to global store
      }
    }

    const cfg = this.getConfig();
    if (cfg.enableFaceRecognition) {
      for (const learned of this.store.getKnownPeople()) {
        const key = learned.name.toLowerCase();
        const existing = map.get(key);
        if (existing) {
          existing.count = Math.max(existing.count, learned.count);
        } else if (isAdmin || !hasGalleryPersons) {
          map.set(key, { name: learned.name, count: learned.count });
        }
      }
    }

    let list = Array.from(map.values());
    if (q) {
      list = list.filter((p) => p.name.toLowerCase().includes(q));
    }
    list.sort((a, b) => {
      if (q) {
        const aStarts = a.name.toLowerCase().startsWith(q) ? 0 : 1;
        const bStarts = b.name.toLowerCase().startsWith(q) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
      }
      return b.count - a.count || a.name.localeCompare(b.name);
    });
    return list.slice(0, maxItems);
  }

  /**
   * Filter relative paths to only those visible to the requesting session and
   * return a Map<relativePath, media | null> for downstream metadata checks.
   */
  async getVisibleMediaMap(session, relativePaths) {
    const unique = Array.from(new Set(relativePaths.filter(Boolean)));
    const visible = new Map();
    if (unique.length === 0) return visible;
    const gallery = this.extension && this.extension.gallery;

    if (!gallery || typeof gallery.getMediaList !== 'function') {
      // Fail closed when a user session is present and gallery visibility API is missing
      if (!session) {
        for (const p of unique) visible.set(p, null);
      }
      return visible;
    }

    const now = Date.now();
    const sessionKey = this.getSessionCacheKey(session);
    let sessionCache = this.visibilityCache.get(sessionKey);
    if (!sessionCache) {
      if (this.visibilityCache.size >= VISIBILITY_CACHE_MAX_SESSIONS) {
        const oldestKey = this.visibilityCache.keys().next().value;
        this.visibilityCache.delete(oldestKey);
      }
      sessionCache = new Map();
      this.visibilityCache.set(sessionKey, sessionCache);
    }

    const uncached = [];
    for (const rel of unique) {
      const hit = sessionCache.get(rel);
      if (hit && now - hit.ts < VISIBILITY_CACHE_TTL_MS) {
        if (hit.present) visible.set(rel, hit.media);
      } else {
        uncached.push(rel);
      }
    }

    if (uncached.length === 0) {
      return visible;
    }

    // Pre-filter paths that are definitively missing on disk (ENOENT/ENOTDIR)
    // when ImageFolder is mounted so deleted files never cause getMediaList
    // to throw and fall back to slow binary-split queries.
    const imageFolder =
      this.extension &&
      this.extension.paths &&
      this.extension.paths.ImageFolder;
    let toQuery = uncached;
    if (imageFolder && fs.existsSync(imageFolder)) {
      const existence = await runWithConcurrency(uncached, 24, async (rel) => {
        const fullPath = this.resolveConfinedImagePath(imageFolder, rel);
        if (!fullPath) return { rel, missing: true };
        try {
          await fsp.access(fullPath);
          return { rel, missing: false };
        } catch (err) {
          if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
            return { rel, missing: true };
          }
          // Transient / permission errors: let gallery.getMediaList decide
          return { rel, missing: false };
        }
      });
      toQuery = [];
      for (const item of existence) {
        if (item.missing) {
          sessionCache.set(item.rel, { present: false, media: null, ts: now });
        } else {
          toQuery.push(item.rel);
        }
      }
    }

    const normalizePathKey = (p) =>
      String(p || '')
        .replace(/\\/g, '/')
        .replace(/^\/+/, '')
        .replace(/^\.\//, '')
        .toLowerCase();

    const resolvedNow = new Map();
    const resolvedNowByLower = new Map();
    const resolveBatch = async (batch) => {
      if (batch.length === 0) return;
      try {
        const list = await gallery.getMediaList(session, batch);
        if (Array.isArray(list)) {
          for (const m of list) {
            const rel = getRelativePathFromMedia(m);
            if (rel) {
              visible.set(rel, m);
              resolvedNow.set(rel, m);
              const lowerKey = normalizePathKey(rel);
              if (lowerKey && !resolvedNowByLower.has(lowerKey)) {
                resolvedNowByLower.set(lowerKey, m);
              }
            }
          }
        }
      } catch {
        if (batch.length === 1) return;
        const mid = Math.ceil(batch.length / 2);
        await resolveBatch(batch.slice(0, mid));
        await resolveBatch(batch.slice(mid));
      }
    };

    const CHUNK_SIZE = 100;
    const chunks = [];
    for (let i = 0; i < toQuery.length; i += CHUNK_SIZE) {
      chunks.push(toQuery.slice(i, i + CHUNK_SIZE));
    }
    await runWithConcurrency(chunks, 4, resolveBatch);

    const cacheTs = Date.now();
    for (const rel of toQuery) {
      if (sessionCache.size >= VISIBILITY_CACHE_MAX_PATHS) {
        const oldestPath = sessionCache.keys().next().value;
        sessionCache.delete(oldestPath);
      }
      const matchedMedia =
        resolvedNow.get(rel) ?? resolvedNowByLower.get(normalizePathKey(rel));
      if (matchedMedia !== undefined) {
        visible.set(rel, matchedMedia);
        sessionCache.set(rel, {
          present: true,
          media: matchedMedia,
          ts: cacheTs,
        });
      } else {
        sessionCache.set(rel, { present: false, media: null, ts: cacheTs });
      }
    }

    return visible;
  }

  getStoredFaceById(relativePath, id) {
    const direct = this.store.getFaceById(relativePath, id);
    if (direct) return direct;
    const any = this.store.getFaceByIdAnyPath(id);
    if (!any) return null;
    const targetNorm = String(relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    const foundNorm = String(any.relativePath || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
    return foundNorm === targetNorm ? any : null;
  }

  /**
   * Build the projection-safe Face Review overview:
   * - Known people with pending faces waiting for confirmation (e.g. Michael: 5, Max: 3)
   * - Clustered unknown faces (multi-photo clusters first, then singletons)
   * - Excludes any photo that already has confirmed faces
   * - Projection-safe knownPeople list for autocomplete
   */
  async getPendingReviewOverview(session, options = {}) {
    const statusInfo = this.getStatus();
    if (!statusInfo.enabled) {
      return {
        ...statusInfo,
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

    const unknownLimit = Math.max(1, Math.min(5000, Number(options.limit) || 500));
    const personFilter =
      typeof options.person === 'string' && options.person.trim()
        ? options.person.trim().toLowerCase()
        : null;
    const cfg = this.getConfig();

    const forceFresh = Boolean(options.fresh);
    const allowedLowerNames = await this.getAllowedPersonNamesForSession(session);
    const allowedKey =
      allowedLowerNames instanceof Set
        ? Array.from(allowedLowerNames).sort().join('\0')
        : '*';
    const cacheKey = `${this.getSessionCacheKey(session)}|r=${this.store.getDataRevision()}|p=${personFilter || ''}|l=${unknownLimit}|dt=${cfg.faceDetectionThreshold}|mt=${cfg.faceMatchThreshold}|dn=${cfg.detectNewFacesOnTaggedPhotos ? 1 : 0}|a=${allowedKey}`;
    if (forceFresh) {
      this.overviewCache.delete(cacheKey);
      this.overviewFreshSeqByKey.set(
        cacheKey,
        (this.overviewFreshSeqByKey.get(cacheKey) || 0) + 1
      );
    } else {
      const cachedOverview = this.overviewCache.get(cacheKey);
      if (cachedOverview && Date.now() - cachedOverview.ts < OVERVIEW_CACHE_TTL_MS) {
        return {
          ...cachedOverview.data,
          ...statusInfo,
        };
      }
      if (this.overviewInFlight.has(cacheKey)) {
        const shared = await this.overviewInFlight.get(cacheKey);
        return {
          ...shared,
          ...this.getStatus(),
        };
      }
    }
    const runSeq = this.overviewFreshSeqByKey.get(cacheKey) || 0;
    const runGen = this.overviewCacheGen;

    const computeOverview = async () => {
    // Fetch ALL pending faces (up to 50k) so known people always show every
    // matching photo in a single pass instead of trickling in waves.
    const rawPending = this.store.getAllPendingFaces(50000);
    // Single SQLite query for all confirmed & dismissed boxes (eliminates N+1 per-photo queries)
    const statusBoxMap = this.store.getStatusBoxMaps();

    const knownPeople = await this.listPeople(session, '', 300);
    const confirmedCountByLower = new Map();
    for (const kp of knownPeople) {
      confirmedCountByLower.set(kp.name.toLowerCase(), kp.count || 0);
    }
    const matchBucket = this.getCachedMatchBucket(
      statusInfo.threshold,
      allowedLowerNames,
      this.getSessionCacheKey(session)
    );

    // Phase 1 (pure in-memory): filter store-dismissed/confirmed entries and match
    // embeddings so we only query gallery visibility for surviving candidates.
    const matchedCandidates = [];
    const allUnknownCandidates = [];

    for (const entry of rawPending) {
      if (!isPlausiblePendingFace(entry, cfg.faceDetectionThreshold)) {
        continue;
      }
      const boxes = statusBoxMap.get(entry.relativePath);
      const dismissedBoxes = boxes ? boxes.dismissed : EMPTY_ARRAY;
      if (
        dismissedBoxes.length > 0 &&
        dismissedBoxes.some((d) => isOverlappingFaceBox(entry, d))
      ) {
        continue;
      }
      const storeConfirmed = boxes ? boxes.confirmed : EMPTY_ARRAY;
      if (cfg.detectNewFacesOnTaggedPhotos) {
        if (
          storeConfirmed.length > 0 &&
          storeConfirmed.some((c) => isOverlappingConfirmedBox(entry, c))
        ) {
          continue;
        }
      } else if (storeConfirmed.length > 0) {
        continue;
      }

      let match;
      if (!entry.embedding) {
        match = { suggestedName: null, confidence: 0, candidates: [] };
      } else {
        const cachedMatch = matchBucket.get(entry.id);
        if (cachedMatch && cachedMatch.updatedAt === entry.updatedAt) {
          match = cachedMatch.match;
        } else {
          match = this.store.matchEmbedding(
            entry.embedding,
            statusInfo.threshold,
            allowedLowerNames
          );
          if (matchBucket.size >= 10000) {
            const oldestEntry = matchBucket.keys().next().value;
            if (oldestEntry !== undefined) matchBucket.delete(oldestEntry);
          }
          matchBucket.set(entry.id, { updatedAt: entry.updatedAt, match });
        }
      }

      if (match.suggestedName) {
        if (personFilter && match.suggestedName.toLowerCase() !== personFilter) {
          continue;
        }
        matchedCandidates.push({ entry, match });
      } else if (!personFilter) {
        allUnknownCandidates.push({ entry, match });
      }
    }

    const totalUnknownPhase1 = allUnknownCandidates.length;
    const unknownBatchSize = Math.min(2000, Math.max(unknownLimit + 150, 650));
    const initialUnknownSlice = allUnknownCandidates.slice(0, unknownBatchSize);

    const candidatePaths = [];
    for (const item of matchedCandidates) candidatePaths.push(item.entry.relativePath);
    for (const item of initialUnknownSlice) candidatePaths.push(item.entry.relativePath);
    const visibleMap = await this.getVisibleMediaMap(session, candidatePaths);

    const dbConfirmedCache = new Map();
    const dbPhotoHasFaces = (relPath) => {
      if (dbConfirmedCache.has(relPath)) return dbConfirmedCache.get(relPath);
      const media = visibleMap.get(relPath);
      const hasDbFaces = Boolean(
        media &&
          media.metadata &&
          Array.isArray(media.metadata.faces) &&
          media.metadata.faces.length > 0
      );
      dbConfirmedCache.set(relPath, hasDbFaces);
      return hasDbFaces;
    };

    const dbBoxesCache = new Map();
    const getDbConfirmedBoxes = (relPath) => {
      if (dbBoxesCache.has(relPath)) return dbBoxesCache.get(relPath);
      const media = visibleMap.get(relPath);
      const boxes = extractMediaFaceRegions(media);
      dbBoxesCache.set(relPath, boxes);
      return boxes;
    };

    const isEntryAllowedByDb = (entry) => {
      if (!visibleMap.has(entry.relativePath)) return false;
      if (cfg.detectNewFacesOnTaggedPhotos) {
        const dbBoxes = getDbConfirmedBoxes(entry.relativePath);
        if (dbBoxes.some((c) => isOverlappingConfirmedBox(entry, c))) {
          return false;
        }
      } else if (dbPhotoHasFaces(entry.relativePath)) {
        return false;
      }
      return true;
    };

    const personGroups = new Map(); // lowerName -> { name, confirmedCount, items: [] }
    const unknownEntries = [];

    for (const { entry, match } of matchedCandidates) {
      if (!isEntryAllowedByDb(entry)) continue;
      const media = visibleMap.get(entry.relativePath);
      const isVideo = isVideoPathOrMedia(media, entry.relativePath);
      const key = match.suggestedName.toLowerCase();
      let group = personGroups.get(key);
      if (!group) {
        group = {
          name: match.suggestedName,
          confirmedCount: confirmedCountByLower.get(key) || 0,
          items: [],
        };
        personGroups.set(key, group);
      }
      group.items.push({
        id: entry.id,
        relativePath: entry.relativePath,
        mediaType: isVideo ? 'video' : 'photo',
        x: entry.x,
        y: entry.y,
        w: entry.w,
        h: entry.h,
        detScore: Math.round((entry.detScore || 0) * 1000) / 1000,
        confidence: match.confidence,
        candidates: match.candidates,
        updatedAt: entry.updatedAt || 0,
        suggestedName: match.suggestedName,
      });
    }

    let checkedUnknownCandidates = 0;
    const consumeUnknownSlice = (slice) => {
      for (const { entry, match } of slice) {
        if (unknownEntries.length >= unknownLimit) break;
        checkedUnknownCandidates += 1;
        if (!isEntryAllowedByDb(entry)) continue;
        const media = visibleMap.get(entry.relativePath);
        const isVideo = isVideoPathOrMedia(media, entry.relativePath);
        unknownEntries.push({
          id: entry.id,
          relativePath: entry.relativePath,
          mediaType: isVideo ? 'video' : 'photo',
          x: entry.x,
          y: entry.y,
          w: entry.w,
          h: entry.h,
          detScore: Math.round((entry.detScore || 0) * 1000) / 1000,
          confidence: match.confidence,
          candidates: match.candidates,
          updatedAt: entry.updatedAt || 0,
          suggestedName: null,
          embedding: entry.embedding,
        });
      }
    };

    consumeUnknownSlice(initialUnknownSlice);

    // If earlier candidates were filtered out (e.g. restricted user or already-tagged photos),
    // continue scanning subsequent batches so visible unknown faces remain reachable.
    let nextBatchOffset = initialUnknownSlice.length;
    const maxExtraBatches = 8;
    let extraBatches = 0;
    while (
      unknownEntries.length < unknownLimit &&
      nextBatchOffset < allUnknownCandidates.length &&
      extraBatches < maxExtraBatches
    ) {
      const nextSlice = allUnknownCandidates.slice(
        nextBatchOffset,
        nextBatchOffset + unknownBatchSize
      );
      nextBatchOffset += nextSlice.length;
      extraBatches += 1;
      const unseenPaths = [];
      for (const item of nextSlice) {
        if (!visibleMap.has(item.entry.relativePath)) {
          unseenPaths.push(item.entry.relativePath);
        }
      }
      if (unseenPaths.length > 0) {
        const extraMap = await this.getVisibleMediaMap(session, unseenPaths);
        for (const [k, v] of extraMap.entries()) {
          visibleMap.set(k, v);
        }
      }
      consumeUnknownSlice(nextSlice);
    }

    const people = Array.from(personGroups.values())
      .map((g) => {
        g.items.sort(
          (a, b) =>
            (b.confidence || 0) - (a.confidence || 0) ||
            (b.updatedAt || 0) - (a.updatedAt || 0)
        );
        const uniquePhotoCount = new Set(g.items.map((i) => i.relativePath)).size;
        return {
          name: g.name,
          pendingCount: g.items.length,
          photoCount: uniquePhotoCount,
          confirmedCount: g.confirmedCount,
          items: g.items,
        };
      })
      .sort(
        (a, b) =>
          b.pendingCount - a.pendingCount || a.name.localeCompare(b.name)
      );

    const clusterThreshold = Math.max(0.56, statusInfo.threshold + 0.02);
    const rawClusters = clusterUnknownFaces(unknownEntries, clusterThreshold);
    const stripEmb = (item) => {
      const { embedding, ...rest } = item;
      return rest;
    };

    const unknownClusters = [];
    const unknownSingles = [];
    for (const c of rawClusters) {
      if (c.count >= 2) {
        unknownClusters.push({
          clusterId: c.clusterId,
          count: c.count,
          items: c.items.map(stripEmb),
        });
      } else if (c.items.length === 1) {
        unknownSingles.push(stripEmb(c.items[0]));
      }
    }

    const totalMatchedPending = people.reduce((acc, p) => acc + p.pendingCount, 0);
    const loadedUnknownPending = unknownEntries.length;
    const isAdmin = this.isAdminSession(session);
    const uncheckedUnknownPhase1 =
      personFilter || loadedUnknownPending === 0
        ? 0
        : isAdmin
        ? Math.max(0, totalUnknownPhase1 - checkedUnknownCandidates)
        : loadedUnknownPending >= unknownLimit
        ? Math.max(0, totalUnknownPhase1 - checkedUnknownCandidates)
        : 0;
    const totalUnknownPending = loadedUnknownPending + uncheckedUnknownPhase1;

    const overviewPayload = {
      ...statusInfo,
      totalPending: totalMatchedPending + totalUnknownPending,
      totalMatchedPending,
      totalUnknownPending,
      loadedUnknownPending,
      people,
      unknownClusters,
      unknownSingles,
      knownPeople,
    };

    const latestSeq = this.overviewFreshSeqByKey.get(cacheKey) || 0;
    if (runGen === this.overviewCacheGen && runSeq >= latestSeq) {
      if (this.overviewCache.size >= OVERVIEW_CACHE_MAX) {
        const oldestKey = this.overviewCache.keys().next().value;
        this.overviewCache.delete(oldestKey);
      }
      this.overviewCache.set(cacheKey, { ts: Date.now(), data: overviewPayload });
    }
    return overviewPayload;
    };

    const runPromise = computeOverview();
    this.overviewInFlight.set(cacheKey, runPromise);
    try {
      return await runPromise;
    } finally {
      if (this.overviewInFlight.get(cacheKey) === runPromise) {
        this.overviewInFlight.delete(cacheKey);
      }
    }
  }

  /**
   * Restore previously dismissed faces back to pending review:
   * - mode === 'matched' (default): only restores dismissed faces that now match
   *   a known person (respecting session visibility, detection threshold, and
   *   match threshold) so non-faces and strangers remain dismissed.
   * - mode === 'all': restores all plausible dismissed faces on visible photos
   *   that do not overlap already-confirmed faces.
   */
  async restoreDismissedFaces(session, mode = 'matched') {
    const cleanMode = mode === 'all' ? 'all' : 'matched';
    const statusInfo = this.getStatus();
    if (!statusInfo.enabled) {
      throw Object.assign(
        new Error('Face recognition is disabled in extension settings.'),
        { status: 400, isExtensionError: true }
      );
    }

    const cfg = this.getConfig();
    const rawDismissed = this.store.getAllDismissedFaces(50000);
    if (rawDismissed.length === 0) {
      return {
        mode: cleanMode,
        checked: 0,
        restored: 0,
        remainingDismissed: 0,
      };
    }

    const allowedLowerNames = await this.getAllowedPersonNamesForSession(session);
    const statusBoxMap = this.store.getStatusBoxMaps();

    const candidates = [];
    for (const entry of rawDismissed) {
      if (!isPlausiblePendingFace(entry, cfg.faceDetectionThreshold)) {
        continue;
      }
      const boxes = statusBoxMap.get(entry.relativePath);
      const storeConfirmed = boxes ? boxes.confirmed : EMPTY_ARRAY;
      if (cfg.detectNewFacesOnTaggedPhotos) {
        if (
          storeConfirmed.length > 0 &&
          storeConfirmed.some((c) => isOverlappingConfirmedBox(entry, c))
        ) {
          continue;
        }
      } else if (storeConfirmed.length > 0) {
        continue;
      }

      if (cleanMode === 'matched') {
        if (!entry.embedding) continue;
        const match = this.store.matchEmbedding(
          entry.embedding,
          statusInfo.threshold,
          allowedLowerNames
        );
        if (!match.suggestedName) continue;
        candidates.push({ entry, score: match.confidence || 0 });
      } else {
        candidates.push({ entry, score: entry.detScore || 0 });
      }
    }

    if (candidates.length === 0) {
      const nextStats = this.store.getStats();
      return {
        mode: cleanMode,
        checked: rawDismissed.length,
        restored: 0,
        remainingDismissed: nextStats ? nextStats.dismissedFaces : rawDismissed.length,
      };
    }

    // Prefer higher-confidence / higher-detScore entry when overlapping duplicates exist
    candidates.sort((a, b) => b.score - a.score || (b.entry.updatedAt || 0) - (a.entry.updatedAt || 0));

    const visibleMap = await this.getVisibleMediaMap(
      session,
      candidates.map((c) => c.entry.relativePath)
    );

    const dbConfirmedCache = new Map();
    const dbPhotoHasFaces = (relPath) => {
      if (dbConfirmedCache.has(relPath)) return dbConfirmedCache.get(relPath);
      const media = visibleMap.get(relPath);
      const hasDbFaces = Boolean(
        media &&
          media.metadata &&
          Array.isArray(media.metadata.faces) &&
          media.metadata.faces.length > 0
      );
      dbConfirmedCache.set(relPath, hasDbFaces);
      return hasDbFaces;
    };

    const dbBoxesCache = new Map();
    const getDbConfirmedBoxes = (relPath) => {
      if (dbBoxesCache.has(relPath)) return dbBoxesCache.get(relPath);
      const media = visibleMap.get(relPath);
      const boxes = extractMediaFaceRegions(media);
      dbBoxesCache.set(relPath, boxes);
      return boxes;
    };

    const selectedByPath = new Map();
    const toRestore = [];
    for (const { entry } of candidates) {
      if (!visibleMap.has(entry.relativePath)) continue;
      if (cfg.detectNewFacesOnTaggedPhotos) {
        const dbBoxes = getDbConfirmedBoxes(entry.relativePath);
        if (dbBoxes.some((c) => isOverlappingConfirmedBox(entry, c))) {
          continue;
        }
      } else if (dbPhotoHasFaces(entry.relativePath)) {
        continue;
      }

      // Skip overlapping duplicate dismissed detections on the same face
      let kept = selectedByPath.get(entry.relativePath);
      if (!kept) {
        kept = [];
        selectedByPath.set(entry.relativePath, kept);
      }
      if (kept.some((prev) => isOverlappingFaceBox(entry, prev))) {
        continue;
      }
      kept.push(entry);
      toRestore.push({ id: entry.id, relativePath: entry.relativePath });
    }

    const restored = this.store.restoreDismissedFacesByIds(toRestore);
    this.overviewCache.clear();
    const nextStats = this.store.getStats();
    return {
      mode: cleanMode,
      checked: rawDismissed.length,
      restored,
      remainingDismissed: nextStats ? nextStats.dismissedFaces : 0,
    };
  }

  /**
   * Safely remove face-store records for photos that have been deleted or moved
   * on disk. Guards against unmounted/empty ImageFolder mounts and only deletes
   * paths returning explicit ENOENT/ENOTDIR from fs.promises.access().
   */
  async pruneOrphanedEntries() {
    const statusInfo = this.getStatus();
    if (!statusInfo.enabled) {
      throw Object.assign(
        new Error('Face recognition is disabled in extension settings.'),
        { status: 400, isExtensionError: true }
      );
    }

    const imageFolder =
      this.extension &&
      this.extension.paths &&
      this.extension.paths.ImageFolder;
    if (!imageFolder) {
      throw Object.assign(
        new Error('Image folder path is unavailable; cleanup aborted.'),
        { status: 503, isExtensionError: true }
      );
    }

    let rootStat = null;
    try {
      rootStat = await fsp.stat(imageFolder);
    } catch {
      rootStat = null;
    }
    if (!rootStat || !rootStat.isDirectory()) {
      throw Object.assign(
        new Error('Image folder is not accessible or mounted; cleanup aborted.'),
        { status: 503, isExtensionError: true }
      );
    }

    const trackedPaths = this.store.getAllTrackedPaths();
    if (trackedPaths.length === 0) {
      return {
        checkedPaths: 0,
        removedPaths: 0,
        removedFaces: 0,
        stats: this.store.getStats(),
      };
    }

    // Extra NAS/USB safety guard: refuse to wipe entries if the root photo folder
    // is completely empty while tracked photos exist (classic unmounted volume sign).
    let rootEntries = [];
    try {
      rootEntries = await fsp.readdir(imageFolder);
    } catch {
      throw Object.assign(
        new Error('Could not read image folder contents; cleanup aborted.'),
        { status: 503, isExtensionError: true }
      );
    }
    if (rootEntries.length === 0) {
      throw Object.assign(
        new Error(
          'Image folder appears empty or unmounted; cleanup aborted to protect existing face data.'
        ),
        { status: 503, isExtensionError: true }
      );
    }

    const checks = await runWithConcurrency(trackedPaths, 24, async (relPath) => {
      const fullPath = this.resolveConfinedImagePath(imageFolder, relPath);
      if (!fullPath) return { relPath, missing: true };
      try {
        await fsp.access(fullPath);
        return { relPath, missing: false };
      } catch (err) {
        if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
          return { relPath, missing: true };
        }
        // Keep entries on EACCES/EIO/EBUSY so transient storage glitches never lose data
        return { relPath, missing: false };
      }
    });

    const missingPaths = [];
    for (const item of checks) {
      if (item && item.missing) {
        missingPaths.push(item.relPath);
      }
    }

    const { removedPaths, removedFaces } = this.store.prunePaths(missingPaths);
    this.overviewCache.clear();
    this.visibilityCache.clear();
    this.allowedPersonsCache.clear();
    this.matchCache.clear();
    return {
      checkedPaths: trackedPaths.length,
      removedPaths,
      removedFaces,
      stats: this.store.getStats(),
    };
  }

  /**
   * Explicitly clear a transient worker circuit-breaker error and allow new
   * recognition tasks to restart cleanly.
   */
  resetWorkerError() {
    this.worker.resetCircuitBreaker();
    this.lastJobError = null;
    this.overviewCache.clear();
    return this.getStatus();
  }

  async stop() {
    this.overviewCache.clear();
    this.overviewInFlight.clear();
    this.visibilityCache.clear();
    this.allowedPersonsCache.clear();
    this.matchCache.clear();
    this.models.stop();
    await this.worker.stop();
    this.store.close();
  }
}

module.exports = {
  isSupportedPhotoPath,
  getRelativePathFromMedia,
  FaceRecognitionEngine,
};

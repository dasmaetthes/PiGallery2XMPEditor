'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { FaceModelManager } = require('./face-models');
const { FaceWorkerProcess } = require('./face-process');
const { FaceStore, clusterUnknownFaces } = require('./face-store');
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
  if (!Number.isFinite(num)) return 0.4;
  return Math.max(0.2, Math.min(0.95, num));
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
        threshold: cfg.faceMatchThreshold,
        threads: cfg.faceThreads,
        stats: null,
      };
    }

    const workerStatus = this.worker.getStatus();
    let status = this.models.status;
    let problem = this.models.lastError || this.lastJobError || null;

    if (workerStatus.state === 'error') {
      status = 'error';
      problem = workerStatus.error;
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
    const allowed = new Set();
    try {
      const dbPersons = await gallery.getPersons(session);
      if (Array.isArray(dbPersons)) {
        for (const p of dbPersons) {
          const name = p && typeof p.name === 'string' ? p.name.trim() : '';
          if (name) allowed.add(name.toLowerCase());
        }
      }
    } catch {
      // Fail closed for non-Admin sessions if person projection lookup fails
    }
    return allowed;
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
          embedding: found ? found.embedding : null,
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
      extraBoxes
    );

    const detectedFaces = Array.isArray(analysis && analysis.faces)
      ? analysis.faces
      : [];
    const extraEmbeddings = Array.isArray(analysis && analysis.extraEmbeddings)
      ? analysis.extraEmbeddings
      : [];

    const storeEntries = existingConfirmed.map((region, i) => {
      const found = extraEmbeddings.find((e) => e.id === `existing_${i}`);
      return {
        source: 'xmp',
        status: 'confirmed',
        personName: region.name,
        x: region.x,
        y: region.y,
        w: region.w,
        h: region.h,
        detScore: 1.0,
        embedding: found ? found.embedding : null,
      };
    });

    for (const det of detectedFaces) {
      if (existingConfirmed.some((c) => isOverlappingConfirmedBox(det, c))) {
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

    this.store.storeScanResults(relativePath, storeEntries);
    this.store.markPhotoScanned(relativePath, mtimeMs, fileSize, true);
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
          { maxSide: attempt.maxSide }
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

    const storeEntries = savedConfirmed.map((region, i) => {
      const found = extraEmbeddings.find((e) => e.id === `existing_${i}`);
      return {
        source: 'xmp',
        status: 'confirmed',
        personName: region.name,
        x: region.x,
        y: region.y,
        w: region.w,
        h: region.h,
        detScore: 1.0,
        embedding: found ? found.embedding : null,
      };
    });

    for (const det of detectedFaces) {
      if (savedConfirmed.some((c) => isOverlappingConfirmedBox(det, c))) {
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
      this.logger.warn(
        'PiGallery2 extension.jobs.addMediaJob is unavailable; face recognition job not registered.'
      );
      return;
    }

    this.extension.jobs.addMediaJob({
      name: 'Scan and Learn Faces',
      description:
        'Learns people from existing XMP/DB face regions and detects unlabeled faces as suggestions (never writes XMP automatically). Requires "enableFaceRecognition" in extension settings.',
      filter: async (batch) => {
        const cfg = this.getConfig();
        if (!cfg.enableFaceRecognition || this.alpineUnsupported) {
          return [];
        }
        if (!Array.isArray(batch)) return [];
        const requireFullScan = Boolean(cfg.detectNewFacesOnTaggedPhotos);
        const todo = [];
        for (const media of batch) {
          const rel = getRelativePathFromMedia(media);
          if (!rel || !isSupportedPhotoPath(rel)) continue;
          const { mtimeMs, fileSize } = await this.getFileFingerprint(rel);
          if (!this.store.isPhotoScanned(rel, mtimeMs, fileSize, requireFullScan)) {
            todo.push(media);
          }
        }
        return todo;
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
    const suggestions = [];
    for (const entry of stored) {
      if (entry.status !== 'pending') continue;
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
    const allowedLowerNames = await this.getAllowedPersonNamesForSession(session);
    return this.getPhotoFaces(media, resolvedXmp, allowedLowerNames);
  }

  /**
   * Called ONLY after the user explicitly saves/confirms face edits.
   * Updates face-store prototypes immediately and extracts embeddings for newly
   * drawn manual face boxes in the background when face recognition is enabled.
   */
  onFacesSaved(media, relativePath, confirmedRegions, dismissedFaceIds = []) {
    const cfg = this.getConfig();
    if (!cfg.enableFaceRecognition) return;

    const { missingEmbeddingBoxes } = this.store.applyUserEdits(
      relativePath,
      confirmedRegions,
      dismissedFaceIds
    );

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
            this.store.updateFaceEmbeddings(relativePath, res.results);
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
    const gallery = this.extension && this.extension.gallery;

    if (!gallery || typeof gallery.getMediaList !== 'function') {
      // Fail closed when a user session is present and gallery visibility API is missing
      if (!session) {
        for (const p of unique) visible.set(p, null);
      }
      return visible;
    }

    const resolveBatch = async (batch) => {
      if (batch.length === 0) return;
      try {
        const list = await gallery.getMediaList(session, batch);
        if (Array.isArray(list)) {
          for (const m of list) {
            const rel = getRelativePathFromMedia(m);
            if (rel) visible.set(rel, m);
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
    for (let i = 0; i < unique.length; i += CHUNK_SIZE) {
      await resolveBatch(unique.slice(i, i + CHUNK_SIZE));
    }
    return visible;
  }

  getStoredFaceById(relativePath, id) {
    return this.store.getFaceById(relativePath, id);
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
        people: [],
        unknownClusters: [],
        unknownSingles: [],
        knownPeople: [],
      };
    }

    const limit = Math.max(1, Math.min(5000, Number(options.limit) || 2000));
    const personFilter =
      typeof options.person === 'string' && options.person.trim()
        ? options.person.trim().toLowerCase()
        : null;

    const fetchLimit = Math.min(10000, Math.max(limit * 2, 5000));
    const rawPending = this.store.getAllPendingFaces(fetchLimit);
    const visibleMap = await this.getVisibleMediaMap(
      session,
      rawPending.map((e) => e.relativePath)
    );
    const confirmedPhotoCache = new Map();
    const photoAlreadyHasFaces = (relPath) => {
      if (confirmedPhotoCache.has(relPath)) return confirmedPhotoCache.get(relPath);
      const media = visibleMap.get(relPath);
      const hasDbFaces = Boolean(
        media &&
          media.metadata &&
          Array.isArray(media.metadata.faces) &&
          media.metadata.faces.length > 0
      );
      const hasStoreConfirmed =
        !hasDbFaces &&
        this.store
          .getFacesForPhoto(relPath)
          .some((f) => f.status === 'confirmed');
      const result = hasDbFaces || hasStoreConfirmed;
      confirmedPhotoCache.set(relPath, result);
      return result;
    };

    const cfg = this.getConfig();
    const confirmedBoxesCache = new Map();
    const getConfirmedBoxes = (relPath) => {
      if (confirmedBoxesCache.has(relPath)) return confirmedBoxesCache.get(relPath);
      const media = visibleMap.get(relPath);
      const dbBoxes = extractMediaFaceRegions(media);
      const storeBoxes = this.store
        .getFacesForPhoto(relPath)
        .filter((f) => f.status === 'confirmed');
      const all = [...dbBoxes, ...storeBoxes];
      confirmedBoxesCache.set(relPath, all);
      return all;
    };

    const knownPeople = await this.listPeople(session, '', 300);
    const confirmedCountByLower = new Map();
    for (const kp of knownPeople) {
      confirmedCountByLower.set(kp.name.toLowerCase(), kp.count || 0);
    }
    const allowedLowerNames = await this.getAllowedPersonNamesForSession(session);

    const personGroups = new Map(); // lowerName -> { name, confirmedCount, items: [] }
    const unknownEntries = [];
    let collectedCount = 0;

    for (const entry of rawPending) {
      if (collectedCount >= limit) break;
      if (!visibleMap.has(entry.relativePath)) continue;
      if (cfg.detectNewFacesOnTaggedPhotos) {
        const confirmedBoxes = getConfirmedBoxes(entry.relativePath);
        if (confirmedBoxes.some((c) => isOverlappingConfirmedBox(entry, c))) {
          continue;
        }
      } else if (photoAlreadyHasFaces(entry.relativePath)) {
        continue;
      }

      const match = entry.embedding
        ? this.store.matchEmbedding(
            entry.embedding,
            statusInfo.threshold,
            allowedLowerNames
          )
        : { suggestedName: null, confidence: 0, candidates: [] };
      collectedCount += 1;

      const media = visibleMap.get(entry.relativePath);
      const isVideo = isVideoPathOrMedia(media, entry.relativePath);

      const baseItem = {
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
      };

      if (match.suggestedName) {
        const key = match.suggestedName.toLowerCase();
        if (personFilter && key !== personFilter) continue;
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
          ...baseItem,
          suggestedName: match.suggestedName,
        });
      } else if (!personFilter) {
        unknownEntries.push({
          ...baseItem,
          suggestedName: null,
          embedding: entry.embedding,
        });
      }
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

    const clusterThreshold = Math.max(0.45, statusInfo.threshold);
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
    const totalUnknownPending = unknownEntries.length;

    return {
      ...statusInfo,
      totalPending: totalMatchedPending + totalUnknownPending,
      totalMatchedPending,
      totalUnknownPending,
      people,
      unknownClusters,
      unknownSingles,
      knownPeople,
    };
  }

  async stop() {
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

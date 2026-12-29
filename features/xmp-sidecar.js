'use strict';

const crypto = require('crypto');
const { constants: fsConstants } = require('fs');
const fs = require('fs/promises');
const path = require('path');
const { SidecarNamingMode, XmpConflictStrategy } = require('../config');
const {
  XMP_NS_URIS,
  collectPrefixesForUri,
  dedupeFaceRegions,
  dedupeHierarchicalAndFlat,
  extractEmbeddedXmpAndOrientationFromFile,
  getTagLeaf,
  normalizeFaceRegion,
  normalizeHierarchicalTag,
  normalizeStarRating,
  orientFaceRegionFromDisplayToRaw,
  orientFaceRegionToDisplay,
  parseXmpXml,
  starsToMicrosoftRating,
} = require('./xmp-parser');

const NS = {
  rdf: 'http://www.w3.org/1999/02/22-rdf-syntax-ns#',
  dc: 'http://purl.org/dc/elements/1.1/',
  xmp: 'http://ns.adobe.com/xap/1.0/',
  lr: 'http://ns.adobe.com/lightroom/1.0/',
  digiKam: 'http://www.digikam.org/ns/1.0/',
  MicrosoftPhoto: 'http://ns.microsoft.com/photo/1.0/',
  mwgRs: 'http://www.metadataworkinggroup.com/schemas/regions/',
  stArea: 'http://ns.adobe.com/xmp/sType/Area#',
  stDim: 'http://ns.adobe.com/xap/1.0/sType/Dimensions#',
  pg2: 'https://pigallery2.org/ns/xmp-sidecar/1.0/',
};

const EMBEDDED_XMP_CACHE_MAX = 500;
const embeddedXmpCache = new Map();
const DIR_REALPATH_CACHE_MAX = 256;
const DIR_REALPATH_TTL_MS = 60 * 1000;
const dirRealpathCache = new Map();
const MAX_SIDECAR_BYTES = 10 * 1024 * 1024;
const sidecarWriteLocks = new Map();

async function withSidecarWriteLock(lockKey, fn) {
  const prev = sidecarWriteLocks.get(lockKey) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate, () => gate);
  sidecarWriteLocks.set(lockKey, tail);
  await prev.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    if (sidecarWriteLocks.get(lockKey) === tail) {
      sidecarWriteLocks.delete(lockKey);
    }
  }
}

async function getCachedDirRealpath(dirPath) {
  const now = Date.now();
  const cached = dirRealpathCache.get(dirPath);
  if (cached && now - cached.ts < DIR_REALPATH_TTL_MS) {
    return cached.real;
  }
  const real = await fs.realpath(dirPath).catch(() => dirPath);
  dirRealpathCache.set(dirPath, { real, ts: now });
  while (dirRealpathCache.size > DIR_REALPATH_CACHE_MAX) {
    const oldest = dirRealpathCache.keys().next().value;
    if (oldest === undefined) break;
    dirRealpathCache.delete(oldest);
  }
  return real;
}

function getCachedEmbeddedXmp(cacheKey) {
  if (!embeddedXmpCache.has(cacheKey)) return undefined;
  const value = embeddedXmpCache.get(cacheKey);
  embeddedXmpCache.delete(cacheKey);
  embeddedXmpCache.set(cacheKey, value);
  return value;
}

function setCachedEmbeddedXmp(cacheKey, value) {
  if (embeddedXmpCache.has(cacheKey)) {
    embeddedXmpCache.delete(cacheKey);
  }
  embeddedXmpCache.set(cacheKey, value);
  while (embeddedXmpCache.size > EMBEDDED_XMP_CACHE_MAX) {
    const oldest = embeddedXmpCache.keys().next().value;
    if (oldest === undefined) break;
    embeddedXmpCache.delete(oldest);
  }
}

function clearEmbeddedXmpCache() {
  embeddedXmpCache.clear();
  dirRealpathCache.clear();
}

/**
 * Official PiGallery2 v4.0 plain-JS ExtensionError pattern (no npm dependency needed).
 */
function createExtensionError(status, message) {
  return Object.assign(new Error(message), {
    status,
    isExtensionError: true,
  });
}

function normalizeRelativeMediaPath(rawPath) {
  const posix = String(rawPath || '').replace(/\\/g, '/');
  const segments = posix
    .split('/')
    .filter((s) => s.length > 0 && s !== '.');

  if (segments.some((s) => s === '..')) {
    throw createExtensionError(
      400,
      `Invalid media path (path traversal blocked): ${rawPath}`
    );
  }
  return segments.join('/');
}

function decodeMountPath(raw) {
  return String(raw || '').replace(/\\([0-7]{3})/g, (_, oct) =>
    String.fromCharCode(parseInt(oct, 8))
  );
}

/**
 * Reads /proc/self/mountinfo (Linux/Docker) to identify the exact mount point,
 * filesystem type, Docker VFS rw/ro flag, and underlying host/NAS superblock rw/ro flag.
 */
async function inspectMountForPath(targetPath) {
  try {
    const resolved = path.resolve(targetPath);
    const content = await fs.readFile('/proc/self/mountinfo', 'utf8');
    let best = null;

    for (const line of content.split('\n')) {
      if (!line) continue;
      const sepIdx = line.indexOf(' - ');
      if (sepIdx === -1) continue;

      const left = line.slice(0, sepIdx).split(' ');
      const right = line.slice(sepIdx + 3).split(' ');
      if (left.length < 6 || right.length < 3) continue;

      const mountPoint = decodeMountPath(left[4]);
      const mountOptions = left[5].split(',');
      const fsType = right[0];
      const superOptions = right[2].split(',');

      const matches =
        resolved === mountPoint ||
        mountPoint === '/' ||
        resolved.startsWith(mountPoint + '/');

      if (!matches) continue;
      if (!best || mountPoint.length > best.mountPoint.length) {
        best = {
          mountPoint,
          fsType,
          mountOptions: left[5],
          superOptions: right[2],
          vfsReadOnly: mountOptions.includes('ro'),
          superReadOnly: superOptions.includes('ro'),
        };
      }
    }
    return best;
  } catch {
    return null;
  }
}

/**
 * Checks on startup whether the target image mount (extension.paths.ImageFolder)
 * is writable inside Docker/NAS environments.
 */
async function diagnoseImageMount(extension) {
  const imageRoot = path.resolve(extension.paths.ImageFolder);

  try {
    const realWriteRoot = await fs.realpath(imageRoot);
    await fs.access(realWriteRoot, fsConstants.W_OK);
    extension.Logger.info(
      `XMP sidecar target mount ready (writable): ${realWriteRoot}`
    );
  } catch (err) {
    const code = err && err.code;
    const mount = await inspectMountForPath(imageRoot);
    const mountHint = mount
      ? ` [mount="${mount.mountPoint}", fs="${mount.fsType}", vfs=${
          mount.vfsReadOnly ? 'ro' : 'rw'
        }, host/super=${mount.superReadOnly ? 'ro' : 'rw'}]`
      : '';
    extension.Logger.warn(
      `WARNING: Sidecar target root "${imageRoot}" is not writable (${code || 'unknown'})${mountHint}. ` +
        `For Docker + NAS setups, mount /app/data/images as :rw (and recreate the container).`
    );
  }
}

/**
 * Resolves the exact filesystem path of the original photo inside ImageFolder,
 * always following symlinks to NAS/host mounts.
 */
async function resolveOriginalMediaLocation(
  imageFolder,
  relativeMediaPath
) {
  const cleanRel = normalizeRelativeMediaPath(relativeMediaPath);
  if (!cleanRel) {
    throw createExtensionError(400, 'Empty media path.');
  }

  const imageRoot = path.resolve(imageFolder);
  const logicalReadPath = path.resolve(imageRoot, cleanRel);

  if (
    logicalReadPath !== imageRoot &&
    !logicalReadPath.startsWith(imageRoot + path.sep)
  ) {
    throw createExtensionError(
      400,
      `Invalid media path outside ImageFolder: ${relativeMediaPath}`
    );
  }

  let readStat;
  let isReadSymlink = false;
  try {
    const lstat = await fs.lstat(logicalReadPath);
    if (lstat.isSymbolicLink()) {
      isReadSymlink = true;
      readStat = await fs.stat(logicalReadPath);
    } else {
      readStat = lstat;
    }
  } catch {
    throw createExtensionError(
      404,
      `Original media not found: "${cleanRel}".`
    );
  }

  if (!readStat.isFile()) {
    throw createExtensionError(
      400,
      `Path does not point to a media file: "${cleanRel}".`
    );
  }

  let resolvedReadPath = logicalReadPath;
  if (isReadSymlink) {
    resolvedReadPath = await fs
      .realpath(logicalReadPath)
      .catch(() => logicalReadPath);
  } else {
    const realDir = await getCachedDirRealpath(path.dirname(logicalReadPath));
    resolvedReadPath = path.join(realDir, path.basename(logicalReadPath));
  }

  return {
    relativePath: cleanRel,
    readImagePath: resolvedReadPath,
    writeImagePath: resolvedReadPath,
    readStat,
  };
}

function resolveSidecarPath(originalAbsPath, mode) {
  const parsed = path.parse(originalAbsPath);
  if (mode === SidecarNamingMode.ReplaceExtension) {
    return path.join(parsed.dir, `${parsed.name}.xmp`);
  }
  return path.join(parsed.dir, `${parsed.base}.xmp`);
}

function reconcileTags({ embeddedTags, sidecar, strategy, delimiter }) {
  if (!sidecar.rawXml) {
    return {
      activeTags: embeddedTags,
      suppressedEmbeddedTags: [],
      conflictStatus: 'no-conflict',
    };
  }

  if (!sidecar.hasKeywordSection && !sidecar.authoritativeKeywords) {
    return {
      activeTags: embeddedTags,
      suppressedEmbeddedTags: [],
      conflictStatus:
        embeddedTags.length > 0 ? 'develop-only-sidecar' : 'no-conflict',
    };
  }

  if (embeddedTags.length === 0) {
    return {
      activeTags: sidecar.mergedTags,
      suppressedEmbeddedTags: [],
      conflictStatus: 'no-conflict',
    };
  }

  const sidecarLower = new Set(sidecar.mergedTags.map((t) => t.toLowerCase()));
  const sidecarCoveredSegments = new Set();
  for (const t of sidecar.mergedTags) {
    for (const seg of t.split(delimiter)) {
      const lower = seg.trim().toLowerCase();
      if (lower) sidecarCoveredSegments.add(lower);
    }
  }

  if (strategy === XmpConflictStrategy.SidecarWins) {
    const suppressed = embeddedTags.filter(
      (t) =>
        !sidecarLower.has(t.toLowerCase()) &&
        (t.includes(delimiter) || !sidecarCoveredSegments.has(t.toLowerCase()))
    );
    return {
      activeTags: sidecar.mergedTags,
      suppressedEmbeddedTags: suppressed,
      conflictStatus:
        suppressed.length > 0 ? 'reconciled-with-suppressions' : 'no-conflict',
    };
  }

  const suppressedSet = new Set(
    strategy === XmpConflictStrategy.MergePreserveEmbedded
      ? sidecar.suppressedEmbeddedTags.map((t) => t.toLowerCase())
      : []
  );

  const activeSet = new Set(sidecar.mergedTags);
  let mergedAnyExclusiveEmbedded = false;

  for (const emb of embeddedTags) {
    const lower = emb.toLowerCase();
    if (suppressedSet.has(lower)) continue;

    const coveredByHierarchy =
      !emb.includes(delimiter) && sidecarCoveredSegments.has(lower);
    if (!sidecarLower.has(lower) && !coveredByHierarchy) {
      activeSet.add(emb);
      mergedAnyExclusiveEmbedded = true;
    }
  }

  let conflictStatus = 'no-conflict';
  if (
    strategy === XmpConflictStrategy.MergePreserveEmbedded &&
    sidecar.suppressedEmbeddedTags.length > 0
  ) {
    conflictStatus = 'reconciled-with-suppressions';
  } else if (mergedAnyExclusiveEmbedded) {
    conflictStatus = 'merged-embedded-and-sidecar';
  }

  const combinedHier = [];
  const combinedFlat = [];
  for (const tag of activeSet) {
    if (tag.includes(delimiter)) combinedHier.push(tag);
    else combinedFlat.push(tag);
  }
  return {
    activeTags: dedupeHierarchicalAndFlat(combinedHier, combinedFlat, delimiter),
    suppressedEmbeddedTags:
      strategy === XmpConflictStrategy.MergePreserveEmbedded
        ? sidecar.suppressedEmbeddedTags
        : [],
    conflictStatus,
  };
}

function hasOppositeAspect(dimA, dimB) {
  if (
    !dimA ||
    !dimB ||
    !Number.isFinite(dimA.w) ||
    !Number.isFinite(dimA.h) ||
    !Number.isFinite(dimB.w) ||
    !Number.isFinite(dimB.h) ||
    dimA.w === dimA.h ||
    dimB.w === dimB.h
  ) {
    return false;
  }
  return (dimA.w > dimA.h) !== (dimB.w > dimB.h);
}

function resolveEmbeddedFaceOrientation(embedded, imageOrientation, displayDims) {
  if (!imageOrientation || imageOrientation <= 1) return 1;
  if (
    imageOrientation > 4 &&
    embedded &&
    embedded.appliedToDimensions &&
    displayDims &&
    displayDims.w !== displayDims.h &&
    !hasOppositeAspect(embedded.appliedToDimensions, displayDims)
  ) {
    // Embedded AppliedToDimensions already matches rotated display aspect
    return 1;
  }
  return imageOrientation;
}

function resolveSidecarFaceOrientation(sidecar, imageOrientation, displayDims) {
  if (sidecar && sidecar.tiffOrientation && sidecar.tiffOrientation > 1) {
    return sidecar.tiffOrientation;
  }
  if (
    imageOrientation > 4 &&
    sidecar &&
    sidecar.appliedToDimensions &&
    displayDims &&
    hasOppositeAspect(sidecar.appliedToDimensions, displayDims)
  ) {
    return imageOrientation;
  }
  return 1;
}

function decodeSidecarBuffer(buf) {
  if (!buf || buf.length === 0) return '';
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString('utf16le');
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const byteLen = (buf.length - 2) & ~1;
    const swapped = Buffer.allocUnsafe(byteLen);
    for (let i = 0; i < byteLen; i += 2) {
      swapped[i] = buf[i + 3];
      swapped[i + 1] = buf[i + 2];
    }
    return swapped.toString('utf16le');
  }
  if (
    buf.length >= 3 &&
    buf[0] === 0xef &&
    buf[1] === 0xbb &&
    buf[2] === 0xbf
  ) {
    return buf.subarray(3).toString('utf8');
  }
  // Heuristic for BOM-less UTF-16LE sidecars
  if (buf.length >= 8 && buf[0] === 0x3c && buf[1] === 0x00) {
    return buf.toString('utf16le');
  }
  return buf.toString('utf8');
}

async function readSidecarFileSafe(filePath) {
  try {
    const st = await fs.stat(filePath);
    if (!st.isFile() || st.size > MAX_SIDECAR_BYTES) {
      return null;
    }
    const buf = await fs.readFile(filePath);
    return decodeSidecarBuffer(buf);
  } catch {
    return null;
  }
}

async function findCaseInsensitiveSidecar(targetImagePath, config) {
  try {
    const parsed = path.parse(targetImagePath);
    const entries = await fs.readdir(parsed.dir);
    const appendLower = `${parsed.base}.xmp`.toLowerCase();
    const replaceLower = `${parsed.name}.xmp`.toLowerCase();
    const preferredOrder =
      config.sidecarNaming === SidecarNamingMode.ReplaceExtension
        ? [replaceLower, appendLower]
        : [appendLower, replaceLower];
    const byLower = new Map();
    for (const entry of entries) {
      const lower = entry.toLowerCase();
      if (lower === appendLower || lower === replaceLower) {
        if (!byLower.has(lower)) byLower.set(lower, entry);
      }
    }
    for (const target of preferredOrder) {
      const match = byLower.get(target);
      if (match) {
        const fullPath = path.join(parsed.dir, match);
        const content = await readSidecarFileSafe(fullPath);
        if (content !== null) {
          return { path: fullPath, content };
        }
      }
    }
  } catch {
    // Directory unreadable or missing
  }
  return null;
}

async function readPhotoXmp(
  imageFolder,
  relativeMediaPath,
  config,
  extraEmbeddedKeywords = [],
  extraEmbeddedRating = undefined,
  displayDims = null
) {
  const location = await resolveOriginalMediaLocation(
    imageFolder,
    relativeMediaPath,
    config
  );
  const targetImagePath = location.writeImagePath;
  const preferredSidecarPath = resolveSidecarPath(
    targetImagePath,
    config.sidecarNaming
  );
  const altMode =
    config.sidecarNaming === SidecarNamingMode.Append
      ? SidecarNamingMode.ReplaceExtension
      : SidecarNamingMode.Append;
  const altSidecarPath = resolveSidecarPath(targetImagePath, altMode);
  const delim = '|';

  const candidateSidecars = Array.from(
    new Set([
      preferredSidecarPath,
      altSidecarPath,
      preferredSidecarPath.replace(/\.xmp$/i, '.XMP'),
      altSidecarPath.replace(/\.xmp$/i, '.XMP'),
    ])
  );

  const embedCacheKey = `${location.readImagePath}|${location.readStat.size}|${location.readStat.mtimeMs}`;
  const cachedEmbedded = getCachedEmbeddedXmp(embedCacheKey);

  const [preferredRaw, embeddedMeta] = await Promise.all([
    readSidecarFileSafe(preferredSidecarPath),
    cachedEmbedded !== undefined
      ? Promise.resolve(cachedEmbedded)
      : extractEmbeddedXmpAndOrientationFromFile(location.readImagePath).then(
          (meta) => {
            setCachedEmbeddedXmp(embedCacheKey, meta);
            return meta;
          }
        ),
  ]);

  const embeddedRaw =
    embeddedMeta && typeof embeddedMeta === 'object'
      ? embeddedMeta.rawXml
      : embeddedMeta;
  const imageOrientation =
    embeddedMeta && typeof embeddedMeta === 'object' && embeddedMeta.orientation
      ? embeddedMeta.orientation
      : 1;

  let effectiveSidecarPath = preferredSidecarPath;
  let sidecarRaw = preferredRaw;
  if (sidecarRaw === null) {
    const fallbackCandidates = candidateSidecars.slice(1);
    if (fallbackCandidates.length > 0) {
      const fallbackResults = await Promise.all(
        fallbackCandidates.map((candidate) => readSidecarFileSafe(candidate))
      );
      for (let i = 0; i < fallbackCandidates.length; i++) {
        if (fallbackResults[i] !== null) {
          sidecarRaw = fallbackResults[i];
          effectiveSidecarPath = fallbackCandidates[i];
          break;
        }
      }
    }
  }

  // Fallback for case-sensitive Linux filesystems when an older sidecar has
  // different extension casing (e.g. IMG_1234.jpg.xmp for IMG_1234.JPG)
  if (sidecarRaw === null) {
    const ciFound = await findCaseInsensitiveSidecar(targetImagePath, config);
    if (ciFound) {
      sidecarRaw = ciFound.content;
      effectiveSidecarPath = ciFound.path;
    }
  }

  const embedded = parseXmpXml(embeddedRaw, delim);
  const sidecar = parseXmpXml(sidecarRaw, delim);

  const normalizedExtra = extraEmbeddedKeywords
    .map((k) => normalizeHierarchicalTag(k, delim))
    .filter(Boolean);
  const embeddedTags = dedupeHierarchicalAndFlat(
    embedded.hierarchicalTags,
    [...embedded.flatTags, ...normalizedExtra],
    delim
  );

  let origin = 'none';
  if ((embedded.rawXml || normalizedExtra.length > 0) && sidecar.rawXml) {
    origin = 'merged';
  } else if (sidecar.rawXml) {
    origin = 'sidecar';
  } else if (embedded.rawXml || normalizedExtra.length > 0) {
    origin = 'embedded';
  }

  const reconciled = reconcileTags({
    embeddedTags,
    sidecar,
    strategy: config.conflictStrategy,
    delimiter: delim,
  });

  const embeddedRating =
    embedded.rating !== undefined
      ? embedded.rating
      : normalizeStarRating(extraEmbeddedRating);
  const activeRating =
    sidecar.rating !== undefined ? sidecar.rating : embeddedRating;

  const embeddedOri = resolveEmbeddedFaceOrientation(
    embedded,
    imageOrientation,
    displayDims
  );
  const embeddedDisplayFaces = dedupeFaceRegions(
    (embedded.faceRegions || []).map((r) =>
      orientFaceRegionToDisplay(r, embeddedOri)
    )
  );

  const sidecarOri = resolveSidecarFaceOrientation(
    sidecar,
    imageOrientation,
    displayDims
  );
  const sidecarDisplayFaces = dedupeFaceRegions(
    (sidecar.faceRegions || []).map((r) =>
      orientFaceRegionToDisplay(r, sidecarOri)
    )
  );

  const activeFaceRegions = sidecar.hasFaceRegionSection
    ? sidecarDisplayFaces
    : embeddedDisplayFaces;

  return {
    relativePath: location.relativePath,
    originalPath: targetImagePath,
    sidecarPath: effectiveSidecarPath,
    origin,
    conflictStatus: reconciled.conflictStatus,
    embedded,
    sidecar,
    imageOrientation,
    embeddedFaceOrientation: embeddedOri,
    sidecarFaceOrientation: sidecarOri,
    embeddedTags,
    suppressedEmbeddedTags: reconciled.suppressedEmbeddedTags,
    activeTags: reconciled.activeTags,
    activeRating,
    embeddedRating,
    activeFaceRegions,
    embeddedFaceRegions: embeddedDisplayFaces,
    appliedToDimensions:
      sidecar.appliedToDimensions || embedded.appliedToDimensions || null,
    activeXml: sidecar.rawXml || embedded.rawXml,
  };
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function computeSuppressedEmbeddedTags(embeddedTags, desiredTags, delim) {
  if (embeddedTags.length === 0) return [];
  const desiredLower = new Set(desiredTags.map((t) => t.toLowerCase()));
  const desiredCoveredSegments = new Set();
  for (const t of desiredTags) {
    for (const seg of t.split(delim)) {
      const lower = seg.trim().toLowerCase();
      if (lower) desiredCoveredSegments.add(lower);
    }
  }

  return embeddedTags
    .filter((emb) => {
      const lower = emb.toLowerCase();
      const exact = desiredLower.has(lower);
      const upgradedFlat =
        !emb.includes(delim) && desiredCoveredSegments.has(lower);
      return !exact && !upgradedFlat;
    })
    .sort((a, b) => a.localeCompare(b));
}

function buildKeywordBlocks(normalizedTags, suppressedEmbeddedTags) {
  const delim = '|';
  const flatKeywords = Array.from(
    new Set(normalizedTags.map((t) => getTagLeaf(t, delim)))
  ).sort((a, b) => a.localeCompare(b));

  const blocks = [];

  if (flatKeywords.length > 0) {
    const items = flatKeywords
      .map((k) => `          <rdf:li>${escapeXml(k)}</rdf:li>`)
      .join('\n');
    blocks.push(`      <dc:subject>
        <rdf:Bag>
${items}
        </rdf:Bag>
      </dc:subject>`);
  } else {
    blocks.push(`      <dc:subject>
        <rdf:Bag/>
      </dc:subject>`);
  }

  if (normalizedTags.length > 0) {
    const lrItems = normalizedTags
      .map((t) => `          <rdf:li>${escapeXml(t)}</rdf:li>`)
      .join('\n');
    blocks.push(`      <lr:hierarchicalSubject>
        <rdf:Bag>
${lrItems}
        </rdf:Bag>
      </lr:hierarchicalSubject>`);

    const dkItems = normalizedTags
      .map(
        (t) =>
          `          <rdf:li>${escapeXml(t.split(delim).join('/'))}</rdf:li>`
      )
      .join('\n');
    blocks.push(`      <digiKam:TagsList>
        <rdf:Seq>
${dkItems}
        </rdf:Seq>
      </digiKam:TagsList>`);

    const msItems = normalizedTags
      .map(
        (t) =>
          `          <rdf:li>${escapeXml(t.split(delim).join('/'))}</rdf:li>`
      )
      .join('\n');
    blocks.push(`      <MicrosoftPhoto:LastKeywordXMP>
        <rdf:Bag>
${msItems}
        </rdf:Bag>
      </MicrosoftPhoto:LastKeywordXMP>`);
  }

  if (suppressedEmbeddedTags.length > 0) {
    const supItems = suppressedEmbeddedTags
      .map((t) => `          <rdf:li>${escapeXml(t)}</rdf:li>`)
      .join('\n');
    blocks.push(`      <pg2:SuppressedEmbeddedTags>
        <rdf:Bag>
${supItems}
        </rdf:Bag>
      </pg2:SuppressedEmbeddedTags>`);
  }

  return blocks;
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function ensureNamespace(openTag, prefix, uri) {
  const escaped = escapeRegExp(prefix);
  if (new RegExp(`(?:^|\\s)xmlns:${escaped}\\s*=`, 'i').test(openTag)) {
    return openTag;
  }
  return openTag.replace(/>$/, () => `\n      xmlns:${prefix}="${uri}">`);
}

function upsertAttr(openTag, attr, value) {
  const escapedAttr = escapeRegExp(attr);
  const re = new RegExp(
    `(^|\\s)${escapedAttr}\\s*=\\s*(?:"[^"]*"|'[^']*')`,
    'i'
  );
  const next = `${attr}="${escapeXml(value)}"`;
  if (re.test(openTag)) return openTag.replace(re, (_, ws) => `${ws}${next}`);
  return openTag.replace(/>$/, () => `\n      ${next}>`);
}

function removeAttr(openTag, attr) {
  const escapedAttr = escapeRegExp(attr);
  return openTag.replace(
    new RegExp(`\\s+${escapedAttr}\\s*=\\s*(?:"[^"]*"|'[^']*')`, 'gi'),
    ''
  );
}

/**
 * Finds the end index (inclusive of `>`) of an XML tag starting at `startIdx`,
 * safely skipping quoted attribute values (both `"..."` and `'...'`) that may
 * contain `>` or `/` characters.
 */
function findTagClose(xml, startIdx) {
  let quote = null;
  for (let i = startIdx + 1; i < xml.length; i++) {
    const ch = xml[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

/**
 * Depth-aware, quote-aware XML scanner that locates all top-level
 * `<rdf:Description>` elements (never truncating on nested `<rdf:Description>`
 * structs inside `<mwg-rs:Regions>`, `<xmpMM:History>`, `<MP:RegionInfo>`, etc.).
 */
function findTopLevelRdfDescriptions(xml) {
  const rdfPrefixes = collectPrefixesForUri(xml, NS.rdf, ['rdf']);
  const targetNames = new Set(
    rdfPrefixes.map((p) => `${p}:description`.toLowerCase())
  );
  targetNames.add('description');

  const results = [];
  let depth = 0;
  let current = null;
  let i = 0;

  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    if (lt === -1) break;

    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      i = end === -1 ? xml.length : end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      i = end === -1 ? xml.length : end + 3;
      continue;
    }
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      i = end === -1 ? xml.length : end + 2;
      continue;
    }
    if (xml.startsWith('<!', lt)) {
      const end = findTagClose(xml, lt);
      i = end === -1 ? xml.length : end + 1;
      continue;
    }

    const gt = findTagClose(xml, lt);
    if (gt === -1) break;

    const rawTag = xml.slice(lt, gt + 1);
    const isClose = rawTag.startsWith('</');
    const nameMatch = rawTag.match(/^<\/?\s*([a-zA-Z_][\w:.-]*)/);
    if (nameMatch && targetNames.has(nameMatch[1].toLowerCase())) {
      const isSelfClosing = !isClose && /\/\s*>$/.test(rawTag);
      if (isSelfClosing) {
        if (depth === 0) {
          results.push({
            start: lt,
            end: gt + 1,
            openTagRaw: rawTag.replace(/\/\s*>$/, ''),
            innerBody: '',
            closeTag: `</${nameMatch[1]}>`,
            selfClosing: true,
          });
        }
      } else if (!isClose) {
        if (depth === 0) {
          current = {
            start: lt,
            openEnd: gt + 1,
            openTagRaw: rawTag.slice(0, -1),
            tagName: nameMatch[1],
          };
        }
        depth += 1;
      } else if (depth > 0) {
        depth -= 1;
        if (depth === 0 && current) {
          results.push({
            start: current.start,
            end: gt + 1,
            openTagRaw: current.openTagRaw,
            innerBody: xml.slice(current.openEnd, lt),
            closeTag: rawTag,
            selfClosing: false,
          });
          current = null;
        }
      }
    }

    i = gt + 1;
  }

  return results;
}

/**
 * Depth-aware, quote-aware element stripper for XML bodies. Removes all
 * occurrences of the specified element names (self-closing or paired),
 * including any nested elements inside them.
 */
function stripElements(body, elementNames) {
  if (!body || !Array.isArray(elementNames) || elementNames.length === 0) {
    return body;
  }
  const targetNames = new Set(elementNames.map((n) => String(n).toLowerCase()));
  let out = '';
  let cursor = 0;
  let i = 0;
  let skipDepth = 0;
  let skipTagName = null;

  while (i < body.length) {
    const lt = body.indexOf('<', i);
    if (lt === -1) break;

    if (body.startsWith('<!--', lt)) {
      const end = body.indexOf('-->', lt + 4);
      i = end === -1 ? body.length : end + 3;
      continue;
    }
    if (body.startsWith('<![CDATA[', lt)) {
      const end = body.indexOf(']]>', lt + 9);
      i = end === -1 ? body.length : end + 3;
      continue;
    }
    if (body.startsWith('<?', lt)) {
      const end = body.indexOf('?>', lt + 2);
      i = end === -1 ? body.length : end + 2;
      continue;
    }

    const gt = findTagClose(body, lt);
    if (gt === -1) break;

    const rawTag = body.slice(lt, gt + 1);
    const isClose = rawTag.startsWith('</');
    const nameMatch = rawTag.match(/^<\/?\s*([a-zA-Z_][\w:.-]*)/);
    const tagLower = nameMatch ? nameMatch[1].toLowerCase() : '';

    if (skipDepth === 0) {
      if (tagLower && targetNames.has(tagLower) && !isClose) {
        // Trim preceding indentation on the same line for clean XML output
        let cutStart = lt;
        while (
          cutStart > cursor &&
          (body[cutStart - 1] === ' ' || body[cutStart - 1] === '\t')
        ) {
          cutStart -= 1;
        }
        if (cutStart > cursor && body[cutStart - 1] === '\n') {
          cutStart -= 1;
          if (cutStart > cursor && body[cutStart - 1] === '\r') {
            cutStart -= 1;
          }
        }
        out += body.slice(cursor, cutStart);

        const isSelfClosing = /\/\s*>$/.test(rawTag);
        if (isSelfClosing) {
          cursor = gt + 1;
        } else {
          skipDepth = 1;
          skipTagName = tagLower;
        }
      }
    } else if (tagLower === skipTagName) {
      const isSelfClosing = !isClose && /\/\s*>$/.test(rawTag);
      if (!isSelfClosing) {
        if (isClose) {
          skipDepth -= 1;
          if (skipDepth === 0) {
            skipTagName = null;
            cursor = gt + 1;
          }
        } else {
          skipDepth += 1;
        }
      }
    }

    i = gt + 1;
  }

  if (skipDepth === 0) {
    out += body.slice(cursor);
  }
  return out;
}

function buildFaceRegionsBlock(
  faceRegions,
  nonFaceRegionItems,
  dimensions,
  preserveEmptyBlock = false
) {
  const normFaces = dedupeFaceRegions(faceRegions);
  const preservedNonFaces = Array.isArray(nonFaceRegionItems)
    ? nonFaceRegionItems
    : [];

  if (normFaces.length === 0 && preservedNonFaces.length === 0) {
    if (!preserveEmptyBlock) return null;
    const emptyParts = [];
    if (
      dimensions &&
      Number.isFinite(dimensions.w) &&
      dimensions.w > 0 &&
      Number.isFinite(dimensions.h) &&
      dimensions.h > 0
    ) {
      emptyParts.push(
        `        <mwg-rs:AppliedToDimensions stDim:w="${Math.round(
          dimensions.w
        )}" stDim:h="${Math.round(dimensions.h)}" stDim:unit="${escapeXml(
          dimensions.unit || 'pixel'
        )}"/>`
      );
    }
    emptyParts.push(`        <mwg-rs:RegionList>
          <rdf:Bag/>
        </mwg-rs:RegionList>`);
    return `      <mwg-rs:Regions rdf:parseType="Resource">
${emptyParts.join('\n')}
      </mwg-rs:Regions>`;
  }

  const parts = [];
  if (
    dimensions &&
    Number.isFinite(dimensions.w) &&
    dimensions.w > 0 &&
    Number.isFinite(dimensions.h) &&
    dimensions.h > 0
  ) {
    parts.push(
      `        <mwg-rs:AppliedToDimensions stDim:w="${Math.round(
        dimensions.w
      )}" stDim:h="${Math.round(dimensions.h)}" stDim:unit="${escapeXml(
        dimensions.unit || 'pixel'
      )}"/>`
    );
  }

  const items = [];
  for (const nonFace of preservedNonFaces) {
    const trimmed = String(nonFace || '').trim();
    if (
      /^<rdf:li\b[^>]*>[\s\S]*<\/rdf:li>$/i.test(trimmed) &&
      !/<\/(?:rdf:Bag|rdf:RDF|rdf:Description|x:xmpmeta|mwg-rs:RegionList|mwg-rs:Regions)\b|<\?xpacket/i.test(
        trimmed
      )
    ) {
      items.push(`            ${trimmed}`);
    }
  }
  for (const face of normFaces) {
    items.push(`            <rdf:li rdf:parseType="Resource">
              <mwg-rs:Name>${escapeXml(face.name)}</mwg-rs:Name>
              <mwg-rs:Type>Face</mwg-rs:Type>
              <mwg-rs:Area stArea:x="${face.x.toFixed(6)}" stArea:y="${face.y.toFixed(6)}" stArea:w="${face.w.toFixed(6)}" stArea:h="${face.h.toFixed(6)}" stArea:unit="normalized"/>
            </rdf:li>`);
  }

  parts.push(`        <mwg-rs:RegionList>
          <rdf:Bag>
${items.join('\n')}
          </rdf:Bag>
        </mwg-rs:RegionList>`);

  return `      <mwg-rs:Regions rdf:parseType="Resource">
${parts.join('\n')}
      </mwg-rs:Regions>`;
}

function patchExistingSidecarXml(
  existingXml,
  keywordBlocks,
  nowIso,
  hasSuppressed,
  rating,
  embeddedRating,
  writeMicrosoftPhoto,
  faceBlock,
  updateFaces
) {
  const descriptions = findTopLevelRdfDescriptions(existingXml);
  if (descriptions.length === 0) return null;

  // Dynamically discover all namespace prefixes used in older sidecars so
  // legacy schemas (digiKam, ACDSee, MediaPro, xap:Rating, MP:RegionInfo, etc.)
  // are cleanly replaced instead of resurrecting stale tags/ratings/faces.
  const dcPrefixes = collectPrefixesForUri(existingXml, XMP_NS_URIS.dc, ['dc']);
  const lrPrefixes = collectPrefixesForUri(existingXml, XMP_NS_URIS.lr, ['lr']);
  const dkPrefixes = collectPrefixesForUri(existingXml, XMP_NS_URIS.digiKam, [
    'digiKam',
    'digikam',
  ]);
  const msPrefixes = collectPrefixesForUri(
    existingXml,
    XMP_NS_URIS.MicrosoftPhoto,
    ['MicrosoftPhoto']
  );
  const mpCatPrefixes = collectPrefixesForUri(
    existingXml,
    XMP_NS_URIS.mediapro,
    ['mediapro']
  );
  const emPrefixes = collectPrefixesForUri(
    existingXml,
    XMP_NS_URIS.expressionmedia,
    ['expressionmedia']
  );
  const acdseePrefixes = collectPrefixesForUri(
    existingXml,
    XMP_NS_URIS.acdsee,
    ['acdsee']
  );
  const pg2Prefixes = collectPrefixesForUri(existingXml, XMP_NS_URIS.pg2, [
    'pg2',
  ]);
  const xmpPrefixes = collectPrefixesForUri(existingXml, XMP_NS_URIS.xmp, [
    'xmp',
    'xap',
  ]);
  const mwgPrefixes = collectPrefixesForUri(existingXml, XMP_NS_URIS.mwgRs, [
    'mwg-rs',
  ]);
  const msPhoto12Prefixes = collectPrefixesForUri(existingXml, XMP_NS_URIS.mp, [
    'MP',
  ]);

  const replaceElements = Array.from(
    new Set([
      ...dcPrefixes.map((p) => `${p}:subject`),
      ...lrPrefixes.map((p) => `${p}:hierarchicalSubject`),
      ...dkPrefixes.map((p) => `${p}:TagsList`),
      ...msPrefixes.map((p) => `${p}:LastKeywordXMP`),
      ...msPrefixes.map((p) => `${p}:LastKeywordIPTC`),
      ...mpCatPrefixes.map((p) => `${p}:CatalogSets`),
      ...emPrefixes.map((p) => `${p}:CatalogSets`),
      ...acdseePrefixes.map((p) => `${p}:categories`),
      ...pg2Prefixes.map((p) => `${p}:SuppressedEmbeddedTags`),
    ])
  );
  const replaceKeywordAttrs = Array.from(
    new Set([
      ...acdseePrefixes.map((p) => `${p}:categories`),
      ...pg2Prefixes.map((p) => `${p}:AuthoritativeKeywords`),
    ])
  );
  const ratingElements = Array.from(
    new Set([
      ...xmpPrefixes.map((p) => `${p}:Rating`),
      ...msPrefixes.map((p) => `${p}:Rating`),
    ])
  );
  const legacyXmpRatingAttrs = xmpPrefixes
    .filter((p) => p.toLowerCase() !== 'xmp')
    .map((p) => `${p}:Rating`);
  const legacyMsRatingAttrs = msPrefixes
    .filter((p) => p.toLowerCase() !== 'microsoftphoto')
    .map((p) => `${p}:Rating`);
  const faceElements = Array.from(
    new Set([
      ...mwgPrefixes.map((p) => `${p}:Regions`),
      ...msPhoto12Prefixes.map((p) => `${p}:RegionInfo`),
    ])
  );

  // Patch primary top-level <rdf:Description> and clean replaced metadata from
  // any secondary top-level <rdf:Description> blocks.
  let out = '';
  let lastIdx = 0;

  descriptions.forEach((desc, idx) => {
    out += existingXml.slice(lastIdx, desc.start);
    lastIdx = desc.end;

    if (idx === 0) {
      let openTag = `${desc.openTagRaw}>`;
      let innerBody = desc.innerBody || '';

      openTag = ensureNamespace(openTag, 'dc', NS.dc);
      openTag = ensureNamespace(openTag, 'xmp', NS.xmp);
      openTag = ensureNamespace(openTag, 'lr', NS.lr);
      openTag = ensureNamespace(openTag, 'digiKam', NS.digiKam);
      openTag = ensureNamespace(openTag, 'MicrosoftPhoto', NS.MicrosoftPhoto);

      if (updateFaces && faceBlock) {
        openTag = ensureNamespace(openTag, 'mwg-rs', NS.mwgRs);
        openTag = ensureNamespace(openTag, 'stArea', NS.stArea);
        openTag = ensureNamespace(openTag, 'stDim', NS.stDim);
      }

      for (const kwAttr of replaceKeywordAttrs) {
        openTag = removeAttr(openTag, kwAttr);
      }
      if (hasSuppressed) {
        openTag = ensureNamespace(openTag, 'pg2', NS.pg2);
        openTag = upsertAttr(openTag, 'pg2:AuthoritativeKeywords', 'true');
      }

      if (rating !== undefined) {
        const normRating = normalizeStarRating(rating) ?? 0;
        innerBody = stripElements(innerBody, ratingElements);
        for (const attr of [...legacyXmpRatingAttrs, ...legacyMsRatingAttrs]) {
          openTag = removeAttr(openTag, attr);
        }

        if (normRating > 0) {
          openTag = upsertAttr(openTag, 'xmp:Rating', String(normRating));
          if (writeMicrosoftPhoto) {
            openTag = upsertAttr(
              openTag,
              'MicrosoftPhoto:Rating',
              String(starsToMicrosoftRating(normRating))
            );
          }
        } else if (embeddedRating && embeddedRating > 0) {
          openTag = upsertAttr(openTag, 'xmp:Rating', '0');
          if (writeMicrosoftPhoto) {
            openTag = upsertAttr(openTag, 'MicrosoftPhoto:Rating', '0');
          }
        } else {
          openTag = removeAttr(openTag, 'xmp:Rating');
          openTag = removeAttr(openTag, 'MicrosoftPhoto:Rating');
        }
      }

      openTag = upsertAttr(openTag, 'xmp:MetadataDate', nowIso);
      innerBody = stripElements(innerBody, replaceElements);
      if (updateFaces) {
        innerBody = stripElements(innerBody, faceElements);
      }

      const blocksToInsert = [...keywordBlocks];
      if (updateFaces && faceBlock) {
        blocksToInsert.push(faceBlock);
      }

      const trimmed = innerBody.trimEnd();
      const nextInner = `${trimmed ? `${trimmed}\n` : '\n'}${blocksToInsert.join('\n')}\n    `;
      out += `${openTag}${nextInner}${desc.closeTag}`;
    } else {
      let cleanedOpen = desc.openTagRaw;
      for (const kwAttr of replaceKeywordAttrs) {
        cleanedOpen = removeAttr(cleanedOpen, kwAttr);
      }
      if (rating !== undefined) {
        for (const rAttr of ratingElements) {
          cleanedOpen = removeAttr(cleanedOpen, rAttr);
        }
      }
      if (desc.selfClosing) {
        out += `${cleanedOpen}/>`;
      } else {
        let cleanedBody = stripElements(desc.innerBody || '', replaceElements);
        if (rating !== undefined) {
          cleanedBody = stripElements(cleanedBody, ratingElements);
        }
        if (updateFaces) {
          cleanedBody = stripElements(cleanedBody, faceElements);
        }
        out += `${cleanedOpen}>${cleanedBody}${desc.closeTag}`;
      }
    }
  });

  out += existingXml.slice(lastIdx);

  let patched = out;
  if (!patched.includes('<?xpacket')) {
    const clean = patched.replace(/^<\?xml[^>]*\?>\s*/i, '');
    patched = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n${clean.trim()}\n<?xpacket end="w"?>\n`;
  } else if (!patched.endsWith('\n')) {
    patched += '\n';
  }
  return patched;
}

function buildXmpSidecarXml(
  tags,
  current,
  config,
  rating,
  faceRegions = undefined,
  imageDimensions = null
) {
  const delim = '|';
  const normalized = Array.from(
    new Set(tags.map((t) => normalizeHierarchicalTag(t, delim)).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b));

  const strategy =
    (config && config.conflictStrategy) ||
    XmpConflictStrategy.MergePreserveEmbedded;
  const suppressedEmbeddedTags =
    strategy === XmpConflictStrategy.MergePreserveEmbedded
      ? computeSuppressedEmbeddedTags(current.embeddedTags, normalized, delim)
      : [];
  const markAuthoritative =
    suppressedEmbeddedTags.length > 0 ||
    (strategy === XmpConflictStrategy.SidecarWins &&
      normalized.length === 0 &&
      current.embeddedTags.length > 0);

  const keywordBlocks = buildKeywordBlocks(normalized, suppressedEmbeddedTags);
  const nowIso = new Date().toISOString();

  const updateFaces = faceRegions !== undefined;
  const nonFaceItems =
    (current.sidecar &&
    current.sidecar.nonFaceRegionItems &&
    current.sidecar.nonFaceRegionItems.length > 0
      ? current.sidecar.nonFaceRegionItems
      : current.embedded && current.embedded.nonFaceRegionItems) || [];

  const swapDims = (d) =>
    d && d.w > 0 && d.h > 0
      ? { w: d.h, h: d.w, unit: d.unit || 'pixel' }
      : d;
  const sidecarDisplayDims =
    current.sidecar && current.sidecar.appliedToDimensions
      ? (current.sidecarFaceOrientation || 1) > 4
        ? swapDims(current.sidecar.appliedToDimensions)
        : current.sidecar.appliedToDimensions
      : null;
  const embeddedDisplayDims =
    current.embedded && current.embedded.appliedToDimensions
      ? (current.embeddedFaceOrientation || 1) > 4
        ? swapDims(current.embedded.appliedToDimensions)
        : current.embedded.appliedToDimensions
      : null;
  const displayDimsForWrite =
    imageDimensions || sidecarDisplayDims || embeddedDisplayDims || null;

  // Only convert display coords back to raw coords when patching an existing sidecar
  // whose tiff:Orientation > 1 (or raw AppliedToDimensions), so PiGallery2 MetadataLoader matches.
  const sidecarTiffOri =
    current.sidecar &&
    current.sidecar.tiffOrientation &&
    current.sidecar.tiffOrientation > 1
      ? current.sidecar.tiffOrientation
      : 1;
  let effectiveDims = displayDimsForWrite;
  if (
    sidecarTiffOri > 4 &&
    displayDimsForWrite &&
    current.sidecar &&
    current.sidecar.appliedToDimensions &&
    hasOppositeAspect(current.sidecar.appliedToDimensions, displayDimsForWrite)
  ) {
    effectiveDims = current.sidecar.appliedToDimensions;
  } else if (sidecarTiffOri > 4 && displayDimsForWrite) {
    effectiveDims = swapDims(displayDimsForWrite);
  }

  const regionsToWrite = updateFaces
    ? dedupeFaceRegions(faceRegions).map((r) =>
        orientFaceRegionFromDisplayToRaw(r, sidecarTiffOri)
      )
    : undefined;

  const hasEmbeddedFaces =
    Array.isArray(current.embeddedFaceRegions) &&
    current.embeddedFaceRegions.length > 0;
  const faceBlock = updateFaces
    ? buildFaceRegionsBlock(
        regionsToWrite,
        nonFaceItems,
        effectiveDims,
        hasEmbeddedFaces
      )
    : null;

  if (current.sidecar.rawXml) {
    const patched = patchExistingSidecarXml(
      current.sidecar.rawXml,
      keywordBlocks,
      nowIso,
      markAuthoritative,
      rating,
      current.embeddedRating,
      true,
      faceBlock,
      updateFaces
    );
    if (patched) return patched;
  }

  const base = current.embedded;
  const finalRating =
    rating !== undefined ? normalizeStarRating(rating) : current.embeddedRating;
  const blocks = [];

  if (base.title) {
    blocks.push(`      <dc:title>
        <rdf:Alt>
          <rdf:li xml:lang="x-default">${escapeXml(base.title)}</rdf:li>
        </rdf:Alt>
      </dc:title>`);
  }

  if (base.description) {
    blocks.push(`      <dc:description>
        <rdf:Alt>
          <rdf:li xml:lang="x-default">${escapeXml(base.description)}</rdf:li>
        </rdf:Alt>
      </dc:description>`);
  }

  blocks.push(...keywordBlocks);

  const preservedDisplayFaces =
    Array.isArray(current.embeddedFaceRegions) &&
    current.embeddedFaceRegions.length > 0
      ? current.embeddedFaceRegions
      : [];
  const effectiveFaceBlock = updateFaces
    ? faceBlock
    : preservedDisplayFaces.length > 0
    ? buildFaceRegionsBlock(
        preservedDisplayFaces,
        nonFaceItems,
        displayDimsForWrite,
        false
      )
    : null;
  if (effectiveFaceBlock) {
    blocks.push(effectiveFaceBlock);
  }

  const extraAttrs = [];
  const preserveEmbeddedRejected =
    rating === undefined && Boolean(current.embedded && current.embedded.rejected);
  if (preserveEmbeddedRejected) {
    extraAttrs.push(`      xmp:Rating="-1"`);
  } else if (
    finalRating !== undefined &&
    (finalRating > 0 || (finalRating === 0 && (current.embeddedRating || 0) > 0))
  ) {
    extraAttrs.push(`      xmp:Rating="${finalRating}"`);
    extraAttrs.push(
      `      MicrosoftPhoto:Rating="${starsToMicrosoftRating(finalRating)}"`
    );
  }
  if (base.label) {
    extraAttrs.push(`      xmp:Label="${escapeXml(base.label)}"`);
  }
  if (markAuthoritative) {
    extraAttrs.push(`      xmlns:pg2="${NS.pg2}"`);
    extraAttrs.push(`      pg2:AuthoritativeKeywords="true"`);
  }
  if (effectiveFaceBlock) {
    extraAttrs.push(`      xmlns:mwg-rs="${NS.mwgRs}"`);
    extraAttrs.push(`      xmlns:stArea="${NS.stArea}"`);
    extraAttrs.push(`      xmlns:stDim="${NS.stDim}"`);
  }
  const extraAttrsStr =
    extraAttrs.length > 0 ? `\n${extraAttrs.join('\n')}` : '';

  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="XMP Core 6.0.0 (PiGallery2XMPEditor)">
  <rdf:RDF xmlns:rdf="${NS.rdf}">
    <rdf:Description rdf:about=""
      xmlns:dc="${NS.dc}"
      xmlns:xmp="${NS.xmp}"
      xmlns:lr="${NS.lr}"
      xmlns:digiKam="${NS.digiKam}"
      xmlns:MicrosoftPhoto="${NS.MicrosoftPhoto}"
      xmp:CreatorTool="PiGallery2XMPEditor"
      xmp:MetadataDate="${escapeXml(nowIso)}"${extraAttrsStr}>
${blocks.join('\n')}
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>\n`;
}

async function mapFilesystemWriteError(err, targetDir, targetPath) {
  const code = err && err.code;
  const sidecarName = path.basename(targetPath || '');
  if (code === 'EROFS') {
    const mount = await inspectMountForPath(targetDir);
    if (mount && !mount.vfsReadOnly && mount.superReadOnly) {
      return createExtensionError(
        403,
        `Read-only underlying storage (EROFS) while writing "${sidecarName}". Check host/NAS share permissions or read-only snapshot.`
      );
    }
    return createExtensionError(
      403,
      `Read-only filesystem (EROFS) while writing "${sidecarName}". Mount the image folder as read-write (:rw) and recreate the container.`
    );
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return createExtensionError(
      403,
      `Permission denied (${code}) while writing "${sidecarName}". Check container UID/GID and share permissions.`
    );
  }
  if (code === 'ENOSPC' || code === 'EDQUOT') {
    return createExtensionError(
      507,
      `Insufficient storage or quota exceeded while writing "${sidecarName}" (${code}).`
    );
  }
  return createExtensionError(
    500,
    `Failed to write sidecar "${sidecarName}".`
  );
}

async function writeSidecarNasSafe(targetSidecarPath, xml, preserveDirMtime = true) {
  const targetDir = path.dirname(targetSidecarPath);
  const targetBase = path.basename(targetSidecarPath);
  const randSuffix = crypto.randomBytes(6).toString('hex');
  const tempPath = path.join(
    targetDir,
    `.${targetBase}.pg2tmp.${process.pid}.${Date.now()}.${randSuffix}`
  );

  // Capture parent directory timestamps before creating/renaming the temp file
  // so PiGallery2's reloadContent can serve straight from SQLite instead of
  // re-scanning the entire folder from disk/NAS because the folder mtime changed.
  // When immediateDbSync is disabled, allow the directory mtime to update so
  // PiGallery2's incremental indexer discovers new/updated sidecars automatically.
  const prevDirStat = preserveDirMtime
    ? await fs.stat(targetDir).catch(() => null)
    : null;

  let tempNeedsCleanup = true;
  try {
    await fs.writeFile(tempPath, xml, 'utf8');

    try {
      await fs.rename(tempPath, targetSidecarPath);
      tempNeedsCleanup = false;
    } catch (renameErr) {
      const code = renameErr && renameErr.code;
      if (
        code === 'EPERM' ||
        code === 'EACCES' ||
        code === 'EEXIST' ||
        code === 'EBUSY' ||
        code === 'EXDEV' ||
        code === 'ENOTSUP' ||
        code === 'EINVAL'
      ) {
        await new Promise((r) => setTimeout(r, 80));
        // Older sidecars copied from Windows/NAS may carry a read-only mode bit (0444)
        await fs.chmod(targetSidecarPath, 0o664).catch(() => undefined);
        try {
          await fs.rename(tempPath, targetSidecarPath);
          tempNeedsCleanup = false;
        } catch {
          await fs.writeFile(targetSidecarPath, xml, 'utf8');
        }
      } else {
        throw renameErr;
      }
    }
  } catch (err) {
    if (err && err.isExtensionError) throw err;
    throw await mapFilesystemWriteError(err, targetDir, targetSidecarPath);
  } finally {
    if (tempNeedsCleanup) {
      await fs.unlink(tempPath).catch(() => undefined);
    }
    if (prevDirStat) {
      await fs
        .utimes(targetDir, prevDirStat.atime, prevDirStat.mtime)
        .catch(() => undefined);
    }
  }
}

async function writePhotoSidecarXmp(
  imageFolder,
  relativeMediaPath,
  tags,
  config,
  extraEmbeddedKeywords = [],
  rating = undefined,
  extraEmbeddedRating = undefined,
  preloadedCurrent = null,
  faceRegions = undefined,
  imageDimensions = null
) {
  const lockKey = `${path.resolve(String(imageFolder || ''))}::${normalizeRelativeMediaPath(
    relativeMediaPath
  ).toLowerCase()}`;
  return withSidecarWriteLock(lockKey, async () => {
    const current =
      preloadedCurrent ||
      (await readPhotoXmp(
        imageFolder,
        relativeMediaPath,
        config,
        extraEmbeddedKeywords,
        extraEmbeddedRating,
        imageDimensions
      ));
    const xml = buildXmpSidecarXml(
      tags,
      current,
      config,
      rating,
      faceRegions,
      imageDimensions
    );
    const preserveDirMtime = !config || config.immediateDbSync !== false;
    await writeSidecarNasSafe(current.sidecarPath, xml, preserveDirMtime);

    const delim = '|';
    const nextSidecar = parseXmpXml(xml, delim);
    const reconciled = reconcileTags({
      embeddedTags: current.embeddedTags,
      sidecar: nextSidecar,
      strategy: config.conflictStrategy,
      delimiter: delim,
    });
    const nextActiveRating =
      nextSidecar.rating !== undefined
        ? nextSidecar.rating
        : current.embeddedRating;
    const sidecarOri = resolveSidecarFaceOrientation(
      nextSidecar,
      current.imageOrientation || 1,
      imageDimensions
    );
    const nextSidecarDisplayFaces = dedupeFaceRegions(
      (nextSidecar.faceRegions || []).map((r) =>
        orientFaceRegionToDisplay(r, sidecarOri)
      )
    );
    const nextActiveFaces =
      faceRegions !== undefined
        ? dedupeFaceRegions(faceRegions)
        : nextSidecar.hasFaceRegionSection
        ? nextSidecarDisplayFaces
        : current.activeFaceRegions;
    const hasEmbedded =
      Boolean(current.embedded.rawXml) || current.embeddedTags.length > 0;

    return {
      relativePath: current.relativePath,
      originalPath: current.originalPath,
      sidecarPath: current.sidecarPath,
      origin: hasEmbedded ? 'merged' : 'sidecar',
      conflictStatus: reconciled.conflictStatus,
      embedded: current.embedded,
      sidecar: nextSidecar,
      imageOrientation: current.imageOrientation || 1,
      sidecarFaceOrientation: sidecarOri,
      embeddedTags: current.embeddedTags,
      suppressedEmbeddedTags: reconciled.suppressedEmbeddedTags,
      activeTags: reconciled.activeTags,
      activeRating: nextActiveRating,
      embeddedRating: current.embeddedRating,
      activeFaceRegions: nextActiveFaces,
      embeddedFaceRegions: current.embeddedFaceRegions,
      activeXml: xml,
    };
  });
}

module.exports = {
  createExtensionError,
  normalizeRelativeMediaPath,
  diagnoseImageMount,
  resolveOriginalMediaLocation,
  resolveSidecarPath,
  reconcileTags,
  readPhotoXmp,
  buildXmpSidecarXml,
  writePhotoSidecarXmp,
  clearEmbeddedXmpCache,
};

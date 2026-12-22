'use strict';

const { constants: fsConstants } = require('fs');
const fs = require('fs/promises');
const path = require('path');
const { SidecarNamingMode, XmpConflictStrategy } = require('../config');
const {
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
  const posix = String(rawPath || '').replace(/\\/g, '/').trim();
  const segments = posix
    .split('/')
    .map((s) => s.trim())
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
 * Checks on startup whether the target image mount (extension.paths.ImageFolder or
 * sourceWriteRootOverride) is writable inside Docker/NAS environments.
 */
async function diagnoseImageMount(extension) {
  const cfg = extension.config.getConfig();
  const imageRoot = path.resolve(extension.paths.ImageFolder);
  const writeRoot =
    cfg.sourceWriteRootOverride && cfg.sourceWriteRootOverride.trim()
      ? path.resolve(cfg.sourceWriteRootOverride.trim())
      : imageRoot;

  try {
    const realWriteRoot = await fs.realpath(writeRoot);
    await fs.access(realWriteRoot, fsConstants.W_OK);
    extension.Logger.info(
      `XMP sidecar target mount ready (writable): ${realWriteRoot}${
        writeRoot !== imageRoot ? ` (override for ${imageRoot})` : ''
      }`
    );
  } catch (err) {
    const code = err && err.code;
    const mount = await inspectMountForPath(writeRoot);
    const mountHint = mount
      ? ` [mount="${mount.mountPoint}", fs="${mount.fsType}", vfs=${
          mount.vfsReadOnly ? 'ro' : 'rw'
        }, host/super=${mount.superReadOnly ? 'ro' : 'rw'}]`
      : '';
    extension.Logger.warn(
      `WARNING: Sidecar target root "${writeRoot}" is not writable (${code || 'unknown'})${mountHint}. ` +
        `For Docker + NAS setups, mount /app/data/images as :rw (and recreate the container) or configure sourceWriteRootOverride.`
    );
  }
}

/**
 * Resolves the exact filesystem path of the original photo inside ImageFolder,
 * optionally following symlinks to NAS mounts and supporting sourceWriteRootOverride
 * with fs.stat size verification.
 */
async function resolveOriginalMediaLocation(
  imageFolder,
  relativeMediaPath,
  config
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
      `Original photo not found at "${logicalReadPath}" (ImageFolder: "${imageRoot}").`
    );
  }

  if (!readStat.isFile()) {
    throw createExtensionError(
      400,
      `Path does not point to an image file: ${logicalReadPath}`
    );
  }

  let resolvedReadPath = logicalReadPath;
  if (config.followSymlinks) {
    if (isReadSymlink) {
      resolvedReadPath = await fs
        .realpath(logicalReadPath)
        .catch(() => logicalReadPath);
    } else {
      const realDir = await getCachedDirRealpath(path.dirname(logicalReadPath));
      resolvedReadPath = path.join(realDir, path.basename(logicalReadPath));
    }
  }

  const overrideRoot =
    config.sourceWriteRootOverride && config.sourceWriteRootOverride.trim();
  if (!overrideRoot) {
    return {
      relativePath: cleanRel,
      readImagePath: resolvedReadPath,
      writeImagePath: resolvedReadPath,
      readStat,
    };
  }

  const absOverrideRoot = path.resolve(overrideRoot);
  const logicalWritePath = path.resolve(absOverrideRoot, cleanRel);
  if (
    logicalWritePath !== absOverrideRoot &&
    !logicalWritePath.startsWith(absOverrideRoot + path.sep)
  ) {
    throw createExtensionError(
      400,
      `Invalid path outside sourceWriteRootOverride: ${relativeMediaPath}`
    );
  }

  let writeStat;
  let isWriteSymlink = false;
  try {
    const lstat = await fs.lstat(logicalWritePath);
    if (lstat.isSymbolicLink()) {
      isWriteSymlink = true;
      writeStat = await fs.stat(logicalWritePath);
    } else {
      writeStat = lstat;
    }
  } catch {
    throw createExtensionError(
      400,
      `sourceWriteRootOverride error: original photo "${cleanRel}" not found at "${logicalWritePath}". Check Docker volume mapping.`
    );
  }

  if (!writeStat.isFile() || writeStat.size !== readStat.size) {
    throw createExtensionError(
      400,
      `sourceWriteRootOverride mismatch at "${logicalWritePath}" (size ${writeStat.size} vs. ${readStat.size}).`
    );
  }

  let resolvedWritePath = logicalWritePath;
  if (config.followSymlinks) {
    if (isWriteSymlink) {
      resolvedWritePath = await fs
        .realpath(logicalWritePath)
        .catch(() => logicalWritePath);
    } else {
      const realDir = await getCachedDirRealpath(
        path.dirname(logicalWritePath)
      );
      resolvedWritePath = path.join(realDir, path.basename(logicalWritePath));
    }
  }

  return {
    relativePath: cleanRel,
    readImagePath: resolvedReadPath,
    writeImagePath: resolvedWritePath,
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

  return {
    activeTags: Array.from(activeSet),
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
  const delim = config.hierarchyDelimiter || '|';

  const candidateSidecars = [
    preferredSidecarPath,
    altSidecarPath,
    preferredSidecarPath.replace(/\.xmp$/, '.XMP'),
    altSidecarPath.replace(/\.xmp$/, '.XMP'),
  ];

  const embedCacheKey = `${location.readImagePath}|${location.readStat.size}|${location.readStat.mtimeMs}`;
  const cachedEmbedded = getCachedEmbeddedXmp(embedCacheKey);

  const [sidecarResults, embeddedMeta] = await Promise.all([
    Promise.all(
      candidateSidecars.map((candidate) =>
        fs.readFile(candidate, 'utf8').catch(() => null)
      )
    ),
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
  let sidecarRaw = null;
  for (let i = 0; i < candidateSidecars.length; i++) {
    if (sidecarResults[i] !== null) {
      sidecarRaw = sidecarResults[i];
      effectiveSidecarPath = candidateSidecars[i];
      break;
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

function buildKeywordBlocks(normalizedTags, suppressedEmbeddedTags, config) {
  const delim = config.hierarchyDelimiter || '|';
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
  }

  if (config.writeDigiKamTagsList && normalizedTags.length > 0) {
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
  }

  if (config.writeMicrosoftPhotoKeywords && normalizedTags.length > 0) {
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

function ensureNamespace(openTag, prefix, uri) {
  if (new RegExp(`xmlns:${prefix}\\s*=`, 'i').test(openTag)) return openTag;
  return openTag.replace(/>$/, () => `\n      xmlns:${prefix}="${uri}">`);
}

function upsertAttr(openTag, attr, value) {
  const escapedAttr = attr.replace(':', '\\:');
  const re = new RegExp(`${escapedAttr}="[^"]*"`, 'i');
  const next = `${attr}="${escapeXml(value)}"`;
  if (re.test(openTag)) return openTag.replace(re, () => next);
  return openTag.replace(/>$/, () => `\n      ${next}>`);
}

function removeAttr(openTag, attr) {
  const escapedAttr = attr.replace(':', '\\:');
  return openTag.replace(new RegExp(`\\s*${escapedAttr}="[^"]*"`, 'gi'), '');
}

function stripElements(body, elementNames) {
  let out = body;
  for (const el of elementNames) {
    const escaped = el.replace(':', '\\:');
    out = out.replace(
      new RegExp(
        `\\s*<${escaped}(?:\\s[^>]*)?(?:\\/>|>[\\s\\S]*?<\\/${escaped}>)`,
        'gi'
      ),
      ''
    );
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
    items.push(`            ${nonFace.trim()}`);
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
  const descRegex =
    /(<rdf:Description\b[^>]*?)(?:\/>|>([\s\S]*?)<\/rdf:Description>)/i;
  const match = existingXml.match(descRegex);
  if (!match) return null;

  const replaceElements = [
    'dc:subject',
    'lr:hierarchicalSubject',
    'digiKam:TagsList',
    'MicrosoftPhoto:LastKeywordXMP',
    'MicrosoftPhoto:LastKeywordIPTC',
    'pg2:SuppressedEmbeddedTags',
  ];
  const ratingElements = ['xmp:Rating', 'MicrosoftPhoto:Rating'];
  const faceElements = ['mwg-rs:Regions'];

  let openTag = match[1].endsWith('>') ? match[1] : `${match[1]}>`;
  let innerBody = match[2] || '';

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

  if (hasSuppressed) {
    openTag = ensureNamespace(openTag, 'pg2', NS.pg2);
    openTag = upsertAttr(openTag, 'pg2:AuthoritativeKeywords', 'true');
  } else {
    openTag = removeAttr(openTag, 'pg2:AuthoritativeKeywords');
  }

  if (rating !== undefined) {
    const normRating = normalizeStarRating(rating) ?? 0;
    innerBody = stripElements(innerBody, ratingElements);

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

  // Also clean replaced keyword/rating/face elements from any secondary <rdf:Description> blocks
  const matchIdx = match.index;
  const matchEnd = matchIdx + match[0].length;
  const before = existingXml.slice(0, matchIdx);
  let after = existingXml.slice(matchEnd);
  if (/<rdf:Description\b/i.test(after)) {
    after = after.replace(
      /(<rdf:Description\b[^>]*?)(?:\/>|>([\s\S]*?)<\/rdf:Description>)/gi,
      (full, secOpen, secBody) => {
        let cleanedOpen = removeAttr(secOpen, 'pg2:AuthoritativeKeywords');
        if (rating !== undefined) {
          cleanedOpen = removeAttr(cleanedOpen, 'xmp:Rating');
          cleanedOpen = removeAttr(cleanedOpen, 'MicrosoftPhoto:Rating');
        }
        if (secBody === undefined) {
          return `${cleanedOpen}/>`;
        }
        let cleanedBody = stripElements(secBody, replaceElements);
        if (rating !== undefined) {
          cleanedBody = stripElements(cleanedBody, ratingElements);
        }
        if (updateFaces) {
          cleanedBody = stripElements(cleanedBody, faceElements);
        }
        return `${cleanedOpen}>${cleanedBody}</rdf:Description>`;
      }
    );
  }

  let patched = `${before}${openTag}${nextInner}</rdf:Description>${after}`;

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
  const delim = config.hierarchyDelimiter || '|';
  const normalized = Array.from(
    new Set(tags.map((t) => normalizeHierarchicalTag(t, delim)).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b));

  const suppressedEmbeddedTags = computeSuppressedEmbeddedTags(
    current.embeddedTags,
    normalized,
    delim
  );

  const keywordBlocks = buildKeywordBlocks(
    normalized,
    suppressedEmbeddedTags,
    config
  );
  const nowIso = new Date().toISOString();

  const updateFaces = faceRegions !== undefined;
  const nonFaceItems =
    (current.sidecar &&
    current.sidecar.nonFaceRegionItems &&
    current.sidecar.nonFaceRegionItems.length > 0
      ? current.sidecar.nonFaceRegionItems
      : current.embedded && current.embedded.nonFaceRegionItems) || [];

  // Only convert display coords back to raw coords when patching an existing sidecar
  // whose tiff:Orientation > 1 (or raw AppliedToDimensions), so PiGallery2 MetadataLoader matches.
  const sidecarTiffOri =
    current.sidecar &&
    current.sidecar.tiffOrientation &&
    current.sidecar.tiffOrientation > 1
      ? current.sidecar.tiffOrientation
      : 1;
  let effectiveDims =
    imageDimensions ||
    (current.sidecar && current.sidecar.appliedToDimensions) ||
    (current.embedded && current.embedded.appliedToDimensions) ||
    null;
  if (
    sidecarTiffOri > 4 &&
    imageDimensions &&
    current.sidecar &&
    current.sidecar.appliedToDimensions &&
    hasOppositeAspect(current.sidecar.appliedToDimensions, imageDimensions)
  ) {
    effectiveDims = current.sidecar.appliedToDimensions;
  } else if (sidecarTiffOri > 4 && imageDimensions) {
    effectiveDims = {
      w: imageDimensions.h,
      h: imageDimensions.w,
      unit: imageDimensions.unit || 'pixel',
    };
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
      suppressedEmbeddedTags.length > 0,
      rating,
      current.embeddedRating,
      config.writeMicrosoftPhotoKeywords,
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
        imageDimensions || effectiveDims,
        false
      )
    : null;
  if (effectiveFaceBlock) {
    blocks.push(effectiveFaceBlock);
  }

  const extraAttrs = [];
  if (
    finalRating !== undefined &&
    (finalRating > 0 || (finalRating === 0 && (current.embeddedRating || 0) > 0))
  ) {
    extraAttrs.push(`      xmp:Rating="${finalRating}"`);
    if (config.writeMicrosoftPhotoKeywords) {
      extraAttrs.push(
        `      MicrosoftPhoto:Rating="${starsToMicrosoftRating(finalRating)}"`
      );
    }
  }
  if (base.label) {
    extraAttrs.push(`      xmp:Label="${escapeXml(base.label)}"`);
  }
  if (suppressedEmbeddedTags.length > 0) {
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
  if (code === 'EROFS') {
    const mount = await inspectMountForPath(targetDir);
    if (mount) {
      if (!mount.vfsReadOnly && mount.superReadOnly) {
        return createExtensionError(
          403,
          `Read-only underlying filesystem (EROFS) for "${targetDir}": Docker mount "${mount.mountPoint}" is rw, but the host/NAS filesystem (${mount.fsType}) is mounted ro (${mount.superOptions}). Check host mount, NFS/SMB share permissions, or read-only snapshot.`
        );
      }
      return createExtensionError(
        403,
        `Read-only filesystem (EROFS) for "${targetDir}" [mount="${mount.mountPoint}", fs=${mount.fsType}, options=${mount.mountOptions}]. Recreate the container with :rw on this mount or configure sourceWriteRootOverride.`
      );
    }
    return createExtensionError(
      403,
      `Read-only filesystem (EROFS) for "${targetDir}". Mount /app/data/images as :rw (and recreate the container) or configure sourceWriteRootOverride.`
    );
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return createExtensionError(
      403,
      `Permission denied (${code}) writing to "${targetDir}". Check container UID/GID and NAS share permissions.`
    );
  }
  if (code === 'ENOSPC' || code === 'EDQUOT') {
    return createExtensionError(
      507,
      `Insufficient storage or quota exceeded for "${targetPath}" (${code}).`
    );
  }
  return createExtensionError(
    500,
    `Failed to write sidecar "${targetPath}": ${String(err)}`
  );
}

async function writeSidecarNasSafe(targetSidecarPath, xml) {
  const targetDir = path.dirname(targetSidecarPath);
  const targetBase = path.basename(targetSidecarPath);
  const tempPath = path.join(
    targetDir,
    `.${targetBase}.pg2tmp.${process.pid}.${Date.now()}`
  );

  let tempCreated = false;
  try {
    await fs.writeFile(tempPath, xml, 'utf8');
    tempCreated = true;

    try {
      await fs.rename(tempPath, targetSidecarPath);
      tempCreated = false;
    } catch (renameErr) {
      const code = renameErr && renameErr.code;
      if (
        code === 'EPERM' ||
        code === 'EACCES' ||
        code === 'EEXIST' ||
        code === 'EBUSY'
      ) {
        await new Promise((r) => setTimeout(r, 80));
        try {
          await fs.rename(tempPath, targetSidecarPath);
          tempCreated = false;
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
    if (tempCreated) {
      await fs.unlink(tempPath).catch(() => undefined);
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
  await writeSidecarNasSafe(current.sidecarPath, xml);

  const delim = config.hierarchyDelimiter || '|';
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

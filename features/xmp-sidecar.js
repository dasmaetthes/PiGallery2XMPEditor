'use strict';

const { constants: fsConstants } = require('fs');
const fs = require('fs/promises');
const path = require('path');
const { SidecarNamingMode, XmpConflictStrategy } = require('../config');
const {
  dedupeHierarchicalAndFlat,
  extractEmbeddedXmpFromFile,
  getTagLeaf,
  normalizeHierarchicalTag,
  normalizeStarRating,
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
  pg2: 'https://pigallery2.org/ns/xmp-sidecar/1.0/',
};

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
  try {
    readStat = await fs.stat(logicalReadPath);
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

  const resolvedReadPath = config.followSymlinks
    ? await fs.realpath(logicalReadPath).catch(() => logicalReadPath)
    : logicalReadPath;

  const overrideRoot =
    config.sourceWriteRootOverride && config.sourceWriteRootOverride.trim();
  if (!overrideRoot) {
    return {
      relativePath: cleanRel,
      readImagePath: resolvedReadPath,
      writeImagePath: resolvedReadPath,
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
  try {
    writeStat = await fs.stat(logicalWritePath);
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

  const resolvedWritePath = config.followSymlinks
    ? await fs.realpath(logicalWritePath).catch(() => logicalWritePath)
    : logicalWritePath;

  return {
    relativePath: cleanRel,
    readImagePath: resolvedReadPath,
    writeImagePath: resolvedWritePath,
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

async function readPhotoXmp(
  imageFolder,
  relativeMediaPath,
  config,
  extraEmbeddedKeywords = [],
  extraEmbeddedRating = undefined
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

  let effectiveSidecarPath = preferredSidecarPath;
  let sidecarRaw = null;
  const candidateSidecars = [
    preferredSidecarPath,
    altSidecarPath,
    preferredSidecarPath.replace(/\.xmp$/, '.XMP'),
    altSidecarPath.replace(/\.xmp$/, '.XMP'),
  ];

  for (const candidate of candidateSidecars) {
    try {
      sidecarRaw = await fs.readFile(candidate, 'utf8');
      effectiveSidecarPath = candidate;
      break;
    } catch {
      // Check next candidate
    }
  }

  const embeddedRaw = await extractEmbeddedXmpFromFile(location.readImagePath);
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

  return {
    relativePath: location.relativePath,
    originalPath: targetImagePath,
    sidecarPath: effectiveSidecarPath,
    origin,
    conflictStatus: reconciled.conflictStatus,
    embedded,
    sidecar,
    embeddedTags,
    suppressedEmbeddedTags: reconciled.suppressedEmbeddedTags,
    activeTags: reconciled.activeTags,
    activeRating,
    embeddedRating,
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
  return openTag.replace(/>$/, `\n      xmlns:${prefix}="${uri}">`);
}

function upsertAttr(openTag, attr, value) {
  const escapedAttr = attr.replace(':', '\\:');
  const re = new RegExp(`${escapedAttr}="[^"]*"`, 'i');
  const next = `${attr}="${escapeXml(value)}"`;
  if (re.test(openTag)) return openTag.replace(re, next);
  return openTag.replace(/>$/, `\n      ${next}>`);
}

function removeAttr(openTag, attr) {
  const escapedAttr = attr.replace(':', '\\:');
  return openTag.replace(new RegExp(`\\s*${escapedAttr}="[^"]*"`, 'gi'), '');
}

function patchExistingSidecarXml(
  existingXml,
  keywordBlocks,
  nowIso,
  hasSuppressed,
  rating,
  embeddedRating,
  writeMicrosoftPhoto
) {
  const descRegex =
    /(<rdf:Description\b[^>]*?)(?:\/>|>([\s\S]*?)<\/rdf:Description>)/i;
  const match = existingXml.match(descRegex);
  if (!match) return null;

  let openTag = match[1].endsWith('>') ? match[1] : `${match[1]}>`;
  let innerBody = match[2] || '';

  openTag = ensureNamespace(openTag, 'dc', NS.dc);
  openTag = ensureNamespace(openTag, 'xmp', NS.xmp);
  openTag = ensureNamespace(openTag, 'lr', NS.lr);
  openTag = ensureNamespace(openTag, 'digiKam', NS.digiKam);
  openTag = ensureNamespace(openTag, 'MicrosoftPhoto', NS.MicrosoftPhoto);

  if (hasSuppressed) {
    openTag = ensureNamespace(openTag, 'pg2', NS.pg2);
    openTag = upsertAttr(openTag, 'pg2:AuthoritativeKeywords', 'true');
  } else {
    openTag = removeAttr(openTag, 'pg2:AuthoritativeKeywords');
  }

  if (rating !== undefined) {
    const normRating = normalizeStarRating(rating) ?? 0;
    for (const ratingEl of ['xmp:Rating', 'MicrosoftPhoto:Rating']) {
      const escaped = ratingEl.replace(':', '\\:');
      innerBody = innerBody.replace(
        new RegExp(
          `\\s*<${escaped}(?:\\s[^>]*)?(?:\\/>|>[\\s\\S]*?<\\/${escaped}>)`,
          'gi'
        ),
        ''
      );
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

  const replaceElements = [
    'dc:subject',
    'lr:hierarchicalSubject',
    'digiKam:TagsList',
    'MicrosoftPhoto:LastKeywordXMP',
    'pg2:SuppressedEmbeddedTags',
  ];
  for (const el of replaceElements) {
    const escaped = el.replace(':', '\\:');
    innerBody = innerBody.replace(
      new RegExp(
        `\\s*<${escaped}(?:\\s[^>]*)?(?:\\/>|>[\\s\\S]*?<\\/${escaped}>)`,
        'gi'
      ),
      ''
    );
  }

  const trimmed = innerBody.trimEnd();
  const nextInner = `${trimmed ? `${trimmed}\n` : '\n'}${keywordBlocks.join('\n')}\n    `;
  let patched = existingXml.replace(
    descRegex,
    `${openTag}${nextInner}</rdf:Description>`
  );

  if (!patched.includes('<?xpacket')) {
    const clean = patched.replace(/^<\?xml[^>]*\?>\s*/i, '');
    patched = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n${clean.trim()}\n<?xpacket end="w"?>\n`;
  } else if (!patched.endsWith('\n')) {
    patched += '\n';
  }
  return patched;
}

function buildXmpSidecarXml(tags, current, config, rating) {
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

  if (current.sidecar.rawXml) {
    const patched = patchExistingSidecarXml(
      current.sidecar.rawXml,
      keywordBlocks,
      nowIso,
      suppressedEmbeddedTags.length > 0,
      rating,
      current.embeddedRating,
      config.writeMicrosoftPhotoKeywords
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
  const extraAttrsStr =
    extraAttrs.length > 0 ? `\n${extraAttrs.join('\n')}` : '';

  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="XMP Core 6.0.0 (PiGallery2 XMP Sidecar 4.0)">
  <rdf:RDF xmlns:rdf="${NS.rdf}">
    <rdf:Description rdf:about=""
      xmlns:dc="${NS.dc}"
      xmlns:xmp="${NS.xmp}"
      xmlns:lr="${NS.lr}"
      xmlns:digiKam="${NS.digiKam}"
      xmlns:MicrosoftPhoto="${NS.MicrosoftPhoto}"
      xmp:CreatorTool="PiGallery2 XMP Sidecar Tags v4.0"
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
    const fh = await fs.open(tempPath, 'w');
    tempCreated = true;
    try {
      await fh.writeFile(xml, 'utf8');
      try {
        await fh.sync();
      } catch (syncErr) {
        const syncCode = syncErr && syncErr.code;
        if (
          syncCode !== 'EINVAL' &&
          syncCode !== 'EOPNOTSUPP' &&
          syncCode !== 'ENOSYS' &&
          syncCode !== 'ENOTSUP'
        ) {
          throw syncErr;
        }
      }
    } finally {
      await fh.close();
    }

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
        await new Promise((r) => setTimeout(r, 120));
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
  extraEmbeddedRating = undefined
) {
  const current = await readPhotoXmp(
    imageFolder,
    relativeMediaPath,
    config,
    extraEmbeddedKeywords,
    extraEmbeddedRating
  );
  const xml = buildXmpSidecarXml(tags, current, config, rating);
  await writeSidecarNasSafe(current.sidecarPath, xml);

  return readPhotoXmp(
    imageFolder,
    relativeMediaPath,
    config,
    extraEmbeddedKeywords,
    extraEmbeddedRating
  );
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
};

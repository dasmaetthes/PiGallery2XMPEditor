'use strict';

const fs = require('fs/promises');

const DEFAULT_DELIM = '|';

const XMP_NS_URIS = {
  dc: 'http://purl.org/dc/elements/1.1/',
  lr: 'http://ns.adobe.com/lightroom/1.0/',
  digiKam: 'http://www.digikam.org/ns/1.0/',
  MicrosoftPhoto: 'http://ns.microsoft.com/photo/1.0/',
  mediapro: 'http://ns.iview-multimedia.com/mediapro/1.0/',
  expressionmedia: 'http://ns.microsoft.com/expressionmedia/1.0/',
  acdsee: 'http://ns.acdsee.com/iptc/1.0/',
  xmp: 'http://ns.adobe.com/xap/1.0/',
  pg2: 'https://pigallery2.org/ns/xmp-sidecar/1.0/',
};

const JPEG_XMP_HEADER = Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'ascii');
const JPEG_EXT_XMP_HEADER = Buffer.from(
  'http://ns.adobe.com/xmp/extension/\0',
  'ascii'
);

function normalizeStarRating(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return undefined;
  return Math.max(0, Math.min(5, Math.round(num)));
}

function starsToMicrosoftRating(stars) {
  switch (Math.max(0, Math.min(5, Math.round(stars)))) {
    case 1:
      return 1;
    case 2:
      return 25;
    case 3:
      return 50;
    case 4:
      return 75;
    case 5:
      return 99;
    default:
      return 0;
  }
}

function microsoftRatingToStars(msRating) {
  if (!Number.isFinite(msRating) || msRating <= 0) return 0;
  if (msRating >= 87) return 5;
  if (msRating >= 63) return 4;
  if (msRating >= 38) return 3;
  if (msRating >= 13) return 2;
  return 1;
}

function normalizeHierarchicalTag(raw, delimiter = DEFAULT_DELIM) {
  const parts = String(raw || '')
    .split(/[|/>\\]/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return '';
  if (parts[0].toLowerCase() === '_digikam_internal_tags_') return '';
  return parts.join(delimiter);
}

function getTagLeaf(fullPath, delimiter = DEFAULT_DELIM) {
  const parts = fullPath.split(delimiter);
  return parts[parts.length - 1] || fullPath;
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function unescapeXml(value) {
  return String(value || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : '';
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

function collectPrefixesForUri(xml, uri, fallbackPrefixes) {
  const prefixes = new Set(fallbackPrefixes);
  const re = new RegExp(
    `xmlns:([a-z0-9_-]+)\\s*=\\s*["']${escapeRegExp(uri)}["']`,
    'gi'
  );
  let m;
  while ((m = re.exec(xml)) !== null) {
    if (m[1]) prefixes.add(m[1]);
  }
  return Array.from(prefixes);
}

function hasElementByNames(xml, elementNames) {
  for (const elementName of elementNames) {
    const escaped = escapeRegExp(elementName);
    if (
      new RegExp(
        `<${escaped}(?:\\s[^>]*)?(?:\\/>|>[\\s\\S]*?<\\/${escaped}>)`,
        'i'
      ).test(xml)
    ) {
      return true;
    }
  }
  return false;
}

function extractRdfItems(xml, elementName) {
  const escaped = escapeRegExp(elementName);
  const blockRegex = new RegExp(
    `<${escaped}(?:\\s[^>]*)?(?<!\\/)>([\\s\\S]*?)<\\/${escaped}>`,
    'gi'
  );
  const items = [];
  let blockMatch;
  while ((blockMatch = blockRegex.exec(xml)) !== null) {
    const liRegex =
      /<(?:[a-z0-9_-]+:)?li(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?li>/gi;
    let match;
    while ((match = liRegex.exec(blockMatch[1])) !== null) {
      const val = unescapeXml(match[1]);
      if (val) items.push(val);
    }
  }
  return items;
}

function extractRdfItemsForNamespace(xml, uri, localName, fallbackPrefixes) {
  const prefixes = collectPrefixesForUri(xml, uri, fallbackPrefixes);
  const out = [];
  for (const prefix of prefixes) {
    out.push(...extractRdfItems(xml, `${prefix}:${localName}`));
  }
  return out;
}

function extractField(xml, name) {
  const escaped = escapeRegExp(name);
  const attr = xml.match(new RegExp(`\\b${escaped}\\s*=\\s*"([^"]*)"`, 'i'));
  if (attr && attr[1].trim()) {
    return unescapeXml(attr[1]);
  }
  const el = xml.match(
    new RegExp(
      `<${escaped}(?:\\s[^>]*)?(?<!\\/)>([\\s\\S]*?)<\\/${escaped}>`,
      'i'
    )
  );
  if (el) {
    const li = el[1].match(
      /<(?:[a-z0-9_-]+:)?li(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?li>/i
    );
    if (li && li[1].trim()) return unescapeXml(li[1]);
    const text = el[1].replace(/<[^>]+>/g, '').trim();
    if (text) return unescapeXml(text);
  }
  return undefined;
}

function parseAcdseeCategoriesTree(rawCategoriesXml, delimiter) {
  if (!rawCategoriesXml || !rawCategoriesXml.includes('Category')) return [];
  const results = [];
  const stack = [];
  const tokenRe = /<(\/)?Category\b([^>]*)>|([^<]+)/gi;
  let m;
  while ((m = tokenRe.exec(rawCategoriesXml)) !== null) {
    if (m[1]) {
      const closed = stack.pop();
      if (closed && closed.assigned && closed.name) {
        const pathParts = [
          ...stack.map((s) => s.name).filter(Boolean),
          closed.name,
        ];
        const norm = normalizeHierarchicalTag(
          pathParts.join(delimiter),
          delimiter
        );
        if (norm) results.push(norm);
      }
    } else if (m[2] !== undefined) {
      const attrs = m[2] || '';
      const assignedMatch = attrs.match(/Assigned\s*=\s*["']([^"']*)["']/i);
      const assigned = assignedMatch
        ? assignedMatch[1] === '1' || assignedMatch[1].toLowerCase() === 'true'
        : true;
      stack.push({ name: '', assigned });
    } else if (m[3] && stack.length > 0) {
      const text = unescapeXml(m[3]);
      if (text) {
        const top = stack[stack.length - 1];
        top.name = top.name ? `${top.name} ${text}` : text;
      }
    }
  }
  return results;
}

function extractAcdseeCategories(xml, delimiter) {
  const prefixes = collectPrefixesForUri(xml, XMP_NS_URIS.acdsee, ['acdsee']);
  const tags = [];
  for (const prefix of prefixes) {
    const escaped = escapeRegExp(`${prefix}:categories`);
    const attrRe = new RegExp(`\\b${escaped}\\s*=\\s*"([^"]*)"`, 'gi');
    let m;
    while ((m = attrRe.exec(xml)) !== null) {
      if (m[1]) {
        tags.push(...parseAcdseeCategoriesTree(unescapeXml(m[1]), delimiter));
      }
    }
    const elRe = new RegExp(
      `<${escaped}(?:\\s[^>]*)?(?<!\\/)>([\\s\\S]*?)<\\/${escaped}>`,
      'gi'
    );
    while ((m = elRe.exec(xml)) !== null) {
      if (m[1]) {
        const inner = m[1].includes('&lt;Category')
          ? unescapeXml(m[1])
          : m[1];
        tags.push(...parseAcdseeCategoriesTree(inner, delimiter));
      }
    }
  }
  return tags;
}

function sliceAllXmpPackets(text) {
  if (!text) return [];
  const packets = [];
  let cursor = 0;
  while (cursor < text.length) {
    const start = text.indexOf('<x:xmpmeta', cursor);
    if (start === -1) break;
    const end = text.indexOf('</x:xmpmeta>', start);
    if (end === -1) break;
    packets.push(text.slice(start, end + '</x:xmpmeta>'.length));
    cursor = end + '</x:xmpmeta>'.length;
  }

  if (packets.length === 0) {
    cursor = 0;
    while (cursor < text.length) {
      const rdfStart = text.indexOf('<rdf:RDF', cursor);
      if (rdfStart === -1) break;
      const rdfEnd = text.indexOf('</rdf:RDF>', rdfStart);
      if (rdfEnd === -1) break;
      packets.push(text.slice(rdfStart, rdfEnd + '</rdf:RDF>'.length));
      cursor = rdfEnd + '</rdf:RDF>'.length;
    }
  }

  return packets;
}

function extractPacketsFromBuffer(buf) {
  const packets = sliceAllXmpPackets(buf.toString('utf8'));
  if (packets.length > 0) return packets;

  // Fallback for UTF-16LE encoded XMP packets (rare editors)
  const utf16Marker = Buffer.from('<\0x\0:\0x\0m\0p\0m\0e\0t\0a\0', 'latin1');
  if (buf.indexOf(utf16Marker) !== -1) {
    return sliceAllXmpPackets(buf.toString('utf16le'));
  }
  return [];
}

async function readExact(handle, buffer, length, position) {
  let total = 0;
  while (total < length) {
    const { bytesRead } = await handle.read(
      buffer,
      total,
      length - total,
      position + total
    );
    if (bytesRead === 0) break;
    total += bytesRead;
  }
  return total;
}

/**
 * Fast JPEG APP1 marker walker: jumps directly across JPEG markers without
 * reading image data or huge EXIF/ICC previews, capturing both standard XMP
 * (http://ns.adobe.com/xap/1.0/\0) and multi-chunk Adobe ExtendedXMP
 * (http://ns.adobe.com/xmp/extension/\0) used by digiKam when metadata > 64KB.
 */
async function extractJpegXmpPackets(handle, fileSize) {
  const packets = [];
  const extendedByGuid = new Map();
  const headerBuf = Buffer.alloc(4);
  let pos = 2; // Skip SOI (FF D8)

  while (pos + 2 <= fileSize) {
    const n = await readExact(handle, headerBuf, 2, pos);
    if (n < 2) break;

    if (headerBuf[0] !== 0xff) {
      break;
    }
    // Skip fill 0xFF bytes
    while (headerBuf[1] === 0xff && pos + 2 <= fileSize) {
      pos += 1;
      const r = await readExact(handle, headerBuf, 2, pos);
      if (r < 2) return null;
    }

    const marker = headerBuf[1];
    pos += 2;

    // SOS (Start of Scan) or EOI (End of Image): stop scanning headers
    if (marker === 0xda || marker === 0xd9) break;
    // Standalone markers without length
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

    const lenRead = await readExact(handle, headerBuf, 2, pos);
    if (lenRead < 2) break;
    const segLen = headerBuf.readUInt16BE(0);
    if (segLen < 2 || pos + segLen > fileSize) break;

    const payloadStart = pos + 2;
    const payloadLen = segLen - 2;
    pos += segLen;

    if (marker !== 0xe1 || payloadLen < JPEG_XMP_HEADER.length) continue;

    const probeLen = Math.min(payloadLen, JPEG_EXT_XMP_HEADER.length);
    const probe = Buffer.alloc(probeLen);
    await readExact(handle, probe, probeLen, payloadStart);

    if (
      payloadLen >= JPEG_XMP_HEADER.length &&
      probe.subarray(0, JPEG_XMP_HEADER.length).equals(JPEG_XMP_HEADER)
    ) {
      const dataLen = payloadLen - JPEG_XMP_HEADER.length;
      const dataBuf = Buffer.alloc(dataLen);
      await readExact(
        handle,
        dataBuf,
        dataLen,
        payloadStart + JPEG_XMP_HEADER.length
      );
      packets.push(...extractPacketsFromBuffer(dataBuf));
    } else if (
      payloadLen >= JPEG_EXT_XMP_HEADER.length + 40 &&
      probe.subarray(0, JPEG_EXT_XMP_HEADER.length).equals(JPEG_EXT_XMP_HEADER)
    ) {
      const metaBuf = Buffer.alloc(40);
      await readExact(
        handle,
        metaBuf,
        40,
        payloadStart + JPEG_EXT_XMP_HEADER.length
      );
      const guid = metaBuf.subarray(0, 32).toString('ascii');
      const fullLen = metaBuf.readUInt32BE(32);
      const offset = metaBuf.readUInt32BE(36);
      const chunkLen = payloadLen - JPEG_EXT_XMP_HEADER.length - 40;

      if (
        fullLen > 0 &&
        fullLen <= 8 * 1024 * 1024 &&
        chunkLen > 0 &&
        offset + chunkLen <= fullLen
      ) {
        let entry = extendedByGuid.get(guid);
        if (!entry) {
          entry = { buf: Buffer.alloc(fullLen), received: 0 };
          extendedByGuid.set(guid, entry);
        }
        const chunkBuf = Buffer.alloc(chunkLen);
        await readExact(
          handle,
          chunkBuf,
          chunkLen,
          payloadStart + JPEG_EXT_XMP_HEADER.length + 40
        );
        chunkBuf.copy(entry.buf, offset);
        entry.received += chunkLen;
      }
    }
  }

  for (const entry of extendedByGuid.values()) {
    packets.push(...extractPacketsFromBuffer(entry.buf));
  }

  return packets;
}

/**
 * Extracts all embedded <x:xmpmeta>...</x:xmpmeta> packets from the original
 * image file (JPEG, TIFF, PNG, RAW, HEIC, WEBP) without loading the full file into memory.
 */
async function extractEmbeddedXmpFromFile(
  filePath,
  maxHeadBytes = 1024 * 1024,
  maxTailBytes = 512 * 1024
) {
  const handle = await fs.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    if (stat.size < 20) return null;

    const magic = Buffer.alloc(2);
    await readExact(handle, magic, 2, 0);

    // Fast path for JPEG: walk APP1 markers (also captures Adobe ExtendedXMP)
    if (magic[0] === 0xff && magic[1] === 0xd8) {
      const jpegPackets = await extractJpegXmpPackets(handle, stat.size);
      if (jpegPackets && jpegPackets.length > 0) {
        return Array.from(new Set(jpegPackets)).join('\n');
      }
    }

    const foundPackets = [];
    const headSize = Math.min(stat.size, maxHeadBytes);
    const headBuf = Buffer.alloc(headSize);
    await readExact(handle, headBuf, headSize, 0);
    foundPackets.push(...extractPacketsFromBuffer(headBuf));

    if (stat.size > maxHeadBytes) {
      const tailSize = Math.min(stat.size - maxHeadBytes, maxTailBytes);
      const tailBuf = Buffer.alloc(tailSize);
      await readExact(handle, tailBuf, tailSize, stat.size - tailSize);
      foundPackets.push(...extractPacketsFromBuffer(tailBuf));
    }

    if (foundPackets.length === 0) return null;
    return Array.from(new Set(foundPackets)).join('\n');
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}

function dedupeHierarchicalAndFlat(
  hierarchicalTags,
  flatTags,
  delimiter = DEFAULT_DELIM
) {
  const mergedSet = new Set(
    hierarchicalTags
      .map((t) => normalizeHierarchicalTag(t, delimiter))
      .filter(Boolean)
  );
  const coveredSegments = new Set();
  for (const hTag of mergedSet) {
    for (const seg of hTag.split(delimiter)) {
      const lower = seg.trim().toLowerCase();
      if (lower) coveredSegments.add(lower);
    }
  }

  for (const flat of flatTags) {
    const norm = normalizeHierarchicalTag(flat, delimiter);
    if (!norm) continue;
    if (norm.includes(delimiter) || !coveredSegments.has(norm.toLowerCase())) {
      mergedSet.add(norm);
    }
  }
  return Array.from(mergedSet);
}

function parseXmpXml(xml, delimiter = DEFAULT_DELIM) {
  if (!xml || !xml.trim()) {
    return {
      flatTags: [],
      hierarchicalTags: [],
      mergedTags: [],
      hasKeywordSection: false,
      suppressedEmbeddedTags: [],
      authoritativeKeywords: false,
      rawXml: null,
    };
  }

  const dcPrefixes = collectPrefixesForUri(xml, XMP_NS_URIS.dc, ['dc']);
  const lrPrefixes = collectPrefixesForUri(xml, XMP_NS_URIS.lr, ['lr']);
  const dkPrefixes = collectPrefixesForUri(xml, XMP_NS_URIS.digiKam, [
    'digiKam',
    'digikam',
  ]);
  const msPrefixes = collectPrefixesForUri(xml, XMP_NS_URIS.MicrosoftPhoto, [
    'MicrosoftPhoto',
  ]);
  const mpPrefixes = collectPrefixesForUri(xml, XMP_NS_URIS.mediapro, [
    'mediapro',
  ]);
  const emPrefixes = collectPrefixesForUri(xml, XMP_NS_URIS.expressionmedia, [
    'expressionmedia',
  ]);

  const flatTags = Array.from(
    new Set(
      extractRdfItemsForNamespace(xml, XMP_NS_URIS.dc, 'subject', dcPrefixes)
        .filter((t) => t && t.toLowerCase() !== '_digikam_internal_tags_')
    )
  );

  const lrTags = extractRdfItemsForNamespace(
    xml,
    XMP_NS_URIS.lr,
    'hierarchicalSubject',
    lrPrefixes
  ).map((t) => normalizeHierarchicalTag(t, delimiter));

  const dkTags = extractRdfItemsForNamespace(
    xml,
    XMP_NS_URIS.digiKam,
    'TagsList',
    dkPrefixes
  ).map((t) => normalizeHierarchicalTag(t, delimiter));

  const msXmpTags = extractRdfItemsForNamespace(
    xml,
    XMP_NS_URIS.MicrosoftPhoto,
    'LastKeywordXMP',
    msPrefixes
  ).map((t) => normalizeHierarchicalTag(t, delimiter));

  const msIptcTags = extractRdfItemsForNamespace(
    xml,
    XMP_NS_URIS.MicrosoftPhoto,
    'LastKeywordIPTC',
    msPrefixes
  ).map((t) => normalizeHierarchicalTag(t, delimiter));

  const mpTags = extractRdfItemsForNamespace(
    xml,
    XMP_NS_URIS.mediapro,
    'CatalogSets',
    mpPrefixes
  ).map((t) => normalizeHierarchicalTag(t, delimiter));

  const emTags = extractRdfItemsForNamespace(
    xml,
    XMP_NS_URIS.expressionmedia,
    'CatalogSets',
    emPrefixes
  ).map((t) => normalizeHierarchicalTag(t, delimiter));

  const acdseeTags = extractAcdseeCategories(xml, delimiter);

  const keywordElementNames = [
    ...dcPrefixes.map((p) => `${p}:subject`),
    ...lrPrefixes.map((p) => `${p}:hierarchicalSubject`),
    ...dkPrefixes.map((p) => `${p}:TagsList`),
    ...msPrefixes.map((p) => `${p}:LastKeywordXMP`),
    ...msPrefixes.map((p) => `${p}:LastKeywordIPTC`),
    ...mpPrefixes.map((p) => `${p}:CatalogSets`),
    ...emPrefixes.map((p) => `${p}:CatalogSets`),
  ];

  const hasKeywordSection =
    hasElementByNames(xml, keywordElementNames) || acdseeTags.length > 0;

  const hierarchicalTags = Array.from(
    new Set([
      ...lrTags,
      ...dkTags,
      ...msXmpTags,
      ...msIptcTags,
      ...mpTags,
      ...emTags,
      ...acdseeTags,
    ])
  ).filter(Boolean);

  const suppressedEmbeddedTags = Array.from(
    new Set(
      extractRdfItemsForNamespace(
        xml,
        XMP_NS_URIS.pg2,
        'SuppressedEmbeddedTags',
        ['pg2']
      )
        .map((t) => normalizeHierarchicalTag(t, delimiter))
        .filter(Boolean)
    )
  );

  const authoritativeKeywords =
    (extractField(xml, 'pg2:AuthoritativeKeywords') || '').toLowerCase() ===
    'true';

  const ratingRaw = extractField(xml, 'xmp:Rating');
  const msRatingRaw = extractField(xml, 'MicrosoftPhoto:Rating');
  let rating = normalizeStarRating(ratingRaw);
  if (rating === undefined && msRatingRaw !== undefined) {
    const msNum = Number(msRatingRaw);
    if (Number.isFinite(msNum)) {
      rating = microsoftRatingToStars(msNum);
    }
  }

  return {
    flatTags,
    hierarchicalTags,
    mergedTags: dedupeHierarchicalAndFlat(hierarchicalTags, flatTags, delimiter),
    hasKeywordSection,
    suppressedEmbeddedTags,
    authoritativeKeywords,
    rating,
    label: extractField(xml, 'xmp:Label'),
    title: extractField(xml, 'dc:title'),
    description: extractField(xml, 'dc:description'),
    creatorTool: extractField(xml, 'xmp:CreatorTool'),
    metadataDate: extractField(xml, 'xmp:MetadataDate'),
    rawXml: xml,
  };
}

module.exports = {
  normalizeStarRating,
  starsToMicrosoftRating,
  microsoftRatingToStars,
  normalizeHierarchicalTag,
  getTagLeaf,
  extractEmbeddedXmpFromFile,
  dedupeHierarchicalAndFlat,
  parseXmpXml,
};

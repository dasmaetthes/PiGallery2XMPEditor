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

const FAST_HEAD_BYTES = 128 * 1024;
const FALLBACK_TAIL_BYTES = 64 * 1024;

function parseJpegApp1Payload(payload, packets, extendedByGuid) {
  if (
    payload.length >= JPEG_XMP_HEADER.length &&
    payload.subarray(0, JPEG_XMP_HEADER.length).equals(JPEG_XMP_HEADER)
  ) {
    packets.push(
      ...extractPacketsFromBuffer(payload.subarray(JPEG_XMP_HEADER.length))
    );
    return;
  }

  if (
    payload.length >= JPEG_EXT_XMP_HEADER.length + 40 &&
    payload.subarray(0, JPEG_EXT_XMP_HEADER.length).equals(JPEG_EXT_XMP_HEADER)
  ) {
    const metaStart = JPEG_EXT_XMP_HEADER.length;
    const guid = payload.subarray(metaStart, metaStart + 32).toString('ascii');
    const fullLen = payload.readUInt32BE(metaStart + 32);
    const offset = payload.readUInt32BE(metaStart + 36);
    const chunkStart = metaStart + 40;
    const chunkLen = payload.length - chunkStart;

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
      payload.copy(entry.buf, offset, chunkStart, payload.length);
      entry.received += chunkLen;
    }
  }
}

/**
 * Fast buffered JPEG APP1 marker walker: reads a single 128 KB head chunk in
 * one syscall (eliminating dozens of tiny 2-byte NAS roundtrips) and walks all
 * APP1 segments in memory. Only performs targeted file reads if a marker
 * extends past the 128 KB head buffer (e.g. huge EXIF/ICC or ExtendedXMP).
 * Stops cleanly at SOS (0xDA) / EOI (0xD9) without ever reading pixel data.
 */
async function extractJpegXmpPackets(handle, fileSize, headBuf) {
  const packets = [];
  const extendedByGuid = new Map();
  const smallBuf = Buffer.alloc(4);
  let pos = 2; // Skip SOI (FF D8)

  const readBytes = async (offset, length) => {
    if (offset + length <= headBuf.length) {
      return headBuf.subarray(offset, offset + length);
    }
    const buf = length <= 4 ? smallBuf.subarray(0, length) : Buffer.alloc(length);
    const n = await readExact(handle, buf, length, offset);
    return n === length ? buf : null;
  };

  while (pos + 2 <= fileSize) {
    let b0;
    let b1;
    if (pos + 2 <= headBuf.length) {
      b0 = headBuf[pos];
      b1 = headBuf[pos + 1];
    } else {
      const hdr = await readBytes(pos, 2);
      if (!hdr) break;
      b0 = hdr[0];
      b1 = hdr[1];
    }

    if (b0 !== 0xff) break;

    while (b1 === 0xff && pos + 2 <= fileSize) {
      pos += 1;
      if (pos + 2 <= headBuf.length) {
        b1 = headBuf[pos + 1];
      } else {
        const hdr = await readBytes(pos, 2);
        if (!hdr) return packets;
        b1 = hdr[1];
      }
    }

    const marker = b1;
    pos += 2;

    // SOS (Start of Scan) or EOI (End of Image): headers are finished
    if (marker === 0xda || marker === 0xd9) break;
    // Standalone markers without length
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

    let segLen;
    if (pos + 2 <= headBuf.length) {
      segLen = headBuf.readUInt16BE(pos);
    } else {
      const lenBuf = await readBytes(pos, 2);
      if (!lenBuf) break;
      segLen = lenBuf.readUInt16BE(0);
    }
    if (segLen < 2 || pos + segLen > fileSize) break;

    const payloadStart = pos + 2;
    const payloadLen = segLen - 2;
    pos += segLen;

    if (marker !== 0xe1 || payloadLen < JPEG_XMP_HEADER.length) continue;

    if (payloadStart + payloadLen <= headBuf.length) {
      parseJpegApp1Payload(
        headBuf.subarray(payloadStart, payloadStart + payloadLen),
        packets,
        extendedByGuid
      );
      continue;
    }

    // Segment is beyond the 128 KB head buffer: probe only its header first
    const probeLen = Math.min(payloadLen, JPEG_EXT_XMP_HEADER.length);
    const probe = await readBytes(payloadStart, probeLen);
    if (!probe) continue;

    const isStd =
      payloadLen >= JPEG_XMP_HEADER.length &&
      probe.subarray(0, JPEG_XMP_HEADER.length).equals(JPEG_XMP_HEADER);
    const isExt =
      !isStd &&
      payloadLen >= JPEG_EXT_XMP_HEADER.length + 40 &&
      probe.subarray(0, JPEG_EXT_XMP_HEADER.length).equals(JPEG_EXT_XMP_HEADER);

    if (!isStd && !isExt) continue;

    const fullPayload = Buffer.alloc(payloadLen);
    const n = await readExact(handle, fullPayload, payloadLen, payloadStart);
    if (n === payloadLen) {
      parseJpegApp1Payload(fullPayload, packets, extendedByGuid);
    }
  }

  for (const entry of extendedByGuid.values()) {
    packets.push(...extractPacketsFromBuffer(entry.buf));
  }

  return packets;
}

/**
 * Extracts all embedded <x:xmpmeta>...</x:xmpmeta> packets from the original
 * image file (JPEG, TIFF, PNG, RAW, HEIC, WEBP) with minimal NAS I/O.
 */
async function extractEmbeddedXmpFromFile(
  filePath,
  maxHeadBytes = FAST_HEAD_BYTES,
  maxTailBytes = FALLBACK_TAIL_BYTES
) {
  const handle = await fs.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    if (stat.size < 20) return null;

    const headSize = Math.min(stat.size, maxHeadBytes);
    const headBuf = Buffer.alloc(headSize);
    const headRead = await readExact(handle, headBuf, headSize, 0);
    if (headRead < 20) return null;
    const headSlice =
      headRead === headSize ? headBuf : headBuf.subarray(0, headRead);

    // Fast path for JPEG: walk APP1 markers in memory and NEVER fall back to
    // reading megabytes of compressed image scan data when no XMP exists.
    if (headSlice[0] === 0xff && headSlice[1] === 0xd8) {
      const jpegPackets = await extractJpegXmpPackets(
        handle,
        stat.size,
        headSlice
      );
      if (jpegPackets.length === 0) return null;
      return Array.from(new Set(jpegPackets)).join('\n');
    }

    const foundPackets = extractPacketsFromBuffer(headSlice);
    if (foundPackets.length > 0) {
      return Array.from(new Set(foundPackets)).join('\n');
    }

    // Non-JPEG fallback (e.g. HEIC/PNG/TIFF/WEBP with trailing XMP box)
    if (stat.size > headSize && maxTailBytes > 0) {
      const tailSize = Math.min(stat.size - headSize, maxTailBytes);
      const tailBuf = Buffer.alloc(tailSize);
      const tailRead = await readExact(
        handle,
        tailBuf,
        tailSize,
        stat.size - tailSize
      );
      if (tailRead > 0) {
        const tailPackets = extractPacketsFromBuffer(
          tailRead === tailSize ? tailBuf : tailBuf.subarray(0, tailRead)
        );
        if (tailPackets.length > 0) {
          return Array.from(new Set(tailPackets)).join('\n');
        }
      }
    }

    return null;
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

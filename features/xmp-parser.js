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
  mwgRs: 'http://www.metadataworkinggroup.com/schemas/regions/',
  stArea: 'http://ns.adobe.com/xmp/sType/Area#',
  stDim: 'http://ns.adobe.com/xap/1.0/sType/Dimensions#',
  mp: 'http://ns.microsoft.com/photo/1.2/',
  mpReg: 'http://ns.microsoft.com/photo/1.2/t/Region#',
  tiff: 'http://ns.adobe.com/tiff/1.0/',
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

/**
 * Converts hierarchical XMP tag paths (e.g. "Länder|Frankreich") into flat
 * leaf keywords (e.g. "Frankreich") matching dc:subject and PiGallery2's
 * native MetadataLoader display/DB format.
 */
function toFlatKeywords(tags, delimiter = DEFAULT_DELIM) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(tags) ? tags : []) {
    const norm = normalizeHierarchicalTag(raw, delimiter);
    if (!norm) continue;
    const leaf = getTagLeaf(norm, delimiter).trim();
    if (!leaf) continue;
    const lower = leaf.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(leaf);
  }
  return out;
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function unescapeXml(value) {
  return String(value || '')
    .replace(
      /&(?:#x([0-9a-f]+)|#(\d+)|(lt|gt|quot|apos|amp));/gi,
      (match, hex, dec, named) => {
        if (hex !== undefined) {
          const cp = parseInt(hex, 16);
          return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
            ? String.fromCodePoint(cp)
            : '';
        }
        if (dec !== undefined) {
          const cp = parseInt(dec, 10);
          return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff
            ? String.fromCodePoint(cp)
            : '';
        }
        switch (named.toLowerCase()) {
          case 'lt':
            return '<';
          case 'gt':
            return '>';
          case 'quot':
            return '"';
          case 'apos':
            return "'";
          case 'amp':
            return '&';
          default:
            return match;
        }
      }
    )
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
  const cleanXml = String(xml || '').replace(/<!--[\s\S]*?-->/g, '');
  const escaped = escapeRegExp(name);
  const attr = cleanXml.match(
    new RegExp(
      `<[^!?/>][^>]*?\\s${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
      'i'
    )
  );
  if (attr) {
    const rawAttr = attr[1] !== undefined ? attr[1] : attr[2];
    if (rawAttr && rawAttr.trim()) {
      return unescapeXml(rawAttr);
    }
  }
  const el = cleanXml.match(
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

function extractFieldForPrefixes(xml, prefixes, localName) {
  for (const prefix of prefixes) {
    const val = extractField(xml, `${prefix}:${localName}`);
    if (val !== undefined) return val;
  }
  return undefined;
}

function parseAcdseeCategoriesTree(rawCategoriesXml, delimiter) {
  if (!rawCategoriesXml || !rawCategoriesXml.includes('Category')) return [];
  const cleanXml = String(rawCategoriesXml).replace(/<!--[\s\S]*?-->/g, '');
  const results = [];
  const stack = [];
  const tokenRe = /<(\/)?Category\b([^>]*)>|<[^>]+>|([^<]+)/gi;
  let m;
  while ((m = tokenRe.exec(cleanXml)) !== null) {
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
      if (/\/\s*$/.test(attrs)) {
        // Self-closing <Category .../> has no body and must not remain open on the stack
        continue;
      }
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
    const attrRe = new RegExp(
      `(?:^|[\\s<])${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
      'gi'
    );
    let m;
    while ((m = attrRe.exec(xml)) !== null) {
      const val = m[1] !== undefined ? m[1] : m[2];
      if (val) {
        tags.push(...parseAcdseeCategoriesTree(unescapeXml(val), delimiter));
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

const MAX_EXTENDED_XMP_GUIDS = 4;
const MAX_EXTENDED_XMP_TOTAL_BYTES = 16 * 1024 * 1024;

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
        if (extendedByGuid.size >= MAX_EXTENDED_XMP_GUIDS) {
          return;
        }
        let allocatedBytes = 0;
        for (const existing of extendedByGuid.values()) {
          allocatedBytes += existing.buf.length;
        }
        if (allocatedBytes + fullLen > MAX_EXTENDED_XMP_TOTAL_BYTES) {
          return;
        }
        entry = { buf: Buffer.alloc(fullLen), ranges: [] };
        extendedByGuid.set(guid, entry);
      }
      if (offset + chunkLen <= entry.buf.length) {
        payload.copy(entry.buf, offset, chunkStart, payload.length);
        entry.ranges.push([offset, offset + chunkLen]);
      }
    }
  }
}

function isExtendedXmpComplete(entry) {
  if (!entry || !entry.buf || entry.buf.length === 0 || !Array.isArray(entry.ranges) || entry.ranges.length === 0) {
    return false;
  }
  const sorted = entry.ranges.slice().sort((a, b) => a[0] - b[0]);
  if (sorted[0][0] > 0) return false;
  let coveredEnd = sorted[0][1];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i][0] > coveredEnd) return false;
    if (sorted[i][1] > coveredEnd) coveredEnd = sorted[i][1];
  }
  return coveredEnd >= entry.buf.length;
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
    if (!isExtendedXmpComplete(entry)) continue;
    packets.push(...extractPacketsFromBuffer(entry.buf));
  }

  return packets;
}

function readUInt16(buf, offset, littleEndian) {
  return littleEndian ? buf.readUInt16LE(offset) : buf.readUInt16BE(offset);
}

function readUInt32(buf, offset, littleEndian) {
  return littleEndian ? buf.readUInt32LE(offset) : buf.readUInt32BE(offset);
}

function extractTiffOrientationFromBuffer(tiffBuf) {
  if (!tiffBuf || tiffBuf.length < 8) return 1;
  const b0 = tiffBuf[0];
  const b1 = tiffBuf[1];
  let littleEndian;
  if (b0 === 0x49 && b1 === 0x49) littleEndian = true;
  else if (b0 === 0x4d && b1 === 0x4d) littleEndian = false;
  else return 1;

  if (readUInt16(tiffBuf, 2, littleEndian) !== 0x002a) return 1;
  const ifd0Offset = readUInt32(tiffBuf, 4, littleEndian);
  if (ifd0Offset < 8 || ifd0Offset + 2 > tiffBuf.length) return 1;

  const entryCount = readUInt16(tiffBuf, ifd0Offset, littleEndian);
  for (let i = 0; i < entryCount; i++) {
    const entryOffset = ifd0Offset + 2 + i * 12;
    if (entryOffset + 12 > tiffBuf.length) break;
    const tag = readUInt16(tiffBuf, entryOffset, littleEndian);
    if (tag === 0x0112) {
      const val = readUInt16(tiffBuf, entryOffset + 8, littleEndian);
      return val >= 1 && val <= 8 ? val : 1;
    }
  }
  return 1;
}

const JPEG_EXIF_HEADER = Buffer.from('Exif\0\0', 'ascii');

function extractExifOrientationFromBuffer(headBuf) {
  if (!headBuf || headBuf.length < 12) return 1;

  // Raw TIFF file (II* or MM*)
  if (
    (headBuf[0] === 0x49 && headBuf[1] === 0x49) ||
    (headBuf[0] === 0x4d && headBuf[1] === 0x4d)
  ) {
    return extractTiffOrientationFromBuffer(headBuf);
  }

  // JPEG APP1 Exif segment inside headBuf
  if (headBuf[0] === 0xff && headBuf[1] === 0xd8) {
    let pos = 2;
    while (pos + 4 <= headBuf.length) {
      if (headBuf[pos] !== 0xff) break;
      while (pos + 1 < headBuf.length && headBuf[pos + 1] === 0xff) {
        pos += 1;
      }
      if (pos + 2 > headBuf.length) break;
      const marker = headBuf[pos + 1];
      pos += 2;
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (pos + 2 > headBuf.length) break;
      const segLen = headBuf.readUInt16BE(pos);
      if (segLen < 2 || pos + segLen > headBuf.length) break;
      const payloadStart = pos + 2;
      const payloadEnd = pos + segLen;
      if (
        marker === 0xe1 &&
        payloadEnd - payloadStart >= 14 &&
        headBuf
          .subarray(payloadStart, payloadStart + JPEG_EXIF_HEADER.length)
          .equals(JPEG_EXIF_HEADER)
      ) {
        const ori = extractTiffOrientationFromBuffer(
          headBuf.subarray(payloadStart + JPEG_EXIF_HEADER.length, payloadEnd)
        );
        if (ori !== 1) return ori;
      }
      pos += segLen;
    }
    return 1;
  }

  // Validated RIFF/WEBP chunk walk for EXIF chunk
  if (
    headBuf.length >= 12 &&
    headBuf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    headBuf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    let offset = 12;
    while (offset + 8 <= headBuf.length) {
      const chunkId = headBuf.subarray(offset, offset + 4).toString('ascii');
      const chunkSize = headBuf.readUInt32LE(offset + 4);
      const dataStart = offset + 8;
      const dataEnd = dataStart + chunkSize;
      if (dataEnd > headBuf.length) break;
      if (chunkId === 'EXIF' && chunkSize >= 8) {
        let tiffStart = dataStart;
        if (
          chunkSize >= 14 &&
          headBuf
            .subarray(dataStart, dataStart + JPEG_EXIF_HEADER.length)
            .equals(JPEG_EXIF_HEADER)
        ) {
          tiffStart = dataStart + JPEG_EXIF_HEADER.length;
        }
        const ori = extractTiffOrientationFromBuffer(
          headBuf.subarray(tiffStart, dataEnd)
        );
        if (ori !== 1) return ori;
      }
      offset = dataEnd + (chunkSize % 2);
    }
    return 1;
  }

  // Validated PNG chunk walk for eXIf chunk
  if (
    headBuf.length >= 16 &&
    headBuf.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    )
  ) {
    let offset = 8;
    while (offset + 12 <= headBuf.length) {
      const chunkLen = headBuf.readUInt32BE(offset);
      const chunkType = headBuf.subarray(offset + 4, offset + 8).toString('ascii');
      const dataStart = offset + 8;
      const dataEnd = dataStart + chunkLen;
      if (dataEnd + 4 > headBuf.length) break;
      if (chunkType === 'eXIf' && chunkLen >= 8) {
        const ori = extractTiffOrientationFromBuffer(
          headBuf.subarray(dataStart, dataEnd)
        );
        if (ori !== 1) return ori;
      }
      if (chunkType === 'IEND') break;
      offset = dataEnd + 4;
    }
    return 1;
  }

  return 1;
}

/**
 * Extracts all embedded <x:xmpmeta>...</x:xmpmeta> packets AND the EXIF IFD0
 * Orientation (1..8) from the original image file in a single head read.
 */
async function extractEmbeddedXmpAndOrientationFromFile(
  filePath,
  maxHeadBytes = FAST_HEAD_BYTES,
  maxTailBytes = FALLBACK_TAIL_BYTES
) {
  const handle = await fs.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    if (stat.size < 12) return { rawXml: null, orientation: 1 };

    const headSize = Math.min(stat.size, maxHeadBytes);
    const headBuf = Buffer.alloc(headSize);
    const headRead = await readExact(handle, headBuf, headSize, 0);
    if (headRead < 12) return { rawXml: null, orientation: 1 };
    const headSlice =
      headRead === headSize ? headBuf : headBuf.subarray(0, headRead);

    const orientation = extractExifOrientationFromBuffer(headSlice);

    if (headRead < 20) return { rawXml: null, orientation };

    // Fast path for JPEG: walk APP1 markers in memory and NEVER fall back to
    // reading megabytes of compressed image scan data when no XMP exists.
    if (headSlice[0] === 0xff && headSlice[1] === 0xd8) {
      const jpegPackets = await extractJpegXmpPackets(
        handle,
        stat.size,
        headSlice
      );
      return {
        rawXml:
          jpegPackets.length > 0
            ? Array.from(new Set(jpegPackets)).join('\n')
            : null,
        orientation,
      };
    }

    const foundPackets = extractPacketsFromBuffer(headSlice);
    if (foundPackets.length > 0) {
      return {
        rawXml: Array.from(new Set(foundPackets)).join('\n'),
        orientation,
      };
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
          return {
            rawXml: Array.from(new Set(tailPackets)).join('\n'),
            orientation,
          };
        }
      }
    }

    return { rawXml: null, orientation };
  } catch {
    return { rawXml: null, orientation: 1 };
  } finally {
    await handle.close();
  }
}

async function extractEmbeddedXmpFromFile(
  filePath,
  maxHeadBytes = FAST_HEAD_BYTES,
  maxTailBytes = FALLBACK_TAIL_BYTES
) {
  const { rawXml } = await extractEmbeddedXmpAndOrientationFromFile(
    filePath,
    maxHeadBytes,
    maxTailBytes
  );
  return rawXml;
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

function clamp01(n) {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function normalizeFaceRegion(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  const x = Number(raw.x);
  const y = Number(raw.y);
  const w = Number(raw.w);
  const h = Number(raw.h);
  if (
    !name ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(w) ||
    !Number.isFinite(h) ||
    w <= 0.002 ||
    h <= 0.002
  ) {
    return null;
  }
  const cw = clamp01(w);
  const ch = clamp01(h);
  const cx = clamp01(x);
  const cy = clamp01(y);
  return {
    name,
    x: Number(cx.toFixed(6)),
    y: Number(cy.toFixed(6)),
    w: Number(cw.toFixed(6)),
    h: Number(ch.toFixed(6)),
  };
}

function faceBoxIoU(a, b) {
  const ax1 = a.x - a.w / 2;
  const ay1 = a.y - a.h / 2;
  const ax2 = a.x + a.w / 2;
  const ay2 = a.y + a.h / 2;
  const bx1 = b.x - b.w / 2;
  const by1 = b.y - b.h / 2;
  const bx2 = b.x + b.w / 2;
  const by2 = b.y + b.h / 2;

  const ix = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1));
  const iy = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
  const inter = ix * iy;
  if (inter <= 0) return 0;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

function boxCenterContained(inner, outer) {
  return (
    inner.x >= outer.x - outer.w / 2 &&
    inner.x <= outer.x + outer.w / 2 &&
    inner.y >= outer.y - outer.h / 2 &&
    inner.y <= outer.y + outer.h / 2
  );
}

/**
 * Transform normalized center-based MWG-RS coords from raw sensor orientation
 * to EXIF auto-rotated display orientation (matches PiGallery2 MetadataLoader.mapFaces).
 */
function orientFaceRegionToDisplay(region, orientation = 1) {
  const ori = Number(orientation) || 1;
  if (ori <= 1 || ori > 8) return region;
  let { x, y, w, h } = region;
  if (ori > 4) {
    [x, y] = [y, x];
    [w, h] = [h, w];
  }
  if (ori === 2 || ori === 6) {
    x = 1 - x;
  } else if (ori === 3 || ori === 7) {
    x = 1 - x;
    y = 1 - y;
  } else if (ori === 4 || ori === 8) {
    y = 1 - y;
  }
  return {
    ...region,
    x: Number(clamp01(x).toFixed(6)),
    y: Number(clamp01(y).toFixed(6)),
    w: Number(clamp01(w).toFixed(6)),
    h: Number(clamp01(h).toFixed(6)),
  };
}

/**
 * Inverse transform of orientFaceRegionToDisplay: converts EXIF-oriented display
 * coords back to raw sensor orientation when updating an XMP file with tiff:Orientation > 1.
 */
function orientFaceRegionFromDisplayToRaw(region, orientation = 1) {
  const ori = Number(orientation) || 1;
  if (ori <= 1 || ori > 8) return region;
  let { x, y, w, h } = region;
  if (ori === 2 || ori === 6) {
    x = 1 - x;
  } else if (ori === 3 || ori === 7) {
    x = 1 - x;
    y = 1 - y;
  } else if (ori === 4 || ori === 8) {
    y = 1 - y;
  }
  if (ori > 4) {
    [x, y] = [y, x];
    [w, h] = [h, w];
  }
  return {
    ...region,
    x: Number(clamp01(x).toFixed(6)),
    y: Number(clamp01(y).toFixed(6)),
    w: Number(clamp01(w).toFixed(6)),
    h: Number(clamp01(h).toFixed(6)),
  };
}

function dedupeFaceRegions(regions) {
  const out = [];
  for (const raw of Array.isArray(regions) ? regions : []) {
    const norm = normalizeFaceRegion(raw);
    if (!norm) continue;
    const duplicate = out.some((existing) => {
      if (existing.name.toLowerCase() !== norm.name.toLowerCase()) return false;
      if (faceBoxIoU(existing, norm) >= 0.3) return true;
      return boxCenterContained(norm, existing) || boxCenterContained(existing, norm);
    });
    if (!duplicate) out.push(norm);
  }
  return out;
}

function extractTagAttrOrChild(block, prefixes, localName) {
  for (const p of prefixes) {
    const val = extractField(block, `${p}:${localName}`);
    if (val !== undefined) return val;
  }
  return undefined;
}

function extractRdfLiBlocks(xml) {
  const blocks = [];
  const tokenRe = /<(\/)?(?:[a-z0-9_-]+:)?li\b([^>]*)>/gi;
  let depth = 0;
  let startIdx = -1;
  let m;
  while ((m = tokenRe.exec(xml)) !== null) {
    const isClose = Boolean(m[1]);
    const attrs = m[2] || '';
    const isSelfClosing = !isClose && /\/\s*$/.test(attrs);
    if (isSelfClosing) {
      if (depth === 0) blocks.push(m[0]);
      continue;
    }
    if (!isClose) {
      if (depth === 0) startIdx = m.index;
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0 && startIdx !== -1) {
        blocks.push(xml.slice(startIdx, m.index + m[0].length));
        startIdx = -1;
      }
    }
  }
  return blocks;
}

function extractMwgFaceRegions(xml) {
  const mwgPrefixes = collectPrefixesForUri(xml, XMP_NS_URIS.mwgRs, [
    'mwg-rs',
  ]);
  const areaPrefixes = collectPrefixesForUri(xml, XMP_NS_URIS.stArea, [
    'stArea',
  ]);
  const dimPrefixes = collectPrefixesForUri(xml, XMP_NS_URIS.stDim, ['stDim']);

  const regionBlocks = [];
  for (const prefix of mwgPrefixes) {
    const escaped = escapeRegExp(`${prefix}:Regions`);
    const re = new RegExp(
      `<${escaped}(?:\\s[^>]*)?(?<!\\/)>([\\s\\S]*?)<\\/${escaped}>`,
      'gi'
    );
    let m;
    while ((m = re.exec(xml)) !== null) {
      regionBlocks.push(m[1]);
    }
  }

  let appliedToDimensions = null;
  const faceRegions = [];
  const nonFaceRegionItems = [];

  for (const regBlock of regionBlocks) {
    const dimW = Number(extractTagAttrOrChild(regBlock, dimPrefixes, 'w'));
    const dimH = Number(extractTagAttrOrChild(regBlock, dimPrefixes, 'h'));
    const dimUnit =
      extractTagAttrOrChild(regBlock, dimPrefixes, 'unit') || 'pixel';
    if (Number.isFinite(dimW) && dimW > 0 && Number.isFinite(dimH) && dimH > 0) {
      appliedToDimensions = { w: dimW, h: dimH, unit: dimUnit };
    }

    let listBody = regBlock;
    for (const prefix of mwgPrefixes) {
      const escaped = escapeRegExp(`${prefix}:RegionList`);
      const lm = regBlock.match(
        new RegExp(
          `<${escaped}(?:\\s[^>]*)?(?<!\\/)>([\\s\\S]*?)<\\/${escaped}>`,
          'i'
        )
      );
      if (lm) {
        listBody = lm[1];
        break;
      }
    }

    const liItems = extractRdfLiBlocks(listBody);
    for (const li of liItems) {
      const type = (
        extractTagAttrOrChild(li, mwgPrefixes, 'Type') || ''
      ).trim();
      const name = extractTagAttrOrChild(li, mwgPrefixes, 'Name');
      const isFace = !type || type.toLowerCase() === 'face';

      if (!isFace) {
        nonFaceRegionItems.push(li);
        continue;
      }

      const rawX = Number(extractTagAttrOrChild(li, areaPrefixes, 'x'));
      const rawY = Number(extractTagAttrOrChild(li, areaPrefixes, 'y'));
      const rawW = Number(extractTagAttrOrChild(li, areaPrefixes, 'w'));
      const rawH = Number(extractTagAttrOrChild(li, areaPrefixes, 'h'));
      const areaUnit = (
        extractTagAttrOrChild(li, areaPrefixes, 'unit') || 'normalized'
      ).toLowerCase();

      if (
        name &&
        Number.isFinite(rawX) &&
        Number.isFinite(rawY) &&
        Number.isFinite(rawW) &&
        Number.isFinite(rawH)
      ) {
        let x = rawX;
        let y = rawY;
        let w = rawW;
        let h = rawH;
        if (areaUnit === 'pixel') {
          if (
            !appliedToDimensions ||
            !(appliedToDimensions.w > 0 && appliedToDimensions.h > 0)
          ) {
            continue;
          }
          x /= appliedToDimensions.w;
          y /= appliedToDimensions.h;
          w /= appliedToDimensions.w;
          h /= appliedToDimensions.h;
        }
        const norm = normalizeFaceRegion({ name, x, y, w, h });
        if (norm) faceRegions.push(norm);
      }
    }
  }

  // Fallback read of Microsoft MPReg regions when no MWG-RS face regions exist
  if (faceRegions.length === 0) {
    const mpRegPrefixes = collectPrefixesForUri(xml, XMP_NS_URIS.mpReg, [
      'MPReg',
    ]);
    const mpPrefixes = collectPrefixesForUri(xml, XMP_NS_URIS.mp, ['MP']);
    for (const mpPrefix of mpPrefixes) {
      const escaped = escapeRegExp(`${mpPrefix}:RegionInfo`);
      const m = xml.match(
        new RegExp(
          `<${escaped}(?:\\s[^>]*)?(?<!\\/)>([\\s\\S]*?)<\\/${escaped}>`,
          'i'
        )
      );
      if (!m) continue;
      for (const li of extractRdfLiBlocks(m[1])) {
        const name = extractTagAttrOrChild(
          li,
          mpRegPrefixes,
          'PersonDisplayName'
        );
        const rectStr = extractTagAttrOrChild(li, mpRegPrefixes, 'Rectangle');
        if (!name || !rectStr) continue;
        const nums = rectStr.split(',').map((s) => Number(s.trim()));
        if (nums.length === 4 && nums.every(Number.isFinite)) {
          const [left, top, w, h] = nums;
          const norm = normalizeFaceRegion({
            name,
            x: left + w / 2,
            y: top + h / 2,
            w,
            h,
          });
          if (norm) faceRegions.push(norm);
        }
      }
    }
  }

  return {
    faceRegions: dedupeFaceRegions(faceRegions),
    nonFaceRegionItems,
    appliedToDimensions,
    hasFaceRegionSection: regionBlocks.length > 0,
  };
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
      faceRegions: [],
      nonFaceRegionItems: [],
      appliedToDimensions: null,
      hasFaceRegionSection: false,
      tiffOrientation: undefined,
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

  const pg2Prefixes = collectPrefixesForUri(xml, XMP_NS_URIS.pg2, ['pg2']);
  const xmpPrefixes = collectPrefixesForUri(xml, XMP_NS_URIS.xmp, ['xmp', 'xap']);

  const authoritativeKeywords =
    (extractFieldForPrefixes(xml, pg2Prefixes, 'AuthoritativeKeywords') || '').toLowerCase() ===
    'true';

  const ratingRaw = extractFieldForPrefixes(xml, xmpPrefixes, 'Rating');
  const msRatingRaw = extractFieldForPrefixes(xml, msPrefixes, 'Rating');
  const rawRatingNum =
    ratingRaw !== undefined && ratingRaw !== null && String(ratingRaw).trim() !== ''
      ? Number(ratingRaw)
      : NaN;
  const rejected = Number.isFinite(rawRatingNum) && Math.round(rawRatingNum) === -1;
  let rating = rejected ? 0 : normalizeStarRating(ratingRaw);
  if (rating === undefined && msRatingRaw !== undefined) {
    const msNum = Number(msRatingRaw);
    if (Number.isFinite(msNum)) {
      rating = microsoftRatingToStars(msNum);
    }
  }

  const facesParsed = extractMwgFaceRegions(xml);
  const tiffPrefixes = collectPrefixesForUri(xml, XMP_NS_URIS.tiff, ['tiff']);
  const rawOri = Number(
    extractFieldForPrefixes(xml, tiffPrefixes, 'Orientation')
  );
  const tiffOrientation =
    Number.isInteger(rawOri) && rawOri >= 1 && rawOri <= 8 ? rawOri : undefined;

  return {
    flatTags,
    hierarchicalTags,
    mergedTags: dedupeHierarchicalAndFlat(hierarchicalTags, flatTags, delimiter),
    hasKeywordSection,
    suppressedEmbeddedTags,
    authoritativeKeywords,
    rating,
    rejected,
    faceRegions: facesParsed.faceRegions,
    nonFaceRegionItems: facesParsed.nonFaceRegionItems,
    appliedToDimensions: facesParsed.appliedToDimensions,
    hasFaceRegionSection: facesParsed.hasFaceRegionSection,
    tiffOrientation,
    label: extractFieldForPrefixes(xml, xmpPrefixes, 'Label'),
    title: extractFieldForPrefixes(xml, dcPrefixes, 'title'),
    description: extractFieldForPrefixes(xml, dcPrefixes, 'description'),
    creatorTool: extractFieldForPrefixes(xml, xmpPrefixes, 'CreatorTool'),
    metadataDate: extractFieldForPrefixes(xml, xmpPrefixes, 'MetadataDate'),
    rawXml: xml,
  };
}

module.exports = {
  XMP_NS_URIS,
  collectPrefixesForUri,
  normalizeStarRating,
  starsToMicrosoftRating,
  microsoftRatingToStars,
  normalizeHierarchicalTag,
  getTagLeaf,
  toFlatKeywords,
  normalizeFaceRegion,
  faceBoxIoU,
  dedupeFaceRegions,
  orientFaceRegionToDisplay,
  orientFaceRegionFromDisplayToRaw,
  extractExifOrientationFromBuffer,
  extractEmbeddedXmpFromFile,
  extractEmbeddedXmpAndOrientationFromFile,
  dedupeHierarchicalAndFlat,
  parseXmpXml,
};

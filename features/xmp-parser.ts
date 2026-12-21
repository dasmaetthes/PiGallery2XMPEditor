import * as fs from 'fs/promises';

export interface ParsedXmpData {
  flatTags: string[];
  hierarchicalTags: string[];
  mergedTags: string[];
  hasKeywordSection: boolean;
  suppressedEmbeddedTags: string[];
  authoritativeKeywords: boolean;
  rating?: number;
  label?: string;
  title?: string;
  description?: string;
  creatorTool?: string;
  metadataDate?: string;
  rawXml: string | null;
}

const DEFAULT_DELIM = '|';

export function normalizeStarRating(
  value: number | string | null | undefined
): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return undefined;
  return Math.max(0, Math.min(5, Math.round(num)));
}

export function starsToMicrosoftRating(stars: number): number {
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

export function microsoftRatingToStars(msRating: number): number {
  if (!Number.isFinite(msRating) || msRating <= 0) return 0;
  if (msRating >= 87) return 5;
  if (msRating >= 63) return 4;
  if (msRating >= 38) return 3;
  if (msRating >= 13) return 2;
  return 1;
}

export function normalizeHierarchicalTag(
  raw: string,
  delimiter = DEFAULT_DELIM
): string {
  return raw
    .split(/[|/>]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .join(delimiter);
}

export function getTagLeaf(fullPath: string, delimiter = DEFAULT_DELIM): string {
  const parts = fullPath.split(delimiter);
  return parts[parts.length - 1] || fullPath;
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

function hasElement(xml: string, elementName: string): boolean {
  const escaped = elementName.replace(':', '\\:');
  return new RegExp(
    `<${escaped}(?:\\s[^>]*)?(?:\\/>|>[\\s\\S]*?<\\/${escaped}>)`,
    'i'
  ).test(xml);
}

function extractRdfItems(xml: string, elementName: string): string[] {
  const escaped = elementName.replace(':', '\\:');
  const blockRegex = new RegExp(
    `<${escaped}[^>]*>([\\s\\S]*?)<\\/${escaped}>`,
    'gi'
  );
  const items: string[] = [];
  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = blockRegex.exec(xml)) !== null) {
    const liRegex = /<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/gi;
    let match: RegExpExecArray | null;
    while ((match = liRegex.exec(blockMatch[1])) !== null) {
      const val = unescapeXml(match[1]);
      if (val) items.push(val);
    }
  }
  return items;
}

function extractField(xml: string, name: string): string | undefined {
  const escaped = name.replace(':', '\\:');
  const attr = xml.match(new RegExp(`${escaped}="([^"]*)"`, 'i'));
  if (attr && attr[1].trim()) {
    return unescapeXml(attr[1]);
  }
  const el = xml.match(
    new RegExp(`<${escaped}[^>]*>([\\s\\S]*?)<\\/${escaped}>`, 'i')
  );
  if (el) {
    const li = el[1].match(/<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/i);
    if (li && li[1].trim()) return unescapeXml(li[1]);
    const text = el[1].replace(/<[^>]+>/g, '').trim();
    if (text) return unescapeXml(text);
  }
  return undefined;
}

function sliceXmpPacket(text: string): string | null {
  const start = text.indexOf('<x:xmpmeta');
  if (start !== -1) {
    const end = text.indexOf('</x:xmpmeta>', start);
    if (end !== -1) {
      return text.slice(start, end + '</x:xmpmeta>'.length);
    }
  }
  const rdfStart = text.indexOf('<rdf:RDF');
  if (rdfStart !== -1) {
    const rdfEnd = text.indexOf('</rdf:RDF>', rdfStart);
    if (rdfEnd !== -1) {
      return text.slice(rdfStart, rdfEnd + '</rdf:RDF>'.length);
    }
  }
  return null;
}

/**
 * Extracts an embedded <x:xmpmeta>...</x:xmpmeta> packet from the head or tail
 * of the original image file (JPEG, TIFF, PNG, RAW, HEIC) without loading the full file into memory.
 */
export async function extractEmbeddedXmpFromFile(
  filePath: string,
  maxHeadBytes = 1024 * 1024,
  maxTailBytes = 512 * 1024
): Promise<string | null> {
  const handle = await fs.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    const headSize = Math.min(stat.size, maxHeadBytes);
    const headBuf = Buffer.alloc(headSize);
    await handle.read(headBuf, 0, headSize, 0);

    const foundInHead = sliceXmpPacket(headBuf.toString('utf8'));
    if (foundInHead) return foundInHead;

    if (stat.size > maxHeadBytes) {
      const tailSize = Math.min(stat.size - maxHeadBytes, maxTailBytes);
      const tailBuf = Buffer.alloc(tailSize);
      await handle.read(tailBuf, 0, tailSize, stat.size - tailSize);
      return sliceXmpPacket(tailBuf.toString('utf8'));
    }
    return null;
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}

export function dedupeHierarchicalAndFlat(
  hierarchicalTags: string[],
  flatTags: string[],
  delimiter = DEFAULT_DELIM
): string[] {
  const mergedSet = new Set<string>(
    hierarchicalTags
      .map((t) => normalizeHierarchicalTag(t, delimiter))
      .filter(Boolean)
  );
  const coveredLeaves = new Set(
    Array.from(mergedSet).map((t) => getTagLeaf(t, delimiter).toLowerCase())
  );

  for (const flat of flatTags) {
    const norm = normalizeHierarchicalTag(flat, delimiter);
    if (!norm) continue;
    if (norm.includes(delimiter) || !coveredLeaves.has(norm.toLowerCase())) {
      mergedSet.add(norm);
    }
  }
  return Array.from(mergedSet);
}

export function parseXmpXml(
  xml: string | null,
  delimiter = DEFAULT_DELIM
): ParsedXmpData {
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

  const flatTags = Array.from(
    new Set(extractRdfItems(xml, 'dc:subject').filter(Boolean))
  );
  const lrTags = extractRdfItems(xml, 'lr:hierarchicalSubject').map((t) =>
    normalizeHierarchicalTag(t, delimiter)
  );
  const dkTags = extractRdfItems(xml, 'digiKam:TagsList').map((t) =>
    normalizeHierarchicalTag(t, delimiter)
  );
  const msTags = extractRdfItems(xml, 'MicrosoftPhoto:LastKeywordXMP').map(
    (t) => normalizeHierarchicalTag(t, delimiter)
  );
  const mpTags = extractRdfItems(xml, 'mediapro:CatalogSets').map((t) =>
    normalizeHierarchicalTag(t, delimiter)
  );

  const hasKeywordSection =
    hasElement(xml, 'dc:subject') ||
    hasElement(xml, 'lr:hierarchicalSubject') ||
    hasElement(xml, 'digiKam:TagsList') ||
    hasElement(xml, 'MicrosoftPhoto:LastKeywordXMP') ||
    hasElement(xml, 'mediapro:CatalogSets');

  const hierarchicalTags = Array.from(
    new Set([...lrTags, ...dkTags, ...msTags, ...mpTags])
  ).filter(Boolean);

  const suppressedEmbeddedTags = Array.from(
    new Set(
      extractRdfItems(xml, 'pg2:SuppressedEmbeddedTags')
        .map((t) => normalizeHierarchicalTag(t, delimiter))
        .filter(Boolean)
    )
  );

  const authoritativeKeywords =
    extractField(xml, 'pg2:AuthoritativeKeywords')?.toLowerCase() === 'true';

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

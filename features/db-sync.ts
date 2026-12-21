import type { IExtensionObject } from 'pigallery2-extension-kit';
import type {
  ExtensionSession,
  IExtensionMediaRepository,
} from 'pigallery2-extension-kit/lib/backend/model/extension/IExtension';
import type { MediaEntity } from 'pigallery2-extension-kit/lib/backend/model/database/enitites/MediaEntity';
import type { RatingTypes } from 'pigallery2-extension-kit/lib/common/entities/MediaDTO';
import { XmpSidecarConfig } from '../config';
import { normalizeHierarchicalTag, normalizeStarRating } from './xmp-parser';

const TAXONOMY_PAGE_SIZE = 1000;
const TAXONOMY_MAX_PAGES = 20;

export function extractMediaKeywords(
  media: MediaEntity,
  delimiter: string
): string[] {
  const raw = media.metadata?.keywords;
  if (!Array.isArray(raw)) return [];
  return Array.from(
    new Set(
      raw
        .map((k) => normalizeHierarchicalTag(String(k), delimiter))
        .filter(Boolean)
    )
  );
}

export function extractMediaRating(media: MediaEntity): number | undefined {
  return normalizeStarRating(media.metadata?.rating);
}

/**
 * Syncs updated keywords and star rating immediately to the PiGallery2 DB via the
 * official projection-checked IExtensionMediaRepository.save() API, which also
 * automatically invalidates the affected directory cache.
 */
export async function syncMediaMetadataToDb(
  extension: IExtensionObject<XmpSidecarConfig>,
  repository: IExtensionMediaRepository,
  media: MediaEntity,
  keywords: string[],
  rating?: number
): Promise<void> {
  const cleanKeywords = Array.from(
    new Set(
      keywords
        .map((k) => k.replace(/,/g, ' ').trim())
        .filter(Boolean)
    )
  );

  media.metadata.keywords = cleanKeywords;

  if (rating !== undefined) {
    const normRating = normalizeStarRating(rating) ?? 0;
    media.metadata.rating = normRating as RatingTypes;
  }

  await repository.save(media);

  extension.Logger.info(
    `Synced PiGallery2 DB for "${media.name}": ${cleanKeywords.length} keywords${
      rating !== undefined ? `, rating: ${rating}★` : ''
    }`
  );
}

/**
 * Collects the tag taxonomy and usage counts across all media visible to the
 * requesting user's session (respecting allow/block lists and sharing projections).
 */
export async function collectGalleryTaxonomyForSession(
  extension: IExtensionObject<XmpSidecarConfig>,
  session: ExtensionSession
): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const delim = extension.config.getConfig().hierarchyDelimiter || '|';

  try {
    const repo = extension.gallery.getMediaRepository(session);
    for (let page = 0; page < TAXONOMY_MAX_PAGES; page++) {
      const batch = await repo.find(undefined, {
        skip: page * TAXONOMY_PAGE_SIZE,
        take: TAXONOMY_PAGE_SIZE,
      });
      if (batch.length === 0) break;

      for (const item of batch) {
        const keywords = extractMediaKeywords(item, delim);
        for (const tag of keywords) {
          counts.set(tag, (counts.get(tag) ?? 0) + 1);
        }
      }

      if (batch.length < TAXONOMY_PAGE_SIZE) break;
    }
  } catch (err) {
    extension.Logger.debug('Taxonomy lookup skipped:', err);
  }

  return counts;
}

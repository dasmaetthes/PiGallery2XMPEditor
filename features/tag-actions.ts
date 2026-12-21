import { ExtensionError, IExtensionObject } from 'pigallery2-extension-kit';
import type {
  ExtensionSession,
  IExtensionMediaRepository,
} from 'pigallery2-extension-kit/lib/backend/model/extension/IExtension';
import type { MediaEntity } from 'pigallery2-extension-kit/lib/backend/model/database/enitites/MediaEntity';
import { MediaDTOUtils } from 'pigallery2-extension-kit/lib/common/entities/MediaDTO';
import { UserRoles } from 'pigallery2-extension-kit/lib/common/entities/UserDTO';
import { XmpSidecarConfig } from '../config';
import { readPhotoXmp, writePhotoSidecarXmp } from './xmp-sidecar';
import { normalizeHierarchicalTag, normalizeStarRating } from './xmp-parser';
import {
  collectGalleryTaxonomyForSession,
  extractMediaKeywords,
  extractMediaRating,
  syncMediaMetadataToDb,
} from './db-sync';

export interface TagEditorSubmitData {
  tags: string[];
  newlyAdded?: string[];
  rating?: number;
}

interface TaxonomySummary {
  allTags: string[];
  lastFive: string[];
  counts: Record<string, number>;
}

const TAG_ICON_SVG = {
  items:
    '<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><circle cx="7" cy="7" r="1.5" fill="currentColor"/>',
  viewBox: '0 0 24 24',
};

let recentTagsHistory: string[] = [];

function recordRecentTags(tags: string[], delimiter: string): void {
  for (const raw of tags) {
    const norm = normalizeHierarchicalTag(raw, delimiter);
    if (!norm) continue;
    recentTagsHistory = [
      norm,
      ...recentTagsHistory.filter((t) => t !== norm),
    ].slice(0, 5);
  }
}

function getRelativeMediaPath(media: MediaEntity): string {
  const rawParts = media.directory
    ? [media.directory.path || '', media.directory.name || '', media.name]
    : [media.name];
  return rawParts
    .join('/')
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.')
    .join('/');
}

function parseSubmitPayload(raw: unknown): {
  tags: string[];
  newlyAdded: string[];
  rating?: number;
} {
  const obj =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const tags = Array.isArray(obj.tags) ? obj.tags.map(String) : [];
  const newlyAdded = Array.isArray(obj.newlyAdded)
    ? obj.newlyAdded.map(String)
    : tags;
  const rawRating =
    typeof obj.rating === 'number' || typeof obj.rating === 'string'
      ? obj.rating
      : undefined;
  const rating = normalizeStarRating(rawRating);
  return { tags, newlyAdded, rating };
}

async function collectGalleryTaxonomy(
  extension: IExtensionObject<XmpSidecarConfig>,
  session: ExtensionSession
): Promise<TaxonomySummary> {
  const counts = await collectGalleryTaxonomyForSession(extension, session);

  const sorted = Array.from(counts.entries()).sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return a[0].localeCompare(b[0]);
  });

  const lastFive = [...recentTagsHistory];
  for (const [tag] of sorted) {
    if (lastFive.length >= 5) break;
    if (!lastFive.includes(tag)) lastFive.push(tag);
  }

  return {
    allTags: sorted.map(([tag]) => tag),
    lastFive: lastFive.slice(0, 5),
    counts: Object.fromEntries(sorted),
  };
}

async function persistMetadataAndSyncDb(params: {
  extension: IExtensionObject<XmpSidecarConfig>;
  media: MediaEntity;
  repository: IExtensionMediaRepository;
  tags: string[];
  newlyAdded: string[];
  rating?: number;
}) {
  const { extension, media, repository, tags, newlyAdded, rating } = params;
  if (!MediaDTOUtils.isPhoto(media)) {
    throw new ExtensionError(400, 'XMP sidecar editing is supported for photos only.');
  }

  const config = extension.config.getConfig();
  const delim = config.hierarchyDelimiter || '|';
  const mediaPath = getRelativeMediaPath(media);
  const normalizedRating = normalizeStarRating(rating);

  recordRecentTags(newlyAdded, delim);

  const existingKeywords = extractMediaKeywords(media, delim);
  const existingRating = extractMediaRating(media);

  const updated = await writePhotoSidecarXmp(
    extension.paths.ImageFolder,
    mediaPath,
    tags,
    config,
    existingKeywords,
    normalizedRating,
    existingRating
  );

  let dbSynced = false;
  if (config.immediateDbSync) {
    await syncMediaMetadataToDb(
      extension,
      repository,
      media,
      updated.activeTags,
      normalizedRating !== undefined ? normalizedRating : updated.activeRating
    );
    dbSynced = true;
  }

  return { updated, dbSynced };
}

export const registerTagActions = (
  extension: IExtensionObject<XmpSidecarConfig>
): void => {
  const cfg = () => extension.config.getConfig();
  const minRole = cfg().minEditRole as unknown as UserRoles;

  // Read XMP metadata (embedded + companion sidecar) for a specific photo
  extension.RESTApi.get.mediaJsonResponse(
    ['/xmp/photo/*mediaPath'],
    minRole,
    false,
    async ({ media }) => {
      if (!MediaDTOUtils.isPhoto(media)) {
        throw new ExtensionError(400, 'XMP sidecar reading is supported for photos only.');
      }
      const config = cfg();
      const delim = config.hierarchyDelimiter || '|';
      const mediaPath = getRelativeMediaPath(media);

      const resolved = await readPhotoXmp(
        extension.paths.ImageFolder,
        mediaPath,
        config,
        extractMediaKeywords(media, delim),
        extractMediaRating(media)
      );

      return {
        originalPath: mediaPath,
        sidecarPath: resolved.sidecarPath,
        origin: resolved.origin,
        conflictStatus: resolved.conflictStatus,
        tags: resolved.activeTags,
        rating: resolved.activeRating ?? 0,
      };
    }
  );

  // Stream a gallery thumbnail for the tag editor popup preview
  extension.RESTApi.get.mediaRawResponse(
    ['/xmp/preview/*mediaPath'],
    minRole,
    async ({ media, session, res }) => {
      const mediaPath = getRelativeMediaPath(media);
      const thumbPath = await extension.gallery.getThumbnail(
        session,
        mediaPath,
        1080
      );
      res.sendFile(thumbPath);
    }
  );

  // Return known tags, usage counts, and Last 5 for the requesting user's session
  extension.RESTApi.get.jsonResponse(
    ['/xmp/taxonomy'],
    minRole,
    async ({ session }) => collectGalleryTaxonomy(extension, session)
  );

  // Write XMP sidecar directly via REST API (and sync DB via repository.save)
  extension.RESTApi.post.mediaJsonResponse(
    ['/xmp/photo/*mediaPath'],
    minRole,
    false,
    async ({ media, repository, session, body }) => {
      const { tags, newlyAdded, rating } = parseSubmitPayload(body);

      const { updated, dbSynced } = await persistMetadataAndSyncDb({
        extension,
        media,
        repository,
        tags,
        newlyAdded,
        rating,
      });

      return {
        saved: true,
        dbSynced,
        sidecarPath: updated.sidecarPath,
        origin: updated.origin,
        conflictStatus: updated.conflictStatus,
        tags: updated.activeTags,
        rating: updated.activeRating ?? 0,
        taxonomy: await collectGalleryTaxonomy(extension, session),
      };
    }
  );

  const popupEditorElement = extension.ui.addClientElement(
    'client/xmp-tag-editor.js',
    { minRole }
  );

  extension.ui.addAction<TagEditorSubmitData>({
    id: 'xmp-sidecar-tags',
    label: 'Edit tags & rating',
    svgIcon: TAG_ICON_SVG,
    target: 'media',
    placements: {
      mediaTile: {
        show: cfg().alwaysShowOverlayButton ? 'always' : 'hover',
      },
      infoPanel: { after: 'keywords' },
      lightbox: {},
    },
    when: {
      media: 'photo',
      minRole,
    },
    action: {
      element: popupEditorElement,
      after: 'reloadContent',
      invalidateDirectory: false,
      handler: async ({ media, data, repository }) => {
        const { tags, newlyAdded, rating } = parseSubmitPayload(data);
        await persistMetadataAndSyncDb({
          extension,
          media,
          repository,
          tags,
          newlyAdded,
          rating,
        });
      },
    },
  });
};

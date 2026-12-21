import * as path from 'path';
import { IExtensionObject } from 'pigallery2-extension-kit';
import type { RatingTypes } from 'pigallery2-extension-kit/lib/common/entities/MediaDTO';
import { XmpSidecarConfig } from '../config';
import { readPhotoXmp } from './xmp-sidecar';

export const registerMetadataHook = (
  extension: IExtensionObject<XmpSidecarConfig>
): void => {
  extension.events.gallery.MetadataLoader.loadPhotoMetadata.after(
    async ({ input, output }) => {
      try {
        const fullPath: string = input[0];
        const imageFolder = extension.paths.ImageFolder;
        const relPath = path.relative(imageFolder, fullPath);
        if (!relPath || relPath.startsWith('..')) {
          return output;
        }

        const nativeEmbeddedKeywords = Array.isArray(output.keywords)
          ? output.keywords.map(String)
          : [];
        const nativeEmbeddedRating =
          typeof output.rating === 'number' ? output.rating : undefined;

        const resolved = await readPhotoXmp(
          imageFolder,
          relPath,
          extension.config.getConfig(),
          nativeEmbeddedKeywords,
          nativeEmbeddedRating
        );

        if (resolved.sidecar.rawXml || resolved.activeTags.length > 0) {
          output.keywords = resolved.activeTags;
        }
        if (resolved.sidecar.rating !== undefined) {
          output.rating =
            resolved.sidecar.rating > 0
              ? (resolved.sidecar.rating as RatingTypes)
              : undefined;
        } else if (
          output.rating === undefined &&
          resolved.activeRating !== undefined &&
          resolved.activeRating > 0
        ) {
          output.rating = resolved.activeRating as RatingTypes;
        }
      } catch (err) {
        extension.Logger.warn(
          'Failed to reconcile XMP sidecar during indexing:',
          err
        );
      }
      return output;
    }
  );
};

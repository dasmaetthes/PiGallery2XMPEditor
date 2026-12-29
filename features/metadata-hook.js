'use strict';

const path = require('path');
const { readPhotoXmp } = require('./xmp-sidecar');
const { toFlatKeywords } = require('./xmp-parser');
const {
  scheduleTaxonomyCacheInvalidation,
  normalizedFacesToPiGalleryFaces,
  rememberHierarchicalTags,
} = require('./db-sync');

async function reconcileLoadedMetadata(extension, input, output, isVideo) {
  try {
    const fullPath = path.resolve(input[0]);
    const imageFolder = path.resolve(extension.paths.ImageFolder);
    const relPath = path.relative(imageFolder, fullPath);
    if (!relPath || relPath.startsWith('..') || path.isAbsolute(relPath)) {
      return output;
    }

    const nativeEmbeddedKeywords = Array.isArray(output.keywords)
      ? output.keywords.map(String)
      : [];
    const nativeEmbeddedRating =
      typeof output.rating === 'number' ? output.rating : undefined;

    const displayDims =
      output.size && output.size.width > 0 && output.size.height > 0
        ? { w: output.size.width, h: output.size.height, unit: 'pixel' }
        : null;

    const resolved = await readPhotoXmp(
      imageFolder,
      relPath,
      extension.config.getConfig(),
      nativeEmbeddedKeywords,
      nativeEmbeddedRating,
      displayDims
    );

    rememberHierarchicalTags(resolved.activeTags, '|');

    const sidecarHasKeywords = Boolean(
      resolved.sidecar.rawXml &&
        (resolved.sidecar.hasKeywordSection || resolved.sidecar.authoritativeKeywords)
    );
    if (sidecarHasKeywords) {
      output.keywords = toFlatKeywords(resolved.activeTags, '|');
    } else if (
      nativeEmbeddedKeywords.length === 0 &&
      resolved.activeTags.length > 0
    ) {
      output.keywords = toFlatKeywords(resolved.activeTags, '|');
    }
    if (resolved.sidecar.rating !== undefined) {
      output.rating =
        resolved.sidecar.rating > 0 ? resolved.sidecar.rating : undefined;
    } else if (
      output.rating === undefined &&
      resolved.activeRating !== undefined &&
      resolved.activeRating > 0
    ) {
      output.rating = resolved.activeRating;
    }
    if (!isVideo && resolved.sidecar.hasFaceRegionSection) {
      const dims =
        output.size && output.size.width > 0 && output.size.height > 0
          ? { w: output.size.width, h: output.size.height }
          : resolved.appliedToDimensions;
      output.faces = normalizedFacesToPiGalleryFaces(
        resolved.activeFaceRegions,
        dims
      );
    }
  } catch (err) {
    extension.Logger.warn(
      'Failed to reconcile XMP sidecar during indexing:',
      err
    );
  }
  return output;
}

const registerMetadataHook = (extension) => {
  extension.events.gallery.MetadataLoader.loadPhotoMetadata.after(
    ({ input, output }) => reconcileLoadedMetadata(extension, input, output, false)
  );

  if (
    extension.events.gallery.MetadataLoader &&
    extension.events.gallery.MetadataLoader.loadVideoMetadata
  ) {
    extension.events.gallery.MetadataLoader.loadVideoMetadata.after(
      ({ input, output }) => reconcileLoadedMetadata(extension, input, output, true)
    );
  }

  if (
    extension.events.gallery.IndexingManager &&
    extension.events.gallery.IndexingManager.directoryIndexed
  ) {
    extension.events.gallery.IndexingManager.directoryIndexed.after(() => {
      scheduleTaxonomyCacheInvalidation();
    });
  }
};

module.exports = { registerMetadataHook };

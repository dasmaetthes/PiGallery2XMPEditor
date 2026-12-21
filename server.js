'use strict';

const { registerMetadataHook } = require('./features/metadata-hook');
const { registerTagActions } = require('./features/tag-actions');
const { diagnoseImageMount } = require('./features/xmp-sidecar');
const {
  resetTaxonomyCacheState,
  startBackgroundTaxonomyWarmup,
  stopAndFlushTaxonomyCaches,
} = require('./features/db-sync');

/**
 * PiGallery2 v4.0 Extension Entry Point (Zero-build, zero-dependency JavaScript)
 *
 * - Official Action API (extension.ui.addAction + addClientElement)
 * - Express 5 single-object-arg media & JSON routes
 * - Docker/NAS-safe atomic .xmp sidecar writes beside original photos
 * - Embedded-vs-sidecar conflict reconciliation (tags + 0-5 star rating)
 * - Projection-safe immediate PiGallery2 DB sync via repository.save(media)
 */
const init = async (extension) => {
  extension.Logger.info('Initializing XMP Sidecar Tags Extension (v4.0)...');

  resetTaxonomyCacheState();
  await diagnoseImageMount(extension);
  registerMetadataHook(extension);
  registerTagActions(extension);
  startBackgroundTaxonomyWarmup(extension);

  extension.Logger.info('XMP Sidecar Tags Extension loaded.');
};

const cleanUp = async (extension) => {
  await stopAndFlushTaxonomyCaches();
  extension.Logger.info('Unloading XMP Sidecar Tags Extension.');
};

module.exports = { init, cleanUp };

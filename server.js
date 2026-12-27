'use strict';

const { registerMetadataHook } = require('./features/metadata-hook');
const { registerTagActions } = require('./features/tag-actions');
const {
  clearEmbeddedXmpCache,
  diagnoseImageMount,
} = require('./features/xmp-sidecar');
const { clearTaxonomyCache } = require('./features/db-sync');
const { clearI18nCache } = require('./features/xliff-i18n');
const { FaceRecognitionEngine } = require('./features/face-engine');
const { version: EXTENSION_VERSION } = require('./package.json');

let faceEngine = null;

/**
 * PiGallery2 v4.0 Extension Entry Point
 *
 * - Official Action API (extension.ui.addAction + addClientElement)
 * - Express 5 single-object-arg media & JSON routes + Android REST API
 * - Docker/NAS-safe atomic .xmp sidecar writes beside original photos
 * - Embedded-vs-sidecar conflict reconciliation (tags, star rating, MWG-RS face regions)
 * - Projection-safe immediate PiGallery2 DB sync via repository.save(media)
 * - Opt-in local ONNX face detection & recognition (isolated low-priority worker + MediaJob)
 */
const init = async (extension) => {
  extension.Logger.info(
    `Initializing PiGallery2XMPEditor v${EXTENSION_VERSION}...`
  );

  try {
    await diagnoseImageMount(extension);
  } catch (err) {
    extension.Logger.warn(
      `Image mount diagnostic failed (continuing startup): ${(err && err.message) || err}`
    );
  }
  faceEngine = new FaceRecognitionEngine(extension);
  faceEngine.registerJob();

  registerMetadataHook(extension);
  registerTagActions(extension, { faceEngine });

  extension.Logger.info(
    `PiGallery2XMPEditor v${EXTENSION_VERSION} loaded.`
  );
};

const cleanUp = async (extension) => {
  if (faceEngine) {
    try {
      await faceEngine.stop();
    } catch (err) {
      extension.Logger.warn(
        `Error shutting down face recognition engine: ${err.message}`
      );
    }
    faceEngine = null;
  }
  clearTaxonomyCache();
  clearEmbeddedXmpCache();
  clearI18nCache();
  extension.Logger.info(
    `Unloading PiGallery2XMPEditor v${EXTENSION_VERSION}.`
  );
};

module.exports = { init, cleanUp, version: EXTENSION_VERSION };

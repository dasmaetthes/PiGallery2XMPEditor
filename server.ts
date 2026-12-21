import { IExtensionObject } from 'pigallery2-extension-kit';
import { XmpSidecarConfig } from './config';
import { registerMetadataHook } from './features/metadata-hook';
import { registerTagActions } from './features/tag-actions';
import { diagnoseImageMount } from './features/xmp-sidecar';

/**
 * PiGallery2 v4.0 Extension Entry Point
 *
 * - Official Action API (extension.ui.addAction + addClientElement)
 * - Express 5 single-object-arg REST callbacks
 * - Docker/NAS-safe atomic .xmp sidecar writes beside original photos
 * - Embedded-vs-sidecar conflict reconciliation (tags + 0-5 star rating)
 * - Immediate PiGallery2 TypeORM 1 DB sync + directory cache invalidation
 */
export const init = async (
  extension: IExtensionObject<XmpSidecarConfig>
): Promise<void> => {
  extension.Logger.info('Initializing XMP Sidecar Tags Extension (v4.0)...');

  await diagnoseImageMount(extension);
  registerMetadataHook(extension);
  registerTagActions(extension);

  extension.Logger.info('XMP Sidecar Tags Extension loaded.');
};

export const cleanUp = async (
  extension: IExtensionObject<XmpSidecarConfig>
): Promise<void> => {
  extension.Logger.info('Unloading XMP Sidecar Tags Extension.');
};

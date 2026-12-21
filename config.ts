import { ConfigProperty, SubConfigClass } from 'typeconfig/common';
import type { IExtensionConfigInit } from 'pigallery2-extension-kit/lib/backend/model/extension/IExtension';

/**
 * Matches PiGallery2's UserRoles numeric values without importing non-app packages
 * at runtime (PiGallery2 loads config.js before running npm install).
 */
export enum MinEditRole {
  User = 3,
  Admin = 4,
  Developer = 5,
}

export enum SidecarNamingMode {
  /** IMG_4821.jpg -> IMG_4821.jpg.xmp (digiKam / Darktable / PiGallery2 default) */
  Append = 'append',
  /** IMG_4821.jpg -> IMG_4821.xmp (Adobe Lightroom / Bridge) */
  ReplaceExtension = 'replace',
}

export enum XmpConflictStrategy {
  /**
   * Preserves all embedded image tags (XMP/IPTC) and merges them with the sidecar.
   * Explicitly removed embedded tags are tracked in pg2:SuppressedEmbeddedTags.
   */
  MergePreserveEmbedded = 'merge_preserve_embedded',
  /** Strict MWG rule: sidecar keywords override embedded keywords when present. */
  SidecarWins = 'sidecar_wins',
  /** Always unions embedded image tags and sidecar tags. */
  Union = 'union',
}

@SubConfigClass({ softReadonly: true })
export class XmpSidecarConfig {
  @ConfigProperty({
    type: SidecarNamingMode,
    description:
      'Sidecar naming for newly created files beside the original photo: "append" (photo.jpg.xmp, digiKam/Darktable) or "replace" (photo.xmp, Lightroom). Existing sidecars keep their filename.',
  })
  sidecarNaming: SidecarNamingMode = SidecarNamingMode.Append;

  @ConfigProperty({
    type: XmpConflictStrategy,
    description:
      'Conflict strategy between embedded image XMP/IPTC and companion sidecar (.xmp): "merge_preserve_embedded" (default), "sidecar_wins", or "union".',
  })
  conflictStrategy: XmpConflictStrategy =
    XmpConflictStrategy.MergePreserveEmbedded;

  @ConfigProperty({
    type: 'string',
    description:
      'Hierarchy delimiter used in lr:hierarchicalSubject (default: "|").',
  })
  hierarchyDelimiter: string = '|';

  @ConfigProperty({
    type: 'boolean',
    description:
      'Also write digiKam:TagsList (rdf:Seq with "/" delimiter) for digiKam/Exiv2 compatibility.',
  })
  writeDigiKamTagsList: boolean = true;

  @ConfigProperty({
    type: 'boolean',
    description:
      'Also write MicrosoftPhoto:LastKeywordXMP and MicrosoftPhoto:Rating for Windows/digiKam/ExifTool compatibility.',
  })
  writeMicrosoftPhotoKeywords: boolean = true;

  @ConfigProperty({
    type: 'boolean',
    description:
      'Sync updated keywords and star rating immediately to the PiGallery2 database on save.',
  })
  immediateDbSync: boolean = true;

  @ConfigProperty({
    type: 'boolean',
    description:
      'Resolve symlinks in the image directory (fs.realpath) so sidecars are always written next to the real file on NAS/host mounts.',
  })
  followSymlinks: boolean = true;

  @ConfigProperty({
    type: 'string',
    description:
      'Optional Docker override when /app/data/images stays read-only (:ro): path to a second :rw mount of the exact same NAS/source folder (e.g. "/app/data/images-rw"). Leave empty to write directly into /app/data/images.',
  })
  sourceWriteRootOverride: string = '';

  @ConfigProperty({
    type: 'boolean',
    description:
      'Show the official PiGallery2 overlay tag button permanently on media tiles (true) or only on hover (false).',
  })
  alwaysShowOverlayButton: boolean = true;

  @ConfigProperty({
    type: MinEditRole,
    description:
      'Minimum user role allowed to edit tags/ratings and write XMP sidecars (3 = User, 4 = Admin, 5 = Developer).',
  })
  minEditRole: MinEditRole = MinEditRole.Admin;
}

export const initConfig = (
  extension: IExtensionConfigInit<XmpSidecarConfig>
): void => {
  extension.setConfigTemplate(XmpSidecarConfig);
};

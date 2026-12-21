'use strict';

const { ConfigProperty, SubConfigClass } = require('typeconfig/common');

/**
 * Matches PiGallery2's UserRoles numeric values without importing non-app packages.
 * (PiGallery2 bundles typeconfig/common natively — zero npm install required.)
 */
const MinEditRole = {
  User: 3,
  3: 'User',
  Admin: 4,
  4: 'Admin',
  Developer: 5,
  5: 'Developer',
};

const SidecarNamingMode = {
  /** IMG_4821.jpg -> IMG_4821.jpg.xmp (digiKam / Darktable / PiGallery2 default) */
  Append: 'append',
  /** IMG_4821.jpg -> IMG_4821.xmp (Adobe Lightroom / Bridge) */
  ReplaceExtension: 'replace',
};

const XmpConflictStrategy = {
  /**
   * Preserves all embedded image tags (XMP/IPTC) and merges them with the sidecar.
   * Explicitly removed embedded tags are tracked in pg2:SuppressedEmbeddedTags.
   */
  MergePreserveEmbedded: 'merge_preserve_embedded',
  /** Strict MWG rule: sidecar keywords override embedded keywords when present. */
  SidecarWins: 'sidecar_wins',
  /** Always unions embedded image tags and sidecar tags. */
  Union: 'union',
};

function defineConfigProp(proto, key, options, designType) {
  if (typeof Reflect === 'object' && typeof Reflect.metadata === 'function') {
    Reflect.metadata('design:type', designType)(proto, key);
  }
  ConfigProperty(options)(proto, key);
}

class XmpSidecarConfig {
  sidecarNaming = SidecarNamingMode.Append;
  conflictStrategy = XmpConflictStrategy.MergePreserveEmbedded;
  hierarchyDelimiter = '|';
  writeDigiKamTagsList = true;
  writeMicrosoftPhotoKeywords = true;
  immediateDbSync = true;
  followSymlinks = true;
  sourceWriteRootOverride = '';
  alwaysShowOverlayButton = true;
  minEditRole = MinEditRole.Admin;
}

defineConfigProp(
  XmpSidecarConfig.prototype,
  'sidecarNaming',
  {
    type: SidecarNamingMode,
    description:
      'Sidecar naming for newly created files beside the original photo: "append" (photo.jpg.xmp, digiKam/Darktable) or "replace" (photo.xmp, Lightroom). Existing sidecars keep their filename.',
  },
  String
);

defineConfigProp(
  XmpSidecarConfig.prototype,
  'conflictStrategy',
  {
    type: XmpConflictStrategy,
    description:
      'Conflict strategy between embedded image XMP/IPTC and companion sidecar (.xmp): "merge_preserve_embedded" (default), "sidecar_wins", or "union".',
  },
  String
);

defineConfigProp(
  XmpSidecarConfig.prototype,
  'hierarchyDelimiter',
  {
    type: 'string',
    description:
      'Hierarchy delimiter used in lr:hierarchicalSubject (default: "|").',
  },
  String
);

defineConfigProp(
  XmpSidecarConfig.prototype,
  'writeDigiKamTagsList',
  {
    type: 'boolean',
    description:
      'Also write digiKam:TagsList (rdf:Seq with "/" delimiter) for digiKam/Exiv2 compatibility.',
  },
  Boolean
);

defineConfigProp(
  XmpSidecarConfig.prototype,
  'writeMicrosoftPhotoKeywords',
  {
    type: 'boolean',
    description:
      'Also write MicrosoftPhoto:LastKeywordXMP and MicrosoftPhoto:Rating for Windows/digiKam/ExifTool compatibility.',
  },
  Boolean
);

defineConfigProp(
  XmpSidecarConfig.prototype,
  'immediateDbSync',
  {
    type: 'boolean',
    description:
      'Sync updated keywords and star rating immediately to the PiGallery2 database on save.',
  },
  Boolean
);

defineConfigProp(
  XmpSidecarConfig.prototype,
  'followSymlinks',
  {
    type: 'boolean',
    description:
      'Resolve symlinks in the image directory (fs.realpath) so sidecars are always written next to the real file on NAS/host mounts.',
  },
  Boolean
);

defineConfigProp(
  XmpSidecarConfig.prototype,
  'sourceWriteRootOverride',
  {
    type: 'string',
    description:
      'Optional Docker override when /app/data/images stays read-only (:ro): path to a second :rw mount of the exact same NAS/source folder (e.g. "/app/data/images-rw"). Leave empty to write directly into /app/data/images.',
  },
  String
);

defineConfigProp(
  XmpSidecarConfig.prototype,
  'alwaysShowOverlayButton',
  {
    type: 'boolean',
    description:
      'Show the official PiGallery2 overlay tag button permanently on media tiles (true) or only on hover (false).',
  },
  Boolean
);

defineConfigProp(
  XmpSidecarConfig.prototype,
  'minEditRole',
  {
    type: MinEditRole,
    description:
      'Minimum user role allowed to edit tags/ratings and write XMP sidecars (3 = User, 4 = Admin, 5 = Developer).',
  },
  Number
);

const DecoratedXmpSidecarConfig =
  SubConfigClass({ softReadonly: true })(XmpSidecarConfig) || XmpSidecarConfig;

const initConfig = (extension) => {
  extension.setConfigTemplate(DecoratedXmpSidecarConfig);
};

module.exports = {
  MinEditRole,
  SidecarNamingMode,
  XmpConflictStrategy,
  XmpSidecarConfig: DecoratedXmpSidecarConfig,
  initConfig,
};

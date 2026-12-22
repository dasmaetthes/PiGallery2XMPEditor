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

/**
 * Standard TypeScript-compatible decorator helper matching PiGallery2's own
 * compiled JS extensions (e.g. smart-search-extension). Captures any returned
 * property descriptor and defines it on the prototype.
 */
function decorateProp(proto, key, options, designType) {
  if (typeof Reflect === 'object' && typeof Reflect.metadata === 'function') {
    const metaDesc = Reflect.metadata('design:type', designType)(proto, key);
    if (metaDesc) Object.defineProperty(proto, key, metaDesc);
  }
  const currentDesc = Object.getOwnPropertyDescriptor(proto, key);
  const nextDesc = ConfigProperty(options)(proto, key, currentDesc);
  if (nextDesc) {
    Object.defineProperty(proto, key, nextDesc);
  }
}

class XmpSidecarConfig {
  constructor() {
    this.sidecarNaming = SidecarNamingMode.Append;
    this.conflictStrategy = XmpConflictStrategy.MergePreserveEmbedded;
    this.immediateDbSync = true;
    this.alwaysShowOverlayButton = true;
    this.minEditRole = MinEditRole.Admin;
    this.enableFaceRecognition = false;
    this.detectNewFacesOnTaggedPhotos = false;
    this.faceMatchThreshold = 0.4;
    this.faceThreads = 2;
  }
}

decorateProp(
  XmpSidecarConfig.prototype,
  'sidecarNaming',
  {
    type: 'string',
    tags: {
      name: 'Sidecar filename mode',
      uiOptions: [SidecarNamingMode.Append, SidecarNamingMode.ReplaceExtension],
    },
    description:
      'Sidecar naming for newly created files beside the original photo: "append" (photo.jpg.xmp, digiKam/Darktable) or "replace" (photo.xmp, Lightroom). Existing sidecars keep their filename.',
  },
  String
);

decorateProp(
  XmpSidecarConfig.prototype,
  'conflictStrategy',
  {
    type: 'string',
    tags: {
      name: 'XMP conflict strategy',
      uiOptions: [
        XmpConflictStrategy.MergePreserveEmbedded,
        XmpConflictStrategy.SidecarWins,
        XmpConflictStrategy.Union,
      ],
    },
    description:
      'Conflict strategy between embedded image XMP/IPTC and companion sidecar (.xmp): "merge_preserve_embedded" (default), "sidecar_wins", or "union".',
  },
  String
);

decorateProp(
  XmpSidecarConfig.prototype,
  'immediateDbSync',
  {
    type: 'boolean',
    tags: { name: 'Immediate PiGallery2 DB sync' },
    description:
      'Sync updated keywords, star rating, and face regions immediately to the PiGallery2 database on save.',
  },
  Boolean
);

decorateProp(
  XmpSidecarConfig.prototype,
  'alwaysShowOverlayButton',
  {
    type: 'boolean',
    tags: { name: 'Always show tile edit button' },
    description:
      'Show the official PiGallery2 overlay tag button permanently on media tiles (true) or only on hover (false). Reload the extension (↻) or restart PiGallery2 after changing this setting.',
  },
  Boolean
);

decorateProp(
  XmpSidecarConfig.prototype,
  'minEditRole',
  {
    type: MinEditRole,
    tags: { name: 'Minimum role to edit' },
    description:
      'Minimum user role allowed to edit tags, ratings, and faces (3 = User, 4 = Admin).',
  },
  Number
);

decorateProp(
  XmpSidecarConfig.prototype,
  'enableFaceRecognition',
  {
    type: 'boolean',
    tags: { name: 'Enable face recognition' },
    description:
      'Enable local Raspberry Pi 4-friendly face detection & recognition (YuNet + SFace INT8 via ONNX). Off by default; requires a Debian/glibc PiGallery2 image and running the "Scan and Learn Faces" job. Always suggests first and only writes MWG-RS XMP face regions after user confirmation.',
  },
  Boolean
);

decorateProp(
  XmpSidecarConfig.prototype,
  'detectNewFacesOnTaggedPhotos',
  {
    type: 'boolean',
    tags: { name: 'Scan tagged photos for additional faces' },
    description:
      'When enabled, the "Scan and Learn Faces" job and "Face Review" page also detect and show remaining untagged faces on photos that already have one or more confirmed face regions.',
  },
  Boolean
);

decorateProp(
  XmpSidecarConfig.prototype,
  'faceMatchThreshold',
  {
    type: 'float',
    min: 0.2,
    max: 0.95,
    tags: { name: 'Face match threshold' },
    description:
      'Minimum cosine similarity (0.20–0.95, default 0.40) required to suggest a known person name for a detected face.',
  },
  Number
);

decorateProp(
  XmpSidecarConfig.prototype,
  'faceThreads',
  {
    type: 'unsignedInt',
    min: 1,
    max: 4,
    tags: { name: 'Face recognition CPU threads' },
    description:
      'CPU threads for the isolated ONNX face worker (1–4, default 2 — recommended for Raspberry Pi 4 to keep gallery browsing smooth).',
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

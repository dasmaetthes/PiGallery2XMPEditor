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

const TileOverlayButtonMode = {
  /** Always show the edit button on gallery media tiles. */
  Always: 'always',
  /** Show the edit button only when hovering over a gallery media tile. */
  Hover: 'hover',
  /** Hide the edit button on gallery media tiles (only show in the lightbox). */
  Never: 'never',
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
    this.reloadGalleryAfterSave = true;
    this.tileOverlayButtonMode = TileOverlayButtonMode.Always;
    this.tileStarOverlayMode = TileOverlayButtonMode.Always;
    this.minEditRole = MinEditRole.Admin;
    this.enableFaceRecognition = false;
    this.detectNewFacesOnTaggedPhotos = false;
    this.faceDetectionThreshold = 0.8;
    this.faceMatchThreshold = 0.54;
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
  'reloadGalleryAfterSave',
  {
    type: 'boolean',
    tags: { name: 'Reload gallery after save' },
    description:
      'Reload the current gallery folder after saving so PiGallery2 info panels update immediately (true), or close the editor instantly for fast consecutive tagging (false; PiGallery2 updates on next folder change or manual reload). Reload the extension (↻) or restart PiGallery2 after changing this setting.',
  },
  Boolean
);

decorateProp(
  XmpSidecarConfig.prototype,
  'tileOverlayButtonMode',
  {
    type: 'string',
    tags: {
      name: 'Tile overlay edit button',
      uiOptions: [
        TileOverlayButtonMode.Always,
        TileOverlayButtonMode.Hover,
        TileOverlayButtonMode.Never,
      ],
    },
    description:
      'Controls when the edit button appears on gallery media tiles: "always", "hover" (only on hover), or "never" (lightbox only). Reload the extension (↻) or restart PiGallery2 after changing this setting.',
  },
  String
);

decorateProp(
  XmpSidecarConfig.prototype,
  'tileStarOverlayMode',
  {
    type: 'string',
    tags: {
      name: 'Tile overlay star rating',
      uiOptions: [
        TileOverlayButtonMode.Always,
        TileOverlayButtonMode.Hover,
        TileOverlayButtonMode.Never,
      ],
    },
    description:
      'Controls when the star rating overlay (e.g. 3★) appears on rated gallery media tiles: "always", "hover" (only on hover), or "never". Reload the extension (↻) or restart PiGallery2 after changing this setting.',
  },
  String
);

decorateProp(
  XmpSidecarConfig.prototype,
  'minEditRole',
  {
    type: MinEditRole,
    tags: { name: 'Minimum role to edit' },
    description:
      'Minimum user role allowed to edit tags, ratings, and faces (3 = User, 4 = Admin). Reload the extension (↻) or restart PiGallery2 after changing this setting.',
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
  'faceDetectionThreshold',
  {
    type: 'float',
    min: 0.5,
    max: 0.98,
    tags: { name: 'Face detection confidence' },
    description:
      'Minimum detector confidence (0.50–0.98, default 0.80) required to accept a region as a real face. Increase (e.g. 0.85) to suppress non-face false positives on background objects; lower to detect smaller or angled faces. Takes effect immediately on pending review items and new scans.',
  },
  Number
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
      'Minimum cosine similarity (0.20–0.95, default 0.54) required to suggest a known person name for a detected face. Raise (e.g. 0.58) for stricter known-person matching with fewer wrong suggestions; lower slightly if real matches are missed.',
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
  TileOverlayButtonMode,
  XmpSidecarConfig: DecoratedXmpSidecarConfig,
  initConfig,
};

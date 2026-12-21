# PiGallery2XMPEditor

A zero-dependency PiGallery2 v4.0 extension for editing photo tags and star ratings directly in the gallery using non-destructive `.xmp` sidecar files. Original image files are never modified, changes sync immediately to the PiGallery2 database, and written sidecars stay compatible with digiKam, Lightroom, Darktable, and Windows while preserving existing XMP data.

## Installation

1. Extract the ZIP file (PiGallery2XMPEditor.zip from the repository root) into your PiGallery2 config/extensions/ folder (this creates extensions/PiGallery2XMPEditor/).
2. In PiGallery2, go to Settings → Extensions, click ↻, and enable it.
3. For Docker/NAS, ensure that /app/data/images is writable (:rw) (recreate the container after making changes to volumes), or set sourceWriteRootOverride.

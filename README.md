# PiGallery2 XMP Sidecar Tags & Ratings Extension (v4.0)

PiGallery2 v4.0 extension for non-destructive XMP sidecar tagging and 0–5 star ratings, built against `pigallery2-extension-kit ^4.0.0-rc.2`.

## PiGallery2 v4 Theme Integration (Light & Dark)

- Matches PiGallery2's default **`modern`** theme (Bootstrap 5.3.8) for both **Light** (`#ffffff`, `#f8f9fa`, `#e9ecef`, `#e4e4e7`, border `#d4d4d8`) and **Dark** (`#18181b`, `#1f1f23`, `#27272a`, `#2a2a2e`, border `#495057`) color modes.
- Inherits live CSS custom properties (`--bs-*`, `--item-background`, `--item-radius`, `--popover-border`, `--popover-shadow`, `--separator-color`, `--transition-easing`) across the Shadow DOM boundary so `classic` and custom user themes work automatically.
- Synchronizes `data-bs-theme` live via `MutationObserver` on `<html>` (cross-browser support including Firefox).
- Localized in **German** (when PiGallery2 locale starts with `de`) and **English** by default.

## Standards & Compatibility (Lightroom, digiKam, Darktable, Windows, ExifTool)

- **Keywords**:
  - `dc:subject` (`rdf:Bag`) — flat keywords (MWG / IPTC / Lightroom / digiKam / PiGallery2)
  - `lr:hierarchicalSubject` (`rdf:Bag`, `|` delimiter) — Adobe Lightroom / Bridge / Darktable / digiKam
  - `digiKam:TagsList` (`rdf:Seq`, `/` delimiter) — digiKam / Exiv2
  - `MicrosoftPhoto:LastKeywordXMP` (`rdf:Bag`, `/` delimiter) — Windows / digiKam / ExifTool
- **Star Ratings (0–5)**:
  - `xmp:Rating` (`0`–`5`) & `MicrosoftPhoto:Rating` (`0`, `1`, `25`, `50`, `75`, `99`)
- **Surgical RDF Patching**: Existing sidecars (e.g. Lightroom `crs:*` develop settings, Darktable history, MWG face regions, labels) are patched in-place without losing foreign XMP fields.
- **Sidecar Filename**: Automatically detects and updates existing `photo.jpg.xmp` or `photo.xmp` sidecars beside the original image.

## Embedded XMP vs. Sidecar Conflict Resolution

Original images are never modified:
1. Embedded image XMP and PiGallery2 IPTC/EXIF keywords/ratings are read and reconciled with any sidecar.
2. Develop-only sidecars (no keyword section) preserve all embedded image tags.
3. Explicitly removed embedded tags are recorded in `pg2:SuppressedEmbeddedTags` so they are not resurrected on re-index while remaining transparent to Lightroom and digiKam.

## Immediate PiGallery2 Database Sync

On **Save**, the extension:
1. Atomically writes the `.xmp` sidecar directly next to the original photo, and
2. Updates `media.metadata.keywords` and `media.metadata.rating` immediately via PiGallery2's official projection-checked `IExtensionMediaRepository.save(media)` API (which automatically invalidates the affected directory cache).

## Docker & NAS Mounts (SMB/CIFS & NFS)

- Resolves symlinks (`followSymlinks: true`) via `fs.realpath` so sidecars land next to the real file on NAS mounts.
- Writes temp files in the same directory (no cross-device `EXDEV`), tolerates unsupported `fsync` on CIFS/FUSE, and retries SMB overwrite locks safely.
- **Option A (Recommended)**: Mount your NAS folder read-write at `/app/data/images:rw`.
- **Option B (`:ro` images)**: Keep `/app/data/images:ro`, add a second writable mount of the same NAS folder (e.g. `/app/data/images-rw:rw`), and set `sourceWriteRootOverride` in the extension settings.

## Installation in PiGallery2 v4.0+

1. Copy the `pigallery2-xmp-sidecar-tags` folder into PiGallery2's extensions directory:
   ```bash
   /pigallery2/data/config/extensions/pigallery2-xmp-sidecar-tags/
   ```
2. Install dependencies and compile server + client bundles:
   ```bash
   cd /pigallery2/data/config/extensions/pigallery2-xmp-sidecar-tags
   npm install
   npm run build
   ```
3. Reload extensions (or restart PiGallery2) and enable **pigallery2-xmp-sidecar-tags** in **Settings → Extensions**.

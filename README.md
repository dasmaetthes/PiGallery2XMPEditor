# PiGallery2XMPEditor
A PiGallery2 extension for editing metadata and optional local face recognition extension for PiGallery2. You can already install it directly through PiGallery2’s official extension installation method.

### What it does:
**Non-destructive XMP editing:** 
Edit tags, star ratings, and face regions directly in PiGallery2. Original files are never modified—changes are written to .xmp sidecars (compatible with Lightroom, digiKam, and Darktable) and synced immediately to the PiGallery2 database.

**Optional local face recognition:** 
Uses lightweight ONNX models (YuNet + SFace) in an isolated low-priority worker tuned for Raspberry Pi 4 (requires a Debian/glibc-based PiGallery2 Docker image) to learn from your existing tagged faces and detect new ones.

**Batch Face Review UI:** 
Includes a dedicated Face Review page to review suggested matches by person or grouped unknown faces—confirm, reassign, or dismiss in batches with a confirm-first workflow (nothing is ever written to .xmp automatically).

Feel free to install it, test it out, review the code, and share any feedback, bug reports, or ideas!

## Installation

### Option 1: Official PiGallery2 Extension Manager (Recommended)

1. In PiGallery2, open **Settings → Extensions**.
2. Install **PiGallery2XMPEditor** through PiGallery2's built-in extension manager and enable it.

### Option 2: Manual Installation (`main.zip`)

1. Extract `main.zip` into your PiGallery2 `config/extensions/` folder (this creates `extensions/PiGallery2XMPEditor/`).
2. In PiGallery2, go to **Settings → Extensions**, click **↻**, and enable **PiGallery2XMPEditor**.

> **Important (Docker / NAS — required for all installation methods):**
> PiGallery2's default Docker examples mount the images folder as read-only (`:ro`). To save `.xmp` sidecar files, change your images volume mount from `:ro` to `:rw` (e.g., `/path/to/images:/app/data/images:rw`) and recreate the container so the change takes effect.

## Optional Local Face Recognition

Face recognition is **off by default** (`enableFaceRecognition = false`) so the extension adds zero CPU/RAM or model-download overhead unless you opt in.

- **Architecture**: Runs in an isolated low-priority worker process (`onnxruntime-node` + PiGallery2's built-in `sharp`) using compact OpenCV Zoo ONNX models (**YuNet** ~230 KB + **SFace INT8** ~9.9 MB), automatically downloaded & SHA-256 verified into `data/models/` on first job run. The worker auto-shuts down after 60 seconds of inactivity to keep Raspberry Pi 4 RAM free.
- **Docker requirement**: Like `pigallery2-smart-search-extension`, `onnxruntime-node` requires a **Debian/glibc-based** PiGallery2 Docker image (Alpine Linux / musl is detected gracefully without affecting tag or rating editing).
- **How to enable & use**:
  1. In **Settings → Extensions → PiGallery2XMPEditor**, turn on **Enable face recognition** (`enableFaceRecognition`) and optionally adjust **Face match threshold** (default `0.40`) and **Face recognition CPU threads** (default `2` for Raspberry Pi 4), then save settings.
  2. Run the PiGallery2 job **Scan and Learn Faces** (under **Settings → Jobs**). It learns people from your existing XMP/DB face regions (and optionally scans for remaining untagged faces on already-tagged photos if you enable **Scan tagged photos for additional faces** / `detectNewFacesOnTaggedPhotos`) and detects unlabeled faces on remaining photos using cached 640px thumbnails.
  3. Open **Face Review** from PiGallery2's top navigation bar to see an overview of all known people with pending photo counts (e.g., *Michael — 5 new photos waiting for confirmation*) and grouped clusters of new unknown faces. Inside any group, select or deselect faces (Shift+click for ranges) to confirm, assign a different person name, or reject selected faces in one step without losing your selection.
  4. You can also open any photo in the XMP editor to review interactive face boxes (solid blue = confirmed, dashed amber = suggested match `Name · %`, dashed grey = unknown), click **Rescan faces** to scan the current photo at higher resolution (`1280px`) for additional faces, or click **+ Add face** to draw a new box manually.
  5. **Confirm-first guarantee**: Recognized faces are **never** written to `.xmp` sidecars automatically. Only confirmed face regions are saved as standard MWG-RS `mwg-rs:Regions` (compatible with Adobe Lightroom, digiKam, and PiGallery2) and synced immediately to PiGallery2's database (for videos, confirmed names are saved as searchable keywords alongside `.xmp` sidecar regions).

## Translations

PiGallery2XMPEditor uses the same **XLIFF 1.2 (`messages.<locale>.xlf`)** translation system as PiGallery2 itself (`translate/messages.en.xlf`, `translate/messages.de.xlf`). To add another language (for example French or Spanish), copy `translate/messages.en.xlf` to `translate/messages.fr.xlf` (or `messages.es.xlf`), translate the `<target>` entries, and reload the extension in PiGallery2 — both the UI and the navigation tab title update automatically.

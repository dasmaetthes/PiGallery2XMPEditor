# PiGallery2XMPEditor

A PiGallery2 v4.0 extension for editing photo tags, star ratings, and MWG-RS face regions directly in the gallery using non-destructive `.xmp` sidecar files, with optional local face detection & recognition (optimized for Raspberry Pi 4+) and a full REST API for mobile clients such as `pigallery2_android`. Original image files are never modified, changes sync immediately to the PiGallery2 database, and written sidecars stay compatible with Lightroom, digiKam, Darktable, and PiGallery2 while preserving existing XMP data.

## Installation

1. Extract the ZIP file (`PiGallery2XMPEditor.zip` from the repository root) into your PiGallery2 `config/extensions/` folder (this creates `extensions/PiGallery2XMPEditor/`).
2. In PiGallery2, go to **Settings → Extensions**, click **↻**, and enable it.
3. For Docker/NAS, ensure that `/app/data/images` is writable (`:rw`) (recreate the container after making changes to volumes), or set `sourceWriteRootOverride`.

## Optional Local Face Recognition (Raspberry Pi 4+)

Face recognition is **off by default** (`enableFaceRecognition = false`) so the extension adds zero CPU/RAM or model-download overhead unless you opt in.

- **Architecture**: Runs in an isolated low-priority worker process (`onnxruntime-node` + PiGallery2's built-in `sharp`) using compact OpenCV Zoo ONNX models (**YuNet** ~230 KB + **SFace INT8** ~9.9 MB), automatically downloaded & SHA-256 verified into `data/models/` on first job run. The worker auto-shuts down after 60 seconds of inactivity to keep Raspberry Pi 4 RAM free.
- **Docker requirement**: Like `pigallery2-smart-search-extension`, `onnxruntime-node` requires a **Debian/glibc-based** PiGallery2 Docker image (Alpine Linux / musl is detected gracefully without affecting tag or rating editing).
- **How to enable & use**:
  1. In **Settings → Extensions → PiGallery2XMPEditor**, turn on **Enable face recognition** (`enableFaceRecognition`) and optionally adjust **Face match threshold** (default `0.40`) and **Face recognition CPU threads** (default `2` for Raspberry Pi 4), then save settings.
  2. Run the PiGallery2 job **Scan and Learn Faces** (under **Settings → Jobs**). It learns people from your existing XMP/DB face regions (without adding new detections on photos that already have faces) and detects unlabeled faces on remaining photos using cached 640px thumbnails.
  3. Open **Face Review** (**Gesichter prüfen**) from PiGallery2's top navigation bar — or via the **Face Review** button inside the tag editor — to see an overview of all known people with pending photo counts (e.g., *Michael — 5 new photos waiting for confirmation*) and grouped clusters of new unknown faces. Confirm individual faces or entire batches with one click, reassign to another person, name a new person across all photos in an unknown cluster, or dismiss false detections.
  4. You can also open any photo in the XMP editor to review interactive face boxes (solid blue = confirmed, dashed amber = suggested match `Name · %`, dashed grey = unknown) or click **+ Add face** to draw a new box manually.
  5. **Confirm-first guarantee**: Recognized faces are **never** written to `.xmp` sidecars automatically. Only confirmed face regions are saved as standard MWG-RS `mwg-rs:Regions` (compatible with Adobe Lightroom, digiKam, and PiGallery2) and synced immediately to PiGallery2's database.

## Translations (`translate/*.xlf`)

PiGallery2XMPEditor uses the same **XLIFF 1.2 (`messages.<locale>.xlf`)** translation system as PiGallery2 itself (`translate/messages.en.xlf`, `translate/messages.de.xlf`). To add another language (for example French or Spanish), copy `translate/messages.en.xlf` to `translate/messages.fr.xlf` (or `messages.es.xlf`), translate the `<target>` entries, and reload the extension in PiGallery2 — both the UI and the navigation tab title update automatically.

## REST API (for Android / External Clients)

All endpoints are served under your PiGallery2 instance's extension base path:

`<serverUrl>/pgapi/extension/PiGallery2XMPEditor`

Authenticate using your standard PiGallery2 session cookie (from `POST /pgapi/user/login`). All endpoints enforce PiGallery2's user roles and session visibility projections, and responses follow PiGallery2's `{ "error": null, "result": ... }` JSON envelope.

| Method & Path | Role | Purpose |
| --- | --- | --- |
| `GET /xmp/capabilities` | Any signed-in user | Detect installation, API version, `canEdit`, `delimiter`, `supportsFaces`, `faceRecognitionEnabled`, and endpoints. |
| `GET /xmp/photo/<mediaPath>` | `minEditRole` | Read reconciled `tags`, `rating` (`0–5`), `origin`, `conflictStatus`, `folderTags`, and `faces` (`regions` + `suggestions`). |
| `POST` or `PUT /xmp/photo/<mediaPath>` | `minEditRole` | Update `tags` / `addTags` / `removeTags`, `rating`, and/or confirmed `faces` + `dismissFaceIds`. |
| `PUT` or `POST /xmp/rating/<mediaPath>` | `minEditRole` | Update star rating (`0–5`, `0` clears) without changing tags. |
| `GET /xmp/faces/<mediaPath>` | `minEditRole` | Read confirmed MWG-RS `regions` and dynamically matched ONNX `suggestions` for a photo. |
| `POST` or `PUT /xmp/faces/<mediaPath>` | `minEditRole` | Save confirmed MWG-RS `regions` (0..1 center-based `x, y, w, h`) and/or `dismissFaceIds`. |
| `GET /xmp/faces-review?person=&limit=` | `minEditRole` | Pending face confirmation overview: known people (`pendingCount`, `photoCount`, `items`), clustered unknown faces (`unknownClusters`), singletons (`unknownSingles`), and `knownPeople`. |
| `POST /xmp/faces-review/decide` | `minEditRole` | Batch confirm (`action: "confirm"` + `name`) or dismiss (`action: "dismiss"`) up to 100 pending faces across multiple photos in one call. |
| `GET /xmp/people?q=&limit=` | `minEditRole` | Search known people (`{ people: [{ name, count }] }`) for face name autocomplete. |
| `POST /xmp/batch` | `minEditRole` | Batch-edit tags and/or ratings on up to 100 photos (`items`: relative paths). |
| `GET /xmp/taxonomy?q=&limit=` | `minEditRole` | Fetch known tags (`allTags`, `lastFive`, `counts`, `complete`) with optional search & limit (`1–500`). |

### Example Payloads

```json
// POST /pgapi/extension/PiGallery2XMPEditor/xmp/photo/2025/trip/IMG_001.jpg
// Full replace:
{ "tags": ["Travel|Alps", "Summer"], "rating": 4 }

// Incremental update (preserves untouched tags/rating):
{ "addTags": ["Favorite"], "removeTags": ["Draft"] }

// PUT /pgapi/extension/PiGallery2XMPEditor/xmp/rating/2025/trip/IMG_001.jpg
{ "rating": 5 }

// PUT /pgapi/extension/PiGallery2XMPEditor/xmp/faces/2025/trip/IMG_001.jpg
// Coordinates use standard MWG-RS normalized center format (0..1):
{
  "regions": [
    { "id": "a1b2c3d4e5f60708", "name": "Alice", "x": 0.42, "y": 0.35, "w": 0.16, "h": 0.22 }
  ],
  "dismissFaceIds": ["9988776655443322"]
}

// POST /pgapi/extension/PiGallery2XMPEditor/xmp/faces-review/decide
{
  "decisions": [
    { "relativePath": "2025/trip/IMG_001.jpg", "id": "a1b2c3d4e5f60708", "action": "confirm", "name": "Michael" },
    { "relativePath": "2025/trip/IMG_002.jpg", "id": "1122334455667788", "action": "dismiss" }
  ]
}

// POST /pgapi/extension/PiGallery2XMPEditor/xmp/batch
{
  "items": ["2025/trip/IMG_001.jpg", "2025/trip/IMG_002.jpg"],
  "addTags": ["Holiday"],
  "removeTags": ["Unsorted"],
  "rating": 4
}
```

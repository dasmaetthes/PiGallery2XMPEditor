# PiGallery2XMPEditor

A zero-dependency PiGallery2 v4.0 extension for editing photo tags and star ratings directly in the gallery using non-destructive `.xmp` sidecar files. Original image files are never modified, changes sync immediately to the PiGallery2 database, and written sidecars stay compatible with digiKam, Lightroom and Darktable while preserving existing XMP data.

## Installation

1. Extract the ZIP file (PiGallery2XMPEditor.zip from the repository root) into your PiGallery2 config/extensions/ folder (this creates extensions/PiGallery2XMPEditor/).
2. In PiGallery2, go to Settings → Extensions, click ↻, and enable it.
3. For Docker/NAS, ensure that /app/data/images is writable (:rw) (recreate the container after making changes to volumes), or set sourceWriteRootOverride.

## REST API (for Android / External Clients)

All endpoints are served under your PiGallery2 instance's extension base path:

`<serverUrl>/pgapi/extension/PiGallery2XMPEditor`

Authenticate using your standard PiGallery2 session cookie (from `POST /pgapi/user/login`). All endpoints enforce PiGallery2's user roles and session visibility projections, and responses follow PiGallery2's `{ "error": null, "result": ... }` JSON envelope.

| Method & Path | Role | Purpose |
| --- | --- | --- |
| `GET /xmp/capabilities` | Any signed-in user | Detect installation, API version, `canEdit`, `delimiter`, and supported endpoints. |
| `GET /xmp/photo/<mediaPath>` | `minEditRole` | Read reconciled `tags`, `rating` (`0–5`), `origin`, `conflictStatus`, and sibling `folderTags`. |
| `POST` or `PUT /xmp/photo/<mediaPath>` | `minEditRole` | Replace `tags` and/or `rating`, or apply incremental `addTags` / `removeTags`. |
| `PUT` or `POST /xmp/rating/<mediaPath>` | `minEditRole` | Update star rating (`0–5`, `0` clears) without changing tags. |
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

// POST /pgapi/extension/PiGallery2XMPEditor/xmp/batch
{
  "items": ["2025/trip/IMG_001.jpg", "2025/trip/IMG_002.jpg"],
  "addTags": ["Holiday"],
  "removeTags": ["Unsorted"],
  "rating": 4
}
```

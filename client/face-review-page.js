/**
 * PiGallery2XMPEditor Extension Page (face-review-page)
 *
 * Implements PiGallery2 v4.0 UIPageElement for reviewing and confirming newly
 * detected faces grouped by known person (e.g. "Michael · 5 neue Fotos") plus
 * clustered & individual unknown faces.
 *
 * - Native PiGallery2 Bootstrap 5.3.8 light & dark theme tokens (live MutationObserver)
 * - German (when locale starts with "de") and English
 * - Zero server image-cropping CPU overhead (CSS face-crop viewport + full-photo toggle)
 * - Confirm-first: only writes standard MWG-RS XMP sidecars & syncs DB on explicit action
 * - Strictly DOM/textContent rendering (zero innerHTML with user data)
 */
/**
 * Default English fallback messages (matches translate/messages.en.xlf).
 * At runtime, PiGallery2XMPEditor loads `translate/messages.<locale>.xlf`
 * via `/xmp/i18n?locale=<locale>` (and caches it per locale in localStorage),
 * using the exact same XLIFF 1.2 format as PiGallery2 (`messages.<lang>.xlf`).
 */
const DEFAULT_MESSAGES = {
    'faceReview.title': 'Face Review',
    'faceReview.knownSuggestion.one': '{count} known suggestion',
    'faceReview.knownSuggestion.other': '{count} known suggestions',
    'faceReview.unknownFace.one': '{count} unknown face',
    'faceReview.unknownFace.other': '{count} unknown faces',
    'faceReview.allCaughtUp': 'All caught up',
    'faceReview.refreshBtn': 'Refresh',
    'faceReview.loading': 'Loading pending faces…',
    'faceReview.disabledTitle': 'Face recognition is disabled',
    'faceReview.disabledHint': 'Turn on "Enable face recognition" under Settings → Extensions → PiGallery2XMPEditor, save settings, and run the "Scan and Learn Faces" job.',
    'faceReview.emptyTitle': 'No faces waiting for confirmation',
    'faceReview.emptyHint': 'All detected faces have been reviewed. Run the "Scan and Learn Faces" job under Settings → Jobs to scan new photos.',
    'faceReview.sectionKnown': 'Known people waiting for confirmation ({count})',
    'faceReview.sectionUnknown': 'New unknown faces ({count})',
    'faceReview.waitingPhotos.one': '{count} new photo waiting',
    'faceReview.waitingPhotos.other': '{count} new photos waiting',
    'faceReview.confirmedTotal': '{count} confirmed',
    'faceReview.clusterTitle': 'Unknown person #{index}',
    'faceReview.clusterCount': '{count} similar photos',
    'faceReview.singlesTitle': 'Individual unknown faces',
    'faceReview.singlesCount.one': '{count} unassigned face',
    'faceReview.singlesCount.other': '{count} unassigned faces',
    'faceReview.backBtn': '← Overview',
    'faceReview.confirmAllPerson': 'Confirm all {count} as "{name}"',
    'faceReview.confirmOne': '✓ Confirm',
    'faceReview.otherPerson': 'Other person',
    'faceReview.dismissOne': 'Dismiss',
    'faceReview.assignBtn': 'Assign',
    'faceReview.personPlaceholder': 'Type or pick a person…',
    'faceReview.createNewPerson': '+ New person: "{name}"',
    'faceReview.clusterAssignBtn': 'Assign & confirm selected ({count})',
    'faceReview.clusterDismissAll': 'Dismiss all',
    'faceReview.showFullPhoto': 'Full photo',
    'faceReview.showFaceCrop': 'Face crop',
    'faceReview.toastConfirmed.one': 'Saved 1 face as "{name}"',
    'faceReview.toastConfirmed.other': 'Saved {count} faces as "{name}"',
    'faceReview.toastDismissed.one': 'Dismissed 1 suggestion',
    'faceReview.toastDismissed.other': 'Dismissed {count} suggestions',
    'faceReview.toastError': 'Action failed',
    'faceReview.selectFaceAria': 'Select for batch action',
    'faceReview.batchModeBtn': 'Batch tagging',
    'faceReview.batchExitBtn': '← Overview',
    'faceReview.batchTitle': 'Batch face tagging',
    'faceReview.batchScopeUnknown': 'Unrecognized ({count})',
    'faceReview.batchScopeAll': 'All pending ({count})',
    'faceReview.batchMediaAll': 'All ({count})',
    'faceReview.batchMediaPhotos': 'Photos ({count})',
    'faceReview.batchMediaVideos': 'Videos ({count})',
    'faceReview.batchGroupFaces': 'Faces grid',
    'faceReview.batchGroupFiles': 'By photo / video',
    'faceReview.batchFilterPlaceholder': 'Filter by filename or folder…',
    'faceReview.batchSelectAll': 'Select all ({count})',
    'faceReview.batchClearSelection': 'Clear',
    'faceReview.batchSelectionSummary': '{faces} selected · {files} files',
    'faceReview.batchQuickPickLabel': 'Quick pick:',
    'faceReview.batchAssignBtn': 'Assign & confirm ({count})',
    'faceReview.batchDismissBtn': 'Dismiss ({count})',
    'faceReview.batchEmptyFilter': 'No pending faces match the current filter.',
    'faceReview.batchHint': 'Click faces (Shift+click for range) or select whole photos/videos, then assign a name.',
    'faceReview.videoTag': 'Video',
    'faceReview.fileFaceCount.one': '{count} face',
    'faceReview.fileFaceCount.other': '{count} faces',
    'faceReview.selectFileAria': 'Select all faces in {name}',
};

const I18N_CACHE_PREFIX = 'pg2_xmp_i18n_v1_';
const memoryCatalogCache = new Map();

function resolveLocale(ctxLocale) {
    return String(
        ctxLocale ||
            document.documentElement.lang ||
            navigator.language ||
            'en'
    )
        .trim()
        .toLowerCase();
}

function readCachedCatalog(locale) {
    if (memoryCatalogCache.has(locale)) {
        return memoryCatalogCache.get(locale);
    }
    try {
        const raw = localStorage.getItem(I18N_CACHE_PREFIX + locale);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
                memoryCatalogCache.set(locale, parsed);
                return parsed;
            }
        }
    }
    catch {
        // Ignore restricted storage
    }
    return null;
}

function writeCachedCatalog(locale, messages) {
    memoryCatalogCache.set(locale, messages);
    try {
        localStorage.setItem(I18N_CACHE_PREFIX + locale, JSON.stringify(messages));
    }
    catch {
        // Ignore restricted storage
    }
}

function formatMessage(template, vars) {
    if (!vars)
        return template;
    return String(template).replace(/\{(\w+)\}/g, (_, k) =>
        Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : `{${k}}`
    );
}

function detectThemeMode() {
    const attr = document.documentElement.getAttribute('data-bs-theme');
    return attr === 'dark' ? 'dark' : 'light';
}

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className)
        node.className = className;
    if (text !== undefined)
        node.textContent = text;
    return node;
}

function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
}

function fileNameOf(relPath) {
    const parts = String(relPath || '').split('/');
    return parts[parts.length - 1] || relPath;
}

function folderOf(relPath) {
    const parts = String(relPath || '').split('/');
    if (parts.length <= 1)
        return '';
    return parts.slice(0, -1).join('/');
}

/**
 * Position an <img> inside a square/rectangular crop viewport so the normalized
 * center face box (x, y, w, h) fills ~62% of the viewport cleanly with zero
 * blank edges and zero server-side cropping CPU cost.
 */
function applyFaceCropLayout(img, viewport, box) {
    const natW = img.naturalWidth;
    const natH = img.naturalHeight;
    const viewW = viewport.clientWidth || 160;
    const viewH = viewport.clientHeight || 160;
    if (!natW || !natH || !viewW || !viewH)
        return;

    const facePxW = Math.max(4, (box.w || 0.2) * natW);
    const facePxH = Math.max(4, (box.h || 0.2) * natH);
    const desiredScale = Math.min(
        (viewW * 0.62) / facePxW,
        (viewH * 0.62) / facePxH
    );
    const coverScale = Math.max(viewW / natW, viewH / natH);
    const scale = Math.max(coverScale, Math.min(desiredScale, coverScale * 8));

    const drawW = natW * scale;
    const drawH = natH * scale;
    const cx = clamp(box.x ?? 0.5, 0, 1) * drawW;
    const cy = clamp(box.y ?? 0.5, 0, 1) * drawH;

    const left = clamp(viewW / 2 - cx, viewW - drawW, 0);
    const top = clamp(viewH / 2 - cy, viewH - drawH, 0);

    img.style.width = `${drawW}px`;
    img.style.height = `${drawH}px`;
    img.style.left = `${left}px`;
    img.style.top = `${top}px`;
    img.classList.add('ready');
}

const STYLES = `
:host {
  display: block;
  width: 100%;
  box-sizing: border-box;
  font-family: var(--bs-body-font-family, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif);
  font-size: var(--bs-body-font-size, 0.9rem);
  line-height: var(--bs-body-line-height, 1.45);
  color: var(--bs-body-color, #212529);
}

*, *::before, *::after {
  box-sizing: border-box;
}

[hidden] {
  display: none !important;
}

.review-page {
  --pg-bg: var(--bs-body-bg, #ffffff);
  --pg-surface: var(--bs-tertiary-bg, #f8f9fa);
  --pg-surface-2: var(--bs-secondary-bg, #e9ecef);
  --pg-photo-bg: var(--item-background, #e4e4e7);
  --pg-fg: var(--bs-body-color, #212529);
  --pg-fg-emphasis: var(--bs-emphasis-color, #000000);
  --pg-muted: var(--bs-secondary-color, rgba(33, 37, 41, 0.72));
  --pg-border: var(--bs-border-color, #d4d4d8);
  --pg-primary: var(--bs-primary, #0d6efd);
  --pg-primary-hover: #0b5ed7;
  --pg-pill-bg: var(--bs-primary-bg-subtle, #cfe2ff);
  --pg-pill-border: var(--bs-primary-border-subtle, #9ec5fe);
  --pg-pill-fg: var(--bs-primary-text-emphasis, #052c65);
  --pg-warn-bg: var(--bs-warning-bg-subtle, #fff3cd);
  --pg-warn-border: var(--bs-warning-border-subtle, #ffe69c);
  --pg-warn-fg: var(--bs-warning-text-emphasis, #664d03);
  --pg-star: var(--bs-warning, #ffc107);
  --pg-danger: var(--bs-danger, #dc3545);
  --pg-success: var(--bs-success, #198754);
  --pg-radius: var(--bs-border-radius, 0.375rem);
  --pg-item-radius: var(--item-radius, 0.5rem);
  --pg-row-hover: rgba(var(--bs-emphasis-color-rgb, 0, 0, 0), 0.05);
  --pg-ease: var(--transition-easing, cubic-bezier(0.2, 0.8, 0.2, 1));

  max-width: 1320px;
  margin: 0 auto;
  padding: 1.25rem 1rem 3rem;
  color: var(--pg-fg);
}

.review-page[data-bs-theme="dark"] {
  --pg-bg: var(--bs-body-bg, #18181b);
  --pg-surface: var(--bs-tertiary-bg, #1f1f23);
  --pg-surface-2: var(--bs-secondary-bg, #27272a);
  --pg-photo-bg: var(--item-background, #2a2a2e);
  --pg-fg: var(--bs-body-color, #dee2e6);
  --pg-fg-emphasis: var(--bs-emphasis-color, #ffffff);
  --pg-muted: var(--bs-secondary-color, rgba(222, 226, 230, 0.72));
  --pg-border: var(--bs-border-color, #495057);
  --pg-pill-bg: var(--bs-primary-bg-subtle, #031633);
  --pg-pill-border: var(--bs-primary-border-subtle, #084298);
  --pg-pill-fg: var(--bs-primary-text-emphasis, #6ea8fe);
  --pg-warn-bg: var(--bs-warning-bg-subtle, #332701);
  --pg-warn-border: var(--bs-warning-border-subtle, #997404);
  --pg-warn-fg: var(--bs-warning-text-emphasis, #ffda6a);
  --pg-row-hover: rgba(var(--bs-emphasis-color-rgb, 255, 255, 255), 0.06);
}

.header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 1.25rem;
  padding-bottom: 0.85rem;
  border-bottom: 1px solid var(--pg-border);
}

.header-left {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}

.header-title-row {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
}

.header h1 {
  margin: 0;
  font-size: 1.35rem;
  font-weight: 600;
  color: var(--pg-fg-emphasis);
}

.version-tag {
  font-size: 0.78rem;
  color: var(--pg-muted);
  opacity: 0.8;
  white-space: nowrap;
}

.subtitle {
  font-size: 0.85rem;
  color: var(--pg-muted);
}

.header-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
  border-radius: var(--pg-radius);
  padding: 0.42rem 0.85rem;
  font-family: inherit;
  font-size: 0.85rem;
  font-weight: 500;
  cursor: pointer;
  border: 1px solid var(--pg-border);
  background: var(--pg-surface);
  color: var(--pg-fg);
  transition: background-color 0.15s var(--pg-ease), border-color 0.15s var(--pg-ease), opacity 0.15s var(--pg-ease);
}

.btn:hover:not(:disabled) {
  background: var(--pg-surface-2);
  color: var(--pg-fg-emphasis);
}

.btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.btn-primary {
  background: var(--pg-primary);
  border-color: var(--pg-primary);
  color: #ffffff;
}

.btn-primary:hover:not(:disabled) {
  background: var(--pg-primary-hover);
  border-color: var(--pg-primary-hover);
  color: #ffffff;
}

.btn-success {
  background: var(--pg-success);
  border-color: var(--pg-success);
  color: #ffffff;
}

.btn-success:hover:not(:disabled) {
  filter: brightness(0.92);
  color: #ffffff;
}

.btn-danger-outline {
  background: transparent;
  border-color: var(--pg-danger);
  color: var(--pg-danger);
}

.btn-danger-outline:hover:not(:disabled) {
  background: rgba(220, 53, 69, 0.12);
  color: var(--pg-danger);
}

.btn-sm {
  padding: 0.28rem 0.6rem;
  font-size: 0.8rem;
}

.section {
  margin-bottom: 1.75rem;
}

.section-title {
  margin: 0 0 0.85rem;
  font-size: 1rem;
  font-weight: 600;
  color: var(--pg-fg-emphasis);
}

.alert-banner {
  padding: 0.75rem 1rem;
  border-radius: var(--pg-radius);
  border: 1px solid var(--pg-warn-border);
  background: var(--pg-warn-bg);
  color: var(--pg-warn-fg);
  margin-bottom: 1rem;
  font-size: 0.85rem;
}

.empty-state {
  text-align: center;
  padding: 3rem 1.25rem;
  border: 1px solid var(--pg-border);
  border-radius: var(--pg-item-radius);
  background: var(--pg-surface);
}

.empty-state h2 {
  margin: 0 0 0.45rem;
  font-size: 1.1rem;
  color: var(--pg-fg-emphasis);
}

.empty-state p {
  margin: 0;
  color: var(--pg-muted);
  max-width: 520px;
  margin-inline: auto;
}

/* Overview person cards (native Persons-style grid) */
.people-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 0.9rem;
}

.person-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 0.65rem;
  padding: 1rem 0.85rem;
  background: var(--pg-surface);
  border: 1px solid var(--pg-border);
  border-radius: var(--pg-item-radius);
  cursor: pointer;
  color: inherit;
  font-family: inherit;
  transition: transform 0.14s var(--pg-ease), border-color 0.14s var(--pg-ease), box-shadow 0.14s var(--pg-ease);
}

.person-card:hover {
  transform: translateY(-2px);
  border-color: var(--pg-primary);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.1);
}

.avatar-viewport {
  position: relative;
  width: 108px;
  height: 108px;
  border-radius: 50%;
  overflow: hidden;
  background: var(--pg-photo-bg);
  border: 2px solid var(--pg-border);
  flex-shrink: 0;
}

.avatar-viewport img,
.crop-viewport img {
  position: absolute;
  display: block;
  max-width: none;
  max-height: none;
  opacity: 0;
  transition: opacity 0.16s var(--pg-ease);
  pointer-events: none;
}

.avatar-viewport img.ready,
.crop-viewport img.ready {
  opacity: 1;
}

.collage-grid {
  display: grid;
  grid-template-columns: repeat(2, 52px);
  grid-template-rows: repeat(2, 52px);
  gap: 4px;
  width: 108px;
  height: 108px;
  flex-shrink: 0;
}

.collage-cell {
  position: relative;
  width: 52px;
  height: 52px;
  border-radius: 8px;
  overflow: hidden;
  background: var(--pg-photo-bg);
  border: 1px solid var(--pg-border);
}

.collage-cell img {
  position: absolute;
  display: block;
  max-width: none;
  max-height: none;
  opacity: 0;
  transition: opacity 0.16s var(--pg-ease);
}

.collage-cell img.ready {
  opacity: 1;
}

.person-name {
  font-size: 0.98rem;
  font-weight: 600;
  color: var(--pg-fg-emphasis);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.waiting-badge {
  display: inline-block;
  padding: 0.2rem 0.6rem;
  border-radius: 999px;
  font-size: 0.78rem;
  font-weight: 600;
  background: var(--pg-warn-bg);
  border: 1px solid var(--pg-warn-border);
  color: var(--pg-warn-fg);
}

.person-meta {
  font-size: 0.75rem;
  color: var(--pg-muted);
}

/* Detail / Confirmation view */
.detail-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.8rem 1rem;
  margin-bottom: 1rem;
  background: var(--pg-surface);
  border: 1px solid var(--pg-border);
  border-radius: var(--pg-item-radius);
}

.detail-bar-left {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
}

.detail-title {
  margin: 0;
  font-size: 1.1rem;
  font-weight: 600;
  color: var(--pg-fg-emphasis);
}

.cluster-assign-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 0.5rem;
  padding: 0.85rem 1rem;
  margin-bottom: 1rem;
  background: var(--pg-surface);
  border: 1px solid var(--pg-border);
  border-radius: var(--pg-item-radius);
}

.autocomplete-wrap {
  position: relative;
  flex: 1 1 120px;
  min-width: 0;
  max-width: 100%;
}

.cluster-assign-bar .autocomplete-wrap {
  flex: 1 1 220px;
}

.form-control {
  display: block;
  width: 100%;
  background: var(--pg-bg);
  border: 1px solid var(--pg-border);
  color: var(--pg-fg);
  border-radius: var(--pg-radius);
  padding: 0.4rem 0.65rem;
  font-family: inherit;
  font-size: 0.85rem;
}

.form-control:focus {
  outline: none;
  border-color: var(--pg-primary);
  box-shadow: 0 0 0 0.2rem rgba(13, 110, 253, 0.22);
}

.suggestions-list {
  position: absolute;
  left: 0;
  right: 0;
  top: calc(100% + 4px);
  z-index: 20;
  border: 1px solid var(--pg-border);
  border-radius: var(--pg-radius);
  background: var(--pg-bg);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
  overflow: hidden;
}

.suggestion-item {
  display: block;
  width: 100%;
  text-align: left;
  background: transparent;
  border: none;
  border-bottom: 1px solid var(--pg-border);
  color: var(--pg-fg);
  padding: 0.45rem 0.7rem;
  cursor: pointer;
  font-family: inherit;
  font-size: 0.82rem;
}

.suggestion-item:last-child {
  border-bottom: none;
}

.suggestion-item:hover {
  background: var(--pg-row-hover);
}

.suggestion-create {
  color: var(--pg-pill-fg);
  font-weight: 600;
}

.review-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(265px, 100%), 1fr));
  gap: 0.9rem;
}

.face-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  max-width: 100%;
  background: var(--pg-surface);
  border: 1px solid var(--pg-border);
  border-radius: var(--pg-item-radius);
  overflow: visible;
}

.face-card-media {
  position: relative;
  height: 210px;
  background: var(--pg-photo-bg);
  border-radius: var(--pg-item-radius) var(--pg-item-radius) 0 0;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}

.crop-viewport {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.full-photo-frame {
  position: relative;
  display: inline-flex;
  max-width: 100%;
  max-height: 100%;
  line-height: 0;
}

.full-photo-frame img {
  display: block;
  max-width: 100%;
  max-height: 210px;
  width: auto;
  height: auto;
  object-fit: contain;
}

.full-photo-box {
  position: absolute;
  border: 2px dashed var(--pg-star);
  border-radius: 3px;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.55);
  pointer-events: none;
}

.card-badge-top-left {
  position: absolute;
  top: 0.45rem;
  left: 0.45rem;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
}

.select-check {
  width: 1.1rem;
  height: 1.1rem;
  cursor: pointer;
  accent-color: var(--pg-primary);
}

.conf-pill {
  padding: 0.12rem 0.45rem;
  border-radius: 999px;
  font-size: 0.72rem;
  font-weight: 600;
  background: rgba(24, 24, 27, 0.78);
  color: #ffffff;
}

.view-toggle-btn {
  position: absolute;
  top: 0.45rem;
  right: 0.45rem;
  z-index: 3;
  padding: 0.16rem 0.45rem;
  border-radius: var(--pg-radius);
  border: 1px solid rgba(255, 255, 255, 0.25);
  background: rgba(24, 24, 27, 0.75);
  color: #ffffff;
  font-family: inherit;
  font-size: 0.72rem;
  cursor: pointer;
}

.view-toggle-btn:hover {
  background: rgba(24, 24, 27, 0.92);
}

.face-card-body {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  min-width: 0;
  padding: 0.65rem 0.75rem 0.75rem;
}

.photo-meta {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  min-width: 0;
}

.photo-filename {
  font-size: 0.82rem;
  font-weight: 600;
  color: var(--pg-fg-emphasis);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.photo-folder {
  font-size: 0.74rem;
  color: var(--pg-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  min-width: 0;
}

.card-actions .btn {
  flex: 1 1 auto;
  min-width: 0;
}

.inline-assign {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
  align-items: stretch;
  min-width: 0;
  width: 100%;
}

.inline-assign .btn {
  flex: 0 0 auto;
  white-space: nowrap;
}

.section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-bottom: 0.85rem;
}

.section-head .section-title {
  margin: 0;
}

.face-card.is-selectable {
  cursor: pointer;
  user-select: none;
}

.face-card.is-selectable:hover {
  border-color: var(--pg-primary);
}

.face-card.is-selected {
  border-color: var(--pg-primary);
  box-shadow: 0 0 0 2px rgba(13, 110, 253, 0.25);
  background: var(--pg-surface-2);
}

.photo-meta-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.4rem;
  min-width: 0;
}

.media-kind-label {
  flex: 0 0 auto;
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--pg-muted);
  text-transform: uppercase;
  letter-spacing: 0.03em;
}

.batch-controls {
  display: flex;
  flex-direction: column;
  gap: 0.65rem;
  padding: 0.85rem 1rem;
  margin-bottom: 1rem;
  background: var(--pg-surface);
  border: 1px solid var(--pg-border);
  border-radius: var(--pg-item-radius);
}

.batch-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.batch-row-split {
  justify-content: space-between;
}

.seg-group {
  display: inline-flex;
  flex-wrap: wrap;
  border: 1px solid var(--pg-border);
  border-radius: var(--pg-radius);
  overflow: hidden;
  background: var(--pg-bg);
}

.seg-btn {
  border: none;
  border-right: 1px solid var(--pg-border);
  background: transparent;
  color: var(--pg-fg);
  padding: 0.3rem 0.65rem;
  font-family: inherit;
  font-size: 0.8rem;
  font-weight: 500;
  cursor: pointer;
}

.seg-btn:last-child {
  border-right: none;
}

.seg-btn:hover:not(.active):not(:disabled) {
  background: var(--pg-surface-2);
}

.seg-btn.active {
  background: var(--pg-primary);
  color: #ffffff;
}

.seg-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.batch-filter-input {
  flex: 1 1 200px;
  min-width: 160px;
  max-width: 340px;
}

.batch-selection-info {
  font-size: 0.82rem;
  color: var(--pg-muted);
  font-variant-numeric: tabular-nums;
}

.batch-hint {
  font-size: 0.78rem;
  color: var(--pg-muted);
}

.quick-pick-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}

.quick-pick-label {
  font-size: 0.78rem;
  color: var(--pg-muted);
  margin-right: 0.15rem;
}

.quick-person-btn {
  border: 1px solid var(--pg-border);
  background: var(--pg-bg);
  color: var(--pg-fg);
  border-radius: var(--pg-radius);
  padding: 0.2rem 0.55rem;
  font-family: inherit;
  font-size: 0.78rem;
  font-weight: 500;
  cursor: pointer;
}

.quick-person-btn:hover:not(:disabled) {
  border-color: var(--pg-primary);
  color: var(--pg-fg-emphasis);
}

.quick-person-btn.active {
  background: var(--pg-pill-bg);
  border-color: var(--pg-pill-border);
  color: var(--pg-pill-fg);
}

.media-groups-list {
  display: flex;
  flex-direction: column;
  gap: 1.1rem;
}

.media-group-card {
  border: 1px solid var(--pg-border);
  border-radius: var(--pg-item-radius);
  background: var(--pg-bg);
  padding: 0.75rem 0.85rem 0.9rem;
}

.media-group-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding-bottom: 0.6rem;
  margin-bottom: 0.75rem;
  border-bottom: 1px solid var(--pg-border);
  cursor: pointer;
}

.media-group-left {
  display: flex;
  align-items: center;
  gap: 0.55rem;
  min-width: 0;
  flex: 1 1 auto;
}

.media-group-title {
  font-size: 0.88rem;
  font-weight: 600;
  color: var(--pg-fg-emphasis);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.media-group-meta {
  font-size: 0.78rem;
  color: var(--pg-muted);
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
`;

const TEMPLATE = `
<div class="review-page" id="review-root">
  <div class="header">
    <div class="header-left">
      <div class="header-title-row">
        <h1 id="page-title"></h1>
        <span class="version-tag" id="page-version" hidden></span>
      </div>
      <div class="subtitle" id="page-subtitle"></div>
    </div>
    <div class="header-actions">
      <button type="button" class="btn" id="batch-mode-btn" hidden></button>
      <button type="button" class="btn" id="refresh-btn"></button>
    </div>
  </div>
  <div id="problem-banner" class="alert-banner" hidden></div>
  <div id="content"></div>
</div>
`;

export default class FaceReviewPage {
    tag = 'pg2-xmp-face-review-page';
    template = TEMPLATE;
    styles = STYLES;
    ctx;
    env;
    locale = 'en';
    messages = { ...DEFAULT_MESSAGES };
    themeObserver = null;
    destroyed = false;
    loading = true;
    busy = false;
    data = null;
    // View state: { mode: 'overview' | 'person' | 'cluster' | 'singles' | 'batch' }
    view = { mode: 'overview' };
    selectedIds = new Set();
    fullPhotoIds = new Set();
    reassignOpenIds = new Set();
    batchScope = 'unknown'; // 'unknown' | 'all'
    batchMediaFilter = 'all'; // 'all' | 'photo' | 'video'
    batchGroupByMedia = false;
    batchQuery = '';
    batchPersonDraft = '';
    lastSelectedId = null;

    tr(key, vars) {
        const tmpl = this.messages[key] ?? DEFAULT_MESSAGES[key] ?? key;
        return formatMessage(tmpl, vars);
    }

    trCount(baseKey, count, vars) {
        const suffix = count === 1 ? '.one' : '.other';
        return this.tr(baseKey + suffix, { count, ...(vars || {}) });
    }

    formatSubtitle(matched, unknown) {
        const parts = [];
        if (matched > 0) {
            parts.push(this.trCount('faceReview.knownSuggestion', matched));
        }
        if (unknown > 0) {
            parts.push(this.trCount('faceReview.unknownFace', unknown));
        }
        return parts.length > 0 ? parts.join(' · ') : this.tr('faceReview.allCaughtUp');
    }

    renderHeaderLabels() {
        this.q('#page-title').textContent = this.tr('faceReview.title');
        const versionEl = this.q('#page-version');
        if (versionEl) {
            const ver = this.data?.extensionVersion;
            versionEl.hidden = !ver;
            if (ver) {
                versionEl.textContent = `v${ver}`;
            }
        }
        const batchBtn = this.q('#batch-mode-btn');
        if (batchBtn) {
            batchBtn.textContent =
                this.view.mode === 'batch'
                    ? this.tr('faceReview.batchExitBtn')
                    : this.tr('faceReview.batchModeBtn');
            batchBtn.classList.toggle('btn-primary', this.view.mode !== 'batch');
        }
        this.q('#refresh-btn').textContent = this.tr('faceReview.refreshBtn');
    }

    async loadLocaleCatalog() {
        try {
            const res = await this.ctx.api.getJson('/xmp/i18n', {
                locale: this.locale,
            });
            if (this.destroyed || !res || typeof res.messages !== 'object')
                return;
            this.messages = { ...DEFAULT_MESSAGES, ...res.messages };
            writeCachedCatalog(this.locale, this.messages);
            this.renderHeaderLabels();
            this.render();
        }
        catch {
            // Keep default/cached messages on transient network errors
        }
    }

    onInit(context, env) {
        this.ctx = context;
        this.env = env;
        this.destroyed = false;
        this.locale = resolveLocale(context.locale);
        const cached = readCachedCatalog(this.locale);
        if (cached) {
            this.messages = { ...DEFAULT_MESSAGES, ...cached };
        }
        this.syncTheme();
        this.themeObserver = new MutationObserver(() => this.syncTheme());
        this.themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['data-bs-theme'],
        });

        this.renderHeaderLabels();

        this.q('#batch-mode-btn').addEventListener('click', () => {
            this.lastSelectedId = null;
            if (this.view.mode === 'batch') {
                this.selectedIds.clear();
                this.view = { mode: 'overview' };
            }
            else {
                this.selectedIds.clear();
                this.view = { mode: 'batch' };
            }
            this.renderHeaderLabels();
            this.render();
        });
        this.q('#refresh-btn').addEventListener('click', () => {
            void this.loadReviewData();
        });

        void this.loadLocaleCatalog();
        void this.loadReviewData();
    }

    onChange(pageData) {
        const params = pageData?.params;
        if (!params)
            return;
        const person = params.get('person');
        const cluster = params.get('cluster');
        const mode = params.get('mode');
        this.lastSelectedId = null;
        if (person) {
            this.view = { mode: 'person', name: person };
        }
        else if (cluster) {
            this.view = { mode: 'cluster', clusterId: cluster };
        }
        else if (mode === 'singles') {
            this.selectedIds.clear();
            this.view = { mode: 'singles' };
        }
        else if (mode === 'batch') {
            this.selectedIds.clear();
            this.view = { mode: 'batch' };
        }
        else {
            this.view = { mode: 'overview' };
        }
        this.renderHeaderLabels();
        this.render();
    }

    onDestroy() {
        this.destroyed = true;
        this.themeObserver?.disconnect();
        this.themeObserver = null;
    }

    q(selector) {
        return this.env.root.querySelector(selector);
    }

    syncTheme() {
        const root = this.env?.root?.querySelector('#review-root');
        if (root) {
            root.setAttribute('data-bs-theme', detectThemeMode());
        }
    }

    async loadReviewData() {
        this.loading = true;
        this.render();
        try {
            const res = await this.ctx.api.getJson('/xmp/faces-review');
            if (this.destroyed)
                return;
            this.data = res;
            this.renderHeaderLabels();
            // If current person/cluster is now empty, return cleanly to overview
            if (this.view.mode === 'person') {
                const exists = (res.people || []).some((p) => p.name.toLowerCase() === this.view.name.toLowerCase());
                if (!exists)
                    this.view = { mode: 'overview' };
            }
            else if (this.view.mode === 'cluster') {
                const cluster = (res.unknownClusters || []).find((c) => c.clusterId === this.view.clusterId);
                if (!cluster) {
                    this.view = { mode: 'overview' };
                }
                else {
                    this.selectedIds = new Set(cluster.items.map((i) => i.id));
                }
            }
            else if (this.view.mode === 'singles') {
                if (!res.unknownSingles || res.unknownSingles.length === 0) {
                    this.view = { mode: 'overview' };
                }
            }
            else if (this.view.mode === 'batch') {
                if ((res.totalPending || 0) === 0) {
                    this.view = { mode: 'overview' };
                }
            }
        }
        catch (err) {
            if (!this.destroyed) {
                this.ctx.toast.error(err?.message || this.tr('faceReview.toastError'));
            }
        }
        finally {
            if (!this.destroyed) {
                this.loading = false;
                this.render();
            }
        }
    }

    async submitDecisions(decisions, toastName = null) {
        if (this.busy || !Array.isArray(decisions) || decisions.length === 0)
            return;
        this.busy = true;
        this.render();
        try {
            let totalConfirmed = 0;
            let totalDismissed = 0;
            const CHUNK_SIZE = 100;
            for (let i = 0; i < decisions.length; i += CHUNK_SIZE) {
                const chunk = decisions.slice(i, i + CHUNK_SIZE);
                const res = await this.ctx.api.postJson('/xmp/faces-review/decide', {
                    decisions: chunk,
                });
                if (this.destroyed)
                    return;
                totalConfirmed += Number(res.confirmed) || 0;
                totalDismissed += Number(res.dismissed) || 0;
            }
            this.selectedIds.clear();
            this.lastSelectedId = null;
            if (totalConfirmed > 0 && toastName) {
                this.ctx.toast.success(
                    this.trCount('faceReview.toastConfirmed', totalConfirmed, { name: toastName })
                );
            }
            else if (totalDismissed > 0) {
                this.ctx.toast.info(
                    this.trCount('faceReview.toastDismissed', totalDismissed)
                );
            }
            // Reload so newly confirmed prototypes immediately improve remaining suggestions!
            this.busy = false;
            await this.loadReviewData();
        }
        catch (err) {
            if (!this.destroyed) {
                this.busy = false;
                this.ctx.toast.error(err?.message || this.tr('faceReview.toastError'));
                this.render();
            }
        }
    }

    buildFaceCropElement(item, className) {
        const viewport = el('div', className);
        const img = document.createElement('img');
        img.alt = fileNameOf(item.relativePath);
        img.loading = 'lazy';
        img.decoding = 'async';
        img.addEventListener('load', () => {
            applyFaceCropLayout(img, viewport, item);
        });
        img.src = this.ctx.api.mediaUrl('/xmp/preview', item.relativePath);
        viewport.appendChild(img);
        return viewport;
    }

    buildPersonAutocomplete(initialValue, onSubmit, options = {}) {
        const submitOnPick = options.submitOnPick !== false;
        const wrap = el('div', 'autocomplete-wrap');
        const input = el('input', 'form-control');
        input.type = 'text';
        input.autocomplete = 'off';
        input.placeholder = this.tr('faceReview.personPlaceholder');
        input.value = initialValue || '';

        const listEl = el('div', 'suggestions-list');
        listEl.hidden = true;

        const chooseValue = (val) => {
            input.value = val;
            listEl.hidden = true;
            if (options.onInputChange) {
                options.onInputChange(val);
            }
            if (submitOnPick) {
                onSubmit(val);
            }
            else {
                input.focus();
            }
        };

        const renderList = () => {
            const q = input.value.trim().toLowerCase();
            const pool = this.data?.knownPeople || [];
            const matches = q
                ? [
                    ...pool.filter((p) => p.name.toLowerCase().startsWith(q)),
                    ...pool.filter((p) => !p.name.toLowerCase().startsWith(q) &&
                        p.name.toLowerCase().includes(q)),
                ].slice(0, 6)
                : pool.slice(0, 6);

            listEl.replaceChildren();
            if (!q && matches.length === 0) {
                listEl.hidden = true;
                return;
            }
            listEl.hidden = false;
            for (const p of matches) {
                const btn = el('button', 'suggestion-item', p.name);
                btn.type = 'button';
                btn.addEventListener('mousedown', (e) => {
                    e.preventDefault();
                    chooseValue(p.name);
                });
                listEl.appendChild(btn);
            }
            const trimmed = input.value.trim();
            const exact = trimmed &&
                matches.some((p) => p.name.toLowerCase() === trimmed.toLowerCase());
            if (trimmed && !exact) {
                const createBtn = el(
                    'button',
                    'suggestion-item suggestion-create',
                    this.tr('faceReview.createNewPerson', { name: trimmed })
                );
                createBtn.type = 'button';
                createBtn.addEventListener('mousedown', (e) => {
                    e.preventDefault();
                    chooseValue(trimmed);
                });
                listEl.appendChild(createBtn);
            }
        };

        input.addEventListener('focus', renderList);
        input.addEventListener('input', () => {
            if (options.onInputChange) {
                options.onInputChange(input.value);
            }
            renderList();
        });
        input.addEventListener('blur', () => {
            setTimeout(() => {
                listEl.hidden = true;
            }, 120);
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                const val = input.value.trim();
                if (val) {
                    listEl.hidden = true;
                    onSubmit(val);
                }
            }
            else if (e.key === 'Escape') {
                listEl.hidden = true;
            }
        });

        wrap.appendChild(input);
        wrap.appendChild(listEl);
        return { wrap, input };
    }

    render() {
        const subtitle = this.q('#page-subtitle');
        const problemBanner = this.q('#problem-banner');
        const batchBtn = this.q('#batch-mode-btn');
        const content = this.q('#content');
        this.renderHeaderLabels();
        this.q('#refresh-btn').disabled = this.loading || this.busy;
        content.replaceChildren();

        if (this.loading && !this.data) {
            if (batchBtn)
                batchBtn.hidden = true;
            subtitle.textContent = this.tr('faceReview.loading');
            problemBanner.hidden = true;
            content.appendChild(el('div', 'empty-state', this.tr('faceReview.loading')));
            return;
        }

        const data = this.data;
        if (!data || !data.enabled) {
            if (batchBtn)
                batchBtn.hidden = true;
            subtitle.textContent = this.tr('faceReview.disabledTitle');
            problemBanner.hidden = true;
            const box = el('div', 'empty-state');
            box.appendChild(el('h2', undefined, this.tr('faceReview.disabledTitle')));
            box.appendChild(el('p', undefined, this.tr('faceReview.disabledHint')));
            content.appendChild(box);
            return;
        }

        subtitle.textContent = this.formatSubtitle(
            data.totalMatchedPending || 0,
            data.totalUnknownPending || 0
        );
        if (batchBtn) {
            batchBtn.hidden = (data.totalPending || 0) === 0;
            batchBtn.disabled = this.busy;
        }
        if (data.problem) {
            problemBanner.hidden = false;
            problemBanner.textContent = data.problem;
        }
        else {
            problemBanner.hidden = true;
        }

        if ((data.totalPending || 0) === 0) {
            const box = el('div', 'empty-state');
            box.appendChild(el('h2', undefined, this.tr('faceReview.emptyTitle')));
            box.appendChild(el('p', undefined, this.tr('faceReview.emptyHint')));
            content.appendChild(box);
            return;
        }

        if (this.view.mode === 'person') {
            this.renderPersonDetail(content, this.view.name);
        }
        else if (this.view.mode === 'cluster') {
            this.renderClusterDetail(content, this.view.clusterId);
        }
        else if (this.view.mode === 'singles') {
            this.renderSinglesDetail(content);
        }
        else if (this.view.mode === 'batch') {
            this.renderBatchMode(content);
        }
        else {
            this.renderOverview(content);
        }
    }

    renderOverview(container) {
        const people = this.data.people || [];
        const clusters = this.data.unknownClusters || [];
        const singles = this.data.unknownSingles || [];

        if (people.length > 0) {
            const sec = el('section', 'section');
            sec.appendChild(
                el('h2', 'section-title', this.tr('faceReview.sectionKnown', { count: people.length }))
            );
            const grid = el('div', 'people-grid');
            for (const p of people) {
                const card = el('button', 'person-card');
                card.type = 'button';
                const sample = p.items[0];
                if (sample) {
                    card.appendChild(this.buildFaceCropElement(sample, 'avatar-viewport'));
                }
                card.appendChild(el('div', 'person-name', p.name));
                card.appendChild(
                    el(
                        'span',
                        'waiting-badge',
                        this.trCount('faceReview.waitingPhotos', p.photoCount || p.pendingCount)
                    )
                );
                if (p.confirmedCount > 0) {
                    card.appendChild(
                        el('div', 'person-meta', this.tr('faceReview.confirmedTotal', { count: p.confirmedCount }))
                    );
                }
                card.addEventListener('click', () => {
                    this.view = { mode: 'person', name: p.name };
                    this.reassignOpenIds.clear();
                    this.render();
                });
                grid.appendChild(card);
            }
            sec.appendChild(grid);
            container.appendChild(sec);
        }

        const totalUnknown = this.data.totalUnknownPending || 0;
        if (totalUnknown > 0) {
            const sec = el('section', 'section');
            const head = el('div', 'section-head');
            head.appendChild(
                el('h2', 'section-title', this.tr('faceReview.sectionUnknown', { count: totalUnknown }))
            );
            const batchShortcut = el('button', 'btn btn-sm', this.tr('faceReview.batchModeBtn'));
            batchShortcut.type = 'button';
            batchShortcut.addEventListener('click', () => {
                this.selectedIds.clear();
                this.lastSelectedId = null;
                this.view = { mode: 'batch' };
                this.render();
            });
            head.appendChild(batchShortcut);
            sec.appendChild(head);
            const grid = el('div', 'people-grid');

            clusters.forEach((cluster, idx) => {
                const card = el('button', 'person-card');
                card.type = 'button';
                const collage = el('div', 'collage-grid');
                for (const sample of cluster.items.slice(0, 4)) {
                    collage.appendChild(this.buildFaceCropElement(sample, 'collage-cell'));
                }
                card.appendChild(collage);
                card.appendChild(el('div', 'person-name', this.tr('faceReview.clusterTitle', { index: idx + 1 })));
                card.appendChild(
                    el('span', 'waiting-badge', this.tr('faceReview.clusterCount', { count: cluster.count }))
                );
                card.addEventListener('click', () => {
                    this.view = { mode: 'cluster', clusterId: cluster.clusterId };
                    this.selectedIds = new Set(cluster.items.map((i) => i.id));
                    this.lastSelectedId = null;
                    this.render();
                });
                grid.appendChild(card);
            });

            if (singles.length > 0) {
                const card = el('button', 'person-card');
                card.type = 'button';
                const collage = el('div', 'collage-grid');
                for (const sample of singles.slice(0, 4)) {
                    collage.appendChild(this.buildFaceCropElement(sample, 'collage-cell'));
                }
                card.appendChild(collage);
                card.appendChild(el('div', 'person-name', this.tr('faceReview.singlesTitle')));
                card.appendChild(
                    el('span', 'waiting-badge', this.trCount('faceReview.singlesCount', singles.length))
                );
                card.addEventListener('click', () => {
                    this.selectedIds.clear();
                    this.lastSelectedId = null;
                    this.view = { mode: 'singles' };
                    this.render();
                });
                grid.appendChild(card);
            }

            sec.appendChild(grid);
            container.appendChild(sec);
        }
    }

    renderReviewCard(item, options) {
        const card = el('div', 'face-card');
        if (options.selectable) {
            card.classList.add('is-selectable');
            if (this.selectedIds.has(item.id)) {
                card.classList.add('is-selected');
            }
        }
        const mediaWrap = el('div', 'face-card-media');
        const showFull = this.fullPhotoIds.has(item.id);

        if (showFull) {
            const frame = el('div', 'full-photo-frame');
            const img = document.createElement('img');
            img.alt = fileNameOf(item.relativePath);
            img.loading = 'lazy';
            img.src = this.ctx.api.mediaUrl('/xmp/preview', item.relativePath);
            const box = el('div', 'full-photo-box');
            box.style.left = `${clamp(item.x - item.w / 2, 0, 1) * 100}%`;
            box.style.top = `${clamp(item.y - item.h / 2, 0, 1) * 100}%`;
            box.style.width = `${clamp(item.w, 0, 1) * 100}%`;
            box.style.height = `${clamp(item.h, 0, 1) * 100}%`;
            frame.appendChild(img);
            frame.appendChild(box);
            mediaWrap.appendChild(frame);
        }
        else {
            mediaWrap.appendChild(this.buildFaceCropElement(item, 'crop-viewport'));
        }

        let cbEl = null;
        const applyToggleSelection = (shiftKey) => {
            const list = Array.isArray(options.visibleItems) ? options.visibleItems : null;
            const targetState = !this.selectedIds.has(item.id);
            if (shiftKey && list && this.lastSelectedId) {
                const startIdx = list.findIndex((x) => x.id === this.lastSelectedId);
                const endIdx = list.findIndex((x) => x.id === item.id);
                if (startIdx !== -1 && endIdx !== -1) {
                    const lo = Math.min(startIdx, endIdx);
                    const hi = Math.max(startIdx, endIdx);
                    for (let idx = lo; idx <= hi; idx++) {
                        const rangeItem = list[idx];
                        if (targetState)
                            this.selectedIds.add(rangeItem.id);
                        else
                            this.selectedIds.delete(rangeItem.id);
                    }
                    this.lastSelectedId = item.id;
                    if (options.onSelectionChange)
                        options.onSelectionChange();
                    return;
                }
            }
            if (targetState)
                this.selectedIds.add(item.id);
            else
                this.selectedIds.delete(item.id);
            this.lastSelectedId = item.id;
            if (cbEl)
                cbEl.checked = targetState;
            card.classList.toggle('is-selected', targetState);
            if (options.onSelectionChange)
                options.onSelectionChange();
        };

        const topLeft = el('div', 'card-badge-top-left');
        if (options.selectable) {
            const cb = document.createElement('input');
            cbEl = cb;
            cb.type = 'checkbox';
            cb.className = 'select-check';
            cb.checked = this.selectedIds.has(item.id);
            cb.setAttribute('aria-label', this.tr('faceReview.selectFaceAria'));
            cb.addEventListener('click', (e) => {
                e.stopPropagation();
                applyToggleSelection(e.shiftKey);
            });
            topLeft.appendChild(cb);
        }
        if (options.showConfidence && item.confidence > 0) {
            topLeft.appendChild(el('span', 'conf-pill', `${Math.round(item.confidence * 100)}%`));
        }
        if (topLeft.childElementCount > 0) {
            mediaWrap.appendChild(topLeft);
        }

        const toggleBtn = el(
            'button',
            'view-toggle-btn',
            showFull ? this.tr('faceReview.showFaceCrop') : this.tr('faceReview.showFullPhoto')
        );
        toggleBtn.type = 'button';
        toggleBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (this.fullPhotoIds.has(item.id))
                this.fullPhotoIds.delete(item.id);
            else
                this.fullPhotoIds.add(item.id);
            this.render();
        });
        mediaWrap.appendChild(toggleBtn);
        card.appendChild(mediaWrap);

        const body = el('div', 'face-card-body');
        const meta = el('div', 'photo-meta');
        const metaRow = el('div', 'photo-meta-row');
        const fname = el('div', 'photo-filename', fileNameOf(item.relativePath));
        fname.title = item.relativePath;
        metaRow.appendChild(fname);
        if (item.mediaType === 'video') {
            metaRow.appendChild(el('span', 'media-kind-label', this.tr('faceReview.videoTag')));
        }
        meta.appendChild(metaRow);
        const folder = folderOf(item.relativePath);
        if (folder) {
            meta.appendChild(el('div', 'photo-folder', folder));
        }
        body.appendChild(meta);

        if (options.selectable && options.clickCardToSelect) {
            card.addEventListener('click', (e) => {
                if (e.target && e.target.closest && e.target.closest('button, input'))
                    return;
                applyToggleSelection(e.shiftKey);
            });
        }

        if (options.compactBatchCard) {
            card.appendChild(body);
            return card;
        }
        if (options.suggestedName) {
            const actions = el('div', 'card-actions');
            const confirmBtn = el('button', 'btn btn-success btn-sm', this.tr('faceReview.confirmOne'));
            confirmBtn.type = 'button';
            confirmBtn.disabled = this.busy;
            confirmBtn.addEventListener('click', () => {
                void this.submitDecisions([
                    {
                        id: item.id,
                        relativePath: item.relativePath,
                        action: 'confirm',
                        name: options.suggestedName,
                    },
                ], options.suggestedName);
            });

            const otherBtn = el('button', 'btn btn-sm', this.tr('faceReview.otherPerson'));
            otherBtn.type = 'button';
            otherBtn.disabled = this.busy;
            otherBtn.addEventListener('click', () => {
                if (this.reassignOpenIds.has(item.id))
                    this.reassignOpenIds.delete(item.id);
                else
                    this.reassignOpenIds.add(item.id);
                this.render();
            });

            const dismissBtn = el('button', 'btn btn-danger-outline btn-sm', this.tr('faceReview.dismissOne'));
            dismissBtn.type = 'button';
            dismissBtn.disabled = this.busy;
            dismissBtn.addEventListener('click', () => {
                void this.submitDecisions([
                    {
                        id: item.id,
                        relativePath: item.relativePath,
                        action: 'dismiss',
                    },
                ]);
            });

            actions.appendChild(confirmBtn);
            actions.appendChild(otherBtn);
            actions.appendChild(dismissBtn);
            body.appendChild(actions);

            if (this.reassignOpenIds.has(item.id)) {
                const row = el('div', 'inline-assign');
                const { wrap, input } = this.buildPersonAutocomplete('', (picked) => {
                    void this.submitDecisions([
                        {
                            id: item.id,
                            relativePath: item.relativePath,
                            action: 'confirm',
                            name: picked,
                        },
                    ], picked);
                });
                const goBtn = el('button', 'btn btn-primary btn-sm', this.tr('faceReview.assignBtn'));
                goBtn.type = 'button';
                goBtn.disabled = this.busy;
                goBtn.addEventListener('click', () => {
                    const val = input.value.trim();
                    if (val) {
                        void this.submitDecisions([
                            {
                                id: item.id,
                                relativePath: item.relativePath,
                                action: 'confirm',
                                name: val,
                            },
                        ], val);
                    }
                });
                row.appendChild(wrap);
                row.appendChild(goBtn);
                body.appendChild(row);
            }
        }
        else {
            // Unknown face: direct person assignment + dismiss
            const row = el('div', 'inline-assign');
            const { wrap, input } = this.buildPersonAutocomplete('', (picked) => {
                void this.submitDecisions([
                    {
                        id: item.id,
                        relativePath: item.relativePath,
                        action: 'confirm',
                        name: picked,
                    },
                ], picked);
            });
            const goBtn = el('button', 'btn btn-primary btn-sm', this.tr('faceReview.assignBtn'));
            goBtn.type = 'button';
            goBtn.disabled = this.busy;
            goBtn.addEventListener('click', () => {
                const val = input.value.trim();
                if (val) {
                    void this.submitDecisions([
                        {
                            id: item.id,
                            relativePath: item.relativePath,
                            action: 'confirm',
                            name: val,
                        },
                    ], val);
                }
            });
            row.appendChild(wrap);
            row.appendChild(goBtn);
            body.appendChild(row);

            const dismissBtn = el('button', 'btn btn-danger-outline btn-sm', this.tr('faceReview.dismissOne'));
            dismissBtn.type = 'button';
            dismissBtn.disabled = this.busy;
            dismissBtn.addEventListener('click', () => {
                void this.submitDecisions([
                    {
                        id: item.id,
                        relativePath: item.relativePath,
                        action: 'dismiss',
                    },
                ]);
            });
            body.appendChild(dismissBtn);
        }

        card.appendChild(body);
        return card;
    }

    renderPersonDetail(container, personName) {
        const group = (this.data.people || []).find((p) => p.name.toLowerCase() === personName.toLowerCase());
        if (!group) {
            this.view = { mode: 'overview' };
            this.renderOverview(container);
            return;
        }

        const bar = el('div', 'detail-bar');
        const left = el('div', 'detail-bar-left');
        const backBtn = el('button', 'btn btn-sm', this.tr('faceReview.backBtn'));
        backBtn.type = 'button';
        backBtn.addEventListener('click', () => {
            this.view = { mode: 'overview' };
            this.render();
        });
        left.appendChild(backBtn);
        left.appendChild(
            el(
                'h2',
                'detail-title',
                `${group.name} · ${this.trCount('faceReview.waitingPhotos', group.photoCount || group.pendingCount)}`
            )
        );
        bar.appendChild(left);

        const confirmAllBtn = el(
            'button',
            'btn btn-primary',
            this.tr('faceReview.confirmAllPerson', { count: group.items.length, name: group.name })
        );
        confirmAllBtn.type = 'button';
        confirmAllBtn.disabled = this.busy;
        confirmAllBtn.addEventListener('click', () => {
            const batch = group.items.map((item) => ({
                id: item.id,
                relativePath: item.relativePath,
                action: 'confirm',
                name: group.name,
            }));
            void this.submitDecisions(batch, group.name);
        });
        bar.appendChild(confirmAllBtn);
        container.appendChild(bar);

        const grid = el('div', 'review-grid');
        for (const item of group.items) {
            grid.appendChild(this.renderReviewCard(item, {
                suggestedName: group.name,
                showConfidence: true,
                selectable: false,
            }));
        }
        container.appendChild(grid);
    }

    renderClusterDetail(container, clusterId) {
        const clusters = this.data.unknownClusters || [];
        const idx = clusters.findIndex((c) => c.clusterId === clusterId);
        const cluster = clusters[idx];
        if (!cluster) {
            this.view = { mode: 'overview' };
            this.renderOverview(container);
            return;
        }

        const bar = el('div', 'detail-bar');
        const left = el('div', 'detail-bar-left');
        const backBtn = el('button', 'btn btn-sm', this.tr('faceReview.backBtn'));
        backBtn.type = 'button';
        backBtn.addEventListener('click', () => {
            this.view = { mode: 'overview' };
            this.render();
        });
        left.appendChild(backBtn);
        left.appendChild(
            el(
                'h2',
                'detail-title',
                `${this.tr('faceReview.clusterTitle', { index: idx + 1 })} · ${this.tr('faceReview.clusterCount', { count: cluster.count })}`
            )
        );
        bar.appendChild(left);

        const barActions = el('div', 'header-actions');
        const selectAllBtn = el('button', 'btn btn-sm', this.tr('faceReview.batchSelectAll', { count: cluster.items.length }));
        selectAllBtn.type = 'button';
        selectAllBtn.disabled = this.busy;
        const clearBtn = el('button', 'btn btn-sm', this.tr('faceReview.batchClearSelection'));
        clearBtn.type = 'button';
        clearBtn.disabled = this.busy || this.selectedIds.size === 0;
        const dismissAllBtn = el('button', 'btn btn-danger-outline btn-sm', this.tr('faceReview.clusterDismissAll'));
        dismissAllBtn.type = 'button';
        dismissAllBtn.disabled = this.busy;
        dismissAllBtn.addEventListener('click', () => {
            const batch = cluster.items.map((i) => ({
                id: i.id,
                relativePath: i.relativePath,
                action: 'dismiss',
            }));
            void this.submitDecisions(batch);
        });
        barActions.appendChild(selectAllBtn);
        barActions.appendChild(clearBtn);
        barActions.appendChild(dismissAllBtn);
        bar.appendChild(barActions);
        container.appendChild(bar);

        // Batch assign bar for naming selected faces in one click
        const assignBar = el('div', 'cluster-assign-bar');
        const assignBtn = el(
            'button',
            'btn btn-primary',
            this.tr('faceReview.clusterAssignBtn', { count: this.selectedIds.size })
        );
        assignBtn.type = 'button';

        const doAssignSelected = (name) => {
            const clean = String(name || '').trim();
            if (!clean)
                return;
            const picked = cluster.items.filter((i) => this.selectedIds.has(i.id));
            if (picked.length === 0)
                return;
            const batch = picked.map((i) => ({
                id: i.id,
                relativePath: i.relativePath,
                action: 'confirm',
                name: clean,
            }));
            void this.submitDecisions(batch, clean);
        };

        const { wrap, input } = this.buildPersonAutocomplete('', (picked) => {
            doAssignSelected(picked);
        }, { submitOnPick: false });
        assignBtn.disabled = this.busy || this.selectedIds.size === 0;
        assignBtn.addEventListener('click', () => doAssignSelected(input.value));

        assignBar.appendChild(wrap);
        assignBar.appendChild(assignBtn);
        container.appendChild(assignBar);

        const grid = el('div', 'review-grid');
        const refreshBarCounts = () => {
            const count = cluster.items.filter((i) => this.selectedIds.has(i.id)).length;
            assignBtn.textContent = this.tr('faceReview.clusterAssignBtn', { count });
            assignBtn.disabled = this.busy || count === 0;
            clearBtn.disabled = this.busy || count === 0;
            for (const cardEl of grid.querySelectorAll('.face-card[data-face-id]')) {
                const fid = cardEl.getAttribute('data-face-id');
                const isSel = Boolean(fid && this.selectedIds.has(fid));
                cardEl.classList.toggle('is-selected', isSel);
                const cb = cardEl.querySelector('.select-check');
                if (cb)
                    cb.checked = isSel;
            }
        };

        selectAllBtn.addEventListener('click', () => {
            for (const i of cluster.items)
                this.selectedIds.add(i.id);
            refreshBarCounts();
        });
        clearBtn.addEventListener('click', () => {
            this.selectedIds.clear();
            this.lastSelectedId = null;
            refreshBarCounts();
        });

        for (const item of cluster.items) {
            const card = this.renderReviewCard(item, {
                suggestedName: null,
                showConfidence: false,
                selectable: true,
                clickCardToSelect: true,
                visibleItems: cluster.items,
                onSelectionChange: refreshBarCounts,
            });
            card.setAttribute('data-face-id', item.id);
            grid.appendChild(card);
        }
        container.appendChild(grid);
    }

    renderSinglesDetail(container) {
        const singles = this.data.unknownSingles || [];

        const bar = el('div', 'detail-bar');
        const left = el('div', 'detail-bar-left');
        const backBtn = el('button', 'btn btn-sm', this.tr('faceReview.backBtn'));
        backBtn.type = 'button';
        backBtn.addEventListener('click', () => {
            this.view = { mode: 'overview' };
            this.render();
        });
        left.appendChild(backBtn);
        left.appendChild(el('h2', 'detail-title', `${this.tr('faceReview.singlesTitle')} (${singles.length})`));
        bar.appendChild(left);

        const rightActions = el('div', 'header-actions');
        const selectAllBtn = el('button', 'btn btn-sm', this.tr('faceReview.batchSelectAll', { count: singles.length }));
        selectAllBtn.type = 'button';
        selectAllBtn.disabled = this.busy;
        const clearBtn = el('button', 'btn btn-sm', this.tr('faceReview.batchClearSelection'));
        clearBtn.type = 'button';
        clearBtn.disabled = this.busy || this.selectedIds.size === 0;
        rightActions.appendChild(selectAllBtn);
        rightActions.appendChild(clearBtn);
        bar.appendChild(rightActions);
        container.appendChild(bar);

        const assignBar = el('div', 'cluster-assign-bar');
        const selectedCount = singles.filter((i) => this.selectedIds.has(i.id)).length;
        const assignBtn = el(
            'button',
            'btn btn-primary',
            this.tr('faceReview.batchAssignBtn', { count: selectedCount })
        );
        assignBtn.type = 'button';
        const dismissSelBtn = el(
            'button',
            'btn btn-danger-outline',
            this.tr('faceReview.batchDismissBtn', { count: selectedCount })
        );
        dismissSelBtn.type = 'button';

        const doAssignSelected = (name) => {
            const clean = String(name || '').trim();
            if (!clean)
                return;
            const picked = singles.filter((i) => this.selectedIds.has(i.id));
            if (picked.length === 0)
                return;
            const batch = picked.map((i) => ({
                id: i.id,
                relativePath: i.relativePath,
                action: 'confirm',
                name: clean,
            }));
            void this.submitDecisions(batch, clean);
        };

        const { wrap, input } = this.buildPersonAutocomplete('', (picked) => {
            doAssignSelected(picked);
        }, { submitOnPick: false });
        assignBtn.disabled = this.busy || selectedCount === 0;
        dismissSelBtn.disabled = this.busy || selectedCount === 0;
        assignBtn.addEventListener('click', () => doAssignSelected(input.value));
        dismissSelBtn.addEventListener('click', () => {
            const picked = singles.filter((i) => this.selectedIds.has(i.id));
            if (picked.length === 0)
                return;
            void this.submitDecisions(picked.map((i) => ({
                id: i.id,
                relativePath: i.relativePath,
                action: 'dismiss',
            })));
        });

        assignBar.appendChild(wrap);
        assignBar.appendChild(assignBtn);
        assignBar.appendChild(dismissSelBtn);
        container.appendChild(assignBar);

        const grid = el('div', 'review-grid');
        const refreshCounts = () => {
            const cnt = singles.filter((i) => this.selectedIds.has(i.id)).length;
            assignBtn.textContent = this.tr('faceReview.batchAssignBtn', { count: cnt });
            dismissSelBtn.textContent = this.tr('faceReview.batchDismissBtn', { count: cnt });
            assignBtn.disabled = this.busy || cnt === 0;
            dismissSelBtn.disabled = this.busy || cnt === 0;
            clearBtn.disabled = this.busy || cnt === 0;
            for (const cardEl of grid.querySelectorAll('.face-card[data-face-id]')) {
                const fid = cardEl.getAttribute('data-face-id');
                const isSel = Boolean(fid && this.selectedIds.has(fid));
                cardEl.classList.toggle('is-selected', isSel);
                const cb = cardEl.querySelector('.select-check');
                if (cb)
                    cb.checked = isSel;
            }
        };

        selectAllBtn.addEventListener('click', () => {
            for (const i of singles)
                this.selectedIds.add(i.id);
            refreshCounts();
        });
        clearBtn.addEventListener('click', () => {
            this.selectedIds.clear();
            this.lastSelectedId = null;
            refreshCounts();
        });

        for (const item of singles) {
            const card = this.renderReviewCard(item, {
                suggestedName: null,
                showConfidence: false,
                selectable: true,
                clickCardToSelect: true,
                visibleItems: singles,
                onSelectionChange: refreshCounts,
            });
            card.setAttribute('data-face-id', item.id);
            grid.appendChild(card);
        }
        container.appendChild(grid);
    }

    collectBatchSourceItems() {
        const unknownItems = [];
        for (const cluster of this.data?.unknownClusters || []) {
            for (const item of cluster.items || []) {
                unknownItems.push(item);
            }
        }
        for (const item of this.data?.unknownSingles || []) {
            unknownItems.push(item);
        }
        if (this.batchScope !== 'all') {
            return {
                items: unknownItems,
                unknownCount: unknownItems.length,
                allCount: this.getAllPendingCount(unknownItems.length),
            };
        }
        const allItems = [...unknownItems];
        for (const group of this.data?.people || []) {
            for (const item of group.items || []) {
                allItems.push(item);
            }
        }
        return {
            items: allItems,
            unknownCount: unknownItems.length,
            allCount: allItems.length,
        };
    }

    getAllPendingCount(unknownCount) {
        let matched = 0;
        for (const group of this.data?.people || []) {
            matched += (group.items || []).length;
        }
        return unknownCount + matched;
    }

    filterBatchItems(sourceItems) {
        const q = String(this.batchQuery || '').trim().toLowerCase();
        return sourceItems.filter((item) => {
            const mType = item.mediaType === 'video' ? 'video' : 'photo';
            if (this.batchMediaFilter === 'photo' && mType !== 'photo')
                return false;
            if (this.batchMediaFilter === 'video' && mType !== 'video')
                return false;
            if (q && !String(item.relativePath || '').toLowerCase().includes(q))
                return false;
            return true;
        });
    }

    renderBatchMode(container) {
        const { items: sourceItems, unknownCount, allCount } = this.collectBatchSourceItems();
        if (this.batchScope === 'unknown' && unknownCount === 0 && allCount > 0) {
            this.batchScope = 'all';
        }
        const scopedItems = this.batchScope === 'all' ? this.collectBatchSourceItems().items : sourceItems;
        const photoCount = scopedItems.filter((i) => i.mediaType !== 'video').length;
        const videoCount = scopedItems.filter((i) => i.mediaType === 'video').length;

        const bar = el('div', 'detail-bar');
        const left = el('div', 'detail-bar-left');
        const backBtn = el('button', 'btn btn-sm', this.tr('faceReview.backBtn'));
        backBtn.type = 'button';
        backBtn.addEventListener('click', () => {
            this.selectedIds.clear();
            this.lastSelectedId = null;
            this.view = { mode: 'overview' };
            this.render();
        });
        left.appendChild(backBtn);
        left.appendChild(el('h2', 'detail-title', this.tr('faceReview.batchTitle')));
        bar.appendChild(left);

        const barRight = el('div', 'header-actions');
        const scopeGroup = el('div', 'seg-group');
        const btnUnknown = el(
            'button',
            `seg-btn${this.batchScope === 'unknown' ? ' active' : ''}`,
            this.tr('faceReview.batchScopeUnknown', { count: unknownCount })
        );
        btnUnknown.type = 'button';
        btnUnknown.disabled = this.busy || unknownCount === 0;
        btnUnknown.addEventListener('click', () => {
            this.batchScope = 'unknown';
            this.lastSelectedId = null;
            this.render();
        });
        const btnAll = el(
            'button',
            `seg-btn${this.batchScope === 'all' ? ' active' : ''}`,
            this.tr('faceReview.batchScopeAll', { count: allCount })
        );
        btnAll.type = 'button';
        btnAll.disabled = this.busy || allCount === 0;
        btnAll.addEventListener('click', () => {
            this.batchScope = 'all';
            this.lastSelectedId = null;
            this.render();
        });
        scopeGroup.appendChild(btnUnknown);
        scopeGroup.appendChild(btnAll);

        const layoutGroup = el('div', 'seg-group');
        const btnFlat = el(
            'button',
            `seg-btn${!this.batchGroupByMedia ? ' active' : ''}`,
            this.tr('faceReview.batchGroupFaces')
        );
        btnFlat.type = 'button';
        btnFlat.addEventListener('click', () => {
            this.batchGroupByMedia = false;
            this.render();
        });
        const btnByFile = el(
            'button',
            `seg-btn${this.batchGroupByMedia ? ' active' : ''}`,
            this.tr('faceReview.batchGroupFiles')
        );
        btnByFile.type = 'button';
        btnByFile.addEventListener('click', () => {
            this.batchGroupByMedia = true;
            this.render();
        });
        layoutGroup.appendChild(btnFlat);
        layoutGroup.appendChild(btnByFile);

        barRight.appendChild(scopeGroup);
        barRight.appendChild(layoutGroup);
        bar.appendChild(barRight);
        container.appendChild(bar);

        const controls = el('div', 'batch-controls');

        const filterRow = el('div', 'batch-row batch-row-split');
        const filterLeft = el('div', 'batch-row');

        const mediaGroup = el('div', 'seg-group');
        const mkMediaBtn = (key, label, disabled = false) => {
            const b = el('button', `seg-btn${this.batchMediaFilter === key ? ' active' : ''}`, label);
            b.type = 'button';
            b.disabled = this.busy || disabled;
            b.addEventListener('click', () => {
                this.batchMediaFilter = key;
                this.lastSelectedId = null;
                this.render();
            });
            return b;
        };
        mediaGroup.appendChild(mkMediaBtn('all', this.tr('faceReview.batchMediaAll', { count: scopedItems.length })));
        mediaGroup.appendChild(mkMediaBtn('photo', this.tr('faceReview.batchMediaPhotos', { count: photoCount }), photoCount === 0));
        mediaGroup.appendChild(mkMediaBtn('video', this.tr('faceReview.batchMediaVideos', { count: videoCount }), videoCount === 0));

        const filterInput = el('input', 'form-control batch-filter-input');
        filterInput.type = 'search';
        filterInput.placeholder = this.tr('faceReview.batchFilterPlaceholder');
        filterInput.value = this.batchQuery;

        filterLeft.appendChild(mediaGroup);
        filterLeft.appendChild(filterInput);

        const selActions = el('div', 'batch-row');
        const selectAllBtn = el('button', 'btn btn-sm');
        selectAllBtn.type = 'button';
        const clearBtn = el('button', 'btn btn-sm', this.tr('faceReview.batchClearSelection'));
        clearBtn.type = 'button';
        const selSummary = el('span', 'batch-selection-info');
        selActions.appendChild(selectAllBtn);
        selActions.appendChild(clearBtn);
        selActions.appendChild(selSummary);

        filterRow.appendChild(filterLeft);
        filterRow.appendChild(selActions);
        controls.appendChild(filterRow);

        const assignRow = el('div', 'batch-row');
        const assignBtn = el('button', 'btn btn-primary');
        assignBtn.type = 'button';
        const dismissBtn = el('button', 'btn btn-danger-outline');
        dismissBtn.type = 'button';

        const getVisibleSelected = () => this.filterBatchItems(scopedItems).filter((i) => this.selectedIds.has(i.id));

        const doBatchAssign = (rawName) => {
            const clean = String(rawName || '').trim();
            if (!clean)
                return;
            const picked = getVisibleSelected();
            if (picked.length === 0)
                return;
            this.batchPersonDraft = clean;
            const decisions = picked.map((i) => ({
                id: i.id,
                relativePath: i.relativePath,
                action: 'confirm',
                name: clean,
            }));
            void this.submitDecisions(decisions, clean);
        };

        const { wrap, input } = this.buildPersonAutocomplete(
            this.batchPersonDraft,
            (picked) => doBatchAssign(picked),
            {
                submitOnPick: false,
                onInputChange: (val) => {
                    this.batchPersonDraft = val;
                    syncQuickPickActive();
                },
            }
        );

        assignBtn.addEventListener('click', () => doBatchAssign(input.value));
        dismissBtn.addEventListener('click', () => {
            const picked = getVisibleSelected();
            if (picked.length === 0)
                return;
            void this.submitDecisions(picked.map((i) => ({
                id: i.id,
                relativePath: i.relativePath,
                action: 'dismiss',
            })));
        });

        assignRow.appendChild(wrap);
        assignRow.appendChild(assignBtn);
        assignRow.appendChild(dismissBtn);
        controls.appendChild(assignRow);

        const quickButtons = [];
        const syncQuickPickActive = () => {
            const cur = input.value.trim().toLowerCase();
            for (const entry of quickButtons) {
                entry.btn.classList.toggle('active', Boolean(cur) && entry.name.toLowerCase() === cur);
            }
        };

        const knownPeople = (this.data?.knownPeople || []).slice(0, 8);
        if (knownPeople.length > 0) {
            const quickBar = el('div', 'quick-pick-bar');
            quickBar.appendChild(el('span', 'quick-pick-label', this.tr('faceReview.batchQuickPickLabel')));
            for (const person of knownPeople) {
                const qBtn = el('button', 'quick-person-btn', person.name);
                qBtn.type = 'button';
                qBtn.disabled = this.busy;
                qBtn.addEventListener('click', () => {
                    input.value = person.name;
                    this.batchPersonDraft = person.name;
                    syncQuickPickActive();
                    input.focus();
                });
                quickButtons.push({ name: person.name, btn: qBtn });
                quickBar.appendChild(qBtn);
            }
            syncQuickPickActive();
            controls.appendChild(quickBar);
        }

        controls.appendChild(el('div', 'batch-hint', this.tr('faceReview.batchHint')));
        container.appendChild(controls);

        const resultsHost = el('div', 'batch-results');
        container.appendChild(resultsHost);

        let selectionSyncers = [];
        const syncSelectionInPlace = () => {
            const filtered = this.filterBatchItems(scopedItems);
            const selectedVisible = filtered.filter((i) => this.selectedIds.has(i.id));
            const uniqueSelectedFiles = new Set(selectedVisible.map((i) => i.relativePath)).size;

            selectAllBtn.textContent = this.tr('faceReview.batchSelectAll', { count: filtered.length });
            selectAllBtn.disabled = this.busy || filtered.length === 0;
            clearBtn.disabled = this.busy || selectedVisible.length === 0;
            selSummary.textContent = this.tr('faceReview.batchSelectionSummary', {
                faces: selectedVisible.length,
                files: uniqueSelectedFiles,
            });
            assignBtn.textContent = this.tr('faceReview.batchAssignBtn', { count: selectedVisible.length });
            assignBtn.disabled = this.busy || selectedVisible.length === 0;
            dismissBtn.textContent = this.tr('faceReview.batchDismissBtn', { count: selectedVisible.length });
            dismissBtn.disabled = this.busy || selectedVisible.length === 0;

            for (const fn of selectionSyncers) {
                fn();
            }
            for (const cardEl of resultsHost.querySelectorAll('.face-card[data-face-id]')) {
                const fid = cardEl.getAttribute('data-face-id');
                const isSel = Boolean(fid && this.selectedIds.has(fid));
                cardEl.classList.toggle('is-selected', isSel);
                const cb = cardEl.querySelector('.select-check');
                if (cb)
                    cb.checked = isSel;
            }
        };

        const renderBatchGrid = () => {
            const filtered = this.filterBatchItems(scopedItems);
            selectionSyncers = [];
            resultsHost.replaceChildren();

            if (filtered.length === 0) {
                resultsHost.appendChild(el('div', 'empty-state', this.tr('faceReview.batchEmptyFilter')));
                syncSelectionInPlace();
                return;
            }

            if (this.batchGroupByMedia) {
                const groups = new Map();
                for (const item of filtered) {
                    let g = groups.get(item.relativePath);
                    if (!g) {
                        g = {
                            relativePath: item.relativePath,
                            mediaType: item.mediaType,
                            items: [],
                        };
                        groups.set(item.relativePath, g);
                    }
                    g.items.push(item);
                }

                const listWrap = el('div', 'media-groups-list');
                for (const group of groups.values()) {
                    const groupCard = el('div', 'media-group-card');
                    const head = el('div', 'media-group-head');
                    const headLeft = el('div', 'media-group-left');
                    const fileCb = document.createElement('input');
                    fileCb.type = 'checkbox';
                    fileCb.className = 'select-check';
                    fileCb.setAttribute(
                        'aria-label',
                        this.tr('faceReview.selectFileAria', { name: fileNameOf(group.relativePath) })
                    );
                    const syncGroupCheckbox = () => {
                        const checkedCnt = group.items.filter((i) => this.selectedIds.has(i.id)).length;
                        fileCb.checked = checkedCnt > 0 && checkedCnt === group.items.length;
                        fileCb.indeterminate = checkedCnt > 0 && checkedCnt < group.items.length;
                    };
                    syncGroupCheckbox();
                    selectionSyncers.push(syncGroupCheckbox);

                    const toggleWholeFile = () => {
                        const allChecked = group.items.every((i) => this.selectedIds.has(i.id));
                        for (const gi of group.items) {
                            if (allChecked)
                                this.selectedIds.delete(gi.id);
                            else
                                this.selectedIds.add(gi.id);
                        }
                        this.lastSelectedId = group.items[group.items.length - 1]?.id || null;
                        syncSelectionInPlace();
                    };

                    fileCb.addEventListener('click', (e) => {
                        e.stopPropagation();
                        toggleWholeFile();
                    });
                    head.addEventListener('click', () => toggleWholeFile());

                    const titleEl = el('span', 'media-group-title', group.relativePath);
                    titleEl.title = group.relativePath;
                    headLeft.appendChild(fileCb);
                    headLeft.appendChild(titleEl);
                    if (group.mediaType === 'video') {
                        headLeft.appendChild(el('span', 'media-kind-label', this.tr('faceReview.videoTag')));
                    }
                    head.appendChild(headLeft);
                    head.appendChild(
                        el('span', 'media-group-meta', this.trCount('faceReview.fileFaceCount', group.items.length))
                    );
                    groupCard.appendChild(head);

                    const subGrid = el('div', 'review-grid');
                    for (const item of group.items) {
                        const card = this.renderReviewCard(item, {
                            suggestedName: item.suggestedName || null,
                            showConfidence: Boolean(item.suggestedName),
                            selectable: true,
                            clickCardToSelect: true,
                            compactBatchCard: true,
                            visibleItems: filtered,
                            onSelectionChange: syncSelectionInPlace,
                        });
                        card.setAttribute('data-face-id', item.id);
                        subGrid.appendChild(card);
                    }
                    groupCard.appendChild(subGrid);
                    listWrap.appendChild(groupCard);
                }
                resultsHost.appendChild(listWrap);
            }
            else {
                const grid = el('div', 'review-grid');
                for (const item of filtered) {
                    const card = this.renderReviewCard(item, {
                        suggestedName: item.suggestedName || null,
                        showConfidence: Boolean(item.suggestedName),
                        selectable: true,
                        clickCardToSelect: true,
                        compactBatchCard: true,
                        visibleItems: filtered,
                        onSelectionChange: syncSelectionInPlace,
                    });
                    card.setAttribute('data-face-id', item.id);
                    grid.appendChild(card);
                }
                resultsHost.appendChild(grid);
            }
            syncSelectionInPlace();
        };

        selectAllBtn.addEventListener('click', () => {
            for (const item of this.filterBatchItems(scopedItems)) {
                this.selectedIds.add(item.id);
            }
            syncSelectionInPlace();
        });
        clearBtn.addEventListener('click', () => {
            this.selectedIds.clear();
            this.lastSelectedId = null;
            syncSelectionInPlace();
        });
        filterInput.addEventListener('input', () => {
            this.batchQuery = filterInput.value;
            this.lastSelectedId = null;
            renderBatchGrid();
        });

        renderBatchGrid();
    }
}

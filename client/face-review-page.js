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
    'faceReview.unknownFaceLoaded.one': '{count} unknown face ({loaded} loaded)',
    'faceReview.unknownFaceLoaded.other': '{count} unknown faces ({loaded} loaded)',
    'faceReview.allCaughtUp': 'All caught up',
    'faceReview.refreshBtn': 'Refresh',
    'faceReview.recheckDismissedBtn': 'Re-check dismissed',
    'faceReview.recheckDismissedMenuAria': 'More dismissed face options',
    'faceReview.recheckDismissedMatched': 'New matches only',
    'faceReview.recheckDismissedMatchedHint': 'Restore only dismissed faces that now match a known person',
    'faceReview.recheckDismissedAll': 'Restore all dismissed ({count})',
    'faceReview.recheckDismissedAllHint': 'Put all dismissed faces back into review',
    'faceReview.toastRestored.one': 'Restored 1 dismissed face for review',
    'faceReview.toastRestored.other': 'Restored {count} dismissed faces for review',
    'faceReview.toastRestoredNoneMatched': 'No dismissed faces matched any known person',
    'faceReview.toastRestoredNoneAll': 'No dismissed faces to restore',
    'faceReview.restoreConfirmMatchedTitle': 'Re-check dismissed faces?',
    'faceReview.restoreConfirmMatchedBody.one': 'Check 1 dismissed face against known people and restore it only if it now matches someone?',
    'faceReview.restoreConfirmMatchedBody.other': 'Check {count} dismissed faces against known people and restore only new matches for review?',
    'faceReview.restoreConfirmMatchedBtn': 'Re-check',
    'faceReview.restoreConfirmAllTitle': 'Restore all dismissed faces?',
    'faceReview.restoreConfirmAllBody.one': 'Put 1 previously dismissed face back into the review queue?',
    'faceReview.restoreConfirmAllBody.other': 'Put all {count} previously dismissed faces back into the review queue? Faces you rejected earlier will appear again.',
    'faceReview.restoreConfirmAllBtn': 'Restore all',
    'faceReview.restoreConfirmCancelBtn': 'Cancel',
    'faceReview.loading': 'Loading pending faces…',
    'faceReview.disabledTitle': 'Face recognition is disabled',
    'faceReview.disabledHint': 'Turn on "Enable face recognition" under Settings → Extensions → PiGallery2XMPEditor, save settings, and run the "Scan and Learn Faces" job.',
    'faceReview.emptyTitle': 'No faces waiting for confirmation',
    'faceReview.emptyHint': 'All detected faces have been reviewed. Run the "Scan and Learn Faces" job under Settings → Jobs to scan new photos.',
    'faceReview.sectionKnown': 'Known people waiting for confirmation ({count})',
    'faceReview.sectionUnknown': 'New unknown faces ({count})',
    'faceReview.sectionUnknownLoaded': 'New unknown faces ({count} · {loaded} loaded)',
    'faceReview.waitingPhotos.one': '{count} new photo waiting',
    'faceReview.waitingPhotos.other': '{count} new photos waiting',
    'faceReview.confirmedTotal': '{count} confirmed',
    'faceReview.clusterTitle': 'Unknown person #{index}',
    'faceReview.clusterCount': '{count} similar photos',
    'faceReview.singlesTitle': 'Individual unknown faces',
    'faceReview.singlesCount.one': '{count} unassigned face',
    'faceReview.singlesCount.other': '{count} unassigned faces',
    'faceReview.reviewAllUnknownBtn': 'Review all ({count})',
    'faceReview.reviewLoadedUnknownBtn': 'Review loaded ({count})',
    'faceReview.allUnknownTitle': 'All unknown faces',
    'faceReview.backBtn': '← Overview',
    'faceReview.confirmAllPerson': 'Confirm all {count} as "{name}"',
    'faceReview.confirmSelectedPerson': 'Confirm selected ({count}) as "{name}"',
    'faceReview.rejectSelectedPerson': 'Reject selected ({count})',
    'faceReview.otherPersonPlaceholder': 'Or assign selected to another person…',
    'faceReview.assignSelectedOther': 'Assign selected ({count})',
    'faceReview.confirmOne': 'Confirm',
    'faceReview.otherPerson': 'Other person',
    'faceReview.setPerson': 'Set person',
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
    'faceReview.batchSelectAll': 'Select all ({count})',
    'faceReview.selectAllShort': 'Select all',
    'faceReview.batchClearSelection': 'Clear',
    'faceReview.selectedOfTotal': '{selected} / {total} selected',
    'faceReview.assignConfirmShort': 'Assign & confirm',
    'faceReview.batchAssignBtn': 'Assign & confirm ({count})',
    'faceReview.batchDismissBtn': 'Dismiss ({count})',
    'faceReview.videoTag': 'Video',
    'faceReview.cleanupDbTitle': 'Clean up deleted photos',
    'faceReview.cleanupDbHint': 'Remove face data for photos deleted or moved on disk',
    'faceReview.cleanupConfirmTitle': 'Clean up deleted photos?',
    'faceReview.cleanupConfirmBody': 'Check {count} tracked photos on disk and remove face entries for files that no longer exist. Your photo files and XMP sidecars are never modified.',
    'faceReview.cleanupConfirmBtn': 'Clean up',
    'faceReview.toastCleanupDone.one': 'Cleaned up 1 deleted photo ({faces} faces)',
    'faceReview.toastCleanupDone.other': 'Cleaned up {count} deleted photos ({faces} faces)',
    'faceReview.toastCleanupClean': 'Database is already clean — no deleted photos found',
    'faceReview.restartWorkerBtn': 'Restart recognition',
    'faceReview.toastWorkerRestarted': 'Face recognition restarted',
    'faceReview.filterPeoplePlaceholder': 'Filter people…',
    'faceReview.filterPeopleEmpty': 'No matching people found',
    'faceReview.loadMoreUnknownBtn': 'Load more unknown faces (+{step})',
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

function isOverlappingFaceBox(a, b) {
    if (!a || !b)
        return false;
    const ax1 = a.x - a.w / 2;
    const ax2 = a.x + a.w / 2;
    const ay1 = a.y - a.h / 2;
    const ay2 = a.y + a.h / 2;
    const bx1 = b.x - b.w / 2;
    const bx2 = b.x + b.w / 2;
    const by1 = b.y - b.h / 2;
    const by2 = b.y + b.h / 2;
    const iw = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1));
    const ih = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
    const inter = iw * ih;
    const areaA = Math.max(1e-6, a.w * a.h);
    const areaB = Math.max(1e-6, b.w * b.h);
    const union = areaA + areaB - inter;
    if (union > 0 && inter / union >= 0.3)
        return true;
    const aCenterInB = a.x >= bx1 && a.x <= bx2 && a.y >= by1 && a.y <= by2;
    const bCenterInA = b.x >= ax1 && b.x <= ax2 && b.y >= ay1 && b.y <= ay2;
    if (aCenterInB && bCenterInA) {
        const ratio = areaA / areaB;
        return ratio >= 0.25 && ratio <= 4;
    }
    return false;
}

/**
 * Position an <img> inside a square/rectangular crop viewport so the normalized
 * center face box (x, y, w, h) fills ~62% of the viewport cleanly with zero
 * blank edges and zero server-side cropping CPU cost.
 */
function applyFaceCropLayout(img, viewport, box) {
    const natW = img.naturalWidth;
    const natH = img.naturalHeight;
    const viewW = viewport.clientWidth;
    const viewH = viewport.clientHeight;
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

.header h1 {
  margin: 0;
  font-size: 1.35rem;
  font-weight: 600;
  color: var(--pg-fg-emphasis);
}

.subtitle {
  font-size: 0.85rem;
  color: var(--pg-muted);
}

.header-actions {
  display: flex;
  flex-wrap: nowrap;
  align-items: stretch;
  gap: 0.5rem;
  max-width: 100%;
  min-width: 0;
}

.header-actions > .btn {
  flex: 0 0 auto;
  white-space: nowrap;
  line-height: 1.25;
}

.header-actions > .split-dropdown {
  flex: 0 1 auto;
  min-width: 0;
}

.header-actions > .split-dropdown .split-main {
  display: block;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: center;
  line-height: 1.25;
}

.header-actions > .split-dropdown .split-toggle {
  flex: 0 0 auto;
}

@media (max-width: 600px) {
  .header {
    flex-direction: column;
    align-items: stretch;
  }

  .header-actions {
    width: 100%;
    gap: 0.35rem;
  }

  .header-actions .btn {
    padding: 0.38rem 0.55rem;
    font-size: 0.78rem;
  }

  .header-actions > .split-dropdown {
    flex: 1 1 auto;
  }

  .header-actions > .split-dropdown .split-main {
    flex: 1 1 auto;
  }

  .header-actions > .split-dropdown .split-toggle {
    padding: 0.38rem 0.48rem;
  }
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

.btn-danger {
  background: var(--pg-danger);
  border-color: var(--pg-danger);
  color: #ffffff;
}

.btn-danger:hover:not(:disabled) {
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

.section-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
  margin-bottom: 0.85rem;
}

.section-header .section-title {
  margin: 0;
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
  position: sticky;
  top: calc(var(--pg-navbar-offset, 60px) + 0.5rem);
  z-index: 25;
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  padding: 0.8rem 0.95rem;
  margin-bottom: 1rem;
  background: var(--pg-surface);
  border: 1px solid var(--pg-border);
  border-radius: var(--pg-item-radius);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.10);
}

.sticky-bar-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 0.75rem;
}

.sticky-bar-identity {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.35rem 0.65rem;
  min-width: 0;
  flex: 1 1 200px;
}

.sticky-bar-title {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 600;
  color: var(--pg-fg-emphasis);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}

.sticky-bar-count {
  font-size: 0.82rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--pg-muted);
  white-space: nowrap;
}

.sticky-bar-select-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.5rem;
  flex: 0 1 340px;
}

.sticky-bar-actions {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: stretch;
  gap: 0.55rem;
  width: 100%;
}

.sticky-bar-other-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: stretch;
  gap: 0.5rem;
  padding-top: 0.15rem;
}

.sticky-bar-other-row .btn {
  width: auto;
  min-width: 120px;
}

.cluster-assign-bar .btn {
  width: 100%;
  min-width: 0;
  min-height: 36px;
  padding: 0.4rem 0.65rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sticky-bar-select-row .btn {
  min-height: 32px;
  padding: 0.3rem 0.6rem;
  font-size: 0.82rem;
}

.cluster-assign-bar .btn.is-active,
.card-actions .btn.is-active {
  border-color: var(--pg-primary);
  background: var(--pg-pill-bg);
  color: var(--pg-pill-fg);
}

.cluster-assign-bar .autocomplete-wrap {
  width: 100%;
  min-width: 0;
  flex: none;
}

.cluster-assign-bar .form-control {
  min-height: 36px;
}

@media (max-width: 820px) {
  .sticky-bar-top {
    flex-direction: column;
    align-items: stretch;
  }

  .sticky-bar-identity {
    flex: none;
    justify-content: space-between;
  }

  .sticky-bar-select-row {
    flex: none;
    width: 100%;
  }

  .sticky-bar-actions.is-unknown-actions {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .sticky-bar-actions.is-unknown-actions .autocomplete-wrap {
    grid-column: 1 / -1;
  }
}

@media (max-width: 640px) {
  .cluster-assign-bar {
    gap: 0.45rem;
    padding: 0.65rem 0.7rem;
  }

  .sticky-bar-actions {
    gap: 0.4rem;
  }

  .sticky-bar-actions .btn {
    padding: 0.36rem 0.4rem;
    font-size: 0.8rem;
  }

  .sticky-bar-other-row {
    grid-template-columns: 1fr;
  }

  .sticky-bar-other-row .btn {
    width: 100%;
  }
}

.autocomplete-wrap {
  position: relative;
  flex: 1 1 120px;
  min-width: 0;
  max-width: 100%;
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

.full-photo-stage {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4px;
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
  max-height: 202px;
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
  z-index: 4;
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
  top: 0.4rem;
  right: 0.4rem;
  z-index: 6;
  min-height: 28px;
  padding: 0.22rem 0.54rem;
  border-radius: var(--pg-radius);
  border: 1px solid rgba(255, 255, 255, 0.28);
  background: rgba(24, 24, 27, 0.78);
  color: #ffffff;
  font-family: inherit;
  font-size: 0.74rem;
  font-weight: 500;
  line-height: 1.15;
  cursor: pointer;
  touch-action: manipulation;
}

.view-toggle-btn:hover {
  background: rgba(24, 24, 27, 0.94);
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

.face-card.is-busy {
  opacity: 0.5;
  pointer-events: none;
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

.split-dropdown {
  position: relative;
  display: inline-flex;
  align-items: stretch;
}

.split-dropdown .split-main {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}

.split-dropdown .split-toggle {
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
  border-left: 0;
  padding: 0.42rem 0.55rem;
  font-size: 0.78rem;
  line-height: 1;
}

.split-menu {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  min-width: 260px;
  max-width: min(320px, calc(100vw - 2rem));
  background: var(--pg-bg);
  border: 1px solid var(--pg-border);
  border-radius: var(--pg-radius);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
  padding: 0.3rem;
  z-index: 40;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}

.split-menu-item {
  width: 100%;
  text-align: left;
  background: transparent;
  border: 0;
  border-radius: calc(var(--pg-radius) - 2px);
  padding: 0.48rem 0.6rem;
  color: var(--pg-fg);
  font-family: inherit;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 0.12rem;
  transition: background-color 0.12s var(--pg-ease);
}

.split-menu-item:hover:not(:disabled) {
  background: var(--pg-row-hover);
  color: var(--pg-fg-emphasis);
}

.split-menu-item:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.split-menu-title {
  font-size: 0.84rem;
  font-weight: 600;
  color: var(--pg-fg-emphasis);
}

.split-menu-hint {
  font-size: 0.74rem;
  color: var(--pg-muted);
  line-height: 1.3;
}

@media (max-width: 600px) {
  .split-menu {
    left: 0;
    right: auto;
  }
}

.confirm-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1060;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 1rem;
}

.confirm-dialog {
  width: 100%;
  max-width: 440px;
  background: var(--pg-bg);
  color: var(--pg-fg);
  border: 1px solid var(--pg-border);
  border-radius: calc(var(--pg-radius) + 2px);
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.3);
  padding: 1.15rem 1.25rem;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.confirm-title {
  margin: 0;
  font-size: 1.05rem;
  font-weight: 600;
  color: var(--pg-fg-emphasis);
}

.confirm-body {
  margin: 0;
  font-size: 0.88rem;
  color: var(--pg-muted);
  line-height: 1.45;
}

.confirm-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 0.25rem;
}

.split-menu-divider {
  height: 1px;
  margin: 0.2rem 0.4rem;
  background: var(--pg-border);
}

.alert-banner-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}

.person-search-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  min-width: 190px;
  max-width: 280px;
  flex: 1 1 200px;
}

.person-search-input {
  width: 100%;
  padding: 0.32rem 1.85rem 0.32rem 0.65rem;
  font-size: 0.84rem;
  font-family: inherit;
  color: var(--pg-fg);
  background: var(--pg-bg);
  border: 1px solid var(--pg-border);
  border-radius: var(--pg-radius);
}

.person-search-input:focus {
  outline: none;
  border-color: var(--pg-primary);
}

.person-search-clear {
  position: absolute;
  right: 0.35rem;
  border: none;
  background: transparent;
  color: var(--pg-muted);
  cursor: pointer;
  font-size: 1rem;
  line-height: 1;
  padding: 0.15rem 0.3rem;
}

.person-search-clear:hover {
  color: var(--pg-fg-emphasis);
}

.filter-empty-note {
  padding: 1.25rem;
  text-align: center;
  color: var(--pg-muted);
  font-size: 0.88rem;
  border: 1px dashed var(--pg-border);
  border-radius: var(--pg-item-radius);
}

.load-more-row {
  display: flex;
  justify-content: center;
  margin-top: 1rem;
}
`;

const TEMPLATE = `
<div class="review-page" id="review-root">
  <div class="header">
    <div class="header-left">
      <h1 id="page-title"></h1>
      <div class="subtitle" id="page-subtitle"></div>
    </div>
    <div class="header-actions">
      <button type="button" class="btn" id="back-btn" hidden></button>
      <div class="split-dropdown" id="dismissed-dropdown" hidden>
        <button type="button" class="btn split-main" id="recheck-dismissed-btn"></button>
        <button type="button" class="btn split-toggle" id="recheck-dismissed-toggle" aria-haspopup="menu" aria-expanded="false">▾</button>
        <div class="split-menu" id="recheck-dismissed-menu" role="menu" hidden>
          <button type="button" class="split-menu-item" id="recheck-dismissed-matched" role="menuitem">
            <span class="split-menu-title" id="recheck-dismissed-matched-title"></span>
            <span class="split-menu-hint" id="recheck-dismissed-matched-hint"></span>
          </button>
          <button type="button" class="split-menu-item" id="recheck-dismissed-all" role="menuitem">
            <span class="split-menu-title" id="recheck-dismissed-all-title"></span>
            <span class="split-menu-hint" id="recheck-dismissed-all-hint"></span>
          </button>
          <div class="split-menu-divider" role="separator"></div>
          <button type="button" class="split-menu-item" id="cleanup-db-btn" role="menuitem">
            <span class="split-menu-title" id="cleanup-db-title"></span>
            <span class="split-menu-hint" id="cleanup-db-hint"></span>
          </button>
        </div>
      </div>
      <button type="button" class="btn" id="refresh-btn"></button>
    </div>
  </div>
  <div id="problem-banner" class="alert-banner" hidden></div>
  <div id="content"></div>
  <div class="confirm-backdrop" id="restore-confirm-modal" role="dialog" aria-modal="true" aria-labelledby="restore-confirm-title" aria-describedby="restore-confirm-body" hidden>
    <div class="confirm-dialog">
      <h2 class="confirm-title" id="restore-confirm-title"></h2>
      <p class="confirm-body" id="restore-confirm-body"></p>
      <div class="confirm-actions">
        <button type="button" class="btn" id="restore-confirm-cancel"></button>
        <button type="button" class="btn btn-primary" id="restore-confirm-ok"></button>
      </div>
    </div>
  </div>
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
    handlersBound = false;
    loading = true;
    busy = false;
    data = null;
    // View state: { mode: 'overview' | 'person' | 'cluster' | 'singles' }
    view = { mode: 'overview' };
    selectedIds = new Set();
    fullPhotoIds = new Set();
    reassignOpenIds = new Set();
    lastSelectedId = null;
    lastRouteKey = null;
    needsOverviewRefresh = false;
    activeViewApi = null;
    navbarResizeObserver = null;
    navbarRafId = 0;
    onViewportLayoutChange = null;
    dismissedMenuOpen = false;
    pendingRestoreMode = null;
    onOutsideDismissedClick = null;
    onDismissedKeyDown = null;
    unknownLimit = 500;
    personSearch = '';
    loadRequestSeq = 0;
    lastUserNavSeq = 0;
    cropResizeObserver = null;
    cropLayoutCallbacks = new WeakMap();
    activeBlurTimers = new Set();

    tr(key, vars) {
        const tmpl = this.messages[key] ?? DEFAULT_MESSAGES[key] ?? key;
        return formatMessage(tmpl, vars);
    }

    trCount(baseKey, count, vars) {
        const suffix = count === 1 ? '.one' : '.other';
        return this.tr(baseKey + suffix, { count, ...(vars || {}) });
    }

    getLoadedUnknownCount() {
        if (!this.data)
            return 0;
        if (typeof this.data.loadedUnknownPending === 'number') {
            return Math.max(0, this.data.loadedUnknownPending);
        }
        let count = 0;
        for (const c of this.data.unknownClusters || []) {
            count += Array.isArray(c.items) ? c.items.length : Number(c.count) || 0;
        }
        count += (this.data.unknownSingles || []).length;
        return count;
    }

    formatSubtitle(matched, unknown, loadedUnknown = unknown) {
        const parts = [];
        if (matched > 0) {
            parts.push(this.trCount('faceReview.knownSuggestion', matched));
        }
        if (unknown > 0) {
            if (loadedUnknown < unknown) {
                parts.push(
                    this.trCount('faceReview.unknownFaceLoaded', unknown, {
                        loaded: loadedUnknown,
                    })
                );
            }
            else {
                parts.push(this.trCount('faceReview.unknownFace', unknown));
            }
        }
        return parts.length > 0 ? parts.join(' · ') : this.tr('faceReview.allCaughtUp');
    }

    updateSubtitle() {
        const subtitle = this.q('#page-subtitle');
        if (!subtitle || !this.data || !this.data.enabled)
            return;
        subtitle.hidden = false;
        const totalUnknown = this.data.totalUnknownPending || 0;
        const loadedUnknown = Math.min(totalUnknown, this.getLoadedUnknownCount());
        subtitle.textContent = this.formatSubtitle(
            this.data.totalMatchedPending || 0,
            totalUnknown,
            loadedUnknown
        );
    }

    getDismissedCount() {
        const count = this.data?.stats?.dismissedFaces;
        return typeof count === 'number' && Number.isFinite(count) ? Math.max(0, count) : 0;
    }

    getTrackedPhotoCount() {
        const stats = this.data?.stats;
        if (!stats)
            return 0;
        const scanned = Number(stats.scannedPhotos) || 0;
        const faces = (Number(stats.pendingFaces) || 0) + (Number(stats.confirmedFaces) || 0) + (Number(stats.dismissedFaces) || 0);
        return Math.max(scanned, faces > 0 ? 1 : 0);
    }

    canCleanupDatabase() {
        return this.getTrackedPhotoCount() > 0;
    }

    setDismissedMenuOpen(open) {
        const next = Boolean(open);
        this.dismissedMenuOpen = next;
        const menu = this.q('#recheck-dismissed-menu');
        const toggle = this.q('#recheck-dismissed-toggle');
        if (menu)
            menu.hidden = !next;
        if (toggle)
            toggle.setAttribute('aria-expanded', next ? 'true' : 'false');
    }

    renderDismissedDropdown() {
        const wrap = this.q('#dismissed-dropdown');
        if (!wrap)
            return;
        const enabled = Boolean(this.data && this.data.enabled);
        wrap.hidden = !enabled;
        if (!enabled) {
            this.setDismissedMenuOpen(false);
            return;
        }
        const dismissedCount = this.getDismissedCount();
        const canCleanup = this.canCleanupDatabase();
        const busyOrLoading = this.loading || this.busy;
        const dismissedDisabled = busyOrLoading || dismissedCount === 0;
        const cleanupDisabled = busyOrLoading || !canCleanup;
        const toggleDisabled = busyOrLoading || (dismissedCount === 0 && !canCleanup);

        const mainBtn = this.q('#recheck-dismissed-btn');
        const toggleBtn = this.q('#recheck-dismissed-toggle');
        const matchedBtn = this.q('#recheck-dismissed-matched');
        const allBtn = this.q('#recheck-dismissed-all');
        const matchedTitle = this.q('#recheck-dismissed-matched-title');
        const matchedHint = this.q('#recheck-dismissed-matched-hint');
        const allTitle = this.q('#recheck-dismissed-all-title');
        const allHint = this.q('#recheck-dismissed-all-hint');
        const cleanupBtn = this.q('#cleanup-db-btn');
        const cleanupTitle = this.q('#cleanup-db-title');
        const cleanupHint = this.q('#cleanup-db-hint');

        if (mainBtn) {
            mainBtn.textContent = this.tr('faceReview.recheckDismissedBtn');
            mainBtn.title = this.tr('faceReview.recheckDismissedMatchedHint');
            mainBtn.disabled = dismissedDisabled;
        }
        if (toggleBtn) {
            toggleBtn.setAttribute('aria-label', this.tr('faceReview.recheckDismissedMenuAria'));
            toggleBtn.disabled = toggleDisabled;
        }
        if (matchedTitle)
            matchedTitle.textContent = `✓ ${this.tr('faceReview.recheckDismissedMatched')}`;
        if (matchedHint)
            matchedHint.textContent = this.tr('faceReview.recheckDismissedMatchedHint');
        if (allTitle)
            allTitle.textContent = this.tr('faceReview.recheckDismissedAll', { count: dismissedCount });
        if (allHint)
            allHint.textContent = this.tr('faceReview.recheckDismissedAllHint');
        if (matchedBtn)
            matchedBtn.disabled = dismissedDisabled;
        if (allBtn)
            allBtn.disabled = dismissedDisabled;
        if (cleanupTitle)
            cleanupTitle.textContent = this.tr('faceReview.cleanupDbTitle');
        if (cleanupHint)
            cleanupHint.textContent = this.tr('faceReview.cleanupDbHint');
        if (cleanupBtn)
            cleanupBtn.disabled = cleanupDisabled;
        if (toggleDisabled && this.dismissedMenuOpen) {
            this.setDismissedMenuOpen(false);
        }
    }

    renderRestoreConfirmDialog() {
        const modal = this.q('#restore-confirm-modal');
        if (!modal)
            return;
        const mode = this.pendingRestoreMode;
        if (!mode) {
            modal.hidden = true;
            return;
        }
        const isCleanup = mode === 'cleanup';
        const count = isCleanup ? this.getTrackedPhotoCount() : this.getDismissedCount();
        if (count === 0) {
            modal.hidden = true;
            return;
        }
        const isAll = mode === 'all';
        const titleEl = this.q('#restore-confirm-title');
        const bodyEl = this.q('#restore-confirm-body');
        const cancelBtn = this.q('#restore-confirm-cancel');
        const okBtn = this.q('#restore-confirm-ok');
        if (titleEl) {
            titleEl.textContent = this.tr(
                isCleanup
                    ? 'faceReview.cleanupConfirmTitle'
                    : isAll
                        ? 'faceReview.restoreConfirmAllTitle'
                        : 'faceReview.restoreConfirmMatchedTitle'
            );
        }
        if (bodyEl) {
            bodyEl.textContent = isCleanup
                ? this.tr('faceReview.cleanupConfirmBody', { count })
                : this.trCount(
                      isAll ? 'faceReview.restoreConfirmAllBody' : 'faceReview.restoreConfirmMatchedBody',
                      count
                  );
        }
        if (cancelBtn) {
            cancelBtn.textContent = this.tr('faceReview.restoreConfirmCancelBtn');
            cancelBtn.disabled = this.busy;
        }
        if (okBtn) {
            okBtn.textContent = this.tr(
                isCleanup
                    ? 'faceReview.cleanupConfirmBtn'
                    : isAll
                        ? 'faceReview.restoreConfirmAllBtn'
                        : 'faceReview.restoreConfirmMatchedBtn'
            );
            okBtn.className = isAll ? 'btn btn-danger' : 'btn btn-primary';
            okBtn.disabled = this.busy;
        }
        modal.hidden = false;
    }

    openRestoreConfirm(mode = 'matched') {
        const cleanMode = mode === 'all' ? 'all' : mode === 'cleanup' ? 'cleanup' : 'matched';
        if (this.busy || this.loading)
            return;
        if (cleanMode === 'cleanup' ? !this.canCleanupDatabase() : this.getDismissedCount() === 0)
            return;
        this.setDismissedMenuOpen(false);
        this.pendingRestoreMode = cleanMode;
        this.renderRestoreConfirmDialog();
        const focusTarget = this.pendingRestoreMode === 'all'
            ? this.q('#restore-confirm-cancel')
            : this.q('#restore-confirm-ok');
        focusTarget?.focus?.();
    }

    closeRestoreConfirm() {
        this.pendingRestoreMode = null;
        const modal = this.q('#restore-confirm-modal');
        if (modal)
            modal.hidden = true;
    }

    renderHeaderLabels() {
        this.q('#page-title').textContent = this.tr('faceReview.title');
        const backBtn = this.q('#back-btn');
        if (backBtn) {
            const showBack = this.view.mode !== 'overview';
            backBtn.hidden = !showBack;
            backBtn.textContent = this.tr('faceReview.backBtn');
            backBtn.disabled = this.busy;
        }
        this.renderDismissedDropdown();
        this.renderRestoreConfirmDialog();
        this.q('#refresh-btn').textContent = this.tr('faceReview.refreshBtn');
        this.q('#refresh-btn').disabled = this.loading || this.busy;
    }

    syncBusyUI(pendingIds = null) {
        const refreshBtn = this.q('#refresh-btn');
        if (refreshBtn)
            refreshBtn.disabled = this.loading || this.busy;
        const backBtn = this.q('#back-btn');
        if (backBtn)
            backBtn.disabled = this.busy;
        this.renderDismissedDropdown();
        const content = this.q('#content');
        if (content) {
            for (const cardEl of content.querySelectorAll('.face-card[data-face-id]')) {
                const fid = cardEl.getAttribute('data-face-id');
                cardEl.classList.toggle(
                    'is-busy',
                    Boolean(this.busy && pendingIds && fid && pendingIds.has(fid))
                );
            }
        }
        if (this.activeViewApi && typeof this.activeViewApi.syncBusy === 'function') {
            this.activeViewApi.syncBusy();
        }
    }

    async loadLocaleCatalog() {
        try {
            const res = await this.ctx.api.getJson('/xmp/i18n', {
                locale: this.locale,
            });
            if (this.destroyed || !res || typeof res.messages !== 'object')
                return;
            const nextMessages = { ...DEFAULT_MESSAGES, ...res.messages };
            const changed = JSON.stringify(this.messages) !== JSON.stringify(nextMessages);
            this.messages = nextMessages;
            writeCachedCatalog(this.locale, this.messages);
            if (changed) {
                this.renderHeaderLabels();
                const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
                const userTyping = Boolean(
                    activeEl &&
                        this.env?.root?.contains(activeEl) &&
                        (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')
                );
                if (
                    !this.busy &&
                    !userTyping &&
                    this.reassignOpenIds.size === 0 &&
                    this.pendingRestoreMode === null
                ) {
                    this.render();
                }
            }
        }
        catch {
            // Keep default/cached messages on transient network errors
        }
    }

    demoteSingletonClusters() {
        if (!this.data || !Array.isArray(this.data.unknownClusters))
            return;
        const nextClusters = [];
        const demoted = [];
        for (const cluster of this.data.unknownClusters) {
            const items = Array.isArray(cluster.items) ? cluster.items : [];
            if (items.length >= 2) {
                nextClusters.push(cluster);
            }
            else if (items.length === 1) {
                demoted.push(items[0]);
            }
        }
        if (demoted.length > 0) {
            this.data.unknownClusters = nextClusters;
            this.data.unknownSingles = [
                ...(this.data.unknownSingles || []),
                ...demoted,
            ];
        }
    }

    returnToOverview(options = {}) {
        const forceRefresh = Boolean(options && options.forceRefresh);
        this.lastUserNavSeq += 1;
        this.lastSelectedId = null;
        this.selectedIds.clear();
        this.reassignOpenIds.clear();
        this.view = { mode: 'overview' };
        this.demoteSingletonClusters();
        this.renderHeaderLabels();
        this.render();
        this.scrollToTop();
        if ((forceRefresh || this.needsOverviewRefresh) && !this.busy && !this.destroyed) {
            void this.loadReviewData({ fresh: true, background: true });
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
        this.bindNavbarOffsetTracking();
        this.syncNavbarOffset();

        this.renderHeaderLabels();

        if (!this.handlersBound) {
            this.handlersBound = true;
            this.q('#back-btn').addEventListener('click', () => {
                if (this.busy)
                    return;
                this.returnToOverview();
            });
            this.q('#refresh-btn').addEventListener('click', () => {
                if (this.busy)
                    return;
                this.setDismissedMenuOpen(false);
                void this.loadReviewData({ preserveSelection: true, fresh: true });
            });
            const recheckBtn = this.q('#recheck-dismissed-btn');
            if (recheckBtn) {
                recheckBtn.addEventListener('click', () => {
                    this.openRestoreConfirm('matched');
                });
            }
            const toggleBtn = this.q('#recheck-dismissed-toggle');
            if (toggleBtn) {
                toggleBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (this.busy || this.loading || (this.getDismissedCount() === 0 && !this.canCleanupDatabase()))
                        return;
                    this.setDismissedMenuOpen(!this.dismissedMenuOpen);
                });
            }
            const matchedBtn = this.q('#recheck-dismissed-matched');
            if (matchedBtn) {
                matchedBtn.addEventListener('click', () => {
                    this.openRestoreConfirm('matched');
                });
            }
            const allBtn = this.q('#recheck-dismissed-all');
            if (allBtn) {
                allBtn.addEventListener('click', () => {
                    this.openRestoreConfirm('all');
                });
            }
            const cleanupBtn = this.q('#cleanup-db-btn');
            if (cleanupBtn) {
                cleanupBtn.addEventListener('click', () => {
                    this.openRestoreConfirm('cleanup');
                });
            }
            const confirmBackdrop = this.q('#restore-confirm-modal');
            if (confirmBackdrop) {
                confirmBackdrop.addEventListener('click', (e) => {
                    if (e.target === confirmBackdrop) {
                        this.closeRestoreConfirm();
                    }
                });
            }
            const confirmCancelBtn = this.q('#restore-confirm-cancel');
            if (confirmCancelBtn) {
                confirmCancelBtn.addEventListener('click', () => {
                    this.closeRestoreConfirm();
                });
            }
            const confirmOkBtn = this.q('#restore-confirm-ok');
            if (confirmOkBtn) {
                confirmOkBtn.addEventListener('click', () => {
                    const mode = this.pendingRestoreMode;
                    this.closeRestoreConfirm();
                    if (mode === 'cleanup') {
                        void this.cleanupDatabase();
                    }
                    else if (mode) {
                        void this.restoreDismissed(mode);
                    }
                });
            }
        }

        if (!this.onOutsideDismissedClick && typeof document !== 'undefined') {
            this.onOutsideDismissedClick = (e) => {
                if (!this.dismissedMenuOpen)
                    return;
                const wrap = this.q('#dismissed-dropdown');
                const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
                if (wrap && (path.includes(wrap) || wrap.contains(e.target))) {
                    return;
                }
                this.setDismissedMenuOpen(false);
            };
            document.addEventListener('click', this.onOutsideDismissedClick);
        }
        if (!this.onDismissedKeyDown && typeof document !== 'undefined') {
            this.onDismissedKeyDown = (e) => {
                if (e.key !== 'Escape')
                    return;
                if (this.pendingRestoreMode) {
                    this.closeRestoreConfirm();
                    return;
                }
                if (this.dismissedMenuOpen) {
                    this.setDismissedMenuOpen(false);
                }
            };
            document.addEventListener('keydown', this.onDismissedKeyDown);
        }

        void this.loadLocaleCatalog();
        void this.loadReviewData();
    }

    onChange(pageData) {
        const params = pageData?.params;
        if (!params)
            return;
        const person = params.get('person') || '';
        const cluster = params.get('cluster') || '';
        const mode = params.get('mode') || '';
        const routeKey = `${person}\0${cluster}\0${mode}`;
        if (routeKey === this.lastRouteKey) {
            return;
        }
        if (!person && !cluster && !mode && this.lastRouteKey === null && this.view.mode !== 'overview') {
            this.lastRouteKey = routeKey;
            return;
        }
        this.lastRouteKey = routeKey;
        this.lastSelectedId = null;
        this.reassignOpenIds.clear();
        if (person) {
            this.view = { mode: 'person', name: person };
            const group = (this.data?.people || []).find((p) => p.name.toLowerCase() === person.toLowerCase());
            this.selectedIds = group ? new Set(group.items.map((i) => i.id)) : new Set();
        }
        else if (cluster) {
            this.view = { mode: 'cluster', clusterId: cluster };
            const found = (this.data?.unknownClusters || []).find((c) => c.clusterId === cluster);
            this.selectedIds = found ? new Set(found.items.map((i) => i.id)) : new Set();
        }
        else if (mode === 'singles') {
            this.selectedIds.clear();
            this.view = { mode: 'singles' };
        }
        else if (mode === 'all-unknown' || mode === 'unknown') {
            this.selectedIds.clear();
            this.view = { mode: 'allUnknown' };
        }
        else {
            this.selectedIds.clear();
            this.view = { mode: 'overview' };
            this.demoteSingletonClusters();
            if (this.needsOverviewRefresh && !this.busy) {
                void this.loadReviewData({ fresh: true });
            }
        }
        this.renderHeaderLabels();
        this.render();
    }

    onDestroy() {
        this.destroyed = true;
        this.closeRestoreConfirm();
        this.activeViewApi = null;
        for (const tid of this.activeBlurTimers) {
            clearTimeout(tid);
        }
        this.activeBlurTimers.clear();
        this.cropResizeObserver?.disconnect();
        this.cropResizeObserver = null;
        this.themeObserver?.disconnect();
        this.themeObserver = null;
        this.unbindNavbarOffsetTracking();
        if (this.onOutsideDismissedClick && typeof document !== 'undefined') {
            document.removeEventListener('click', this.onOutsideDismissedClick);
            this.onOutsideDismissedClick = null;
        }
        if (this.onDismissedKeyDown && typeof document !== 'undefined') {
            document.removeEventListener('keydown', this.onDismissedKeyDown);
            this.onDismissedKeyDown = null;
        }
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

    scheduleNavbarOffsetSync() {
        if (this.destroyed || this.navbarRafId)
            return;
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            this.navbarRafId = window.requestAnimationFrame(() => {
                this.navbarRafId = 0;
                if (!this.destroyed)
                    this.syncNavbarOffset();
            });
        }
        else {
            this.syncNavbarOffset();
        }
    }

    bindNavbarOffsetTracking() {
        if (typeof window === 'undefined' || this.onViewportLayoutChange)
            return;
        this.onViewportLayoutChange = () => this.scheduleNavbarOffsetSync();
        window.addEventListener('resize', this.onViewportLayoutChange, { passive: true });
        window.addEventListener('scroll', this.onViewportLayoutChange, { passive: true });
        if (typeof ResizeObserver === 'function' && typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
            this.navbarResizeObserver = new ResizeObserver(() => this.scheduleNavbarOffsetSync());
            for (const navEl of document.querySelectorAll('nav.navbar, header.navbar, .fixed-top, .sticky-top')) {
                this.navbarResizeObserver.observe(navEl);
            }
        }
    }

    unbindNavbarOffsetTracking() {
        if (this.navbarRafId && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
            window.cancelAnimationFrame(this.navbarRafId);
            this.navbarRafId = 0;
        }
        if (this.onViewportLayoutChange && typeof window !== 'undefined') {
            window.removeEventListener('resize', this.onViewportLayoutChange);
            window.removeEventListener('scroll', this.onViewportLayoutChange);
            this.onViewportLayoutChange = null;
        }
        this.navbarResizeObserver?.disconnect();
        this.navbarResizeObserver = null;
    }

    findScrollContainer(startEl) {
        let cur = startEl;
        while (cur) {
            if (typeof ShadowRoot !== 'undefined' && cur instanceof ShadowRoot) {
                cur = cur.host;
                continue;
            }
            if (cur === document.body || cur === document.documentElement)
                break;
            if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function' && cur.nodeType === 1) {
                const style = window.getComputedStyle(cur);
                const oy = style?.overflowY;
                if ((oy === 'auto' || oy === 'scroll') && cur.scrollHeight > cur.clientHeight + 2) {
                    return cur;
                }
            }
            cur = cur.parentNode;
        }
        return null;
    }

    scrollToTop() {
        const doScroll = () => {
            if (this.destroyed)
                return;
            const root = this.env?.root?.querySelector('#review-root');
            let cur = root;
            while (cur) {
                if (typeof ShadowRoot !== 'undefined' && cur instanceof ShadowRoot) {
                    cur = cur.host;
                    continue;
                }
                if (cur.nodeType === 1 && typeof cur.scrollTop === 'number' && cur.scrollTop > 0) {
                    cur.scrollTop = 0;
                }
                cur = cur.parentNode;
            }
            if (typeof document !== 'undefined') {
                if (document.scrollingElement) {
                    document.scrollingElement.scrollTop = 0;
                }
                if (document.documentElement) {
                    document.documentElement.scrollTop = 0;
                }
                if (document.body) {
                    document.body.scrollTop = 0;
                }
            }
            if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
                window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
            }
        };
        doScroll();
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(() => doScroll());
        }
    }

    syncNavbarOffset() {
        const root = this.env?.root?.querySelector('#review-root');
        if (!root || typeof document === 'undefined' || typeof document.querySelectorAll !== 'function')
            return;
        if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function')
            return;

        let scrollTopEdge = 0;
        const scrollParent = this.findScrollContainer(root);
        if (scrollParent && typeof scrollParent.getBoundingClientRect === 'function') {
            scrollTopEdge = scrollParent.getBoundingClientRect().top;
        }

        const isPinnedToTop = (node) => {
            let cur = node;
            for (let depth = 0; cur && depth < 4 && cur !== document.body && cur !== document.documentElement; depth++) {
                const st = window.getComputedStyle(cur);
                if (st && (st.position === 'fixed' || st.position === 'sticky')) {
                    return true;
                }
                cur = cur.parentElement;
            }
            return false;
        };

        let offset = 0;
        const maxNavH = Math.max(120, (window.innerHeight || 800) * 0.35);
        const candidates = document.querySelectorAll('nav.navbar, header.navbar, .fixed-top, .sticky-top, nav, header');
        for (const navEl of candidates) {
            const style = window.getComputedStyle(navEl);
            if (!style || style.display === 'none' || style.visibility === 'hidden')
                continue;
            if (!isPinnedToTop(navEl))
                continue;
            const rect = navEl.getBoundingClientRect();
            if (rect.height <= 0 || rect.height > maxNavH)
                continue;
            if (rect.bottom > scrollTopEdge && rect.top <= scrollTopEdge + 12) {
                offset = Math.max(offset, Math.ceil(rect.bottom - scrollTopEdge));
            }
        }
        root.style.setProperty('--pg-navbar-offset', `${offset}px`);
    }

    async loadReviewData(options = {}) {
        const preserveSelection = Boolean(options.preserveSelection);
        const hadPrevSelection = preserveSelection && this.data !== null;
        const prevSelectedIds = hadPrevSelection ? new Set(this.selectedIds) : null;
        const requestedLimit =
            typeof options.unknownLimit === 'number' && options.unknownLimit > 0
                ? options.unknownLimit
                : this.unknownLimit;
        let prevClusterItemIds = null;
        if (this.view.mode === 'cluster' && this.data) {
            const prevCluster = (this.data.unknownClusters || []).find(
                (c) => c.clusterId === this.view.clusterId
            );
            if (prevCluster && Array.isArray(prevCluster.items)) {
                prevClusterItemIds = new Set(prevCluster.items.map((i) => i.id));
            }
        }
        const reqSeq = ++this.loadRequestSeq;
        const startNavSeq = this.lastUserNavSeq;
        const isBackgroundRefresh = Boolean(options.background);

        this.loading = true;
        if (!this.data) {
            this.render();
        }
        else {
            this.syncBusyUI();
        }
        try {
            const params = { limit: requestedLimit };
            if (options.fresh) {
                params.fresh = '1';
            }
            const res = await this.ctx.api.getJson('/xmp/faces-review', params);
            if (this.destroyed || reqSeq !== this.loadRequestSeq)
                return;
            this.unknownLimit = requestedLimit;
            this.data = res;
            this.needsOverviewRefresh = false;
            const navigatedDuringRefresh = isBackgroundRefresh && this.lastUserNavSeq !== startNavSeq;
            const prevMode = this.view.mode;
            if (navigatedDuringRefresh && prevMode !== 'overview') {
                // User already clicked into a detail view while overview refreshed in background;
                // keep their active view and selection intact unless the group truly disappeared.
                this.updateSubtitle();
                return;
            }
            // If current person/cluster is now empty, return cleanly to overview
            if (this.view.mode === 'person') {
                const personGroup = (res.people || []).find((p) => p.name.toLowerCase() === this.view.name.toLowerCase());
                if (!personGroup) {
                    this.view = { mode: 'overview' };
                    this.selectedIds.clear();
                }
                else if (prevSelectedIds) {
                    this.selectedIds = new Set(
                        personGroup.items.filter((i) => prevSelectedIds.has(i.id)).map((i) => i.id)
                    );
                }
                else {
                    this.selectedIds = new Set(personGroup.items.map((i) => i.id));
                    this.lastSelectedId = null;
                }
            }
            else if (this.view.mode === 'cluster') {
                let cluster = (res.unknownClusters || []).find((c) => c.clusterId === this.view.clusterId);
                if (!cluster && prevClusterItemIds && prevClusterItemIds.size > 0) {
                    let bestCluster = null;
                    let bestOverlap = 0;
                    for (const candidate of res.unknownClusters || []) {
                        let overlap = 0;
                        for (const item of candidate.items || []) {
                            if (prevClusterItemIds.has(item.id)) {
                                overlap += 1;
                            }
                        }
                        if (overlap > bestOverlap) {
                            bestOverlap = overlap;
                            bestCluster = candidate;
                        }
                    }
                    if (bestCluster) {
                        cluster = bestCluster;
                        this.view = { mode: 'cluster', clusterId: bestCluster.clusterId };
                    }
                }
                if (!cluster) {
                    this.view = { mode: 'overview' };
                    this.selectedIds.clear();
                }
                else if (prevSelectedIds) {
                    this.selectedIds = new Set(
                        cluster.items.filter((i) => prevSelectedIds.has(i.id)).map((i) => i.id)
                    );
                }
                else {
                    this.selectedIds = new Set(cluster.items.map((i) => i.id));
                    this.lastSelectedId = null;
                }
            }
            else if (this.view.mode === 'singles') {
                if (!res.unknownSingles || res.unknownSingles.length === 0) {
                    this.view = { mode: 'overview' };
                    this.selectedIds.clear();
                }
                else if (prevSelectedIds) {
                    this.selectedIds = new Set(
                        res.unknownSingles.filter((i) => prevSelectedIds.has(i.id)).map((i) => i.id)
                    );
                }
            }
            else if (this.view.mode === 'allUnknown') {
                const allUnknown = this.getAllUnknownItems();
                if (allUnknown.length === 0) {
                    this.view = { mode: 'overview' };
                    this.selectedIds.clear();
                }
                else if (prevSelectedIds) {
                    this.selectedIds = new Set(
                        allUnknown.filter((i) => prevSelectedIds.has(i.id)).map((i) => i.id)
                    );
                }
            }
            if (prevMode !== 'overview' && this.view.mode === 'overview') {
                this._scrollTopAfterRender = true;
            }
        }
        catch (err) {
            if (!this.destroyed && reqSeq === this.loadRequestSeq) {
                this.ctx.toast.error(err?.message || this.tr('faceReview.toastError'));
            }
        }
        finally {
            if (!this.destroyed && reqSeq === this.loadRequestSeq) {
                this.loading = false;
                this.render();
                if (this._scrollTopAfterRender) {
                    this._scrollTopAfterRender = false;
                    this.scrollToTop();
                }
            }
        }
    }

    applyLocalRemovals(removedIds, confirmedNames) {
        if (!this.data || removedIds.size === 0)
            return new Set();

        // Also locate any overlapping duplicate pending detections on the same photo
        // so dismissing/confirming a face immediately removes overlapping boxes from
        // every other person/cluster in local state too.
        const allItems = [];
        for (const group of this.data.people || []) {
            for (const item of group.items || []) allItems.push(item);
        }
        for (const cluster of this.data.unknownClusters || []) {
            for (const item of cluster.items || []) allItems.push(item);
        }
        for (const item of this.data.unknownSingles || []) allItems.push(item);

        const removedBoxesByPath = new Map();
        for (const item of allItems) {
            if (!removedIds.has(item.id))
                continue;
            let list = removedBoxesByPath.get(item.relativePath);
            if (!list) {
                list = [];
                removedBoxesByPath.set(item.relativePath, list);
            }
            list.push(item);
        }

        const effectiveRemovedIds = new Set(removedIds);
        for (const item of allItems) {
            if (effectiveRemovedIds.has(item.id))
                continue;
            const boxes = removedBoxesByPath.get(item.relativePath);
            if (boxes && boxes.some((b) => isOverlappingFaceBox(item, b))) {
                effectiveRemovedIds.add(item.id);
            }
        }

        let totalMatched = 0;
        const nextPeople = [];
        for (const group of this.data.people || []) {
            const remaining = group.items.filter((i) => !effectiveRemovedIds.has(i.id));
            if (remaining.length > 0) {
                group.items = remaining;
                group.pendingCount = remaining.length;
                group.photoCount = new Set(remaining.map((i) => i.relativePath)).size;
                totalMatched += remaining.length;
                nextPeople.push(group);
            }
        }
        this.data.people = nextPeople;

        const prevLoadedUnknown = this.getLoadedUnknownCount();
        const prevTotalUnknown =
            typeof this.data.totalUnknownPending === 'number'
                ? this.data.totalUnknownPending
                : prevLoadedUnknown;

        let loadedUnknown = 0;
        const nextClusters = [];
        const demotedSingles = [];
        for (const cluster of this.data.unknownClusters || []) {
            const remaining = cluster.items.filter((i) => !effectiveRemovedIds.has(i.id));
            const keepActiveSingleton =
                remaining.length === 1 &&
                this.view.mode === 'cluster' &&
                this.view.clusterId === cluster.clusterId;
            if (remaining.length >= 2 || keepActiveSingleton) {
                cluster.items = remaining;
                cluster.count = remaining.length;
                loadedUnknown += remaining.length;
                nextClusters.push(cluster);
            }
            else if (remaining.length === 1) {
                demotedSingles.push(remaining[0]);
            }
        }
        this.data.unknownClusters = nextClusters;

        const nextSingles = [
            ...(this.data.unknownSingles || []).filter((i) => !effectiveRemovedIds.has(i.id)),
            ...demotedSingles,
        ];
        this.data.unknownSingles = nextSingles;
        loadedUnknown += nextSingles.length;

        const removedUnknownDelta = Math.max(0, prevLoadedUnknown - loadedUnknown);
        const nextTotalUnknown = Math.max(loadedUnknown, prevTotalUnknown - removedUnknownDelta);

        this.data.totalMatchedPending = totalMatched;
        this.data.loadedUnknownPending = loadedUnknown;
        this.data.totalUnknownPending = nextTotalUnknown;
        this.data.totalPending = totalMatched + nextTotalUnknown;

        // Keep knownPeople autocomplete up-to-date when assigning new/existing names
        if (confirmedNames && confirmedNames.size > 0) {
            if (!Array.isArray(this.data.knownPeople)) {
                this.data.knownPeople = [];
            }
            for (const [name, addedCount] of confirmedNames.entries()) {
                const existing = this.data.knownPeople.find(
                    (p) => p.name.toLowerCase() === name.toLowerCase()
                );
                if (existing) {
                    existing.count = (Number(existing.count) || 0) + addedCount;
                }
                else {
                    this.data.knownPeople.push({ name, count: addedCount });
                }
            }
        }

        // Remove ONLY the decided IDs (and their overlapping duplicates) — preserve every other selection/deselection!
        for (const id of effectiveRemovedIds) {
            this.selectedIds.delete(id);
            this.fullPhotoIds.delete(id);
            this.reassignOpenIds.delete(id);
        }
        if (this.lastSelectedId && effectiveRemovedIds.has(this.lastSelectedId)) {
            this.lastSelectedId = null;
        }
        return effectiveRemovedIds;
    }

    hasCurrentViewItems() {
        if (!this.data || (this.data.totalPending || 0) === 0)
            return false;
        if (this.view.mode === 'person') {
            return Boolean(
                (this.data.people || []).find(
                    (p) => p.name.toLowerCase() === this.view.name.toLowerCase() && p.items.length > 0
                )
            );
        }
        if (this.view.mode === 'cluster') {
            return Boolean(
                (this.data.unknownClusters || []).find(
                    (c) => c.clusterId === this.view.clusterId && c.items.length > 0
                )
            );
        }
        if (this.view.mode === 'singles') {
            return (this.data.unknownSingles || []).length > 0;
        }
        if (this.view.mode === 'allUnknown') {
            return this.getLoadedUnknownCount() > 0;
        }
        return true;
    }

    async restoreDismissed(mode = 'matched') {
        if (this.busy || this.loading || this.getDismissedCount() === 0)
            return false;
        const cleanMode = mode === 'all' ? 'all' : 'matched';
        this.busy = true;
        this.syncBusyUI();
        try {
            const res = await this.ctx.api.postJson('/xmp/faces-review/restore-dismissed', {
                mode: cleanMode,
            });
            if (this.destroyed)
                return false;
            const restored = Number(res?.restored) || 0;
            if (
                this.data &&
                this.data.stats &&
                typeof res?.remainingDismissed === 'number'
            ) {
                this.data.stats.dismissedFaces = res.remainingDismissed;
            }
            this.busy = false;
            if (restored > 0) {
                this.ctx.toast.success(
                    this.trCount('faceReview.toastRestored', restored)
                );
                await this.loadReviewData({ preserveSelection: true });
                return true;
            }
            this.ctx.toast.info(
                this.tr(
                    cleanMode === 'all'
                        ? 'faceReview.toastRestoredNoneAll'
                        : 'faceReview.toastRestoredNoneMatched'
                )
            );
            this.syncBusyUI();
            return false;
        }
        catch (err) {
            if (!this.destroyed) {
                this.busy = false;
                this.ctx.toast.error(err?.message || this.tr('faceReview.toastError'));
                this.syncBusyUI();
            }
            return false;
        }
    }

    async cleanupDatabase() {
        if (this.busy || this.loading || !this.canCleanupDatabase())
            return false;
        this.busy = true;
        this.syncBusyUI();
        try {
            const res = await this.ctx.api.postJson('/xmp/faces-review/cleanup', {});
            if (this.destroyed)
                return false;
            const removedPaths = Number(res?.removedPaths) || 0;
            const removedFaces = Number(res?.removedFaces) || 0;
            if (this.data && res?.stats) {
                this.data.stats = res.stats;
            }
            this.busy = false;
            if (removedPaths > 0 || removedFaces > 0) {
                this.ctx.toast.success(
                    this.trCount('faceReview.toastCleanupDone', removedPaths, {
                        faces: removedFaces,
                    })
                );
                await this.loadReviewData({ preserveSelection: true });
                return true;
            }
            this.ctx.toast.info(this.tr('faceReview.toastCleanupClean'));
            this.syncBusyUI();
            return false;
        }
        catch (err) {
            if (!this.destroyed) {
                this.busy = false;
                this.ctx.toast.error(err?.message || this.tr('faceReview.toastError'));
                this.syncBusyUI();
            }
            return false;
        }
    }

    async resetWorker() {
        if (this.busy || this.loading)
            return false;
        this.busy = true;
        this.syncBusyUI();
        try {
            await this.ctx.api.postJson('/xmp/faces-review/reset-worker', {});
            if (this.destroyed)
                return false;
            this.busy = false;
            this.ctx.toast.success(this.tr('faceReview.toastWorkerRestarted'));
            await this.loadReviewData({ preserveSelection: true });
            return true;
        }
        catch (err) {
            if (!this.destroyed) {
                this.busy = false;
                this.ctx.toast.error(err?.message || this.tr('faceReview.toastError'));
                this.syncBusyUI();
            }
            return false;
        }
    }

    async submitDecisions(decisions, toastName = null, options = {}) {
        if (this.busy || !Array.isArray(decisions) || decisions.length === 0)
            return false;
        const submittedIds = new Set(decisions.map((d) => d.id));
        this.busy = true;
        this.syncBusyUI(submittedIds);

        let totalConfirmed = 0;
        let totalDismissed = 0;
        let totalFailed = 0;
        const succeededIds = new Set();
        const confirmedNames = new Map();

        try {
            const CHUNK_SIZE = 100;
            for (let i = 0; i < decisions.length; i += CHUNK_SIZE) {
                const chunk = decisions.slice(i, i + CHUNK_SIZE);
                const res = await this.ctx.api.postJson('/xmp/faces-review/decide', {
                    decisions: chunk,
                });
                if (this.destroyed)
                    return false;
                const chunkConfirmed = Number(res.confirmed) || 0;
                const chunkDismissed = Number(res.dismissed) || 0;
                const chunkFailed = Number(res.failed) || 0;
                totalConfirmed += chunkConfirmed;
                totalDismissed += chunkDismissed;
                totalFailed += chunkFailed;

                if (chunkFailed === 0) {
                    for (const d of chunk) {
                        succeededIds.add(d.id);
                        if (d.action === 'confirm' && d.name) {
                            confirmedNames.set(d.name, (confirmedNames.get(d.name) || 0) + 1);
                        }
                    }
                }
                else if (Array.isArray(res.results)) {
                    const serverSucceededIds = new Set();
                    let hasPerItemIds = false;
                    const okPaths = new Set();
                    for (const r of res.results) {
                        if (!r)
                            continue;
                        if (Array.isArray(r.succeededIds)) {
                            hasPerItemIds = true;
                            for (const sid of r.succeededIds) {
                                serverSucceededIds.add(sid);
                            }
                        }
                        if (r.ok) {
                            okPaths.add(r.relativePath);
                        }
                    }
                    for (const d of chunk) {
                        const didSucceed = hasPerItemIds
                            ? serverSucceededIds.has(d.id)
                            : okPaths.has(d.relativePath);
                        if (didSucceed) {
                            succeededIds.add(d.id);
                            if (d.action === 'confirm' && d.name) {
                                confirmedNames.set(d.name, (confirmedNames.get(d.name) || 0) + 1);
                            }
                        }
                    }
                }
            }

            if (totalConfirmed > 0 || totalDismissed > 0) {
                this.needsOverviewRefresh = true;
            }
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
            if (totalFailed > 0) {
                this.ctx.toast.error(this.tr('faceReview.toastError'));
            }

            if (totalDismissed > 0 && this.data && this.data.stats && typeof this.data.stats.dismissedFaces === 'number') {
                this.data.stats.dismissedFaces += totalDismissed;
            }
            this.busy = false;
            if (succeededIds.size > 0) {
                const effectiveRemoved = this.applyLocalRemovals(succeededIds, confirmedNames);
                this.updateSubtitle();
                if (options.onSuccess) {
                    options.onSuccess();
                }
                if (this.view.mode !== 'overview' && !this.hasCurrentViewItems()) {
                    this.returnToOverview({ forceRefresh: true });
                }
                else if (this.activeViewApi && typeof this.activeViewApi.onItemsRemoved === 'function') {
                    this.activeViewApi.onItemsRemoved(effectiveRemoved);
                    this.syncBusyUI();
                }
                else {
                    this.render();
                }
            }
            else {
                this.syncBusyUI();
            }
            return succeededIds.size > 0;
        }
        catch (err) {
            if (!this.destroyed) {
                if (totalDismissed > 0 && this.data && this.data.stats && typeof this.data.stats.dismissedFaces === 'number') {
                    this.data.stats.dismissedFaces += totalDismissed;
                }
                this.busy = false;
                this.ctx.toast.error(err?.message || this.tr('faceReview.toastError'));
                if (succeededIds.size > 0) {
                    if (totalConfirmed > 0 || totalDismissed > 0) {
                        this.needsOverviewRefresh = true;
                    }
                    const effectiveRemoved = this.applyLocalRemovals(succeededIds, confirmedNames);
                    this.updateSubtitle();
                    if (this.view.mode !== 'overview' && !this.hasCurrentViewItems()) {
                        this.returnToOverview({ forceRefresh: true });
                    }
                    else if (this.activeViewApi && typeof this.activeViewApi.onItemsRemoved === 'function') {
                        this.activeViewApi.onItemsRemoved(effectiveRemoved);
                        this.syncBusyUI();
                    }
                    else {
                        this.render();
                    }
                }
                else {
                    this.syncBusyUI();
                }
            }
            return false;
        }
    }

    observeCropViewport(viewport, runLayout) {
        if (typeof ResizeObserver !== 'function' || !viewport)
            return;
        if (!this.cropResizeObserver) {
            this.cropResizeObserver = new ResizeObserver((entries) => {
                if (this.destroyed)
                    return;
                for (const entry of entries) {
                    const cb = this.cropLayoutCallbacks.get(entry.target);
                    if (cb)
                        cb();
                }
            });
        }
        this.cropLayoutCallbacks.set(viewport, runLayout);
        this.cropResizeObserver.observe(viewport);
    }

    unobserveCropViewports(rootEl) {
        if (!this.cropResizeObserver || !rootEl)
            return;
        if (this.cropLayoutCallbacks.has(rootEl)) {
            this.cropResizeObserver.unobserve(rootEl);
            this.cropLayoutCallbacks.delete(rootEl);
        }
        if (typeof rootEl.querySelectorAll === 'function') {
            for (const vp of rootEl.querySelectorAll('.avatar-viewport, .collage-cell, .face-crop-viewport')) {
                if (this.cropLayoutCallbacks.has(vp)) {
                    this.cropResizeObserver.unobserve(vp);
                    this.cropLayoutCallbacks.delete(vp);
                }
            }
        }
    }

    buildFaceCropElement(item, className, eager = false) {
        const viewport = el('div', className);
        const img = document.createElement('img');
        img.alt = fileNameOf(item.relativePath);
        img.loading = eager ? 'eager' : 'lazy';
        img.decoding = 'async';
        const runLayout = () => {
            if (img.complete && img.naturalWidth > 0) {
                applyFaceCropLayout(img, viewport, item);
            }
        };
        img.addEventListener('load', runLayout);
        this.observeCropViewport(viewport, runLayout);
        img.src = this.ctx.api.mediaUrl('/xmp/preview', item.relativePath);
        viewport.appendChild(img);
        if (img.complete && img.naturalWidth > 0) {
            if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
                window.requestAnimationFrame(runLayout);
            }
            else {
                runLayout();
            }
        }
        return viewport;
    }

    buildPersonAutocomplete(initialValue, onSubmit, options = {}) {
        const submitOnPick = options.submitOnPick !== false;
        const wrap = el('div', 'autocomplete-wrap');
        const input = el('input', 'form-control');
        input.type = 'text';
        input.autocomplete = 'off';
        input.placeholder = options.placeholder || this.tr('faceReview.personPlaceholder');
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

        let blurTimer = null;
        const clearBlurTimer = () => {
            if (blurTimer !== null) {
                clearTimeout(blurTimer);
                this.activeBlurTimers.delete(blurTimer);
                blurTimer = null;
            }
        };
        input.addEventListener('focus', () => {
            clearBlurTimer();
            renderList();
        });
        input.addEventListener('input', () => {
            if (options.onInputChange) {
                options.onInputChange(input.value);
            }
            renderList();
        });
        input.addEventListener('blur', () => {
            clearBlurTimer();
            blurTimer = setTimeout(() => {
                this.activeBlurTimers.delete(blurTimer);
                blurTimer = null;
                if (!this.destroyed) {
                    listEl.hidden = true;
                }
            }, 120);
            this.activeBlurTimers.add(blurTimer);
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                clearBlurTimer();
                const val = input.value.trim();
                if (val) {
                    listEl.hidden = true;
                    onSubmit(val);
                }
            }
            else if (e.key === 'Escape') {
                clearBlurTimer();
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
        const backBtn = this.q('#back-btn');
        const content = this.q('#content');
        this.activeViewApi = null;
        this.cropResizeObserver?.disconnect();
        this.renderHeaderLabels();
        content.replaceChildren();

        if (this.loading && !this.data) {
            if (backBtn)
                backBtn.hidden = true;
            subtitle.textContent = '';
            subtitle.hidden = true;
            problemBanner.hidden = true;
            content.appendChild(el('div', 'empty-state', this.tr('faceReview.loading')));
            return;
        }

        const data = this.data;
        if (!data || !data.enabled) {
            if (backBtn)
                backBtn.hidden = true;
            subtitle.textContent = '';
            subtitle.hidden = true;
            problemBanner.hidden = true;
            const box = el('div', 'empty-state');
            box.appendChild(el('h2', undefined, this.tr('faceReview.disabledTitle')));
            box.appendChild(el('p', undefined, this.tr('faceReview.disabledHint')));
            content.appendChild(box);
            return;
        }

        this.updateSubtitle();
        if (backBtn) {
            backBtn.hidden = this.view.mode === 'overview';
            backBtn.disabled = this.busy;
        }
        if (data.problem) {
            problemBanner.hidden = false;
            problemBanner.replaceChildren();
            const row = el('div', 'alert-banner-row');
            row.appendChild(el('span', undefined, data.problem));
            if (data.status === 'error' && data.workerRecoverable) {
                const restartBtn = el('button', 'btn btn-sm btn-primary', this.tr('faceReview.restartWorkerBtn'));
                restartBtn.type = 'button';
                restartBtn.id = 'restart-worker-btn';
                restartBtn.disabled = this.busy || this.loading;
                restartBtn.addEventListener('click', () => {
                    void this.resetWorker();
                });
                row.appendChild(restartBtn);
            }
            problemBanner.appendChild(row);
        }
        else {
            problemBanner.hidden = true;
            problemBanner.replaceChildren();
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
        else if (this.view.mode === 'allUnknown') {
            this.renderAllUnknownDetail(content);
        }
        else {
            this.renderOverview(content);
        }
        this.scheduleNavbarOffsetSync();
    }

    renderOverview(container) {
        const people = this.data.people || [];
        const clusters = this.data.unknownClusters || [];
        const singles = this.data.unknownSingles || [];

        if (people.length > 0) {
            const sec = el('section', 'section');
            const secHeader = el('div', 'section-header');
            secHeader.appendChild(
                el('h2', 'section-title', this.tr('faceReview.sectionKnown', { count: people.length }))
            );

            const grid = el('div', 'people-grid');
            grid.id = 'known-people-grid';
            const emptyNote = el('div', 'filter-empty-note', this.tr('faceReview.filterPeopleEmpty'));
            emptyNote.hidden = true;

            const renderFilteredPeople = () => {
                const q = this.personSearch.trim().toLowerCase();
                const filtered = q
                    ? people.filter((p) => p.name.toLowerCase().includes(q))
                    : people;
                grid.replaceChildren();
                filtered.forEach((p, idx) => {
                    const card = el('button', 'person-card');
                    card.type = 'button';
                    const sample = p.items[0];
                    if (sample) {
                        card.appendChild(this.buildFaceCropElement(sample, 'avatar-viewport', idx < 12));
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
                        this.lastUserNavSeq += 1;
                        this.view = { mode: 'person', name: p.name };
                        this.reassignOpenIds.clear();
                        this.selectedIds = new Set(p.items.map((i) => i.id));
                        this.lastSelectedId = null;
                        this.render();
                        this.scrollToTop();
                    });
                    grid.appendChild(card);
                });
                grid.hidden = filtered.length === 0;
                emptyNote.hidden = filtered.length > 0;
            };

            if (people.length >= 3 || this.personSearch) {
                const searchWrap = el('div', 'person-search-wrap');
                const searchInput = el('input', 'person-search-input');
                searchInput.id = 'person-search-input';
                searchInput.type = 'search';
                searchInput.autocomplete = 'off';
                searchInput.placeholder = this.tr('faceReview.filterPeoplePlaceholder');
                searchInput.value = this.personSearch;

                const clearSearchBtn = el('button', 'person-search-clear', '×');
                clearSearchBtn.type = 'button';
                clearSearchBtn.hidden = !this.personSearch;
                clearSearchBtn.addEventListener('click', () => {
                    this.personSearch = '';
                    searchInput.value = '';
                    clearSearchBtn.hidden = true;
                    renderFilteredPeople();
                    searchInput.focus();
                });

                searchInput.addEventListener('input', () => {
                    this.personSearch = searchInput.value;
                    clearSearchBtn.hidden = !this.personSearch;
                    renderFilteredPeople();
                });
                searchWrap.appendChild(searchInput);
                searchWrap.appendChild(clearSearchBtn);
                secHeader.appendChild(searchWrap);
            }

            sec.appendChild(secHeader);
            renderFilteredPeople();
            sec.appendChild(grid);
            sec.appendChild(emptyNote);
            container.appendChild(sec);
        }

        const totalUnknown = this.data.totalUnknownPending || 0;
        const loadedUnknown = Math.min(totalUnknown, this.getLoadedUnknownCount());
        if (totalUnknown > 0) {
            const sec = el('section', 'section');
            const secHeader = el('div', 'section-header');
            const isCapped = loadedUnknown < totalUnknown;
            secHeader.appendChild(
                el(
                    'h2',
                    'section-title',
                    isCapped
                        ? this.tr('faceReview.sectionUnknownLoaded', {
                              count: totalUnknown,
                              loaded: loadedUnknown,
                          })
                        : this.tr('faceReview.sectionUnknown', { count: totalUnknown })
                )
            );
            if (loadedUnknown > 0) {
                const reviewAllUnknownBtn = el(
                    'button',
                    'btn btn-primary btn-sm',
                    isCapped
                        ? this.tr('faceReview.reviewLoadedUnknownBtn', { count: loadedUnknown })
                        : this.tr('faceReview.reviewAllUnknownBtn', { count: loadedUnknown })
                );
                reviewAllUnknownBtn.type = 'button';
                reviewAllUnknownBtn.id = 'review-all-unknown-btn';
                reviewAllUnknownBtn.addEventListener('click', () => {
                    this.lastUserNavSeq += 1;
                    this.selectedIds.clear();
                    this.lastSelectedId = null;
                    this.reassignOpenIds.clear();
                    this.view = { mode: 'allUnknown' };
                    this.render();
                    this.scrollToTop();
                });
                secHeader.appendChild(reviewAllUnknownBtn);
            }
            else {
                const loadMoreHeaderBtn = el(
                    'button',
                    'btn btn-primary btn-sm',
                    this.tr('faceReview.refreshBtn')
                );
                loadMoreHeaderBtn.type = 'button';
                loadMoreHeaderBtn.id = 'load-more-unknown-btn';
                loadMoreHeaderBtn.addEventListener('click', () => {
                    if (!this.busy && !this.loading) {
                        void this.loadReviewData();
                    }
                });
                secHeader.appendChild(loadMoreHeaderBtn);
            }
            sec.appendChild(secHeader);
            const grid = el('div', 'people-grid');

            clusters.forEach((cluster, idx) => {
                const card = el('button', 'person-card');
                card.type = 'button';
                const collage = el('div', 'collage-grid');
                for (const sample of cluster.items.slice(0, 4)) {
                    collage.appendChild(this.buildFaceCropElement(sample, 'collage-cell', idx < 8));
                }
                card.appendChild(collage);
                card.appendChild(el('div', 'person-name', this.tr('faceReview.clusterTitle', { index: idx + 1 })));
                card.appendChild(
                    el('span', 'waiting-badge', this.tr('faceReview.clusterCount', { count: cluster.count }))
                );
                card.addEventListener('click', () => {
                    this.lastUserNavSeq += 1;
                    this.view = { mode: 'cluster', clusterId: cluster.clusterId };
                    this.selectedIds = new Set(cluster.items.map((i) => i.id));
                    this.lastSelectedId = null;
                    this.render();
                    this.scrollToTop();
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
                    this.lastUserNavSeq += 1;
                    this.selectedIds.clear();
                    this.lastSelectedId = null;
                    this.view = { mode: 'singles' };
                    this.render();
                    this.scrollToTop();
                });
                grid.appendChild(card);
            }

            if (grid.childNodes.length > 0) {
                sec.appendChild(grid);
            }
            if (isCapped && loadedUnknown > 0 && this.unknownLimit < 5000) {
                const step = Math.min(500, Math.max(1, totalUnknown - loadedUnknown), 5000 - this.unknownLimit);
                const moreRow = el('div', 'load-more-row');
                const moreBtn = el(
                    'button',
                    'btn',
                    this.tr('faceReview.loadMoreUnknownBtn', { step })
                );
                moreBtn.type = 'button';
                moreBtn.id = 'load-more-unknown-btn';
                moreBtn.disabled = this.busy || this.loading;
                moreBtn.addEventListener('click', () => {
                    if (this.busy || this.loading)
                        return;
                    const nextLimit = Math.min(5000, this.unknownLimit + 500);
                    void this.loadReviewData({ preserveSelection: true, unknownLimit: nextLimit });
                });
                moreRow.appendChild(moreBtn);
                sec.appendChild(moreRow);
            }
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
        let mediaNode = null;

        const buildMediaNode = (eager = false) => {
            if (this.fullPhotoIds.has(item.id)) {
                const stage = el('div', 'full-photo-stage');
                const frame = el('div', 'full-photo-frame');
                const img = document.createElement('img');
                img.alt = fileNameOf(item.relativePath);
                img.loading = eager ? 'eager' : 'lazy';
                img.decoding = 'async';
                img.src = this.ctx.api.mediaUrl('/xmp/preview', item.relativePath);
                const box = el('div', 'full-photo-box');
                box.style.left = `${clamp(item.x - item.w / 2, 0, 1) * 100}%`;
                box.style.top = `${clamp(item.y - item.h / 2, 0, 1) * 100}%`;
                box.style.width = `${clamp(item.w, 0, 1) * 100}%`;
                box.style.height = `${clamp(item.h, 0, 1) * 100}%`;
                frame.appendChild(img);
                frame.appendChild(box);
                stage.appendChild(frame);
                return stage;
            }
            return this.buildFaceCropElement(item, 'crop-viewport', eager);
        };

        mediaNode = buildMediaNode(Boolean(options.eager));
        mediaWrap.appendChild(mediaNode);

        let cbEl = null;
        const applyToggleSelection = (shiftKey) => {
            if (this.busy)
                return;
            const list = typeof options.getVisibleItems === 'function'
                ? options.getVisibleItems()
                : Array.isArray(options.visibleItems)
                    ? options.visibleItems
                    : null;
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
            cb.disabled = this.busy;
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
            this.fullPhotoIds.has(item.id)
                ? this.tr('faceReview.showFaceCrop')
                : this.tr('faceReview.showFullPhoto')
        );
        toggleBtn.type = 'button';
        const stopBtnBubble = (e) => {
            e.stopPropagation();
        };
        toggleBtn.addEventListener('pointerdown', stopBtnBubble);
        toggleBtn.addEventListener('mousedown', stopBtnBubble);
        toggleBtn.addEventListener('touchstart', stopBtnBubble, { passive: true });
        toggleBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (this.fullPhotoIds.has(item.id))
                this.fullPhotoIds.delete(item.id);
            else
                this.fullPhotoIds.add(item.id);
            const nextMedia = buildMediaNode(true);
            this.unobserveCropViewports(mediaNode);
            mediaWrap.replaceChild(nextMedia, mediaNode);
            mediaNode = nextMedia;
            toggleBtn.textContent = this.fullPhotoIds.has(item.id)
                ? this.tr('faceReview.showFaceCrop')
                : this.tr('faceReview.showFullPhoto');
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
                if (
                    e.target &&
                    e.target.closest &&
                    e.target.closest('button, input, .view-toggle-btn, .inline-assign, .suggestions-list')
                ) {
                    return;
                }
                if (typeof e.composedPath === 'function') {
                    const path = e.composedPath();
                    if (
                        path.some(
                            (n) =>
                                n === toggleBtn ||
                                n?.tagName === 'BUTTON' ||
                                n?.tagName === 'INPUT'
                        )
                    ) {
                        return;
                    }
                }
                applyToggleSelection(e.shiftKey);
            });
        }

        if (options.compactBatchCard) {
            card.appendChild(body);
            return card;
        }
        const actions = el('div', 'card-actions');
        let toggleAssignBtn = null;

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

        if (options.suggestedName) {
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

            toggleAssignBtn = el('button', 'btn btn-sm', this.tr('faceReview.otherPerson'));
            toggleAssignBtn.type = 'button';
            toggleAssignBtn.disabled = this.busy;

            actions.appendChild(confirmBtn);
            actions.appendChild(toggleAssignBtn);
            actions.appendChild(dismissBtn);
        }
        else {
            toggleAssignBtn = el('button', 'btn btn-sm', this.tr('faceReview.setPerson'));
            toggleAssignBtn.type = 'button';
            toggleAssignBtn.disabled = this.busy;

            actions.appendChild(toggleAssignBtn);
            actions.appendChild(dismissBtn);
        }

        body.appendChild(actions);

        const inlineSlot = el('div');
        const mountInlineAssign = (shouldFocus) => {
            const isOpen = this.reassignOpenIds.has(item.id);
            toggleAssignBtn.classList.toggle('is-active', isOpen);
            inlineSlot.replaceChildren();
            if (!isOpen) {
                inlineSlot.hidden = true;
                return;
            }
            inlineSlot.hidden = false;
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
            inlineSlot.appendChild(row);
            if (shouldFocus) {
                input.focus();
            }
        };
        mountInlineAssign(false);
        toggleAssignBtn.addEventListener('click', () => {
            if (this.reassignOpenIds.has(item.id))
                this.reassignOpenIds.delete(item.id);
            else
                this.reassignOpenIds.add(item.id);
            mountInlineAssign(this.reassignOpenIds.has(item.id));
        });
        body.appendChild(inlineSlot);

        card.appendChild(body);
        return card;
    }

    syncGridCardControls(grid) {
        for (const ctrl of grid.querySelectorAll('.face-card .card-actions .btn, .face-card .inline-assign .btn, .face-card .inline-assign input, .face-card > .face-card-body > .btn-danger-outline')) {
            ctrl.disabled = this.busy;
        }
        for (const cb of grid.querySelectorAll('.face-card .select-check')) {
            cb.disabled = this.busy;
        }
    }

    renderPersonDetail(container, personName) {
        const group = (this.data.people || []).find((p) => p.name.toLowerCase() === personName.toLowerCase());
        if (!group) {
            this.returnToOverview({ forceRefresh: this.needsOverviewRefresh });
            return;
        }

        const initialCount = group.items.filter((i) => this.selectedIds.has(i.id)).length;
        const actionBar = el('div', 'cluster-assign-bar is-person-bar');

        // Top row: Person name + "selected / total" counter + Select All / Clear side-by-side
        const topRow = el('div', 'sticky-bar-top');
        const identity = el('div', 'sticky-bar-identity');
        const titleEl = el('h2', 'sticky-bar-title', group.name);
        const countEl = el(
            'span',
            'sticky-bar-count',
            this.tr('faceReview.selectedOfTotal', { selected: initialCount, total: group.items.length })
        );
        identity.appendChild(titleEl);
        identity.appendChild(countEl);

        const selectRow = el('div', 'sticky-bar-select-row');
        const selectAllBtn = el('button', 'btn btn-sm', this.tr('faceReview.selectAllShort'));
        selectAllBtn.type = 'button';
        selectAllBtn.disabled = this.busy || initialCount === group.items.length;
        const clearBtn = el('button', 'btn btn-sm', this.tr('faceReview.batchClearSelection'));
        clearBtn.type = 'button';
        clearBtn.disabled = this.busy || initialCount === 0;
        selectRow.appendChild(selectAllBtn);
        selectRow.appendChild(clearBtn);

        topRow.appendChild(identity);
        topRow.appendChild(selectRow);
        actionBar.appendChild(topRow);

        // Action row: 3 equal-width buttons aligned in a row (Confirm | Other person | Dismiss)
        const actionsRow = el('div', 'sticky-bar-actions is-person-actions');
        const confirmSelBtn = el('button', 'btn btn-success', this.tr('faceReview.confirmOne'));
        confirmSelBtn.type = 'button';
        confirmSelBtn.disabled = this.busy || initialCount === 0;
        confirmSelBtn.addEventListener('click', () => {
            const picked = group.items.filter((item) => this.selectedIds.has(item.id));
            if (picked.length === 0)
                return;
            const batch = picked.map((item) => ({
                id: item.id,
                relativePath: item.relativePath,
                action: 'confirm',
                name: group.name,
            }));
            void this.submitDecisions(batch, group.name);
        });

        const otherToggleBtn = el('button', 'btn', this.tr('faceReview.otherPerson'));
        otherToggleBtn.type = 'button';
        otherToggleBtn.disabled = this.busy || initialCount === 0;

        const rejectSelBtn = el('button', 'btn btn-danger-outline', this.tr('faceReview.dismissOne'));
        rejectSelBtn.type = 'button';
        rejectSelBtn.disabled = this.busy || initialCount === 0;
        rejectSelBtn.addEventListener('click', () => {
            const picked = group.items.filter((item) => this.selectedIds.has(item.id));
            if (picked.length === 0)
                return;
            const batch = picked.map((item) => ({
                id: item.id,
                relativePath: item.relativePath,
                action: 'dismiss',
            }));
            void this.submitDecisions(batch);
        });

        actionsRow.appendChild(confirmSelBtn);
        actionsRow.appendChild(otherToggleBtn);
        actionsRow.appendChild(rejectSelBtn);
        actionBar.appendChild(actionsRow);

        // Collapsible "Other person" assignment row inside sticky bar
        let otherOpen = false;
        const otherRow = el('div', 'sticky-bar-other-row');
        otherRow.hidden = true;
        const assignOtherBtn = el('button', 'btn btn-primary', this.tr('faceReview.assignBtn'));
        assignOtherBtn.type = 'button';

        const doAssignOtherSelected = (rawName) => {
            const clean = String(rawName || '').trim();
            if (!clean)
                return;
            const picked = group.items.filter((item) => this.selectedIds.has(item.id));
            if (picked.length === 0)
                return;
            const batch = picked.map((item) => ({
                id: item.id,
                relativePath: item.relativePath,
                action: 'confirm',
                name: clean,
            }));
            void this.submitDecisions(batch, clean, {
                onSuccess: () => {
                    otherInput.value = '';
                    otherOpen = false;
                    otherRow.hidden = true;
                    otherToggleBtn.classList.remove('is-active');
                    refreshBarCounts();
                },
            });
        };

        const { wrap: otherWrap, input: otherInput } = this.buildPersonAutocomplete(
            '',
            (picked) => doAssignOtherSelected(picked),
            {
                submitOnPick: false,
                placeholder: this.tr('faceReview.personPlaceholder'),
                onInputChange: () => {
                    const count = group.items.filter((i) => this.selectedIds.has(i.id)).length;
                    assignOtherBtn.disabled = this.busy || count === 0 || !otherInput.value.trim();
                },
            }
        );
        assignOtherBtn.disabled = this.busy || initialCount === 0 || !otherInput.value.trim();
        assignOtherBtn.addEventListener('click', () => doAssignOtherSelected(otherInput.value));
        otherRow.appendChild(otherWrap);
        otherRow.appendChild(assignOtherBtn);
        actionBar.appendChild(otherRow);

        otherToggleBtn.addEventListener('click', () => {
            if (this.busy)
                return;
            otherOpen = !otherOpen;
            otherRow.hidden = !otherOpen;
            otherToggleBtn.classList.toggle('is-active', otherOpen);
            if (otherOpen) {
                otherInput.focus();
            }
        });

        container.appendChild(actionBar);

        const grid = el('div', 'review-grid');
        const refreshBarCounts = () => {
            const count = group.items.filter((i) => this.selectedIds.has(i.id)).length;
            titleEl.textContent = group.name;
            countEl.textContent = this.tr('faceReview.selectedOfTotal', {
                selected: count,
                total: group.items.length,
            });
            confirmSelBtn.disabled = this.busy || count === 0;
            otherToggleBtn.disabled = this.busy || count === 0;
            rejectSelBtn.disabled = this.busy || count === 0;
            assignOtherBtn.disabled = this.busy || count === 0 || !otherInput.value.trim();
            otherInput.disabled = this.busy;
            if (count === 0 && otherOpen) {
                otherOpen = false;
                otherRow.hidden = true;
                otherToggleBtn.classList.remove('is-active');
            }
            selectAllBtn.disabled = this.busy || count === group.items.length;
            clearBtn.disabled = this.busy || count === 0;
            for (const cardEl of grid.querySelectorAll('.face-card[data-face-id]')) {
                const fid = cardEl.getAttribute('data-face-id');
                const isSel = Boolean(fid && this.selectedIds.has(fid));
                cardEl.classList.toggle('is-selected', isSel);
                const cb = cardEl.querySelector('.select-check');
                if (cb)
                    cb.checked = isSel;
            }
            this.syncGridCardControls(grid);
        };

        this.activeViewApi = {
            syncBusy: refreshBarCounts,
            onItemsRemoved: (removedIds) => {
                for (const cardEl of grid.querySelectorAll('.face-card[data-face-id]')) {
                    const fid = cardEl.getAttribute('data-face-id');
                    if (fid && removedIds.has(fid)) {
                        this.unobserveCropViewports(cardEl);
                        cardEl.remove();
                    }
                }
                refreshBarCounts();
            },
        };

        selectAllBtn.addEventListener('click', () => {
            for (const item of group.items)
                this.selectedIds.add(item.id);
            refreshBarCounts();
        });
        clearBtn.addEventListener('click', () => {
            this.selectedIds.clear();
            this.lastSelectedId = null;
            refreshBarCounts();
        });

        group.items.forEach((item, idx) => {
            const card = this.renderReviewCard(item, {
                suggestedName: group.name,
                showConfidence: true,
                selectable: true,
                clickCardToSelect: true,
                eager: idx < 8,
                getVisibleItems: () => group.items,
                onSelectionChange: refreshBarCounts,
            });
            card.setAttribute('data-face-id', item.id);
            grid.appendChild(card);
        });
        container.appendChild(grid);
    }

    renderClusterDetail(container, clusterId) {
        const clusters = this.data.unknownClusters || [];
        const idx = clusters.findIndex((c) => c.clusterId === clusterId);
        const cluster = clusters[idx];
        if (!cluster) {
            this.returnToOverview({ forceRefresh: this.needsOverviewRefresh });
            return;
        }

        const initialCount = cluster.items.filter((i) => this.selectedIds.has(i.id)).length;
        const assignBar = el('div', 'cluster-assign-bar is-unknown-bar');

        const topRow = el('div', 'sticky-bar-top');
        const identity = el('div', 'sticky-bar-identity');
        const titleEl = el('h2', 'sticky-bar-title', this.tr('faceReview.clusterTitle', { index: idx + 1 }));
        const countEl = el(
            'span',
            'sticky-bar-count',
            this.tr('faceReview.selectedOfTotal', { selected: initialCount, total: cluster.items.length })
        );
        identity.appendChild(titleEl);
        identity.appendChild(countEl);

        const selectRow = el('div', 'sticky-bar-select-row');
        const selectAllBtn = el('button', 'btn btn-sm', this.tr('faceReview.selectAllShort'));
        selectAllBtn.type = 'button';
        selectAllBtn.disabled = this.busy || initialCount === cluster.items.length;
        const clearBtn = el('button', 'btn btn-sm', this.tr('faceReview.batchClearSelection'));
        clearBtn.type = 'button';
        clearBtn.disabled = this.busy || initialCount === 0;
        selectRow.appendChild(selectAllBtn);
        selectRow.appendChild(clearBtn);

        topRow.appendChild(identity);
        topRow.appendChild(selectRow);
        assignBar.appendChild(topRow);

        const actionsRow = el('div', 'sticky-bar-actions is-unknown-actions');
        const assignBtn = el('button', 'btn btn-primary', this.tr('faceReview.assignConfirmShort'));
        assignBtn.type = 'button';
        const dismissSelBtn = el('button', 'btn btn-danger-outline', this.tr('faceReview.dismissOne'));
        dismissSelBtn.type = 'button';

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
            void this.submitDecisions(batch, clean, {
                onSuccess: () => {
                    input.value = '';
                    refreshBarCounts();
                },
            });
        };

        const { wrap, input } = this.buildPersonAutocomplete('', (picked) => {
            doAssignSelected(picked);
        }, {
            submitOnPick: false,
            onInputChange: () => {
                const count = cluster.items.filter((i) => this.selectedIds.has(i.id)).length;
                assignBtn.disabled = this.busy || count === 0 || !input.value.trim();
            },
        });
        assignBtn.disabled = this.busy || initialCount === 0 || !input.value.trim();
        dismissSelBtn.disabled = this.busy || initialCount === 0;
        assignBtn.addEventListener('click', () => doAssignSelected(input.value));
        dismissSelBtn.addEventListener('click', () => {
            const picked = cluster.items.filter((i) => this.selectedIds.has(i.id));
            if (picked.length === 0)
                return;
            void this.submitDecisions(picked.map((i) => ({
                id: i.id,
                relativePath: i.relativePath,
                action: 'dismiss',
            })));
        });

        actionsRow.appendChild(wrap);
        actionsRow.appendChild(assignBtn);
        actionsRow.appendChild(dismissSelBtn);
        assignBar.appendChild(actionsRow);
        container.appendChild(assignBar);

        const grid = el('div', 'review-grid');
        const refreshBarCounts = () => {
            const count = cluster.items.filter((i) => this.selectedIds.has(i.id)).length;
            const currentIdx = (this.data.unknownClusters || []).findIndex((c) => c.clusterId === clusterId);
            const displayIdx = currentIdx >= 0 ? currentIdx + 1 : idx + 1;
            titleEl.textContent = this.tr('faceReview.clusterTitle', { index: displayIdx });
            countEl.textContent = this.tr('faceReview.selectedOfTotal', {
                selected: count,
                total: cluster.items.length,
            });
            assignBtn.disabled = this.busy || count === 0 || !input.value.trim();
            dismissSelBtn.disabled = this.busy || count === 0;
            input.disabled = this.busy;
            selectAllBtn.disabled = this.busy || count === cluster.items.length;
            clearBtn.disabled = this.busy || count === 0;
            for (const cardEl of grid.querySelectorAll('.face-card[data-face-id]')) {
                const fid = cardEl.getAttribute('data-face-id');
                const isSel = Boolean(fid && this.selectedIds.has(fid));
                cardEl.classList.toggle('is-selected', isSel);
                const cb = cardEl.querySelector('.select-check');
                if (cb)
                    cb.checked = isSel;
            }
            this.syncGridCardControls(grid);
        };

        this.activeViewApi = {
            syncBusy: refreshBarCounts,
            onItemsRemoved: (removedIds) => {
                for (const cardEl of grid.querySelectorAll('.face-card[data-face-id]')) {
                    const fid = cardEl.getAttribute('data-face-id');
                    if (fid && removedIds.has(fid)) {
                        this.unobserveCropViewports(cardEl);
                        cardEl.remove();
                    }
                }
                refreshBarCounts();
            },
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

        cluster.items.forEach((item, idx) => {
            const card = this.renderReviewCard(item, {
                suggestedName: null,
                showConfidence: false,
                selectable: true,
                clickCardToSelect: true,
                eager: idx < 8,
                getVisibleItems: () => cluster.items,
                onSelectionChange: refreshBarCounts,
            });
            card.setAttribute('data-face-id', item.id);
            grid.appendChild(card);
        });
        container.appendChild(grid);
    }

    renderSinglesDetail(container) {
        const getSingles = () => this.data.unknownSingles || [];
        const singles = getSingles();
        if (singles.length === 0) {
            this.returnToOverview({ forceRefresh: this.needsOverviewRefresh });
            return;
        }

        const selectedCount = singles.filter((i) => this.selectedIds.has(i.id)).length;
        const assignBar = el('div', 'cluster-assign-bar is-unknown-bar');

        const topRow = el('div', 'sticky-bar-top');
        const identity = el('div', 'sticky-bar-identity');
        const titleEl = el('h2', 'sticky-bar-title', this.tr('faceReview.singlesTitle'));
        const countEl = el(
            'span',
            'sticky-bar-count',
            this.tr('faceReview.selectedOfTotal', { selected: selectedCount, total: singles.length })
        );
        identity.appendChild(titleEl);
        identity.appendChild(countEl);

        const selectRow = el('div', 'sticky-bar-select-row');
        const selectAllBtn = el('button', 'btn btn-sm', this.tr('faceReview.selectAllShort'));
        selectAllBtn.type = 'button';
        selectAllBtn.disabled = this.busy || selectedCount === singles.length;
        const clearBtn = el('button', 'btn btn-sm', this.tr('faceReview.batchClearSelection'));
        clearBtn.type = 'button';
        clearBtn.disabled = this.busy || selectedCount === 0;
        selectRow.appendChild(selectAllBtn);
        selectRow.appendChild(clearBtn);

        topRow.appendChild(identity);
        topRow.appendChild(selectRow);
        assignBar.appendChild(topRow);

        const actionsRow = el('div', 'sticky-bar-actions is-unknown-actions');
        const assignBtn = el('button', 'btn btn-primary', this.tr('faceReview.assignConfirmShort'));
        assignBtn.type = 'button';
        const dismissSelBtn = el('button', 'btn btn-danger-outline', this.tr('faceReview.dismissOne'));
        dismissSelBtn.type = 'button';

        const doAssignSelected = (name) => {
            const clean = String(name || '').trim();
            if (!clean)
                return;
            const picked = getSingles().filter((i) => this.selectedIds.has(i.id));
            if (picked.length === 0)
                return;
            const batch = picked.map((i) => ({
                id: i.id,
                relativePath: i.relativePath,
                action: 'confirm',
                name: clean,
            }));
            void this.submitDecisions(batch, clean, {
                onSuccess: () => {
                    input.value = '';
                    refreshCounts();
                },
            });
        };

        const { wrap, input } = this.buildPersonAutocomplete('', (picked) => {
            doAssignSelected(picked);
        }, {
            submitOnPick: false,
            onInputChange: () => {
                const cnt = getSingles().filter((i) => this.selectedIds.has(i.id)).length;
                assignBtn.disabled = this.busy || cnt === 0 || !input.value.trim();
            },
        });
        assignBtn.disabled = this.busy || selectedCount === 0 || !input.value.trim();
        dismissSelBtn.disabled = this.busy || selectedCount === 0;
        assignBtn.addEventListener('click', () => doAssignSelected(input.value));
        dismissSelBtn.addEventListener('click', () => {
            const picked = getSingles().filter((i) => this.selectedIds.has(i.id));
            if (picked.length === 0)
                return;
            void this.submitDecisions(picked.map((i) => ({
                id: i.id,
                relativePath: i.relativePath,
                action: 'dismiss',
            })));
        });

        actionsRow.appendChild(wrap);
        actionsRow.appendChild(assignBtn);
        actionsRow.appendChild(dismissSelBtn);
        assignBar.appendChild(actionsRow);
        container.appendChild(assignBar);

        const grid = el('div', 'review-grid');
        const refreshCounts = () => {
            const currentSingles = getSingles();
            const cnt = currentSingles.filter((i) => this.selectedIds.has(i.id)).length;
            titleEl.textContent = this.tr('faceReview.singlesTitle');
            countEl.textContent = this.tr('faceReview.selectedOfTotal', {
                selected: cnt,
                total: currentSingles.length,
            });
            assignBtn.disabled = this.busy || cnt === 0 || !input.value.trim();
            dismissSelBtn.disabled = this.busy || cnt === 0;
            input.disabled = this.busy;
            selectAllBtn.disabled = this.busy || cnt === currentSingles.length;
            clearBtn.disabled = this.busy || cnt === 0;
            for (const cardEl of grid.querySelectorAll('.face-card[data-face-id]')) {
                const fid = cardEl.getAttribute('data-face-id');
                const isSel = Boolean(fid && this.selectedIds.has(fid));
                cardEl.classList.toggle('is-selected', isSel);
                const cb = cardEl.querySelector('.select-check');
                if (cb)
                    cb.checked = isSel;
            }
            this.syncGridCardControls(grid);
        };

        this.activeViewApi = {
            syncBusy: refreshCounts,
            onItemsRemoved: (removedIds) => {
                for (const cardEl of grid.querySelectorAll('.face-card[data-face-id]')) {
                    const fid = cardEl.getAttribute('data-face-id');
                    if (fid && removedIds.has(fid)) {
                        this.unobserveCropViewports(cardEl);
                        cardEl.remove();
                    }
                }
                refreshCounts();
            },
        };

        selectAllBtn.addEventListener('click', () => {
            for (const i of getSingles())
                this.selectedIds.add(i.id);
            refreshCounts();
        });
        clearBtn.addEventListener('click', () => {
            this.selectedIds.clear();
            this.lastSelectedId = null;
            refreshCounts();
        });

        singles.forEach((item, idx) => {
            const card = this.renderReviewCard(item, {
                suggestedName: null,
                showConfidence: false,
                selectable: true,
                clickCardToSelect: true,
                eager: idx < 8,
                getVisibleItems: getSingles,
                onSelectionChange: refreshCounts,
            });
            card.setAttribute('data-face-id', item.id);
            grid.appendChild(card);
        });
        container.appendChild(grid);
    }

    getAllUnknownItems() {
        if (!this.data)
            return [];
        const items = [];
        const seen = new Set();
        for (const cluster of this.data.unknownClusters || []) {
            for (const item of cluster.items || []) {
                if (item && !seen.has(item.id)) {
                    seen.add(item.id);
                    items.push(item);
                }
            }
        }
        for (const item of this.data.unknownSingles || []) {
            if (item && !seen.has(item.id)) {
                seen.add(item.id);
                items.push(item);
            }
        }
        return items;
    }

    renderAllUnknownDetail(container) {
        const getItems = () => this.getAllUnknownItems();
        const items = getItems();
        if (items.length === 0) {
            this.returnToOverview({ forceRefresh: this.needsOverviewRefresh });
            return;
        }

        const selectedCount = items.filter((i) => this.selectedIds.has(i.id)).length;
        const assignBar = el('div', 'cluster-assign-bar is-unknown-bar');

        const topRow = el('div', 'sticky-bar-top');
        const identity = el('div', 'sticky-bar-identity');
        const titleEl = el('h2', 'sticky-bar-title', this.tr('faceReview.allUnknownTitle'));
        const countEl = el(
            'span',
            'sticky-bar-count',
            this.tr('faceReview.selectedOfTotal', { selected: selectedCount, total: items.length })
        );
        identity.appendChild(titleEl);
        identity.appendChild(countEl);

        const selectRow = el('div', 'sticky-bar-select-row');
        const selectAllBtn = el('button', 'btn btn-sm', this.tr('faceReview.selectAllShort'));
        selectAllBtn.type = 'button';
        selectAllBtn.disabled = this.busy || selectedCount === items.length;
        const clearBtn = el('button', 'btn btn-sm', this.tr('faceReview.batchClearSelection'));
        clearBtn.type = 'button';
        clearBtn.disabled = this.busy || selectedCount === 0;
        selectRow.appendChild(selectAllBtn);
        selectRow.appendChild(clearBtn);

        topRow.appendChild(identity);
        topRow.appendChild(selectRow);
        assignBar.appendChild(topRow);

        const actionsRow = el('div', 'sticky-bar-actions is-unknown-actions');
        const assignBtn = el('button', 'btn btn-primary', this.tr('faceReview.assignConfirmShort'));
        assignBtn.type = 'button';
        const dismissSelBtn = el('button', 'btn btn-danger-outline', this.tr('faceReview.dismissOne'));
        dismissSelBtn.type = 'button';

        const doAssignSelected = (name) => {
            const clean = String(name || '').trim();
            if (!clean)
                return;
            const picked = getItems().filter((i) => this.selectedIds.has(i.id));
            if (picked.length === 0)
                return;
            const batch = picked.map((i) => ({
                id: i.id,
                relativePath: i.relativePath,
                action: 'confirm',
                name: clean,
            }));
            void this.submitDecisions(batch, clean, {
                onSuccess: () => {
                    input.value = '';
                    refreshCounts();
                },
            });
        };

        const { wrap, input } = this.buildPersonAutocomplete('', (picked) => {
            doAssignSelected(picked);
        }, {
            submitOnPick: false,
            onInputChange: () => {
                const cnt = getItems().filter((i) => this.selectedIds.has(i.id)).length;
                assignBtn.disabled = this.busy || cnt === 0 || !input.value.trim();
            },
        });
        assignBtn.disabled = this.busy || selectedCount === 0 || !input.value.trim();
        dismissSelBtn.disabled = this.busy || selectedCount === 0;
        assignBtn.addEventListener('click', () => doAssignSelected(input.value));
        dismissSelBtn.addEventListener('click', () => {
            const picked = getItems().filter((i) => this.selectedIds.has(i.id));
            if (picked.length === 0)
                return;
            void this.submitDecisions(picked.map((i) => ({
                id: i.id,
                relativePath: i.relativePath,
                action: 'dismiss',
            })));
        });

        actionsRow.appendChild(wrap);
        actionsRow.appendChild(assignBtn);
        actionsRow.appendChild(dismissSelBtn);
        assignBar.appendChild(actionsRow);
        container.appendChild(assignBar);

        const grid = el('div', 'review-grid');
        const refreshCounts = () => {
            const currentItems = getItems();
            const cnt = currentItems.filter((i) => this.selectedIds.has(i.id)).length;
            titleEl.textContent = this.tr('faceReview.allUnknownTitle');
            countEl.textContent = this.tr('faceReview.selectedOfTotal', {
                selected: cnt,
                total: currentItems.length,
            });
            assignBtn.disabled = this.busy || cnt === 0 || !input.value.trim();
            dismissSelBtn.disabled = this.busy || cnt === 0;
            input.disabled = this.busy;
            selectAllBtn.disabled = this.busy || cnt === currentItems.length;
            clearBtn.disabled = this.busy || cnt === 0;
            for (const cardEl of grid.querySelectorAll('.face-card[data-face-id]')) {
                const fid = cardEl.getAttribute('data-face-id');
                const isSel = Boolean(fid && this.selectedIds.has(fid));
                cardEl.classList.toggle('is-selected', isSel);
                const cb = cardEl.querySelector('.select-check');
                if (cb)
                    cb.checked = isSel;
            }
            this.syncGridCardControls(grid);
        };

        this.activeViewApi = {
            syncBusy: refreshCounts,
            onItemsRemoved: (removedIds) => {
                for (const cardEl of grid.querySelectorAll('.face-card[data-face-id]')) {
                    const fid = cardEl.getAttribute('data-face-id');
                    if (fid && removedIds.has(fid)) {
                        this.unobserveCropViewports(cardEl);
                        cardEl.remove();
                    }
                }
                refreshCounts();
            },
        };

        selectAllBtn.addEventListener('click', () => {
            for (const i of getItems())
                this.selectedIds.add(i.id);
            refreshCounts();
        });
        clearBtn.addEventListener('click', () => {
            this.selectedIds.clear();
            this.lastSelectedId = null;
            refreshCounts();
        });

        for (const item of items) {
            const card = this.renderReviewCard(item, {
                suggestedName: null,
                showConfidence: false,
                selectable: true,
                clickCardToSelect: true,
                getVisibleItems: getItems,
                onSelectionChange: refreshCounts,
            });
            card.setAttribute('data-face-id', item.id);
            grid.appendChild(card);
        }
        container.appendChild(grid);
    }
}

/**
 * PiGallery2XMPEditor Custom Action Pop-up Element (pg2-xmp-editor)
 *
 * Implements PiGallery2 v4.0 ExtensionElement<UIActionElementEnvironment<TagEditorSubmitData>>:
 * - Styled natively for PiGallery2's default "modern" theme (Bootstrap 5.3.8 light & dark modes)
 *   plus automatic CSS variable inheritance for "classic" and custom user themes
 * - Live data-bs-theme sync via MutationObserver on <html> (works in Firefox, Chrome & Safari)
 * - German (when PiGallery2 locale starts with "de") and default English
 * - Fast pre-cached thumbnail preview, interactive MWG-RS face boxes (confirmed / suggested /
 *   unknown + drag-to-draw), 0-5 star rating, assigned tag pills, keyboard-friendly autocomplete
 *   with module-level taxonomy & people caches, Last 5, and a single Save button
 * - Strictly DOM/textContent rendering (no innerHTML with user data)
 */
const DEFAULT_MESSAGES = {
    'editor.modalTitle': 'Edit metadata',
    'editor.ratingLabel': 'Rating',
    'editor.clearRating': 'Clear rating',
    'editor.setRatingAria.one': 'Rate {count} star',
    'editor.setRatingAria.other': 'Rate {count} stars',
    'editor.assignedTags': 'Assigned tags ({count})',
    'editor.noTags': 'No tags assigned yet.',
    'editor.removeTagAria': 'Remove tag "{tag}"',
    'editor.addNewTag': 'Add new tag',
    'editor.placeholder': 'Type or choose a tag…',
    'editor.createNew': '+ Create new: "{tag}"',
    'editor.lastFive': 'Last 5',
    'editor.save': 'Save',
    'editor.saving': 'Saving…',
    'editor.savingSidecar': 'Saving sidecar & database…',
    'editor.refreshingGallery': 'Sidecar saved — refreshing gallery…',
    'editor.savedStatus': 'Sidecar saved',
    'editor.savedBtn': 'Saved',
    'editor.saveError': 'Save failed',
    'editor.savedToast': 'Sidecar & PiGallery2 DB saved',
    'editor.faceWord.one': '{count} face',
    'editor.faceWord.other': '{count} faces',
    'editor.suggestionWord.one': '{count} suggestion',
    'editor.suggestionWord.other': '{count} suggestions',
    'editor.noFacesDetected': 'No faces detected',
    'editor.toggleBoxesShow': 'Show boxes',
    'editor.toggleBoxesHide': 'Hide boxes',
    'editor.addFaceBtn': '+ Add face',
    'editor.cancelDrawBtn': 'Cancel draw',
    'editor.drawHint': 'Drag on the photo to draw a face box…',
    'editor.faceConfirmedBadge': 'Confirmed',
    'editor.faceUnsavedBadge': 'Unsaved',
    'editor.faceSuggestedBadge': 'Suggestion · {pct}%',
    'editor.faceUnknownBadge': 'Unknown face',
    'editor.faceNewBadge': 'New face',
    'editor.faceAdjustHint': 'Drag box to move or handles to resize',
    'editor.confirmSuggestionBtn': 'Confirm: {name}',
    'editor.personPlaceholder': 'Type or pick a person…',
    'editor.applyFaceBtn': 'Apply',
    'editor.dismissFaceBtn': 'Dismiss',
    'editor.removeFaceBtn': 'Remove',
    'editor.closeFaceBtn': 'Done',
    'editor.faceCreateNew': '+ New person: "{name}"',
    'editor.faceWarningPrefix': 'Face recognition: ',
    'editor.rescanFacesBtn': 'Rescan faces',
    'editor.rescanningFacesBtn': 'Scanning…',
    'editor.rescanFoundToast.one': 'Found 1 new face',
    'editor.rescanFoundToast.other': 'Found {count} new faces',
    'editor.rescanNoneToast': 'No new faces found',
    'editor.rescanErrorToast': 'Face scan failed',
    'editor.unsavedWarning': 'You have unsaved changes. Save before closing?',
    'editor.unsavedDiscardBtn': 'Discard & close',
    'editor.unsavedKeepBtn': 'Keep editing',
    'editor.unsavedDiscardedToast': 'Closed with unsaved changes',
    'editor.zoomInAria': 'Zoom in',
    'editor.zoomOutAria': 'Zoom out',
    'editor.zoomResetAria': 'Reset zoom',
};
const I18N_CACHE_PREFIX = 'pg2_xmp_i18n_v1_';
const memoryCatalogCache = new Map();
const LAST5_STORAGE_KEY = 'pg2_xmp_last5_tags';
const CLIENT_TAXONOMY_TTL_MS = 15 * 60 * 1000;
const CLIENT_TAXONOMY_PARTIAL_TTL_MS = 10 * 1000;
const CLIENT_PEOPLE_TTL_MS = 5 * 60 * 1000;
const clientTaxonomyCache = new Map();
const clientPeopleCache = new Map();
function getUserCacheKey(user) {
    if (!user)
        return 'anon';
    return `${user.name || ''}:${user.role ?? ''}`;
}
function resolveLocale(ctxLocale) {
    return String(ctxLocale ||
        document.documentElement.lang ||
        navigator.language ||
        'en')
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
    if (attr === 'dark')
        return 'dark';
    if (attr === 'light')
        return 'light';
    return 'light';
}
function normalizeClientTag(raw, delimiter = '|') {
    return String(raw || '')
        .split(/[|/>\\]/)
        .map((s) => s.trim())
        .filter(Boolean)
        .join(delimiter);
}
function getLeaf(tag, delimiter = '|') {
    const parts = String(tag || '').split(delimiter);
    return parts[parts.length - 1] || tag;
}
function formatTagPath(tag, delimiter = '|') {
    return String(tag || '').split(delimiter).join(' / ');
}
function loadLocalLastFive() {
    try {
        const parsed = JSON.parse(localStorage.getItem(LAST5_STORAGE_KEY) || '[]');
        return Array.isArray(parsed) ? parsed.map(String).slice(0, 5) : [];
    }
    catch {
        return [];
    }
}
function saveLocalLastFive(tags) {
    try {
        localStorage.setItem(LAST5_STORAGE_KEY, JSON.stringify(tags.slice(0, 5)));
    }
    catch {
        // Ignore storage errors in restricted contexts
    }
}
function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className)
        node.className = className;
    if (text !== undefined)
        node.textContent = text;
    return node;
}
function clamp01(v) {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}
function clientFaceBoxIoU(a, b) {
    if (!a || !b)
        return 0;
    const ax1 = a.x - a.w / 2;
    const ay1 = a.y - a.h / 2;
    const ax2 = a.x + a.w / 2;
    const ay2 = a.y + a.h / 2;
    const bx1 = b.x - b.w / 2;
    const by1 = b.y - b.h / 2;
    const bx2 = b.x + b.w / 2;
    const by2 = b.y + b.h / 2;
    const iw = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1));
    const ih = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
    const inter = iw * ih;
    if (inter <= 0)
        return 0;
    const union = a.w * a.h + b.w * b.h - inter;
    return union > 0 ? inter / union : 0;
}
function clientFaceBoxOverlaps(a, b) {
    if (!a || !b)
        return false;
    if (clientFaceBoxIoU(a, b) >= 0.3)
        return true;
    const ax1 = a.x - a.w / 2;
    const ax2 = a.x + a.w / 2;
    const ay1 = a.y - a.h / 2;
    const ay2 = a.y + a.h / 2;
    const bx1 = b.x - b.w / 2;
    const bx2 = b.x + b.w / 2;
    const by1 = b.y - b.h / 2;
    const by2 = b.y + b.h / 2;
    const aCenterInB = a.x >= bx1 && a.x <= bx2 && a.y >= by1 && a.y <= by2;
    const bCenterInA = b.x >= ax1 && b.x <= ax2 && b.y >= ay1 && b.y <= ay2;
    if (aCenterInB && bCenterInA) {
        const areaA = Math.max(1e-6, a.w * a.h);
        const areaB = Math.max(1e-6, b.w * b.h);
        const ratio = areaA / areaB;
        return ratio >= 0.25 && ratio <= 4;
    }
    return false;
}
const FACE_RESIZE_HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
export function computeAdjustedFaceBox(originBox, mode, dxNorm, dyNorm, minSide = 0.015) {
    const left = clamp01(originBox.x - originBox.w / 2);
    const top = clamp01(originBox.y - originBox.h / 2);
    const right = clamp01(originBox.x + originBox.w / 2);
    const bottom = clamp01(originBox.y + originBox.h / 2);
    const origW = Math.max(0.001, right - left);
    const origH = Math.max(0.001, bottom - top);
    const minW = Math.min(Math.max(0.004, minSide), origW);
    const minH = Math.min(Math.max(0.004, minSide), origH);
    let nextLeft = left;
    let nextTop = top;
    let nextRight = right;
    let nextBottom = bottom;
    if (mode === 'move') {
        nextLeft = Math.max(0, Math.min(1 - origW, left + dxNorm));
        nextTop = Math.max(0, Math.min(1 - origH, top + dyNorm));
        nextRight = nextLeft + origW;
        nextBottom = nextTop + origH;
    }
    else {
        if (mode.includes('w')) {
            nextLeft = Math.max(0, Math.min(right - minW, left + dxNorm));
        }
        if (mode.includes('e')) {
            nextRight = Math.min(1, Math.max(left + minW, right + dxNorm));
        }
        if (mode.includes('n')) {
            nextTop = Math.max(0, Math.min(bottom - minH, top + dyNorm));
        }
        if (mode.includes('s')) {
            nextBottom = Math.min(1, Math.max(top + minH, bottom + dyNorm));
        }
    }
    const nextW = Math.max(0.001, nextRight - nextLeft);
    const nextH = Math.max(0.001, nextBottom - nextTop);
    return {
        x: Math.round((nextLeft + nextW / 2) * 1e6) / 1e6,
        y: Math.round((nextTop + nextH / 2) * 1e6) / 1e6,
        w: Math.round(nextW * 1e6) / 1e6,
        h: Math.round(nextH * 1e6) / 1e6,
    };
}
const CLIENT_VIDEO_EXTENSIONS = [
    '.mp4',
    '.webm',
    '.ogv',
    '.ogg',
    '.avi',
    '.mkv',
    '.mov',
    '.wmv',
    '.flv',
    '.mts',
    '.m2ts',
    '.mpg',
    '.mpeg',
    '.3gp',
    '.m4v',
    '.vob',
    '.divx',
    '.xvid',
    '.ts',
];
function isVideoMediaClient(media) {
    if (!media)
        return false;
    if (media.metadata && typeof media.metadata.duration === 'number') {
        return true;
    }
    const lower = String(media.name || '').toLowerCase();
    return CLIENT_VIDEO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}
function getMediaSegments(media) {
    const parts = [];
    if (media?.directory?.path) {
        parts.push(...String(media.directory.path).replace(/\\/g, '/').split('/'));
    }
    if (media?.directory?.name) {
        parts.push(String(media.directory.name));
    }
    if (media?.name) {
        parts.push(String(media.name));
    }
    return parts.filter((s) => s.length > 0 && s !== '.');
}
/**
 * Reuses the already-loaded gallery tile or lightbox <img> from the page DOM
 * so the popup preview paints in 0ms with zero server/thumbnail roundtrip.
 */
function findLoadedPreviewSrc(media) {
    const segments = getMediaSegments(media);
    if (segments.length === 0)
        return null;
    const targetPath = `/${segments.join('/')}`.toLowerCase();
    const targetName = `/${segments[segments.length - 1]}`.toLowerCase();
    let bestSrc = null;
    let bestScore = -1;
    const imgs = document.querySelectorAll('img');
    for (const candidate of imgs) {
        if (!candidate.complete || candidate.naturalWidth <= 16)
            continue;
        const rawSrc = candidate.currentSrc || candidate.src || '';
        if (!rawSrc || rawSrc.startsWith('data:') || rawSrc.includes('/xmp/preview'))
            continue;
        let decoded = rawSrc;
        try {
            decoded = decodeURIComponent(rawSrc);
        }
        catch {
            // Keep rawSrc if malformed percent encoding
        }
        const lower = decoded.replace(/\\/g, '/').toLowerCase();
        const exactMatch = lower.includes(`${targetPath}/`) ||
            lower.endsWith(targetPath) ||
            lower.includes(`${targetPath}?`);
        const nameMatch = !exactMatch &&
            segments.length === 1 &&
            (lower.includes(`${targetName}/`) ||
                lower.endsWith(targetName) ||
                lower.includes(`${targetName}?`));
        if (!exactMatch && !nameMatch)
            continue;
        const w = candidate.naturalWidth;
        const score = (exactMatch ? 10000 : 0) + Math.min(w, 1200);
        if (score > bestScore) {
            bestScore = score;
            bestSrc = rawSrc;
        }
    }
    return bestSrc;
}
const STYLES = `
:host {
  display: block;
  width: 100%;
  box-sizing: border-box;
  container-type: inline-size;
  font-family: var(--bs-body-font-family, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif);
  font-size: var(--bs-body-font-size, 0.875rem);
  line-height: var(--bs-body-line-height, 1.5);
  color: var(--bs-body-color, #212529);
  accent-color: var(--bs-primary, #0d6efd);
}

*, *::before, *::after {
  box-sizing: border-box;
}

[hidden] {
  display: none !important;
}

.xmp-editor {
  --pg-bg: var(--bs-body-bg, #ffffff);
  --pg-surface: var(--bs-tertiary-bg, #f8f9fa);
  --pg-surface-2: var(--bs-secondary-bg, #e9ecef);
  --pg-photo-bg: var(--item-background, #e4e4e7);
  --pg-fg: var(--bs-body-color, #212529);
  --pg-fg-emphasis: var(--bs-emphasis-color, #000000);
  --pg-muted: var(--bs-secondary-color, rgba(33, 37, 41, 0.75));
  --pg-border: var(--bs-border-color, #d4d4d8);
  --pg-separator: var(--separator-color, var(--bs-border-color, #d4d4d8));
  --pg-primary: var(--bs-primary, #0d6efd);
  --pg-primary-hover: #0b5ed7;
  --pg-primary-border: #0a58ca;
  --pg-focus-ring: var(--bs-focus-ring-color, rgba(13, 110, 253, 0.25));
  --pg-pill-bg: var(--bs-primary-bg-subtle, #cfe2ff);
  --pg-pill-border: var(--bs-primary-border-subtle, #9ec5fe);
  --pg-pill-fg: var(--bs-primary-text-emphasis, #052c65);
  --pg-pill-new-bg: var(--bs-success-bg-subtle, #d1e7dd);
  --pg-pill-new-border: var(--bs-success-border-subtle, #a3cfbb);
  --pg-pill-new-fg: var(--bs-success-text-emphasis, #0a3622);
  --pg-warn-bg: var(--bs-warning-bg-subtle, #fff3cd);
  --pg-warn-border: var(--bs-warning-border-subtle, #ffe69c);
  --pg-warn-fg: var(--bs-warning-text-emphasis, #664d03);
  --pg-danger: var(--bs-danger, #dc3545);
  --pg-btn-tertiary-hover-bg: #d3d4d5;
  --pg-btn-tertiary-hover-border: #c6c7c8;
  --pg-row-hover: rgba(var(--bs-emphasis-color-rgb, 0, 0, 0), 0.05);
  --pg-star: var(--bs-warning, #ffc107);
  --pg-star-empty: #a1a1aa;
  --pg-radius: var(--bs-border-radius, 0.375rem);
  --pg-radius-sm: var(--bs-border-radius-sm, 0.25rem);
  --pg-item-radius: var(--item-radius, 0.5rem);
  --pg-popover-border: var(--popover-border, 1px solid var(--pg-border));
  --pg-popover-shadow: var(--popover-shadow, 0 1px 2px rgba(0, 0, 0, 0.12), 0 8px 24px rgba(0, 0, 0, 0.18));
  --pg-ease: var(--transition-easing, cubic-bezier(0.2, 0.8, 0.2, 1));

  color: var(--pg-fg);
  background: transparent;
}

.xmp-editor[data-bs-theme="dark"] {
  --pg-bg: var(--bs-body-bg, #18181b);
  --pg-surface: var(--bs-tertiary-bg, #1f1f23);
  --pg-surface-2: var(--bs-secondary-bg, #27272a);
  --pg-photo-bg: var(--item-background, #2a2a2e);
  --pg-fg: var(--bs-body-color, #dee2e6);
  --pg-fg-emphasis: var(--bs-emphasis-color, #ffffff);
  --pg-muted: var(--bs-secondary-color, rgba(222, 226, 230, 0.75));
  --pg-border: var(--bs-border-color, #495057);
  --pg-separator: var(--separator-color, var(--bs-border-color, #495057));
  --pg-pill-bg: var(--bs-primary-bg-subtle, #031633);
  --pg-pill-border: var(--bs-primary-border-subtle, #084298);
  --pg-pill-fg: var(--bs-primary-text-emphasis, #6ea8fe);
  --pg-pill-new-bg: var(--bs-success-bg-subtle, #051b11);
  --pg-pill-new-border: var(--bs-success-border-subtle, #0f5132);
  --pg-pill-new-fg: var(--bs-success-text-emphasis, #75b798);
  --pg-warn-bg: var(--bs-warning-bg-subtle, #332701);
  --pg-warn-border: var(--bs-warning-border-subtle, #997404);
  --pg-warn-fg: var(--bs-warning-text-emphasis, #ffda6a);
  --pg-btn-tertiary-hover-bg: #424649;
  --pg-btn-tertiary-hover-border: #373b3e;
  --pg-row-hover: rgba(var(--bs-emphasis-color-rgb, 255, 255, 255), 0.06);
  --pg-star-empty: #71717a;
}

.layout {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

@container (min-width: 520px) {
  .layout {
    display: grid;
    grid-template-columns: minmax(240px, 46%) 1fr;
    align-items: start;
    gap: 1.25rem;
  }
}

.photo-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: var(--pg-surface);
  border: 1px solid var(--pg-border);
  border-radius: var(--pg-item-radius);
  overflow: hidden;
}

.photo-stage {
  position: relative;
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 0;
  padding: 0;
  overflow: hidden;
  user-select: none;
  touch-action: pan-y;
}

.photo-stage.is-zoomed,
.photo-stage.is-drawing {
  touch-action: none;
}

.photo-stage.is-zoomed:not(.is-drawing) {
  cursor: grab;
}

.photo-stage.is-panning {
  cursor: grabbing !important;
}

.photo-frame {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  max-width: 100%;
  line-height: 0;
  transform-origin: center center;
  will-change: transform;
}

.photo-frame.drawing {
  cursor: crosshair;
  touch-action: none;
}

.photo-frame img {
  display: block;
  max-width: 100%;
  max-height: 320px;
  width: auto;
  height: auto;
  object-fit: contain;
  border-radius: var(--pg-radius-sm) var(--pg-radius-sm) 0 0;
  pointer-events: none;
}

@container (min-width: 640px) {
  .photo-frame img {
    max-height: 54vh;
  }
}

.zoom-controls {
  position: absolute;
  right: 0.45rem;
  bottom: 0.45rem;
  z-index: 6;
  display: inline-flex;
  align-items: center;
  border-radius: var(--pg-radius);
  background: rgba(24, 24, 27, 0.72);
  border: 1px solid rgba(255, 255, 255, 0.22);
  backdrop-filter: blur(4px);
  overflow: hidden;
}

.zoom-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1.65rem;
  height: 1.65rem;
  padding: 0 0.35rem;
  border: none;
  border-right: 1px solid rgba(255, 255, 255, 0.16);
  background: transparent;
  color: #ffffff;
  font-family: inherit;
  font-size: 0.85rem;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
}

.zoom-btn:last-child {
  border-right: none;
}

.zoom-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.16);
}

.zoom-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.zoom-reset-btn {
  min-width: 2.75rem;
  font-size: 0.72rem;
  font-variant-numeric: tabular-nums;
}

.face-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.face-overlay.drawing {
  pointer-events: auto;
}

.face-overlay.drawing .face-box {
  pointer-events: none;
}

.face-box {
  position: absolute;
  box-sizing: border-box;
  pointer-events: auto;
  background: transparent;
  border: 2px solid var(--pg-primary);
  border-radius: 3px;
  padding: 0;
  margin: 0;
  cursor: pointer;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45);
  transition: box-shadow 0.12s var(--pg-ease), background-color 0.12s var(--pg-ease);
}

.face-box:hover {
  background: rgba(13, 110, 253, 0.14);
}

.face-box.editable {
  cursor: move;
  touch-action: none;
}

.face-box.is-adjusting {
  transition: none;
}

.face-box.unsaved {
  border-color: var(--bs-success, #198754);
}

.face-box.unsaved:hover {
  background: rgba(25, 135, 84, 0.16);
}

.face-box.suggested {
  border-style: dashed;
  border-color: var(--pg-star);
}

.face-box.suggested:hover {
  background: rgba(255, 193, 7, 0.18);
}

.face-box.unknown {
  border-style: dashed;
  border-color: #e4e4e7;
}

.face-box.unknown:hover {
  background: rgba(255, 255, 255, 0.16);
}

.face-box.selected {
  box-shadow: 0 0 0 2px #ffffff, 0 0 0 4px var(--pg-primary);
  z-index: 3;
}

.face-box.unsaved.selected {
  box-shadow: 0 0 0 2px #ffffff, 0 0 0 4px var(--bs-success, #198754);
}

.face-handle {
  position: absolute;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #ffffff;
  border: 2px solid var(--pg-primary);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.45);
  transform: translate(-50%, -50%) scale(calc(1 / var(--pg-zoom, 1)));
  touch-action: none;
  z-index: 4;
}

.face-handle::after {
  content: '';
  position: absolute;
  inset: -7px;
}

.face-box.unsaved .face-handle {
  border-color: var(--bs-success, #198754);
}

.face-handle-nw { left: 0%; top: 0%; cursor: nwse-resize; }
.face-handle-n  { left: 50%; top: 0%; cursor: ns-resize; }
.face-handle-ne { left: 100%; top: 0%; cursor: nesw-resize; }
.face-handle-e  { left: 100%; top: 50%; cursor: ew-resize; }
.face-handle-se { left: 100%; top: 100%; cursor: nwse-resize; }
.face-handle-s  { left: 50%; top: 100%; cursor: ns-resize; }
.face-handle-sw { left: 0%; top: 100%; cursor: nesw-resize; }
.face-handle-w  { left: 0%; top: 50%; cursor: ew-resize; }

.face-box-label {
  position: absolute;
  left: 50%;
  top: calc(100% + 2px);
  transform: translateX(-50%) scale(calc(1 / var(--pg-zoom, 1)));
  transform-origin: top center;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 1px 5px;
  border-radius: 3px;
  font-size: 0.6875rem;
  font-weight: 600;
  line-height: 1.3;
  color: #ffffff;
  background: rgba(13, 110, 253, 0.9);
  pointer-events: none;
}

.face-box.unsaved .face-box-label {
  color: #ffffff;
  background: rgba(25, 135, 84, 0.92);
}

.face-box.suggested .face-box-label {
  color: #18181b;
  background: rgba(255, 193, 7, 0.94);
}

.face-box.unknown .face-box-label {
  color: #ffffff;
  background: rgba(24, 24, 27, 0.82);
}

.face-draw-rect {
  position: absolute;
  border: 2px dashed var(--pg-primary);
  background: rgba(13, 110, 253, 0.18);
  border-radius: 3px;
  pointer-events: none;
}

.photo-caption {
  padding: 0.4rem 0.75rem;
  border-top: 1px solid var(--pg-separator);
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--pg-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.face-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.35rem;
  padding: 0.4rem 0.65rem;
  border-top: 1px solid var(--pg-separator);
  background: var(--pg-bg);
}

.face-summary {
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--pg-muted);
}

.face-toolbar-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.3rem;
}

.btn-sm {
  font-size: 0.75rem;
  padding: 0.2rem 0.5rem;
  line-height: 1.35;
}

.btn-tertiary.active-mode {
  background: var(--pg-pill-bg);
  border-color: var(--pg-pill-border);
  color: var(--pg-pill-fg);
  font-weight: 500;
}

.face-draw-hint {
  padding: 0.35rem 0.75rem;
  border-top: 1px solid var(--pg-separator);
  background: var(--pg-pill-bg);
  color: var(--pg-pill-fg);
  font-size: 0.75rem;
}

.face-warning {
  padding: 0.4rem 0.75rem;
  border-top: 1px solid var(--pg-warn-border);
  background: var(--pg-warn-bg);
  color: var(--pg-warn-fg);
  font-size: 0.75rem;
  line-height: 1.35;
}

.face-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  padding: 0.45rem 0.75rem;
  border-top: 1px solid var(--pg-separator);
  background: var(--pg-surface);
}

.face-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.15rem 0.5rem;
  font-family: inherit;
  font-size: 0.75rem;
  font-weight: 500;
  border-radius: var(--bs-border-radius-pill, 50rem);
  cursor: pointer;
  border: 1px solid var(--pg-pill-border);
  background: var(--pg-pill-bg);
  color: var(--pg-pill-fg);
}

.face-chip.unsaved {
  border-color: var(--pg-pill-new-border);
  background: var(--pg-pill-new-bg);
  color: var(--pg-pill-new-fg);
}

.face-chip.suggested {
  border-style: dashed;
  border-color: var(--pg-warn-border);
  background: var(--pg-warn-bg);
  color: var(--pg-warn-fg);
}

.face-chip.unknown {
  border-style: dashed;
  border-color: var(--pg-border);
  background: var(--pg-bg);
  color: var(--pg-muted);
}

.face-chip.selected {
  outline: 2px solid var(--pg-primary);
  outline-offset: 1px;
}

.face-chip.unsaved.selected {
  outline-color: var(--bs-success, #198754);
}

.face-editor-card {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  padding: 0.6rem 0.75rem;
  border-top: 1px solid var(--pg-separator);
  background: var(--pg-bg);
}

.face-editor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.face-status-badge {
  font-size: 0.72rem;
  font-weight: 600;
  color: var(--pg-muted);
}

.face-adjust-hint {
  font-size: 0.72rem;
  color: var(--pg-muted);
}

.face-quick-confirm {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}

.btn-confirm-quick {
  background: var(--pg-warn-bg);
  border: 1px solid var(--pg-warn-border);
  color: var(--pg-warn-fg);
  border-radius: var(--pg-radius);
  padding: 0.25rem 0.55rem;
  font-family: inherit;
  font-size: 0.78rem;
  font-weight: 600;
  cursor: pointer;
}

.btn-confirm-quick:hover {
  filter: brightness(0.96);
}

.face-editor-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.35rem;
}

.face-editor-actions-group {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
}

.btn-danger-outline {
  background: transparent;
  color: var(--pg-danger);
  border: 1px solid var(--pg-danger);
  border-radius: var(--pg-radius);
  cursor: pointer;
  font-family: inherit;
}

.btn-danger-outline:hover {
  background: rgba(220, 53, 69, 0.1);
}

.edit-pane {
  display: flex;
  flex-direction: column;
  gap: 1.1rem;
  min-width: 0;
}

.section {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.section-label {
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--pg-muted);
  margin: 0;
}

.rating-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.stars {
  display: inline-flex;
  align-items: center;
  gap: 0.15rem;
  padding: 0.2rem 0.5rem;
  border-radius: var(--pg-radius);
  border: 1px solid var(--pg-border);
  background: var(--pg-surface);
  transition: border-color 0.15s var(--pg-ease);
}

.stars:hover {
  border-color: rgba(255, 193, 7, 0.55);
}

.stars.unsaved {
  border-color: var(--bs-success, #198754);
  box-shadow: 0 0 0 1px rgba(25, 135, 84, 0.25);
  background: var(--pg-pill-new-bg);
}

.stars.unsaved:hover {
  border-color: var(--bs-success, #198754);
}

.star-btn {
  background: transparent;
  border: none;
  padding: 0.15rem 0.2rem;
  cursor: pointer;
  font-size: 1.35rem;
  line-height: 1;
  color: var(--pg-star-empty);
  transition: transform 0.14s var(--pg-ease), color 0.14s var(--pg-ease), opacity 0.14s var(--pg-ease), filter 0.14s var(--pg-ease);
}

.star-btn.filled {
  color: var(--pg-star);
}

.star-btn.hovered {
  color: var(--pg-star);
  transform: scale(1.1);
  filter: drop-shadow(0 0 4px rgba(255, 193, 7, 0.35));
}

.star-btn.hovered.hover-target {
  transform: scale(1.22);
}

.star-btn.hover-dim {
  color: var(--pg-star);
  opacity: 0.38;
}

.star-btn:focus-visible {
  outline: 2px solid var(--pg-primary);
  outline-offset: 1px;
  border-radius: var(--pg-radius-sm);
}

.btn-tertiary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--pg-border);
  background: var(--pg-bg);
  color: var(--pg-fg);
  border-radius: var(--pg-radius);
  font-family: inherit;
  cursor: pointer;
  transition: background-color 0.15s var(--pg-ease), border-color 0.15s var(--pg-ease);
}

.btn-tertiary:hover {
  background: var(--pg-btn-tertiary-hover-bg);
  border-color: var(--pg-btn-tertiary-hover-border);
  color: var(--pg-fg-emphasis);
}

.rating-clear {
  width: 2rem;
  height: 2rem;
  font-size: 1rem;
  line-height: 1;
}

.pills {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
}

.empty-hint {
  font-size: 0.8125rem;
  color: var(--pg-muted);
}

.pill {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  background: var(--pg-pill-bg);
  border: 1px solid var(--pg-pill-border);
  color: var(--pg-pill-fg);
  border-radius: var(--bs-border-radius-pill, 50rem);
  padding: 0.2rem 0.6rem;
  font-size: 0.8125rem;
  font-weight: 500;
  line-height: 1.3;
  transition: background-color 0.15s var(--pg-ease), border-color 0.15s var(--pg-ease), color 0.15s var(--pg-ease);
}

.pill.pill-new {
  background: var(--pg-pill-new-bg);
  border-color: var(--pg-pill-new-border);
  color: var(--pg-pill-new-fg);
}

.pill-remove {
  background: transparent;
  border: none;
  color: inherit;
  cursor: pointer;
  padding: 0 0.1rem;
  font-size: 0.95rem;
  line-height: 1;
  opacity: 0.75;
}

.pill-remove:hover {
  opacity: 1;
}

.autocomplete-wrap {
  position: relative;
  min-width: 0;
}

.form-control {
  display: block;
  width: 100%;
  background: var(--pg-bg);
  border: 1px solid var(--pg-border);
  color: var(--pg-fg);
  border-radius: var(--pg-radius);
  padding: 0.42rem 0.65rem;
  font-family: inherit;
  font-size: 0.875rem;
  line-height: 1.4;
  transition: border-color 0.15s var(--pg-ease), box-shadow 0.15s var(--pg-ease);
}

.form-control::placeholder {
  color: var(--pg-muted);
  opacity: 0.8;
}

.form-control:focus {
  outline: none;
  border-color: var(--pg-primary);
  box-shadow: 0 0 0 0.2rem var(--pg-focus-ring);
}

.suggestions {
  margin-top: 0.3rem;
  border: var(--pg-popover-border);
  border-radius: var(--pg-radius);
  background: var(--pg-bg);
  box-shadow: var(--pg-popover-shadow);
  overflow: hidden;
}

.suggestion-item {
  display: block;
  width: 100%;
  text-align: left;
  background: transparent;
  border: none;
  border-bottom: 1px solid var(--pg-separator);
  color: var(--pg-fg);
  padding: 0.45rem 0.7rem;
  cursor: pointer;
  font-family: inherit;
  font-size: 0.8125rem;
}

.suggestion-item:last-child {
  border-bottom: none;
}

.suggestion-item:hover,
.suggestion-item.highlighted {
  background: var(--pg-row-hover);
}

.suggestion-create {
  color: var(--pg-pill-fg);
  font-weight: 500;
}

.last5 {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
}

.last5-btn {
  background: var(--pg-surface);
  border: 1px solid var(--pg-border);
  color: var(--pg-fg);
  border-radius: var(--bs-border-radius-pill, 50rem);
  padding: 0.2rem 0.65rem;
  font-family: inherit;
  font-size: 0.8125rem;
  cursor: pointer;
  transition: background-color 0.15s var(--pg-ease), border-color 0.15s var(--pg-ease), color 0.15s var(--pg-ease);
}

.last5-btn:hover {
  background: var(--pg-surface-2);
  color: var(--pg-fg-emphasis);
}

.last5-btn.active {
  border-color: var(--pg-pill-border);
  color: var(--pg-pill-fg);
  background: var(--pg-pill-bg);
  font-weight: 500;
}

.save-progress-track {
  position: relative;
  width: 100%;
  height: 3px;
  border-radius: 999px;
  background: var(--pg-surface-2);
  overflow: hidden;
  margin-top: 0.75rem;
}

.save-progress-bar {
  position: absolute;
  inset: 0;
  width: 40%;
  border-radius: 999px;
  background: var(--pg-primary);
  animation: xmp-progress-slide 1.15s ease-in-out infinite;
}

.save-progress-track.phase-refreshing .save-progress-bar {
  background: var(--pg-pill-new-fg);
  opacity: 0.85;
}

@keyframes xmp-progress-slide {
  0% {
    transform: translateX(-110%);
  }
  100% {
    transform: translateX(280%);
  }
}

@keyframes xmp-spin {
  to {
    transform: rotate(360deg);
  }
}

.xmp-spinner {
  display: inline-block;
  width: 0.85rem;
  height: 0.85rem;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: xmp-spin 0.7s linear infinite;
  flex-shrink: 0;
}

.footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding-top: 0.9rem;
  border-top: 1px solid var(--pg-separator);
  margin-top: 0.5rem;
}

.footer.has-progress {
  margin-top: 0.35rem;
  border-top: none;
  padding-top: 0.55rem;
}

.save-status {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  min-width: 0;
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--pg-muted);
}

.save-status.phase-refreshing {
  color: var(--pg-pill-new-fg);
}

.save-status.phase-error {
  color: var(--pg-danger);
}

.save-status-check {
  font-weight: 700;
  flex-shrink: 0;
}

.save-status-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.btn-primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.45rem;
  background: var(--pg-primary);
  color: #ffffff;
  border: 1px solid var(--pg-primary);
  border-radius: var(--pg-radius);
  padding: 0.45rem 1rem;
  font-family: inherit;
  font-weight: 500;
  font-size: 0.875rem;
  line-height: 1.4;
  cursor: pointer;
  flex-shrink: 0;
  margin-left: auto;
  transition: background-color 0.15s var(--pg-ease), border-color 0.15s var(--pg-ease);
}

.btn-primary:hover:not(:disabled) {
  background: var(--pg-primary-hover);
  border-color: var(--pg-primary-border);
}

.unsaved-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.6rem;
  margin-top: 0.75rem;
  padding: 0.6rem 0.8rem;
  border-radius: var(--pg-radius);
  border: 1px solid var(--pg-warn-border);
  background: var(--pg-warn-bg);
  color: var(--pg-warn-fg);
  font-size: 0.8125rem;
  font-weight: 500;
}

.unsaved-banner-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
}

.btn-primary:disabled {
  opacity: 0.72;
  cursor: wait;
}
`;
const TEMPLATE = `
<div class="xmp-editor" id="editor-root">
  <div class="layout">
    <div class="photo-card">
      <div class="photo-stage" id="photo-stage">
        <div class="photo-frame" id="photo-frame">
          <img id="photo-preview" alt="" decoding="async" loading="eager" />
          <div class="face-overlay" id="face-overlay" hidden></div>
        </div>
        <div class="zoom-controls" id="zoom-controls">
          <button type="button" class="zoom-btn" id="zoom-out-btn">−</button>
          <button type="button" class="zoom-btn zoom-reset-btn" id="zoom-reset-btn">100%</button>
          <button type="button" class="zoom-btn" id="zoom-in-btn">+</button>
        </div>
      </div>
      <div class="photo-caption" id="photo-name"></div>
      <div class="face-toolbar" id="face-toolbar" hidden>
        <span class="face-summary" id="face-summary"></span>
        <div class="face-toolbar-actions">
          <button type="button" class="btn-tertiary btn-sm" id="toggle-faces-btn"></button>
          <button type="button" class="btn-tertiary btn-sm" id="add-face-btn"></button>
          <button type="button" class="btn-tertiary btn-sm" id="rescan-faces-btn" hidden></button>
        </div>
      </div>
      <div class="face-draw-hint" id="face-draw-hint" hidden></div>
      <div class="face-warning" id="face-warning" hidden></div>
      <div class="face-chips" id="face-chips" hidden></div>
      <div class="face-editor-card" id="face-editor-card" hidden>
        <div class="face-editor-head">
          <span class="face-status-badge" id="face-status-badge"></span>
          <button type="button" class="btn-tertiary btn-sm" id="face-close-btn"></button>
        </div>
        <div class="face-adjust-hint" id="face-adjust-hint" hidden></div>
        <div class="face-quick-confirm" id="face-quick-confirm" hidden></div>
        <div class="autocomplete-wrap">
          <input type="text" class="form-control" id="face-name-input" autocomplete="off" />
          <div class="suggestions" id="face-person-suggestions" hidden></div>
        </div>
        <div class="face-editor-actions">
          <button type="button" class="btn-danger-outline btn-sm" id="face-remove-btn"></button>
          <div class="face-editor-actions-group">
            <button type="button" class="btn-primary btn-sm" id="face-apply-btn"></button>
          </div>
        </div>
      </div>
    </div>

    <div class="edit-pane">
      <div class="section">
        <div class="section-label" id="lbl-rating"></div>
        <div class="rating-row" id="rating-row"></div>
      </div>

      <div class="section">
        <div class="section-label" id="lbl-assigned"></div>
        <div class="pills" id="assigned-pills"></div>
      </div>

      <div class="section">
        <div class="section-label" id="lbl-add-tag"></div>
        <div class="autocomplete-wrap">
          <input type="text" class="form-control" id="tag-input" autocomplete="off" />
          <div class="suggestions" id="suggestions" hidden></div>
        </div>
      </div>

      <div class="section">
        <div class="section-label" id="lbl-last5"></div>
        <div class="last5" id="last5-list"></div>
      </div>
    </div>
  </div>

  <div class="unsaved-banner" id="unsaved-banner" role="alert" hidden>
    <span id="unsaved-banner-text"></span>
    <div class="unsaved-banner-actions">
      <button type="button" class="btn-tertiary btn-sm" id="unsaved-keep-btn"></button>
      <button type="button" class="btn-danger-outline btn-sm" id="unsaved-discard-btn"></button>
      <button type="button" class="btn-primary btn-sm" id="unsaved-save-btn"></button>
    </div>
  </div>
  <div class="save-progress-track" id="save-progress" hidden>
    <div class="save-progress-bar"></div>
  </div>
  <div class="footer" id="editor-footer">
    <div class="save-status" id="save-status" role="status" aria-live="polite" hidden></div>
    <button type="button" class="btn-primary" id="save-btn"></button>
  </div>
</div>
`;
export default class PiGallery2XMPEditorElement {
    tag = 'pg2-xmp-editor';
    template = TEMPLATE;
    styles = STYLES;
    ctx;
    ui;
    media = null;
    locale = 'en';
    messages = { ...DEFAULT_MESSAGES };
    themeObserver = null;
    destroyed = false;
    initSeq = 0;
    tags = [];
    savedTags = [];
    newlyAdded = [];
    rating = 0;
    savedRating = 0;
    delimiter = '|';
    taxonomy = { allTags: [], lastFive: [] };
    lastFive = loadLocalLastFive();
    query = '';
    highlightedIndex = -1;
    userEditedTags = false;
    userEditedRating = false;
    hoverRating = 0;
    saving = false;
    savePhase = 'idle'; // 'idle' | 'writing' | 'refreshing' | 'error'
    saveError = null;
    reloadGalleryAfterSave = true;
    unsavedCloseWarning = false;
    allowCloseWithoutConfirm = false;
    pendingCloseButton = null;
    guardedModalContainer = null;
    guardedModalContent = null;
    boundModalPointerHandler = null;
    boundWindowKeydownHandler = null;
    // Face recognition & MWG-RS face box state
    faceRecognitionEnabled = false;
    rescanningFaces = false;
    faceProblem = null;
    confirmedFaces = [];
    savedConfirmedFaces = [];
    faceSuggestions = [];
    dismissedFaceIds = [];
    knownPeople = [];
    showFaceBoxes = true;
    selectedFaceKey = null; // 'c:<idx>' | 's:<id>' | 'draft'
    draftNewBox = null;
    drawingMode = false;
    drawStart = null;
    drawPointerId = null;
    drawPreviewEl = null;
    previewZoom = 1;
    previewPanX = 0;
    previewPanY = 0;
    hdPreviewRequested = false;
    activePointers = new Map();
    panSession = null;
    pinchSession = null;
    boxEditSession = null;
    boundBoxEditMoveHandler = null;
    boundBoxEditEndHandler = null;
    suppressNextClick = false;
    suppressClickTimer = null;
    handlersBound = false;
    previewHandlersBound = false;
    previewFallbackUrl = '';
    previewUsedFallback = false;
    windowPointerEndFn = null;
    faceNameQuery = '';
    faceHighlightIdx = -1;
    userEditedFaces = false;
    isVideo = false;
    sizedModalDialog = null;
    prevModalStyles = null;
    normalizeTagList(list) {
        const seen = new Set();
        const out = [];
        for (const raw of Array.isArray(list) ? list : []) {
            const norm = normalizeClientTag(raw, this.delimiter);
            if (!norm)
                continue;
            const lower = norm.toLowerCase();
            if (seen.has(lower))
                continue;
            seen.add(lower);
            out.push(norm);
        }
        return out;
    }
    hasTag(list, tag) {
        const lower = tag.toLowerCase();
        return list.some((t) => t.toLowerCase() === lower);
    }
    hasTagExact(list, tag) {
        return list.some((t) => t === tag);
    }
    async loadTaxonomyCached(context) {
        const userKey = getUserCacheKey(context.user);
        const cached = clientTaxonomyCache.get(userKey);
        const ttl = cached?.data?.complete === false
            ? CLIENT_TAXONOMY_PARTIAL_TTL_MS
            : CLIENT_TAXONOMY_TTL_MS;
        if (cached && Date.now() - cached.updatedAt < ttl) {
            return cached.data;
        }
        try {
            const data = await context.api.getJson('/xmp/taxonomy');
            clientTaxonomyCache.set(userKey, { updatedAt: Date.now(), data });
            return data;
        }
        catch {
            return cached?.data || { allTags: [], lastFive: [] };
        }
    }
    async loadPeopleCached(context) {
        const userKey = getUserCacheKey(context.user);
        const cached = clientPeopleCache.get(userKey);
        if (cached && Date.now() - cached.updatedAt < CLIENT_PEOPLE_TTL_MS) {
            return cached.data;
        }
        try {
            const res = await context.api.getJson('/xmp/people?limit=300');
            const people = Array.isArray(res?.people) ? res.people : [];
            clientPeopleCache.set(userKey, { updatedAt: Date.now(), data: people });
            return people;
        }
        catch {
            return cached?.data || [];
        }
    }
    tr(key, vars) {
        const tmpl = this.messages[key] ?? DEFAULT_MESSAGES[key] ?? key;
        return formatMessage(tmpl, vars);
    }
    trCount(baseKey, count, vars) {
        const suffix = count === 1 ? '.one' : '.other';
        return this.tr(baseKey + suffix, { count, ...(vars || {}) });
    }
    formatFacesSummary(c, s) {
        const parts = [];
        if (c > 0)
            parts.push(this.trCount('editor.faceWord', c));
        if (s > 0)
            parts.push(this.trCount('editor.suggestionWord', s));
        return parts.length > 0 ? parts.join(' · ') : this.tr('editor.noFacesDetected');
    }
    async loadLocaleCatalog(context) {
        const seq = this.initSeq;
        try {
            const res = await context.api.getJson('/xmp/i18n', {
                locale: this.locale,
            });
            if (this.destroyed || seq !== this.initSeq || !res || typeof res.messages !== 'object')
                return;
            this.messages = { ...DEFAULT_MESSAGES, ...res.messages };
            writeCachedCatalog(this.locale, this.messages);
            this.renderAll();
        }
        catch {
            // Keep default/cached messages on transient errors
        }
    }
    onInit(context, ui) {
        this.ctx = context;
        this.ui = ui;
        this.destroyed = false;
        this.initSeq += 1;
        this.tags = [];
        this.savedTags = [];
        this.newlyAdded = [];
        this.rating = 0;
        this.savedRating = 0;
        this.userEditedTags = false;
        this.userEditedRating = false;
        this.userEditedFaces = false;
        this.hoverRating = 0;
        this.saving = false;
        this.savePhase = 'idle';
        this.saveError = null;
        this.unsavedCloseWarning = false;
        this.allowCloseWithoutConfirm = false;
        this.pendingCloseButton = null;
        this.rescanningFaces = false;
        this.faceRecognitionEnabled = false;
        this.faceProblem = null;
        this.confirmedFaces = [];
        this.savedConfirmedFaces = [];
        this.faceSuggestions = [];
        this.dismissedFaceIds = [];
        this.selectedFaceKey = null;
        this.draftNewBox = null;
        this.drawingMode = false;
        this.cancelActiveDrawPreview();
        this.cancelActiveBoxEdit(false);
        this.previewZoom = 1;
        this.previewPanX = 0;
        this.previewPanY = 0;
        this.hdPreviewRequested = false;
        this.activePointers = new Map();
        this.panSession = null;
        this.pinchSession = null;
        this.suppressNextClick = false;
        if (this.suppressClickTimer !== null) {
            clearTimeout(this.suppressClickTimer);
            this.suppressClickTimer = null;
        }
        this.media = ui.items[0] ?? null;
        this.isVideo = isVideoMediaClient(this.media);
        this.locale = resolveLocale(context.locale);
        const cachedMessages = readCachedCatalog(this.locale);
        if (cachedMessages) {
            this.messages = { ...DEFAULT_MESSAGES, ...cachedMessages };
        }
        this.syncTheme();
        this.themeObserver?.disconnect();
        this.themeObserver = new MutationObserver(() => this.syncTheme());
        this.themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['data-bs-theme'],
        });
        if (!this.handlersBound) {
            this.handlersBound = true;
            this.bindStaticHandlers();
        }
        else if (this.windowPointerEndFn && !this.boundWindowPointerEndHandler) {
            this.boundWindowPointerEndHandler = this.windowPointerEndFn;
            window.addEventListener('pointerup', this.boundWindowPointerEndHandler, true);
            window.addEventListener('pointercancel', this.boundWindowPointerEndHandler, true);
            if (this.windowBlurClearPointersFn) {
                this.boundWindowBlurClearPointersHandler = this.windowBlurClearPointersFn;
                window.addEventListener('blur', this.boundWindowBlurClearPointersHandler);
            }
        }
        if (this.media) {
            const img = this.q('#photo-preview');
            this.previewFallbackUrl = context.api.mediaUrl('/xmp/preview', this.media);
            const cachedDomSrc = findLoadedPreviewSrc(this.media);
            this.previewUsedFallback = !cachedDomSrc;
            img.hidden = false;
            img.classList.remove('loaded');
            if (!this.previewHandlersBound) {
                this.previewHandlersBound = true;
                img.addEventListener('load', () => {
                    if (this.destroyed)
                        return;
                    img.classList.add('loaded');
                    this.applyPreviewTransform();
                    this.renderFaces();
                });
                img.addEventListener('error', () => {
                    if (this.destroyed)
                        return;
                    if (!this.previewUsedFallback && this.previewFallbackUrl) {
                        this.previewUsedFallback = true;
                        img.src = this.previewFallbackUrl;
                    }
                    else {
                        img.hidden = true;
                    }
                });
            }
            img.alt = this.media.name;
            img.src = cachedDomSrc || this.previewFallbackUrl;
            if (img.complete && img.naturalWidth > 0) {
                img.classList.add('loaded');
            }
            this.q('#photo-name').textContent = this.media.name;
            if (Array.isArray(this.media.metadata?.keywords)) {
                this.tags = this.normalizeTagList(this.media.metadata.keywords);
                this.savedTags = [...this.tags];
            }
            if (typeof this.media.metadata?.rating === 'number') {
                this.rating = Math.max(0, Math.min(5, Math.round(this.media.metadata.rating)));
                this.savedRating = this.rating;
            }
        }
        const cachedTax = clientTaxonomyCache.get(getUserCacheKey(context.user));
        if (cachedTax?.data) {
            this.applyTaxonomy(cachedTax.data);
        }
        else {
            this.lastFive = this.normalizeTagList(this.lastFive).slice(0, 5);
        }
        const cachedPeople = clientPeopleCache.get(getUserCacheKey(context.user));
        if (cachedPeople?.data) {
            this.knownPeople = cachedPeople.data;
        }
        this.renderAll();
        void this.loadLocaleCatalog(context);
        void this.hydratePhoto(context);
        void this.hydrateTaxonomy(context);
    }
    async hydratePhoto(context) {
        if (!this.media)
            return;
        const seq = this.initSeq;
        const targetMedia = this.media;
        const photoRes = await context.api
            .getJson(context.api.mediaPath('/xmp/photo', targetMedia))
            .catch(() => null);
        if (this.destroyed || seq !== this.initSeq || this.media !== targetMedia || !photoRes)
            return;
        if (typeof photoRes.delimiter === 'string' && photoRes.delimiter.length > 0) {
            this.delimiter = photoRes.delimiter;
        }
        if (typeof photoRes.reloadGalleryAfterSave === 'boolean') {
            this.reloadGalleryAfterSave = photoRes.reloadGalleryAfterSave;
        }
        if (Array.isArray(photoRes.tags)) {
            this.savedTags = this.normalizeTagList(photoRes.tags);
            if (!this.userEditedTags) {
                this.tags = [...this.savedTags];
            }
            else {
                // Upgrade any flat seed tags loaded from PiGallery2 DB to their full XMP hierarchy
                const hierByLeaf = new Map();
                for (const st of this.savedTags) {
                    if (st.includes(this.delimiter)) {
                        const leafLower = getLeaf(st, this.delimiter).toLowerCase();
                        if (!hierByLeaf.has(leafLower)) {
                            hierByLeaf.set(leafLower, st);
                        }
                    }
                }
                if (hierByLeaf.size > 0) {
                    this.tags = this.normalizeTagList(
                        this.tags.map((t) =>
                            !t.includes(this.delimiter) && hierByLeaf.has(t.toLowerCase())
                                ? hierByLeaf.get(t.toLowerCase())
                                : t
                        )
                    );
                }
            }
            this.mergeKnownTags(this.savedTags);
        }
        if (typeof photoRes.rating === 'number') {
            this.savedRating = Math.max(0, Math.min(5, Math.round(photoRes.rating)));
            if (!this.userEditedRating) {
                this.rating = this.savedRating;
            }
        }
        if (Array.isArray(photoRes.folderTags) && photoRes.folderTags.length > 0) {
            this.mergeKnownTags(photoRes.folderTags);
        }
        if (photoRes.mediaType === 'video') {
            this.isVideo = true;
        }
        if (this.isVideo) {
            this.faceRecognitionEnabled = false;
            this.faceProblem = null;
            this.confirmedFaces = [];
            this.savedConfirmedFaces = [];
            this.faceSuggestions = [];
            this.previewZoom = 1;
            this.previewPanX = 0;
            this.previewPanY = 0;
        }
        else if (photoRes.faces) {
            const loadedRegions = Array.isArray(photoRes.faces.regions)
                ? photoRes.faces.regions.map((r) => ({ ...r }))
                : [];
            this.savedConfirmedFaces = loadedRegions.map((r) => ({ ...r }));
            if (!this.userEditedFaces) {
                this.faceRecognitionEnabled = Boolean(photoRes.faces.enabled);
                this.faceProblem = photoRes.faces.problem || null;
                this.confirmedFaces = loadedRegions;
                this.faceSuggestions = Array.isArray(photoRes.faces.suggestions)
                    ? photoRes.faces.suggestions.map((s) => ({ ...s }))
                    : [];
                if (this.faceRecognitionEnabled || this.confirmedFaces.length > 0) {
                    void this.hydratePeople(context);
                }
            }
        }
        this.renderRating();
        this.renderAssignedPills();
        this.renderLastFive();
        this.applyPreviewTransform();
        this.renderFaces();
        this.renderFooter();
        if (this.query.trim()) {
            this.renderSuggestions();
        }
    }
    async hydratePeople(context) {
        const seq = this.initSeq;
        const people = await this.loadPeopleCached(context);
        if (this.destroyed || seq !== this.initSeq)
            return;
        this.knownPeople = people;
        if (this.selectedFaceKey) {
            this.renderFacePersonSuggestions();
        }
    }
    async hydrateTaxonomy(context) {
        const seq = this.initSeq;
        const taxRes = await this.loadTaxonomyCached(context);
        if (this.destroyed || seq !== this.initSeq || !taxRes)
            return;
        if (typeof taxRes.delimiter === 'string' && taxRes.delimiter.length > 0) {
            this.delimiter = taxRes.delimiter;
        }
        this.applyTaxonomy(taxRes);
        this.renderLastFive();
        if (this.query.trim()) {
            this.renderSuggestions();
        }
    }
    mergeKnownTags(extraTags) {
        let merged = [...this.taxonomy.allTags];
        for (const raw of extraTags) {
            const norm = normalizeClientTag(raw, this.delimiter);
            if (!norm)
                continue;
            if (norm.includes(this.delimiter)) {
                const leafLower = getLeaf(norm, this.delimiter).toLowerCase();
                merged = merged.filter((t) => t.includes(this.delimiter) || t.toLowerCase() !== leafLower);
            }
            if (!this.hasTag(merged, norm)) {
                merged.push(norm);
            }
        }
        this.taxonomy.allTags = merged;
    }
    applyTaxonomy(taxRes) {
        const incoming = this.normalizeTagList(taxRes?.allTags);
        const mergedAll = [...incoming];
        for (const existing of this.taxonomy.allTags) {
            if (!this.hasTag(mergedAll, existing)) {
                mergedAll.push(existing);
            }
        }
        this.taxonomy = {
            allTags: mergedAll,
            lastFive: this.normalizeTagList(taxRes?.lastFive),
        };
        const mergedLast5 = this.normalizeTagList(this.lastFive);
        for (const t of this.taxonomy.lastFive) {
            if (mergedLast5.length >= 5)
                break;
            if (!this.hasTag(mergedLast5, t))
                mergedLast5.push(t);
        }
        this.lastFive = mergedLast5.slice(0, 5);
    }
    isFaceUnsaved(face) {
        if (!face || !face.name)
            return false;
        if (face._unsavedNew)
            return true;
        const exactName = String(face.name).trim();
        return !this.savedConfirmedFaces.some((saved) => {
            if (String(saved.name || '').trim() !== exactName) {
                return false;
            }
            if (face.id && saved.id && face.id === saved.id) {
                return true;
            }
            return clientFaceBoxIoU(face, saved) >= 0.65;
        });
    }
    isFaceBoxEditable(key, item) {
        if (!item)
            return false;
        if (key === 'draft')
            return true;
        if (typeof key === 'string' && key.startsWith('c:')) {
            return Boolean(item._unsavedNew);
        }
        return false;
    }
    hasUnsavedChanges() {
        if (this.tags.length !== this.savedTags.length ||
            this.tags.some((t) => !this.hasTagExact(this.savedTags, t))) {
            return true;
        }
        if (this.rating !== this.savedRating) {
            return true;
        }
        if (!this.isVideo) {
            if (this.draftNewBox !== null)
                return true;
            if (this.dismissedFaceIds.length > 0)
                return true;
            if (this.confirmedFaces.length !== this.savedConfirmedFaces.length)
                return true;
            if (this.confirmedFaces.some((f) => this.isFaceUnsaved(f)))
                return true;
        }
        return false;
    }
    showUnsavedCloseWarning() {
        this.unsavedCloseWarning = true;
        this.renderFooter();
        const banner = this.q('#unsaved-banner');
        if (banner && !banner.hidden) {
            banner.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
        }
    }
    discardAndClose() {
        this.allowCloseWithoutConfirm = true;
        this.unsavedCloseWarning = false;
        this.renderFooter();
        if (typeof this.ui?.cancel === 'function') {
            this.ui.cancel();
            return;
        }
        if (typeof this.ui?.close === 'function') {
            this.ui.close();
            return;
        }
        const closeBtn = this.pendingCloseButton ||
            this.guardedModalContent?.querySelector?.('.btn-close, button.close, [data-bs-dismiss="modal"], [data-dismiss="modal"]');
        this.pendingCloseButton = null;
        if (closeBtn && typeof closeBtn.click === 'function') {
            closeBtn.click();
            return;
        }
        document.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Escape',
            code: 'Escape',
            bubbles: true,
            cancelable: true,
        }));
    }
    unbindModalCloseGuard() {
        if (this.guardedModalContainer && this.boundModalPointerHandler) {
            this.guardedModalContainer.removeEventListener('mousedown', this.boundModalPointerHandler, true);
            this.guardedModalContainer.removeEventListener('click', this.boundModalPointerHandler, true);
        }
        if (this.boundWindowKeydownHandler) {
            window.removeEventListener('keydown', this.boundWindowKeydownHandler, true);
        }
        this.guardedModalContainer = null;
        this.guardedModalContent = null;
        this.boundModalPointerHandler = null;
        this.boundWindowKeydownHandler = null;
    }
    bindModalCloseGuard(hostEl) {
        const modalContent = hostEl?.closest?.('.modal-content') || null;
        const modalContainer = hostEl?.closest?.('modal-container, .modal') || modalContent?.parentElement?.parentElement || null;
        if (!modalContainer || modalContainer === this.guardedModalContainer) {
            return;
        }
        this.unbindModalCloseGuard();
        this.guardedModalContainer = modalContainer;
        this.guardedModalContent = modalContent;
        this.boundModalPointerHandler = (e) => {
            if (this.destroyed || this.allowCloseWithoutConfirm || this.saving || !this.hasUnsavedChanges()) {
                return;
            }
            const target = e.target;
            if (!(target instanceof Node))
                return;
            // Ignore clicks inside our own editor component
            if (hostEl && hostEl.contains(target))
                return;
            const isBackdrop = Boolean(modalContent && !modalContent.contains(target));
            const closeBtn = target instanceof Element
                ? target.closest('.btn-close, button.close, [data-bs-dismiss="modal"], [data-dismiss="modal"]')
                : null;
            if (isBackdrop || closeBtn) {
                e.preventDefault();
                e.stopImmediatePropagation();
                e.stopPropagation();
                if (closeBtn) {
                    this.pendingCloseButton = closeBtn;
                }
                this.showUnsavedCloseWarning();
            }
        };
        this.boundWindowKeydownHandler = (e) => {
            if (e.key !== 'Escape')
                return;
            if (this.destroyed || this.allowCloseWithoutConfirm || this.saving || !this.hasUnsavedChanges()) {
                return;
            }
            // Let inner popovers / face drawing handle Escape first
            if (this.query.trim() || this.selectedFaceKey || this.drawingMode) {
                return;
            }
            e.preventDefault();
            e.stopImmediatePropagation();
            e.stopPropagation();
            this.showUnsavedCloseWarning();
        };
        modalContainer.addEventListener('mousedown', this.boundModalPointerHandler, true);
        modalContainer.addEventListener('click', this.boundModalPointerHandler, true);
        window.addEventListener('keydown', this.boundWindowKeydownHandler, true);
    }
    onDestroy() {
        const hadUnsaved = !this.allowCloseWithoutConfirm && !this.saving && this.hasUnsavedChanges();
        this.destroyed = true;
        this.initSeq += 1;
        this.unbindModalCloseGuard();
        if (this.boundWindowPointerEndHandler) {
            window.removeEventListener('pointerup', this.boundWindowPointerEndHandler, true);
            window.removeEventListener('pointercancel', this.boundWindowPointerEndHandler, true);
            this.boundWindowPointerEndHandler = null;
        }
        if (this.boundWindowBlurClearPointersHandler) {
            window.removeEventListener('blur', this.boundWindowBlurClearPointersHandler);
            this.boundWindowBlurClearPointersHandler = null;
        }
        this.cancelActiveDrawPreview();
        this.cancelActiveBoxEdit(false);
        this.activePointers.clear();
        this.panSession = null;
        this.pinchSession = null;
        if (this.suppressClickTimer !== null) {
            clearTimeout(this.suppressClickTimer);
            this.suppressClickTimer = null;
        }
        this.themeObserver?.disconnect();
        this.themeObserver = null;
        if (this.sizedModalDialog && this.prevModalStyles) {
            const d = this.sizedModalDialog;
            if (this.prevModalStyles.bsWidth) {
                d.style.setProperty('--bs-modal-width', this.prevModalStyles.bsWidth);
            }
            else {
                d.style.removeProperty('--bs-modal-width');
            }
            d.style.maxWidth = this.prevModalStyles.maxWidth;
            d.style.width = this.prevModalStyles.width;
        }
        this.sizedModalDialog = null;
        this.prevModalStyles = null;
        if (hadUnsaved) {
            const warnFn = this.ctx?.toast?.warning || this.ctx?.toast?.info;
            warnFn?.call(this.ctx.toast, this.tr('editor.unsavedDiscardedToast'));
        }
    }
    q(selector) {
        return this.ui.root.querySelector(selector);
    }
    syncTheme() {
        const editorRoot = this.ui?.root?.querySelector('#editor-root');
        if (editorRoot) {
            editorRoot.setAttribute('data-bs-theme', detectThemeMode());
        }
    }
    syncModalTitle() {
        const titleText = this.tr('editor.modalTitle');
        const hostEl = this.ui?.root?.host || this.ui?.root;
        this.bindModalCloseGuard(hostEl);
        const modalDialog = hostEl?.closest?.('.modal-dialog');
        if (modalDialog && modalDialog !== this.sizedModalDialog) {
            this.prevModalStyles = {
                maxWidth: modalDialog.style.maxWidth,
                width: modalDialog.style.width,
                bsWidth: modalDialog.style.getPropertyValue('--bs-modal-width'),
            };
            this.sizedModalDialog = modalDialog;
            modalDialog.style.setProperty('--bs-modal-width', 'min(94vw, 960px)');
            modalDialog.style.maxWidth = 'min(94vw, 960px)';
            modalDialog.style.width = 'min(94vw, 960px)';
        }
        if (!titleText)
            return;
        const modalContent = hostEl?.closest?.('.modal-content');
        const titleEl = modalContent?.querySelector?.('#action-modal-title') ||
            document.getElementById('action-modal-title');
        if (titleEl && titleEl.textContent !== titleText) {
            titleEl.textContent = titleText;
        }
    }
    bindStaticHandlers() {
        const root = this.q('#editor-root');
        root.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                void this.saveSidecar();
            }
        });
        const tagInput = this.q('#tag-input');
        tagInput.addEventListener('input', () => {
            this.query = tagInput.value;
            this.highlightedIndex = -1;
            this.renderSuggestions();
        });
        tagInput.addEventListener('keydown', (e) => {
            const trimmed = this.query.trim();
            if (!trimmed)
                return;
            const suggestions = this.getSuggestions();
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (suggestions.length > 0) {
                    this.highlightedIndex = (this.highlightedIndex + 1) % suggestions.length;
                    this.renderSuggestions();
                }
                return;
            }
            if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (suggestions.length > 0) {
                    this.highlightedIndex =
                        this.highlightedIndex <= 0
                            ? suggestions.length - 1
                            : this.highlightedIndex - 1;
                    this.renderSuggestions();
                }
                return;
            }
            if (e.key === 'Escape') {
                e.stopPropagation();
                this.query = '';
                this.highlightedIndex = -1;
                tagInput.value = '';
                this.renderSuggestions();
                return;
            }
            if (e.key === 'Enter') {
                e.preventDefault();
                const exactMatch = suggestions.find((s) => s.toLowerCase() === trimmed.toLowerCase());
                const picked = this.highlightedIndex >= 0 && suggestions[this.highlightedIndex]
                    ? suggestions[this.highlightedIndex]
                    : exactMatch || trimmed;
                this.query = '';
                this.highlightedIndex = -1;
                tagInput.value = '';
                this.addTag(picked);
            }
        });
        this.q('#toggle-faces-btn').addEventListener('click', () => {
            this.showFaceBoxes = !this.showFaceBoxes;
            this.renderFaces();
        });
        this.q('#add-face-btn').addEventListener('click', () => {
            this.drawingMode = !this.drawingMode;
            if (this.drawingMode) {
                this.showFaceBoxes = true;
                this.selectedFaceKey = null;
                this.draftNewBox = null;
                this.upgradePreviewToHighRes();
            }
            this.applyPreviewTransform();
            this.renderFaces();
        });
        this.q('#rescan-faces-btn').addEventListener('click', () => {
            void this.rescanCurrentPhotoFaces();
        });
        this.q('#face-close-btn').addEventListener('click', () => {
            this.selectedFaceKey = null;
            this.draftNewBox = null;
            this.faceNameQuery = '';
            this.renderFaces();
        });
        this.q('#face-apply-btn').addEventListener('click', () => {
            const val = this.q('#face-name-input').value.trim();
            if (val) {
                this.applySelectedFaceName(val);
            }
        });
        this.q('#face-remove-btn').addEventListener('click', () => {
            this.removeOrDismissSelectedFace();
        });
        const faceNameInput = this.q('#face-name-input');
        faceNameInput.addEventListener('input', () => {
            this.faceNameQuery = faceNameInput.value;
            this.faceHighlightIdx = -1;
            this.renderFacePersonSuggestions();
        });
        faceNameInput.addEventListener('keydown', (e) => {
            const list = this.getPersonMatches();
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (list.length > 0) {
                    this.faceHighlightIdx = (this.faceHighlightIdx + 1) % list.length;
                    this.renderFacePersonSuggestions();
                }
                return;
            }
            if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (list.length > 0) {
                    this.faceHighlightIdx =
                        this.faceHighlightIdx <= 0 ? list.length - 1 : this.faceHighlightIdx - 1;
                    this.renderFacePersonSuggestions();
                }
                return;
            }
            if (e.key === 'Escape') {
                e.stopPropagation();
                this.selectedFaceKey = null;
                this.draftNewBox = null;
                this.renderFaces();
                return;
            }
            if (e.key === 'Enter') {
                e.preventDefault();
                const trimmed = faceNameInput.value.trim();
                const picked = this.faceHighlightIdx >= 0 && list[this.faceHighlightIdx]
                    ? list[this.faceHighlightIdx].name
                    : trimmed;
                if (picked) {
                    this.applySelectedFaceName(picked);
                }
            }
        });
        this.bindPreviewZoomHandlers();
        this.bindFaceDrawHandlers();
        this.q('#save-btn').addEventListener('click', () => {
            void this.saveSidecar();
        });
        this.q('#unsaved-save-btn').addEventListener('click', () => {
            this.unsavedCloseWarning = false;
            void this.saveSidecar();
        });
        this.q('#unsaved-discard-btn').addEventListener('click', () => {
            this.discardAndClose();
        });
        this.q('#unsaved-keep-btn').addEventListener('click', () => {
            this.unsavedCloseWarning = false;
            this.renderFooter();
        });
    }
    upgradePreviewToHighRes() {
        if (this.hdPreviewRequested || this.isVideo || !this.media || !this.ctx?.api?.mediaUrl) {
            return;
        }
        this.hdPreviewRequested = true;
        const baseUrl = this.ctx.api.mediaUrl('/xmp/preview', this.media);
        const sep = baseUrl.includes('?') ? '&' : '?';
        const hdUrl = `${baseUrl}${sep}minSize=1280`;
        const preloader = new Image();
        preloader.decoding = 'async';
        preloader.onload = () => {
            if (this.destroyed)
                return;
            const img = this.q('#photo-preview');
            if (img && preloader.naturalWidth > (img.naturalWidth || 0)) {
                img.src = hdUrl;
            }
        };
        preloader.src = hdUrl;
    }
    clampPreviewPan(panX, panY, zoom) {
        if (zoom <= 1.001) {
            return { x: 0, y: 0 };
        }
        const stage = this.q('#photo-stage');
        const frame = this.q('#photo-frame');
        if (!stage || !frame) {
            return { x: panX, y: panY };
        }
        const stageW = stage.clientWidth || 0;
        const stageH = stage.clientHeight || 0;
        const baseW = frame.offsetWidth || 0;
        const baseH = frame.offsetHeight || 0;
        const maxPanX = Math.max(0, (baseW * zoom - stageW) / 2);
        const maxPanY = Math.max(0, (baseH * zoom - stageH) / 2);
        return {
            x: Math.max(-maxPanX, Math.min(maxPanX, panX)),
            y: Math.max(-maxPanY, Math.min(maxPanY, panY)),
        };
    }
    applyPreviewTransform() {
        const stage = this.q('#photo-stage');
        const frame = this.q('#photo-frame');
        const zoomControls = this.q('#zoom-controls');
        const zoomOutBtn = this.q('#zoom-out-btn');
        const zoomResetBtn = this.q('#zoom-reset-btn');
        const zoomInBtn = this.q('#zoom-in-btn');
        const clamped = this.clampPreviewPan(this.previewPanX, this.previewPanY, this.previewZoom);
        this.previewPanX = clamped.x;
        this.previewPanY = clamped.y;
        const isZoomed = this.previewZoom > 1.001;
        if (frame) {
            frame.style.transform = isZoomed
                ? `translate3d(${this.previewPanX}px, ${this.previewPanY}px, 0) scale(${this.previewZoom})`
                : '';
            frame.style.setProperty('--pg-zoom', String(this.previewZoom));
        }
        if (stage) {
            stage.classList.toggle('is-zoomed', isZoomed);
            stage.classList.toggle('is-drawing', this.drawingMode);
            stage.classList.toggle('is-panning', Boolean(this.panSession?.moved));
        }
        if (zoomControls) {
            zoomControls.hidden = this.isVideo;
        }
        if (zoomOutBtn) {
            zoomOutBtn.disabled = !isZoomed;
            const aria = this.tr('editor.zoomOutAria');
            zoomOutBtn.setAttribute('aria-label', aria);
            zoomOutBtn.title = aria;
        }
        if (zoomResetBtn) {
            zoomResetBtn.textContent = `${Math.round(this.previewZoom * 100)}%`;
            zoomResetBtn.disabled = !isZoomed;
            const aria = this.tr('editor.zoomResetAria');
            zoomResetBtn.setAttribute('aria-label', aria);
            zoomResetBtn.title = aria;
        }
        if (zoomInBtn) {
            zoomInBtn.disabled = this.previewZoom >= 5.99;
            const aria = this.tr('editor.zoomInAria');
            zoomInBtn.setAttribute('aria-label', aria);
            zoomInBtn.title = aria;
        }
    }
    setPreviewZoom(nextZoom, anchorClientX, anchorClientY) {
        const clampedZoom = Math.max(1, Math.min(6, Math.round(nextZoom * 1000) / 1000));
        const oldZoom = this.previewZoom;
        if (clampedZoom <= 1.001) {
            this.previewZoom = 1;
            this.previewPanX = 0;
            this.previewPanY = 0;
            this.applyPreviewTransform();
            return;
        }
        if (clampedZoom > 1.15) {
            this.upgradePreviewToHighRes();
        }
        const stage = this.q('#photo-stage');
        if (stage && typeof anchorClientX === 'number' && typeof anchorClientY === 'number') {
            const rect = stage.getBoundingClientRect();
            const dx = anchorClientX - (rect.left + rect.width / 2);
            const dy = anchorClientY - (rect.top + rect.height / 2);
            const ratio = clampedZoom / oldZoom;
            this.previewPanX = dx - (dx - this.previewPanX) * ratio;
            this.previewPanY = dy - (dy - this.previewPanY) * ratio;
        }
        else {
            const ratio = clampedZoom / oldZoom;
            this.previewPanX *= ratio;
            this.previewPanY *= ratio;
        }
        this.previewZoom = clampedZoom;
        this.applyPreviewTransform();
    }
    resetPreviewZoom() {
        this.setPreviewZoom(1);
    }
    cancelActiveDrawPreview() {
        const overlay = this.q('#face-overlay');
        if (overlay && this.drawPointerId !== null && overlay.hasPointerCapture?.(this.drawPointerId)) {
            try {
                overlay.releasePointerCapture(this.drawPointerId);
            }
            catch {
                // ignore if pointer already released
            }
        }
        this.drawStart = null;
        this.drawPointerId = null;
        if (this.drawPreviewEl) {
            this.drawPreviewEl.remove();
            this.drawPreviewEl = null;
        }
    }
    applyBoxElementRect(boxEl, box) {
        if (!boxEl || !box)
            return;
        boxEl.style.left = `${clamp01(box.x - box.w / 2) * 100}%`;
        boxEl.style.top = `${clamp01(box.y - box.h / 2) * 100}%`;
        boxEl.style.width = `${clamp01(box.w) * 100}%`;
        boxEl.style.height = `${clamp01(box.h) * 100}%`;
    }
    cancelActiveBoxEdit(restoreOrigin = false) {
        const session = this.boxEditSession;
        if (this.boundBoxEditMoveHandler) {
            window.removeEventListener('pointermove', this.boundBoxEditMoveHandler, true);
            this.boundBoxEditMoveHandler = null;
        }
        if (this.boundBoxEditEndHandler) {
            window.removeEventListener('pointerup', this.boundBoxEditEndHandler, true);
            window.removeEventListener('pointercancel', this.boundBoxEditEndHandler, true);
            this.boundBoxEditEndHandler = null;
        }
        this.boxEditSession = null;
        if (!session)
            return;
        if (session.boxEl) {
            session.boxEl.classList.remove('is-adjusting');
        }
        if (restoreOrigin && session.targetBox && session.originBox) {
            session.targetBox.x = session.originBox.x;
            session.targetBox.y = session.originBox.y;
            session.targetBox.w = session.originBox.w;
            session.targetBox.h = session.originBox.h;
            this.applyBoxElementRect(session.boxEl, session.targetBox);
        }
    }
    startFaceBoxEdit(e, boxEl, targetBox, key, mode) {
        if (this.drawingMode || this.saving || e.button === 1 || e.button === 2 || e.altKey || this.activePointers.size >= 2) {
            return;
        }
        const overlay = this.q('#face-overlay');
        if (!overlay)
            return;
        const rect = overlay.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0)
            return;
        e.preventDefault();
        e.stopPropagation();
        this.cancelActiveBoxEdit(false);
        const originBox = {
            x: targetBox.x,
            y: targetBox.y,
            w: targetBox.w,
            h: targetBox.h,
        };
        const minSide = Math.max(0.008, 0.025 / Math.max(1, this.previewZoom));
        const session = {
            pointerId: e.pointerId,
            boxEl,
            targetBox,
            key,
            mode,
            originBox,
            startClientX: e.clientX,
            startClientY: e.clientY,
            overlayWidth: rect.width,
            overlayHeight: rect.height,
            minSide,
            moved: false,
        };
        this.boxEditSession = session;
        boxEl.classList.add('is-adjusting');
        this.boundBoxEditMoveHandler = (ev) => {
            if (!this.boxEditSession || ev.pointerId !== session.pointerId)
                return;
            if (this.activePointers.size >= 2 || this.pinchSession) {
                this.cancelActiveBoxEdit(true);
                return;
            }
            const dxPx = ev.clientX - session.startClientX;
            const dyPx = ev.clientY - session.startClientY;
            if (!session.moved && Math.hypot(dxPx, dyPx) > 2) {
                session.moved = true;
            }
            if (!session.moved)
                return;
            ev.preventDefault();
            const next = computeAdjustedFaceBox(
                session.originBox,
                session.mode,
                dxPx / session.overlayWidth,
                dyPx / session.overlayHeight,
                session.minSide
            );
            session.targetBox.x = next.x;
            session.targetBox.y = next.y;
            session.targetBox.w = next.w;
            session.targetBox.h = next.h;
            this.applyBoxElementRect(session.boxEl, session.targetBox);
        };
        this.boundBoxEditEndHandler = (ev) => {
            if (!this.boxEditSession || ev.pointerId !== session.pointerId)
                return;
            const wasMoved = session.moved;
            const isCancel = ev.type === 'pointercancel';
            this.cancelActiveBoxEdit(isCancel);
            if (!isCancel && wasMoved) {
                this.suppressNextClick = true;
                this.scheduleSuppressClickReset();
                if (session.key.startsWith('c:')) {
                    this.userEditedFaces = true;
                    this.clearSaveError();
                }
            }
        };
        window.addEventListener('pointermove', this.boundBoxEditMoveHandler, true);
        window.addEventListener('pointerup', this.boundBoxEditEndHandler, true);
        window.addEventListener('pointercancel', this.boundBoxEditEndHandler, true);
    }
    scheduleSuppressClickReset() {
        if (this.suppressClickTimer !== null) {
            clearTimeout(this.suppressClickTimer);
        }
        this.suppressClickTimer = setTimeout(() => {
            this.suppressClickTimer = null;
            this.suppressNextClick = false;
        }, 0);
    }
    bindPreviewZoomHandlers() {
        const stage = this.q('#photo-stage');
        const zoomControls = this.q('#zoom-controls');
        if (!stage)
            return;
        if (zoomControls) {
            zoomControls.addEventListener('pointerdown', (e) => e.stopPropagation());
            zoomControls.addEventListener('dblclick', (e) => e.stopPropagation());
        }
        this.q('#zoom-in-btn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.setPreviewZoom(this.previewZoom * 1.4);
        });
        this.q('#zoom-out-btn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.setPreviewZoom(this.previewZoom / 1.4);
        });
        this.q('#zoom-reset-btn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            this.resetPreviewZoom();
        });
        stage.addEventListener('wheel', (e) => {
            if (this.isVideo)
                return;
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
            this.setPreviewZoom(this.previewZoom * factor, e.clientX, e.clientY);
        }, { passive: false });
        stage.addEventListener('dblclick', (e) => {
            if (this.isVideo || this.drawingMode)
                return;
            const target = e.target;
            if (target instanceof Element && target.closest('.face-box, .zoom-controls')) {
                return;
            }
            e.preventDefault();
            if (this.previewZoom > 1.05) {
                this.resetPreviewZoom();
            }
            else {
                this.setPreviewZoom(2.5, e.clientX, e.clientY);
            }
        });
        // Capture click suppression after panning so releasing over a face box doesn't select it
        stage.addEventListener('click', (e) => {
            if (this.suppressNextClick) {
                this.suppressNextClick = false;
                if (this.suppressClickTimer !== null) {
                    clearTimeout(this.suppressClickTimer);
                    this.suppressClickTimer = null;
                }
                e.preventDefault();
                e.stopImmediatePropagation();
                e.stopPropagation();
            }
        }, true);
        stage.addEventListener('pointerdown', (e) => {
            if (this.isVideo)
                return;
            const target = e.target;
            if (target instanceof Element && target.closest('.zoom-controls')) {
                return;
            }
            this.suppressNextClick = false;
            if (e.pointerType === 'mouse' && this.activePointers.size > 0 && !this.activePointers.has(e.pointerId)) {
                this.activePointers.clear();
                this.pinchSession = null;
                this.panSession = null;
            }
            this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (this.activePointers.size === 2) {
                // Two-finger pinch-to-zoom + pan (works even in drawingMode)
                this.cancelActiveDrawPreview();
                this.cancelActiveBoxEdit(true);
                this.panSession = null;
                const pts = Array.from(this.activePointers.values());
                const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
                const midX = (pts[0].x + pts[1].x) / 2;
                const midY = (pts[0].y + pts[1].y) / 2;
                this.pinchSession = {
                    startDist: dist,
                    startZoom: this.previewZoom,
                    lastMidX: midX,
                    lastMidY: midY,
                };
                stage.setPointerCapture?.(e.pointerId);
                return;
            }
            const onEditableFace =
                !this.drawingMode &&
                target instanceof Element &&
                Boolean(target.closest('.face-handle, .face-box.editable'));
            const wantsPan =
                this.previewZoom > 1.001 &&
                (!this.drawingMode || e.button === 1 || e.altKey) &&
                (!onEditableFace || e.button === 1 || e.altKey);
            if (wantsPan && this.activePointers.size === 1) {
                if (e.button === 1 || e.altKey) {
                    e.preventDefault();
                }
                this.panSession = {
                    pointerId: e.pointerId,
                    startX: e.clientX,
                    startY: e.clientY,
                    originPanX: this.previewPanX,
                    originPanY: this.previewPanY,
                    moved: false,
                };
            }
        }, true);
        stage.addEventListener('pointermove', (e) => {
            if (!this.activePointers.has(e.pointerId))
                return;
            this.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (this.pinchSession && this.activePointers.size >= 2) {
                e.preventDefault();
                const pts = Array.from(this.activePointers.values());
                const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
                const midX = (pts[0].x + pts[1].x) / 2;
                const midY = (pts[0].y + pts[1].y) / 2;
                this.previewPanX += midX - this.pinchSession.lastMidX;
                this.previewPanY += midY - this.pinchSession.lastMidY;
                this.pinchSession.lastMidX = midX;
                this.pinchSession.lastMidY = midY;
                const nextZoom = this.pinchSession.startZoom * (dist / this.pinchSession.startDist);
                this.setPreviewZoom(nextZoom, midX, midY);
                return;
            }
            if (this.panSession && this.panSession.pointerId === e.pointerId) {
                const dx = e.clientX - this.panSession.startX;
                const dy = e.clientY - this.panSession.startY;
                if (!this.panSession.moved && Math.hypot(dx, dy) > 4) {
                    this.panSession.moved = true;
                    this.suppressNextClick = true;
                    stage.setPointerCapture?.(e.pointerId);
                }
                if (this.panSession.moved) {
                    e.preventDefault();
                    this.previewPanX = this.panSession.originPanX + dx;
                    this.previewPanY = this.panSession.originPanY + dy;
                    this.applyPreviewTransform();
                }
            }
        });
        const endPointer = (e) => {
            if (!this.activePointers.has(e.pointerId))
                return;
            this.activePointers.delete(e.pointerId);
            if (this.activePointers.size < 2) {
                this.pinchSession = null;
            }
            if (this.panSession && this.panSession.pointerId === e.pointerId) {
                const wasMoved = this.panSession.moved;
                this.panSession = null;
                if (wasMoved && this.suppressNextClick) {
                    this.scheduleSuppressClickReset();
                }
                this.applyPreviewTransform();
            }
        };
        const clearAllPointers = () => {
            this.activePointers.clear();
            this.pinchSession = null;
            this.panSession = null;
        };
        stage.addEventListener('pointerup', endPointer, true);
        stage.addEventListener('pointercancel', endPointer, true);
        stage.addEventListener('lostpointercapture', endPointer, true);
        this.windowPointerEndFn = endPointer;
        this.boundWindowPointerEndHandler = endPointer;
        this.windowBlurClearPointersFn = clearAllPointers;
        this.boundWindowBlurClearPointersHandler = clearAllPointers;
        window.addEventListener('pointerup', endPointer, true);
        window.addEventListener('pointercancel', endPointer, true);
        window.addEventListener('blur', clearAllPointers);
    }
    bindFaceDrawHandlers() {
        const overlay = this.q('#face-overlay');
        const getRelativePoint = (e) => {
            const rect = overlay.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0)
                return null;
            return {
                x: clamp01((e.clientX - rect.left) / rect.width),
                y: clamp01((e.clientY - rect.top) / rect.height),
            };
        };
        overlay.addEventListener('pointerdown', (e) => {
            if (!this.drawingMode)
                return;
            // Let right-click, middle-click, Alt+drag, or multi-touch pinch pass through instead of drawing
            if (e.button === 1 || e.button === 2 || e.altKey || this.activePointers.size >= 2)
                return;
            const pt = getRelativePoint(e);
            if (!pt)
                return;
            e.preventDefault();
            overlay.setPointerCapture?.(e.pointerId);
            this.drawStart = pt;
            this.drawPointerId = e.pointerId;
            if (!this.drawPreviewEl) {
                this.drawPreviewEl = el('div', 'face-draw-rect');
                overlay.appendChild(this.drawPreviewEl);
            }
            this.drawPreviewEl.style.left = `${pt.x * 100}%`;
            this.drawPreviewEl.style.top = `${pt.y * 100}%`;
            this.drawPreviewEl.style.width = '0%';
            this.drawPreviewEl.style.height = '0%';
        });
        overlay.addEventListener('pointermove', (e) => {
            if (!this.drawingMode || !this.drawStart || !this.drawPreviewEl)
                return;
            if (this.drawPointerId !== null && e.pointerId !== this.drawPointerId)
                return;
            if (this.activePointers.size >= 2 || this.pinchSession) {
                this.cancelActiveDrawPreview();
                return;
            }
            const pt = getRelativePoint(e);
            if (!pt)
                return;
            const left = Math.min(this.drawStart.x, pt.x);
            const top = Math.min(this.drawStart.y, pt.y);
            const w = Math.abs(pt.x - this.drawStart.x);
            const h = Math.abs(pt.y - this.drawStart.y);
            this.drawPreviewEl.style.left = `${left * 100}%`;
            this.drawPreviewEl.style.top = `${top * 100}%`;
            this.drawPreviewEl.style.width = `${w * 100}%`;
            this.drawPreviewEl.style.height = `${h * 100}%`;
        });
        const finishDraw = (e) => {
            if (!this.drawingMode || !this.drawStart)
                return;
            if (this.drawPointerId !== null && e.pointerId !== this.drawPointerId)
                return;
            const pt = getRelativePoint(e);
            const start = this.drawStart;
            this.cancelActiveDrawPreview();
            if (!pt)
                return;
            const left = Math.min(start.x, pt.x);
            const top = Math.min(start.y, pt.y);
            const w = Math.abs(pt.x - start.x);
            const h = Math.abs(pt.y - start.y);
            const minSide = Math.max(0.008, 0.025 / Math.max(1, this.previewZoom));
            if (w < minSide || h < minSide)
                return;
            this.drawingMode = false;
            this.draftNewBox = {
                x: Math.round((left + w / 2) * 1e6) / 1e6,
                y: Math.round((top + h / 2) * 1e6) / 1e6,
                w: Math.round(w * 1e6) / 1e6,
                h: Math.round(h * 1e6) / 1e6,
            };
            this.selectedFaceKey = 'draft';
            this.faceNameQuery = '';
            this.faceHighlightIdx = -1;
            this.applyPreviewTransform();
            this.renderFaces();
            const input = this.q('#face-name-input');
            input.value = '';
            input.focus();
        };
        overlay.addEventListener('pointerup', finishDraw);
        overlay.addEventListener('pointercancel', (e) => {
            if (this.drawPointerId !== null && e.pointerId !== this.drawPointerId)
                return;
            this.cancelActiveDrawPreview();
        });
    }
    selectFace(key) {
        this.drawingMode = false;
        if (key !== 'draft') {
            this.draftNewBox = null;
        }
        this.selectedFaceKey = key;
        this.faceHighlightIdx = -1;
        const selected = this.getSelectedFaceObject();
        const initialName = selected?.type === 'confirmed'
            ? selected.item.name
            : selected?.type === 'suggestion'
                ? selected.item.suggestedName || ''
                : '';
        this.faceNameQuery = initialName;
        this.applyPreviewTransform();
        this.renderFaces();
        const input = this.q('#face-name-input');
        if (input && !this.q('#face-editor-card').hidden) {
            input.value = initialName;
            input.focus();
            input.select();
        }
    }
    getSelectedFaceObject() {
        if (!this.selectedFaceKey)
            return null;
        if (this.selectedFaceKey === 'draft' && this.draftNewBox) {
            return { type: 'draft', item: this.draftNewBox };
        }
        if (this.selectedFaceKey.startsWith('c:')) {
            const idx = Number(this.selectedFaceKey.slice(2));
            if (Number.isInteger(idx) && this.confirmedFaces[idx]) {
                return { type: 'confirmed', index: idx, item: this.confirmedFaces[idx] };
            }
        }
        if (this.selectedFaceKey.startsWith('s:')) {
            const id = this.selectedFaceKey.slice(2);
            const item = this.faceSuggestions.find((s) => s.id === id);
            if (item) {
                return { type: 'suggestion', item };
            }
        }
        return null;
    }
    rememberKnownPerson(name) {
        const clean = String(name || '').trim();
        if (!clean)
            return;
        const lower = clean.toLowerCase();
        const existing = this.knownPeople.find((p) => p.name.toLowerCase() === lower);
        if (existing) {
            existing.count = (existing.count || 0) + 1;
        }
        else {
            this.knownPeople = [{ name: clean, count: 1 }, ...this.knownPeople];
        }
    }
    applySelectedFaceName(rawName) {
        const cleanName = String(rawName || '').trim();
        if (!cleanName)
            return;
        const selected = this.getSelectedFaceObject();
        if (!selected)
            return;
        this.userEditedFaces = true;
        this.clearSaveError();
        this.rememberKnownPerson(cleanName);
        if (selected.type === 'confirmed') {
            this.confirmedFaces[selected.index] = {
                ...selected.item,
                name: cleanName,
            };
        }
        else if (selected.type === 'suggestion') {
            const s = selected.item;
            this.faceSuggestions = this.faceSuggestions.filter((x) => x.id !== s.id);
            this.confirmedFaces = [
                ...this.confirmedFaces,
                {
                    id: s.id,
                    name: cleanName,
                    x: s.x,
                    y: s.y,
                    w: s.w,
                    h: s.h,
                    status: 'confirmed',
                },
            ];
        }
        else if (selected.type === 'draft') {
            this.confirmedFaces = [
                ...this.confirmedFaces,
                {
                    name: cleanName,
                    x: selected.item.x,
                    y: selected.item.y,
                    w: selected.item.w,
                    h: selected.item.h,
                    status: 'confirmed',
                    _unsavedNew: true,
                },
            ];
            this.draftNewBox = null;
        }
        this.selectedFaceKey = null;
        this.faceNameQuery = '';
        this.renderFaces();
    }
    removeOrDismissSelectedFace() {
        const selected = this.getSelectedFaceObject();
        if (!selected)
            return;
        if (selected.type === 'draft') {
            this.draftNewBox = null;
            this.selectedFaceKey = null;
            this.clearSaveError();
            this.renderFaces();
            return;
        }
        this.userEditedFaces = true;
        this.clearSaveError();
        if (selected.type === 'confirmed') {
            this.confirmedFaces = this.confirmedFaces.filter((_, i) => i !== selected.index);
        }
        else if (selected.type === 'suggestion') {
            const id = selected.item.id;
            this.faceSuggestions = this.faceSuggestions.filter((x) => x.id !== id);
            if (!this.dismissedFaceIds.includes(id)) {
                this.dismissedFaceIds.push(id);
            }
        }
        this.selectedFaceKey = null;
        this.faceNameQuery = '';
        this.renderFaces();
    }
    getPersonMatches() {
        const q = this.faceNameQuery.trim().toLowerCase();
        const pool = this.knownPeople || [];
        if (!q) {
            return pool.slice(0, 6);
        }
        const prefix = [];
        const other = [];
        for (const p of pool) {
            const lower = p.name.toLowerCase();
            if (lower.startsWith(q))
                prefix.push(p);
            else if (lower.includes(q))
                other.push(p);
        }
        return [...prefix, ...other].slice(0, 6);
    }
    addTag(rawTag) {
        const tag = normalizeClientTag(rawTag, this.delimiter);
        if (!tag)
            return;
        this.userEditedTags = true;
        this.clearSaveError();
        if (!this.hasTag(this.tags, tag)) {
            this.tags = [...this.tags, tag];
            if (!this.hasTag(this.newlyAdded, tag)) {
                this.newlyAdded.push(tag);
            }
        }
        if (!this.hasTag(this.taxonomy.allTags, tag)) {
            this.taxonomy.allTags = [...this.taxonomy.allTags, tag];
        }
        this.lastFive = [
            tag,
            ...this.lastFive.filter((t) => t.toLowerCase() !== tag.toLowerCase()),
        ].slice(0, 5);
        saveLocalLastFive(this.lastFive);
        this.renderAll();
    }
    toggleTag(tag) {
        this.userEditedTags = true;
        this.clearSaveError();
        if (this.hasTag(this.tags, tag)) {
            const lower = tag.toLowerCase();
            this.tags = this.tags.filter((t) => t.toLowerCase() !== lower);
            this.renderAll();
        }
        else {
            this.addTag(tag);
        }
    }
    setRating(stars) {
        this.userEditedRating = true;
        this.clearSaveError();
        const next = Math.max(0, Math.min(5, Math.round(stars)));
        this.rating = this.rating === next ? 0 : next;
        this.renderRating();
    }
    getSuggestions() {
        const q = this.query.trim().toLowerCase();
        if (!q)
            return [];
        const assignedLeaves = new Set(
            this.tags
                .filter((t) => t.includes(this.delimiter))
                .map((t) => getLeaf(t, this.delimiter).toLowerCase())
        );
        const prefixMatches = [];
        const otherMatches = [];
        for (const tag of this.taxonomy.allTags) {
            if (this.hasTag(this.tags, tag))
                continue;
            const lower = tag.toLowerCase();
            if (!tag.includes(this.delimiter) && assignedLeaves.has(lower))
                continue;
            const leafLower = getLeaf(tag, this.delimiter).toLowerCase();
            if (lower.startsWith(q) || leafLower.startsWith(q)) {
                prefixMatches.push(tag);
            }
            else if (lower.includes(q)) {
                otherMatches.push(tag);
            }
        }
        return [...prefixMatches, ...otherMatches].slice(0, 6);
    }
    clearSaveError() {
        this.allowCloseWithoutConfirm = false;
        let dirtyFooter = false;
        if (this.savePhase === 'error' || this.saveError) {
            this.savePhase = 'idle';
            this.saveError = null;
            dirtyFooter = true;
        }
        if (this.unsavedCloseWarning) {
            this.unsavedCloseWarning = false;
            dirtyFooter = true;
        }
        if (dirtyFooter) {
            this.renderFooter();
        }
    }
    async saveSidecar() {
        if (this.saving || this.rescanningFaces)
            return;
        // Auto-apply any pending typed face name (drawn box or edited name) so Save never silently drops it
        if (!this.isVideo && this.selectedFaceKey) {
            const selected = this.getSelectedFaceObject();
            const pendingFaceName = this.q('#face-name-input')?.value?.trim() || '';
            if (selected && pendingFaceName) {
                const shouldAutoApply =
                    selected.type === 'draft' ||
                    (selected.type === 'confirmed' && pendingFaceName !== String(selected.item.name || '').trim()) ||
                    (selected.type === 'suggestion' && pendingFaceName !== String(selected.item.suggestedName || '').trim());
                if (shouldAutoApply) {
                    this.applySelectedFaceName(pendingFaceName);
                }
            }
        }
        this.saving = true;
        this.savePhase = 'writing';
        this.saveError = null;
        this.unsavedCloseWarning = false;
        this.renderFaces();
        this.renderFooter();
        const canDirectSave = Boolean(
            this.media &&
            this.ctx?.api &&
            typeof this.ctx.api.postJson === 'function' &&
            typeof this.ctx.api.mediaPath === 'function'
        );
        const saveSeq = this.initSeq;
        const saveMedia = this.media;
        const tagsChanged =
            this.tags.length !== this.savedTags.length ||
            this.tags.some((t) => !this.hasTagExact(this.savedTags, t));
        const ratingChanged = this.rating !== this.savedRating;
        const confirmedFacesChanged =
            !this.isVideo &&
            (this.confirmedFaces.length !== this.savedConfirmedFaces.length ||
                this.confirmedFaces.some((f) => this.isFaceUnsaved(f)));
        const dismissOnly =
            canDirectSave &&
            !this.isVideo &&
            this.dismissedFaceIds.length > 0 &&
            !tagsChanged &&
            !ratingChanged &&
            !confirmedFacesChanged;
        const activeNewlyAdded = this.newlyAdded.filter((tag) => this.hasTag(this.tags, tag));
        const payload = dismissOnly
            ? { dismissFaceIds: this.dismissedFaceIds }
            : {
                tags: this.tags,
                newlyAdded: activeNewlyAdded,
                rating: this.rating,
            };
        if (!dismissOnly && !this.isVideo && this.userEditedFaces) {
            payload.faces = this.confirmedFaces.map((f) => ({
                ...(f.id ? { id: f.id } : {}),
                name: f.name,
                x: f.x,
                y: f.y,
                w: f.w,
                h: f.h,
            }));
            if (this.dismissedFaceIds.length > 0) {
                payload.dismissFaceIds = this.dismissedFaceIds;
            }
        }
        try {
            if (canDirectSave) {
                const saveRes = await this.ctx.api.postJson(
                    this.ctx.api.mediaPath('/xmp/photo', this.media),
                    payload
                );
                if (this.destroyed || saveSeq !== this.initSeq || this.media !== saveMedia)
                    return;
                if (typeof saveRes?.reloadGalleryAfterSave === 'boolean') {
                    this.reloadGalleryAfterSave = saveRes.reloadGalleryAfterSave;
                }
                this.savedTags = [...this.tags];
                this.savedRating = this.rating;
                this.confirmedFaces = this.confirmedFaces.map((f) => {
                    if (!f._unsavedNew)
                        return f;
                    const next = { ...f };
                    delete next._unsavedNew;
                    return next;
                });
                this.savedConfirmedFaces = this.confirmedFaces.map((f) => ({ ...f }));
                this.dismissedFaceIds = [];
                this.draftNewBox = null;
                this.newlyAdded = [];
                this.userEditedTags = false;
                this.userEditedRating = false;
                this.userEditedFaces = false;
                this.allowCloseWithoutConfirm = true;
                // Update in-memory media metadata immediately so live Angular views reflect edits even when gallery reload is disabled
                if (this.media && !dismissOnly) {
                    if (!this.media.metadata) {
                        this.media.metadata = {};
                    }
                    const flatKeywords = [];
                    const seenFlat = new Set();
                    for (const t of this.tags) {
                        const leaf = getLeaf(t, this.delimiter).trim();
                        if (!leaf)
                            continue;
                        const lower = leaf.toLowerCase();
                        if (seenFlat.has(lower))
                            continue;
                        seenFlat.add(lower);
                        flatKeywords.push(leaf);
                    }
                    this.media.metadata.keywords = flatKeywords;
                    this.media.metadata.rating = this.rating;
                    if (!this.isVideo && payload.faces) {
                        const dims = this.media.metadata.size;
                        if (dims && dims.width > 0 && dims.height > 0) {
                            this.media.metadata.faces = payload.faces.map((f) => {
                                const left = Math.max(0, Math.min(dims.width - 1, Math.round((f.x - f.w / 2) * dims.width)));
                                const top = Math.max(0, Math.min(dims.height - 1, Math.round((f.y - f.h / 2) * dims.height)));
                                const width = Math.max(1, Math.min(dims.width - left, Math.round(f.w * dims.width)));
                                const height = Math.max(1, Math.min(dims.height - top, Math.round(f.h * dims.height)));
                                return { name: f.name, box: { left, top, width, height } };
                            });
                        }
                        else {
                            this.media.metadata.faces = payload.faces.map((f) => ({ name: f.name }));
                        }
                    }
                }
                this.renderRating();
                this.renderAssignedPills();
                this.renderFaces();
                const userKey = getUserCacheKey(this.ctx?.user);
                const cached = clientTaxonomyCache.get(userKey);
                if (cached?.data) {
                    cached.data.lastFive = this.lastFive;
                    if (Array.isArray(cached.data.allTags)) {
                        const nextAll = [...cached.data.allTags];
                        for (const t of this.tags) {
                            if (!this.hasTag(nextAll, t))
                                nextAll.push(t);
                        }
                        cached.data.allTags = nextAll;
                    }
                }
                if (payload.faces && Array.isArray(this.knownPeople) && this.knownPeople.length > 0) {
                    clientPeopleCache.set(userKey, {
                        updatedAt: Date.now(),
                        data: this.knownPeople.map((p) => ({ ...p })),
                    });
                }
                this.savePhase = 'refreshing';
                this.renderFooter();
                await this.ui.submit({ _alreadySaved: true });
            }
            else {
                await this.ui.submit(payload);
                if (this.destroyed || saveSeq !== this.initSeq || this.media !== saveMedia)
                    return;
                this.savedTags = [...this.tags];
                this.savedRating = this.rating;
                this.confirmedFaces = this.confirmedFaces.map((f) => {
                    if (!f._unsavedNew)
                        return f;
                    const next = { ...f };
                    delete next._unsavedNew;
                    return next;
                });
                this.savedConfirmedFaces = this.confirmedFaces.map((f) => ({ ...f }));
                this.dismissedFaceIds = [];
                this.draftNewBox = null;
                this.newlyAdded = [];
                this.userEditedTags = false;
                this.userEditedRating = false;
                this.userEditedFaces = false;
                this.allowCloseWithoutConfirm = true;
                this.renderRating();
                this.renderAssignedPills();
                this.renderFaces();
                const userKey = getUserCacheKey(this.ctx?.user);
                const cached = clientTaxonomyCache.get(userKey);
                if (cached?.data) {
                    cached.data.lastFive = this.lastFive;
                    if (Array.isArray(cached.data.allTags)) {
                        const nextAll = [...cached.data.allTags];
                        for (const t of this.tags) {
                            if (!this.hasTag(nextAll, t))
                                nextAll.push(t);
                        }
                        cached.data.allTags = nextAll;
                    }
                }
                if (payload.faces && Array.isArray(this.knownPeople) && this.knownPeople.length > 0) {
                    clientPeopleCache.set(userKey, {
                        updatedAt: Date.now(),
                        data: this.knownPeople.map((p) => ({ ...p })),
                    });
                }
                this.ctx.toast?.success?.(this.tr('editor.savedToast'));
            }
        }
        catch (err) {
            if (!this.destroyed && this.savePhase === 'writing') {
                const msg = err && err.message ? String(err.message) : this.tr('editor.saveError');
                this.savePhase = 'error';
                this.saveError = msg;
                this.ctx.toast?.error?.(msg);
            }
        }
        finally {
            if (!this.destroyed) {
                this.saving = false;
                if (this.savePhase !== 'error') {
                    this.savePhase = 'idle';
                }
                this.renderFaces();
                this.renderFooter();
            }
        }
    }
    async rescanCurrentPhotoFaces() {
        if (this.rescanningFaces || this.saving || this.isVideo || !this.faceRecognitionEnabled || !this.media || !this.ctx?.api) {
            return;
        }
        this.rescanningFaces = true;
        this.faceProblem = null;
        this.renderFaces();
        this.renderFooter();
        const rescanSeq = this.initSeq;
        const rescanMedia = this.media;
        try {
            const res = await this.ctx.api.postJson(
                this.ctx.api.mediaPath('/xmp/faces-rescan', rescanMedia),
                {
                    regions: this.confirmedFaces.map((f) => ({
                        ...(f.id ? { id: f.id } : {}),
                        name: f.name,
                        x: f.x,
                        y: f.y,
                        w: f.w,
                        h: f.h,
                    })),
                }
            );
            if (this.destroyed || rescanSeq !== this.initSeq || this.media !== rescanMedia || this.saving || !res)
                return;
            this.faceRecognitionEnabled = Boolean(res.enabled);
            this.faceProblem = res.problem || null;
            if (!this.userEditedFaces && Array.isArray(res.regions)) {
                this.confirmedFaces = res.regions.map((r) => ({ ...r }));
                this.savedConfirmedFaces = this.confirmedFaces.map((r) => ({ ...r }));
            }
            const dismissedSet = new Set(this.dismissedFaceIds);
            const rawSuggestions = Array.isArray(res.suggestions) ? res.suggestions : [];
            const nextSuggestions = rawSuggestions
                .filter((s) => !dismissedSet.has(s.id) && !this.confirmedFaces.some((c) => clientFaceBoxOverlaps(s, c)))
                .map((s) => ({ ...s }));
            this.faceSuggestions = nextSuggestions;
            if (nextSuggestions.length > 0) {
                this.showFaceBoxes = true;
            }
            if (this.knownPeople.length === 0) {
                void this.hydratePeople(this.ctx);
            }
            this.renderFaces();
            if (nextSuggestions.length > 0) {
                this.ctx.toast?.success?.(this.trCount('editor.rescanFoundToast', nextSuggestions.length));
            }
            else {
                const toastFn = this.ctx.toast?.info || this.ctx.toast?.success;
                toastFn?.call(this.ctx.toast, this.tr('editor.rescanNoneToast'));
            }
        }
        catch (err) {
            if (!this.destroyed && rescanSeq === this.initSeq && this.media === rescanMedia) {
                const msg = err && err.message ? String(err.message) : this.tr('editor.rescanErrorToast');
                this.faceProblem = msg;
                this.ctx.toast?.error?.(this.tr('editor.rescanErrorToast'));
                this.renderFaces();
            }
        }
        finally {
            if (!this.destroyed && rescanSeq === this.initSeq && this.media === rescanMedia) {
                this.rescanningFaces = false;
                this.renderFaces();
                this.renderFooter();
            }
        }
    }
    renderAll() {
        this.syncModalTitle();
        this.q('#lbl-rating').textContent = this.tr('editor.ratingLabel');
        this.q('#lbl-add-tag').textContent = this.tr('editor.addNewTag');
        this.q('#tag-input').placeholder = this.tr('editor.placeholder');
        this.q('#lbl-last5').textContent = this.tr('editor.lastFive');
        this.renderRating();
        this.renderAssignedPills();
        this.renderSuggestions();
        this.renderLastFive();
        this.applyPreviewTransform();
        this.renderFaces();
        this.renderFooter();
    }
    renderFaces() {
        const toolbar = this.q('#face-toolbar');
        const overlay = this.q('#face-overlay');
        const frame = this.q('#photo-frame');
        const drawHint = this.q('#face-draw-hint');
        const warning = this.q('#face-warning');
        const chipsEl = this.q('#face-chips');
        const editorCard = this.q('#face-editor-card');
        const hasAnyFaceFeature =
            !this.isVideo &&
            (this.faceRecognitionEnabled ||
                this.confirmedFaces.length > 0 ||
                this.faceSuggestions.length > 0 ||
                Boolean(this.draftNewBox));
        if (!hasAnyFaceFeature) {
            toolbar.hidden = true;
            overlay.hidden = true;
            drawHint.hidden = true;
            warning.hidden = true;
            chipsEl.hidden = true;
            editorCard.hidden = true;
            frame.classList.remove('drawing');
            return;
        }
        toolbar.hidden = false;
        this.q('#face-summary').textContent = this.formatFacesSummary(
            this.confirmedFaces.length,
            this.faceSuggestions.length
        );
        const toggleBtn = this.q('#toggle-faces-btn');
        toggleBtn.textContent = this.showFaceBoxes
            ? this.tr('editor.toggleBoxesHide')
            : this.tr('editor.toggleBoxesShow');
        toggleBtn.hidden =
            this.confirmedFaces.length === 0 &&
                this.faceSuggestions.length === 0 &&
                !this.draftNewBox;
        const addBtn = this.q('#add-face-btn');
        addBtn.textContent = this.drawingMode
            ? this.tr('editor.cancelDrawBtn')
            : this.tr('editor.addFaceBtn');
        addBtn.classList.toggle('active-mode', this.drawingMode);
        const rescanBtn = this.q('#rescan-faces-btn');
        rescanBtn.textContent = this.rescanningFaces
            ? this.tr('editor.rescanningFacesBtn')
            : this.tr('editor.rescanFacesBtn');
        rescanBtn.disabled = this.rescanningFaces || this.saving;
        rescanBtn.hidden = !this.faceRecognitionEnabled || this.isVideo;
        drawHint.hidden = !this.drawingMode;
        drawHint.textContent = this.tr('editor.drawHint');
        if (this.faceProblem) {
            warning.hidden = false;
            warning.textContent = `${this.tr('editor.faceWarningPrefix')}${this.faceProblem}`;
        }
        else {
            warning.hidden = true;
        }
        frame.classList.toggle('drawing', this.drawingMode);
        overlay.classList.toggle('drawing', this.drawingMode);
        const showOverlay = this.showFaceBoxes || this.drawingMode;
        overlay.hidden = !showOverlay;
        this.cancelActiveBoxEdit(false);
        overlay.replaceChildren();
        if (showOverlay) {
            const makeBoxEl = (box, cls, labelText, key, editable = false) => {
                const isSelected = this.selectedFaceKey === key;
                const boxEl = el(
                    'div',
                    `face-box ${cls}${editable ? ' editable' : ''}${isSelected ? ' selected' : ''}`
                );
                boxEl.setAttribute('role', 'button');
                boxEl.tabIndex = 0;
                this.applyBoxElementRect(boxEl, box);
                boxEl.setAttribute('aria-label', labelText);
                const lbl = el('span', 'face-box-label', labelText);
                boxEl.appendChild(lbl);
                if (editable) {
                    boxEl.addEventListener('pointerdown', (e) => {
                        if (e.target instanceof Element && e.target.closest('.face-handle'))
                            return;
                        this.startFaceBoxEdit(e, boxEl, box, key, 'move');
                    });
                    if (isSelected) {
                        for (const dir of FACE_RESIZE_HANDLES) {
                            const handle = el('span', `face-handle face-handle-${dir}`);
                            handle.dataset.dir = dir;
                            handle.addEventListener('pointerdown', (e) => {
                                this.startFaceBoxEdit(e, boxEl, box, key, dir);
                            });
                            boxEl.appendChild(handle);
                        }
                    }
                }
                boxEl.addEventListener('click', (e) => {
                    if (this.drawingMode)
                        return;
                    e.stopPropagation();
                    if (e.target instanceof Element && e.target.closest('.face-handle')) {
                        return;
                    }
                    if (this.selectedFaceKey === key) {
                        return;
                    }
                    this.selectFace(key);
                });
                boxEl.addEventListener('keydown', (e) => {
                    if (this.drawingMode)
                        return;
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        e.stopPropagation();
                        this.selectFace(key);
                    }
                });
                return boxEl;
            };
            this.confirmedFaces.forEach((face, idx) => {
                const key = `c:${idx}`;
                const isUnsaved = this.isFaceUnsaved(face);
                const isEditable = this.isFaceBoxEditable(key, face);
                overlay.appendChild(
                    makeBoxEl(face, isUnsaved ? 'confirmed unsaved' : 'confirmed', face.name, key, isEditable)
                );
            });
            for (const s of this.faceSuggestions) {
                const isSuggested = Boolean(s.suggestedName);
                const pct = Math.round((s.confidence || 0) * 100);
                const label = isSuggested ? `${s.suggestedName} · ${pct}%` : '?';
                overlay.appendChild(makeBoxEl(s, isSuggested ? 'suggested' : 'unknown', label, `s:${s.id}`, false));
            }
            if (this.draftNewBox) {
                overlay.appendChild(makeBoxEl(this.draftNewBox, 'unknown', '?', 'draft', true));
            }
        }
        // Compact face chips list under toolbar (easy selection even with overlapping boxes)
        const totalItems = this.confirmedFaces.length + this.faceSuggestions.length;
        chipsEl.replaceChildren();
        if (totalItems === 0) {
            chipsEl.hidden = true;
        }
        else {
            chipsEl.hidden = false;
            this.confirmedFaces.forEach((face, idx) => {
                const key = `c:${idx}`;
                const isUnsaved = this.isFaceUnsaved(face);
                const chip = el('button', `face-chip confirmed${isUnsaved ? ' unsaved' : ''}${this.selectedFaceKey === key ? ' selected' : ''}`, face.name);
                chip.type = 'button';
                chip.addEventListener('click', () => this.selectFace(key));
                chipsEl.appendChild(chip);
            });
            for (const s of this.faceSuggestions) {
                const key = `s:${s.id}`;
                const isSuggested = Boolean(s.suggestedName);
                const pct = Math.round((s.confidence || 0) * 100);
                const label = isSuggested ? `${s.suggestedName} (${pct}%)` : '?';
                const chip = el('button', `face-chip ${isSuggested ? 'suggested' : 'unknown'}${this.selectedFaceKey === key ? ' selected' : ''}`, label);
                chip.type = 'button';
                chip.addEventListener('click', () => this.selectFace(key));
                chipsEl.appendChild(chip);
            }
        }
        // Active face editor card
        const selected = this.getSelectedFaceObject();
        if (!selected) {
            editorCard.hidden = true;
            return;
        }
        editorCard.hidden = false;
        const badge = this.q('#face-status-badge');
        const adjustHint = this.q('#face-adjust-hint');
        const quickRow = this.q('#face-quick-confirm');
        const removeBtn = this.q('#face-remove-btn');
        const applyBtn = this.q('#face-apply-btn');
        const closeBtn = this.q('#face-close-btn');
        const nameInput = this.q('#face-name-input');
        closeBtn.textContent = this.tr('editor.closeFaceBtn');
        applyBtn.textContent = this.tr('editor.applyFaceBtn');
        nameInput.placeholder = this.tr('editor.personPlaceholder');
        const selectedEditable = this.isFaceBoxEditable(this.selectedFaceKey, selected.item);
        if (adjustHint) {
            adjustHint.hidden = !selectedEditable;
            adjustHint.textContent = this.tr('editor.faceAdjustHint');
        }
        quickRow.replaceChildren();
        quickRow.hidden = true;
        if (selected.type === 'confirmed') {
            badge.textContent = this.isFaceUnsaved(selected.item)
                ? this.tr('editor.faceUnsavedBadge')
                : this.tr('editor.faceConfirmedBadge');
            removeBtn.textContent = this.tr('editor.removeFaceBtn');
        }
        else if (selected.type === 'draft') {
            badge.textContent = this.tr('editor.faceNewBadge');
            removeBtn.textContent = this.tr('editor.dismissFaceBtn');
        }
        else {
            const s = selected.item;
            const pct = Math.round((s.confidence || 0) * 100);
            badge.textContent = s.suggestedName
                ? this.tr('editor.faceSuggestedBadge', { pct })
                : this.tr('editor.faceUnknownBadge');
            removeBtn.textContent = this.tr('editor.dismissFaceBtn');
            const quickCandidates = [];
            if (s.suggestedName) {
                quickCandidates.push({ name: s.suggestedName, confidence: s.confidence });
            }
            if (Array.isArray(s.candidates)) {
                for (const cand of s.candidates) {
                    if (!quickCandidates.some((x) => x.name.toLowerCase() === cand.name.toLowerCase())) {
                        quickCandidates.push(cand);
                    }
                }
            }
            if (quickCandidates.length > 0) {
                quickRow.hidden = false;
                for (const cand of quickCandidates.slice(0, 3)) {
                    const btnText = cand.name === s.suggestedName
                        ? this.tr('editor.confirmSuggestionBtn', { name: cand.name })
                        : `${cand.name} (${Math.round((cand.confidence || 0) * 100)}%)`;
                    const qBtn = el('button', 'btn-confirm-quick', btnText);
                    qBtn.type = 'button';
                    qBtn.addEventListener('click', () => this.applySelectedFaceName(cand.name));
                    quickRow.appendChild(qBtn);
                }
            }
        }
        this.renderFacePersonSuggestions();
    }
    renderFacePersonSuggestions() {
        const box = this.q('#face-person-suggestions');
        const trimmed = this.faceNameQuery.trim();
        const matches = this.getPersonMatches();
        if (!trimmed && matches.length === 0) {
            box.hidden = true;
            box.replaceChildren();
            return;
        }
        box.hidden = false;
        box.replaceChildren();
        matches.forEach((p, idx) => {
            const cls = idx === this.faceHighlightIdx
                ? 'suggestion-item highlighted'
                : 'suggestion-item';
            const btn = el('button', cls, p.name);
            btn.type = 'button';
            btn.addEventListener('click', () => this.applySelectedFaceName(p.name));
            box.appendChild(btn);
        });
        const exact = trimmed &&
            matches.some((p) => p.name.toLowerCase() === trimmed.toLowerCase());
        if (trimmed && !exact) {
            const createBtn = el(
                'button',
                'suggestion-item suggestion-create',
                this.tr('editor.faceCreateNew', { name: trimmed })
            );
            createBtn.type = 'button';
            createBtn.addEventListener('click', () => this.applySelectedFaceName(trimmed));
            box.appendChild(createBtn);
        }
    }
    updateRatingVisuals(starsWrap) {
        const wrap = starsWrap || this.q('#rating-row .stars');
        if (!wrap)
            return;
        wrap.classList.toggle('unsaved', this.rating !== this.savedRating);
        const buttons = wrap.querySelectorAll('.star-btn');
        buttons.forEach((btn, idx) => {
            const n = idx + 1;
            const isHoveredRange = this.hoverRating > 0 && n <= this.hoverRating;
            const isHoverTarget = this.hoverRating > 0 && n === this.hoverRating;
            const isDimmed = this.hoverRating > 0 && n > this.hoverRating && n <= this.rating;
            const isFilled = this.hoverRating === 0 && n <= this.rating;
            btn.classList.toggle('filled', isFilled);
            btn.classList.toggle('hovered', isHoveredRange);
            btn.classList.toggle('hover-target', isHoverTarget);
            btn.classList.toggle('hover-dim', isDimmed);
        });
    }
    renderRating() {
        const row = this.q('#rating-row');
        row.replaceChildren();
        const starsWrap = el('div', this.rating !== this.savedRating ? 'stars unsaved' : 'stars');
        starsWrap.setAttribute('role', 'radiogroup');
        starsWrap.setAttribute('aria-label', this.tr('editor.ratingLabel'));
        starsWrap.addEventListener('mouseleave', () => {
            if (this.hoverRating !== 0) {
                this.hoverRating = 0;
                this.updateRatingVisuals(starsWrap);
            }
        });
        starsWrap.addEventListener('focusout', (e) => {
            if (!starsWrap.contains(e.relatedTarget) && this.hoverRating !== 0) {
                this.hoverRating = 0;
                this.updateRatingVisuals(starsWrap);
            }
        });
        for (let n = 1; n <= 5; n++) {
            const btn = el('button', 'star-btn', '★');
            btn.type = 'button';
            btn.setAttribute('role', 'radio');
            btn.setAttribute('aria-checked', String(this.rating === n));
            const aria = this.trCount('editor.setRatingAria', n);
            btn.setAttribute('aria-label', aria);
            btn.title = aria;
            btn.addEventListener('mouseenter', () => {
                if (this.hoverRating !== n) {
                    this.hoverRating = n;
                    this.updateRatingVisuals(starsWrap);
                }
            });
            btn.addEventListener('focus', () => {
                if (this.hoverRating !== n) {
                    this.hoverRating = n;
                    this.updateRatingVisuals(starsWrap);
                }
            });
            btn.addEventListener('click', () => {
                this.hoverRating = 0;
                this.setRating(n);
            });
            starsWrap.appendChild(btn);
        }
        row.appendChild(starsWrap);
        this.updateRatingVisuals(starsWrap);
        if (this.rating > 0) {
            const clearBtn = el('button', 'btn-tertiary rating-clear', '×');
            clearBtn.type = 'button';
            clearBtn.setAttribute('aria-label', this.tr('editor.clearRating'));
            clearBtn.title = this.tr('editor.clearRating');
            clearBtn.addEventListener('click', () => {
                this.userEditedRating = true;
                this.clearSaveError();
                this.hoverRating = 0;
                this.rating = 0;
                this.renderRating();
            });
            row.appendChild(clearBtn);
        }
    }
    renderAssignedPills() {
        this.q('#lbl-assigned').textContent = this.tr('editor.assignedTags', {
            count: this.tags.length,
        });
        const container = this.q('#assigned-pills');
        container.replaceChildren();
        if (this.tags.length === 0) {
            container.appendChild(el('span', 'empty-hint', this.tr('editor.noTags')));
            return;
        }
        for (const tag of this.tags) {
            const isUnsavedNew = !this.hasTag(this.savedTags, tag);
            const pill = el('span', isUnsavedNew ? 'pill pill-new' : 'pill');
            pill.title = formatTagPath(tag, this.delimiter);
            pill.appendChild(el('span', undefined, getLeaf(tag, this.delimiter)));
            const removeBtn = el('button', 'pill-remove', '×');
            removeBtn.type = 'button';
            removeBtn.setAttribute(
                'aria-label',
                this.tr('editor.removeTagAria', { tag: getLeaf(tag, this.delimiter) })
            );
            removeBtn.addEventListener('click', () => this.toggleTag(tag));
            pill.appendChild(removeBtn);
            container.appendChild(pill);
        }
    }
    renderSuggestions() {
        const box = this.q('#suggestions');
        const trimmed = this.query.trim();
        if (!trimmed) {
            box.hidden = true;
            box.replaceChildren();
            return;
        }
        box.hidden = false;
        box.replaceChildren();
        const suggestions = this.getSuggestions();
        suggestions.forEach((s, idx) => {
            const cls = idx === this.highlightedIndex
                ? 'suggestion-item highlighted'
                : 'suggestion-item';
            const btn = el('button', cls, formatTagPath(s, this.delimiter));
            btn.type = 'button';
            btn.addEventListener('click', () => {
                this.query = '';
                this.highlightedIndex = -1;
                this.q('#tag-input').value = '';
                this.addTag(s);
            });
            box.appendChild(btn);
        });
        const exactExists = this.hasTag(this.tags, trimmed) ||
            suggestions.some((s) => s.toLowerCase() === trimmed.toLowerCase());
        if (!exactExists) {
            const createBtn = el(
                'button',
                'suggestion-item suggestion-create',
                this.tr('editor.createNew', { tag: trimmed })
            );
            createBtn.type = 'button';
            createBtn.addEventListener('click', () => {
                this.query = '';
                this.highlightedIndex = -1;
                this.q('#tag-input').value = '';
                this.addTag(trimmed);
            });
            box.appendChild(createBtn);
        }
    }
    renderLastFive() {
        const container = this.q('#last5-list');
        container.replaceChildren();
        for (const tag of this.lastFive) {
            const active = this.hasTag(this.tags, tag);
            const btn = el('button', `last5-btn${active ? ' active' : ''}`, `${active ? '✓ ' : '+ '}${getLeaf(tag, this.delimiter)}`);
            btn.type = 'button';
            btn.title = formatTagPath(tag, this.delimiter);
            btn.addEventListener('click', () => this.toggleTag(tag));
            container.appendChild(btn);
        }
    }
    renderFooter() {
        const unsavedBanner = this.q('#unsaved-banner');
        const progressEl = this.q('#save-progress');
        const footerEl = this.q('#editor-footer');
        const statusEl = this.q('#save-status');
        const saveBtn = this.q('#save-btn');
        const isBusy = this.saving;
        if (unsavedBanner) {
            const showUnsaved = this.unsavedCloseWarning && !isBusy && this.hasUnsavedChanges();
            unsavedBanner.hidden = !showUnsaved;
            if (showUnsaved) {
                this.q('#unsaved-banner-text').textContent = this.tr('editor.unsavedWarning');
                this.q('#unsaved-keep-btn').textContent = this.tr('editor.unsavedKeepBtn');
                this.q('#unsaved-discard-btn').textContent = this.tr('editor.unsavedDiscardBtn');
                const unsavedSaveBtn = this.q('#unsaved-save-btn');
                unsavedSaveBtn.textContent = this.tr('editor.save');
                unsavedSaveBtn.disabled = this.rescanningFaces;
            }
        }
        if (progressEl) {
            progressEl.hidden = !isBusy;
            progressEl.classList.toggle('phase-refreshing', this.savePhase === 'refreshing');
        }
        if (footerEl) {
            footerEl.classList.toggle('has-progress', isBusy);
        }
        if (statusEl) {
            statusEl.replaceChildren();
            statusEl.className = 'save-status';
            if (this.savePhase === 'writing') {
                statusEl.hidden = false;
                statusEl.appendChild(el('span', 'xmp-spinner'));
                statusEl.appendChild(el('span', 'save-status-text', this.tr('editor.savingSidecar')));
            }
            else if (this.savePhase === 'refreshing') {
                statusEl.hidden = false;
                statusEl.classList.add('phase-refreshing');
                statusEl.appendChild(el('span', 'save-status-check', '✓'));
                const statusKey = this.reloadGalleryAfterSave
                    ? 'editor.refreshingGallery'
                    : 'editor.savedStatus';
                statusEl.appendChild(el('span', 'save-status-text', this.tr(statusKey)));
            }
            else if (this.savePhase === 'error' && this.saveError) {
                statusEl.hidden = false;
                statusEl.classList.add('phase-error');
                statusEl.title = this.saveError;
                statusEl.appendChild(el('span', 'save-status-text', this.saveError));
            }
            else {
                statusEl.hidden = true;
            }
        }
        saveBtn.disabled = isBusy || this.rescanningFaces;
        saveBtn.replaceChildren();
        if (this.savePhase === 'writing') {
            saveBtn.appendChild(el('span', 'xmp-spinner'));
            saveBtn.appendChild(el('span', undefined, this.tr('editor.saving')));
        }
        else if (this.savePhase === 'refreshing') {
            saveBtn.appendChild(el('span', undefined, `✓ ${this.tr('editor.savedBtn')}`));
        }
        else {
            saveBtn.textContent = this.tr('editor.save');
        }
    }
}

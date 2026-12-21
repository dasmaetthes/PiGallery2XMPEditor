/**
 * PiGallery2 v4.0 Custom Action Pop-up Element (xmp-sidecar-tag-editor)
 *
 * Implements PiGallery2 v4.0 ExtensionElement<UIActionElementEnvironment<TagEditorSubmitData>>:
 * - Styled natively for PiGallery2's default "modern" theme (Bootstrap 5.3.8 light & dark modes)
 *   plus automatic CSS variable inheritance for "classic" and custom user themes
 * - Live data-bs-theme sync via MutationObserver on <html> (works in Firefox, Chrome & Safari)
 * - German (when PiGallery2 locale starts with "de") and default English
 * - Fast pre-cached thumbnail preview, 0-5 star rating, assigned tag pills, keyboard-friendly
 *   autocomplete with module-level taxonomy cache, Last 5, and a single Save button
 * - Strictly DOM/textContent rendering (no innerHTML with user data)
 */
const I18N = {
    de: {
        ratingLabel: 'Bewertung',
        ratingStars: (n) => `${n} / 5 Sterne`,
        ratingUnrated: 'Keine Bewertung',
        clearRating: 'Bewertung entfernen',
        setRatingAria: (n) => `Mit ${n} ${n === 1 ? 'Stern' : 'Sternen'} bewerten`,
        assignedTags: (n) => `Vergebene Tags (${n})`,
        noTags: 'Noch keine Tags vergeben.',
        removeTagAria: (t) => `Tag „${t}“ entfernen`,
        addNewTag: 'Neuen Tag hinzufügen',
        placeholder: 'Tag eingeben oder auswählen…',
        createNew: (t) => `+ Neu anlegen: „${t}“`,
        lastFive: 'Last 5',
        save: 'Speichern',
        saving: 'Speichere…',
        savedToast: 'Sidecar & PiGallery2-DB gespeichert',
    },
    en: {
        ratingLabel: 'Rating',
        ratingStars: (n) => `${n} / 5 stars`,
        ratingUnrated: 'Unrated',
        clearRating: 'Clear rating',
        setRatingAria: (n) => `Rate ${n} ${n === 1 ? 'star' : 'stars'}`,
        assignedTags: (n) => `Assigned tags (${n})`,
        noTags: 'No tags assigned yet.',
        removeTagAria: (t) => `Remove tag "${t}"`,
        addNewTag: 'Add new tag',
        placeholder: 'Type or choose a tag…',
        createNew: (t) => `+ Create new: "${t}"`,
        lastFive: 'Last 5',
        save: 'Save',
        saving: 'Saving…',
        savedToast: 'Sidecar & PiGallery2 DB saved',
    },
};
const LAST5_STORAGE_KEY = 'pg2_xmp_last5_tags';
const CLIENT_TAXONOMY_TTL_MS = 15 * 60 * 1000;
const CLIENT_TAXONOMY_PARTIAL_TTL_MS = 10 * 1000;
const clientTaxonomyCache = new Map();
function getUserCacheKey(user) {
    if (!user)
        return 'anon';
    return `${user.name || ''}:${user.role ?? ''}`;
}
function resolveLang(ctxLocale) {
    const raw = (ctxLocale ||
        document.documentElement.lang ||
        navigator.language ||
        'en').toLowerCase();
    return raw.startsWith('de') ? 'de' : 'en';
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
        // Prefer crisp thumbnails (~320-1080px) already decoded in browser RAM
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

@container (min-width: 640px) {
  .layout {
    display: grid;
    grid-template-columns: minmax(220px, 42%) 1fr;
    align-items: start;
    gap: 1rem;
  }
}

.photo-card {
  display: flex;
  flex-direction: column;
  background: var(--pg-surface);
  border: 1px solid var(--pg-border);
  border-radius: var(--pg-item-radius);
  overflow: hidden;
}

.photo-stage {
  background: var(--pg-photo-bg);
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 160px;
  max-height: 260px;
  padding: 0.5rem;
}

@container (min-width: 640px) {
  .photo-stage {
    min-height: 240px;
    max-height: 52vh;
  }
}

.photo-stage img {
  display: block;
  max-width: 100%;
  max-height: 240px;
  object-fit: contain;
  border-radius: var(--pg-radius-sm);
  opacity: 0;
  transition: opacity 0.14s var(--pg-ease);
}

.photo-stage img.loaded {
  opacity: 1;
}

@container (min-width: 640px) {
  .photo-stage img {
    max-height: 48vh;
  }
}

.photo-caption {
  padding: 0.45rem 0.75rem;
  border-top: 1px solid var(--pg-separator);
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--pg-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.edit-pane {
  display: flex;
  flex-direction: column;
  gap: 0.9rem;
  min-width: 0;
}

.section {
  display: flex;
  flex-direction: column;
  gap: 0.4rem;
}

.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.section-label {
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--pg-muted);
  margin: 0;
}

.rating-value {
  font-size: 0.75rem;
  color: var(--pg-muted);
  font-variant-numeric: tabular-nums;
}

.rating-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.stars {
  display: inline-flex;
  align-items: center;
  gap: 0.2rem;
  padding: 0.2rem 0.55rem;
  border-radius: var(--pg-radius);
  border: 1px solid var(--pg-border);
  background: var(--pg-surface);
}

.star-btn {
  background: transparent;
  border: none;
  padding: 0.15rem;
  cursor: pointer;
  font-size: 1.3rem;
  line-height: 1;
  color: var(--pg-star-empty);
  transition: transform 0.12s var(--pg-ease), color 0.12s var(--pg-ease);
}

.star-btn.filled {
  color: var(--pg-star);
}

.star-btn:hover {
  transform: scale(1.14);
  color: var(--pg-star);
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

.footer {
  display: flex;
  justify-content: flex-end;
  padding-top: 0.75rem;
  border-top: 1px solid var(--pg-separator);
  margin-top: 0.25rem;
}

.btn-primary {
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
  transition: background-color 0.15s var(--pg-ease), border-color 0.15s var(--pg-ease);
}

.btn-primary:hover:not(:disabled) {
  background: var(--pg-primary-hover);
  border-color: var(--pg-primary-border);
}

.btn-primary:disabled {
  opacity: 0.65;
  cursor: wait;
}
`;
const TEMPLATE = `
<div class="xmp-editor" id="editor-root">
  <div class="layout">
    <div class="photo-card">
      <div class="photo-stage">
        <img id="photo-preview" alt="" decoding="async" loading="eager" />
      </div>
      <div class="photo-caption" id="photo-name"></div>
    </div>

    <div class="edit-pane">
      <div class="section">
        <div class="section-head">
          <div class="section-label" id="lbl-rating"></div>
          <span class="rating-value" id="rating-value"></span>
        </div>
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

  <div class="footer">
    <button type="button" class="btn-primary" id="save-btn"></button>
  </div>
</div>
`;
export default class XmpSidecarTagEditor {
    tag = 'xmp-sidecar-tag-editor';
    template = TEMPLATE;
    styles = STYLES;
    ctx;
    ui;
    media = null;
    lang = 'en';
    themeObserver = null;
    destroyed = false;
    tags = [];
    newlyAdded = [];
    rating = 0;
    delimiter = '|';
    taxonomy = { allTags: [], lastFive: [] };
    lastFive = loadLocalLastFive();
    query = '';
    highlightedIndex = -1;
    userEditedTags = false;
    userEditedRating = false;
    saving = false;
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
    onInit(context, ui) {
        this.ctx = context;
        this.ui = ui;
        this.destroyed = false;
        this.userEditedTags = false;
        this.userEditedRating = false;
        this.media = ui.items[0] ?? null;
        this.lang = resolveLang(context.locale);
        this.syncTheme();
        this.themeObserver = new MutationObserver(() => this.syncTheme());
        this.themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['data-bs-theme'],
        });
        this.bindStaticHandlers();
        if (this.media) {
            const img = this.q('#photo-preview');
            const fallbackUrl = context.api.mediaUrl('/xmp/preview', this.media);
            const cachedDomSrc = findLoadedPreviewSrc(this.media);
            let usedFallback = !cachedDomSrc;
            img.addEventListener('load', () => img.classList.add('loaded'));
            img.addEventListener('error', () => {
                if (!usedFallback) {
                    usedFallback = true;
                    img.src = fallbackUrl;
                }
                else {
                    img.hidden = true;
                }
            });
            img.alt = this.media.name;
            img.src = cachedDomSrc || fallbackUrl;
            if (img.complete && img.naturalWidth > 0) {
                img.classList.add('loaded');
            }
            this.q('#photo-name').textContent = this.media.name;
            if (Array.isArray(this.media.metadata?.keywords)) {
                this.tags = this.normalizeTagList(this.media.metadata.keywords);
            }
            if (typeof this.media.metadata?.rating === 'number') {
                this.rating = Math.max(0, Math.min(5, Math.round(this.media.metadata.rating)));
            }
        }
        // Apply cached client taxonomy immediately so Last 5 & autocomplete work at 0ms
        const cachedTax = clientTaxonomyCache.get(getUserCacheKey(context.user));
        if (cachedTax?.data) {
            this.applyTaxonomy(cachedTax.data);
        }
        else {
            this.lastFive = this.normalizeTagList(this.lastFive).slice(0, 5);
        }
        this.renderAll();
        // Hydrate photo sidecar and gallery taxonomy independently in the background
        // so onInit resolves synchronously (0ms modal open, zero blocking spinner).
        void this.hydratePhoto(context);
        void this.hydrateTaxonomy(context);
    }
    async hydratePhoto(context) {
        if (!this.media)
            return;
        const photoRes = await context.api
            .getJson(context.api.mediaPath('/xmp/photo', this.media))
            .catch(() => null);
        if (this.destroyed || !photoRes)
            return;
        if (typeof photoRes.delimiter === 'string' && photoRes.delimiter.length > 0) {
            this.delimiter = photoRes.delimiter;
        }
        if (Array.isArray(photoRes.tags) && !this.userEditedTags) {
            this.tags = this.normalizeTagList(photoRes.tags);
        }
        if (typeof photoRes.rating === 'number' && !this.userEditedRating) {
            this.rating = Math.max(0, Math.min(5, Math.round(photoRes.rating)));
        }
        if (Array.isArray(photoRes.folderTags) && photoRes.folderTags.length > 0) {
            this.mergeKnownTags(photoRes.folderTags);
        }
        this.renderRating();
        this.renderAssignedPills();
        this.renderLastFive();
        if (this.query.trim()) {
            this.renderSuggestions();
        }
    }
    async hydrateTaxonomy(context) {
        const taxRes = await this.loadTaxonomyCached(context);
        if (this.destroyed || !taxRes)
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
        const merged = [...this.taxonomy.allTags];
        for (const raw of extraTags) {
            const norm = normalizeClientTag(raw, this.delimiter);
            if (norm && !this.hasTag(merged, norm)) {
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
    onDestroy() {
        this.destroyed = true;
        this.themeObserver?.disconnect();
        this.themeObserver = null;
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
        this.q('#save-btn').addEventListener('click', () => {
            void this.saveSidecar();
        });
    }
    addTag(rawTag) {
        const tag = normalizeClientTag(rawTag, this.delimiter);
        if (!tag)
            return;
        this.userEditedTags = true;
        if (!this.hasTag(this.tags, tag)) {
            this.tags = [...this.tags, tag];
            if (!this.hasTag(this.newlyAdded, tag)) {
                this.newlyAdded.push(tag);
            }
        }
        if (!this.hasTag(this.taxonomy.allTags, tag)) {
            this.taxonomy.allTags = [...this.taxonomy.allTags, tag];
            const userKey = getUserCacheKey(this.ctx?.user);
            const cached = clientTaxonomyCache.get(userKey);
            if (cached?.data && Array.isArray(cached.data.allTags)) {
                cached.data.allTags = [...cached.data.allTags, tag];
            }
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
        const next = Math.max(0, Math.min(5, Math.round(stars)));
        this.rating = this.rating === next ? 0 : next;
        this.renderRating();
    }
    getSuggestions() {
        const q = this.query.trim().toLowerCase();
        if (!q)
            return [];
        const prefixMatches = [];
        const otherMatches = [];
        for (const tag of this.taxonomy.allTags) {
            if (this.hasTag(this.tags, tag))
                continue;
            const lower = tag.toLowerCase();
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
    async saveSidecar() {
        if (this.saving)
            return;
        const t = I18N[this.lang];
        this.saving = true;
        this.renderFooter();
        const activeNewlyAdded = this.newlyAdded.filter((tag) => this.hasTag(this.tags, tag));
        try {
            await this.ui.submit({
                tags: this.tags,
                newlyAdded: activeNewlyAdded,
                rating: this.rating,
            });
            const userKey = getUserCacheKey(this.ctx?.user);
            const cached = clientTaxonomyCache.get(userKey);
            if (cached?.data) {
                cached.data.lastFive = this.lastFive;
            }
            this.ctx.toast.success(t.savedToast);
        }
        catch {
            // PiGallery2's modal already displays the server error when ui.submit() rejects
        }
        finally {
            if (!this.destroyed) {
                this.saving = false;
                this.renderFooter();
            }
        }
    }
    renderAll() {
        const t = I18N[this.lang];
        this.q('#lbl-rating').textContent = t.ratingLabel;
        this.q('#lbl-add-tag').textContent = t.addNewTag;
        this.q('#tag-input').placeholder = t.placeholder;
        this.q('#lbl-last5').textContent = t.lastFive;
        this.renderRating();
        this.renderAssignedPills();
        this.renderSuggestions();
        this.renderLastFive();
        this.renderFooter();
    }
    renderRating() {
        const t = I18N[this.lang];
        this.q('#rating-value').textContent =
            this.rating > 0 ? t.ratingStars(this.rating) : t.ratingUnrated;
        const row = this.q('#rating-row');
        row.replaceChildren();
        const starsWrap = el('div', 'stars');
        starsWrap.setAttribute('role', 'radiogroup');
        starsWrap.setAttribute('aria-label', t.ratingLabel);
        for (let n = 1; n <= 5; n++) {
            const btn = el('button', `star-btn${n <= this.rating ? ' filled' : ''}`, '★');
            btn.type = 'button';
            btn.setAttribute('role', 'radio');
            btn.setAttribute('aria-checked', String(this.rating === n));
            btn.setAttribute('aria-label', t.setRatingAria(n));
            btn.title = t.setRatingAria(n);
            btn.addEventListener('click', () => this.setRating(n));
            starsWrap.appendChild(btn);
        }
        row.appendChild(starsWrap);
        if (this.rating > 0) {
            const clearBtn = el('button', 'btn-tertiary rating-clear', '×');
            clearBtn.type = 'button';
            clearBtn.setAttribute('aria-label', t.clearRating);
            clearBtn.title = t.clearRating;
            clearBtn.addEventListener('click', () => {
                this.userEditedRating = true;
                this.rating = 0;
                this.renderRating();
            });
            row.appendChild(clearBtn);
        }
    }
    renderAssignedPills() {
        const t = I18N[this.lang];
        this.q('#lbl-assigned').textContent = t.assignedTags(this.tags.length);
        const container = this.q('#assigned-pills');
        container.replaceChildren();
        if (this.tags.length === 0) {
            container.appendChild(el('span', 'empty-hint', t.noTags));
            return;
        }
        for (const tag of this.tags) {
            const pill = el('span', 'pill');
            pill.title = formatTagPath(tag, this.delimiter);
            pill.appendChild(el('span', undefined, getLeaf(tag, this.delimiter)));
            const removeBtn = el('button', 'pill-remove', '×');
            removeBtn.type = 'button';
            removeBtn.setAttribute('aria-label', t.removeTagAria(getLeaf(tag, this.delimiter)));
            removeBtn.addEventListener('click', () => this.toggleTag(tag));
            pill.appendChild(removeBtn);
            container.appendChild(pill);
        }
    }
    renderSuggestions() {
        const t = I18N[this.lang];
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
            const createBtn = el('button', 'suggestion-item suggestion-create', t.createNew(trimmed));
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
        const t = I18N[this.lang];
        const saveBtn = this.q('#save-btn');
        saveBtn.disabled = this.saving;
        saveBtn.textContent = this.saving ? t.saving : t.save;
    }
}

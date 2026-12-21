/**
 * PiGallery2 v4.0 Custom Action Pop-up Element (xmp-sidecar-tag-editor)
 *
 * Implements PiGallery2 v4.0-rc.2 ExtensionElement<UIActionElementEnvironment<TagEditorSubmitData>>:
 * - Styled natively for PiGallery2's default "modern" theme (Bootstrap 5.3.8 light & dark modes)
 *   plus automatic CSS variable inheritance for "classic" and custom user themes
 * - Live data-bs-theme sync via MutationObserver on <html> (works in Firefox, Chrome & Safari)
 * - German (when PiGallery2 locale starts with "de") and default English
 * - Photo preview right below PiGallery2's modal Close header, 0-5 star rating, assigned tag pills,
 *   autocomplete input, Last 5, collapsible hierarchical tag tree with inline "+" sub-tag creation,
 *   and a single Save button in the footer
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
        treeTitle: 'Hierarchischer Tag-Baum',
        treeSearchPlaceholder: 'Baum durchsuchen…',
        treeAddTitle: 'Neuen Tag im Baum anlegen',
        treeAddSubtagTitle: (p) => `Unter-Tag unter „${p}“ hinzufügen`,
        treeSubtagPlaceholder: (p) => `Neuer Unter-Tag unter „${p}“…`,
        treeRootPlaceholder: 'Neuer Tag-Name…',
        treeTopLevelOption: 'Oberste Ebene (kein Über-Tag)',
        addButton: 'Hinzufügen',
        cancel: 'Abbrechen',
        tagsCount: (n) => `${n} Tags`,
        tagsCountScanning: (n) => `${n} Tags (lädt…)`,
        save: 'Speichern',
        saving: 'Speichere…',
        savedToast: 'Sidecar & PiGallery2-DB gespeichert',
        saveErrorToast: (err) => `Fehler beim Speichern: ${err}`,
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
        treeTitle: 'Hierarchical tag tree',
        treeSearchPlaceholder: 'Filter tree…',
        treeAddTitle: 'Add new tag to tree',
        treeAddSubtagTitle: (p) => `Add sub-tag under "${p}"`,
        treeSubtagPlaceholder: (p) => `New sub-tag under "${p}"…`,
        treeRootPlaceholder: 'New tag name…',
        treeTopLevelOption: 'Top level (no parent)',
        addButton: 'Add',
        cancel: 'Cancel',
        tagsCount: (n) => `${n} tags`,
        tagsCountScanning: (n) => `${n} tags (scanning…)`,
        save: 'Save',
        saving: 'Saving…',
        savedToast: 'Sidecar & PiGallery2 DB saved',
        saveErrorToast: (err) => `Failed to save: ${err}`,
    },
};
const LAST5_STORAGE_KEY = 'pg2_xmp_last5_tags';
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
function buildTree(allTags, activeTags, counts, delimiter = '|') {
    const activeLowerSet = new Set(activeTags.map((t) => t.toLowerCase()));
    const map = new Map();
    const countsByLower = new Map();
    for (const [k, v] of Object.entries(counts || {})) {
        const lower = k.toLowerCase();
        countsByLower.set(lower, (countsByLower.get(lower) || 0) + Number(v || 0));
    }
    const ensure = (fullPath) => {
        const key = fullPath.toLowerCase();
        const existing = map.get(key);
        if (existing) {
            if (activeLowerSet.has(key))
                existing.checked = true;
            return existing;
        }
        const parts = fullPath.split(delimiter);
        const parent = parts.length > 1
            ? ensure(parts.slice(0, -1).join(delimiter))
            : null;
        const canonicalFullPath = parent
            ? `${parent.fullPath}${delimiter}${parts[parts.length - 1]}`
            : parts[0];
        const node = {
            name: parts[parts.length - 1],
            fullPath: canonicalFullPath,
            depth: parts.length - 1,
            checked: activeLowerSet.has(key),
            hasSelectedDescendant: false,
            count: countsByLower.get(key) ?? 0,
            children: [],
        };
        map.set(key, node);
        if (parent && !parent.children.some((c) => c.fullPath.toLowerCase() === key)) {
            parent.children.push(node);
        }
        return node;
    };
    for (const tag of [...allTags, ...activeTags]) {
        if (tag)
            ensure(tag);
    }
    const finalize = (node) => {
        node.children.sort((a, b) => a.name.localeCompare(b.name));
        let anyDesc = false;
        for (const child of node.children) {
            if (finalize(child))
                anyDesc = true;
        }
        node.hasSelectedDescendant = anyDesc;
        return node.checked || anyDesc;
    };
    const roots = Array.from(map.values())
        .filter((n) => n.depth === 0)
        .sort((a, b) => a.name.localeCompare(b.name));
    roots.forEach(finalize);
    return roots;
}
function filterTree(nodes, query) {
    const q = query.trim().toLowerCase();
    if (!q)
        return nodes;
    const walk = (list) => {
        const out = [];
        for (const n of list) {
            const kids = walk(n.children);
            if (n.name.toLowerCase().includes(q) ||
                n.fullPath.toLowerCase().includes(q) ||
                kids.length > 0) {
                out.push({ ...n, children: kids });
            }
        }
        return out;
    };
    return walk(nodes);
}
function flattenOptions(nodes) {
    const out = [];
    const walk = (list) => {
        for (const n of list) {
            out.push({
                fullPath: n.fullPath,
                label: `${'  '.repeat(n.depth)}${n.depth > 0 ? '↳ ' : ''}${n.name}`,
            });
            if (n.children.length > 0)
                walk(n.children);
        }
    };
    walk(nodes);
    return out;
}
function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className)
        node.className = className;
    if (text !== undefined)
        node.textContent = text;
    return node;
}
/**
 * PiGallery2 v4 Default Theme ("modern" + Bootstrap 5.3.8) Stylesheet.
 *
 * Inherits live CSS custom properties from PiGallery2's <html> / .modal-content:
 *   Light ("modern"): --bs-body-bg:#ffffff, --bs-tertiary-bg:#f8f9fa, --bs-secondary-bg:#e9ecef,
 *                     --bs-border-color:#d4d4d8, --item-background:#e4e4e7, --bs-body-color:#212529
 *   Dark  ("modern"): --bs-body-bg:#18181b, --bs-tertiary-bg:#1f1f23, --bs-secondary-bg:#27272a,
 *                     --bs-border-color:#495057, --item-background:#2a2a2e, --bs-body-color:#dee2e6
 * Also respects PiGallery2's "classic" theme and any custom user theme variables (--item-radius,
 * --popover-border, --popover-shadow, --separator-color, --transition-easing, --bs-primary).
 */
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

/* PiGallery2 default "modern" Light theme tokens (Bootstrap 5.3.8 + modern overrides) */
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

/* PiGallery2 default "modern" Dark theme tokens (Bootstrap 5.3.8 dark + Zinc palette #18181b/#1f1f23/#27272a) */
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

.form-control,
.form-select {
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

.form-control:focus,
.form-select:focus {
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

.suggestion-item:hover {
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

.accordion {
  border: 1px solid var(--pg-border);
  border-radius: var(--pg-radius);
  background: var(--pg-surface);
  overflow: hidden;
}

.accordion-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: transparent;
  border: none;
  color: var(--pg-fg);
  padding: 0.6rem 0.75rem;
  font-family: inherit;
  font-size: 0.875rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 0.15s var(--pg-ease);
}

.accordion-btn:hover {
  background: var(--pg-row-hover);
}

.accordion-count {
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--pg-muted);
  font-variant-numeric: tabular-nums;
}

.tree-wrap {
  border-top: 1px solid var(--pg-separator);
  padding: 0.6rem;
  background: var(--pg-bg);
}

.tree-tools {
  display: flex;
  gap: 0.4rem;
  margin-bottom: 0.55rem;
}

.tree-top-add {
  width: 2.15rem;
  height: 2.15rem;
  flex-shrink: 0;
  font-size: 1.05rem;
  font-weight: 600;
}

.tree-top-add.active {
  background: var(--pg-primary);
  border-color: var(--pg-primary);
  color: #ffffff;
}

.top-create-box {
  display: flex;
  flex-direction: column;
  gap: 0.45rem;
  padding: 0.55rem;
  margin-bottom: 0.55rem;
  border: 1px solid var(--pg-border);
  border-radius: var(--pg-radius);
  background: var(--pg-surface);
}

.top-create-row {
  display: flex;
  gap: 0.4rem;
}

.tree {
  max-height: 220px;
  overflow-y: auto;
}

.tree-node {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  margin: 0.1rem 0;
}

.chevron {
  width: 1.35rem;
  height: 1.35rem;
  background: transparent;
  border: none;
  color: var(--pg-muted);
  cursor: pointer;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--pg-radius-sm);
}

.chevron:disabled {
  cursor: default;
  opacity: 0.4;
}

.chevron:not(:disabled):hover {
  background: var(--pg-row-hover);
  color: var(--pg-fg);
}

.check-row {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 0.45rem;
  background: transparent;
  border: none;
  color: var(--pg-fg);
  padding: 0.25rem 0.4rem;
  border-radius: var(--pg-radius-sm);
  cursor: pointer;
  text-align: left;
  font-family: inherit;
  font-size: 0.8125rem;
}

.check-row:hover {
  background: var(--pg-row-hover);
}

.check-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.box {
  width: 1rem;
  height: 1rem;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--pg-border);
  border-radius: var(--pg-radius-sm);
  font-size: 0.7rem;
  font-weight: 700;
  color: #ffffff;
  background: var(--pg-bg);
}

.check-row.is-checked .box {
  background: var(--pg-primary);
  border-color: var(--pg-primary);
}

.check-row.is-indeterminate .box {
  color: var(--pg-primary);
  border-color: var(--pg-primary);
}

.node-add-btn {
  width: 1.35rem;
  height: 1.35rem;
  flex-shrink: 0;
  border: none;
  border-radius: var(--pg-radius-sm);
  background: transparent;
  color: var(--pg-muted);
  cursor: pointer;
  font-size: 0.9rem;
  line-height: 1;
  opacity: 0.55;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.tree-node:hover .node-add-btn,
.node-add-btn.active {
  opacity: 1;
  background: var(--pg-pill-bg);
  color: var(--pg-pill-fg);
}

.count {
  min-width: 1.5rem;
  text-align: right;
  font-size: 0.75rem;
  color: var(--pg-muted);
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.inline-child-row {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  margin: 0.25rem 0 0.35rem 0;
}

.branch-arrow {
  color: var(--pg-primary);
  font-size: 0.85rem;
  flex-shrink: 0;
}

.mini-ok {
  width: 1.75rem;
  height: 1.75rem;
  flex-shrink: 0;
  border: none;
  border-radius: var(--pg-radius-sm);
  background: var(--pg-primary);
  color: #ffffff;
  cursor: pointer;
  font-size: 0.8rem;
}

.mini-ok:hover {
  background: var(--pg-primary-hover);
}

.mini-cancel {
  width: 1.75rem;
  height: 1.75rem;
  flex-shrink: 0;
  font-size: 0.9rem;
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

.btn-sm {
  padding: 0.35rem 0.75rem;
  font-size: 0.8125rem;
}
`;
const TEMPLATE = `
<div class="xmp-editor" id="editor-root">
  <div class="layout">
    <div class="photo-card">
      <div class="photo-stage">
        <img id="photo-preview" alt="" />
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

      <div class="accordion">
        <button type="button" class="accordion-btn" id="accordion-toggle">
          <span id="accordion-label"></span>
          <span class="accordion-count" id="accordion-count"></span>
        </button>
        <div class="tree-wrap" id="tree-wrap" hidden>
          <div class="tree-tools">
            <input type="text" class="form-control" id="tree-search" autocomplete="off" />
            <button type="button" class="btn-tertiary tree-top-add" id="top-create-toggle">+</button>
          </div>
          <div class="top-create-box" id="top-create-box" hidden>
            <select class="form-select" id="top-parent-select"></select>
            <div class="top-create-row">
              <input type="text" class="form-control" id="top-tag-name" autocomplete="off" />
              <button type="button" class="btn-primary btn-sm" id="top-create-submit"></button>
            </div>
          </div>
          <div class="tree" id="tree-container"></div>
        </div>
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
    tags = [];
    newlyAdded = [];
    rating = 0;
    delimiter = '|';
    taxonomy = { allTags: [], lastFive: [], counts: {} };
    taxonomyScanning = false;
    taxonomyPollTimer = null;
    destroyed = false;
    lastFive = loadLocalLastFive();
    accordionOpen = false;
    expanded = new Set();
    query = '';
    treeSearch = '';
    addingUnderParent = null;
    inlineChildName = '';
    showTopCreate = false;
    selectedParentPath = '';
    topTagName = '';
    saving = false;
    normalizeTagList(list) {
        return Array.from(new Set((Array.isArray(list) ? list : [])
            .map((t) => normalizeClientTag(t, this.delimiter))
            .filter(Boolean)));
    }
    applyTaxonomyResponse(taxRes, isInitial) {
        const nextDelim = taxRes?.delimiter;
        if (typeof nextDelim === 'string' && nextDelim.length > 0 && isInitial) {
            this.delimiter = nextDelim;
        }
        const normalizedCounts = {};
        if (taxRes?.counts && typeof taxRes.counts === 'object') {
            for (const [rawTag, count] of Object.entries(taxRes.counts)) {
                const norm = normalizeClientTag(rawTag, this.delimiter);
                if (!norm)
                    continue;
                normalizedCounts[norm] = (normalizedCounts[norm] || 0) + Number(count || 0);
            }
        }
        const nextAllTags = this.normalizeTagList([
            ...(Array.isArray(taxRes?.allTags) ? taxRes.allTags : []),
            ...this.newlyAdded,
        ]);
        const nextLastFive = this.normalizeTagList(taxRes?.lastFive);
        this.taxonomy = {
            allTags: nextAllTags,
            lastFive: nextLastFive,
            counts: normalizedCounts,
        };
        this.taxonomyScanning = taxRes?.complete === false;
        const mergedLast5 = this.normalizeTagList(this.lastFive);
        for (const t of this.taxonomy.lastFive) {
            if (mergedLast5.length >= 5)
                break;
            if (!mergedLast5.includes(t))
                mergedLast5.push(t);
        }
        this.lastFive = mergedLast5.slice(0, 5);
        if (isInitial) {
            for (const tag of this.taxonomy.allTags) {
                const root = tag.split(this.delimiter)[0];
                if (root)
                    this.expanded.add(root);
            }
            for (const tag of this.tags) {
                this.expandAncestors(tag);
            }
        }
    }
    scheduleTaxonomyPoll() {
        if (this.destroyed || !this.taxonomyScanning || this.taxonomyPollTimer) {
            return;
        }
        this.taxonomyPollTimer = setTimeout(async () => {
            this.taxonomyPollTimer = null;
            if (this.destroyed)
                return;
            try {
                const taxRes = await this.ctx.api.getJson('/xmp/taxonomy');
                if (this.destroyed)
                    return;
                this.applyTaxonomyResponse(taxRes, false);
                this.renderSuggestions();
                this.renderLastFive();
                this.renderTreeSection();
                if (this.taxonomyScanning) {
                    this.scheduleTaxonomyPoll();
                }
            }
            catch {
                this.taxonomyScanning = false;
                if (!this.destroyed)
                    this.renderTreeSection();
            }
        }, 2000);
    }
    async onInit(context, ui) {
        this.ctx = context;
        this.ui = ui;
        this.destroyed = false;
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
            img.src = context.api.mediaUrl('/xmp/preview', this.media);
            img.alt = this.media.name;
            this.q('#photo-name').textContent = this.media.name;
            if (Array.isArray(this.media.metadata?.keywords)) {
                this.tags = this.normalizeTagList(this.media.metadata.keywords);
            }
            if (typeof this.media.metadata?.rating === 'number') {
                this.rating = Math.max(0, Math.min(5, Math.round(this.media.metadata.rating)));
            }
        }
        this.lastFive = this.normalizeTagList(this.lastFive).slice(0, 5);
        this.renderAll();
        const [photoRes, taxRes] = await Promise.all([
            this.media
                ? context.api
                    .getJson(context.api.mediaPath('/xmp/photo', this.media))
                    .catch(() => null)
                : Promise.resolve(null),
            context.api
                .getJson('/xmp/taxonomy')
                .catch(() => ({ allTags: [], lastFive: [], counts: {}, complete: true })),
        ]);
        if (this.destroyed)
            return;
        const nextDelim = photoRes?.delimiter || taxRes?.delimiter || this.delimiter;
        if (typeof nextDelim === 'string' && nextDelim.length > 0) {
            this.delimiter = nextDelim;
        }
        if (photoRes?.tags) {
            this.tags = this.normalizeTagList(photoRes.tags);
        }
        else {
            this.tags = this.normalizeTagList(this.tags);
        }
        if (typeof photoRes?.rating === 'number') {
            this.rating = Math.max(0, Math.min(5, Math.round(photoRes.rating)));
        }
        this.applyTaxonomyResponse(taxRes, true);
        this.renderAll();
        if (this.taxonomyScanning) {
            this.scheduleTaxonomyPoll();
        }
    }
    onDestroy() {
        this.destroyed = true;
        if (this.taxonomyPollTimer) {
            clearTimeout(this.taxonomyPollTimer);
            this.taxonomyPollTimer = null;
        }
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
        const tagInput = this.q('#tag-input');
        tagInput.addEventListener('input', () => {
            this.query = tagInput.value;
            this.renderSuggestions();
        });
        tagInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && this.query.trim()) {
                e.preventDefault();
                const suggestions = this.getSuggestions();
                const picked = suggestions[0] || this.query.trim();
                this.query = '';
                tagInput.value = '';
                this.addTag(picked);
            }
        });
        this.q('#accordion-toggle').addEventListener('click', () => {
            this.accordionOpen = !this.accordionOpen;
            this.renderTreeSection();
        });
        const treeSearch = this.q('#tree-search');
        treeSearch.addEventListener('input', () => {
            this.treeSearch = treeSearch.value;
            this.renderTreeNodesOnly();
        });
        this.q('#top-create-toggle').addEventListener('click', () => {
            this.addingUnderParent = null;
            this.showTopCreate = !this.showTopCreate;
            this.renderTreeSection();
            if (this.showTopCreate) {
                this.q('#top-tag-name').focus();
            }
        });
        const parentSelect = this.q('#top-parent-select');
        parentSelect.addEventListener('change', () => {
            this.selectedParentPath = parentSelect.value;
        });
        const topName = this.q('#top-tag-name');
        topName.addEventListener('input', () => {
            this.topTagName = topName.value;
        });
        topName.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                this.createInHierarchy(this.selectedParentPath, this.topTagName);
            }
        });
        this.q('#top-create-submit').addEventListener('click', () => {
            this.createInHierarchy(this.selectedParentPath, this.topTagName);
        });
        this.q('#save-btn').addEventListener('click', () => {
            void this.saveSidecar();
        });
    }
    expandAncestors(fullPath) {
        const parts = String(fullPath || '').split(this.delimiter);
        let prefix = '';
        for (const p of parts) {
            prefix = prefix ? `${prefix}${this.delimiter}${p}` : p;
            this.expanded.add(prefix);
        }
    }
    addTag(rawTag) {
        const tag = normalizeClientTag(rawTag, this.delimiter);
        if (!tag)
            return;
        if (!this.tags.includes(tag)) {
            this.tags = [...this.tags, tag];
            this.newlyAdded.push(tag);
        }
        if (!this.taxonomy.allTags.includes(tag)) {
            this.taxonomy.allTags = [...this.taxonomy.allTags, tag];
        }
        this.expandAncestors(tag);
        this.lastFive = [tag, ...this.lastFive.filter((t) => t !== tag)].slice(0, 5);
        saveLocalLastFive(this.lastFive);
        this.renderAll();
    }
    createInHierarchy(parentPath, rawName) {
        const cleanName = normalizeClientTag(rawName, this.delimiter);
        if (!cleanName)
            return;
        const fullPath = parentPath ? `${parentPath}${this.delimiter}${cleanName}` : cleanName;
        this.addingUnderParent = null;
        this.inlineChildName = '';
        this.showTopCreate = false;
        this.topTagName = '';
        this.q('#top-tag-name').value = '';
        this.addTag(fullPath);
    }
    toggleTag(tag) {
        if (this.tags.includes(tag)) {
            this.tags = this.tags.filter((t) => t !== tag);
            this.renderAll();
        }
        else {
            this.addTag(tag);
        }
    }
    setRating(stars) {
        const next = Math.max(0, Math.min(5, Math.round(stars)));
        this.rating = this.rating === next ? 0 : next;
        this.renderRating();
    }
    getSuggestions() {
        const q = this.query.trim().toLowerCase();
        if (!q)
            return [];
        return this.taxonomy.allTags
            .filter((tag) => !this.tags.includes(tag) && tag.toLowerCase().includes(q))
            .slice(0, 6);
    }
    async saveSidecar() {
        if (this.saving)
            return;
        const t = I18N[this.lang];
        this.saving = true;
        this.renderFooter();
        try {
            await this.ui.submit({
                tags: this.tags,
                newlyAdded: this.newlyAdded,
                rating: this.rating,
            });
            this.ctx.toast.success(t.savedToast);
        }
        catch (err) {
            this.ctx.toast.error(t.saveErrorToast(String(err)));
        }
        finally {
            this.saving = false;
            this.renderFooter();
        }
    }
    renderAll() {
        const t = I18N[this.lang];
        this.q('#lbl-rating').textContent = t.ratingLabel;
        this.q('#lbl-add-tag').textContent = t.addNewTag;
        this.q('#tag-input').placeholder = t.placeholder;
        this.q('#lbl-last5').textContent = t.lastFive;
        this.q('#tree-search').placeholder = t.treeSearchPlaceholder;
        this.q('#top-create-toggle').title = t.treeAddTitle;
        this.q('#top-tag-name').placeholder = t.treeRootPlaceholder;
        this.q('#top-create-submit').textContent = t.addButton;
        this.renderRating();
        this.renderAssignedPills();
        this.renderSuggestions();
        this.renderLastFive();
        this.renderTreeSection();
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
        for (const s of suggestions) {
            const btn = el('button', 'suggestion-item', formatTagPath(s, this.delimiter));
            btn.type = 'button';
            btn.addEventListener('click', () => {
                this.query = '';
                this.q('#tag-input').value = '';
                this.addTag(s);
            });
            box.appendChild(btn);
        }
        const createBtn = el('button', 'suggestion-item suggestion-create', t.createNew(trimmed));
        createBtn.type = 'button';
        createBtn.addEventListener('click', () => {
            this.query = '';
            this.q('#tag-input').value = '';
            this.addTag(trimmed);
        });
        box.appendChild(createBtn);
    }
    renderLastFive() {
        const container = this.q('#last5-list');
        container.replaceChildren();
        for (const tag of this.lastFive) {
            const active = this.tags.includes(tag);
            const btn = el('button', `last5-btn${active ? ' active' : ''}`, `${active ? '✓ ' : '+ '}${getLeaf(tag, this.delimiter)}`);
            btn.type = 'button';
            btn.title = formatTagPath(tag, this.delimiter);
            btn.addEventListener('click', () => this.toggleTag(tag));
            container.appendChild(btn);
        }
    }
    renderTreeSection() {
        const t = I18N[this.lang];
        this.q('#accordion-label').textContent = `${this.accordionOpen ? '▾' : '▸'} ${t.treeTitle}`;
        this.q('#accordion-count').textContent = this.taxonomyScanning
            ? t.tagsCountScanning(this.taxonomy.allTags.length)
            : t.tagsCount(this.taxonomy.allTags.length);
        const wrap = this.q('#tree-wrap');
        wrap.hidden = !this.accordionOpen;
        if (!this.accordionOpen)
            return;
        const topBtn = this.q('#top-create-toggle');
        topBtn.classList.toggle('active', this.showTopCreate);
        const createBox = this.q('#top-create-box');
        createBox.hidden = !this.showTopCreate;
        if (this.showTopCreate) {
            const fullTree = buildTree(this.taxonomy.allTags, this.tags, this.taxonomy.counts, this.delimiter);
            const parentSelect = this.q('#top-parent-select');
            parentSelect.replaceChildren();
            const rootOpt = el('option', undefined, t.treeTopLevelOption);
            rootOpt.value = '';
            parentSelect.appendChild(rootOpt);
            for (const opt of flattenOptions(fullTree)) {
                const o = el('option', undefined, opt.label);
                o.value = opt.fullPath;
                if (this.selectedParentPath === opt.fullPath)
                    o.selected = true;
                parentSelect.appendChild(o);
            }
        }
        this.renderTreeNodesOnly();
    }
    renderTreeNodesOnly() {
        const container = this.q('#tree-container');
        container.replaceChildren();
        const fullTree = buildTree(this.taxonomy.allTags, this.tags, this.taxonomy.counts, this.delimiter);
        const visibleTree = filterTree(fullTree, this.treeSearch);
        this.appendTreeNodes(container, visibleTree);
    }
    appendTreeNodes(parentEl, nodes) {
        const t = I18N[this.lang];
        for (const node of nodes) {
            const hasChildren = node.children.length > 0;
            const isAddingHere = this.addingUnderParent === node.fullPath;
            const isOpen = this.treeSearch.trim().length > 0 ||
                this.expanded.has(node.fullPath) ||
                isAddingHere;
            const row = el('div', 'tree-node');
            row.style.paddingLeft = `${node.depth * 16}px`;
            const chev = el('button', 'chevron', hasChildren || isAddingHere ? (isOpen ? '▾' : '▸') : '·');
            chev.type = 'button';
            chev.disabled = !(hasChildren || isAddingHere);
            chev.addEventListener('click', () => {
                if (this.expanded.has(node.fullPath))
                    this.expanded.delete(node.fullPath);
                else
                    this.expanded.add(node.fullPath);
                this.renderTreeNodesOnly();
            });
            row.appendChild(chev);
            const stateClass = node.checked
                ? ' is-checked'
                : node.hasSelectedDescendant
                    ? ' is-indeterminate'
                    : '';
            const checkRow = el('button', `check-row${stateClass}`);
            checkRow.type = 'button';
            checkRow.title = formatTagPath(node.fullPath, this.delimiter);
            checkRow.appendChild(el('span', 'box', node.checked ? '✓' : node.hasSelectedDescendant ? '−' : ''));
            checkRow.appendChild(el('span', 'check-label', node.name));
            checkRow.addEventListener('click', () => this.toggleTag(node.fullPath));
            row.appendChild(checkRow);
            const addChildBtn = el('button', `node-add-btn${isAddingHere ? ' active' : ''}`, '+');
            addChildBtn.type = 'button';
            addChildBtn.title = t.treeAddSubtagTitle(node.name);
            addChildBtn.setAttribute('aria-label', t.treeAddSubtagTitle(node.name));
            addChildBtn.addEventListener('click', () => {
                this.showTopCreate = false;
                this.addingUnderParent = node.fullPath;
                this.inlineChildName = '';
                this.expandAncestors(node.fullPath);
                this.renderTreeSection();
                this.ui.root.querySelector('#inline-child-input')?.focus();
            });
            row.appendChild(addChildBtn);
            row.appendChild(el('span', 'count', String(node.count)));
            parentEl.appendChild(row);
            if (isAddingHere) {
                const inlineRow = el('div', 'inline-child-row');
                inlineRow.style.paddingLeft = `${(node.depth + 1) * 16 + 8}px`;
                inlineRow.appendChild(el('span', 'branch-arrow', '↳'));
                const inlineInput = el('input', 'form-control');
                inlineInput.type = 'text';
                inlineInput.id = 'inline-child-input';
                inlineInput.placeholder = t.treeSubtagPlaceholder(node.name);
                inlineInput.value = this.inlineChildName;
                inlineInput.addEventListener('input', () => {
                    this.inlineChildName = inlineInput.value;
                });
                inlineInput.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        this.createInHierarchy(node.fullPath, this.inlineChildName);
                    }
                    else if (e.key === 'Escape') {
                        e.stopPropagation();
                        this.addingUnderParent = null;
                        this.inlineChildName = '';
                        this.renderTreeNodesOnly();
                    }
                });
                inlineRow.appendChild(inlineInput);
                const okBtn = el('button', 'mini-ok', '✓');
                okBtn.type = 'button';
                okBtn.title = t.addButton;
                okBtn.addEventListener('click', () => {
                    this.createInHierarchy(node.fullPath, this.inlineChildName);
                });
                inlineRow.appendChild(okBtn);
                const cancelBtn = el('button', 'btn-tertiary mini-cancel', '×');
                cancelBtn.type = 'button';
                cancelBtn.title = t.cancel;
                cancelBtn.addEventListener('click', () => {
                    this.addingUnderParent = null;
                    this.inlineChildName = '';
                    this.renderTreeNodesOnly();
                });
                inlineRow.appendChild(cancelBtn);
                parentEl.appendChild(inlineRow);
            }
            if (hasChildren && isOpen) {
                this.appendTreeNodes(parentEl, node.children);
            }
        }
    }
    renderFooter() {
        const t = I18N[this.lang];
        const saveBtn = this.q('#save-btn');
        saveBtn.disabled = this.saving;
        saveBtn.textContent = this.saving ? t.saving : t.save;
    }
}

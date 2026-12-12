export const DEFAULT_AUTO_HIDE = Object.freeze({ header: false, progress: false });
const PROGRESS_BAR_FORMATS = new Set(['cbz', 'cbr', 'md']);

/** Return true if `format` uses a bottom progress bar with an auto-hide toggle. */
export function formatSupportsProgressBar(format) {
  return PROGRESS_BAR_FORMATS.has(normalizeFormatKey(format));
}

/** Normalize a reader document format key (e.g. '.EPUB' -> 'epub'). */
export function normalizeFormatKey(format) {
  const s = String(format || '').trim().toLowerCase().replace(/^\./, '');
  if (!s) return '';
  if (s === 'markdown') return 'md';
  return s;
}

/** Resolve { header, progress } auto-hide booleans for a given format key. */
export function getAutoHideForFormat(map, format) {
  const key = normalizeFormatKey(format);
  const entry = key && map && typeof map === 'object' ? map[key] : null;
  return {
    header: Boolean(entry?.header),
    progress: Boolean(entry?.progress),
  };
}

/** Return a new auto-hide map with one property updated for `format`. */
export function setAutoHideForFormat(map, format, part, enabled) {
  const key = normalizeFormatKey(format);
  if (!key || (part !== 'header' && part !== 'progress')) {
    return map && typeof map === 'object' ? { ...map } : {};
  }
  const base = map && typeof map === 'object' ? { ...map } : {};
  const prev = getAutoHideForFormat(base, key);
  const next = { ...prev, [part]: Boolean(enabled) };
  if (!next.header && !next.progress) delete base[key];
  else base[key] = next;
  return base;
}

/** Build per-format 3-dot menu toggle items (only includes progress bar where supported). */
export function autoHideMenuItems(format, { getState, onToggle, includeProgress } = {}) {
  const key = normalizeFormatKey(format);
  if (!key) return [];
  const state = typeof getState === 'function' ? getState(key) : DEFAULT_AUTO_HIDE;
  const withProgress = includeProgress != null ? Boolean(includeProgress) : formatSupportsProgressBar(key);
  const items = [
    {
      icon: 'eye',
      label: 'Auto-hide header',
      on: Boolean(state?.header),
      stay: true,
      run: (on) => onToggle?.('header', Boolean(on), key),
    },
  ];
  if (withProgress) {
    items.push({
      icon: 'eye',
      label: 'Auto-hide progress bar',
      on: Boolean(state?.progress),
      stay: true,
      run: (on) => onToggle?.('progress', Boolean(on), key),
    });
  }
  return items;
}

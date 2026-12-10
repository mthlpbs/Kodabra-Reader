// Pure helper to format document source URLs/paths for display in the reader header.

/**
 * Format a stored source URL (file:// or http(s)://) into a human-readable path or URL.
 * Returns empty string for missing or extension-internal URLs.
 */
export function formatSourcePath(source) {
  if (typeof source !== 'string') return '';
  const trimmed = source.trim();
  if (!trimmed || /^chrome-extension:\/\//i.test(trimmed)) return '';

  if (/^file:\/\//i.test(trimmed)) {
    let raw = trimmed.slice(7).split(/[?#]/)[0];
    try {
      raw = decodeURIComponent(raw);
    } catch { /* keep raw if malformed percent sequence */ }

    // Windows drive path: file:///C:/foo -> /C:/foo -> C:\foo
    if (/^\/[a-zA-Z]:\//.test(raw)) {
      return raw.slice(1).replace(/\//g, '\\');
    }
    // Windows bare drive without leading slash: file://C:/foo -> C:\foo
    if (/^[a-zA-Z]:\//.test(raw)) {
      return raw.replace(/\//g, '\\');
    }
    // UNC share path: file://server/share/file -> \\server\share\file
    if (raw && !raw.startsWith('/')) {
      return '\\\\' + raw.replace(/\//g, '\\');
    }
    // POSIX path: file:///Users/... -> /Users/...
    return raw;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    let decoded = trimmed.replace(/#$/, '');
    try {
      decoded = decodeURI(decoded);
    } catch { /* keep raw if malformed */ }
    return decoded;
  }

  return trimmed;
}

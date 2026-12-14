// Search engines for "Search the web". {q} is replaced with the selected text.

export const DEFAULT_ENGINES = [
  { id: 'google', name: 'Google', url: 'https://www.google.com/search?q={q}&igu=1' },
];

function usable(e) {
  return e && typeof e.id === 'string' && typeof e.name === 'string' && typeof e.url === 'string' && e.url.includes('{q}') && /^https:\/\//i.test(e.url);
}

export function enginesFrom(settings) {
  const list = Array.isArray(settings?.searchEngines) ? settings.searchEngines.filter(usable) : [];
  return list.length ? list : DEFAULT_ENGINES.map((e) => ({ ...e }));
}

export function activeEngine(settings) {
  const list = enginesFrom(settings);
  return list.find((e) => e.id === settings?.searchEngineId) || list[0];
}

/** Build a search address. Pass embed:false for a normal browser tab. */
export function searchUrl(engine, query, { embed = true } = {}) {
  const q = encodeURIComponent(String(query || '').trim().slice(0, 500));
  let raw = String(engine?.url || DEFAULT_ENGINES[0].url);
  if (!raw.includes('{q}')) raw += (raw.includes('?') ? '&' : '?') + 'q={q}';
  const url = raw.replaceAll('{q}', q);
  if (embed) return url;
  try {
    const u = new URL(url);
    u.searchParams.delete('igu');
    return u.toString();
  } catch {
    return url;
  }
}

/** Accept a name and address from settings. Returns null when the address is not https. */
export function cleanEngine(name, url) {
  const label = String(name || '').trim().slice(0, 40);
  let raw = String(url || '').trim();
  if (!label || !raw) return null;
  if (!/^https:\/\//i.test(raw)) return null;
  if (!raw.includes('{q}')) raw += (raw.includes('?') ? '&' : '?') + 'q={q}';
  try { new URL(raw.replace('{q}', 'test')); } catch { return null; }
  return { id: 'e' + Math.random().toString(36).slice(2, 8), name: label, url: raw };
}

// Settings live in chrome.storage.local and are mirrored to chrome.storage.sync.
// If an update leaves one store empty, the copy with the newer savedAt is restored.

import { DEFAULT_ENGINES } from './search.js';

export const DEFAULTS = {
  targetLang: 'en',
  showReaderClock: false,
  readingBreaks: false,
  breakMinutes: 20,
  restSeconds: 20,
  breathingGuide: false,
  comicConversationalSinhala: true,
  ttsRate: 1,
  ttsPitch: 1,
  ttsVoice: '',
  lastSystemVoice: '',
  lastElevenVoice: '',
  elevenStability: 0.5,
  elevenSimilarity: 0.75,
  elevenModel: '',
  autoOpenPdf: true,
  autoOpenOnline: true,
  theme: 'light',
  pageTheme: 'adaptive',
  syncThemeWithPage: false,
  searchEngineId: 'google',
  searchEngines: DEFAULT_ENGINES.map((e) => ({ ...e })),
  openLinksInSheet: false,
  showSelectionToolbar: false,
  chromeAutoHide: {},
};

const colors = ['light', 'sepia', 'parchment', 'dark', 'black'];

export function effectiveReaderTheme({ theme, pageTheme, syncThemeWithPage }, dark = globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches) {
  if (pageTheme === 'adaptive') return dark ? 'dark' : 'light';
  if (!syncThemeWithPage) return theme;
  if (colors.includes(pageTheme)) return pageTheme;
  return dark ? 'dark' : 'light';
}

// Store both linked colors in a single write, using the control just changed.
export function linkedSettings(current, patch = {}) {
  const next = { ...current, ...patch };
  // A manual theme ends system tracking, keeping the white paper when unlinked.
  if (!next.syncThemeWithPage && colors.includes(patch.theme) && patch.pageTheme === undefined && next.pageTheme === 'adaptive') {
    next.pageTheme = 'light';
  }
  if (!next.syncThemeWithPage) return next;
  if (colors.includes(patch.theme) && patch.pageTheme === undefined) next.pageTheme = patch.theme;
  else if (patch.pageTheme === 'adaptive') next.theme = 'light';
  else if (colors.includes(patch.pageTheme)) next.theme = patch.pageTheme;
  else if (!next.savedAt && ['parchment', 'sepia'].includes(next.theme) && ['light', 'adaptive'].includes(next.pageTheme)) {
    // Older Settings stored a warm theme without updating the linked page.
    next.pageTheme = next.theme;
  } else if (colors.includes(next.pageTheme)) next.theme = next.pageTheme;
  return next;
}

const MIRROR = new Set(['bookSettings']);

function strip(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const { savedAt, ...rest } = value;
  return rest;
}

function stamp(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return { ...value, savedAt: Date.now() };
}

// A new browser starts with System pages even when a different browser synced
// a permanent Black palette. Keep the other preferences and update recovery.
export async function initializeBrowserColors() {
  // The service worker may already have copied synced settings before onInstalled.
  const { browserColors } = await chrome.storage.local.get('browserColors');
  if (browserColors) return;
  await chrome.storage.local.set({ browserColors: {
    theme: DEFAULTS.theme, pageTheme: DEFAULTS.pageTheme, syncThemeWithPage: DEFAULTS.syncThemeWithPage,
  } });
}

async function readBoth(key) {
  const localP = chrome.storage.local.get(key === 'settings' ? [key, 'browserColors'] : key);
  const syncP = chrome.storage.sync.get(key).catch(() => ({}));
  const [localWrap, syncWrap] = await Promise.all([localP, syncP]);
  return { local: localWrap[key], sync: syncWrap[key], browserColors: localWrap.browserColors };
}

/** Keep the newer copy, and write it back to whichever store is behind. */
async function reconcile(key, local, sync, browserColors) {
  const localAt = local?.savedAt || 0;
  const syncAt = sync?.savedAt || 0;
  let best = local || sync || null;
  if (syncAt > localAt) best = sync;
  else if (localAt > syncAt) best = local;
  else best = local || sync || null;
  if (best && !best.savedAt) best = stamp(best);
  if (!best) return null;
  const adjusted = browserColors && Object.keys(browserColors).some(k => best[k] !== browserColors[k])
    ? { ...best, ...browserColors } : best;
  if (adjusted !== local) await chrome.storage.local.set({ [key]: adjusted });
  if ((best.savedAt || 0) > syncAt) chrome.storage.sync.set({ [key]: best }).catch(() => {});
  return adjusted;
}

export async function getSettings() {
  const { local, sync, browserColors } = await readBoth('settings');
  const best = await reconcile('settings', local, sync, browserColors);
  // The legacy switch also controlled web PDFs. Respect an existing opt-out.
  return strip(linkedSettings({ ...DEFAULTS, autoOpenOnline: best?.autoOpenPdf !== false, ...best, ...browserColors }));
}

export async function setSettings(patch) {
  const cur = await getSettings();
  const next = stamp(linkedSettings(cur, patch));
  const { theme, pageTheme, syncThemeWithPage } = next;
  await chrome.storage.local.set({ settings: next, browserColors: { theme, pageTheme, syncThemeWithPage } });
  try {
    globalThis.localStorage?.setItem('kodabra:theme', effectiveReaderTheme(next));
    globalThis.localStorage?.setItem('kodabra:pageTheme', pageTheme);
  } catch { /* Embedded pages may have partitioned storage. */ }
  chrome.storage.sync.set({ settings: next }).catch(() => {});
  return strip(next);
}

export async function kvGet(key, def = null) {
  if (!MIRROR.has(key)) {
    const wrap = await chrome.storage.local.get(key);
    return wrap[key] ?? def;
  }
  const { local, sync } = await readBoth(key);
  const best = await reconcile(key, local, sync);
  return best ? strip(best) : def;
}

export async function kvSet(key, val) {
  const stored = MIRROR.has(key) ? stamp(val) : val;
  await chrome.storage.local.set({ [key]: stored });
  if (MIRROR.has(key)) chrome.storage.sync.set({ [key]: stored }).catch(() => {});
}

// Settings live in chrome.storage.local and are mirrored to chrome.storage.sync.
// If an update leaves one store empty, the copy with the newer savedAt is restored.

import { DEFAULT_ENGINES } from './search.js';

export const DEFAULTS = {
  targetLang: 'en',
  ttsRate: 1,
  ttsPitch: 1,
  ttsVoice: '',
  elevenStability: 0.5,
  elevenSimilarity: 0.75,
  elevenModel: '',
  autoOpenPdf: true,
  showSelectionBubble: true,
  theme: 'light',
  pageTheme: 'adaptive',
  syncThemeWithPage: false,
  searchEngineId: 'google',
  searchEngines: DEFAULT_ENGINES.map((e) => ({ ...e })),
  openLinksInSheet: false,
};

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

async function readBoth(key) {
  const localP = chrome.storage.local.get(key);
  const syncP = chrome.storage.sync.get(key).catch(() => ({}));
  const [localWrap, syncWrap] = await Promise.all([localP, syncP]);
  return { local: localWrap[key], sync: syncWrap[key] };
}

/** Keep the newer copy, and write it back to whichever store is behind. */
async function reconcile(key, local, sync) {
  const localAt = local?.savedAt || 0;
  const syncAt = sync?.savedAt || 0;
  let best = local || sync || null;
  if (syncAt > localAt) best = sync;
  else if (localAt > syncAt) best = local;
  else best = local || sync || null;
  if (best && !best.savedAt) best = stamp(best);
  if (!best) return null;
  if (best !== local) chrome.storage.local.set({ [key]: best });
  if ((best.savedAt || 0) > syncAt) chrome.storage.sync.set({ [key]: best }).catch(() => {});
  return best;
}

export async function getSettings() {
  const { local, sync } = await readBoth('settings');
  const best = await reconcile('settings', local, sync);
  return { ...DEFAULTS, ...strip(best) };
}

export async function setSettings(patch) {
  const cur = await getSettings();
  const next = stamp({ ...cur, ...patch });
  await chrome.storage.local.set({ settings: next });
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

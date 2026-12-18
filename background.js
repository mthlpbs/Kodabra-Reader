import { askChatGPT } from './shared/selection-popup.js';
import { openInkwellDb } from './shared/folders.js';
import { watchFileAccess } from './shared/file-access-return.js';
import { onlineRules, onlineRuleIds } from './shared/online-files.js';
// kodabra Reader — background service worker
// Context menus, Google web translate, dictionary lookups, text-to-speech, PDF auto-open.

import { effectiveReaderTheme, getSettings, setSettings, initializeBrowserColors } from './shared/settings.js';
import { activeEngine, searchUrl } from './shared/search.js';
import { canKeepLocalAddress } from './shared/original-file-address.js';
import { warmShield, cosmeticCss, genericCss, filterUrls } from './lib/shield/engine.js';
import { getElevenKey, synthesize, getSubscription, listSpeechModels, isFreePlan, limitReason, creditCost, resetDue } from './shared/eleven.js';

watchFileAccess(chrome);

function createMenus() {
  chrome.contextMenus.removeAll();
}

// Run the storage migration even when the reader has not been opened yet.
function upgradeLibrary() {
  openInkwellDb().then(db => db.close()).catch(error => console.warn('Library upgrade failed', error));
}
const POPUP_TYPES = ['sub_frame', 'xmlhttprequest', 'script', 'image', 'stylesheet', 'font', 'media', 'object', 'ping', 'other', 'websocket'];
const GOOGLE_URLS = [
  'https://www.google.com/',
  'https://accounts.google.com/',
  'https://myaccount.google.com/',
  'https://lens.google.com/',
  'https://ogs.google.com/',
  'https://consent.google.com/',
];
const popupCookieTabs = new Set();
const popupCookieIds = new Map();
let nextPopupCookieId = 200;
// Drop rules from older builds. Those rules removed the Cookie header, so the
// popup stayed signed out even after the real cookies were copied.
const staleCookieRules = Array.from({ length: 480 }, (_, index) => 200 + index);
const cookieRulesReady = chrome.declarativeNetRequest?.updateSessionRules({ removeRuleIds: staleCookieRules }).catch(() => {}) || Promise.resolve();

function cookiePair(cookie) {
  if (!cookie?.name || /[\s;,\r\n]/.test(cookie.name) || /[\r\n]/.test(cookie.value || '')) return '';
  return cookie.name + '=' + cookie.value;
}
function authFirst(name) {
  return /^(SID|HSID|SSID|APISID|SAPISID|SIDCC|LOGIN_INFO|ACCOUNT_CHOOSER|OSID|LSID)$/i.test(name)
    || name.startsWith('__Secure-') || name.startsWith('__Host-') ? 0 : 1;
}
function buildCookieHeader(list) {
  const pairs = list.map(cookiePair).filter(Boolean)
    .sort((a, b) => authFirst(a.slice(0, a.indexOf('='))) - authFirst(b.slice(0, b.indexOf('='))));
  const kept = [];
  let size = 0;
  for (const pair of pairs) {
    if (size + pair.length + 2 > 7000) continue;
    kept.push(pair);
    size += pair.length + 2;
  }
  return kept.join('; ');
}
function topLevelSite(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'chrome-extension:') return parsed.origin;
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    const labels = parsed.hostname.split('.').filter(Boolean);
    const host = labels.length <= 2 ? parsed.hostname : labels.slice(-2).join('.');
    return parsed.protocol + '//' + host;
  } catch {
    return '';
  }
}
async function writeCookieRule(id, header, host) {
  const condition = { tabIds: [...popupCookieTabs], requestDomains: [host], resourceTypes: POPUP_TYPES };
  const write = (requestHeaders) => chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [id],
    addRules: [{ id, priority: 100, action: { type: 'modifyHeaders', requestHeaders }, condition }],
  });
  try {
    await write([{ header: 'cookie', operation: 'set', value: header }]);
  } catch {
    await write([{ header: 'cookie', operation: 'append', value: header }]);
  }
}
async function mirrorCookie(cookie, pageUrl, site) {
  if (!site || !cookiePair(cookie)) return;
  const details = {
    url: new URL(cookie.path || '/', pageUrl).href,
    name: cookie.name,
    value: cookie.value,
    path: cookie.path || '/',
    secure: true,
    httpOnly: !!cookie.httpOnly,
    sameSite: 'no_restriction',
  };
  if (!cookie.hostOnly && cookie.domain) {
    details.domain = cookie.domain.startsWith('.') ? cookie.domain : '.' + cookie.domain;
  }
  if (!cookie.session && cookie.expirationDate) details.expirationDate = cookie.expirationDate;
  const keys = [
    { topLevelSite: site, hasCrossSiteAncestor: true },
    { topLevelSite: site },
  ];
  for (const partitionKey of keys) {
    try { await chrome.cookies.set({ ...details, partitionKey }); } catch { /* this partition shape is not accepted here */ }
  }
}
async function shareHost(pageUrl, site) {
  let host = '';
  try { host = new URL(pageUrl).hostname.toLowerCase(); } catch { return; }
  if (!host || !chrome.cookies?.getAll) return;
  const list = await chrome.cookies.getAll({ url: pageUrl });
  const header = buildCookieHeader(list);
  if (header) {
    let id = popupCookieIds.get(host);
    if (!id) {
      id = nextPopupCookieId++;
      popupCookieIds.set(host, id);
    }
    await writeCookieRule(id, header, host);
  }
  if (site) await Promise.all(list.map((cookie) => mirrorCookie(cookie, pageUrl, site)));
}
async function allowPopupCookies(tabId, pageUrl, topUrl) {
  if (!tabId || !pageUrl) return;
  await cookieRulesReady;
  popupCookieTabs.add(tabId);
  const site = topLevelSite(topUrl || '');
  const urls = new Set([pageUrl]);
  try {
    const host = new URL(pageUrl).hostname.toLowerCase();
    if (host === 'google.com' || host.endsWith('.google.com')) {
      for (const extra of GOOGLE_URLS) urls.add(extra);
    }
  } catch { /* the address itself is still shared below */ }
  await Promise.all([...urls].map((url) => shareHost(url, site).catch(() => {})));
}

// Restrict the website sheet rule to this tab and the chosen destination.
const sheetRuleId = (tabId, chat = false) => 1000 + (tabId % 1000000000) * 2 + Number(chat);
async function allowSearchFrame(tabId, url, chat) {
  const id = sheetRuleId(tabId, chat);
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [id],
    addRules: [{
      id, priority: 1,
      action: { type: 'modifyHeaders', responseHeaders: [
        { header: 'x-frame-options', operation: 'remove' },
        { header: 'content-security-policy', operation: 'remove' },
      ] },
      condition: { tabIds: [tabId], requestDomains: [new URL(url).hostname], resourceTypes: ['sub_frame'] },
    }],
  });
}

chrome.runtime.onStartup.addListener(upgradeLibrary);
chrome.runtime.onInstalled.addListener(async (details) => {
  upgradeLibrary();
  createMenus();
  if (details.reason === 'install') {
    await initializeBrowserColors();
    void chrome.tabs.create({ url: chrome.runtime.getURL('welcome/index.html') });
  }
  await updateOnlineRules();
  await dropNaturalVoices();
  // Pull the mirrored copy back into local storage if an update dropped it. Never write defaults here.
  if (details.reason === 'update') await getSettings();
});
chrome.runtime.onStartup.addListener(() => { createMenus(); updateOnlineRules(); dropNaturalVoices(); });

const viewerUrl = (file) => chrome.runtime.getURL('viewer/viewer.html') + (file ? '?file=' + encodeURIComponent(file) : '');

createMenus();

chrome.commands.onCommand.addListener((cmd) => {
  if (cmd === 'open-reader') chrome.tabs.create({ url: viewerUrl() });
});

/* ---------------- PDF auto-open ---------------- */
// PDFs stay at their own address. Chrome's Chat button is hidden on chrome-extension
// pages, and a redirect used to replace the PDF URL with the viewer. The reader is
// drawn over the PDF instead (content/pdf-host.js). Other formats still open in a tab.
const localReaderFileUrl = (url) => /^file:\/\/.+\.(?:epub|mobi|prc|azw|fb2|fb2\.zip|fbz|cbz|cbr|cb7|md|markdown|mdown|mkd|mkdn)(\?|#|$)/i.test(url || '');
const normPdf = (url) => {
  try {
    const u = new URL(url);
    u.hash = '';
    return decodeURI(u.href);
  } catch {
    return String(url || '').split('#')[0];
  }
};

const readerThemes = new Set(['light', 'sepia', 'parchment', 'dark', 'black']);
const readerTheme = (value) => readerThemes.has(value) ? value : 'light';
let pendingThemeSync = Promise.resolve();

function syncCompanionTheme(theme) {
  if (!/^win/i.test(navigator.platform || '')) return;
  pendingThemeSync = pendingThemeSync.catch(() => {}).then(async () => {
    const saved = await chrome.storage.session.get('companionReaderTheme');
    if (saved.companionReaderTheme === theme) return;
    const reply = await chrome.runtime.sendNativeMessage('com.kodabra.reader.companion', {
      cmd: 'set_reader_theme', theme,
    });
    if (reply?.themeSaved) await chrome.storage.session.set({ companionReaderTheme: theme });
  }).catch(() => {});
}

let autoOpenLocal = true;
getSettings().then((s) => {
  autoOpenLocal = s?.autoOpenPdf !== false;
  syncCompanionTheme(readerTheme(effectiveReaderTheme(s)));
}).catch(() => {});
chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings?.newValue) return;
  const { oldValue, newValue } = changes.settings;
  autoOpenLocal = newValue.autoOpenPdf !== false;
  if (oldValue?.autoOpenOnline !== newValue.autoOpenOnline || newValue.autoOpenOnline == null) {
    void updateOnlineRules();
  }
  const theme = readerTheme(effectiveReaderTheme(newValue));
  if (!oldValue || readerTheme(effectiveReaderTheme(oldValue)) !== theme) syncCompanionTheme(theme);
});

const recentLocalOpens = new Map();
function pruneRecentLocalOpens(now = Date.now()) {
  for (const [k, ts] of recentLocalOpens) {
    if (now - ts > 3000) recentLocalOpens.delete(k);
  }
}
function markLocalOpen(url) {
  const key = normPdf(url);
  const now = Date.now();
  pruneRecentLocalOpens(now);
  if (recentLocalOpens.has(key)) return false;
  recentLocalOpens.set(key, now);
  return true;
}
function hasRecentLocalOpen(url) {
  pruneRecentLocalOpens();
  return recentLocalOpens.has(normPdf(url));
}

let pendingRules = Promise.resolve();
function updateOnlineRules() {
  // Serialize rapid setting changes so the final selection always wins.
  pendingRules = pendingRules.then(async () => {
    const settings = await getSettings();
    const version = Number(navigator.userAgent.match(/Chrom(?:e|ium)\/(\d+)/)?.[1]);
    const rules = settings.autoOpenOnline === false ? [] : onlineRules(viewerUrl(), version >= 128);
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: onlineRuleIds, addRules: rules });
  }).catch(error => console.warn('Online file routing failed', error));
  return pendingRules;
}

const forceReaderKey = (tabId) => 'kodabraForceUrl:' + tabId;
async function openOriginalFileAddress(tabId, url, id) {
  if (!canKeepLocalAddress(url)) return false;
  if (!(await chrome.extension.isAllowedFileSchemeAccess())) return false;
  const key = forceReaderKey(tabId);
  await chrome.storage.session.set({ [key]: { url, id } });
  try {
    await chrome.tabs.update(tabId, { url });
    return true;
  } catch (error) {
    await chrome.storage.session.remove(key);
    throw error;
  }
}
chrome.tabs.onRemoved.addListener((tabId) => {
  void chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [sheetRuleId(tabId), sheetRuleId(tabId, true)] }).catch(() => {});
  void chrome.storage.session.remove(forceReaderKey(tabId)).catch(() => {});
});

// Windows shell trampoline: always open Kodabra Reader on file:///.../KodabraReader/open.html
// or the local loopback handoff URLs (http://127.0.0.1:<port>/kodabra-open/<token>/...).
const recentTrampolines = new Map();
function markTrampoline(tabId, url) {
  const key = tabId + '|' + url;
  const now = Date.now();
  for (const [k, ts] of recentTrampolines) {
    if (now - ts > 3000) recentTrampolines.delete(k);
  }
  if (recentTrampolines.has(key)) return false;
  recentTrampolines.set(key, now);
  return true;
}

async function handleTrampolineTab(tabId, url) {
  if (tabId == null || !url) return false;
  const s = String(url);
  const localHandoff = s.match(/^http:\/\/127\.0\.0\.1:\d+\/kodabra-open\/[0-9a-f]+\/(home|\d+)(?:\?([^#]+))?(?:#.*)?$/i);
  if (localHandoff) {
    if (localHandoff[1].toLowerCase() === 'home') {
      if (!markTrampoline(tabId, s)) return true;
      await chrome.tabs.update(tabId, { url: viewerUrl('') });
      return true;
    }
    if (localHandoff[2]) {
      try {
        const sp = new URLSearchParams(localHandoff[2]);
        const src = sp.get('src');
        const file = sp.get('file');
        const preserveAddress = canKeepLocalAddress(src);
        if ((preserveAddress || file) && !markTrampoline(tabId, s)) return true;
        if (preserveAddress && await openOriginalFileAddress(tabId, src)) return true;
        if (file) {
          const next = chrome.runtime.getURL('viewer/viewer.html') +
            '?file=' + encodeURIComponent(file) +
            (src ? '&src=' + encodeURIComponent(src) : '');
          await chrome.tabs.update(tabId, { url: next });
          return true;
        }
      } catch { /* fall through to HTML redirect */ }
    }
    return false;
  }
  const m = s.match(/^file:\/\/\/.*\/KodabraReader\/open\.html(?:\?file=([^#]+))?(?:#.*)?$/i);
  if (!m) return false;
  if (!markTrampoline(tabId, s)) return true;
  let target = viewerUrl('');
  if (m[1]) {
    try { target = viewerUrl(decodeURIComponent(m[1])); }
    catch { target = viewerUrl(m[1]); }
  }
  await chrome.tabs.update(tabId, { url: target });
  return true;
}

chrome.tabs.onCreated.addListener((tab) => {
  handleTrampolineTab(tab?.id, tab?.pendingUrl || tab?.url).catch(() => {});
});

// Intercept pasted/navigated file:// eBooks & Markdown before Chromium turns them into downloads
chrome.webNavigation?.onBeforeNavigate?.addListener((details) => {
  if (details.frameId !== 0 || !autoOpenLocal || !localReaderFileUrl(details.url)) return;
  if (!markLocalOpen(details.url)) return;
  chrome.tabs.update(details.tabId, { url: viewerUrl(details.url) }).catch(() => {});
}, { url: [{ schemes: ['file'] }] });

// Safety net: if Chromium already started downloading a pasted file:// eBook/Markdown, cancel & open it
chrome.downloads?.onCreated?.addListener((item) => {
  const rawUrl = item?.finalUrl || item?.url || '';
  if (!autoOpenLocal || !/^file:/i.test(rawUrl) || !localReaderFileUrl(rawUrl)) return;
  Promise.resolve(chrome.downloads.cancel(item.id)).catch(() => {}).finally(() => {
    Promise.resolve(chrome.downloads.erase({ id: item.id })).catch(() => {});
  });
  if (markLocalOpen(rawUrl)) {
    chrome.tabs.create({ url: viewerUrl(rawUrl) }).catch(() => {});
  }
});

// Local binary & Markdown formats other than PDF/TXT (requires "Allow access to file URLs")
chrome.tabs.onUpdated.addListener(async (tabId, change) => {
  if (!change.url) return;
  if (await handleTrampolineTab(tabId, change.url).catch(() => false)) return;
  if (!localReaderFileUrl(change.url)) return;
  const s = await getSettings();
  autoOpenLocal = s?.autoOpenPdf !== false;
  if (!autoOpenLocal) return;
  if (!markLocalOpen(change.url)) return;
  chrome.tabs.update(tabId, { url: viewerUrl(change.url) }).catch(() => {});
});

/* ---------------- Text to speech ---------------- */
let speakToken = 0;
async function dropNaturalVoices() {
  try { await caches.delete('kokoro-voices'); } catch { /* already gone */ }
  try {
    const cache = await caches.open('transformers-cache');
    for (const req of await cache.keys()) if (/kokoro/i.test(req.url)) await cache.delete(req);
  } catch { /* already gone */ }
  const s = await getSettings();
  if ((s.ttsVoice || '').startsWith('kokoro:')) await setSettings({ ttsVoice: '' });
}
async function stopSpeech() {
  ++speakToken;
  chrome.tts.stop();
  if (await chrome.offscreen.hasDocument()) {
    await chrome.runtime.sendMessage({ target: 'offscreen-audio', type: 'stop' }).catch(() => {});
  }
}

function speechParts(text, limit) {
  return text.split(/(?<=[.!?。！？\n])\s+/u).flatMap(sentence => {
    const parts = [];
    let rest = sentence.trim();
    while (rest.length > limit) {
      const space = rest.lastIndexOf(' ', limit);
      let end = space > limit / 2 ? space : limit;
      if (/[\uD800-\uDBFF]/.test(rest[end - 1])) end--;
      parts.push(rest.slice(0, end));
      rest = rest.slice(end).trimStart();
    }
    if (rest) parts.push(rest);
    return parts;
  });
}

async function speak(text, opts = {}) {
  if (!text) return;
  const stopped = stopSpeech();
  const token = speakToken;
  await stopped;
  const s = await getSettings();
  if (token !== speakToken) return;
  const voice = opts.voice || s.ttsVoice || '';
  if (voice.startsWith('eleven:')) return speakEleven(text, token, s, voice.slice(7));
  chrome.tts.resume();
  const voices = await chrome.tts.getVoices();
  const name = voices.find(v => v.voiceName === voice)?.voiceName;
  for (const part of speechParts(text, 1000)) {
    if (token !== speakToken) return;
    const play = voiceName => new Promise((resolve, reject) => {
      const options = {
        rate: opts.rate || s.ttsRate || 1,
        pitch: s.ttsPitch || 1,
        onEvent(ev) {
          if (ev.type === 'error') reject(Error(ev.errorMessage || 'System speech failed. Check your voice settings.'));
          if (['end', 'interrupted', 'cancelled'].includes(ev.type)) resolve();
        },
      };
      if (voiceName) options.voiceName = voiceName;
      if (opts.lang) options.lang = opts.lang;
      chrome.tts.speak(part, options, () => {
        if (chrome.runtime.lastError) reject(Error(chrome.runtime.lastError.message));
      });
    });
    try { await play(name); }
    catch (error) {
      if (token !== speakToken) return;
      if (!name) throw error;
      await play();
    }
  }
}

async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen/audio.html',
    reasons: ['AUDIO_PLAYBACK'],
    justification: 'Play ElevenLabs speech for selected text',
  });
}
async function speakEleven(text, token, s, voiceId) {
  const key = await getElevenKey();
  if (!key) throw Error('Add an ElevenLabs key or switch to a system voice in Settings.');
  let sub = await getSubscription(key).catch(() => null);
  if (resetDue(sub)) sub = await getSubscription(key).catch(() => sub);
  let model = { id: s.elevenModel || 'eleven_flash_v2_5', cost: 1, max: 2500 };
  if (isFreePlan(sub)) {
    const models = await listSpeechModels(key).catch(() => []);
    model = models.find((m) => m.id === model.id) || models.find((m) => m.id === 'eleven_flash_v2_5') || models[0] || model;
  }
  for (const part of speechParts(text, Math.max(2, Math.min(5000, model.max || 2500)))) {
    if (token !== speakToken) return;
    const reason = limitReason(sub, part, model.cost);
    if (reason) throw Error(reason);
    const spoken = await synthesize(key, voiceId, part, {
      speed: s.ttsRate || 1, stability: s.elevenStability ?? 0.5, similarity: s.elevenSimilarity ?? 0.75,
      model: model.id, max: model.max,
    });
    if (isFreePlan(sub)) sub.character_count = Number(sub.character_count || 0) + (spoken.cost ?? creditCost(part, model.cost));
    if (token !== speakToken) return;
    await ensureOffscreen();
    if (token !== speakToken) return;
    // Chrome extension messages serialize as JSON, so encode the MP3 bytes first.
    const bytes = new Uint8Array(spoken.audio);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
    const played = await chrome.runtime.sendMessage({ target: 'offscreen-audio', type: 'play', audio: btoa(binary) });
    if (token === speakToken && !played?.ok) throw Error('Could not play ElevenLabs audio.');
  }
}

/* ---------------- Google web translate ---------------- */
async function translate(text, tl, sl = 'auto') {
  const url = new URL('https://translate.googleapis.com/translate_a/single');
  url.searchParams.set('client', 'gtx');
  url.searchParams.set('sl', sl);
  url.searchParams.set('tl', tl);
  url.searchParams.set('hl', tl);
  for (const dt of ['t', 'bd', 'rm', 'md', 'ex']) url.searchParams.append('dt', dt);
  url.searchParams.set('dj', '1');
  url.searchParams.set('q', text.slice(0, 5000));
  const res = await fetch(url, { credentials: 'omit' });
  if (!res.ok) throw new Error('Google Translate returned ' + res.status);
  const d = await res.json();
  const sentences = d.sentences || [];
  return {
    translation: sentences.map((s) => s.trans || '').join(''),
    sourceTranslit: sentences.map((s) => s.src_translit || '').join('').trim(),
    targetTranslit: sentences.map((s) => s.translit || '').join('').trim(),
    detected: d.src || sl,
    alternatives: (d.dict || []).map((e) => ({ pos: e.pos, terms: (e.terms || []).slice(0, 8) })),
    definitions: (d.definitions || []).map((e) => ({
      pos: e.pos,
      items: (e.entry || []).slice(0, 5).map((x) => ({ def: x.gloss, example: x.example })),
    })),
    examples: ((d.examples && d.examples.example) || []).slice(0, 3).map((x) => x.text.replace(/<\/?b>/g, '')),
    link: `https://translate.google.com/?sl=${sl}&tl=${tl}&text=${encodeURIComponent(text)}&op=translate`,
  };
}

/* ---------------- Dictionary ---------------- */
async function define(word, lang = 'en') {
  word = word.trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  if (!word) throw new Error('Nothing to look up');
  let primary = null;
  try {
    const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word.toLowerCase())}`);
    if (res.ok) {
      const data = await res.json();
      const e = data[0];
      const phon = (e.phonetics || []).find((p) => p.audio) || (e.phonetics || [])[0] || {};
      primary = {
        word: e.word,
        phonetic: e.phonetic || phon.text || '',
        audio: phon.audio || '',
        meanings: data.flatMap((x) => x.meanings).map((m) => ({
          pos: m.partOfSpeech,
          items: m.definitions.slice(0, 4).map((d) => ({ def: d.definition, example: d.example })),
          synonyms: [...new Set([...(m.synonyms || []), ...m.definitions.flatMap((d) => d.synonyms || [])])].slice(0, 8),
          antonyms: [...new Set([...(m.antonyms || []), ...m.definitions.flatMap((d) => d.antonyms || [])])].slice(0, 6),
        })),
        source: 'Free Dictionary',
        sourceUrl: (e.sourceUrls || [])[0] || '',
      };
    }
  } catch { /* fall through */ }
  if (primary) return primary;
  // Fallback: Google's dictionary data (works for many languages)
  const t = await translate(word, lang === 'auto' ? 'en' : lang);
  if (!t.definitions.length && !t.alternatives.length) throw new Error(`No definition found for “${word}”.`);
  return {
    word, phonetic: t.sourceTranslit, audio: '',
    meanings: t.definitions.length ? t.definitions.map((d) => ({ pos: d.pos, items: d.items, synonyms: [], antonyms: [] }))
      : t.alternatives.map((a) => ({ pos: a.pos, items: [{ def: a.terms.join(', ') }], synonyms: [], antonyms: [] })),
    source: 'Google', sourceUrl: t.link,
  };
}

/* ---------------- Message router ---------------- */
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.target === 'offscreen-audio') return;
  (async () => {
    try {
      const s = await getSettings();
      switch (msg.type) {
        case 'ink:translate': return reply({ ok: true, data: await translate(msg.text, msg.tl || s.targetLang, msg.sl || 'auto') });
        case 'ink:define': return reply({ ok: true, data: await define(msg.text, msg.lang || s.targetLang) });
        case 'ink:speak': await speak(msg.text, msg); return reply({ ok: true });
        case 'ink:stop': await stopSpeech(); return reply({ ok: true });
        case 'ink:voices': return reply({ ok: true, data: await chrome.tts.getVoices() });
        case 'ink:settings': return reply({ ok: true, data: s });
        case 'ink:chatIcon': {
          const response = await fetch('https://chatgpt.com/unauth-mweb/images/favicon-48x48.png', { credentials: 'omit' });
          if (!response.ok || !response.headers.get('content-type')?.startsWith('image/png')) return reply({});
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.length > 32768) return reply({});
          return reply({ icon: 'data:image/png;base64,' + btoa(String.fromCharCode(...bytes)) });
        }
        case 'ink:chatDocument': return reply({ documentId: sender.documentId });
        case 'ink:chatgpt': {
          if (!msg.text?.trim()) throw Error('Select some text first.');
          await askChatGPT(sender.tab.id, sender.frameId ?? 0, msg.documentId, msg.text.trim());
          return reply({ ok: true });
        }
        case 'ink:search': {
          const url = msg.chat ? 'https://chatgpt.com/' : searchUrl(activeEngine(s), msg.text, { embed: false });
          await Promise.all([
            allowSearchFrame(sender.tab.id, url, !!msg.chat),
            allowPopupCookies(sender.tab.id, url, sender.tab.url || sender.url),
          ]);
          return reply({ ok: true, url });
        }
        case 'ink:popupCookies': {
          await allowPopupCookies(sender.tab?.id, msg.url, sender.tab?.url || sender.url);
          return reply({ ok: true });
        }
        case 'ink:openTab': {
          const url = String(msg.url || '');
          if (!/^https?:\/\//i.test(url)) return reply({ ok: false });
          await chrome.tabs.create({ url });
          return reply({ ok: true });
        }
        case 'ink:openViewer': await chrome.tabs.create({ url: viewerUrl(msg.file) }); return reply({ ok: true });
        case 'kodabra:leavePdfHost': {
          const url = new URL(viewerUrl());
          const senderUrl = new URL(sender.url);
          if (sender.id !== chrome.runtime.id || sender.frameId <= 0 || sender.tab?.id == null ||
              senderUrl.protocol !== url.protocol || senderUrl.host !== url.host || senderUrl.pathname !== url.pathname) {
            return reply({ ok: false, error: 'Expected the embedded reader' });
          }
          if (msg.id) url.searchParams.set('id', msg.id);
          await chrome.tabs.update(sender.tab.id, { url: url.href });
          return reply({ ok: true });
        }
        case 'kodabra:openInPlace': {
          // A library document that has a real address: reopen it there, so the address bar shows the file path / URL.
          const own = new URL(viewerUrl());
          const senderUrl = new URL(sender.url);
          if (sender.id !== chrome.runtime.id || sender.tab?.id == null || !canKeepLocalAddress(msg.url) ||
              senderUrl.protocol !== own.protocol || senderUrl.host !== own.host || senderUrl.pathname !== own.pathname) {
            return reply({ ok: false, error: 'Cannot open this file in place' });
          }
          return reply({ ok: await openOriginalFileAddress(sender.tab.id, msg.url, msg.id) });
        }
        case 'shield:warm': warmShield(); return reply({ ok: true });
        case 'shield:cosmetics': return reply({ ok: true, css: await cosmeticCss(msg.url) });
        case 'shield:generic': return reply({ ok: true, css: await genericCss(msg.url, msg.classes, msg.ids) });
        case 'shield:filter': return reply({ ok: true, blocked: await filterUrls(msg.url, msg.lines) });
        case 'kodabra:shouldOpenPdf': {
          // The PDF page cannot use chrome.storage, so the decision is made here.
          const key = forceReaderKey(sender.tab?.id);
          const url = sender.url || sender.tab?.url || '';
          const saved = (await chrome.storage.session.get(key))[key];
          const forced = !!saved && normPdf(saved.url) === normPdf(url);
          return reply({
            ok: true,
            show: forced || (/^https?:/i.test(url) ? s.autoOpenOnline !== false : s.autoOpenPdf !== false),
            theme: readerTheme(effectiveReaderTheme(s)), pageTheme: s.pageTheme,
            id: forced ? saved.id : undefined,
          });
        }
        default: return reply({ ok: false, error: 'unknown message' });
      }
    } catch (e) { reply({ ok: false, error: e.message || String(e) }); }
  })();
  return true;
});

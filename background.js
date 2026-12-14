import { openInkwellDb } from './shared/folders.js';
import { watchFileAccess } from './shared/file-access-return.js';
import { onlineRules, onlineRuleIds } from './shared/online-files.js';
// kodabra Reader — background service worker
// Context menus, Google web translate, dictionary lookups, text-to-speech, PDF auto-open.

import { effectiveReaderTheme, getSettings, setSettings, initializeBrowserColors } from './shared/settings.js';
import { canKeepLocalAddress } from './shared/original-file-address.js';
import { warmShield, cosmeticCss, genericCss, filterUrls } from './lib/shield/engine.js';
import { getElevenKey, synthesize, getSubscription, listSpeechModels, isFreePlan, limitReason, creditCost, resetDue } from './shared/eleven.js';

watchFileAccess(chrome);

/* ---------------- Context menus ---------------- */
function createMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'ink-root', title: 'kodabra: “%s”', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'ink-read', parentId: 'ink-root', title: '🔊  Read aloud', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'ink-dict', parentId: 'ink-root', title: '📖  Dictionary', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'ink-translate', parentId: 'ink-root', title: '🌐  Translate (Google)', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'ink-sep', parentId: 'ink-root', type: 'separator', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'ink-stop', parentId: 'ink-root', title: '⏹  Stop reading', contexts: ['selection'] });
    chrome.contextMenus.create({
      id: 'ink-open-link', title: 'Open with kodabra Reader', contexts: ['link'],
      targetUrlPatterns: ['*://*/*.pdf*', '*://*/*.epub*', '*://*/*.mobi*', '*://*/*.fb2*', '*://*/*.txt*',
        '*://*/*.md*', '*://*/*.markdown*', '*://*/*.cbz*', '*://*/*.cbr*', 'file:///*'],
    });
    chrome.contextMenus.create({ id: 'ink-open-page', title: 'Open this document in kodabra', contexts: ['page'],
      documentUrlPatterns: ['*://*/*.pdf*', 'file:///*.pdf*', '*://*/*.epub*', 'file:///*.epub*', '*://*/*.md*', 'file:///*.md*', '*://*/*.markdown*', 'file:///*.markdown*', 'file:///*.txt*'] });
  });
}

// Run the storage migration even when the reader has not been opened yet.
function upgradeLibrary() {
  openInkwellDb().then(db => db.close()).catch(error => console.warn('Library upgrade failed', error));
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

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const text = (info.selectionText || '').trim();
  switch (info.menuItemId) {
    case 'ink-read': return speak(text);
    case 'ink-stop': speakToken++; chrome.tts.stop(); return chrome.runtime.sendMessage({ target: 'offscreen-audio', type: 'stop' }).catch(() => {});
    case 'ink-dict':
    case 'ink-translate': {
      const mode = info.menuItemId === 'ink-dict' ? 'dictionary' : 'translate';
      try {
        await chrome.tabs.sendMessage(tab.id, { type: 'ink:showCard', mode, text }, { frameId: info.frameId || 0 });
      } catch {
        // Page can't host the card (chrome:// pages, PDF plugin, store…) → open Google Translate.
        const s = await getSettings();
        chrome.tabs.create({ url: `https://translate.google.com/?sl=auto&tl=${s.targetLang}&text=${encodeURIComponent(text)}&op=translate` });
      }
      return;
    }
    case 'ink-open-link': return chrome.tabs.create({ url: viewerUrl(info.linkUrl) });
    case 'ink-open-page': return openPageInPlace(tab, info.pageUrl);
  }
});

chrome.commands.onCommand.addListener((cmd) => {
  if (cmd === 'open-reader') chrome.tabs.create({ url: viewerUrl() });
});

/* ---------------- PDF auto-open ---------------- */
// PDFs stay at their own address. Chrome's Chat button is hidden on chrome-extension
// pages, and a redirect used to replace the PDF URL with the viewer. The reader is
// drawn over the PDF instead (content/pdf-host.js). Other formats still open in a tab.
const pdfUrl = (url) => /^https?:\/\/.+\.pdf(\?|#|$)/i.test(url || '') || /^file:\/\/.+\.pdf(\?|#|$)/i.test(url || '');
const inPlaceFileUrl = (url) => pdfUrl(url) || canKeepLocalAddress(url);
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
  void chrome.storage.session.remove(forceReaderKey(tabId)).catch(() => {});
});

async function openPageInPlace(tab, url) {
  if (inPlaceFileUrl(url) && tab?.id && !url.startsWith('chrome-extension:')) {
    try {
      const { theme, pageTheme } = await getSettings();
      await chrome.tabs.sendMessage(tab.id, { type: 'kodabra:showReader', theme: readerTheme(theme), pageTheme });
      return;
    } catch { /* this page has no reader host */ }
  }
  return chrome.tabs.update(tab.id, { url: viewerUrl(url) });
}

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
async function speak(text, opts = {}) {
  if (!text) return;
  const token = ++speakToken;
  const s = await getSettings();
  chrome.tts.stop();
  const voice = opts.voice || s.ttsVoice || '';
  if (voice.startsWith('eleven:')) return speakEleven(text, token, s, voice.slice(7));
  const sentences = text.split(/(?<=[.!?。！？\n])\s+/).map((x) => x.trim()).filter(Boolean);
  for (let i = 0; i < sentences.length; i++) {
    if (token !== speakToken) return;
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 20000);
      chrome.tts.speak(sentences[i].slice(0, 3000), {
        rate: opts.rate || s.ttsRate,
        voiceName: voice && !voice.startsWith('kokoro:') && !voice.startsWith('eleven:') ? voice : undefined,
        lang: opts.lang || undefined,
        onEvent(ev) {
          if (ev.type === 'end' || ev.type === 'interrupted' || ev.type === 'cancelled' || ev.type === 'error') {
            clearTimeout(timer);
            resolve();
          }
        },
      });
    });
    if (token !== speakToken) return;
    const sentence = /[.!?。！？]["')\]]*$/.test(sentences[i]);
    const topic = sentences[i].length < 90 && !sentence;
    await new Promise((r) => setTimeout(r, topic ? 1000 : sentence ? 680 : 320));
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
  if (!key) return;
  let sub = await getSubscription(key).catch(() => null);
  if (resetDue(sub)) sub = await getSubscription(key).catch(() => sub);
  let model = { id: s.elevenModel || 'eleven_flash_v2_5', cost: 1, max: 2500 };
  if (isFreePlan(sub)) {
    const models = await listSpeechModels(key).catch(() => []);
    model = models.find((m) => m.id === model.id) || models.find((m) => m.id === 'eleven_flash_v2_5') || models[0] || model;
  }
  const sentences = text.split(/(?<=[.!?。！？\n])\s+/).map((x) => x.trim()).filter(Boolean);
  await ensureOffscreen();
  for (let i = 0; i < sentences.length; i++) {
    if (token !== speakToken) return;
    if (limitReason(sub, sentences[i], model.cost)) return;
    let audio;
    try {
      const spoken = await synthesize(key, voiceId, sentences[i], {
        speed: s.ttsRate || 1, stability: s.elevenStability ?? 0.5, similarity: s.elevenSimilarity ?? 0.75,
        model: model.id, max: model.max,
      });
      audio = spoken.audio;
      if (isFreePlan(sub)) sub.character_count = Number(sub.character_count || 0) + (spoken.cost == null ? creditCost(sentences[i], model.cost) : spoken.cost);
    } catch { return; }
    if (token !== speakToken) return;
    await chrome.runtime.sendMessage({ target: 'offscreen-audio', type: 'play', audio });
    if (token !== speakToken) return;
    const sentence = /[.!?。！？]["')\]]*$/.test(sentences[i]);
    await new Promise((r) => setTimeout(r, sentence ? 680 : 320));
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
        case 'ink:stop': chrome.tts.stop(); return reply({ ok: true });
        case 'ink:voices': return reply({ ok: true, data: await chrome.tts.getVoices() });
        case 'ink:settings': return reply({ ok: true, data: s });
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

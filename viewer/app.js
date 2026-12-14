import { diaFullscreenProfile } from './dia-fullscreen.js';
import { configureBreaks, setReadingActive, readingBreakItems } from './reading-breaks.js';
import { effectiveReaderTheme, linkedSettings } from '../shared/settings.js';
import { installSidebarSwipe } from './sidebar-swipe.js';
import { $, $$, h, icon, ib, esc, setSmoothText, toast, loading, showDownloadProgress, downloadBlob, Library, fileId, getSettings, setSettings, TTS, readAsDataURL, hideMenu, showMenu, modal, PAGE_THEMES, formatIconUrl, openSettingsPanel } from './util.js';
import { hyperlinkMenuItem, rememberLinksInSheet } from './web-search.js';
import { canKeepLocalAddress } from '../shared/original-file-address.js';
import { initHome } from './home.js';
import { getAutoHideForFormat, setAutoHideForFormat, autoHideMenuItems, normalizeFormatKey, formatSupportsProgressBar } from './chrome-autohide.js';

import { isLocalHandoff, isWebDocument, readDocumentResponse } from './document-transfer.js';

const THEMES = ['light', 'sepia', 'parchment', 'dark', 'black'];
const normalizeTheme = (t) => (THEMES.includes(t) ? t : 'light');
const VALID_PAGE_THEMES = new Set(['adaptive', ...THEMES]);
const normalizePageTheme = (p) => (VALID_PAGE_THEMES.has(p) ? p : 'adaptive');
const ui = {
  center: $('#tb-center'), right: $('#tb-right-mode'), sidebar: $('#sidebar'), sidebarContent: $('#sidebar-content'), status: $('#statusbar'),
  propbar: $('#propbar'), view: $('#view'), title: $('#doc-title-text'), subtitle: $('#doc-subtitle'),
};
const BRAND_ICON = chrome.runtime.getURL('icons/icon128.png');
let activeFavicon = '';
function setFavicon(href, force = false) {
  const base = href || BRAND_ICON;
  activeFavicon = base;
  const existing = document.getElementById('favicon');
  const all = document.head.querySelectorAll('link[rel*="icon"]');
  if (!force && existing && all.length === 1 && existing.href === base) return;
  for (const el of all) el.remove();
  const link = document.createElement('link');
  link.id = 'favicon';
  link.rel = 'icon';
  link.type = 'image/png';
  link.href = base;
  document.head.append(link);
}
function paintSubtitle(text) {
  const clean = String(text || '').trim();
  ui.subtitle.title = clean;
  setSmoothText(ui.subtitle, clean);
}

function paintTitle(text, format, { filename, forceTitleUpdate = false, resetSubtitle = false } = {}) {
  ui.title.textContent = text === filename ? text.replace(/(?<=.)\.(?:fb2\.zip|[a-z][a-z0-9]*)$/i, '') : text;
  const nextTitle = format ? text + ' — Kodabra' : 'Kodabra Reader';
  if (forceTitleUpdate && document.title === nextTitle) document.title = '\u200b';
  document.title = nextTitle;
  setFavicon(format ? formatIconUrl(format) : '', forceTitleUpdate);
  if (resetSubtitle || !format) paintSubtitle('');
}

let current = null; // active reader instance
const hostedPdf = window.top !== window;
const _initParams = new URLSearchParams(location.search);
const initialFile = _initParams.get('file');
const initialId = _initParams.get('id');
const initialSource = _initParams.get('src') || '';
let curNavIdx = Number(history.state?.navIdx) || 0;
let navSeq = 0;

function buildDocUrl(id, activeSource, displayPath = '') {
  const url = new URL(location.pathname, location.href);
  if (activeSource) url.searchParams.set('file', activeSource);
  else if (displayPath) url.searchParams.set('path', displayPath);
  url.searchParams.set('id', id);
  return url.pathname + url.search;
}

function syncHistoryUrl(nextUrl, stateData, mode = 'push') {
  if (hostedPdf || mode === 'none') return false;
  const targetHref = new URL(nextUrl, location.origin).href;
  if (targetHref === location.href) {
    history.replaceState({ ...stateData, navIdx: curNavIdx }, '', nextUrl);
    return false;
  }
  if (mode === 'replace') {
    history.replaceState({ ...stateData, navIdx: curNavIdx }, '', nextUrl);
    return true;
  }
  curNavIdx += 1;
  history.pushState({ ...stateData, navIdx: curNavIdx }, '', nextUrl);
  return true;
}

async function leavePdfHost(id) {
  const result = await chrome.runtime.sendMessage({ type: 'kodabra:leavePdfHost', id });
  if (!result?.ok) throw new Error(result?.error || 'Could not update the reader tab');
}

/* ---------------- theme ---------------- */
async function applyTheme(t) {
  const safe = normalizeTheme(t);
  document.documentElement.dataset.theme = safe;
  try { localStorage.setItem('kodabra:theme', safe); } catch {}
  const btn = $('#btn-theme');
  if (!btn) return;
  btn.innerHTML = icon(safe === 'light' || safe === 'sepia' || safe === 'parchment' ? 'moon' : 'sun');
  btn.title = 'Theme: ' + safe;
}
let readerTheme = 'light';
let pageChoice = 'adaptive';
let syncThemeWithPage = false;
let chromeAutoHideMap = {};
let activeDocFormat = '';
let hideHeaderTimer = 0;
let hideProgressTimer = 0;

function applyAutoHide(format = activeDocFormat) {
  const key = normalizeFormatKey(format);
  const atHome = document.body.classList.contains('at-home') || !key;
  const state = atHome ? { header: false, progress: false } : getAutoHideForFormat(chromeAutoHideMap, key);
  const allowProgress = !atHome && formatSupportsProgressBar(key);
  clearTimeout(hideHeaderTimer);
  clearTimeout(hideProgressTimer);
  document.body.classList.toggle('autohide-header', state.header);
  document.body.classList.toggle('autohide-progress', allowProgress && state.progress);
  if (!state.header) document.body.classList.remove('reveal-header');
  if (!allowProgress || !state.progress) document.body.classList.remove('reveal-progress');
}

function setAutoHidePart(format, part, enabled) {
  const key = normalizeFormatKey(format || activeDocFormat);
  if (!key) return;
  chromeAutoHideMap = setAutoHideForFormat(chromeAutoHideMap, key, part, enabled);
  applyAutoHide(key);
  persistSettings({ chromeAutoHide: chromeAutoHideMap });
}

const readerClock = h('time', { class: 'reader-clock', 'aria-label': 'Local time' });
const clockFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
let showReaderClock = false, clockTimer;
function syncReaderClock() {
  clearTimeout(clockTimer);
  if (!showReaderClock || !current || !activeDocFormat) {
    readerClock.remove();
    return;
  }
  if (!readerClock.isConnected) ui.view.append(readerClock);
  readerClock.textContent = clockFormat.format(new Date());
  if (!document.hidden) clockTimer = setTimeout(syncReaderClock, 60000 - Date.now() % 60000);
}
document.addEventListener('visibilitychange', syncReaderClock);

let diaProfile;
function setDiaBar(enabled) {
  document.body.classList.toggle('dia-fullscreen-bar', enabled);
}
diaFullscreenProfile(navigator).then(profile => {
  if (!profile) return;
  const { key, identified, known } = profile;
  let enabled = known || (identified && key === 'dia');
  try {
    const previous = localStorage.getItem('kodabra:diaBuild');
    if (!identified && !known && !previous) return;
    const saved = localStorage.getItem('kodabra:diaBar:' + key);
    if (saved !== null) enabled = saved === 'true';
    localStorage.setItem('kodabra:diaBuild', key);
  } catch { if (!identified && !known) return; }
  diaProfile = profile;
  setDiaBar(enabled);
});

function buildAutoHideMenuItems(format = activeDocFormat) {
  const items = autoHideMenuItems(format, {
    getState: (k) => getAutoHideForFormat(chromeAutoHideMap, k),
    onToggle: (part, on, k) => setAutoHidePart(k, part, on),
  });
  if (current && format) items.push({
    icon: 'clock', label: 'Show clock', on: showReaderClock, run: () => {
      showReaderClock = !showReaderClock;
      syncReaderClock();
      return persistSettings({ showReaderClock });
    },
  });
  if (diaProfile && current && format) items.push({
    icon: 'full', label: 'Dia fullscreen bar', on: document.body.classList.contains('dia-fullscreen-bar'),
    run: () => {
      const enabled = !document.body.classList.contains('dia-fullscreen-bar');
      setDiaBar(enabled);
      try { localStorage.setItem('kodabra:diaBar:' + diaProfile.key, String(enabled)); } catch {}
    },
  });
  return items;
}

function updateAutoHidePointer(clientX, clientY, target) {
  if (!activeDocFormat || document.body.classList.contains('at-home')) return;
  if (document.body.classList.contains('autohide-header')) {
    if (!sidebarClosed()) {
      clearTimeout(hideHeaderTimer);
      hideHeaderTimer = 0;
      document.body.classList.add('reveal-header');
    } else {
      const shown = document.body.classList.contains('reveal-header');
      const enterHeader = clientY <= 18;
      const keepHeader = clientY <= 64 || Boolean(target?.closest?.('#topbar, .tool-pop, .menu, #propbar:not([hidden]), #sidebar'));
      if ((!shown && enterHeader) || (shown && keepHeader)) {
        clearTimeout(hideHeaderTimer);
        hideHeaderTimer = 0;
        document.body.classList.add('reveal-header');
      } else if (shown && !hideHeaderTimer) {
        hideHeaderTimer = setTimeout(() => {
          hideHeaderTimer = 0;
          if (sidebarClosed()) document.body.classList.remove('reveal-header');
        }, 260);
      }
    }
  }
  if (document.body.classList.contains('autohide-progress')) {
    const shown = document.body.classList.contains('reveal-progress');
    const enterProgress = clientY >= window.innerHeight - 24;
    const keepProgress = clientY >= window.innerHeight - 84 || Boolean(target?.closest?.('.bk-dock, .pdf-dock, .md-dock, .comic-dock, .comic-strip-wrap, .dock-info-pop'));
    if ((!shown && enterProgress) || (shown && keepProgress)) {
      clearTimeout(hideProgressTimer);
      hideProgressTimer = 0;
      document.body.classList.add('reveal-progress');
    } else if (shown && !hideProgressTimer) {
      hideProgressTimer = setTimeout(() => {
        hideProgressTimer = 0;
        document.body.classList.remove('reveal-progress');
      }, 300);
    }
  }
}

addEventListener('pointermove', (e) => updateAutoHidePointer(e.clientX, e.clientY, e.target), { passive: true });
document.addEventListener('mouseleave', () => {
  if (document.body.classList.contains('autohide-header') && sidebarClosed() && !hideHeaderTimer) {
    hideHeaderTimer = setTimeout(() => {
      hideHeaderTimer = 0;
      if (sidebarClosed()) document.body.classList.remove('reveal-header');
    }, 320);
  }
  if (document.body.classList.contains('autohide-progress') && !hideProgressTimer) {
    hideProgressTimer = setTimeout(() => {
      hideProgressTimer = 0;
      document.body.classList.remove('reveal-progress');
    }, 360);
  }
});
const systemDark = matchMedia('(prefers-color-scheme: dark)');
systemDark.addEventListener('change', syncReaderColors);
const pageColors = { light: '#fbfbfd', sepia: '#d7b98a', parchment: '#f6efe0', dark: '#1a1a1e', black: '#000000' };

function syncBrowserColor() {
  const root = document.documentElement;
  const system = systemDark.matches ? 'dark' : 'light';
  const followSystem = activeDocFormat && activeDocFormat !== 'pdf';
  const blackHome = document.body.classList.contains('at-home') && root.dataset.theme === 'black';
  const theme = blackHome ? 'black' : pageChoice === 'adaptive' || followSystem ? system : root.dataset.page;
  const scheme = theme === 'black' || theme === 'dark' ? 'dark' : 'light';
  const color = blackHome ? '#24252a' : pageColors[theme] || pageColors[system];
  document.querySelector('meta[name="theme-color"]').content = color;
  document.querySelector('meta[name="color-scheme"]').content = 'only ' + scheme;
  root.style.colorScheme = followSystem ? 'only ' + scheme : '';
  // Keep controls legible when the chosen reader palette differs from the browser.
  document.body.style.colorScheme = followSystem ? (/^(dark|black)$/.test(root.dataset.theme) ? 'only dark' : 'only light') : '';
  if (hostedPdf) window.parent.postMessage({ type: 'kodabra:pageColor', color, scheme }, '*');
}
function applyPageTheme(resolved) {
  document.documentElement.dataset.page = resolved;
  document.documentElement.dataset.pageChoice = pageChoice;
  syncBrowserColor();
  try { localStorage.setItem('kodabra:pageTheme', pageChoice); } catch {}
}
let settingsWriteQueue = Promise.resolve();
let pendingSettingsWrites = 0;
function persistSettings(patch) {
  pendingSettingsWrites++;
  const run = settingsWriteQueue.catch(() => {}).then(() => setSettings(patch));
  settingsWriteQueue = run;
  return run.finally(() => { pendingSettingsWrites = Math.max(0, pendingSettingsWrites - 1); });
}
function syncReaderColors() {
  const page = pageChoice === 'adaptive' ? 'light' : pageChoice;
  const theme = effectiveReaderTheme({ theme: readerTheme, pageTheme: pageChoice, syncThemeWithPage }, systemDark.matches);
  const themeChanged = document.documentElement.dataset.theme !== theme;
  applyTheme(theme);
  applyPageTheme(page);
  if (themeChanged) current?.onTheme?.(theme);
}

async function chooseTheme(t) {
  readerTheme = normalizeTheme(t);
  if (syncThemeWithPage) pageChoice = readerTheme;
  else if (pageChoice === 'adaptive') pageChoice = 'light';
  syncReaderColors();
  toast('Theme: ' + readerTheme[0].toUpperCase() + readerTheme.slice(1), '', 1200);
  await persistSettings({ theme: readerTheme });
}
async function choosePageTheme(id) {
  pageChoice = normalizePageTheme(id);
  if (syncThemeWithPage) readerTheme = pageChoice === 'adaptive' ? 'light' : pageChoice;
  syncReaderColors();
  toast(pageChoice === 'adaptive' ? 'Adaptive page colors enabled' : 'Pages: ' + pageChoice[0].toUpperCase() + pageChoice.slice(1), '', 1200);
  await persistSettings({ pageTheme: pageChoice });
}
async function chooseSyncThemeWithPage(on) {
  syncThemeWithPage = !!on;
  if (syncThemeWithPage) readerTheme = pageChoice === 'adaptive' ? 'light' : pageChoice;
  syncReaderColors();
  await persistSettings({ syncThemeWithPage, pageTheme: pageChoice });
}
const fsMedia = matchMedia('(display-mode: fullscreen)');
let lastNonFullState = 'normal';
const isFullscreen = () => Boolean(document.fullscreenElement || document.webkitFullscreenElement || fsMedia.matches);
function refreshNonFullWindowState() {
  if (isFullscreen()) return;
  try {
    chrome.windows?.getCurrent?.((win) => {
      if (!chrome.runtime?.lastError && (win?.state === 'maximized' || win?.state === 'normal')) {
        lastNonFullState = win.state;
      }
    });
  } catch { /* ignore */ }
}
function syncFullButton() {
  const btn = $('#btn-full');
  const full = isFullscreen();
  document.body.classList.toggle('reader-fullscreen', full);
  if (!full) refreshNonFullWindowState();
  if (!btn) return;
  const label = full ? 'Exit full screen' : 'Full screen';
  if (btn.getAttribute('aria-pressed') !== String(full)) btn.innerHTML = icon(full ? 'full-exit' : 'full');
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.setAttribute('aria-pressed', String(full));
  btn.classList.remove('on');
}
let changingFullscreen = false;
async function toggleFullscreen() {
  if (changingFullscreen) return;
  changingFullscreen = true;
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else if (fsMedia.matches) {
      const win = await chrome.windows.getCurrent();
      await chrome.windows.update(win.id, { state: lastNonFullState });
    } else {
      // Request directly during the click, including inside the local-file iframe.
      try {
        await document.documentElement.requestFullscreen();
      } catch {
        const win = await chrome.windows.getCurrent();
        if (win.state === 'normal' || win.state === 'maximized') lastNonFullState = win.state;
        await chrome.windows.update(win.id, {
          state: win.state === 'fullscreen' ? lastNonFullState : 'fullscreen',
        });
      }
    }
  } catch (error) {
    toast('Could not change fullscreen: ' + error.message, 'err');
  } finally {
    changingFullscreen = false;
    syncFullButton();
  }
}
document.addEventListener('fullscreenchange', syncFullButton);
document.addEventListener('webkitfullscreenchange', syncFullButton);
fsMedia.addEventListener?.('change', syncFullButton);
addEventListener('resize', syncFullButton);

window.InkChrome = {
  theme: () => document.documentElement.dataset.theme || 'light',
  pageTheme: () => pageChoice,
  syncThemeWithPage: () => syncThemeWithPage,
  setTheme: chooseTheme,
  setPageTheme: choosePageTheme,
  setSyncThemeWithPage: chooseSyncThemeWithPage,
  isFull: isFullscreen,
  syncFull: syncFullButton,
  toggleFull: toggleFullscreen,
  getAutoHide: (fmt = activeDocFormat) => getAutoHideForFormat(chromeAutoHideMap, fmt),
  setAutoHide: (part, on, fmt = activeDocFormat) => setAutoHidePart(fmt, part, on),
  autoHideMenuItems: (fmt = activeDocFormat) => buildAutoHideMenuItems(fmt),
  syncAutoHide: () => applyAutoHide(activeDocFormat),
};
chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local' || !ch.settings?.newValue) return;
  configureBreaks(ch.settings.newValue);
  if (showReaderClock !== !!ch.settings.newValue.showReaderClock) {
    showReaderClock = !!ch.settings.newValue.showReaderClock;
    syncReaderClock();
  }
  if (pendingSettingsWrites > 0) return;
  const next = linkedSettings(ch.settings.newValue);
  syncThemeWithPage = !!next.syncThemeWithPage;
  if (next.chromeAutoHide && typeof next.chromeAutoHide === 'object') {
    chromeAutoHideMap = { ...next.chromeAutoHide };
    applyAutoHide(activeDocFormat);
  }
  readerTheme = normalizeTheme(next.theme);
  pageChoice = normalizePageTheme(next.pageTheme);
  syncReaderColors();
});
$('#btn-theme').onclick = () => {
  chooseTheme(THEMES[(THEMES.indexOf(window.InkChrome.theme()) + 1) % THEMES.length]);
};
$('#btn-chrome').onclick = async (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  rememberLinksInSheet(!!(await getSettings()).openLinksInSheet);
  const showFullInMenu = $('#btn-full')?.hidden !== false;
  const fs = isFullscreen();
  const hidePageColors = !activeDocFormat || !current || current.hideChromePageColors;
  showMenu(r.left, r.bottom + 6, [
    ...(hidePageColors ? [] : [
      { heading: 'Page colors' },
      {
        label: 'Page colors',
        segments: PAGE_THEMES,
        current: window.InkChrome.pageTheme(),
        run: (id) => choosePageTheme(id),
        toggle: {
          label: 'Match reader theme',
          checked: window.InkChrome.syncThemeWithPage(),
          onChange: (on) => chooseSyncThemeWithPage(on),
        },
      },
    ]),
    { heading: 'View' },
    ...(showFullInMenu ? [{ icon: fs ? 'full-exit' : 'full', label: fs ? 'Exit full screen' : 'Full screen', run: () => window.InkChrome.toggleFull() }] : []),
    ...readingBreakItems(),
    hyperlinkMenuItem(),
    ...buildAutoHideMenuItems(activeDocFormat),
    ...(current?.extraChromeMenuItems?.() || []),
    '-',
    { icon: 'settings', label: 'Settings', run: () => openSettingsPanel() },
  ]);
};

/* ---------------- format detection ---------------- */
function detect(name, bytes) {
  const n = name.toLowerCase();
  const ascii = (o, l) => String.fromCharCode(...bytes.subarray(o, o + l));
  if (ascii(0, 5) === '%PDF-' || (n.endsWith('.pdf') && ascii(0, 1024).includes('%PDF'))) return 'pdf';
  if (ascii(0, 4) === 'Rar!') return 'cbr';
  if (ascii(0, 6) === '7z\xBC\xAF\x27\x1C') return 'cbr'; // cb7 via libarchive
  if (bytes.length > 68 && /BOOKMOBI|TEXtREAd/.test(ascii(60, 8))) return 'mobi';
  if (ascii(0, 2) === 'PK') {
    if (ascii(30, 28) === 'mimetypeapplication/epub+zip' || n.endsWith('.epub')) return 'epub';
    if (/\.fb2\.zip$|\.fbz$/.test(n)) return 'fb2';
    if (n.endsWith('.epub')) return 'epub';
    return 'cbz-or-epub';
  }
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2000));
  if (/<FictionBook/i.test(head) || n.endsWith('.fb2')) return 'fb2';
  if (n.endsWith('.epub')) return 'epub';
  if (/\.(?:md|markdown|mdown|mkd|mkdn)$/i.test(n)) return 'md';
  return 'txt';
}

/* ---------------- open flow ---------------- */
function confirmLeave() {
  if (!current?.isDirty?.()) return Promise.resolve(true);
  loading(false);
  return new Promise((resolve) => {
    let leave = false;
    modal({
      title: 'Unsaved changes',
      body: h('p', {}, 'This document has unsaved changes. Leave anyway? Those changes will be lost.'),
      onClose: () => resolve(leave),
      actions: [
        { label: 'Stay', cls: 'ghost' },
        { label: 'Leave', cls: 'danger', run: () => { leave = true; } },
      ],
    });
  });
}

async function openBuffer(buf, name, { pdfAction, source, libId, handle, dirHandle, initialMode, assetBaseUrl, lastModified, displayPath = '', historyMode = 'push' } = {}) {
  if (!(await confirmLeave())) return;
  loading(true, 'Opening file…', { filename: name });
  try {
    if (typeof buf.arrayBuffer === 'function') buf = await buf.arrayBuffer();
    hideMenu(); TTS.stop();
    await current?.discard?.();
    await closeCurrent();
    const bytes = new Uint8Array(buf);
    let fmt = detect(name, bytes);
    if (pdfAction && fmt !== 'pdf') throw new Error('Choose a PDF file.');
    if (!window.JSZip && (fmt === 'epub' || fmt === 'cbz-or-epub' || (fmt === 'fb2' && bytes[0] === 0x50)))
      throw new Error('Libraries not installed. Run setup.ps1 (Windows) or setup.sh in the extension folder, then reload the extension.');
    if (fmt === 'cbz-or-epub') {
      const zip = await JSZip.loadAsync(buf);
      fmt = zip.file('META-INF/container.xml') ? 'epub' : Object.keys(zip.files).some((f) => /\.fb2$/i.test(f)) ? 'fb2' : 'cbz';
    }
    const id = libId || await fileId(name, buf.byteLength, buf);
    let activeHandle = handle;
    const activeDirHandle = dirHandle || (libId ? await Library.getHandle('dir:' + id) : null);
    if (dirHandle) { await Library.putHandle('dir:' + id, dirHandle); await Library.addRootHandle(dirHandle); }
    const normalizeSourceUrl = (raw) => {
      if (!raw) return '';
      let val = String(raw).trim();
      if (/^file:/i.test(val)) {
        for (let i = 0; i < 3 && /%25[0-9A-Fa-f]{2}/.test(val); i++) {
          try {
            const dec = decodeURI(val);
            if (dec === val) break;
            val = dec;
          } catch { break; }
        }
      }
      try { return new URL(val).href; }
      catch { return val; }
    };
    const normSrc = normalizeSourceUrl(source || '');
    const putMeta = { id, name, format: fmt, size: buf.byteLength, source: normSrc, ...(displayPath ? { displayPath } : {}), ...(lastModified ? { lastModified } : {}) };
    const documentBlob = isWebDocument(normSrc) ? new Blob([buf]) : null;
    const meta = await Library.remember(putMeta, activeHandle);
    const docTitle = meta.title || name;
    try {
      localStorage.setItem('kodabra:fmt:' + id, fmt);
      localStorage.setItem('kodabra:title:' + id, docTitle);
    } catch {}
    const activeSource = normalizeSourceUrl(meta.source || normSrc || '');
    const activeDisplayPath = meta.displayPath || displayPath || '';
    if (activeSource && activeSource !== meta.source) {
      Library.update(id, { source: activeSource }).catch(() => {});
    }
    $('#home').hidden = true; ui.view.hidden = false;
    document.body.classList.remove('at-home');
    activeDocFormat = fmt;
    syncBrowserColor();
    applyAutoHide(fmt);
    const urlChanged = !hostedPdf ? syncHistoryUrl(buildDocUrl(id, activeSource, activeDisplayPath), { kodabraId: id }, historyMode) : false;
    paintTitle(docTitle, fmt, { filename: name, forceTitleUpdate: urlChanged || historyMode === 'none', resetSubtitle: true });
    const ctx = {
      buf, bytes, name, id, meta, ui, format: fmt, initialMode, dirHandle: activeDirHandle, fileHandle: activeHandle,
      assetBaseUrl: assetBaseUrl || '',
      downloadButton: isWebDocument(activeSource) ? ib('download', 'Download a copy',
        () => downloadBlob(documentBlob, name), { 'aria-label': 'Download a copy' }) : null,
      setTitle: (t, author) => {
        try { localStorage.setItem('kodabra:title:' + id, t); } catch {}
        paintTitle(t, fmt, { filename: name });
        Library.update(id, { title: t, author });
      },
      setSubtitle: (sub) => paintSubtitle(sub),
      setCover: async (blobOrUrl) => {
        try {
          const url = typeof blobOrUrl === 'string' ? blobOrUrl : await readAsDataURL(blobOrUrl);
          Library.update(id, { cover: await shrinkImage(url, 240) });
        } catch { /* ignore */ }
      },
      saveProgress: (progress, extra = {}) => Library.update(id, { progress, ...extra }),
      saveDocument: async (textOrBytes, mime = 'text/markdown') => {
        const blob = new Blob([textOrBytes], { type: mime });
        let destination = activeHandle;
        if (destination && await destination.queryPermission({ mode: 'readwrite' }) !== 'granted') {
          const permission = await destination.requestPermission({ mode: 'readwrite' });
          if (permission !== 'granted') destination = null;
        }
        if (!destination) {
          if (!window.showSaveFilePicker) {
            downloadBlob(blob, ctx.name);
            return 'Download started';
          }
          destination = await window.showSaveFilePicker({
            suggestedName: ctx.name,
            types: [{ description: 'Markdown', accept: { 'text/markdown': ['.md', '.markdown'] } }],
          });
        }
        const writer = await destination.createWritable();
        try {
          await writer.write(blob);
          await writer.close();
        } catch (error) {
          await writer.abort().catch(() => {});
          throw error;
        }
        const saved = await destination.getFile();
        if (destination !== activeHandle) {
          activeHandle = destination;
          ctx.fileHandle = destination;
          ctx.name = saved.name;
          ctx.meta = await Library.remember({
            id, name: saved.name, format: fmt, size: saved.size, lastModified: saved.lastModified,
            source: '', displayPath: '', title: saved.name,
          }, destination);
          paintTitle(saved.name, fmt, { filename: saved.name });
          syncHistoryUrl(buildDocUrl(id, '', ''), { kodabraId: id }, 'replace');
        } else {
          await Library.update(id, { size: saved.size, lastModified: saved.lastModified });
        }
        return 'Saved to file';
      },
      toggleSidebar: (force) => toggleSidebar(force),
    };
    let mod;
    if (fmt === 'pdf') mod = await import('./pdf/pdf-app.js');
    else if (fmt === 'cbz' || fmt === 'cbr') mod = await import('./comic/comic-app.js');
    else if (fmt === 'md') mod = await import('./markdown/markdown-app.js');
    else mod = await import('./book/book-app.js');
    current = await mod.open(ctx);
    if (pdfAction) current.runPdfAction(pdfAction);
    setReadingActive(true);
    syncReaderClock();
    const fullBtn = $('#btn-full');
    if (fullBtn) { fullBtn.hidden = false; syncFullButton(); }
    if (hostedPdf && (!source || source !== initialFile || (libId && libId !== initialId))) {
      await leavePdfHost(id);
      return;
    }
    if (!hostedPdf) {
      const fmtIcon = formatIconUrl(fmt);
      if (fmtIcon) {
        setFavicon(fmtIcon, true);
        setTimeout(() => { if (activeFavicon === fmtIcon) setFavicon(fmtIcon, true); }, 250);
      }
    }
  } catch (e) {
    if (e.name !== 'AbortError') {
      console.error(e);
      toast('Could not open file: ' + (e.message || e), 'err', 6000);
    }
    showHome({ historyMode: 'replace' });
  } finally { loading(false); }
}

async function closeCurrent() {
  setReadingActive(false);
  try { await current?.destroy?.(); } catch (e) { console.warn(e); }
  current = null;
  syncReaderClock();
  activeDocFormat = '';
  syncBrowserColor();
  applyAutoHide('');
  for (const k of ['center', 'right', 'sidebarContent', 'status', 'propbar', 'view']) { ui[k].innerHTML = ''; }
  ui.propbar.hidden = true; ui.status.hidden = true;
  paintSubtitle('');
  const sbBtn = $('#btn-sidebar'); if (sbBtn) sbBtn.hidden = false;
  const fullBtn = $('#btn-full'); if (fullBtn) fullBtn.hidden = true;
  ui.view.className = ''; ui.view.removeAttribute('style');
}

async function openFile(file, handle = null) {
  if (file) return openBuffer(file, file.name, { handle, lastModified: file.lastModified });
}

const ACCEPTED_EXTENSIONS = ['.pdf', '.epub', '.mobi', '.prc', '.azw', '.fb2', '.zip', '.txt', '.cbz', '.cbr', '.cb7', '.md', '.markdown', '.mdown', '.mkd', '.mkdn'];
async function pickLocalFile() {
  if (typeof window.showOpenFilePicker === 'function') {
    try {
      const [handle] = await window.showOpenFilePicker({
        multiple: false,
        types: [{
          description: 'Documents & Comics',
          accept: { 'application/octet-stream': ACCEPTED_EXTENSIONS },
        }],
      });
      if (handle) return openFile(await handle.getFile(), handle);
      return;
    } catch (e) {
      if (e?.name === 'AbortError') return;
    }
  }
  $('#file-input').click();
}

async function openFromHandle(handle, m, { pdfAction, historyMode = 'push' } = {}) {
  try {
    let perm = await handle.queryPermission?.({ mode: 'read' });
    if (perm !== 'granted') perm = await handle.requestPermission?.({ mode: 'read' });
    if (perm !== 'granted') return false;
    const file = await handle.getFile();
    await openBuffer(file, file.name || m.name, { pdfAction, libId: m.id, source: m.source, displayPath: m.displayPath || '', handle, lastModified: file.lastModified, historyMode });
    return true;
  } catch {
    return false;
  }
}

async function fileUnavailable(name, { remove, checkAccess = false, refresh } = {}) {
  if ($('#file-unavailable')) return;
  const denied = checkAccess && !(await chrome.extension.isAllowedFileSchemeAccess().catch(() => true));
  if ($('#file-unavailable')) return;
  const actions = [{ label: 'Cancel', cls: 'ghost' }];
  if (remove) actions.push(remove);
  if (refresh) actions.push({ label: 'Refresh folder', run: refresh });
  actions.push({ label: 'Open file…', cls: 'primary', run: () => pickLocalFile() });
  const dialog = modal({
    title: denied ? 'File access required' : 'File unavailable',
    body: h('div', { id: 'file-unavailable' },
      h('strong', { style: 'overflow-wrap:anywhere' }, name),
      h('p', { class: 'hint' }, denied
        ? 'Enable “Allow access to file URLs” in the extension settings, or choose the file directly.'
        : 'The file may have moved, been renamed or deleted, or its location may be offline.')),
    actions, width: 460,
  });
  dialog.el.setAttribute('role', 'dialog');
  dialog.el.setAttribute('aria-modal', 'true');
  dialog.el.setAttribute('aria-label', dialog.el.querySelector('h3').textContent);
  dialog.el.querySelector('.primary')?.focus();
}

async function openUrl(url, sourceOverride = '', { pdfAction, historyMode = 'push', libId, remove } = {}) {
  const localHandoff = isLocalHandoff(url);
  const web = !localHandoff && isWebDocument(sourceOverride || url);
  let name = 'document';
  try {
    const path = new URL(sourceOverride || url).pathname.split('/').pop();
    if (path) name = path;
    name = decodeURIComponent(name);
  } catch { /* Keep the available filename. */ }
  loading(true, 'Opening in Kodabra Reader…', { filename: name });
  if (!pdfAction && !hostedPdf && await openInPlace({ source: sourceOverride || url })) {
    loading(false);
    return;
  }
  const fetchOpts = localHandoff
    ? { credentials: 'omit', cache: 'no-store' }
    : { credentials: 'include', cache: 'no-store' };
  const fetchWithRetry = async () => {
    let lastErr;
    const attempts = localHandoff ? 3 : 1;
    for (let i = 0; i < attempts; i++) {
      try {
        return await fetch(url, fetchOpts);
      } catch (err) {
        lastErr = err;
        if (i + 1 < attempts) await new Promise((r) => setTimeout(r, 120));
      }
    }
    if (localHandoff && /^file:/i.test(sourceOverride)) {
      return await fetch(sourceOverride, { credentials: 'include', cache: 'no-store' });
    }
    throw lastErr;
  };
  try {
    const res = await fetchWithRetry();
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const cd = res.headers.get('content-disposition');
    const m = cd && /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(cd);
    if (m) {
      try { name = decodeURIComponent(m[1]); } catch { name = m[1]; }
    }
    if (!/\.\w{2,5}$/.test(name) && /pdf/.test(res.headers.get('content-type') || '')) name += '.pdf';
    const realSource = sourceOverride || res.headers.get('x-kodabra-file-url') || (localHandoff ? '' : url);
    const assetBaseUrl = res.headers.get('x-kodabra-dir-url') || '';
    const lastModified = Date.parse(res.headers.get('last-modified'));
    if (web) loading(true, 'Loading from web…', { filename: name, download: true });
    const buf = web ? await readDocumentResponse(res, showDownloadProgress) : res;
    await openBuffer(buf, name, { pdfAction, libId, source: realSource, assetBaseUrl, lastModified, historyMode, initialMode: localHandoff ? "read" : undefined });
  } catch (e) {
    loading(false);
    const local = /^file:/i.test(sourceOverride || url);
    if (!document.body.classList.contains('at-home') || historyMode !== 'push') {
      await showHome({ historyMode: 'replace' });
    }
    if (local || localHandoff || /^HTTP (404|410)$/.test(e.message)) {
      await fileUnavailable(name, { remove, checkAccess: local && !localHandoff });
    } else {
      toast('Could not load from the web: ' + e.message, 'err', 5000);
    }
  }
}

async function shrinkImage(url, w) {
  const img = new Image(); img.src = url; await img.decode();
  const c = document.createElement('canvas'); const s = w / img.naturalWidth;
  c.width = w; c.height = Math.round(img.naturalHeight * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.8);
}

/* ---------------- home / library ---------------- */
async function showHome({ historyMode = 'push' } = {}) {
  if (!(await confirmLeave())) return;
  TTS.stop();
  await current?.discard?.();
  await closeCurrent();
  if (hostedPdf) {
    try { await leavePdfHost(); return; }
    catch (error) { toast(error.message, 'err'); }
  }
  ui.view.hidden = true; $('#home').hidden = false;
  document.body.classList.add('at-home');
  activeDocFormat = '';
  syncBrowserColor();
  applyAutoHide('');
  toggleSidebar(false);
  const u = new URL(location.href); u.search = '';
  const urlChanged = syncHistoryUrl(u.pathname, { kodabraHome: true }, historyMode);
  paintTitle('Kodabra Reader', '', { forceTitleUpdate: urlChanged || historyMode === 'none', resetSubtitle: true });
  home.render();
}
const formatSize = (b) => !b ? '' : b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.ceil(b / 1024) + ' KB';

async function openInPlace(m) {
  if (!canKeepLocalAddress(m.source)) return false;
  try {
    if (!(await chrome.extension.isAllowedFileSchemeAccess())) return false;
    const response = await fetch(m.source, { cache: 'no-store' });
    void response.body?.cancel().catch(() => {});
    if (!response.ok) return false;
    if (!(await confirmLeave())) return true;
    const result = await chrome.runtime.sendMessage({ type: 'kodabra:openInPlace', url: m.source, id: m.id });
    return !!result?.ok;
  } catch { return false; }
}
function openNewMarkdown() {
  const starter = '';
  return openBuffer(new TextEncoder().encode(starter), 'Untitled.md', { initialMode: 'edit', libId: crypto.randomUUID() });
}
async function openDroppedEntry(dataTransfer) {
  const item = dataTransfer?.items?.[0];
  const fallbackFile = dataTransfer?.files?.[0];
  if (fallbackFile && current?.onDropFile?.(fallbackFile)) return;
  const handle = typeof item?.getAsFileSystemHandle === 'function' ? await item.getAsFileSystemHandle().catch(() => null) : null;
  if (handle?.kind === 'directory') {
    try {
      let mdHandle = null;
      for await (const entry of handle.values()) {
        if (entry.kind !== 'file') continue;
        if (/^readme\.(?:md|markdown|mdown|mkd|mkdn)$/i.test(entry.name)) { mdHandle = entry; break; }
        if (!mdHandle && /\.(?:md|markdown|mdown|mkd|mkdn)$/i.test(entry.name)) mdHandle = entry;
      }
      if (mdHandle) {
        const f = await mdHandle.getFile();
        return await openBuffer(f, f.name, { handle: mdHandle, dirHandle: handle });
      }
      toast('No Markdown file found in dropped folder');
      return;
    } catch { /* fall through */ }
  }
  if (handle?.kind === 'file') {
    try { return await openFile(await handle.getFile(), handle); } catch { /* fall back to dropped File */ }
  }
  if (fallbackFile) return openFile(fallbackFile);
}
const home = initHome({
  openBuffer,
  openFile,
  openFromHandle,
  fileUnavailable,
  openInPlace,
  openUrl,
  pickLocalFile,
  openDroppedEntry,
  newMarkdown: openNewMarkdown,
});

/* ---------------- chrome ---------------- */
let sbTimer = 0;
function sidebarClosed() { const sb = $('#sidebar'); return sb.hidden || sb.classList.contains('collapsed'); }
function syncSidebarButton(open) {
  const button = $('#btn-sidebar');
  if (!button) return;
  const label = open ? 'Close sidebar (F4)' : 'Open sidebar (F4)';
  button.innerHTML = icon(open ? 'sidebar-open' : 'sidebar');
  button.title = label;
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-expanded', String(open));
  button.classList.remove('on');
}
function toggleSidebar(force) {
  const sb = ui.sidebar, button = $('#btn-sidebar');
  if (button?.hidden && force !== false) return;
  const wasOpen = !sidebarClosed();
  const open = force != null ? !!force : !wasOpen;
  syncSidebarButton(open);
  if (open === wasOpen) return;
  clearTimeout(sbTimer);
  if (!open && sb.contains(document.activeElement)) button.focus();
  sb.inert = !open;
  const finish = () => { current?.onResize?.(); if (open) current?.onSidebarShow?.(); };
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (open) {
    if (document.body.classList.contains('autohide-header')) {
      clearTimeout(hideHeaderTimer);
      hideHeaderTimer = 0;
      document.body.classList.add('reveal-header');
    }
    sb.hidden = false;
    sb.classList.add('collapsed');
    // Tell the reader how much room it is about to lose, so it can prepare before the slide starts.
    current?.onSidebarToggle?.(true, -(ui.sidebarContent.offsetWidth + 1));
    if (reduce) { sb.classList.remove('collapsed'); finish(); return; }
    void sb.offsetWidth;
    sb.classList.remove('collapsed');
    sbTimer = setTimeout(finish, 280);
  } else {
    if (sb.hidden) return;
    current?.onSidebarToggle?.(false, sb.offsetWidth);
    sb.classList.add('collapsed');
    if (document.body.classList.contains('autohide-header') && !$('#topbar:hover') && !hideHeaderTimer) {
      hideHeaderTimer = setTimeout(() => {
        hideHeaderTimer = 0;
        if (sidebarClosed() && !$('#topbar:hover')) document.body.classList.remove('reveal-header');
      }, 260);
    }
    if (reduce) { sb.hidden = true; finish(); return; }
    sbTimer = setTimeout(() => { sb.hidden = true; finish(); }, 280);
  }
}
$('#btn-sidebar').onclick = () => toggleSidebar();

installSidebarSwipe(ui.sidebar);
ui.view.addEventListener('dblclick', e => {
  if (e.button !== 0 || sidebarClosed() || !e.target.closest('.pdf-scroll, .book-viewport, .md-read-pane, .md-edit-pane .cm-scroller')) return;
  if (e.target.closest('a, button, input, select, [role="button"], .md-col-resizer, .book-nav')) return;
  toggleSidebar(false);
}, { capture: true });
$('#btn-home').onclick = () => showHome();
$('#btn-full').onclick = () => window.InkChrome.toggleFull();
$('#file-input').onchange = (e) => { openFile(e.target.files[0]); e.target.value = ''; };
const homeDropOverlay = $('#home-drop-overlay');
let homeDragDepth = 0;
addEventListener('dragenter', (e) => {
  if (!document.body.classList.contains('at-home')) return;
  if (e.dataTransfer?.types && !Array.from(e.dataTransfer.types).includes('Files')) return;
  homeDragDepth++;
  if (homeDropOverlay && !e.target.closest?.('#home-open-pop')) homeDropOverlay.hidden = false;
});
addEventListener('dragover', (e) => {
  e.preventDefault();
  if (!e.dataTransfer?.types.includes('Files')) return;
  if (document.body.classList.contains('at-home') && homeDropOverlay && !e.target.closest?.('#home-open-pop')) {
    homeDropOverlay.hidden = false;
  }
});
addEventListener('dragleave', (e) => {
  if (homeDragDepth > 0) homeDragDepth--;
  if (!e.relatedTarget || homeDragDepth <= 0) {
    homeDragDepth = 0;
    if (homeDropOverlay) homeDropOverlay.hidden = true;
  }
});
addEventListener('drop', async (e) => {
  e.preventDefault();
  if (!e.dataTransfer?.types.includes('Files')) return;
  homeDragDepth = 0;
  if (homeDropOverlay) homeDropOverlay.hidden = true;
  home.closeDropdown();
  await openDroppedEntry(e.dataTransfer);
});
addEventListener('resize', () => current?.onResize?.());
addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key.toLowerCase() === 'o') { e.preventDefault(); pickLocalFile(); }
  else if (e.key === 'F4') { e.preventDefault(); toggleSidebar(); }
  else if (e.altKey && e.key.toLowerCase() === 'l') { e.preventDefault(); showHome(); }
  else if (e.key === 'Escape' && !e.defaultPrevented && isFullscreen()) {
    if ($('.modal-bg, dialog[open], .tool-pop, #propbar:not([hidden]), .menu:not([hidden])')) return;
    if (e.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    e.preventDefault();
    toggleFullscreen();
  }
});
addEventListener('beforeunload', (e) => { if (current?.isDirty?.()) { e.preventDefault(); e.returnValue = ''; } });
addEventListener('pagehide', () => { if (current?.isDirty?.()) current.discard?.(); });

// Native context-menu entries inside this page (fallback when custom menu isn't used)
chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.target === 'offscreen-audio') return;
  if (msg.type === 'ink:showCard') { window.InkLookup.show({ mode: msg.mode, text: msg.text }); reply({ ok: true }); }
});

/* ---------------- boot ---------------- */
// Never leave the loading overlay stuck if something throws unexpectedly.
// Ignore benign browser ResizeObserver loop notifications so they aren't logged as extension errors.
addEventListener('error', (e) => {
  if (/ResizeObserver loop/i.test(e.message || '')) { e.stopImmediatePropagation(); e.preventDefault(); return; }
  loading(false); console.error(e.error || e.message);
}, true);
addEventListener('unhandledrejection', (e) => { loading(false); console.error(e.reason); toast('Error: ' + (e.reason?.message || e.reason), 'err', 6000); });
async function openFromLocation(historyMode = 'none') {
  const q = new URLSearchParams(location.search);
  const id = q.get('id');
  const file = q.get('file');
  const src = q.get('src') || '';
  if (id) {
    const m = await Library.meta(id);
    const source = m?.source || src || file || '';
    if (!hostedPdf && await openInPlace({ source, id: m?.id })) return;
    if (m) {
      const handle = await Library.getHandle(id);
      if (handle && await openFromHandle(handle, m, { historyMode })) return;
      if (m.source) return openUrl(m.source, '', { historyMode, libId: id });
      if (!file) {
        await showHome({ historyMode: 'replace' });
        return fileUnavailable(m.name);
      }
    }
  }
  if (file) return openUrl(file, src, { historyMode });
  if (current || $('#home').hidden) return showHome({ historyMode: 'none' });
  loading(false);
  home.render();
}

window.addEventListener('popstate', async (e) => {
  if (hostedPdf) return;
  const seq = ++navSeq;
  const targetIdx = Number(e.state?.navIdx);
  if (e.state?.kodabraTransient) {
    if (Number.isFinite(targetIdx) && targetIdx < curNavIdx) {
      curNavIdx = targetIdx;
      if (history.length <= 2) await showHome({ historyMode: 'replace' });
      else history.back();
      return;
    }
    if (Number.isFinite(targetIdx)) curNavIdx = targetIdx;
    history.forward();
    return;
  }
  if (Number.isFinite(targetIdx)) curNavIdx = targetIdx;
  if (seq !== navSeq) return;
  await openFromLocation('none');
});

(async () => {
  const s = await getSettings();
  configureBreaks(s);
  showReaderClock = !!s.showReaderClock;
  syncThemeWithPage = !!s.syncThemeWithPage;
  chromeAutoHideMap = s.chromeAutoHide && typeof s.chromeAutoHide === 'object' ? { ...s.chromeAutoHide } : {};
  readerTheme = normalizeTheme(s.theme);
  pageChoice = normalizePageTheme(s.pageTheme);
  syncReaderColors();
  syncFullButton();
  syncSidebarButton(!sidebarClosed());
  window.InkLookup.read = text => TTS.speakText(text);
  void TTS.init().catch(console.warn);
  speechSynthesis.getVoices();
  const q = new URLSearchParams(location.search);
  if (!hostedPdf && initialFile && !q.get('id')) {
    history.replaceState({ kodabraTransient: true, navIdx: curNavIdx }, '', location.href);
    return openFromLocation('push');
  }
  if (q.get('id')) {
    if (!hostedPdf) history.replaceState({ kodabraId: q.get('id'), navIdx: curNavIdx }, '', location.href);
    return openFromLocation('replace');
  }
  if (initialFile) return openFromLocation('none');
  if (!hostedPdf) history.replaceState({ kodabraHome: true, navIdx: curNavIdx }, '', location.href);
  await home.render();
  if (q.get('open')) {
    const clean = new URL(location.href);
    clean.searchParams.delete('open');
    if (!hostedPdf) history.replaceState({ kodabraHome: true, navIdx: curNavIdx }, '', clean.pathname + clean.search);
    home.openDropdown('file');
  } else if (q.get('addFolder')) {
    const clean = new URL(location.href);
    clean.searchParams.delete('addFolder');
    if (!hostedPdf) history.replaceState({ kodabraHome: true, navIdx: curNavIdx }, '', clean.pathname + clean.search);
    home.promptAddFolderFromPopup();
  }
})();

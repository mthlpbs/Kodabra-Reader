import { $, $$, h, icon, esc, toast, loading, Library, fileId, getSettings, setSettings, TTS, readAsDataURL, hideMenu, showMenu, modal, PAGE_THEMES, formatIconUrl, openSettingsPanel } from './util.js';
import { hyperlinkMenuItem, rememberLinksInSheet } from './web-search.js';
import { formatSourcePath } from './source-path.js';

const THEMES = ['light', 'sepia', 'parchment', 'dark', 'black'];
const normalizeTheme = (t) => (THEMES.includes(t) ? t : 'light');
const VALID_PAGE_THEMES = new Set(['adaptive', ...THEMES]);
const normalizePageTheme = (p) => (VALID_PAGE_THEMES.has(p) ? p : 'adaptive');
const ui = {
  center: $('#tb-center'), right: $('#tb-right-mode'), sidebar: $('#sidebar'), sidebarContent: $('#sidebar-content'), status: $('#statusbar'),
  propbar: $('#propbar'), view: $('#view'), title: $('#doc-title-text'), path: $('#doc-path'),
};
const BRAND_ICON = chrome.runtime.getURL('icons/icon128.png');
function setFavicon(href) {
  const next = href || BRAND_ICON;
  document.getElementById('favicon')?.remove();
  const link = document.createElement('link');
  link.id = 'favicon';
  link.rel = 'icon';
  link.type = 'image/png';
  link.href = next;
  document.head.append(link);
}
function paintTitle(text, format) {
  ui.title.textContent = text;
  setFavicon(format ? formatIconUrl(format) : '');
  document.title = format ? text + ' — Kodabra' : 'Kodabra Reader';
  if (ui.path) {
    ui.path.textContent = '';
    ui.path.removeAttribute('title');
    delete ui.path.dataset.raw;
    ui.path.hidden = true;
  }
}
if (ui.path) {
  ui.path.onclick = () => {
    const raw = ui.path.dataset.raw;
    if (!raw) return;
    navigator.clipboard?.writeText(raw).then(() => toast('Copied file path', '', 1400)).catch(() => {});
  };
}
let current = null; // active reader instance
const hostedPdf = window.top !== window;
const _initParams = new URLSearchParams(location.search);
const initialFile = _initParams.get('file');
const initialSource = _initParams.get('src') || '';

async function leavePdfHost(id) {
  const result = await chrome.runtime.sendMessage({ type: 'kodabra:leavePdfHost', id });
  if (!result?.ok) throw new Error(result?.error || 'Could not update the reader tab');
}

/* ---------------- theme ---------------- */
async function applyTheme(t) {
  const safe = normalizeTheme(t);
  document.documentElement.dataset.theme = safe;
  const btn = $('#btn-theme');
  if (!btn) return;
  btn.innerHTML = icon(safe === 'light' || safe === 'sepia' || safe === 'parchment' ? 'moon' : 'sun');
  btn.title = 'Theme: ' + safe;
}
let pageChoice = 'adaptive';
let syncThemeWithPage = false;
function applyPageTheme(choice, appTheme) {
  pageChoice = normalizePageTheme(choice);
  const resolved = pageChoice === 'adaptive' ? normalizeTheme(appTheme) : pageChoice;
  document.documentElement.dataset.page = resolved;
  document.documentElement.dataset.pageChoice = pageChoice;
}
async function chooseTheme(t) {
  await setSettings({ theme: t }); applyTheme(t); applyPageTheme(pageChoice, t); current?.onTheme?.(t);
  toast('Theme: ' + t[0].toUpperCase() + t.slice(1), '', 1200);
}
async function choosePageTheme(id) {
  const prevTheme = document.documentElement.dataset.theme || 'light';
  const nextTheme = syncThemeWithPage && id !== 'adaptive' && THEMES.includes(id) ? id : prevTheme;
  await setSettings(nextTheme !== prevTheme ? { pageTheme: id, theme: nextTheme } : { pageTheme: id });
  if (nextTheme !== prevTheme) {
    await applyTheme(nextTheme);
    current?.onTheme?.(nextTheme);
  }
  applyPageTheme(id, nextTheme);
  toast(id === 'adaptive' ? 'Pages follow the app theme' : 'Pages: ' + id[0].toUpperCase() + id.slice(1), '', 1200);
}
async function chooseSyncThemeWithPage(on) {
  syncThemeWithPage = !!on;
  const curTheme = document.documentElement.dataset.theme || 'light';
  const nextTheme = syncThemeWithPage && pageChoice !== 'adaptive' && THEMES.includes(pageChoice) ? pageChoice : curTheme;
  await setSettings(nextTheme !== curTheme
    ? { syncThemeWithPage, theme: nextTheme }
    : { syncThemeWithPage });
  if (nextTheme !== curTheme) {
    await applyTheme(nextTheme);
    applyPageTheme(pageChoice, nextTheme);
    current?.onTheme?.(nextTheme);
  }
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
  if (!full) refreshNonFullWindowState();
  if (!btn) return;
  const label = full ? 'Exit full screen' : 'Full screen';
  btn.innerHTML = icon(full ? 'full-exit' : 'full');
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.setAttribute('aria-pressed', String(full));
  btn.classList.remove('on');
}
function exitBrowserFullscreen() {
  try {
    chrome.windows?.getCurrent?.((win) => {
      if (chrome.runtime?.lastError || !win?.id) return;
      chrome.windows.update(win.id, { state: lastNonFullState || 'normal' }, () => {
        void chrome.runtime?.lastError;
        setTimeout(syncFullButton, 60);
      });
    });
  } catch { /* ignore */ }
}
async function toggleFullscreen() {
  const domFs = document.fullscreenElement || document.webkitFullscreenElement;
  if (domFs) {
    try {
      if (document.exitFullscreen) await document.exitFullscreen();
      else if (document.webkitExitFullscreen) await document.webkitExitFullscreen();
    } catch { /* ignore */ }
    setTimeout(() => {
      if (fsMedia.matches) exitBrowserFullscreen();
      syncFullButton();
    }, 40);
    syncFullButton();
    return;
  }
  if (fsMedia.matches) {
    exitBrowserFullscreen();
    return;
  }
  try {
    const req = document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }) ||
      document.documentElement.requestFullscreen?.() ||
      document.documentElement.webkitRequestFullscreen?.();
    if (req && typeof req.then === 'function') await req;
  } catch { /* ignore */ }
  finally {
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
};
chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local' || !ch.settings?.newValue) return;
  const next = ch.settings.newValue;
  syncThemeWithPage = !!next.syncThemeWithPage;
  const theme = normalizeTheme(next.theme);
  if (document.documentElement.dataset.theme !== theme) { applyTheme(theme); current?.onTheme?.(theme); }
  applyPageTheme(normalizePageTheme(next.pageTheme), theme);
});
$('#btn-theme').onclick = async () => {
  const s = await getSettings();
  chooseTheme(THEMES[(THEMES.indexOf(s.theme) + 1) % THEMES.length]);
};
$('#btn-chrome').onclick = async (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  rememberLinksInSheet(!!(await getSettings()).openLinksInSheet);
  const showFullInMenu = $('#btn-full')?.hidden !== false;
  const fs = isFullscreen();
  const hidePageColors = Boolean(current?.hideChromePageColors);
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
    hyperlinkMenuItem(),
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
  return new Promise((resolve) => {
    let leave = false;
    modal({
      title: 'Unsaved changes',
      body: h('p', {}, 'This PDF has unsaved changes. Leave anyway? Those changes will be lost.'),
      onClose: () => resolve(leave),
      actions: [
        { label: 'Stay', cls: 'ghost' },
        { label: 'Leave', cls: 'danger', run: () => { leave = true; } },
      ],
    });
  });
}

async function openBuffer(buf, name, { source, libId, handle, dirHandle, initialMode, assetBaseUrl } = {}) {
  if (!(await confirmLeave())) return;
  loading(true, 'Opening ' + name + '…');
  try {
    hideMenu(); TTS.stop();
    await current?.discard?.();
    await closeCurrent();
    const bytes = new Uint8Array(buf);
    let fmt = detect(name, bytes);
    if (!window.JSZip && (fmt === 'epub' || fmt === 'cbz-or-epub' || (fmt === 'fb2' && bytes[0] === 0x50)))
      throw new Error('Libraries not installed. Run setup.ps1 (Windows) or setup.sh in the extension folder, then reload the extension.');
    if (fmt === 'cbz-or-epub') {
      const zip = await JSZip.loadAsync(buf);
      fmt = zip.file('META-INF/container.xml') ? 'epub' : Object.keys(zip.files).some((f) => /\.fb2$/i.test(f)) ? 'fb2' : 'cbz';
    }
    const id = libId || await fileId(name, buf.byteLength, buf);
    const activeHandle = handle || (libId ? await Library.getHandle(libId) : null);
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
    const meta = await Library.put({ id, name, format: fmt, size: buf.byteLength, source: normSrc }, new Blob([buf]), activeHandle);
    const activeSource = normalizeSourceUrl(meta.source || normSrc || '');
    if (activeSource && activeSource !== meta.source) {
      Library.update(id, { source: activeSource }).catch(() => {});
    }
    $('#home').hidden = true; ui.view.hidden = false;
    document.body.classList.remove('at-home');
    paintTitle(meta.title || name, fmt, activeSource);
    const ctx = {
      buf, bytes, name, id, meta, ui, format: fmt, initialMode, dirHandle: activeDirHandle, fileHandle: activeHandle,
      assetBaseUrl: assetBaseUrl || '',
      setTitle: (t, author) => { paintTitle(t, fmt, activeSource); Library.update(id, { title: t, author }); },
      setCover: async (blobOrUrl) => {
        try {
          const url = typeof blobOrUrl === 'string' ? blobOrUrl : await readAsDataURL(blobOrUrl);
          Library.update(id, { cover: await shrinkImage(url, 240) });
        } catch { /* ignore */ }
      },
      saveProgress: (progress, extra = {}) => Library.update(id, { progress, ...extra }),
      saveDocument: async (textOrBytes, mime = 'text/markdown') => {
        const blob = textOrBytes instanceof Blob ? textOrBytes : new Blob([textOrBytes], { type: mime });
        if (activeHandle && typeof activeHandle.createWritable === 'function') {
          try {
            let perm = await activeHandle.queryPermission?.({ mode: 'readwrite' });
            if (perm !== 'granted') perm = await activeHandle.requestPermission?.({ mode: 'readwrite' });
            if (perm === 'granted') {
              const w = await activeHandle.createWritable();
              await w.write(blob);
              await w.close();
            }
          } catch (e) {
            console.warn('Could not write directly to disk handle', e);
          }
        }
        await Library.put({ id, name, format: fmt, size: blob.size, source: activeSource }, blob, activeHandle);
        return true;
      },
      toggleSidebar: (force) => toggleSidebar(force),
    };
    let mod;
    if (fmt === 'pdf') mod = await import('./pdf/pdf-app.js');
    else if (fmt === 'cbz' || fmt === 'cbr') mod = await import('./comic/comic-app.js');
    else if (fmt === 'md') mod = await import('./markdown/markdown-app.js');
    else mod = await import('./book/book-app.js');
    current = await mod.open(ctx);
    const fullBtn = $('#btn-full');
    if (fullBtn) { fullBtn.hidden = false; syncFullButton(); }
    if (hostedPdf && (libId || !source || source !== initialFile)) {
      await leavePdfHost(id);
      return;
    }
    const u = new URL(location.href);
    const cleanSourceParam = (raw) => normalizeSourceUrl(raw).replace(/&/g, '%26');
    const nextUrl = activeSource
      ? `${u.pathname}?file=${cleanSourceParam(activeSource)}&id=${encodeURIComponent(id)}`
      : `${u.pathname}?id=${encodeURIComponent(id)}`;
    history.replaceState(null, '', nextUrl);
  } catch (e) {
    console.error(e);
    toast('Could not open file: ' + (e.message || e), 'err', 6000);
    showHome();
  } finally { loading(false); }
}

async function closeCurrent() {
  try { await current?.destroy?.(); } catch (e) { console.warn(e); }
  current = null;
  for (const k of ['center', 'right', 'sidebarContent', 'status', 'propbar', 'view']) { ui[k].innerHTML = ''; }
  ui.propbar.hidden = true; ui.status.hidden = true;
  const sbBtn = $('#btn-sidebar'); if (sbBtn) sbBtn.hidden = false;
  const fullBtn = $('#btn-full'); if (fullBtn) fullBtn.hidden = true;
  ui.view.className = ''; ui.view.removeAttribute('style');
}

async function openFile(file, handle = null) {
  if (file) return openBuffer(await file.arrayBuffer(), file.name, { handle });
}

const ACCEPTED_EXTENSIONS = ['.pdf', '.epub', '.mobi', '.prc', '.azw', '.fb2', '.zip', '.txt', '.cbz', '.cbr', '.cb7', '.md'];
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

async function openFromHandle(handle, m) {
  try {
    let perm = await handle.queryPermission?.({ mode: 'read' });
    if (perm !== 'granted') perm = await handle.requestPermission?.({ mode: 'read' });
    if (perm !== 'granted') return false;
    const file = await handle.getFile();
    await openBuffer(await file.arrayBuffer(), file.name || m.name, { libId: m.id, source: m.source, handle });
    return true;
  } catch {
    return false;
  }
}

async function openUrl(url, sourceOverride = '') {
  loading(true, 'Downloading…');
  const isLocalHandoff = /^http:\/\/127\.0\.0\.1:\d+\/kodabra-(?:file|dir)\//i.test(url);
  const fetchOpts = isLocalHandoff
    ? { credentials: 'omit', cache: 'no-store' }
    : { credentials: 'include' };
  const fetchWithRetry = async () => {
    let lastErr;
    const attempts = isLocalHandoff ? 3 : 1;
    for (let i = 0; i < attempts; i++) {
      try {
        return await fetch(url, fetchOpts);
      } catch (err) {
        lastErr = err;
        if (i + 1 < attempts) await new Promise((r) => setTimeout(r, 120));
      }
    }
    if (isLocalHandoff && /^file:/i.test(sourceOverride)) {
      return await fetch(sourceOverride, { credentials: 'include' });
    }
    throw lastErr;
  };
  try {
    const res = await fetchWithRetry();
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const buf = await res.arrayBuffer();
    let name = decodeURIComponent((new URL(url).pathname.split('/').pop() || 'document').split('?')[0]) || 'document';
    const cd = res.headers.get('content-disposition');
    const m = cd && /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(cd);
    if (m) name = decodeURIComponent(m[1]);
    if (!/\.\w{2,5}$/.test(name) && /pdf/.test(res.headers.get('content-type') || '')) name += '.pdf';
    const realSource = sourceOverride || res.headers.get('x-kodabra-file-url') || (isLocalHandoff ? '' : url);
    const assetBaseUrl = res.headers.get('x-kodabra-dir-url') || '';
    await openBuffer(buf, name, { source: realSource, assetBaseUrl });
  } catch (e) {
    loading(false);
    const fileHint = (url.startsWith('file:') || /^file:/i.test(sourceOverride))
      ? ' For local files enable “Allow access to file URLs” in the extension’s details page.'
      : '';
    toast('Could not download: ' + e.message + '.' + fileHint, 'err', 8000);
    showHome();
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
async function showHome() {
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
  paintTitle('kodabra');
  toggleSidebar(false);
  const u = new URL(location.href); u.search = ''; history.replaceState(null, '', u);
  renderLibrary();
}
async function renderLibrary() {
  const lib = $('#library'); const list = await Library.list();
  lib.innerHTML = list.length ? '' : '<div class="hint">Files you open appear here so you can continue where you left off.</div>';
  for (const m of list) {
    const pct = Math.round((m.progress || 0) * 100);
    const card = h('div', { class: 'book-card', title: m.name },
      h('div', { class: 'cover', html: (m.cover ? `<img src="${m.cover}" alt="">` : `<div class="ph">${esc(m.title || m.name)}</div>`) +
        formatBadge(m.format) + (pct ? `<div class="prog"><i style="width:${pct}%"></i></div>` : '') }),
      h('div', { class: 't' }, m.title || m.name),
      h('div', { class: 'a' }, m.author || (pct ? pct + '% read' : formatSize(m.size))));
    const rm = h('button', { class: 'ib rm', title: 'Remove from library', html: icon('x'), onclick: async (e) => { e.stopPropagation(); await Library.remove(m.id); renderLibrary(); } });
    card.append(rm);
    card.onclick = async () => {
      if (await openInPlace(m)) return;
      const blob = await Library.get(m.id);
      if (blob) return openBuffer(await blob.arrayBuffer(), m.name, { libId: m.id, source: m.source });
      if (m.source) return openUrl(m.source);
      const handle = await Library.getHandle(m.id);
      if (handle && await openFromHandle(handle, m)) return;
      toast('This file is no longer stored — please open it again.', 'err');
    };
    lib.append(card);
  }
}
const formatSize = (b) => !b ? '' : b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.ceil(b / 1024) + ' KB';

/* PDFs and local TXT files with a real address reopen at that address so the address bar
   shows the file path / URL (the reader is drawn over the page there), instead of chrome-extension://. */
const placeableInPlace = (url, fmt) => {
  if (!url) return false;
  if (fmt === 'pdf') return /^(https?|file):\/\/.+\.pdf(\?|#|$)/i.test(url);
  if (fmt === 'txt') return /^file:\/\/.+\.txt(\?|#|$)/i.test(url);
  return false;
};
async function stillThere(url) {
  if (!url.startsWith('file:')) return true; // web PDFs: let the page itself report any problem
  try { const r = await fetch(url, { cache: 'no-store' }); r.body?.cancel(); return r.ok; }
  catch { return false; }
}
async function openInPlace(m) {
  if (!placeableInPlace(m.source, m.format)) return false;
  if (!(await stillThere(m.source))) return false; // moved or deleted → use the saved copy
  try {
    const r = await chrome.runtime.sendMessage({ type: 'kodabra:openInPlace', url: m.source });
    return !!r?.ok;
  } catch { return false; }
}
function formatBadge(format) {
  const url = formatIconUrl(format);
  const label = esc((format || '').toUpperCase());
  return url ? `<img class="fmt-badge" src="${url}" alt="${label}">` : `<span class="fmt">${label}</span>`;
}
$('#lib-clear').onclick = async () => { if (confirm('Remove all files from the library?')) { await Library.clear(); renderLibrary(); } };
const newMdBtn = $('#btn-new-md');
if (newMdBtn) {
  newMdBtn.onclick = () => {
    const starter = `# Untitled Document\n\nWrite Markdown on the left and read the formatted preview on the right.\n\n## Features\n\n- [x] **Read**, **Split**, and **Edit** views\n- [x] Offline LaTeX math: $E = mc^2$ and display equations\n- [ ] Offline Mermaid diagrams & resizable GFM tables\n\n$$\n\\int_{0}^{\\infty} e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}\n$$\n\n\`\`\`mermaid\nflowchart LR\n  Write[Edit Markdown] --> Parse[GFM + Math + Mermaid]\n  Parse --> Read[Live Glass Preview]\n\`\`\`\n`;
    openBuffer(new TextEncoder().encode(starter), 'Untitled.md', { initialMode: 'split' });
  };
}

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
    if (reduce) { sb.hidden = true; finish(); return; }
    sbTimer = setTimeout(() => { sb.hidden = true; finish(); }, 280);
  }
}
$('#btn-sidebar').onclick = () => toggleSidebar();
$('#btn-home').onclick = showHome;
$('#btn-full').onclick = () => window.InkChrome.toggleFull();
$('#file-input').onchange = (e) => { openFile(e.target.files[0]); e.target.value = ''; };
$('#url-form').onsubmit = (e) => { e.preventDefault(); const v = $('#url-input').value.trim(); if (v) openUrl(v); };
const drop = $('#drop');
drop.addEventListener('click', (e) => {
  if (typeof window.showOpenFilePicker === 'function') {
    e.preventDefault();
    pickLocalFile();
  }
});
addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) drop.classList.remove('over'); });
addEventListener('drop', async (e) => {
  e.preventDefault(); drop.classList.remove('over');
  const item = e.dataTransfer?.items?.[0];
  const fallbackFile = e.dataTransfer?.files?.[0];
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
        return await openBuffer(await f.arrayBuffer(), f.name, { handle: mdHandle, dirHandle: handle });
      }
      toast('No Markdown file found in dropped folder');
      return;
    } catch { /* fall through */ }
  }
  if (handle?.kind === 'file') {
    try { return await openFile(await handle.getFile(), handle); } catch { /* fall back to dropped File */ }
  }
  if (fallbackFile) openFile(fallbackFile);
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
loading(false);
(async () => {
  const s = await getSettings();
  syncThemeWithPage = !!s.syncThemeWithPage;
  const initialTheme = normalizeTheme(s.theme);
  applyTheme(initialTheme);
  applyPageTheme(normalizePageTheme(s.pageTheme), initialTheme);
  syncFullButton();
  syncSidebarButton(!sidebarClosed());
  await TTS.init();
  speechSynthesis.getVoices();
  const q = new URLSearchParams(location.search);
  const id = q.get('id');
  if (id) {
    const m = await Library.meta(id); const blob = await Library.get(id);
    if (m && blob) return openBuffer(await blob.arrayBuffer(), m.name, { libId: id, source: m.source });
    if (m?.source) return openUrl(m.source);
  }
  if (initialFile) return openUrl(initialFile, initialSource);
  renderLibrary();
  if (q.get('open')) { drop.classList.add('over'); setTimeout(() => drop.classList.remove('over'), 1500); toast('Click the box or drop a file to open it'); }
})();

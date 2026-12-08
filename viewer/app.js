import { $, $$, h, icon, esc, toast, loading, Library, fileId, getSettings, setSettings, TTS, readAsDataURL, hideMenu, showMenu, modal, PAGE_THEMES, formatIconUrl, openSettingsPopup } from './util.js';
import { hyperlinkMenuItem, rememberLinksInSheet } from './web-search.js';

const THEMES = ['light', 'sepia', 'parchment', 'dark', 'black'];
const ui = {
  center: $('#tb-center'), right: $('#tb-right-mode'), sidebar: $('#sidebar'), status: $('#statusbar'),
  propbar: $('#propbar'), view: $('#view'), title: $('#doc-title-text'),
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
  document.title = format ? text + ' — kodabra' : 'kodabra Reader';
}
let current = null; // active reader instance

/* ---------------- theme ---------------- */
async function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  const btn = $('#btn-theme');
  if (!btn) return;
  btn.innerHTML = icon(t === 'light' || t === 'sepia' || t === 'parchment' ? 'moon' : 'sun');
  btn.title = 'Theme: ' + t;
}
let pageChoice = 'adaptive';
function applyPageTheme(choice, appTheme) {
  pageChoice = choice || 'adaptive';
  const resolved = pageChoice === 'adaptive' ? (appTheme || 'light') : pageChoice;
  document.documentElement.dataset.page = resolved;
  document.documentElement.dataset.pageChoice = pageChoice;
}
async function chooseTheme(t) {
  await setSettings({ theme: t }); applyTheme(t); applyPageTheme(pageChoice, t); current?.onTheme?.(t);
  toast('Theme: ' + t[0].toUpperCase() + t.slice(1), '', 1200);
}
async function choosePageTheme(id) {
  const appTheme = document.documentElement.dataset.theme || 'light';
  await setSettings({ pageTheme: id });
  applyPageTheme(id, appTheme);
  toast(id === 'adaptive' ? 'Pages follow the app theme' : 'Pages: ' + id[0].toUpperCase() + id.slice(1), '', 1200);
}
window.InkChrome = {
  theme: () => document.documentElement.dataset.theme || 'light',
  pageTheme: () => pageChoice,
  setTheme: chooseTheme,
  setPageTheme: choosePageTheme,
  toggleFull: () => { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); },
};
chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local' || !ch.settings?.newValue) return;
  const next = ch.settings.newValue;
  const theme = next.theme || 'light';
  if (document.documentElement.dataset.theme !== theme) { applyTheme(theme); current?.onTheme?.(theme); }
  applyPageTheme(next.pageTheme || 'adaptive', theme);
});
$('#btn-theme').onclick = async () => {
  const s = await getSettings();
  chooseTheme(THEMES[(THEMES.indexOf(s.theme) + 1) % THEMES.length]);
};
$('#btn-chrome').onclick = async (e) => {
  const r = e.currentTarget.getBoundingClientRect();
  rememberLinksInSheet(!!(await getSettings()).openLinksInSheet);
  const fs = !!document.fullscreenElement;
  showMenu(r.left, r.bottom + 6, [
    { heading: 'Page colors' },
    { label: 'Page colors', segments: PAGE_THEMES, current: window.InkChrome.pageTheme(), run: (id) => choosePageTheme(id) },
    { heading: 'View' },
    { icon: 'full', label: fs ? 'Exit full screen' : 'Full screen', run: () => window.InkChrome.toggleFull() },
    hyperlinkMenuItem(),
    '-',
    { icon: 'settings', label: 'Settings', run: () => openSettingsPopup() },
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

async function openBuffer(buf, name, { source, libId } = {}) {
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
    const meta = await Library.put({ id, name, format: fmt, size: buf.byteLength, source: source || '' }, new Blob([buf]));
    $('#home').hidden = true; ui.view.hidden = false;
    document.body.classList.remove('at-home');
    paintTitle(meta.title || name, fmt);
    const ctx = {
      buf, bytes, name, id, meta, ui, format: fmt,
      setTitle: (t, author) => { paintTitle(t, fmt); Library.update(id, { title: t, author }); },
      setCover: async (blobOrUrl) => {
        try {
          const url = typeof blobOrUrl === 'string' ? blobOrUrl : await readAsDataURL(blobOrUrl);
          Library.update(id, { cover: await shrinkImage(url, 240) });
        } catch { /* ignore */ }
      },
      saveProgress: (progress, extra = {}) => Library.update(id, { progress, ...extra }),
      toggleSidebar: (force) => toggleSidebar(force),
    };
    let mod;
    if (fmt === 'pdf') mod = await import('./pdf/pdf-app.js');
    else if (fmt === 'cbz' || fmt === 'cbr') mod = await import('./comic/comic-app.js');
    else mod = await import('./book/book-app.js');
    current = await mod.open(ctx);
    const u = new URL(location.href);
    u.searchParams.set('id', id); if (!source) u.searchParams.delete('file');
    history.replaceState(null, '', u);
  } catch (e) {
    console.error(e);
    toast('Could not open file: ' + (e.message || e), 'err', 6000);
    showHome();
  } finally { loading(false); }
}

async function closeCurrent() {
  try { await current?.destroy?.(); } catch (e) { console.warn(e); }
  current = null;
  for (const k of ['center', 'right', 'sidebar', 'status', 'propbar', 'view']) { ui[k].innerHTML = ''; }
  ui.propbar.hidden = true; ui.status.hidden = true;
  ui.view.className = ''; ui.view.removeAttribute('style');
}

async function openFile(file) { if (file) openBuffer(await file.arrayBuffer(), file.name); }

async function openUrl(url) {
  loading(true, 'Downloading…');
  try {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const buf = await res.arrayBuffer();
    let name = decodeURIComponent((new URL(url).pathname.split('/').pop() || 'document').split('?')[0]) || 'document';
    const cd = res.headers.get('content-disposition');
    const m = cd && /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(cd);
    if (m) name = decodeURIComponent(m[1]);
    if (!/\.\w{2,5}$/.test(name) && /pdf/.test(res.headers.get('content-type') || '')) name += '.pdf';
    await openBuffer(buf, name, { source: url });
  } catch (e) {
    loading(false);
    const fileHint = url.startsWith('file:') ? ' For local files enable “Allow access to file URLs” in the extension’s details page.' : '';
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
      const blob = await Library.get(m.id);
      if (blob) openBuffer(await blob.arrayBuffer(), m.name, { libId: m.id, source: m.source });
      else if (m.source) openUrl(m.source);
      else toast('This file is no longer stored — please open it again.', 'err');
    };
    lib.append(card);
  }
}
const formatSize = (b) => !b ? '' : b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.ceil(b / 1024) + ' KB';
function formatBadge(format) {
  const url = formatIconUrl(format);
  const label = esc((format || '').toUpperCase());
  return url ? `<img class="fmt-badge" src="${url}" alt="${label}">` : `<span class="fmt">${label}</span>`;
}
$('#lib-clear').onclick = async () => { if (confirm('Remove all files from the library?')) { await Library.clear(); renderLibrary(); } };

/* ---------------- chrome ---------------- */
let sbTimer = 0;
function sidebarClosed() { const sb = $('#sidebar'); return sb.hidden || sb.classList.contains('collapsed'); }
function toggleSidebar(force) {
  const sb = $('#sidebar');
  const open = force != null ? !!force : sidebarClosed();
  clearTimeout(sbTimer);
  $('#btn-sidebar').classList.toggle('on', open);
  const finish = () => { current?.onResize?.(); if (open) current?.onSidebarShow?.(); };
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (open) {
    sb.hidden = false;
    sb.classList.add('collapsed');
    if (reduce) { sb.classList.remove('collapsed'); finish(); return; }
    void sb.offsetWidth;
    sb.classList.remove('collapsed');
    sbTimer = setTimeout(finish, 280);
  } else {
    if (sb.hidden) return;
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
addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) drop.classList.remove('over'); });
addEventListener('drop', (e) => {
  e.preventDefault(); drop.classList.remove('over');
  const f = e.dataTransfer.files[0];
  if (f && !current?.onDropFile?.(f)) openFile(f);
});
addEventListener('resize', () => current?.onResize?.());
addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key.toLowerCase() === 'o') { e.preventDefault(); $('#file-input').click(); }
  else if (e.key === 'F4') { e.preventDefault(); toggleSidebar(); }
  else if (e.altKey && e.key.toLowerCase() === 'l') { e.preventDefault(); showHome(); }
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
  applyTheme(s.theme || 'light');
  applyPageTheme(s.pageTheme || 'adaptive', s.theme || 'light');
  await TTS.init();
  speechSynthesis.getVoices();
  const q = location.search;
  const fi = q.indexOf('file=');
  if (fi >= 0) {
    let f = q.slice(fi + 5);
    try { if (/^(https?|file)%3A/i.test(f)) f = decodeURIComponent(f); } catch { /* keep raw */ }
    return openUrl(f);
  }
  const id = new URLSearchParams(q).get('id');
  if (id) {
    const m = await Library.meta(id); const blob = await Library.get(id);
    if (m && blob) return openBuffer(await blob.arrayBuffer(), m.name, { libId: id, source: m.source });
  }
  renderLibrary();
  if (new URLSearchParams(q).get('open')) { drop.classList.add('over'); setTimeout(() => drop.classList.remove('over'), 1500); toast('Click the box or drop a file to open it'); }
})();

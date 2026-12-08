// A floating search sheet. Each open uses the default size for that kind of search.

import { getSettings } from '../shared/settings.js';
import { activeEngine, searchUrl } from '../shared/search.js';

const icon = (n) => `<svg><use href="#i-${n}"/></svg>`;
const box = { x: 0, y: 0, w: 0.3, h: 0.7 };
let frameRule = false;
let pinned = false;

function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }

function note(msg) {
  const host = document.getElementById('toasts');
  if (!host) return;
  const t = document.createElement('div');
  t.className = 'toast err';
  t.textContent = msg;
  host.append(t);
  setTimeout(() => t.remove(), 4600);
}

async function allowFrame() {
  if (frameRule || !chrome.declarativeNetRequest?.updateSessionRules) return;
  const tab = await chrome.tabs.getCurrent();
  const tabId = tab?.id || (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id;
  if (!tabId) return;
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [1],
    addRules: [{
      id: 1,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        responseHeaders: [
          { header: 'x-frame-options', operation: 'remove' },
          { header: 'content-security-policy', operation: 'remove' },
          { header: 'content-security-policy-report-only', operation: 'remove' },
        ],
      },
      condition: { tabIds: [tabId], resourceTypes: ['sub_frame'] },
    }],
  });
  frameRule = true;
}

// The size of the search sheet in the reader: wide enough for Google's bar, tall enough for the results.
const PANEL_W = 486;
const PANEL_H = 818;
let lensShot = null;

function defaultBox() {
  const vw = innerWidth;
  const vh = innerHeight;
  const w = Math.min(PANEL_W, vw - 24);
  const h = Math.min(PANEL_H, vh - 24);
  return { w: w / vw, h: h / vh, x: (vw - w - 12) / vw, y: Math.max(8, (vh - h) / 2) / vh };
}

function place(root) {
  const vw = innerWidth;
  const vh = innerHeight;
  const w = clamp(box.w * vw, 280, vw - 16);
  const h = clamp(box.h * vh, 360, vh - 16);
  root.style.width = Math.round(w) + 'px';
  root.style.height = Math.round(h) + 'px';
  root.style.left = Math.round(clamp(box.x * vw, 8, Math.max(8, vw - w - 8))) + 'px';
  root.style.top = Math.round(clamp(box.y * vh, 8, Math.max(8, vh - h - 8))) + 'px';
}

function remember(root) {
  const r = root.getBoundingClientRect();
  box.x = r.left / innerWidth;
  box.y = r.top / innerHeight;
  box.w = r.width / innerWidth;
  box.h = r.height / innerHeight;
}

function track(root, handle, move) {
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button')) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = root.getBoundingClientRect();
    const start = { left: rect.left, top: rect.top, width: rect.width, height: rect.height, x: e.clientX, y: e.clientY };
    root.classList.add('ws-move');
    const go = (ev) => move(ev, start);
    const stop = () => {
      root.classList.remove('ws-move');
      removeEventListener('pointermove', go);
      removeEventListener('pointerup', stop);
      remember(root);
    };
    addEventListener('pointermove', go);
    addEventListener('pointerup', stop);
  });
}

function setPin(root, on) {
  pinned = on;
  root.classList.toggle('pinned', on);
  const pin = root.querySelector('#ws-pin');
  pin.classList.toggle('on', on);
  pin.title = on ? 'Unpin from this tab' : 'Pin to this tab';
  pin.setAttribute('aria-label', pin.title);
  pin.setAttribute('aria-pressed', on ? 'true' : 'false');
}

function limits() {
  return { w: 280, h: 360 };
}

function frameFor(root) {
  const frame = root.querySelector('iframe');
  frame.removeAttribute('name');
  frame.removeAttribute('srcdoc');
  frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-same-origin allow-downloads');
  return frame;
}

function panel() {
  let root = document.getElementById('websearch');
  if (root) return root;
  root = document.createElement('section');
  root.id = 'websearch';
  root.hidden = true;
  root.innerHTML = `
    <iframe class="ws-frame" title="Web search" referrerpolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-same-origin allow-downloads"></iframe>
    <div class="ws-drag"></div>
    <div class="ws-capsule">
      <button type="button" class="ib" id="ws-pin" title="Pin to this tab" aria-label="Pin to this tab" aria-pressed="false">${icon('pin')}</button>
      <button type="button" class="ib" id="ws-max" title="Move to new tab" aria-label="Move to new tab">${icon('full')}</button>
      <button type="button" class="ib" id="ws-exit" title="Close" aria-label="Close">${icon('x')}</button>
    </div>
    <div class="ws-e"></div><div class="ws-s"></div><div class="ws-se"></div>`;
  document.body.append(root);
  root.querySelector('#ws-pin').onclick = () => setPin(root, !pinned);
  root.querySelector('#ws-exit').onclick = () => closeSearch();
  root.querySelector('#ws-max').onclick = () => {
    const url = root.dataset.tab;
    if (url && url.startsWith('https://')) chrome.tabs.create({ url });
    else if (lensShot) openLensTab(lensShot);
  };
  track(root, root.querySelector('.ws-drag'), (ev, start) => {
    root.style.left = Math.round(clamp(start.left + ev.clientX - start.x, 8, innerWidth - start.width - 8)) + 'px';
    root.style.top = Math.round(clamp(start.top + ev.clientY - start.y, 8, innerHeight - start.height - 8)) + 'px';
  });
  track(root, root.querySelector('.ws-e'), (ev, start) => {
    const min = limits();
    root.style.width = Math.round(clamp(start.width + ev.clientX - start.x, min.w, innerWidth - start.left - 8)) + 'px';
  });
  track(root, root.querySelector('.ws-s'), (ev, start) => {
    const min = limits();
    root.style.height = Math.round(clamp(start.height + ev.clientY - start.y, min.h, innerHeight - start.top - 8)) + 'px';
  });
  track(root, root.querySelector('.ws-se'), (ev, start) => {
    const min = limits();
    root.style.width = Math.round(clamp(start.width + ev.clientX - start.x, min.w, innerWidth - start.left - 8)) + 'px';
    root.style.height = Math.round(clamp(start.height + ev.clientY - start.y, min.h, innerHeight - start.top - 8)) + 'px';
  });
  addEventListener('resize', () => { if (!root.hidden) place(root); });
  return root;
}

function show(mode, pageUrl) {
  const root = panel();
  root.dataset.mode = mode;
  root.dataset.tab = pageUrl;
  Object.assign(box, defaultBox());
  if (mode !== 'lens') lensStatus(root, false);
  root.hidden = false;
  place(root);
  return root;
}

export function closeSearch() {
  const root = document.getElementById('websearch');
  if (!root) return;
  setPin(root, false);
  lensStatus(root, false);
  root.hidden = true;
  const frame = root.querySelector('iframe');
  if (frame) {
    frame.removeAttribute('srcdoc');
    frame.src = 'about:blank';
  }
}

export async function searchWeb(text) {
  const q = String(text || '').trim();
  if (!q) return;
  const engine = activeEngine(await getSettings());
  return openWebPage(searchUrl(engine, q), searchUrl(engine, q, { embed: false }));
}

/** Open an address in the same phone-sized sheet as Search the web. */
export async function openWebPage(url, tabUrl) {
  const page = String(url || '');
  if (!page.startsWith('https://')) return;
  const menu = document.getElementById('ctx-menu');
  if (menu) menu.hidden = true;
  try { await allowFrame(); } catch { /* the results still load when the site allows framing */ }
  const tab = String(tabUrl || page);
  const root = show('web', tab.startsWith('https://') ? tab : page);
  frameFor(root).src = page;
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read the page image.'));
    img.src = src;
  });
}

async function capture(rect) {
  const root = document.getElementById('websearch');
  const open = root && !root.hidden;
  if (open) root.hidden = true;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const data = await chrome.tabs.captureVisibleTab({ format: 'png' });
  const img = await loadImage(data);
  const sx = img.width / innerWidth;
  const sy = img.height / innerHeight;
  const dw = Math.max(1, Math.round(rect.w * sx));
  const dh = Math.max(1, Math.round(rect.h * sy));
  const canvas = document.createElement('canvas');
  canvas.width = dw;
  canvas.height = dh;
  canvas.getContext('2d').drawImage(img, rect.x * sx, rect.y * sy, dw, dh, 0, 0, dw, dh);
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.92));
  return { blob, w: dw, h: dh };
}

function blobToData(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function openLensTab(shot) {
  const data = await blobToData(shot.blob);
  await chrome.storage.session.set({ lensShot: { data, w: shot.w, h: shot.h } });
  await chrome.tabs.create({ url: chrome.runtime.getURL('viewer/lens-tab.html') });
}

function lensStatus(root, on) {
  let el = root.querySelector('.ws-loading');
  if (!el) {
    el = document.createElement('div');
    el.className = 'ws-loading';
    el.innerHTML = `<div class="spinner"></div><p>Opening Google Lens…</p>`;
    root.append(el);
  }
  el.hidden = !on;
}

function lensForm(doc, shot) {
  const form = doc.createElement('form');
  form.method = 'POST';
  form.enctype = 'multipart/form-data';
  form.action = `https://lens.google.com/v3/upload?ep=ccm&s=&st=${Date.now()}`;
  form.style.cssText = 'position:absolute;left:-9999px;top:0;width:1px;height:1px;overflow:hidden';
  const file = doc.createElement('input');
  file.type = 'file';
  file.name = 'encoded_image';
  const data = new DataTransfer();
  data.items.add(new File([shot.blob], 'image.jpg', { type: 'image/jpeg' }));
  file.files = data.files;
  const dim = doc.createElement('input');
  dim.type = 'hidden';
  dim.name = 'processed_image_dimensions';
  dim.value = `${shot.w},${shot.h}`;
  form.append(file, dim);
  doc.body.append(form);
  setTimeout(() => form.submit(), 0);
}

function openLens(shot) {
  lensShot = shot;
  const root = show('lens', '');
  lensStatus(root, true);
  const frame = root.querySelector('iframe');
  frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-same-origin allow-downloads');
  const arrived = () => {
    frame.addEventListener('load', function onResult() {
      try {
        const href = frame.contentWindow.location.href;
        if (href === 'about:srcdoc' || href === 'about:blank') return;
      } catch { /* the Lens page is open */ }
      frame.removeEventListener('load', onResult);
      lensStatus(root, false);
    });
  };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      frame.removeEventListener('load', onLoad);
      reject(new Error('Google Lens could not open that selection.'));
    }, 5000);
    function onLoad() {
      if (!frame.getAttribute('srcdoc')) return;
      let doc = null;
      try {
        if (frame.contentWindow.location.href !== 'about:srcdoc') return;
        doc = frame.contentDocument;
      } catch { return; }
      if (!doc?.body) return;
      frame.removeEventListener('load', onLoad);
      clearTimeout(timer);
      try {
        arrived();
        lensForm(doc, shot);
        resolve();
      } catch (err) {
        reject(err);
      }
    }
    frame.addEventListener('load', onLoad);
    frame.srcdoc = `<!doctype html><html><body style="margin:0;background:#0c0c0e"></body></html>`;
  });
}

export function startLens() {
  document.getElementById('lens-pick')?.remove();
  const menu = document.getElementById('ctx-menu');
  if (menu) menu.hidden = true;
  const pick = document.createElement('div');
  pick.id = 'lens-pick';
  pick.innerHTML = `<div class="lens-hint">Drag to select text</div><button type="button" class="ib" title="Close" aria-label="Close">${icon('x')}</button>`;
  document.body.append(pick);
  const cancel = () => pick.remove();
  pick.querySelector('button').onclick = (e) => { e.stopPropagation(); cancel(); };
  let sx = 0;
  let sy = 0;
  let boxEl = null;
  let drag = false;
  pick.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    drag = true;
    sx = e.clientX;
    sy = e.clientY;
    boxEl = document.createElement('div');
    boxEl.className = 'lens-box';
    pick.append(boxEl);
    pick.setPointerCapture(e.pointerId);
  });
  pick.addEventListener('pointermove', (e) => {
    if (!drag || !boxEl) return;
    boxEl.style.left = Math.min(sx, e.clientX) + 'px';
    boxEl.style.top = Math.min(sy, e.clientY) + 'px';
    boxEl.style.width = Math.abs(e.clientX - sx) + 'px';
    boxEl.style.height = Math.abs(e.clientY - sy) + 'px';
  });
  pick.addEventListener('pointerup', async (e) => {
    if (!drag) return;
    drag = false;
    const rect = {
      x: Math.min(sx, e.clientX),
      y: Math.min(sy, e.clientY),
      w: Math.abs(e.clientX - sx),
      h: Math.abs(e.clientY - sy),
    };
    cancel();
    if (rect.w < 12 || rect.h < 12) return;
    try {
      await allowFrame();
      const shot = await capture(rect);
      if (!shot.blob) throw new Error('Google Lens could not open that selection.');
      await openLens(shot);
    } catch (err) {
      note(err?.message || 'Google Lens could not open that selection.');
    }
  });
}

addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const pick = document.getElementById('lens-pick');
  if (pick) { pick.remove(); e.preventDefault(); return; }
  if (pinned) return;
  const root = document.getElementById('websearch');
  if (!root || root.hidden) return;
  e.preventDefault();
  closeSearch();
});

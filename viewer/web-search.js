// A floating search sheet. Google Lens reopens at the last size chosen in the reader or on a website.

import { getSettings, setSettings } from '../shared/settings.js';
import { activeEngine, searchUrl } from '../shared/search.js';
import { enablePageShield } from '../lib/shield/network.js';

const icon = (n) => `<svg><use href="#i-${n}"/></svg>`;
let customBox = null;
let frameRule = false;
let pinned = false;
let linksInSheet = false;

export function linksOpenInSheet() { return linksInSheet; }
export function rememberLinksInSheet(on) { linksInSheet = !!on; }

getSettings().then((s) => { linksInSheet = !!s.openLinksInSheet; }).catch(() => {});
chrome.storage?.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) linksInSheet = !!changes.settings.newValue?.openLinksInSheet;
});

/** More-menu toggle. Off until the reader is asked to open links in this sheet. */
export function hyperlinkMenuItem() {
  return {
    icon: 'globe',
    label: 'Open hyperlinks in web popup',
    on: linksInSheet,
    stay: true,
    run: (on) => {
      rememberLinksInSheet(on);
      setSettings({ openLinksInSheet: on });
    },
  };
}

function warmShield() {
  chrome.runtime.sendMessage({ type: 'shield:warm' }).catch(() => {});
}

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
const deviceWidths = { desktop: 1280, tablet: 768, phone: 390 };
const PANEL_H = 818;
const LENS_KEY = 'lensPopupBox';
const BALL_KEY = 'lensBallPos';
const BALL = 36;
let lensShot = null;
let lensBox = null;
let ballFrom = null;
let ballPos = null;

function validLensBox(b) {
  if (!b) return null;
  const box = { x: +b.x, y: +b.y, w: +b.w, h: +b.h };
  if (![box.x, box.y, box.w, box.h].every(Number.isFinite)) return null;
  if (box.w < 280 || box.h < 320) return null;
  return box;
}
function validBallPos(b) {
  if (!b || !Number.isFinite(+b.x) || !Number.isFinite(+b.y)) return null;
  return { x: +b.x, y: +b.y };
}
const lensBoxReady = chrome.storage?.local.get([LENS_KEY, BALL_KEY]).then((v) => {
  lensBox = validLensBox(v[LENS_KEY]);
  ballPos = validBallPos(v[BALL_KEY]);
}).catch(() => {});
chrome.storage?.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  const root = document.getElementById('websearch');
  if (root?.classList.contains('ws-move')) return;
  if (changes[LENS_KEY]) lensBox = validLensBox(changes[LENS_KEY].newValue);
  if (changes[BALL_KEY]) ballPos = validBallPos(changes[BALL_KEY].newValue);
});

function saveLensBox() {
  if (!lensBox) return;
  chrome.storage?.local.set({ [LENS_KEY]: lensBox });
}

function headerBottom() {
  const bar = document.getElementById('topbar');
  // Reserve the header even while auto-hide slides it offscreen.
  return bar ? bar.offsetTop + bar.offsetHeight : 0;
}

function ballPoint() {
  if (ballPos) {
    return {
      x: clamp(ballPos.x, 8, innerWidth - BALL - 8),
      y: clamp(ballPos.y, 8, innerHeight - BALL - 8),
    };
  }
  // Keep the circle above the page controls in the bottom-right corner.
  return {
    x: Math.max(8, innerWidth - BALL - 16),
    y: Math.max(8, innerHeight - BALL - 72),
  };
}

function applyLensBox(root, box) {
  const top = headerBottom() + 8;
  const available = Math.max(1, innerHeight - top - 8);
  const w = Math.round(clamp(box.w, 280, innerWidth - 16));
  const h = Math.round(clamp(box.h, 320, available));
  root.style.width = w + 'px';
  root.style.height = h + 'px';
  root.style.left = Math.round(clamp(box.x, 8, innerWidth - w - 8)) + 'px';
  root.style.top = Math.round(clamp(box.y, top, innerHeight - h - 8)) + 'px';
  root.style.borderRadius = '18px';
}

function setLensBall(root, on) {
  const btn = root.querySelector('#ws-min');
  if (!root || root.classList.contains('ws-ball') === on) return;
  if (on) {
    const r = root.getBoundingClientRect();
    ballFrom = { x: r.left, y: r.top, w: r.width, h: r.height };
    root.classList.add('ws-ball');
    const p = ballPoint();
    root.style.left = p.x + 'px';
    root.style.top = p.y + 'px';
    root.style.width = BALL + 'px';
    root.style.height = BALL + 'px';
    root.style.borderRadius = '999px';
  } else {
    root.classList.remove('ws-ball');
    applyLensBox(root, ballFrom || lensBox || { x: 12, y: headerBottom() + 8, w: 720, h: 640 });
    ballFrom = null;
  }
  if (btn) {
    btn.title = on ? 'Restore Google Lens' : 'Minimize';
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
}

function dragBall(root, e) {
  if (!root.classList.contains('ws-ball') || e.button !== 0 || !e.isPrimary) return;
  e.preventDefault();
  e.stopPropagation();
  const origin = root.getBoundingClientRect();
  const startX = e.clientX;
  const startY = e.clientY;
  let moved = false;
  const move = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
    moved = true;
    root.classList.add('ws-move');
    const x = clamp(origin.left + ev.clientX - startX, 8, innerWidth - BALL - 8);
    const y = clamp(origin.top + ev.clientY - startY, 8, innerHeight - BALL - 8);
    root.style.left = x + 'px';
    root.style.top = y + 'px';
    ballPos = { x, y };
  };
  const stop = () => {
    root.classList.remove('ws-move');
    removeEventListener('pointermove', move);
    removeEventListener('pointerup', stop);
    if (moved) chrome.storage?.local.set({ [BALL_KEY]: ballPos });
    else setLensBall(root, false);
  };
  addEventListener('pointermove', move);
  addEventListener('pointerup', stop);
}

function place(root) {
  if (root.classList.contains('ws-move')) return;
  if (root.classList.contains('ws-ball')) {
    const p = ballPoint();
    root.style.left = p.x + 'px';
    root.style.top = p.y + 'px';
    root.style.width = BALL + 'px';
    root.style.height = BALL + 'px';
    return;
  }
  const vw = innerWidth;
  const vh = innerHeight;
  const top = headerBottom() + 8;
  const available = Math.max(1, vh - top - 8);
  const lens = root.dataset.mode === 'lens';
  if (lens && lensBox && (root.dataset.device || 'auto') === 'auto') {
    applyLensBox(root, lensBox);
    return;
  }
  const deviceWidth = deviceWidths[root.dataset.device];
  const width = deviceWidth ? deviceWidth + 2 : customBox ? customBox.w * vw :
    Math.min(lens ? Math.max(720, vw * 0.89) : PANEL_W, vw - 24);
  const height = customBox ? customBox.h * vh :
    (lens ? available - 26 : Math.min(PANEL_H, available - 8));
  const w = Math.round(clamp(width, 280, vw - 16));
  const h = Math.round(clamp(height, 320, available));
  const x = customBox ? customBox.x * vw : vw - w - 12;
  const y = customBox ? customBox.y * vh : lens ? top + 6 : (vh - h) / 2;
  root.style.width = w + 'px';
  root.style.height = h + 'px';
  root.style.left = Math.round(clamp(x, 8, vw - w - 8)) + 'px';
  root.style.top = Math.round(clamp(y, top, vh - h - 8)) + 'px';
}

function remember(root) {
  const r = root.getBoundingClientRect();
  if (root.dataset.mode === 'lens') {
    if (root.classList.contains('ws-ball')) return;
    lensBox = { x: r.left, y: r.top, w: r.width, h: r.height };
    return;
  }
  customBox = { x: r.left / innerWidth, y: r.top / innerHeight,
    w: r.width / innerWidth, h: r.height / innerHeight };
}

function setDevice(root, device) {
  root.dataset.device = device;
  const picker = root.querySelector('#ws-device');
  picker.classList.toggle('on', device !== 'auto');
  picker.innerHTML = icon('device-' + device);
  for (const item of root.querySelectorAll('#ws-layouts button')) {
    const selected = item.dataset.layout === device;
    item.setAttribute('aria-checked', String(selected));
    if (selected) {
      picker.title = 'Device layout · ' + item.textContent.trim();
      picker.setAttribute('aria-label', picker.title);
    }
  }
}

function bindLayouts(root) {
  const picker = root.querySelector('#ws-device');
  const menu = root.querySelector('#ws-layouts');
  const items = [...menu.querySelectorAll('button')];
  function close(focus = false) {
    menu.hidden = true;
    picker.setAttribute('aria-expanded', 'false');
    if (focus) picker.focus({preventScroll:true});
  }
  function open() {
    menu.hidden = false;
    picker.setAttribute('aria-expanded', 'true');
    menu.querySelector('[aria-checked=true]').focus({preventScroll:true});
  }
  picker.onclick = () => menu.hidden ? open() : close(true);
  picker.onkeydown = e => {
    if (!['ArrowDown','ArrowUp'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    open();
  };
  menu.onkeydown = e => {
    e.stopPropagation();
    const index = items.indexOf(document.activeElement);
    const next = {ArrowDown:index+1, ArrowUp:index-1, Home:0, End:items.length-1}[e.key];
    if (e.key === 'Escape') close(true);
    if (next != null) {
      e.preventDefault();
      items[(next + items.length) % items.length].focus();
    }
  };
  for (const item of items) item.onclick = () => {
    setDevice(root, item.dataset.layout);
    customBox = null;
    place(root);
    fitDevice(root);
    close(true);
  };
  const outside = e => {
    if (!menu.hidden && !menu.contains(e.target) && !picker.contains(e.target)) close();
  };
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('focusin', outside, true);
  window.addEventListener('blur', () => close());
  return close;
}

// Keep the actual layout viewport at the selected width on smaller screens.
// Scaling the existing frame preserves page navigation and submitted Lens images.
function fitDevice(root) {
  const viewport = root.querySelector('.ws-viewport');
  const width = deviceWidths[root.dataset.device];
  const scale = width && viewport.clientWidth ? Math.min(1, viewport.clientWidth / width) : 1;
  const frame = viewport.querySelector('iframe');
  frame.style.width = width ? width + 'px' : '100%';
  frame.style.height = 100 / scale + '%';
  frame.style.transform = scale === 1 ? '' : 'scale(' + scale + ')';
}

function track(root, handle, direction) {
  handle.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0 || e.target.closest('button,select,label')) return;
    e.preventDefault();
    e.stopPropagation();
    const start = root.getBoundingClientRect();
    const events = new AbortController();
    const options = { signal: events.signal };
    handle.setPointerCapture(e.pointerId);
    root.classList.add('ws-move');
    const stop = () => {
      events.abort();
      root.classList.remove('ws-move');
      if (root.dataset.mode === 'lens') saveLensBox();
    };
    handle.addEventListener('lostpointercapture', stop, options);
    handle.addEventListener('pointercancel', stop, options);
    handle.addEventListener('pointerup', stop, options);
    window.addEventListener('blur', stop, options);
    handle.addEventListener('pointermove', ev => {
      if (ev.pointerId !== e.pointerId) return;
      const dx = ev.clientX - e.clientX, dy = ev.clientY - e.clientY;
      const minTop = headerBottom() + 8;
      let { left, right, top, bottom } = start;
      if (!direction) {
        left = clamp(left + dx, 8, innerWidth - start.width - 8);
        top = clamp(top + dy, minTop, innerHeight - start.height - 8);
        right = left + start.width;
        bottom = top + start.height;
      } else {
        const minW = Math.min(280, start.width), minH = Math.min(320, start.height);
        if (direction.includes('w')) left = clamp(left + dx, 8, right - minW);
        if (direction.includes('e')) right = clamp(right + dx, left + minW, innerWidth - 8);
        if (direction.includes('n')) top = clamp(top + dy, minTop, bottom - minH);
        if (direction.includes('s')) bottom = clamp(bottom + dy, top + minH, innerHeight - 8);
        if (right - left !== start.width && root.dataset.device !== 'auto') setDevice(root, 'auto');
      }
      Object.assign(root.style, { left: left + 'px', top: top + 'px',
        width: right - left + 'px', height: bottom - top + 'px' });
      remember(root);
    }, options);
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

function frameFor(root) {
  const frame = root.querySelector('iframe');
  frame.name = 'kodabra-search';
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
    <div class="ws-edge" hidden role="progressbar" aria-label="Loading page"></div>
    <div class="ws-drag" role="group" aria-label="Browser controls">
    <div class="ws-capsule ws-nav">
      <button type="button" class="ib off" id="ws-back" title="Back" aria-label="Back">${icon('left')}</button>
      <button type="button" class="ib off" id="ws-fwd" title="Forward" aria-label="Forward">${icon('right')}</button>
      <button type="button" class="ib" id="ws-reload" title="Refresh" aria-label="Refresh">${icon('rotate')}</button>
    </div>
    <span class="ws-grip" aria-hidden="true"></span>
    <div class="ws-capsule">
      <button type="button" class="ib" id="ws-device" aria-haspopup="menu" aria-expanded="false" aria-controls="ws-layouts"></button>
      <button type="button" class="ib" id="ws-pin" title="Pin to this tab" aria-label="Pin to this tab" aria-pressed="false">${icon('pin')}</button>
      <button type="button" class="ib" id="ws-max" title="Move to new tab" aria-label="Move to new tab">${icon('external')}</button>
      <button type="button" class="ib" id="ws-min" title="Minimize" aria-label="Minimize" aria-pressed="false" hidden>${icon('minimize')}</button>
      <button type="button" class="ib" id="ws-exit" title="Close" aria-label="Close">${icon('x')}</button>
    </div>
    </div>
    <div id="ws-layouts" role="menu" aria-label="Device layout" hidden>
      ${['auto', ...Object.keys(deviceWidths)].map(device => `
        <button type="button" role="menuitemradio" tabindex="-1" data-layout="${device}">
          ${icon('device-' + device)}${device[0].toUpperCase() + device.slice(1)}${icon('check')}
        </button>`).join('')}
    </div>
    <div class="ws-viewport">
      <iframe class="ws-frame" title="Web search" referrerpolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-same-origin allow-downloads"></iframe>
    </div>
    <button type="button" class="ws-ball-mark" aria-label="Restore Google Lens">${icon('lens')}</button>`;
  document.body.append(root);
  const frame = root.querySelector('iframe');
  root.querySelector('#ws-back').onclick = () => driveFrame('back');
  root.querySelector('#ws-fwd').onclick = () => driveFrame('forward');
  root.querySelector('#ws-reload').onclick = () => driveFrame('reload');
  frame.addEventListener('load', () => {
    driveFrame('query');
    const src = frame.src || '';
    if (src && src !== 'about:blank') setPageLoading(false);
  });
  root.querySelector('#ws-pin').onclick = () => setPin(root, !pinned);
  root.querySelector('#ws-min').onclick = () => setLensBall(root, !root.classList.contains('ws-ball'));
  root.querySelector('.ws-ball-mark').addEventListener('pointerdown', (e) => dragBall(root, e));
  root.querySelector('#ws-exit').onclick = () => closeSearch();
  root.querySelector('#ws-max').onclick = () => {
    const url = root.dataset.tab;
    if (url && /^https?:\/\//i.test(url)) chrome.tabs.create({ url });
    else if (lensShot) openLensTab(lensShot);
  };
  track(root, root.querySelector('.ws-drag'));
  for (const side of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
    const handle = document.createElement('div');
    handle.className = 'ws-resize ws-' + side;
    root.append(handle);
    track(root, handle, side);
  }
  root.closeLayouts = bindLayouts(root);
  new ResizeObserver(() => fitDevice(root)).observe(root.querySelector('.ws-viewport'));
  const reflow = () => { if (!root.hidden) place(root); };
  addEventListener('resize', reflow);
  document.addEventListener('fullscreenchange', reflow);
  const header = document.getElementById('topbar');
  if (header) new ResizeObserver(reflow).observe(header);
  new MutationObserver(reflow).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  return root;
}

function show(mode, pageUrl) {
  const root = panel();
  root.closeLayouts();
  root.classList.remove('ws-ball');
  root.style.borderRadius = '';
  ballFrom = null;
  setDevice(root, 'auto');
  root.dataset.mode = mode;
  root.dataset.tab = pageUrl;
  customBox = null;
  const min = root.querySelector('#ws-min');
  if (min) min.hidden = mode !== 'lens';
  if (mode !== 'lens') lensStatus(root, false);
  root.hidden = false;
  place(root);
  fitDevice(root);
  return root;
}

let loadTimer = 0;
function setPageLoading(on) {
  const root = document.getElementById('websearch');
  const edge = root?.querySelector('.ws-edge');
  if (!edge) return;
  clearTimeout(loadTimer);
  edge.hidden = !on;
  if (on) loadTimer = setTimeout(() => setPageLoading(false), 12000);
}

function paintNav(root, back, forward) {
  const backBtn = root.querySelector('#ws-back');
  const fwdBtn = root.querySelector('#ws-fwd');
  if (backBtn) backBtn.classList.toggle('off', !back);
  if (fwdBtn) fwdBtn.classList.toggle('off', !forward);
}

function resetNav(root) {
  paintNav(root, false, false);
}

// The sheet cannot touch a cross-origin page directly. Run history in that
// frame from the click, which still counts as the user's gesture.
async function driveFrame(command) {
  const root = document.getElementById('websearch');
  const frame = root?.querySelector('iframe');
  if (command === 'back' || command === 'forward' || command === 'reload') setPageLoading(true);
  let ran = false;
  try {
    const tab = await chrome.tabs.getCurrent();
    if (tab?.id && chrome.scripting?.executeScript) {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        world: 'MAIN',
        injectImmediately: true,
        args: [command],
        func: (command) => {
          const origin = location.ancestorOrigins && location.ancestorOrigins[0];
          if (!origin || origin.indexOf('chrome-extension://') !== 0) return null;
          if (location.protocol === 'about:') return null;
          try {
            if (command === 'back') history.back();
            else if (command === 'forward') history.forward();
            else if (command === 'reload') location.reload();
          } catch { /* this frame has nowhere to go */ }
          let back = false;
          let forward = false;
          try {
            if (navigation) {
              back = !!navigation.canGoBack;
              forward = !!navigation.canGoForward;
            }
          } catch { /* leave both dim */ }
          return { back, forward };
        },
      });
      const state = results?.map((item) => item.result).find((item) => item && typeof item.back === 'boolean');
      if (state) {
        ran = true;
        if (root && command === 'query') paintNav(root, state.back, state.forward);
        if (command === 'back' || command === 'forward') setTimeout(() => driveFrame('query'), 300);
      }
    }
  } catch { /* the frame listener below is the fallback */ }
  if (!ran) {
    try { frame?.contentWindow?.postMessage({ source: 'kodabra-sheet', type: command }, '*'); } catch { /* the frame is gone */ }
  }
}

export function closeSearch() {
  const root = document.getElementById('websearch');
  if (!root) return;
  root.closeLayouts();
  root.classList.remove('ws-ball', 'ws-move');
  root.style.borderRadius = '';
  ballFrom = null;
  setPin(root, false);
  resetNav(root);
  setPageLoading(false);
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
  const page = searchUrl(engine, q, { embed: false });
  return openWebPage(page, page);
}

/** Open an address in the same phone-sized sheet as Search the web. */
export async function openWebPage(url, tabUrl) {
  const page = String(url || '');
  if (!/^https?:\/\//i.test(page)) return;
  const frameUrl = page.replace(/^http:\/\//i, 'https://');
  const menu = document.getElementById('ctx-menu');
  if (menu) menu.hidden = true;
  warmShield();
  try {
    await Promise.all([
      allowFrame(),
      enablePageShield(),
      chrome.runtime.sendMessage({ type: 'ink:popupCookies', url: frameUrl }),
    ]);
  } catch { /* the page still loads when framing or blocking is unavailable */ }
  const tab = String(tabUrl || page);
  const tabPage = /^https?:\/\//i.test(tab) ? tab : frameUrl;
  const root = show('web', tabPage);
  resetNav(root);
  setPageLoading(true);
  frameFor(root).src = frameUrl;
}

addEventListener('message', (e) => {
  const data = e.data;
  if (!data || data.source !== 'kodabra-frame') return;
  const root = document.getElementById('websearch');
  const frame = root?.querySelector('iframe');
  if (!frame || e.source !== frame.contentWindow) return;
  if (data.type === 'loading') { setPageLoading(true); return; }
  if (data.type !== 'nav') return;
  paintNav(root, !!data.back, !!data.forward);
});

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not read the page image.'));
    img.src = src;
  });
}

async function captureCanvas(rect, hideSearch) {
  const root = document.getElementById('websearch');
  const open = root && !root.hidden;
  if (open && hideSearch) root.hidden = true;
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
  return canvas;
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

async function openLens(shot) {
  const cookies = chrome.runtime.sendMessage({ type: 'ink:popupCookies', url: 'https://lens.google.com/' }).catch(() => {});
  await lensBoxReady;
  lensShot = shot;
  const root = show('lens', '');
  lensStatus(root, true);
  const frame = root.querySelector('iframe');
  frame.name = 'kodabra-search';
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
        cookies.then(() => {
          lensForm(doc, shot);
          resolve();
        }).catch(reject);
      } catch (err) {
        reject(err);
      }
    }
    frame.addEventListener('load', onLoad);
    frame.srcdoc = `<!doctype html><html><body style="margin:0;background:#0c0c0e"></body></html>`;
  });
}

export async function searchLensArea(canvas) {
  try {
    await allowFrame();
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) throw new Error('Google Lens could not open that selection.');
    await openLens({ blob, w: canvas.width, h: canvas.height });
  } catch (err) {
    note(err?.message || 'Could not open Google Lens.');
  }
}

export function startLens() {
  pickArea('Drag to search with Google Lens', async rect => {
    await searchLensArea(await captureCanvas(rect, true));
  });
}

export function selectImageArea(onCapture, start) {
  const open = () => pickArea('Drag to copy an area · Esc to cancel', async (rect, x, y) => {
    await onCapture(rect, x, y, (bounds = rect) => captureCanvas(bounds, false));
  }, true, start);
  if (!start) return open();
  // Leave clicks on the document so native double-click and word selection work.
  // Only capture the pointer once this is a real drag.
  const pending = new AbortController();
  const options = { capture: true, signal: pending.signal };
  const cancel = () => pending.abort();
  window.addEventListener('pointermove', e => {
    if (e.pointerId !== start.pointerId || Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) < 4) return;
    cancel();
    if (e.buttons & 1) open();
  }, options);
  window.addEventListener('pointerup', cancel, options);
  window.addEventListener('pointercancel', cancel, options);
  window.addEventListener('blur', cancel, options);
  window.addEventListener('keydown', e => { if (e.key === 'Escape') cancel(); }, options);
}

function pickArea(hint, finish, copyArea = false, start) {
  document.getElementById('lens-pick')?.remove();
  const menu = document.getElementById('ctx-menu');
  if (menu) menu.hidden = true;
  const pick = document.createElement('div');
  pick.id = 'lens-pick';
  pick.classList.toggle('copy-area', copyArea);
  pick.innerHTML = `<div class="lens-hint">${hint}</div><button type="button" class="ib" title="Close" aria-label="Close">${icon('x')}</button>`;
  document.body.append(pick);
  const cancel = () => pick.remove();
  if (start) pick.querySelectorAll('button, .lens-hint').forEach(el => el.remove());
  else pick.querySelector('button').onclick = (e) => { e.stopPropagation(); cancel(); };
  let sx = 0;
  let sy = 0;
  let boxEl = null;
  let drag = false;
  function begin(e) {
    if (e.button !== 0 || drag || e.target.closest('button')) return;
    drag = true;
    sx = e.clientX;
    sy = e.clientY;
    boxEl = document.createElement('div');
    boxEl.className = 'lens-box';
    boxEl.hidden = true;
    pick.append(boxEl);
    pick.setPointerCapture(e.pointerId);
  }
  pick.addEventListener('pointerdown', begin);
  if (start) begin(start);
  pick.addEventListener('pointermove', (e) => {
    if (!drag || !boxEl) return;
    boxEl.hidden = false;
    boxEl.style.left = Math.min(sx, e.clientX) + 'px';
    boxEl.style.top = Math.min(sy, e.clientY) + 'px';
    boxEl.style.width = Math.abs(e.clientX - sx) + 'px';
    boxEl.style.height = Math.abs(e.clientY - sy) + 'px';
  });
  pick.addEventListener('pointercancel', cancel);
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
      await finish(rect, e.clientX, e.clientY);
    } catch (err) {
      note(err?.message || 'Could not capture that area.');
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
  if (root.classList.contains('ws-ball')) { setLensBall(root, false); return; }
  closeSearch();
});

if (globalThis.InkLookup) globalThis.InkLookup.search = (text) => searchWeb(text);

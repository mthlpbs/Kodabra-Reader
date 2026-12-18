import { openInkwellDb as idb } from '../shared/folders.js';
import { clearSpeech, speechRanges } from './speech-highlight.js';
// Shared viewer utilities
import { getSettings, setSettings, kvGet, kvSet } from '../shared/settings.js';
import { cachedEleven, getElevenKey, listVoices, synthesize, relatedVoices, voiceLabel, getSubscription, listSpeechModels, isFreePlan, voicesForPlan, creditsLabel, creditsLeft, limitReason, creditCost, resetDue } from '../shared/eleven.js';
import { searchWeb, startLens } from './web-search.js';
export { startLens };
export { getSettings, setSettings, kvGet, kvSet };

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const icon = (n) => `<svg><use href="#i-${n}"/></svg>`;
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * Smoothly crossfade/slide text changes on a single-line header or status element.
 * Handles Empty -> Text, Text -> Empty, and Text A -> Text B while respecting reduced motion.
 */
export function setSmoothText(el, text) {
  if (!el) return;
  const next = String(text ?? '').trim();
  const prev = el.dataset.smoothVal ?? el.textContent ?? '';
  if (prev === next && el.hidden === !next) return;
  el.dataset.smoothVal = next;

  if (el._smoothAnim) {
    el._smoothAnim.cancel();
    el._smoothAnim = null;
  }

  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced || typeof el.animate !== 'function') {
    el.textContent = next;
    el.hidden = !next;
    return;
  }

  const easeOut = 'cubic-bezier(0.22, 1, 0.36, 1)';
  if (!next) {
    if (el.hidden) {
      el.textContent = '';
      return;
    }
    const anim = el.animate(
      [{ opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(-3px)' }],
      { duration: 160, easing: 'ease-out' }
    );
    el._smoothAnim = anim;
    anim.onfinish = () => {
      if (el._smoothAnim === anim) el._smoothAnim = null;
      if (el.dataset.smoothVal === '') {
        el.textContent = '';
        el.hidden = true;
      }
    };
    return;
  }

  if (el.hidden || !prev) {
    el.textContent = next;
    el.hidden = false;
    const anim = el.animate(
      [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'translateY(0)' }],
      { duration: 220, easing: easeOut }
    );
    el._smoothAnim = anim;
    anim.onfinish = () => {
      if (el._smoothAnim === anim) el._smoothAnim = null;
    };
    return;
  }

  const outAnim = el.animate(
    [{ opacity: 1, transform: 'translateY(0)' }, { opacity: 0, transform: 'translateY(-3px)' }],
    { duration: 95, easing: 'ease-out' }
  );
  el._smoothAnim = outAnim;
  outAnim.onfinish = () => {
    if (el.dataset.smoothVal !== next) return;
    el.textContent = next;
    el.hidden = false;
    const inAnim = el.animate(
      [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'translateY(0)' }],
      { duration: 190, easing: easeOut }
    );
    el._smoothAnim = inAnim;
    inAnim.onfinish = () => {
      if (el._smoothAnim === inAnim) el._smoothAnim = null;
    };
  };
}

/**
 * Attach a floating `.tool-pop` glass info card that opens when hovering/focusing `anchorEl`,
 * matching paint/shapes/Appearance popover styling with caret arrow and leave hysteresis.
 */
export function attachHeaderHoverCard(anchorEl, renderFn) {
  if (!anchorEl) return { refresh() {}, hide() {}, destroy() {} };
  let pop = null;
  let leaveTimer = 0;

  const cancelLeave = () => {
    clearTimeout(leaveTimer);
    leaveTimer = 0;
  };
  const hide = () => {
    cancelLeave();
    pop?.remove();
    pop = null;
  };
  const populate = () => {
    if (!pop || !anchorEl.isConnected) return false;
    const content = renderFn?.();
    const list = Array.isArray(content) ? content.filter(Boolean) : content ? [content] : [];
    if (!list.length) return false;
    pop.replaceChildren(...list);
    placeAnchoredPop(pop, anchorEl);
    return true;
  };
  const show = () => {
    cancelLeave();
    if (!anchorEl.isConnected || anchorEl.hidden) return;
    if (!pop) {
      pop = h('section', { class: 'tool-pop header-info-pop', role: 'tooltip' });
      pop.addEventListener('pointerenter', cancelLeave);
      pop.addEventListener('pointerleave', scheduleHide);
      document.body.append(pop);
    }
    if (!populate()) {
      hide();
      return;
    }
  };
  const scheduleHide = () => {
    cancelLeave();
    leaveTimer = setTimeout(hide, 140);
  };
  const onFocusIn = () => {
    if (anchorEl.matches?.(':focus-visible')) show();
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape' && pop) {
      hide();
    }
  };
  const onResize = () => {
    if (pop?.isConnected) placeAnchoredPop(pop, anchorEl);
  };

  anchorEl.addEventListener('pointerenter', show);
  anchorEl.addEventListener('pointerleave', scheduleHide);
  anchorEl.addEventListener('focusin', onFocusIn);
  anchorEl.addEventListener('focusout', scheduleHide);
  addEventListener('keydown', onKeyDown, true);
  addEventListener('resize', onResize);

  return {
    refresh() {
      if (!pop?.isConnected) return;
      if (!populate()) hide();
    },
    hide,
    destroy() {
      hide();
      anchorEl.removeEventListener('pointerenter', show);
      anchorEl.removeEventListener('pointerleave', scheduleHide);
      anchorEl.removeEventListener('focusin', onFocusIn);
      anchorEl.removeEventListener('focusout', scheduleHide);
      removeEventListener('keydown', onKeyDown, true);
      removeEventListener('resize', onResize);
    },
  };
}

/** Format badges shipped in icons/formats. */
const FORMAT_ICONS = new Set(['pdf', 'epub', 'mobi', 'fb2', 'cbz', 'cbr', 'md', 'txt']);
export function formatIconUrl(format) {
  const key = String(format || '').toLowerCase();
  return FORMAT_ICONS.has(key) ? chrome.runtime.getURL(`icons/formats/${key}.png`) : '';
}

export async function openSettingsPanel() {
  const existing = $('#reader-settings');
  if (existing) return;
  const opener = $('#topbar button[title="More"]:not([hidden])');
  const panel = h('dialog', { id: 'reader-settings', 'aria-labelledby': 'reader-settings-title' });
  const content = h('div', { class: 'reader-settings-content' });
  const close = ib('x', 'Close settings', () => panel.close(), { autofocus: true, 'aria-label': 'Close settings' });
  panel.append(h('header', {}, h('h2', { id: 'reader-settings-title' }, 'Settings'), close), content);
  panel.addEventListener('keydown', (event) => { if (event.key !== 'Escape') event.stopPropagation(); });
  panel.addEventListener('click', (event) => { if (event.target === panel) panel.close(); });
  panel.addEventListener('close', () => { panel.remove(); opener?.focus(); }, { once: true });
  document.body.append(panel);
  panel.showModal();
  try {
    const [response, { initSettings }] = await Promise.all([
      fetch(chrome.runtime.getURL('popup/popup.html')),
      import('../popup/popup.js'),
    ]);
    if (!response.ok) throw new Error('Settings could not load');
    const markup = new DOMParser().parseFromString(await response.text(), 'text/html');
    if (!panel.isConnected) return;
    const root = content.attachShadow({ mode: 'open' });
    const sheet = markup.querySelector('style').textContent
      .replaceAll(':root', '.settings-panel')
      .replace(/\[data-theme=([^\]]+)\]\s+body\s*\{/g, '[data-theme=$1].settings-panel{')
      .replace(/\bbody\s*\{/g, '.settings-panel{') +
      '\n.settings-panel{width:100%;max-height:none;min-height:100%;background:transparent;color:var(--fg);}';
    const curTheme = document.documentElement.dataset.theme || 'light';
    const wrapper = h('div', { class: 'settings-panel', 'data-theme': curTheme }, markup.querySelector('main'));
    root.append(h('style', {}, sheet), wrapper);
    await initSettings(root, wrapper);
  } catch {
    content.textContent = 'Settings could not load. Close and reopen the panel to try again.';
  }
}
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null) el.append(c.nodeType ? c : document.createTextNode(c));
  return el;
}
export const ib = (name, title, onclick, extra = {}) => h('button', { class: 'ib', title, onclick, html: icon(name), ...extra });

/** Anchor a fixed `.tool-pop` popover under (or above) a trigger element, matching `#propbar.pop`. */
export function placeAnchoredPop(pop, anchorEl) {
  if (!pop || !anchorEl) return;
  const r = anchorEl.getBoundingClientRect();
  if (!r || (!r.width && !r.height)) return;
  const W = pop.offsetWidth;
  const H = pop.offsetHeight;
  const M = 10;
  const x = clamp(r.left + r.width / 2 - W / 2, M, Math.max(M, innerWidth - W - M));
  let y = r.bottom + 10;
  let up = false;
  if (y + H > innerHeight - M && r.top - 10 - H > M) {
    y = r.top - 10 - H;
    up = true;
  }
  pop.style.left = Math.round(x) + 'px';
  pop.style.top = Math.round(Math.max(M, y)) + 'px';
  pop.style.setProperty('--ax', clamp(r.left + r.width / 2 - x, 18, W - 18) + 'px');
  pop.classList.toggle('up', up);
}

/** Sidebar find control: search field, clear, and previous / next. */
export function findBar({ id, value = '', onSubmit, onClear, onPrev, onNext }) {
  const input = h('input', {
    class: 'find-input', id, type: 'text', placeholder: '', value,
    'aria-label': 'Search', autocomplete: 'off', spellcheck: 'false',
  });
  const clearBtn = h('button', {
    class: 'find-clear', type: 'button', title: 'Clear', 'aria-label': 'Clear search',
    hidden: !value, html: icon('x'),
    onclick: () => {
      input.value = '';
      clearBtn.hidden = true;
      onClear?.();
      queueMicrotask(() => document.getElementById(id)?.focus());
    },
  });
  input.addEventListener('input', () => { clearBtn.hidden = !input.value; });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === 'Escape' && input.value) { e.preventDefault(); clearBtn.click(); return; }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    onSubmit?.(input.value, e.shiftKey);
  });
  const step = (name, title, run) => h('button', { class: 'find-step', type: 'button', title, 'aria-label': title, html: icon(name), onclick: run });
  return h('div', { class: 'find-bar' },
    h('div', { class: 'find-field' }, h('span', { class: 'find-glass', 'aria-hidden': 'true', html: icon('search') }), input, clearBtn),
    step('up', 'Previous match', onPrev),
    step('down', 'Next match', onNext));
}

/** Previous stays off on the first match. Next stays off on the last. No wrap. */
export function paintFindSteps(root, cur, count) {
  const steps = $$('.find-step', root);
  if (steps.length < 2) return;
  steps[0].disabled = cur <= 0;
  steps[1].disabled = count < 1 || cur >= count - 1;
}

/** Bring the active sidebar hit into view in the results list. */
export function revealFindResult(scroller, index) {
  $$('.search-res', scroller)[index]?.scrollIntoView({ block: 'nearest' });
}

export function toast(msg, type = '', ms = 2600) {
  const t = h('div', { class: 'toast ' + type }, msg);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), ms);
}
export function loading(on, text = 'Opening file…', { filename = '', download = false } = {}) {
  const overlay = $('#loading');
  const progress = $('#loading-progress');
  const detail = $('#loading-detail');
  const file = $('#loading-file');
  delete document.documentElement.dataset.openingDocument;
  overlay.hidden = !on;
  $('#loading-text').textContent = text;
  file.textContent = filename;
  file.hidden = !filename;
  $('#loading-transfer').hidden = !download;
  progress.removeAttribute('value');
  detail.hidden = true;
  detail.textContent = '';
}

export function showDownloadProgress(received, total) {
  const progress = $('#loading-progress');
  const detail = $('#loading-detail');
  if (total > 0) {
    progress.max = total;
    progress.value = received;
    detail.textContent = Math.floor(received / total * 100) + '%';
  } else {
    progress.removeAttribute('value');
    detail.textContent = received ? (received / 1048576).toFixed(1) + ' MB received' : '';
  }
  detail.hidden = !detail.textContent;
}

export function modal({ title, body, actions = [], onClose, width }) {
  const bg = h('div', { class: 'modal-bg' });
  const m = h('div', { class: 'modal' });
  if (width) m.style.width = `min(${width}px, calc(100vw - 32px))`;
  const close = () => {
    if (m.inert) return;
    removeEventListener('keydown', esck, true);
    bg.remove();
    onClose?.();
  };
  m.append(h('h3', {}, title), h('div', { class: 'mb' }, body));
  const f = h('div', { class: 'mf' });
  for (const a of actions) f.append(h('button', { class: 'btn ' + (a.cls || ''), onclick: async () => { if ((await a.run?.()) !== false) close(); } }, a.label));
  if (actions.length) m.append(f);
  bg.append(m);
  bg.addEventListener('mousedown', (e) => { if (e.target === bg) close(); });
  const esck = (e) => { if (e.key === 'Escape') close(); };
  addEventListener('keydown', esck, true);
  $('#modal-root').append(bg);
  return { close, el: m };
}
export function prompt(title, value = '', { multiline = false, placeholder = '' } = {}) {
  return new Promise((res) => {
    const inp = multiline ? h('textarea', { class: 'inp', rows: 4, style: 'width:100%', placeholder }) : h('input', { class: 'inp', style: 'width:100%', placeholder });
    inp.value = value;
    let done = false;
    const m = modal({ title, body: inp, onClose: () => !done && res(null), actions: [
      { label: 'Cancel', cls: 'ghost' },
      { label: 'OK', cls: 'primary', run: () => { done = true; res(inp.value); } },
    ] });
    setTimeout(() => inp.focus(), 30);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !multiline) { done = true; res(inp.value); m.close(); } });
  });
}

/* ---------- context menu ---------- */
export const APP_THEMES = [
  { id: 'light', label: 'Light', swatch: '#ffffff' },
  { id: 'sepia', label: 'Sepia', swatch: '#ece2cd' },
  { id: 'parchment', label: 'Parchment', swatch: '#f6efe0' },
  { id: 'dark', label: 'Dark', swatch: '#383838' },
  { id: 'black', label: 'Black', swatch: '#111113' },
];
export const PAGE_THEMES = [
  { id: 'adaptive', label: 'Adaptive', swatch: 'linear-gradient(90deg,#ffffff 50%,#16161a 50%)' },
  { id: 'light', label: 'Light', swatch: '#ffffff' },
  { id: 'sepia', label: 'Sepia', swatch: '#d7b98a' },
  { id: 'parchment', label: 'Parchment', swatch: '#f6efe0' },
  { id: 'dark', label: 'Dark', swatch: '#3c3c44' },
  { id: 'black', label: 'Black', swatch: '#111113' },
];

let activeFlyout;

function closeMenuFlyout() {
  if (!activeFlyout) return;
  const { panel, trigger, leaveTimer } = activeFlyout;
  activeFlyout = null;
  clearTimeout(leaveTimer);
  trigger.setAttribute('aria-expanded', 'false');
  panel.hidden = true;
}

function menuFlyoutTrigger(menu, entry, run) {
  const panel = $('#ctx-submenu');
  const trigger = h('button', { class: 'menu-item menu-flyout-trigger', type: 'button', 'aria-expanded': 'false',
    'aria-haspopup': 'menu', 'aria-controls': panel.id,
    html: `${icon(entry.icon || 'more')}<span>${esc(entry.label)}</span><span class="menu-flyout-caret" aria-hidden="true">${icon('right')}</span>` });
  const cancelLeave = () => {
    if (activeFlyout?.trigger === trigger) clearTimeout(activeFlyout.leaveTimer);
  };
  const leave = () => {
    if (activeFlyout?.trigger !== trigger || panel.contains(document.activeElement)) return;
    cancelLeave();
    activeFlyout.leaveTimer = setTimeout(closeMenuFlyout, 180);
  };
  const open = (focus = false) => {
    cancelLeave();
    if (activeFlyout?.trigger !== trigger) {
      closeMenuFlyout();
      activeFlyout = { panel, trigger };
      panel.replaceChildren(...entry.items.map(choice => h('button', {
        type: 'button', role: 'menuitem', tabindex: '-1', onclick: () => run(choice.run),
      }, choice.label)));
      panel.setAttribute('aria-label', entry.label);
      panel.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');

      const margin = 6, gap = 4;
      const right = menu.offsetLeft + menu.offsetWidth + gap;
      const left = menu.offsetLeft - gap - panel.offsetWidth;
      const flip = right + panel.offsetWidth > innerWidth - margin && (left >= margin || menu.offsetLeft > innerWidth - right);
      const x = Math.min(Math.max(margin, flip ? left : right), Math.max(margin, innerWidth - panel.offsetWidth - margin));
      const y = Math.min(Math.max(margin, trigger.getBoundingClientRect().top - panel.clientTop - 5),
        Math.max(margin, innerHeight - panel.offsetHeight - margin));
      panel.style.left = `${Math.round(x)}px`;
      panel.style.top = `${Math.round(y)}px`;
      panel.onpointerenter = cancelLeave;
      panel.onpointerleave = leave;
      panel.onfocusout = (e) => { if (!panel.contains(e.relatedTarget) && e.relatedTarget !== trigger) closeMenuFlyout(); };
      panel.onkeydown = (e) => {
        const options = [...panel.children];
        const index = options.indexOf(document.activeElement);
        if (e.key === 'Escape' || e.key === 'ArrowLeft') {
          closeMenuFlyout();
          trigger.focus();
        } else if (e.key === 'ArrowDown') options[(index + 1) % options.length]?.focus();
        else if (e.key === 'ArrowUp') options[(index + options.length - 1) % options.length]?.focus();
        else if (e.key === 'Home') options[0]?.focus();
        else if (e.key === 'End') options.at(-1)?.focus();
        else return;
        e.preventDefault();
        e.stopPropagation();
      };
    }
    if (focus) panel.firstElementChild?.focus();
  };
  trigger.onpointerenter = (e) => { if (e.pointerType !== 'touch') open(); };
  trigger.onpointerleave = leave;
  trigger.onclick = (e) => open(e.detail === 0);
  trigger.onkeydown = (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    e.stopPropagation();
    open(true);
  };
  return trigger;
}

export function showMenu(x, y, items) {
  const m = $('#ctx-menu');
  closeMenuFlyout();
  m.className = 'menu';
  // remember the text selection so menu actions (highlight, translate…) still see it after the click
  const sel = getSelection();
  const saved = sel.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0).cloneRange() : null;
  const run = (fn, ...args) => {
    hideMenu();
    if (saved) { const s = getSelection(); if (s.isCollapsed) { s.removeAllRanges(); s.addRange(saved); } }
    fn(...args);
  };
  m.innerHTML = '';
  for (const it of items) {
    if (it === '-') { m.append(h('hr')); continue; }
    if (it.node) { m.append(it.node); continue; }
    if (it.heading) { m.append(h('div', { class: 'menu-h' }, it.heading)); continue; }
    if (it.items) {
      m.append(menuFlyoutTrigger(m, it, run));
      continue;
    }
    if (it.colors) {
      const row = h('div', { class: 'colors' });
      if (it.label) row.append(h('span', { class: 'colors-lbl' }, it.label));
      for (const c of it.colors) row.append(h('button', { class: 'menu-sw' + (c.value === it.current ? ' on' : ''), title: c.name, style: `--c:${c.value}`, onclick: () => run(it.run, c.value) }));
      m.append(row); continue;
    }
    if (it.segments) {
      const wrap = h('div', { class: 'menu-seg-wrap' });
      const row = h('div', { class: 'menu-seg' + (it.segments.length > 4 ? ' page-colors' : ''), role: 'radiogroup', 'aria-label': it.label || 'Theme' });
      for (const opt of it.segments) {
        const b = h('button', { type: 'button', class: opt.id === it.current ? 'on' : '', role: 'radio', 'aria-checked': opt.id === it.current ? 'true' : 'false', title: opt.label });
        b.append(h('i', { class: 'sw', style: `background:${opt.swatch}` }), opt.label);
        b.onclick = () => {
          if (b.classList.contains('on')) return;
          for (const x of row.children) { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', x === b ? 'true' : 'false'); }
          it.run(opt.id);
        };
        row.append(b);
      }
      wrap.append(row);
      if (it.toggle) {
        const cb = h('input', { type: 'checkbox' });
        cb.checked = !!it.toggle.checked;
        cb.onchange = () => it.toggle.onChange?.(cb.checked);
        wrap.append(h('label', { class: 'menu-seg-check' }, cb, h('span', {}, it.toggle.label)));
      }
      if (it.note) wrap.append(h('div', { class: 'menu-note' }, it.note));
      m.append(wrap); continue;
    }
    const label = it.sub ? `<span class="mi">${esc(it.label)}<small>${esc(it.sub)}</small></span>` : `<span>${esc(it.label)}</span>`;
    const button = h('button', { class: 'menu-item' + (it.danger ? ' danger' : ''), title: it.title || '', html: `${icon(it.icon || 'more')}${label}${it.on ? `<span class="tick">${icon('check')}</span>` : ''}${it.kbd ? `<kbd>${it.kbd}</kbd>` : ''}` });
    button.disabled = !!it.disabled;
    button.onclick = () => {
      if (!it.stay) { run(it.run); return; }
      it.on = !it.on;
      button.querySelector('.tick')?.remove();
      if (it.on) {
        const tick = document.createElement('span');
        tick.className = 'tick';
        tick.innerHTML = icon('check');
        const kbd = button.querySelector('kbd');
        if (kbd) button.insertBefore(tick, kbd);
        else button.append(tick);
      }
      it.run(it.on);
    };
    m.append(button);
  }
  // open exactly at the pointer; flip left / up when it would leave the window
  m.hidden = false;
  m.style.left = '0px'; m.style.top = '0px';
  const w = m.offsetWidth, hh = m.offsetHeight, M = 6;
  let left = x, top = y, ox = 'left', oy = 'top';
  if (left + w > innerWidth - M) { left = Math.max(M, x - w); ox = 'right'; }
  if (top + hh > innerHeight - M) { top = Math.max(M, y - hh); oy = 'bottom'; }
  const bounds = m.querySelector('.pdf-text-menu')?.selectionBounds;
  if (bounds) {
    const gap = 10;
    left = clamp(bounds.left, M, innerWidth - w - M);
    if (bounds.bottom + gap + hh <= innerHeight - M) top = bounds.bottom + gap;
    else if (bounds.top - gap - hh >= M) top = bounds.top - gap - hh;
    else {
      top = clamp(y - hh / 2, M, innerHeight - hh - M);
      left = bounds.right + gap + w <= innerWidth - M ? bounds.right + gap : Math.max(M, bounds.left - gap - w);
    }
  }
  m.style.left = Math.round(left) + 'px'; m.style.top = Math.round(top) + 'px';
  m.style.transformOrigin = `${oy} ${ox}`;
  m.style.animation = 'none'; void m.offsetWidth; m.style.animation = '';
}
function forwardWheelToUnderneath(e) {
  if (e.ctrlKey || e.metaKey) return;
  const under = document.elementFromPoint(e.clientX, e.clientY);
  if (!under) return;
  const scroller = under.closest?.('.pdf-scroll, .book-viewport.scroll, .book-viewport.paged.fixed-layout, .md-read-pane, .md-edit-pane .cm-scroller');
  if (scroller) {
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? (scroller.clientHeight || 600) : 1;
    scroller.scrollBy({ left: e.deltaX * unit, top: e.deltaY * unit });
    return;
  }
  if (under.closest?.('.book-wrap')) {
    under.dispatchEvent(new WheelEvent('wheel', {
      deltaX: e.deltaX, deltaY: e.deltaY, deltaZ: e.deltaZ, deltaMode: e.deltaMode,
      clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey,
      bubbles: true, cancelable: true,
    }));
  }
}

export function hideMenu() {
  const m = $('#ctx-menu');
  const sub = $('#ctx-submenu');
  const active = document.activeElement;
  const fromMenu = Boolean(active && ((m && m.contains(active)) || (sub && sub.contains(active))));
  closeMenuFlyout();
  if (m) m.hidden = true;
  if (fromMenu || active === document.body) {
    document.querySelector('.pdf-scroll, .book-viewport, .md-read-pane')?.focus?.({ preventScroll: true });
  }
}
for (const m of document.querySelectorAll('#ctx-menu, #ctx-submenu')) {
  // Preserve the page selection while still allowing edits in menu fields.
  m.addEventListener('mousedown', (e) => { if (!e.target.closest('input, select, textarea')) e.preventDefault(); });
  m.addEventListener('pointerdown', (e) => e.stopPropagation());
  m.addEventListener('contextmenu', (e) => e.preventDefault());
}
$('#ctx-menu')?.addEventListener('scroll', closeMenuFlyout);
const menuFloat = (e) => e.target.closest?.('#ctx-menu, #ctx-submenu, .cp-float, .ls-menu, .size-float');
addEventListener('pointerdown', (e) => { if (!menuFloat(e)) hideMenu(); }, true);
addEventListener('keydown', (e) => { if (e.key === 'Escape') hideMenu(); });
addEventListener('blur', hideMenu);
addEventListener('resize', hideMenu);
addEventListener('scroll', (e) => { if (menuFloat(e) || document.getElementById('ctx-menu')?.dataset.hold) return; hideMenu(); }, true);
addEventListener('wheel', (e) => {
  const m = document.getElementById('ctx-menu');
  const floatEl = menuFloat(e);
  if (!floatEl) {
    if (m && !m.hidden) hideMenu();
    return;
  }
  if (!m || m.hidden) return;
  const canScroll = floatEl.scrollHeight > floatEl.clientHeight + 1 && (
    (e.deltaY < 0 && floatEl.scrollTop > 0) ||
    (e.deltaY > 0 && floatEl.scrollTop + floatEl.clientHeight < floatEl.scrollHeight - 1)
  );
  if (canScroll) return;
  const overCtx = floatEl.matches('#ctx-menu, #ctx-submenu');
  hideMenu();
  if (overCtx) forwardWheelToUnderneath(e);
}, { capture: true, passive: true });

export const HL_COLORS = [
  { name: 'Yellow', value: '#ffd400' }, { name: 'Green', value: '#5fd068' }, { name: 'Blue', value: '#4dabf7' },
  { name: 'Pink', value: '#f783ac' }, { name: 'Orange', value: '#ff922b' }, { name: 'Purple', value: '#b197fc' },
];

/** Standard selection actions used by PDF / book context menus */
export function selectionMenu(text, rect, extra = []) {
  return [
    ...extra,
    ...(extra.length ? ['-'] : []),
    { icon: 'speak', label: 'Read aloud', run: () => TTS.speakText(text) },
    ...(window.InkLookup.singleWord(text) ? [{ icon: 'book', label: 'Dictionary', run: () => window.InkLookup.show({ mode: 'dictionary', text, rect }) }] : []),
    { icon: 'globe', label: 'Translate', run: () => window.InkLookup.show({ mode: 'translate', text, rect }) },
    '-',
    { icon: 'copy', label: 'Copy', kbd: 'Ctrl+C', run: () => navigator.clipboard.writeText(text) },
    { icon: 'search', label: 'Search the web', run: () => searchWeb(text) },
  ];
}

/* ---------- settings: see shared/settings.js (local, mirrored to sync) ---------- */

/* ---------- IndexedDB library links and reading metadata ---------- */
const META = 'meta', HANDLES = 'handles', HISTORY = 'history';
const tx = async (store, mode, fn) => { const db = await idb(); return new Promise((res, rej) => { const t = db.transaction(store, mode); const r = fn(t.objectStore(store)); t.oncomplete = () => res(r?.result); t.onerror = () => rej(t.error); }); };
// Metadata, cover and progress writes can finish together. Merge inside
// one transaction so each update sees the previous writer's changes.
function patchRecord(store, id, patch) {
  return tx(store, 'readwrite', records => {
    const read = records.get(id);
    read.onsuccess = () => {
      if (read.result) records.put({ ...read.result, ...patch });
    };
  });
}

export const HistoryStore = {
  async list() {
    let all = await tx(HISTORY, 'readonly', (s) => s.getAll()).catch(() => []);
    let seeded = false;
    try { seeded = localStorage.getItem('kodabra:histSeeded') === '1'; } catch {}
    if ((!all || !all.length) && !seeded) {
      const lib = await Library.list().catch(() => []);
      if (lib.length) {
        for (const m of lib) {
          const item = {
            id: m.id,
            name: m.name,
            title: m.title || m.name,
            author: m.author || '',
            format: m.format || '',
            size: m.size || 0,
            source: m.source || '',
            displayPath: m.displayPath || '',
            lastModified: m.lastModified || 0,
            cover: m.cover || '',
            progress: m.progress || 0,
            openedAt: m.opened || Date.now(),
            visits: 1,
          };
          await tx(HISTORY, 'readwrite', (s) => s.put(item)).catch(() => {});
        }
        all = await tx(HISTORY, 'readonly', (s) => s.getAll()).catch(() => []);
      }
      try { localStorage.setItem('kodabra:histSeeded', '1'); } catch {}
    }
    return (all || []).sort((a, b) => (b.openedAt || 0) - (a.openedAt || 0));
  },
  async record(meta) {
    if (!meta?.id) return;
    const old = await tx(HISTORY, 'readonly', (s) => s.get(meta.id)).catch(() => null);
    const entry = {
      id: meta.id,
      name: meta.name || old?.name || '',
      title: meta.title || old?.title || meta.name || '',
      author: meta.author || old?.author || '',
      format: meta.format || old?.format || '',
      size: meta.size ?? old?.size ?? 0,
      source: meta.source ?? old?.source ?? '',
      displayPath: meta.displayPath ?? old?.displayPath ?? '',
      lastModified: meta.lastModified || old?.lastModified || 0,
      cover: meta.cover || old?.cover || '',
      progress: meta.progress ?? old?.progress ?? 0,
      openedAt: Date.now(),
      visits: (old?.visits || 0) + 1,
    };
    await tx(HISTORY, 'readwrite', (s) => s.put(entry));
    try { localStorage.setItem('kodabra:histSeeded', '1'); } catch {}
    const all = await this.list();
    for (const stale of all.slice(200)) await this.remove(stale.id);
  },
  async update(id, patch) {
    await patchRecord(HISTORY, id, patch);
  },
  async remove(id) {
    await tx(HISTORY, 'readwrite', (s) => s.delete(id)).catch(() => {});
  },
  async clear() {
    await tx(HISTORY, 'readwrite', (s) => s.clear()).catch(() => {});
    try { localStorage.setItem('kodabra:histSeeded', '1'); } catch {}
  },
};
export const Library = {
  async list() { const all = await tx(META, 'readonly', (s) => s.getAll()); return (all || []).sort((a, b) => b.opened - a.opened); },
  async meta(id) { return tx(META, 'readonly', (s) => s.get(id)); },
  async getHandle(id) { return tx(HANDLES, 'readonly', (s) => s.get(id)).catch(() => null); },
  async putHandle(id, handle) { if (handle) await tx(HANDLES, 'readwrite', (s) => s.put(handle, id)).catch(() => {}); },
  /** Every remembered folder handle (per-document `dir:`, shared `root:`, and user-configured `folder:` grants). */
  async dirHandles() {
    try {
      const db = await idb();
      return await new Promise((res) => {
        const out = [];
        const t = db.transaction(HANDLES, 'readonly');
        const req = t.objectStore(HANDLES).openCursor();
        req.onsuccess = () => {
          const c = req.result;
          if (!c) return;
          if (typeof c.key === 'string' && /^(?:dir|root|folder):/.test(c.key) && c.value?.kind === 'directory') out.push(c.value);
          c.continue();
        };
        t.oncomplete = () => res(out);
        t.onerror = () => res(out);
      });
    } catch { return []; }
  },
  /** Remember a granted folder so any document opened inside it later finds its images automatically. */
  async addRootHandle(handle) {
    if (!handle || handle.kind !== 'directory') return;
    for (const known of await this.dirHandles()) {
      try { if (await known.isSameEntry(handle)) return; } catch { /* ignore */ }
    }
    await tx(HANDLES, 'readwrite', (s) => s.put(handle, 'root:' + uid())).catch(() => {});
  },
  async remember(meta, handle = null) {
    const old = await this.meta(meta.id);
    meta = { ...old, ...meta, opened: Date.now() };
    if (!meta.source && !handle) return meta;
    // Identical file contents can share an ID. Update the link and metadata
    // together so a different source cannot reopen a previous local handle.
    const db = await idb();
    await new Promise((resolve, reject) => {
      const transaction = db.transaction([META, HANDLES], 'readwrite');
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
      const handles = transaction.objectStore(HANDLES);
      if (handle) handles.put(handle, meta.id);
      else if (old?.source !== meta.source) handles.delete(meta.id);
      transaction.objectStore(META).put(meta);
    });
    await HistoryStore.record(meta).catch(() => {});
    const list = await this.list();
    for (const m of list.slice(30)) await this.remove(m.id);
    return meta;
  },
  async update(id, patch) {
    await patchRecord(META, id, patch);
    await HistoryStore.update(id, patch).catch(() => {});
  },
  async remove(id) {
    await tx(META, 'readwrite', (s) => s.delete(id));
    await tx(HANDLES, 'readwrite', (s) => s.delete(id)).catch(() => {});
    await tx(HANDLES, 'readwrite', (s) => s.delete('dir:' + id)).catch(() => {});
  },
  async clear() {
    await tx(META, 'readwrite', (s) => s.clear());
    try {
      const db = await idb();
      await new Promise((res, rej) => {
        const t = db.transaction(HANDLES, 'readwrite');
        const req = t.objectStore(HANDLES).openCursor();
        req.onsuccess = () => {
          const c = req.result;
          if (!c) return;
          if (typeof c.key !== 'string' || !c.key.startsWith('folder:')) c.delete();
          c.continue();
        };
        t.oncomplete = () => res();
        t.onerror = () => rej(t.error);
      });
    } catch { /* ignore */ }
  },
};

export async function fileId(name, size, buf) {
  const sample = new Uint8Array(buf.slice(0, 65536));
  const d = await crypto.subtle.digest('SHA-1', sample);
  return [...new Uint8Array(d)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('') + '-' + size;
}

export function downloadBlob(blob, name) {
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
export function pickFile(accept, multiple = false) {
  return new Promise((res) => {
    const i = h('input', { type: 'file', accept, multiple });
    i.onchange = () => res(multiple ? [...i.files] : i.files[0]);
    i.click();
  });
}
export const readAsDataURL = (blob) => new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(blob); });

/* ---------- System-installed fonts ---------- */
export const SYMBOL_FONT_RE = /wingdings|webdings|symbol|marlett|mdl2|fluent icons|hololens|bookshelf|outlook/i;
const FALLBACK_FONTS = [
  'Arial', 'Arial Black', 'Aptos', 'Avenir', 'Bahnschrift', 'Baskerville', 'Book Antiqua', 'Calibri', 'Cambria',
  'Cambria Math', 'Candara', 'Cascadia Code', 'Cascadia Mono', 'Century', 'Century Gothic', 'Century Schoolbook',
  'Charter', 'Comic Sans MS', 'Consolas', 'Constantia', 'Corbel', 'Courier New', 'DejaVu Sans', 'DejaVu Sans Mono',
  'DejaVu Serif', 'Didot', 'Ebrima', 'Fira Code', 'Franklin Gothic Medium', 'Futura', 'Gabriola', 'Gadugi',
  'Garamond', 'Geneva', 'Georgia', 'Gill Sans', 'Helvetica', 'Helvetica Neue', 'Hoefler Text', 'Impact', 'Ink Free',
  'Inter', 'Iskoola Potha', 'Javanese Text', 'JetBrains Mono', 'Lato', 'Leelawadee UI', 'Liberation Mono',
  'Liberation Sans', 'Liberation Serif', 'Lucida Bright', 'Lucida Console', 'Lucida Handwriting', 'Lucida Sans Unicode',
  'Malgun Gothic', 'Menlo', 'Microsoft Himalaya', 'Microsoft JhengHei', 'Microsoft New Tai Lue', 'Microsoft PhagsPa',
  'Microsoft Sans Serif', 'Microsoft Tai Le', 'Microsoft YaHei', 'Microsoft Yi Baiti', 'MingLiU-ExtB', 'Monaco',
  'Mongolian Baiti', 'Montserrat', 'MS Gothic', 'MV Boli', 'Myanmar Text', 'Nirmala UI', 'Noto Sans',
  'Noto Sans Sinhala', 'Noto Serif', 'Noto Serif Sinhala', 'Open Sans', 'Optima', 'Palatino', 'Palatino Linotype',
  'Poppins', 'Roboto', 'Rockwell', 'Segoe Print', 'Segoe Script', 'Segoe UI', 'SimSun', 'Sitka Text',
  'Source Code Pro', 'Sylfaen', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Ubuntu', 'Verdana', 'Yu Gothic',
];
let _sysFonts = null, _sysFontsPromise = null;
function probeInstalledFonts(candidates) {
  const g = document.createElement('canvas').getContext('2d');
  const sample = 'mmmmmmmmmlli1WQ@#අආ';
  const bases = ['monospace', 'serif', 'sans-serif'];
  const baseW = bases.map((b) => { g.font = `72px ${b}`; return g.measureText(sample).width; });
  return candidates.filter((fam) => bases.some((b, i) => {
    g.font = `72px "${fam.replace(/"/g, '')}", ${b}`;
    return g.measureText(sample).width !== baseW[i];
  }));
}
export function cachedSystemFonts() { return _sysFonts; }
export function fontAccessButton(select, populate) {
  return ib('plus', 'Include installed fonts', async () => {
    try {
      const faces = await window.queryLocalFonts();
      const current = select.value;
      const fonts = await getSystemFonts();
      _sysFonts = [...new Set([...fonts, ...faces.map(face => face.family)])].sort((a,b) => a.localeCompare(b));
      populate(_sysFonts);
      select.value = current;
      toast('Installed fonts available');
    } catch {
      toast('Allow local font access in your browser to list installed fonts', 'err');
    }
  }, { 'aria-label': 'Include installed fonts' });
}

export function zoomControls(getZoom, setZoom) {
  const reset = h('button', { class: 'cap-page-btn', type: 'button', title: 'Reset zoom to 100%', onclick: () => setZoom(1) });
  const group = h('div', { class: 'cap-zoom', role: 'group', 'aria-label': 'Zoom' },
    ib('zoom-out', 'Zoom out', () => setZoom(getZoom() / 1.1)), reset,
    ib('zoom-in', 'Zoom in', () => setZoom(getZoom() * 1.1)));
  group.refresh = () => {
    const value = Math.round((getZoom() || 1) * 100) + '%';
    if (reset.textContent !== value) reset.textContent = value;
  };
  group.refresh();
  return group;
}

export function getSystemFonts() {
  if (_sysFonts) return Promise.resolve(_sysFonts);
  if (_sysFontsPromise) return _sysFontsPromise;
  _sysFontsPromise = (async () => {
    let raw = [];
    if (chrome?.fontSettings?.getFontList) {
      raw = await new Promise((res) => {
        try {
          const p = chrome.fontSettings.getFontList((list) => res(list || []));
          if (p && typeof p.then === 'function') p.then((list) => res(list || []), () => res([]));
        } catch { res([]); }
      });
    }
    let names = raw.map((f) => String(f.fontId || f.displayName || '').trim()).filter((n) => n && !n.startsWith('@'));
    if (typeof window.queryLocalFonts === 'function') {
      try {
        const perm = await navigator.permissions?.query?.({ name: 'local-fonts' });
        if (perm?.state === 'granted') {
          const lf = await window.queryLocalFonts();
          names = names.concat(lf.map(f => f.family.trim()).filter(n => n && !n.startsWith('@')));
        }
      } catch { /* ignore */ }
    }
    if (!names.length) names = probeInstalledFonts(FALLBACK_FONTS);
    const seen = new Set();
    const out = [];
    for (const n of names) {
      const k = n.toLowerCase();
      if (!seen.has(k)) { seen.add(k); out.push(n); }
    }
    out.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    _sysFonts = out;
    return out;
  })();
  return _sysFontsPromise;
}

/* ---------- Read aloud (system voices) ---------- */
function sentenceParts(text) {
  return (text || '').replace(/\s+/g, ' ').trim().match(/[^.!?。！？]+[.!?。！？]*["')\]]*/g) || [];
}

/** Split a block into sentences and leave a hold after each one, longer after a topic or paragraph. */
function expandBeat(it) {
  const topic = it.topic || /^H[1-6]$/.test(it.el?.tagName || '');
  const parts = sentenceParts(it.text);
  const bits = parts.length ? parts : [it.text.trim()];
  return bits.map((p, i) => {
    const text = p.trim();
    const last = i === bits.length - 1;
    const sentence = /[.!?。！？]["')\]]*$/.test(text);
    let hold = sentence ? 700 : 360;
    if (topic) hold = 1100;
    else if (last) hold = Math.max(hold, 980);
    return { ...it, text, hold };
  }).filter((x) => x.text);
}

async function dropNaturalVoices() {
  try { await caches.delete('kokoro-voices'); } catch { /* already gone */ }
  try {
    const cache = await caches.open('transformers-cache');
    for (const req of await cache.keys()) if (/kokoro/i.test(req.url)) await cache.delete(req);
  } catch { /* already gone */ }
  const s = await getSettings();
  if ((s.ttsVoice || '').startsWith('kokoro:')) await setSettings({ ttsVoice: '' });
}

export const TTS = {
  queue: [], idx: 0, turn: 0, playing: false, onItem: null, onEnd: null, bar: null, rate: 1, pitch: 1,
  accountGeneration: 0, stability: 0.5, similarity: 0.75, voice: '', model: '', label: '', gap: 0, elevenVoices: null, speechModels: null, account: null, accountAt: 0, pending: 0, unclaimed: 0, inflight: 0,
  eleven() { return (this.voice || '').startsWith('eleven:'); },
  async init() {
    await dropNaturalVoices();
    const s = await getSettings();
    this.rate = s.ttsRate || 1;
    this.pitch = s.ttsPitch || 1;
    this.stability = s.elevenStability ?? 0.5;
    this.similarity = s.elevenSimilarity ?? 0.75;
    this.voice = (s.ttsVoice || '').startsWith('kokoro:') ? '' : (s.ttsVoice || '');
    this.model = s.elevenModel || '';
    if (!this.watch) {
      this.watch = true;
      chrome.storage.onChanged.addListener((ch, area) => {
        if (area !== 'local') return;
        if (ch.elevenLabsKey) {
          this.accountGeneration++;
          this.ahead?.clear();
          this.cachedBalance = this.elevenVoices = this.speechModels = this.account = null;
          this.accountAt = this.pending = this.unclaimed = 0;
          this.creditNote = this.modelNote = this.elevenNote = '';
          this.refreshPanel?.();
        }
        const next = ch.settings?.newValue;
        if (!next) return;
        const prevVoice = this.voice;
        const prevModel = this.model;
        if (next.ttsRate) this.rate = next.ttsRate;
        if (this.player) this.player.speed.textContent = this.rate + '\u00d7';
        if (next.ttsPitch) this.pitch = next.ttsPitch;
        if (next.ttsVoice != null) this.voice = (next.ttsVoice || '').startsWith('kokoro:') ? '' : (next.ttsVoice || '');
        if (next.elevenModel != null) this.model = next.elevenModel;
        if (next.elevenStability != null) this.stability = next.elevenStability;
        if (next.elevenSimilarity != null) this.similarity = next.elevenSimilarity;
        if (prevVoice !== this.voice || prevModel !== this.model) {
          this.ahead?.clear();
          if (this.playing) this.skip(0);
        }
        this.syncPanel?.();
      });
    }
  },
  voices() { return speechSynthesis.getVoices(); },
  speakText(text) {
    const sel = getSelection();
    const selection = sel.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0).cloneRange() : null;
    if (selection) sel.removeAllRanges();
    this.play([{ text, el: selection?.commonAncestorContainer }], { selection });
  },
  play(items, { onItem, onEnd, label, source, selection, onWord, startPaused = false } = {}) {
    this.stop();
    const list = [];
    for (const it of items) {
      if (!it.text || !String(it.text).trim()) continue;
      if (it.hold) list.push(it);
      else list.push(...expandBeat(it));
    }
    if (!list.length) return;
    this.source = source;
    this.onWord = onWord;
    this.selection = selection;
    this.queue = list;
    this.idx = 0; this.onItem = onItem; this.onEnd = onEnd; this.playing = true;
    this.label = label || 'Read aloud';
    this.paused = startPaused;
    this.showBar();
    this.updateBar();
    if (!this.paused) this.next();
  },
  next() {
    if (!this.playing) return;
    const it = this.queue[this.idx];
    if (!it) { this.stop(); this.onEnd?.(); return; }
    const turn = ++this.turn;
    this.updateBar();
    this.onItem?.(it, this.idx);
    this.followSpeech(0);
    if (this.eleven()) { this.speakEleven(it, turn); return; }
    const u = new SpeechSynthesisUtterance(it.text.slice(0, 4000));
    u.rate = this.rate;
    u.pitch = this.pitch;
    const v = this.voices().find((x) => x.name === this.voice);
    if (v) u.voice = v;
    u.onboundary = event => {
      if (turn !== this.turn || this.paused || event.name === 'sentence') return;
      this.followSpeech(event.charIndex);
    };
    u.onend = () => {
      if (turn !== this.turn || !this.playing || this.paused) return;
      const wait = it.hold || 700;
      this.advanceAfter(turn, wait);
    };
    u.onerror = (e) => {
      if (turn !== this.turn || e.error === 'interrupted' || e.error === 'canceled') return;
      if (u.voice) {
        u.voice = null;
        speechSynthesis.speak(u);
        return;
      }
      toast('Could not play system speech. Check the voice in Settings.', 'err', 5200);
      this.stop();
    };
    if (speechSynthesis.paused) speechSynthesis.resume();
    speechSynthesis.speak(u);
  },
  async speakEleven(it, turn) {
    try {
      if (!this.ahead?.has(this.idx)) this.setStatus('Speaking…');
      const buf = this.ahead?.get(this.idx) || await this.fetchEleven(it.text);
      this.ahead?.delete(this.idx);
      if (turn !== this.turn || !this.playing) return;
      this.setStatus('');
      this.prefetchEleven(this.idx + 1, turn);
      await this.playMp3(buf, turn, it.hold || 700);
    } catch (err) {
      if (turn !== this.turn) return;
      if (err?.code === 'quota') this.paintCredits?.();
      this.setStatus('');
      toast(err?.message || 'ElevenLabs could not speak that sentence.', 'err', 5200);
      this.stop();
    }
  },
  modelPick() {
    const models = this.speechModels || [];
    const found = models.find((m) => m.id === this.model) || models.find((m) => m.id === 'eleven_flash_v2_5') || models[0];
    if (found) return found;
    return { id: this.model || 'eleven_flash_v2_5', name: 'Flash', cost: 1, max: 2500 };
  },
  creditView() {
    if (!this.account) return null;
    return { ...this.account, character_count: Number(this.account.character_count || 0) + (this.pending || 0) };
  },
  enqueue(task) {
    this.creditWaiting = (this.creditWaiting || 0) + 1;
    const run = (this.creditChain || Promise.resolve()).catch(() => {}).then(async () => {
      this.creditWaiting = Math.max(0, (this.creditWaiting || 1) - 1);
      await task();
    });
    this.creditChain = run;
    return run;
  },
  /** Fold a subscription snapshot into the balance. Header costs still in flight stay in pending. */
  applyServer(sub, expectMore = false) {
    const used = Number(sub?.character_count);
    const prev = Number(this.account?.character_count);
    this.account = sub;
    this.accountAt = Date.now();
    if (!Number.isFinite(used) || !Number.isFinite(prev)) { this.pending = 0; this.unclaimed = 0; return; }
    let delta = used - prev;
    if (delta < 0) { this.pending = 0; this.unclaimed = 0; return; }
    const matched = Math.min(this.pending || 0, delta);
    this.pending -= matched;
    delta -= matched;
    if (!expectMore) {
      if (used !== prev) this.pending = 0;
      this.unclaimed = 0;
      return;
    }
    this.unclaimed = (this.unclaimed || 0) + delta;
  },
  noteSpend(cost) {
    const amount = Number(cost);
    if (!Number.isFinite(amount) || amount <= 0) return;
    const matched = Math.min(this.unclaimed || 0, amount);
    this.unclaimed -= matched;
    this.pending = (this.pending || 0) + (amount - matched);
    this.paintCredits?.();
  },
  async ensureAccount(key, fresh = false) {
    const generation = this.accountGeneration;
    const due = resetDue(this.creditView());
    const stale = !this.accountAt || Date.now() - this.accountAt > 20000;
    if (this.account && !fresh && !stale && !due) return;
    await this.enqueue(async () => {
      try {
        const more = (this.inflight || 0) > 0 || (this.creditWaiting || 0) > 0;
        const account = await getSubscription(key);
        if (generation !== this.accountGeneration) return;
        this.applyServer(account, more);
        this.creditNote = '';
      } catch (err) {
        if (generation !== this.accountGeneration) return;
        this.creditNote = err?.code === 'permission' ? err.message : 'Could not refresh the balance.';
      }
      this.paintCredits?.();
    });
  },
  async ensureModels(key, fresh = false) {
    const generation = this.accountGeneration;
    if (this.speechModels?.length && !fresh) return;
    try {
      const models = await listSpeechModels(key);
      if (generation !== this.accountGeneration) return;
      this.speechModels = models;
      this.modelNote = '';
    } catch (err) {
      if (generation !== this.accountGeneration) return;
      this.speechModels ??= [];
      this.modelNote = err?.code === 'permission' ? err.message : '';
    }
  },
  async fetchEleven(text) {
    const generation = this.accountGeneration;
    const key = await getElevenKey();
    if (!key) throw new Error('Add an ElevenLabs API key in the extension settings.');
    await Promise.all([this.ensureAccount(key), this.ensureModels(key)]);
    if (generation !== this.accountGeneration) throw new Error('ElevenLabs account changed.');
    const model = this.modelPick();
    const reason = limitReason(this.creditView(), text, model.cost);
    if (reason) { const err = new Error(reason); err.code = 'quota'; throw err; }
    this.inflight = (this.inflight || 0) + 1;
    let spoken;
    try {
      spoken = await synthesize(key, this.voice.slice(7), text, {
        speed: this.rate, stability: this.stability, similarity: this.similarity, model: model.id, max: model.max,
      });
    } catch (err) {
      this.inflight = Math.max(0, (this.inflight || 1) - 1);
      if (err?.code === 'quota' && this.account) {
        const left = creditsLeft(this.creditView());
        if (left > 0) this.pending += left;
        this.paintCredits?.();
        const wrapped = new Error(creditsLabel(this.creditView()));
        wrapped.code = 'quota';
        throw wrapped;
      }
      throw err;
    }
    this.inflight = Math.max(0, this.inflight - 1);
    if (generation === this.accountGeneration && this.account) {
      const billed = spoken.cost == null ? creditCost(text, model.cost) : spoken.cost;
      await this.enqueue(async () => {
        this.noteSpend(billed);
        try {
          const more = (this.inflight || 0) > 0 || (this.creditWaiting || 0) > 0;
          const account = await getSubscription(key);
          if (generation !== this.accountGeneration) return;
          this.applyServer(account, more);
          this.creditNote = '';
        } catch { /* keep the charge from the response until the next refresh */ }
        this.paintCredits?.();
      });
    }
    return spoken.audio;
  },
  prefetchEleven(i, turn) {
    const it = this.queue[i];
    if (!it || this.ahead?.has(i)) return;
    this.ahead ||= new Map();
    this.fetchEleven(it.text).then((buf) => { if (turn === this.turn) this.ahead.set(i, buf); }).catch(() => {});
  },
  async playMp3(arrayBuffer, turn, hold) {
    const ctx = this.actx ||= new AudioContext();
    if (ctx.state === 'suspended') await ctx.resume();
    const audio = await ctx.decodeAudioData(arrayBuffer.slice(0));
    if (turn !== this.turn || !this.playing) return;
    const src = ctx.createBufferSource();
    src.buffer = audio;
    src.connect(ctx.destination);
    src.onended = () => {
      if (turn !== this.turn || !this.playing || this.paused || this.src !== src) return;
      this.src = null;
      this.advanceAfter(turn, hold);
    };
    this.src = src;
    if (this.paused) await ctx.suspend();
    if (turn !== this.turn || this.src !== src) return;
    const started = ctx.currentTime;
    src.start();
    // MP3 playback has a clock but no word boundaries. Follow its elapsed fraction.
    clearInterval(this.audioClock);
    this.audioClock = setInterval(() => {
      if (turn !== this.turn || this.src !== src) { clearInterval(this.audioClock); return; }
      if (!this.paused) this.followSpeech(Math.floor((ctx.currentTime - started) / audio.duration * this.queue[this.idx].text.length));
    }, 150);
  },
  advanceAfter(turn, delay) {
    if (this.player) this.setReadingProgress(this.idx + 1);
    this.inGap = true;
    this.gap = setTimeout(() => {
      if (turn !== this.turn || !this.playing || this.paused) return;
      this.inGap = false;
      this.idx++;
      this.next();
    }, delay);
  },
  pause() {
    this.paused = true;
    clearTimeout(this.gap);
    if (this.eleven()) this.actx?.suspend();
    else speechSynthesis.pause();
    this.updateBar();
  },
  resume() {
    this.paused = false;
    if (this.inGap) {
      this.inGap = false;
      this.idx++;
    }
    if (this.eleven()) {
      if (this.actx?.state === 'suspended') this.actx.resume();
      if (!this.src) this.next();
    } else {
      const queued = speechSynthesis.speaking || speechSynthesis.pending;
      if (speechSynthesis.paused) speechSynthesis.resume();
      if (!queued) this.next();
    }
    this.updateBar();
  },
  skip(d) {
    this.inGap = false;
    clearInterval(this.audioClock);
    this.turn++;
    clearTimeout(this.gap);
    this.ahead?.clear();
    try { this.src?.stop(); } catch { /* already ended */ }
    this.src = null;
    speechSynthesis.cancel();
    clearSpeech(); this.ranges = null; this.offset = null;
    this.idx = clamp(this.idx + d, 0, this.queue.length - 1);
    if (this.player) this.player.item = null;
    this.updateBar();
    const turn = this.turn;
    if (!this.paused) setTimeout(() => { if (this.turn === turn && !this.paused) this.next(); }, 40);
  },
  stop() {
    clearSpeech();
    this.onWord = this.source = this.selection = this.ranges = this.offset = null;
    this.refreshPanel = this.syncPanel = this.paintCredits = this.paintModels = this.paintSimilar = null;
    this.inGap = false;
    this.voiceAnchorObserver?.disconnect();
    this.voiceAnchorObserver = null;
    this.voicePanelEvents?.abort();
    this.voicePanelEvents = null;
    this.voiceOptions?.remove();
    this.voiceOptions = null;
    this.playing = false; this.paused = false;
    this.queue = []; this.onItem = null;
    this.turn++;
    clearTimeout(this.gap);
    this.ahead?.clear();
    try { this.src?.stop(); } catch { /* already ended */ }
    this.src = null;
    speechSynthesis.cancel();
    clearInterval(this.audioClock);
    this.player = null;
    this.setStatus('');
    this.bar?.remove(); this.bar = null;
  },
  setStatus(text) {
    const el = document.querySelector('.speak-status');
    if (el && !this.playing) el.textContent = text || '';
    if (!this.playing) return;
    if (this.player) this.player.status.textContent = text;
  },
  setReadingProgress(position) {
    const { seek } = this.player;
    if (this.player.scrubbing) return;
    seek.value = position;
    seek.style.setProperty('--progress', (100 * position / this.queue.length) + '%');
  },
  refreshHighlight() {
    const item = this.queue[this.idx];
    if (!item || this.offset == null) return;
    const root = this.source ? this.source(item) : item.el;
    if (!root?.isConnected) { clearSpeech(); this.ranges = null; return; }
    if (this.ranges?.root !== root) this.ranges = speechRanges(root, this.queue, this.idx, this.selection);
    const word = this.ranges?.show(item, this.offset);
    if (!word) return;
    if (this.onWord) this.onWord(word);
    else {
      const pane = word.startContainer.parentElement?.closest('.pdf-scroll, .md-read-pane');
      if (!pane || this.player?.scrubbing) return;
      const rect = word.getBoundingClientRect(), bounds = pane.getBoundingClientRect();
      const bottom = Math.min(bounds.bottom, this.bar.getBoundingClientRect().top) - 8;
      if (rect.height && (rect.top < bounds.top || rect.bottom > bottom)) {
        pane.scrollBy({ top: rect.top - (bounds.top + bottom) / 2,
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
      }
    }
  },
  followSpeech(offset) {
    const length = this.queue[this.idx]?.text.length;
    if (!this.player || !length || !Number.isFinite(offset)) return;
    this.offset = clamp(offset, 0, length - 1);
    this.setReadingProgress(this.idx + this.offset / length);
    this.refreshHighlight();
  },
  showBar() {
    this.bar?.remove();
    // Drop the previous bar's listeners and observer before building a new one, so they never pile up.
    this.voiceAnchorObserver?.disconnect(); this.voiceAnchorObserver = null;
    this.voicePanelEvents?.abort(); this.voicePanelEvents = null;
    this.voiceOptions?.remove(); this.voiceOptions = null;
    const host = $('#view:not([hidden])') || document.body;
    const button = (glyph, title, run) => ib(glyph, title, run, { type: 'button', 'aria-label': title });
    const previous = button('left', 'Previous passage', () => this.skip(-1));
    const next = button('right', 'Next passage', () => this.skip(1));
    const play = button('play', 'Play', () => this.paused ? this.resume() : this.pause());
    play.id = 'tts-pp';
    const where = h('span', { class: 'tts-location' });
    const count = h('span', { class: 'tts-count' });
    const status = h('span', { class: 'tts-status', role: 'status' });
    const wave = h('span', { class: 'tts-wave', 'aria-hidden': 'true' }, [6, 12, 17, 10, 6].map((height, i) =>
      h('i', { style: { height: height + 'px', animationDelay: -i * .17 + 's' } })));
    const seek = h('input', { type: 'range', class: 'tts-seek', min: 0, max: this.queue.length,
      step: 'any', value: 0, 'aria-label': 'Reading position', disabled: this.queue.length < 2 });
    this.player = { previous, next, play, where, count, status, seek };
    const seekIndex = () => Math.min(this.queue.length - 1, Math.floor(seek.valueAsNumber));
    // Preview the destination while dragging without requesting speech for every
    // passage crossed (especially important for metered voices).
    seek.oninput = () => {
      const target = seekIndex();
      this.player.scrubbing = true;
      seek.style.setProperty('--progress', (100 * seek.valueAsNumber / this.queue.length) + '%');
      this.displayPassage(target);
    };
    seek.onchange = () => {
      this.player.scrubbing = false;
      this.skip(seekIndex() - this.idx);
    };
    seek.onpointercancel = () => {
      this.player.scrubbing = false;
      this.player.item = null;
      this.updateBar();
    };
    seek.onkeydown = e => {
      e.stopPropagation();
      const keys = { ArrowLeft: -1, ArrowDown: -1, ArrowUp: 1, ArrowRight: 1, Home: -this.idx, End: this.queue.length - 1 - this.idx };
      if (Object.hasOwn(keys, e.key)) {
        e.preventDefault();
        this.skip(keys[e.key]);
      }
    };
    const header = h('div', { class: 'tts-header' }, button('x', 'Stop reading', () => this.stop()));
    const info = h('div', { class: 'tts-info' }, wave, h('div', { class: 'tts-meta' }, where, count, status));
    this.bar = h('section', { class: 'tts-bar', 'aria-label': 'Read aloud' },
      info, h('div', { class: 'tts-transport' }, previous, play, next), header, seek);
    {
      this.voicePanelEvents = new AbortController();
      const options = h('div', { class: 'tts-options', popover: 'auto', id: 'tts-options', 'aria-label': 'Read aloud options' });
      const body = h('div', { class: 'tts-options-body' });
      options.append(body);
      this.voiceOptions = options;
      const trigger = ib('settings', 'Read aloud options', null, {
        type: 'button', 'aria-label': 'Read aloud options', popovertarget: options.id,
        onclick: () => {
          this.mountPanel(body);
          if (!options.matches(':popover-open')) this.refreshPanel?.();
        },
      });
      // Anchor the voice panel above the player.
      const place = () => {
        if (!options.matches(':popover-open')) return;
        const r = trigger.getBoundingClientRect(), margin = 8, gap = 12;
        const bottom = r.top - gap;
        const w = options.offsetWidth;
        const x = clamp((r.left + r.right - w) / 2, margin, Math.max(margin, innerWidth - w - margin));
        options.style.left = x + 'px';
        options.style.bottom = (innerHeight - bottom) + 'px';
        options.style.setProperty('--tts-max', Math.max(0, bottom - margin) + 'px');
        options.style.setProperty('--ax', clamp((r.left + r.right) / 2 - x, 18, w - 18) + 'px');
        options.classList.add('placed');
      };
      options.addEventListener('toggle', (e) => {
        if (e.newState === 'open') place();
        else options.classList.remove('placed');
      }, { signal: this.voicePanelEvents.signal });
      addEventListener('resize', place, { signal: this.voicePanelEvents.signal });
      // Only re-place while the menu is open; observing all the time re-measured the page on every bar update.
      this.voiceAnchorObserver = new ResizeObserver(() => { if (options.matches(':popover-open')) place(); });
      this.voiceAnchorObserver.observe(this.bar);
      const speed = h('button', { type: 'button', class: 'tts-speed', title: 'Reading speed',
        'aria-label': 'Reading speed', onclick: () => { trigger.click(); options.querySelector('input')?.focus(); } }, this.rate + '\u00d7');
      this.player.speed = speed;
      header.lastElementChild.before(speed, trigger, options);
      if (this.eleven()) {
        this.mountPanel(body);
        void this.refreshPanel();
      }
    }
    host.append(this.bar);
  },
  updateBar() {
    const p = this.player, item = this.queue[this.idx];
    if (!p || !item) return;
    const title = this.paused ? 'Play' : 'Pause';
    p.play.innerHTML = icon(this.paused ? 'play' : 'pause');
    p.play.title = title;
    p.play.setAttribute('aria-label', title);
    this.bar.classList.toggle('is-playing', !this.paused);
    if (!p.scrubbing && p.item !== item) {
      this.displayPassage(this.idx);
      this.setReadingProgress(this.idx);
    }
  },
  displayPassage(index) {
    const p = this.player, item = this.queue[index];
    if (!item || p.item === item) return;
    p.item = item;
    p.where.textContent = Number.isInteger(item.page) ? 'Page ' + (item.page + 1) : this.label;
    p.where.title = p.where.textContent;
    p.status.textContent = '';
    p.count.textContent = (index + 1) + ' / ' + this.queue.length;
    p.previous.disabled = index === 0;
    p.next.disabled = index === this.queue.length - 1;
    p.seek.setAttribute('aria-valuetext', 'Passage ' + (index + 1) + ' of ' + this.queue.length);
  },
  mountPanel(inner) {
    if (inner.dataset.ready) return;
    inner.dataset.ready = '1';
    const voice = h('select', { class: 'sel', 'aria-label': 'Voice' });
    const similar = h('select', { class: 'sel', 'aria-label': 'Similar voices' });
    const similarRow = h('label', { class: 'speak-row', hidden: true }, h('span', {}, 'Similar'), similar);
    const model = h('select', { class: 'sel', 'aria-label': 'Model' });
    const modelRow = h('label', { class: 'speak-row', hidden: true }, h('span', {}, 'Model'), model);
    const credits = h('p', { class: 'speak-note speak-credits', role: 'status' });
    const note = h('p', { class: 'speak-note speak-status' });
    let loadingVoices = false;
    let revision = 0;
    let activeGeneration = -1;
    const applyVoice = (value) => {
      this.voice = value;
      this.ahead?.clear();
      setSettings({ ttsVoice: this.voice });
      pitch.disabled = this.eleven();
      this.paintSimilar();
      this.paintModels();
      if (this.playing) this.skip(0);
    };
    const fill = () => {
      const cur = this.voice;
      voice.replaceChildren();
      const sys = h('optgroup', { label: 'On this device' });
      sys.append(h('option', { value: '' }, 'System default'));
      for (const v of this.voices()) sys.append(h('option', { value: v.name }, v.name + (v.localService ? '' : ' · online')));
      voice.append(sys);
      if (this.elevenVoices?.length) {
        const lab = h('optgroup', { label: 'ElevenLabs' });
        for (const v of this.elevenVoices) lab.append(h('option', { value: 'eleven:' + v.voice_id }, voiceLabel(v)));
        voice.append(lab);
      }
      const known = [...voice.options].some((o) => o.value === cur);
      voice.value = known ? cur : '';
      if (!known && cur) {
        voice.append(h('option', { value: cur }, this.eleven() ? 'Saved ElevenLabs voice' : cur));
        voice.value = cur;
      }
      pitch.disabled = this.eleven();
      this.paintSimilar();
      this.paintModels();
      this.paintCredits();
    };
    this.paintCredits = () => {
      const label = creditsLabel(this.creditView() || this.cachedBalance);
      credits.textContent = [label, this.creditNote].filter(Boolean).join(' ') || (loadingVoices ? 'Connecting to ElevenLabs...' : '');
      credits.setAttribute('aria-busy', String(loadingVoices));
    };
    this.paintModels = () => {
      const models = this.eleven() ? (this.speechModels || []) : [];
      modelRow.hidden = !models.length;
      if (!models.length) return;
      const pick = this.modelPick();
      model.replaceChildren(...models.map((m) => h('option', { value: m.id }, m.name)));
      model.value = pick.id;
      if (this.model && this.model !== pick.id && loadingVoices) {
        model.append(h('option', { value: this.model }, this.model));
        model.value = this.model;
      }
    };
    this.paintSimilar = () => {
      const id = this.eleven() ? this.voice.slice(7) : '';
      const list = id ? relatedVoices(this.elevenVoices || [], id) : [];
      similar.replaceChildren(h('option', { value: '' }, list.length ? 'Same accent or style' : 'No similar voices'));
      for (const v of list) similar.append(h('option', { value: 'eleven:' + v.voice_id }, voiceLabel(v)));
      similarRow.hidden = !this.eleven();
      note.textContent = [this.elevenNote, this.modelNote].filter(Boolean).join(' ');
    };
    this.syncPanel = () => {
      if (!inner.isConnected) return;
      if (speed && speedOut) { speed.value = this.rate; speedOut.textContent = Number(this.rate).toFixed(1) + '×'; }
      if (pitch && pitchOut) { pitch.value = this.pitch; pitchOut.textContent = Number(this.pitch).toFixed(2); pitch.disabled = this.eleven(); }
      if ([...voice.options].some((o) => o.value === this.voice)) voice.value = this.voice;
      this.paintSimilar();
      this.paintModels();
    };
    this.refreshPanel = async () => {
      if (loadingVoices && activeGeneration === this.accountGeneration) return;
      const request = ++revision;
      activeGeneration = this.accountGeneration;
      const current = () => request === revision && inner.isConnected;
      loadingVoices = true;
      this.paintCredits();
      try {
        const key = await getElevenKey();
        if (!current()) return;
        if (!key) {
          this.elevenVoices = [];
          this.elevenNote = 'Add an ElevenLabs API key in the extension settings to use those voices.';
          return;
        }
        const cached = await cachedEleven(key);
        if (!current()) return;
        // The cached balance is display-only. Playback checks a live subscription.
        this.cachedBalance = cached.account;
        this.elevenVoices ??= voicesForPlan(cached.voices, cached.account);
        this.speechModels ??= cached.models;
        this.elevenNote = '';
        fill();
        const [voices] = await Promise.allSettled([
          listVoices(key), this.ensureAccount(key, true), this.ensureModels(key, true),
        ]);
        if (!current()) return;
        this.elevenVoices = voicesForPlan(voices.value || this.elevenVoices, this.account || this.cachedBalance);
        this.elevenNote = voices.reason?.message || '';
      } catch (err) {
        if (current()) this.elevenNote = err.message;
      } finally {
        if (current()) {
          loadingVoices = false;
          this.paintCredits();
          const focused = inner.querySelector('select:focus');
          if (focused) focused.addEventListener('blur', fill, { once: true });
          else fill();
        }
      }
    };
    const speed = h('input', { type: 'range', min: '0.7', max: '1.6', step: '0.1', value: this.rate, 'aria-label': 'Reading speed' });
    const speedOut = h('b', {}, Number(this.rate).toFixed(1) + '×');
    speed.oninput = () => { speedOut.textContent = (+speed.value).toFixed(1) + '×'; this.rate = +speed.value; setSettings({ ttsRate: this.rate }); };
    const pitch = h('input', { type: 'range', min: '0.7', max: '1.4', step: '0.05', value: this.pitch, disabled: this.eleven(), 'aria-label': 'Pitch' });
    const pitchOut = h('b', {}, Number(this.pitch).toFixed(2));
    pitch.oninput = () => { pitchOut.textContent = (+pitch.value).toFixed(2); this.pitch = +pitch.value; setSettings({ ttsPitch: this.pitch }); };
    speechSynthesis.addEventListener('voiceschanged', fill, { signal: this.voicePanelEvents?.signal });
    fill();
    voice.onchange = () => applyVoice(voice.value);
    similar.onchange = () => { if (similar.value) { voice.value = similar.value; applyVoice(similar.value); } };
    model.onchange = () => {
      this.model = model.value;
      this.ahead?.clear();
      setSettings({ elevenModel: this.model });
      if (this.playing && this.eleven()) this.skip(0);
    };
    inner.append(
      h('div', { class: 'speak-h' }, 'Read aloud'),
      credits,
      h('label', { class: 'speak-row' }, h('span', {}, 'Voice'), voice),
      similarRow,
      modelRow,
      h('label', { class: 'speak-row' }, h('span', {}, 'Speed'), h('span', { class: 'speak-slide' }, speed, speedOut)),
      h('label', { class: 'speak-row' }, h('span', {}, 'Pitch'), h('span', { class: 'speak-slide' }, pitch, pitchOut)),
      note,
    );
  },
};

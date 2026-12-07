// Office / Acrobat / Photoshop-style colour picker panel
// Tabs: "Swatches" (theme colours with tints & shades, standard colours, recent)
//       "Custom"   (saturation/brightness field, hue slider, hex + RGB fields, eyedropper, before/after preview)
import { h, icon, clamp } from '../util.js';

const RECENT_KEY = 'ink-recent-colors';
const THEME = ['#ffffff', '#000000', '#e7e6e6', '#44546a', '#4472c4', '#ed7d31', '#a5a5a5', '#ffc000', '#5b9bd5', '#70ad47'];
const STANDARD = ['#c00000', '#ff0000', '#ffc000', '#ffff00', '#92d050', '#00b050', '#00b0f0', '#0070c0', '#002060', '#7030a0'];

const norm = (hex) => {
  hex = String(hex || '').trim().replace(/^#/, '');
  if (/^[\da-f]{3}$/i.test(hex)) hex = hex.split('').map((c) => c + c).join('');
  return /^[\da-f]{6}$/i.test(hex) ? '#' + hex.toLowerCase() : null;
};
const toRgb = (hex) => { const n = parseInt(norm(hex).slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const toHex = (r, g, b) => '#' + [r, g, b].map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let hh = 0;
  if (d) hh = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(hh * 60 + 360) % 360, mx ? d / mx : 0, mx];
}
function hsvToRgb(hh, s, v) {
  const c = v * s, x = c * (1 - Math.abs(((hh / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = hh < 60 ? [c, x, 0] : hh < 120 ? [x, c, 0] : hh < 180 ? [0, c, x] : hh < 240 ? [0, x, c] : hh < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}
function shade(hex, f) { // f>0 → lighter (tint), f<0 → darker (shade)
  const [r, g, b] = toRgb(hex);
  return f >= 0 ? toHex(r + (255 - r) * f, g + (255 - g) * f, b + (255 - b) * f) : toHex(r * (1 + f), g * (1 + f), b * (1 + f));
}
const luma = (hex) => { const [r, g, b] = toRgb(hex); return (0.299 * r + 0.587 * g + 0.114 * b) / 255; };

export const getRecent = () => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; } };
export function addRecent(hex) {
  hex = norm(hex); if (!hex) return;
  localStorage.setItem(RECENT_KEY, JSON.stringify([hex, ...getRecent().filter((c) => c !== hex)].slice(0, 10)));
}

/**
 * @param {{value:string, onInput:(hex)=>void, onCommit:(hex)=>void, onNone?:()=>void, tab?:'swatches'|'custom'}} o
 */
export function colorPanel(o) {
  let cur = norm(o.value) || '#000000';
  const original = cur;
  let [hu, sa, va] = rgbToHsv(...toRgb(cur));
  let tab = o.tab || 'swatches';
  const root = h('div', { class: 'cp' });
  const tabs = h('div', { class: 'cp-tabs' });
  const body = h('div', { class: 'cp-body' });
  root.append(tabs, body);
  root.addEventListener('pointerdown', (e) => e.stopPropagation());
  root.addEventListener('keydown', (e) => e.stopPropagation());

  const commit = (hex) => { cur = hex; addRecent(hex); o.onCommit(hex); };
  const swatch = (c, title) => h('button', { class: 'cp-sw' + (c === cur ? ' on' : ''), style: `background:${c}`, title: title || c.toUpperCase(),
    onclick: (e) => { e.preventDefault(); [hu, sa, va] = rgbToHsv(...toRgb(c)); commit(c); draw(); } });

  function draw() {
    tabs.innerHTML = '';
    for (const [id, label] of [['swatches', 'Swatches'], ['custom', 'Custom']])
      tabs.append(h('button', { class: tab === id ? 'on' : '', onclick: (e) => { e.preventDefault(); tab = id; draw(); } }, label));
    body.innerHTML = '';
    tab === 'swatches' ? drawSwatches() : drawCustom();
  }

  function drawSwatches() {
    body.append(h('div', { class: 'cp-lbl' }, 'Theme colors'));
    const grid = h('div', { class: 'cp-theme' });
    const rows = (c) => luma(c) > 0.9 ? [-0.05, -0.15, -0.25, -0.35, -0.5] : luma(c) < 0.1 ? [0.5, 0.35, 0.25, 0.15, 0.05] : [0.8, 0.6, 0.4, -0.25, -0.5];
    for (const c of THEME) {
      const col = h('div', { class: 'cp-col' }, swatch(c));
      const tints = h('div', { class: 'cp-tints' });
      for (const f of rows(c)) { const s = shade(c, f); tints.append(swatch(s, `${s.toUpperCase()} (${f > 0 ? 'lighter' : 'darker'} ${Math.round(Math.abs(f) * 100)}%)`)); }
      col.append(tints); grid.append(col);
    }
    body.append(grid, h('div', { class: 'cp-lbl' }, 'Standard colors'));
    const std = h('div', { class: 'cp-row' }); STANDARD.forEach((c) => std.append(swatch(c))); body.append(std);
    const recent = getRecent();
    if (recent.length) { body.append(h('div', { class: 'cp-lbl' }, 'Recent colors')); const r = h('div', { class: 'cp-row' }); recent.forEach((c) => r.append(swatch(c))); body.append(r); }
    const foot = h('div', { class: 'cp-foot' });
    if (o.onNone) foot.append(h('button', { class: 'cp-link', onclick: (e) => { e.preventDefault(); o.onNone(); }, html: '<span class="cp-none"></span>No color' }));
    foot.append(h('button', { class: 'cp-link', onclick: (e) => { e.preventDefault(); tab = 'custom'; draw(); }, html: '<span class="cp-rainbow"></span>More colors…' }));
    body.append(foot);
  }

  function drawCustom() {
    const field = h('div', { class: 'cp-sv' }, h('div', { class: 'cp-sv-w' }), h('div', { class: 'cp-sv-b' }));
    const thumb = h('div', { class: 'cp-thumb' }); field.append(thumb);
    const hue = h('div', { class: 'cp-hue' }); const hthumb = h('div', { class: 'cp-hthumb' }); hue.append(hthumb);
    const hex = h('input', { class: 'cp-hex', maxlength: 7, spellcheck: 'false' });
    const rgbIn = ['R', 'G', 'B'].map((l) => h('input', { class: 'cp-num', type: 'number', min: 0, max: 255, title: l }));
    const prevNew = h('div', { class: 'cp-new', title: 'New' }), prevOld = h('div', { class: 'cp-old', title: 'Original — click to restore', style: `background:${original}` });
    prevOld.onclick = () => { [hu, sa, va] = rgbToHsv(...toRgb(original)); sync(true); commit(original); };

    const sync = (fromPick) => {
      const [r, g, b] = hsvToRgb(hu, sa, va); cur = toHex(r, g, b);
      field.style.background = `hsl(${hu},100%,50%)`;
      thumb.style.left = sa * 100 + '%'; thumb.style.top = (1 - va) * 100 + '%'; thumb.style.background = cur;
      hthumb.style.left = (hu / 360) * 100 + '%'; hthumb.style.background = `hsl(${hu},100%,50%)`;
      if (document.activeElement !== hex) hex.value = cur.toUpperCase();
      toRgb(cur).forEach((v, i) => { if (document.activeElement !== rgbIn[i]) rgbIn[i].value = v; });
      prevNew.style.background = cur;
      if (fromPick) o.onInput(cur);
    };
    const drag = (el, fn) => {
      el.onpointerdown = (e) => {
        e.preventDefault(); el.setPointerCapture(e.pointerId);
        const mv = (ev) => { const r = el.getBoundingClientRect(); fn(clamp((ev.clientX - r.left) / r.width, 0, 1), clamp((ev.clientY - r.top) / r.height, 0, 1)); sync(true); };
        const up = () => { el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); commit(cur); };
        mv(e); el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up);
      };
    };
    drag(field, (x, y) => { sa = x; va = 1 - y; });
    drag(hue, (x) => { hu = Math.min(359.9, x * 360); });
    hex.oninput = () => { const n = norm(hex.value); if (n) { [hu, sa, va] = rgbToHsv(...toRgb(n)); sync(true); } };
    hex.onchange = () => { const n = norm(hex.value); if (n) commit(n); else hex.value = cur.toUpperCase(); };
    hex.onkeydown = (e) => { if (e.key === 'Enter') hex.blur(); };
    rgbIn.forEach((inp) => {
      inp.oninput = () => { const v = rgbIn.map((x) => clamp(+x.value || 0, 0, 255)); [hu, sa, va] = rgbToHsv(...v); sync(true); };
      inp.onchange = () => commit(cur);
    });

    const tools = h('div', { class: 'cp-tools' }, h('div', { class: 'cp-prev' }, prevNew, prevOld));
    if (window.EyeDropper) {
      tools.append(h('button', { class: 'ib cp-eye', title: 'Pick a color from the screen', html: '<svg viewBox="0 0 24 24"><path d="m2 22 1-1h3l9-9"/><path d="M3 21v-3l9-9"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z"/></svg>',
        onclick: async (e) => {
          e.preventDefault(); window.__inkPickerBusy = true;
          try { const { sRGBHex } = await new EyeDropper().open(); [hu, sa, va] = rgbToHsv(...toRgb(sRGBHex)); sync(true); commit(cur); }
          catch { /* cancelled */ } finally { setTimeout(() => (window.__inkPickerBusy = false), 200); }
        } }));
    }
    const fields = h('div', { class: 'cp-fields' },
      h('label', {}, h('span', {}, 'Hex'), hex), ...rgbIn.map((inp, i) => h('label', {}, h('span', {}, 'RGB'[i]), inp)));
    body.append(field, hue, h('div', { class: 'cp-bottom' }, tools, fields));
    const recent = getRecent();
    if (recent.length) { const r = h('div', { class: 'cp-row cp-recent' }); recent.forEach((c) => r.append(swatch(c))); body.append(r); }
    sync(false);
  }

  draw();
  return root;
}

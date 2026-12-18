import { captureTextRange, restoreTextRange, formatRuns } from './pdf-selection.js';
// PDF annotation layer: rendering + interactive tools + property bar
import { fontAccessButton, h, icon, ib, esc, uid, clamp, modal, pickFile, readAsDataURL, showMenu, hideMenu, selectionMenu, HL_COLORS, toast, TTS, getSystemFonts, cachedSystemFonts, SYMBOL_FONT_RE } from '../util.js';
import { arrowHead, lineShapes, LINE_STYLES, scriptMetrics, cssFontFamily, textFontSpec, STD_FONTS } from './pdf-export.js';
import { findParagraph, caretAtPoint, setTextCaret, renderParagraphText, readParagraphRuns, paragraphFirstLine, fitParagraphLines } from './pdf-paragraph.js';
import { graphicsSvg } from './pdf-graphics.js';
import { imageCanvas, imageCopyMenu } from './pdf-image-copy.js';
import { colorPanel } from '../ui/color-picker.js';

const NS = 'http://www.w3.org/2000/svg';
const S = (tag, attrs = {}) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v); return e; };
const PALETTE = ['#ffd400', '#ff6b6b', '#5fd068', '#4dabf7', '#b197fc', '#f783ac', '#ff922b', '#111111', '#ffffff'];
const RECTLIKE = new Set(['rect', 'ellipse', 'whiteout', 'text', 'image']);

const coverBackgroundsByCanvas = new WeakMap();

const POLYGONS = {
  triangle: [[0.5, 0], [1, 1], [0, 1]],
  diamond: [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]],
  pentagon: [[0.5, 0], [1, 0.38], [0.81, 1], [0.19, 1], [0, 0.38]],
  hexagon: [[0.25, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0.25, 1], [0, 0.5]],
  star: [[0.5, 0], [0.62, 0.35], [1, 0.38], [0.7, 0.6], [0.81, 1], [0.5, 0.77], [0.19, 1], [0.3, 0.6], [0, 0.38], [0.38, 0.35]],
  chevron: [[0, 0], [0.65, 0], [1, 0.5], [0.65, 1], [0, 1], [0.35, 0.5]],
};
function polygonPoints(vertices, x, y, w, h) {
  return vertices.map(([u, v]) => [x + u * w, y + v * h].join(',')).join(' ');
}

export const TOOLS = [
  { id: 'select', icon: 'cursor', title: 'Select text and annotations · Drag on empty space to copy an area (V)', key: 'v' },
  { id: 'hand', icon: 'hand', title: 'Pan (H)', key: 'h' },
  { id: 'edittext', icon: 'edit', title: 'Edit (E)', key: 'e' },
  '|',
  { id: 'highlight', icon: 'highlight', title: 'Highlight (Alt+H)', props: ['color', 'width', 'opacity', 'border'], key: 'H' },
  { id: 'underline', icon: 'underline', title: 'Underline text', props: ['color', 'lineStyle', 'lineWidth'] },
  { id: 'strike', icon: 'strike', title: 'Strikethrough text', props: ['color', 'lineStyle', 'lineWidth'] },
  '|',
  { id: 'pen', icon: 'pen', title: 'Draw (P)', props: ['color', 'width', 'opacity'], key: 'p' },
  { id: 'rect', icon: 'rect', title: 'Rectangle (R)', props: ['color', 'fill', 'width', 'opacity'], key: 'r' },
  { id: 'ellipse', icon: 'ellipse', title: 'Ellipse (O)', props: ['color', 'fill', 'width', 'opacity'], key: 'o' },
  { id: 'line', icon: 'line', title: 'Line (L)', props: ['color', 'width', 'opacity'], key: 'l' },
  { id: 'arrow', icon: 'arrow', title: 'Arrow (A)', props: ['color', 'width', 'opacity'], key: 'a' },
  '|',
  { id: 'text', icon: 'text', title: 'Add text (T)', props: ['color', 'textfmt'], key: 't' },
  { id: 'note', icon: 'note', title: 'Sticky note (N)', props: ['color'], key: 'n' },
  { id: 'image', icon: 'image', title: 'Insert image (I)', key: 'i' },
  { id: 'signature', icon: 'sign', title: 'Signature (S)', key: 's' },
  { id: 'stamp', icon: 'stamp', title: 'Stamp' },
  { id: 'whiteout', icon: 'whiteout', title: 'Whiteout / redact area (W)', props: ['fill'], key: 'w' },
  { id: 'eraser', icon: 'eraser', title: 'Eraser — click or drag over annotations (X)', key: 'x' },
];
const TOOL_CURSORS = {
  highlight: ['highlight.svg', 17, 18],
  pen: ['pen.svg', 17, 19],
  note: ['note.svg', 4, 19],
  stamp: ['stamp.svg', 11, 16],
  eraser: ['eraser.svg', 6, 17],
};

const DEFAULT_PROPS = {
  highlight: { color: '#ffd400', opacity: 0.4, borderColor: '', borderWidth: 1, textOnly: true, width: 18 }, underline: { color: '#e5484d', lineStyle: 'solid', lineWidth: 0 }, strike: { color: '#e5484d', lineStyle: 'solid', lineWidth: 0 },
  pen: { color: '#e5484d', width: 2.5, opacity: 1 }, rect: { color: '#e5484d', fill: '', width: 2, opacity: 1 },
  ellipse: { color: '#e5484d', fill: '', width: 2, opacity: 1 }, line: { color: '#e5484d', width: 2, opacity: 1 },
  arrow: { color: '#e5484d', width: 2, opacity: 1 },
  text: { color: '#111111', font: 'Helvetica', fontSize: 14, bold: false, italic: false, underline: false, ulStyle: 'solid', strike: false, script: '', align: 'left', bg: '', borderColor: '', borderWidth: 1 },
  edittext: { color: '#111111', font: 'Helvetica', bold: false, italic: false }, note: { color: '#ffd400' }, whiteout: { fill: '#ffffff' },
};

export class PdfTools {
  constructor(app) {
    this.app = app;
    this.tool = 'select';
    this.props = structuredClone(DEFAULT_PROPS);
    this.selected = null; // {key, id}
    this.pending = null;  // image waiting to be placed
    getSystemFonts();     // warm installed system fonts cache early
    this.toolCursorImg = h('img', { alt: '', draggable: 'false' });
    this.toolCursor = h('div', { id: 'tool-cursor', hidden: true }, this.toolCursorImg);
    document.body.append(this.toolCursor);
    this.onToolMove = (e) => { this.lastPtr = e; this.moveToolCursor(e); };
    this.hideToolCursor = () => { if (this.toolCursor) this.toolCursor.hidden = true; };
    addEventListener('pointermove', this.onToolMove, true);
    addEventListener('blur', this.hideToolCursor);
    addEventListener('keydown', this.onKey = (e) => this.key(e));
    // Options popover: close on any click outside it, or when the window loses focus
    this.onDocDown = (e) => {
      const bar = this.app.ui.propbar;
      if (e.target.closest?.('.cp-float, .ls-menu, .size-float')) return; // floating colour picker, line menu, or font-size list
      if (!e.target.closest?.('.sw-more, .ls-btn, .tf-caret')) this.closeOverlay?.(); // the opener toggles itself
      if (e.target.closest?.('#ctx-menu, #ctx-submenu')) return;         // right-click menu handles its own clicks
      if (bar.hidden || bar.contains(e.target)) return;
      if (this.popAnchor === 'tool' && this.btns?.[this.tool]?.contains(e.target)) this.skipReopen = true;
      this.closePop();
    };
    this.onBlur = () => { if (window.__inkPickerBusy) return; this.closePop(); };
    this.onWin = () => this.placePop();
    addEventListener('pointerdown', this.onDocDown, true);
    addEventListener('blur', this.onBlur);
    addEventListener('resize', this.onWin);
  }
  destroy() {
    removeEventListener('keydown', this.onKey);
    removeEventListener('pointerdown', this.onDocDown, true);
    removeEventListener('pointermove', this.onToolMove, true);
    removeEventListener('blur', this.hideToolCursor);
    removeEventListener('blur', this.onBlur);
    removeEventListener('resize', this.onWin);
    this.toolCursor?.remove();
    this.closePop();
  }
  moveToolCursor(e) {
    const spec = TOOL_CURSORS[this.app.scrollEl?.dataset.tool];
    const overPage = spec && e.target?.closest?.('.pdf-scroll');
    if (!spec || !overPage || !this.toolCursor) {
      if (this.toolCursor && !this.toolCursor.hidden) this.toolCursor.hidden = true;
      return;
    }
    if (this.toolCursorImg.dataset.icon !== spec[0]) {
      this.toolCursorImg.src = chrome.runtime.getURL('viewer/cursors/' + spec[0]);
      this.toolCursorImg.dataset.icon = spec[0];
    }
    if (this.toolCursor.hidden) this.toolCursor.hidden = false;
    this.toolCursor.style.transform = `translate3d(${e.clientX - spec[1]}px, ${e.clientY - spec[2]}px, 0)`;
    let nib = this.cursorNib;
    if (!nib) { nib = this.cursorNib = h('i', { class: 'cursor-nib' }); this.toolCursor.prepend(nib); }
    const pr = this.props[this.tool];
    const showNib = this.tool === 'pen' || (this.tool === 'highlight' && pr?.textOnly === false);
    if (!showNib || !pr) { if (!nib.hidden) nib.hidden = true; return; }
    const d = Math.min(72, Math.max(3, (pr.width || 2) * (this.app.scale || 1)));
    nib.hidden = false;
    nib.style.width = nib.style.height = d + 'px';
    nib.style.background = pr.color || '#111';
    nib.style.opacity = pr.opacity ?? 1;
    nib.style.left = (spec[1] - d / 2) + 'px';
    nib.style.top = (spec[2] - d / 2) + 'px';
  }

  /* ---------------- floating options popover ---------------- */
  showPop() { const bar = this.app.ui.propbar; bar.hidden = false; bar.classList.add('pop'); this.placePop(); }
  closePop() { this.closeOverlay?.(); const bar = this.app.ui.propbar; bar.hidden = true; bar.classList.remove('pop'); this.popAnchor = null; }
  placePop() {
    const bar = this.app.ui.propbar; if (bar.hidden) return;
    let r;
    if (this.popAnchor === 'sel') {
      const inner = this.selected && this.app.views.get(this.selected.key)?.inner;
      const box = inner?.querySelector('.sel-box') || inner?.querySelector(`[data-id="${this.selected.id}"]`);
      r = box?.getBoundingClientRect();
      const sr = this.app.scrollEl?.getBoundingClientRect();
      if (!r || (sr && (r.bottom < sr.top || r.top > sr.bottom))) return this.closePop();
    } else r = this.btns?.[this.tool]?.getBoundingClientRect();
    if (!r) return this.closePop();
    const W = bar.offsetWidth, H = bar.offsetHeight, M = 10;
    const x = clamp(r.left + r.width / 2 - W / 2, M, Math.max(M, innerWidth - W - M));
    let y = r.bottom + 10, up = false;
    if (y + H > innerHeight - M && r.top - 10 - H > M) { y = r.top - 10 - H; up = true; }
    bar.style.left = Math.round(x) + 'px';
    bar.style.top = Math.round(Math.max(M, y)) + 'px';
    bar.style.setProperty('--ax', clamp(r.left + r.width / 2 - x, 18, W - 18) + 'px');
    bar.classList.toggle('up', up);
  }

  annots(key) { return (this.app.state.annots[key] ||= []); }
  find(key, id) { return this.annots(key).find((a) => a.id === id); }

  /* ---------------- toolbar ---------------- */
  buildToolbar(container) {
    container.innerHTML = '';
    let grp = h('div', { class: 'group' });
    container.append(grp);
    this.btns = {};
    for (const t of TOOLS) {
      if (t === '|') { grp = h('div', { class: 'group' }); container.append(grp); continue; }
      if (['ellipse', 'line', 'arrow'].includes(t.id)) continue;
      if (t.id === 'rect') {
        const button = ib('shapes', 'Shapes', () => {
          const r = button.getBoundingClientRect();
          const items = TOOLS.filter(tool => ['rect','ellipse','line','arrow'].includes(tool.id))
            .map(tool => ({ icon: tool.icon, label: tool.title.split(' (')[0], kbd: tool.key.toUpperCase(), run: () => this.setTool(tool.id) }));
          for (const name of Object.keys(POLYGONS)) {
            items.push({ icon: name, label: name[0].toUpperCase() + name.slice(1), run: () => this.setTool('rect', name) });
          }
          showMenu(r.left, r.bottom + 4, items);
        }, { 'aria-haspopup': 'menu' });
        for (const id of ['rect','ellipse','line','arrow']) this.btns[id] = button;
        grp.append(button);
        continue;
      }
      const b = ib(t.icon, t.title, () => this.setTool(t.id));
      this.btns[t.id] = b; grp.append(b);
    }
    this.app.scrollEl?.addEventListener('scroll', () => this.placePop(), { passive: true });
    this.setTool('select');
  }

  async setTool(id, polygon = null) {
    this.polygon = polygon;
    // leave any in-progress text edit before the tool changes
    document.querySelector('.a-text[contenteditable="true"]')?.blur();
    // clicking the active tool again just closes its popover
    if (id === this.tool && this.skipReopen) { this.skipReopen = false; return; }
    this.skipReopen = false;
    if (id === 'image') { const f = await pickFile('image/*'); if (!f) return; await this.prepareImage(await readAsDataURL(f)); }
    else if (id === 'signature') { const src = await this.signatureDialog(); if (!src) return; await this.prepareImage(src, 180); }
    else if (id === 'stamp') { const src = await this.stampDialog(); if (!src) return; await this.prepareImage(src, 160); }
    else this.pending = null;
    const prevTool = this.tool;
    if (id !== prevTool) { this.app.clearGraphic(); }
    this.tool = id;
    for (const button of new Set(Object.values(this.btns))) button.classList.toggle('on', button === this.btns[id]);
    this.btns.edittext.setAttribute('aria-pressed', String(id === 'edittext'));
    this.deselect();
    this.app.scrollEl.classList.toggle('hand', id === 'hand');
    this.app.scrollEl.dataset.tool = this.pending && id !== 'stamp' ? 'place' : id;
    if (this.lastPtr) this.moveToolCursor(this.lastPtr);
    else if (!TOOL_CURSORS[this.app.scrollEl.dataset.tool]) this.toolCursor.hidden = true;
    this.app.scrollEl.classList.toggle('edit-text-mode', id === 'edittext');
    for (const pv of this.app.views.values()) this.attachCapture(pv);
    this.renderPropbar(true);
    if ((prevTool === 'edittext') !== (id === 'edittext') && this.app.sbTab === 'pages') {
      this.app.sidebarRefresh?.();
    }
    if (this.pending) toast('Click on a page to place it', '', 2000);
    if (id === 'edittext') toast('Click text to edit. Right-click a graphic for actions. Shift-click to select multiple.', '', 3200);
  }

  async prepareImage(src, maxW = 220) {
    const img = new Image(); img.src = src; await img.decode();
    const w = Math.min(maxW, img.naturalWidth), hgt = w * img.naturalHeight / img.naturalWidth;
    this.pending = { src, w, h: hgt };
  }

  /* ---------------- property bar ---------------- */
  /** Tool-default popover only. A selected object is edited from the right-click menu. */
  renderPropbar(force) {
    const bar = this.app.ui.propbar;
    if (this.selected && this.find(this.selected.key, this.selected.id)) { if (this.popAnchor) this.closePop(); return; }
    if (!force && bar.hidden) return;
    this.closeOverlay?.();
    this.popAnchor = 'tool';
    const p = this.props[this.tool] || {};
    let fields = TOOLS.find((t) => t.id === this.tool)?.props || [];
    if (this.tool === 'highlight' && p.textOnly !== false) fields = fields.filter((f) => f !== 'width');
    bar.innerHTML = '';
    if (!fields.length) {
      const hint = this.pending ? 'Click on a page to place it. Drag its corner to resize afterwards.'
        : this.tool === 'eraser' ? 'Click or drag across annotations to erase them.' : '';
      if (!hint) return this.closePop();
      bar.append(h('span', { class: 'hint', style: 'max-width:260px' }, hint));
      return this.showPop();
    }
    /** o.live = preview while dragging (no history entry), o.keep = don't rebuild the popover */
    const set = (k, v, o = {}) => {
      this.props[this.tool][k] = v;
      if (k === 'textOnly') for (const pv of this.app.views.values()) this.attachCapture(pv);
      this.strokePreview?.paint();
      if (!o.live && !o.keep && k !== 'opacity' && k !== 'width' && k !== 'fontSize') this.renderPropbar();
    };
    if (this.tool === 'highlight') {
      bar.append(this.toggleField('Text only', p.textOnly !== false, (v) => set('textOnly', v)));
      bar.append(h('hr'));
    }
    this.appendPropFields(bar, p, fields, set);
    this.showPop();
  }
  /** Colour, fill, thickness, opacity, and text formatting shared by the tool popover and the right-click menu. */
  appendPropFields(bar, p, fields, set, menu = false) {
    const cover = p.type ? p.type === 'whiteout' : this.tool === 'whiteout';
    // a "no fill" chip makes that row one swatch wider; reserve the same slot on the other row so the colours line up
    const reserveNone = menu && ((fields.includes('fill') && !cover) || fields.includes('border') || fields.includes('textborder') || fields.includes('textbg'));
    if (fields.includes('color')) bar.append(this.colorField('Color', p.color, (v, o) => set('color', v, o), false, reserveNone));
    if (fields.includes('fill')) {
      bar.append(this.colorField(cover ? 'Cover color' : 'Fill', p.fill, (v, o) => set('fill', v, o), !cover, false));
    }
    if (fields.includes('width')) {
      const marker = p.type === 'highlight' || (!p.type && this.tool === 'highlight');
      bar.append(this.range('Thickness', p.width ?? (marker ? 18 : 2), marker ? 4 : 0.5, marker ? 40 : 20, marker ? 1 : 0.5, (v) => set('width', v), false, () => p));
    }
    if (fields.includes('opacity')) bar.append(this.range('Opacity', p.opacity ?? 1, 0.1, 1, 0.05, (v) => set('opacity', v), true));
    if (fields.includes('lineStyle')) bar.append(this.lineStyleField(p.lineStyle || 'solid', p.color, (v) => set('lineStyle', v)));
    if (fields.includes('lineWidth')) {
      const auto = !p.lineWidth;
      const r = this.range('Thickness', p.lineWidth || 1.5, 0.5, 6, 0.25, (v) => { set('lineWidth', v); autoBtn.classList.remove('on'); });
      const autoBtn = h('button', { class: 'btn ghost mini' + (auto ? ' on' : ''), title: 'Match the text size', onclick: (e) => { e.preventDefault(); set('lineWidth', 0); } }, 'Auto');
      r.querySelector('.tool-meta')?.append(autoBtn);
      bar.append(r);
    }
    if (fields.includes('textfmt')) bar.append(this.textFormat(p, set));
    if (fields.includes('textbg')) bar.append(this.colorField('Background', p.bg || '', (v, o) => set('bg', v, o), true, false));
    if (fields.includes('textborder') || fields.includes('border')) {
      bar.append(this.colorField('Border', p.borderColor || '', (v, o) => set('borderColor', v, o), true, false));
      if (p.borderColor) bar.append(this.range('Border width', p.borderWidth || 1, 0.5, 8, 0.5, (v) => set('borderWidth', v, { keep: true })));
    }
  }
  /** Property controls for one annotation, refreshed in place as values change. */
  rangeProps(a, target) {
    let offset = 0;
    const run = a.runs?.find(r => (offset += r.text.replace(/\n/g, '').length) > target.start);
    return { ...a, ...run?.style, fontSize: a.fontSize * (run?.style?.sizeRatio ?? 1) };
  }

  styleRange(a, el, target, k, value) {
    a.text = el.innerText.replace(/\n$/, '');
    const runs = readParagraphRuns(el, a.text, a.runs);
    a.runs = formatRuns(runs, target, prev => {
      const next = { ...prev, [k]: value };
      if (k === 'fontSize') {
        next.sizeRatio = value / a.fontSize;
        delete next.fontSize;
      }
      if (k === 'script') {
        next.normalRatio ??= prev.sizeRatio ?? 1;
        next.sizeRatio = next.normalRatio * (value ? 0.7 : 1);
        next.raise = value === 'sup' ? 0.46 : value === 'sub' ? -0.3 : 0;
      }
      if (['font', 'bold', 'italic'].includes(k)) {
        next.css = { family: cssFontFamily(next.font || a.font),
          weight: (next.bold ?? a.bold) ? '700' : '400', style: (next.italic ?? a.italic) ? 'italic' : 'normal' };
      }
      return next;
    });
    renderParagraphText(el, a);
    fitParagraphLines(el, a);
    restoreTextRange(el, target);
  }

  annotPropNode(key, id, target) {
    const wrap = h('div', { class: 'menu-props' });
    if (target) wrap.classList.add('range-format');
    const fill = () => {
      this.closeOverlay?.();
      const annotation = this.find(key, id);
      const cur = annotation && target ? this.rangeProps(annotation, target) : annotation;
      wrap.replaceChildren();
      if (!cur) return;
      let fields = TOOLS.find((t) => t.id === toolForAnnot(cur))?.props || (RECTLIKE.has(cur.type) ? ['opacity'] : []);
      if (cur.type === 'highlight' && !cur.points) fields = fields.filter((f) => f !== 'width');
      if (!fields.length) return;
      const set = (k, v, o = {}) => {
        const a = this.find(key, id); if (!a) return;
        if (target) {
          if (!target.el.isContentEditable || k === 'align') return;
          this.styleRange(a, target.el, target, k, v);
          if (!o.live) {
            this.app.commit([key], { render: false });
            if (!o.keep) fill();
          }
          return;
        }
        if (['font', 'bold', 'italic'].includes(k)) { delete a.cssFont; delete a.css; }
        if (k === 'fontSize' && a.baselineOffset != null) a.baselineOffset *= v / a.fontSize;
        a[k] = v;
        const pv = this.app.views.get(key);
        const el = pv?.annotLayer?.querySelector(`[data-id="${id}"]`);
        const editing = a.type === 'text' && el?.isContentEditable;
        const menu = document.getElementById('ctx-menu');
        if (menu) menu.dataset.hold = '1';
        if (editing) {
          if (!o.live) a.text = el.innerText.replace(/\n$/, '');
          this.paintLiveText(el, a);
          if (!o.live) this.app.commit([key], { render: false });
        } else if (o.live) { if (pv) this.render(pv); }
        else this.app.commit([key]);
        if (menu) setTimeout(() => { delete menu.dataset.hold; }, 0);
        this.strokePreview?.paint();
        if (!o.live && !o.keep && k !== 'opacity' && k !== 'width' && k !== 'fontSize') fill();
      };
      this.appendPropFields(wrap, cur, fields, set, true);
      if (cur.type === 'image') wrap.append(this.posFields(cur, key));
      const menu = wrap.closest('#ctx-menu');
      if (menu && !menu.hidden) {
        const r = menu.getBoundingClientRect();
        if (r.bottom > innerHeight - 6) menu.style.top = Math.max(6, innerHeight - 6 - r.height) + 'px';
      }
    };
    fill();
    return wrap;
  }
  /** Update a text box that is still being edited, without rebuilding it and losing the caret. */
  paintLiveText(el, a) {
    const s = this.app.scale;
    const generic = a.font === 'Times' ? 'serif' : a.font === 'Courier' ? 'monospace' : 'sans-serif';
    const stdFam = cssFontFamily(a.font);
    const css = a.css || (a.cssFont ? { family: `"${a.cssFont}", ${a.generic || generic}`, weight: 'normal', style: 'normal' } : null);
    const sm = scriptMetrics(a);
    const shift = a.script === 'sup' ? -0.32 * a.fontSize : a.script === 'sub' ? 0.22 * a.fontSize : 0;
    const scaleX = a.scaleX ?? 1;
    const deco = [a.underline && 'underline', a.strike && 'line-through'].filter(Boolean).join(' ') || 'none';
    const ulMap = { solid: 'solid', double: 'double', thick: 'solid', dotted: 'dotted', dashed: 'dashed', longdash: 'dashed', dashdot: 'dashed', wavy: 'wavy' };
    Object.assign(el.style, {
      color: a.color, opacity: a.opacity ?? 1,
      fontSize: sm.size * s + 'px', lineHeight: (a.fontSize * (a.lh || 1.2) * s) + 'px',
      fontWeight: css ? css.weight : a.bold ? 700 : 400, fontStyle: css ? css.style : a.italic ? 'italic' : 'normal',
      fontFamily: css ? css.family : stdFam, textAlign: a.align || 'left', textIndent: (a.indent || 0) * s / scaleX + 'px',
      wordSpacing: a.wordSpacing ? a.wordSpacing * s + 'px' : '',
      textDecorationLine: deco, textDecorationStyle: ulMap[a.ulStyle] || 'solid',
      textDecorationThickness: a.ulStyle === 'thick' ? '0.14em' : '0.065em',
      transform: [a.rotation && `rotate(${a.rotation}deg)`, shift && `translateY(${shift * s}px)`, scaleX !== 1 && `scaleX(${scaleX})`].filter(Boolean).join(' '),
      transformOrigin: 'left top',
      background: a.bg || 'transparent',
      boxShadow: a.borderColor ? `0 0 0 ${(a.borderWidth || 1) * s}px ${a.borderColor}` : 'none',
    });
    if (a.nowrap && el.offsetWidth) { a.w = +(el.offsetWidth * scaleX / s).toFixed(2); a.h = +(el.offsetHeight / s).toFixed(2); }
  }
  /** Font + size on one row, then a Word-style formatting row (B I U S x² x₂ | align) */
  textFormat(p, set) {
    const box = h('div', { class: 'tf' });
    const font = h('select', { class: 'sel tf-font', title: 'Font' });
    const curFont = p.font || 'Helvetica';
    const stdGroup = h('optgroup', { label: 'Standard PDF fonts' });
    for (const [v, l, css] of [['Helvetica', 'Helvetica / Arial', 'Helvetica,Arial,sans-serif'], ['Times', 'Times New Roman', '"Times New Roman",serif'], ['Courier', 'Courier New', '"Courier New",monospace']])
      stdGroup.append(h('option', { value: v, selected: curFont === v, style: `font-family:${css}` }, l));
    font.append(stdGroup);
    const fillSysFonts = (list) => {
      font.querySelector('optgroup[data-sys]')?.remove();
      const sysGroup = h('optgroup', { label: 'System fonts', 'data-sys': '1' });
      const items = [...list];
      if (curFont && !STD_FONTS.has(curFont) && !items.some((f) => f.toLowerCase() === curFont.toLowerCase())) items.unshift(curFont);
      for (const f of items) {
        const opt = h('option', { value: f, selected: curFont === f }, f);
        if (!SYMBOL_FONT_RE.test(f)) opt.style.fontFamily = `"${f.replace(/"/g, '')}", sans-serif`;
        sysGroup.append(opt);
      }
      if (sysGroup.children.length) font.append(sysGroup);
      font.value = curFont;
    };
    const cached = cachedSystemFonts();
    if (cached) fillSysFonts(cached);
    else {
      if (curFont && !STD_FONTS.has(curFont)) fillSysFonts([curFont]);
      getSystemFonts().then((list) => { if (font.isConnected) fillSysFonts(list); });
    }
    font.onchange = () => set('font', font.value);
    const size = h('input', { class: 'inp tf-size', type: 'text', inputmode: 'decimal', value: +(+(p.fontSize || 14)).toFixed(1), title: 'Font size' });
    size.onchange = () => set('fontSize', clamp(+size.value || 14, 4, 144), { keep: true });
    size.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') size.blur(); else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); step(e.key === 'ArrowUp' ? 1 : -1); } };
    const step = (d) => { const v = clamp(Math.round((+size.value || 14) + d), 4, 144); size.value = v; set('fontSize', v, { keep: true }); };
    const caret = h('button', { class: 'tf-caret', title: 'Choose a size', html: '<svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>' });
    caret.onclick = (e) => {
      e.preventDefault(); e.stopPropagation();
      const wasOpen = this.sizeMenu?.btn === caret;
      this.closeOverlay?.();
      if (wasOpen) return;
      const cur = Math.round(+size.value);
      const menu = h('div', { class: 'menu size-float' });
      for (const n of [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72]) {
        menu.append(h('button', { class: 'menu-item' + (cur === n ? ' on' : ''), onclick: (ev) => { ev.preventDefault(); size.value = n; set('fontSize', n, { keep: true }); close(); },
          html: `${cur === n ? icon('check') : '<svg></svg>'}<span>${n}</span>` }));
      }
      menu.addEventListener('mousedown', (ev) => ev.preventDefault());
      document.body.append(menu);
      const on = menu.querySelector('.on');
      if (on) menu.scrollTop = Math.max(0, on.offsetTop - menu.clientHeight / 2);
      const r = combo.getBoundingClientRect(), W = menu.offsetWidth, H = menu.offsetHeight, M = 8;
      let x = r.left, y = r.bottom + 4;
      if (y + H > innerHeight - M) y = Math.max(M, r.top - 4 - H);
      menu.style.left = clamp(x, M, innerWidth - W - M) + 'px'; menu.style.top = y + 'px';
      const close = () => { menu.remove(); if (this.sizeMenu?.menu === menu) this.sizeMenu = null; if (this.closeOverlay === close) this.closeOverlay = null; };
      this.sizeMenu = { btn: caret, menu }; this.closeOverlay = close;
    };
    const combo = h('div', { class: 'tf-combo' }, size, caret);
    box.append(h('div', { class: 'tf-row' }, h('span', { class: 'tf-lbl' }, 'Font'), font, fontAccessButton(font, fillSysFonts),
      h('span', { class: 'tf-lbl' }, 'Size'), combo,
      h('div', { class: 'group' },
        h('button', { class: 'ib', title: 'Decrease font size', html: '<span class="tf-aa"><span class="tf-a-sm">A</span><span class="tf-sign">−</span></span>', onclick: (e) => { e.preventDefault(); step(-1); } }),
        h('button', { class: 'ib', title: 'Increase font size', html: '<span class="tf-aa"><span class="tf-a-lg">A</span><span class="tf-sign">+</span></span>', onclick: (e) => { e.preventDefault(); step(1); } }))));

    const tog = (k, title, html, val = !p[k]) => h('button', { class: 'ib' + (p[k] ? ' on' : ''), title, html, onclick: (e) => { e.preventDefault(); set(k, val); } });
    const scr = (v, title, html) => h('button', { class: 'ib' + (p.script === v ? ' on' : ''), title, html, onclick: (e) => { e.preventDefault(); set('script', p.script === v ? '' : v); } });
    const al = (v, title, d) => h('button', { class: 'ib' + ((p.align || 'left') === v ? ' on' : ''), title, onclick: (e) => { e.preventDefault(); set('align', v); },
      html: `<svg viewBox="0 0 24 24"><path d="${d}"/></svg>` });
    box.append(h('div', { class: 'tf-row' },
      h('div', { class: 'group' },
        tog('bold', 'Bold (Ctrl+B)', '<b style="font:700 14px Georgia">B</b>'),
        tog('italic', 'Italic (Ctrl+I)', '<i style="font:italic 600 14px Georgia">I</i>'),
        tog('underline', 'Underline (Ctrl+U)', '<span style="font:600 14px Georgia;text-decoration:underline;text-underline-offset:2px">U</span>'),
        tog('strike', 'Strikethrough', '<span style="font:600 14px Georgia;text-decoration:line-through">S</span>')),
      h('div', { class: 'group' },
        scr('sup', 'Superscript (Ctrl+Shift+=)', '<span style="font:600 13px Georgia">x<sup style="font-size:9px">2</sup></span>'),
        scr('sub', 'Subscript (Ctrl+=)', '<span style="font:600 13px Georgia">x<sub style="font-size:9px">2</sub></span>')),
      h('div', { class: 'group' },
        al('left', 'Align left', 'M4 6h16M4 10h10M4 14h16M4 18h10'),
        al('center', 'Center', 'M4 6h16M7 10h10M4 14h16M7 18h10'),
        al('right', 'Align right', 'M4 6h16M10 10h10M4 14h16M10 18h10'))));
    if (p.underline) box.append(h('div', { class: 'tf-row' }, h('span', { class: 'tf-lbl' }, 'Underline'),
      this.lineStyleSelect(p.ulStyle || 'solid', p.color, (v) => set('ulStyle', v))));
    return box;
  }

  /** Word-style underline type picker with drawn previews */
  lineStyleSelect(value, color, onPick) {
    const prev = (st) => {
      const shapes = lineShapes(4, 92, 9, st, 1.6);
      return `<svg viewBox="0 0 96 18" class="ls-prev">${shapes.map((s) => `<polyline points="${s.pts.map((q) => q.join(',')).join(' ')}" fill="none" stroke="currentColor" stroke-width="${s.width}"${s.dash ? ` stroke-dasharray="${s.dash.join(' ')}"` : ''}${s.round ? ' stroke-linecap="round"' : ''}/>`).join('')}</svg>`;
    };
    const btn = h('button', { class: 'ls-btn', title: 'Line type', html: `<span class="ls-pv" style="color:${color || 'currentColor'}">${prev(value)}</span><span class="ls-caret">▾</span>` });
    btn.onclick = (e) => {
      e.preventDefault(); e.stopPropagation();
      const wasOpen = this.lsMenu?.btn === btn;
      this.closeOverlay?.();
      if (wasOpen) return;
      const menu = h('div', { class: 'ls-menu' });
      for (const [v, l] of LINE_STYLES) menu.append(h('button', { class: 'ls-item' + (v === value ? ' on' : ''), title: l,
        html: `<span class="ls-pv" style="color:${color || 'currentColor'}">${prev(v)}</span><span class="ls-name">${l}</span><span class="ls-check">${v === value ? '✓' : ''}</span>`,
        onclick: (ev) => { ev.preventDefault(); close(); onPick(v); } }));
      menu.addEventListener('mousedown', (ev) => ev.preventDefault());
      document.body.append(menu);
      const r = btn.getBoundingClientRect(), W = menu.offsetWidth, H = menu.offsetHeight, M = 8;
      let x = r.right - W, y = r.bottom + 6;
      if (y + H > innerHeight - M) y = Math.max(M, r.top - 6 - H);
      menu.style.left = clamp(x, M, innerWidth - W - M) + 'px'; menu.style.top = y + 'px';
      const close = () => { menu.remove(); if (this.lsMenu?.menu === menu) this.lsMenu = null; if (this.closeOverlay === close) this.closeOverlay = null; };
      this.lsMenu = { btn, menu }; this.closeOverlay = close;
    };
    const wrap = h('div', { class: 'ls-wrap' }, btn);
    return wrap;
  }
  lineStyleField(value, color, onPick) { return h('div', { class: 'pf-row' }, h('span', { class: 'tf-lbl' }, 'Line type'), this.lineStyleSelect(value, color, onPick)); }

  colorField(label, value, onChange, allowNone = false, reserveNone = false) {
    const wrap = h('div', { class: 'cf' });
    const row = h('label', {}, h('span', { class: 'cf-name' }, label));
    const sw = h('div', { class: 'swatches' });
    const mark = (v) => {
      sw.querySelectorAll('.sw-c[data-c]').forEach((b) => b.classList.toggle('on', b.dataset.c === (v || '')));
      const custom = !!v && !PALETTE.includes(v);
      more.classList.toggle('on', custom || !!panel);
    };
    if (allowNone) sw.append(h('button', { class: 'sw-c sw-none', 'data-c': '', title: 'No fill', onclick: (e) => { e.preventDefault(); onChange(''); } }));
    else if (reserveNone) sw.append(h('span', { class: 'sw-slot' }));
    for (const c of PALETTE) sw.append(h('button', { class: 'sw-c', 'data-c': c, style: `background:${c}`, title: c.toUpperCase(), onclick: (e) => { e.preventDefault(); onChange(c); } }));
    let panel = null, panelRO = null, panelRaf = 0;
    const more = h('button', { class: 'sw-c sw-more', title: 'More colors…', 'aria-expanded': 'false' });
    const closePanel = () => {
      if (!panel) return;
      cancelAnimationFrame(panelRaf);
      panelRO?.disconnect(); panelRO = null;
      panel.remove(); panel = null;
      more.setAttribute('aria-expanded', 'false');
      mark(value);
      if (this.closeOverlay === closePanel) this.closeOverlay = null;
    };
    more.onclick = (e) => {
      e.preventDefault(); e.stopPropagation();
      if (panel) return closePanel();
      this.closeOverlay?.(); // only one overlay (picker / line menu) at a time
      panel = colorPanel({
        value: value || '#000000',
        tab: value && !PALETTE.includes(value) ? 'custom' : 'swatches',
        onInput: (v) => { value = v; onChange(v, { live: true }); mark(v); },
        onCommit: (v) => { value = v; onChange(v, { keep: true }); mark(v); },
        onNone: allowNone ? () => { value = ''; closePanel(); onChange(''); } : null,
      });
      panel.classList.add('cp-float');
      more.setAttribute('aria-expanded', 'true');
      // floating overlay anchored under the “+” chip — doesn't push the other options down
      document.body.append(panel);
      const place = () => {
        if (!panel) return;
        const r = more.getBoundingClientRect(), W = panel.offsetWidth, H = panel.offsetHeight, M = 8;
        let x = r.right - W + 6, y = r.bottom + 8;
        if (y + H > innerHeight - M) y = Math.max(M, r.top - 8 - H);
        panel.style.left = clamp(x, M, innerWidth - W - M) + 'px'; panel.style.top = y + 'px';
      };
      place();
      panelRO = new ResizeObserver(() => { cancelAnimationFrame(panelRaf); panelRaf = requestAnimationFrame(place); });
      panelRO.observe(panel);
      this.closeOverlay = closePanel;
      mark(value);
    };
    sw.append(more);
    row.append(sw);
    wrap.append(row);
    mark(value);
    return wrap;
  }
  /** X / Y so an image can be nudged without dragging. */
  posFields(a, key) {
    const box = h('div', { class: 'pos-row' });
    const pv = () => this.app.views.get(key);
    for (const [label, k] of [['X', 'x'], ['Y', 'y']]) {
      const inp = h('input', { class: 'inp pos-in', type: 'number', step: '1', value: Math.round(a[k] || 0) });
      const apply = (commit) => {
        const cur = this.find(key, a.id); if (!cur) return;
        cur[k] = +inp.value || 0;
        const menu = document.getElementById('ctx-menu');
        if (menu) menu.dataset.hold = '1';
        if (commit) this.app.commit([key]);
        else { const view = pv(); if (view) this.render(view); }
        if (menu) setTimeout(() => { delete menu.dataset.hold; }, 0);
      };
      inp.oninput = () => apply(false);
      inp.onchange = () => apply(true);
      box.append(h('label', {}, label, inp));
    }
    return box;
  }
  toggleField(label, on, onChange) {
    const btn = h('button', {
      class: 'switch' + (on ? ' on' : ''), type: 'button', role: 'switch', 'aria-checked': on ? 'true' : 'false',
      title: on ? 'Highlight follows the text you select' : 'Drag to highlight any area',
      onclick: (e) => { e.preventDefault(); onChange(!on); },
    });
    return h('label', { class: 'tool-row' }, h('span', { class: 'tool-name' }, label), btn);
  }
  range(label, val, min, max, step, onChange, pct, preview) {
    const show = (v) => pct ? Math.round(v * 100) + '%' : (step >= 1 ? String(Math.round(+v)) : String(+v));
    const out = h('span', { class: 'thick-num' }, show(val));
    const r = h('input', { type: 'range', min, max, step, value: val });
    const meta = h('span', { class: 'tool-meta' }, out);
    let dot;
    const paint = () => {
      if (!dot || !preview) return;
      const src = preview();
      const marker = src.type === 'highlight' || (!src.type && this.tool === 'highlight');
      const w = src.width ?? (marker ? 18 : 2);
      const d = marker ? 4 + Math.min(40, w) / 40 * 12 : 3 + Math.min(20, w) / 20 * 11;
      dot.style.width = dot.style.height = d + 'px';
      dot.style.background = src.color || '#111';
      dot.style.opacity = src.opacity ?? 1;
    };
    r.oninput = () => { out.textContent = show(r.value); onChange(+r.value); paint(); };
    if (preview) {
      dot = h('i', { class: 'nib' });
      meta.prepend(h('span', { class: 'nib-well' }, dot));
      this.strokePreview = { paint };
      paint();
    }
    return h('label', { class: 'tool-row' }, h('span', { class: 'tool-name' }, label), h('div', { class: 'tool-ctrl' }, r, meta));
  }

  /* ---------------- rendering ---------------- */
  render(pv) {
    const layer = pv.annotLayer; if (!layer) return;
    this.finishTextEdit(pv);
    const s = this.app.scale;
    layer.innerHTML = '';
    const interactive = this.tool === 'select' || this.tool === 'eraser';
    const list = this.annots(pv.key);
    const hiddenTableText = this.app.hiddenTableText(pv);
    for (const span of pv.inner.querySelectorAll('.textLayer span[role=presentation]')) {
      span.classList.toggle('covered-table-text', hiddenTableText.has(this.app.textRuns.get(span)?.index));
    }
    for (const a of list) if (a.type === 'table-layout') {
      const [x, y, w, hh] = a.cover;
      const cover = h('div', { class: 'a-cover', style: `position:absolute;left:${x * s}px;top:${y * s}px;width:${w * s}px;height:${hh * s}px;background:${a.fill}` });
      layer.append(cover);
    }
    const paintImage = (image, id) => {
      const el = h('img', { class: id ? 'a-graphic-layer a-graphic-item' : 'a-graphic-layer', src: image.src, alt: '', draggable: 'false', 'data-id': id });
      Object.assign(el.style, { left: image.x * s + 'px', top: image.y * s + 'px', width: image.w * s + 'px', height: image.h * s + 'px' });
      layer.append(el);
    };
    for (const a of list) if (a.type === 'graphic-patch') for (const tile of a.tiles) paintImage(tile);
    for (const a of list) if (a.outlinePatch) paintImage(a.outlinePatch);
    for (const a of list) if (a.type === 'graphic-object' && a.asset) {
      paintImage({ ...a, src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(graphicsSvg([a]))}` }, a.id);
      if (a.foreground) paintImage(a.foreground);
    }
    // Sample each cover on the current canvas. Artwork-preserving renders
    // already contain the page colors, while ordinary canvases use CSS filters.
    const canvas = pv.inner.querySelector('canvas.pc');
    let backgrounds = canvas && coverBackgroundsByCanvas.get(canvas);
    if (canvas && !backgrounds) {
      backgrounds = new Map();
      coverBackgroundsByCanvas.set(canvas, backgrounds);
    }
    for (const a of list) if (a.type === 'text') {
      for (const [cx, cy, cw, ch] of a.covers || (a.cover ? [a.cover] : [])) {
        const cov = h('div', { class: 'a-cover text-cover' });
        const bounds = [cx, cy, cw, ch];
        const key = bounds.join(',');
        let background = a.coverColor || '#fff';
        if (canvas && !a.coverPoints) {
          if (!backgrounds.has(key)) backgrounds.set(key, this.app.sampleColors(pv, ...bounds).bg);
          background = backgrounds.get(key);
        }
        Object.assign(cov.style, { position: 'absolute', left: cx * s + 'px', top: cy * s + 'px', width: cw * s + 'px', height: ch * s + 'px', background, pointerEvents: 'none', zIndex: '0' });
        if (a.coverPoints) cov.style.clipPath = `polygon(${a.coverPoints.map(([x, y]) => `${(x - cx) * s}px ${(y - cy) * s}px`).join(',')})`;
        layer.append(cov);
      }
    }
    list.forEach((a, index) => {
      const op = a.opacity ?? 1;
      const z = String(index + 1);
      let svg = null;
      const add = (el, hitW) => {
        if (!svg) {
          svg = S('svg', { class: 'vec', viewBox: `0 0 ${pv.bw} ${pv.bh}`, preserveAspectRatio: 'none' });
          svg.style.zIndex = z;
          layer.append(svg);
        }
        el.dataset.id = a.id;
        el.style.cursor = interactive && this.tool === 'select' ? 'move' : '';
        el.style.pointerEvents = interactive ? '' : 'none';
        svg.append(el);
        if (hitW) { const hit = el.cloneNode(); hit.setAttribute('class', 'hit'); hit.setAttribute('stroke-width', hitW); hit.removeAttribute('stroke'); hit.setAttribute('stroke', 'transparent'); hit.dataset.id = a.id; hit.style.pointerEvents = interactive ? 'stroke' : 'none'; hit.style.cursor = el.style.cursor; svg.append(hit); }
      };
      switch (a.type) {
        case 'highlight':
          if (a.points) {
            add(S('polyline', { class: 'hl', points: a.points.map((p) => p.join(',')).join(' '), fill: 'none', stroke: a.color, 'stroke-width': a.width || 18, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: a.opacity ?? 0.4, style: 'mix-blend-mode:multiply' }), Math.max(16, (a.width || 18) + 8));
            break;
          }
          for (const [x, y, w, hh] of a.rects) {
            add(S('rect', { class: 'hl', x, y, width: w, height: hh, fill: a.color, stroke: 'none', opacity: a.opacity ?? 0.4, style: 'mix-blend-mode:multiply' }));
            if (a.borderColor) add(S('rect', { x, y, width: w, height: hh, fill: 'none', stroke: a.borderColor, 'stroke-width': a.borderWidth || 1 }));
          }
          break;
        case 'underline': case 'strike':
          for (const [x, y, w, hh] of a.rects) {
            const lw = a.lineWidth || Math.max(1, hh * (a.type === 'underline' ? 0.07 : 0.08));
            const st = a.lineStyle || 'solid';
            const yy = a.type === 'underline' ? y + hh - lw * (st === 'double' || st === 'wavy' ? 1.6 : 0.6) : y + hh * 0.55;
            for (const sh of lineShapes(x, x + w, yy, st, lw))
              add(S('polyline', { points: sh.pts.map((q) => q.join(',')).join(' '), fill: 'none', stroke: a.color, 'stroke-width': sh.width,
                'stroke-dasharray': sh.dash ? sh.dash.join(' ') : null, 'stroke-linecap': sh.round ? 'round' : 'butt', opacity: a.opacity ?? 1 }), 8);
          }
          break;
        case 'ink':
          add(S('polyline', { points: a.points.map((p) => p.join(',')).join(' '), fill: 'none', stroke: a.color, 'stroke-width': a.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: op }), Math.max(10, a.width + 8));
          break;
        case 'rect': case 'whiteout':
          if (a.vertices) {
            add(S('polygon', { points: polygonPoints(a.vertices, a.x, a.y, a.w, a.h), fill: a.fill || 'none',
              stroke: a.color, 'stroke-width': a.width, opacity: op }), a.fill ? 0 : 10);
            break;
          }
          add(S('rect', { class: a.type === 'whiteout' ? 'wo' : null, x: a.x, y: a.y, width: a.w, height: a.h, fill: a.type === 'whiteout' ? nightFill(a.fill || '#ffffff', this.app) : a.fill || 'none', stroke: a.type === 'whiteout' ? 'none' : a.color, 'stroke-width': a.width, opacity: a.type === 'whiteout' ? 1 : op, style: a.fill || a.type === 'whiteout' ? '' : 'pointer-events:stroke' }), a.fill || a.type === 'whiteout' ? 0 : 10);
          break;
        case 'ellipse':
          add(S('ellipse', { cx: a.x + a.w / 2, cy: a.y + a.h / 2, rx: a.w / 2, ry: a.h / 2, fill: a.fill || 'none', stroke: a.color, 'stroke-width': a.width, opacity: op }), a.fill ? 0 : 10);
          break;
        case 'line': case 'arrow':
          add(S('line', { x1: a.x1, y1: a.y1, x2: a.x2, y2: a.y2, stroke: a.color, 'stroke-width': a.width, 'stroke-linecap': 'round', opacity: op }), 10);
          if (a.type === 'arrow') add(S('polyline', { points: arrowHead(a.x1, a.y1, a.x2, a.y2, 6 + a.width * 3).map((p) => p.join(',')).join(' '), fill: 'none', stroke: a.color, 'stroke-width': a.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: op }));
          break;
        case 'text': {
          const d = h('div', { class: 'a-div a-text' + (a.edit ? ' is-edit' : ''), 'data-id': a.id });
          d.style.zIndex = z;
          const scaleX = a.scaleX ?? 1;
          const autoFit = a.nowrap && !!a.text;
          Object.assign(d.style, {
            left: a.x * s + 'px', top: a.y * s + 'px',
            ...(autoFit ? {} : { [a.nowrap ? 'minWidth' : 'width']: a.w * s / scaleX + 'px', minHeight: a.h * s + 'px' }),
            padding: (a.pad ?? 2) * s + 'px', whiteSpace: a.nowrap ? 'pre' : 'pre-wrap', textUnderlineOffset: '0.13em',
            pointerEvents: interactive || (a.edit && this.tool === 'edittext') ? 'auto' : 'none',
          });
          this.paintLiveText(d, a);
          if (a.paragraph || a.runs) {
            d.setAttribute('aria-label', 'Edit PDF paragraph');
            renderParagraphText(d, a);
          } else d.textContent = a.text;
          if ((a.cover || a.edit) && this.tool === 'select') {
            d.style.cursor = 'text';
            d.style.userSelect = 'text';
          }
          d.ondblclick = () => {
            if (this.app.minimalReader) return;
            if ((a.cover || a.edit) && this.tool === 'select') return;
            this.editText(pv, a, d);
          };
          layer.append(d);
          if (a.paragraph) fitParagraphLines(d, a);
          if (autoFit && d.offsetWidth) {
            a.w = +(d.offsetWidth * scaleX / s).toFixed(2);
            a.h = +(d.offsetHeight / s).toFixed(2);
          } else if (!a.nowrap && a.text && d.offsetHeight) {
            a.h = Math.max(a.h, +(d.offsetHeight / s).toFixed(2));
          }
          break;
        }
        case 'image': {
          const d = h('div', { class: 'a-div a-img', 'data-id': a.id, style: `z-index:${z}` }, h('img', { src: a.src, draggable: 'false', 'data-id': a.id }));
          Object.assign(d.style, { left: a.x * s + 'px', top: a.y * s + 'px', width: a.w * s + 'px', height: a.h * s + 'px', opacity: op, pointerEvents: interactive ? 'auto' : 'none' });
          layer.append(d);
          break;
        }
        case 'note': {
          const d = h('div', { class: 'a-div a-note', 'data-id': a.id, title: a.text || 'Note', style: `z-index:${z}`, html: icon('note') });
          Object.assign(d.style, { left: a.x * s + 'px', top: a.y * s + 'px', background: a.color, transform: `scale(${Math.max(0.7, Math.min(1.4, s))})`, transformOrigin: '0 0' });
          d.onclick = (e) => { if (!this.app.minimalReader && this.tool === 'select') { e.stopPropagation(); this.openNote(pv, a); } };
          layer.append(d);
          break;
        }
      }
    });
    layer.onpointerdown = (e) => this.annotPointerDown(e, pv);
    layer.oncontextmenu = (e) => {
      if (this.app.minimalReader) return;
      if (this.tool === 'edittext' && e.target.closest('.a-graphic-item')) return;
      if (!e.target.isContentEditable && e.target.closest('.a-text.is-edit') &&
          ['select', 'edittext'].includes(this.tool) && this.app.graphicSelectionAt(pv, this.app.toLocal(e, pv)).length > 1) return;
      const el = e.target.closest('[data-id]'); const id = el?.dataset.id; if (!id) return;
      const a0 = this.find(pv.key, id); if (!a0) return;
      // PDF text that was edited goes back to ordinary text selection in the select tool
      if (a0.type === 'text' && (a0.cover || a0.edit) && !el.isContentEditable && this.tool === 'select') return;
      // text boxes: formatting first, then editing and arrange actions
      if (a0.type === 'text') {
        e.preventDefault(); e.stopPropagation();
        this.select(pv.key, id);
        showMenu(e.clientX, e.clientY, this.textMenuItems(pv, a0, el));
        return;
      }
      if (a0.type === 'image') {
        e.preventDefault(); e.stopPropagation();
        this.select(pv.key, id);
        const items = [];
        const props = this.annotPropNode(pv.key, id);
        if (props.childElementCount) items.push({ node: props }, '-');
        items.push(
          imageCopyMenu('Copy image as', async () => ({ canvas: await imageCanvas(a0.src) })),
          { icon: 'copy', label: 'Cut', kbd: 'Ctrl+X', run: async () => { if (await this.copyImage(a0, true)) this.remove(pv.key, id); } },
          { icon: 'image', label: 'Replace image…', run: () => this.replaceImage(pv.key, id) },
          '-',
          { icon: 'copy', label: 'Duplicate', kbd: 'Ctrl+D', run: () => this.duplicate() },
          { icon: 'up', label: 'Bring to front', run: () => this.reorder(pv.key, id, 1) },
          { icon: 'down', label: 'Send to back', run: () => this.reorder(pv.key, id, -1) },
          '-',
          { icon: 'trash', label: 'Delete', kbd: 'Del', run: () => this.deleteSelected() });
        showMenu(e.clientX, e.clientY, items);
        return;
      }
      e.preventDefault(); e.stopPropagation();
      this.select(pv.key, id);
      const items = [];
      const props = this.annotPropNode(pv.key, id);
      if (props.childElementCount) items.push({ node: props }, '-');
      items.push(
        { icon: 'copy', label: 'Duplicate', kbd: 'Ctrl+D', run: () => this.duplicate() },
        { icon: 'up', label: 'Bring to front', run: () => this.reorder(pv.key, id, 1) },
        { icon: 'down', label: 'Send to back', run: () => this.reorder(pv.key, id, -1) },
        '-', { icon: 'trash', label: 'Delete', kbd: 'Del', run: () => this.deleteSelected() });
      showMenu(e.clientX, e.clientY, items);
    };
    this.drawSelection(pv);
  }

  drawSelection(pv) {
    pv.inner.querySelector('.sel-box')?.remove();
    if (!this.selected || this.selected.key !== pv.key) return;
    const a = this.find(pv.key, this.selected.id); if (!a) return;
    // text markups (highlight / underline / strike) are selected without a frame around them
    if (['highlight', 'underline', 'strike'].includes(a.type)) { if (this.popAnchor === 'sel') this.placePop(); return; }
    const b = bbox(a), s = this.app.scale, pad = 3;
    const box = h('div', { class: 'sel-box' });
    Object.assign(box.style, { left: (b.x * s - pad) + 'px', top: (b.y * s - pad) + 'px', width: (b.w * s + pad * 2) + 'px', height: (b.h * s + pad * 2) + 'px' });
    if (a.rotation) { box.style.transformOrigin = `${pad}px ${pad}px`; box.style.transform = `rotate(${a.rotation}deg)`; }
    if (RECTLIKE.has(a.type)) {
      const hd = h('div', { class: 'h' });
      hd.onpointerdown = (e) => this.resizeStart(e, pv, a);
      box.append(hd);
    }
    pv.inner.append(box);
    if (this.popAnchor === 'sel') this.placePop();
  }

  /* ---------------- capture layer for drawing tools ---------------- */
  attachCapture(pv) {
    pv.inner.querySelector('.draw-capture')?.remove();
    const t = this.tool;
    const freeHighlight = t === 'highlight' && this.props.highlight?.textOnly === false;
    const needs = this.pending || freeHighlight || ['pen', 'rect', 'ellipse', 'line', 'arrow', 'text', 'note', 'whiteout', 'eraser'].includes(t);
    if (pv.annotLayer) this.render(pv);
    if (!needs) return;
    const cap = h('div', { class: 'draw-capture' });
    cap.onpointerdown = (e) => this.drawStart(e, pv, cap);
    pv.inner.append(cap);
  }

  drawStart(e, pv, cap) {
    if (e.button !== 0) return;
    e.preventDefault();
    if (this.tool === 'eraser') return this.eraseStart(e, pv, cap);
    const p0 = this.app.toLocal(e, pv);
    const pr = this.props[this.tool] || {};
    if (this.pending) {
      const { src, w, h: hh } = this.pending;
      this.add(pv.key, { type: 'image', src, x: p0[0] - w / 2, y: p0[1] - hh / 2, w, h: hh, opacity: 1 }, true);
      this.pending = null; this.setTool('select'); return;
    }
    if (this.tool === 'text') {
      const a = this.add(pv.key, { type: 'text', x: p0[0], y: p0[1] - pr.fontSize * 0.6, w: pr.fontSize * 0.6, h: pr.fontSize * 1.2, text: '', ...pr, lh: 1.2, pad: 1, nowrap: true, opacity: 1 }, false);
      this.setTool('select'); this.select(pv.key, a.id);
      const d = pv.annotLayer.querySelector(`[data-id="${a.id}"]`); this.editText(pv, a, d);
      return;
    }
    if (this.tool === 'note') {
      const a = this.add(pv.key, { type: 'note', x: p0[0] - 4, y: p0[1] - 20, text: '', color: pr.color, created: Date.now() }, true);
      this.setTool('select'); this.openNote(pv, a); return;
    }
    cap.setPointerCapture(e.pointerId);
    const svg = S('svg', { viewBox: `0 0 ${pv.bw} ${pv.bh}`, preserveAspectRatio: 'none', style: 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none' });
    cap.append(svg);
    let pts = [p0], shape;
    const color = pr.color, width = pr.width || 2;
    const marking = this.tool === 'highlight';
    const move = (ev) => {
      const p = this.app.toLocal(ev, pv);
      if (this.tool === 'pen' || marking) {
        const last = pts[pts.length - 1];
        if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 0.7) return;
        pts.push(p);
        const night = document.documentElement.dataset.page === 'dark' || document.documentElement.dataset.page === 'black';
        svg.innerHTML = ''; svg.append(S('polyline', { points: pts.map((q) => q.join(',')).join(' '), fill: 'none', stroke: color, 'stroke-width': marking ? (pr.width || 18) : width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: marking ? (pr.opacity ?? 0.4) : pr.opacity, style: marking ? `mix-blend-mode:${night ? 'screen' : 'multiply'}` : '' }));
      } else {
        pts[1] = p; let [x1, y1] = p0, [x2, y2] = p;
        if (ev.shiftKey && (this.tool === 'rect' || this.tool === 'ellipse')) { const d = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1)); x2 = x1 + Math.sign(x2 - x1) * d; y2 = y1 + Math.sign(y2 - y1) * d; pts[1] = [x2, y2]; }
        if (ev.shiftKey && (this.tool === 'line' || this.tool === 'arrow')) { const ang = Math.round(Math.atan2(y2 - y1, x2 - x1) / (Math.PI / 4)) * (Math.PI / 4), len = Math.hypot(x2 - x1, y2 - y1); x2 = x1 + Math.cos(ang) * len; y2 = y1 + Math.sin(ang) * len; pts[1] = [x2, y2]; }
        const x = Math.min(x1, x2), y = Math.min(y1, y2), w = Math.abs(x2 - x1), hh = Math.abs(y2 - y1);
        svg.innerHTML = '';
        if (this.polygon) shape = S('polygon', { points: polygonPoints(POLYGONS[this.polygon], x, y, w, hh),
          fill: pr.fill || 'none', stroke: color, 'stroke-width': width, opacity: pr.opacity });
        else if (this.tool === 'rect') shape = S('rect', { x, y, width: w, height: hh, fill: pr.fill || 'none', stroke: color, 'stroke-width': width, opacity: pr.opacity });
        else if (this.tool === 'whiteout') shape = S('rect', { x, y, width: w, height: hh, fill: pr.fill || '#fff', stroke: '#5b5bd6', 'stroke-dasharray': '4 3', 'stroke-width': 1 });
        else if (this.tool === 'ellipse') shape = S('ellipse', { cx: x + w / 2, cy: y + hh / 2, rx: w / 2, ry: hh / 2, fill: pr.fill || 'none', stroke: color, 'stroke-width': width, opacity: pr.opacity });
        else { shape = S('g'); shape.append(S('line', { x1, y1, x2, y2, stroke: color, 'stroke-width': width, 'stroke-linecap': 'round' }));
          if (this.tool === 'arrow') shape.append(S('polyline', { points: arrowHead(x1, y1, x2, y2, 6 + width * 3).map((q) => q.join(',')).join(' '), fill: 'none', stroke: color, 'stroke-width': width, 'stroke-linecap': 'round' })); }
        svg.append(shape);
      }
    };
    const up = () => {
      cap.removeEventListener('pointermove', move); cap.removeEventListener('pointerup', up); cap.removeEventListener('pointercancel', up);
      svg.remove();
      if (this.tool === 'pen') { if (pts.length > 1) this.add(pv.key, { type: 'ink', points: pts.map(([x, y]) => [+x.toFixed(2), +y.toFixed(2)]), color, width, opacity: pr.opacity }); return; }
      if (marking) {
        if (pts.length > 1) this.add(pv.key, { type: 'highlight', points: pts.map(([x, y]) => [+x.toFixed(2), +y.toFixed(2)]), width: pr.width || 18, color, opacity: pr.opacity ?? 0.4 });
        return;
      }
      if (!pts[1]) return;
      const [x1, y1] = p0, [x2, y2] = pts[1];
      if (Math.hypot(x2 - x1, y2 - y1) < 3) return;
      if (this.tool === 'line' || this.tool === 'arrow') this.add(pv.key, { type: this.tool, x1, y1, x2, y2, color, width, opacity: pr.opacity });
      else this.add(pv.key, { type: this.tool, vertices: POLYGONS[this.polygon], x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1), color, fill: pr.fill, width, opacity: pr.opacity ?? 1 });
    };
    cap.addEventListener('pointermove', move); cap.addEventListener('pointerup', up); cap.addEventListener('pointercancel', up);
  }

  /* ---------------- eraser: click or drag across anything (incl. edited text) ---------------- */
  eraseStart(e, pv, cap) {
    cap.setPointerCapture(e.pointerId);
    const touched = new Set();
    let last = null;
    let pageBoxes = [];
    let boxesDirty = true;
    const refreshBoxes = () => {
      boxesDirty = false;
      const s = this.app.zoomMotion?.current ?? this.app.scale;
      pageBoxes = [];
      for (const v of this.app.views.values()) {
        if (!v.outer?.isConnected) continue;
        const r = v.outer.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        pageBoxes.push({
          v,
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          rot: v.entry.rot || 0,
          s,
          W: v.bw * s,
          H: v.bh * s,
        });
      }
    };
    const onScroll = () => { boxesDirty = true; };
    this.app.scrollEl?.addEventListener('scroll', onScroll, { passive: true });
    const toLocalFast = (cx, cy, b) => {
      const px = cx - b.left, py = cy - b.top;
      let x, y;
      switch (b.rot) {
        case 90: x = py; y = b.H - px; break;
        case 180: x = b.W - px; y = b.H - py; break;
        case 270: x = b.W - py; y = px; break;
        default: x = px; y = py;
      }
      return [x / b.s, y / b.s];
    };
    const hitAt = (cx, cy, dirty) => {
      if (boxesDirty) refreshBoxes();
      let box = null;
      for (let i = 0; i < pageBoxes.length; i++) {
        const b = pageBoxes[i];
        if (cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom) { box = b; break; }
      }
      if (!box) return;
      const v = box.v;
      const list = this.annots(v.key);
      if (!list.length) return;
      const [x, y] = toLocalFast(cx, cy, box);
      const r = 7 / box.s;
      let hit = false;
      for (let i = list.length - 1; i >= 0; i--) {
        if (!list[i].edit && !['graphic-object', 'graphic-patch'].includes(list[i].type) && hitTest(list[i], x, y, r)) {
          if (this.selected?.id === list[i].id) this.selected = null;
          list.splice(i, 1);
          hit = true;
        }
      }
      if (hit) { touched.add(v.key); dirty.add(v); }
    };
    const step = (ev) => {
      const p = [ev.clientX, ev.clientY];
      const dirty = new Set();
      if (last) {
        const dist = Math.hypot(p[0] - last[0], p[1] - last[1]);
        const n = Math.min(40, Math.max(1, Math.ceil(dist / 6)));
        for (let k = 1; k <= n; k++) hitAt(last[0] + (p[0] - last[0]) * k / n, last[1] + (p[1] - last[1]) * k / n, dirty);
      } else hitAt(p[0], p[1], dirty);
      last = p;
      for (const v of dirty) this.render(v);
    };
    step(e);
    const up = () => {
      cap.removeEventListener('pointermove', step);
      cap.removeEventListener('pointerup', up);
      cap.removeEventListener('pointercancel', up);
      this.app.scrollEl?.removeEventListener('scroll', onScroll);
      if (touched.size) { this.closePop(); this.app.commit([...touched]); }
    };
    cap.addEventListener('pointermove', step); cap.addEventListener('pointerup', up); cap.addEventListener('pointercancel', up);
  }

  /* ---------------- select / move / erase ---------------- */
  annotPointerDown(e, pv) {
    if (this.app.minimalReader) return;
    const el = e.target.closest('[data-id]'); if (!el || e.button !== 0) return;
    const id = el.dataset.id;
    if (this.tool === 'eraser') {
      e.preventDefault(); this.remove(pv.key, id);
      const mv = (ev) => { const t = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('.annot-layer [data-id]'); if (t) { const k = t.closest('.pdf-page').dataset.key; this.remove(k, t.dataset.id); } };
      const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
      addEventListener('pointermove', mv); addEventListener('pointerup', up);
      return;
    }
    if (this.tool !== 'select') return;
    if (el.isContentEditable) return;
    const hit = this.find(pv.key, id);
    if (hit && (hit.cover || hit.edit)) return;
    e.preventDefault(); e.stopPropagation();
    getSelection().removeAllRanges();
    this.select(pv.key, id);
    const a = this.find(pv.key, id);
    if (a.type === 'underline' || a.type === 'strike' || (a.type === 'highlight' && !a.points)) return; // text markups stay on the words
    const start = this.app.toLocal(e, pv), orig = structuredClone(a);
    let moved = false;
    const mv = (ev) => {
      const p = this.app.toLocal(ev, pv), dx = p[0] - start[0], dy = p[1] - start[1];
      if (!moved && Math.hypot(dx, dy) < 1.5) return;
      moved = true; translate(a, orig, dx, dy); this.render(pv);
    };
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); if (moved) this.app.commit([pv.key]); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  }
  resizeStart(e, pv, a) {
    e.preventDefault(); e.stopPropagation();
    const start = this.app.toLocal(e, pv), o = { w: a.w, h: a.h }, ratio = a.h / a.w;
    const mv = (ev) => {
      const p = this.app.toLocal(ev, pv);
      a.w = Math.max(8, o.w + p[0] - start[0]);
      a.h = (a.type === 'image' && !ev.shiftKey) ? a.w * ratio : Math.max(8, o.h + p[1] - start[1]);
      this.render(pv);
    };
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); this.app.commit([pv.key]); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  }
  /** The menu shown by right-clicking a text box, including while its text is being edited. */
  textMenuItems(pv, a, el) {
    const id = a.id;
    const editing = el.isContentEditable;
    const target = editing && captureTextRange(el);
    if (target) target.el = el;
    const selText = target?.text || '';
    const text = selText.trim() || a.text || '';
    const rect = el.getBoundingClientRect();
    const items = [];
    const props = this.annotPropNode(pv.key, id, target);
    props.classList.add('pdf-text-menu');
    if (props.childElementCount) items.push({ node: props }, '-');
    if (editing) {
      items.push(
        { icon: 'copy', label: 'Cut', kbd: 'Ctrl+X', run: () => { if (target) { restoreTextRange(el, target); navigator.clipboard.writeText(selText); document.execCommand('delete'); } } },
        { icon: 'copy', label: 'Copy', kbd: 'Ctrl+C', run: () => navigator.clipboard.writeText(selText || a.text || '') },
        { icon: 'copy', label: 'Paste', kbd: 'Ctrl+V', run: async () => { el.focus(); const t = await navigator.clipboard.readText().catch(() => ''); if (t && el.isContentEditable) { if (target) restoreTextRange(el, target); document.execCommand('insertText', false, t); } } },
        { icon: 'check', label: 'Select all', kbd: 'Ctrl+A', run: () => { el.focus(); const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } },
        '-');
    } else {
      items.push({ icon: 'edit', label: 'Edit text', run: () => this.editText(pv, a, el) },
        { icon: 'copy', label: 'Copy text', kbd: 'Ctrl+C', run: () => navigator.clipboard.writeText(a.text || '') }, '-');
    }
    items.push(
      { icon: 'speak', label: 'Read aloud', run: () => TTS.speakText(text) },
      ...(window.InkLookup.singleWord(text) ? [{ icon: 'book', label: 'Dictionary', run: () => window.InkLookup.show({ mode: 'dictionary', text, rect }) }] : []),
      { icon: 'globe', label: 'Translate', run: () => window.InkLookup.show({ mode: 'translate', text, rect }) });
    if (target) {
      props.selectionBounds = target.rect;
      return items;
    }
    items.push('-',
      { icon: 'copy', label: 'Duplicate', kbd: 'Ctrl+D', run: () => this.duplicate() },
      { icon: 'up', label: 'Bring to front', run: () => this.reorder(pv.key, id, 1) },
      { icon: 'down', label: 'Send to back', run: () => this.reorder(pv.key, id, -1) },
      '-',
      { icon: 'trash', label: 'Delete text box', run: () => this.deleteSelected() });
    return items;
  }
  /** Opens that text menu for the box that was just put into editing. */
  openSelectedTextMenu(pv, point) {
    const id = this.selected?.key === pv.key && this.selected.id;
    const a = id && this.find(pv.key, id);
    const el = id && pv.annotLayer?.querySelector(`[data-id="${id}"]`);
    if (!a || a.type !== 'text' || !el) return;
    showMenu(point.clientX, point.clientY, this.textMenuItems(pv, a, el));
  }
  select(key, id) {
    const prev = this.selected?.key;
    this.selected = { key, id };
    if (prev && prev !== key) this.drawSelection(this.app.views.get(prev));
    const pv = this.app.views.get(key); if (pv) this.drawSelection(pv);
    if (this.popAnchor) this.closePop();
    this.app.sidebarRefresh?.('annots');
  }
  deselect() {
    if (!this.selected) return;
    const pv = this.app.views.get(this.selected.key);
    this.selected = null; if (pv) this.drawSelection(pv);
    if (this.popAnchor === 'sel') this.closePop();
  }
  deleteSelected() { if (this.selected) { this.remove(this.selected.key, this.selected.id); } }
  remove(key, id) {
    const list = this.annots(key); const i = list.findIndex((a) => a.id === id);
    if (i < 0) return;
    list.splice(i, 1);
    if (this.selected?.id === id) { this.selected = null; if (this.popAnchor === 'sel') this.closePop(); }
    this.app.commit([key]);
  }
  async copyImage(a, quiet) {
    try {
      const blob = await (await fetch(a.src)).blob();
      const type = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/png';
      await navigator.clipboard.write([new ClipboardItem({ [type]: blob })]);
      if (!quiet) toast('Image copied');
      return true;
    } catch { toast('Could not copy the image', 'err'); return false; }
  }
  async replaceImage(key, id) {
    const f = await pickFile('image/*'); if (!f) return;
    const a = this.find(key, id); if (!a) return;
    a.src = await readAsDataURL(f);
    this.app.commit([key]);
    this.select(key, id);
  }
  duplicate() {
    if (!this.selected) return;
    const src = this.find(this.selected.key, this.selected.id); if (!src) return;
    const live = this.app.views.get(this.selected.key)?.annotLayer?.querySelector(`[data-id="${this.selected.id}"]`);
    if (src.type === 'text' && live?.isContentEditable) src.text = live.innerText.replace(/\n$/, '');
    const a = structuredClone(src); a.id = uid();
    delete a.sourceIndex;
    delete a.sourceIndices;
    if (a.outlineIds) { delete a.outlineIds; delete a.outlinePatch; delete a.cover; }
    if (a.paragraph) delete a.covers;
    translate(a, structuredClone(a), 12, 12);
    this.annots(this.selected.key).push(a); this.app.commit([this.selected.key]); this.select(this.selected.key, a.id);
  }
  reorder(key, id, dir) {
    const list = this.annots(key);
    const i = list.findIndex((a) => a.id === id);
    if (i < 0) return;
    const [a] = list.splice(i, 1);
    if (dir > 0) list.push(a); else list.unshift(a);
    this.app.commit([key]);
    this.select(key, id);
  }
  add(key, a, commit = true) {
    a.id = uid(); a.created = a.created || Date.now();
    this.annots(key).push(a);
    if (commit) this.app.commit([key]); else this.render(this.app.views.get(key));
    return a;
  }

  /* ---------------- text markup from selection ---------------- */
  markupFromSelection(type, color) {
    const sel = getSelection(); if (!sel.rangeCount || sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    const byPage = new Map();
    for (const r of range.getClientRects()) {
      if (r.width < 1 || r.height < 1) continue;
      const pageEl = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest?.('.pdf-page')
        || [...this.app.views.values()].find((pv) => { const b = pv.outer.getBoundingClientRect(); return r.top >= b.top - 2 && r.bottom <= b.bottom + 2 && r.left >= b.left - 2 && r.right <= b.right + 2; })?.outer;
      if (!pageEl) continue;
      const pv = this.app.views.get(pageEl.dataset.key);
      const a = this.app.toLocal({ clientX: r.left, clientY: r.top }, pv), b = this.app.toLocal({ clientX: r.right, clientY: r.bottom }, pv);
      const rect = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])];
      if (!byPage.has(pv.key)) byPage.set(pv.key, []);
      byPage.get(pv.key).push(rect);
    }
    if (!byPage.size) return false;
    const text = sel.toString();
    const pr = this.props[type] || {};
    for (const [key, rects] of byPage) {
      this.annots(key).push({ id: uid(), type, rects: mergeRects(rects), color: color || pr.color, opacity: type === 'highlight' ? (pr.opacity ?? 0.4) : 1,
        ...(type === 'highlight' ? { borderColor: pr.borderColor || '', borderWidth: pr.borderWidth || 1 } : { lineStyle: pr.lineStyle || 'solid', lineWidth: pr.lineWidth || 0 }),
        text, created: Date.now() });
    }
    sel.removeAllRanges();
    this.app.commit([...byPage.keys()]);
    return true;
  }

  /* ---------------- edit existing text ---------------- */
  editOutlinedLabel(pv, label, point, patch) {
    if (!pv.annotLayer) return;
    this.finishTextEdit();
    const previous = this.annots(pv.key).slice();
    const { anchorX: x, baseline, font, size: fontSize, bold, advance: w, scaleX, text, color } = label;
    const a = this.add(pv.key, { type: 'text', edit: true, outlineIds: label.ids, outlinePatch: patch,
      x, y: baseline - fontSize, w, h: fontSize * 1.15, fontSize, font, bold, scaleX, text, color,
      lh: 1.15, pad: 0, nowrap: true, opacity: 1,
    }, false);
    if (!patch) {
      a.cover = [label.x - 0.5, label.y - 0.5, label.w + 1, label.h + 1];
      a.coverColor = this.app.sampleColors(pv, label.x, label.y, label.w, label.h).bg;
      this.render(pv);
    }
    this.alignTextBaseline(pv, a, baseline, x);
    this.reopenTextEdit(pv, a.id, point, previous);
  }

  replaceLabelArea(pv) {
    this.finishTextEdit();
    const capture = h('div', { class: 'draw-capture label-area' });
    pv.inner.append(capture);
    toast('Drag a box around the label you want to replace', '', 2800);
    capture.onclick = (e) => e.stopPropagation();
    capture.onpointerdown = (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      capture.setPointerCapture(e.pointerId);
      const [x, y] = this.app.toLocal(e, pv);
      const frame = h('div', { class: 'pdf-graphic-selection', 'aria-hidden': 'true' });
      capture.append(frame);
      const box = (event) => {
        const [px, py] = this.app.toLocal(event, pv);
        return [Math.min(x, px), Math.min(y, py), Math.abs(px - x), Math.abs(py - y)];
      };
      capture.onpointermove = (event) => {
        box(event).forEach((value, i) => frame.style.setProperty(`--graphic-${['x', 'y', 'w', 'h'][i]}`, `${value}px`));
      };
      capture.onpointercancel = () => capture.remove();
      capture.onpointerup = (event) => {
        const [left, top, w, hh] = box(event);
        setTimeout(() => {
          if (!capture.isConnected) return;
          capture.remove();
          if (w < 2 || hh < 2 || !pv.annotLayer) return;
          const { fg, bg } = this.app.sampleColors(pv, left, top, w, hh);
          const previous = this.annots(pv.key).slice();
          const a = this.add(pv.key, { type: 'text', edit: true, x: left, y: top, w, h: hh, text: '', cover: [left, top, w, hh], coverColor: bg,
            color: fg, font: 'Helvetica', fontSize: hh / 1.2, lh: 1.2, pad: 0, nowrap: true, opacity: 1 }, false);
          this.reopenTextEdit(pv, a.id, 0, previous);
        }, 0);
      };
    };
  }

  async editExistingSpan(span, pv, { item, index }, point, single = false) {
    this.finishTextEdit();
    const request = this.textEditRequest = {};
    const r = span.getBoundingClientRect();
    const a1 = this.app.toLocal({ clientX: r.left, clientY: r.top }, pv), a2 = this.app.toLocal({ clientX: r.right, clientY: r.bottom }, pv);
    const x = Math.min(a1[0], a2[0]), y = Math.min(a1[1], a2[1]), w = Math.abs(a2[0] - a1[0]), hh = Math.abs(a2[1] - a1[1]);
    const oldCover = [x - 0.5, y - 0.5, w + 1, hh + 1];
    const edits = this.annots(pv.key).filter((a) => a.edit);
    const paragraph = edits.find(a => a.sourceIndices?.includes(index));
    if (paragraph) { this.reopenTextEdit(pv, paragraph.id, point); return; }
    const hit = caretAtPoint(point, span);
    const offset = hit?.node === span.firstChild ? hit.offset : 0;
    if (!single && await this.editParagraph(span, pv, index, offset, edits, request)) return;
    if (this.textEditRequest !== request || !span.isConnected || this.tool !== 'edittext') return;
    const existing = edits.findLast((a) => a.sourceIndex === index)
      || edits.findLast((a) => a.sourceIndex == null && a.cover?.every((v, i) => Math.abs(v - oldCover[i]) < 0.75));
    if (existing) {
      existing.sourceIndex = index;
      this.reopenTextEdit(pv, existing.id, point);
      return;
    }
    const font = this.app.fontInfo(item, pv);
    const { fg, bg } = this.app.sampleColors(pv, x, y, w, hh);
    const graphic = this.annots(pv.key).findLast(a => a.type === 'graphic-object' && a.asset?.fillRule && a.asset.fill && x + w / 2 > a.x && x + w / 2 < a.x + a.w && y + hh / 2 > a.y && y + hh / 2 < a.y + a.h);
    const cssSize = parseFloat(getComputedStyle(span).fontSize) / this.app.scale;
    const lh = 1.15;
    const source = this.app.textRunGeometry(item, pv, undefined, true);
    const fs = source?.size ?? (cssSize > 1 && cssSize < hh * 2 ? cssSize : hh * 0.9);
    const boxH = fs * lh;
    const a = {
      type: 'text', edit: true, sourceIndex: index, x, y: y + (hh - boxH) / 2, w, h: boxH, text: item.str,
      color: fg, bg: null, cover: oldCover, coverColor: graphic?.asset.fill || bg,
      font: font.std, css: font.display, bold: font.bold, italic: font.italic,
      fontSize: fs, lh, pad: 0, nowrap: true, opacity: 1,
    };
    const spec = textFontSpec(a, fs * 16);
    if (!document.fonts.check(spec, a.text)) {
      await document.fonts.load(spec, a.text).catch(() => {});
      if (this.textEditRequest !== request || !span.isConnected || this.tool !== 'edittext') return;
    }
    const measure = document.createElement('canvas').getContext('2d');
    const precision = 16;
    measure.font = spec;
    const nativeSpace = measure.measureText(' ').width / precision;
    a.wordSpacing = Math.max(0, fs * 0.23 - nativeSpace);
    if (source) {
      const m = measure.measureText(a.text);
      const extraWidth = a.wordSpacing * (a.text.match(/[ \u00a0]/g) || []).length;
      const textWidth = m.width / precision + extraWidth;
      // Match the PDF's advance width with the font used by the editor.
      a.x = source.x;
      a.scaleX = source.width > 0 && textWidth > 0 ? source.width / textWidth : 1;
      const left = Math.min(x, source.x - m.actualBoundingBoxLeft * a.scaleX / precision);
      const right = Math.max(x + w, source.x + (m.actualBoundingBoxRight / precision + extraWidth) * a.scaleX);
      const top = Math.min(y, source.baselineY - m.actualBoundingBoxAscent / precision);
      const bottom = Math.max(y + hh, source.baselineY + m.actualBoundingBoxDescent / precision);
      a.cover = [left - 0.5, top - 0.5, right - left + 1, bottom - top + 1];
      if (source.rotation) {
        a.rotation = source.rotation;
        a.y = source.baselineY;
        const angle = a.rotation * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
        const from = -m.actualBoundingBoxLeft * a.scaleX / precision - 1;
        const to = Math.max(source.width, (m.actualBoundingBoxRight / precision + extraWidth) * a.scaleX) + 1;
        const above = -m.actualBoundingBoxAscent / precision - 1, below = m.actualBoundingBoxDescent / precision + 1;
        a.coverPoints = [[from, above], [to, above], [to, below], [from, below]].map(([u, v]) => [source.x + u * cos - v * sin, source.baselineY + u * sin + v * cos]);
        const xs = a.coverPoints.map(p => p[0]), ys = a.coverPoints.map(p => p[1]);
        const cx = Math.min(...xs), cy = Math.min(...ys);
        a.cover = [cx, cy, Math.max(...xs) - cx, Math.max(...ys) - cy];
      }
    }
    this.add(pv.key, a, false);
    if (source) this.alignTextBaseline(pv, a, source.baselineY, source.x);
    this.reopenTextEdit(pv, a.id, offset);
  }

  alignTextBaseline(pv, a, baselineY, baselineX = a.x) {
    // An inline marker measures the first CSS line's baseline at the current zoom.
    const d = pv.annotLayer.querySelector(`[data-id="${a.id}"]`);
    const marker = h('i', { style: { display: 'inline-block', width: '0', height: '0' } });
    paragraphFirstLine(d).prepend(marker);
    const box = marker.getBoundingClientRect();
    const [x, y] = this.app.toLocal({ clientX: box.left, clientY: box.top }, pv);
    marker.remove();
    const angle = (a.rotation || 0) * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
    a.baselineOffset = (y - a.y) * cos - (x - a.x) * sin;
    a.x = baselineX + a.baselineOffset * sin;
    a.y = baselineY - a.baselineOffset * cos;
    d.style.left = a.x * this.app.scale + 'px';
    d.style.top = a.y * this.app.scale + 'px';
  }

  async editParagraph(span, pv, clickedIndex, caretOffset, edits, request) {
    const viewport = pv.page.getViewport({ scale: 1 });
    const runs = [];
    for (const element of span.closest('.textLayer').querySelectorAll('span[role=presentation]')) {
      const run = this.app.textRuns.get(element);
      if (!run?.item.str.trim() || run.item.dir !== 'ltr') continue;
      const geometry = this.app.textRunGeometry(run.item, pv, viewport);
      if (geometry?.width > 0) runs.push({ ...run, ...geometry, element });
    }
    const block = findParagraph(runs, clickedIndex);
    if (!block) return false;
    const blockRuns = block.lines.flatMap(line => line.runs);
    const linesByRun = new Map(block.lines.flatMap(line => line.runs.map(run => [run, line])));
    if (blockRuns.length < 2) return false;
    const indices = blockRuns.map(run => run.index);
    if (edits.some(a => a.sourceIndices?.some(index => indices.includes(index)))) return false;
    const legacy = edits.filter(a => indices.includes(a.sourceIndex));
    const bodyRuns = blockRuns.filter(run => run.size >= linesByRun.get(run).size * 0.85);
    const base = bodyRuns.reduce((longest, run) => run.item.str.length > longest.item.str.length ? run : longest);
    const fonts = new Map();
    const fontFor = run => {
      const name = run.item.fontName;
      if (!fonts.has(name)) fonts.set(name, this.app.fontInfo(run.item, pv));
      return fonts.get(name);
    };
    const font = fontFor(base);
    // Measure the same faces that will paint the editor, including on its first open.
    const pendingFonts = new Map();
    for (const run of blockRuns) {
      const { display } = fontFor(run);
      const spec = textFontSpec({ css: display }, 16);
      if (!pendingFonts.has(spec) && !document.fonts.check(spec, run.item.str)) {
        pendingFonts.set(spec, document.fonts.load(spec, run.item.str));
      }
    }
    if (pendingFonts.size) await Promise.allSettled(pendingFonts.values());
    if (this.textEditRequest !== request || !span.isConnected || this.tool !== 'edittext') return true;
    const lineGap = block.lines.length > 1
      ? (block.lines.at(-1).baselineY - block.lines[0].baselineY) / (block.lines.length - 1)
      : base.size * 1.15;

    const content = [];
    let text = '';
    let caret = 0;
    let previous;
    for (const run of blockRuns) {
      const old = legacy.findLast(a => a.sourceIndex === run.index);
      const original = old?.text ?? run.item.str;
      const value = original.trim();
      const line = linesByRun.get(run);
      const sameLine = previous && line === linesByRun.get(previous);
      const gap = previous ? run.x - previous.x - previous.width : 0;
      if (text && value && (!sameLine || gap > base.size * 0.12 || /\s$/.test(previous.item.str) || /^\s/.test(run.item.str))) {
        const separator = sameLine ? ' ' : '\n';
        content.push({ text: separator });
        text += separator;
      }
      if (run.index === clickedIndex) caret = text.length + clamp(caretOffset - (original.length - original.trimStart().length), 0, value.length);
      const runFont = fontFor(run);
      const raise = run.size <= line.size * 0.83 ? (line.baselineY - run.baselineY) / (old?.fontSize ?? run.size) : 0;
      const style = old || raise || run.item.fontName !== base.item.fontName || Math.abs(run.size - base.size) > 0.05
        ? { font: old?.font ?? runFont.std, css: old?.css ?? runFont.display, bold: old?.bold ?? runFont.bold,
          italic: old?.italic ?? runFont.italic, sizeRatio: (old?.fontSize ?? run.size) / base.size, raise }
        : undefined;
      if (value) { content.push({ text: value, style }); text += value; }
      previous = run;
    }

    const covers = block.lines.map(line => {
      const bounds = line.runs.flatMap(run => {
        const r = run.element.getBoundingClientRect();
        return [this.app.toLocal({ clientX: r.left, clientY: r.top }, pv), this.app.toLocal({ clientX: r.right, clientY: r.bottom }, pv)];
      });
      const xs = bounds.map(([x]) => x), ys = bounds.map(([,y]) => y);
      return [Math.min(...xs) - 0.5, Math.min(...ys) - 0.5, Math.max(...xs) - Math.min(...xs) + 1, Math.max(...ys) - Math.min(...ys) + 1];
    });
    const [sx, sy, sw, sh] = covers.reduce((widest, cover) => cover[2] > widest[2] ? cover : widest);
    const { fg, bg } = this.app.sampleColors(pv, sx + 0.5, sy + 0.5, sw - 1, sh - 1);
    const width = block.right - block.left;
    const alignedRight = block.lines.length >= 3 && block.lines.slice(0, -1).every(line => block.right - line.right < base.size * 0.5);
    const annotation = {
      type: 'text', edit: true, paragraph: true, sourceIndices: indices, text, runs: content,
      x: block.left, y: block.lines[0].baselineY - base.size, w: width + 0.5, h: lineGap * block.lines.length,
      covers, coverColor: bg, color: fg, opacity: 1, fontSize: base.size, lh: lineGap / base.size,
      font: font.std, css: font.display, bold: font.bold, italic: font.italic,
      indent: block.lines[0].left - block.left, align: alignedRight ? 'justify' : 'left', pad: 0, nowrap: false,
      sourceLines: block.lines.map(line => ({ indent: line.left - block.left, width: line.right - line.left })),
    };
    this.measureParagraphSpacing(annotation, bodyRuns, base);

    const previousAnnots = this.annots(pv.key).slice();
    if (legacy.length) this.app.state.annots[pv.key] = previousAnnots.filter(a => !legacy.includes(a));
    this.add(pv.key, annotation, false);
    this.alignTextBaseline(pv, annotation, block.lines[0].baselineY);
    this.reopenTextEdit(pv, annotation.id, caret, previousAnnots);
    return true;
  }

  measureParagraphSpacing(annotation, runs, base) {
    const measure = document.createElement('canvas').getContext('2d');
    measure.font = textFontSpec(annotation, base.size * 16);
    const samples = [];
    for (const run of runs) {
      if (run.item.fontName !== base.item.fontName || Math.abs(run.size - base.size) > base.size * 0.05) continue;
      const words = run.item.str.trim().split(/[ \u00a0]+/);
      const letters = words.join('').length;
      if (letters < 3) continue;
      const glyphWidth = words.reduce((width, word) => width + measure.measureText(word).width, 0) / 16;
      if (glyphWidth > 0) samples.push({ glyphWidth, spaces: words.length - 1, width: run.width * base.size / run.size });
    }
    const pick = (values, fraction) => values.sort((a, b) => a - b)[Math.floor((values.length - 1) * fraction)];
    const wordScales = samples.filter(sample => !sample.spaces).map(sample => sample.width / sample.glyphWidth);
    const [xx, xy, yx, yy] = base.item.transform;
    const matrixScale = Math.hypot(xx, xy) / Math.hypot(yx, yy);
    annotation.scaleX = clamp(wordScales.length >= 2 ? pick(wordScales, 0.5) : matrixScale || 1, 0.5, 2);
    const gaps = samples.filter(sample => sample.spaces)
      .map(sample => (sample.width / annotation.scaleX - sample.glyphWidth) / sample.spaces)
      .filter(gap => gap > base.size * 0.12 && gap <= base.size * 0.6);
    const desiredGap = clamp(pick(gaps, annotation.align === 'justify' ? 0.25 : 0.5) ?? base.size * 0.23,
      base.size * 0.20, base.size * 0.42);
    annotation.wordSpacing = Math.max(0, desiredGap - measure.measureText(' ').width / 16);
  }

  reopenTextEdit(pv, id, position, previousAnnots) {
    const a = this.find(pv.key, id);
    const d = pv.annotLayer?.querySelector(`.a-text[data-id="${CSS.escape(id)}"]`);
    if (!a || !d || d.isContentEditable) return;
    this.select(pv.key, id);
    this.editText(pv, a, d, position, previousAnnots);
  }

  finishTextEdit(pv) {
    const edit = this.activeTextEdit;
    if (edit && (!pv || edit.pv === pv)) edit.finish();
  }

  editText(pv, a, d, position, previousAnnots) {
    if (!d || d.isContentEditable) return;
    this.finishTextEdit();
    const s = this.app.scale;
    d.contentEditable = 'true'; d.style.pointerEvents = 'auto'; d.focus();
    if (a.edit) setTextCaret(d, position);
    else getSelection().selectAllChildren(d);
    const draft = previousAnnots && JSON.stringify(a);
    if (a.paragraph) {
      d.setAttribute('role', 'textbox');
      d.setAttribute('aria-multiline', 'true');
      d.onpaste = (e) => {
        e.preventDefault();
        document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
      };
    }
    const finish = () => {
      if (this.activeTextEdit?.finish !== finish) return;
      this.activeTextEdit = null;
      d.onblur = null;
      a.text = d.innerText.replace(/\n$/, '');
      if (draft && JSON.stringify(a) === draft) {
        const remaining = this.annots(pv.key).filter(item => item !== a);
        previousAnnots.forEach((item, i) => {
          if (item.edit && a.sourceIndices?.includes(item.sourceIndex) && !remaining.includes(item)) remaining.splice(i, 0, item);
        });
        if (remaining.length) this.app.state.annots[pv.key] = remaining;
        else delete this.app.state.annots[pv.key];
        this.deselect();
        this.render(pv);
        this.app.syncDirty();
        this.app.sidebarRefresh('annots');
        return;
      }
      d.contentEditable = 'false';
      d.onpaste = null;
      if (a.paragraph || a.runs) {
        d.removeAttribute('role');
        d.removeAttribute('aria-multiline');
        a.runs = readParagraphRuns(d, a.text, a.runs);
        renderParagraphText(d, a);
        fitParagraphLines(d, a);
      } else d.textContent = a.text;
      if (a.nowrap) { a.w = d.offsetWidth * (a.scaleX ?? 1) / s; a.h = d.offsetHeight / s; }
      else a.h = d.offsetHeight / s;
      if (!a.text.trim() && !a.bg && !a.edit && !a.cover) this.remove(pv.key, a.id);
      else {
        this.app.commit([pv.key], { render: false });
        this.drawSelection(pv);
      }
    };
    this.activeTextEdit = { pv, finish };
    const startText = d.innerText.replace(/\n$/, '');
    d.oninput = () => {
      if (a.paragraph) fitParagraphLines(d, a);
      this.app.setSaveAvailable(this.app.isDirty() || d.innerText.replace(/\n$/, '') !== startText);
    };
    d.onblur = () => {
      const menu = document.getElementById('ctx-menu');
      if (menu && !menu.hidden) {
        const mo = new MutationObserver(() => {
          if (!menu.hidden) return;
          mo.disconnect();
          if (d.isConnected && d.isContentEditable && document.activeElement !== d) finish();
        });
        mo.observe(menu, { attributes: true, attributeFilter: ['hidden'] });
        return;
      }
      finish();
    };
    d.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { hideMenu(); d.blur(); return; }
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && k === 's') {
        e.preventDefault();
        this.finishTextEdit();
        if (this.app.isDirty()) this.app.save();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && ['b', 'i', 'u', '=', '+'].includes(k)) {
        e.preventDefault();
        const target = captureTextRange(d);
        if (target) {
          const p = this.rangeProps(a, target);
          const field = ({ b: 'bold', i: 'italic', u: 'underline' })[k] || 'script';
          const script = e.shiftKey ? 'sup' : 'sub';
          this.styleRange(a, d, target, field, field === 'script' ? (p.script === script ? '' : script) : !p[field]);
          this.app.commit([pv.key], { render: false });
          return;
        }
        if (k === 'b' || k === 'i') {
          const prop = k === 'b' ? 'bold' : 'italic';
          a[prop] = !a[prop];
          delete a.css;
          delete a.cssFont;
        } else if (k === 'u') a.underline = !a.underline;
        else { const v = e.shiftKey ? 'sup' : 'sub'; a.script = a.script === v ? '' : v; }
        this.paintLiveText(d, a);
        this.renderPropbar();
      }
    };
  }

  openNote(pv, a) {
    pv.inner.querySelector('.note-pop')?.remove();
    const s = this.app.scale;
    const ta = h('textarea', { placeholder: 'Write a comment…' }); ta.value = a.text || '';
    const pop = h('div', { class: 'note-pop' },
      h('div', { class: 'nh' }, h('span', {}, new Date(a.created || Date.now()).toLocaleString()),
        h('button', { class: 'ib', style: 'width:22px;height:22px', title: 'Delete note', html: icon('trash'), onclick: () => { pop.remove(); this.remove(pv.key, a.id); } })), ta);
    Object.assign(pop.style, { left: (a.x * s + 30) + 'px', top: a.y * s + 'px' });
    pop.onpointerdown = (e) => e.stopPropagation();
    pv.inner.append(pop);
    ta.focus();
    ta.onkeydown = (e) => e.stopPropagation();
    const close = (e) => { if (!pop.contains(e.target)) { a.text = ta.value; pop.remove(); this.app.commit([pv.key]); removeEventListener('pointerdown', close, true); } };
    setTimeout(() => addEventListener('pointerdown', close, true), 0);
  }

  /* ---------------- dialogs ---------------- */
  signatureDialog() {
    return new Promise((res) => {
      let mode = 'draw', result = null;
      const body = h('div');
      const tabs = h('div', { class: 'tabs-inline' });
      const pane = h('div');
      const color = { v: '#1a2b8c', onPick: null };
      const saved = JSON.parse(localStorage.getItem('ink-signatures') || '[]');
      const renderPane = () => {
        this.closeOverlay?.();
        tabs.innerHTML = '';
        for (const [m, l] of [['draw', 'Draw'], ['type', 'Type'], ['upload', 'Upload'], ...(saved.length ? [['saved', 'Saved']] : [])])
          tabs.append(h('button', { class: m === mode ? 'on' : '', onclick: () => { mode = m; renderPane(); } }, l));
        pane.innerHTML = '';
        const SIG_PRESETS = ['#111111', '#1a2b8c', '#0b6e4f', '#b00020'];
        const colors = h('div', { class: 'swatches', style: 'margin-top:10px;align-items:center' });
        let sigPanel = null, sigRO = null, sigRaf = 0;
        const syncSigSwatches = () => {
          colors.querySelectorAll('.sw-c[data-c]').forEach((b) => b.classList.toggle('on', b.dataset.c === color.v));
          sigMore.classList.toggle('on', !SIG_PRESETS.includes(color.v) || !!sigPanel);
        };
        const closeSigPanel = () => {
          if (!sigPanel) return;
          cancelAnimationFrame(sigRaf);
          sigRO?.disconnect(); sigRO = null;
          sigPanel.remove(); sigPanel = null;
          syncSigSwatches();
          if (this.closeOverlay === closeSigPanel) this.closeOverlay = null;
        };
        for (const c of SIG_PRESETS) colors.append(h('button', { class: 'sw-c', 'data-c': c, style: 'background:' + c, onclick: () => { closeSigPanel(); color.v = c; syncSigSwatches(); color.onPick?.(c); } }));
        const sigMore = h('button', { class: 'sw-c sw-more', title: 'More colors…', onclick: (ev) => {
          ev.preventDefault(); ev.stopPropagation();
          if (sigPanel) return closeSigPanel();
          this.closeOverlay?.();
          sigPanel = colorPanel({
            value: color.v,
            tab: SIG_PRESETS.includes(color.v) ? 'swatches' : 'custom',
            onInput: (v) => { color.v = v; syncSigSwatches(); color.onPick?.(v); },
            onCommit: (v) => { color.v = v; syncSigSwatches(); color.onPick?.(v); },
          });
          sigPanel.classList.add('cp-float');
          document.body.append(sigPanel);
          const place = () => {
            if (!sigPanel) return;
            const r = sigMore.getBoundingClientRect(), W = sigPanel.offsetWidth, H = sigPanel.offsetHeight, M = 8;
            let x = r.left, y = r.bottom + 8;
            if (y + H > innerHeight - M) y = Math.max(M, r.top - 8 - H);
            sigPanel.style.left = clamp(x, M, innerWidth - W - M) + 'px'; sigPanel.style.top = y + 'px';
          };
          place();
          sigRO = new ResizeObserver(() => { cancelAnimationFrame(sigRaf); sigRaf = requestAnimationFrame(place); });
          sigRO.observe(sigPanel);
          this.closeOverlay = closeSigPanel;
          syncSigSwatches();
        } });
        colors.append(sigMore);
        syncSigSwatches();
        if (mode === 'draw') {
          const c = h('canvas', { class: 'sig-pad' }); pane.append(c, colors, h('div', { class: 'hint', style: 'margin-top:6px' }, 'Draw your signature with a mouse, pen or finger.'));
          requestAnimationFrame(() => {
            const dpr = 2; c.width = c.clientWidth * dpr; c.height = c.clientHeight * dpr;
            const g = c.getContext('2d', { willReadFrequently: true }); g.scale(dpr, dpr); g.lineCap = g.lineJoin = 'round'; g.strokeStyle = color.v;
            color.onPick = (v) => { g.strokeStyle = v; };
            let last = null, any = false;
            c.onpointerdown = (e) => { c.setPointerCapture(e.pointerId); g.strokeStyle = color.v; last = [e.offsetX, e.offsetY]; };
            c.onpointermove = (e) => { if (!last) return; const p = [e.offsetX, e.offsetY]; g.lineWidth = 1.2 + 2.2 * (e.pressure || 0.5); g.beginPath(); g.moveTo(...last); g.lineTo(...p); g.stroke(); last = p; any = true; };
            c.onpointerup = () => { last = null; };
            result = () => any ? trimCanvas(c) : null;
          });
        } else if (mode === 'type') {
          const inp = h('input', { class: 'inp', placeholder: 'Your name', style: 'width:100%;font-size:16px' });
          const fontSel = h('select', { class: 'sel', style: 'margin-top:8px' });
          const sigGroup = h('optgroup', { label: 'Signature fonts' });
          for (const f of ['"Segoe Script","Brush Script MT",cursive', '"Lucida Handwriting",cursive', 'Georgia,serif', '"Comic Sans MS",cursive']) sigGroup.append(h('option', { value: f }, f.split(',')[0].replace(/"/g, '')));
          fontSel.append(sigGroup);
          getSystemFonts().then((list) => {
            if (!fontSel.isConnected || !list.length) return;
            const sysG = h('optgroup', { label: 'System fonts' });
            for (const f of list) {
              const opt = h('option', { value: `"${f.replace(/"/g, '')}", sans-serif` }, f);
              if (!SYMBOL_FONT_RE.test(f)) opt.style.fontFamily = `"${f.replace(/"/g, '')}", sans-serif`;
              sysG.append(opt);
            }
            fontSel.append(sysG);
          });
          const prev = h('div', { style: 'font-size:40px;padding:20px;text-align:center;min-height:90px;border:1px dashed var(--line);border-radius:10px;margin-top:10px;background:#fff;color:' + color.v });
          color.onPick = (v) => { prev.style.color = v; };
          const upd = () => { prev.textContent = inp.value || 'Signature'; prev.style.fontFamily = fontSel.value; };
          inp.oninput = fontSel.onchange = upd; upd();
          pane.append(inp, fontSel, prev, colors);
          result = () => {
            if (!inp.value.trim()) return null;
            const c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true }); const fs = 96;
            g.font = `${fs}px ${fontSel.value}`; const w = g.measureText(inp.value).width + 40;
            c.width = w; c.height = fs * 1.6; g.font = `${fs}px ${fontSel.value}`; g.fillStyle = color.v; g.textBaseline = 'middle'; g.fillText(inp.value, 20, c.height / 2);
            return trimCanvas(c);
          };
          setTimeout(() => inp.focus(), 50);
        } else if (mode === 'upload') {
          const b = h('button', { class: 'btn', onclick: async () => { const f = await pickFile('image/*'); if (f) { const u = await readAsDataURL(f); img.src = u; result = () => u; } } }, 'Choose image…');
          const img = h('img', { style: 'max-width:100%;max-height:180px;display:block;margin-top:10px' });
          pane.append(b, img);
          result = () => null;
        } else {
          const grid = h('div', { class: 'stamp-grid' });
          saved.forEach((src, i) => grid.append(h('button', { onclick: () => { done(src); } }, h('img', { src }))));
          pane.append(grid); result = () => null;
        }
      };
      body.append(tabs, pane); renderPane();
      const save = h('label', { style: 'display:flex;gap:6px;align-items:center;margin-top:12px;color:var(--mut)' }, h('input', { type: 'checkbox', checked: true }), 'Save signature for next time');
      body.append(save);
      let finished = false;
      const done = (src) => { finished = true; m.close(); res(src); };
      const m = modal({ title: 'Add signature', body, width: 520, onClose: () => { this.closeOverlay?.(); if (!finished) res(null); }, actions: [
        { label: 'Cancel', cls: 'ghost' },
        { label: 'Place signature', cls: 'primary', run: () => {
          const src = result?.(); if (!src) { toast('Please add a signature first', 'err'); return false; }
          if (save.querySelector('input').checked) localStorage.setItem('ink-signatures', JSON.stringify([src, ...saved.filter((s) => s !== src)].slice(0, 6)));
          finished = true; res(src);
        } },
      ] });
    });
  }

  stampDialog() {
    return new Promise((res) => {
      const stamps = [['APPROVED', '#0b8a4b'], ['REJECTED', '#d02b2b'], ['DRAFT', '#5b5bd6'], ['CONFIDENTIAL', '#d02b2b'], ['FINAL', '#0b8a4b'], ['REVIEWED', '#1971c2'],
        ['COPY', '#495057'], ['URGENT', '#e8590c'], ['PAID', '#0b8a4b'], ['VOID', '#d02b2b'], ['SIGN HERE', '#e8590c'], ['✓ ' + new Date().toLocaleDateString(), '#1971c2']];
      const grid = h('div', { class: 'stamp-grid' });
      let finished = false;
      for (const [t, c] of stamps) {
        const src = makeStamp(t, c);
        grid.append(h('button', { onclick: () => { finished = true; m.close(); res(src); } }, h('img', { src })));
      }
      const custom = h('input', { class: 'inp', placeholder: 'Custom stamp text…', style: 'flex:1' });
      const row = h('div', { style: 'display:flex;gap:8px;margin-top:12px' }, custom, h('button', { class: 'btn primary', onclick: () => { if (custom.value.trim()) { finished = true; m.close(); res(makeStamp(custom.value.trim().toUpperCase(), '#5b5bd6')); } } }, 'Use'));
      const m = modal({ title: 'Choose a stamp', body: h('div', {}, grid, row), width: 520, onClose: () => !finished && res(null) });
    });
  }

  /* ---------------- keyboard ---------------- */
  key(e) {
    if (this.app.minimalReader) return;
    if (e.target.closest?.('input,textarea,select,[contenteditable=true]')) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && this.selected) { e.preventDefault(); this.deleteSelected(); return; }
    if (e.key === 'Escape' && !this.app.ui.propbar.hidden) { this.closePop(); return; }
    if (e.key === 'Escape') { this.deselect(); if (this.tool !== 'select') this.setTool('select'); return; }
    if (e.ctrlKey && e.key.toLowerCase() === 'd' && this.selected) { e.preventDefault(); this.duplicate(); return; }
    if (e.ctrlKey || e.metaKey) return;
    if (e.altKey && e.key.toLowerCase() === 'h') { e.preventDefault(); this.setTool('highlight'); return; }
    if (e.altKey) return;
    const t = TOOLS.find((x) => x.key && x.key === e.key && x.key.length === 1 && x.key === x.key.toLowerCase());
    if (t) { e.preventDefault(); this.setTool(t.id); }
  }

  /** Context menu for text selected in the PDF */
  selectionContext(e, text) {
    const rect = getSelection().getRangeAt(0).getBoundingClientRect();
    showMenu(e.clientX, e.clientY, selectionMenu(text, rect, this.app.minimalReader ? [] : [
      { colors: HL_COLORS, run: (c) => this.markupFromSelection('highlight', c) },
      { icon: 'highlight', label: 'Highlight', run: () => this.markupFromSelection('highlight') },
      { icon: 'underline', label: 'Underline', run: () => this.markupFromSelection('underline') },
      { icon: 'strike', label: 'Strikethrough', run: () => this.markupFromSelection('strike') },
      { icon: 'note', label: 'Highlight + comment', run: async () => {
        const keyBefore = new Set(); if (this.markupFromSelection('highlight')) {
          // attach a note next to the newest highlight
          const all = [...this.app.views.values()].flatMap((pv) => this.annots(pv.key).map((a) => [pv, a]));
          const [pv, a] = all.sort((x, y) => (y[1].created || 0) - (x[1].created || 0))[0];
          const r = a.rects[0]; const n = this.add(pv.key, { type: 'note', x: r[0] + r[2] + 2, y: r[1] - 6, text: '', color: a.color, created: Date.now() });
          this.openNote(pv, n);
        }
      } },
    ]));
  }
}

/* ---------------- helpers ---------------- */
/** Whiteout stays the paper color; the page-theme filter on rect.wo tints it with the page. */
function nightFill(hex) { return hex; }
function segDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1, L = dx * dx + dy * dy;
  const t = L ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / L)) : 0;
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}
/** Does the eraser circle (x, y, r) touch this annotation? */
function hitTest(a, x, y, r) {
  const inBox = (bx, by, bw, bh, pad = r) => x >= bx - pad && x <= bx + bw + pad && y >= by - pad && y <= by + bh + pad;
  if (a.points) {
    const tol = r + (a.width || 2) / 2;
    for (let i = 1; i < a.points.length; i++) if (segDist(x, y, ...a.points[i - 1], ...a.points[i]) <= tol) return true;
    return a.points.length === 1 && Math.hypot(a.points[0][0] - x, a.points[0][1] - y) <= tol;
  }
  if (a.x1 != null) return segDist(x, y, a.x1, a.y1, a.x2, a.y2) <= r + (a.width || 2) / 2;
  if (a.rects) return a.rects.some(([rx, ry, rw, rh]) => inBox(rx, ry, rw, rh));
  if (a.type === 'note') return inBox(a.x, a.y, 26, 26);
  if ((a.type === 'rect' || a.type === 'ellipse') && !a.fill) {   // hollow shapes: only the outline
    const t = r + (a.width || 2) / 2;
    return inBox(a.x, a.y, a.w, a.h, t) && !(x > a.x + t && x < a.x + a.w - t && y > a.y + t && y < a.y + a.h - t);
  }
  if (a.cover || a.covers) return false; // edited PDF text is never erased
  return inBox(a.x, a.y, a.w, a.h);
}
function toolForAnnot(a) { return a.type === 'text' ? 'text' : a.type === 'ink' ? 'pen' : a.type; }
export function bbox(a) {
  if (a.rects) { const xs = a.rects.flatMap((r) => [r[0], r[0] + r[2]]), ys = a.rects.flatMap((r) => [r[1], r[1] + r[3]]); return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }; }
  if (a.points) { const xs = a.points.map((p) => p[0]), ys = a.points.map((p) => p[1]); return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) }; }
  if (a.x1 != null) return { x: Math.min(a.x1, a.x2), y: Math.min(a.y1, a.y2), w: Math.abs(a.x2 - a.x1), h: Math.abs(a.y2 - a.y1) };
  if (a.type === 'note') return { x: a.x, y: a.y, w: 26, h: 26 };
  return { x: a.x, y: a.y, w: a.w, h: a.h };
}
function translate(a, o, dx, dy) {
  if (o.points) a.points = o.points.map(([x, y]) => [x + dx, y + dy]);
  else if (o.x1 != null) { a.x1 = o.x1 + dx; a.y1 = o.y1 + dy; a.x2 = o.x2 + dx; a.y2 = o.y2 + dy; }
  else if (o.rects) a.rects = o.rects.map(([x, y, w, hh]) => [x + dx, y + dy, w, hh]);
  else { a.x = o.x + dx; a.y = o.y + dy; }
}
function mergeRects(rects) {
  rects.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const out = [];
  for (const r of rects) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[1] - r[1]) < r[3] * 0.5 && Math.abs(last[3] - r[3]) < r[3] * 0.6 && r[0] <= last[0] + last[2] + r[3] * 0.6) {
      const x2 = Math.max(last[0] + last[2], r[0] + r[2]), y1 = Math.min(last[1], r[1]), y2 = Math.max(last[1] + last[3], r[1] + r[3]);
      last[0] = Math.min(last[0], r[0]); last[2] = x2 - last[0]; last[1] = y1; last[3] = y2 - y1;
    } else out.push([...r]);
  }
  return out.map((r) => r.map((v) => +v.toFixed(2)));
}
function guessFont(span) {
  const f = (getComputedStyle(span).fontFamily || '').toLowerCase();
  return /serif|times|georgia|roman/.test(f) && !/sans/.test(f) ? 'Times' : /mono|courier/.test(f) ? 'Courier' : 'Helvetica';
}
function trimCanvas(c) {
  const g = c.getContext('2d', { willReadFrequently: true }), { width: w, height: hh } = c, d = g.getImageData(0, 0, w, hh).data;
  let x1 = w, y1 = hh, x2 = 0, y2 = 0;
  for (let y = 0; y < hh; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 10) { if (x < x1) x1 = x; if (x > x2) x2 = x; if (y < y1) y1 = y; if (y > y2) y2 = y; }
  if (x2 <= x1) return c.toDataURL();
  const o = document.createElement('canvas'), p = 6; o.width = x2 - x1 + p * 2; o.height = y2 - y1 + p * 2;
  o.getContext('2d').drawImage(c, x1 - p, y1 - p, o.width, o.height, 0, 0, o.width, o.height);
  return o.toDataURL('image/png');
}
function makeStamp(text, color) {
  const c = document.createElement('canvas'), g = c.getContext('2d'), fs = 56;
  g.font = `800 ${fs}px "Segoe UI",Arial,sans-serif`; const tw = g.measureText(text).width;
  c.width = tw + 70; c.height = fs * 1.9;
  g.font = `800 ${fs}px "Segoe UI",Arial,sans-serif`; g.strokeStyle = g.fillStyle = color; g.lineWidth = 7; g.globalAlpha = 0.9;
  const r = 16, x = 6, y = 6, w = c.width - 12, hh = c.height - 12;
  g.beginPath(); g.roundRect(x, y, w, hh, r); g.stroke();
  g.lineWidth = 2; g.beginPath(); g.roundRect(x + 9, y + 9, w - 18, hh - 18, r - 6); g.stroke();
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, c.width / 2, c.height / 2 + 3);
  return c.toDataURL('image/png');
}

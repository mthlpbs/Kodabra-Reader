// PDF viewer + editor
import { $, $$, h, icon, ib, esc, uid, clamp, toast, loading, modal, prompt, pickFile, readAsDataURL, downloadBlob, showMenu, selectionMenu, TTS, speakButton, Library, PAGE_THEMES, startLens, formatIconUrl, openSettingsPopup } from '../util.js';
import { PdfTools, bbox } from './pdf-tools.js';
import { buildPdf } from './pdf-export.js';

let pdfjsLib;
async function loadPdfJs() {
  if (pdfjsLib) return pdfjsLib;
  try { pdfjsLib = await import('../../lib/pdfjs/pdf.min.mjs'); }
  catch { throw new Error('PDF engine not installed. Run setup.ps1 (Windows) or setup.sh in the extension folder, then reload the extension.'); }
  pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('lib/pdfjs/pdf.worker.min.mjs');
  return pdfjsLib;
}

export async function open(ctx) { const app = new PdfApp(ctx); await app.init(); return app; }

/* ---------- font helpers for "edit text" ---------- */
const ALIASES = { helvetica: 'Arial', arialmt: 'Arial', timesnewromanpsmt: 'Times New Roman', timesnewroman: 'Times New Roman', times: 'Times New Roman',
  timesroman: 'Times New Roman', couriernewpsmt: 'Courier New', couriernew: 'Courier New', courier: 'Courier New', symbolmt: 'Symbol', segoeui: 'Segoe UI' };
const sysCache = new Map();
function installed(fam) {
  if (sysCache.has(fam)) return sysCache.get(fam);
  const c = document.createElement('canvas').getContext('2d'); const t = 'mmmmmmmmmlli1WQ@#';
  let ok = false;
  for (const base of ['monospace', 'serif', 'sans-serif']) {
    c.font = `72px ${base}`; const w0 = c.measureText(t).width;
    c.font = `72px "${fam}", ${base}`; if (c.measureText(t).width !== w0) { ok = true; break; }
  }
  sysCache.set(fam, ok); return ok;
}
/** "ABCDEF+TimesNewRomanPS-BoldItalicMT" → "Times New Roman" if that font is installed */
function systemFamily(raw) {
  if (!raw) return null;
  const base = raw.split(/[-,]/)[0].replace(/(PSMT|PS|MT)$/, '');
  const key = base.toLowerCase().replace(/[\s_]/g, '');
  const cands = [ALIASES[key], ALIASES[raw.toLowerCase().split(/[-,]/)[0]], base.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' '), base].filter(Boolean);
  for (const c of cands) if (installed(c)) return c;
  return null;
}
const normalised = new Map();
/** Re-register a PDF embedded font with sensible line metrics so the editing caret matches the text height */
function registerNormalised(f) {
  const fam = 'ink-' + f.loadedName;
  if (!normalised.has(fam)) {
    try {
      const face = new FontFace(fam, f.data, { ascentOverride: '92%', descentOverride: '24%', lineGapOverride: '0%' });
      document.fonts.add(face); face.load().catch(() => {});
      normalised.set(fam, true);
    } catch { normalised.set(fam, false); }
  }
  return normalised.get(fam) ? fam : 'sans-serif';
}

function pageBeats(raw, page) {
  const text = raw.replace(/-\n(?=\p{Ll})/gu, '').replace(/\r/g, '');
  const items = [];
  for (const para of text.split(/\n{2,}/)) {
    const lines = para.split(/\n/).map((l) => l.trim()).filter(Boolean);
    for (const line of lines) {
      const heading = line.length < 90 && !/[.!?。！？:]$/.test(line) && !/^(?:[-–—•*]|\d+[.)])\s+/.test(line);
      const bits = line.match(/[^.!?。！？]+[.!?。！？]*["')\]]*/g) || [line];
      bits.forEach((bit, n) => {
        const s = bit.trim();
        if (!s) return;
        const last = n === bits.length - 1;
        const sentence = /[.!?。！？]["')\]]*$/.test(s);
        let hold = sentence ? 700 : 360;
        if (heading) hold = 1100;
        else if (last) hold = Math.max(hold, 700);
        items.push({ text: s, page, hold });
      });
    }
    const tail = items[items.length - 1];
    if (tail) tail.hold = Math.max(tail.hold, 980);
  }
  return items;
}

class PdfApp {
  constructor(ctx) {
    this.ctx = ctx; this.ui = ctx.ui;
    this.state = { docs: [], pages: [], annots: {}, forms: {} };
    this.views = new Map();
    this.scale = 1; this.zoomMode = 'auto';
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    this.history = []; this.hIndex = -1; this.dirty = false;
    this.textCache = new Map(); this.annotCache = new Map();
    this.textRuns = new WeakMap();
    this.sbTab = 'pages'; this.selectedThumbs = new Set();
    this.search = { q: '', results: [], cur: -1 };
    this.spread = false;
  }

  /* ================= init ================= */
  async init() {
    const lib = await loadPdfJs();
    const pdf = await this.loadPdf(this.ctx.bytes.slice());
    this.state.docs.push({ pdf, bytes: this.ctx.bytes.slice(), name: this.ctx.name });
    this.state.pages = await this.pagesFor(0, pdf);

    const meta = await pdf.getMetadata().catch(() => null);
    const title = meta?.info?.Title?.trim();
    if (title && title.length > 2 && !/^untitled|^microsoft word/i.test(title)) this.ctx.setTitle(title, meta.info.Author);
    await chrome.storage.local.remove('pdfdraft:' + this.ctx.id);

    this.outline = await pdf.getOutline().catch(() => null);
    if (this.outline?.length) this.sbTab = 'outline';
    this.buildUI();
    this.layout();
    this.snapshot();
    this.saved = this.serial();
    this.syncDirty();
    const last = (await Library.meta(this.ctx.id))?.page;
    requestAnimationFrame(() => { if (last && last < this.state.pages.length) this.goTo(last, false); });
    this.makeCover();
  }

  async loadPdf(data) {
    const task = pdfjsLib.getDocument({
      data, isEvalSupported: false, enableXfa: true, fontExtraProperties: true,
      standardFontDataUrl: chrome.runtime.getURL('lib/pdfjs/standard_fonts/'),
    });
    task.onPassword = async (update, reason) => {
      const pw = await prompt(reason === 2 ? 'Wrong password — try again' : 'This PDF is password-protected', '', { placeholder: 'Password' });
      if (pw == null) task.destroy(); else update(pw);
    };
    return task.promise;
  }

  async pagesFor(src, pdf) {
    const out = [];
    for (let i = 1; i <= pdf.numPages; i++) out.push(i);
    return Promise.all(out.map(async (n) => {
      const p = await pdf.getPage(n); const vp = p.getViewport({ scale: 1 });
      return { key: uid(), src, index: n - 1, w: vp.width, h: vp.height, baseRot: p.rotate || 0, rot: 0, vt: vp.transform.slice() };
    }));
  }

  async makeCover() {
    try {
      const page = await this.state.docs[0].pdf.getPage(1); const vp = page.getViewport({ scale: 240 / page.getViewport({ scale: 1 }).width });
      const c = h('canvas', { width: vp.width, height: vp.height });
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      this.ctx.setCover(c.toDataURL('image/jpeg', 0.8));
    } catch { /* ignore */ }
  }

  /* ================= UI ================= */
  buildUI() {
    const { center, right, status, view, sidebar } = this.ui;
    this.tools = new PdfTools(this);
    view.append(this.scrollEl = h('div', { class: 'pdf-scroll', tabindex: 0 }, this.pagesEl = h('div', { class: 'pdf-pages' })));
    this.tools.buildToolbar(center);
    const chromeBtn = $('#btn-chrome'); if (chromeBtn) chromeBtn.hidden = true;

    this.undoBtn = ib('undo', 'Undo (Ctrl+Z)', () => this.undo());
    this.redoBtn = ib('redo', 'Redo (Ctrl+Y)', () => this.redo());
    right.append(this.undoBtn, this.redoBtn, h('span', { class: 'sep' }),
      ib('search', 'Find (Ctrl+F)', () => this.openSearch()),
      ib('lens', 'Text recognition via Google Lens', () => startLens()),
      speakButton('Read aloud from this page', () => this.readAloud()),
      ib('print', 'Print (Ctrl+P)', () => this.print()),
      ib('save', 'Save (Ctrl+S)', () => this.save()),
      ib('more', 'More', (e) => this.moreMenu(e)), h('span', { class: 'sep' }));

    status.hidden = false;
    this.pageInput = h('input', { class: 'page-input', value: 1, inputmode: 'numeric', 'aria-label': 'Page number' });
    this.pageInput.onchange = () => this.goTo(clamp(+this.pageInput.value - 1, 0, this.state.pages.length - 1));
    this.pageCount = h('span', { class: 'foot-of' });
    this.zoomBtn = h('button', { class: 'zoom-val', title: 'Zoom', onclick: (e) => this.zoomMenu(e) });
    this.spreadBtn = ib('pages', 'Two-page view', () => {
      this.spread = !this.spread;
      this.spreadBtn.classList.toggle('on', this.spread);
      this.pagesEl.classList.toggle('spread', this.spread);
      this.setZoomMode(this.zoomMode);
      if (!this.zoomMotion) this.rerenderVisible();
    });
    status.append(
      h('div', { class: 'foot-cluster', role: 'group', 'aria-label': 'Pages' },
        ib('left', 'Previous page', () => this.goTo(this.cur - 1)),
        h('label', { class: 'foot-page' }, this.pageInput, this.pageCount),
        ib('right', 'Next page', () => this.goTo(this.cur + 1))),
      h('span', { class: 'grow' }),
      this.dirtyLbl = h('span', { class: 'hint foot-hint' }),
      h('span', { class: 'grow' }),
      h('div', { class: 'foot-cluster', role: 'group', 'aria-label': 'Zoom' },
        ib('zoom-out', 'Zoom out (Ctrl+-)', () => this.zoomBy(1 / 1.15)),
        this.zoomBtn,
        ib('zoom-in', 'Zoom in (Ctrl+=)', () => this.zoomBy(1.15)),
        h('span', { class: 'foot-rule' }),
        ib('fit-w', 'Fit width', () => this.setZoomMode('width')),
        ib('fit-p', 'Fit page', () => this.setZoomMode('page')),
        this.spreadBtn));

    this.buildSidebar();
    this.ctx.toggleSidebar(false);

    // scrolling / current page
    this.scrollEl.addEventListener('scroll', () => this.onScroll(), { passive: true });
    this.io = new IntersectionObserver((ents) => { for (const e of ents) if (e.isIntersecting) this.renderPage(this.views.get(e.target.dataset.key)); }, { root: this.scrollEl, rootMargin: '600px 0px' });

    // Chromium also reports trackpad pinch as Ctrl+wheel.
    this.scrollEl.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) { this.finishZoom(); return; }
      e.preventDefault();
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16;
      else if (e.deltaMode === 2) dy *= this.scrollEl.clientHeight || 800;
      if (dy) this.pinchBy(clamp(Math.exp(-dy / 100), 0.75, 1.25), { x: e.clientX, y: e.clientY });
    }, { passive: false });
    this.scrollEl.addEventListener('pointerdown', () => this.finishZoom(), { capture: true });
    // hand tool panning
    this.scrollEl.addEventListener('pointerdown', (e) => {
      if (this.tools.tool !== 'hand' || e.button !== 0) return;
      const sx = e.clientX, sy = e.clientY, sl = this.scrollEl.scrollLeft, st = this.scrollEl.scrollTop;
      this.scrollEl.classList.add('grabbing');
      const mv = (ev) => { this.scrollEl.scrollLeft = sl - (ev.clientX - sx); this.scrollEl.scrollTop = st - (ev.clientY - sy); };
      const up = () => { this.scrollEl.classList.remove('grabbing'); removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
      addEventListener('pointermove', mv); addEventListener('pointerup', up);
    });
    // clicking empty area deselects annotations
    this.scrollEl.addEventListener('pointerdown', (e) => { if (!e.target.closest('[data-id], .sel-box, #propbar')) this.tools.deselect(); });
    // text markup tools / edit text
    this.scrollEl.addEventListener('mouseup', (e) => {
      if (['highlight', 'underline', 'strike'].includes(this.tools.tool)) {
        if (this.tools.tool === 'highlight' && this.tools.props.highlight.textOnly === false) return;
        setTimeout(() => this.tools.markupFromSelection(this.tools.tool), 0); return;
      }
      if (this.tools.tool !== 'select' || e.button !== 0) return;
      setTimeout(() => {
        const sel = getSelection(), t = sel.toString().trim();
        const host = sel.anchorNode?.nodeType === 1 ? sel.anchorNode : sel.anchorNode?.parentElement;
        if (!t || !sel.rangeCount || !host?.closest('.textLayer, .a-text.is-edit')) return;
        window.InkLookup.showBubble(t, sel.getRangeAt(0).getBoundingClientRect(), [['highlight', 'Highlight', () => this.tools.markupFromSelection('highlight')]]);
      }, 10);
    });
    this.scrollEl.addEventListener('click', (e) => {
      if (this.tools.tool !== 'edittext') return;
      const pv = this.views.get(e.target.closest('.pdf-page')?.dataset.key);
      if (!pv) return;
      const replacement = e.target.closest('.a-text.is-edit');
      if (replacement) { this.tools.reopenTextEdit(pv, replacement.dataset.id); return; }
      const span = e.target.closest('.textLayer span');
      const run = this.textRuns.get(span);
      if (run?.item?.str.trim()) this.tools.editExistingSpan(span, pv, run);
    });
    // context menu
    this.scrollEl.addEventListener('contextmenu', (e) => {
      const edited = e.target.closest('.a-text.is-edit');
      const plainText = edited && this.tools.tool === 'select' && !edited.isContentEditable;
      if (!plainText && e.target.closest('[data-id], input, textarea, select, [contenteditable=true]')) return;
      const text = getSelection().toString().trim();
      if (text && e.target.closest('.pdf-page')) { e.preventDefault(); this.tools.selectionContext(e, text); return; }
      const pageEl = e.target.closest('.pdf-page'); if (!pageEl) return;
      e.preventDefault();
      const pv = this.views.get(pageEl.dataset.key); if (!pv) return;
      const pt = this.toLocal(e, pv);
      const pageItems = this.pageMenuItems(pv, pt, e);
      this.imageAt(pv, pt).then((img) => {
        if (!img) { showMenu(e.clientX, e.clientY, pageItems); return; }
        showMenu(e.clientX, e.clientY, [
          { icon: 'copy', label: 'Copy', run: () => this.copyPageImage(pv, img) },
          { icon: 'copy', label: 'Cut', run: () => this.cutPageImage(pv, img) },
          { icon: 'image', label: 'Replace image…', run: () => this.replacePageImage(pv, img) },
          { icon: 'cursor', label: 'Change position', run: () => this.liftPageImage(pv, img) },
          { icon: 'copy', label: 'Duplicate', run: () => this.duplicatePageImage(pv, img) },
          { icon: 'trash', label: 'Delete', run: () => { this.coverPageImage(pv, img, true); } },
          '-',
          ...pageItems,
        ]);
      }).catch(() => showMenu(e.clientX, e.clientY, pageItems));
    });
    addEventListener('keydown', this.onKey = (e) => this.key(e));
    this.installTextSelection();
    this.ro = new ResizeObserver(() => this.onResize());
    this.ro.observe(this.scrollEl);
    this.watchPixelRatio();
  }

  installTextSelection() {
    this.selectionEvents = new AbortController();
    const { signal } = this.selectionEvents;
    let activeLayer = null;
    let end = null;
    let startScrollTop = 0;

    const resetLayer = () => {
      if (!activeLayer) return;
      activeLayer.classList.remove('selecting');
      if (activeLayer.lastChild !== end) activeLayer.append(end);
      end.style.width = end.style.height = '';
      activeLayer = end = null;
    };
    const moveEnd = (span, backward) => {
      const layer = span.closest('.textLayer');
      if (!this.scrollEl.contains(layer)) return;
      if (layer !== activeLayer) {
        resetLayer();
        activeLayer = layer;
        end = layer.querySelector('.endOfContent');
        end.style.width = layer.style.width || layer.clientWidth + 'px';
        end.style.height = layer.style.height || layer.clientHeight + 'px';
        layer.classList.add('selecting');
      }

      // In a page margin, Chromium can select to an empty element. Keep it
      // next to the active end of the range to avoid jumping across lines.
      if (end !== (backward ? span.previousSibling : span.nextSibling)) {
        span.parentNode.insertBefore(end, backward ? span : span.nextSibling);
      }
    };
    const stop = () => {
      if (!this.dragSelecting) return;
      const scrolled = this.scrollEl.scrollTop !== startScrollTop;
      this.dragSelecting = false;
      resetLayer();
      if (scrolled) this.onScroll();
    };
    this.scrollEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      resetLayer();
      this.dragSelecting = !!e.target.closest('.textLayer') && !this.scrollEl.classList.contains('hand');
      if (!this.dragSelecting) return;
      startScrollTop = this.scrollEl.scrollTop;
      if (this.textRuns.has(e.target)) moveEnd(e.target, false);
    }, { signal });
    document.addEventListener('pointerup', stop, { capture: true, signal });
    document.addEventListener('pointercancel', stop, { capture: true, signal });
    window.addEventListener('blur', stop, { signal });
    document.addEventListener('selectionchange', () => {
      if (!this.dragSelecting) return;
      const selection = getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) return;

      const focus = selection.focusNode;
      const span = focus.nodeType === Node.TEXT_NODE ? focus.parentElement : focus;
      if (!this.textRuns.has(span)) return;
      const range = selection.getRangeAt(0);
      const backward = range.startContainer === focus && range.startOffset === selection.focusOffset;
      moveEnd(span, backward);
    }, { signal });
  }

  key(e) {
    if (e.target.closest?.('input,textarea,select,[contenteditable=true]')) return;
    const k = e.key.toLowerCase(), c = e.ctrlKey || e.metaKey;
    if (c && k === 'z' && !e.shiftKey) { e.preventDefault(); this.undo(); }
    else if (c && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); this.redo(); }
    else if (c && k === 's') { e.preventDefault(); this.save(); }
    else if (c && k === 'p') { e.preventDefault(); this.print(); }
    else if (c && k === 'f') { e.preventDefault(); this.openSearch(); }
    else if (c && (k === '=' || k === '+')) { e.preventDefault(); this.zoomBy(1.15); }
    else if (c && k === '-') { e.preventDefault(); this.zoomBy(1 / 1.15); }
    else if (c && k === '0') { e.preventDefault(); this.setZoomMode('auto'); }
    else if (!c && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && this.scrollEl.scrollWidth <= this.scrollEl.clientWidth + 2) { e.preventDefault(); this.goTo(this.cur + (e.key === 'ArrowRight' ? 1 : -1)); }
    else if (e.key === 'Home' && !c) { e.preventDefault(); this.goTo(0); }
    else if (e.key === 'End' && !c) { e.preventDefault(); this.goTo(this.state.pages.length - 1); }
  }

  /* ================= layout & rendering ================= */
  /** Where the reader is looking, so a page insert or delete can put it back. */
  captureScroll() {
    const sc = this.scrollEl;
    if (!sc || !this.views.size) return null;
    const y = sc.scrollTop + 8;
    let index = this.cur || 0, offset = 0;
    for (let i = 0; i < this.state.pages.length; i++) {
      const outer = this.views.get(this.state.pages[i].key)?.outer;
      if (!outer) continue;
      const top = outer.offsetTop;
      if (y >= top && y < top + outer.offsetHeight) { index = i; offset = y - top; break; }
    }
    return { key: this.state.pages[index]?.key, index, offset, left: sc.scrollLeft };
  }
  placeScroll(anchor) {
    if (!anchor || !this.scrollEl) return;
    let i = this.state.pages.findIndex((p) => p.key === anchor.key);
    if (i < 0) i = clamp(anchor.index, 0, this.state.pages.length - 1);
    const pv = this.views.get(this.state.pages[i]?.key);
    if (!pv) return;
    const offset = Math.min(Math.max(0, anchor.offset), Math.max(0, pv.outer.offsetHeight - 40));
    this.scrollEl.scrollTop = Math.max(0, pv.outer.offsetTop + offset - 8);
    this.scrollEl.scrollLeft = anchor.left || 0;
    this.cur = i;
    this.pageInput.value = i + 1;
  }
  restoreScroll(anchor) {
    if (!anchor) return;
    const apply = () => this.placeScroll(anchor);
    apply();
    requestAnimationFrame(() => requestAnimationFrame(apply));
  }
  layout(focus) {
    this.finishZoom();
    const anchor = this.captureScroll();
    const keepPage = this.cur || 0;
    this.io?.disconnect();
    for (const pv of this.views.values()) pv.rendering?.cancel?.();
    this.views.clear(); this.pagesEl.innerHTML = '';
    if (this.zoomMode !== 'custom') this.scale = this.computeScale(this.zoomMode);
    this.state.pages.forEach((entry, i) => {
      const inner = h('div', { class: 'inner' });
      const outer = h('div', { class: 'pdf-page', 'data-key': entry.key, title: '' }, inner);
      const pv = { key: entry.key, entry, outer, inner, bw: entry.w, bh: entry.h };
      this.views.set(entry.key, pv);
      this.sizeView(pv);
      this.pagesEl.append(outer);
      this.io.observe(outer);
    });
    this.pageCount.textContent = 'of ' + this.state.pages.length;
    this.zoomBtn.textContent = Math.round(this.scale * 100) + '%';
    this.cur = clamp(keepPage, 0, this.state.pages.length - 1);
    if (focus != null) {
      const target = clamp(focus, 0, this.state.pages.length - 1);
      if (anchor) this.placeScroll(anchor);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (anchor) this.placeScroll(anchor);
        this.goTo(target, true);
      }));
    } else if (anchor) this.restoreScroll(anchor);
    this.sidebarRefresh();
  }

  sizeView(pv) {
    const s = this.scale, W = pv.bw * s, H = pv.bh * s, r = pv.entry.rot || 0, swap = r % 180 !== 0;
    Object.assign(pv.outer.style, { width: (swap ? H : W) + 'px', height: (swap ? W : H) + 'px' });
    pv.inner.style.width = W + 'px'; pv.inner.style.height = H + 'px';
    pv.inner.style.transform = r === 90 ? `translate(${H}px,0) rotate(90deg)` : r === 180 ? `translate(${W}px,${H}px) rotate(180deg)` : r === 270 ? `translate(0,${W}px) rotate(270deg)` : '';
    pv.inner.style.setProperty('--scale-factor', s); pv.inner.style.setProperty('--total-scale-factor', s); pv.inner.style.setProperty('--user-unit', 1);
  }

  computeScale(mode) {
    const availW = this.scrollEl.clientWidth - 56, availH = this.scrollEl.clientHeight - 48;
    const pages = this.state.pages;
    const dims = (p) => (p.rot % 180 ? [p.h, p.w] : [p.w, p.h]);
    const maxW = Math.max(...pages.slice(0, 50).map((p) => dims(p)[0])) * (this.spread ? 2 : 1) + (this.spread ? 16 : 0);
    const cur = pages[this.cur || 0] || pages[0]; const [cw, ch] = dims(cur);
    if (mode === 'width') return clamp(availW / maxW, 0.1, 8);
    if (mode === 'page') return clamp(Math.min(availW / (cw * (this.spread ? 2 : 1)), availH / ch), 0.1, 8);
    return clamp(Math.min(availW / maxW, 1.35), 0.25, 8); // auto
  }
  setZoomMode(mode, silent) {
    this.zoomMode = mode;
    const s = this.computeScale(mode);
    if (silent && Math.abs(s - (this.zoomMotion?.target ?? this.scale)) < 0.005) return;
    this.animateScale(s);
  }
  zoomBy(factor) {
    this.zoom((this.zoomMotion?.target ?? this.scale) * factor);
  }
  zoom(scale) {
    this.zoomMode = 'custom';
    this.animateScale(clamp(scale, 0.1, 8));
  }
  pinchBy(factor, point) {
    const previous = this.zoomMotion;
    const current = previous?.current ?? this.scale;
    const base = previous?.pinch ? previous.target : current;
    const target = clamp(base * factor, 0.1, 8);
    if (target === base) return;

    const samePoint = previous?.point?.x === point.x && previous?.point?.y === point.y;
    this.zoomMode = 'custom';
    this.zoomMotion = { pinch: true, target, current, point, anchor: samePoint ? previous.anchor : null };
    if (!previous) this.scrollEl.classList.add('zooming');
    // Coalesce gesture input within a frame and rasterize only after it goes quiet.
    if (!this.zoomRaf) this.zoomRaf = requestAnimationFrame(this.animateZoom);
    clearTimeout(this.pinchTimer);
    this.pinchTimer = setTimeout(() => this.finishZoom(), 100);
  }
  animateScale(target) {
    const previous = this.zoomMotion;
    if (Math.abs(target - (previous?.target ?? this.scale)) < 0.0001) return;
    clearTimeout(this.pinchTimer);
    if (this.reducedMotion.matches) {
      this.applyScale(target, this.captureZoomAnchor());
      return;
    }
    const from = previous?.current ?? this.scale;
    this.zoomMotion = {
      target, from, current: from, requested: performance.now(),
      anchor: previous?.pinch ? null : previous?.anchor,
    };
    this.scrollEl.classList.add('zooming');
    this.zoomBtn.textContent = Math.round(target * 100) + '%';
    if (!this.zoomRaf) this.zoomRaf = requestAnimationFrame(this.animateZoom);
  }
  animateZoom = (now) => {
    this.zoomRaf = 0;
    const motion = this.zoomMotion;
    motion.anchor ??= this.captureZoomAnchor(motion.point);
    if (motion.pinch) {
      motion.current = motion.target;
      this.zoomBtn.textContent = Math.round(motion.current * 100) + '%';
    } else {
      motion.start ??= Math.max(motion.requested, now - 16);
      const progress = clamp((now - motion.start) / 150, 0, 1);
      if (progress === 1) { this.applyScale(motion.target, motion.anchor); return; }
      motion.current = motion.from * (motion.target / motion.from) ** (1 - (1 - progress) ** 3);
      this.zoomRaf = requestAnimationFrame(this.animateZoom);
    }
    // Scale each page so the flex layout keeps its gaps and padding during the preview.
    this.pagesEl.style.setProperty('--pdf-preview-zoom', motion.current / this.scale);
    this.placeZoomAnchor(motion.anchor);
  };
  captureZoomAnchor(point) {
    const viewport = this.scrollEl.getBoundingClientRect();
    const x = point?.x ?? viewport.left + this.scrollEl.clientWidth / 2;
    const y = point?.y ?? viewport.top + 1;
    const page = document.elementFromPoint(x, y)?.closest('.pdf-page')
      ?? this.views.get(this.state.pages[this.cur]?.key)?.outer;
    if (!page) return null;
    const rect = page.getBoundingClientRect();
    const px = clamp(x, rect.left, rect.right);
    const py = clamp(y, rect.top, rect.bottom);
    return { page, x: px, y: py, fx: (px - rect.left) / rect.width, fy: (py - rect.top) / rect.height };
  }
  placeZoomAnchor(anchor) {
    if (!anchor) return;
    const { page, x, y, fx, fy } = anchor;
    const rect = page.getBoundingClientRect();
    this.scrollEl.scrollBy(rect.left + rect.width * fx - x, rect.top + rect.height * fy - y);
  }
  finishZoom() {
    const motion = this.zoomMotion;
    if (motion) this.applyScale(motion.target, motion.anchor ?? this.captureZoomAnchor(motion.point));
  }
  applyScale(s, anchor) {
    clearTimeout(this.pinchTimer);
    cancelAnimationFrame(this.zoomRaf);
    this.zoomRaf = 0;
    this.zoomMotion = null;
    this.scrollEl.classList.add('zooming');
    this.pagesEl.style.removeProperty('--pdf-preview-zoom');
    const changed = this.scale !== s;
    this.scale = s;
    if (changed) for (const pv of this.views.values()) this.sizeView(pv);
    this.placeZoomAnchor(anchor);
    this.scrollEl.classList.remove('zooming');
    this.zoomBtn.textContent = Math.round(s * 100) + '%';
    this.rerenderVisible(changed);
    this.onScroll();
  }
  rerenderVisible(updateAnnotations = false) {
    const r = this.scrollEl.getBoundingClientRect();
    for (const pv of this.views.values()) {
      const b = pv.outer.getBoundingClientRect();
      if (b.bottom <= r.top - 600 || b.top >= r.bottom + 600) continue;
      if (updateAnnotations && pv.annotLayer) this.tools.render(pv);
      this.renderPage(pv);
    }
  }

  async getPage(entry) { return this.state.docs[entry.src].pdf.getPage(entry.index + 1); }

  async renderPage(pv) {
    if (!pv || this.zoomMotion) return;
    const scale = this.scale;
    const dpr = window.devicePixelRatio || 1;
    const rect = pv.outer.getBoundingClientRect();
    // Snap both edges because a centered page can start on a fractional device pixel.
    const xPixels = Math.max(1, Math.round(rect.right * dpr) - Math.round(rect.left * dpr));
    const yPixels = Math.max(1, Math.round(rect.bottom * dpr) - Math.round(rect.top * dpr));
    const rotated = (pv.entry.rot || 0) % 180 !== 0;
    const pixelWidth = rotated ? yPixels : xPixels;
    const pixelHeight = rotated ? xPixels : yPixels;
    const limit = Math.min(1, Math.sqrt(16e6 / (pixelWidth * pixelHeight)));
    const width = Math.max(1, Math.floor(pixelWidth * limit));
    const height = Math.max(1, Math.floor(pixelHeight * limit));
    const key = `${scale}:${width}:${height}`;
    if (pv.rendering?.key === key) return pv.rendering.promise;
    pv.rendering?.cancel?.();
    pv.rendering = null;
    if (pv.rendered?.key === key) return;

    const render = pv.rendering = { key, scale, width, height };
    render.promise = this.drawPage(pv, render);
    return render.promise;
  }

  async drawPage(pv, render) {
    const { entry, inner } = pv;
    const { scale: s, width, height } = render;
    const isCurrent = () => this.scale === s && pv.rendering === render && this.views.get(pv.key) === pv;
    const updateLayers = pv.rendered?.scale !== s;
    try {
      const canvas = h('canvas', { class: 'pc', width, height });
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (entry.src < 0) {
        context.fillStyle = '#fff';
        context.fillRect(0, 0, width, height);
      } else {
        const page = await this.getPage(entry);
        if (!isCurrent()) return;
        const vp = page.getViewport({ scale: s });
        const transform = [width / vp.width, 0, 0, height / vp.height, 0, 0];
        const task = page.render({ canvasContext: context, viewport: vp, transform, annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS });
        render.cancel = () => task.cancel();
        await task.promise;
        render.cancel = null;
        if (!isCurrent()) return;
        // A device-pixel change only needs a new bitmap; keep the form and text layers in place.
        if (updateLayers) {
          const layers = await this.buildPageLayers(entry, page, vp, isCurrent);
          if (!layers || !isCurrent()) return;
          const { text, annots } = layers;
          pv.page = page;
          inner.querySelector('.textLayer')?.remove();
          inner.append(text);
          this.renderLinksAndForms(pv, vp, annots);
        }
      }
      inner.querySelector('canvas.pc')?.remove();
      inner.prepend(canvas);
      pv.rendered = { key: render.key, scale: s };
      if (updateLayers) {
        if (!pv.annotLayer) { pv.annotLayer = h('div', { class: 'annot-layer' }); inner.append(pv.annotLayer); }
        this.tools.attachCapture(pv);
        if (this.search.q) this.paintSearch(pv);
      }
    } catch (e) {
      if (e?.name !== 'RenderingCancelledException') console.warn('render failed', e);
    } finally { if (pv.rendering === render) pv.rendering = null; }
  }

  async buildPageLayers(entry, page, vp, isCurrent) {
    const tl = h('div', { class: 'textLayer' });
    const tc = await page.getTextContent({ includeMarkedContent: true });
    if (!isCurrent()) return;
    const layer = new pdfjsLib.TextLayer({ textContentSource: tc, container: tl, viewport: vp });
    await layer.render();
    if (!isCurrent()) return;
    const annotKey = `${entry.src}:${entry.index}`;
    let annots = this.annotCache.get(annotKey);
    if (!annots) {
      annots = await page.getAnnotations({ intent: 'display' }).catch(() => []);
      this.annotCache.set(annotKey, annots);
    }
    if (!isCurrent()) return;
    // PDF.js exposes its text spans in the same order as the text items.
    const items = tc.items.filter((it) => typeof it.str === 'string');
    layer.textDivs.forEach((span, index) => this.textRuns.set(span, { item: items[index], index }));
    tl.append(h('div', { class: 'endOfContent', 'aria-hidden': 'true' }));
    return { text: tl, annots };
  }

  renderLinksAndForms(pv, vp, annots) {
    const { entry, inner } = pv;
    inner.querySelector('.link-layer')?.remove(); inner.querySelector('.form-layer')?.remove();
    const links = h('div', { class: 'link-layer' }), forms = h('div', { class: 'form-layer' });
    const s = this.scale;
    for (const a of annots) {
      if (!a.rect) continue;
      const [x1, y1, x2, y2] = vp.convertToViewportRectangle(a.rect);
      const box = { left: Math.min(x1, x2) + 'px', top: Math.min(y1, y2) + 'px', width: Math.abs(x2 - x1) + 'px', height: Math.abs(y2 - y1) + 'px' };
      if (a.subtype === 'Link' && (a.url || a.dest)) {
        const l = h('a', { title: a.url || 'Go to destination', style: box });
        l.onclick = (e) => { e.preventDefault(); a.url ? open(a.url, '_blank', 'noopener') : this.goToDest(entry.src, a.dest); };
        links.append(l);
      } else if (a.subtype === 'Widget' && entry.src === 0 && a.fieldName) {
        const el = this.formField(a, s); if (!el) continue;
        Object.assign(el.style, box);
        forms.append(el);
      }
    }
    inner.append(links, forms);
  }

  formField(a, s) {
    const name = a.fieldName, F = this.state.forms;
    const fs = (a.defaultAppearanceData?.fontSize || 0) * s || null;
    const setVal = (v) => { F[name] = v; this.syncDirty(); };
    let el;
    if (a.fieldType === 'Tx') {
      const v = F[name] ?? a.fieldValue ?? '';
      el = a.multiLine ? h('textarea', { class: 'ff' }) : h('input', { class: 'ff', type: a.password ? 'password' : 'text' });
      el.value = Array.isArray(v) ? v.join('') : v;
      if (a.maxLen) el.maxLength = a.maxLen;
      el.style.fontSize = (fs || Math.min(Math.abs(a.rect[3] - a.rect[1]) * 0.68, 12) * s) + 'px';
      if (a.textAlignment === 1) el.style.textAlign = 'center'; else if (a.textAlignment === 2) el.style.textAlign = 'right';
      el.oninput = () => setVal(el.value);
    } else if (a.fieldType === 'Btn' && (a.checkBox || a.radioButton)) {
      el = h('input', { class: 'ff', type: a.radioButton ? 'radio' : 'checkbox', name: 'r-' + name });
      const on = a.radioButton ? a.buttonValue : (a.exportValue || 'Yes');
      const cur = F[name] ?? a.fieldValue;
      el.checked = a.radioButton ? cur === a.buttonValue : !!cur && cur !== 'Off';
      el.onchange = () => {
        setVal(a.radioButton ? (el.checked ? on : F[name]) : el.checked);
        if (a.radioButton) $$(`input[name="r-${CSS.escape(name)}"]`, this.pagesEl).forEach((r) => { if (r !== el) r.checked = false; });
      };
    } else if (a.fieldType === 'Ch') {
      el = h('select', { class: 'ff' });
      if (!a.combo) el.size = Math.max(2, Math.min(6, a.options?.length || 2));
      for (const o of a.options || []) el.append(h('option', { value: o.exportValue ?? o.displayValue }, o.displayValue ?? o.exportValue));
      const cur = F[name] ?? (Array.isArray(a.fieldValue) ? a.fieldValue[0] : a.fieldValue);
      if (cur != null) el.value = cur;
      el.style.fontSize = (fs || 11 * s) + 'px';
      el.onchange = () => setVal(el.value);
    } else return null;
    if (a.readOnly) el.disabled = true;
    el.title = a.alternativeText || name;
    el.addEventListener('keydown', (e) => e.stopPropagation());
    return el;
  }

  async goToDest(src, dest) {
    try {
      const pdf = this.state.docs[src].pdf;
      const d = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
      if (!d) return;
      const idx = typeof d[0] === 'object' ? await pdf.getPageIndex(d[0]) : d[0];
      const target = this.state.pages.findIndex((p) => p.src === src && p.index === idx);
      if (target >= 0) {
        // try to honour the y-coordinate of /XYZ destinations
        const entry = this.state.pages[target];
        let yOff = 0;
        if (d[1]?.name === 'XYZ' && d[3] != null) { const inv = entry.vt; yOff = (inv[3] * d[3] + inv[5]) * this.scale; }
        this.goTo(target, true, Math.max(0, yOff - 20));
      }
    } catch (e) { console.warn(e); }
  }

  onScroll() {
    cancelAnimationFrame(this.sr);
    if (this.zoomMotion || this.dragSelecting) return;
    this.sr = requestAnimationFrame(() => {
      if (this.zoomMotion || this.dragSelecting) return;
      const mid = this.scrollEl.getBoundingClientRect().top + this.scrollEl.clientHeight * 0.35;
      let best = this.cur || 0, bestD = Infinity;
      this.state.pages.forEach((p, i) => {
        const b = this.views.get(p.key).outer.getBoundingClientRect();
        const d = b.top <= mid && b.bottom >= mid ? 0 : Math.min(Math.abs(b.top - mid), Math.abs(b.bottom - mid));
        if (d < bestD) { bestD = d; best = i; }
      });
      if (best !== this.cur) {
        this.cur = best; this.pageInput.value = best + 1;
        this.syncThumb();
        this.ctx.saveProgress((best + 1) / this.state.pages.length, { page: best });
      }
    });
  }
  goTo(i, smooth = true, yOffset = 0) {
    this.finishZoom();
    i = clamp(i, 0, this.state.pages.length - 1);
    const pv = this.views.get(this.state.pages[i].key);
    this.scrollEl.scrollTo({ top: pv.outer.offsetTop - 16 + yOffset, left: Math.max(0, pv.outer.offsetLeft - 24), behavior: smooth ? 'smooth' : 'auto' });
    this.cur = i; this.pageInput.value = i + 1;
    this.syncThumb();
  }
  /** Keep the current page thumbnail in view while the document scrolls. */
  syncThumb() {
    const body = this.sbBody;
    const key = this.state.pages[this.cur]?.key;
    if (!body || !key || this.sbTab !== 'pages' || this.ui.sidebar.hidden) return;
    let current = null;
    for (const t of $$('.thumb', body)) {
      const on = t.dataset.key === key;
      t.classList.toggle('cur', on);
      if (on) current = t;
    }
    if (!current) return;
    const br = body.getBoundingClientRect(), tr = current.getBoundingClientRect(), pad = 12;
    if (tr.top < br.top + pad) body.scrollTop -= br.top + pad - tr.top;
    else if (tr.bottom > br.bottom - pad) body.scrollTop += tr.bottom - (br.bottom - pad);
  }
  onSidebarShow() { this.syncThumb(); }

  /** Font used by a text-layer span.
   *  display: CSS font for on-screen editing with sane metrics (so the caret matches the text height)
   *  std: closest standard PDF font used when saving */
  fontInfo(item, pv) {
    let f = null;
    const fn = item.fontName;
    try { if (fn && pv.page?.commonObjs?.has(fn)) f = pv.page.commonObjs.get(fn); } catch { /* not loaded */ }
    const raw = String(f?.name || '').replace(/^[A-Z]{6}\+/, '');
    const name = raw.toLowerCase();
    const mono = !!f?.isMonospace || /courier|mono|consol/.test(name);
    const serif = !mono && (!!f?.isSerifFont || (/times|serif|roman|georgia|garamond|cambria|minion|palatino|book|baskerville/.test(name) && !/sans/.test(name)));
    const bold = !!(f?.bold || f?.black || /bold|black|heavy|semibold|demi/.test(name));
    const italic = !!(f?.italic || /italic|oblique/.test(name));
    const generic = mono ? 'monospace' : serif ? 'serif' : 'sans-serif';
    const weight = /black|heavy/.test(name) ? 900 : /semibold|demi/.test(name) ? 600 : bold ? 700 : /light/.test(name) ? 300 : 400;
    const style = italic ? 'italic' : 'normal';

    // 1) the same font installed on this computer (Calibri, Arial, Times New Roman, …) → exact look, full glyphs, correct caret
    const sys = systemFamily(raw);
    let family;
    if (sys) family = `"${sys}", ${generic}`;
    // 2) the PDF's embedded font, re-registered with normalised ascent/descent so the caret isn't oversized
    else if (f?.data && f.loadedName) family = `"${registerNormalised(f)}", ${generic}`;
    else family = generic;
    return { std: mono ? 'Courier' : serif ? 'Times' : 'Helvetica', bold, italic, display: { family, weight: sys ? weight : (f?.data ? 'normal' : weight), style: sys || !f?.data ? style : 'normal' } };
  }
  textRunGeometry(item, pv) {
    const viewport = pv.page.getViewport({ scale: 1 });
    const [xx, xy, yx, yy, x, baselineY] = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const size = Math.hypot(yx, yy);
    if (xx <= 0 || Math.abs(xy) > 0.001 || item.dir === 'ttb' || !size) return null;
    return { x, baselineY, size, width: item.width * viewport.userUnit };
  }
  /** Find the text colour and the real background behind a text box (base units).
   *  The background is read from a thin ring of pixels just OUTSIDE the text, so glyph pixels
   *  never skew it (e.g. white text on a dark-blue bar keeps the blue). */
  sampleColors(pv, x, y, w, hh) {
    const fallback = { fg: '#000000', bg: '#ffffff' };
    const c = pv.inner.querySelector('canvas.pc'); if (!c || !c.width) return fallback;
    const W = c.width, H = c.height;
    const sx = W / pv.bw, sy = H / pv.bh;
    const ix = clamp(Math.floor(x * sx), 0, W - 1), iy = clamp(Math.floor(y * sy), 0, H - 1);
    const ix2 = clamp(Math.ceil((x + w) * sx), ix + 1, W), iy2 = clamp(Math.ceil((y + hh) * sy), iy + 1, H);
    const pad = Math.max(3, Math.round(2.5 * sx));
    const ox = Math.max(0, ix - pad), oy = Math.max(0, iy - pad), ox2 = Math.min(W, ix2 + pad), oy2 = Math.min(H, iy2 + pad);
    let d;
    try { d = c.getContext('2d', { willReadFrequently: true }).getImageData(ox, oy, ox2 - ox, oy2 - oy).data; } catch { return fallback; }
    const rw = ox2 - ox;
    const ring = new Map(), inner = [];
    for (let py = oy; py < oy2; py++) for (let px = ox; px < ox2; px++) {
      const i = ((py - oy) * rw + (px - ox)) * 4; const p = [d[i], d[i + 1], d[i + 2]];
      const inside = px >= ix && px < ix2 && py >= iy && py < iy2;
      if (inside) { inner.push(p); continue; }
      const key = ((p[0] >> 4) << 8) | ((p[1] >> 4) << 4) | (p[2] >> 4);
      const b = ring.get(key) || { n: 0, r: 0, g: 0, b: 0 }; b.n++; b.r += p[0]; b.g += p[1]; b.b += p[2]; ring.set(key, b);
    }
    // ring empty (text touching the page edge) → fall back to the most common colour inside
    if (!ring.size) for (const p of inner) { const key = ((p[0] >> 4) << 8) | ((p[1] >> 4) << 4) | (p[2] >> 4); const b = ring.get(key) || { n: 0, r: 0, g: 0, b: 0 }; b.n++; b.r += p[0]; b.g += p[1]; b.b += p[2]; ring.set(key, b); }
    let best = null; for (const b of ring.values()) if (!best || b.n > best.n) best = b;
    const bg = best ? [best.r / best.n, best.g / best.n, best.b / best.n] : [255, 255, 255];
    const dist = (p) => Math.hypot(p[0] - bg[0], p[1] - bg[1], p[2] - bg[2]);
    const far = inner.filter((p) => dist(p) > 60).sort((a, b) => dist(b) - dist(a));
    const top = far.slice(0, Math.max(1, Math.floor(far.length * 0.4)));
    const fg = top.length ? [0, 1, 2].map((i) => top.reduce((s, p) => s + p[i], 0) / top.length) : (bg[0] + bg[1] + bg[2] > 380 ? [0, 0, 0] : [255, 255, 255]);
    const hex = (rgb) => '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
    return { fg: hex(fg), bg: hex(bg) };
  }

  pageMenuItems(pv, pt, e) {
    const idx = this.state.pages.findIndex((p) => p.key === pv.key);
    return [
      { icon: 'note', label: 'Add note here', run: () => { const n = this.tools.add(pv.key, { type: 'note', x: pt[0], y: pt[1], text: '', color: '#ffd400' }); this.tools.openNote(pv, n); } },
      { icon: 'text', label: 'Add text here', run: () => { this.tools.setTool('text').then(() => this.tools.drawStart({ button: 0, preventDefault() {}, clientX: e.clientX, clientY: e.clientY }, pv, null)); } },
      { icon: 'speak', label: 'Read this page aloud', run: () => this.readAloud(idx) },
      { icon: 'image', label: 'Copy page as image', run: () => this.copyPageBitmap(pv) },
      '-',
      { icon: 'rotate', label: 'Rotate page', run: () => this.rotatePages([pv.key]) },
      { icon: 'page-plus', label: 'Insert blank page after', run: () => this.insertBlank(idx) },
      { icon: 'trash', label: 'Delete page', run: () => this.deletePages([pv.key]) },
    ];
  }

  /** Pictures painted into the page (not ones the user inserted). Smallest box under the point wins. */
  async imageAt(pv, pt) {
    const list = await this.pageImages(pv);
    let best = null, bestArea = Infinity;
    for (const im of list) {
      if (pt[0] < im.x - 3 || pt[1] < im.y - 3 || pt[0] > im.x + im.w + 3 || pt[1] > im.y + im.h + 3) continue;
      const area = im.w * im.h;
      if (area < bestArea) { best = im; bestArea = area; }
    }
    return best;
  }

  async pageImages(pv) {
    if (pv.entry.src < 0) return [];
    const page = pv.page || (pv.page = await this.getPage(pv.entry));
    if (!page) return [];
    if (pv._images) return pv._images;
    const op = await page.getOperatorList();
    const OPS = pdfjsLib.OPS;
    const vp = page.getViewport({ scale: 1 });
    const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
    const stack = [];
    let ctm = [1, 0, 0, 1, 0, 0];
    const push = (m) => { stack.push(ctm); if (m && m.length === 6) ctm = mul(ctm, m); else ctm = ctm.slice(); };
    const pop = () => { ctm = stack.pop() || [1, 0, 0, 1, 0, 0]; };
    const list = [];
    const fns = op.fnArray, args = op.argsArray;
    const paint = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectRepeat]);
    for (let i = 0; i < fns.length; i++) {
      const fn = fns[i], a = args[i] || [];
      if (fn === OPS.save) stack.push(ctm.slice());
      else if (fn === OPS.restore) pop();
      else if (fn === OPS.transform && a.length === 6) ctm = mul(ctm, a);
      else if (fn === OPS.paintFormXObjectBegin) push(a[0]);
      else if (fn === OPS.paintFormXObjectEnd) pop();
      else if (fn === OPS.beginGroup) push(a[0]?.matrix);
      else if (fn === OPS.endGroup) pop();
      else if (fn === OPS.beginAnnotation) push(null);
      else if (fn === OPS.endAnnotation) pop();
      else if (paint.has(fn)) {
        const box = pdfImageBox(ctm, vp);
        if (box.w < 8 || box.h < 8) continue;
        const raw = a[0];
        list.push({ ...box, name: typeof raw === 'string' || typeof raw === 'number' ? raw : null, inline: raw && typeof raw === 'object' ? raw : null });
      }
    }
    pv._images = list;
    return list;
  }

  async pageImageSrc(page, hit) {
    let obj = hit.inline;
    if (!obj && hit.name != null) obj = await pdfObj(page.objs, hit.name) || await pdfObj(page.commonObjs, hit.name);
    return obj ? rasterPdfImage(obj) : null;
  }

  async copyPageImage(pv, img) {
    const src = await this.pageImageSrc(pv.page, img);
    if (!src) { toast('Could not read that image', 'err'); return false; }
    return this.tools.copyImage({ src });
  }

  async cutPageImage(pv, img) {
    const src = await this.pageImageSrc(pv.page, img);
    if (!src) { toast('Could not read that image', 'err'); return; }
    if (!await this.tools.copyImage({ src }, true)) return;
    this.coverPageImage(pv, img, true);
    toast('Image cut');
  }

  async replacePageImage(pv, img) {
    const f = await pickFile('image/*'); if (!f) return;
    const src = await readAsDataURL(f);
    this.coverPageImage(pv, img, false);
    const a = this.tools.add(pv.key, { type: 'image', x: img.x, y: img.y, w: img.w, h: img.h, src, opacity: 1 }, true);
    this.tools.select(pv.key, a.id);
  }

  async duplicatePageImage(pv, img) {
    const src = await this.pageImageSrc(pv.page, img);
    if (!src) { toast('Could not read that image', 'err'); return; }
    const a = this.tools.add(pv.key, { type: 'image', x: img.x + 12, y: img.y + 12, w: img.w, h: img.h, src, opacity: 1 }, true);
    this.tools.select(pv.key, a.id);
  }

  /** Cover the original and place a copy the user can drag. Right-click that copy for X and Y. */
  async liftPageImage(pv, img) {
    const src = await this.pageImageSrc(pv.page, img);
    if (!src) { toast('Could not read that image', 'err'); return; }
    this.coverPageImage(pv, img, false);
    const a = this.tools.add(pv.key, { type: 'image', x: img.x, y: img.y, w: img.w, h: img.h, src, opacity: 1 }, true);
    this.tools.select(pv.key, a.id);
    toast('Drag the image to move it. Right-click it to set X and Y.', '', 2800);
  }

  coverPageImage(pv, img, commit) {
    this.tools.add(pv.key, { type: 'whiteout', x: img.x, y: img.y, w: img.w, h: img.h, fill: '#ffffff' }, commit);
  }

  /** Copy the page the user is looking at, including marks drawn on it. */
  copyPageBitmap(pv) {
    const src = $('canvas.pc', pv.inner);
    if (!src?.width) { toast('This page is still loading', 'err'); return; }
    const png = pageBitmap(pv, src);
    navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]).then(
      () => toast('Page copied as image'),
      () => toast('Could not copy the page', 'err'));
  }

  toLocal(e, pv) {
    const r = pv.outer.getBoundingClientRect(), s = this.zoomMotion?.current ?? this.scale, W = pv.bw * s, H = pv.bh * s;
    const px = e.clientX - r.left, py = e.clientY - r.top;
    let x, y;
    switch (pv.entry.rot || 0) {
      case 90: x = py; y = H - px; break;
      case 180: x = W - px; y = H - py; break;
      case 270: x = W - py; y = px; break;
      default: x = px; y = py;
    }
    return [x / s, y / s];
  }

  /* ================= history ================= */
  serial() { return JSON.stringify({ pages: this.state.pages, annots: this.state.annots, forms: this.state.forms }); }
  snapshot() {
    const snap = this.serial();
    if (this.history[this.hIndex] === snap) return;
    this.history = this.history.slice(0, this.hIndex + 1); this.history.push(snap);
    if (this.history.length > 120) this.history.shift();
    this.hIndex = this.history.length - 1; this.updateUndo();
  }
  commit(keys, opts) {
    this.snapshot();
    if (opts?.render !== false) for (const k of keys || []) { const pv = this.views.get(k); if (pv?.annotLayer) this.tools.render(pv); }
    this.syncDirty();
    this.sidebarRefresh('annots');
  }
  restore(snap) {
    const old = this.state.pages.map((p) => p.key + p.rot).join();
    const d = JSON.parse(snap);
    this.state.pages = d.pages; this.state.annots = d.annots; this.state.forms = d.forms;
    this.tools.selected = null; this.tools.renderPropbar();
    if (d.pages.map((p) => p.key + p.rot).join() !== old) this.layout();
    else for (const pv of this.views.values()) { pv.entry = this.state.pages.find((p) => p.key === pv.key); if (pv.annotLayer) this.tools.render(pv); }
    this.sidebarRefresh(); this.syncDirty(); this.updateUndo();
  }
  undo() { if (this.hIndex > 0) { this.hIndex--; this.restore(this.history[this.hIndex]); } }
  redo() { if (this.hIndex < this.history.length - 1) { this.hIndex++; this.restore(this.history[this.hIndex]); } }
  updateUndo() { this.undoBtn.disabled = this.hIndex <= 0; this.redoBtn.disabled = this.hIndex >= this.history.length - 1; }
  syncDirty() {
    this.dirty = !!this.saved && this.serial() !== this.saved;
    if (this.dirtyLbl) this.dirtyLbl.textContent = this.dirty ? '● Unsaved changes' : '';
  }
  isDirty() { return !!this.dirty; }
  async discard() {
    clearTimeout(this.dt);
    this.dirty = false;
    if (this.dirtyLbl) this.dirtyLbl.textContent = '';
    await chrome.storage.local.remove('pdfdraft:' + this.ctx.id);
  }

  /* ================= page operations ================= */
  rotatePages(keys, d = 90) {
    for (const p of this.state.pages) if (keys.includes(p.key)) p.rot = ((p.rot || 0) + d + 360) % 360;
    this.layout(); this.commit();
  }
  deletePages(keys) {
    if (keys.length >= this.state.pages.length) return toast('A PDF needs at least one page', 'err');
    const first = this.state.pages.findIndex((p) => keys.includes(p.key));
    this.state.pages = this.state.pages.filter((p) => !keys.includes(p.key));
    keys.forEach((k) => delete this.state.annots[k]); this.selectedThumbs.clear();
    this.layout(Math.max(0, first - 1)); this.commit();
    toast(`Deleted ${keys.length} page${keys.length > 1 ? 's' : ''} — Ctrl+Z to undo`);
  }
  insertBlank(afterIdx) {
    const ref = this.state.pages[afterIdx] || this.state.pages[0];
    const [w, hh] = ref.rot % 180 || ref.baseRot % 180 ? [ref.h, ref.w] : [ref.w, ref.h];
    this.state.pages.splice(afterIdx + 1, 0, { key: uid(), src: -1, index: 0, w, h: hh, baseRot: 0, rot: 0, vt: [1, 0, 0, -1, 0, hh] });
    this.layout(afterIdx + 1); this.commit();
  }
  movePage(from, to) {
    const [p] = this.state.pages.splice(from, 1);
    this.state.pages.splice(to > from ? to - 1 : to, 0, p);
    this.layout(); this.commit();
  }
  async mergeFiles(files, at = this.state.pages.length) {
    loading(true, 'Merging…');
    try {
      let inserted = 0;
      for (const f of files) {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const pdf = await this.loadPdf(bytes.slice());
        this.state.docs.push({ pdf, bytes, name: f.name });
        const pages = await this.pagesFor(this.state.docs.length - 1, pdf);
        this.state.pages.splice(at + inserted, 0, ...pages); inserted += pages.length;
      }
      this.layout(); this.commit();
      toast(`Inserted ${inserted} page${inserted > 1 ? 's' : ''}`);
    } catch (e) { toast('Merge failed: ' + e.message, 'err'); }
    finally { loading(false); }
  }
  onDropFile(f) {
    if (!/\.pdf$/i.test(f.name)) return false;
    let done = false;
    const m = modal({ title: 'Add “' + f.name + '”?', body: h('p', { class: 'hint' }, 'Insert its pages into this document, or open it on its own.'), actions: [
      { label: 'Open separately', cls: 'ghost', run: () => { done = true; m.close(); setTimeout(() => document.querySelector('#file-input'), 0); f.arrayBuffer().then(() => { const dt = new DataTransfer(); dt.items.add(f); const i = $('#file-input'); i.files = dt.files; i.dispatchEvent(new Event('change')); }); } },
      { label: 'Merge into this PDF', cls: 'primary', run: () => { done = true; this.mergeFiles([f]); } },
    ] });
    return true;
  }

  /* ================= save / export / print ================= */
  async build(opts) {
    if (!window.PDFLib) throw new Error('pdf-lib missing — run setup.ps1');
    this.tools.finishTextEdit();
    return buildPdf(this.state, opts);
  }
  fileName(suffix = '') { return this.ctx.name.replace(/\.pdf$/i, '') + suffix + '.pdf'; }
  async save(opts = {}) {
    loading(true, 'Saving PDF…');
    try {
      const bytes = await this.build(opts);
      downloadBlob(new Blob([bytes], { type: 'application/pdf' }), this.fileName(opts.suffix || ''));
      if (!opts.onlyKeys) {
        await Library.put({ id: this.ctx.id, name: this.ctx.name, format: 'pdf', size: bytes.length }, new Blob([bytes]));
        this.saved = this.serial();
        this.syncDirty();
        await chrome.storage.local.remove('pdfdraft:' + this.ctx.id);
      }
      toast('PDF saved to your downloads');
    } catch (e) {
      console.error(e);
      toast('Save failed: ' + (/encrypt/i.test(e.message) ? 'this PDF is encrypted and can’t be modified' : e.message), 'err', 6000);
    } finally { loading(false); }
  }
  async print() {
    loading(true, 'Preparing pages for printing…');
    const root = $('#print-root'); root.innerHTML = '';
    try {
      const bytes = this.dirty || this.state.docs.length > 1 || this.state.pages.some((p) => p.rot) ? await this.build() : this.state.docs[0].bytes.slice();
      const pdf = await pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise;
      for (let i = 1; i <= pdf.numPages; i++) {
        $('#loading-text').textContent = `Preparing page ${i} of ${pdf.numPages}…`;
        const page = await pdf.getPage(i); const vp = page.getViewport({ scale: 2 });
        const c = h('canvas', { width: vp.width, height: vp.height });
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE_STORAGE }).promise;
        const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
        root.append(h('img', { src: URL.createObjectURL(blob) }));
      }
      await Promise.all($$('img', root).map((i) => i.decode().catch(() => {})));
      loading(false);
      print();
    } catch (e) { toast('Print failed: ' + e.message, 'err'); }
    finally { loading(false); setTimeout(() => { $$('img', root).forEach((i) => URL.revokeObjectURL(i.src)); root.innerHTML = ''; }, 2000); }
  }

  moreMenu(e) {
    const r = e.currentTarget.getBoundingClientRect();
    const fs = !!document.fullscreenElement;
    showMenu(r.left, r.bottom + 6, [
      { heading: 'Page colors' },
      { label: 'Page colors', segments: PAGE_THEMES, current: window.InkChrome.pageTheme(), run: (id) => window.InkChrome.setPageTheme(id) },
      { heading: 'View' },
      { icon: 'full', label: fs ? 'Exit full screen' : 'Full screen', run: () => window.InkChrome.toggleFull() },
      { icon: 'pages', label: 'Two-page view', on: this.spread, run: () => this.spreadBtn.click() },
      { heading: 'Pages' },
      { icon: 'merge', label: 'Insert pages from PDF…', run: async () => { const files = await pickFile('application/pdf', true); if (files?.length) this.mergeFiles(files, this.cur + 1); } },
      { icon: 'page-plus', label: 'Insert blank page', run: () => this.insertBlank(this.cur) },
      { icon: 'rotate', label: 'Rotate all pages', run: () => this.rotatePages(this.state.pages.map((p) => p.key)) },
      { icon: 'extract', label: 'Extract current page…', run: () => this.save({ onlyKeys: [this.state.pages[this.cur].key], suffix: '-page' + (this.cur + 1) }) },
      { heading: 'Document' },
      { icon: 'form', label: 'Save with flattened forms', run: () => this.save({ flattenForms: true, suffix: '-flattened' }) },
      { icon: 'globe', label: 'Document properties', run: () => this.properties() },
      '-',
      { icon: 'settings', label: 'Settings', run: () => openSettingsPopup() },
      '-',
      { icon: 'trash', label: 'Discard all edits', danger: true, run: async () => { if (!confirm('Discard all unsaved edits and reload the original?')) return; await chrome.storage.local.remove('pdfdraft:' + this.ctx.id); location.reload(); } },
    ]);
  }
  async properties() {
    const { info } = await this.state.docs[0].pdf.getMetadata().catch(() => ({ info: {} }));
    const rows = [['File', this.ctx.name], ['Title', info.Title], ['Author', info.Author], ['Subject', info.Subject], ['Creator', info.Creator], ['Producer', info.Producer], ['PDF version', info.PDFFormatVersion], ['Pages', this.state.pages.length], ['Size', (this.ctx.bytes.length / 1048576).toFixed(2) + ' MB']];
    const head = h('div', { class: 'doc-props-head' },
      h('img', { class: 'doc-props-icon', src: formatIconUrl('pdf'), alt: 'PDF' }),
      h('div', {}, h('div', { class: 'doc-props-name' }, info.Title || this.ctx.name), h('div', { class: 'hint' }, 'PDF')));
    const list = h('div', { html: rows.filter((r) => r[1]).map(([k, v]) => `<div style="display:flex;gap:12px;padding:5px 0;border-bottom:1px solid var(--line)"><span class="hint" style="width:100px">${k}</span><span>${esc(v)}</span></div>`).join('') });
    modal({ title: 'Document properties', body: h('div', {}, head, list), actions: [{ label: 'Close', cls: 'primary' }] });
  }
  zoomMenu(e) {
    const r = e.currentTarget.getBoundingClientRect();
    showMenu(r.left, r.top - 290, [
      { icon: 'fit-w', label: 'Fit width', run: () => this.setZoomMode('width') },
      { icon: 'fit-p', label: 'Fit page', run: () => this.setZoomMode('page') },
      { icon: 'zoom-in', label: 'Automatic', kbd: 'Ctrl+0', run: () => this.setZoomMode('auto') },
      '-', ...[0.5, 0.75, 1, 1.25, 1.5, 2, 3].map((z) => ({ icon: 'search', label: z * 100 + '%', run: () => this.zoom(z) })),
    ]);
  }

  /* ================= read aloud ================= */
  async pageText(entry) {
    if (entry.src < 0) return '';
    const k = entry.src + ':' + entry.index;
    if (!this.textCache.has(k)) {
      const page = await this.getPage(entry);
      const tc = await page.getTextContent({ includeMarkedContent: true });
      const box = page.view || [0, 0, 0, 1];
      const y0 = box[1];
      const height = (box[3] - box[1]) || 1;
      let artifact = 0;
      const spoken = [];
      for (const item of tc.items) {
        if (item.type === 'beginMarkedContent' || item.type === 'beginMarkedContentProps') {
          if (/artifact|pagination|header|footer/i.test(`${item.id || ''} ${item.tag || ''}`)) artifact++;
          continue;
        }
        if (item.type === 'endMarkedContent') { if (artifact) artifact--; continue; }
        if (artifact || !item.str) continue;
        const y = item.transform?.[5];
        if (typeof y === 'number' && (y - y0) / height < 0.075 && item.str.trim().length < 100) continue;
        spoken.push(item.str + (item.hasEOL ? '\n' : ''));
      }
      this.textCache.set(k, { joined: tc.items.map((i) => i.str || '').join(''), spoken: spoken.join('') });
    }
    return this.textCache.get(k);
  }
  async readAloud(from = this.cur) {
    const items = [];
    for (let i = from; i < Math.min(this.state.pages.length, from + 40); i++) {
      const t = await this.pageText(this.state.pages[i]);
      items.push(...pageBeats(t.spoken || '', i));
    }
    if (!items.length) return toast('No readable text on this page (it may be a scanned image)', 'err');
    TTS.play(items, { label: `Reading from page ${from + 1}`, onItem: (it) => { if (it.page !== this.cur) this.goTo(it.page); } });
  }

  /* ================= search ================= */
  openSearch() {
    this.ctx.toggleSidebar(true); this.sbTab = 'search'; this.sidebarRefresh();
    setTimeout(() => $('#pdf-search')?.focus(), 30);
  }
  async runSearch(q) {
    this.search = { q, results: [], cur: -1 };
    $$('.hl-search', this.pagesEl).forEach((e) => e.remove());
    if (!q.trim()) return this.sidebarRefresh('search');
    const needle = q.toLowerCase();
    const resEl = $('#pdf-search-res'); if (resEl) resEl.innerHTML = '<div class="sb-empty">Searching…</div>';
    for (let i = 0; i < this.state.pages.length; i++) {
      const entry = this.state.pages[i];
      const { joined = '' } = (await this.pageText(entry)) || {};
      const low = joined.toLowerCase(); let pos = 0, n = 0;
      while ((pos = low.indexOf(needle, pos)) >= 0) {
        this.search.results.push({ page: i, key: entry.key, nth: n++, snippet: joined.slice(Math.max(0, pos - 40), pos + needle.length + 60), at: Math.min(40, pos) });
        pos += needle.length;
      }
    }
    this.sidebarRefresh('search');
    for (const pv of this.views.values()) if (pv.rendered) this.paintSearch(pv);
    if (this.search.results.length) this.gotoResult(0);
  }
  gotoResult(i) {
    const R = this.search.results; if (!R.length) return;
    this.search.cur = (i + R.length) % R.length;
    const r = R[this.search.cur];
    this.goTo(r.page, false);
    const pv = this.views.get(r.key);
    const go = () => { this.paintSearch(pv); const el = $('.hl-search.cur', pv.inner); el?.scrollIntoView({ block: 'center' }); };
    pv.rendered?.scale === this.scale ? go() : this.renderPage(pv).then(go);
    $$('.search-res', this.ui.sidebar).forEach((e, j) => e.style.background = j === this.search.cur ? 'var(--acc-soft)' : '');
    const c = $('#pdf-search-count'); if (c) c.textContent = `${this.search.cur + 1} / ${R.length}`;
  }
  paintSearch(pv) {
    $$('.hl-search', pv.inner).forEach((e) => e.remove());
    const q = this.search.q.toLowerCase(); if (!q) return;
    const tl = $('.textLayer', pv.inner); if (!tl) return;
    const nodes = []; const w = document.createTreeWalker(tl, NodeFilter.SHOW_TEXT); let n, text = '';
    while ((n = w.nextNode())) { nodes.push([n, text.length]); text += n.data; }
    const low = text.toLowerCase(); let pos = 0, nth = 0;
    const cur = this.search.results[this.search.cur];
    const s = this.scale;
    while ((pos = low.indexOf(q, pos)) >= 0) {
      const range = document.createRange();
      const at = (p) => { let k = nodes.length - 1; while (k > 0 && nodes[k][1] > p) k--; return [nodes[k][0], p - nodes[k][1]]; };
      const [sn, so] = at(pos), [en, eo] = at(pos + q.length);
      try { range.setStart(sn, Math.min(so, sn.length)); range.setEnd(en, Math.min(eo, en.length)); } catch { pos += q.length; continue; }
      const isCur = cur && cur.key === pv.key && cur.nth === nth;
      for (const r of range.getClientRects()) {
        const a = this.toLocal({ clientX: r.left, clientY: r.top }, pv), b = this.toLocal({ clientX: r.right, clientY: r.bottom }, pv);
        const d = h('div', { class: 'hl-search' + (isCur ? ' cur' : '') });
        Object.assign(d.style, { left: Math.min(a[0], b[0]) * s + 'px', top: Math.min(a[1], b[1]) * s + 'px', width: Math.abs(b[0] - a[0]) * s + 'px', height: Math.abs(b[1] - a[1]) * s + 'px', zIndex: 2 });
        pv.inner.append(d);
      }
      pos += q.length; nth++;
    }
  }

  /* ================= sidebar ================= */
  buildSidebar() {
    const sb = this.ui.sidebar; sb.innerHTML = '';
    sb.append(h('div', { class: 'doc-meta sb-file' },
      h('img', { class: 'fmt-inline', src: formatIconUrl('pdf'), alt: 'PDF' }),
      h('div', { class: 'doc-meta-text' },
        h('div', { class: 'doc-meta-title' }, this.ui.title.textContent || this.ctx.name),
        h('div', { class: 'hint' }, 'PDF'))));
    this.sbTabs = h('div', { class: 'sb-tabs' });
    for (const [id, ic, label] of [['pages', 'grid', 'Pages'], ['outline', 'toc', 'Outline'], ['annots', 'note', 'Notes'], ['search', 'search', 'Search']]) {
      const noOutline = id === 'outline' && !this.outline?.length;
      this.sbTabs.append(h('button', { class: 'sb-tab', 'data-t': id, disabled: noOutline, title: noOutline ? 'This document has no outline' : label, onclick: () => { this.sbTab = id; this.sidebarRefresh(); }, html: icon(ic) + label }));
    }
    this.sbBody = h('div', { class: 'sb-body' }); this.sbFoot = h('div', { class: 'sb-actions' });
    sb.append(this.sbTabs, this.sbBody, this.sbFoot);
  }
  sidebarRefresh(only) {
    if (!this.sbBody || (only && only !== this.sbTab)) return;
    $$('.sb-tab', this.sbTabs).forEach((b) => b.classList.toggle('on', b.dataset.t === this.sbTab));
    this.sbBody.innerHTML = ''; this.sbFoot.innerHTML = ''; this.sbFoot.hidden = true;
    this.thumbIO?.disconnect();
    ({ pages: () => this.sbPages(), outline: () => this.sbOutline(), annots: () => this.sbAnnots(), search: () => this.sbSearch() })[this.sbTab]();
  }
  sbPages() {
    const grid = h('div', { class: 'thumbs' }); this.sbBody.append(grid);
    this.thumbIO = new IntersectionObserver((ents) => { for (const e of ents) if (e.isIntersecting) { this.thumbIO.unobserve(e.target); this.renderThumb(e.target); } }, { root: this.sbBody, rootMargin: '300px' });
    let dragFrom = null;
    this.state.pages.forEach((p, i) => {
      const swap = p.rot % 180 !== 0, tw = 176, th = (swap ? p.w / p.h : p.h / p.w) * tw;
      const t = h('div', { class: 'thumb' + (i === this.cur ? ' cur' : '') + (this.selectedThumbs.has(p.key) ? ' sel' : ''), 'data-key': p.key, draggable: 'true' },
        h('div', { class: 'tbox', style: `width:${tw}px;height:${th}px` }), `${i + 1}`,
        h('div', { class: 'tact' }, ib('rotate', 'Rotate', (e) => { e.stopPropagation(); this.rotatePages([p.key]); }), ib('trash', 'Delete', (e) => { e.stopPropagation(); this.deletePages([p.key]); })));
      t.onclick = (e) => {
        if (e.ctrlKey || e.metaKey) { this.selectedThumbs.has(p.key) ? this.selectedThumbs.delete(p.key) : this.selectedThumbs.add(p.key); t.classList.toggle('sel'); this.thumbFoot(); return; }
        if (e.shiftKey && this.selectedThumbs.size) { const keys = this.state.pages.map((x) => x.key); const last = keys.indexOf([...this.selectedThumbs].pop()); const [a, b] = [Math.min(last, i), Math.max(last, i)]; keys.slice(a, b + 1).forEach((k) => this.selectedThumbs.add(k)); this.sidebarRefresh(); return; }
        this.goTo(i);
      };
      t.ondragstart = (e) => { dragFrom = i; e.dataTransfer.effectAllowed = 'move'; };
      t.ondragover = (e) => { e.preventDefault(); $$('.drop-before', grid).forEach((x) => x.classList.remove('drop-before')); t.classList.add('drop-before'); };
      t.ondrop = (e) => { e.preventDefault(); e.stopPropagation(); if (dragFrom != null && dragFrom !== i) this.movePage(dragFrom, i); dragFrom = null; };
      t.ondragend = () => $$('.drop-before', grid).forEach((x) => x.classList.remove('drop-before'));
      grid.append(t); this.thumbIO.observe(t);
    });
    grid.ondragover = (e) => e.preventDefault();
    grid.ondrop = (e) => { if (dragFrom != null && e.target === grid) this.movePage(dragFrom, this.state.pages.length); };
    this.thumbFoot();
    requestAnimationFrame(() => $('.thumb.cur', grid)?.scrollIntoView({ block: 'nearest' }));
  }
  thumbFoot() {
    const f = this.sbFoot; f.innerHTML = ''; f.hidden = false;
    const sel = [...this.selectedThumbs];
    if (sel.length) {
      f.append(h('span', { class: 'hint', style: 'width:100%' }, `${sel.length} selected`),
        h('button', { class: 'btn', onclick: () => this.save({ onlyKeys: this.state.pages.filter((p) => sel.includes(p.key)).map((p) => p.key), suffix: '-extract' }), html: icon('extract') + 'Extract' }),
        h('button', { class: 'btn', onclick: () => this.rotatePages(sel), html: icon('rotate') }),
        h('button', { class: 'btn danger', onclick: () => this.deletePages(sel), html: icon('trash') }),
        h('button', { class: 'btn ghost', onclick: () => { this.selectedThumbs.clear(); this.sidebarRefresh(); } }, 'Clear'));
    } else {
      f.append(h('button', { class: 'btn', onclick: () => this.insertBlank(this.cur), html: icon('page-plus') + 'Blank' }),
        h('button', { class: 'btn', onclick: async () => { const fs = await pickFile('application/pdf', true); if (fs?.length) this.mergeFiles(fs, this.cur + 1); }, html: icon('merge') + 'Insert PDF' }),
        h('span', { class: 'hint', style: 'width:100%;font-size:11.5px' }, 'Drag to reorder · Ctrl/Shift-click to select'));
    }
  }
  async renderThumb(t) {
    const p = this.state.pages.find((x) => x.key === t.dataset.key); if (!p) return;
    const box = $('.tbox', t); const c = h('canvas');
    if (p.src < 0) { c.width = 176; c.height = 176 * p.h / p.w; }
    else {
      const page = await this.getPage(p); const vp = page.getViewport({ scale: 352 / p.w, rotation: (p.baseRot + p.rot) % 360 });
      c.width = vp.width; c.height = vp.height;
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise.catch(() => {});
    }
    box.innerHTML = ''; box.append(c);
  }
  async sbOutline() {
    const outline = this.outline;
    if (!outline?.length) { this.sbBody.innerHTML = '<div class="sb-empty">This document has no outline.</div>'; return; }
    const walk = (items, lvl) => { for (const it of items) {
      const b = h('button', { class: 'toc-item', style: `padding-left:${8 + lvl * 14}px;${it.bold ? 'font-weight:650' : ''}` }, it.title);
      b.onclick = () => it.url ? open(it.url) : this.goToDest(0, it.dest);
      this.sbBody.append(b); if (it.items?.length) walk(it.items, lvl + 1);
    } };
    walk(outline, 0);
  }
  sbAnnots() {
    let count = 0;
    this.state.pages.forEach((p, i) => {
      const list = (this.state.annots[p.key] || []).filter((a) => !a.edit); if (!list.length) return;
      this.sbBody.append(h('div', { class: 'hint', style: 'margin:8px 2px 5px;font-weight:600' }, `Page ${i + 1}`));
      for (const a of list) {
        count++;
        const label = { highlight: 'Highlight', underline: 'Underline', strike: 'Strikethrough', ink: 'Drawing', rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow', text: 'Text', image: 'Image', note: 'Comment', whiteout: 'Whiteout' }[a.type];
        const item = h('div', { class: 'list-item', style: `--c:${a.color || '#999'}` },
          h('div', { class: 'meta' }, h('span', {}, label), h('span', { class: 'meta-r' }, h('span', {}, a.created ? new Date(a.created).toLocaleDateString() : ''),
            h('button', { class: 'ib del', title: 'Delete', html: icon('trash'), onclick: (e) => { e.stopPropagation(); this.tools.remove(p.key, a.id); } }))),
          a.text ? h('div', { class: a.type === 'note' ? 'note' : 'quote' }, a.text) : null);
        if (this.tools.selected?.id === a.id) item.style.borderColor = 'var(--acc)';
        item.onclick = () => {
          this.goTo(i, false);
          const pv = this.views.get(p.key); const b = bbox(a);
          this.scrollEl.scrollTop = pv.outer.offsetTop + b.y * this.scale - 120;
          const sel = () => { this.tools.select(p.key, a.id); if (a.type === 'note') this.tools.openNote(pv, a); };
          pv.annotLayer ? sel() : this.renderPage(pv).then(sel);
        };
        this.sbBody.append(item);
      }
    });
    if (!count) this.sbBody.innerHTML = '<div class="sb-empty">No annotations yet.<br>Use the tools above to highlight, draw, comment or sign.</div>';
    else {
      this.sbFoot.hidden = false;
      this.sbFoot.append(h('button', { class: 'btn', onclick: () => this.exportNotes(), html: icon('download') + 'Export notes (.md)' }));
    }
  }
  exportNotes() {
    let md = `# Notes — ${this.ctx.name}\n\n`;
    this.state.pages.forEach((p, i) => { for (const a of this.state.annots[p.key] || []) if (a.text) md += `- **p.${i + 1}** ${a.type === 'note' ? '💬 ' : '> '}${a.text.replace(/\n/g, ' ')}\n`; });
    downloadBlob(new Blob([md], { type: 'text/markdown' }), this.ctx.name.replace(/\.pdf$/i, '') + '-notes.md');
  }
  sbSearch() {
    const inp = h('input', { class: 'inp', id: 'pdf-search', placeholder: 'Search in document…', value: this.search.q });
    inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); inp.value === this.search.q && this.search.results.length ? this.gotoResult(this.search.cur + (e.shiftKey ? -1 : 1)) : this.runSearch(inp.value); } e.stopPropagation(); };
    const count = h('span', { class: 'hint', id: 'pdf-search-count' }, this.search.results.length ? `${this.search.cur + 1} / ${this.search.results.length}` : '');
    this.sbBody.append(h('div', { class: 'search-box' }, inp, ib('up', 'Previous (Shift+Enter)', () => this.gotoResult(this.search.cur - 1)), ib('down', 'Next (Enter)', () => this.gotoResult(this.search.cur + 1))), count);
    const res = h('div', { id: 'pdf-search-res' }); this.sbBody.append(res);
    if (this.search.q && !this.search.results.length) res.innerHTML = '<div class="sb-empty">No matches.</div>';
    this.search.results.slice(0, 500).forEach((r, i) => {
      const q = this.search.q.length;
      res.append(h('div', { class: 'search-res', onclick: () => this.gotoResult(i), html: `<div class="meta">Page ${r.page + 1}</div>…${esc(r.snippet.slice(0, r.at))}<mark>${esc(r.snippet.slice(r.at, r.at + q))}</mark>${esc(r.snippet.slice(r.at + q))}…` }));
    });
  }

  watchPixelRatio() {
    this.resolution = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    this.resolution.addEventListener('change', this.onPixelRatioChange, { once: true });
  }
  onPixelRatioChange = () => {
    this.watchPixelRatio();
    this.onResize();
  };
  onResize() {
    cancelAnimationFrame(this.roRaf);
    this.roRaf = requestAnimationFrame(() => {
      if (!this.scrollEl.isConnected) return;
      if (this.zoomMode !== 'custom') this.setZoomMode(this.zoomMode, true);
      if (!this.zoomMotion) this.rerenderVisible();
    });
  }
  async destroy() {
    const chromeBtn = $('#btn-chrome'); if (chromeBtn) chromeBtn.hidden = false;
    clearTimeout(this.dt);
    clearTimeout(this.pinchTimer);
    cancelAnimationFrame(this.roRaf);
    cancelAnimationFrame(this.sr);
    cancelAnimationFrame(this.zoomRaf);
    removeEventListener('keydown', this.onKey);
    this.selectionEvents?.abort();
    this.resolution?.removeEventListener('change', this.onPixelRatioChange);
    this.tools.destroy(); this.io?.disconnect(); this.thumbIO?.disconnect(); this.ro?.disconnect();
    for (const pv of this.views.values()) pv.rendering?.cancel?.();
    this.views.clear();
    for (const d of this.state.docs) d.pdf.destroy();
  }
}

/** Unit square under the current transform, in the same top-left page space annotations use. */
function pdfImageBox(ctm, vp) {
  const pts = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]]);
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const r = vp.convertToViewportRectangle([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
  const x = Math.min(r[0], r[2]), y = Math.min(r[1], r[3]);
  return { x, y, w: Math.abs(r[2] - r[0]), h: Math.abs(r[3] - r[1]) };
}

function pdfObj(store, id) {
  if (!store || id == null) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v || null); } };
    const t = setTimeout(() => finish(null), 1500);
    try { store.get(id, (v) => { clearTimeout(t); finish(v); }); }
    catch { clearTimeout(t); finish(null); }
  });
}

function rasterPdfImage(img) {
  try {
    const w = img.width || img.bitmap?.width || img.naturalWidth;
    const h = img.height || img.bitmap?.height || img.naturalHeight;
    if (!w || !h || w > 8000 || h > 8000) return null;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    const drawable = img.bitmap || (typeof img.getContext === 'function' ? img : null) || (img instanceof HTMLElement ? img : null);
    if (drawable) { g.drawImage(drawable, 0, 0, w, h); return c.toDataURL('image/png'); }
    const data = img.data;
    if (!data) return null;
    const id = g.createImageData(w, h), dst = id.data, kind = img.kind;
    if (kind === 3 || (!kind && data.length >= w * h * 4)) dst.set(data.subarray ? data.subarray(0, dst.length) : data);
    else if (kind === 2 || (!kind && data.length >= w * h * 3)) {
      for (let i = 0, j = 0; j < dst.length; i += 3, j += 4) { dst[j] = data[i]; dst[j + 1] = data[i + 1]; dst[j + 2] = data[i + 2]; dst[j + 3] = 255; }
    } else if (data.length >= w * h) {
      for (let i = 0, j = 0; j < dst.length; i++, j += 4) { const v = data[i]; dst[j] = dst[j + 1] = dst[j + 2] = v; dst[j + 3] = 255; }
    } else {
      let p = 0;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const bit = ((data[p >> 3] ?? 0) >> (7 - (p & 7))) & 1, j = (y * w + x) * 4, v = bit ? 0 : 255;
          dst[j] = dst[j + 1] = dst[j + 2] = v; dst[j + 3] = 255; p++;
        }
        p = (p + 7) & ~7;
      }
    }
    g.putImageData(id, 0, 0);
    return c.toDataURL('image/png');
  } catch { return null; }
}

function loadImg(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function svgImage(svg, w, h) {
  const clone = svg.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', w);
  clone.setAttribute('height', h);
  const xml = new XMLSerializer().serializeToString(clone);
  return loadImg('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml));
}

async function textImage(el) {
  const w = Math.max(1, el.offsetWidth), h = Math.max(1, el.offsetHeight);
  const s = getComputedStyle(el);
  const xml = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="box-sizing:border-box;width:${w}px;height:${h}px;margin:0;overflow:hidden;color:${s.color};background:${s.backgroundColor};font:${s.font};line-height:${s.lineHeight};white-space:${s.whiteSpace};text-align:${s.textAlign};padding:${s.padding};letter-spacing:${s.letterSpacing};text-decoration:${s.textDecorationLine} ${s.textDecorationStyle}">${el.textContent.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))}</div></foreignObject></svg>`;
  return loadImg('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml));
}

function rotateCanvas(src, rot) {
  const swap = rot % 180 !== 0;
  const c = document.createElement('canvas');
  c.width = swap ? src.height : src.width;
  c.height = swap ? src.width : src.height;
  const g = c.getContext('2d');
  g.translate(c.width / 2, c.height / 2);
  g.rotate(rot * Math.PI / 180);
  g.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}

/** Page canvas plus the marks on top of it, in the rotation the reader is showing. */
async function pageBitmap(pv, src) {
  const base = document.createElement('canvas');
  base.width = src.width; base.height = src.height;
  const g = base.getContext('2d');
  g.drawImage(src, 0, 0);
  const layer = pv.annotLayer;
  if (layer) {
    const rx = src.width / (pv.inner.clientWidth || base.width);
    const ry = src.height / (pv.inner.clientHeight || base.height);
    for (const el of layer.children) {
      try {
        if (el.matches('svg')) {
          const img = await svgImage(el, src.width, src.height);
          if (img) g.drawImage(img, 0, 0, src.width, src.height);
        } else if (el.matches('.a-cover')) {
          g.fillStyle = el.style.background || '#fff';
          g.fillRect(parseFloat(el.style.left) * rx, parseFloat(el.style.top) * ry, el.offsetWidth * rx, el.offsetHeight * ry);
        } else if (el.matches('.a-img')) {
          const im = el.querySelector('img');
          if (!im) continue;
          g.save();
          g.globalAlpha = parseFloat(el.style.opacity || '1') || 1;
          g.drawImage(im, parseFloat(el.style.left) * rx, parseFloat(el.style.top) * ry, parseFloat(el.style.width) * rx, parseFloat(el.style.height) * ry);
          g.restore();
        } else if (el.matches('.a-text') && el.textContent) {
          const img = await textImage(el);
          const transform = new DOMMatrixReadOnly(getComputedStyle(el).transform);
          if (img) g.drawImage(img, parseFloat(el.style.left) * rx, (parseFloat(el.style.top) + transform.f) * ry, el.offsetWidth * rx * transform.a, el.offsetHeight * ry);
        }
      } catch { /* one mark failing still leaves the page */ }
    }
  }
  const rot = ((pv.entry.rot || 0) % 360 + 360) % 360;
  const out = rot ? rotateCanvas(base, rot) : base;
  const blob = await new Promise((resolve) => out.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('empty');
  return blob;
}

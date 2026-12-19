import { showPdfAction } from './pdf-actions.js';
import { readingBreakItems } from '../reading-breaks.js';
import { printPdfFrame, printPdfImages } from './pdf-print.js';
// PDF viewer + editor
import { zoomControls, $, $$, h, icon, ib, esc, setSmoothText, attachHeaderHoverCard, uid, clamp, toast, loading, modal, pickFile, readAsDataURL, downloadBlob, showMenu, hideMenu, selectionMenu, TTS, Library, PAGE_THEMES, startLens, openSettingsPanel, getSettings, setSettings, findBar, paintFindSteps, revealFindResult, placeAnchoredPop } from '../util.js';
import { showDocumentProperties } from '../document-properties.js';
import { filePreview } from '../file-preview.js';
import { loadPdfJs, readPdfProperties } from './pdf-document.js';
import { PdfTools, bbox } from './pdf-tools.js';
import { buildPdf } from './pdf-export.js';
import { collectGraphics, graphicAt, graphicAsset, graphicBounds, graphicsSvg, renderGraphicRegion, findGraphicClusterAt } from './pdf-graphics.js';
import { outlineLabelAt, readOutlineLabel } from './pdf-outline-text.js';
import { findTables, tableBorderAt, tableMarkdown } from './pdf-table.js';
import { copyReaderArea, imageCanvas, imageCopyMenu } from './pdf-image-copy.js';
import { PdfReferences } from './pdf-references.js';
import { openWebPage, linksOpenInSheet, rememberLinksInSheet, hyperlinkMenuItem } from '../web-search.js';
import { outlineDestinations, outlinePositions, sectionAt } from './pdf-outline.js';
import { renderTocTree, pdfTitleText, setTocNodeExpanded, findOutlineSectionRange } from '../toc-tree.js';

const VECTOR_TOOLS = new Set(['select', 'edittext']);

function containsGraphic(bounds, item, pad = 0) {
  return item.x >= bounds.x - pad && item.y >= bounds.y - pad &&
    item.x + item.w <= bounds.x + bounds.w + pad && item.y + item.h <= bounds.y + bounds.h + pad;
}

function isSvgVector(graphic) {
  const a = graphic.asset || graphic;
  return a.kind === 'vector' && !a.src && (!a.fillRule || !!a.fill) && (!a.strokeWidth || !!a.stroke);
}

let pdfjsLib;
function requestPassword(name, retry) {
  return new Promise(resolve => {
    const input = h('input', { class: 'inp', type: 'password', placeholder: 'Password',
      autocomplete: 'off', required: true, autofocus: true, 'aria-label': 'PDF password',
      'aria-invalid': String(retry), 'aria-describedby': 'unlock-message' });
    const dialog = h('dialog', { class: 'modal pdf-unlock', 'aria-labelledby': 'unlock-title' });
    const form = h('form', {},
      h('img', { src: filePreview('pdf', true), alt: '' }),
      h('h3', { id: 'unlock-title' }, 'Unlock PDF'),
      h('div', { class: 'unlock-name', dir: 'auto' }, name),
      h('p', { id: 'unlock-message', role: 'status' }, retry ? 'Incorrect password. Try again.' : 'Enter the password to read this file.'),
      input,
      h('div', { class: 'mf' },
        h('button', { type: 'button', class: 'btn ghost', onclick: () => dialog.close() }, 'Cancel'),
        h('button', { type: 'submit', class: 'btn primary' }, 'Unlock')));
    form.onsubmit = event => { event.preventDefault(); dialog.close('unlock'); };
    dialog.addEventListener('close', () => {
      const password = dialog.returnValue === 'unlock' ? input.value : null;
      input.value = '';
      dialog.remove();
      resolve(password);
    }, { once: true });
    dialog.append(form);
    document.body.append(dialog);
    dialog.showModal();
  });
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
    this.renderQueue = new Set();
    this.renderedViews = new Set();
    this.activeRenders = 0;
    this.renderPumpScheduled = false;
    this.pumpBurst = false;
    this.graphicRequest = 0;
    this.graphicSelection = new Map();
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
    const pdf = await this.loadPdf(this.ctx.bytes.slice());
    this.state.docs.push({ pdf, bytes: this.ctx.bytes.slice(), name: this.ctx.name });
    this.state.pages = await this.pagesFor(0, pdf);

    const meta = await pdf.getMetadata().catch(() => null);
    this.documentInfo = meta?.info || {};
    const title = pdfTitleText(meta?.info?.Title);
    this.pdfTitle = (title && title.length > 2 && !/^untitled|^microsoft word/i.test(title))
      ? title
      : this.ctx.name.replace(/\.pdf$/i, '');
    if (!this.passwordProtected && title && title.length > 2 && !/^untitled|^microsoft word/i.test(title)) this.ctx.setTitle(title, meta.info.Author);
    await chrome.storage.local.remove('pdfdraft:' + this.ctx.id);

    this.outline = await pdf.getOutline().catch(() => null);
    if (this.outline?.length) this.sbTab = 'outline';
    this.outlineIndex = [];
    this.manualBranches = new Set();
    this.outlineByItem = new Map();
    this.keepArtworkColors = !!(await getSettings()).keepPdfArtworkColors;
    this.buildUI();
    if (this.passwordProtected) this.setMinimalReader(true);
    this.pageColorObserver = new MutationObserver(() => {
      if (this.keepArtworkColors) this.rerenderVisible();
    });
    this.pageColorObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-page'] });
    this.layout();
    this.snapshot();
    this.originalState = this.saved = this.serial();
    this.syncDirty();
    const last = (await Library.meta(this.ctx.id))?.page;
    requestAnimationFrame(() => { if (last && last < this.state.pages.length) this.goTo(last, false); });
    this.cover = this.passwordProtected ? filePreview('pdf', true) : this.makeCover();
    if (this.outline?.length) void this.indexOutline();
  }

  async loadPdf(data, name = this.ctx.name) {
    pdfjsLib = await loadPdfJs();
    const task = pdfjsLib.getDocument({
      data, isEvalSupported: false, enableXfa: true, fontExtraProperties: true,
      standardFontDataUrl: chrome.runtime.getURL('lib/pdfjs/standard_fonts/'),
    });
    let cancelled = false;
    task.onPassword = (update, reason) => {
      const initial = !this.state.docs.length;
      if (initial) this.passwordProtected = true;
      const mark = initial ? Library.update(this.ctx.id, { cover: filePreview('pdf', true) }).catch(() => {}) : null;
      requestPassword(name, reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD).then(async pw => {
        await mark;
        if (pw === null) {
          cancelled = true;
          update(new Error('PDF unlock cancelled'));
        } else update(pw);
      }).catch(update);
    };
    try {
      return await task.promise;
    } catch (error) {
      await task.destroy().catch(() => {});
      if (cancelled) throw new DOMException('PDF unlock cancelled', 'AbortError');
      throw error;
    }
  }

  async pagesFor(src, pdf, indices) {
    const out = indices ? indices.map(i => i + 1) : Array.from({ length: pdf.numPages }, (_, i) => i + 1);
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
      const cover = c.toDataURL('image/jpeg', 0.8);
      void this.ctx.setCover(cover);
      return cover;
    } catch { /* ignore */ }
  }

  /* ================= UI ================= */
  buildUI() {
    const { center, right, view } = this.ui;
    this.tools = new PdfTools(this);
    view.append(this.scrollEl = h('div', { class: 'pdf-scroll', tabindex: 0 }, this.pagesEl = h('div', { class: 'pdf-pages' })));
    this.tools.buildToolbar(center);
    this.references = new PdfReferences(this);
    const chromeBtn = $('#btn-chrome'); if (chromeBtn) chromeBtn.hidden = true;

    this.undoBtn = ib('undo', 'Undo (Ctrl+Z)', () => this.undo(), { class: 'ib pdf-regular-action' });
    this.redoBtn = ib('redo', 'Redo (Ctrl+Y)', () => this.redo(), { class: 'ib pdf-regular-action' });
    this.saveBtn = ib('save', 'Save (Ctrl+S)', () => this.save(), { class: 'ib pdf-regular-action', disabled: true });
    this.moreBtn = ib('more', 'More', (e) => this.moreMenu(e));
    this.readerActions = [
      { icon: 'search', label: 'Find (Ctrl+F)', run: () => this.toggleSearch() },
      { icon: 'lens', label: 'Text recognition via Google Lens', run: () => startLens() },
      { icon: 'speak', label: 'Read aloud from this page', run: () => this.readAloud() },
      { icon: 'print', label: 'Print (Ctrl+P)', run: () => this.print() },
    ];
    this.appearanceBtn = h('button', {
      class: 'ib',
      html: icon('text-size'),
      title: 'Appearance',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
      onclick: () => this.appearancePop(),
    });
    const downloadActions = this.ctx.downloadButton ? [this.ctx.downloadButton] : [];
    right.append(this.undoBtn, this.redoBtn, h('span', { class: 'sep pdf-regular-action' }),
      ...this.readerActions.map(({ icon, label, run }) => ib(icon, label, run, { class: 'ib pdf-regular-action' })),
      this.saveBtn, ...downloadActions, this.appearanceBtn, this.moreBtn);

    this.spread = Boolean(this.spread);
    this.head = h('div', { class: 'reader-head pdf-head' }, this.headL = h('span'), this.headR = h('span'));
    this.pageBtn = h('button', {
      type: 'button',
      class: 'cap-page-btn',
      title: 'Click to jump to page',
      onclick: () => this.openPageJump(),
    }, '1 / 1');
    this.pageJumpInput = h('input', {
      type: 'text',
      class: 'cap-page-jump',
      inputmode: 'numeric',
      'aria-label': 'Jump to page number',
      hidden: true,
    });
    this.pageJumpInput.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); this.commitPageJump(true); }
      else if (e.key === 'Escape') { e.preventDefault(); this.commitPageJump(false); }
    };
    this.pageJumpInput.onblur = () => this.commitPageJump(false);
    this.fitWBtn = ib('fit-w', 'Fit width', () => this.setZoomMode('width'));
    this.fitPBtn = ib('fit-p', 'Fit page', () => this.setZoomMode('page'));
    this.navCapsule = h('div', { class: 'reader-nav-capsule pdf-capsule', role: 'region', 'aria-label': 'Page and fit controls' },
      ib('left', 'Previous page', () => this.goTo(this.cur - 1)),
      h('div', { class: 'cap-page-wrap' }, this.pageBtn, this.pageJumpInput),
      ib('right', 'Next page', () => this.goTo(this.cur + 1)),
      h('span', { class: 'foot-rule' }),
      this.fitWBtn,
      this.fitPBtn);
    this.zoomGroup = zoomControls(() => this.displayScale || this.scale || 1, scale => this.zoom(scale));
    this.navCapsule.append(this.zoomGroup);
    view.append(this.head, this.navCapsule);
    const docTitleEl = $('#doc-title');
    this.headerHoverCard = attachHeaderHoverCard(docTitleEl, () => this.buildHeaderInfoNodes());
    this.buildSidebar();
    this.ctx.toggleSidebar(false);

    // scrolling / current page
    this.scrollEl.addEventListener('scroll', () => this.onScroll(), { passive: true });
    const interrupt = () => { this.pageJump = null; };
    this.scrollEl.addEventListener('wheel', interrupt, { passive: true });
    this.scrollEl.addEventListener('pointerdown', interrupt, { passive: true });
    this.scrollEl.addEventListener('scrollend', () => {
      const jump = this.pageJump;
      if (jump && !jump.arrived && Math.abs(this.scrollEl.scrollTop - jump.top) > 1) {
        this.pageJump = null;
        this.onScroll();
      }
    });
    this.io = new IntersectionObserver((ents) => { for (const e of ents) if (e.isIntersecting) this.renderPage(this.views.get(e.target.dataset.key)); }, { root: this.scrollEl, rootMargin: '300px 0px' });

    // Chromium also reports trackpad pinch as Ctrl+wheel.
    this.scrollEl.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) { this.finishZoom(); return; }
      e.preventDefault();
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16;
      else if (e.deltaMode === 2) dy *= this.scrollEl.clientHeight || 800;
      if (dy) this.pinchBy(clamp(Math.exp(-dy / 100), 0.75, 1.25), { x: e.clientX, y: e.clientY });
    }, { passive: false });
    const clearSelBubbleTimer = () => { clearTimeout(this.selBubbleTimer); this.selBubbleTimer = 0; };
    this.scrollEl.addEventListener('pointerdown', () => { clearSelBubbleTimer(); this.finishZoom(); }, { capture: true });
    this.scrollEl.addEventListener('contextmenu', clearSelBubbleTimer, { capture: true });
    this.scrollEl.addEventListener('wheel', clearSelBubbleTimer, { capture: true, passive: true });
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
      clearTimeout(this.selBubbleTimer);
      this.selBubbleTimer = setTimeout(() => {
        this.selBubbleTimer = 0;
        const sel = getSelection(), t = sel.toString().trim();
        const host = sel.anchorNode?.nodeType === 1 ? sel.anchorNode : sel.anchorNode?.parentElement;
        if (!t || !sel.rangeCount || !host?.closest('.textLayer, .a-text.is-edit')) return;
        const extra = this.minimalReader ? [] : [
          ['highlight', 'Highlight', () => this.tools.markupFromSelection('highlight')],
        ];
        window.InkLookup.showBubble(t, sel.getRangeAt(0).getBoundingClientRect(), extra, { iconsOnly: true });
      }, 10);
    });
    this.scrollEl.addEventListener('click', (e) => {
      if (!VECTOR_TOOLS.has(this.tools.tool) || e.target.closest('input, textarea, select, [contenteditable=true]')) return;
      const pv = this.views.get(e.target.closest('.pdf-page')?.dataset.key);
      if (!pv) { this.clearGraphic(); return; }
      const multi = e.shiftKey || e.ctrlKey || e.metaKey;
      if (this.tools.tool === 'select' && !multi) {
        this.clearGraphic();
        return;
      }
      const replacement = e.target.closest('.a-text.is-edit');
      if (replacement && !multi) {
        this.clearGraphic();
        this.tools.reopenTextEdit(pv, replacement.dataset.id, e);
        const ann = this.tools.find(pv.key, replacement.dataset.id);
        if (ann?.type === 'text') this.showVectorTextMenu(pv, ann, e);
        return;
      }
      if (replacement && multi) { this.selectGraphicAt(pv, e, true); return; }
      const span = this.editableSpanAt(pv, e);
      const run = this.textRuns.get(span);
      if (run && !multi) { this.editPdfText(pv, span, run, e); return; }
      this.selectGraphicAt(pv, e, multi, span);
    });
    this.scrollEl.addEventListener('dblclick', async (e) => {
      if (this.tools.tool !== 'edittext' || e.target.closest('input, textarea, select, [contenteditable=true]')) return;
      const pv = this.views.get(e.target.closest('.pdf-page')?.dataset.key);
      if (!pv || this.editableSpanAt(pv, e)) return;
      const request = this.graphicRequest;
      const graphic = await this.graphicAtPoint(pv, e).catch(() => null);
      if (graphic && graphic.kind !== 'text' && graphic.kind !== 'vector' && request === this.graphicRequest && this.views.get(pv.key) === pv) this.editGraphic(pv, graphic);
    });
    // context menu
    this.scrollEl.addEventListener('contextmenu', (e) => {
      const edited = e.target.closest('.a-text.is-edit');
      const plainText = edited && this.tools.tool === 'select' && !edited.isContentEditable;
      if (!plainText && e.target.closest('input, textarea, select, [contenteditable=true], [data-id]:not(.a-graphic-item, .a-text.is-edit)')) return;
      const editing = this.tools.tool === 'edittext';
      const text = getSelection().toString().trim();
      if (!editing && text && e.target.closest('.pdf-page')) { e.preventDefault(); this.tools.selectionContext(e, text); return; }
      const pageEl = e.target.closest('.pdf-page'); if (!pageEl) return;
      e.preventDefault();
      const pv = this.views.get(pageEl.dataset.key); if (!pv) return;
      const pt = this.toLocal(e, pv);
      const pageItems = this.pageMenuItems(pv, pt, e);
      if (editing || this.tools.tool === 'select') {
        this.openGraphicMenu(pv, e, pageItems, editing);
        return;
      }
      const request = ++this.graphicRequest;
      this.findGraphic(pv, pt, true).catch(() => null).then((graphic) => {
        if (request !== this.graphicRequest || this.views.get(pv.key) !== pv) return;
        const items = graphic ? [...this.imageMenuItems(pv, graphic), '-', ...pageItems] : pageItems;
        showMenu(e.clientX, e.clientY, items);
      });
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
      const wasSelecting = this.dragSelecting;
      const scrolled = wasSelecting && this.scrollEl.scrollTop !== startScrollTop;
      this.dragSelecting = false;
      resetLayer();
      if (scrolled) this.onScroll();
    };
    this.scrollEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.defaultPrevented) { stop(); return; }
      const page = e.target.closest('.pdf-page');
      const interactive = e.target.closest('a, button, input, select, textarea, [contenteditable=true], [data-id], .sel-box, .gh');
      const text = e.target.closest('.textLayer span');
      if (page && this.tools.tool === 'select' && e.isPrimary && e.pointerType !== 'touch' &&
          !interactive && !e.ctrlKey && !e.metaKey && !e.shiftKey && (!text || e.altKey)) {
        stop();
        e.preventDefault();
        getSelection()?.removeAllRanges();
        this.copyArea(e);
        return;
      }
      resetLayer();
      this.dragSelecting = !!e.target.closest('.textLayer') && !this.scrollEl.classList.contains('hand');
      if (!this.dragSelecting) return;
      startScrollTop = this.scrollEl.scrollTop;
      if (this.textRuns.has(e.target)) moveEnd(e.target, false);
    }, { signal });
    document.addEventListener('pointerup', stop, { capture: true, signal });
    document.addEventListener('pointercancel', stop, { capture: true, signal });
    document.addEventListener('dragstart', stop, { capture: true, signal });
    document.addEventListener('contextmenu', stop, { capture: true, signal });
    document.addEventListener('wheel', stop, { capture: true, passive: true, signal });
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
    if ($('#modal-root .pdf-action')) return;
    if (e.target.closest?.('input,textarea,select,[contenteditable=true]')) return;
    const k = e.key.toLowerCase(), c = e.ctrlKey || e.metaKey;
    if (this.minimalReader && c && k === 's' && !this.dirty) { e.preventDefault(); return; }
    if (e.key === 'Escape') { this.clearGraphic(); }
    else if (c && k === 'z' && !e.shiftKey) { e.preventDefault(); this.undo(); }
    else if (c && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); this.redo(); }
    else if (c && k === 's') { e.preventDefault(); if (this.dirty) this.save(); }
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
    this.syncThumb();
  }
  restoreScroll(anchor) {
    if (!anchor) return;
    const apply = () => this.placeScroll(anchor);
    apply();
    requestAnimationFrame(() => requestAnimationFrame(apply));
  }
  layout(focus) {
    this.pageJump = null;
    if (this.outlineRows) this.remapOutline();
    this.finishZoom();
    this.clearGraphic();
    const anchor = this.captureScroll();
    const keepPage = this.cur || 0;
    this.io?.disconnect();
    this.cancelRenders();
    this.renderedViews.clear();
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
    this.cur = clamp(keepPage, 0, this.state.pages.length - 1);
    this.syncZoomUi(this.scale);
    this.syncProgressDock();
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

  sizeInner(pv) {
    const s = this.scale, W = pv.bw * s, H = pv.bh * s, r = pv.entry.rot || 0;
    pv.inner.style.width = W + 'px'; pv.inner.style.height = H + 'px';
    pv.inner.style.transform = r === 90 ? `translate(${H}px,0) rotate(90deg)` : r === 180 ? `translate(${W}px,${H}px) rotate(180deg)` : r === 270 ? `translate(0,${W}px) rotate(270deg)` : '';
    pv.inner.style.setProperty('--scale-factor', s); pv.inner.style.setProperty('--total-scale-factor', s); pv.inner.style.setProperty('--user-unit', 1);
  }

  sizeView(pv) {
    const s = this.scale, W = pv.bw * s, H = pv.bh * s, r = pv.entry.rot || 0, swap = r % 180 !== 0;
    pv.outer.style.setProperty('--page-w', (swap ? H : W) + 'px');
    pv.outer.style.setProperty('--page-h', (swap ? W : H) + 'px');
    if (pv.rendered || pv.annotLayer || pv.inner.hasChildNodes()) this.sizeInner(pv);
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
    this.syncZoomUi();
    const s = this.computeScale(mode);
    if (silent && Math.abs(s - (this.zoomMotion?.target ?? this.scale)) < 0.005) return;
    this.animateScale(s);
  }
  zoomBy(factor) {
    this.zoom((this.zoomMotion?.target ?? this.scale) * factor);
  }
  zoom(scale) {
    this.zoomMode = 'custom';
    this.syncZoomUi();
    this.animateScale(clamp(scale, 0.1, 8));
  }
  pinchBy(factor, point) {
    const previous = this.zoomMotion;
    const current = previous?.current ?? this.scale;
    const base = previous?.pinch ? previous.target : current;
    const target = clamp(base * factor, 0.1, 8);
    if (target === base) return;

    const samePoint = previous?.anchor && previous?.point && Math.hypot(previous.point.x - point.x, previous.point.y - point.y) <= 4;
    this.zoomMode = 'custom';
    this.syncZoomUi();
    this.zoomMotion = { pinch: true, target, current, point, anchor: samePoint ? previous.anchor : null };
    if (!previous) {
      this.cancelRenders();
      this.scrollEl.classList.add('zooming');
    }
    // Coalesce gesture input within a frame and rasterize only after it goes quiet.
    if (!this.zoomRaf) this.zoomRaf = requestAnimationFrame(this.animateZoom);
    clearTimeout(this.pinchTimer);
    this.pinchTimer = setTimeout(() => this.finishZoom(), 160);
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
    if (!previous) this.cancelRenders();
    this.scrollEl.classList.add('zooming');
    this.syncZoomUi(target);
    if (!this.zoomRaf) this.zoomRaf = requestAnimationFrame(this.animateZoom);
  }
  animateZoom = (now) => {
    this.zoomRaf = 0;
    const motion = this.zoomMotion;
    motion.anchor ??= this.captureZoomAnchor(motion.point);
    if (motion.pinch) {
      motion.current = motion.target;
      this.syncZoomUi(motion.current);
    } else {
      motion.start ??= Math.max(motion.requested, now - 16);
      const progress = clamp((now - motion.start) / 150, 0, 1);
      if (progress === 1) { this.applyScale(motion.target, motion.anchor); return; }
      motion.current = motion.from * (motion.target / motion.from) ** (1 - (1 - progress) ** 3);
      this.syncZoomUi(motion.current);
      this.zoomRaf = requestAnimationFrame(this.animateZoom);
    }
    // Resize outer boxes via CSS vars and scale .inner on the compositor without reflowing page contents.
    this.pagesEl.style.setProperty('--pdf-preview-zoom', motion.current / this.scale);
    this.placeZoomAnchor(motion.anchor);
  };
  captureZoomAnchor(point) {
    const viewport = this.scrollEl.getBoundingClientRect();
    const x = point?.x ?? viewport.left + this.scrollEl.clientWidth / 2;
    const y = point?.y ?? viewport.top + 1;
    let page = document.elementFromPoint(x, y)?.closest('.pdf-page');
    if (!page) {
      let bestDist = Infinity;
      for (const pv of this.views.values()) {
        const r = pv.outer.getBoundingClientRect();
        if (r.bottom < viewport.top - 100 || r.top > viewport.bottom + 100) continue;
        const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
        const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        const d = dx * dx + dy * dy;
        if (d < bestDist) { bestDist = d; page = pv.outer; }
      }
      page ??= this.views.get(this.state.pages[this.cur]?.key)?.outer;
    }
    if (!page) return null;
    const rect = page.getBoundingClientRect();
    const px = clamp(x, rect.left, rect.right);
    const py = clamp(y, rect.top, rect.bottom);
    return { page, x: px, y: py, fx: (px - rect.left) / (rect.width || 1), fy: (py - rect.top) / (rect.height || 1) };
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
    this.syncZoomUi(s);
    this.pruneOffscreenViews();
    this.rerenderVisible(changed);
    this.onScroll();
  }
  rerenderVisible(updateAnnotations = false) {
    const r = this.scrollEl.getBoundingClientRect();
    const visible = [];
    for (const pv of this.views.values()) {
      const b = pv.outer.getBoundingClientRect();
      if (b.bottom <= r.top - 320 || b.top >= r.bottom + 320) continue;
      visible.push(pv);
    }
    for (const pv of visible) {
      if (updateAnnotations && pv.annotLayer) this.tools.render(pv);
      this.renderPage(pv);
    }
  }

  async getPage(entry) { return this.state.docs[entry.src].pdf.getPage(entry.index + 1); }

  pageRenderSpec(pv) {
    const scale = this.scale;
    const dpr = window.devicePixelRatio || 1;
    const rect = pv.outer.getBoundingClientRect();
    // Snap both edges because a centered page can start on a fractional device pixel.
    const xPixels = Math.max(1, Math.round(rect.right * dpr) - Math.round(rect.left * dpr));
    const yPixels = Math.max(1, Math.round(rect.bottom * dpr) - Math.round(rect.top * dpr));
    const rotated = (pv.entry.rot || 0) % 180 !== 0;
    const pixelWidth = rotated ? yPixels : xPixels;
    const pixelHeight = rotated ? xPixels : yPixels;
    // Give fractional zoom enough samples for thin strokes while bounding large pages.
    const limit = Math.min(Math.max(1, 2 / dpr), Math.sqrt(16e6 / (pixelWidth * pixelHeight)));
    const width = Math.max(1, Math.floor(pixelWidth * limit));
    const height = Math.max(1, Math.floor(pixelHeight * limit));
    const wantLayers = scale >= 0.3 || !!this.search.q;
    const artworkTheme = this.keepArtworkColors ? document.documentElement.dataset.page : null;
    const key = `${scale}:${width}:${height}:${wantLayers ? 1 : 0}:${artworkTheme}`;
    return { key, scale, width, height, wantLayers, artworkTheme };
  }

  cancelRenders() {
    this.renderQueue.clear();
    this.pumpBurst = false;
    for (const pv of this.views.values()) {
      if (pv.queued) { pv.queued.resolve(); pv.queued = null; }
      pv.rendering?.cancel?.();
      pv.rendering = null;
    }
  }

  canEvictView(pv) {
    if (!pv || pv.updatingGraphics || this.graphicPage === pv.key) return false;
    if (this.tools.selected?.key === pv.key) return false;
    if (pv.inner.querySelector('[contenteditable="true"]')) return false;
    const active = document.activeElement;
    if (active && pv.inner.contains(active)) return false;
    const sel = getSelection();
    if (sel?.rangeCount && !sel.isCollapsed) {
      if (pv.inner.contains(sel.anchorNode) || pv.inner.contains(sel.focusNode)) return false;
    }
    return true;
  }

  evictView(pv) {
    this.renderQueue.delete(pv);
    if (pv.queued) { pv.queued.resolve(); pv.queued = null; }
    pv.rendering?.cancel?.();
    pv.rendering = null;
    pv.rendered = null;
    pv.textLayer = null;
    pv.annotLayer = null;
    pv.referenceHits = null;
    pv.outer.classList.remove('rendered');
    pv.inner.replaceChildren();
  }

  pruneOffscreenViews() {
    const pixels = [...this.renderedViews].reduce((sum, pv) => {
      const canvas = pv.inner.querySelector('canvas.pc');
      return sum + (canvas ? canvas.width * canvas.height : 0);
    }, 0);
    const MAX_RENDERED = Math.max(3, Math.min(12, Math.floor(40e6 * this.renderedViews.size / Math.max(1, pixels))));
    if (this.renderedViews.size <= MAX_RENDERED) return;
    const r = this.scrollEl.getBoundingClientRect();
    const margin = Math.max(1200, r.height * 1.5);
    const candidates = [];
    for (const pv of this.renderedViews) {
      const b = pv.outer.getBoundingClientRect();
      const dist = b.bottom < r.top ? r.top - b.bottom : b.top > r.bottom ? b.top - r.bottom : 0;
      if (dist > margin && this.canEvictView(pv)) candidates.push({ pv, dist });
    }
    candidates.sort((a, b) => b.dist - a.dist);
    let excess = this.renderedViews.size - MAX_RENDERED;
    for (const { pv } of candidates) {
      if (excess-- <= 0) break;
      this.renderedViews.delete(pv);
      this.evictView(pv);
    }
  }

  scheduleRenderPump() {
    if (this.renderPumpScheduled || this.zoomMotion || !this.renderQueue.size) return;
    this.renderPumpScheduled = true;
    const run = () => {
      this.renderPumpScheduled = false;
      this.pumpRenderQueue();
    };
    if (this.activeRenders === 0 && !this.pumpBurst) queueMicrotask(run);
    else requestAnimationFrame(run);
  }

  pumpRenderQueue() {
    if (this.zoomMotion || !this.renderQueue.size) { this.pumpBurst = false; return; }
    const MAX_CONCURRENT = 2;
    if (this.activeRenders >= MAX_CONCURRENT) return;
    const r = this.scrollEl.getBoundingClientRect();
    const midX = (r.left + r.right) / 2;
    const midY = (r.top + r.bottom) / 2;
    const candidates = [];
    for (const pv of [...this.renderQueue]) {
      if (this.views.get(pv.key) !== pv) {
        this.renderQueue.delete(pv);
        if (pv.queued) { pv.queued.resolve(); pv.queued = null; }
        continue;
      }
      const b = pv.outer.getBoundingClientRect();
      if (b.bottom <= r.top - 320 || b.top >= r.bottom + 320) {
        this.renderQueue.delete(pv);
        if (pv.queued) { pv.queued.resolve(); pv.queued = null; }
        continue;
      }
      const dx = (b.left + b.right) / 2 - midX;
      const dy = (b.top + b.bottom) / 2 - midY;
      candidates.push({ pv, dist: dx * dx + dy * dy });
    }
    candidates.sort((a, b) => a.dist - b.dist);
    for (const { pv } of candidates) {
      if (this.activeRenders >= MAX_CONCURRENT) break;
      this.renderQueue.delete(pv);
      const spec = this.pageRenderSpec(pv);
      if (pv.rendering?.key === spec.key || pv.rendered?.key === spec.key) {
        if (pv.queued) { const q = pv.queued; pv.queued = null; (pv.rendering?.promise || Promise.resolve()).then(q.resolve, q.resolve); }
        continue;
      }
      const q = pv.queued;
      pv.queued = null;
      const p = this.startRender(pv, spec);
      if (q) p.then(q.resolve, q.resolve);
    }
    this.pumpBurst = this.renderQueue.size > 0;
  }

  startRender(pv, spec) {
    pv.rendering?.cancel?.();
    const render = pv.rendering = { ...spec };
    this.activeRenders++;
    render.promise = this.drawPage(pv, render);
    return render.promise;
  }

  renderPage(pv, { immediate = false } = {}) {
    if (!pv || this.zoomMotion) return Promise.resolve();
    const spec = this.pageRenderSpec(pv);
    if (pv.rendering?.key === spec.key) return pv.rendering.promise;
    if (pv.rendered?.key === spec.key) return Promise.resolve();
    if (immediate) {
      this.renderQueue.delete(pv);
      const q = pv.queued;
      pv.queued = null;
      const p = this.startRender(pv, spec);
      if (q) p.then(q.resolve, q.resolve);
      return p;
    }
    this.renderQueue.add(pv);
    if (!pv.queued) {
      let resolve;
      const promise = new Promise((r) => { resolve = r; });
      pv.queued = { promise, resolve };
    }
    this.scheduleRenderPump();
    return pv.queued.promise;
  }

  async drawPage(pv, render) {
    const { entry, inner, outer } = pv;
    const { scale: s, width, height, wantLayers } = render;
    const isCurrent = () => this.scale === s && pv.rendering === render && this.views.get(pv.key) === pv;
    this.sizeInner(pv);
    try {
      const canvas = h('canvas', { class: 'pc', width, height });
      const context = canvas.getContext('2d', { willReadFrequently: true });
      const paper = render.artworkTheme && {
        dark: '#1a1a1e', black: '#000000', sepia: '#d7b98a', parchment: '#f6efe0', light: '#ffffff',
      }[render.artworkTheme];
      if (paper) {
        canvas.classList.add('original-artwork');
        if (['dark', 'black'].includes(render.artworkTheme)) {
          // PDF.js may paint one glyph at a time. Convert each distinct ink
          // once instead of allocating a filtered drawing surface per glyph.
          const inks = new Map();
          for (const [method, style] of [['fillText', 'fillStyle'], ['strokeText', 'strokeStyle']]) {
            const paint = context[method].bind(context);
            context[method] = (...args) => {
              const original = context[style];
              if (typeof original !== 'string') return paint(...args);
              if (!inks.has(original)) {
                // Canvas serializes opaque sRGB inks as #rrggbb.
                let ink = original;
                if (/^#[\da-f]{6}$/i.test(original)) {
                  const rgb = [1, 3, 5].map(i => parseInt(original.slice(i, i + 2), 16));
                  const luminance = .213 * rgb[0] + .715 * rgb[1] + .072 * rgb[2];
                  ink = 'rgb(' + rgb.map(channel => Math.round(255 + channel - 2 * luminance)).join(' ') + ')';
                }
                inks.set(original, ink);
              }
              context[style] = inks.get(original);
              try { return paint(...args); } finally { context[style] = original; }
            };
          }
        }
      }
      if (entry.src < 0) {
        context.fillStyle = paper || '#fff';
        context.fillRect(0, 0, width, height);
      } else {
        const page = await this.getPage(entry);
        if (!isCurrent()) return;
        const vp = page.getViewport({ scale: s });
        const transform = [width / vp.width, 0, 0, height / vp.height, 0, 0];
        const task = page.render({ canvasContext: context, viewport: vp, transform, background: paper || undefined, annotationMode: pdfjsLib.AnnotationMode.ENABLE_FORMS });
        render.cancel = () => task.cancel();
        await task.promise;
        render.cancel = null;
        if (!isCurrent()) return;
        pv.page = page;
        if (wantLayers) {
          if (pv.textLayer && pv.rendered?.hasLayers) {
            pv.textLayer.update({ viewport: vp });
          } else {
            const layers = await this.buildPageLayers(entry, page, vp, isCurrent);
            if (!layers || !isCurrent()) return;
            const { text, layer, annots, spans } = layers;
            pv.textLayer = layer;
            inner.querySelector('.textLayer')?.remove();
            inner.append(text);
            if (TTS.playing && TTS.queue[TTS.idx]?.page != null) TTS.refreshHighlight();
            this.references.decorate(pv, spans, this.renderLinksAndForms(pv, page.getViewport({ scale: 1 }), annots), pdfjsLib.normalizeUnicode);
          }
        } else {
          pv.textLayer = null;
          pv.referenceHits = null;
          inner.querySelectorAll('.textLayer, .link-layer, .form-layer, .pdf-reference-layer, .pdf-reference-ink').forEach((el) => el.remove());
        }
      }
      inner.querySelector('canvas.pc')?.remove();
      inner.prepend(canvas);
      outer.classList.add('rendered');
      this.renderedViews.add(pv);
      const prevScale = pv.rendered?.scale;
      pv.rendered = { key: render.key, scale: s, hasLayers: wantLayers };
      const needAnnot = !pv.annotLayer;
      if (needAnnot) { pv.annotLayer = h('div', { class: 'annot-layer' }); inner.append(pv.annotLayer); }
      if (needAnnot || prevScale !== s) this.tools.attachCapture(pv);
      else if (pv.annotLayer.querySelector('.text-cover')) this.tools.render(pv);
      if (this.search.q && wantLayers) this.paintSearch(pv);
      else if (!this.search.q) inner.querySelectorAll('.hl-search').forEach((el) => el.remove());
    } catch (e) {
      if (e?.name !== 'RenderingCancelledException') console.warn('render failed', e);
    } finally {
      if (pv.rendering === render) pv.rendering = null;
      this.activeRenders = Math.max(0, this.activeRenders - 1);
      this.scheduleRenderPump();
    }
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
    return { text: tl, layer, annots, spans: layer.textDivs };
  }

  renderLinksAndForms(pv, vp, annots) {
    const { entry, inner } = pv;
    inner.querySelector('.link-layer')?.remove(); inner.querySelector('.form-layer')?.remove();
    const links = h('div', { class: 'link-layer' }), forms = h('div', { class: 'form-layer', inert: this.minimalReader });
    const native = [];
    for (const a of annots) {
      if (!a.rect) continue;
      const [x1, y1, x2, y2] = vp.convertToViewportRectangle(a.rect);
      const x = Math.min(x1, x2), y = Math.min(y1, y2), w = Math.abs(x2 - x1), hh = Math.abs(y2 - y1);
      const box = {
        left: `calc(var(--scale-factor) * ${x}px)`,
        top: `calc(var(--scale-factor) * ${y}px)`,
        width: `calc(var(--scale-factor) * ${w}px)`,
        height: `calc(var(--scale-factor) * ${hh}px)`,
      };
      if (a.subtype === 'Link' && (a.url || a.dest)) {
        const l = h('a', { href: a.url || '#', target: a.url ? '_blank' : null, rel: a.url ? 'noopener noreferrer' : null,
          title: a.url || 'Go to destination', 'aria-label': a.url || 'Go to destination', style: box });
        const item = { box: { x, y, w, h: hh }, url: a.url, dest: a.dest, element: l };
        native.push(item);
        l.onclick = (e) => {
          e.preventDefault();
          if (!a.url) { this.references.followNative(pv, item, l); return; }
          if (linksOpenInSheet() && /^https?:\/\//i.test(a.url)) { openWebPage(a.url, a.url); return; }
          globalThis.open(a.url, '_blank', 'noopener');
        };
        links.append(l);
      } else if (a.subtype === 'Widget' && entry.src === 0 && a.fieldName) {
        const el = this.formField(a); if (!el) continue;
        Object.assign(el.style, box);
        forms.append(el);
      }
    }
    inner.append(links, forms);
    return native;
  }

  formField(a) {
    const name = a.fieldName, F = this.state.forms;
    const fs = a.defaultAppearanceData?.fontSize || null;
    const setVal = (v) => { F[name] = v; this.syncDirty(); };
    let el;
    if (a.fieldType === 'Tx') {
      const v = F[name] ?? a.fieldValue ?? '';
      el = a.multiLine ? h('textarea', { class: 'ff' }) : h('input', { class: 'ff', type: a.password ? 'password' : 'text' });
      el.value = Array.isArray(v) ? v.join('') : v;
      if (a.maxLen) el.maxLength = a.maxLen;
      el.style.fontSize = `calc(var(--scale-factor) * ${fs || Math.min(Math.abs(a.rect[3] - a.rect[1]) * 0.68, 12)}px)`;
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
      el.style.fontSize = `calc(var(--scale-factor) * ${fs || 11}px)`;
      el.onchange = () => setVal(el.value);
    } else return null;
    if (a.readOnly) el.disabled = true;
    el.title = a.alternativeText || name;
    el.addEventListener('keydown', (e) => e.stopPropagation());
    return el;
  }

  async resolveDest(src, dest) {
    const pdf = this.state.docs[src]?.pdf;
    if (!pdf) return null;
    const d = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
    if (!d || d[0] == null) return null;
    const index = typeof d[0] === 'object' ? await pdf.getPageIndex(d[0]) : d[0];
    const entry = this.state.pages.find(p => p.src === src && p.index === index);
    if (!entry) return null;
    const mode = d[1]?.name;
    const x = ['XYZ', 'FitR', 'FitV', 'FitBV'].includes(mode) ? d[2] : null;
    const y = mode === 'XYZ' ? d[3] : mode === 'FitR' ? d[5] : ['FitH', 'FitBH'].includes(mode) ? d[2] : null;
    if (x == null && y == null) return { key: entry.key, x: 0, y: 0 };
    const viewport = (await this.getPage(entry)).getViewport({ scale: 1 });
    const [left, top] = viewport.convertToPdfPoint(0, 0);
    const [px, py] = viewport.convertToViewportPoint(x ?? left, y ?? top);
    return { key: entry.key, x: px, y: py };
  }

  async goToDest(src, dest, item) {
    try {
      const target = await this.resolveDest(src, dest);
      if (!target) return;
      const index = this.state.pages.findIndex(p => p.key === target.key);
      if (index >= 0) this.goTo(index, true, { yOffset: Math.max(0, target.y * this.scale - 20), item });
    } catch (e) { console.warn(e); }
  }

  onScroll() {
    cancelAnimationFrame(this.sr);
    if (this.zoomMotion || this.dragSelecting) return;
    this.sr = requestAnimationFrame(() => {
      if (this.zoomMotion || this.dragSelecting) return;
      // Intermediate frames of a requested jump are not new reading positions.
      const jump = this.pageJump;
      if (jump) {
        const atTarget = Math.abs(this.scrollEl.scrollTop - jump.top) <= 1;
        if (atTarget || !jump.arrived) {
          jump.arrived = atTarget;
          this.pruneOffscreenViews();
          return;
        }
        this.pageJump = null;
      }
      const mid = this.scrollEl.getBoundingClientRect().top + this.scrollEl.clientHeight * 0.35;
      let best = this.cur || 0, bestD = Infinity;
      this.state.pages.forEach((p, i) => {
        const b = this.views.get(p.key).outer.getBoundingClientRect();
        const d = b.top <= mid && b.bottom >= mid ? 0 : Math.min(Math.abs(b.top - mid), Math.abs(b.bottom - mid));
        if (d < bestD) { bestD = d; best = i; }
      });
      this.references?.updateReadingPage(best);
      if (best !== this.cur) {
        this.cur = best;
        this.syncThumb();
        this.ctx.saveProgress((best + 1) / this.state.pages.length, { page: best });
      } else if (this.currentSection() !== this.activeSection) {
        this.syncProgressDock();
      }
      this.pruneOffscreenViews();
    });
  }
  goTo(i, smooth = true, { yOffset = 0, item = null, fromThumb = false } = {}) {
    this.finishZoom();
    cancelAnimationFrame(this.sr);
    i = clamp(i, 0, this.state.pages.length - 1);
    const pv = this.views.get(this.state.pages[i].key);
    const sc = this.scrollEl;
    const top = clamp(pv.outer.offsetTop - 16 + yOffset, 0, sc.scrollHeight - sc.clientHeight);
    const distance = Math.abs(sc.scrollTop - top);
    const animate = smooth && !this.reducedMotion.matches && distance <= sc.clientHeight * 2;
    this.pageJump = { top, item, arrived: !animate || distance <= 1 };
    sc.scrollTo({ top, left: Math.max(0, pv.outer.offsetLeft - 24), behavior: animate ? 'smooth' : 'instant' });
    this.cur = i;
    this.references?.updateReadingPage(i);
    this.syncThumb(!fromThumb);
    if (item) this.syncOutline(true);
    this.ctx.saveProgress((i + 1) / this.state.pages.length, { page: i });
  }
  /** Keep the current page thumbnail in view while the document scrolls. */
  syncThumb(reveal = true) {
    this.syncProgressDock();
    const body = this.sbBody;
    const key = this.state.pages[this.cur]?.key;
    if (!body || !key || this.sbTab !== 'pages' || this.ui.sidebar.hidden) return;
    const current = this.thumbGrid?.children[this.cur];
    if (!current) return;
    const previous = $('.thumb.cur', body);
    if (previous !== current) {
      previous?.classList.remove('cur');
      previous?.removeAttribute('aria-current');
      current.classList.add('cur');
    }
    current.setAttribute('aria-current', 'page');
    if (reveal) this.revealSidebarRow(current);
  }
  revealSidebarRow(row) {
    const body = this.sbBody;
    if (!row || !body?.clientHeight) return;
    const br = body.getBoundingClientRect(), tr = row.getBoundingClientRect(), pad = 10;
    if (tr.top < br.top + pad) body.scrollTop -= br.top + pad - tr.top;
    else if (tr.bottom > br.bottom - pad) body.scrollTop += tr.bottom - (br.bottom - pad);
  }
  async indexOutline() {
    const pdf = this.state.docs[0]?.pdf;
    if (!pdf || !this.outline?.length || this.destroyed) return;
    const rows = await outlineDestinations(pdf, this.displayOutline());
    if (this.destroyed) return;
    this.outlineRows = rows;
    this.remapOutline();
    this.syncProgressDock();
    if (this.sbTab === 'outline') this.sidebarRefresh('outline');
  }
  remapOutline() {
    this.outlineIndex = outlinePositions(this.outlineRows, this.state.pages);
    this.outlineByItem = new Map(this.outlineIndex.map(row => [row.item, row]));
  }
  currentSection() {
    if (!this.outlineIndex.length) return null;
    const requested = this.outlineByItem.get(this.pageJump?.item);
    if (requested && requested.pageIdx === this.cur) return requested;
    const sc = this.scrollEl;
    const current = this.views.get(this.state.pages[this.cur]?.key);
    const top = current ? ((this.pageJump?.top ?? sc.scrollTop) + sc.clientHeight * .35 - current.outer.offsetTop) / this.scale : 0;
    return sectionAt(this.outlineIndex, this.cur, top);
  }
  syncOutline(force = false) {
    if (this.sbTab !== 'outline' || !this.outlineButtons || this.ui.sidebar.hidden) return;
    const button = this.outlineButtons.get(this.activeSection?.item);
    if (!force && button === this.activeOutlineButton) return;
    this.activeOutlineButton?.classList.remove('on');
    this.activeOutlineButton?.removeAttribute('aria-current');
    this.activeOutlineButton = button;
    const path = new Set();
    for (let node = button?.closest('.toc-node'); node; node = node.parentElement.closest('.toc-node')) {
      if (node.classList.contains('has-children')) path.add(node);
    }
    for (const node of this.outlinePath || []) {
      if (!path.has(node) && !this.manualBranches.has(this.branchItems.get(node))) setTocNodeExpanded(node, false);
    }
    for (const node of path) setTocNodeExpanded(node, true);
    this.outlinePath = path;
    if (!button) return;
    button.classList.add('on');
    button.setAttribute('aria-current', 'location');
    this.revealSidebarRow(button);
  }
  syncZoomUi(scale = this.zoomMotion?.current ?? this.zoomMotion?.target ?? this.scale) {
    this.displayScale = scale || 1;
    this.zoomGroup?.refresh();
    this.fitWBtn?.classList.toggle('on', this.zoomMode === 'width');
    this.fitPBtn?.classList.toggle('on', this.zoomMode === 'page');
    this.popSync?.();
    this.renderPdfInfoPop();
  }
  syncProgressDock() {
    if (!this.navCapsule) return;
    const total = Math.max(1, this.state.pages.length);
    const cur = clamp(this.cur ?? 0, 0, total - 1);
    if (this.pageBtn) this.pageBtn.textContent = `${cur + 1} / ${total}`;
    this.activeSection = this.currentSection();
    this.syncOutline();
    const sec = this.activeSection?.title || '';
    this.ctx.setSubtitle?.(sec);
    if (this.headL) this.headL.textContent = this.pdfTitle || this.ctx.name.replace(/\.pdf$/i, '');
    if (this.headR) setSmoothText(this.headR, sec);
    this.headerHoverCard?.refresh();
  }
  buildHeaderInfoNodes(pageIdx = this.cur ?? 0) {
    const total = Math.max(1, this.state.pages.length);
    const cur = clamp(pageIdx, 0, total - 1);
    const exactPct = (((cur + 1) / total) * 100).toFixed(1).replace(/\.0$/, '');
    const range = findOutlineSectionRange(this.outlineIndex, cur, total);
    const sec = this.activeSection?.title || range?.title || '';
    const modeLabel = this.spread ? 'Two-page spread' : 'Single page';
    const heading = sec || this.pdfTitle || `Page ${cur + 1} of ${total}`;
    return [
      h('div', { class: 'dock-info-title' }, heading),
      h('div', { class: 'dock-info-row' }, h('span', {}, `Page ${cur + 1} of ${total}`), h('b', {}, `${exactPct}% read`)),
      range ? h('div', { class: 'dock-info-row' }, h('span', {}, `Section starts p. ${range.startPage}`), h('b', {}, `Ends p. ${range.endPage}`)) : null,
      h('div', { class: 'dock-info-row' }, h('span', {}, modeLabel)),
    ];
  }
  renderPdfInfoPop() {
    this.headerHoverCard?.refresh();
  }
  openPageJump() {
    if (!this.pageJumpInput || !this.pageBtn) return;
    this.pageBtn.hidden = true;
    this.pageJumpInput.hidden = false;
    this.pageJumpInput.value = String((this.cur ?? 0) + 1);
    this.pageJumpInput.focus();
    this.pageJumpInput.select();
  }
  commitPageJump(apply) {
    if (!this.pageJumpInput || !this.pageBtn || this.pageJumpInput.hidden) return;
    const raw = parseInt(this.pageJumpInput.value, 10);
    this.pageJumpInput.hidden = true;
    this.pageBtn.hidden = false;
    if (apply && Number.isFinite(raw)) {
      this.goTo(clamp(raw - 1, 0, Math.max(0, this.state.pages.length - 1)));
    }
  }
  onSidebarShow() { this.syncThumb(); this.syncOutline(true); }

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
  textRunGeometry(item, pv, viewport = pv.page.getViewport({ scale: 1 }), allowRotation = false) {
    const [xx, xy, yx, yy, x, baselineY] = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const size = Math.hypot(yx, yy);
    if (item.dir === 'ttb' || !size || (!allowRotation && (xx <= 0 || Math.abs(xy) > 0.001))) return null;
    const rotation = Math.abs(xy) > 0.001 || xx < 0 ? Math.atan2(xy, xx) * 180 / Math.PI : 0;
    return { x, baselineY, size, width: item.width * viewport.userUnit, rotation };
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

  isEditMode() {
    return !this.minimalReader && this.tools?.tool === 'edittext';
  }
  pageMenuItems(pv, pt, e) {
    const idx = this.state.pages.findIndex((p) => p.key === pv.key);
    const reading = [
      { icon: 'speak', label: 'Read this page aloud', run: () => this.readAloud(idx) },
      imageCopyMenu('Copy page as image', async () => ({ canvas: await this.pageImageCanvas(pv) })),
    ];
    if (this.minimalReader) return reading;
    const editPages = this.isEditMode() ? [
      { icon: 'page-plus', label: 'Insert blank page after', run: () => this.insertBlank(idx) },
      { icon: 'trash', label: 'Delete page', run: () => this.deletePages([pv.key]) },
    ] : [];
    return [
      { icon: 'note', label: 'Add note here', run: () => { const n = this.tools.add(pv.key, { type: 'note', x: pt[0], y: pt[1], text: '', color: '#ffd400' }); this.tools.openNote(pv, n); } },
      { icon: 'text', label: 'Add text here', run: () => { this.tools.setTool('text').then(() => this.tools.drawStart({ button: 0, preventDefault() {}, clientX: e.clientX, clientY: e.clientY }, pv, null)); } },
      ...reading,
      '-',
      { icon: 'rotate', label: 'Rotate page', run: () => this.rotatePages([pv.key]) },
      ...editPages,
    ];
  }

  async graphicData(pv) {
    if (pv.entry.src < 0) return { graphics: [] };
    pv.graphics ??= (async () => {
      const page = pv.page || (pv.page = await this.getPage(pv.entry));
      const { pdf } = this.state.docs[pv.entry.src];
      const [ops, config] = await Promise.all([
        page.getOperatorList({ annotationMode: pdfjsLib.AnnotationMode.DISABLE }),
        pdf.getOptionalContentConfig(),
      ]);
      return { ops, graphics: collectGraphics(ops, page.getViewport({ scale: 1 }), pdfjsLib, config) };
    })().catch((error) => { pv.graphics = null; throw error; });
    return pv.graphics;
  }

  async findGraphic(pv, pt, imagesOnly = false) {
    const graphics = await this.visibleGraphics(pv);
    this.hitContext ??= document.createElement('canvas').getContext('2d');
    return graphicAt(graphics, pt, this.hitContext, imagesOnly);
  }

  async visibleGraphics(pv) {
    const { graphics } = await this.graphicData(pv);
    const hidden = this.hiddenGraphicIds(pv);
    return hidden.size ? graphics.filter(g => !hidden.has(g.id)) : graphics;
  }

  async svgVectors(pv) {
    const originals = await this.visibleGraphics(pv);
    const edited = this.tools.annots(pv.key).filter(a => a.type === 'graphic-object' && a.asset?.kind === 'vector')
      .map(a => ({ ...a, kind: 'vector', stored: true }));
    return [...originals, ...edited].filter(isSvgVector);
  }

  async pageTables(pv, vectors) {
    const annots = this.tools.annots(pv.key);
    const key = annots.filter(a => a.type === 'graphic-object' || a.type === 'table-layout')
      .map(a => [a.id, a.x, a.y, a.w, a.h, a.asset?.strokeWidth, a.asset?.fillRule].join(':')).join(',');
    if (pv.tables?.key === key) return pv.tables.value;
    const value = findTables(vectors || await this.svgVectors(pv));
    pv.tables = { key, value };
    return value;
  }

  async tableAtPoint(pv, pt) {
    return tableBorderAt(await this.pageTables(pv), pt, Math.max(0.75, 3 / this.scale));
  }

  hiddenTableText(pv) {
    return new Set(this.tools.annots(pv.key).flatMap(a => a.type === 'table-layout' ? a.sourceIndices : []));
  }

  isVectorLabel(pv, label, vectors, tables = []) {
    if (label.kind !== 'text') return false;
    if (label.outline || label.annotation?.outlineIds?.length) return true;
    return tables.some(t => containsGraphic(t, label, 1)) || vectors.some(g => g.w < pv.bw * 0.97 && g.h < pv.bh * 0.97 && g.h <= label.h * 6 && containsGraphic(g, label, 1));
  }

  setGraphicClusterSelection(pv, items, bounds, kind, handles = false) {
    const request = this.clearGraphic();
    if (!items.length) return request;
    const outline = h('div', { class: 'pdf-graphic-selection', 'data-graphic-type': kind, 'aria-hidden': 'true' });
    this.paintGraphicBounds(outline, bounds);
    if (handles && items.length === 1 && ['vector', 'table'].includes(items[0].kind)) {
      const graphic = items[0];
      for (const dir of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
        const handle = h('div', { class: `gh gh-${dir}` });
        handle.onpointerdown = (e) => this.resizeGraphic(e, pv, graphic, dir, outline);
        handle.onclick = (e) => { e.preventDefault(); e.stopPropagation(); };
        outline.append(handle);
      }
    }
    pv.inner.append(outline);
    this.graphicPage = pv.key;
    items.forEach((graphic, index) => {
      this.graphicSelection.set(graphic.id, { graphic, outline: index === 0 ? outline : null });
    });
    return request;
  }

  graphicSelectionAt(pv, [x, y]) {
    if (this.graphicPage !== pv.key || !this.graphicSelection.size) return [];
    const items = [...this.graphicSelection.values()].map(({ graphic }) => graphic);
    return containsGraphic(graphicBounds(items), { x, y, w: 0, h: 0 }, 3 / this.scale) ? items : [];
  }

  hiddenGraphicIds(pv) {
    return new Set([...this.graphicChanges(pv).keys(), ...this.tools.annots(pv.key).flatMap(a => a.outlineIds || a.sourceGraphicIds || [])]);
  }

  clearGraphic() {
    for (const { outline } of this.graphicSelection.values()) outline?.remove();
    this.graphicSelection.clear();
    this.graphicPage = null;
    return ++this.graphicRequest;
  }

  editableSpanAt(pv, point) {
    const hidden = this.hiddenTableText(pv);
    const direct = point.target?.closest('.textLayer span[role=presentation]');
    const directRun = this.textRuns.get(direct);
    if (directRun?.item.str.trim() && !hidden.has(directRun.index)) return direct;
    // Links and tight diagram labels can leave the native span outside the hit target.
    let found, area = Infinity;
    for (const span of pv.inner.querySelectorAll('.textLayer span[role=presentation]')) {
      const run = this.textRuns.get(span);
      if (!run?.item.str.trim() || hidden.has(run.index)) continue;
      const r = span.getBoundingClientRect();
      if (point.clientX < r.left - 2 || point.clientX > r.right + 2 || point.clientY < r.top - 2 || point.clientY > r.bottom + 2) continue;
      if (r.width * r.height < area) { found = span; area = r.width * r.height; }
    }
    return found;
  }

  textGraphic(pv, span) {
    const run = this.textRuns.get(span);
    if (!run?.item.str.trim() || span.classList.contains('covered-table-text')) return null;
    const source = run && this.textRunGeometry(run.item, pv, undefined, true);
    if (!source?.width) return null;
    const r = span.getBoundingClientRect();
    const [x1, y1] = this.toLocal({ clientX: r.left, clientY: r.top }, pv);
    const [x2, y2] = this.toLocal({ clientX: r.right, clientY: r.bottom }, pv);
    return { id: `text:${run.index}`, kind: 'text', x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x1 - x2), h: Math.abs(y1 - y2), span, run, source };
  }

  async editPdfText(pv, span, run, point) {
    const request = this.clearGraphic();
    const label = this.textGraphic(pv, span);
    const [graphic, tables] = label ? await Promise.all([
      this.findGraphic(pv, [label.x + label.w / 2, label.y + label.h / 2]).catch(() => null), this.pageTables(pv).catch(() => []),
    ]) : [null, []];
    if (request !== this.graphicRequest || !span.isConnected || this.tools.tool !== 'edittext') return;
    const inside = !!label && !!graphic && label.x >= graphic.x - 1 && label.y >= graphic.y - 1 &&
      label.x + label.w <= graphic.x + graphic.w + 1 && label.y + label.h <= graphic.y + graphic.h + 1;
    const tableCell = !!label && tables.some(t => containsGraphic(t, label, 1));
    const single = !!label?.source.rotation || tableCell ||
      (!!graphic && graphic.w < pv.bw * 0.97 && graphic.h < pv.bh * 0.97 && inside);
    await this.tools.editExistingSpan(span, pv, run, point, single);
    if (request === this.graphicRequest && !tableCell && graphic?.kind === 'vector' && inside) this.tools.openSelectedTextMenu(pv, point);
  }

  async vectorUnder(pv, box) {
    const covers = (g) => g && box.x >= g.x - 1 && box.y >= g.y - 1 && box.x + box.w <= g.x + g.w + 1 && box.y + box.h <= g.y + g.h + 1;
    const stored = [...this.tools.annots(pv.key)].reverse().find((a) => a.type === 'graphic-object' && a.asset?.kind === 'vector' && covers(a));
    if (stored) return stored;
    const graphic = await this.findGraphic(pv, [box.x + box.w / 2, box.y + box.h / 2]).catch(() => null);
    return graphic?.kind === 'vector' && covers(graphic) ? graphic : null;
  }

  async showVectorTextMenu(pv, box, point) {
    const request = this.graphicRequest;
    if (box.tableId || (await this.pageTables(pv).catch(() => [])).some(t => containsGraphic(t, box, 1))) return;
    const graphic = await this.vectorUnder(pv, box);
    if (!graphic || request !== this.graphicRequest || this.views.get(pv.key) !== pv || this.tools.tool !== 'edittext') return;
    this.tools.openSelectedTextMenu(pv, point);
  }

  async graphicAtPoint(pv, point, span) {
    const replacement = point.target?.closest('.a-text.is-edit');
    const label = replacement && this.tools.find(pv.key, replacement.dataset.id);
    if (label) return this.editedTextGraphic(label);
    if (span) return this.textGraphic(pv, span);
    const id = point.target?.closest('.a-graphic-item')?.dataset.id;
    const edited = id && this.tools.find(pv.key, id);
    const pt = this.toLocal(point, pv);
    const table = await this.tableAtPoint(pv, pt);
    if (table) return table;
    const graphics = await this.visibleGraphics(pv);
    const candidate = outlineLabelAt(graphics, pt);
    if (candidate) {
      const label = await this.readOutlinedGraphic(pv, candidate);
      if (label) return { ...label, outline: true };
    }
    if (edited?.asset) return { ...edited, kind: edited.asset.kind, stored: true };
    this.hitContext ??= document.createElement('canvas').getContext('2d');
    return graphicAt(graphics, pt, this.hitContext);
  }

  readOutlinedGraphic(pv, candidate) {
    pv.outlineText ??= new Map();
    if (!pv.outlineText.has(candidate.id)) pv.outlineText.set(candidate.id, readOutlineLabel(candidate).catch(error => {
      console.warn('Could not read outlined PDF text', error);
      return null;
    }));
    return pv.outlineText.get(candidate.id);
  }

  async editOutlinedLabel(pv, label, point) {
    const request = this.clearGraphic();
    const { ops } = await this.graphicData(pv);
    const x = Math.max(0, label.x - 1), y = Math.max(0, label.y - 1);
    const box = { x, y, w: Math.min(pv.bw, label.x + label.w + 1) - x, h: Math.min(pv.bh, label.y + label.h + 1) - y };
    const hidden = this.hiddenGraphicIds(pv);
    for (const id of label.ids) hidden.add(id);
    let src;
    try { src = await renderGraphicRegion(pv.page, ops, box, pdfjsLib, hidden); }
    catch { /* Fall back to the text editor's solid background cover. */ }
    if (request !== this.graphicRequest || this.views.get(pv.key) !== pv || this.tools.tool !== 'edittext') return;
    this.tools.editOutlinedLabel(pv, label, point, src ? { ...box, src } : null);
  }

  editedTextGraphic(annotation) {
    const { id, x, y, w, h } = annotation;
    return { id: `edited:${id}`, kind: 'text', x, y, w, h, annotation };
  }

  async selectGraphicAt(pv, point, multi, span) {
    if (!multi || this.graphicPage !== pv.key) this.clearGraphic();
    this.graphicPage = pv.key;
    const request = this.graphicRequest;
    const graphic = await this.graphicAtPoint(pv, point, span).catch(() => null);
    if (!graphic || request !== this.graphicRequest || this.views.get(pv.key) !== pv) return;
    if (multi && !isSvgVector(graphic) && graphic.kind !== 'table') {
      if (graphic.kind !== 'text') return;
      const vectors = await this.svgVectors(pv).catch(() => []);
      if (!this.isVectorLabel(pv, graphic, vectors, await this.pageTables(pv, vectors))) return;
      if (request !== this.graphicRequest || this.views.get(pv.key) !== pv) return;
    }
    if (multi && this.tools.tool === 'select') getSelection().removeAllRanges();
    if (graphic.outline && !multi) { await this.editOutlinedLabel(pv, graphic, point); return; }
    if (multi && this.graphicSelection.has(graphic.id)) {
      this.graphicSelection.get(graphic.id).outline.remove();
      this.graphicSelection.delete(graphic.id);
      return;
    }
    this.addGraphicSelection(pv, graphic, !multi);
  }

  paintGraphicBounds(outline, graphic) {
    for (const axis of ['x', 'y', 'w', 'h']) outline.style.setProperty(`--graphic-${axis}`, `${graphic[axis]}px`);
  }

  addGraphicSelection(pv, graphic, handles = this.tools.tool === 'edittext') {
    if (this.graphicSelection.has(graphic.id)) return;
    const outline = h('div', { class: 'pdf-graphic-selection', 'data-graphic-type': graphic.kind, 'aria-hidden': 'true' });
    this.paintGraphicBounds(outline, graphic);
    if (handles && ['vector', 'table'].includes(graphic.kind)) {
      for (const dir of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) {
        const handle = h('div', { class: `gh gh-${dir}` });
        handle.onpointerdown = (e) => this.resizeGraphic(e, pv, graphic, dir, outline);
        handle.onclick = (e) => { e.preventDefault(); e.stopPropagation(); };
        outline.append(handle);
      }
    }
    pv.inner.append(outline);
    this.graphicPage = pv.key;
    this.graphicSelection.set(graphic.id, { graphic, outline });
  }

  async openGraphicMenu(pv, point, pageItems, editing) {
    if (this.views.get(pv.key) !== pv || !VECTOR_TOOLS.has(this.tools.tool)) return;
    let request = ++this.graphicRequest;
    const span = this.editableSpanAt(pv, point);
    const pt = this.toLocal(point, pv);
    const [allGraphics, vectors] = await Promise.all([
      this.visibleGraphics(pv).catch(() => []),
      this.svgVectors(pv).catch(() => []),
    ]);
    const tables = await this.pageTables(pv, vectors);
    if (request !== this.graphicRequest || this.views.get(pv.key) !== pv) return;

    const pad = Math.max(2, 4 / this.scale);
    this.hitContext ??= document.createElement('canvas').getContext('2d');
    const clusterHit = findGraphicClusterAt(vectors, tables, pt, { width: pv.bw, height: pv.bh }, {
      pad,
      clusterGap: 8,
      onText: Boolean(span),
      hitTest: (pool, p) => graphicAt(pool, p, this.hitContext, false),
    });
    const topGraphic = !span ? graphicAt(allGraphics, pt, this.hitContext, false) : null;

    let actions = [];
    const selected = this.graphicSelectionAt(pv, pt);
    if (!editing && selected.length > 1 && selected.every(g => isSvgVector(g) || g.kind === 'table' || this.isVectorLabel(pv, g, vectors, tables))) {
      actions = [imageCopyMenu('Copy selected graphics as image', () => ({ svg: this.selectionSvg(pv, selected, vectors, tables) }))];
    } else if (!editing) {
      if (clusterHit?.kind === 'table') {
        request = this.setGraphicClusterSelection(pv, [clusterHit.table], clusterHit.bounds, 'table', false);
        actions = [
          imageCopyMenu('Copy graphic as image', () => ({ svg: this.selectionSvg(pv, [clusterHit.table], vectors, tables) })),
          { icon: 'copy', label: 'Copy as Markdown table', run: () => this.copyTablesMarkdown(pv, [clusterHit.table]) },
        ];
      } else if (topGraphic?.kind === 'image') {
        request = this.clearGraphic();
        actions = [...this.imageMenuItems(pv, topGraphic)];
      } else if (clusterHit?.kind === 'vector') {
        request = this.setGraphicClusterSelection(pv, clusterHit.items, clusterHit.bounds, 'vector', false);
        actions = [imageCopyMenu('Copy graphic as image', () => ({ svg: this.selectionSvg(pv, clusterHit.items, vectors, tables) }))];
      } else if (!span) {
        const image = graphicAt(allGraphics, pt, this.hitContext, true);
        if (image) {
          request = this.clearGraphic();
          actions = [...this.imageMenuItems(pv, image)];
        }
      }
    } else {
      let items = this.graphicSelectionAt(pv, pt);
      const supplied = span && this.textGraphic(pv, span);
      if (supplied && !this.isVectorLabel(pv, supplied, vectors, tables)) items = [];
      if (clusterHit?.kind === 'table' && items.length < 2) {
        request = this.setGraphicClusterSelection(pv, [clusterHit.table], clusterHit.bounds, 'table', true);
        items = [clusterHit.table];
      } else if (items.length < 2 && items[0]?.kind !== 'table') {
        const graphic = await this.graphicAtPoint(pv, point, span).catch(() => null);
        if (request !== this.graphicRequest || this.views.get(pv.key) !== pv) return;
        if (graphic && !items.some(g => g.id === graphic.id)) {
          request = this.clearGraphic();
          this.addGraphicSelection(pv, graphic, true);
          items = [graphic];
        }
      }
      if (request !== this.graphicRequest) return;
      const svgItems = items.filter(g => g.kind === 'table' || isSvgVector(g) || this.isVectorLabel(pv, g, vectors, tables));
      const wholeCluster = items.length === 1 && isSvgVector(items[0]) && clusterHit?.kind === 'vector' && clusterHit.items.length > 1;
      const copy = wholeCluster
        ? imageCopyMenu('Copy graphic as image', () => ({ svg: this.selectionSvg(pv, clusterHit.items, vectors, tables) }))
        : svgItems.length
          ? imageCopyMenu('Copy graphic as image', () => ({ svg: this.selectionSvg(pv, svgItems, vectors, tables) }))
          : null;
      const selectedTables = items.filter(g => g.kind === 'table');
      actions = items.length ? this.editGraphicMenuItems(pv, items, point, copy) : [];
      if (selectedTables.length) actions.push({ icon: 'copy', label: 'Copy as Markdown table', run: () => this.copyTablesMarkdown(pv, selectedTables) });
    }

    if (actions.length) pageItems = [...actions, '-', ...pageItems];
    showMenu(point.clientX, point.clientY, pageItems);
  }

  editGraphicMenuItems(pv, items, point, copy) {
    const [graphic] = items;
    const vector = items.length === 1 && graphic.kind === 'vector';
    const actions = items.length > 1 ? [{ heading: `${items.length} selected` }] : [];
    if (vector) {
      const props = h('div', { class: 'menu-props' });
      actions.push({ node: props }, '-');
      this.fillVectorProps(pv, graphic, props);
    }
    if (items.length === 1 && graphic.kind === 'text') actions.push({ icon: 'edit', label: 'Edit label…', run: () => {
      this.clearGraphic();
      if (graphic.annotation) this.tools.reopenTextEdit(pv, graphic.annotation.id, point);
      else if (graphic.outline) this.editOutlinedLabel(pv, graphic, point);
      else this.tools.editExistingSpan(graphic.span, pv, graphic.run, point, true);
    } });
    if (items.length === 1 && graphic.kind !== 'text' && graphic.kind !== 'table' && !vector) {
      actions.push(
        { icon: 'edit', label: 'Edit graphic…', run: () => this.editGraphic(pv, graphic) },
        ...(graphic.kind === 'image' ? [{ icon: 'image', label: 'Replace image…', run: () => this.replaceGraphic(pv, graphic) }] : []),
        { icon: 'copy', label: 'Duplicate', run: () => this.duplicateGraphic(pv, graphic) });
    }
    if (items.length === 1 && !copy && graphic.kind !== 'text' && graphic.kind !== 'table') {
      actions.push(imageCopyMenu('Copy graphic as image', async () => ({ canvas: await this.graphicImageCanvas(pv, graphic) })));
    }
    if (items.length === 1 && graphic.kind !== 'text' && graphic.kind !== 'table') actions.push({ icon: 'text', label: 'Replace flattened label…', run: () => {
      this.clearGraphic();
      this.tools.replaceLabelArea(pv);
    } });
    if (copy) actions.push(copy);
    const graphics = items.filter(g => g.kind !== 'text' && g.kind !== 'table');
    if (graphics.length) actions.push({ icon: 'trash', label: graphics.length > 1 ? 'Delete graphics' : 'Delete graphic', run: () => this.updateGraphics(pv, graphics.map(g => [g, null])) });
    return actions;
  }

  imageMenuItems(pv, graphic) {
    const copy = imageCopyMenu('Copy image as', async () => ({ canvas: await this.graphicImageCanvas(pv, graphic) }));
    if (this.minimalReader) return [copy];
    return [
      copy,
      { icon: 'copy', label: 'Cut', run: () => this.cutPageImage(pv, graphic) },
      { icon: 'image', label: 'Replace image…', run: () => this.replacePageImage(pv, graphic) },
      { icon: 'cursor', label: 'Change position', run: () => this.liftPageImage(pv, graphic) },
      { icon: 'copy', label: 'Duplicate', run: () => this.duplicatePageImage(pv, graphic) },
      { icon: 'trash', label: 'Delete', run: () => this.coverPageImage(pv, graphic, true) },
    ];
  }

  graphicChanges(pv) {
    return new Map(this.tools.annots(pv.key).filter(a => a.type === 'graphic-object' && a.sourceId).map(a => [a.sourceId, a]));
  }

  async loadGraphicAsset(pv, graphic) {
    if (graphic.asset) return structuredClone(graphic.asset);
    const a = graphicAsset(graphic);
    if (graphic.kind === 'vector' && (!a.fillRule || a.fill) && (!a.strokeWidth || a.stroke)) return a;
    if (graphic.kind === 'image') {
      a.src = await this.pageImageSrc(pv.page, graphic);
      if (a.src) { a.imageMatrix = graphic.imageMatrix; return a; }
    }
    const { ops } = await this.graphicData(pv);
    a.src = await renderGraphicRegion(pv.page, ops, a, pdfjsLib, new Set([graphic.id]), 'isolated');
    a.clipPaths = [];
    return a;
  }

  async graphicImageCanvas(pv, graphic) {
    const asset = await this.loadGraphicAsset(pv, graphic);
    if (!asset.src) throw new Error('Could not read image');
    return imageCanvas(asset.src);
  }

  resizeGraphic(e, pv, graphic, dir, outline) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const start = this.toLocal(e, pv);
    const o = { x: graphic.x, y: graphic.y, w: graphic.w, h: graphic.h };
    const ratio = o.h / o.w || 1;
    const minimum = (edges, span) => Math.max(8, span * 3.1 / Math.min(...edges.slice(1).map((edge, i) => edge - edges[i])));
    const minW = graphic.kind === 'table' ? minimum(graphic.columns, o.w) : 8;
    const minH = graphic.kind === 'table' ? minimum(graphic.rows, o.h) : 8;
    let box = { ...o };
    const paint = (b) => {
      for (const axis of ['x', 'y', 'w', 'h']) outline.style.setProperty(`--graphic-${axis}`, `${b[axis]}px`);
      const img = graphic.stored && pv.annotLayer?.querySelector(`.a-graphic-item[data-id="${graphic.id}"]`);
      if (!img) return;
      const s = this.scale;
      Object.assign(img.style, { left: b.x * s + 'px', top: b.y * s + 'px', width: b.w * s + 'px', height: b.h * s + 'px' });
    };
    const mv = (ev) => {
      const p = this.toLocal(ev, pv);
      const dx = p[0] - start[0], dy = p[1] - start[1];
      let { x, y, w, h } = o;
      if (dir.includes('e')) w = o.w + dx;
      if (dir.includes('s')) h = o.h + dy;
      if (dir.includes('w')) w = o.w - dx;
      if (dir.includes('n')) h = o.h - dy;
      w = Math.max(minW, w);
      h = Math.max(minH, h);
      if (ev.shiftKey) {
        if (dir === 'n' || dir === 's') { w = Math.max(minW, h / ratio); x = o.x + (o.w - w) / 2; }
        else if (dir === 'e' || dir === 'w') { h = Math.max(minH, w * ratio); y = o.y + (o.h - h) / 2; }
        else h = Math.max(minH, w * ratio);
      }
      if (dir.includes('w')) x = o.x + o.w - w;
      if (dir.includes('n')) y = o.y + o.h - h;
      box = { x, y, w, h };
      paint(box);
    };
    const up = async () => {
      removeEventListener('pointermove', mv);
      removeEventListener('pointerup', up);
      if (Math.abs(box.x - o.x) < 0.5 && Math.abs(box.y - o.y) < 0.5 && Math.abs(box.w - o.w) < 0.5 && Math.abs(box.h - o.h) < 0.5) return;
      try {
        if (graphic.kind === 'table') { await this.resizeTable(pv, graphic, box); return; }
        const asset = await this.loadGraphicAsset(pv, graphic);
        const ok = await this.updateGraphics(pv, [[graphic, { ...box, asset }]]);
        if (!ok || this.views.get(pv.key) !== pv) return;
        const sourceId = graphic.stored ? graphic.sourceId : graphic.id;
        const ann = this.tools.annots(pv.key).findLast((a) => a.type === 'graphic-object' && a.sourceId === sourceId);
        if (ann) this.addGraphicSelection(pv, { ...ann, kind: ann.asset?.kind || 'vector', stored: true });
      } catch { toast('Could not resize the selected graphic', 'err'); }
    };
    addEventListener('pointermove', mv);
    addEventListener('pointerup', up);
  }

  fillVectorProps(pv, graphic, wrap) {
    let current = graphic;
    let chain = Promise.resolve();
    const view = {
      type: 'rect',
      color: graphic.asset?.stroke || graphic.stroke || '#111111',
      fill: (graphic.asset ? graphic.asset.fillRule : graphic.fillRule) ? (graphic.asset?.fill || graphic.fill || '#000000') : '',
      width: graphic.asset?.strokeWidth ?? graphic.strokeWidth ?? 1,
      opacity: graphic.asset?.fillAlpha ?? graphic.asset?.strokeAlpha ?? graphic.fillAlpha ?? graphic.strokeAlpha ?? 1,
    };
    const apply = (patch) => {
      chain = chain.then(async () => {
        const menu = document.getElementById('ctx-menu');
        if (menu) menu.dataset.hold = '1';
        try {
          const asset = await this.loadGraphicAsset(pv, current);
          if (patch.stroke != null) asset.stroke = patch.stroke;
          if (patch.strokeWidth != null) asset.strokeWidth = patch.strokeWidth;
          if ('fill' in patch) {
            if (!patch.fill) asset.fillRule = 0;
            else {
              if (!asset.fillRule) asset.fillRule = 'nonzero';
              asset.fill = patch.fill;
            }
          }
          if (patch.opacity != null) { asset.fillAlpha = patch.opacity; asset.strokeAlpha = patch.opacity; }
          const box = { x: current.x, y: current.y, w: current.w, h: current.h, asset };
          const ok = await this.updateGraphics(pv, [[current, box]]);
          if (!ok || this.views.get(pv.key) !== pv) return;
          const sourceId = current.stored ? current.sourceId : current.id;
          const ann = this.tools.annots(pv.key).findLast((a) => a.type === 'graphic-object' && a.sourceId === sourceId);
          if (ann) {
            current = { ...ann, kind: ann.asset?.kind || 'vector', stored: true };
            this.addGraphicSelection(pv, current);
          }
        } catch { toast('Could not update the selected graphic', 'err'); }
        finally { if (menu) setTimeout(() => { delete menu.dataset.hold; }, 0); }
      });
    };
    const paint = () => {
      wrap.replaceChildren();
      const set = (key, value, o = {}) => {
        view[key] = value;
        if (key === 'color') apply({ stroke: value });
        else if (key === 'fill') apply({ fill: value });
        else if (key === 'width') apply({ strokeWidth: value });
        else if (key === 'opacity') apply({ opacity: value });
        if (!o.live && !o.keep && (key === 'color' || key === 'fill')) paint();
      };
      this.tools.appendPropFields(wrap, view, ['color', 'fill', 'width', 'opacity'], set, true);
    };
    paint();
  }

  async editGraphic(pv, graphic) {
    let asset;
    try { asset = await this.loadGraphicAsset(pv, graphic); }
    catch { toast('Could not read the selected graphic', 'err'); return; }
    const body = h('div', { class: 'graphic-fields' });
    const fields = {};
    const field = (key, label, type, value, min) => {
      const input = h('input', { class: 'inp', type, value, min, step: type === 'number' ? 'any' : null, required: true });
      fields[key] = input;
      body.append(h('label', {}, label, input));
    };
    for (const [key, label] of [['x', 'X'], ['y', 'Y'], ['w', 'Width'], ['h', 'Height']]) field(key, label, 'number', +graphic[key].toFixed(3), key === 'w' || key === 'h' ? 0.1 : null);
    if (!asset.src && asset.fillRule) field('fill', 'Fill', 'color', asset.fill);
    if (!asset.src && asset.strokeWidth) field('stroke', 'Stroke', 'color', asset.stroke);
    const dialog = modal({ title: 'Edit graphic', body, width: 340, actions: [
      { label: 'Cancel', cls: 'ghost' },
      { label: 'Apply', cls: 'primary', run: async () => {
        if (!Object.values(fields).every(input => input.reportValidity())) return false;
        const [x, y, w, h] = ['x', 'y', 'w', 'h'].map(key => fields[key].valueAsNumber);
        if (fields.fill) asset.fill = fields.fill.value;
        if (fields.stroke) asset.stroke = fields.stroke.value;
        return this.updateGraphics(pv, [[graphic, { x, y, w, h, asset }]]);
      } },
    ] });
    dialog.el.querySelector('input').focus();
  }

  async replaceGraphic(pv, graphic) {
    const file = await pickFile('image/*');
    if (!file) return;
    try {
      const { x, y, w, h: height } = graphic;
      const bitmap = await loadImg(await readAsDataURL(file));
      if (!bitmap) throw new Error('Invalid image');
      const canvas = h('canvas', { width: bitmap.naturalWidth, height: bitmap.naturalHeight });
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      await this.updateGraphics(pv, [[graphic, { x, y, w, h: height, asset: { kind: 'image', x, y, w, h: height, src: canvas.toDataURL() } }]]);
    } catch { toast('Could not replace the selected image', 'err'); }
  }

  async duplicateGraphic(pv, graphic) {
    try {
      const asset = await this.loadGraphicAsset(pv, graphic);
      if (this.views.get(pv.key) !== pv) return;
      const { x, y, w, h } = graphic;
      this.tools.add(pv.key, { type: 'graphic-object', x: x + 12, y: y + 12, w, h, asset }, true);
      this.clearGraphic();
    } catch { toast('Could not duplicate the selected graphic', 'err'); }
  }

  async updateGraphics(pv, changes) {
    if (!pv.annotLayer || pv.updatingGraphics) return false;
    pv.updatingGraphics = true;
    const before = this.tools.annots(pv.key);
    const originals = this.graphicChanges(pv);
    try {
      for (const [, replacement] of changes) if (replacement) replacement.foreground = await this.graphicTextOverlay(pv, replacement);
      const updates = changes.map(([g, replacement]) => {
        const sourceId = g.stored ? g.sourceId : g.id;
        return [g.stored ? g.id : null, replacement || sourceId
          ? { id: g.stored ? g.id : uid(), type: 'graphic-object', sourceId, ...replacement }
          : null];
      });
      const replaced = new Set(updates.map(([id]) => id));
      const updated = updates.map(([, a]) => a).filter(Boolean);
      const ids = new Set([...originals.keys(), ...updated.map(a => a.sourceId).filter(Boolean)]);
      let patch;
      if (ids.size !== originals.size) {
        const { ops, graphics } = await this.graphicData(pv);
        const regions = [];
        for (const g of graphics.filter(g => ids.has(g.id))) {
          const x = Math.max(0, Math.floor(g.x - 4)), y = Math.max(0, Math.floor(g.y - 4));
          let b = { x, y, w: Math.min(pv.bw, Math.ceil(g.x + g.w + 4)) - x, h: Math.min(pv.bh, Math.ceil(g.y + g.h + 4)) - y };
          for (let i = regions.length - 1; i >= 0; i--) {
            const r = regions[i];
            if (b.x > r.x + r.w || r.x > b.x + b.w || b.y > r.y + r.h || r.y > b.y + b.h) continue;
            b = graphicBounds([b, r]); regions.splice(i, 1); i = regions.length;
          }
          regions.push(b);
        }
        const tiles = [];
        for (const b of regions) tiles.push({ ...b, src: await renderGraphicRegion(pv.page, ops, b, pdfjsLib, ids) });
        patch = { type: 'graphic-patch', tiles };
      }
      if (this.views.get(pv.key) !== pv || this.tools.annots(pv.key) !== before) return false;
      // Keep changes to annotations made while a region was rendering.
      this.state.annots[pv.key] = before.filter(a => !replaced.has(a.id) && (!patch || a.type !== 'graphic-patch')).map(a => {
        if (!a.edit) return a;
        const [x, y, w, h] = a.cover || a.covers?.[0] || [];
        const replacement = changes.map(([, g]) => g).findLast(g => g?.asset.fillRule && g.asset.fill &&
          x >= g.x - 1 && y >= g.y - 1 && x + w <= g.x + g.w + 1 && y + h <= g.y + g.h + 1);
        return replacement ? { ...a, coverColor: replacement.asset.fill } : a;
      });
      this.state.annots[pv.key].push(...updated, ...(patch ? [patch] : []));
      this.clearGraphic();
      this.commit([pv.key]);
      return true;
    } catch (error) {
      console.warn('PDF graphic edit failed', error);
      toast('Could not update the selected graphics', 'err');
      return false;
    } finally { pv.updatingGraphics = false; }
  }

  async graphicTextOverlay(pv, replacement) {
    const { x, y, w, h: height, asset } = replacement;
    // Preserve native labels in front of a filled path or bitmap replacement.
    if (!asset.fillRule && !asset.src) return;
    const included = [...pv.inner.querySelectorAll('.textLayer span[role=presentation]')].some(span => {
      const text = this.textGraphic(pv, span);
      return text && text.x < x + w && text.x + text.w > x && text.y < y + height && text.y + text.h > y;
    });
    if (!included) return;
    const { ops } = await this.graphicData(pv);
    const box = { x, y, w, h: height };
    const [foreground, silhouette] = await Promise.all([
      renderGraphicRegion(pv.page, ops, box, pdfjsLib, new Set(), 'text').then(loadImg),
      loadImg(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(graphicsSvg([replacement]))}`),
    ]);
    if (!foreground || !silhouette) return;
    const canvas = h('canvas', { width: foreground.naturalWidth, height: foreground.naturalHeight });
    const g = canvas.getContext('2d');
    g.drawImage(foreground, 0, 0);
    g.globalCompositeOperation = 'destination-in';
    g.drawImage(silhouette, 0, 0, canvas.width, canvas.height);
    return { ...box, src: canvas.toDataURL() };
  }

  svgLabel(pv, label, edits) {
    if (label.outline) return label;
    const a = label.annotation || edits.find(a => a.sourceIndex === label.run.index || a.sourceIndices?.includes(label.run.index));
    if (a && label.annotation) return { ...label, annotation: a, anchorX: a.x, baseline: a.y + (a.baselineOffset ?? a.fontSize),
      advance: a.w, size: a.fontSize, rotation: a.rotation, text: a.text, font: a.css?.family || a.font, standardFont: a.font,
      bold: a.bold, italic: a.italic, color: a.color, cover: a.cover, coverPoints: a.coverPoints, coverColor: a.coverColor };
    const { item } = label.run;
    const font = this.fontInfo(item, pv);
    return { ...label, annotation: a, anchorX: a?.x ?? label.source.x, baseline: a ? a.y + (a.baselineOffset ?? a.fontSize) : label.source.baselineY,
      advance: a?.w ?? label.source.width, size: a?.fontSize ?? label.source.size, rotation: label.source.rotation,
      text: a?.text ?? item.str, font: a?.css?.family || font.display.family, standardFont: a?.font || font.std,
      bold: a?.bold ?? font.bold, italic: a?.italic ?? font.italic, direction: item.dir,
      color: a?.color || this.sampleColors(pv, label.x, label.y, label.w, label.h).fg };
  }

  tableTextLabels(pv, table) {
    const edits = this.tools.annots(pv.key).filter(a => a.type === 'text');
    const labels = [];
    const used = new Set();
    for (const span of pv.inner.querySelectorAll('.textLayer span[role=presentation]')) {
      const text = this.textGraphic(pv, span);
      if (!text || !containsGraphic(table, text, 1)) continue;
      const label = this.svgLabel(pv, text, edits);
      if (label.annotation && used.has(label.annotation.id)) continue;
      if (label.annotation) used.add(label.annotation.id);
      labels.push(...(label.annotation ? [label] : this.splitTableLabel(pv, table, label)));
    }
    for (const a of edits) {
      if (used.has(a.id)) continue;
      const label = this.editedTextGraphic(a);
      if ((table.tableId && a.tableId === table.tableId) || containsGraphic(table, label, 1)) labels.push(this.svgLabel(pv, label, edits));
    }
    return labels;
  }

  splitTableLabel(pv, table, label) {
    const cuts = table.lines.filter(l => l.axis === 'v' && l.from <= label.y + label.h / 2 && l.to >= label.y + label.h / 2 &&
      l.at > label.x + 1 && l.at < label.x + label.w - 1).map(l => l.at).sort((a, b) => a - b);
    const node = label.span.firstChild;
    if (!cuts.length || label.rotation || node?.nodeType !== Node.TEXT_NODE) return [label];
    const range = document.createRange();
    const chunks = new Map();
    for (const match of node.textContent.matchAll(/\S+/gu)) {
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      const r = range.getBoundingClientRect();
      const a = this.toLocal({ clientX: r.left, clientY: r.top }, pv), b = this.toLocal({ clientX: r.right, clientY: r.bottom }, pv);
      const x = Math.min(a[0], b[0]), right = Math.max(a[0], b[0]);
      if (cuts.some(cut => x + 0.5 < cut && right - 0.5 > cut)) return [label];
      const col = cuts.filter(cut => x >= cut - 0.5).length;
      const part = chunks.get(col);
      if (part) { part.text += ` ${match[0]}`; part.w = right - part.x; part.advance = part.w; }
      else chunks.set(col, { ...label, id: `${label.id}:${col}`, text: match[0], x, anchorX: x, w: right - x, advance: right - x });
    }
    return chunks.size > 1 ? [...chunks.values()] : [label];
  }

  async copyTablesMarkdown(pv, tables) {
    const data = (async () => {
      const result = [];
      for (const table of tables) {
        const labels = this.tableTextLabels(pv, table);
        const paths = table.members.filter(g => g.path || g.asset?.commands).map(g => {
          if (g.path) return g;
          const a = g.asset, sx = g.w / a.w, sy = g.h / a.h;
          const matrix = new DOMMatrix([sx, 0, 0, sy, g.x - a.x * sx, g.y - a.y * sy]);
          const transform = commands => {
            const path = new Path2D();
            path.addPath(new Path2D(commands.map(([op, ...coords]) => `${op}${coords.join(' ')}`).join(' ')), matrix);
            return path;
          };
          let clips = null;
          for (const c of a.clipPaths || []) clips = { path: transform(c.commands), rule: c.rule, previous: clips };
          return { ...a, ...g, path: transform(a.commands), clips, closed: a.commands.some(([op]) => op === 'Z') };
        });
        for (let row = 1; row < table.rows.length; row++) for (let col = 1; col < table.columns.length; col++) {
          const x = table.columns[col - 1], y = table.rows[row - 1];
          const cell = { x, y, w: table.columns[col] - x, h: table.rows[row] - y };
          if (labels.some(l => containsGraphic(cell, { x: l.x + Math.min(2, l.w / 2), y: l.y + l.h / 2, w: 0, h: 0 }))) continue;
          const ink = paths.filter(g => containsGraphic(cell, g, 0.5));
          const candidates = new Map();
          for (const g of ink) {
            const candidate = outlineLabelAt(ink, [g.x + g.w / 2, g.y + g.h / 2]);
            if (candidate && ![...candidates.values()].some(value => value.ids.some(id => candidate.ids.includes(id)))) candidates.set(candidate.id, candidate);
          }
          for (const candidate of candidates.values()) {
            const label = await this.readOutlinedGraphic(pv, candidate);
            if (label) labels.push(label);
          }
        }
        result.push(tableMarkdown(table, labels));
      }
      return new Blob([result.join('\n\n')], { type: 'text/plain' });
    })();
    try { await navigator.clipboard.write([new ClipboardItem({ 'text/plain': data })]); toast('Copied Markdown table'); }
    catch { toast('Could not copy the Markdown table', 'err'); }
  }

  async resizeTable(pv, table, box) {
    this.tools.finishTextEdit();
    const before = this.tools.annots(pv.key);
    const layout = table.tableId && before.find(a => a.type === 'table-layout' && a.id === table.tableId);
    const id = layout?.id ?? uid();
    const labels = this.tableTextLabels(pv, table);
    const sx = box.w / table.w, sy = box.h / table.h;
    const xAt = x => box.x + (x - table.x) * sx;
    const yAt = y => box.y + (y - table.y) * sy;
    const replaced = new Set([...table.members.filter(g => g.stored).map(g => g.id), ...labels.map(l => l.annotation?.id).filter(Boolean)]);
    const pad = Math.max(1, ...table.members.map(g => (g.asset?.strokeWidth ?? g.strokeWidth ?? 0) / 2 + 0.6));
    const background = layout || {
      id, type: 'table-layout', cover: [table.x - pad, table.y - pad, table.w + pad * 2, table.h + pad * 2],
      fill: this.sampleColors(pv, table.x, table.y, table.w, table.h).bg,
      sourceGraphicIds: [...new Set([...table.members.map(g => g.stored ? g.sourceId : g.id).filter(Boolean),
        ...labels.flatMap(l => l.annotation?.outlineIds || [])])],
      sourceIndices: [...new Set(labels.flatMap(l => l.annotation?.sourceIndices || [l.run?.index ?? l.annotation?.sourceIndex]).filter(Number.isInteger))],
    };
    const objects = table.members.map(g => ({ id: uid(), tableId: id, type: 'graphic-object',
      x: xAt(g.x), y: yAt(g.y), w: g.w * sx, h: g.h * sy, asset: g.asset || graphicAsset(g) }));
    const text = labels.map(l => {
      const a = l.annotation;
      return { id: uid(), type: 'text', edit: true, tableId: id, x: xAt(l.anchorX), y: yAt(l.y), w: l.advance * sx, h: l.h * sy,
        text: l.text, font: l.standardFont || 'Helvetica', css: a?.css, bold: l.bold, italic: l.italic, color: l.color,
        fontSize: l.size * sy, rotation: l.rotation, lh: a?.lh || 1.15, pad: a?.pad ?? 0, nowrap: true, opacity: a?.opacity ?? 1,
        underline: a?.underline, ulStyle: a?.ulStyle, strike: a?.strike, script: a?.script, align: a?.align,
        scaleX: (a?.scaleX ?? this.tableLabelScale(l)) * sx / sy };
    });
    this.state.annots[pv.key] = [...before.filter(a => a.id !== id && a.tableId !== id && !replaced.has(a.id)), background, ...objects, ...text];
    this.clearGraphic();
    this.tools.render(pv);
    for (const [i, a] of text.entries()) this.tools.alignTextBaseline(pv, a, yAt(labels[i].baseline), xAt(labels[i].anchorX));
    this.commit([pv.key], { render: false });
    const resized = (await this.pageTables(pv)).find(t => t.tableId === id);
    if (resized && this.views.get(pv.key) === pv && this.tools.tool === 'edittext') this.addGraphicSelection(pv, resized);
  }

  tableLabelScale(label) {
    const canvas = document.createElement('canvas').getContext('2d');
    canvas.font = `${label.italic ? 'italic ' : ''}${label.bold ? 'bold ' : ''}${label.size * 8}px ${label.font || 'sans-serif'}`;
    const measured = canvas.measureText(label.text).width;
    return measured ? label.advance * 8 / measured : 1;
  }

  copyArea(start) {
    this.clearGraphic();
    copyReaderArea(this, start);
  }

  selectionSvg(pv, items, vectors, tables) {
    const pickedTables = items.filter(g => g.kind === 'table');
    const graphics = [...new Map([...items.filter(isSvgVector), ...pickedTables.flatMap(t => t.members)].map(g => [g.id, g])).values()]
      .sort((a, b) => (a.operator ?? Number.MAX_SAFE_INTEGER) - (b.operator ?? Number.MAX_SAFE_INTEGER) || (a.part ?? 0) - (b.part ?? 0));
    const objects = graphics.map(g => ({ x: g.x, y: g.y, w: g.w, h: g.h, asset: g.asset || graphicAsset(g) }));
    const texts = new Map(items.filter(g => this.isVectorLabel(pv, g, vectors, tables)).map(g => [g.id, g]));
    const clusterBounds = graphics.length ? graphicBounds(graphics) : null;
    const isPageSized = Boolean(clusterBounds && clusterBounds.w >= pv.bw * 0.95 && clusterBounds.h >= pv.bh * 0.95);
    const inside = text => !pickedTables.some(t => containsGraphic(t, text, 1)) && (
      (graphics.some(g => containsGraphic(g, text, 1)) && this.isVectorLabel(pv, text, vectors, tables)) ||
      (graphics.length > 1 && clusterBounds && !isPageSized && containsGraphic(clusterBounds, text, 2))
    );
    for (const span of pv.inner.querySelectorAll('.textLayer span[role=presentation]')) {
      const text = this.textGraphic(pv, span);
      if (text && inside(text)) texts.set(text.id, text);
    }
    const edits = this.tools.annots(pv.key).filter(a => a.edit);
    for (const edit of edits) {
      if (edit.sourceIndex != null || edit.sourceIndices) continue;
      const text = this.editedTextGraphic(edit);
      if (inside(text)) texts.set(text.id, text);
    }
    const seen = new Map();
    for (const label of [...texts.values()].map(t => this.svgLabel(pv, t, edits)).concat(pickedTables.flatMap(t => this.tableTextLabels(pv, t)))) {
      seen.set(label.annotation?.id || label.id, label);
    }
    const labels = [...seen.values()];
    return graphicsSvg(objects, labels, pv.entry.rot || 0);
  }

  async pageImageSrc(page, hit) {
    let obj = hit.inline;
    if (!obj && hit.name != null) obj = await pdfObj(page.objs, hit.name) || await pdfObj(page.commonObjs, hit.name);
    return obj ? rasterPdfImage(obj, hit.crop) : null;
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
  pageImageCanvas(pv) {
    const src = $('canvas.pc', pv.inner);
    if (!src?.width) throw new Error('Page is still loading');
    return pageBitmap(pv, src);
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
  serial() {
    // Rendering can create empty annotation lists for visible pages.
    const annots = Object.fromEntries(Object.entries(this.state.annots).filter(([, list]) => list.length));
    return JSON.stringify({ pages: this.state.pages, annots, forms: this.state.forms });
  }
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
    this.clearGraphic();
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
    this.setSaveAvailable(this.dirty);
  }
  setSaveAvailable(available) {
    this.saveBtn.disabled = !available;
  }
  isDirty() { return !!this.dirty; }
  async discard() {
    clearTimeout(this.dt);
    this.dirty = false;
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
  runPdfAction(action) { return showPdfAction(this, action); }

  async mergeFiles(files, at = this.state.pages.length, selections = []) {
    if (this.passwordProtected) { toast('This PDF is read-only.', 'err'); return false; }
    const docs = [], pages = [];
    loading(true, 'Merging PDFs…');
    try {
      for (const f of files) {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const source = await window.PDFLib.PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
        if (source.isEncrypted) throw new Error(f.name + ' is protected. Choose an unlocked copy.');
        const pdf = await this.loadPdf(bytes.slice(), f.name);
        docs.push({ pdf, bytes, name: f.name });
        const indices = selections[docs.length - 1];
        const sourcePages = await this.pagesFor(this.state.docs.length + docs.length - 1, pdf, indices);
        for (const page of sourcePages) pages.push(page);
      }
    } catch (e) {
      for (const doc of docs) void doc.pdf.destroy();
      toast('Merge failed: ' + e.message, 'err');
      return false;
    } finally { loading(false); }
    this.state.docs.push(...docs);
    this.state.pages.splice(at, 0, ...pages);
    this.layout(at);
    this.commit();
    toast(`Inserted ${pages.length} page${pages.length === 1 ? '' : 's'}. Save to download the merged PDF.`);
    return true;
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
    if (this.passwordProtected) throw new Error('Password-protected PDFs are read-only.');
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
    if (this.printing) return;
    this.printing = true;
    this.printJob?.abort();
    this.printJob = new AbortController();
    const { signal } = this.printJob;
    let temporaryPdf;
    loading(true, 'Preparing print preview…');
    try {
      this.tools.finishTextEdit();
      // Saving resets dirty, but the original PDF bytes still predate those edits.
      const original = this.serial() === this.originalState;
      const bytes = original ? this.state.docs[0].bytes : await this.build();
      signal.throwIfAborted();
      if (navigator.pdfViewerEnabled && !this.passwordProtected) {
        try {
          await printPdfFrame(bytes, signal);
          return;
        } catch (error) {
          signal.throwIfAborted();
          console.warn('Using PDF print fallback', error);
        }
      }
      if (!original) temporaryPdf = await pdfjsLib.getDocument({ data: bytes, isEvalSupported: false }).promise;
      await printPdfImages(temporaryPdf || this.state.docs[0].pdf, pdfjsLib.AnnotationMode.ENABLE_STORAGE, signal);
    } catch (error) {
      if (!signal.aborted) toast('Print failed: ' + error.message, 'err');
    } finally {
      this.printing = false;
      if (!signal.aborted) loading(false);
      await temporaryPdf?.destroy();
    }
  }

  closeAppearancePop({ restoreFocus = false } = {}) {
    this.appearancePopEl?.remove();
    this.appearancePopEl = null;
    this.popSync = null;
    if (this.popClose) { removeEventListener('pointerdown', this.popClose); this.popClose = null; }
    if (this.popKey) { removeEventListener('keydown', this.popKey, true); this.popKey = null; }
    if (this.popResize) { removeEventListener('resize', this.popResize); this.popResize = null; }
    this.appearanceBtn?.classList.remove('on');
    this.appearanceBtn?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) this.appearanceBtn?.focus?.({ preventScroll: true });
  }
  appearancePop() {
    if (this.appearancePopEl?.isConnected) {
      this.closeAppearancePop();
      return;
    }
    hideMenu();
    this.closeAppearancePop();
    this.appearanceBtn?.classList.add('on');
    this.appearanceBtn?.setAttribute('aria-expanded', 'true');

    const pop = h('section', { class: 'tool-pop pdf-appearance-pop', role: 'dialog', 'aria-label': 'Appearance' });
    this.appearancePopEl = pop;

    const pageColorsRow = h('div', { class: 'menu-seg page-colors', role: 'radiogroup', 'aria-label': 'Page colors' });
    const themeBtns = [];
    for (const opt of PAGE_THEMES) {
      const card = h('button', {
        type: 'button',
        role: 'radio',
        'aria-checked': 'false',
        title: opt.id === 'adaptive' ? 'Follow system appearance with white pages' : opt.label,
        onclick: async () => {
          const p = window.InkChrome?.setPageTheme?.(opt.id);
          syncUi();
          await p;
          if (pop.isConnected) syncUi();
        },
      });
      card.append(h('i', { class: 'sw', style: `background:${opt.swatch}` }), opt.label);
      themeBtns.push([opt.id, card]);
      pageColorsRow.append(card);
    }
    const syncCheck = h('input', { type: 'checkbox' });
    syncCheck.onchange = async () => {
      const p = window.InkChrome?.setSyncThemeWithPage?.(syncCheck.checked);
      syncUi();
      await p;
      if (pop.isConnected) syncUi();
    };
    const syncWrap = h('label', { class: 'menu-seg-check' }, syncCheck, h('span', {}, 'Match reader theme'));
    const artworkCheck = h('input', { type: 'checkbox' });
    artworkCheck.checked = this.keepArtworkColors;
    artworkCheck.onchange = async () => {
      this.keepArtworkColors = artworkCheck.checked;
      this.rerenderVisible();
      await setSettings({ keepPdfArtworkColors: this.keepArtworkColors });
    };
    const artworkWrap = h('label', { class: 'menu-seg-check' }, artworkCheck, h('span', {}, 'Keep image and graphic colors'));
    const pageColorsSection = h('div', { class: 'menu-seg-wrap bk-page-colors-wrap' },
      h('div', { class: 'bk-page-colors-h' }, 'Page colors'),
      pageColorsRow,
      syncWrap, artworkWrap);

    const zoomValBtn = h('button', { type: 'button', class: 'zoom-val', title: 'Zoom presets', onclick: (e) => this.zoomMenu(e) }, '100%');
    const fitWBtn = ib('fit-w', 'Fit width', () => { this.setZoomMode('width'); syncUi(); });
    const fitPBtn = ib('fit-p', 'Fit page', () => { this.setZoomMode('page'); syncUi(); });
    const singleBtn = h('button', { type: 'button', onclick: () => { if (this.spread) this.setSpread(false); syncUi(); } }, 'Single');
    const spreadBtn = h('button', { type: 'button', onclick: () => { if (!this.spread) this.setSpread(true); syncUi(); } }, 'Two-page');
    const layoutSeg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Layout' }, singleBtn, spreadBtn);
    const minSwitch = h('button', {
      type: 'button',
      class: 'switch',
      role: 'switch',
      'aria-checked': String(!!this.minimalReader),
      'aria-label': 'Minimal reader',
      onclick: () => { this.toggleMinimalReader(); syncUi(); },
    });
    const minRow = h('div', { class: 'pf-row', onclick: (e) => { if (e.target !== minSwitch) { this.toggleMinimalReader(); syncUi(); } } },
      h('span', { class: 'tool-name' }, 'Minimal reader'),
      minSwitch);

    const syncUi = () => {
      const pageNow = window.InkChrome?.pageTheme?.() || 'adaptive';
      for (const [id, card] of themeBtns) {
        const on = id === pageNow;
        card.classList.toggle('on', on);
        card.setAttribute('aria-checked', String(on));
      }
      syncCheck.checked = !!window.InkChrome?.syncThemeWithPage?.();
      const s = this.displayScale || this.scale || 1;
      zoomValBtn.textContent = Math.round(s * 100) + '%';
      fitWBtn.classList.toggle('on', this.zoomMode === 'width');
      fitPBtn.classList.toggle('on', this.zoomMode === 'page');
      singleBtn.classList.toggle('on', !this.spread);
      spreadBtn.classList.toggle('on', !!this.spread);
      minSwitch.classList.toggle('on', !!this.minimalReader);
      minSwitch.setAttribute('aria-checked', String(!!this.minimalReader));
    };
    this.popSync = syncUi;
    syncUi();

    const scrollArea = h('div', { class: 'tool-pop-scroll' },
      pageColorsSection,
      h('hr'),
      h('div', { class: 'tp-row' }, h('span', { class: 'tool-name' }, 'Zoom'),
        h('div', { class: 'tp-zoom-ctrl' },
          h('div', { class: 'group' },
            ib('zoom-out', 'Zoom out (Ctrl+-)', () => { this.zoomBy(1 / 1.15); syncUi(); }),
            zoomValBtn,
            ib('zoom-in', 'Zoom in (Ctrl+=)', () => { this.zoomBy(1.15); syncUi(); })),
          h('div', { class: 'group tp-fit-group' }, fitWBtn, fitPBtn))),
      h('hr'),
      h('div', { class: 'tp-row' }, h('span', { class: 'tool-name' }, 'Layout'), layoutSeg),
      this.passwordProtected ? h('p', { class: 'hint' }, 'Password-protected PDF · Read only') : minRow);

    pop.append(scrollArea);
    pop.onpointerdown = (e) => e.stopPropagation();

    document.body.append(pop);
    placeAnchoredPop(pop, this.appearanceBtn);

    const close = (e) => {
      if (pop.contains(e.target) || this.appearanceBtn?.contains(e.target) || e.target?.closest?.('.pdf-zoom-menu, .menu')) return;
      this.closeAppearancePop();
    };
    const onKey = (e) => {
      if (e.key !== 'Escape' || !pop.isConnected) return;
      e.preventDefault();
      e.stopPropagation();
      this.closeAppearancePop({ restoreFocus: true });
    };
    const onResize = () => placeAnchoredPop(pop, this.appearanceBtn);
    this.popClose = close;
    this.popKey = onKey;
    this.popResize = onResize;
    addEventListener('keydown', onKey, true);
    addEventListener('resize', onResize);
    setTimeout(() => { if (this.popClose === close && pop.isConnected) addEventListener('pointerdown', close); }, 0);
  }
  setSpread(on) {
    this.spread = Boolean(on);
    this.pagesEl.classList.toggle('spread', this.spread);
    this.setZoomMode(this.zoomMode);
    if (!this.zoomMotion) this.rerenderVisible();
    this.renderPdfInfoPop();
    this.popSync?.();
  }

  async moreMenu(e) {
    const r = e.currentTarget.getBoundingClientRect();
    rememberLinksInSheet(!!(await getSettings()).openLinksInSheet);
    const fs = window.InkChrome.isFull?.() ?? !!document.fullscreenElement;
    const showFullInMenu = $('#btn-full')?.hidden !== false;
    showMenu(r.left, r.bottom + 6, [
      { heading: 'View' },
      ...(this.minimalReader ? [{ icon: 'area-copy', label: 'Copy rectangular area', run: () => this.copyArea() }, ...this.readerActions] : []),
      ...(showFullInMenu ? [{ icon: fs ? 'full-exit' : 'full', label: fs ? 'Exit full screen' : 'Full screen', run: () => window.InkChrome.toggleFull() }] : []),
      ...readingBreakItems(),
      hyperlinkMenuItem(),
      ...(window.InkChrome.autoHideMenuItems?.('pdf') || []),
      ...(!this.passwordProtected ? [
        { heading: 'PDF tools' },
        { icon: 'merge', label: 'Merge PDFs…', run: () => this.runPdfAction('merge') },
        { icon: 'split', label: 'Split PDF…', run: () => this.runPdfAction('split') },
        { icon: 'edit', label: 'Edit PDF metadata…', run: () => this.runPdfAction('metadata') },
      ] : []),
      ...(!this.minimalReader ? [
        ...(this.isEditMode() ? [{ icon: 'page-plus', label: 'Insert blank page', run: () => this.insertBlank(this.cur) }] : []),
        { icon: 'rotate', label: 'Rotate all pages', run: () => this.rotatePages(this.state.pages.map((p) => p.key)) },
        { icon: 'extract', label: 'Extract current page…', run: () => this.save({ onlyKeys: [this.state.pages[this.cur].key], suffix: '-page' + (this.cur + 1) }) },
      ] : []),
      { heading: 'Document' },
      ...(this.minimalReader && this.dirty ? [
        { icon: 'undo', label: 'Undo', run: () => this.undo() },
        { icon: 'save', label: 'Save', run: () => this.save() },
      ] : []),
      ...(!this.minimalReader ? [{ icon: 'form', label: 'Save with flattened forms', run: () => this.save({ flattenForms: true, suffix: '-flattened' }) }] : []),
      { icon: 'info', label: 'Document properties', run: () => this.properties() },
      '-',
      { icon: 'settings', label: 'Settings', run: () => openSettingsPanel() },
      ...(!this.minimalReader ? ['-',
        { icon: 'trash', label: 'Discard all edits', danger: true, run: async () => { if (!confirm('Discard all unsaved edits and reload the original?')) return; await chrome.storage.local.remove('pdfdraft:' + this.ctx.id); location.reload(); } },
      ] : []),
    ]);
  }
  setMinimalReader(on) {
    this.minimalReader = on;
    for (const form of $$('.form-layer', this.scrollEl)) form.inert = on;
    this.syncProgressDock();
    $('#topbar').classList.toggle('pdf-minimal', on);
    const title = $('#doc-title');
    if (on) {
      this.ui.center.append(title);
      this.tools.setTool('select');
      this.clearGraphic();
    } else {
      $('.tb-left').append(title);
    }
    this.popSync?.();
    if (!this.destroyed) this.sidebarRefresh();
  }
  toggleMinimalReader() {
    const on = !this.minimalReader;
    if (this.reducedMotion.matches || !document.startViewTransition) {
      this.setMinimalReader(on);
      return;
    }
    if (this.toolbarTransition) return;
    document.documentElement.classList.add('pdf-toolbar-transition');
    this.toolbarTransition = document.startViewTransition(() => {
      if (!this.destroyed && this.scrollEl.isConnected) this.setMinimalReader(on);
    });
    const done = () => {
      document.documentElement.classList.remove('pdf-toolbar-transition');
      this.toolbarTransition = null;
    };
    this.toolbarTransition.finished.then(done, done);
  }
  properties() {
    return showDocumentProperties(this.ctx.meta, () => readPdfProperties(this.state.docs[0].pdf), () => this.cover);
  }
  zoomMenu(e) {
    const r = e.currentTarget.getBoundingClientRect();
    const openDown = r.top < window.innerHeight * 0.5;
    const menu = showMenu(r.left, openDown ? r.bottom + 6 : r.top - 290, this.zoomMenuItems());
    menu?.classList.add('pdf-zoom-menu');
  }
  zoomMenuItems() {
    const cur = this.displayScale || this.scale || 1;
    return [
      { icon: 'fit-w', label: 'Fit width', on: this.zoomMode === 'width', run: () => this.setZoomMode('width') },
      { icon: 'fit-p', label: 'Fit page', on: this.zoomMode === 'page', run: () => this.setZoomMode('page') },
      { icon: 'zoom-in', label: 'Automatic', kbd: 'Ctrl+0', on: this.zoomMode === 'auto', run: () => this.setZoomMode('auto') },
      '-', ...[0.5, 0.75, 1, 1.25, 1.5, 2, 3].map((z) => ({
        icon: 'search',
        label: z * 100 + '%',
        on: this.zoomMode === 'custom' && Math.abs(cur - z) < 0.01,
        run: () => this.zoom(z),
      })),
    ];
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
    const request = this.readRequest = {};
    const items = [];
    for (let i = from; i < Math.min(this.state.pages.length, from + 40); i++) {
      const t = await this.pageText(this.state.pages[i]);
      if (this.readRequest !== request || !this.scrollEl.isConnected) return;
      items.push(...pageBeats(t.spoken || '', i));
    }
    if (!items.length) return toast('No readable text on this page (it may be a scanned image)', 'err');
    TTS.play(items, { startPaused: true,
      source: it => this.views.get(this.state.pages[it.page]?.key)?.inner.querySelector('.textLayer'),
      onItem: (it) => { if (it.page !== this.cur) this.goTo(it.page); } });
  }

  /* ================= search ================= */
  openSearch() {
    this.ctx.toggleSidebar(true); this.sbTab = 'search'; this.sidebarRefresh();
    setTimeout(() => $('#pdf-search')?.focus(), 30);
  }
  toggleSearch() {
    const sb = $('#sidebar');
    const isOpen = Boolean(sb && !sb.hidden && !sb.classList.contains('collapsed'));
    if (isOpen && this.sbTab === 'search') {
      this.ctx.toggleSidebar(false);
      return;
    }
    this.openSearch();
  }
  async runSearch(q) {
    q = q.trim();
    const search = this.search = { q, results: [], cur: -1, pending: !!q };
    $$('.hl-search', this.pagesEl).forEach((e) => e.remove());
    if (!q) return this.sidebarRefresh('search');
    const needle = q.toLowerCase();
    const resEl = $('#pdf-search-res'); if (resEl) resEl.innerHTML = '<div class="sb-empty">Searching…</div>';
    for (let i = 0; i < this.state.pages.length; i++) {
      const entry = this.state.pages[i];
      const { joined = '' } = (await this.pageText(entry)) || {};
      if (this.search !== search || !this.scrollEl.isConnected) return;
      const low = joined.toLowerCase(); let pos = 0, n = 0;
      while ((pos = low.indexOf(needle, pos)) >= 0) {
        search.results.push({ page: i, key: entry.key, nth: n++, snippet: joined.slice(Math.max(0, pos - 40), pos + needle.length + 60), at: Math.min(40, pos) });
        pos += needle.length;
      }
    }
    search.pending = false;
    const restoreFocus = document.activeElement?.id === 'pdf-search';
    this.sidebarRefresh('search');
    if (restoreFocus) $('#pdf-search')?.focus();
    if (this.scale < 0.3) this.rerenderVisible();
    for (const pv of this.views.values()) if (pv.rendered?.hasLayers) this.paintSearch(pv);
    if (this.search.results.length) this.gotoResult(0);
  }
  gotoResult(i) {
    const search = this.search, R = search.results;
    if (!R.length || search.pending || i < 0 || i >= R.length) return;
    this.search.cur = i;
    const r = R[i];
    this.goTo(r.page, false);
    const pv = this.views.get(r.key);
    const go = () => {
      if (this.search !== search) return;
      this.paintSearch(pv);
      $('.hl-search.cur', pv.inner)?.scrollIntoView({ block: 'center' });
    };
    pv.rendered?.scale === this.scale && pv.rendered?.hasLayers ? go() : this.renderPage(pv, { immediate: true }).then(go);
    $$('.search-res', this.sbBody).forEach((e, j) => e.classList.toggle('on', j === i));
    revealFindResult(this.sbBody, i);
    paintFindSteps(this.sbBody, i, R.length);
    const c = $('#pdf-search-count'); if (c) c.textContent = `${i + 1} / ${R.length}`;
  }
  paintSearch(pv) {
    $$('.hl-search', pv.inner).forEach((e) => e.remove());
    const q = this.search.q.toLowerCase(); if (!q || this.search.pending) return;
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
    const sb = this.ui.sidebarContent; sb.innerHTML = '';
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
    for (const button of $$('.sb-tab', this.sbTabs)) {
      const active = button.dataset.t === this.sbTab;
      button.classList.toggle('on', active);
      button.setAttribute('aria-pressed', String(active));
    }
    this.thumbGrid = null;
    this.outlineButtons = null;
    this.outlinePath = null;
    this.activeOutlineButton = null;
    this.branchItems = null;
    this.sbBody.innerHTML = ''; this.sbFoot.innerHTML = ''; this.sbFoot.hidden = true;
    this.thumbIO?.disconnect();
    ({ pages: () => this.sbPages(), outline: () => this.sbOutline(), annots: () => this.sbAnnots(), search: () => this.sbSearch() })[this.sbTab]();
  }
  sbPages() {
    const grid = this.thumbGrid = h('div', { class: 'thumbs' }); this.sbBody.append(grid);
    this.thumbIO = new IntersectionObserver((ents) => { for (const e of ents) if (e.isIntersecting) { this.thumbIO.unobserve(e.target); this.renderThumb(e.target); } }, { root: this.sbBody, rootMargin: '300px' });
    let dragFrom = null;
    this.state.pages.forEach((p, i) => {
      const swap = p.rot % 180 !== 0, tw = 176, th = (swap ? p.w / p.h : p.h / p.w) * tw;
      const t = h('div', { class: 'thumb' + (i === this.cur ? ' cur' : '') + (!this.minimalReader && this.selectedThumbs.has(p.key) ? ' sel' : ''), 'data-key': p.key, draggable: String(!this.minimalReader) },
        h('div', { class: 'tbox', style: `width:${tw}px;height:${th}px` }), `${i + 1}`,
        this.minimalReader ? null : h('div', { class: 'tact' },
          ib('rotate', 'Rotate', (e) => { e.stopPropagation(); this.rotatePages([p.key]); }),
          ib('trash', 'Delete page', (e) => { e.stopPropagation(); this.deletePages([p.key]); }, { disabled: this.state.pages.length <= 1 })));
      t.onclick = (e) => {
        if (this.minimalReader) { this.goTo(i, true, { fromThumb: true }); return; }
        if (e.ctrlKey || e.metaKey) { this.selectedThumbs.has(p.key) ? this.selectedThumbs.delete(p.key) : this.selectedThumbs.add(p.key); t.classList.toggle('sel'); this.thumbFoot(); return; }
        if (e.shiftKey && this.selectedThumbs.size) { const keys = this.state.pages.map((x) => x.key); const last = keys.indexOf([...this.selectedThumbs].pop()); const [a, b] = [Math.min(last, i), Math.max(last, i)]; keys.slice(a, b + 1).forEach((k) => this.selectedThumbs.add(k)); this.sidebarRefresh(); return; }
        this.goTo(i, true, { fromThumb: true });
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
    this.syncThumb();
  }
  thumbFoot() {
    const f = this.sbFoot;
    f.replaceChildren();
    f.hidden = false;
    const sel = this.minimalReader ? [] : [...this.selectedThumbs];
    const action = (name, label, title, onclick, disabled = false) =>
      h('button', { type: 'button', class: 'btn', title, 'aria-label': title, onclick, disabled, html: icon(name) + label });
    const remove = action('trash', 'Delete', sel.length ? 'Delete selected pages' : 'Delete current page',
      () => this.deletePages(sel.length ? sel : [this.state.pages[this.cur].key]),
      Math.max(1, sel.length) >= this.state.pages.length);
    if (sel.length) {
      f.append(
        h('div', { class: 'page-actions' },
          action('extract', 'Extract', 'Extract selected pages', () => this.save({ onlyKeys: this.state.pages.filter(p => sel.includes(p.key)).map(p => p.key), suffix: '-extract' })),
          action('rotate', 'Rotate', 'Rotate selected pages', () => this.rotatePages(sel)),
          remove),
        h('div', { class: 'page-selection hint' }, `${sel.length} selected`,
          h('button', { class: 'btn ghost', onclick: () => { this.selectedThumbs.clear(); this.thumbGrid.querySelectorAll('.sel').forEach(t => t.classList.remove('sel')); this.thumbFoot(); } }, 'Clear')));
    } else {
      const actions = h('div', { class: 'page-actions' },
        action('page-plus', 'Blank', 'Insert blank page after current page', () => this.insertBlank(this.cur)));
      if (!this.minimalReader) {
        actions.append(action('merge', 'Insert PDF', 'Insert pages from PDF', async () => {
          const files = await pickFile('application/pdf', true);
          if (files?.length) this.mergeFiles(files, this.cur + 1);
        }));
      }
      actions.append(remove);
      f.append(actions);
      if (!this.minimalReader) f.append(h('span', { class: 'hint', style: 'width:100%;font-size:11.5px' }, 'Drag to reorder · Ctrl/Shift-click to select'));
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
  displayOutline() {
    const outline = this.outline;
    // A single wrapper bookmark can repeat the document title, including a PDF-authored abbreviation.
    const normalize = (title) => title.toLowerCase().replace(/\s+/g, ' ').trim();
    const title = normalize(this.ui.title.textContent || this.ctx.name);
    const root = outline[0];
    const rootTitle = normalize(pdfTitleText(root.title));
    const prefix = rootTitle.replace(/\s*(?:\.{3,}|…+)$/u, '');
    const documentBookmark = outline.length === 1 && root.items?.length && !root.url &&
      (rootTitle === title || (prefix && prefix !== rootTitle && title.startsWith(prefix))) ? root : null;

    return documentBookmark?.items || outline;
  }
  sbOutline() {
    if (!this.outline?.length) return;
    const jumpItem = (it) => {
      if (!it.url) { this.goToDest(0, it.dest, it); return; }
      if (linksOpenInSheet() && /^https?:\/\//i.test(it.url)) { openWebPage(it.url, it.url); return; }
      globalThis.open(it.url, '_blank', 'noopener');
    };
    this.outlineButtons = new Map();
    this.branchItems = new WeakMap();
    const nav = renderTocTree(this.displayOutline(), {
      ariaLabel: 'Document outline',
      getChildren: it => it.items,
      getKey: it => it,
      expandedKeys: this.manualBranches,
      getTitle: it => this.outlineByItem.get(it)?.title || pdfTitleText(it.title) || it.url || (it.items?.length ? 'Section' : 'Bookmark'),
      getExtra: it => {
        const row = this.outlineByItem.get(it);
        return row && pdfTitleText(it.title) ? h('span', { class: 'pg' }, String(row.pageIdx + 1)) : null;
      },
      onItem: (it, button, node) => {
        this.outlineButtons.set(it, button);
        this.branchItems.set(node, it);
      },
      isBold: it => Boolean(it.bold),
      onSelect: jumpItem,
    });
    this.sbBody.append(nav);
    this.syncOutline(true);
  }
  sbAnnots() {
    let count = 0;
    this.state.pages.forEach((p, i) => {
      const list = (this.state.annots[p.key] || []).filter(a => !a.edit && !a.tableId && !['table-layout', 'graphic-patch'].includes(a.type)); if (!list.length) return;
      this.sbBody.append(h('div', { class: 'hint', style: 'margin:8px 2px 5px;font-weight:600' }, `Page ${i + 1}`));
      for (const a of list) {
        count++;
        const label = { highlight: 'Highlight', underline: 'Underline', strike: 'Strikethrough', ink: 'Drawing', rect: 'Rectangle', ellipse: 'Ellipse', line: 'Line', arrow: 'Arrow', text: 'Text', image: 'Image', note: 'Comment', whiteout: 'Whiteout', 'graphic-object': 'Graphic' }[a.type];
        const item = h('div', { class: 'list-item', style: `--c:${a.color || '#999'}` },
          h('div', { class: 'meta' }, h('span', {}, label), h('span', { class: 'meta-r' }, h('span', {}, a.created ? new Date(a.created).toLocaleDateString() : ''),
            this.minimalReader ? null : h('button', { class: 'ib del', title: 'Delete', html: icon('trash'), onclick: (e) => { e.stopPropagation(); this.tools.remove(p.key, a.id); } }))),
          a.text ? h('div', { class: a.type === 'note' ? 'note' : 'quote' }, a.text) : null);
        if (this.tools.selected?.id === a.id) item.style.borderColor = 'var(--acc)';
        item.onclick = () => {
          this.goTo(i, false);
          const pv = this.views.get(p.key); const b = bbox(a);
          this.scrollEl.scrollTop = pv.outer.offsetTop + b.y * this.scale - 120;
          if (this.minimalReader) return;
          const sel = () => { this.tools.select(p.key, a.id); if (a.type === 'note') this.tools.openNote(pv, a); };
          pv.annotLayer ? sel() : this.renderPage(pv, { immediate: true }).then(sel);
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
    const bar = findBar({
      id: 'pdf-search',
      value: this.search.q,
      onClear: () => this.runSearch(''),
      onSubmit: (query, shift) => {
        query = query.trim();
        if (!query) this.runSearch('');
        else if (query !== this.search.q) this.runSearch(query);
        else if (!this.search.pending) this.gotoResult(this.search.cur + (shift ? -1 : 1));
      },
      onPrev: () => this.gotoResult(this.search.cur - 1),
      onNext: () => this.gotoResult(this.search.cur + 1),
    });
    const count = h('span', { class: 'hint find-count', id: 'pdf-search-count' }, this.search.results.length && this.search.cur >= 0 ? `${this.search.cur + 1} / ${this.search.results.length}` : '');
    this.sbBody.append(h('div', { class: 'find-pin' }, bar, count));
    paintFindSteps(this.sbBody, this.search.cur, this.search.results.length);
    const res = h('div', { id: 'pdf-search-res', class: 'find-list' }); this.sbBody.append(res);
    if (this.search.pending) { res.append(h('div', { class: 'sb-empty' }, 'Searching…')); return; }
    if (this.search.q && !this.search.results.length) res.innerHTML = '<div class="sb-empty">No matches.</div>';
    this.search.results.slice(0, 500).forEach((r, i) => {
      const q = this.search.q.length;
      res.append(h('div', { class: 'search-res' + (i === this.search.cur ? ' on' : ''), onclick: () => this.gotoResult(i), html: `<div class="meta">Page ${r.page + 1}</div>…${esc(r.snippet.slice(0, r.at))}<mark>${esc(r.snippet.slice(r.at, r.at + q))}</mark>${esc(r.snippet.slice(r.at + q))}…` }));
    });
    if (this.search.cur >= 0) revealFindResult(this.sbBody, this.search.cur);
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
    this.printJob?.abort();
    this.pageColorObserver?.disconnect();
    this.destroyed = true;
    this.closeAppearancePop();
    this.headerHoverCard?.destroy();
    this.readRequest = null;
    this.toolbarTransition?.skipTransition();
    if (this.minimalReader) this.setMinimalReader(false);
    const chromeBtn = $('#btn-chrome'); if (chromeBtn) chromeBtn.hidden = false;
    clearTimeout(this.dt);
    clearTimeout(this.pinchTimer);
    cancelAnimationFrame(this.roRaf);
    cancelAnimationFrame(this.sr);
    cancelAnimationFrame(this.zoomRaf);
    removeEventListener('keydown', this.onKey);
    this.selectionEvents?.abort();
    this.references?.destroy();
    this.resolution?.removeEventListener('change', this.onPixelRatioChange);
    this.tools.destroy(); this.io?.disconnect(); this.thumbIO?.disconnect(); this.ro?.disconnect();
    this.cancelRenders();
    this.renderedViews.clear();
    this.views.clear();
    for (const d of this.state.docs) d.pdf.destroy();
  }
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

function rasterPdfImage(img, crop) {
  try {
    const w = img.width || img.bitmap?.width || img.naturalWidth;
    const h = img.height || img.bitmap?.height || img.naturalHeight;
    if (!w || !h || w > 8000 || h > 8000) return null;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    const encode = () => {
      if (!crop) return c.toDataURL('image/png');
      const [x, y, width, height] = crop;
      const tile = document.createElement('canvas');
      tile.width = width; tile.height = height;
      tile.getContext('2d').drawImage(c, x, y, width, height, 0, 0, width, height);
      return tile.toDataURL('image/png');
    };
    const drawable = img.bitmap || (typeof img.getContext === 'function' ? img : null) || (img instanceof HTMLElement ? img : null);
    if (drawable) { g.drawImage(drawable, 0, 0, w, h); return encode(); }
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
    return encode();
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
        } else if (el.matches('.a-img, .a-graphic-layer')) {
          const im = el.matches('img') ? el : el.querySelector('img');
          if (!im) continue;
          g.save();
          g.globalAlpha = parseFloat(el.style.opacity || '1') || 1;
          g.drawImage(im, parseFloat(el.style.left) * rx, parseFloat(el.style.top) * ry, parseFloat(el.style.width) * rx, parseFloat(el.style.height) * ry);
          g.restore();
        } else if (el.matches('.a-text') && el.textContent) {
          const img = await textImage(el);
          if (!img) continue;
          const { a, b, c, d, e, f } = new DOMMatrixReadOnly(getComputedStyle(el).transform);
          g.save();
          g.translate(parseFloat(el.style.left) * rx, parseFloat(el.style.top) * ry);
          g.scale(rx, ry);
          g.transform(a, b, c, d, e, f);
          g.drawImage(img, 0, 0, el.offsetWidth, el.offsetHeight);
          g.restore();
        }
      } catch { /* one mark failing still leaves the page */ }
    }
  }
  const rot = ((pv.entry.rot || 0) % 360 + 360) % 360;
  return rot ? rotateCanvas(base, rot) : base;
}

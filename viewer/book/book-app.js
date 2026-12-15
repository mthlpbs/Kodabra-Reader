import { wheelZoom, easedZoom } from '../zoom/gesture.js';
import { copyReaderArea } from '../pdf/pdf-image-copy.js';

import { overReaderText } from '../area-geometry.js';
// Reflowable eBook reader (EPUB, MOBI, FB2, TXT)
import { zoomControls, fontAccessButton, $, $$, h, icon, ib, esc, setSmoothText, attachHeaderHoverCard, uid, clamp, toast, prompt, showMenu, hideMenu, selectionMenu, placeAnchoredPop, HL_COLORS, TTS, kvGet, kvSet, downloadBlob, getSystemFonts, cachedSystemFonts, SYMBOL_FONT_RE, PAGE_THEMES, startLens, findBar, paintFindSteps, revealFindResult } from '../util.js';
import { showDocumentProperties } from '../document-properties.js';
import { parseEpub, parseMobi, parseFb2, parseTxt } from './parsers.js';
import { ZoomController, ZOOM_PRESETS, isTinyPane, isSameZoom } from '../zoom/zoom-controller.js';
import { computeColumnCount, computeLayoutPageSize, computePageGeometry, computePaneZoomFromSavedSize, DEFAULT_MAX_LINE_PT } from './page-geometry.js';
import { indexChapterBlocks, captureAnchor, resolveAnchorRange, normalizeAnchor } from './text-anchor.js';
import { extractChapterBlocksFromDom, paginateBlocks, findPageForAnchor, PaginationSession, RESIZE_DEBOUNCE_MS } from './epub-paginator.js';
import { LiveReflowGovernor } from './live-reflow.js';
import { BookReferences, decorateChapterReferences } from './book-references.js';
import { svgMenuItems, imgMenuItems, tableMenuItems, linkMenuItems } from './book-media.js';
import { nestFlatToc, renderTocTree, expandTocAncestors, estimateChapterStartPages, estimateBookPageStats, bookPageToChapterOffset } from '../toc-tree.js';

const GAP = 64;
const PINCH_EASE_MS = 160;
const SCROLL_MIN_ZOOM = 0.4, SCROLL_MAX_ZOOM = 4;
const FONTS = [['Georgia, serif', 'Georgia'], ['"Palatino Linotype","Book Antiqua",Palatino,serif', 'Palatino'], ['"Iowan Old Style","Charter","Bitstream Charter",serif', 'Charter'],
  ['"Times New Roman",Times,serif', 'Times'], ['system-ui,"Segoe UI",Roboto,sans-serif', 'System Sans'], ['Verdana,Geneva,sans-serif', 'Verdana'],
  ['"Atkinson Hyperlegible",Arial,sans-serif', 'Arial / Atkinson'], ['"Cascadia Mono",Consolas,monospace', 'Monospace']];
const DEF = {
  font: FONTS[0][0],
  size: 19,
  lh: 1.65,
  margin: 56,
  marginX: 56,
  marginY: 20,
  maxLinePt: DEFAULT_MAX_LINE_PT,
  bookLayout: false,
  align: 'justify',
  mode: 'paged',
  cols: 'auto',
  pub: true,
  indent: false,
};

let lastPaneState = null;

// Whole pixels so a live zoom reflows when the column actually changes, not on fractional noise.
function snapPageGeom(geom) {
  const cols = geom.cols === 2 ? 2 : 1;
  const colW = Math.max(1, Math.round(geom.colW));
  const colH = Math.max(1, Math.round(geom.colH));
  const colGap = Math.max(0, Math.round(geom.colGap));
  const outerPad = Math.max(0, Math.round(geom.outerPad));
  const topPad = Math.max(0, Math.round(geom.topPad));
  const colViewportW = cols === 2 ? colW * 2 + colGap : colW;
  const colStep = colW + colGap;
  return {
    ...geom,
    cols,
    colW,
    colH,
    colGap,
    outerPad,
    topPad,
    paneW: Math.round(geom.paneW),
    paneH: Math.round(geom.paneH),
    spreadW: Math.max(1, Math.round(geom.spreadW)),
    spreadH: Math.max(1, Math.round(geom.spreadH)),
    colViewportW,
    colStep,
    spreadStep: cols * colStep,
  };
}

function createPaginationWorker() {
  if (typeof Worker !== 'function') return null;
  try {
    const worker = new Worker(new URL('./paginator-worker.js', import.meta.url), { type: 'module' });
    const pending = new Map();
    worker.addEventListener('message', (event) => {
      const msg = event.data || {};
      const entry = pending.get(msg.jobId);
      if (!entry) return;
      pending.delete(msg.jobId);
      if (msg.ok) entry.resolve(msg);
      else entry.reject(new Error(msg.error || 'Pagination failed'));
    });
    worker.addEventListener('error', (err) => {
      for (const entry of pending.values()) entry.reject(err);
      pending.clear();
    });
    return {
      run(payload) {
        return new Promise((resolve, reject) => {
          pending.set(payload.jobId, { resolve, reject });
          worker.postMessage(payload);
        });
      },
      terminate() {
        for (const entry of pending.values()) entry.reject(new Error('Worker terminated'));
        pending.clear();
        worker.terminate();
      },
    };
  } catch {
    return null;
  }
}

export async function open(ctx) { const r = new BookReader(ctx); await r.init(); return r; }

class BookReader {
  constructor(ctx) {
    this.ctx = ctx;
    this.ui = ctx.ui;
    this.hideChromePageColors = true;
    this.page = 0;
    this.pageCount = 1;
    this.spreadCount = 1;
    this.cols = 1;
    this.ch = 0;
    this.scrollZoom = 1;
    this.sbTab = 'toc';
    this.searchState = { q: '', results: [] };
    this.chapterBlocksCache = new Map();
    this.decodedChapters = new Set();
    this.renderedStageZoom = 1;
    this.zoomStageRect = null;
    this.lastPaneSize = null;
    this.lastLiveFrameAt = 0;
    this.liveGesture = false;
    this.liveGovernor = new LiveReflowGovernor();
    this.readingAnchor = normalizeAnchor(null, 0);
    this.reducedMotionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  }

  get zoom() {
    return this.s.mode === 'paged' ? (this.zoomCtrl?.target ?? 1) : (this.scrollZoomMotion?.target ?? this.scrollZoom);
  }

  isFixedChapter(ch = this.ch) {
    return Boolean(this.book?.chapters?.[ch]?.fixedLayout);
  }

  chapterViewport(ch = this.ch) {
    return this.book?.chapters?.[ch]?.viewport || { width: 600, height: 800 };
  }

  paneRoom() {
    const width = Math.max(0, this.pane?.clientWidth || this.wrap?.clientWidth || 0);
    const height = Math.max(0, this.pane?.clientHeight || Math.max(0, (this.wrap?.clientHeight || 0) - 88));
    return { width, height };
  }

  paneCenterPivot() {
    const rect = this.pane?.getBoundingClientRect?.();
    if (!rect || !rect.width || !rect.height) return null;
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }

  async init() {
    getSystemFonts();
    const f = this.ctx.format, buf = this.ctx.buf;
    this.book = f === 'epub' ? await parseEpub(buf) : f === 'mobi' ? await parseMobi(buf) : f === 'fb2' ? await parseFb2(buf) : await parseTxt(buf, this.ctx.name);
    const B = this.book;
    if (B.title) this.ctx.setTitle(B.title, B.author);
    if (B.cover) fetch(B.cover).then((r) => r.blob()).then((b) => this.ctx.setCover(b)).catch(() => {});
    this.lens = B.chapters.map((c) => c.text.length || 1);
    this.cum = this.lens.reduce((a, l, i) => (a.push((a[i - 1] ?? 0) + (i ? this.lens[i - 1] : 0)), a), []);
    this.total = this.lens.reduce((a, b) => a + b, 0);
    const savedSettings = (await kvGet('bookSettings')) || {};
    this.s = {
      ...DEF,
      ...savedSettings,
      marginX: savedSettings.marginX ?? savedSettings.margin ?? DEF.marginX,
      marginY: savedSettings.marginY ?? DEF.marginY,
      maxLinePt: savedSettings.maxLinePt ?? DEF.maxLinePt,
      bookLayout: savedSettings.bookLayout ?? DEF.bookLayout,
    };
    this.data = { pos: { ch: 0, off: 0 }, bookmarks: [], highlights: [], ...((await kvGet('book:' + this.ctx.id)) || {}) };
    this.data.highlights = Array.isArray(this.data.highlights) ? this.data.highlights : [];
    this.savedHighlights = this.data.highlights.map((h) => ({ ...h }));
    this.hlHistory = [this.data.highlights.map((h) => ({ ...h }))];
    this.hlIndex = 0;
    this.erasing = false;
    this.readingAnchor = normalizeAnchor(this.data.pos, 0);

    const savedPane = lastPaneState || (await kvGet('bookPaneState'));
    this.initZoomSystem();
    this.buildUI();

    const room = this.paneRoom();
    const cols = computeColumnCount(room.width, this.s.cols);
    if (this.isFixedChapter(this.readingAnchor.ch)) {
      const vp = this.chapterViewport(this.readingAnchor.ch);
      const fitMode = savedPane?.fitMode === 'width' || savedPane?.fitMode === 'page' ? savedPane.fitMode : 'page';
      this.zoomCtrl.setFit(fitMode, room, vp, { pageRef: { ch: this.readingAnchor.ch, page: 0 }, isReflowable: false, immediate: true });
    } else {
      const restored = computePaneZoomFromSavedSize(room, savedPane, cols);
      this.zoomCtrl.sync(restored.zoom, { fitMode: restored.fitMode, fitPage: restored.fitMode !== 'none' ? { ch: this.readingAnchor.ch, page: 0 } : null });
    }
    this.syncZoomUi(this.zoomCtrl.snapshot());

    await this.goTo(this.readingAnchor.ch, { anchorObj: this.readingAnchor, off: this.readingAnchor.off, force: true });
    this.lastPaneSize = this.paneRoom();
  }

  initZoomSystem() {
    this.workerClient = createPaginationWorker();
    this.paginationSession = new PaginationSession({
      debounceMs: RESIZE_DEBOUNCE_MS,
      runPagination: async (payload) => {
        if (this.workerClient) {
          try {
            return await this.workerClient.run(payload);
          } catch {
            // Fall back to main-thread microtask pagination if worker fails
          }
        }
        const res = paginateBlocks(payload.blocks, payload.spec);
        const anchorLocation = findPageForAnchor(res.pages, payload.anchor, payload.spec?.cols);
        return { ...res, anchorLocation };
      },
    });

    this.zoomCtrl = new ZoomController({
      initialZoom: 1,
      interpolate: easedZoom,
      easeDuration: 240,
      pinchDuration: PINCH_EASE_MS,
      reducedMotion: Boolean(this.reducedMotionQuery?.matches),
      onUpdate: (snap) => this.onZoomUpdate(snap),
      onSettle: (snap) => this.onZoomSettle(snap),
    });

    if (this.reducedMotionQuery?.addEventListener) {
      this.onReducedMotionChange = (e) => this.zoomCtrl?.setReducedMotion(e.matches);
      this.reducedMotionQuery.addEventListener('change', this.onReducedMotionChange);
    }
  }

  /* ============ UI ============ */
  buildUI() {
    const { view, right } = this.ui;
    this.wrap = h('div', { class: 'book-wrap' });
    this.head = h('div', { class: 'reader-head book-head' }, this.headL = h('span'), this.headR = h('span'));
    this.pane = h('div', { class: 'book-viewport', tabindex: -1 });

    // Paged double-buffered stage host
    this.stageHost = h('div', { class: 'book-stage-host' });
    // Continuous scroll mode container (kept isolated from paged layout)
    this.scrollBounds = h('div', { class: 'book-page-bounds' });
    this.scrollVp = h('div', { class: 'book-page-frame' });
    this.scrollContent = h('div', { class: 'bk-content' });
    this.scrollVp.append(this.scrollContent);
    this.scrollBounds.append(this.scrollVp);

    this.pubCss = h('style');
    this.vp = this.scrollVp;
    this.content = this.scrollContent;

    this.flag = h('div', { class: 'bk-bookmark-flag', html: icon('bookmark'), hidden: true });
    this.prevNav = h('div', { class: 'book-nav prev', html: `<span>${icon('left')}</span>`, onclick: () => this.prev() });
    this.nextNav = h('div', { class: 'book-nav next', html: `<span>${icon('right')}</span>`, onclick: () => this.next() });
    this.wrap.append(this.pubCss, this.head, this.pane, this.flag, this.prevNav, this.nextNav);
    view.append(this.wrap);

    this.showChapterTitle(this.tocTitleFor(this.ch));
    this.headerHoverCard = attachHeaderHoverCard(this.ui.title, () => this.buildHeaderInfoNodes());
    this.bmBtn = ib('bookmark', 'Bookmark this page (B)', () => this.toggleBookmark());
    this.settingsBtn = h('button', { class: 'ib', title: 'Appearance', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', html: icon('text-size'), onclick: (e) => this.settingsPop(e) });
    this.layoutBtn = h('button', { class: 'ib', title: 'Page setup', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', html: icon('page-setup'), onclick: (e) => this.layoutPop(e) });
    const downloadActions = this.ctx.downloadButton ? [this.ctx.downloadButton] : [];
    this.undoBtn = ib('undo', 'Undo (Ctrl+Z)', () => this.undoHighlights(), { hidden: true });
    this.redoBtn = ib('redo', 'Redo (Ctrl+Y)', () => this.redoHighlights(), { hidden: true });
    this.saveBtn = ib('save', 'Save highlights (Ctrl+S)', () => this.saveHighlights(), { hidden: true });
    this.eraseBtn = ib('eraser', 'Erase highlights', () => this.toggleErase(), { hidden: true, 'aria-pressed': 'false' });
    this.hlSep = h('span', { class: 'sep', hidden: true });
    this.eraseCursor = h('div', { id: 'tool-cursor', hidden: true },
      h('img', { alt: '', draggable: 'false', src: chrome.runtime.getURL('viewer/cursors/eraser.svg') }));
    document.body.append(this.eraseCursor);
    this.onEraseMove = (e) => this.moveEraseCursor(e);
    addEventListener('pointermove', this.onEraseMove, true);
    right.append(this.undoBtn, this.redoBtn, this.saveBtn, this.eraseBtn, this.hlSep,
      ib('search', 'Search in book (Ctrl+F)', () => this.toggleSearch()), ib('lens', 'Text recognition via Google Lens', () => startLens()), ib('speak', 'Read aloud from here', () => this.listen()), this.bmBtn,
      ...downloadActions, this.settingsBtn, this.layoutBtn, h('span', { class: 'sep' }));
    this.syncHighlightChrome();
    const fullBtn = $('#btn-full'); if (fullBtn) { fullBtn.hidden = false; window.InkChrome?.syncFull?.(); }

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
    this.fitDivider = h('span', { class: 'foot-rule bk-fit-ctrl' });
    this.fitWBtn = ib('fit-w', 'Fit width', () => this.chooseFit('width'), { class: 'ib bk-fit-ctrl' });
    this.fitPBtn = ib('fit-p', 'Fit page', () => this.chooseFit('page'), { class: 'ib bk-fit-ctrl' });

    this.navCapsule = h('div', { class: 'reader-nav-capsule bk-capsule', role: 'region', 'aria-label': 'Page and fit controls' },
      ib('left', 'Previous page', () => this.navStep(-1)),
      h('div', { class: 'cap-page-wrap' }, this.pageBtn, this.pageJumpInput),
      ib('right', 'Next page', () => this.navStep(1)),
      this.fitDivider,
      this.fitWBtn,
      this.fitPBtn);

    this.zoomGroup = zoomControls(() => this.zoom, value => {
      if (this.s.mode === 'paged') this.setPagedZoom(value);
      else this.scrollZoomTo(value);
    });
    this.navCapsule.append(this.zoomGroup);
    view.append(this.navCapsule);

    this.buildSidebar();
    this.attachModeContainer();
    this.references = new BookReferences(this);
    this.applySettings(false);

    // interactions
    this.pane.addEventListener('click', (e) => { if (this.content.contains(e.target)) this.onContentClick(e); });
    this.wrap.addEventListener('contextmenu', (e) => this.onContext(e));
    this.pane.addEventListener('mouseup', (e) => {
      if (this.erasing || e.button !== 0 || !this.content.contains(e.target)) return;
      clearTimeout(this.selBubbleTimer);
      this.selBubbleTimer = setTimeout(() => {
        this.selBubbleTimer = 0;
        const sel = getSelection(), t = sel.toString().trim();
        if (!t || !sel.rangeCount || !this.content.contains(sel.anchorNode)) return;
        window.InkLookup.showBubble(t, sel.getRangeAt(0).getBoundingClientRect(), [['highlight', 'Highlight', () => this.addHighlight('#ffd400')]]);
      }, 10);
    });
    this.pane.addEventListener('scroll', () => {
      if (this.s.mode === 'scroll') this.onScrollMode();
    }, { passive: true });
    this.pageResize = new ResizeObserver(() => {
      if (this.sidebarMoving) return;
      if (this.s.mode === 'scroll') {
        const height = this.scrollVp.offsetHeight;
        if (height !== this.vpH) {
          this.vpH = height;
          this.updatePageBounds();
        }
      } else {
        this.schedulePagedResize();
      }
    });
    this.pageResize.observe(this.scrollVp);
    this.pageResize.observe(this.pane);
    this.wrap.addEventListener('wheel', (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        if (!e.deltaY) return;
        const { factor, continuous } = wheelZoom(e, this.wrap.clientHeight);
        const point = { x: e.clientX, y: e.clientY };
        if (continuous) this.pinchZoom(factor, point);
        else if (this.s.mode === 'paged') this.zoomCtrl.setZoom(this.zoomCtrl.target * factor, point);
        else this.scrollZoomTo((this.scrollZoomMotion?.target ?? this.scrollZoom) * factor, point);
        return;
      }
      clearTimeout(this.selBubbleTimer);
      this.selBubbleTimer = 0;
      window.InkLookup?.hideBubble?.();
      const menu = $('#ctx-menu');
      if (menu && !menu.hidden) hideMenu();
      if (this.s.mode === 'scroll') this.finishScrollZoom();
      if (this.s.mode !== 'paged' || e.shiftKey) return;
      if (this.isFixedChapter() && (this.pane.scrollHeight > this.pane.clientHeight + 1 || this.pane.scrollWidth > this.pane.clientWidth + 1)) return;
      e.preventDefault();
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (!delta) return;
      const now = e.timeStamp;
      if (now - this.lastWheelAt > 130 || Math.sign(delta) !== this.wheelDirection) {
        this.wheelDistance = 0;
        this.nextTurnAt = 0;
      }
      this.lastWheelAt = now;
      this.wheelDirection = Math.sign(delta);
      this.wheelDistance += Math.abs(delta) * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.pane.clientHeight : 1);
      if (this.wheelDistance < 36 || now < this.nextTurnAt || this.turnPending) return;
      this.wheelDistance = 0;
      this.nextTurnAt = now + 200;
      delta > 0 ? this.next() : this.prev();
    }, { passive: false });
    let sx = null;
    this.wrap.addEventListener('pointerdown', (e) => {
      clearTimeout(this.selBubbleTimer);
      this.selBubbleTimer = 0;
      if (this.erasing && e.button === 0) { this.eraseStroke(e); return; }
      if (this.s.mode === 'scroll' && !e.target.closest('.cap-zoom')) this.finishScrollZoom();
      if (e.button === 0 && e.pointerType === 'mouse' && !e.defaultPrevented &&
          !e.shiftKey && !e.ctrlKey && !e.metaKey &&
          !e.target.closest('input, textarea, select, button, a, .book-nav, [contenteditable=true], [role=button]') &&
          (e.altKey || !overReaderText(e.clientX, e.clientY))) {
        e.preventDefault();
        getSelection()?.removeAllRanges();
        copyReaderArea(null, e);
        return;
      }
      if (e.button === 0 && !e.target.closest?.('input, textarea, select, button, a, [contenteditable=true]') && !this.content?.contains(e.target)) {
        this.pane.focus({ preventScroll: true });
      }
      if (e.pointerType !== 'mouse') sx = [e.clientX, e.clientY];
    });
    this.wrap.addEventListener('pointerup', (e) => {
      if (!sx) return;
      const dx = e.clientX - sx[0], dy = e.clientY - sx[1]; sx = null;
      if (this.s.mode !== 'paged' || this.pane.scrollWidth > this.pane.clientWidth + 1) return;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) dx < 0 ? this.next() : this.prev();
    });
    addEventListener('keydown', this.onKey = (e) => this.key(e));
  }

  attachModeContainer() {
    this.pane.innerHTML = '';
    if (this.s.mode === 'paged') {
      this.pane.append(this.stageHost);
    } else {
      this.pane.append(this.scrollBounds);
      this.vp = this.scrollVp;
      this.content = this.scrollContent;
    }
    const hideFit = this.s.mode !== 'paged';
    if (this.fitDivider) this.fitDivider.hidden = hideFit;
    if (this.fitWBtn) this.fitWBtn.hidden = hideFit;
    if (this.fitPBtn) this.fitPBtn.hidden = hideFit;
    this.popZoomSync?.();
  }

  key(e) {
    if (e.target.closest?.('input,textarea,select,[contenteditable=true]') || $('.modal-bg')) return;
    const k = e.key, c = e.ctrlKey || e.metaKey;
    if (c && k.toLowerCase() === 'f') { e.preventDefault(); this.openSearch(); return; }
    if (c && k.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); this.undoHighlights(); return; }
    if (c && (k.toLowerCase() === 'y' || (k.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); this.redoHighlights(); return; }
    if (c && k.toLowerCase() === 's') { e.preventDefault(); this.saveHighlights(); return; }
    if (k === 'Escape' && this.erasing) { e.preventDefault(); this.setErasing(false); return; }
    if (c && (k === '=' || k === '+')) {
      e.preventDefault();
      if (this.s.mode === 'paged') this.stepZoom(1);
      else this.scrollZoomTo((this.scrollZoomMotion?.target ?? this.scrollZoom) * 1.1);
      return;
    }
    if (c && k === '-') {
      e.preventDefault();
      if (this.s.mode === 'paged') this.stepZoom(-1);
      else this.scrollZoomTo((this.scrollZoomMotion?.target ?? this.scrollZoom) / 1.1);
      return;
    }
    if (c && k === '0') {
      e.preventDefault();
      if (this.s.mode === 'paged') this.chooseFit('page');
      else this.scrollZoomTo(1);
      return;
    }
    if (c) return;
    if (this.s.mode === 'paged') {
      if (['ArrowRight', 'PageDown', ' '].includes(k) && !(k === ' ' && e.shiftKey)) { e.preventDefault(); this.next(); }
      else if (['ArrowLeft', 'PageUp'].includes(k) || (k === ' ' && e.shiftKey)) { e.preventDefault(); this.prev(); }
    }
    if (k === 'Home') { e.preventDefault(); this.goTo(this.ch, { page: 0 }); }
    else if (k === 'End') { e.preventDefault(); this.goTo(this.ch, { page: 'last' }); }
    else if (k.toLowerCase() === 'b' && !e.altKey) { this.toggleBookmark(); }
  }

  /* ============ zoom (paged & scroll) ============ */
  navStep(dir) {
    if (this.s.mode === 'paged') {
      if (dir < 0) this.prev();
      else this.next();
    } else if (this.pane) {
      const dist = Math.max(120, Math.round(this.pane.clientHeight * 0.85));
      this.pane.scrollBy({ top: dir * dist, behavior: 'smooth' });
    }
  }
  openPageJump() {
    if (!this.pageJumpInput || !this.pageBtn) return;
    const stats = this.lastMoveInfo?.stats || estimateBookPageStats(this.lens, this.ch, {
      mode: this.s.mode, page: this.page, pageCount: this.pageCount, cols: this.cols || 1,
    });
    this.pageBtn.hidden = true;
    this.pageJumpInput.hidden = false;
    this.pageJumpInput.value = String(stats.currentPage || 1);
    this.pageJumpInput.focus();
    this.pageJumpInput.select();
  }
  commitPageJump(apply) {
    if (!this.pageJumpInput || !this.pageBtn || this.pageJumpInput.hidden) return;
    const raw = parseInt(this.pageJumpInput.value, 10);
    this.pageJumpInput.hidden = true;
    this.pageBtn.hidden = false;
    if (apply && Number.isFinite(raw)) {
      const target = bookPageToChapterOffset(this.lens, raw);
      this.goTo(target.ch, { off: target.off });
    }
  }
  syncZoomUi(snap) {
    this.zoomGroup?.refresh();
    const s = snap || this.zoomCtrl?.snapshot();
    if (s) {
      this.fitWBtn?.classList.toggle('on', s.fitMode === 'width');
      this.fitPBtn?.classList.toggle('on', s.fitMode === 'page');
    }
    this.popZoomSync?.(s);
    this.renderBookInfoPop();
  }

  stepZoom(direction) {
    if (this.s.mode !== 'paged') return;
    if (isTinyPane(this.paneRoom())) return;
    const pivot = this.paneCenterPivot();
    if (direction > 0) this.zoomCtrl.stepIn(pivot);
    else this.zoomCtrl.stepOut(pivot);
  }

  chooseFit(mode) {
    if (this.s.mode !== 'paged') return;
    const room = this.paneRoom();
    if (isTinyPane(room)) return;
    const pageRef = { ch: this.ch, page: this.page };
    const isFixed = this.isFixedChapter();
    const pageDims = isFixed ? this.chapterViewport() : room;
    this.zoomCtrl.setFit(mode, room, pageDims, {
      pageRef,
      isReflowable: !isFixed,
      pivot: this.paneCenterPivot(),
    });
  }

  setPagedZoom(value) {
    if (this.s.mode !== 'paged') return;
    if (isTinyPane(this.paneRoom())) return;
    this.zoomCtrl.setZoom(value, this.paneCenterPivot());
  }

  zoomMenu(e) {
    const r = e.currentTarget.getBoundingClientRect();
    let items;
    if (this.s.mode === 'scroll') {
      const target = this.scrollZoomMotion?.target ?? this.scrollZoom ?? 1;
      items = [
        { icon: 'fit-p', label: 'Reset (100%)', on: Math.abs(target - 1) < 0.01, run: () => this.scrollZoomTo(1) },
        '-',
        ...[0.5, 0.75, 0.9, 1, 1.25, 1.5, 1.75, 2].map((z) => ({
          icon: 'search',
          label: Math.round(z * 100) + '%',
          on: Math.abs(target - z) < 0.01,
          run: () => this.scrollZoomTo(z),
        })),
      ];
    } else {
      const snap = this.zoomCtrl.snapshot();
      items = [
        { icon: 'fit-w', label: 'Fit width', on: snap.fitMode === 'width', run: () => this.chooseFit('width') },
        { icon: 'fit-p', label: 'Fit page', on: snap.fitMode === 'page', run: () => this.chooseFit('page') },
        '-',
        ...ZOOM_PRESETS.map((z) => ({
          icon: 'search',
          label: Math.round(z * 100) + '%',
          on: snap.fitMode === 'none' && isSameZoom(snap.target, z),
          run: () => this.setPagedZoom(z),
        })),
      ];
    }
    const openDown = r.top < window.innerHeight * 0.5;
    const menu = showMenu(r.left, openDown ? r.bottom + 6 : r.top - 320, items);
    menu?.classList.add('bk-zoom-menu');
  }

  onZoomUpdate(snap) {
    this.syncZoomUi(snap);
    if (this.s.mode !== 'paged' || !this.activeSurface || !this.activeStage) return;
    if (!snap.isZooming) return;

    if (!this.liveGesture) {
      // New gesture: cancel in-flight async layouts so they can't swap in mid-zoom.
      this.pageMotion?.cancel();
      this.liveGesture = true;
      this._commitSeq = (this._commitSeq || 0) + 1;
      this.paginationSession?.cancelPendingResize();
      this.zoomStageRect = null;
      this.lastPreviewZoom = null;
      this.liveGeomKey = '';
      this._liveCol = this.page;
      this.readingAnchor = this.captureReadingAnchor();
      this.activeSurface.classList.remove('is-zooming');
      this.liveGovernor.start(this.ch);
    }
    if (snap.current === this.lastPreviewZoom) return;
    this.lastPreviewZoom = snap.current;

    if (this.isFixedChapter()) {
      // Fixed-layout pages never reflow: scale the page live.
      this.scaleFixedStage(snap.current);
      return;
    }
    // Reflow at the eased zoom so line breaks follow the zoom instead of stretching.
    this.reflowLive(snap.current);
  }

  /** Apply the current zoom to the visible chapter. Skip work when the pixel layout has not changed. */
  reflowLive(zoom) {
    if (!this.activeStage || !this.vp || !this.content) return false;
    const room = this.paneRoom();
    if (isTinyPane(room)) return false;
    const cols = computeColumnCount(room.width, this.s.cols);
    const geom = snapPageGeom(computePageGeometry(room, zoom, this.s, { cols }));
    const key = [geom.paneW, geom.paneH, geom.spreadW, geom.spreadH, geom.colW, geom.colH, geom.colGap, geom.outerPad, geom.topPad, geom.cols].join('|');
    if (key === this.liveGeomKey) {
      const scale = zoom === 1 ? '' : `scale(${zoom})`;
      if (this.activeSurface.style.transform !== scale) this.activeSurface.style.transform = scale;
      this.renderedStageZoom = zoom;
      return true;
    }
    this.liveGeomKey = key;
    return this.reflowInPlace(zoom, this.readingAnchor, geom, true);
  }

  /**
   * Re-lay out the visible chapter at `zoom` in place (no staging, no swap) and
   * land on the page holding the reading anchor. Returns false if the pane is too small.
   */
  reflowInPlace(zoom, anchor = this.readingAnchor, geom = null, quiet = false) {
    if (!this.activeStage || !this.vp || !this.content) return false;
    const room = this.paneRoom();
    if (isTinyPane(room)) return false;
    const cols = computeColumnCount(room.width, this.s.cols);
    if (!geom) geom = snapPageGeom(computePageGeometry(room, zoom, this.s, { cols }));
    this.activeSurface.classList.remove('is-zooming');
    this.applyStageGeometry({ stage: this.activeStage, surface: this.activeSurface, vp: this.vp, content: this.content }, geom, zoom);

    const totalCols = Math.max(1, Math.round((this.vp.scrollWidth + geom.colGap) / geom.colStep));
    const prevCol = this.liveGesture ? this._liveCol : null;
    const colIdx = this.measureAnchorPageInStage(this.vp, this.content, this.ch, anchor, geom, totalCols, zoom, prevCol);
    this._liveCol = colIdx;
    const targetPage = Math.floor(colIdx / geom.cols) * geom.cols;
    const nextLeft = Math.floor(targetPage / geom.cols) * geom.spreadStep;
    if (this.vp.scrollLeft !== nextLeft) this.vp.scrollLeft = nextLeft;

    this.renderedStageZoom = zoom;
    this.geomState = geom;
    this.cols = geom.cols;
    this.vpW = geom.colViewportW;
    this.vpH = geom.colH;
    this.step = geom.spreadStep;
    this.pageCount = totalCols;
    this.spreadCount = Math.max(1, Math.ceil(totalCols / geom.cols));
    this.page = targetPage;
    this.lastPaneSize = { width: room.width, height: room.height };
    if (!quiet) this.layoutVer = (this.layoutVer || 0) + 1;
    return true;
  }

  scaleFixedStage(zoom) {
    const vpDim = this.chapterViewport(this.ch);
    this.activeSurface.classList.remove('is-zooming');
    // Integer stage boxes avoid subpixel recentering jitter while the zoom eases.
    this.activeStage.style.width = Math.round(vpDim.width * zoom) + 'px';
    this.activeStage.style.height = Math.round(vpDim.height * zoom) + 'px';
    this.activeSurface.style.transform = zoom === 1 ? '' : `scale(${zoom})`;
    this.renderedStageZoom = zoom;
  }

  /** Transform preview while a zoom gesture is in flight (reflow happens on settle). */
  paintZoomPreview(snap) {
    if (!snap || this.s.mode !== 'paged' || !this.activeSurface || !this.activeStage) return;
    if (!this.zoomStageRect) this.zoomStageRect = this.activeStage.getBoundingClientRect();

    const baseZoom = this.renderedStageZoom || snap.rendered || 1;
    const preview = snap.current / baseZoom;
    const scale = snap.current;
    const stageRect = this.zoomStageRect;
    const w = stageRect?.width || 0;
    const h = stageRect?.height || 0;
    const relX = snap.pivot && w ? clamp(snap.pivot.x - stageRect.left, 0, w) : w / 2;
    const relY = snap.pivot && h ? clamp(snap.pivot.y - stageRect.top, 0, h) : h / 2;
    // Whole pixels keep the scaled glyphs from shimmering on the rasterizer.
    const tx = Math.round(relX * (1 - preview));
    const ty = Math.round(relY * (1 - preview));
    const largeSurface = this.geomState && (this.geomState.spreadW * this.geomState.spreadH > 2_500_000);
    this.activeSurface.classList.toggle('is-zooming', !largeSurface);
    this.activeSurface.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`;
  }

  async onZoomSettle(snap) {
    this.syncZoomUi(snap);
    this.liveGesture = false;
    this.lastLiveFrameAt = 0;
    const previewActive = Boolean(this.zoomStageRect);
    this.zoomStageRect = null;
    if (this.s.mode !== 'paged' || !this.wrap?.isConnected) return;
    const room = this.paneRoom();
    if (isTinyPane(room)) {
      this.pendingTinyCommit = true;
      return;
    }
    this.persistPaneState(room, snap);
    if (this.isFixedChapter()) {
      this.applyFixedChapterScale(snap.rendered);
      return;
    }
    // The gesture already reflowed toward this zoom. Lay out once more only if it never landed.
    if (this.activeStage && this.geomState && this.chapterEl(this.ch)) {
      const alreadyAtTarget = !previewActive && this.renderedStageZoom === snap.rendered;
      if (!alreadyAtTarget) this.reflowInPlace(snap.rendered);
      else this.layoutVer = (this.layoutVer || 0) + 1;
      this.liveGeomKey = '';
      this.afterMove({ preserveAnchor: true });
      return;
    }
    await this.commitPagedLayout(this.readingAnchor, snap.rendered);
  }

  persistPaneState(room = this.paneRoom(), snap = this.zoomCtrl?.snapshot()) {
    if (!snap || isTinyPane(room)) return;
    const cols = computeColumnCount(room.width, this.s.cols);
    const size = computeLayoutPageSize(room, snap.rendered, cols);
    const nextState = {
      pageW: size.pageW,
      pageH: size.pageH,
      zoom: snap.rendered,
      fitMode: snap.fitMode,
    };
    lastPaneState = nextState;
    clearTimeout(this.paneSaveTimer);
    this.paneSaveTimer = setTimeout(() => kvSet('bookPaneState', nextState), 200);
  }

  schedulePagedResize() {
    if (this.s.mode !== 'paged' || !this.book || !this.wrap?.isConnected) return;
    const room = this.paneRoom();
    if (isTinyPane(room)) {
      // Hold current zoom until pane has >= 64px on shortest side
      this.paginationSession?.cancelPendingResize();
      this.pendingTinyCommit = true;
      return;
    }
    if (this.lastPaneSize && this.lastPaneSize.width === room.width && this.lastPaneSize.height === room.height && !this.pendingTinyCommit) {
      return;
    }
    this.lastPaneSize = { width: room.width, height: room.height };
    if (this.pendingTinyCommit) {
      this.pendingTinyCommit = false;
      if (this.isFixedChapter() && this.zoomCtrl.fitMode !== 'none') {
        this.zoomCtrl.remeasureFit(room, this.chapterViewport());
      }
    }
    this.paginationSession?.scheduleResize(
      () => this.buildPaginationPayload(),
      async (layout) => {
        if (this.s.mode !== 'paged' || !this.wrap?.isConnected) return;
        const nowRoom = this.paneRoom();
        if (isTinyPane(nowRoom)) return;
        if (this.isFixedChapter()) {
          if (this.zoomCtrl.fitMode !== 'none') {
            this.zoomCtrl.remeasureFit(nowRoom, this.chapterViewport(), { immediate: true });
          }
          this.applyFixedChapterScale(this.zoomCtrl.rendered);
          return;
        }
        await this.commitPagedLayout(this.readingAnchor, this.zoomCtrl.rendered, layout);
        this.persistPaneState(nowRoom, this.zoomCtrl.snapshot());
      },
    );
  }

  clearZoomMotion() {
    this.zoomCtrl?.destroy();
    clearTimeout(this.scrollPinchTimer);
    cancelAnimationFrame(this.scrollZoomRaf);
    this.scrollZoomRaf = 0;
    this.scrollZoomMotion = null;
  }

  pinchZoom(factor, point) {
    if (this.s.mode === 'paged') {
      if (isTinyPane(this.paneRoom())) return;
      this.zoomCtrl.pinch(factor, point);
      return;
    }
    this.scrollZoomTo((this.scrollZoomMotion?.target ?? this.scrollZoom) * factor, point, true);
  }

  scrollZoomTo(target, point, pinch = false) {
    const previous = this.scrollZoomMotion;
    target = clamp(target, SCROLL_MIN_ZOOM, SCROLL_MAX_ZOOM);
    if (Math.abs(target - (previous?.target ?? this.scrollZoom)) < 0.0001) return;
    clearTimeout(this.scrollPinchTimer);
    clearTimeout(this.scrollSettleTimer);
    clearTimeout(this.mt);
    const samePoint = point && previous?.point
      ? Math.hypot(previous.point.x - point.x, previous.point.y - point.y) <= 4
      : !point && !previous?.point;
    this.scrollZoomMotion = {
      target, pinch, point, from: this.scrollZoom, requested: performance.now(),
      anchor: samePoint ? previous?.anchor : null,
    };
    if (this.reducedMotionQuery?.matches) return this.finishScrollZoom();
    if (!previous) this.scrollVp.style.willChange = 'transform';
    if (!this.scrollZoomRaf) this.scrollZoomRaf = requestAnimationFrame(this.animateScrollZoom);
    if (pinch) this.scrollPinchTimer = setTimeout(() => this.finishScrollZoom(), 160);
  }

  animateScrollZoom = now => {
    this.scrollZoomRaf = 0;
    const motion = this.scrollZoomMotion;
    if (!motion || !this.wrap.isConnected) return;
    // Coalesce trackpad events in a frame. A pinch already supplies its own easing.
    motion.anchor ??= this.captureScrollZoomAnchor(motion.point);
    if (motion.pinch) {
      this.setScrollZoom(motion.target, motion.anchor);
      return;
    }
    motion.start ??= Math.max(motion.requested, now - 16);
    const progress = clamp((now - motion.start) / 150, 0, 1);
    if (progress === 1) return this.finishScrollZoom();
    this.setScrollZoom(easedZoom(motion.from, motion.target, progress), motion.anchor);
    this.scrollZoomRaf = requestAnimationFrame(this.animateScrollZoom);
  };

  captureScrollZoomAnchor(point) {
    const bounds = this.scrollBounds.getBoundingClientRect();
    const pane = this.pane.getBoundingClientRect();
    const width = this.pane.clientWidth;
    const x = clamp(point?.x ?? pane.left + width / 2, bounds.left, bounds.right);
    const y = clamp(point?.y ?? pane.top + this.pane.clientHeight / 2, bounds.top, bounds.bottom);
    return { width, x: x - pane.left, y: y - pane.top,
      pageX: (x - bounds.left) / this.scrollZoom, pageY: (y - bounds.top) / this.scrollZoom };
  }

  finishScrollZoom() {
    const motion = this.scrollZoomMotion;
    if (!motion) return;
    clearTimeout(this.scrollPinchTimer);
    cancelAnimationFrame(this.scrollZoomRaf);
    this.scrollZoomRaf = 0;
    this.scrollZoomMotion = null;
    this.setScrollZoom(motion.target, motion.anchor ?? this.captureScrollZoomAnchor(motion.point));
    this.scrollVp.style.willChange = '';
    this.zoomGroup?.refresh();
    this.popZoomSync?.();
    if (this.s.mode === 'scroll') this.onScrollMode();
  }

  setScrollZoom(scale, anchor) {
    if (scale === this.scrollZoom || !this.wrap.isConnected || this.s.mode !== 'scroll') return;
    this.scrollZoom = scale;
    // The frame is centered until it fills the pane. Compute its inset without
    // forcing a layout read or accumulating rounded scroll deltas on each frame.
    const inset = Math.max(0, (anchor.width - this.vpW * scale) / 2);
    this.updatePageBounds();
    this.pane.scrollTo({ left: inset + anchor.pageX * scale - anchor.x,
      top: anchor.pageY * scale - anchor.y, behavior: 'instant' });
    this.zoomGroup?.refresh();
  }

  updatePageBounds() {
    if (this.s.mode !== 'scroll') return;
    const scale = this.scrollZoom;
    this.scrollBounds.style.width = this.vpW * scale + 'px';
    this.scrollBounds.style.height = this.vpH * scale + 'px';
    this.scrollVp.style.transform = 'scale(' + scale + ')';
  }

  applyContentVars(targetEl, vhPx) {
    const s = this.s, st = targetEl.style;
    st.setProperty('--bk-font', s.font);
    st.setProperty('--bk-size', s.size + 'px');
    st.fontSize = s.size + 'px';
    st.setProperty('--bk-lh', s.lh);
    st.setProperty('--bk-align', s.align);
    st.setProperty('--bk-indent', s.indent ? '1.5em' : '0');
    st.setProperty('--bk-pgap', s.indent ? '0' : '.6em');
    st.setProperty('--vh', vhPx + 'px');
    targetEl.classList.toggle('pub', !!s.pub);
    targetEl.classList.toggle('paged', s.mode === 'paged' && !this.isFixedChapter());
    targetEl.classList.toggle('fixed-page', s.mode === 'paged' && this.isFixedChapter());
  }

  applySettings(relayout = true) {
    const s = this.s;
    this.applyContentVars(this.scrollContent, this.wrap.clientHeight * 0.9);
    if (this.content && this.content !== this.scrollContent) {
      this.applyContentVars(this.content, this.geomState?.colH || this.paneRoom().height);
    }
    this.pane.classList.toggle('scroll', s.mode === 'scroll');
    this.pane.classList.toggle('paged', s.mode === 'paged');
    this.pane.classList.toggle('fixed-layout', s.mode === 'paged' && this.isFixedChapter());
    this.prevNav.hidden = this.nextNav.hidden = s.mode !== 'paged';
    this.head.hidden = false;
    const hideFit = s.mode !== 'paged';
    if (this.fitDivider) this.fitDivider.hidden = hideFit;
    if (this.fitWBtn) this.fitWBtn.hidden = hideFit;
    if (this.fitPBtn) this.fitPBtn.hidden = hideFit;
    this.syncZoomUi();
    this.popZoomSync?.();
    if (relayout) this.relayout(true);
  }

  async setS(patch) {
    if (this.s.mode === 'scroll') this.finishScrollZoom();
    if ('mode' in patch && patch.mode !== this.s.mode) {
      this.zoomCtrl?.flushSettle();
      clearTimeout(this.mt);
      clearTimeout(this.scrollSettleTimer);
      cancelAnimationFrame(this.sraf);
      if (this.s.mode === 'scroll') this.readingAnchor = this.captureReadingAnchor();
    }
    Object.assign(this.s, patch);
    if ('marginX' in patch) this.s.margin = this.s.marginX;
    // Text settings change how heavy a chapter is to lay out; re-measure on the next zoom.
    this.liveGovernor.reset();
    const modeChanged = 'mode' in patch;
    const smoothFade = (modeChanged || 'cols' in patch || 'bookLayout' in patch || 'pub' in patch) &&
      !this.reducedMotionQuery?.matches && this.pane?.isConnected;
    if (smoothFade) this.pane.classList.add('bk-reflow-fade');
    if (modeChanged) this.attachModeContainer();
    this.applySettings(false);
    // Update the page first, save afterwards: waiting on storage made every settings click feel slow.
    try {
      if (modeChanged) {
        const anchor = this.readingAnchor;
        await this.goTo(anchor.ch, { anchorObj: anchor, off: anchor.off, force: true });
      } else {
        await this.relayout(true, this.readingAnchor);
      }
    } finally {
      if (smoothFade) requestAnimationFrame(() => this.pane?.classList.remove('bk-reflow-fade'));
    }
    clearTimeout(this.sst);
    this.sst = setTimeout(() => kvSet('bookSettings', this.s), 300);
  }

  /** Column count and text width for continuous scroll mode (unchanged). */
  geom(W) {
    const s = this.s;
    const cols = 1;
    const maxLine = s.size * 36;
    const width = Math.min(W - s.margin * 2, maxLine);
    return { cols, width: Math.floor(Math.max(200, width)) };
  }

  placeViewport() {
    if (this.s.mode !== 'scroll') return;
    const W = this.wrap.clientWidth, H = this.wrap.clientHeight;
    const { cols, width } = this.geom(W);
    Object.assign(this.scrollVp.style, { width: width + 'px', height: 'auto' });
    this.layoutVer = (this.layoutVer || 0) + 1;
    this.cols = cols; this.vpW = width;
    this.applyContentVars(this.scrollContent, H * 0.9);
    Object.assign(this.scrollContent.style, { height: 'auto', width: 'auto', columnWidth: 'auto', columnGap: '' });
    this.vpH = this.scrollVp.offsetHeight;
    this.updatePageBounds();
  }

  async relayout(force, pos) {
    if (!this.book) return;
    const anchor = normalizeAnchor(pos || this.readingAnchor, this.ch);
    if (this.s.mode === 'paged') {
      if (this.isFixedChapter()) {
        this.applyFixedChapterScale(this.zoomCtrl.rendered);
      } else {
        await this.commitPagedLayout(anchor, this.zoomCtrl.rendered);
      }
      return;
    }
    this.placeViewport();
    this.scrollToOffset(anchor.ch, anchor.off);
  }

  /* ============ paged staging & off-thread pagination ============ */
  chapterBlocks(ch = this.ch) {
    if (!this.chapterBlocksCache.has(ch)) {
      const tmp = this.makeChapter(ch);
      this.chapterBlocksCache.set(ch, extractChapterBlocksFromDom(tmp));
    }
    return this.chapterBlocksCache.get(ch);
  }

  buildPaginationPayload(zoom = this.zoomCtrl?.rendered ?? 1, ch = this.ch) {
    const room = this.paneRoom();
    if (isTinyPane(room)) return null;
    const cols = computeColumnCount(room.width, this.s.cols);
    const geom = computePageGeometry(room, zoom, this.s, { cols });
    return {
      ch,
      zoom,
      room,
      geom,
      blocks: this.chapterBlocks(ch),
      spec: {
        colW: geom.colW,
        colH: geom.colH,
        cols: geom.cols,
        fontSize: this.s.size,
        lineHeight: this.s.lh,
        font: this.s.font,
      },
      anchor: this.readingAnchor,
    };
  }

  /** Size a paged stage for `geom` at display scale `zoom`. Shared by staging and live reflow. */
  applyStageGeometry({ stage, surface, vp, content }, geom, zoom) {
    Object.assign(stage.style, {
      width: geom.paneW + 'px',
      height: geom.paneH + 'px',
    });
    Object.assign(surface.style, {
      width: geom.spreadW + 'px',
      height: geom.spreadH + 'px',
      transform: zoom === 1 ? '' : `scale(${zoom})`,
    });
    Object.assign(vp.style, {
      left: geom.outerPad + 'px',
      top: geom.topPad + 'px',
      width: geom.colViewportW + 'px',
      height: geom.colH + 'px',
    });
    Object.assign(content.style, {
      height: geom.colH + 'px',
      width: geom.colViewportW + 'px',
      columnWidth: geom.colW + 'px',
      columnGap: geom.colGap + 'px',
      columnCount: '',
    });
    content.style.setProperty('--vh', geom.colH + 'px');
  }

  createPagedStage(ch, geom, zoom) {
    const stage = h('div', { class: 'book-stage is-staging' });
    const surface = h('div', { class: 'book-page-surface' });
    const vp = h('div', { class: 'book-col-viewport' });
    const content = h('div', { class: 'bk-content' });
    content.append(this.makeChapter(ch));
    this.applyContentVars(content, geom.colH);
    content.classList.add('paged');
    this.applyStageGeometry({ stage, surface, vp, content }, geom, zoom);

    vp.append(content);
    surface.append(vp);
    if (geom.cols === 2 && geom.bookLayout) {
      surface.append(h('div', { class: 'book-spine-rule' }));
    }
    stage.append(surface);
    return { stage, surface, vp, content };
  }

  createFixedStage(ch, zoom) {
    const vpDim = this.chapterViewport(ch);
    const stage = h('div', { class: 'book-stage is-staging' });
    const surface = h('div', { class: 'book-page-surface' });
    const vp = h('div', { class: 'book-col-viewport' });
    const content = h('div', { class: 'bk-content' });
    content.append(this.makeChapter(ch));
    this.applyContentVars(content, vpDim.height);
    content.classList.add('fixed-page');

    Object.assign(stage.style, {
      width: vpDim.width * zoom + 'px',
      height: vpDim.height * zoom + 'px',
    });
    Object.assign(surface.style, {
      width: vpDim.width + 'px',
      height: vpDim.height + 'px',
      transform: zoom === 1 ? '' : `scale(${zoom})`,
    });
    Object.assign(vp.style, {
      left: '0px',
      top: '0px',
      width: vpDim.width + 'px',
      height: vpDim.height + 'px',
    });
    vp.append(content);
    surface.append(vp);
    stage.append(surface);
    return { stage, surface, vp, content, vpDim };
  }

  applyFixedChapterScale(zoom) {
    if (!this.activeStage || !this.activeSurface) return;
    this.zoomStageRect = null;
    this.renderedStageZoom = zoom;
    const vpDim = this.chapterViewport(this.ch);
    this.activeSurface.classList.remove('is-zooming');
    this.activeStage.style.width = vpDim.width * zoom + 'px';
    this.activeStage.style.height = vpDim.height * zoom + 'px';
    this.activeSurface.style.transform = zoom === 1 ? '' : `scale(${zoom})`;
    this.pageCount = 1;
    this.spreadCount = 1;
    this.page = 0;
    this.afterMove({ preserveAnchor: true });
  }

  async commitPagedLayout(anchor, zoom, precomputedLayout = null, pageOverride = null) {
    if (this.s.mode !== 'paged' || !this.book) return;
    // A live zoom gesture owns the layout; it re-lays out in place when it settles.
    if (this.zoomCtrl?.isZooming) return;
    const ch = anchor?.ch ?? this.ch;
    const payload = this.buildPaginationPayload(zoom, ch);
    if (!payload) return;

    const myCommit = ++this._commitSeq || (this._commitSeq = 1);
    const layoutOutcome = precomputedLayout
      ? { stale: false, layout: precomputedLayout }
      : await this.paginationSession.request(payload);
    if (layoutOutcome.stale || myCommit !== this._commitSeq || !this.wrap.isConnected || this.s.mode !== 'paged') return;

    const { geom } = payload;
    const nextCss = this.book.chapters[ch].css || '';
    if (this.pubCss.textContent !== nextCss) this.pubCss.textContent = nextCss;
    const staged = this.createPagedStage(ch, geom, zoom);
    this.stageHost.append(staged.stage);
    if (!this.decodedChapters.has(ch)) {
      await this.imagesReady(staged.content, 250);
      if (myCommit !== this._commitSeq || !this.wrap.isConnected || this.s.mode !== 'paged') {
        staged.stage.remove();
        return;
      }
      this.decodedChapters.add(ch);
    }

    const totalCols = Math.max(1, Math.round((staged.vp.scrollWidth + geom.colGap) / geom.colStep));
    const spreadCount = Math.max(1, Math.ceil(totalCols / geom.cols));

    let targetPage = 0;
    if (pageOverride === 'last') {
      targetPage = Math.floor((totalCols - 1) / geom.cols) * geom.cols;
    } else if (typeof pageOverride === 'number') {
      targetPage = Math.floor(clamp(pageOverride, 0, totalCols - 1) / geom.cols) * geom.cols;
    } else {
      const colIdx = this.measureAnchorPageInStage(staged.vp, staged.content, ch, anchor, geom, totalCols, zoom);
      targetPage = Math.floor(colIdx / geom.cols) * geom.cols;
    }

    const spreadIdx = Math.floor(targetPage / geom.cols);
    staged.vp.scrollLeft = spreadIdx * geom.spreadStep;

    // Atomic swap: keep old stage visible until the new layout is completely ready
    this.zoomStageRect = null;

    const prevStage = this.activeStage;
    staged.stage.classList.remove('is-staging');
    staged.stage.classList.add('is-active');
    prevStage?.remove();

    this.activeStage = staged.stage;
    this.activeSurface = staged.surface;
    this.renderedStageZoom = zoom;
    this.vp = staged.vp;
    this.content = staged.content;
    this.geomState = geom;
    this.cols = geom.cols;
    this.vpW = geom.colViewportW;
    this.vpH = geom.colH;
    this.step = geom.spreadStep;
    this.pageCount = totalCols;
    this.spreadCount = spreadCount;
    this.page = targetPage;
    this.lastPaneSize = { width: payload.room.width, height: payload.room.height };
    this.layoutVer = (this.layoutVer || 0) + 1;

    this.pane.classList.remove('fixed-layout');
    this.pane.scrollTo(0, 0);
    if (this.zoomCtrl?.isZooming) {
      this.onZoomUpdate(this.zoomCtrl.snapshot());
    }
    this.afterMove({ preserveAnchor: pageOverride == null });
  }

  measureAnchorPageInStage(vp, content, ch, anchor, geom, totalCols, scale, prevCol = null) {
    const chEl = content.querySelector(`.bk-ch[data-ch="${ch}"]`);
    if (!chEl) return 0;
    const norm = normalizeAnchor(anchor, ch);
    if (!norm.off && (norm.block == null || norm.block === 0) && norm.offset === 0) return 0;

    const range = resolveAnchorRange(chEl, norm, this.lens[ch]);
    const rect = range?.getClientRects?.()[0] || range?.getBoundingClientRect?.();
    if (!rect || (!rect.width && !rect.height)) {
      if (Number.isInteger(prevCol)) return clamp(prevCol, 0, totalCols - 1);
      const frac = clamp((norm.off || 0) / Math.max(1, this.lens[ch]), 0, 1);
      return clamp(Math.floor(frac * totalCols), 0, totalCols - 1);
    }
    const vpRect = vp.getBoundingClientRect();
    const layoutX = (rect.left - vpRect.left) / (scale || 1) + vp.scrollLeft;
    const raw = (layoutX + 2) / geom.colStep;
    let colIdx = clamp(Math.floor(raw), 0, totalCols - 1);
    // Ignore a one-column flicker while the anchor sits on the boundary between layouts.
    if (Number.isInteger(prevCol) && colIdx !== prevCol && Math.abs(colIdx - prevCol) === 1) {
      const edge = Math.max(colIdx, prevCol);
      if (Math.abs(raw - edge) < 0.22) colIdx = prevCol;
    }
    return colIdx;
  }

  /* ============ rendering ============ */
  chapterEl(ch) { return this.content?.querySelector(`.bk-ch[data-ch="${ch}"]`); }
  makeChapter(i) {
    const chObj = this.book.chapters[i];
    if (!chObj._indexed) {
      indexChapterBlocks(chObj.node);
      chObj._indexed = true;
    }
    if (!chObj._refsDecorated) {
      decorateChapterReferences(chObj.node);
      chObj._refsDecorated = true;
    }
    const wrap = h('div', { class: 'bk-ch', 'data-ch': i });
    wrap.append(chObj.node.cloneNode(true));
    this.applyHighlights(wrap, i);
    return wrap;
  }
  async renderPaged(ch, opts = {}) {
    if (this.isFixedChapter(ch)) {
      const nextCss = this.book.chapters[ch].css || '';
      if (this.pubCss.textContent !== nextCss) this.pubCss.textContent = nextCss;
      const room = this.paneRoom();
      if (!isTinyPane(room) && this.zoomCtrl.fitMode !== 'none') {
        this.zoomCtrl.remeasureFit(room, this.chapterViewport(ch), { immediate: true });
      }
      const zoom = this.zoomCtrl.rendered;
      const staged = this.createFixedStage(ch, zoom);
      this.stageHost.append(staged.stage);
      if (!this.decodedChapters.has(ch)) {
        await this.imagesReady(staged.content, 250);
        this.decodedChapters.add(ch);
      }
      this.zoomStageRect = null;
      const prevStage = this.activeStage;
      staged.stage.classList.remove('is-staging');
      staged.stage.classList.add('is-active');
      prevStage?.remove();
      this.activeStage = staged.stage;
      this.activeSurface = staged.surface;
      this.renderedStageZoom = zoom;
      this.vp = staged.vp;
      this.content = staged.content;
      this.geomState = null;
      this.cols = 1;
      this.pageCount = 1;
      this.spreadCount = 1;
      this.page = 0;
      this.layoutVer = (this.layoutVer || 0) + 1;
      this.pane.classList.add('fixed-layout');
      this.afterMove({ preserveAnchor: false });
      return;
    }
    const anchor = opts.anchorObj || normalizeAnchor({ ch, off: opts.off || 0 }, ch);
    await this.commitPagedLayout(anchor, this.zoomCtrl.rendered, null, opts.page ?? null);
  }
  mountScrollChapter(index) {
    const slot = this.scrollChapters[index];
    if (!slot || slot.hasChildNodes()) return;
    this.chapterObserver.unobserve(slot);
    const chapter = this.makeChapter(index);
    slot.replaceChildren(...chapter.childNodes);
    slot.style.removeProperty('block-size');
    // Keep its measured height stable when the user scrolls away.
    slot.style.contain = 'layout style';
  }

  async renderScroll(ch) {
    if (this.scrollContent.dataset.all === '1') {
      if (this.pubCss.textContent !== this.scrollCss) this.pubCss.textContent = this.scrollCss;
      this.mountScrollChapter(ch);
      this.placeViewport();
      return;
    }
    this.scrollContent.innerHTML = '';
    const frag = document.createDocumentFragment();
    const chEls = [];
    this.book.chapters.forEach((_, i) => {
      // Reserve space without cloning or styling the entire book on a mode switch.
      const el = h('div', { class: 'bk-ch', 'data-ch': i });
      const estimate = Math.max(4, Math.ceil(this.lens[i] / 65)) + 'lh';
      el.style.blockSize = estimate;
      chEls.push(el);
      frag.append(el, h('hr', { style: 'margin:3em auto;width:30%;border:0;border-top:1px solid var(--line)' }));
    });
    this.scrollChapters = chEls;
    this.chapterObserver = new IntersectionObserver(entries => {
      if (this.s.mode !== 'scroll') return;
      const incoming = entries.filter(entry => entry.isIntersecting && !entry.target.hasChildNodes());
      if (!incoming.length) return;
      // Replacing an estimate above the viewport must not move the text in view.
      const index = this.scrollChapterAt(this.pane.getBoundingClientRect().top + 1);
      const anchor = chEls[index];
      const before = anchor.getBoundingClientRect().top;
      for (const entry of incoming) this.mountScrollChapter(Number(entry.target.dataset.ch));
      const shift = anchor.getBoundingClientRect().top - before;
      if (shift) {
        this.vpH = this.scrollVp.offsetHeight;
        this.updatePageBounds();
        this.pane.scrollTop += shift;
        if (this.scrollZoomMotion?.anchor) this.scrollZoomMotion.anchor.pageY += shift / this.scrollZoom;
      }
    }, { root: this.pane, rootMargin: '1600px 0px' });
    for (const slot of chEls) this.chapterObserver.observe(slot);
    this.mountScrollChapter(ch);
    this.scrollContent.append(frag); this.scrollContent.dataset.all = '1';
    this.pubCss.textContent = this.scrollCss = [...new Set(this.book.chapters.map((c) => c.css || ''))].join('\n');
    this.placeViewport();
  }
  imagesReady(root, timeoutMs = 1500) {
    const imgs = $$('img', root).filter((i) => !i.complete);
    if (!imgs.length) return Promise.resolve();
    return Promise.race([Promise.all(imgs.map((i) => i.decode().catch(() => {}))), new Promise((r) => setTimeout(r, timeoutMs))]);
  }

  /** Navigate. opts: {page:number|'last', off:number, anchor:id, anchorObj, force} */
  async goTo(ch, opts = {}) {
    if (this.s.mode === 'scroll') this.finishScrollZoom();
    else this.zoomCtrl?.flushSettle();

    ch = clamp(ch, 0, this.book.chapters.length - 1);
    if (this.s.mode === 'scroll') {
      await this.renderScroll(ch);
      this.ch = ch;
      if (opts.anchor) { const el = this.scrollContent.querySelector('#' + CSS.escape(opts.anchor)); if (el) { el.scrollIntoView({ block: 'start', inline: 'nearest' }); this.pane.scrollTop -= 20; } }
      else if (opts.off != null) this.scrollToOffset(ch, opts.off);
      else this.chapterEl(ch).scrollIntoView({ block: 'start' });
      this.afterMove(); return;
    }

    const needChapterRender = ch !== this.ch || opts.force || !this.activeStage || !this.chapterEl(ch);
    if (needChapterRender) {
      this.ch = ch;
      if (this.isFixedChapter(ch)) {
        await this.renderPaged(ch, opts);
        return;
      }
      if (opts.anchor) {
        await this.renderPaged(ch, { page: 0 });
        const el = this.content.querySelector('#' + CSS.escape(opts.anchor));
        if (el) {
          this.showPage(this.pageForElement(el));
          return;
        }
      } else {
        await this.renderPaged(ch, opts);
        if (opts.anchorObj) {
          this.readingAnchor = normalizeAnchor(opts.anchorObj, ch);
        } else {
          this.readingAnchor = this.captureReadingAnchor();
        }
        this.afterMove({ preserveAnchor: true });
        return;
      }
    }

    let page = 0;
    if (opts.page === 'last') page = this.pageCount - 1;
    else if (typeof opts.page === 'number') page = opts.page;
    else if (opts.anchor) page = this.pageForElement(this.content.querySelector('#' + CSS.escape(opts.anchor)));
    else if (opts.off != null) page = this.pageForOffset(opts.off);
    this.showPage(page);
  }
  showPage(p, { preserveAnchor = false } = {}) {
    window.InkLookup?.hideBubble?.();
    hideMenu();
    this.references?.onNavigate();
    const cols = this.isFixedChapter() ? 1 : (this.cols || 1);
    const maxStart = Math.max(0, Math.floor((this.pageCount - 1) / cols) * cols);
    const snapped = Math.floor(clamp(p, 0, this.pageCount - 1) / cols) * cols;
    this.page = clamp(snapped, 0, maxStart);
    if (!this.isFixedChapter() && this.vp && this.geomState) {
      const spreadIdx = Math.floor(this.page / cols);
      this.vp.scrollLeft = spreadIdx * this.geomState.spreadStep;
    }
    if (!this.isFixedChapter()) this.pane.scrollTo(0, 0);
    if (!preserveAnchor) {
      this.readingAnchor = this.captureReadingAnchor();
    }
    this.afterMove({ preserveAnchor: true });
  }
  async turnPage(direction) {
    if (this.turnPending) return;
    this.pageMotion?.cancel();
    this.zoomCtrl?.flushSettle();
    const page = this.page + direction * (this.isFixedChapter() ? 1 : this.cols || 1);
    if (page >= 0 && page < this.pageCount) {
      this.showPage(page);
    } else {
      const ch = this.ch + direction;
      if (ch < 0 || ch >= this.book.chapters.length) return;
      this.turnPending = true;
      try { await this.goTo(ch, { page: direction > 0 ? 0 : 'last' }); }
      finally { this.turnPending = false; }
      if (this.ch !== ch || !this.wrap.isConnected) return;
    }
    if (!this.reducedMotionQuery?.matches && this.s.mode === 'paged') {
      this.pageMotion = this.activeStage?.animate([
        { translate: direction * 26 + 'px 0', opacity: .72 },
        { translate: '0 0', opacity: 1 },
      ], { duration: 185, easing: 'cubic-bezier(.2,.75,.25,1)' });
    }
  }
  next() {
    if (this.s.mode === 'scroll') {
      this.finishScrollZoom();
      this.pane.scrollBy({ top: this.pane.clientHeight * 0.9, behavior: 'smooth' });
      return;
    }
    return this.turnPage(1);
  }
  prev() {
    if (this.s.mode === 'scroll') {
      this.finishScrollZoom();
      this.pane.scrollBy({ top: -this.pane.clientHeight * 0.9, behavior: 'smooth' });
      return;
    }
    return this.turnPage(-1);
  }
  goToFraction(f) {
    const target = f * this.total;
    let ch = this.cum.findIndex((c, i) => target < c + this.lens[i]); if (ch < 0) ch = this.book.chapters.length - 1;
    this.goTo(ch, { off: Math.floor(target - this.cum[ch]) });
  }

  /* ============ positions (stable block + offset anchors) ============ */
  offsetOf(chEl, node, off) { const r = document.createRange(); r.setStart(chEl, 0); try { r.setEnd(node, off); } catch { return 0; } return r.toString().length; }
  rangeAt(chEl, start, end = start) {
    const w = document.createTreeWalker(chEl, NodeFilter.SHOW_TEXT); let n, pos = 0, r = document.createRange(), sSet = false;
    while ((n = w.nextNode())) {
      const len = n.data.length;
      if (!sSet && start <= pos + len) { r.setStart(n, Math.max(0, start - pos)); sSet = true; }
      if (sSet && end <= pos + len) { r.setEnd(n, Math.max(0, end - pos)); return r; }
      pos += len;
    }
    if (!sSet) { r.selectNodeContents(chEl); r.collapse(false); } else r.setEnd(chEl, chEl.childNodes.length);
    return r;
  }
  visiblePageRect() {
    const pane = this.pane.getBoundingClientRect();
    const box = (this.s.mode === 'paged' ? this.vp : this.scrollBounds)?.getBoundingClientRect?.() || pane;
    return {
      left: Math.max(pane.left, box.left), right: Math.min(pane.left + this.pane.clientWidth, box.right),
      top: Math.max(pane.top, box.top), bottom: Math.min(pane.top + this.pane.clientHeight, box.bottom),
    };
  }
  firstVisible() {
    const r = this.visiblePageRect();
    const xs = this.s.mode === 'paged' ? [r.left + 4, r.left + 30] : [(r.left + r.right) / 2, r.left + 10];
    for (let y = r.top + 6; y < r.bottom - 6; y += 14) for (const x of xs) {
      const cr = document.caretRangeFromPoint?.(x, y);
      if (cr && this.content.contains(cr.startContainer) && cr.startContainer.nodeType === 3) {
        const chEl = cr.startContainer.parentElement.closest('.bk-ch');
        if (chEl) return captureAnchor(chEl, +chEl.dataset.ch, cr.startContainer, cr.startOffset);
      }
    }
    return null;
  }
  captureReadingAnchor() {
    const v = this.firstVisible();
    if (v) return v;
    if (this.s.mode === 'paged') {
      const off = Math.floor((this.page / Math.max(1, this.pageCount)) * (this.lens[this.ch] || 1));
      return { ch: this.ch, block: null, offset: 0, off };
    }
    return { ch: this.ch, block: 0, offset: 0, off: 0 };
  }
  currentPos() {
    if (this.s.mode === 'paged' && this.readingAnchor) return this.readingAnchor;
    return this.captureReadingAnchor();
  }
  pageForElement(el) {
    if (!el || this.s.mode !== 'paged' || this.isFixedChapter()) return 0;
    const rects = el.getClientRects(); const rr = rects[0] || el.getBoundingClientRect();
    const scale = this.zoomCtrl?.rendered || 1;
    const step = this.geomState?.colStep || this.step || 1;
    const x = (rr.left - this.vp.getBoundingClientRect().left) / scale + this.vp.scrollLeft;
    return clamp(Math.floor((x + 2) / step), 0, this.pageCount - 1);
  }
  pageForOffset(off) {
    if (this.isFixedChapter()) return 0;
    const chEl = this.chapterEl(this.ch); if (!chEl || !off) return 0;
    const r = this.rangeAt(chEl, off, Math.min(off + 1, this.lens[this.ch]));
    const rect = r.getClientRects()[0] || r.getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) return Math.floor(off / this.lens[this.ch] * this.pageCount);
    const scale = this.zoomCtrl?.rendered || 1;
    const step = this.geomState?.colStep || this.step || 1;
    const x = (rect.left - this.vp.getBoundingClientRect().left) / scale + this.vp.scrollLeft;
    return clamp(Math.floor((x + 2) / step), 0, this.pageCount - 1);
  }
  scrollToOffset(ch, off) {
    const chEl = this.chapterEl(ch); if (!chEl) return;
    const paneTop = this.pane.getBoundingClientRect().top;
    this.pane.scrollTop += chEl.getBoundingClientRect().top - paneTop - 30;
    if (!off) return;
    const range = this.rangeAt(chEl, off, off + 1);
    const r = range.getClientRects()[0] || range.startContainer?.parentElement?.getBoundingClientRect();
    if (r && (r.width || r.height)) this.pane.scrollTop += r.top - paneTop - 40;
  }
  scrollChapterAt(top) {
    let lo = 0, hi = this.scrollChapters.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.scrollChapters[mid].getBoundingClientRect().bottom > top) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }
  onScrollMode() {
    if (this.scrollZoomMotion) return;
    cancelAnimationFrame(this.sraf);
    this.sraf = requestAnimationFrame(() => {
      if (this.scrollZoomMotion) return;
      const top = this.pane.getBoundingClientRect().top + 60;
      const list = this.scrollChapters;
      if (list?.length) {
        const found = this.scrollChapterAt(top);
        this.ch = found;
        const chEl = list[found];
        const cr = chEl.getBoundingClientRect();
        const fracInCh = cr.height > 1 ? clamp((top - cr.top) / cr.height, 0, 1) : 0;
        const estOff = Math.floor(fracInCh * (this.lens[found] || 0));
        const stats = estimateBookPageStats(this.lens, found, { mode: 'scroll', off: estOff });
        if (this.pageBtn) this.pageBtn.textContent = `${stats.currentPage} / ${stats.totalPages}`;
        const chTitle = this.tocTitleFor(found);
        this.showChapterTitle(chTitle);
      }
      clearTimeout(this.scrollSettleTimer);
      this.scrollSettleTimer = setTimeout(() => { this.scrollSettleTimer = 0; this.afterMove(); }, 180);
    });
  }
  afterMove({ preserveAnchor = false } = {}) {
    clearTimeout(this.mt);
    this.mt = setTimeout(() => {
      const pos = preserveAnchor && this.s.mode === 'paged' ? this.readingAnchor : this.captureReadingAnchor();
      if (!preserveAnchor || this.s.mode !== 'paged') this.readingAnchor = pos;
      this.data.pos = pos;
      this.save();
      const frac = (this.cum[pos.ch] + (pos.off || 0)) / this.total;
      this.ctx.saveProgress(frac);
      const chTitle = this.tocTitleFor(pos.ch);
      const left = Math.max(0, this.total - this.cum[pos.ch] - (pos.off || 0));
      const mins = Math.round(left / 5.5 / 230);
      const timeLeftLabel = mins > 0 ? `${mins >= 60 ? Math.floor(mins / 60) + ' h ' : ''}${mins % 60} min left in book` : 'Finished soon';
      const cols = this.isFixedChapter() ? 1 : (this.cols || 1);
      let pageLabel = 'Continuous scroll';
      if (this.s.mode === 'paged') {
        const endPage = Math.min(this.page + cols, this.pageCount);
        pageLabel = cols === 2 && endPage > this.page + 1
          ? `Pages ${this.page + 1}-${endPage} of ${this.pageCount} in chapter`
          : `Page ${this.page + 1} of ${this.pageCount} in chapter`;
      }
      const stats = estimateBookPageStats(this.lens, pos.ch, {
        mode: this.s.mode,
        page: this.page,
        pageCount: this.pageCount,
        cols,
        off: pos.off || 0,
      });
      if (this.pageBtn) {
        this.pageBtn.textContent = stats.currentEndPage > stats.currentPage
          ? `${stats.currentPage}–${stats.currentEndPage} / ${stats.totalPages}`
          : `${stats.currentPage} / ${stats.totalPages}`;
      }
      this.lastMoveInfo = { pos, frac, chTitle, pageLabel, timeLeftLabel, stats };
      this.renderBookInfoPop();
      const bm = this.bookmarkHere();
      this.flag.hidden = !bm; this.bmBtn.classList.toggle('on', !!bm);
      this.syncSidebarChapter(pos.ch);
      const curToc = $('.toc-item.on', this.ui.sidebar);
      if (curToc && !this.ui.sidebar.hidden && this.sbBody) {
        const br = this.sbBody.getBoundingClientRect(), tr = curToc.getBoundingClientRect(), pad = 8;
        if (tr.top < br.top + pad) this.sbBody.scrollTop -= br.top + pad - tr.top;
        else if (tr.bottom > br.bottom - pad) this.sbBody.scrollTop += tr.bottom - (br.bottom - pad);
      }
    }, 60);
  }
  buildHeaderInfoNodes() {
    if (!this.lastMoveInfo) return null;
    const { pos, frac, chTitle, pageLabel, timeLeftLabel, stats } = this.lastMoveInfo;
    const chLen = this.lens?.[pos.ch] || 0;
    const chWords = Math.max(1, Math.round(chLen / 5.5));
    const chMins = Math.max(1, Math.round(chWords / 230));
    const totalCh = this.book?.chapters?.length || 1;
    const pageSummary = stats.currentEndPage > stats.currentPage
      ? `Pages ${stats.currentPage}–${stats.currentEndPage} of ${stats.totalPages}`
      : `Page ${stats.currentPage} of ${stats.totalPages}`;
    const titleText = chTitle || this.book?.title || ('Chapter ' + (pos.ch + 1));
    return [
      h('div', { class: 'dock-info-title' }, titleText),
      this.book?.author ? h('div', { class: 'dock-info-sub' }, this.book.author) : null,
      h('div', { class: 'dock-info-row' }, h('span', {}, pageSummary), h('b', {}, `${(frac * 100).toFixed(1)}% read`)),
      h('div', { class: 'dock-info-row' }, h('span', {}, pageLabel), h('b', {}, `Ch. ends p. ${stats.chapterEndPage}`)),
      h('div', { class: 'dock-info-row' }, h('span', {}, timeLeftLabel), h('b', {}, `Ch ${pos.ch + 1}/${totalCh}`)),
      h('div', { class: 'dock-info-row' }, h('span', {}, `~${chWords.toLocaleString()} words (~${chMins} min)`)),
    ];
  }
  renderBookInfoPop() {
    if (!this.lastMoveInfo) return;
    this.showChapterTitle(this.lastMoveInfo.chTitle);
    this.headL.textContent = this.book?.title || this.ctx.name.replace(/\.[^.]+$/, '');
    this.headerHoverCard?.refresh();
  }
  showChapterTitle(chapter) {
    const label = (chapter || '').trim();
    const subtitle = label === this.ui.title.textContent.trim() ? '' : label;
    this.ctx.setSubtitle(subtitle);
    setSmoothText(this.headR, subtitle);
  }
  syncSidebarChapter(ch) {
    if (this.sbTab !== 'toc') return;
    const previous = $('.toc-item.on', this.sbBody);
    const current = $(`.toc-item[data-ch="${ch}"][data-first="1"]`, this.sbBody);
    if (previous !== current) previous?.classList.remove('on');
    if (current) {
      current.classList.add('on');
      expandTocAncestors(current);
    }
  }
  tocTitleFor(ch) {
    this.tocTitles ||= new Map();
    if (!this.tocTitles.has(ch)) {
      const t = this.book.toc.find(x => x.ch === ch) || this.book.toc.findLast(x => x.ch <= ch);
      this.tocTitles.set(ch, t?.title || this.book.chapters[ch]?.title || '');
    }
    return this.tocTitles.get(ch);
  }
  save() {
    clearTimeout(this.svt);
    this.svt = setTimeout(() => kvSet('book:' + this.ctx.id, { ...this.data, highlights: this.savedHighlights || this.data.highlights }), 400);
  }
  isDirty() { return this.highlightsDirty(); }
  highlightsDirty() {
    return JSON.stringify(this.data.highlights) !== JSON.stringify(this.savedHighlights);
  }
  commitHighlightChange() {
    this.hlHistory = this.hlHistory.slice(0, this.hlIndex + 1);
    this.hlHistory.push(this.data.highlights.map((h) => ({ ...h })));
    if (this.hlHistory.length > 50) {
      this.hlHistory.shift();
    } else {
      this.hlIndex++;
    }
    this.sidebarRefresh('hl');
    this.syncHighlightChrome();
  }
  undoHighlights() {
    if (this.hlIndex <= 0) return;
    this.hlIndex--;
    this.restoreHighlightSnapshot();
  }
  redoHighlights() {
    if (this.hlIndex >= this.hlHistory.length - 1) return;
    this.hlIndex++;
    this.restoreHighlightSnapshot();
  }
  restoreHighlightSnapshot() {
    this.data.highlights = this.hlHistory[this.hlIndex].map((h) => ({ ...h }));
    this.repaintHighlights();
    this.sidebarRefresh('hl');
    this.syncHighlightChrome();
  }
  repaintHighlights() {
    for (const m of $$('mark.bk-hl', this.wrap)) {
      const p = m.parentNode;
      while (m.firstChild) p.insertBefore(m.firstChild, m);
      m.remove();
      p?.normalize();
    }
    for (const el of $$('.bk-ch', this.wrap)) this.applyHighlights(el, +el.dataset.ch);
  }
  saveHighlights() {
    if (!this.highlightsDirty()) return;
    this.savedHighlights = this.data.highlights.map((h) => ({ ...h }));
    this.hlHistory = [this.data.highlights.map((h) => ({ ...h }))];
    this.hlIndex = 0;
    this.save();
    this.syncHighlightChrome();
    toast('Changes are saved', '', 1400);
  }
  syncHighlightChrome() {
    const dirty = this.highlightsDirty();
    const canUndo = this.hlIndex > 0;
    const canRedo = this.hlIndex < this.hlHistory.length - 1;
    const showEdits = dirty || canUndo || canRedo;
    for (const btn of [this.undoBtn, this.redoBtn, this.saveBtn]) if (btn) btn.hidden = !showEdits;
    if (this.undoBtn) this.undoBtn.disabled = !canUndo;
    if (this.redoBtn) this.redoBtn.disabled = !canRedo;
    if (this.saveBtn) this.saveBtn.disabled = !dirty;
    const savedIds = new Set((this.savedHighlights || []).map((h) => h.id));
    const hasSaved = this.data.highlights.some((h) => savedIds.has(h.id));
    if (this.eraseBtn) this.eraseBtn.hidden = !hasSaved;
    if (this.hlSep) this.hlSep.hidden = !showEdits && !hasSaved;
    if (!hasSaved && this.erasing) this.setErasing(false);
    else this.eraseBtn?.classList.toggle('on', !!this.erasing);
  }
  toggleErase() {
    if (this.eraseBtn?.hidden) return;
    this.setErasing(!this.erasing);
  }
  setErasing(on) {
    this.erasing = !!on;
    this.wrap?.classList.toggle('erasing', this.erasing);
    this.eraseBtn?.classList.toggle('on', this.erasing);
    this.eraseBtn?.setAttribute('aria-pressed', this.erasing ? 'true' : 'false');
    if (!this.erasing && this.eraseCursor) this.eraseCursor.hidden = true;
  }
  moveEraseCursor(e) {
    if (!this.erasing || !this.eraseCursor) return;
    const over = e.target?.closest?.('.book-viewport');
    if (!over || !this.wrap?.contains(over)) { this.eraseCursor.hidden = true; return; }
    this.eraseCursor.hidden = false;
    this.eraseCursor.style.transform = `translate3d(${e.clientX - 6}px, ${e.clientY - 17}px, 0)`;
  }
  eraseStroke(e) {
    if (e.target.closest('button, input, textarea, select, a')) return;
    e.preventDefault();
    e.stopPropagation();
    const removed = new Set();
    const hit = (ev) => {
      const mark = document.elementFromPoint(ev.clientX, ev.clientY)?.closest?.('mark.bk-hl');
      if (!mark || !this.wrap.contains(mark) || removed.has(mark.dataset.hl)) return;
      removed.add(mark.dataset.hl);
      this.unwrap(mark.dataset.hl);
    };
    hit(e);
    const move = (ev) => hit(ev);
    const up = () => {
      removeEventListener('pointermove', move, true);
      removeEventListener('pointerup', up, true);
      if (!removed.size) return;
      this.data.highlights = this.data.highlights.filter((h) => !removed.has(h.id));
      this.commitHighlightChange();
    };
    addEventListener('pointermove', move, true);
    addEventListener('pointerup', up, true);
  }

  /* ============ highlights ============ */
  applyHighlights(chEl, ch) {
    for (const hl of this.data.highlights.filter((x) => x.ch === ch)) this.wrapRange(chEl, hl);
  }
  wrapRange(chEl, hl) {
    const r = this.rangeAt(chEl, hl.start, hl.end);
    const nodes = []; const w = document.createTreeWalker(r.commonAncestorContainer.nodeType === 3 ? r.commonAncestorContainer.parentNode : r.commonAncestorContainer, NodeFilter.SHOW_TEXT);
    let n; while ((n = w.nextNode())) if (r.intersectsNode(n)) nodes.push(n);
    for (let node of nodes) {
      let s = node === r.startContainer ? r.startOffset : 0, e = node === r.endContainer ? r.endOffset : node.data.length;
      if (e <= s || !node.data.slice(s, e).trim() && nodes.length > 1) continue;
      if (e < node.data.length) node.splitText(e);
      if (s > 0) node = node.splitText(s);
      const m = h('mark', { class: 'bk-hl' + (hl.style === 'u' ? ' u' : '') + (hl.note ? ' has-note' : ''), 'data-hl': hl.id, title: hl.note || '' });
      m.style.setProperty('--hc', hexA(hl.color, 0.42)); m.style.setProperty('--hcs', hl.color);
      node.parentNode.insertBefore(m, node); m.append(node);
    }
  }
  unwrap(id) {
    for (const m of $$(`mark[data-hl="${id}"]`, this.content)) { const p = m.parentNode; while (m.firstChild) p.insertBefore(m.firstChild, m); m.remove(); p.normalize(); }
  }
  selectionOffsets() {
    const sel = getSelection(); if (!sel.rangeCount || sel.isCollapsed) return null;
    const r = sel.getRangeAt(0);
    const chEl = (r.startContainer.nodeType === 3 ? r.startContainer.parentElement : r.startContainer).closest('.bk-ch'); if (!chEl) return null;
    const endCh = (r.endContainer.nodeType === 3 ? r.endContainer.parentElement : r.endContainer).closest('.bk-ch');
    const start = this.offsetOf(chEl, r.startContainer, r.startOffset);
    const end = endCh === chEl ? this.offsetOf(chEl, r.endContainer, r.endOffset) : this.lens[+chEl.dataset.ch];
    return { ch: +chEl.dataset.ch, start, end, text: sel.toString(), chEl };
  }
  addHighlight(color = '#ffd400', style = 'hl', note = '') {
    const o = this.selectionOffsets(); if (!o || o.end <= o.start) return null;
    const hl = { id: uid(), ch: o.ch, start: o.start, end: o.end, text: o.text.trim().slice(0, 2000), color, style, note, created: Date.now() };
    this.data.highlights.push(hl); this.commitHighlightChange();
    this.wrapRange(o.chEl, hl);
    getSelection().removeAllRanges(); window.InkLookup.hideBubble();
    this.sidebarRefresh('hl');
    return hl;
  }
  async editNote(hl) {
    const v = await prompt('Note', hl.note || '', { multiline: true, placeholder: 'Write your thoughts…' });
    if (v == null) return;
    hl.note = v; this.unwrap(hl.id); const el = this.chapterEl(hl.ch); if (el) this.wrapRange(el, hl); this.commitHighlightChange();
    this.sidebarRefresh('hl');
  }
  removeHighlight(id) { this.data.highlights = this.data.highlights.filter((x) => x.id !== id); this.unwrap(id); this.commitHighlightChange(); }

  onContext(e) {
    if (e.target.closest?.('input, textarea, select, [contenteditable=true]')) return;
    // Never show the default browser context menu when right-clicking on the reader page.
    e.preventDefault();
    clearTimeout(this.selBubbleTimer);
    this.selBubbleTimer = 0;
    window.InkLookup.hideBubble();
    if (!this.content?.contains(e.target)) {
      hideMenu();
      return;
    }

    const scale = this.s.mode === 'paged' ? (this.renderedStageZoom || 1) : (this.scrollZoom || 1);
    const groups = [];

    const text = getSelection().toString().trim();
    if (text && getSelection().rangeCount && this.content.contains(getSelection().anchorNode)) {
      const rect = getSelection().getRangeAt(0).getBoundingClientRect();
      groups.push(selectionMenu(text, rect, [
        { colors: HL_COLORS, run: (c) => this.addHighlight(c) },
        { icon: 'underline', label: 'Underline', run: () => this.addHighlight('#e5484d', 'u') },
        { icon: 'note', label: 'Highlight + note…', run: () => { const hl = this.addHighlight('#ffd400'); if (hl) this.editNote(hl); } },
        { icon: 'play', label: 'Read aloud from here', run: () => this.listen(e.target) },
      ]));
    } else {
      const mark = e.target.closest('mark.bk-hl');
      if (mark) {
        const items = this.markMenuItems(mark);
        if (items.length) groups.push(items);
      }
    }

    let svgEl = e.target.closest('svg');
    while (svgEl?.parentElement?.closest?.('svg') && this.content.contains(svgEl.parentElement.closest('svg'))) {
      svgEl = svgEl.parentElement.closest('svg');
    }
    if (svgEl && this.content.contains(svgEl)) {
      groups.push(svgMenuItems(svgEl, { scale }));
    } else {
      const imgEl = e.target.closest('img');
      if (imgEl && this.content.contains(imgEl)) {
        groups.push(imgMenuItems(imgEl));
      }
    }

    const linkEl = e.target.closest('a');
    if (linkEl && this.content.contains(linkEl)) {
      const linkItems = linkMenuItems(linkEl, {
        onOpen: () => this.references?.openElement(linkEl, false),
        onOpenNewTab: () => this.references?.openElement(linkEl, true),
      });
      if (linkItems.length) groups.push(linkItems);
    }

    const tableEl = e.target.closest('table');
    if (tableEl && this.content.contains(tableEl)) {
      groups.push(tableMenuItems(tableEl, { scale }));
    }

    const menuItems = [];
    for (const g of groups) {
      if (!g.length) continue;
      if (menuItems.length) menuItems.push('-');
      menuItems.push(...g);
    }

    if (!menuItems.length) {
      hideMenu();
      return;
    }
    showMenu(e.clientX, e.clientY, menuItems);
  }
  markMenuItems(mark) {
    const hl = this.data.highlights.find((x) => x.id === mark.dataset.hl);
    if (!hl) return [];
    return [
      { colors: HL_COLORS, run: (c) => { hl.color = c; this.unwrap(hl.id); this.wrapRange(this.chapterEl(hl.ch), hl); this.commitHighlightChange(); } },
      { icon: 'note', label: hl.note ? 'Edit note' : 'Add note', run: () => this.editNote(hl) },
      { icon: 'copy', label: 'Copy text', run: () => navigator.clipboard.writeText(hl.text) },
      { icon: 'speak', label: 'Read aloud', run: () => TTS.speakText(hl.text) },
      { icon: 'globe', label: 'Translate', run: () => window.InkLookup.show({ mode: 'translate', text: hl.text, rect: mark.getBoundingClientRect() }) },
      '-', { icon: 'trash', label: 'Remove highlight', run: () => this.removeHighlight(hl.id) },
    ];
  }
  markMenu(e, mark) {
    const items = this.markMenuItems(mark);
    if (items.length) showMenu(e.clientX, e.clientY, items);
  }

  onContentClick(e) {
    if (this.erasing) return;
    const mark = e.target.closest('mark.bk-hl');
    if (mark && getSelection().isCollapsed) { this.markMenu(e, mark); return; }
    this.references?.handleClick(e);
  }

  /* ============ bookmarks ============ */
  /** pageForOffset, remembered until the layout changes (it walks the chapter's text, so it is slow with many bookmarks). */
  cachedPage(off) {
    if (this.pageCacheVer !== this.layoutVer || this.pageCacheCh !== this.ch) { this.pageCache = new Map(); this.pageCacheVer = this.layoutVer; this.pageCacheCh = this.ch; }
    if (!this.pageCache.has(off)) this.pageCache.set(off, this.pageForOffset(off));
    return this.pageCache.get(off);
  }
  bookmarkHere() {
    const pos = this.data.pos; if (!pos) return null;
    if (this.s.mode === 'paged') {
      const cols = this.isFixedChapter() ? 1 : (this.cols || 1);
      return this.data.bookmarks.find((b) => b.ch === this.ch && Math.floor(this.cachedPage(b.off) / cols) === Math.floor(this.page / cols));
    }
    return this.data.bookmarks.find((b) => b.ch === pos.ch && Math.abs(b.off - pos.off) < 400);
  }
  toggleBookmark() {
    const ex = this.bookmarkHere();
    if (ex) { this.data.bookmarks = this.data.bookmarks.filter((b) => b !== ex); toast('Bookmark removed', '', 1200); }
    else {
      const pos = this.currentPos();
      const snippet = this.book.chapters[pos.ch].text.slice(pos.off, pos.off + 140).trim().replace(/\s+/g, ' ');
      this.data.bookmarks.push({ id: uid(), ch: pos.ch, off: pos.off, text: snippet, created: Date.now() });
      toast('Page bookmarked', '', 1200);
    }
    this.save(); this.afterMove(); this.sidebarRefresh('bm');
  }

  /* ============ listen (TTS) ============ */
  async listen(fromEl, startPaused = true) {
    if (!this.wrap.isConnected) return;
    const chEl = this.chapterEl(this.ch) || this.content;
    const blocks = $$('p, h1, h2, h3, h4, h5, h6, li, blockquote, .v, td, dd, dt, figcaption', chEl).filter((b) => !b.closest('footer, [role="contentinfo"]') && !b.querySelector('p, li, h1, h2, h3, h4, blockquote') && b.textContent.trim());
    let start = 0;
    if (fromEl) { const b = fromEl.closest?.('p, h1, h2, h3, h4, h5, h6, li, blockquote, .v, td'); const i = blocks.indexOf(b); if (i >= 0) start = i; }
    else {
      const vr = this.visiblePageRect();
      const i = blocks.findIndex((b) => { const r = b.getBoundingClientRect(); return r.right > vr.left + 2 && r.left < vr.right && r.bottom > vr.top + 2 && r.top < vr.bottom; });
      if (i >= 0) start = i;
    }
    const items = blocks.slice(start).map((el) => ({
      text: el.textContent.replace(/\s+/g, ' ').trim(),
      el,
      block: el.getAttribute('data-bk-block'),
    }));
    if (!items.length) { if (this.ch < this.book.chapters.length - 1) { await this.goTo(this.ch + 1); return this.listen(undefined, startPaused); } return; }
    TTS.play(items, {
      label: this.tocTitleFor(this.ch),
      source: it => it.el.isConnected ? it.el : this.content.querySelector('[data-bk-block="' + it.block + '"]'),
      startPaused,
      onWord: word => {
        if (this.s.mode !== 'paged') return;
        const page = this.pageForElement(word), cols = this.cols || 1;
        if (Math.floor(page / cols) !== Math.floor(this.page / cols)) this.showPage(page);
      },
      onItem: (it) => {
        if (this.s.mode === 'paged' && globalThis.CSS?.highlights) return;
        const el = it.el.isConnected ? it.el : (it.block != null ? this.content.querySelector(`[data-bk-block="${it.block}"]`) : null);
        if (!el) return;
        if (this.s.mode === 'paged') { const p = this.pageForElement(el); if (Math.floor(p / (this.cols || 1)) !== Math.floor(this.page / (this.cols || 1))) this.showPage(p); }
        else { const r = el.getBoundingClientRect(), v = this.visiblePageRect(); if (r.top < v.top || r.bottom > v.bottom) el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' }); }
      },
      onEnd: async () => { if (this.ch < this.book.chapters.length - 1) { await this.goTo(this.ch + 1, { page: 0 }); this.listen(undefined, false); } },
    });
  }

  /* ============ search ============ */
  openSearch() { this.ctx.toggleSidebar(true); this.showSidebarTab('search'); $('#bk-search')?.focus(); }
  toggleSearch() {
    const sb = $('#sidebar');
    const isOpen = Boolean(sb && !sb.hidden && !sb.classList.contains('collapsed'));
    if (isOpen && this.sbTab === 'search') {
      this.ctx.toggleSidebar(false);
      return;
    }
    this.openSearch();
  }
  runSearch(q) {
    const res = []; const needle = q.toLowerCase();
    if (needle.length >= 2) this.book.chapters.forEach((c, ch) => {
      const low = c.text.toLowerCase(); let p = 0;
      while ((p = low.indexOf(needle, p)) >= 0 && res.length < 1000) { res.push({ ch, off: p, snippet: c.text.slice(Math.max(0, p - 50), p + needle.length + 70).replace(/\s+/g, ' '), at: Math.min(50, p) }); p += needle.length; }
    });
    const restore = document.activeElement?.id === 'bk-search';
    this.searchState = { q, results: res, cur: -1 };
    this.sidebarRefresh('search');
    if (restore) $('#bk-search')?.focus();
  }
  stepFind(dir) {
    const R = this.searchState.results;
    if (!R.length) return;
    const cur = (this.searchState.cur ?? -1) + dir;
    if (cur < 0 || cur >= R.length) return;
    this.searchState.cur = cur;
    this.showResult(R[cur]);
    $$('.search-res', this.sbBody).forEach((el, i) => el.classList.toggle('on', i === cur));
    revealFindResult(this.sbBody, cur);
    paintFindSteps(this.sbBody, cur, R.length);
  }
  async showResult(r) {
    $$('mark.bk-find', this.content).forEach((m) => { const p = m.parentNode; while (m.firstChild) p.insertBefore(m.firstChild, m); m.remove(); p.normalize(); });
    await this.goTo(r.ch, { off: r.off });
    const chEl = this.chapterEl(r.ch);
    const range = this.rangeAt(chEl, r.off, r.off + this.searchState.q.length);
    try { const m = h('mark', { class: 'bk-find' }); range.surroundContents(m);
      if (this.s.mode === 'paged') this.showPage(this.pageForElement(m)); else m.scrollIntoView({ block: 'center' });
      setTimeout(() => { if (m.isConnected) { const p = m.parentNode; while (m.firstChild) p.insertBefore(m.firstChild, m); m.remove(); p.normalize(); } }, 4000);
    } catch { /* range spans elements */ }
  }

  /* ============ sidebar ============ */
  buildSidebar() {
    const sb = this.ui.sidebarContent; sb.innerHTML = '';
    this.sbPanels = new Map();
    this.sbTabs = h('div', { class: 'sb-tabs' });
    for (const [id, ic, l] of [['toc', 'toc', 'Contents'], ['bm', 'bookmark', 'Bookmarks'], ['hl', 'highlight', 'Notes'], ['search', 'search', 'Search']])
      this.sbTabs.append(h('button', { class: 'sb-tab', 'data-t': id, onclick: () => this.showSidebarTab(id), html: icon(ic) + l }));
    this.sbBody = h('div', { class: 'sb-body' }); this.sbFoot = h('div', { class: 'sb-actions', hidden: true });
    sb.append(this.sbTabs, this.sbBody, this.sbFoot);
    this.sidebarRefresh();
    this.ctx.toggleSidebar(false);
  }
  showSidebarTab(tab) {
    if (tab === this.sbTab) return;
    this.sbTab = tab;
    const panel = this.sbPanels.get(tab);
    if (!panel) return this.sidebarRefresh();
    this.sbBody.replaceWith(panel.body);
    this.sbFoot.replaceWith(panel.foot);
    this.sbBody = panel.body;
    this.sbFoot = panel.foot;
    this.updateSidebarTabs();
    this.syncSidebarChapter(this.ch);
  }
  updateSidebarTabs() {
    for (const button of this.sbTabs.children) {
      const active = button.dataset.t === this.sbTab;
      button.classList.toggle('on', active);
      button.setAttribute('aria-pressed', String(active));
    }
  }
  sidebarRefresh(only) {
    this.sbPanels.delete(only || this.sbTab);
    if (only && only !== this.sbTab) return;
    this.updateSidebarTabs();
    const B = h('div', { class: 'sb-body' });
    const foot = h('div', { class: 'sb-actions', hidden: true });
    this.sbBody.replaceWith(B);
    this.sbFoot.replaceWith(foot);
    this.sbBody = B;
    this.sbFoot = foot;
    this.sbPanels.set(this.sbTab, { body: B, foot });
    if (this.sbTab === 'toc') {
      const sub = this.book.author ? h('div', { class: 'doc-meta-sub hint' }, h('span', {}, this.book.author)) : null;
      B.append(h('div', { class: 'doc-meta' },
        this.book.cover ? h('img', { class: 'doc-meta-cover', src: this.book.cover, alt: '' }) : null,
        h('div', { class: 'doc-meta-text' }, h('div', { class: 'doc-meta-title' }, this.book.title || this.ctx.name), sub)));
      const seen = new Set();
      const chPages = estimateChapterStartPages(this.lens);
      const nested = nestFlatToc(this.book.toc, (t) => t?.level || 0);
      B.append(renderTocTree(nested, {
        ariaLabel: 'Table of contents',
        getTitle: (n) => n.item.title,
        getExtra: (n) => h('span', { class: 'pg' }, String(chPages[n.item.ch] ?? (n.item.ch + 1))),
        getAttrs: (n) => {
          const t = n.item;
          const first = !seen.has(t.ch);
          seen.add(t.ch);
          return { 'data-ch': t.ch, 'data-first': first ? '1' : '0' };
        },
        onSelect: (n) => {
          const t = n.item;
          this.goTo(t.ch, t.anchor ? { anchor: t.anchor } : {});
        },
      }));
      this.syncSidebarChapter(this.ch);
    } else if (this.sbTab === 'bm') {
      const list = [...this.data.bookmarks].sort((a, b) => a.ch - b.ch || a.off - b.off);
      if (!list.length) B.innerHTML = '<div class="sb-empty">No bookmarks yet.<br>Press <b>B</b> or the bookmark button to save your place.</div>';
      for (const b of list) B.append(h('div', { class: 'list-item', onclick: () => this.goTo(b.ch, { off: b.off }) },
        h('div', { class: 'meta' }, h('span', {}, this.tocTitleFor(b.ch)), h('span', {}, new Date(b.created).toLocaleDateString())),
        h('div', { class: 'quote', style: '--c:var(--danger)' }, b.text + '…'),
        h('button', { class: 'ib del', html: icon('trash'), onclick: (e) => { e.stopPropagation(); this.data.bookmarks = this.data.bookmarks.filter((x) => x !== b); this.save(); this.afterMove(); this.sidebarRefresh(); } })));
    } else if (this.sbTab === 'hl') {
      const list = [...this.data.highlights].sort((a, b) => a.ch - b.ch || a.start - b.start);
      if (!list.length) B.innerHTML = '<div class="sb-empty">Select text and pick a color to highlight.<br>Right-click a highlight to add a note.</div>';
      for (const hl of list) B.append(h('div', { class: 'list-item', onclick: () => this.goTo(hl.ch, { off: hl.start }) },
        h('div', { class: 'meta' }, h('span', {}, this.tocTitleFor(hl.ch)), h('span', {}, new Date(hl.created).toLocaleDateString())),
        h('div', { class: 'quote', style: `--c:${hl.color}` }, hl.text),
        hl.note ? h('div', { class: 'note' }, hl.note) : null,
        h('button', { class: 'ib del', html: icon('trash'), onclick: (e) => { e.stopPropagation(); this.removeHighlight(hl.id); } })));
      if (list.length) { this.sbFoot.hidden = false; this.sbFoot.append(h('button', { class: 'btn', onclick: () => this.exportNotes(), html: icon('download') + 'Export highlights (.md)' })); }
    } else {
      const R = this.searchState.results;
      const pin = h('div', { class: 'find-pin' });
      pin.append(findBar({
        id: 'bk-search',
        value: this.searchState.q,
        onClear: () => this.runSearch(''),
        onSubmit: (query, shift) => {
          if (query !== this.searchState.q) this.runSearch(query);
          else this.stepFind(shift ? -1 : 1);
        },
        onPrev: () => this.stepFind(-1),
        onNext: () => this.stepFind(1),
      }));
      if (this.searchState.q) pin.append(h('div', { class: 'hint find-count' }, R.length ? `${R.length}${R.length >= 1000 ? '+' : ''} results` : 'No results'));
      B.append(pin);
      const cur = this.searchState.cur ?? -1;
      const ql = this.searchState.q.length;
      const list = h('div', { class: 'find-list' });
      R.slice(0, 400).forEach((r, i) => list.append(h('div', { class: 'search-res' + (i === cur ? ' on' : ''), onclick: () => { this.searchState.cur = i; this.showResult(r); $$('.search-res', B).forEach((el, j) => el.classList.toggle('on', j === i)); paintFindSteps(B, i, R.length); }, html: `<div class="meta">${esc(this.tocTitleFor(r.ch))}</div>…${esc(r.snippet.slice(0, r.at))}<mark>${esc(r.snippet.slice(r.at, r.at + ql))}</mark>${esc(r.snippet.slice(r.at + ql))}…` })));
      B.append(list);
      paintFindSteps(B, cur, R.length);
    }
    this.syncSidebarChapter(this.ch);
  }
  exportNotes() {
    let md = `# ${this.book.title || this.ctx.name}\n${this.book.author ? '*' + this.book.author + '*\n' : ''}\n`;
    let last = -1;
    for (const hl of [...this.data.highlights].sort((a, b) => a.ch - b.ch || a.start - b.start)) {
      if (hl.ch !== last) { md += `\n## ${this.tocTitleFor(hl.ch)}\n\n`; last = hl.ch; }
      md += `> ${hl.text.replace(/\n+/g, ' ')}\n${hl.note ? '\n' + hl.note + '\n' : ''}\n`;
    }
    downloadBlob(new Blob([md], { type: 'text/markdown' }), (this.book.title || 'book') + ' - highlights.md');
  }

  closeSettingsPop({ restoreFocus = false } = {}) {
    this.settingsPopEl?.remove();
    this.settingsPopEl = null;
    this.popZoomSync = null;
    if (this.popClose) { removeEventListener('pointerdown', this.popClose); this.popClose = null; }
    if (this.popKey) { removeEventListener('keydown', this.popKey, true); this.popKey = null; }
    if (this.popResize) { removeEventListener('resize', this.popResize); this.popResize = null; }
    this.settingsBtn?.classList.remove('on');
    this.settingsBtn?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) this.settingsBtn?.focus?.({ preventScroll: true });
  }

  closeLayoutPop({ restoreFocus = false } = {}) {
    this.layoutPopEl?.remove();
    this.layoutPopEl = null;
    if (this.layoutClose) { removeEventListener('pointerdown', this.layoutClose); this.layoutClose = null; }
    if (this.layoutKey) { removeEventListener('keydown', this.layoutKey, true); this.layoutKey = null; }
    if (this.layoutResize) { removeEventListener('resize', this.layoutResize); this.layoutResize = null; }
    this.layoutBtn?.classList.remove('on');
    this.layoutBtn?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) this.layoutBtn?.focus?.({ preventScroll: true });
  }

  _buildPopControls(syncers) {
    const s = this.s;
    const pendingTimers = new Set();
    const clearPending = () => {
      for (const id of pendingTimers) clearTimeout(id);
      pendingTimers.clear();
    };
    const syncUi = () => { for (const fn of syncers) fn(); };

    const seg = (key, opts, label) => {
      const root = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label });
      const btns = [];
      for (const [v, html] of opts) {
        const b = h('button', {
          type: 'button',
          role: 'radio',
          'aria-checked': 'false',
          html,
          onclick: () => { this.setS({ [key]: v }); syncUi(); },
        });
        btns.push([v, b]);
        root.append(b);
      }
      syncers.push(() => {
        for (const [v, b] of btns) {
          const on = s[key] === v;
          b.classList.toggle('on', on);
          b.setAttribute('aria-checked', String(on));
        }
      });
      return root;
    };

    const sliderRow = (label, key, { min, max, step, fmt }) => {
      const valEl = h('span', { class: 'thick-num' }, fmt(s[key]));
      const input = h('input', { type: 'range', min, max, step, value: s[key], 'aria-label': label });
      let raf = 0;
      let inFlight = false;
      let queued = null;
      const flush = async (val) => {
        if (inFlight) { queued = val; return; }
        inFlight = true;
        try {
          await this.setS({ [key]: val });
          syncUi();
        } finally {
          inFlight = false;
          if (queued != null && queued !== val) {
            const nextVal = queued;
            queued = null;
            flush(nextVal);
          } else {
            queued = null;
          }
        }
      };
      const schedule = (raw, immediate) => {
        const val = +clamp(+raw, min, max).toFixed(2);
        s[key] = val;
        valEl.textContent = fmt(val);
        if (immediate) {
          if (raf) { cancelAnimationFrame(raf); raf = 0; }
          flush(val);
          return;
        }
        if (raf) return;
        raf = requestAnimationFrame(() => {
          raf = 0;
          flush(s[key]);
        });
      };
      input.oninput = () => schedule(input.value, false);
      input.onchange = () => schedule(input.value, true);
      syncers.push(() => {
        input.value = s[key];
        valEl.textContent = fmt(s[key]);
      });
      return h('div', { class: 'tp-row' },
        h('span', { class: 'tool-name' }, label),
        h('div', { class: 'tool-ctrl' }, input, valEl));
    };

    const switchRow = (title, desc, key) => {
      const btn = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-checked': String(!!s[key]), 'aria-label': title });
      const toggle = () => {
        this.setS({ [key]: !s[key] });
        syncUi();
      };
      btn.onclick = (e) => { e.stopPropagation(); toggle(); };
      const row = h('label', { class: 'pf-row', title: desc || title, onclick: (e) => { e.preventDefault(); toggle(); } },
        h('span', {}, title),
        btn);
      syncers.push(() => {
        const on = !!s[key];
        btn.classList.toggle('on', on);
        btn.setAttribute('aria-checked', String(on));
      });
      return row;
    };

    return { seg, sliderRow, switchRow, syncUi, clearPending, pendingTimers };
  }

  /* ============ Appearance popover (top-right, #propbar.pop style) ============ */
  settingsPop() {
    if (this.settingsPopEl?.isConnected) {
      this.closeSettingsPop();
      return;
    }
    this.closeLayoutPop();
    this.closeSettingsPop();
    this.settingsBtn?.classList.add('on');
    this.settingsBtn?.setAttribute('aria-expanded', 'true');

    const s = this.s;
    const syncers = [];
    const { seg, sliderRow, syncUi, clearPending, pendingTimers } = this._buildPopControls(syncers);

    const pop = h('section', { class: 'tool-pop bk-settings-pop', role: 'dialog', 'aria-label': 'Appearance' });
    this.settingsPopEl = pop;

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
    const pageColorsSection = h('div', { class: 'menu-seg-wrap bk-page-colors-wrap' },
      h('div', { class: 'bk-page-colors-h' }, 'Page colors'),
      pageColorsRow,
      syncWrap);
    syncers.push(() => {
      const pageNow = window.InkChrome?.pageTheme?.() || 'adaptive';
      for (const [id, card] of themeBtns) {
        const on = id === pageNow;
        card.classList.toggle('on', on);
        card.setAttribute('aria-checked', String(on));
      }
      syncCheck.checked = !!window.InkChrome?.syncThemeWithPage?.();
    });

    const sizeOut = h('span', { class: 'thick-num' });
    const sizeRange = h('input', { type: 'range', min: 12, max: 40, step: 1, value: s.size, 'aria-label': 'Text size' });
    const sizeDown = h('button', {
      type: 'button',
      class: 'ib',
      title: 'Decrease text size',
      'aria-label': 'Decrease text size',
      html: '<span class="tf-aa"><span class="tf-a-sm">A</span><span class="tf-sign">−</span></span>',
      onclick: () => { clearPending(); this.setS({ size: clamp(s.size - 1, 12, 40) }); syncUi(); },
    });
    const sizeUp = h('button', {
      type: 'button',
      class: 'ib',
      title: 'Increase text size',
      'aria-label': 'Increase text size',
      html: '<span class="tf-aa"><span class="tf-a-lg">A</span><span class="tf-sign">+</span></span>',
      onclick: () => { clearPending(); this.setS({ size: clamp(s.size + 1, 12, 40) }); syncUi(); },
    });
    let sizeTimer = 0;
    sizeRange.oninput = () => {
      const val = clamp(+sizeRange.value, 12, 40);
      sizeOut.textContent = (Math.round(val * 10) / 10) + ' px';
      sizeDown.disabled = val <= 12;
      sizeUp.disabled = val >= 40;
      clearTimeout(sizeTimer);
      if (sizeTimer) pendingTimers.delete(sizeTimer);
      s.size = val;
      sizeTimer = setTimeout(() => {
        pendingTimers.delete(sizeTimer);
        this.setS({ size: val });
        syncUi();
      }, 60);
      pendingTimers.add(sizeTimer);
    };
    sizeRange.onchange = () => {
      clearTimeout(sizeTimer);
      if (sizeTimer) pendingTimers.delete(sizeTimer);
      const val = clamp(+sizeRange.value, 12, 40);
      this.setS({ size: val });
      syncUi();
    };
    syncers.push(() => {
      const val = clamp(s.size, 12, 40);
      sizeRange.value = val;
      sizeOut.textContent = (Math.round(val * 10) / 10) + ' px';
      sizeDown.disabled = val <= 12;
      sizeUp.disabled = val >= 40;
    });

    const fontSel = h('select', { class: 'sel tp-font', 'aria-label': 'Typeface' });
    const readerGrp = h('optgroup', { label: 'Reader fonts' });
    for (const [v, l] of FONTS) readerGrp.append(h('option', { value: v, selected: s.font === v }, l));
    fontSel.append(readerGrp);
    const fillBookFonts = (list) => {
      fontSel.querySelector('optgroup[data-sys]')?.remove();
      const sysGrp = h('optgroup', { label: 'System fonts', 'data-sys': '1' });
      for (const f of list) {
        const val = `"${f.replace(/"/g, '')}", "Iskoola Potha", sans-serif`;
        const opt = h('option', { value: val, selected: s.font === val }, f);
        if (!SYMBOL_FONT_RE.test(f)) opt.style.fontFamily = `"${f.replace(/"/g, '')}", sans-serif`;
        sysGrp.append(opt);
      }
      if (sysGrp.children.length) fontSel.append(sysGrp);
      fontSel.value = s.font;
    };
    const sysList = cachedSystemFonts();
    if (sysList) fillBookFonts(sysList);
    else getSystemFonts().then((list) => { if (fontSel.isConnected) fillBookFonts(list); });
    fontSel.onchange = () => { this.setS({ font: fontSel.value }); syncUi(); };
    syncers.push(() => {
      fontSel.value = s.font;
      fontSel.style.fontFamily = s.font;
    });

    const zoomOutBtn = ib('zoom-out', 'Zoom out (Ctrl+-)', () => {
      if (this.s.mode === 'scroll') this.scrollZoomTo((this.scrollZoomMotion?.target ?? this.scrollZoom) / 1.1);
      else this.stepZoom(-1);
      syncZoomRow();
    });
    const zoomValBtn = h('button', { type: 'button', class: 'zoom-val', title: 'Zoom presets', onclick: (e) => this.zoomMenu(e) }, '100%');
    const zoomInBtn = ib('zoom-in', 'Zoom in (Ctrl+=)', () => {
      if (this.s.mode === 'scroll') this.scrollZoomTo((this.scrollZoomMotion?.target ?? this.scrollZoom) * 1.1);
      else this.stepZoom(1);
      syncZoomRow();
    });
    const fitWBtn = ib('fit-w', 'Fit width', () => { this.chooseFit('width'); syncZoomRow(); });
    const fitPBtn = ib('fit-p', 'Fit page', () => { this.chooseFit('page'); syncZoomRow(); });
    const fitGroup = h('div', { class: 'group tp-fit-group' }, fitWBtn, fitPBtn);
    const resetScrollBtn = h('button', { type: 'button', class: 'btn tp-zoom-reset', onclick: () => { this.scrollZoomTo(1); syncZoomRow(); } }, 'Reset');
    const syncZoomRow = (snapArg) => {
      if (this.s.mode === 'paged') {
        const snap = snapArg || this.zoomCtrl?.snapshot();
        if (snap) {
          zoomValBtn.textContent = snap.displayPercent;
          fitWBtn.classList.toggle('on', snap.fitMode === 'width');
          fitPBtn.classList.toggle('on', snap.fitMode === 'page');
        }
        fitGroup.hidden = false;
        resetScrollBtn.hidden = true;
      } else {
        const z = this.scrollZoomMotion?.target ?? this.scrollZoom ?? 1;
        zoomValBtn.textContent = Math.round(z * 100) + '%';
        fitGroup.hidden = true;
        resetScrollBtn.hidden = false;
      }
    };
    this.popZoomSync = (snap) => { if (pop.isConnected) syncZoomRow(snap); };
    syncers.push(() => syncZoomRow());

    const scrollArea = h('div', { class: 'tool-pop-scroll' },
      pageColorsSection,
      h('hr'),
      h('div', { class: 'tp-row' }, h('span', { class: 'tool-name' }, 'Zoom'),
        h('div', { class: 'tp-zoom-ctrl' },
          h('div', { class: 'group' }, zoomOutBtn, zoomValBtn, zoomInBtn),
          fitGroup,
          resetScrollBtn)),
      h('div', { class: 'tp-row' }, h('span', { class: 'tool-name' }, 'Size'),
        h('div', { class: 'tp-size-ctrl' },
          h('div', { class: 'group' }, sizeDown, sizeUp),
          sizeRange,
          sizeOut)),
      h('div', { class: 'tp-row' }, h('span', { class: 'tool-name' }, 'Font'), fontSel, fontAccessButton(fontSel, fillBookFonts)),
      sliderRow('Spacing', 'lh', { min: 1.1, max: 2.4, step: 0.05, fmt: (v) => v.toFixed(2) }),
      h('hr'),
      h('div', { class: 'tp-row' }, h('span', { class: 'tool-name' }, 'Align'),
        seg('align', [['justify', 'Justify'], ['left', 'Left']], 'Alignment')),
      h('div', { class: 'tp-row' }, h('span', { class: 'tool-name' }, 'Paragraph'),
        seg('indent', [[false, 'Spaced'], [true, 'Indent']], 'Paragraphs')));

    const actions = h('div', { class: 'pop-actions' },
      h('button', {
        type: 'button',
        class: 'btn ghost mini',
        onclick: () => {
          clearPending();
          this.setS({ font: DEF.font, size: DEF.size, lh: DEF.lh, align: DEF.align, indent: DEF.indent });
          syncUi();
          toast('Reset appearance', '', 1200);
        },
      }, 'Reset'));

    pop.append(scrollArea, actions);
    syncUi();

    pop.onpointerdown = (e) => e.stopPropagation();
    document.body.append(pop);
    placeAnchoredPop(pop, this.settingsBtn);

    const close = (e) => {
      if (pop.contains(e.target) || this.settingsBtn?.contains(e.target) || e.target?.closest?.('.bk-zoom-menu, .menu')) return;
      this.closeSettingsPop();
    };
    const onKey = (e) => {
      if (e.key !== 'Escape' || !pop.isConnected) return;
      e.preventDefault();
      e.stopPropagation();
      this.closeSettingsPop({ restoreFocus: true });
    };
    const onResize = () => placeAnchoredPop(pop, this.settingsBtn);
    this.popClose = close;
    this.popKey = onKey;
    this.popResize = onResize;
    addEventListener('keydown', onKey, true);
    addEventListener('resize', onResize);
    setTimeout(() => { if (this.popClose === close && pop.isConnected) addEventListener('pointerdown', close); }, 0);
  }

  /* ============ Page setup popover (top-right, #propbar.pop style) ============ */
  layoutPop() {
    if (this.layoutPopEl?.isConnected) {
      this.closeLayoutPop();
      return;
    }
    this.closeSettingsPop();
    this.closeLayoutPop();
    this.layoutBtn?.classList.add('on');
    this.layoutBtn?.setAttribute('aria-expanded', 'true');

    const s = this.s;
    const syncers = [];
    const { seg, sliderRow, switchRow, syncUi, clearPending } = this._buildPopControls(syncers);

    const pop = h('section', { class: 'tool-pop bk-layout-pop', role: 'dialog', 'aria-label': 'Page setup' });
    this.layoutPopEl = pop;

    const pagedOnly = h('div', { class: 'tp-group' },
      h('div', { class: 'tp-row' },
        h('span', { class: 'tool-name' }, 'Columns'),
        seg('cols', [['auto', 'Auto'], ['1', 'One'], ['2', 'Two']], 'Columns')),
      sliderRow('Side margin', 'marginX', { min: 8, max: 200, step: 8, fmt: (v) => v + ' px' }),
      sliderRow('Top margin', 'marginY', { min: 8, max: 160, step: 4, fmt: (v) => v + ' px' }),
      sliderRow('Line width', 'maxLinePt', { min: 360, max: 1080, step: 20, fmt: (v) => v + ' pt' }),
      h('hr'),
      switchRow('Book layout', 'Lean columns slightly toward spine', 'bookLayout'));

    const scrollOnly = h('div', { class: 'tp-group' },
      sliderRow('Side margin', 'margin', { min: 8, max: 200, step: 8, fmt: (v) => v + ' px' }));

    let lastMode = s.mode;
    syncers.push(() => {
      pagedOnly.hidden = s.mode !== 'paged';
      scrollOnly.hidden = s.mode !== 'scroll';
      if (lastMode !== s.mode && pop.isConnected) {
        lastMode = s.mode;
        placeAnchoredPop(pop, this.layoutBtn);
      }
    });

    const scrollArea = h('div', { class: 'tool-pop-scroll' },
      h('div', { class: 'tp-row' },
        h('span', { class: 'tool-name' }, 'Mode'),
        seg('mode', [['paged', 'Pages'], ['scroll', 'Scroll']], 'Reading mode')),
      h('hr'),
      pagedOnly,
      scrollOnly,
      this.book.hasPublisherCss ? switchRow('Book styles', 'Use book’s embedded CSS', 'pub') : null);

    const actions = h('div', { class: 'pop-actions' },
      h('button', {
        type: 'button',
        class: 'btn ghost mini',
        onclick: () => {
          clearPending();
          this.setS({
            mode: DEF.mode,
            cols: DEF.cols,
            margin: DEF.margin,
            marginX: DEF.marginX,
            marginY: DEF.marginY,
            maxLinePt: DEF.maxLinePt,
            bookLayout: DEF.bookLayout,
            pub: DEF.pub,
          });
          syncUi();
          toast('Reset page setup', '', 1200);
        },
      }, 'Reset'));

    pop.append(scrollArea, actions);
    syncUi();

    pop.onpointerdown = (e) => e.stopPropagation();
    document.body.append(pop);
    placeAnchoredPop(pop, this.layoutBtn);

    const close = (e) => {
      if (pop.contains(e.target) || this.layoutBtn?.contains(e.target)) return;
      this.closeLayoutPop();
    };
    const onKey = (e) => {
      if (e.key !== 'Escape' || !pop.isConnected) return;
      e.preventDefault();
      e.stopPropagation();
      this.closeLayoutPop({ restoreFocus: true });
    };
    const onResize = () => placeAnchoredPop(pop, this.layoutBtn);
    this.layoutClose = close;
    this.layoutKey = onKey;
    this.layoutResize = onResize;
    addEventListener('keydown', onKey, true);
    addEventListener('resize', onResize);
    setTimeout(() => { if (this.layoutClose === close && pop.isConnected) addEventListener('pointerdown', close); }, 0);
  }

  extraChromeMenuItems() {
    return [
      { heading: 'Document' },
      { icon: 'info', label: 'Document properties', run: () => this.properties() },
    ];
  }

  properties() {
    const { title, author, lang, chapters } = this.book;
    const details = this.book.properties || {
      title, author,
      description: [['Title', title], ['Author', author], ...(lang ? [['Language', lang]] : [])],
    };
    const item = { ...this.ctx.meta, cover: this.book.cover || this.ctx.meta.cover };
    return showDocumentProperties(item, () => ({
      ...details,
      advanced: [...(details.advanced || []), ['Chapters', chapters.length]],
    }));
  }

  onTheme() { /* CSS variables handle theme switching */ }
  // Keep the current spread visible while the sidebar moves. Resize once at rest.
  onSidebarToggle() {
    if (this.reducedMotionQuery?.matches || !this.wrap.isConnected) return;
    this.sidebarMoving = true;
    this.paginationSession?.cancelPendingResize();
    this.pane.style.width = this.pane.clientWidth + 'px';
    this.pane.style.left = '50%';
    this.pane.style.translate = '-50% 0';
  }
  onResize() {
    cancelAnimationFrame(this.rt);
    this.rt = requestAnimationFrame(() => {
      if (!this.wrap.isConnected) return;
      if (this.sidebarMoving) {
        this.sidebarMoving = false;
        Object.assign(this.pane.style, { width: '', left: '', translate: '' });
      }
      if (this.s.mode === 'paged') {
        this.schedulePagedResize();
      } else {
        this.finishScrollZoom();
        this.relayout();
      }
    });
  }
  async destroy() {
    const chromeBtn = $('#btn-chrome'); if (chromeBtn) chromeBtn.hidden = false;
    const fullBtn = $('#btn-full'); if (fullBtn) fullBtn.hidden = true;
    removeEventListener('keydown', this.onKey);
    removeEventListener('pointermove', this.onEraseMove, true);
    this.eraseCursor?.remove();
    if (this.onReducedMotionChange && this.reducedMotionQuery?.removeEventListener) {
      this.reducedMotionQuery.removeEventListener('change', this.onReducedMotionChange);
    }
    this.closeSettingsPop();
    this.closeLayoutPop();
    this.headerHoverCard?.destroy();
    clearTimeout(this.scrollSettleTimer);
    clearTimeout(this.sst); kvSet('bookSettings', this.s);
    clearTimeout(this.paneSaveTimer);
    clearTimeout(this.mt);
    clearTimeout(this.svt);
    cancelAnimationFrame(this.rt);
    this.zoomStageRect = null;
    this.lastLiveFrameAt = 0;
    this.clearZoomMotion();
    this.paginationSession?.destroy();
    this.workerClient?.terminate();
    this.references?.destroy();
    this.chapterObserver?.disconnect();
    this.pageResize?.disconnect();
    try {
      if (this.s.mode === 'paged') {
        this.persistPaneState();
        clearTimeout(this.paneSaveTimer);
        if (lastPaneState) kvSet('bookPaneState', lastPaneState);
      }
      this.data.pos = this.currentPos();
    } catch { /* ignore */ }
    await kvSet('book:' + this.ctx.id, { ...this.data, highlights: this.savedHighlights || this.data.highlights });
    for (const u of this.book?.urls || []) URL.revokeObjectURL(u);
    window.InkLookup.hideBubble();
  }
}

function hexA(hex, a) {
  const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})/i.exec(hex) || [0, 'ff', 'd4', '00'];
  return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})`;
}

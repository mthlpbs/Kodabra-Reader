// Reflowable eBook reader (EPUB, MOBI, FB2, TXT)
import { $, $$, h, icon, ib, esc, uid, clamp, toast, modal, prompt, showMenu, selectionMenu, HL_COLORS, TTS, speakButton, kvGet, kvSet, downloadBlob, getSystemFonts, cachedSystemFonts, SYMBOL_FONT_RE, PAGE_THEMES, startLens, formatIconUrl } from '../util.js';
import { parseEpub, parseMobi, parseFb2, parseTxt } from './parsers.js';
import { openWebPage, linksOpenInSheet } from '../web-search.js';

const GAP = 64;
const FONTS = [['Georgia, serif', 'Georgia'], ['"Palatino Linotype","Book Antiqua",Palatino,serif', 'Palatino'], ['"Iowan Old Style","Charter","Bitstream Charter",serif', 'Charter'],
  ['"Times New Roman",Times,serif', 'Times'], ['system-ui,"Segoe UI",Roboto,sans-serif', 'System Sans'], ['Verdana,Geneva,sans-serif', 'Verdana'],
  ['"Atkinson Hyperlegible",Arial,sans-serif', 'Arial / Atkinson'], ['"Cascadia Mono",Consolas,monospace', 'Monospace']];
const DEF = { font: FONTS[0][0], size: 19, lh: 1.65, margin: 56, align: 'justify', mode: 'paged', cols: 'auto', pub: true, indent: false };

export async function open(ctx) { const r = new BookReader(ctx); await r.init(); return r; }

class BookReader {
  constructor(ctx) { this.ctx = ctx; this.ui = ctx.ui; this.page = 0; this.pageCount = 1; this.ch = 0; this.sbTab = 'toc'; this.searchState = { q: '', results: [] }; }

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
    this.s = { ...DEF, ...((await kvGet('bookSettings')) || {}) };
    this.data = { pos: { ch: 0, off: 0 }, bookmarks: [], highlights: [], ...((await kvGet('book:' + this.ctx.id)) || {}) };
    this.buildUI();
    await this.goTo(this.data.pos.ch, { off: this.data.pos.off });
  }

  /* ============ UI ============ */
  buildUI() {
    const { view, right, status, center } = this.ui;
    this.wrap = h('div', { class: 'book-wrap' });
    this.head = h('div', { class: 'book-head' }, this.headL = h('span'), this.headR = h('span'));
    this.vp = h('div', { class: 'book-viewport' });
    this.content = h('div', { class: 'bk-content' });
    this.pubCss = h('style');
    this.vp.append(this.content);
    this.foot = h('div', { class: 'book-foot' }, this.footL = h('span'), this.footR = h('span'));
    this.flag = h('div', { class: 'bk-bookmark-flag', html: icon('bookmark'), hidden: true });
    this.prevNav = h('div', { class: 'book-nav prev', html: `<span>${icon('left')}</span>`, onclick: () => this.prev() });
    this.nextNav = h('div', { class: 'book-nav next', html: `<span>${icon('right')}</span>`, onclick: () => this.next() });
    this.wrap.append(this.pubCss, this.head, this.vp, this.foot, this.flag, this.prevNav, this.nextNav);
    view.append(this.wrap);

    center.append(h('div', { class: 'hint', style: 'font-weight:600' }, this.book.author || ''));
    this.bmBtn = ib('bookmark', 'Bookmark this page (B)', () => this.toggleBookmark());
    right.append(ib('search', 'Search in book (Ctrl+F)', () => this.openSearch()), ib('lens', 'Text recognition via Google Lens', () => startLens()), speakButton('Listen — read aloud from here', () => this.listen()), this.bmBtn,
      h('button', { class: 'ib', title: 'Reading settings', html: icon('text-size'), onclick: (e) => this.settingsPop(e) }), h('span', { class: 'sep' }));
    const fullBtn = $('#btn-full'); if (fullBtn) fullBtn.hidden = false;

    status.hidden = false;
    this.slider = h('input', { type: 'range', class: 'bk-progress', min: 0, max: 1000, value: 0 });
    this.slider.oninput = () => { this.pctLbl.textContent = (this.slider.value / 10).toFixed(1) + '%'; };
    this.slider.onchange = () => this.goToFraction(this.slider.value / 1000);
    this.pctLbl = h('span', { class: 'foot-pct' });
    this.chLbl = h('span', { class: 'foot-ch' });
    status.append(
      ib('left', 'Previous chapter', () => this.goTo(this.ch - 1)),
      h('div', { class: 'foot-read' }, this.chLbl, this.slider, this.pctLbl),
      ib('right', 'Next chapter', () => this.goTo(this.ch + 1)));

    this.buildSidebar();
    this.applySettings(false);

    // interactions
    this.content.addEventListener('click', (e) => this.onContentClick(e));
    this.content.addEventListener('contextmenu', (e) => this.onContext(e));
    this.content.addEventListener('mouseup', (e) => {
      if (e.button !== 0) return;
      setTimeout(() => {
        const sel = getSelection(), t = sel.toString().trim();
        if (!t || !sel.rangeCount || !this.content.contains(sel.anchorNode)) return;
        window.InkLookup.showBubble(t, sel.getRangeAt(0).getBoundingClientRect(), [['highlight', 'Highlight', () => this.addHighlight('#ffd400')]]);
      }, 10);
    });
    this.vp.addEventListener('scroll', () => { if (this.s.mode === 'scroll') this.onScrollMode(); }, { passive: true });
    this.wrap.addEventListener('wheel', (e) => {
      if (this.s.mode !== 'paged' || e.ctrlKey) return;
      e.preventDefault();
      if (this.wheelLock) return; this.wheelLock = true; setTimeout(() => (this.wheelLock = false), 280);
      (e.deltaY || e.deltaX) > 0 ? this.next() : this.prev();
    }, { passive: false });
    let sx = null;
    this.wrap.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') sx = [e.clientX, e.clientY]; });
    this.wrap.addEventListener('pointerup', (e) => {
      if (!sx || this.s.mode !== 'paged') return; const dx = e.clientX - sx[0], dy = e.clientY - sx[1]; sx = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) dx < 0 ? this.next() : this.prev();
    });
    addEventListener('keydown', this.onKey = (e) => this.key(e));
    this.ro = new ResizeObserver(() => { clearTimeout(this.rt); this.rt = setTimeout(() => this.relayout(), 120); });
    this.ro.observe(this.wrap);
  }

  key(e) {
    if (e.target.closest?.('input,textarea,select,[contenteditable=true]') || $('.modal-bg')) return;
    const k = e.key, c = e.ctrlKey || e.metaKey;
    if (c && k.toLowerCase() === 'f') { e.preventDefault(); this.openSearch(); return; }
    if (c && (k === '=' || k === '+')) { e.preventDefault(); this.setS({ size: clamp(this.s.size + 1, 12, 40) }); return; }
    if (c && k === '-') { e.preventDefault(); this.setS({ size: clamp(this.s.size - 1, 12, 40) }); return; }
    if (c) return;
    if (this.s.mode === 'paged') {
      if (['ArrowRight', 'PageDown', ' '].includes(k) && !(k === ' ' && e.shiftKey)) { e.preventDefault(); this.next(); }
      else if (['ArrowLeft', 'PageUp'].includes(k) || (k === ' ' && e.shiftKey)) { e.preventDefault(); this.prev(); }
    }
    if (k === 'Home') { e.preventDefault(); this.goTo(this.ch, { page: 0 }); }
    else if (k === 'End') { e.preventDefault(); this.goTo(this.ch, { page: 'last' }); }
    else if (k.toLowerCase() === 'b' && !e.altKey) { this.toggleBookmark(); }
  }

  /* ============ settings ============ */
  applySettings(relayout = true) {
    const s = this.s, st = this.content.style;
    st.setProperty('--bk-font', s.font); st.setProperty('--bk-size', s.size + 'px'); st.setProperty('--bk-lh', s.lh);
    st.setProperty('--bk-align', s.align); st.setProperty('--bk-indent', s.indent ? '1.5em' : '0'); st.setProperty('--bk-pgap', s.indent ? '0' : '.6em');
    this.content.classList.toggle('pub', !!s.pub);
    this.vp.classList.toggle('scroll', s.mode === 'scroll');
    this.content.classList.toggle('paged', s.mode === 'paged');
    this.prevNav.hidden = this.nextNav.hidden = s.mode !== 'paged';
    if (relayout) this.relayout(true);
  }
  async setS(patch) { const pos = this.currentPos(); Object.assign(this.s, patch); await kvSet('bookSettings', this.s); const modeChanged = 'mode' in patch; this.applySettings(false); if (modeChanged) await this.goTo(pos.ch, { off: pos.off, force: true }); else this.relayout(true, pos); }

  placeViewport() {
    const W = this.wrap.clientWidth, H = this.wrap.clientHeight, s = this.s;
    const cols = s.mode === 'scroll' ? 1 : s.cols === 'auto' ? (W > 1180 ? 2 : 1) : +s.cols;
    const maxLine = s.size * 36;
    let width = W - s.margin * 2;
    if (cols === 1) width = Math.min(width, maxLine);
    else width = Math.min(width, maxLine * 2 + GAP);
    width = Math.floor(Math.max(200, width));
    const left = Math.floor((W - width) / 2), top = 46, height = Math.floor(H - top - 42);
    Object.assign(this.vp.style, s.mode === 'scroll' ? { left: '0', width: W + 'px', top: '0', height: H + 'px', padding: `40px ${left}px 60px` } : { left: left + 'px', width: width + 'px', top: top + 'px', height: height + 'px', padding: '0' });
    this.vp.style.boxSizing = s.mode === 'scroll' ? 'border-box' : '';
    this.cols = cols; this.vpW = width; this.vpH = height;
    this.content.style.setProperty('--vh', (s.mode === 'scroll' ? H * 0.9 : height) + 'px');
    if (s.mode === 'paged') {
      Object.assign(this.content.style, { height: height + 'px', width: width + 'px', columnWidth: Math.floor((width - (cols - 1) * GAP) / cols) + 'px', columnGap: GAP + 'px', columnCount: '' });
    } else Object.assign(this.content.style, { height: 'auto', width: 'auto', columnWidth: 'auto', columnGap: '' });
    this.head.hidden = this.foot.hidden = s.mode === 'scroll';
  }
  layoutPages() {
    if (this.s.mode !== 'paged') return;
    this.step = this.vpW + GAP;
    this.pageCount = Math.max(1, Math.round((this.vp.scrollWidth + GAP) / this.step));
  }
  async relayout(force, pos) {
    if (!this.book) return;
    pos = pos || this.currentPos();
    this.placeViewport();
    if (this.s.mode === 'paged') { this.layoutPages(); this.showPage(this.pageForOffset(pos.off)); }
    else this.scrollToOffset(pos.ch, pos.off);
  }

  /* ============ rendering ============ */
  chapterEl(ch) { return this.content.querySelector(`.bk-ch[data-ch="${ch}"]`); }
  makeChapter(i) {
    const wrap = h('div', { class: 'bk-ch', 'data-ch': i });
    wrap.append(this.book.chapters[i].node.cloneNode(true));
    this.applyHighlights(wrap, i);
    return wrap;
  }
  async renderPaged(ch) {
    this.content.innerHTML = '';
    this.content.append(this.makeChapter(ch));
    this.pubCss.textContent = this.book.chapters[ch].css || '';
    this.placeViewport();
    await this.imagesReady(this.content);
    this.layoutPages();
  }
  async renderScroll() {
    if (this.content.dataset.all === '1') return;
    this.content.innerHTML = '';
    const frag = document.createDocumentFragment();
    this.book.chapters.forEach((_, i) => frag.append(this.makeChapter(i), h('hr', { style: 'margin:3em auto;width:30%;border:0;border-top:1px solid var(--line)' })));
    this.content.append(frag); this.content.dataset.all = '1';
    this.pubCss.textContent = [...new Set(this.book.chapters.map((c) => c.css || ''))].join('\n');
    this.placeViewport();
  }
  imagesReady(root) {
    const imgs = $$('img', root).filter((i) => !i.complete);
    return Promise.race([Promise.all(imgs.map((i) => i.decode().catch(() => {}))), new Promise((r) => setTimeout(r, 1500))]);
  }

  /** Navigate. opts: {page:number|'last', off:number, anchor:id, force} */
  async goTo(ch, opts = {}) {
    ch = clamp(ch, 0, this.book.chapters.length - 1);
    if (this.s.mode === 'scroll') {
      await this.renderScroll();
      this.ch = ch;
      if (opts.anchor) { const el = this.content.querySelector('#' + CSS.escape(opts.anchor)); if (el) { el.scrollIntoView({ block: 'start' }); this.vp.scrollTop -= 20; } }
      else if (opts.off != null) this.scrollToOffset(ch, opts.off);
      else this.chapterEl(ch).scrollIntoView({ block: 'start' });
      this.afterMove(); return;
    }
    if (ch !== this.ch || opts.force || this.content.dataset.all === '1' || !this.chapterEl(ch)) {
      delete this.content.dataset.all;
      this.ch = ch;
      this.content.style.opacity = '0';
      await this.renderPaged(ch);
      this.content.style.transition = 'opacity .18s'; this.content.style.opacity = '1';
    }
    let page = 0;
    if (opts.page === 'last') page = this.pageCount - 1;
    else if (typeof opts.page === 'number') page = opts.page;
    else if (opts.anchor) page = this.pageForElement(this.content.querySelector('#' + CSS.escape(opts.anchor)));
    else if (opts.off != null) page = this.pageForOffset(opts.off);
    this.showPage(page);
  }
  showPage(p) {
    this.page = clamp(p, 0, this.pageCount - 1);
    this.vp.scrollLeft = this.page * this.step;
    this.afterMove();
  }
  next() {
    if (this.s.mode === 'scroll') { this.vp.scrollBy({ top: this.vp.clientHeight * 0.9, behavior: 'smooth' }); return; }
    if (this.page < this.pageCount - 1) this.showPage(this.page + 1);
    else if (this.ch < this.book.chapters.length - 1) this.goTo(this.ch + 1, { page: 0 });
  }
  prev() {
    if (this.s.mode === 'scroll') { this.vp.scrollBy({ top: -this.vp.clientHeight * 0.9, behavior: 'smooth' }); return; }
    if (this.page > 0) this.showPage(this.page - 1);
    else if (this.ch > 0) this.goTo(this.ch - 1, { page: 'last' });
  }
  goToFraction(f) {
    const target = f * this.total;
    let ch = this.cum.findIndex((c, i) => target < c + this.lens[i]); if (ch < 0) ch = this.book.chapters.length - 1;
    this.goTo(ch, { off: Math.floor(target - this.cum[ch]) });
  }

  /* ============ positions (character offsets inside a chapter) ============ */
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
  firstVisible() {
    const r = this.vp.getBoundingClientRect();
    const xs = this.s.mode === 'paged' ? [r.left + 4, r.left + 30] : [r.left + this.vp.clientWidth / 2, r.left + parseFloat(this.vp.style.paddingLeft || 0) + 10];
    for (let y = r.top + 6; y < r.bottom - 6; y += 14) for (const x of xs) {
      const cr = document.caretRangeFromPoint?.(x, y);
      if (cr && this.content.contains(cr.startContainer) && cr.startContainer.nodeType === 3) {
        const chEl = cr.startContainer.parentElement.closest('.bk-ch');
        if (chEl) return { ch: +chEl.dataset.ch, off: this.offsetOf(chEl, cr.startContainer, cr.startOffset) };
      }
    }
    return null;
  }
  currentPos() {
    const v = this.firstVisible();
    if (v) return v;
    if (this.s.mode === 'paged') return { ch: this.ch, off: Math.floor((this.page / Math.max(1, this.pageCount)) * this.lens[this.ch]) };
    return { ch: this.ch, off: 0 };
  }
  pageForElement(el) {
    if (!el || this.s.mode !== 'paged') return 0;
    const rects = el.getClientRects(); const rr = rects[0] || el.getBoundingClientRect();
    const x = rr.left - this.vp.getBoundingClientRect().left + this.vp.scrollLeft;
    return clamp(Math.floor((x + 2) / this.step), 0, this.pageCount - 1);
  }
  pageForOffset(off) {
    const chEl = this.chapterEl(this.ch); if (!chEl || !off) return 0;
    const r = this.rangeAt(chEl, off, Math.min(off + 1, this.lens[this.ch]));
    const rect = r.getClientRects()[0] || r.getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) return Math.floor(off / this.lens[this.ch] * this.pageCount);
    const x = rect.left - this.vp.getBoundingClientRect().left + this.vp.scrollLeft;
    return clamp(Math.floor((x + 2) / this.step), 0, this.pageCount - 1);
  }
  scrollToOffset(ch, off) {
    const chEl = this.chapterEl(ch); if (!chEl) return;
    if (!off) { this.vp.scrollTop = chEl.offsetTop - 30; return; }
    const r = this.rangeAt(chEl, off, off + 1).getBoundingClientRect();
    this.vp.scrollTop += r.top - this.vp.getBoundingClientRect().top - 40;
  }
  onScrollMode() {
    cancelAnimationFrame(this.sraf);
    this.sraf = requestAnimationFrame(() => {
      const top = this.vp.getBoundingClientRect().top + 60;
      for (const el of $$('.bk-ch', this.content)) { const b = el.getBoundingClientRect(); if (b.bottom > top) { this.ch = +el.dataset.ch; break; } }
      this.afterMove();
    });
  }
  afterMove() {
    clearTimeout(this.mt);
    this.mt = setTimeout(() => {
      const pos = this.currentPos();
      this.data.pos = pos; this.save();
      const frac = (this.cum[pos.ch] + pos.off) / this.total;
      this.slider.value = Math.round(frac * 1000); this.pctLbl.textContent = (frac * 100).toFixed(1) + '%';
      this.ctx.saveProgress(frac);
      const chTitle = this.tocTitleFor(pos.ch);
      this.chLbl.textContent = chTitle; this.headL.textContent = this.book.title || ''; this.headR.textContent = chTitle;
      if (this.s.mode === 'paged') {
        const left = Math.max(0, this.total - this.cum[pos.ch] - pos.off);
        const mins = Math.round(left / 5.5 / 230);
        this.footL.textContent = `Page ${this.page + 1} of ${this.pageCount} in chapter`;
        this.footR.textContent = mins > 0 ? `${mins >= 60 ? Math.floor(mins / 60) + ' h ' : ''}${mins % 60} min left in book` : 'Finished soon';
      }
      const bm = this.bookmarkHere();
      this.flag.hidden = !bm; this.bmBtn.classList.toggle('on', !!bm);
      $$('.toc-item', this.ui.sidebar).forEach((b) => b.classList.toggle('on', +b.dataset.ch === pos.ch && b.dataset.first === '1'));
      const curToc = $('.toc-item.on', this.ui.sidebar);
      if (curToc && !this.ui.sidebar.hidden && this.sbBody) {
        const br = this.sbBody.getBoundingClientRect(), tr = curToc.getBoundingClientRect(), pad = 8;
        if (tr.top < br.top + pad) this.sbBody.scrollTop -= br.top + pad - tr.top;
        else if (tr.bottom > br.bottom - pad) this.sbBody.scrollTop += tr.bottom - (br.bottom - pad);
      }
    }, 60);
  }
  tocTitleFor(ch) { const t = [...this.book.toc].filter((x) => x.ch === ch)[0] || [...this.book.toc].reverse().find((x) => x.ch <= ch); return t?.title || this.book.chapters[ch]?.title || ''; }
  save() { clearTimeout(this.svt); this.svt = setTimeout(() => kvSet('book:' + this.ctx.id, this.data), 400); }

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
    this.data.highlights.push(hl); this.save();
    this.wrapRange(o.chEl, hl);
    getSelection().removeAllRanges(); window.InkLookup.hideBubble();
    this.sidebarRefresh('hl');
    return hl;
  }
  async editNote(hl) {
    const v = await prompt('Note', hl.note || '', { multiline: true, placeholder: 'Write your thoughts…' });
    if (v == null) return;
    hl.note = v; this.save(); this.unwrap(hl.id); const el = this.chapterEl(hl.ch); if (el) this.wrapRange(el, hl);
    this.sidebarRefresh('hl');
  }
  removeHighlight(id) { this.data.highlights = this.data.highlights.filter((x) => x.id !== id); this.unwrap(id); this.save(); this.sidebarRefresh('hl'); }

  onContext(e) {
    const mark = e.target.closest('mark.bk-hl');
    const text = getSelection().toString().trim();
    if (!text && !mark) return;
    e.preventDefault(); window.InkLookup.hideBubble();
    if (text) {
      const rect = getSelection().getRangeAt(0).getBoundingClientRect();
      showMenu(e.clientX, e.clientY, selectionMenu(text, rect, [
        { colors: HL_COLORS, run: (c) => this.addHighlight(c) },
        { icon: 'underline', label: 'Underline', run: () => this.addHighlight('#e5484d', 'u') },
        { icon: 'note', label: 'Highlight + note…', run: () => { const hl = this.addHighlight('#ffd400'); if (hl) this.editNote(hl); } },
        { icon: 'play', label: 'Read aloud from here', run: () => this.listen(e.target) },
      ]));
    } else this.markMenu(e, mark);
  }
  markMenu(e, mark) {
    const hl = this.data.highlights.find((x) => x.id === mark.dataset.hl); if (!hl) return;
    showMenu(e.clientX, e.clientY, [
      { colors: HL_COLORS, run: (c) => { hl.color = c; this.save(); this.unwrap(hl.id); this.wrapRange(this.chapterEl(hl.ch), hl); this.sidebarRefresh('hl'); } },
      { icon: 'note', label: hl.note ? 'Edit note' : 'Add note', run: () => this.editNote(hl) },
      { icon: 'copy', label: 'Copy text', run: () => navigator.clipboard.writeText(hl.text) },
      { icon: 'speak', label: 'Read aloud', run: () => TTS.speakText(hl.text) },
      { icon: 'globe', label: 'Translate', run: () => window.InkLookup.show({ mode: 'translate', text: hl.text, rect: mark.getBoundingClientRect() }) },
      '-', { icon: 'trash', label: 'Remove highlight', run: () => this.removeHighlight(hl.id) },
    ]);
  }

  onContentClick(e) {
    const mark = e.target.closest('mark.bk-hl');
    if (mark && getSelection().isCollapsed) { this.markMenu(e, mark); return; }
    const a = e.target.closest('a'); if (!a) return;
    if (a.target === '_blank') {
      const href = a.href || '';
      if (linksOpenInSheet() && /^https?:\/\//i.test(href)) {
        e.preventDefault();
        openWebPage(href, href);
      }
      return;
    }
    e.preventDefault();
    const ch = a.dataset.ch != null ? +a.dataset.ch : null, anchor = a.dataset.anchor;
    if (ch == null) return;
    // footnote popup
    const target = anchor && this.book.chapters[ch].node.querySelector('#' + CSS.escape(anchor));
    const isNote = target && (/noteref/.test(a.getAttribute('epub:type') || '') || a.closest('sup') || /^\[?\*?\d{1,3}\]?$/.test(a.textContent.trim()));
    if (isNote) {
      let block = target.closest('aside, li, p, section, div') || target;
      if (block.textContent.length > 1500) block = target.parentElement || target;
      const body = h('div', { class: 'bk-content', style: 'font-size:16px;max-height:50vh;overflow:auto' }); body.append(block.cloneNode(true));
      modal({ title: 'Note', body, width: 460, actions: [{ label: 'Go to note', cls: 'ghost', run: () => this.goTo(ch, { anchor }) }, { label: 'Close', cls: 'primary' }] });
      return;
    }
    this.goTo(ch, anchor ? { anchor } : {});
  }

  /* ============ bookmarks ============ */
  bookmarkHere() {
    const pos = this.data.pos; if (!pos) return null;
    if (this.s.mode === 'paged') return this.data.bookmarks.find((b) => b.ch === this.ch && this.pageForOffset(b.off) === this.page);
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
  async listen(fromEl) {
    const chEl = this.chapterEl(this.ch) || this.content;
    const blocks = $$('p, h1, h2, h3, h4, h5, h6, li, blockquote, .v, td, dd, dt, figcaption', chEl).filter((b) => !b.closest('footer, [role="contentinfo"]') && !b.querySelector('p, li, h1, h2, h3, h4, blockquote') && b.textContent.trim());
    let start = 0;
    if (fromEl) { const b = fromEl.closest?.('p, h1, h2, h3, h4, h5, h6, li, blockquote, .v, td'); const i = blocks.indexOf(b); if (i >= 0) start = i; }
    else {
      const vr = this.vp.getBoundingClientRect();
      const i = blocks.findIndex((b) => { const r = b.getBoundingClientRect(); return r.right > vr.left + 2 && r.left < vr.right && r.bottom > vr.top + 2 && r.top < vr.bottom; });
      if (i >= 0) start = i;
    }
    const items = blocks.slice(start).map((el) => ({ text: el.textContent.replace(/\s+/g, ' ').trim(), el }));
    if (!items.length) { if (this.ch < this.book.chapters.length - 1) { await this.goTo(this.ch + 1); return this.listen(); } return; }
    TTS.play(items, {
      label: this.tocTitleFor(this.ch),
      onItem: (it) => {
        if (this.s.mode === 'paged') { const p = this.pageForElement(it.el); if (p !== this.page) this.showPage(p); }
        else { const r = it.el.getBoundingClientRect(), v = this.vp.getBoundingClientRect(); if (r.top < v.top || r.bottom > v.bottom) it.el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
      },
      onEnd: async () => { if (this.ch < this.book.chapters.length - 1) { await this.goTo(this.ch + 1, { page: 0 }); this.listen(); } },
    });
  }

  /* ============ search ============ */
  openSearch() { this.ctx.toggleSidebar(true); this.sbTab = 'search'; this.sidebarRefresh(); setTimeout(() => $('#bk-search')?.focus(), 30); }
  runSearch(q) {
    const res = []; const needle = q.toLowerCase();
    if (needle.length >= 2) this.book.chapters.forEach((c, ch) => {
      const low = c.text.toLowerCase(); let p = 0;
      while ((p = low.indexOf(needle, p)) >= 0 && res.length < 1000) { res.push({ ch, off: p, snippet: c.text.slice(Math.max(0, p - 50), p + needle.length + 70).replace(/\s+/g, ' '), at: Math.min(50, p) }); p += needle.length; }
    });
    this.searchState = { q, results: res }; this.sidebarRefresh('search');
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
    const sb = this.ui.sidebar; sb.innerHTML = '';
    this.sbTabs = h('div', { class: 'sb-tabs' });
    for (const [id, ic, l] of [['toc', 'toc', 'Contents'], ['bm', 'bookmark', 'Bookmarks'], ['hl', 'highlight', 'Notes'], ['search', 'search', 'Search']])
      this.sbTabs.append(h('button', { class: 'sb-tab', 'data-t': id, onclick: () => { this.sbTab = id; this.sidebarRefresh(); }, html: icon(ic) + l }));
    this.sbBody = h('div', { class: 'sb-body' }); this.sbFoot = h('div', { class: 'sb-actions', hidden: true });
    sb.append(this.sbTabs, this.sbBody, this.sbFoot);
    this.sidebarRefresh();
    this.ctx.toggleSidebar(false);
  }
  sidebarRefresh(only) {
    if (only && only !== this.sbTab) return;
    $$('.sb-tab', this.sbTabs).forEach((b) => b.classList.toggle('on', b.dataset.t === this.sbTab));
    const B = this.sbBody; B.innerHTML = ''; this.sbFoot.hidden = true; this.sbFoot.innerHTML = '';
    if (this.sbTab === 'toc') {
      const fmtUrl = formatIconUrl(this.ctx.format);
      const label = (this.ctx.format || '').toUpperCase();
      const sub = h('div', { class: 'doc-meta-sub hint' });
      if (this.book.author) sub.append(h('span', {}, this.book.author));
      if (fmtUrl) sub.append(h('img', { class: 'fmt-inline', src: fmtUrl, alt: label }));
      else if (label) sub.append(h('span', {}, label));
      B.append(h('div', { class: 'doc-meta' },
        this.book.cover ? h('img', { class: 'doc-meta-cover', src: this.book.cover, alt: '' }) : null,
        h('div', { class: 'doc-meta-text' }, h('div', { class: 'doc-meta-title' }, this.book.title || this.ctx.name), sub)));
      const seen = new Set();
      for (const t of this.book.toc) {
        const first = !seen.has(t.ch); seen.add(t.ch);
        B.append(h('button', { class: 'toc-item', 'data-ch': t.ch, 'data-first': first ? '1' : '0', style: `padding-left:${8 + t.level * 14}px`, onclick: () => this.goTo(t.ch, t.anchor ? { anchor: t.anchor } : {}) }, t.title));
      }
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
      const inp = h('input', { class: 'inp', id: 'bk-search', placeholder: 'Search in book…', value: this.searchState.q, style: 'flex:1' });
      inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') this.runSearch(inp.value); };
      B.append(h('div', { class: 'search-box' }, inp, h('button', { class: 'btn', onclick: () => this.runSearch(inp.value) }, 'Find')));
      const R = this.searchState.results;
      if (this.searchState.q) B.append(h('div', { class: 'hint', style: 'margin-bottom:6px' }, R.length ? `${R.length}${R.length >= 1000 ? '+' : ''} results` : 'No results'));
      const ql = this.searchState.q.length;
      for (const r of R.slice(0, 400)) B.append(h('div', { class: 'search-res', onclick: () => this.showResult(r), html: `<div class="meta">${esc(this.tocTitleFor(r.ch))}</div>…${esc(r.snippet.slice(0, r.at))}<mark>${esc(r.snippet.slice(r.at, r.at + ql))}</mark>${esc(r.snippet.slice(r.at + ql))}…` }));
    }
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

  /* ============ settings popover ============ */
  settingsPop() {
    const old = $('.settings-pop', this.ui.view); if (old) { old.remove(); return; }
    const s = this.s; const pop = h('div', { class: 'settings-pop' });
    const seg = (key, opts) => { const g = h('div', { class: 'seg' }); for (const [v, l] of opts) g.append(h('button', { class: s[key] === v ? 'on' : '', html: l, onclick: () => { this.setS({ [key]: v }); rebuild(); } })); return g; };
    const stepper = (key, step, min, max, fmt) => h('div', { class: 'stepper' },
      ib('zoom-out', 'Less', () => { this.setS({ [key]: +clamp(+(s[key] - step).toFixed(2), min, max) }); rebuild(); }), h('span', {}, fmt(s[key])),
      ib('zoom-in', 'More', () => { this.setS({ [key]: +clamp(+(s[key] + step).toFixed(2), min, max) }); rebuild(); }));
    const rebuild = () => {
      pop.innerHTML = '';
      const fontSel = h('select', { class: 'sel' });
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
      fontSel.onchange = () => this.setS({ font: fontSel.value });
      const pageNow = window.InkChrome?.pageTheme?.() || 'adaptive';
      const colors = h('div', { class: 'menu-seg page-colors', role: 'radiogroup', 'aria-label': 'Page colors' });
      for (const opt of PAGE_THEMES) {
        const b = h('button', { type: 'button', class: opt.id === pageNow ? 'on' : '', title: opt.label });
        b.append(h('i', { class: 'sw', style: `background:${opt.swatch}` }), opt.label);
        b.onclick = () => {
          for (const x of colors.children) x.classList.toggle('on', x === b);
          window.InkChrome.setPageTheme(opt.id);
        };
        colors.append(b);
      }
      pop.append(
        h('h4', {}, 'Page colors'), colors,
        h('h4', {}, 'Text'),
        h('div', { class: 'stack' }, h('span', {}, 'Font'), fontSel),
        h('div', { class: 'row' }, h('span', {}, 'Size'), stepper('size', 1, 12, 40, (v) => v + 'px')),
        h('div', { class: 'row' }, h('span', {}, 'Line spacing'), stepper('lh', 0.1, 1.1, 2.4, (v) => v.toFixed(1))),
        h('div', { class: 'row' }, h('span', {}, 'Margins'), stepper('margin', 16, 8, 200, (v) => v + 'px')),
        h('div', { class: 'stack' }, h('span', {}, 'Alignment'), seg('align', [['justify', 'Justify'], ['left', 'Left']])),
        h('div', { class: 'stack' }, h('span', {}, 'Paragraphs'), seg('indent', [[false, 'Spaced'], [true, 'Indented']])),
        h('h4', {}, 'Layout'),
        h('div', { class: 'stack' }, h('span', {}, 'Mode'), seg('mode', [['paged', icon('pages') + 'Pages'], ['scroll', icon('scroll') + 'Scroll']])),
        s.mode === 'paged' ? h('div', { class: 'stack' }, h('span', {}, 'Columns'), seg('cols', [['auto', 'Auto'], ['1', 'One'], ['2', 'Two']])) : '',
        this.book.hasPublisherCss ? h('div', { class: 'stack' }, h('span', {}, 'Publisher styles'), seg('pub', [[true, 'On'], [false, 'Off']])) : '',
        h('button', { class: 'reset', onclick: () => { this.setS({ ...DEF }); rebuild(); } }, 'Reset to defaults'));
    };
    rebuild();
    pop.onpointerdown = (e) => e.stopPropagation();
    this.ui.view.append(pop);
    const close = (e) => { if (!pop.contains(e.target) && !e.target.closest('[title="Reading settings"]')) { pop.remove(); removeEventListener('pointerdown', close); } };
    setTimeout(() => addEventListener('pointerdown', close), 0);
  }

  onTheme() { /* CSS variables handle theme switching */ }
  onResize() { clearTimeout(this.rt); this.rt = setTimeout(() => this.relayout(), 150); }
  async destroy() {
    const chromeBtn = $('#btn-chrome'); if (chromeBtn) chromeBtn.hidden = false;
    const fullBtn = $('#btn-full'); if (fullBtn) fullBtn.hidden = true;
    removeEventListener('keydown', this.onKey); this.ro?.disconnect();
    try { this.data.pos = this.currentPos(); } catch { /* ignore */ }
    await kvSet('book:' + this.ctx.id, this.data);
    for (const u of this.book?.urls || []) URL.revokeObjectURL(u);
    window.InkLookup.hideBubble();
  }
}

function hexA(hex, a) {
  const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})/i.exec(hex) || [0, 'ff', 'd4', '00'];
  return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})`;
}

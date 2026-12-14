import { copyReaderArea } from '../pdf/pdf-image-copy.js';
import { comicTranslation } from './comic-translation.js';
import { wheelZoom, easedZoom } from '../zoom/gesture.js';
// Comic reader: CBZ (JSZip), CBR / CB7 (libarchive.js WebAssembly)
import { selectionMenu, zoomControls, $, $$, h, ib, clamp, toast, showMenu, Library, kvGet, kvSet, startLens } from '../util.js';
import { findVisiblePageIndex, computeSlotWindow, computeStripScrollLeft } from './comic-scroll.js';

const IMG = /\.(jpe?g|png|gif|webp|avif|bmp)$/i;
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const MAX_VERTICAL_SLOTS_KEEP = 12;
const MAX_VERTICAL_SLOTS_QUEUE = 14;
const MAX_CONCURRENT_LOADS = 3;

export async function open(ctx) { const c = new Comic(ctx); await c.init(); return c; }

async function loadPages(ctx) {
  if (ctx.format === 'cbz') {
    const zip = await JSZip.loadAsync(ctx.buf);
    const files = Object.values(zip.files).filter((f) => !f.dir && IMG.test(f.name) && !/__MACOSX|\/\./.test(f.name)).sort((a, b) => natural(a.name, b.name));
    return files.map((f) => ({ name: f.name, get: () => f.async('blob') }));
  }
  let Archive;
  try { ({ Archive } = await import('../../lib/libarchive/libarchive.js')); }
  catch { throw new Error('CBR support not installed. Run setup.ps1 / setup.sh in the extension folder, then reload the extension.'); }
  Archive.init({ workerUrl: chrome.runtime.getURL('lib/libarchive/worker-bundle.js') });
  const archive = await Archive.open(new File([ctx.buf], ctx.name));
  if (await archive.hasEncryptedData()) throw new Error('This archive is password-protected.');
  const out = [];
  const walk = (obj, path) => { for (const [k, v] of Object.entries(obj)) { if (v instanceof File || v instanceof Blob) { if (IMG.test(k)) out.push({ name: path + k, blob: v }); } else if (v && typeof v === 'object') walk(v, path + k + '/'); } };
  walk(await archive.extractFiles(), '');
  return out.sort((a, b) => natural(a.name, b.name)).map((p) => ({ name: p.name, get: async () => p.blob }));
}

class Comic {
  constructor(ctx) {
    this.ctx = ctx;
    this.ui = ctx.ui;
    this.urls = new Map();
    this.thumbUrls = new Map();
    this.thumbQueue = [];
    this.thumbActive = 0;
    this.thumbs = [];
    this.activeThumbs = new Set();
    this.i = 0;
    this.shown = 1;
    this.dims = new Map();
    this.ratios = new Map();
    this.firstRatio = null;
    this.vSlots = [];
    this.vLoadQueue = [];
    this.vLoadActive = 0;
    this.vLoadToken = 0;
    this.showToken = 0;
    this.saveTimer = 0;
    this.stripScrollTimer = 0;
  }

  async init() {
    this.pages = await loadPages(this.ctx);
    if (!this.pages.length) throw new Error('No images found in this comic archive.');
    this.s = { mode: 'single', fit: 'h', rtl: false, coverAlone: true, strip: false, ...((await kvGet('comicSettings')) || {}) };
    this.buildUI();
    const meta = await Library.meta(this.ctx.id);
    this.pages[0].get().then((b) => this.ctx.setCover(b));
    await this.show(meta?.page || 0);
  }

  async url(i) {
    if (!this.urls.has(i)) {
      const p = (async () => { const b = await this.pages[i].get(); return URL.createObjectURL(b); })();
      this.urls.set(i, p);
    }
    return this.urls.get(i);
  }

  async thumbUrl(i) {
    if (!this.thumbUrls.has(i)) {
      const p = (async () => {
        try {
          if (typeof createImageBitmap === 'function') {
            const blob = await this.pages[i].get();
            const bmp = await createImageBitmap(blob, { resizeHeight: 144, resizeQuality: 'medium' });
            try {
              const w = Math.max(1, Math.round(bmp.width));
              const hPx = Math.max(1, Math.round(bmp.height));
              const c = h('canvas', { width: w, height: hPx });
              c.getContext('2d').drawImage(bmp, 0, 0, w, hPx);
              const small = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.78));
              if (small) return URL.createObjectURL(small);
            } finally {
              bmp.close();
            }
          }
        } catch { /* fall back to full page URL */ }
        return this.url(i);
      })();
      this.thumbUrls.set(i, p);
    }
    return this.thumbUrls.get(i);
  }

  async isWide(i) {
    if (this.dims.has(i)) return this.dims.get(i);
    const img = new Image(); img.src = await this.url(i); await img.decode().catch(() => {});
    if (img.naturalWidth && img.naturalHeight) {
      const ratio = img.naturalWidth / img.naturalHeight;
      this.ratios.set(i, ratio);
      if (!this.firstRatio) this.firstRatio = ratio;
    }
    const w = img.naturalWidth > img.naturalHeight * 1.1; this.dims.set(i, w); return w;
  }

  buildUI() {
    const { view, right, center } = this.ui;
    this.wrapEl = h('div', { class: 'comic-wrap', tabindex: 0 });
    this.pagesEl = h('div', { class: 'comic-pages' });
    this.wrapEl.append(this.pagesEl);

    this.strip = h('div', { class: 'comic-strip', role: 'listbox', 'aria-label': 'Pages' });
    this.stripWrap = h('div', { class: 'comic-strip-wrap' }, this.strip);
    this.slider = h('input', { type: 'range', class: 'bk-progress', min: 0, max: Math.max(0, this.pages.length - 1), value: 0, 'aria-label': 'Page progress' });
    this.slider.oninput = () => {
      const v = +this.slider.value;
      this.lbl.textContent = `${v + 1} / ${this.pages.length}`;
    };
    this.slider.onchange = () => this.show(+this.slider.value);
    this.lbl = h('span', { class: 'foot-pct comic-page-lbl' });
    this.dockStripBtn = ib('grid', 'Toggle page strip', () => this.set({ strip: !this.s.strip }));
    this.bar = h('div', { class: 'comic-bar' },
      ib('left', 'Previous', () => this.left()),
      this.lbl,
      this.slider,
      ib('right', 'Next', () => this.right()),
      h('span', { class: 'foot-rule' }),
      this.dockStripBtn);
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    this.zoomGroup = zoomControls(() => this.zoomMotion?.target ?? this.zoom ?? 1, value => this.zoomTo(value));
    this.bar.append(this.zoomGroup);
    this.dock = h('div', { class: 'comic-dock', role: 'region', 'aria-label': 'Page navigation' }, this.stripWrap, this.bar);
    view.append(this.wrapEl, this.dock);

    this.updateDockSpace = () => {
      if (!this.dock.isConnected) return;
      const hPx = Math.ceil(this.dock.getBoundingClientRect().height) + 14;
      view.style.setProperty('--comic-dock-h', `${hPx}px`);
    };
    this.dockRO = new ResizeObserver(() => this.updateDockSpace());
    this.dockRO.observe(this.dock);

    this.strip.addEventListener('wheel', (e) => {
      if (e.ctrlKey || e.metaKey) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && this.strip.scrollWidth > this.strip.clientWidth + 1) {
        e.preventDefault();
        this.strip.scrollLeft += e.deltaY;
      }
    }, { passive: false });

    const seg = (key, opts) => { const g = h('div', { class: 'group' }); for (const [v, ic, t] of opts) { const b = ib(ic, t, () => { this.set({ [key]: v }); }); b.dataset.v = String(v); b.dataset.k = key; g.append(b); } return g; };
    center.append(
      seg('mode', [['single', 'fit-p', 'Single page'], ['double', 'pages', 'Two-page spread'], ['vertical', 'scroll', 'Vertical scroll (webtoon)']]),
      h('span', { class: 'sep' }),
      seg('fit', [['h', 'fit-p', 'Fit height'], ['w', 'fit-w', 'Fit width'], ['o', 'zoom-in', 'Original size']]),
      h('span', { class: 'sep' }),
      this.rtlBtn = h('button', { class: 'btn ghost', title: 'Right-to-left (manga)', onclick: () => this.set({ rtl: !this.s.rtl }) }, 'RTL'));
    const sbBtn = $('#btn-sidebar');
    if (sbBtn) sbBtn.hidden = true;
    this.stripBtn = ib('grid', 'Toggle page strip', () => this.set({ strip: !this.s.strip }));
    const downloadActions = this.ctx.downloadButton ? [this.ctx.downloadButton] : [];
    this.translation = comicTranslation(this);
    center.append(h('span',{class:'sep'}),this.translation.button);
    right.append(ib('lens', 'Text recognition via Google Lens', () => startLens()), this.stripBtn, ...downloadActions, h('span', { class: 'sep' }));

    // Downscaled concurrency-limited thumbnails
    this.thumbIO = new IntersectionObserver((ents) => {
      for (const e of ents) {
        if (!e.isIntersecting) continue;
        this.thumbIO.unobserve(e.target);
        this.enqueueThumb(e.target, +e.target.dataset.i);
      }
    }, { root: this.strip, rootMargin: '400px' });
    const thumbFrag = document.createDocumentFragment();
    this.pages.forEach((_, i) => {
      const im = h('img', { decoding: 'async', alt: `Page ${i + 1}`, draggable: 'false' });
      const btn = h('button', { type: 'button', class: 'comic-thumb is-loading', 'data-i': i, title: `Page ${i + 1}`, role: 'option', 'aria-selected': 'false', onclick: () => this.show(i) },
        im,
        h('span', {}, String(i + 1)));
      this.thumbs.push(btn);
      thumbFrag.append(btn);
    });
    this.strip.append(thumbFrag);
    for (const btn of this.thumbs) this.thumbIO.observe(btn);

    this.wrapEl.addEventListener('pointerdown', e => {
      if (e.button !== 0 || e.pointerType !== 'mouse' || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.target.closest('img[data-comic-page], .comic-pages, .comic-v-slot')) copyReaderArea(null, e);
    });
    this.wrapEl.addEventListener('click', (e) => {
      if (!getSelection().isCollapsed && this.wrapEl.contains(getSelection().anchorNode)) return;
      // A second click after dismissing the strip must not turn a page.
      if (e.detail > 1 && this.dismissedStrip) return;
      this.dismissedStrip = this.s.strip;
      if (this.s.strip) {
        this.set({ strip: false });
        return;
      }
      if (this.s.mode === 'vertical') return;
      const r = this.wrapEl.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width;
      if (x < 0.35) this.left(); else if (x > 0.65) this.right();
    });
    this.wrapEl.addEventListener('wheel', (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        if (!e.deltaY) return;
        const { factor, continuous } = wheelZoom(e, this.wrapEl.clientHeight);
        this.zoomTo((this.zoomMotion?.target ?? this.zoom ?? 1) * factor, e.clientX, e.clientY, continuous);
        return;
      }
      if (this.s.mode === 'vertical' || this.wrapEl.scrollHeight > this.wrapEl.clientHeight + 4 ||
          (this.wrapEl.scrollWidth > this.wrapEl.clientWidth && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)))) return;
      e.preventDefault(); if (this.wl) return; this.wl = true; setTimeout(() => (this.wl = false), 250);
      (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) > 0 ? this.next() : this.prev();
    }, { passive: false });
    this.wrapEl.addEventListener('scroll', () => { if (this.s.mode === 'vertical') this.trackVertical(); }, { passive: true });
    this.wrapEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const sel=getSelection();
      if(sel.toString().trim() && sel.rangeCount && this.wrapEl.contains(sel.anchorNode)){
        showMenu(e.clientX,e.clientY,selectionMenu(sel.toString().trim(),sel.getRangeAt(0).getBoundingClientRect()));
        return;
      }
      const index = Number(e.target.closest('[data-comic-page]')?.dataset.comicPage ?? this.i);
      showMenu(e.clientX, e.clientY, [
        ...this.translation.menu(index,e.target.closest('.comic-balloon')), '-',
        { icon: 'area-copy', label: 'Copy rectangular area', run: () => copyReaderArea(null) },
        { icon: 'download', label: 'Save this page image', run: async () => { const a = h('a', { href: await this.url(index), download: this.pages[index].name.split('/').pop() }); a.click(); } },
        { icon: 'copy', label: 'Copy page image', run: async () => { try { const b = await this.pages[index].get(); const png = await toPng(b); await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]); toast('Copied'); } catch { toast('Copy failed', 'err'); } } },
        '-', { icon: 'book', label: this.s.coverAlone ? 'Pair pages from page 1' : 'Show cover alone', run: () => this.set({ coverAlone: !this.s.coverAlone }) },
      ]);
    });
    addEventListener('keydown', this.onKey = (e) => {
      if (e.target.closest?.('input,textarea,select,[contenteditable=true]')) return;
      if ((e.ctrlKey || e.metaKey) && ['+', '=', '-', '0'].includes(e.key)) {
        e.preventDefault();
        const base = this.zoomMotion?.target ?? this.zoom ?? 1;
        this.zoomTo(e.key === '0' ? 1 : base * (e.key === '-' ? 1 / 1.15 : 1.15));
        return;
      }
      if (e.key === 'Escape' && this.s.strip) { e.preventDefault(); this.set({ strip: false }); return; }
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey && this.s.mode !== 'vertical')) { e.preventDefault(); this.right(); }
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); this.left(); }
      else if (e.key === 'Home') this.show(0); else if (e.key === 'End') this.show(this.pages.length - 1);
      else if (e.key.toLowerCase() === 'r') this.set({ rtl: !this.s.rtl });
    });
    this.ctx.toggleSidebar(false);
    this.ui.sidebarContent.innerHTML = '<div class="sb-empty">Use the page strip below to jump between pages.</div>';
    this.syncControls();
  }

  enqueueThumb(btn, idx) {
    if (btn._thumbQueued) return;
    btn._thumbQueued = true;
    this.thumbQueue.push({ btn, idx });
    this.pumpThumbQueue();
  }

  pumpThumbQueue() {
    while (this.thumbActive < MAX_CONCURRENT_LOADS && this.thumbQueue.length) {
      const job = this.thumbQueue.shift();
      this.thumbActive++;
      this.thumbUrl(job.idx).then(async (u) => {
        const im = job.btn.firstElementChild;
        if (!im || !job.btn.isConnected) return;
        im.src = u;
        await im.decode().catch(() => {});
        if (job.btn.isConnected) {
          im.classList.add('loaded');
          job.btn.classList.remove('is-loading');
        }
      }).catch(() => {
        job.btn?.classList.remove('is-loading');
      }).finally(() => {
        this.thumbActive--;
        this.pumpThumbQueue();
      });
    }
  }

  syncControls() {
    $$('[data-k]', this.ui.center).forEach((b) => b.classList.toggle('on', String(this.s[b.dataset.k]) === b.dataset.v));
    this.rtlBtn.classList.toggle('primary', this.s.rtl);
    const stripOn = Boolean(this.s.strip);
    this.stripBtn?.classList.toggle('on', stripOn);
    this.dockStripBtn?.classList.toggle('on', stripOn);
    this.dock.classList.toggle('has-strip', stripOn);
    this.stripWrap.inert = !stripOn;
    this.pagesEl.classList.toggle('rtl', this.s.rtl);
    this.updateDockSpace();
  }

  async set(p) {
    Object.assign(this.s, p);
    await kvSet('comicSettings', this.s);
    if (Object.keys(p).every((k) => k === 'strip')) {
      this.syncControls();
      if (this.s.strip) this.centerStripThumb(this.i, false);
      return;
    }
    this.cancelZoom();
    if ('fit' in p || 'mode' in p) this.zoom = 1;
    this.zoomGroup?.refresh();
    this.syncControls();
    await this.show(this.i, true);
  }

  zoomTo(value, x, y, continuous = false) {
    const target = clamp(value, .3, 5);
    const previous = this.zoomMotion;
    if (target === (previous?.target ?? this.zoom ?? 1)) return;
    const wrap = this.wrapEl, frame = wrap.getBoundingClientRect();
    x ??= frame.left + wrap.clientWidth / 2;
    y ??= frame.top + (wrap.clientHeight - this.dock.offsetHeight) / 2;
    const anchor = previous && Math.hypot(previous.x - x, previous.y - y) <= 4 ? previous.anchor : null;
    this.zoomMotion = { target, from: this.zoom || 1, x, y, anchor, start: performance.now(),
      direct: continuous || this.reducedMotion.matches };
    if (!this.zoomRaf) this.zoomRaf = requestAnimationFrame(this.animateZoom);
  }

  animateZoom = now => {
    this.zoomRaf = 0;
    const motion = this.zoomMotion;
    if (!motion || !this.wrapEl.isConnected) return;
    const { x, y, from, target, start, direct } = motion;
    if (!motion.anchor) {
      // Keep the same point on the same page even in a mixed-height vertical strip.
      const hit = document.elementFromPoint(x, y)?.closest('.comic-v-slot, .comic-pages img');
      const page = hit || (this.s.mode === 'vertical' && this.vSlots?.[this.i]) || this.pagesEl;
      const box = page.getBoundingClientRect();
      motion.anchor = { page, u: (x - box.left) / (box.width || 1), v: (y - box.top) / (box.height || 1) };
    }
    const progress = direct ? 1 : clamp((now - start) / 150, 0, 1);
    this.zoom = progress === 1 ? target : easedZoom(from, target, progress);
    this.applyZoom();
    const { page, u, v } = motion.anchor;
    const box = page.getBoundingClientRect();
    this.wrapEl.scrollLeft += box.left + u * box.width - x;
    this.wrapEl.scrollTop += box.top + v * box.height - y;
    if (progress < 1) this.zoomRaf = requestAnimationFrame(this.animateZoom);
    else this.zoomMotion = null;
  };

  cancelZoom() {
    cancelAnimationFrame(this.zoomRaf);
    this.zoomRaf = 0;
    this.zoomMotion = null;
  }

  applyZoom() {
    this.zoomGroup?.refresh();
    this.pagesEl.style.setProperty('--comic-zoom', String(this.zoom || 1));
  }

  next() { this.show(this.i + this.shown); }
  async prev() {
    if (this.s.mode === 'double' && this.i > 0) {
      let back = 2; const t = this.i - 2;
      if (this.s.coverAlone && t <= 0) back = this.i; else if (t >= 0 && (await this.isWide(t + 1) || await this.isWide(t))) back = 1;
      return this.show(this.i - back);
    }
    this.show(this.i - 1);
  }
  right() { this.s.rtl ? this.prev() : this.next(); }
  left() { this.s.rtl ? this.next() : this.prev(); }

  enqueueVerticalLoad(k, token = this.vLoadToken) {
    if (token !== this.vLoadToken) return;
    const slot = this.vSlots[k];
    if (!slot || slot.firstElementChild || slot._loading || slot._queued) return;
    slot._queued = true;
    this.vLoadQueue.push({ k, token });
    this.pumpVerticalQueue();
  }

  pumpVerticalQueue() {
    const win = computeSlotWindow(this.i, this.pages.length, MAX_VERTICAL_SLOTS_QUEUE);
    while (this.vLoadActive < MAX_CONCURRENT_LOADS && this.vLoadQueue.length) {
      this.vLoadQueue.sort((a, b) => Math.abs(a.k - this.i) - Math.abs(b.k - this.i));
      const job = this.vLoadQueue.shift();
      const slot = this.vSlots[job.k];
      if (!slot) continue;
      slot._queued = false;
      if (job.token !== this.vLoadToken || !slot.isConnected) continue;
      if (job.k < win.start || job.k > win.end) {
        if (!slot.firstElementChild) this.vio?.observe(slot);
        continue;
      }
      if (slot.firstElementChild || slot._loading) continue;
      slot._loading = true;
      this.vLoadActive++;
      this.hydrateVerticalSlot(job.k, slot, job.token).finally(() => {
        slot._loading = false;
        this.vLoadActive--;
        this.pumpVerticalQueue();
      });
    }
  }

  async hydrateVerticalSlot(k, slot, token) {
    try {
      const u = await this.url(k);
      if (token !== this.vLoadToken || !slot.isConnected) return;
      const im = new Image();
      im.decoding = 'async';
      im.draggable = false;
      im.alt = `Page ${k + 1}`;
      im.src = u;
      await im.decode().catch(() => {});
      if (token !== this.vLoadToken || !slot.isConnected) return;
      const win = computeSlotWindow(this.i, this.pages.length, MAX_VERTICAL_SLOTS_QUEUE);
      if (k < win.start || k > win.end) {
        this.vio?.observe(slot);
        return;
      }
      if (im.naturalWidth && im.naturalHeight) {
        const ratio = im.naturalWidth / im.naturalHeight;
        this.ratios.set(k, ratio);
        this.dims.set(k, im.naturalWidth > im.naturalHeight * 1.1);
        slot.style.aspectRatio = `${im.naturalWidth} / ${im.naturalHeight}`;
        if (!this.firstRatio) {
          this.firstRatio = ratio;
          this.pagesEl.style.setProperty('--comic-ratio', String(ratio));
        }
      }
      im.dataset.comicPage=k;
      slot.append(im);
      slot.classList.add('has-img');
      im.classList.add('loaded');
      this.translation.sync();
    } catch { /* keep slot ratio */ }
  }

  evictDistantVerticalSlots(center) {
    if (!this.vSlots.length) return;
    const { start, end } = computeSlotWindow(center, this.pages.length, MAX_VERTICAL_SLOTS_KEEP);
    for (let k = 0; k < this.vSlots.length; k++) {
      if (k >= start && k <= end) continue;
      const slot = this.vSlots[k];
      if (slot.firstElementChild) {
        slot.textContent = '';
        slot.classList.remove('has-img');
        this.vio?.observe(slot);
      }
    }
  }

  async show(i, force) {
    this.cancelZoom();
    i = clamp(i, 0, this.pages.length - 1);
    const s = this.s;
    if (s.mode === 'vertical') {
      const rebuilding = !this.pagesEl.classList.contains('comic-vertical') || force;
      if (rebuilding) {
        this.vio?.disconnect();
        this.vLoadToken++;
        this.vLoadQueue.length = 0;
        this.pagesEl.className = 'comic-vertical';
        this.pagesEl.style.setProperty('--comic-zoom', String(this.zoom || 1));
        if (this.firstRatio) this.pagesEl.style.setProperty('--comic-ratio', String(this.firstRatio));
        this.pagesEl.innerHTML = '';
        this.vSlots = [];
        const frag = document.createDocumentFragment();
        const token = this.vLoadToken;
        for (let k = 0; k < this.pages.length; k++) {
          const slot = h('div', { class: 'comic-v-slot', 'data-i': k });
          const ratio = this.ratios.get(k);
          if (ratio) slot.style.aspectRatio = String(ratio);
          this.vSlots.push(slot);
          frag.append(slot);
        }
        this.pagesEl.append(frag);
        this.vio = new IntersectionObserver((ents) => {
          for (const e of ents) {
            if (!e.isIntersecting) continue;
            this.vio.unobserve(e.target);
            this.enqueueVerticalLoad(+e.target.dataset.i, token);
          }
        }, { root: this.wrapEl, rootMargin: '1800px 0px' });
        for (const slot of this.vSlots) this.vio.observe(slot);
      }
      this.i = i;
      const slot = this.vSlots[i];
      if (slot) this.wrapEl.scrollTop = Math.max(0, slot.offsetTop - 8);
      this.evictDistantVerticalSlots(i);
      for (const k of [i, i + 1, i - 1, i + 2]) {
        if (k >= 0 && k < this.pages.length) this.enqueueVerticalLoad(k, this.vLoadToken);
      }
      this.updateStatus();
      return;
    }
    const showToken = ++this.showToken;
    this.vio?.disconnect();
    this.vLoadToken++;
    this.vLoadQueue.length = 0;
    this.vSlots = [];
    let n = 1;
    if (s.mode === 'double' && !(s.coverAlone && i === 0) && i < this.pages.length - 1) {
      if (s.coverAlone && i % 2 === 0 && i > 0 && !(await this.isWide(i - 1))) i -= 1; // keep pairs aligned (1-2, 3-4…)
      if (showToken !== this.showToken) return;
      if (!(await this.isWide(i)) && !(await this.isWide(i + 1))) n = 2;
      if (showToken !== this.showToken) return;
    }
    const idx = Array.from({ length: n }, (_, k) => i + k);
    const skelTimer = setTimeout(() => {
      if (showToken !== this.showToken) return;
      this.pagesEl.className = 'comic-pages fit-' + s.fit + (s.rtl ? ' rtl' : '');
      this.pagesEl.style.setProperty('--n', n);
      this.pagesEl.innerHTML = '';
      for (const k of idx) {
        const sk = h('div', { class: 'comic-page-skeleton' });
        sk.style.aspectRatio = String(this.ratios.get(k) || this.firstRatio || 0.66);
        this.pagesEl.append(sk);
      }
    }, 50);
    const urls = await Promise.all(idx.map((k) => this.url(k)));
    if (showToken !== this.showToken) return;
    const imgs = urls.map((u, j) => {
      const im = h('img', { 'data-comic-page':idx[j], src: u, decoding: 'async', draggable: 'false', alt: `Page ${idx[j] + 1}` });
      return im;
    });
    await Promise.all(imgs.map((im) => im.decode().catch(() => {})));
    clearTimeout(skelTimer);
    if (showToken !== this.showToken) return;
    imgs.forEach((im, j) => {
      if (im.naturalWidth && im.naturalHeight) {
        const ratio = im.naturalWidth / im.naturalHeight;
        this.ratios.set(idx[j], ratio);
        if (!this.firstRatio) this.firstRatio = ratio;
      }
    });
    this.pagesEl.className = 'comic-pages fit-' + s.fit + (s.rtl ? ' rtl' : '');
    this.pagesEl.style.setProperty('--n', n);
    this.pagesEl.innerHTML = '';
    for (const im of imgs) this.pagesEl.append(im);
    this.applyZoom();
    this.wrapEl.scrollTo(0, 0);
    this.i = i; this.shown = n;
    this.updateStatus();
    // preload ahead
    for (let k = 1; k <= 3; k++) if (i + n + k - 1 < this.pages.length) this.url(i + n + k - 1);
  }

  trackVertical() {
    cancelAnimationFrame(this.vr);
    this.vr = requestAnimationFrame(() => {
      if (this.s.mode !== 'vertical' || !this.vSlots.length) return;
      // Follow the page at the reading midpoint, even when the final page
      // is too short to reach the top of the viewport.
      const { scrollTop, clientHeight, scrollHeight } = this.wrapEl;
      const atEnd = scrollTop > 0 && scrollTop + clientHeight >= scrollHeight - 1;
      const k = atEnd ? this.vSlots.length - 1 :
        findVisiblePageIndex(this.vSlots, scrollTop + clientHeight / 2);
      if (k >= 0 && k !== this.i) {
        this.i = k;
        this.evictDistantVerticalSlots(k);
        for (const near of [k, k + 1, k - 1, k + 2]) {
          if (near >= 0 && near < this.pages.length) this.enqueueVerticalLoad(near, this.vLoadToken);
        }
        this.updateStatus({ fromScroll: true });
      }
    });
  }

  centerStripThumb(i, smooth = true) {
    if (!this.s.strip) return;
    const thumb = this.thumbs[i];
    if (!thumb) return;
    clearTimeout(this.stripScrollTimer);
    const apply = () => {
      if (!this.strip.isConnected || !this.s.strip) return;
      const left = computeStripScrollLeft(this.strip.clientWidth, this.strip.scrollWidth, thumb.offsetLeft, thumb.offsetWidth);
      this.strip.scrollTo({ left, behavior: smooth ? 'smooth' : 'auto' });
    };
    if (smooth) this.stripScrollTimer = setTimeout(apply, 120);
    else apply();
  }

  updateStatus({ fromScroll = false } = {}) {
    this.translation?.sync();
    const vertical = this.s.mode === 'vertical';
    const last = vertical ? this.i : this.i + this.shown - 1;
    this.lbl.textContent = this.shown > 1 && !vertical ? `${this.i + 1}–${last + 1} / ${this.pages.length}` : `${this.i + 1} / ${this.pages.length}`;
    this.slider.value = this.i;

    for (const old of this.activeThumbs) {
      if (old < this.i || old > last) {
        const el = this.thumbs[old];
        el?.classList.remove('cur');
        el?.setAttribute('aria-selected', 'false');
        this.activeThumbs.delete(old);
      }
    }
    for (let k = this.i; k <= last; k++) {
      if (!this.activeThumbs.has(k)) {
        const el = this.thumbs[k];
        el?.classList.add('cur');
        el?.setAttribute('aria-selected', 'true');
        this.activeThumbs.add(k);
      }
    }

    this.centerStripThumb(this.i, fromScroll);

    clearTimeout(this.saveTimer);
    if (fromScroll) {
      this.saveTimer = setTimeout(() => {
        this.saveTimer = 0;
        this.ctx.saveProgress((last + 1) / this.pages.length, { page: this.i });
      }, 250);
    } else {
      this.ctx.saveProgress((last + 1) / this.pages.length, { page: this.i });
    }
  }

  onResize() {}

  async destroy() {
    this.translation?.destroy();
    this.cancelZoom();
    const sbBtn = $('#btn-sidebar');
    if (sbBtn) sbBtn.hidden = false;
    removeEventListener('keydown', this.onKey);
    cancelAnimationFrame(this.vr);
    clearTimeout(this.saveTimer);
    clearTimeout(this.stripScrollTimer);
    this.vLoadToken++;
    this.vLoadQueue.length = 0;
    this.thumbQueue.length = 0;
    this.dockRO?.disconnect();
    this.thumbIO?.disconnect();
    this.vio?.disconnect();
    if (this.pages?.length) {
      const last = this.s?.mode === 'vertical' ? this.i : this.i + this.shown - 1;
      this.ctx.saveProgress((last + 1) / this.pages.length, { page: this.i });
    }
    const full = await Promise.all([...this.urls.values()].map((p) => p.catch(() => null)));
    const thumbs = await Promise.all([...this.thumbUrls.values()].map((p) => p.catch(() => null)));
    for (const u of new Set([...full, ...thumbs])) if (u) URL.revokeObjectURL(u);
  }
}

async function toPng(blob) {
  const img = new Image(); img.src = URL.createObjectURL(blob); await img.decode();
  const c = h('canvas', { width: img.naturalWidth, height: img.naturalHeight }); c.getContext('2d').drawImage(img, 0, 0);
  URL.revokeObjectURL(img.src);
  return new Promise((r) => c.toBlob(r, 'image/png'));
}

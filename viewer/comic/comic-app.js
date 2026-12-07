// Comic reader: CBZ (JSZip), CBR / CB7 (libarchive.js WebAssembly)
import { $, $$, h, icon, ib, clamp, toast, showMenu, Library, kvGet, kvSet, startLens } from '../util.js';

const IMG = /\.(jpe?g|png|gif|webp|avif|bmp)$/i;
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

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
  constructor(ctx) { this.ctx = ctx; this.ui = ctx.ui; this.urls = new Map(); this.i = 0; this.shown = 1; this.dims = new Map(); }
  async init() {
    this.pages = await loadPages(this.ctx);
    if (!this.pages.length) throw new Error('No images found in this comic archive.');
    this.s = { mode: 'single', fit: 'h', rtl: false, coverAlone: true, strip: true, ...((await kvGet('comicSettings')) || {}) };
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
  async isWide(i) {
    if (this.dims.has(i)) return this.dims.get(i);
    const img = new Image(); img.src = await this.url(i); await img.decode().catch(() => {});
    const w = img.naturalWidth > img.naturalHeight * 1.1; this.dims.set(i, w); return w;
  }

  buildUI() {
    const { view, right, status, center } = this.ui;
    this.wrapEl = h('div', { class: 'comic-wrap', tabindex: 0 });
    this.pagesEl = h('div', { class: 'comic-pages' });
    this.wrapEl.append(this.pagesEl);
    this.strip = h('div', { class: 'comic-strip' });
    view.append(this.wrapEl, this.strip);

    const seg = (key, opts) => { const g = h('div', { class: 'group' }); for (const [v, ic, t] of opts) { const b = ib(ic, t, () => { this.set({ [key]: v }); }); b.dataset.v = String(v); b.dataset.k = key; g.append(b); } return g; };
    center.append(
      seg('mode', [['single', 'fit-p', 'Single page'], ['double', 'pages', 'Two-page spread'], ['vertical', 'scroll', 'Vertical scroll (webtoon)']]),
      h('span', { class: 'sep' }),
      seg('fit', [['h', 'fit-p', 'Fit height'], ['w', 'fit-w', 'Fit width'], ['o', 'zoom-in', 'Original size']]),
      h('span', { class: 'sep' }),
      this.rtlBtn = h('button', { class: 'btn ghost', title: 'Right-to-left (manga)', onclick: () => this.set({ rtl: !this.s.rtl }) }, 'RTL'));
    right.append(ib('lens', 'Text recognition via Google Lens', () => startLens()), ib('grid', 'Toggle page strip', () => this.set({ strip: !this.s.strip })), h('span', { class: 'sep' }));

    status.hidden = false;
    this.slider = h('input', { type: 'range', class: 'bk-progress', min: 0, max: this.pages.length - 1, value: 0 });
    this.slider.onchange = () => this.show(+this.slider.value);
    this.lbl = h('span', { class: 'foot-pct' });
    status.append(
      ib('left', 'Previous', () => this.left()),
      h('div', { class: 'foot-read' }, this.lbl, this.slider),
      ib('right', 'Next', () => this.right()));

    // thumbnails
    this.thumbIO = new IntersectionObserver((ents) => { for (const e of ents) if (e.isIntersecting) { this.thumbIO.unobserve(e.target); this.url(+e.target.dataset.i).then((u) => (e.target.src = u)); } }, { root: this.strip, rootMargin: '400px' });
    this.pages.forEach((p, i) => { const t = h('img', { 'data-i': i, title: `Page ${i + 1}`, loading: 'lazy', onclick: () => this.show(i) }); this.strip.append(t); this.thumbIO.observe(t); });

    this.wrapEl.addEventListener('click', (e) => {
      if (this.s.mode === 'vertical') return;
      const r = this.wrapEl.getBoundingClientRect(); const x = (e.clientX - r.left) / r.width;
      if (x < 0.35) this.left(); else if (x > 0.65) this.right();
    });
    this.wrapEl.addEventListener('wheel', (e) => {
      if (e.ctrlKey) {
        e.preventDefault();
        let dy = e.deltaY;
        if (e.deltaMode === 1) dy *= 16;
        else if (e.deltaMode === 2) dy *= this.wrapEl.clientHeight || 800;
        const k = Math.abs(dy) > 60 ? 0.0014 : 0.0032;
        this.zoom = clamp((this.zoom || 1) * Math.exp(-dy * k), 0.3, 5);
        this.applyZoom();
        return;
      }
      if (this.s.mode === 'vertical' || this.wrapEl.scrollHeight > this.wrapEl.clientHeight + 4) return;
      e.preventDefault(); if (this.wl) return; this.wl = true; setTimeout(() => (this.wl = false), 250);
      e.deltaY > 0 ? this.next() : this.prev();
    }, { passive: false });
    this.wrapEl.addEventListener('scroll', () => { if (this.s.mode === 'vertical') this.trackVertical(); }, { passive: true });
    this.wrapEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showMenu(e.clientX, e.clientY, [
        { icon: 'download', label: 'Save this page image', run: async () => { const a = h('a', { href: await this.url(this.i), download: this.pages[this.i].name.split('/').pop() }); a.click(); } },
        { icon: 'copy', label: 'Copy page image', run: async () => { try { const b = await this.pages[this.i].get(); const png = await toPng(b); await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]); toast('Copied'); } catch { toast('Copy failed', 'err'); } } },
        '-', { icon: 'book', label: this.s.coverAlone ? 'Pair pages from page 1' : 'Show cover alone', run: () => this.set({ coverAlone: !this.s.coverAlone }) },
      ]);
    });
    addEventListener('keydown', this.onKey = (e) => {
      if (e.target.closest?.('input,textarea,select')) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey && this.s.mode !== 'vertical')) { e.preventDefault(); this.right(); }
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); this.left(); }
      else if (e.key === 'Home') this.show(0); else if (e.key === 'End') this.show(this.pages.length - 1);
      else if (e.key.toLowerCase() === 'r') this.set({ rtl: !this.s.rtl });
    });
    this.ctx.toggleSidebar(false);
    this.ui.sidebar.innerHTML = '<div class="sb-empty">Use the page strip below to jump between pages.</div>';
    this.syncControls();
  }
  syncControls() {
    $$('[data-k]', this.ui.center).forEach((b) => b.classList.toggle('on', String(this.s[b.dataset.k]) === b.dataset.v));
    this.rtlBtn.classList.toggle('primary', this.s.rtl);
    this.strip.hidden = !this.s.strip;
    this.pagesEl.classList.toggle('rtl', this.s.rtl);
  }
  async set(p) { Object.assign(this.s, p); await kvSet('comicSettings', this.s); this.zoom = 1; this.syncControls(); this.show(this.i, true); }
  applyZoom() { $$('img', this.pagesEl).forEach((im) => { im.style.zoom = this.zoom || 1; }); }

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

  async show(i, force) {
    i = clamp(i, 0, this.pages.length - 1);
    const s = this.s;
    if (s.mode === 'vertical') {
      if (!this.pagesEl.classList.contains('comic-vertical') || force) {
        this.pagesEl.className = 'comic-vertical'; this.pagesEl.innerHTML = '';
        const io = new IntersectionObserver((ents) => { for (const e of ents) if (e.isIntersecting) { io.unobserve(e.target); this.url(+e.target.dataset.i).then((u) => (e.target.src = u)); } }, { root: this.wrapEl, rootMargin: '1500px' });
        this.vio = io;
        this.pages.forEach((_, k) => { const im = h('img', { 'data-i': k, style: 'min-height:300px;width:min(100%,900px)' }); im.onload = () => (im.style.minHeight = ''); this.pagesEl.append(im); io.observe(im); });
      }
      this.pagesEl.children[i]?.scrollIntoView({ block: 'start' });
      this.i = i; this.updateStatus(); return;
    }
    this.vio?.disconnect();
    let n = 1;
    if (s.mode === 'double' && !(s.coverAlone && i === 0) && i < this.pages.length - 1) {
      if (s.coverAlone && i % 2 === 0 && i > 0 && !(await this.isWide(i - 1))) i -= 1; // keep pairs aligned (1-2, 3-4…)
      if (!(await this.isWide(i)) && !(await this.isWide(i + 1))) n = 2;
    }
    const idx = Array.from({ length: n }, (_, k) => i + k);
    const urls = await Promise.all(idx.map((k) => this.url(k)));
    this.pagesEl.className = 'comic-pages fit-' + s.fit + (s.rtl ? ' rtl' : '');
    this.pagesEl.style.setProperty('--n', n);
    this.pagesEl.innerHTML = '';
    for (const u of urls) this.pagesEl.append(h('img', { src: u, draggable: 'false' }));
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
      const top = this.wrapEl.getBoundingClientRect().top + 80;
      const imgs = [...this.pagesEl.children]; const k = imgs.findIndex((im) => im.getBoundingClientRect().bottom > top);
      if (k >= 0 && k !== this.i) { this.i = k; this.updateStatus(); }
    });
  }
  updateStatus() {
    const last = this.i + this.shown - 1;
    this.lbl.textContent = this.shown > 1 && this.s.mode !== 'vertical' ? `${this.i + 1}–${last + 1} / ${this.pages.length}` : `${this.i + 1} / ${this.pages.length}`;
    this.slider.value = this.i;
    $$('img', this.strip).forEach((t) => t.classList.toggle('cur', +t.dataset.i >= this.i && +t.dataset.i <= (this.s.mode === 'vertical' ? this.i : last)));
    $(`img[data-i="${this.i}"]`, this.strip)?.scrollIntoView({ inline: 'center', block: 'nearest' });
    this.ctx.saveProgress((last + 1) / this.pages.length, { page: this.i });
  }
  onResize() {}
  async destroy() {
    removeEventListener('keydown', this.onKey); this.thumbIO?.disconnect(); this.vio?.disconnect();
    for (const p of this.urls.values()) p.then((u) => URL.revokeObjectURL(u));
  }
}

async function toPng(blob) {
  const img = new Image(); img.src = URL.createObjectURL(blob); await img.decode();
  const c = h('canvas', { width: img.naturalWidth, height: img.naturalHeight }); c.getContext('2d').drawImage(img, 0, 0);
  URL.revokeObjectURL(img.src);
  return new Promise((r) => c.toBlob(r, 'image/png'));
}

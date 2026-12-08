import { clamp, h, icon, toast } from '../util.js';
import { openWebPage } from '../web-search.js';
import { matchesCitation, readReferencePage, readTableLinks } from './pdf-reference-text.js';

const queryText = (query) => encodeURIComponent(String(query || '').trim().slice(0, 500));
const SEARCHES = [
  ['Google', (query) => [`https://www.google.com/search?q=${queryText(query)}&igu=1`, `https://www.google.com/search?q=${queryText(query)}`]],
];
const MARKS = {
  Google: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.5 5.5 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.7z"/><path fill="#34A853" d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.9-3c-1.1.7-2.4 1.2-4 1.2-3.1 0-5.7-2.1-6.6-4.9H1.4v3.1C3.4 21.5 7.4 24 12 24z"/><path fill="#FBBC05" d="M5.4 14.4A7.2 7.2 0 0 1 5 12c0-.8.1-1.6.4-2.4V6.5H1.4A12 12 0 0 0 0 12c0 1.9.5 3.8 1.4 5.5l4-3.1z"/><path fill="#EA4335" d="M12 4.8c1.7 0 3.3.6 4.5 1.7l3.4-3.4C17.9 1.1 15.2 0 12 0 7.4 0 3.4 2.5 1.4 6.5l4 3.1C6.3 6.8 8.9 4.8 12 4.8z"/></svg>',
};
const FIGURES = new Set(['figure', 'chart', 'scheme', 'plate', 'caption']);
const DARK_TINT = [46, 48, 146];
const LIGHT_TINT = [169, 173, 255];
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const brightness = c => c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;

function overlap(a, b) {
  return Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
}

function setReferenceBounds(element, box) {
  for (const axis of ['x', 'y', 'w', 'h']) element.style.setProperty(`--ref-${axis}`, `${box[axis]}px`);
}

function intersect(a, b) {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  return { x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y };
}

/** A read-only index over the local PDF and UI for following its references. */
export class PdfReferences {
  constructor(app) {
    this.app = app;
    this.pages = new Map();
    this.events = new AbortController();
    this.request = 0;
    this.previewRequest = 0;
    const { signal } = this.events;
    const scroll = app.scrollEl;
    this.card = h('section', { class: 'pdf-citation-card', role: 'dialog', 'aria-label': 'Citation', hidden: true });
    this.preview = h('div', { id: 'pdf-reference-preview', class: 'pdf-reference-preview', role: 'tooltip', hidden: true });
    this.capsule = h('div', { class: 'pdf-reference-return', hidden: true, role: 'status' });
    app.ui.view.append(this.card, this.preview, this.capsule);

    // Link outlines are drawn above the paper, while the PDF.js text layer remains selectable.
    scroll.addEventListener('pointerdown', (e) => { this.press = [e.clientX, e.clientY]; }, { capture: true, signal });
    scroll.addEventListener('pointermove', (e) => {
      this.pointer = { x: e.clientX, y: e.clientY };
      const hit = this.hit(e);
      if (this.hovered === hit?.button) return;
      this.closePreview();
      this.hovered?.classList.remove('over');
      this.hovered = hit?.button;
      this.hovered?.classList.add('over');
      scroll.classList.toggle('over-reference', !!hit);
      if (hit && !e.buttons && e.pointerType !== 'touch') this.schedulePreview(hit.pv, hit.reference, hit.primary);
    }, { passive: true, signal });
    scroll.addEventListener('pointerleave', () => {
      this.pointer = null;
      this.hovered?.classList.remove('over');
      this.hovered = null;
      scroll.classList.remove('over-reference');
      this.closePreview();
    }, { signal });
    scroll.addEventListener('click', (e) => {
      if (!e.detail || e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || getSelection().toString().trim()) return;
      if (this.press && Math.hypot(e.clientX - this.press[0], e.clientY - this.press[1]) > 5) return;
      const hit = this.hit(e);
      if (!hit || e.target.closest('.link-layer a[href^="http"]')) return;
      e.preventDefault();
      e.stopPropagation();
      this.activate(hit.pv, hit.reference, hit.primary);
    }, { capture: true, signal });
    const reposition = () => {
      if (!this.card.hidden) this.placeCard();
      if (!this.previewAnchor) return;
      const rect = this.previewAnchor.getBoundingClientRect();
      const p = this.pointer;
      const stillOver = p && p.x >= rect.left && p.x <= rect.right && p.y >= rect.top && p.y <= rect.bottom;
      if ((!stillOver && document.activeElement !== this.previewAnchor) || (!this.preview.hidden && !this.placePopup(this.preview, this.previewAnchor))) this.closePreview();
    };
    scroll.addEventListener('scroll', reposition, { passive: true, signal });
    addEventListener('resize', reposition, { signal });
    document.addEventListener('pointerdown', (e) => {
      this.closePreview();
      if (this.card.contains(e.target)) return;
      if (!this.card.hidden) this.closeCard();
      else this.request++;
    }, { capture: true, signal });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!this.card.hidden) this.closeCard(true);
      else if (!this.preview.hidden) this.closePreview();
      else if (this.origin && !e.target.closest?.('input, textarea, select, [contenteditable=true]')) this.goBack();
      else return;
      e.preventDefault();
      e.stopPropagation();
    }, { capture: true, signal });
  }

  pageModel(entry) {
    const key = `${entry.src}:${entry.index}`;
    if (!this.pages.has(key)) this.pages.set(key, (async () => {
      const page = await this.app.getPage(entry);
      const content = await page.getTextContent({ includeMarkedContent: true, disableNormalization: true });
      return readReferencePage(content.items.filter(it => typeof it.str === 'string'), page.getViewport({ scale: 1 }));
    })().catch(() => { this.pages.delete(key); return { links: [], citations: [], targets: [], runs: [] }; }));
    return this.pages.get(key);
  }

  async decorate(pv, spans, native, normalize) {
    const model = await this.pageModel(pv.entry);
    if (this.app.views.get(pv.key) !== pv || !spans[0]?.isConnected) return;
    pv.inner.querySelectorAll('.pdf-reference-layer, .pdf-reference-ink').forEach(layer => layer.remove());
    const layer = h('div', { class: 'pdf-reference-layer' });
    const darkInk = h('div', { class: 'pdf-reference-ink ink-dark', 'aria-hidden': 'true' });
    const lightInk = h('div', { class: 'pdf-reference-ink ink-light', 'aria-hidden': 'true' });
    const tintedLinks = new Set();
    const boxesFor = range => [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0).map(r => {
      const [x1, y1] = this.app.toLocal({ clientX: r.left, clientY: r.top }, pv);
      const [x2, y2] = this.app.toLocal({ clientX: r.right, clientY: r.bottom }, pv);
      return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x1 - x2), h: Math.abs(y1 - y2) };
    });
    const tint = box => {
      const { fg, bg } = this.app.sampleColors(pv, box.x, box.y, box.w, box.h);
      const paper = rgb(bg), ink = rgb(fg);
      const light = brightness(ink) > brightness(paper);
      // Leave the paper alone when its color would change under the blend.
      if (!paper.every((channel, i) => light ? channel <= LIGHT_TINT[i] : channel >= DARK_TINT[i])) return;
      const mark = h('span', { class: 'pdf-reference-ink-box' });
      setReferenceBounds(mark, box);
      (light ? lightInk : darkInk).append(mark);
    };
    pv.referenceHits = [];
    const displayed = spans.map(span => this.app.textRuns.get(span)?.item);
    const tables = readTableLinks(displayed, pv.page.getViewport({ scale: 1 }));
    const references = [...model.links.filter(ref => ref.kind !== 'table'), ...tables]
      .sort((a, b) => a.parts[0].index - b.parts[0].index || a.parts[0].from - b.parts[0].from);
    for (const reference of references) {
      const boxes = reference.parts.flatMap(part => {
        const span = spans[part.index], text = span?.firstChild;
        const raw = reference.kind === 'table' ? displayed[part.index]?.str : model.runs[part.index];
        if (text?.nodeType !== Node.TEXT_NODE || raw == null) return [];
        const offset = raw !== text.data && normalize(raw) === text.data ? index => normalize(raw.slice(0, index)).length : index => index;
        if (offset(part.to) > text.length || offset(part.from) === offset(part.to)) return [];
        const range = document.createRange();
        range.setStart(text, offset(part.from));
        range.setEnd(text, offset(part.to));
        return boxesFor(range);
      });
      if (!boxes.length) continue;
      const authored = native.find(n => boxes.some(b => overlap(b, n.box) > b.w * b.h * 0.46));
      const first = boxes[0];
      const isDestinationLabel = model.targets.some(target => target.kind === reference.kind && target.number === reference.number &&
        Math.abs(first.x - target.x) <= 3 && first.y < target.bottom && first.y + first.h > target.y);
      if (isDestinationLabel && !authored) continue;
      boxes.forEach(tint);
      if (authored) tintedLinks.add(authored);
      if (authored?.url && reference.kind !== 'table') continue;
      const item = { ...reference, native: authored?.dest };
      if (authored && !authored.reference) {
        authored.reference = item;
        authored.element.classList.add('pdf-reference-origin');
        authored.element.setAttribute('aria-label', item.label);
        if (item.kind === 'citation') authored.element.setAttribute('aria-haspopup', 'dialog');
      }
      for (const [i, b] of boxes.entries()) {
        const offTab = !!authored || i > 0;
        const button = h('button', { class: 'pdf-reference-link', type: 'button', 'data-reference-kind': item.kind,
          tabindex: offTab ? -1 : 0, 'aria-hidden': offTab ? 'true' : null, 'aria-label': item.label,
          'aria-haspopup': item.kind === 'citation' ? 'dialog' : null,
          onclick: () => this.activate(pv, item, authored?.element || button) });
        if (!offTab) {
          button.onfocus = () => { if (button.matches(':focus-visible')) this.schedulePreview(pv, item, button); };
          button.onblur = () => { if (this.previewAnchor === button) this.closePreview(); };
        }
        setReferenceBounds(button, b);
        pv.referenceHits.push({ ...b, pv, button, reference: item, primary: authored?.element || button });
        layer.append(button);
      }
    }
    // Authored links can have a large click rectangle or cover an image. Use only the text inside them.
    const remaining = native.filter(link => !tintedLinks.has(link));
    if (remaining.length) for (const span of spans) {
      if (!span.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(span);
      for (const box of boxesFor(range)) for (const link of remaining) {
        const clipped = intersect(box, link.box);
        if (clipped.w > 0 && clipped.h > box.h * 0.5) tint(clipped);
      }
    }
    pv.inner.append(...[darkInk, lightInk].filter(ink => ink.childElementCount), layer);
  }

  hit(e) {
    if (this.app.tools.tool !== 'select' || e.target.closest('input, textarea, select, [contenteditable=true], .a-text.is-edit')) return null;
    const pv = this.app.views.get(e.target.closest('.pdf-page')?.dataset.key);
    if (!pv?.referenceHits?.length) return null;
    const [x, y] = this.app.toLocal(e, pv);
    return pv.referenceHits.find(b => x >= b.x - 0.35 && x <= b.x + b.w + 0.35 && y >= b.y && y <= b.y + b.h);
  }

  sourcePosition(pv, trigger) {
    this.app.finishZoom();
    const s = this.app.scale, scroll = this.app.scrollEl;
    return { key: pv.key, pageNumber: this.app.state.pages.findIndex(p => p.key === pv.key) + 1,
      top: (scroll.scrollTop - pv.outer.offsetTop) / s, left: (scroll.scrollLeft - pv.outer.offsetLeft) / s, trigger };
  }

  async findEntries(pv, reference, native, stillCurrent = () => true) {
    const entries = [...new Map(this.app.state.pages.filter(p => p.src === pv.entry.src).map(p => [p.index, p])).values()];
    const citation = reference.kind === 'citation';
    if (citation) entries.reverse();
    else entries.sort((a, b) => Math.abs(a.index - pv.entry.index) - Math.abs(b.index - pv.entry.index));
    if (native) {
      const index = entries.findIndex(e => e.key === native.key);
      if (index > 0) entries.unshift(entries.splice(index, 1)[0]);
      if (!citation && index >= 0) entries.splice(1);
    }
    const found = [];
    for (let i = 0; i < entries.length; i += 4) {
      if (this.events.signal.aborted || !stillCurrent()) break;
      const batch = entries.slice(i, i + 4);
      const models = await Promise.all(batch.map(entry => this.pageModel(entry)));
      for (const [j, model] of models.entries()) {
        const matches = citation ? model.citations.filter(c => matchesCitation(c, reference)) :
          model.targets.filter(t => t.kind === reference.kind && t.number === reference.number);
        for (const item of matches) {
          if (reference.numbers && found.some(f => f.number === item.number)) continue;
          found.push({ ...item, key: batch[j].key });
        }
        if (found.length >= (reference.numbers?.length || 1)) return found.sort((a, b) => a.number - b.number);
      }
    }
    return found.sort((a, b) => a.number - b.number);
  }

  async activate(pv, reference, trigger) {
    if (this.app.tools.tool !== 'select') return;
    this.closePreview();
    this.closeCard();
    const request = ++this.request;
    const source = this.sourcePosition(pv, trigger);
    const native = reference.native && this.app.resolveDest(pv.entry.src, reference.native).catch(() => null);
    if (reference.kind === 'citation') {
      this.showCard(reference, trigger, [], null, true, source);
      const destination = await native;
      const matches = await this.findEntries(pv, reference, destination, () => request === this.request);
      if (request === this.request) this.showCard(reference, trigger, matches, destination, false, source);
      return;
    }
    const destination = await native;
    const [target] = await this.findEntries(pv, reference, destination, () => request === this.request);
    if (request !== this.request) return;
    if (target || destination) {
      const position = target ? await this.figurePosition(target) : destination;
      if (request === this.request) this.jump(position, source, target?.text || reference.label);
    } else if (reference.kind === 'footnote' && /^\d+$/.test(reference.number)) {
      const citation = { ...reference, kind: 'citation', label: `[${reference.number}]`, numbers: [+reference.number] };
      const entries = await this.findEntries(pv, citation, null, () => request === this.request);
      if (request !== this.request) return;
      if (entries.length) this.showCard(citation, trigger, entries, null, false, source);
      else toast('Footnote not found in this PDF');
    } else toast(`${reference.label} not found in this PDF`);
  }

  schedulePreview(pv, reference, anchor) {
    if (reference.kind === 'citation' || !this.card.hidden || this.app.tools.tool !== 'select') return;
    this.closePreview();
    const request = this.previewRequest;
    this.previewAnchor = anchor;
    const current = () => request === this.previewRequest && anchor.isConnected && this.app.tools.tool === 'select';
    this.previewTimer = setTimeout(async () => {
      if (!current() || getSelection().toString().trim()) return;
      const native = reference.native && await this.app.resolveDest(pv.entry.src, reference.native).catch(() => null);
      const [target] = await this.findEntries(pv, reference, native, current);
      if (!target || !current()) return;
      this.preview.textContent = target.text;
      this.preview.hidden = false;
      anchor.setAttribute('aria-describedby', this.preview.id);
      if (!this.placePopup(this.preview, anchor)) this.closePreview();
    }, 650);
  }

  closePreview() {
    if (!this.previewAnchor) return;
    this.previewRequest++;
    clearTimeout(this.previewTimer);
    this.previewAnchor.removeAttribute('aria-describedby');
    this.previewAnchor = null;
    this.preview.hidden = true;
  }

  async followNative(pv, native, trigger) {
    if (native.reference && this.app.tools.tool === 'select') return this.activate(pv, native.reference, trigger);
    const request = ++this.request;
    const source = this.sourcePosition(pv, trigger);
    const target = await this.app.resolveDest(pv.entry.src, native.dest).catch(() => null);
    if (target && request === this.request) this.jump(target, source);
  }

  async figurePosition(target) {
    const pv = this.app.views.get(target.key);
    if (!pv || (!FIGURES.has(target.kind) && target.kind !== 'table')) return target;
    const objects = target.kind === 'table' ? await this.app.pageTables(pv).catch(() => []) : await this.app.visibleGraphics(pv).catch(() => []);
    const distance = g => g.y >= target.bottom ? g.y - target.bottom : target.y - (g.y + g.h);
    const adjacent = objects.filter(g => g.w >= 26 && g.h >= 20 && g.y + g.h < pv.bh * 0.99 && g.h < pv.bh * 0.9 &&
      (target.kind === 'table' || ['image', 'vector'].includes(g.kind)) && distance(g) >= -8 && distance(g) <= 70 &&
      g.x + g.w >= target.x - 40 && g.x <= target.x + 110);
    adjacent.sort((a, b) => distance(a) - distance(b) || b.w * b.h - a.w * a.h);
    const graphic = adjacent[0];
    return graphic ? { ...target, x: graphic.x, y: Math.min(graphic.y, target.y) } : target;
  }

  jump(target, source, label) {
    const index = this.app.state.pages.findIndex(p => p.key === target.key);
    const pv = this.app.views.get(target.key);
    if (!pv || index < 0) return;
    this.closePreview();
    this.closeCard();
    this.app.finishZoom();
    const s = this.app.scale, scroll = this.app.scrollEl;
    const x = clamp(target.x ?? 0, 0, pv.bw), y = clamp(target.y ?? 0, 0, pv.bh);
    const point = { 90: [pv.bh - y, x], 180: [pv.bw - x, pv.bh - y], 270: [y, pv.bw - x] }[pv.entry.rot] || [x, y];
    const left = pv.outer.offsetLeft + point[0] * s;
    scroll.scrollTo({ top: Math.max(0, pv.outer.offsetTop + point[1] * s - 36),
      left: left >= scroll.scrollLeft && left < scroll.scrollLeft + scroll.clientWidth - 30 ? scroll.scrollLeft : Math.max(0, left - 42), behavior: 'instant' });
    this.app.cur = index;
    this.app.pageInput.value = index + 1;
    this.app.syncThumb();
    this.origin = { ...source, destination: target.key, landingOffset: (scroll.scrollTop - pv.outer.offsetTop) / s };
    const backLabel = `Back to page ${source.pageNumber}`;
    this.capsule.replaceChildren(
      h('button', { class: 'pdf-reference-back', type: 'button', title: label ? `${backLabel} · ${label}` : backLabel, onclick: () => this.goBack(), html: icon('left') }, backLabel),
      h('button', { class: 'pdf-reference-dismiss', type: 'button', 'aria-label': 'Dismiss', title: 'Dismiss', onclick: () => this.hideReturn(), html: icon('x') }),
    );
    this.capsule.hidden = false;
  }

  updateReadingPage(index) {
    if (!this.origin) return;
    const { destination, landingOffset } = this.origin;
    const targetIndex = this.app.state.pages.findIndex(p => p.key === destination);
    const page = this.app.views.get(destination);
    if (page && Math.abs(index - targetIndex) < 4) return;
    const scroll = this.app.scrollEl;
    if (page && Math.abs(scroll.scrollTop - page.outer.offsetTop - landingOffset * this.app.scale) < 2) return;
    const wasFocused = this.capsule.contains(document.activeElement);
    this.hideReturn();
    if (wasFocused) scroll.focus({ preventScroll: true });
  }

  hideReturn() {
    this.origin = null;
    this.capsule.hidden = true;
  }

  goBack() {
    if (!this.origin) return;
    const { key, top, left, trigger } = this.origin;
    this.hideReturn();
    const pv = this.app.views.get(key);
    if (!pv) return;
    this.app.finishZoom();
    const s = this.app.scale;
    this.app.scrollEl.scrollTo({ top: pv.outer.offsetTop + top * s, left: pv.outer.offsetLeft + left * s, behavior: 'instant' });
    this.app.cur = this.app.state.pages.findIndex(p => p.key === key);
    this.app.pageInput.value = this.app.cur + 1;
    this.app.syncThumb();
    (trigger?.isConnected ? trigger : this.app.scrollEl).focus({ preventScroll: true });
  }

  showCard(reference, anchor, entries, native, loading, source) {
    const focus = this.card.hidden || this.card.contains(document.activeElement);
    this.cardAnchor = anchor;
    this.card.setAttribute('aria-label', `Citation ${reference.label}`);
    const close = h('button', { class: 'pdf-citation-close', type: 'button', 'aria-label': 'Close', title: 'Close', onclick: () => this.closeCard(true), html: icon('x') });
    const body = h('div', { class: 'pdf-citation-body', 'aria-live': 'polite' });
    if (loading) body.append(h('p', { class: 'pdf-citation-empty' }, 'Finding the reference…'));
    else if (!entries.length) body.append(h('p', { class: 'pdf-citation-empty' }, 'No matching bibliography entry found in this PDF.'));
    for (const entry of entries) body.append(h('p', {}, entry.text));
    const target = entries[0] || native;
    const query = entries.length === 1 && entries[0].query ? entries[0].query : entries.length ? entries.map(e => e.query || e.text).join(' ') : reference.label;
    const footer = h('footer', {});
    if (target) footer.append(h('button', { class: 'pdf-citation-jump', type: 'button', title: 'Go to reference', 'aria-label': 'Go to reference', html: icon('book'), onclick: () => this.jump(target, source) }));
    const details = entries.map(entry => entry.text).filter(Boolean).join('\n\n') || (!loading ? reference.label : '');
    if (details) footer.append(h('button', { class: 'pdf-citation-jump', type: 'button', title: 'Copy reference', 'aria-label': 'Copy reference', html: icon('copy'), onclick: async () => {
      try { await navigator.clipboard.writeText(details); toast('Copied reference'); }
      catch { toast('Could not copy the reference', 'err'); }
    } }));
    footer.append(h('div', { class: 'pdf-citation-search', role: 'group', 'aria-label': 'Search for this reference' }, SEARCHES.map(([name, address]) => h('button', {
      type: 'button', class: 'pdf-citation-engine', title: name, 'aria-label': `Search ${name}`, html: MARKS[name],
      onclick: () => { const [page, tab] = address(query); this.closeCard(true); openWebPage(page, tab || page); },
    }))));
    this.card.replaceChildren(h('header', {}, h('strong', {}, reference.label), close), body, footer);
    this.card.hidden = false;
    anchor?.setAttribute('aria-expanded', 'true');
    this.placeCard();
    if (focus && !this.card.hidden) close.focus({ preventScroll: true });
  }

  placeCard() {
    if (!this.placePopup(this.card, this.cardAnchor)) this.closeCard();
  }

  placePopup(panel, trigger) {
    const anchor = trigger?.isConnected ? trigger.getBoundingClientRect() : null;
    const viewport = this.app.scrollEl.getBoundingClientRect();
    if (!anchor || anchor.bottom < viewport.top || anchor.top > viewport.bottom) return false;
    const gap = 9, inset = 12;
    const x = clamp(anchor.left, inset, Math.max(inset, innerWidth - panel.offsetWidth - inset));
    const below = anchor.bottom + gap;
    const y = below + panel.offsetHeight <= innerHeight - inset ? below : Math.max(inset, anchor.top - gap - panel.offsetHeight);
    Object.assign(panel.style, { left: `${Math.round(x)}px`, top: `${Math.round(y)}px` });
    return true;
  }

  closeCard(focus = false) {
    if (this.card.hidden) return;
    this.request++;
    this.card.hidden = true;
    this.cardAnchor?.setAttribute('aria-expanded', 'false');
    if (focus && this.cardAnchor?.isConnected) this.cardAnchor.focus({ preventScroll: true });
    this.cardAnchor = null;
  }

  destroy() {
    this.events.abort();
    this.request++;
    this.closePreview();
    this.card.remove();
    this.preview.remove();
    this.capsule.remove();
    this.pages.clear();
  }
}

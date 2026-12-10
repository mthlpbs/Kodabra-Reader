// Hyperlinks, footnotes, citations, and cross-references for the ebook reader (matching PDF reader UI).

import { clamp, h, icon, toast } from '../util.js';
import { openWebPage, linksOpenInSheet } from '../web-search.js';
import { scanInlineReferences, matchBookCitation, extractTargetsFromBlocks } from './book-ref-parser.js';

const queryText = (query) => encodeURIComponent(String(query || '').trim().slice(0, 500));
const SEARCHES = [
  ['Google', (query) => [`https://www.google.com/search?q=${queryText(query)}&igu=1`, `https://www.google.com/search?q=${queryText(query)}`]],
];
const MARKS = {
  Google: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.4h6.5a5.5 5.5 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.7z"/><path fill="#34A853" d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.9-3c-1.1.7-2.4 1.2-4 1.2-3.1 0-5.7-2.1-6.6-4.9H1.4v3.1C3.4 21.5 7.4 24 12 24z"/><path fill="#FBBC05" d="M5.4 14.4A7.2 7.2 0 0 1 5 12c0-.8.1-1.6.4-2.4V6.5H1.4A12 12 0 0 0 0 12c0 1.9.5 3.8 1.4 5.5l4-3.1z"/><path fill="#EA4335" d="M12 4.8c1.7 0 3.3.6 4.5 1.7l3.4-3.4C17.9 1.1 15.2 0 12 0 7.4 0 3.4 2.5 1.4 6.5l4 3.1C6.3 6.8 8.9 4.8 12 4.8z"/></svg>',
};

function isAuthoredFootnoteLink(a) {
  const epubType = (a.getAttribute('epub:type') || a.getAttribute('role') || '').toLowerCase();
  if (/noteref/.test(epubType)) return true;
  if (a.closest('sup')) return true;
  return /^\[?\*?\d{1,3}\]?$|^[†‡§]$/.test(a.textContent.trim());
}

/**
 * Decorate an EPUB/book chapter DOM node with inline hyperlinks, footnotes, citations,
 * and cross-references (preserving exact textContent character offsets).
 */
export function decorateChapterReferences(chEl) {
  if (!chEl) return;

  // 1. Tag authored links
  for (const a of chEl.querySelectorAll('a')) {
    if (a.target === '_blank' || /^https?:\/\//i.test(a.getAttribute('href') || '')) {
      a.classList.add('bk-ref', 'bk-ext-link');
      a.dataset.refKind = 'url';
    } else if (a.dataset.ch != null) {
      a.classList.add('bk-ref');
      a.dataset.refKind = isAuthoredFootnoteLink(a) ? 'footnote' : 'internal';
    }
  }

  // 2. Tag standalone <sup> footnote markers not already inside <a>
  for (const sup of chEl.querySelectorAll('sup')) {
    if (sup.closest('a, code, pre, svg')) continue;
    const t = sup.textContent.trim();
    if (/^(?:\d{1,3}|[*†‡§])$/.test(t)) {
      const wrap = document.createElement('a');
      wrap.href = '#';
      wrap.className = 'bk-ref';
      wrap.dataset.refKind = 'footnote';
      wrap.dataset.refNumber = t;
      wrap.dataset.refLabel = `Footnote ${t}`;
      while (sup.firstChild) wrap.append(sup.firstChild);
      sup.append(wrap);
    }
  }

  // 3. Walk text nodes to detect bare URLs, citations, cross-references, and superscript markers
  const walker = document.createTreeWalker(chEl, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.data || !node.data.trim()) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent || parent.closest('a, code, pre, script, style, svg, mark, .bk-ref')) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const nodes = [];
  let n;
  while ((n = walker.nextNode())) nodes.push(n);

  for (const textNode of nodes) {
    const matches = scanInlineReferences(textNode.data);
    if (!matches.length) continue;

    const frag = document.createDocumentFragment();
    let cursor = 0;
    for (const m of matches) {
      if (m.start > cursor) {
        frag.append(document.createTextNode(textNode.data.slice(cursor, m.start)));
      }
      const a = document.createElement('a');
      a.className = 'bk-ref';
      a.dataset.refKind = m.kind;
      a.dataset.refLabel = m.label;
      if (m.kind === 'url') {
        a.href = m.url;
        a.target = '_blank';
        a.rel = 'noopener';
        a.classList.add('bk-ext-link');
      } else {
        a.href = '#';
        if (m.number != null) a.dataset.refNumber = String(m.number);
        if (m.numbers) a.dataset.refNumbers = JSON.stringify(m.numbers);
        if (m.authors) a.dataset.refAuthors = JSON.stringify(m.authors);
        if (m.year) a.dataset.refYear = m.year;
      }
      a.textContent = textNode.data.slice(m.start, m.end);
      frag.append(a);
      cursor = m.end;
    }
    if (cursor < textNode.data.length) {
      frag.append(document.createTextNode(textNode.data.slice(cursor)));
    }
    textNode.replaceWith(frag);
  }
}

export class BookReferences {
  constructor(reader) {
    this.reader = reader;
    this.events = new AbortController();
    this.indexCache = null;
    this.previewTimer = 0;
    this.previewAnchor = null;
    this.cardAnchor = null;
    this.origin = null;

    const { signal } = this.events;
    this.card = h('section', { class: 'pdf-citation-card', role: 'dialog', 'aria-label': 'Citation', hidden: true });
    this.preview = h('div', { id: 'bk-reference-preview', class: 'pdf-reference-preview', role: 'tooltip', hidden: true });
    this.capsule = h('div', { class: 'pdf-reference-return', hidden: true, role: 'status' });
    reader.ui.view.append(this.card, this.preview, this.capsule);

    const pane = reader.pane;
    pane.addEventListener('pointerover', (e) => {
      if (e.pointerType === 'touch' || e.buttons) return;
      const link = e.target.closest?.('a[href], a.bk-ref');
      if (!link || !reader.content?.contains(link) || link === this.previewAnchor) return;
      this.schedulePreview(link);
    }, { passive: true, signal });

    pane.addEventListener('pointerout', (e) => {
      if (!this.previewAnchor) return;
      if (e.relatedTarget && this.previewAnchor.contains(e.relatedTarget)) return;
      this.closePreview();
    }, { passive: true, signal });

    pane.addEventListener('scroll', () => {
      this.closePreview();
      if (!this.card.hidden) this.placeCard();
    }, { passive: true, signal });

    addEventListener('resize', () => {
      this.closePreview();
      if (!this.card.hidden) this.placeCard();
    }, { signal });

    document.addEventListener('pointerdown', (e) => {
      this.closePreview();
      if (this.card.contains(e.target)) return;
      if (!this.card.hidden) this.closeCard();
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

  ensureIndex() {
    if (this.indexCache) return this.indexCache;
    const allTargets = [];
    const allCitations = [];
    const chapters = this.reader.book?.chapters || [];

    chapters.forEach((chObj, chIndex) => {
      const blocks = [];
      const root = chObj.node;
      if (!root) return;
      const els = root.querySelectorAll('[data-bk-block], h1, h2, h3, h4, h5, h6, figcaption, caption, aside, li, p');
      const seen = new Set();
      for (const el of els) {
        if (seen.has(el)) continue;
        seen.add(el);
        blocks.push({
          block: el.hasAttribute('data-bk-block') ? Number(el.getAttribute('data-bk-block')) : null,
          id: el.id || null,
          isHeading: /^H[1-6]$/.test(el.tagName),
          isFootnote: Boolean(el.closest('aside, footer, [epub\\:type~="footnote"], [epub\\:type~="endnote"], [role="doc-footnote"], [role="doc-endnote"], .footnote, .footnotes, .endnote, .endnotes')),
          text: el.textContent,
        });
      }
      const { targets, citations } = extractTargetsFromBlocks(chIndex, blocks);
      allTargets.push(...targets);
      allCitations.push(...citations);
    });

    this.indexCache = { targets: allTargets, citations: allCitations };
    return this.indexCache;
  }

  referenceFromEl(el) {
    const kind = el.dataset.refKind || (el.target === '_blank' ? 'url' : 'internal');
    const label = el.dataset.refLabel || el.textContent.trim();
    const ref = {
      kind,
      label,
      url: kind === 'url' ? el.getAttribute('href') : null,
      ch: el.dataset.ch != null ? Number(el.dataset.ch) : null,
      anchor: el.dataset.anchor || null,
      number: el.dataset.refNumber || null,
    };
    if (el.dataset.refNumbers) {
      try { ref.numbers = JSON.parse(el.dataset.refNumbers); } catch { /* ignore */ }
    }
    if (el.dataset.refAuthors) {
      try { ref.authors = JSON.parse(el.dataset.refAuthors); } catch { /* ignore */ }
    }
    if (el.dataset.refYear) ref.year = el.dataset.refYear;
    return ref;
  }

  resolveAuthoredTarget(ref) {
    if (ref.ch == null) return null;
    const chObj = this.reader.book?.chapters?.[ref.ch];
    if (!chObj) return null;
    if (ref.anchor) {
      const targetEl = chObj.node.querySelector('#' + CSS.escape(ref.anchor));
      if (targetEl) {
        let block = targetEl.closest('aside, li, p, section, div') || targetEl;
        if (block.textContent.length > 1500) block = targetEl.parentElement || targetEl;
        const text = block.textContent.replace(/\s+/g, ' ').trim();
        return { ch: ref.ch, anchor: ref.anchor, text, node: block };
      }
    }
    return { ch: ref.ch, anchor: null, text: chObj.title || `Section ${ref.ch + 1}` };
  }

  findMatches(ref) {
    if (ref.ch != null && ref.anchor) {
      const authored = this.resolveAuthoredTarget(ref);
      if (authored) return [authored];
    }
    const { targets, citations } = this.ensureIndex();
    if (ref.kind === 'citation') {
      return citations.filter((c) => matchBookCitation(c, ref));
    }
    const curCh = this.reader.ch || 0;
    const matches = targets.filter((t) => t.kind === ref.kind && t.number === ref.number);
    matches.sort((a, b) => Math.abs(a.ch - curCh) - Math.abs(b.ch - curCh));
    if (!matches.length && ref.kind === 'footnote' && /^\d+$/.test(ref.number || '')) {
      return citations.filter((c) => c.number === Number(ref.number));
    }
    return matches;
  }

  schedulePreview(link) {
    if (!this.card.hidden) return;
    this.closePreview();
    this.previewAnchor = link;
    const ref = this.referenceFromEl(link);
    if (ref.kind === 'citation') return;

    this.previewTimer = setTimeout(() => {
      if (!link.isConnected || this.previewAnchor !== link || getSelection().toString().trim()) return;
      let text = '';
      if (ref.kind === 'url') {
        text = ref.url || '';
      } else {
        const [match] = this.findMatches(ref);
        text = match?.text || '';
      }
      if (!text) return;
      this.preview.textContent = text.length > 260 ? text.slice(0, 257) + '…' : text;
      this.preview.hidden = false;
      link.setAttribute('aria-describedby', this.preview.id);
      if (!this.placePopup(this.preview, link)) this.closePreview();
    }, 500);
  }

  closePreview() {
    if (!this.previewAnchor) return;
    clearTimeout(this.previewTimer);
    this.previewAnchor.removeAttribute('aria-describedby');
    this.previewAnchor = null;
    this.preview.hidden = true;
  }

  openElement(a, forceNewTab = false) {
    if (!a) return false;
    const href = a.getAttribute('href') || '';
    if (a.target === '_blank' || /^https?:\/\//i.test(href)) {
      if (!forceNewTab && linksOpenInSheet() && /^https?:\/\//i.test(href)) {
        openWebPage(href, href);
      } else if (/^https?:\/\//i.test(href)) {
        window.open(href, '_blank', 'noopener');
      } else if (/^mailto:/i.test(href)) {
        location.href = href;
      }
      return true;
    }
    return this._activateRef(a);
  }

  handleClick(e) {
    const a = e.target.closest?.('a');
    if (!a || !this.reader.content?.contains(a)) return false;
    if (getSelection().toString().trim()) return false;

    const href = a.getAttribute('href') || '';
    if (a.target === '_blank' || /^https?:\/\//i.test(href)) {
      if (linksOpenInSheet() && /^https?:\/\//i.test(href)) {
        e.preventDefault();
        openWebPage(href, href);
      }
      return true;
    }

    e.preventDefault();
    return this._activateRef(a);
  }

  _activateRef(a) {
    this.closePreview();
    this.closeCard();
    const ref = this.referenceFromEl(a);
    const source = this.captureSource(a);

    if (ref.kind === 'citation' || ref.kind === 'footnote') {
      const matches = this.findMatches(ref);
      if (ref.kind === 'citation' || matches.length) {
        this.showCard(ref, a, matches, source);
        return true;
      }
      toast(`${ref.label} not found in this book`);
      return true;
    }

    if (ref.ch != null) {
      this.jumpToTarget({ ch: ref.ch, anchor: ref.anchor }, source, ref.label);
      return true;
    }

    const [match] = this.findMatches(ref);
    if (match) {
      this.jumpToTarget(match, source, match.text || ref.label);
    } else {
      toast(`${ref.label} not found in this book`);
    }
    return true;
  }

  captureSource(trigger) {
    const anchor = this.reader.captureReadingAnchor();
    return {
      anchor,
      ch: this.reader.ch,
      page: this.reader.page,
      mode: this.reader.s.mode,
      scrollTop: this.reader.pane.scrollTop,
      trigger,
      label: this.reader.s.mode === 'paged'
        ? `Back to page ${this.reader.page + 1}`
        : `Back to ${this.reader.tocTitleFor(this.reader.ch) || 'reading place'}`,
    };
  }

  async jumpToTarget(target, source, title) {
    this.closePreview();
    this.closeCard();
    if (target.anchor) {
      await this.reader.goTo(target.ch, { anchor: target.anchor });
    } else if (target.block != null) {
      await this.reader.goTo(target.ch, { anchorObj: { ch: target.ch, block: target.block, offset: 0, off: 0 } });
    } else {
      await this.reader.goTo(target.ch);
    }

    this.origin = source;
    this.capsule.replaceChildren(
      h('button', {
        class: 'pdf-reference-back',
        type: 'button',
        title: title ? `${source.label} · ${title}` : source.label,
        onclick: () => this.goBack(),
        html: icon('left'),
      }, source.label),
      h('button', {
        class: 'pdf-reference-dismiss',
        type: 'button',
        'aria-label': 'Dismiss',
        title: 'Dismiss',
        onclick: () => this.hideReturn(),
        html: icon('x'),
      }),
    );
    this.capsule.hidden = false;
  }

  async goBack() {
    if (!this.origin) return;
    const src = this.origin;
    this.hideReturn();
    if (src.mode === 'scroll' && this.reader.s.mode === 'scroll') {
      this.reader.pane.scrollTop = src.scrollTop;
      this.reader.afterMove();
    } else {
      await this.reader.goTo(src.anchor.ch, { anchorObj: src.anchor, off: src.anchor.off });
    }
    if (src.trigger?.isConnected) src.trigger.focus({ preventScroll: true });
  }

  hideReturn() {
    this.origin = null;
    this.capsule.hidden = true;
  }

  onNavigate() {
    this.closePreview();
    this.closeCard();
  }

  showCard(ref, anchor, matches, source) {
    this.cardAnchor = anchor;
    this.card.setAttribute('aria-label', ref.label || 'Reference');
    const close = h('button', {
      class: 'pdf-citation-close',
      type: 'button',
      'aria-label': 'Close',
      title: 'Close',
      onclick: () => this.closeCard(true),
      html: icon('x'),
    });
    const body = h('div', { class: 'pdf-citation-body', 'aria-live': 'polite' });
    if (!matches.length) {
      body.append(h('p', { class: 'pdf-citation-empty' }, 'No matching bibliography entry found in this book.'));
    } else {
      for (const m of matches) body.append(h('p', {}, m.text));
    }

    const primary = matches[0];
    const query = matches.length === 1 && matches[0].query
      ? matches[0].query
      : matches.length
        ? matches.map((m) => m.query || m.text).join(' ')
        : ref.label;

    const footer = h('footer', {});
    if (primary) {
      footer.append(h('button', {
        class: 'pdf-citation-jump',
        type: 'button',
        title: ref.kind === 'footnote' ? 'Go to note' : 'Go to reference',
        'aria-label': ref.kind === 'footnote' ? 'Go to note' : 'Go to reference',
        html: icon('book'),
        onclick: () => this.jumpToTarget(primary, source, ref.label),
      }));
    }
    const details = matches.map((m) => m.text).filter(Boolean).join('\n\n') || ref.label;
    if (details) {
      footer.append(h('button', {
        class: 'pdf-citation-jump',
        type: 'button',
        title: 'Copy reference',
        'aria-label': 'Copy reference',
        html: icon('copy'),
        onclick: async () => {
          try { await navigator.clipboard.writeText(details); toast('Copied reference'); }
          catch { toast('Could not copy the reference', 'err'); }
        },
      }));
    }
    if (ref.kind === 'citation') {
      footer.append(h('div', { class: 'pdf-citation-search', role: 'group', 'aria-label': 'Search for this reference' },
        SEARCHES.map(([name, address]) => h('button', {
          type: 'button',
          class: 'pdf-citation-engine',
          title: name,
          'aria-label': `Search ${name}`,
          html: MARKS[name],
          onclick: () => {
            const [page, tab] = address(query);
            this.closeCard(true);
            openWebPage(page, tab || page);
          },
        }))));
    }

    this.card.replaceChildren(h('header', {}, h('strong', {}, ref.label || 'Reference'), close), body, footer);
    this.card.hidden = false;
    anchor?.setAttribute('aria-expanded', 'true');
    this.placeCard();
    close.focus({ preventScroll: true });
  }

  placeCard() {
    if (!this.placePopup(this.card, this.cardAnchor)) this.closeCard();
  }

  placePopup(panel, trigger) {
    const anchor = trigger?.isConnected ? trigger.getBoundingClientRect() : null;
    const viewport = this.reader.pane.getBoundingClientRect();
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
    this.card.hidden = true;
    this.cardAnchor?.setAttribute('aria-expanded', 'false');
    if (focus && this.cardAnchor?.isConnected) this.cardAnchor.focus({ preventScroll: true });
    this.cardAnchor = null;
  }

  destroy() {
    this.events.abort();
    this.closePreview();
    this.card.remove();
    this.preview.remove();
    this.capsule.remove();
    this.indexCache = null;
  }
}

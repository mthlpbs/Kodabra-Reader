// Markdown reader & editor — GFM, offline LaTeX MathML, offline Mermaid SVG, Outline, Search, Inspector.
import { zoomControls, $, $$, h, icon, ib, clamp, toast, showMenu, hideMenu, selectionMenu, placeAnchoredPop, Library, TTS, kvGet, kvSet, downloadBlob, PAGE_THEMES, startLens, findBar, paintFindSteps, revealFindResult } from '../util.js';
import { openWebPage, linksOpenInSheet } from '../web-search.js';
import { svgMenuItems, imgMenuItems, tableMenuItems, linkMenuItems } from '../book/book-media.js';
import { renderMarkdown, toggleTaskInMarkdown, computeMarkdownStats } from './md-parser.js';
import { classifyImageSource, rewriteOnlineImageUrl, fetchImageBlobUrl, readImageFromDirHandle, normalizeRelativeAssetPath, inferRepoRawBaseUrls } from './md-images.js';
import { nestFlatToc, renderTocTree } from '../toc-tree.js';

const DEF = {
  mode: 'read', // 'read' | 'split' | 'edit'
  font: 'sans', // 'sans' | 'serif' | 'mono'
  size: 16,
  width: 'standard', // 'compact' | 'standard' | 'wide'
  syncScroll: true,
  splitRatio: 0.48,
};

const FONT_STACKS = {
  sans: '"InkSinhala",-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI Variable Text","Segoe UI",system-ui,sans-serif',
  serif: 'Georgia,"Palatino Linotype","Iowan Old Style",serif',
  mono: '"Cascadia Mono",Consolas,"SF Mono",ui-monospace,monospace',
};

const WIDTH_PX = { compact: '640px', standard: '780px', wide: '1040px' };

export async function open(ctx) {
  const app = new MarkdownApp(ctx);
  await app.init();
  return app;
}

class MarkdownApp {
  constructor(ctx) {
    this.ctx = ctx;
    this.ui = ctx.ui;
    this.hideChromePageColors = true;
    this.source = new TextDecoder('utf-8').decode(ctx.bytes);
    this.savedSource = this.source;
    this.dirty = false;
    this.sbTab = 'outline';
    this.searchState = { q: '', results: [], cur: -1 };
    this.headings = [];
    this.expandedOutlineIds = new Set();
    this.frontmatter = [];
    this.stats = computeMarkdownStats(this.source);
    this.syncingFrom = null;
    this.renderTimer = 0;
    this.scrollTrackRaf = 0;
    this.selBubbleTimer = 0;
    this.imageUrlCache = new Map();
    this.imageInflight = new Map();
    this.assetDirHandle = null;
    this.assetBaseSegs = [];
    this.imageHydrateSeq = 0;
    this.destroyed = false;
  }

  isDirty() { return this.dirty; }
  async discard() { /* nothing to discard */ }

  async init() {
    const saved = (await kvGet('markdownSettings')) || {};
    this.s = { ...DEF, ...saved };
    if (this.ctx.initialMode) this.s.mode = this.ctx.initialMode;
    this.assetDirHandle = this.ctx.dirHandle || await Library.getHandle('dir:' + this.ctx.id).catch(() => null);
    this.buildUI();
    this.applyAppearance();
    this.renderPreview({ immediate: true });
    this.setMode(this.s.mode, { save: false });
    this.ctx.toggleSidebar(this.headings.length >= 3);
  }

  buildUI() {
    const { view, center, right, sidebarContent } = this.ui;

    this.wrap = h('div', { class: 'md-wrap' });
    this.workspace = h('div', { class: 'md-workspace' });

    // Edit pane
    this.editPane = h('div', { class: 'md-edit-pane' });
    this.formatBar = this.buildFormatToolbar();
    this.textarea = h('textarea', {
      class: 'md-textarea',
      spellcheck: 'true',
      'aria-label': 'Markdown source editor',
    });
    this.textarea.value = this.source;
    this.editPane.append(this.formatBar, this.textarea);

    // Draggable split divider
    this.splitter = h('div', { class: 'md-splitter', role: 'separator', 'aria-orientation': 'vertical', title: 'Drag to resize editor' });

    // Read pane
    this.readPane = h('div', { class: 'md-read-pane', tabindex: -1 });
    this.article = h('article', { class: 'md-article' });
    this.readPane.append(this.article);

    this.workspace.append(this.editPane, this.splitter, this.readPane);
    this.wrap.append(this.workspace);
    view.append(this.wrap);

    // Topbar center: Read / Split / Edit segmented control
    const makeModeSeg = () => {
      const grp = h('div', { class: 'group md-mode-group', role: 'radiogroup', 'aria-label': 'Editor view mode' });
      const map = new Map();
      for (const [id, ic, label] of [['read', 'eye', 'Read'], ['split', 'split', 'Split'], ['edit', 'edit', 'Edit']]) {
        const b = h('button', {
          type: 'button',
          class: 'ib md-mode-btn',
          role: 'radio',
          'aria-checked': 'false',
          title: `${label} mode (Ctrl+E)`,
          html: `${icon(ic)}<span>${label}</span>`,
          onclick: () => this.setMode(id),
        });
        map.set(id, b);
        grp.append(b);
      }
      return { grp, map };
    };
    const topSeg = makeModeSeg();
    this.topModeBtns = topSeg.map;
    center.append(topSeg.grp);

    // Topbar right actions
    this.findBtn = ib('search', 'Find (Ctrl+F)', () => this.toggleSearch());
    this.copyMdBtn = ib('copy', 'Copy raw Markdown', () => this.copyRawMarkdown());
    this.speakBtn = ib('speak', 'Read aloud', () => this.speak());
    this.appearanceBtn = h('button', {
      type: 'button',
      class: 'ib',
      title: 'Appearance',
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
      html: icon('text-size'),
      onclick: () => this.appearancePop(),
    });
    this.saveBtn = ib('save', 'Save (Ctrl+S)', () => this.save());
    this.saveBtn.disabled = true;
    const downloadActions = this.ctx.downloadButton ? [this.ctx.downloadButton] : [];
    right.append(
      this.findBtn,
      this.copyMdBtn,
      ib('lens', 'Text recognition via Google Lens', () => startLens()),
      this.speakBtn,
      this.appearanceBtn,
      ...downloadActions,
      this.saveBtn,
      h('span', { class: 'sep' }),
    );
    const fullBtn = $('#btn-full'); if (fullBtn) { fullBtn.hidden = false; window.InkChrome?.syncFull?.(); }

    // Bottom floating capsule dock (matches .bk-dock / .comic-dock)
    this.dockStat = h('span', { class: 'md-dock-stat' });
    this.dockProg = h('span', { class: 'foot-pct md-dock-pct' }, '0%');
    const dockModeSeg = h('div', { class: 'md-dock-modes', role: 'radiogroup', 'aria-label': 'View mode' });
    this.dockModeBtns = new Map();
    for (const [id, ic, label] of [['read', 'eye', 'Read view'], ['split', 'split', 'Split view'], ['edit', 'edit', 'Edit view']]) {
      const b = ib(ic, label, () => this.setMode(id));
      this.dockModeBtns.set(id, b);
      dockModeSeg.append(b);
    }
    this.dock = h('div', { class: 'md-dock', role: 'region', 'aria-label': 'Markdown status and view controls' },
      this.dockStat,
      this.dockProg,
      h('span', { class: 'foot-rule' }),
      dockModeSeg,
      h('span', { class: 'foot-rule' }),
      ib('copy', 'Copy raw Markdown', () => this.copyRawMarkdown()));
    this.zoomGroup = zoomControls(() => this.s.size / DEF.size, value => {
      this.s.size = clamp(Math.round(value * DEF.size), 13, 26);
      this.applyAppearance();
      this.saveSettingsSoon();
    });
    this.dock.append(this.zoomGroup);
    view.append(this.dock);

    // Sidebar: Outline / Search / Inspector
    sidebarContent.innerHTML = '';
    const sbTabs = h('div', { class: 'sb-tabs' });
    this.sbButtons = {};
    for (const [id, ic, lbl] of [['outline', 'toc', 'Outline'], ['search', 'search', 'Search'], ['inspector', 'form', 'Inspector']]) {
      const b = h('button', {
        type: 'button',
        class: 'sb-tab',
        html: `${icon(ic)}<span>${lbl}</span>`,
        onclick: () => this.setSidebarTab(id),
      });
      this.sbButtons[id] = b;
      sbTabs.append(b);
    }
    this.sbBody = h('div', { class: 'sb-body' });
    sidebarContent.append(sbTabs, this.sbBody);

    this.wireEvents();
    this.updateDockStatus();
  }

  buildFormatToolbar() {
    const tools = [
      { label: 'H1', title: 'Heading 1', run: () => this.toggleLinePrefix('# ') },
      { label: 'H2', title: 'Heading 2', run: () => this.toggleLinePrefix('## ') },
      { label: 'H3', title: 'Heading 3', run: () => this.toggleLinePrefix('### ') },
      '|',
      { label: 'B', cls: 'bold', title: 'Bold (Ctrl+B)', run: () => this.wrapSelection('**', '**', 'bold text') },
      { label: 'I', cls: 'italic', title: 'Italic (Ctrl+I)', run: () => this.wrapSelection('*', '*', 'italic text') },
      { label: 'S', cls: 'strike', title: 'Strikethrough', run: () => this.wrapSelection('~~', '~~', 'text') },
      { label: '`', cls: 'mono', title: 'Inline code', run: () => this.wrapSelection('`', '`', 'code') },
      '|',
      { label: 'Link', title: 'Insert link (Ctrl+K)', run: () => this.insertLink() },
      { label: 'List', title: 'Bulleted list', run: () => this.toggleLinePrefix('- ') },
      { label: 'Task', title: 'Task checklist', run: () => this.toggleLinePrefix('- [ ] ') },
      { label: 'Quote', title: 'Blockquote / Callout', run: () => this.toggleLinePrefix('> ') },
      '|',
      { label: 'Table', title: 'Insert table', run: () => this.insertSnippet('\n| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n| Cell | Cell | Cell |\n') },
      { label: 'Math', title: 'Insert display equation', run: () => this.insertSnippet('\n$$\n\\sum_{i=1}^{n} x_i = \\frac{n(n+1)}{2}\n$$\n') },
      { label: 'Code', title: 'Insert code block', run: () => this.insertSnippet('\n```js\n\n```\n', -5) },
      { label: 'Diagram', title: 'Insert Mermaid diagram', run: () => this.insertSnippet('\n```mermaid\nflowchart LR\n  A[Start] --> B[Done]\n```\n') },
    ];
    const bar = h('div', { class: 'md-toolbar', role: 'toolbar', 'aria-label': 'Markdown formatting' });
    for (const item of tools) {
      if (item === '|') { bar.append(h('span', { class: 'md-tb-sep' })); continue; }
      const b = h('button', {
        type: 'button',
        class: 'md-tb-btn' + (item.cls ? ' ' + item.cls : ''),
        title: item.title,
        onclick: () => { this.textarea.focus(); item.run(); },
      }, item.label);
      bar.append(b);
    }
    return bar;
  }

  wireEvents() {
    // Live editing
    this.textarea.addEventListener('input', () => {
      this.source = this.textarea.value;
      this.setDirty(this.source !== this.savedSource);
      this.schedulePreviewRender();
      this.updateDockStatus();
    });
    this.textarea.addEventListener('click', () => this.updateDockStatus());
    this.textarea.addEventListener('keyup', () => this.updateDockStatus());

    // Smart Enter + Tab indentation inside editor
    this.textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        this.indentSelection(e.shiftKey);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        if (this.handleSmartEnter()) e.preventDefault();
      }
    });

    // Proportional scroll sync
    this.textarea.addEventListener('scroll', () => this.syncScrollFrom('edit'), { passive: true });
    this.readPane.addEventListener('scroll', () => {
      this.syncScrollFrom('read');
      this.onReadScroll();
    }, { passive: true });

    // Resizable Split divider
    this.splitter.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || this.s.mode !== 'split') return;
      e.preventDefault();
      this.splitter.setPointerCapture(e.pointerId);
      const rect = this.workspace.getBoundingClientRect();
      const mv = (ev) => {
        const ratio = clamp((ev.clientX - rect.left) / Math.max(1, rect.width), 0.22, 0.78);
        this.s.splitRatio = ratio;
        this.workspace.style.setProperty('--md-split', `${(ratio * 100).toFixed(2)}%`);
      };
      const up = () => {
        this.splitter.removeEventListener('pointermove', mv);
        this.splitter.removeEventListener('pointerup', up);
        this.splitter.removeEventListener('pointercancel', up);
        this.saveSettingsSoon();
      };
      this.splitter.addEventListener('pointermove', mv);
      this.splitter.addEventListener('pointerup', up);
      this.splitter.addEventListener('pointercancel', up);
    });

    // Rendered article interactions: task toggle, code/math/mermaid copy, heading anchor, link navigation
    this.article.addEventListener('change', (e) => {
      const cb = e.target.closest?.('input.md-task-cb');
      if (!cb) return;
      const idx = Number(cb.dataset.taskIdx);
      const updated = toggleTaskInMarkdown(this.source, idx);
      if (updated !== this.source) {
        const scrollTop = this.readPane.scrollTop;
        this.source = updated;
        this.textarea.value = updated;
        this.setDirty(this.source !== this.savedSource);
        this.renderPreview({ immediate: true });
        this.readPane.scrollTop = scrollTop;
      }
    });

    this.article.addEventListener('click', (e) => {
      const copyCodeBtn = e.target.closest?.('[data-copy-code]');
      if (copyCodeBtn) {
        const raw = copyCodeBtn.closest('.md-code-wrap')?.querySelector('code')?.dataset.raw ?? copyCodeBtn.closest('.md-code-wrap')?.querySelector('code')?.textContent ?? '';
        this.copyText(raw, 'Copied code');
        return;
      }
      const copyLatexBtn = e.target.closest?.('[data-copy-latex]');
      if (copyLatexBtn) {
        const raw = copyLatexBtn.closest('.md-math')?.dataset.latex || '';
        this.copyText(raw, 'Copied LaTeX source');
        return;
      }
      const copySvgBtn = e.target.closest?.('[data-copy-svg]');
      if (copySvgBtn) {
        const svg = copySvgBtn.closest('.md-mermaid')?.querySelector('svg')?.outerHTML || '';
        if (svg) this.copyText(svg, 'Copied diagram SVG');
        return;
      }
      const copyMermaidBtn = e.target.closest?.('[data-copy-mermaid]');
      if (copyMermaidBtn) {
        const raw = copyMermaidBtn.closest('.md-mermaid')?.dataset.mermaid || '';
        this.copyText(raw, 'Copied Mermaid source');
        return;
      }
      const link = e.target.closest?.('a[href]');
      if (link && this.article.contains(link)) {
        const href = link.getAttribute('href') || '';
        if (href.startsWith('#')) {
          e.preventDefault();
          const targetId = decodeURIComponent(href.slice(1));
          const target = this.article.querySelector('#' + CSS.escape(targetId));
          if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          if (link.classList.contains('md-h-anchor')) {
            toast('Jumped to section', '', 900);
          }
          return;
        }
        if (/^https?:\/\//i.test(href)) {
          e.preventDefault();
          if (linksOpenInSheet()) openWebPage(href, link.textContent.trim(), { anchorEl: link });
          else window.open(href, '_blank', 'noopener');
        }
      }
    });

    // Copy raw LaTeX when user copies rendered math selection (pluk-inc/markdown-preview parity)
    this.article.addEventListener('copy', (e) => {
      const sel = getSelection();
      if (!sel || sel.isCollapsed || !sel.rangeCount) return;
      const range = sel.getRangeAt(0);
      const container = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
      const mathEl = container?.closest?.('.md-math');
      if (mathEl?.dataset.latex) {
        e.preventDefault();
        const isBlock = mathEl.classList.contains('md-math-block');
        const payload = isBlock ? `$$\n${mathEl.dataset.latex}\n$$` : `$${mathEl.dataset.latex}$`;
        e.clipboardData?.setData('text/plain', payload);
        toast('Copied LaTeX formula', '', 1200);
      }
    });

    // Selection floating lookup bubble in Read view
    this.readPane.addEventListener('mouseup', (e) => {
      if (e.button !== 0 || !this.article.contains(e.target)) return;
      clearTimeout(this.selBubbleTimer);
      this.selBubbleTimer = setTimeout(() => {
        this.selBubbleTimer = 0;
        const sel = getSelection(), t = sel.toString().trim();
        if (!t || !sel.rangeCount || !this.article.contains(sel.anchorNode)) return;
        window.InkLookup.showBubble(t, sel.getRangeAt(0).getBoundingClientRect());
      }, 10);
    });
    const clearBubbleTimer = () => { clearTimeout(this.selBubbleTimer); this.selBubbleTimer = 0; };
    this.readPane.addEventListener('pointerdown', clearBubbleTimer, { capture: true });
    this.readPane.addEventListener('wheel', clearBubbleTimer, { capture: true, passive: true });

    // Rich context menu in Read view (reuses shared SVG / table / image / link / selection menus)
    this.readPane.addEventListener('contextmenu', (e) => {
      clearBubbleTimer();
      window.InkLookup.hideBubble();
      if (e.target.closest?.('input, textarea, select')) return;
      e.preventDefault();
      const groups = [];
      const text = getSelection().toString().trim();
      if (text && getSelection().rangeCount && this.article.contains(getSelection().anchorNode)) {
        const rect = getSelection().getRangeAt(0).getBoundingClientRect();
        groups.push(selectionMenu(text, rect));
      }
      const mathEl = e.target.closest?.('.md-math');
      if (mathEl?.dataset.latex) {
        groups.push([
          { icon: 'copy', label: 'Copy LaTeX source', run: () => this.copyText(mathEl.dataset.latex, 'Copied LaTeX source') },
        ]);
      }
      let svgEl = e.target.closest?.('svg');
      while (svgEl?.parentElement?.closest?.('svg') && this.article.contains(svgEl.parentElement.closest('svg'))) {
        svgEl = svgEl.parentElement.closest('svg');
      }
      if (svgEl && this.article.contains(svgEl) && !svgEl.closest('button')) {
        const mermaidSource = svgEl.closest('.md-mermaid')?.dataset.mermaid;
        const svgItems = svgMenuItems(svgEl, { scale: 2 });
        if (mermaidSource) svgItems.push({ icon: 'copy', label: 'Copy Mermaid source', run: () => this.copyText(mermaidSource, 'Copied Mermaid source') });
        groups.push(svgItems);
      } else {
        const imgEl = e.target.closest?.('img');
        if (imgEl && this.article.contains(imgEl)) groups.push(imgMenuItems(imgEl));
      }
      const linkEl = e.target.closest?.('a[href]');
      if (linkEl && this.article.contains(linkEl) && !linkEl.classList.contains('md-h-anchor')) {
        const href = linkEl.getAttribute('href') || '';
        groups.push(linkMenuItems(linkEl, {
          onOpen: () => {
            if (href.startsWith('#')) this.article.querySelector('#' + CSS.escape(decodeURIComponent(href.slice(1))))?.scrollIntoView({ behavior: 'smooth' });
            else openWebPage(href, linkEl.textContent.trim(), { anchorEl: linkEl });
          },
          onOpenNewTab: () => window.open(href, '_blank', 'noopener'),
        }));
      }
      const tableEl = e.target.closest?.('table');
      if (tableEl && this.article.contains(tableEl)) groups.push(tableMenuItems(tableEl, { scale: 2 }));

      if (!groups.length) {
        groups.push([
          { icon: 'copy', label: 'Copy raw Markdown', run: () => this.copyRawMarkdown() },
          { icon: 'edit', label: this.s.mode === 'read' ? 'Switch to Split editor' : 'Switch to Read view', run: () => this.setMode(this.s.mode === 'read' ? 'split' : 'read') },
          { icon: 'search', label: 'Find in document', kbd: 'Ctrl+F', run: () => this.openSearch() },
        ]);
      } else {
        groups.push([{ icon: 'copy', label: 'Copy raw Markdown', run: () => this.copyRawMarkdown() }]);
      }

      const items = [];
      for (const g of groups) {
        if (!g.length) continue;
        if (items.length) items.push('-');
        items.push(...g);
      }
      if (items.length) showMenu(e.clientX, e.clientY, items);
      else hideMenu();
    });

    // Global keyboard shortcuts
    this.onKey = (e) => {
      if ($('.modal-bg')) return;
      const inEditor = e.target === this.textarea;
      const inOtherInput = !inEditor && e.target.closest?.('input,textarea,select,[contenteditable=true]');
      if (inOtherInput) return;
      const c = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (c && k === 's') { e.preventDefault(); this.save(); return; }
      if (c && k === 'f') { e.preventDefault(); this.openSearch(); return; }
      if (c && k === 'p') { e.preventDefault(); this.print(); return; }
      if (c && k === 'e') {
        e.preventDefault();
        const order = ['read', 'split', 'edit'];
        this.setMode(order[(order.indexOf(this.s.mode) + 1) % order.length]);
        return;
      }
      if (inEditor && c && k === 'b') { e.preventDefault(); this.wrapSelection('**', '**', 'bold text'); return; }
      if (inEditor && c && k === 'i') { e.preventDefault(); this.wrapSelection('*', '*', 'italic text'); return; }
      if (inEditor && c && k === 'k') { e.preventDefault(); this.insertLink(); return; }
    };
    addEventListener('keydown', this.onKey);
  }

  /* ============ Editor helpers ============ */
  wrapSelection(before, after, placeholder) {
    const ta = this.textarea;
    const start = ta.selectionStart, end = ta.selectionEnd;
    const selected = ta.value.slice(start, end) || placeholder;
    ta.setRangeText(before + selected + after, start, end, 'select');
    if (start === end) {
      ta.selectionStart = start + before.length;
      ta.selectionEnd = start + before.length + selected.length;
    }
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  insertLink() {
    const ta = this.textarea;
    const start = ta.selectionStart, end = ta.selectionEnd;
    const sel = ta.value.slice(start, end) || 'link text';
    const text = `[${sel}](https://example.com)`;
    ta.setRangeText(text, start, end, 'select');
    ta.selectionStart = start + sel.length + 3;
    ta.selectionEnd = start + sel.length + 3 + 'https://example.com'.length;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  insertSnippet(snippet, cursorOffsetFromEnd = 0) {
    const ta = this.textarea;
    const start = ta.selectionStart, end = ta.selectionEnd;
    ta.setRangeText(snippet, start, end, 'end');
    if (cursorOffsetFromEnd) {
      const pos = ta.selectionEnd + cursorOffsetFromEnd;
      ta.selectionStart = ta.selectionEnd = Math.max(0, pos);
    }
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  toggleLinePrefix(prefix) {
    const ta = this.textarea;
    const v = ta.value;
    const lineStart = v.lastIndexOf('\n', ta.selectionStart - 1) + 1;
    let lineEnd = v.indexOf('\n', ta.selectionEnd);
    if (lineEnd < 0) lineEnd = v.length;
    const block = v.slice(lineStart, lineEnd).split('\n');
    const allHave = block.every((l) => l.startsWith(prefix));
    const next = block.map((l) => (allHave ? l.slice(prefix.length) : prefix + l)).join('\n');
    ta.setRangeText(next, lineStart, lineEnd, 'end');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  indentSelection(outdent) {
    const ta = this.textarea;
    const v = ta.value;
    const start = ta.selectionStart, end = ta.selectionEnd;
    const lineStart = v.lastIndexOf('\n', start - 1) + 1;
    let lineEnd = v.indexOf('\n', end);
    if (lineEnd < 0) lineEnd = v.length;
    if (start === end && !outdent) {
      ta.setRangeText('  ', start, end, 'end');
    } else {
      const lines = v.slice(lineStart, lineEnd).split('\n');
      const next = lines.map((l) => (outdent ? l.replace(/^ {1,2}|\t/, '') : '  ' + l)).join('\n');
      ta.setRangeText(next, lineStart, lineEnd, 'select');
    }
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  handleSmartEnter() {
    const ta = this.textarea;
    const pos = ta.selectionStart;
    if (pos !== ta.selectionEnd) return false;
    const v = ta.value;
    const lineStart = v.lastIndexOf('\n', pos - 1) + 1;
    const line = v.slice(lineStart, pos);
    const m = /^(\s*(?:[-*+] (?:\[[ xX]\] )?|(\d+)\. ))(.*)$/.exec(line);
    if (!m) return false;
    const [, fullPrefix, numStr, rest] = m;
    if (!rest.trim()) {
      ta.setRangeText('', lineStart, pos, 'end');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }
    const nextPrefix = numStr
      ? fullPrefix.replace(/\d+/, String(+numStr + 1))
      : fullPrefix.replace(/\[[xX]\]/, '[ ]');
    ta.setRangeText('\n' + nextPrefix, pos, pos, 'end');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }

  /* ============ Mode, preview & tables ============ */
  setMode(mode, { save = true } = {}) {
    this.s.mode = mode;
    this.workspace.dataset.mode = mode;
    this.workspace.style.setProperty('--md-split', `${((this.s.splitRatio || 0.48) * 100).toFixed(2)}%`);
    this.editPane.hidden = mode === 'read';
    this.splitter.hidden = mode !== 'split';
    this.readPane.hidden = mode === 'edit';
    for (const [id, b] of this.topModeBtns) {
      b.classList.toggle('on', id === mode);
      b.setAttribute('aria-checked', String(id === mode));
    }
    for (const [id, b] of this.dockModeBtns) {
      b.classList.toggle('on', id === mode);
      b.setAttribute('aria-checked', String(id === mode));
    }
    if (mode !== 'edit') this.renderPreview({ immediate: true });
    if (mode === 'edit') setTimeout(() => this.textarea.focus({ preventScroll: true }), 0);
    this.updateDockStatus();
    if (save) this.saveSettingsSoon();
  }

  applyAppearance() {
    this.zoomGroup?.refresh();
    const st = this.article.style;
    st.setProperty('--md-font', FONT_STACKS[this.s.font] || FONT_STACKS.sans);
    st.setProperty('--md-size', this.s.size + 'px');
    st.setProperty('--md-max-w', WIDTH_PX[this.s.width] || WIDTH_PX.standard);
  }

  schedulePreviewRender() {
    clearTimeout(this.renderTimer);
    this.renderTimer = setTimeout(() => {
      if (!this.destroyed && this.s.mode !== 'edit') this.renderPreview({ immediate: true });
    }, 100);
  }

  renderPreview() {
    const res = renderMarkdown(this.source, { baseUrl: this.ctx.meta?.source || '' });
    this.headings = res.headings;
    this.frontmatter = res.frontmatter;
    this.stats = res.stats;

    let fmHtml = '';
    if (res.frontmatter.length) {
      const pills = res.frontmatter.slice(0, 6).map(([k, v]) =>
        `<span class="md-fm-chip"><b>${esc(k)}</b><span>${esc(v)}</span></span>`).join('');
      fmHtml = `<div class="md-fm-bar" aria-label="Document metadata">${pills}</div>`;
    }

    const tpl = document.createElement('template');
    tpl.innerHTML = fmHtml + res.html;
    for (const srcEl of tpl.content.querySelectorAll('picture source[srcset]')) {
      const rawSrcset = srcEl.getAttribute('srcset') || '';
      srcEl.dataset.mdSrcset = rawSrcset;
      const firstToken = rawSrcset.split(',')[0]?.trim().split(/\s+/)[0] || '';
      const kind = classifyImageSource(firstToken);
      if (kind === 'http') {
        srcEl.setAttribute('srcset', rawSrcset.split(',').map((part) => {
          const tr = part.trim();
          if (!tr) return '';
          const ws = /\s+/.exec(tr);
          if (!ws) return rewriteOnlineImageUrl(tr);
          return rewriteOnlineImageUrl(tr.slice(0, ws.index)) + tr.slice(ws.index);
        }).filter(Boolean).join(', '));
      } else if (kind === 'file' || kind === 'relative') {
        srcEl.removeAttribute('srcset');
      }
    }
    for (const img of tpl.content.querySelectorAll('img')) {
      img.referrerPolicy = 'no-referrer';
      const rawSrc = img.getAttribute('src') || '';
      img.dataset.mdSrc = rawSrc;
      const kind = classifyImageSource(rawSrc);
      if (kind === 'http') {
        const rewritten = rewriteOnlineImageUrl(rawSrc);
        img.dataset.mdResolved = rewritten;
        img.src = this.imageUrlCache.get(rewritten) || rewritten;
      } else if (kind === 'file' || kind === 'relative') {
        const cached = this.imageUrlCache.get(rawSrc);
        if (cached) {
          img.src = cached;
        } else {
          img.removeAttribute('src');
          img.dataset.mdPending = '1';
        }
      }
    }
    this.article.replaceChildren(tpl.content);
    this.installResizableTables();
    this.paintSearchHighlights();
    this.refreshSidebar();
    this.updateDockStatus();
    this.syncActiveHeading();
    this.hydrateImages(++this.imageHydrateSeq);
  }

  getOrFetchImage(url) {
    if (this.imageUrlCache.has(url)) return Promise.resolve(this.imageUrlCache.get(url));
    const key = 'fetch:' + url;
    if (this.imageInflight.has(key)) return this.imageInflight.get(key);
    const p = fetchImageBlobUrl(url).then((blobUrl) => {
      if (this.destroyed) { URL.revokeObjectURL(blobUrl); throw new Error('Destroyed'); }
      this.imageUrlCache.set(url, blobUrl);
      return blobUrl;
    }).finally(() => { this.imageInflight.delete(key); });
    this.imageInflight.set(key, p);
    return p;
  }

  relativeAssetPathFromFileUrl(rawSrc) {
    const metaSrc = this.ctx.meta?.source || '';
    try {
      const u = new URL(rawSrc);
      if (u.protocol !== 'file:') return '';
      if (/^file:/i.test(metaSrc)) {
        const baseDir = new URL('./', metaSrc).href;
        if (rawSrc.toLowerCase().startsWith(baseDir.toLowerCase())) {
          return decodeURIComponent(rawSrc.slice(baseDir.length).split(/[?#]/)[0]).replace(/^\/+/, '');
        }
      }
      if (!/^\/[A-Za-z]:/.test(u.pathname)) {
        return decodeURIComponent(u.pathname).replace(/^\/+/, '');
      }
    } catch { /* ignore */ }
    return '';
  }

  async fetchLocalImageViaCompanion(relPath) {
    const metaSrc = this.ctx.meta?.source || '';
    const cleanRel = String(relPath ?? '').trim().replace(/^[\\/]+/, '');
    if (!metaSrc || !cleanRel || typeof chrome?.runtime?.sendNativeMessage !== 'function') {
      throw new Error('Companion unavailable');
    }
    const cacheKey = 'nm:' + metaSrc + '::' + cleanRel;
    if (this.imageUrlCache.has(cacheKey)) return this.imageUrlCache.get(cacheKey);
    if (this.imageInflight.has(cacheKey)) return this.imageInflight.get(cacheKey);
    const p = new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendNativeMessage(
          'com.kodabra.reader.companion',
          { cmd: 'read_asset', mdFile: metaSrc, relPath: cleanRel },
          (resp) => {
            const err = chrome.runtime.lastError;
            if (err || !resp?.ok || !resp?.base64) {
              reject(new Error(err?.message || resp?.error || 'Could not read asset via companion'));
              return;
            }
            try {
              const bin = atob(resp.base64);
              const bytes = new Uint8Array(bin.length);
              for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
              let mime = resp.mime || 'application/octet-stream';
              let blob;
              if (/svg/i.test(mime)) {
                let text = new TextDecoder('utf-8').decode(bytes);
                if (!/xmlns\s*=/i.test(text)) {
                  text = text.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
                }
                blob = new Blob([text], { type: 'image/svg+xml' });
              } else {
                blob = new Blob([bytes], { type: mime });
              }
              const blobUrl = URL.createObjectURL(blob);
              if (this.destroyed) {
                URL.revokeObjectURL(blobUrl);
                reject(new Error('Destroyed'));
                return;
              }
              this.imageUrlCache.set(cacheKey, blobUrl);
              resolve(blobUrl);
            } catch (convErr) {
              reject(convErr);
            }
          }
        );
      } catch (callErr) {
        reject(callErr);
      }
    }).finally(() => { this.imageInflight.delete(cacheKey); });
    this.imageInflight.set(cacheKey, p);
    return p;
  }

  getOrReadLocalImage(dirHandle, rawPath, baseSegs = this.assetBaseSegs) {
    if (this.imageUrlCache.has(rawPath)) return Promise.resolve(this.imageUrlCache.get(rawPath));
    const key = 'dir:' + (baseSegs || []).join('/') + '::' + rawPath;
    if (this.imageInflight.has(key)) return this.imageInflight.get(key);
    const p = readImageFromDirHandle(dirHandle, rawPath, baseSegs).then((blobUrl) => {
      if (this.destroyed) { URL.revokeObjectURL(blobUrl); throw new Error('Destroyed'); }
      this.imageUrlCache.set(rawPath, blobUrl);
      return blobUrl;
    }).finally(() => { this.imageInflight.delete(key); });
    this.imageInflight.set(key, p);
    return p;
  }

  async resolveLocalDirectoryAccess() {
    if (this.assetDirHandle) {
      const state = await this.assetDirHandle.queryPermission?.({ mode: 'read' }).catch(() => 'denied');
      if (state === 'granted') {
        if (this.ctx.fileHandle) {
          const rel = await this.assetDirHandle.resolve(this.ctx.fileHandle).catch(() => null);
          this.assetBaseSegs = Array.isArray(rel) ? rel.slice(0, -1) : [];
        } else {
          this.assetBaseSegs = [];
        }
        return 'granted';
      }
    }
    if (this.ctx.fileHandle) {
      const handles = await Library.dirHandles();
      for (const hnd of handles) {
        const state = await hnd.queryPermission?.({ mode: 'read' }).catch(() => 'denied');
        if (state !== 'granted') continue;
        const rel = await hnd.resolve(this.ctx.fileHandle).catch(() => null);
        if (Array.isArray(rel)) {
          this.assetDirHandle = hnd;
          this.assetBaseSegs = rel.slice(0, -1);
          await Library.putHandle('dir:' + this.ctx.id, hnd);
          return 'granted';
        }
      }
    }
    return 'none';
  }

  async attachAssetsFolder() {
    try {
      if (this.assetDirHandle) {
        let perm = await this.assetDirHandle.queryPermission?.({ mode: 'read' });
        if (perm === 'prompt') perm = await this.assetDirHandle.requestPermission?.({ mode: 'read' });
        if (perm === 'granted') {
          if (this.ctx.fileHandle) {
            const rel = await this.assetDirHandle.resolve(this.ctx.fileHandle).catch(() => null);
            this.assetBaseSegs = Array.isArray(rel) ? rel.slice(0, -1) : [];
          }
          await Library.addRootHandle(this.assetDirHandle);
          this.hydrateImages(++this.imageHydrateSeq);
          toast('Folder access granted', '', 1400);
          return;
        }
      }
      if (typeof window.showDirectoryPicker !== 'function') {
        toast('Folder picker is not available in this browser', 'err');
        return;
      }
      const handle = await window.showDirectoryPicker({ mode: 'read' });
      this.assetDirHandle = handle;
      if (this.ctx.fileHandle) {
        const rel = await handle.resolve(this.ctx.fileHandle).catch(() => null);
        this.assetBaseSegs = Array.isArray(rel) ? rel.slice(0, -1) : [];
      } else {
        this.assetBaseSegs = [];
      }
      await Library.putHandle('dir:' + this.ctx.id, handle);
      await Library.addRootHandle(handle);
      this.hydrateImages(++this.imageHydrateSeq);
      toast('Linked folder: ' + handle.name, '', 1600);
    } catch (e) {
      if (e?.name !== 'AbortError') toast('Could not access folder: ' + (e?.message || e), 'err');
    }
  }

  async hydratePictureHttpSources(img, seq) {
    const picture = img.closest('picture');
    if (!picture) return;
    for (const srcEl of picture.querySelectorAll('source[data-md-srcset]')) {
      const rawSrcset = srcEl.dataset.mdSrcset || '';
      const resolvedParts = await Promise.all(rawSrcset.split(',').map(async (part) => {
        const tr = part.trim();
        if (!tr) return '';
        const ws = /\s+/.exec(tr);
        const u = ws ? tr.slice(0, ws.index) : tr;
        const desc = ws ? tr.slice(ws.index) : '';
        if (classifyImageSource(u) !== 'http') return '';
        try {
          return (await this.getOrFetchImage(rewriteOnlineImageUrl(u))) + desc;
        } catch {
          return '';
        }
      }));
      if (seq !== this.imageHydrateSeq || this.destroyed || !srcEl.isConnected) return;
      const clean = resolvedParts.filter(Boolean).join(', ');
      if (clean) srcEl.setAttribute('srcset', clean);
      else srcEl.remove();
    }
  }

  async hydrateImages(seq) {
    const dirState = await this.resolveLocalDirectoryAccess();
    if (seq !== this.imageHydrateSeq || this.destroyed) return;

    const repoBases = [
      ...(this.ctx.assetBaseUrl ? [this.ctx.assetBaseUrl] : []),
      ...inferRepoRawBaseUrls(this.source),
    ];
    const fetchFromRepoBases = async (rawPath) => {
      if (!repoBases.length) throw new Error('No repo base');
      const cleanRel = String(rawPath ?? '').trim().replace(/^[\\/]+/, '');
      if (!cleanRel) throw new Error('Empty path');
      let lastErr;
      for (const base of repoBases) {
        try {
          const absUrl = new URL(cleanRel, base).href;
          return await this.getOrFetchImage(absUrl);
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr || new Error('Not found in repo');
    };

    const tasks = [];

    // Hydrate <picture><source srcset> for local paths
    for (const srcEl of $$('picture source[data-md-srcset]', this.article)) {
      const rawSrcset = srcEl.dataset.mdSrcset || '';
      const firstToken = rawSrcset.split(',')[0]?.trim().split(/\s+/)[0] || '';
      const kind = classifyImageSource(firstToken);
      if (kind !== 'file' && kind !== 'relative') continue;
      tasks.push((async () => {
        const resolvedParts = await Promise.all(rawSrcset.split(',').map(async (part) => {
          const tr = part.trim();
          if (!tr) return '';
          const ws = /\s+/.exec(tr);
          const u = ws ? tr.slice(0, ws.index) : tr;
          const desc = ws ? tr.slice(ws.index) : '';
          const uKind = classifyImageSource(u);
          try {
            if (uKind === 'file') {
              try {
                return (await this.getOrFetchImage(u)) + desc;
              } catch {
                const rel = this.relativeAssetPathFromFileUrl(u);
                if (rel) {
                  if (this.ctx.assetBaseUrl) {
                    try {
                      return (await this.getOrFetchImage(new URL(rel, this.ctx.assetBaseUrl).href)) + desc;
                    } catch { /* fall through to companion */ }
                  }
                  try {
                    return (await this.fetchLocalImageViaCompanion(rel)) + desc;
                  } catch { /* fall through */ }
                }
              }
            }
            if (uKind === 'relative') {
              if (dirState === 'granted' && this.assetDirHandle) {
                try {
                  return (await this.getOrReadLocalImage(this.assetDirHandle, u, this.assetBaseSegs)) + desc;
                } catch { /* fall through to repo/companion */ }
              }
              if (repoBases.length) {
                try {
                  const blobUrl = await fetchFromRepoBases(u);
                  this.imageUrlCache.set(u, blobUrl);
                  return blobUrl + desc;
                } catch { /* fall through to companion */ }
              }
              const blobUrl = await this.fetchLocalImageViaCompanion(u);
              this.imageUrlCache.set(u, blobUrl);
              return blobUrl + desc;
            }
          } catch { /* fall back */ }
          return '';
        }));
        if (seq !== this.imageHydrateSeq || this.destroyed || !srcEl.isConnected) return;
        const clean = resolvedParts.filter(Boolean).join(', ');
        if (clean) srcEl.setAttribute('srcset', clean);
        else srcEl.remove();
      })());
    }

    for (const img of $$('img[data-md-src]', this.article)) {
      const rawSrc = img.dataset.mdSrc || '';
      const kind = classifyImageSource(rawSrc);
      if (kind === 'http') {
        const resolved = img.dataset.mdResolved || rewriteOnlineImageUrl(rawSrc);
        if (this.imageUrlCache.has(resolved)) continue;
        const tryFallback = async () => {
          if (seq !== this.imageHydrateSeq || this.destroyed || !img.isConnected) return;
          if (img.dataset.mdFallbackTried === '1') {
            img.classList.add('md-img-broken');
            if (!img.title) img.title = 'Could not load image: ' + rawSrc;
            return;
          }
          img.dataset.mdFallbackTried = '1';
          try {
            await this.hydratePictureHttpSources(img, seq);
            const blobUrl = await this.getOrFetchImage(resolved);
            if (seq !== this.imageHydrateSeq || this.destroyed || !img.isConnected) return;
            img.classList.remove('md-img-broken');
            img.src = blobUrl;
          } catch {
            if (seq !== this.imageHydrateSeq || this.destroyed || !img.isConnected) return;
            img.classList.add('md-img-broken');
            if (!img.title) img.title = 'Could not load image: ' + rawSrc;
          }
        };
        img.addEventListener('error', tryFallback);
        if (img.complete && img.naturalWidth === 0) tasks.push(tryFallback());
      } else if (kind === 'file') {
        tasks.push((async () => {
          try {
            const blobUrl = await this.getOrFetchImage(rawSrc);
            if (seq !== this.imageHydrateSeq || this.destroyed || !img.isConnected) return;
            delete img.dataset.mdPending;
            img.classList.remove('md-img-broken');
            img.src = blobUrl;
            return;
          } catch {
            // 1. Companion loopback asset server / Native Messaging host (works even without Allow access to file URLs)
            const relFromMd = this.relativeAssetPathFromFileUrl(rawSrc);
            if (relFromMd) {
              if (this.ctx.assetBaseUrl) {
                try {
                  const absUrl = new URL(relFromMd, this.ctx.assetBaseUrl).href;
                  const blobUrl = await this.getOrFetchImage(absUrl);
                  if (seq !== this.imageHydrateSeq || this.destroyed || !img.isConnected) return;
                  delete img.dataset.mdPending;
                  img.classList.remove('md-img-broken');
                  img.src = blobUrl;
                  return;
                } catch { /* fall through to Native Messaging companion */ }
              }
              try {
                const blobUrl = await this.fetchLocalImageViaCompanion(relFromMd);
                if (seq !== this.imageHydrateSeq || this.destroyed || !img.isConnected) return;
                delete img.dataset.mdPending;
                img.classList.remove('md-img-broken');
                img.src = blobUrl;
                return;
              } catch { /* fall through */ }
            }
            // 2. If a root-relative path was resolved against file:/// root instead of the file's directory, retry against meta.source
            const metaSrc = this.ctx.meta?.source || '';
            if (/^file:/i.test(metaSrc)) {
              try {
                const u = new URL(rawSrc);
                if (u.protocol === 'file:' && !/^\/[A-Za-z]:/.test(u.pathname)) {
                  const relFromFileDir = new URL(u.pathname.replace(/^\/+/, ''), metaSrc).href;
                  if (relFromFileDir !== rawSrc) {
                    const blobUrl = await this.getOrFetchImage(relFromFileDir);
                    if (seq !== this.imageHydrateSeq || this.destroyed || !img.isConnected) return;
                    delete img.dataset.mdPending;
                    img.classList.remove('md-img-broken');
                    img.src = blobUrl;
                    return;
                  }
                }
              } catch { /* fall through */ }
            }
            // 3. Try linked directory handle as fallback if available
            if (dirState === 'granted' && this.assetDirHandle) {
              const segs = normalizeRelativeAssetPath(relFromMd || rawSrc.replace(/^file:\/+/i, ''));
              const candidatePath = relFromMd || segs?.slice(-1)?.join('/');
              if (candidatePath) {
                try {
                  const blobUrl = await this.getOrReadLocalImage(this.assetDirHandle, candidatePath, this.assetBaseSegs);
                  if (seq !== this.imageHydrateSeq || this.destroyed || !img.isConnected) return;
                  delete img.dataset.mdPending;
                  img.classList.remove('md-img-broken');
                  img.src = blobUrl;
                  return;
                } catch { /* fall through */ }
              }
            }
          }
          if (seq !== this.imageHydrateSeq || this.destroyed || !img.isConnected) return;
          img.classList.add('md-img-broken');
          img.title = 'Could not access local image: ' + rawSrc;
        })());
      } else if (kind === 'relative') {
        tasks.push((async () => {
          let blobUrl = '';
          if (dirState === 'granted' && this.assetDirHandle) {
            try {
              blobUrl = await this.getOrReadLocalImage(this.assetDirHandle, rawSrc, this.assetBaseSegs);
            } catch { /* fall through to repo raw URL */ }
          }
          if (!blobUrl && repoBases.length) {
            try {
              blobUrl = await fetchFromRepoBases(rawSrc);
              this.imageUrlCache.set(rawSrc, blobUrl);
            } catch { /* fall through */ }
          }
          if (!blobUrl) {
            try {
              blobUrl = await this.fetchLocalImageViaCompanion(rawSrc);
              this.imageUrlCache.set(rawSrc, blobUrl);
            } catch { /* fall through */ }
          }
          if (seq !== this.imageHydrateSeq || this.destroyed || !img.isConnected) return;
          if (blobUrl) {
            delete img.dataset.mdPending;
            img.classList.remove('md-img-broken');
            img.onclick = null;
            img.src = blobUrl;
          } else {
            img.classList.add('md-img-broken');
            img.title = 'Click to grant folder access for local image: ' + rawSrc;
            img.onclick = () => this.attachAssetsFolder();
          }
        })());
      }
    }

    await Promise.all(tasks);
  }

  installResizableTables() {
    for (const th of $$('table.md-table th', this.article)) {
      const grip = h('span', { class: 'md-col-resizer', title: 'Drag to resize column (double-click to reset)' });
      grip.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX;
        const startW = th.getBoundingClientRect().width;
        grip.setPointerCapture(e.pointerId);
        const table = th.closest('table');
        if (table) table.style.tableLayout = 'fixed';
        const mv = (ev) => {
          const w = Math.max(64, Math.round(startW + (ev.clientX - startX)));
          th.style.width = w + 'px';
        };
        const up = () => {
          grip.removeEventListener('pointermove', mv);
          grip.removeEventListener('pointerup', up);
          grip.removeEventListener('pointercancel', up);
        };
        grip.addEventListener('pointermove', mv);
        grip.addEventListener('pointerup', up);
        grip.addEventListener('pointercancel', up);
      });
      grip.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        th.style.width = '';
        const table = th.closest('table');
        if (table && ![...table.querySelectorAll('th')].some((x) => x.style.width)) table.style.tableLayout = '';
      });
      th.append(grip);
    }
  }

  syncScrollFrom(origin) {
    if (!this.s.syncScroll || this.s.mode !== 'split') return;
    if (this.syncingFrom && this.syncingFrom !== origin) return;
    this.syncingFrom = origin;
    const src = origin === 'edit' ? this.textarea : this.readPane;
    const dst = origin === 'edit' ? this.readPane : this.textarea;
    const maxSrc = Math.max(1, src.scrollHeight - src.clientHeight);
    const maxDst = Math.max(1, dst.scrollHeight - dst.clientHeight);
    dst.scrollTop = (src.scrollTop / maxSrc) * maxDst;
    requestAnimationFrame(() => { if (this.syncingFrom === origin) this.syncingFrom = null; });
  }

  onReadScroll() {
    cancelAnimationFrame(this.scrollTrackRaf);
    this.scrollTrackRaf = requestAnimationFrame(() => {
      this.updateDockStatus();
      this.syncActiveHeading();
    });
  }

  syncActiveHeading() {
    let activeHd = this.headings[0] || null;
    if (this.headings.length && this.readPane && this.article && this.s.mode !== 'edit') {
      const top = this.readPane.getBoundingClientRect().top + 80;
      for (const hd of this.headings) {
        const el = this.article.querySelector('#' + CSS.escape(hd.id));
        if (el && el.getBoundingClientRect().top <= top) activeHd = hd;
      }
    }
    this.ctx.setSubtitle?.(activeHd?.text || '');
    if (this.sbTab !== 'outline' || this.ui.sidebar.hidden) return;
    const activeId = activeHd?.id || '';
    $$('.toc-item', this.sbBody).forEach((el) => el.classList.toggle('on', el.dataset.id === activeId));
  }

  updateDockStatus() {
    if (this.s.mode === 'edit' || document.activeElement === this.textarea) {
      const pos = this.textarea?.selectionStart || 0;
      const before = this.source.slice(0, pos);
      const ln = (before.match(/\n/g) || []).length + 1;
      const col = pos - before.lastIndexOf('\n');
      this.dockStat.textContent = `Ln ${ln}, Col ${col} · ${this.stats.words.toLocaleString()} words`;
      this.dockProg.textContent = `${this.stats.readingMinutes} min`;
      return;
    }
    const max = Math.max(0, this.readPane.scrollHeight - this.readPane.clientHeight);
    const pct = max > 0 ? Math.round((this.readPane.scrollTop / max) * 100) : 100;
    this.dockStat.textContent = `${this.stats.words.toLocaleString()} words · ${this.stats.readingMinutes} min read`;
    this.dockProg.textContent = `${pct}%`;
  }

  /* ============ Sidebar (Outline / Search / Inspector) ============ */
  setSidebarTab(tab) {
    this.sbTab = tab;
    this.refreshSidebar();
  }

  openSearch() {
    this.sbTab = 'search';
    this.ctx.toggleSidebar(true);
    this.refreshSidebar();
    setTimeout(() => $('input', this.sbBody)?.focus(), 60);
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

  runSearch(q) {
    this.searchState.q = q;
    const text = this.article.textContent || '';
    const needle = q.trim().toLowerCase();
    const results = [];
    if (needle) {
      const lower = text.toLowerCase();
      let idx = 0;
      while (results.length < 400) {
        const found = lower.indexOf(needle, idx);
        if (found < 0) break;
        const s = Math.max(0, found - 32), e = Math.min(text.length, found + needle.length + 48);
        results.push({ index: results.length, snippet: text.slice(s, e), at: found - s });
        idx = found + Math.max(1, needle.length);
      }
    }
    this.searchState.results = results;
    this.searchState.cur = results.length ? 0 : -1;
    this.paintSearchHighlights();
    this.refreshSidebar();
  }

  stepFind(dir) {
    const R = this.searchState.results;
    if (!R.length) return;
    this.searchState.cur = (this.searchState.cur + dir + R.length) % R.length;
    this.paintSearchHighlights();
    const curMark = $$('mark.md-find', this.article)[this.searchState.cur];
    curMark?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    paintFindSteps(this.sbBody, this.searchState.cur, R.length);
  }

  paintSearchHighlights() {
    for (const m of $$('mark.md-find', this.article)) {
      const p = m.parentNode;
      while (m.firstChild) p.insertBefore(m.firstChild, m);
      m.remove();
      p.normalize();
    }
    const q = this.searchState.q.trim();
    if (!q) return;
    const needle = q.toLowerCase();
    const w = document.createTreeWalker(this.article, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => n.parentElement?.closest('script, style, svg, button') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    const matches = [];
    let node;
    while ((node = w.nextNode())) {
      const low = node.data.toLowerCase();
      let pos = 0;
      while (true) {
        const hit = low.indexOf(needle, pos);
        if (hit < 0) break;
        matches.push({ node, start: hit, end: hit + needle.length });
        pos = hit + needle.length;
      }
    }
    for (let i = matches.length - 1; i >= 0; i--) {
      const { node: tn, start, end } = matches[i];
      const after = tn.splitText(end);
      const mid = tn.splitText(start);
      const mark = h('mark', { class: 'md-find' + (i === this.searchState.cur ? ' cur' : '') }, mid.data);
      mid.replaceWith(mark);
      void after;
    }
  }

  refreshSidebar() {
    if (!this.sbButtons) return;
    for (const [k, b] of Object.entries(this.sbButtons)) b.classList.toggle('on', k === this.sbTab);
    const B = this.sbBody;
    B.innerHTML = '';

    if (this.sbTab === 'outline') {
      if (!this.headings.length) {
        B.append(h('div', { class: 'sb-empty' }, 'No headings found. Add # headings to build an outline.'));
        return;
      }
      const nested = nestFlatToc(this.headings, (hd) => hd?.level || 1);
      B.append(renderTocTree(nested, {
        ariaLabel: 'Document outline',
        expandedKeys: this.expandedOutlineIds,
        getKey: (n) => n.item.id,
        getTitle: (n) => n.item.text,
        getAttrs: (n) => ({ 'data-id': n.item.id }),
        getExtra: (n) => h('span', { class: 'pg' }, `H${n.item.level}`),
        onSelect: (n) => {
          if (this.s.mode === 'edit') this.setMode('split');
          const target = this.article.querySelector('#' + CSS.escape(n.item.id));
          target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        },
      }));
    } else if (this.sbTab === 'search') {
      const pin = h('div', { class: 'sb-search-pin' });
      pin.append(findBar({
        value: this.searchState.q,
        placeholder: 'Search in document…',
        onSearch: (q) => this.runSearch(q),
        onEnter: (q, shift) => {
          if (q !== this.searchState.q) this.runSearch(q);
          else this.stepFind(shift ? -1 : 1);
        },
        onPrev: () => this.stepFind(-1),
        onNext: () => this.stepFind(1),
      }));
      const R = this.searchState.results;
      if (this.searchState.q) {
        pin.append(h('div', { class: 'hint find-count' }, R.length ? `${R.length}${R.length >= 400 ? '+' : ''} results` : 'No results'));
      }
      B.append(pin);
      const list = h('div', { class: 'find-list' });
      const ql = this.searchState.q.trim().length;
      R.forEach((r, idx) => {
        const el = h('div', {
          class: 'search-res' + (idx === this.searchState.cur ? ' on' : ''),
          html: `…${esc(r.snippet.slice(0, r.at))}<mark>${esc(r.snippet.slice(r.at, r.at + ql))}</mark>${esc(r.snippet.slice(r.at + ql))}…`,
          onclick: () => {
            this.searchState.cur = idx;
            this.paintSearchHighlights();
            $$('.search-res', B).forEach((x, j) => x.classList.toggle('on', j === idx));
            paintFindSteps(B, idx, R.length);
            const mark = $$('mark.md-find', this.article)[idx];
            mark?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          },
        });
        list.append(el);
      });
      B.append(list);
      paintFindSteps(B, this.searchState.cur, R.length);
    } else {
      const st = this.stats;
      const cards = [
        ['Words', st.words.toLocaleString()],
        ['Read time', `${st.readingMinutes} min`],
        ['Characters', st.chars.toLocaleString()],
        ['Lines', st.lines.toLocaleString()],
        ['Headings', st.headings],
        ['Tables', st.tables],
        ['Code blocks', st.codeBlocks],
        ['Math blocks', st.mathBlocks],
        ['Diagrams', st.mermaidBlocks],
        ['Tasks', st.tasksTotal ? `${st.tasksDone} / ${st.tasksTotal}` : '0'],
      ];
      const grid = h('div', { class: 'md-stats-grid' },
        ...cards.map(([k, v]) => h('div', { class: 'md-stat-card' }, h('span', {}, k), h('strong', {}, String(v)))));
      B.append(h('div', { class: 'md-inspector' },
        h('div', { class: 'md-insp-section' },
          h('h5', {}, 'Document'),
          h('div', { class: 'md-insp-meta' }, h('strong', {}, this.ctx.name), h('span', {}, `${Math.max(1, Math.ceil(this.source.length / 1024))} KB · Markdown`))),
        h('div', { class: 'md-insp-section' },
          h('h5', {}, 'Statistics'),
          grid),
        ...(this.frontmatter.length ? [
          h('div', { class: 'md-insp-section' },
            h('h5', {}, 'Frontmatter'),
            h('div', { class: 'md-fm-list' }, ...this.frontmatter.map(([k, v]) => h('div', { class: 'md-fm-row' }, h('span', {}, k), h('strong', {}, v))))),
        ] : [])));
    }
  }

  /* ============ Appearance popover (#propbar.pop style) ============ */
  closeAppearancePop({ restoreFocus = false } = {}) {
    this.appearancePopEl?.remove();
    this.appearancePopEl = null;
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
    this.closeAppearancePop();
    this.appearanceBtn?.classList.add('on');
    this.appearanceBtn?.setAttribute('aria-expanded', 'true');

    const pop = h('section', { class: 'tool-pop md-pop', role: 'dialog', 'aria-label': 'Appearance' });
    this.appearancePopEl = pop;
    const syncers = [];
    const syncUi = () => { for (const fn of syncers) fn(); };

    const pageColorsRow = h('div', { class: 'menu-seg page-colors', role: 'radiogroup', 'aria-label': 'Page colors' });
    const themeBtns = [];
    for (const opt of PAGE_THEMES) {
      const card = h('button', {
        type: 'button',
        role: 'radio',
        'aria-checked': 'false',
        title: opt.id === 'adaptive' ? 'Auto (matches theme)' : opt.label,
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
      const cur = window.InkChrome?.pageTheme?.() || 'adaptive';
      for (const [id, c] of themeBtns) { c.classList.toggle('on', id === cur); c.setAttribute('aria-checked', String(id === cur)); }
      syncCheck.checked = !!window.InkChrome?.syncThemeWithPage?.();
    });

    const sizeOut = h('span', { class: 'thick-num' });
    const sizeRange = h('input', { type: 'range', min: 13, max: 26, step: 1, value: this.s.size, 'aria-label': 'Text size' });
    const updateSizeRange = (val) => {
      this.s.size = clamp(val, 13, 26);
      this.applyAppearance();
      this.saveSettingsSoon();
      syncUi();
    };
    const sizeDown = h('button', {
      type: 'button',
      class: 'ib',
      title: 'Decrease text size',
      'aria-label': 'Decrease text size',
      html: '<span class="tf-aa"><span class="tf-a-sm">A</span><span class="tf-sign">−</span></span>',
      onclick: () => updateSizeRange(this.s.size - 1),
    });
    const sizeUp = h('button', {
      type: 'button',
      class: 'ib',
      title: 'Increase text size',
      'aria-label': 'Increase text size',
      html: '<span class="tf-aa"><span class="tf-a-lg">A</span><span class="tf-sign">+</span></span>',
      onclick: () => updateSizeRange(this.s.size + 1),
    });
    sizeRange.oninput = () => updateSizeRange(+sizeRange.value);
    syncers.push(() => {
      const val = clamp(this.s.size, 13, 26);
      sizeRange.value = val;
      sizeOut.textContent = val + ' px';
      sizeDown.disabled = val <= 13;
      sizeUp.disabled = val >= 26;
    });

    const makeSeg = (key, opts, label) => {
      const root = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label });
      const btns = [];
      for (const [v, txt] of opts) {
        const b = h('button', {
          type: 'button',
          role: 'radio',
          'aria-checked': 'false',
          onclick: () => { this.s[key] = v; this.applyAppearance(); this.saveSettingsSoon(); syncUi(); },
        }, txt);
        btns.push([v, b]);
        root.append(b);
      }
      syncers.push(() => {
        for (const [v, b] of btns) {
          const on = this.s[key] === v;
          b.classList.toggle('on', on);
          b.setAttribute('aria-checked', String(on));
        }
      });
      return root;
    };

    const scrollArea = h('div', { class: 'tool-pop-scroll' },
      pageColorsSection,
      h('hr'),
      h('div', { class: 'tp-row' }, h('span', { class: 'tool-name' }, 'Size'),
        h('div', { class: 'tp-size-ctrl' },
          h('div', { class: 'group' }, sizeDown, sizeUp),
          sizeRange,
          sizeOut)),
      h('div', { class: 'tp-row' }, h('span', { class: 'tool-name' }, 'Font'),
        makeSeg('font', [['sans', 'Sans'], ['serif', 'Serif'], ['mono', 'Mono']], 'Typeface')),
      h('div', { class: 'tp-row' }, h('span', { class: 'tool-name' }, 'Width'),
        makeSeg('width', [['compact', 'Compact'], ['standard', 'Standard'], ['wide', 'Wide']], 'Page width')));

    const actions = h('div', { class: 'pop-actions' },
      h('button', {
        type: 'button',
        class: 'btn ghost mini',
        onclick: () => {
          Object.assign(this.s, { font: DEF.font, size: DEF.size, width: DEF.width });
          this.applyAppearance();
          this.saveSettingsSoon();
          syncUi();
          toast('Reset appearance', '', 1200);
        },
      }, 'Reset'));

    pop.append(scrollArea, actions);
    syncUi();
    pop.onpointerdown = (e) => e.stopPropagation();
    document.body.append(pop);
    placeAnchoredPop(pop, this.appearanceBtn);

    const close = (e) => { if (!pop.contains(e.target) && !this.appearanceBtn?.contains(e.target)) this.closeAppearancePop(); };
    const onKey = (e) => {
      if (e.key === 'Escape' && pop.isConnected) { e.preventDefault(); e.stopPropagation(); this.closeAppearancePop({ restoreFocus: true }); }
    };
    const onResize = () => placeAnchoredPop(pop, this.appearanceBtn);
    this.popClose = close;
    this.popKey = onKey;
    this.popResize = onResize;
    addEventListener('keydown', onKey, true);
    addEventListener('resize', onResize);
    setTimeout(() => { if (this.popClose === close && pop.isConnected) addEventListener('pointerdown', close); }, 0);
  }

  /* ============ Actions: copy, save, export, print, speak ============ */
  async copyText(text, okMsg = 'Copied') {
    try {
      await navigator.clipboard.writeText(String(text ?? ''));
      toast(okMsg, '', 1400);
    } catch {
      toast('Could not copy to clipboard', 'err');
    }
  }

  copyRawMarkdown() {
    this.copyText(this.source, 'Copied raw Markdown');
  }

  setDirty(on) {
    this.dirty = Boolean(on);
    if (this.saveBtn) this.saveBtn.disabled = !this.dirty;
  }

  async save() {
    try {
      await this.ctx.saveDocument?.(this.source, 'text/markdown');
      this.savedSource = this.source;
      this.setDirty(false);
      toast('Saved Markdown', '', 1400);
    } catch (e) {
      toast('Save failed: ' + (e?.message || e), 'err');
    }
  }

  extraChromeMenuItems() {
    return [
      { heading: 'Document' },
      { icon: 'folder', label: 'Link local images folder…', run: () => this.attachAssetsFolder() },
      { icon: 'copy', label: 'Copy raw Markdown', run: () => this.copyRawMarkdown() },
      { icon: 'download', label: 'Download .md', run: () => downloadBlob(new Blob([this.source], { type: 'text/markdown' }), this.ctx.name.replace(/\.md$/i, '') + '.md') },
      { icon: 'download', label: 'Export HTML', run: () => this.exportHtml() },
      { icon: 'print', label: 'Print (Ctrl+P)', run: () => this.print() },
      '-',
      {
        icon: 'scroll',
        label: 'Sync scroll in Split view',
        stay: true,
        on: !!this.s.syncScroll,
        run: (on) => { this.s.syncScroll = on; this.saveSettingsSoon(); },
      },
    ];
  }

  exportHtml() {
    const clone = this.article.cloneNode(true);
    clone.querySelectorAll('.md-col-resizer').forEach((el) => el.remove());
    clone.querySelectorAll('img[data-md-src]').forEach((img) => {
      if (img.src.startsWith('blob:') || !img.getAttribute('src')) img.setAttribute('src', img.dataset.mdSrc);
    });
    const body = clone.innerHTML;
    const title = esc(this.ctx.name);
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>body{font:16px/1.65 system-ui,sans-serif;max-width:780px;margin:40px auto;padding:0 20px;color:#1d1d1f}pre{background:#f4f4f6;padding:12px 16px;border-radius:8px;overflow:auto}code{font-family:ui-monospace,monospace}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ddd;padding:6px 10px}blockquote{border-left:3px solid #007aff;margin:1em 0;padding-left:14px;color:#555}</style></head><body>${body}</body></html>`;
    downloadBlob(new Blob([html], { type: 'text/html' }), this.ctx.name.replace(/\.\w+$/, '') + '.html');
  }

  print() {
    const root = $('#print-root');
    if (!root) { window.print(); return; }
    const clone = this.article.cloneNode(true);
    clone.querySelectorAll('.md-col-resizer').forEach((el) => el.remove());
    root.innerHTML = `<article class="md-article md-print">${clone.innerHTML}</article>`;
    setTimeout(() => { window.print(); root.innerHTML = ''; }, 50);
  }

  speak() {
    const blocks = $$('h1,h2,h3,h4,p,li,blockquote', this.article)
      .map((el) => ({ el, text: el.textContent.trim() }))
      .filter((x) => x.text);
    if (!blocks.length) { toast('Nothing to read aloud'); return; }
    TTS.play(blocks, { label: this.ctx.name });
  }

  saveSettingsSoon() {
    clearTimeout(this.sst);
    this.sst = setTimeout(() => kvSet('markdownSettings', this.s), 250);
  }

  async destroy() {
    this.destroyed = true;
    this.imageHydrateSeq++;
    for (const url of new Set(this.imageUrlCache.values())) {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }
    this.imageUrlCache.clear();
    this.imageInflight.clear();
    const fullBtn = $('#btn-full'); if (fullBtn) fullBtn.hidden = true;
    removeEventListener('keydown', this.onKey);
    this.closeAppearancePop();
    clearTimeout(this.renderTimer);
    clearTimeout(this.selBubbleTimer);
    clearTimeout(this.sst);
    cancelAnimationFrame(this.scrollTrackRaf);
    TTS.stop();
    window.InkLookup.hideBubble();
    await kvSet('markdownSettings', this.s);
  }
}

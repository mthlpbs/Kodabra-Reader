// Markdown reader & editor — GFM, offline LaTeX MathML, offline Mermaid SVG, Outline, Search, Inspector.
import { lintButton, refreshLint, editorThemes, applyEditorTheme, createEditor, createToolbar, bindWorkspace, findSource, jumpToLine } from "./md-editor.js";
import { compose } from './md-composer.js';
import { sourceRange } from './md-composer-data.js';
import { renderDocument, drawDiagrams } from "./md-preview.js";
import { esc, zoomControls, $, $$, h, icon, ib, clamp, toast, showMenu, hideMenu, selectionMenu, placeAnchoredPop, Library, TTS, kvGet, kvSet, downloadBlob, PAGE_THEMES, startLens, findBar, paintFindSteps, revealFindResult } from '../util.js';
import { openWebPage, linksOpenInSheet } from '../web-search.js';
import { svgMenuItems, imgMenuItems, tableMenuItems, linkMenuItems } from '../book/book-media.js';
import { computeMarkdownStats } from './md-stats.js';
import { classifyImageSource, rewriteOnlineImageUrl, fetchImageBlobUrl, readImageFromDirHandle, normalizeRelativeAssetPath, inferRepoRawBaseUrls } from './md-images.js';
import { nestFlatToc, renderTocTree, setTocNodeExpanded } from '../toc-tree.js';

const DEF = {
  mode: 'read',
  editorTheme: 'GitHub',
  font: 'sans', // 'sans' | 'serif' | 'mono'
  size: 16,
  width: 'standard', // 'compact' | 'standard' | 'wide'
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
    this.source = new TextDecoder('utf-8').decode(ctx.bytes).replace(/\r\n?/g, '\n');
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
    if (this.s.mode === 'split') this.s.mode = 'edit';
    delete this.s.syncScroll;
    this.s.splitRatio = clamp(Number(this.s.splitRatio) || 0.5, .25, .75);
    if (this.ctx.initialMode) this.s.mode = this.ctx.initialMode;
    else if (/^file:/i.test(this.ctx.meta?.source || '') || this.ctx.assetBaseUrl) this.s.mode = 'read';
    this.assetDirHandle = this.ctx.dirHandle || await Library.getHandle('dir:' + this.ctx.id).catch(() => null);
    this.buildUI();
    this.applyAppearance();
    this.renderPreview();
    this.setMode(this.s.mode, { save: false });
    this.ctx.toggleSidebar(this.headings.length >= 3);
  }

  buildUI() {
    const { view, center, right, sidebarContent } = this.ui;

    this.wrap = h('div', { class: 'md-wrap' });
    this.workspace = h('div', { class: 'md-workspace' });

    // Edit pane
    this.editPane = h('div', { class: 'md-edit-pane' });
    this.diagrams = new Map();
    this.editor = createEditor(this);
    this.editPane.append(this.editor.dom);
    this.toolbar = createToolbar(this);
    center.append(this.toolbar);

    // Read pane
    this.readPane = h('div', { class: 'md-read-pane', tabindex: -1 });
    this.article = h('article', { class: 'md-article' });
    this.readPane.append(this.article);

    this.divider = h('div', {class:'md-divider',role:'separator',tabindex:0,'aria-label':'Resize preview',
      'aria-valuemin':25,'aria-valuemax':75,hidden:true});
    this.workspace.append(this.editPane, this.divider, this.readPane);
    this.wrap.append(this.workspace);
    view.append(this.wrap);

    const modes = h('div', { class: 'group md-mode-group', role: 'group', 'aria-label': 'Document mode' });
    this.modeButtons = new Map();
    for (const [id, glyph, label] of [['read','book','Read'], ['edit','edit','Edit']]) {
      const button = h('button', {
        type:'button', class:'ib md-mode-btn', title:label + ' (Ctrl+E)', 'aria-label':label,
        html:icon(glyph)+'<span>'+label+'</span>', onclick:()=>this.setMode(id),
      });
      this.modeButtons.set(id,button);
      modes.append(button);
    }

    // Topbar right actions
    this.findBtn = ib('search', 'Find (Ctrl+F)', () => this.searchDocument());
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
    this.lensBtn = ib('lens', 'Text recognition via Google Lens', () => startLens());
    right.append(
      this.previewBtn,
      this.findBtn,
      this.copyMdBtn,
      this.lensBtn,
      this.speakBtn,
      this.appearanceBtn,
      ...downloadActions,
      this.saveBtn,
      h('span', { class: 'sep' }),
    );
    const fullBtn = $('#btn-full'); if (fullBtn) { fullBtn.hidden = false; window.InkChrome?.syncFull?.(); }

    // Bottom floating capsule dock (matches .bk-dock / .comic-dock)
    this.issues = lintButton(this);
    this.dockStat = h('span', { class: 'md-dock-stat' });
    this.dockProg = h('span', { class: 'foot-pct md-dock-pct' }, '0%');
    this.dock = h('div', { class: 'md-dock', role: 'region', 'aria-label': 'Markdown status and view controls' },
      this.issues, this.dockStat,
      this.dockProg,
      h('span', { class: 'foot-rule' }),
      modes, h('span', { class:'foot-rule' }));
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

  wireEvents() {
    bindWorkspace(this);
    const editor = this.editor.scrollDOM;
    for (const pane of [editor,this.readPane]) {
      pane.addEventListener('scroll',()=>{
        if (this.previewing) this.syncPreview(pane);
        this.onReadScroll();
      }, {passive:true});
    }
    const vertical = () => this.workspace.clientWidth < 680;
    const resize = value => {
      this.s.splitRatio = clamp(value,.25,.75);
      this.workspace.style.setProperty('--md-ratio', this.s.splitRatio*100+'%');
      this.divider.setAttribute('aria-valuenow',Math.round(this.s.splitRatio*100));
      this.editor.requestMeasure();
    };
    resize(this.s.splitRatio);
    this.layoutObserver = new ResizeObserver(()=>{
      this.workspace.classList.toggle('stacked',vertical());
      this.divider.setAttribute('aria-orientation',vertical()?'horizontal':'vertical');
    });
    this.layoutObserver.observe(this.workspace);
    this.divider.onpointerdown=e=>{
      if(e.button!==0)return;
      e.preventDefault();
      this.divider.setPointerCapture(e.pointerId);
    };
    this.divider.onpointermove=e=>{
      if(!this.divider.hasPointerCapture(e.pointerId))return;
      const r=this.workspace.getBoundingClientRect();
      resize(vertical()?(e.clientY-r.top)/r.height:(e.clientX-r.left)/r.width);
    };
    this.divider.onlostpointercapture=()=>this.saveSettingsSoon();
    this.divider.ondblclick=()=>{resize(.5);this.saveSettingsSoon();};
    this.divider.onkeydown=e=>{
      const keys=vertical()?['ArrowUp','ArrowDown']:['ArrowLeft','ArrowRight'];
      if(!keys.includes(e.key))return;
      e.preventDefault();
      resize(this.s.splitRatio+(e.key===keys[0]?-.05:.05));
      this.saveSettingsSoon();
    };

    this.article.addEventListener('dblclick', e => {
      if (!this.previewing || this.renderedSource !== this.source || e.target.closest('button,a')) return;
      const block = e.target.closest('.md-math,.md-mermaid');
      if (!block) return;
      const diagram = block.hasAttribute('data-mermaid');
      const key = diagram ? 'mermaid' : 'latex';
      const value = block.dataset[key].trim();
      const line = Number(block.dataset.line);
      if (!value || !line || line > this.editor.state.doc.lines) return;
      // Repeated inline formulas can share a paragraph and a source line.
      const peers = this.article.querySelectorAll('[data-'+key+'][data-line="'+line+'"]');
      let offset = this.editor.state.doc.line(line).from;
      for (const peer of peers) {
        if (peer.dataset[key].trim() !== value) continue;
        let range;
        do {
          offset = this.source.indexOf(value, offset);
          if (offset < 0) return;
          range = sourceRange(this.source,offset,offset+value.length,diagram);
          offset += value.length;
        } while (!range.kind || range.value !== value);
        if (peer !== block) continue;
        e.preventDefault();
        clearBubbleTimer();
        getSelection().removeAllRanges();
        compose(this,diagram ? 'Mermaid flowchart' : 'Display equation',range);
        return;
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
          let targetId = href.slice(1);
          try { targetId = decodeURIComponent(targetId); } catch { /* literal percent sign */ }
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
      e.preventDefault();
      window.InkLookup?.hideBubble();
      const groups = [];
      const text = getSelection().toString().trim();
      if (text && getSelection().rangeCount && this.article.contains(getSelection().anchorNode)) {
        const rect = getSelection().getRangeAt(0).getBoundingClientRect();
        groups.push(selectionMenu(text, rect));
      }
      const code = e.target.closest?.('.md-code-wrap')?.querySelector('code');
      if (code) groups.push([{ icon:'code', label:'Copy code', run:()=>this.copyText(code.textContent,'Copied code') }]);
      const task = e.target.closest?.('.md-task-cb');
      if (task) groups.push([{ icon:'check', label:task.checked?'Mark incomplete':'Mark complete', run:()=>task.click() }]);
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

      const line = Number(e.target.closest?.('[data-line]')?.dataset.line);
      const canJump = line > 0 && line <= this.editor.state.doc.lines && this.renderedSource === this.source;
      groups.push([
        { icon:'copy', label:'Copy raw Markdown', run:()=>this.copyRawMarkdown() },
        this.areaMenuItem,
        { icon:'text', label:'Select all', kbd:'Ctrl+A', run:()=>{
          this.readPane.focus({preventScroll:true});
          getSelection().selectAllChildren(this.article);
        }},
        { icon:'search', label:'Find in document', kbd:'Ctrl+F', run:()=>this.openSearch() },
      ]);
      const mode = [];
      if (canJump || !this.sourceVisible) mode.push({icon:'edit',label:canJump?'Edit here':'Edit Markdown',run:()=>{
        if (!this.sourceVisible) this.setMode('edit');
        if (canJump) jumpToLine(this.editor,line);
      }});
      if (this.sourceVisible) mode.push({icon:'book',label:'Switch to Read view',run:()=>this.setMode('read')});
      groups.push(mode);

      const items = [];
      for (const g of groups) {
        if (!g.length) continue;
        if (items.length) items.push('-');
        items.push(...g);
      }
      if (items.length) showMenu(e.clientX, e.clientY, items);
      else hideMenu();
    });

  }
  get sourceVisible() { return this.s.mode === 'edit'; }

  syncPreview(origin) {
    if (!this.previewing || this.syncTarget === origin) return;
    const target = origin === this.readPane ? this.editor.scrollDOM : this.readPane;
    const max = origin.scrollHeight - origin.clientHeight;
    if (max <= 0) return;
    this.syncTarget = target;
    target.scrollTop = origin.scrollTop / max * (target.scrollHeight - target.clientHeight);
    cancelAnimationFrame(this.syncFrame);
    this.syncFrame = requestAnimationFrame(()=>{this.syncTarget = null;});
  }

  togglePreview() {
    if (this.s.mode === 'edit') this.setMode('edit', { preview: !this.previewing, save:false });
  }

  setMode(mode, { save = true, preview = false } = {}) {
    const previous = this.workspace.dataset.mode;
    this.closeInsert?.();
    const oldPane = previous === 'read' ? this.readPane : this.editor.scrollDOM;
    const oldScroll = oldPane.scrollTop;
    const relative = oldScroll / Math.max(1, oldPane.scrollHeight-oldPane.clientHeight);
    if(this.s.mode!==mode)this.closeAppearancePop();
    this.s.mode = mode;
    this.previewing = mode === 'edit' && preview;
    this.workspace.dataset.mode = this.previewing ? 'preview' : mode;
    this.editPane.hidden = !this.sourceVisible;
    this.readPane.hidden = this.sourceVisible && !this.previewing;
    this.divider.hidden = !this.previewing;
    this.toolbar.hidden = mode === 'read';
    refreshLint(this);
    this.previewBtn.hidden = mode !== 'edit';
    this.previewBtn.setAttribute('aria-pressed', String(this.previewing));
    this.previewBtn.title = (this.previewing ? 'Hide preview' : 'Show live preview') + ' (Ctrl+Shift+P)';
    this.findBtn.title = this.sourceVisible ? 'Find and replace (Ctrl+F)' : 'Find (Ctrl+F)';
    for (const b of [this.lensBtn, this.copyMdBtn, this.speakBtn]) b.hidden = mode === 'edit';
    for (const [id,b] of this.modeButtons) {
      b.classList.toggle('on', id === mode);
      b.setAttribute('aria-pressed', String(id === mode));
    }
    this.renderPreview();
    const pane = this.sourceVisible ? this.editor.scrollDOM : this.readPane;
    if (this.sourceVisible) {
      this.editor.requestMeasure();
      this.editor.focus();
    }
    if (previous && (pane !== oldPane || this.sourceVisible)) {
      pane.scrollTop = relative * Math.max(0,pane.scrollHeight-pane.clientHeight);
    }
    if (this.previewing) requestAnimationFrame(()=>this.syncPreview(this.editor.scrollDOM));
    this.onReadScroll();
    this.updateDockStatus();
    if (save) this.saveSettingsSoon();
  }

  applyAppearance() {
    this.zoomGroup?.refresh();
    applyEditorTheme(this.editor,this.s.editorTheme);
    const st = this.article.style;
    st.setProperty('--md-font', FONT_STACKS[this.s.font] || FONT_STACKS.sans);
    this.wrap.style.setProperty('--source-size', (this.s.size * .9) + 'px');
    st.setProperty('--md-size', this.s.size + 'px');
    st.setProperty('--md-max-w', WIDTH_PX[this.s.width] || WIDTH_PX.standard);
  }

  schedulePreviewRender() {
    clearTimeout(this.renderTimer);
    this.renderTimer = setTimeout(() => {
      if (!this.destroyed) this.renderPreview({ immediate: true });
    }, 100);
  }

  renderPreview() {
    if (this.renderedSource === this.source) return;
    const top = this.readPane.scrollTop;
    const res = renderDocument(this.source, this.ctx.meta?.source || '');
    this.renderedSource = this.source;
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
    tpl.innerHTML = fmHtml;
    tpl.content.append(res.fragment);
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
    this.headingNodes = [...this.article.querySelectorAll('h1,h2,h3,h4,h5,h6')];
    this.readPane.scrollTop = top;
    this.drawn = drawDiagrams(this.article, this.diagrams).catch(e => console.warn('Diagram rendering failed', e));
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

  onReadScroll() {
    cancelAnimationFrame(this.scrollTrackRaf);
    this.scrollTrackRaf = requestAnimationFrame(() => {
      this.updateDockStatus();
      this.syncActiveHeading();
    });
  }

  syncActiveHeading() {
    const editing = this.sourceVisible;
    const pane = editing ? this.editor.scrollDOM : this.readPane;
    if (!this.headings.length) { this.ctx.setSubtitle?.(''); return; }
    const offset = Math.min(90, pane.clientHeight / 4);
    const bottom = pane.scrollTop > 0 && pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2;
    let hd = this.headings[0];
    if (bottom) hd = this.headings.at(-1);
    else if (editing) {
      // CodeMirror virtualizes offscreen lines. Resolve the viewport in source coordinates.
      const block = this.editor.lineBlockAtHeight(Math.max(0, pane.scrollTop + offset - this.editor.documentPadding.top));
      const line = this.editor.state.doc.lineAt(block.from).number;
      hd = this.headings.findLast(item => item.line && item.line <= line) || hd;
    } else {
      const threshold = pane.getBoundingClientRect().top + offset;
      let lo = 0, hi = Math.min(this.headingNodes.length, this.headings.length);
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (this.headingNodes[mid].getBoundingClientRect().top <= threshold) lo = mid + 1;
        else hi = mid;
      }
      hd = this.headings[Math.max(0, lo - 1)];
    }
    this.ctx.setSubtitle?.(hd.text);
    if (this.sbTab !== 'outline') return;
    const current = this.outlineButtons?.get(hd.id);
    if (!current || current.classList.contains('on')) return;
    const previous = this.sbBody.querySelector('.toc-item.on');
    previous?.classList.remove('on');
    previous?.removeAttribute('aria-current');
    current.classList.add('on');
    current.setAttribute('aria-current', 'location');
    const auto = new Set();
    for (const node of this.sbBody.querySelectorAll('.toc-node.has-children')) {
      const id = node.querySelector('.toc-item').dataset.id;
      if (node.contains(current)) {
        auto.add(id);
        setTocNodeExpanded(node, true);
      } else if (this.autoExpanded?.has(id) && !this.expandedOutlineIds.has(id)) {
        setTocNodeExpanded(node, false);
      }
    }
    this.autoExpanded = auto;
    if (current.offsetWidth) current.scrollIntoView({block:'nearest',behavior:'instant'});
  }

  updateDockStatus() {
    if (this.sourceVisible) {
      const {doc,selection} = this.editor.state;
      const line = doc.lineAt(selection.main.head);
      const ln = line.number, col = selection.main.head - line.from + 1;
      this.heading.value = String(/^#{1,6}(?=\s)/.exec(line.text)?.[0].length || 0);
      this.dockStat.textContent = `Ln ${ln}, Col ${col} · ${this.stats.words.toLocaleString()} words`;
      this.dockProg.textContent = `${this.stats.readingMinutes} min`;
      return;
    }
    const pane = this.readPane;
    const max = Math.max(0, pane.scrollHeight - pane.clientHeight);
    const pct = max > 0 ? Math.round((pane.scrollTop / max) * 100) : 100;
    this.dockStat.textContent = `${this.stats.words.toLocaleString()} words · ${this.stats.readingMinutes} min read`;
    this.dockProg.textContent = `${pct}%`;
  }

  /* ============ Sidebar (Outline / Search / Inspector) ============ */
  setSidebarTab(tab) {
    this.sbTab = tab;
    this.refreshSidebar();
  }

  searchDocument() {
    if (!this.sourceVisible) return this.toggleSearch();
    findSource(this.editor);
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
        B.append(h('div', { class: 'sb-empty' }, 'Use Heading styles in Edit to build your outline.'));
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
          if (this.sourceVisible && n.item.line) jumpToLine(this.editor, n.item.line);
          if (this.sourceVisible && !this.previewing) return;
          const target = this.article.querySelector('#' + CSS.escape(n.item.id));
          target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        },
      }));
      this.outlineButtons = new Map([...B.querySelectorAll('.toc-item')].map(b => [b.dataset.id, b]));
      this.syncActiveHeading();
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

    if (this.s.mode === 'edit') {
      const picker = h('select', {class:'md-editor-theme','aria-label':'Editor theme'},
        ...Object.keys(editorThemes).map(name => h('option', {value:name}, name)));
      picker.onchange = () => {
        this.s.editorTheme = picker.value;
        applyEditorTheme(this.editor, picker.value);
        this.saveSettingsSoon();
      };
      syncers.push(() => {
        picker.value = Object.hasOwn(editorThemes,this.s.editorTheme) ? this.s.editorTheme : DEF.editorTheme;
      });
      scrollArea.append(h('label', {class:'tp-row'}, h('span',{class:'tool-name'},'Editor theme'), picker));
    }

    const actions = h('div', { class: 'pop-actions' },
      h('button', {
        type: 'button',
        class: 'btn ghost mini',
        onclick: () => {
          if (this.s.mode === 'edit') this.s.editorTheme = DEF.editorTheme;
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
      const snapshot = this.source;
      const message = await this.ctx.saveDocument(snapshot, 'text/markdown');
      this.savedSource = snapshot;
      this.setDirty(snapshot !== this.source);
      toast(message, '', 1400);
    } catch (e) {
      if (e.name === 'AbortError') return;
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
    ];
  }

  async exportHtml() {
    this.renderPreview();
    await this.drawn;
    const clone = this.article.cloneNode(true);
    clone.querySelectorAll('.md-col-resizer,.md-copy-btn,.md-h-anchor').forEach((el) => el.remove());
    clone.querySelectorAll('img[data-md-src]').forEach((img) => {
      if (img.src.startsWith('blob:') || !img.getAttribute('src')) img.setAttribute('src', img.dataset.mdSrc);
    });
    const body = clone.innerHTML;
    const title = esc(this.ctx.name);
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>body{font:16px/1.65 system-ui,sans-serif;max-width:780px;margin:40px auto;padding:0 20px;color:#1d1d1f}pre{background:#f4f4f6;padding:12px 16px;border-radius:8px;overflow:auto}code{font-family:ui-monospace,monospace}table{border-collapse:collapse;width:100%}th,td{border:1px solid #ddd;padding:6px 10px}blockquote{border-left:3px solid #007aff;margin:1em 0;padding-left:14px;color:#555}</style></head><body>${body}</body></html>`;
    downloadBlob(new Blob([html], { type: 'text/html' }), this.ctx.name.replace(/\.\w+$/, '') + '.html');
  }

  async print() {
    this.renderPreview();
    await this.drawn;
    const root = $('#print-root');
    if (!root) { window.print(); return; }
    const clone = this.article.cloneNode(true);
    clone.querySelectorAll('.md-col-resizer,.md-copy-btn,.md-h-anchor').forEach((el) => el.remove());
    root.innerHTML = `<article class="md-article md-print">${clone.innerHTML}</article>`;
    setTimeout(() => { window.print(); root.innerHTML = ''; }, 50);
  }

  async speak() {
    this.renderPreview();
    await this.drawn;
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
    this.editor.destroy();
    this.palette.remove();
    this.closeInsert?.();
    this.insertDialog.remove();
    this.layoutObserver.disconnect();
    cancelAnimationFrame(this.syncFrame);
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

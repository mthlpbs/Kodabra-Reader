const TWISTY_SVG = '<svg viewBox="0 0 10 10" width="9" height="9" aria-hidden="true"><path d="M3 1.8L7.6 5L3 8.2Z" fill="currentColor"/></svg>';

function makeEl(tag, attrs = {}, children = []) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'hidden') el.hidden = Boolean(v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const child of children) {
    if (child != null && child !== false) {
      el.append(typeof child === 'string' ? document.createTextNode(child) : child);
    }
  }
  return el;
}

export function nestFlatToc(items, getLevel = (x) => x?.level ?? 0) {
  const roots = [];
  const stack = [];
  for (const item of items || []) {
    if (!item) continue;
    const raw = Number(getLevel(item));
    const lvl = Number.isFinite(raw) ? raw : 0;
    while (stack.length && stack[stack.length - 1].level >= lvl) {
      stack.pop();
    }
    const node = { item, children: [] };
    if (stack.length) {
      stack[stack.length - 1].node.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push({ level: lvl, node });
  }
  return roots;
}

export function hasNestedTocItems(nodes, getChildren = (n) => n?.children) {
  for (const node of nodes || []) {
    const kids = getChildren(node);
    if (Array.isArray(kids) && kids.length > 0) return true;
  }
  return false;
}

export function setTocNodeExpanded(li, expanded) {
  if (!li) return;
  const open = Boolean(expanded);
  li.classList.toggle('is-open', open);
  li.setAttribute('aria-expanded', String(open));
  const twisty = li.querySelector(':scope > .toc-row > .toc-twisty');
  if (twisty) {
    twisty.setAttribute('aria-label', open ? 'Collapse section' : 'Expand section');
  }
  const branch = li.querySelector(':scope > .toc-branch');
  if (branch) {
    branch.hidden = !open;
  }
}

export function expandTocAncestors(itemEl) {
  if (!itemEl?.closest) return;
  const ownNode = itemEl.closest('.toc-node');
  let node = ownNode ? ownNode.parentElement?.closest('.toc-node') : null;
  while (node) {
    if (node.classList.contains('has-children')) {
      setTocNodeExpanded(node, true);
    }
    node = node.parentElement?.closest('.toc-node') || null;
  }
}

export function estimateChapterStartPages(chapterLengths, charsPerPage = 1500) {
  const step = Number.isFinite(charsPerPage) && charsPerPage > 0 ? charsPerPage : 1500;
  const starts = [];
  let page = 1;
  for (const len of chapterLengths || []) {
    starts.push(page);
    const n = Math.max(0, Number(len) || 0);
    page += Math.max(1, Math.ceil(n / step));
  }
  return starts;
}

export function estimateBookPageStats(chapterLengths, chIndex, opts = {}) {
  const step = Number.isFinite(opts.charsPerPage) && opts.charsPerPage > 0 ? opts.charsPerPage : 1500;
  const lenArr = Array.isArray(chapterLengths) ? chapterLengths : [];
  if (!lenArr.length) {
    return {
      chapterStartPage: 1,
      chapterEndPage: 1,
      totalPages: 1,
      currentPage: 1,
      currentEndPage: 1,
      pagesLeftInChapter: 0,
    };
  }
  const starts = estimateChapterStartPages(lenArr, step);
  const ch = Math.max(0, Math.min(lenArr.length - 1, Math.floor(Number(chIndex) || 0)));
  const spanFor = (len) => Math.max(1, Math.ceil(Math.max(0, Number(len) || 0) / step));
  const chLen = Math.max(0, Number(lenArr[ch]) || 0);
  const chSpan = spanFor(chLen);
  const chapterStartPage = starts[ch] ?? 1;
  const chapterEndPage = chapterStartPage + chSpan - 1;
  const totalPages = starts[starts.length - 1] + spanFor(lenArr[lenArr.length - 1]) - 1;

  const clamp01 = (v) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
  let currentPage = chapterStartPage;
  let currentEndPage = chapterStartPage;
  const pageCount = Number(opts.pageCount) || 1;
  const page = Math.max(0, Number(opts.page) || 0);
  const cols = Number(opts.cols) === 2 ? 2 : 1;

  if (opts.mode === 'paged' && pageCount > 1) {
    const startFrac = clamp01(page / (pageCount - 1));
    currentPage = chapterStartPage + Math.round(startFrac * (chSpan - 1));
    if (cols === 2) {
      const endIdx = Math.min(page + 1, pageCount - 1);
      const endFrac = clamp01(endIdx / (pageCount - 1));
      currentEndPage = Math.min(chapterEndPage, Math.max(currentPage, chapterStartPage + Math.round(endFrac * (chSpan - 1))));
    } else {
      currentEndPage = currentPage;
    }
  } else {
    const offFrac = chLen > 0 ? clamp01((Number(opts.off) || 0) / chLen) : 0;
    currentPage = chapterStartPage + Math.round(offFrac * (chSpan - 1));
    currentEndPage = currentPage;
  }

  return {
    chapterStartPage,
    chapterEndPage,
    totalPages,
    currentPage,
    currentEndPage,
    pagesLeftInChapter: Math.max(0, chapterEndPage - currentEndPage),
  };
}

export function renderTocTree(nodes, options = {}) {
  const {
    ariaLabel = 'Table of contents',
    getChildren = (n) => n?.children,
    getTitle = (n) => n?.title ?? '',
    getKey = null,
    getAttrs = null,
    getExtra = null,
    isBold = null,
    onSelect = null,
    onItem = null,
    expandedKeys = null,
    defaultExpanded = false,
  } = options;

  const list = Array.isArray(nodes) ? nodes : [];
  const hasAnyNested = hasNestedTocItems(list, getChildren);

  const buildBranch = (items, depth, isRoot, hidden) => {
    const ul = makeEl('ul', {
      class: isRoot ? 'toc-tree' : 'toc-branch',
      role: isRoot ? 'tree' : 'group',
      hidden,
    });

    for (const node of items) {
      const kids = getChildren(node);
      const hasKids = Array.isArray(kids) && kids.length > 0;
      const key = getKey ? getKey(node, depth) : null;
      const open = hasKids
        ? (expandedKeys && key != null ? expandedKeys.has(key) : Boolean(defaultExpanded))
        : false;

      const li = makeEl('li', {
        class: 'toc-node' + (hasKids ? ' has-children' : '') + (open ? ' is-open' : ''),
        role: 'treeitem',
        'data-depth': String(depth),
        ...(hasKids ? { 'aria-expanded': String(open) } : {}),
      });

      const setOpen = (next) => {
        setTocNodeExpanded(li, next);
        if (expandedKeys && key != null) {
          if (next) expandedKeys.add(key);
          else expandedKeys.delete(key);
        }
      };

      const row = makeEl('div', {
        class: 'toc-row',
        style: `--toc-level:${depth}`,
      });

      if (hasKids) {
        const twisty = makeEl('button', {
          type: 'button',
          class: 'toc-twisty',
          'aria-label': open ? 'Collapse section' : 'Expand section',
          tabindex: '-1',
          html: TWISTY_SVG,
          onclick: (e) => {
            e.stopPropagation();
            setOpen(!li.classList.contains('is-open'));
          },
        });
        row.append(twisty);
      } else if (hasAnyNested) {
        row.append(makeEl('span', { class: 'toc-twisty-sp', 'aria-hidden': 'true' }));
      }

      const labelText = String(getTitle(node) || '');
      const customAttrs = getAttrs ? (getAttrs(node, depth) || {}) : {};
      const btn = makeEl('button', {
        type: 'button',
        class: 'toc-item',
        dir: 'auto',
        title: labelText,
        ...customAttrs,
        onclick: (e) => {
          onSelect?.(node, e);
        },
        onkeydown: (e) => {
          if (e.key === 'ArrowRight' && hasKids && !li.classList.contains('is-open')) {
            e.preventDefault();
            setOpen(true);
          } else if (e.key === 'ArrowLeft') {
            if (hasKids && li.classList.contains('is-open')) {
              e.preventDefault();
              setOpen(false);
            } else {
              const parentLi = li.parentElement?.closest?.('.toc-node');
              const parentBtn = parentLi?.querySelector(':scope > .toc-row > .toc-item');
              if (parentBtn) {
                e.preventDefault();
                parentBtn.focus();
              }
            }
          }
        },
      }, [
        makeEl('span', { class: 'toc-label' }, labelText),
      ]);

      if (isBold?.(node, depth)) {
        btn.style.fontWeight = '650';
      }
      if (getExtra) {
        const extra = getExtra(node, depth);
        if (extra != null) btn.append(extra);
      }

      row.append(btn);
      li.append(row);
      onItem?.(node, btn, li);

      if (hasKids) {
        li.append(buildBranch(kids, depth + 1, false, !open));
      }

      ul.append(li);
    }

    return ul;
  };

  const nav = makeEl('nav', { class: 'toc-nav', 'aria-label': ariaLabel }, [buildBranch(list, 0, true, false)]);
  nav.addEventListener('contextmenu', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const row = e.target.closest?.('.toc-row');
    const title = (row?.querySelector('.toc-label')?.textContent || '').trim();
    if (!title) return;
    try {
      const { showMenu, toast } = await import('./util.js');
      showMenu(e.clientX, e.clientY, [
        {
          icon: 'copy',
          label: 'Copy',
          run: () => {
            navigator.clipboard?.writeText(title).catch(() => {});
            toast('Copied', '', 1200);
          },
        },
      ]);
    } catch { /* ignore outside browser */ }
  });
  return nav;
}

// Some PDF generators serialize absent metadata as literal placeholder strings.
export function pdfTitleText(value) {
  const title = typeof value === 'string' ? value.trim() : '';
  return /^(?:null|undefined)$/i.test(title) ? '' : title;
}

/**
 * Return the active outline section title for a 0-based PDF page index.
 * Walks flat or nested entries (supporting `.items` / `.children`) in pre-order
 * and selects the most specific entry with `pageIdx <= currentPageIdx`.
 */
export function findOutlineSectionForPage(entries, currentPageIdx) {
  if (!Array.isArray(entries) || !entries.length) return '';
  const target = Number(currentPageIdx);
  if (!Number.isFinite(target) || target < 0) return '';
  let bestTitle = '';
  let bestPage = -1;
  const walk = (list) => {
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const p = item.pageIdx == null ? NaN : Number(item.pageIdx);
      const title = pdfTitleText(item.title);
      if (Number.isFinite(p) && p >= 0 && p <= target && title) {
        if (p >= bestPage) {
          bestPage = p;
          bestTitle = title;
        }
      }
      const kids = item.items || item.children;
      if (Array.isArray(kids) && kids.length) walk(kids);
    }
  };
  walk(entries);
  return bestTitle;
}

const FRONT_MATTER_COVER_RE = /^(?:cover|front\s*cover|book\s*cover|cover\s*page|title\s*page|half[\s-]*title)$/i;

/**
 * Decide what text appears centered in the eBook topbar:
 * - On the initial opening section (`ch === 0`) when the author exists and the book has later chapters:
 *   always show the author first.
 * - Before the first TOC content chapter starts: show the author (or empty if no author).
 * - Once content starts: replace the author with the current chapter title.
 */
export function resolveBookHeaderCenter({ toc, ch = 0, chapterTitle = '', author = '', chapterCount = 0 } = {}) {
  const cleanAuthor = String(author || '').trim();
  const cleanChapter = String(chapterTitle || '').trim();
  const curCh = Math.max(0, Number(ch) || 0);
  const items = Array.isArray(toc)
    ? toc.filter((x) => x && Number.isFinite(Number(x.ch)) && Number(x.ch) >= 0)
    : [];

  let firstContentCh = 0;
  if (items.length) {
    const sorted = [...items].sort((a, b) => Number(a.ch) - Number(b.ch));
    const first = sorted[0];
    const firstCh = Number(first.ch);
    const hasLater = sorted.some((x) => Number(x.ch) > firstCh);
    if (firstCh === 0 && hasLater && FRONT_MATTER_COVER_RE.test(String(first.title || '').trim())) {
      firstContentCh = Number(sorted.find((x) => Number(x.ch) > firstCh).ch);
    } else {
      firstContentCh = firstCh;
    }
  }

  const hasMultipleSections = Number(chapterCount) > 1 || items.some((x) => Number(x.ch) > 0);
  if (curCh === 0 && cleanAuthor && hasMultipleSections) {
    return { text: cleanAuthor, kind: 'author', contentStarted: false };
  }
  if (curCh < firstContentCh) {
    return { text: cleanAuthor, kind: cleanAuthor ? 'author' : 'empty', contentStarted: false };
  }
  if (cleanChapter) {
    return { text: cleanChapter, kind: 'chapter', contentStarted: true };
  }
  return { text: cleanAuthor, kind: cleanAuthor ? 'author' : 'empty', contentStarted: false };
}

/**
 * Resolve the active PDF outline section and its 1-based start and end page numbers.
 * Returns null if no outline entry starts at or before `currentPageIdx`.
 */
export function findOutlineSectionRange(entries, currentPageIdx, totalPages) {
  if (!Array.isArray(entries) || !entries.length) return null;
  const target = Number(currentPageIdx);
  if (!Number.isFinite(target) || target < 0) return null;
  const maxPages = Math.max(1, Number(totalPages) || 1);

  let active = null;
  let nextPageIdx = null;
  const walk = (list) => {
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const p = item.pageIdx == null ? NaN : Number(item.pageIdx);
      const title = pdfTitleText(item.title);
      if (Number.isFinite(p) && p >= 0) {
        if (p <= target && title) {
          if (!active || p >= active.pageIdx) {
            active = { title, pageIdx: p };
          }
        } else if (p > target && (nextPageIdx == null || p < nextPageIdx)) {
          nextPageIdx = p;
        }
      }
      const kids = item.items || item.children;
      if (Array.isArray(kids) && kids.length) walk(kids);
    }
  };
  walk(entries);
  if (!active) return null;
  const startPage = active.pageIdx + 1;
  const endPage = nextPageIdx != null ? Math.max(startPage, nextPageIdx) : maxPages;
  return { title: active.title, startPage, endPage };
}

/**
 * Convert a 1-based estimated book page number into `{ ch, off }` using `estimateChapterStartPages`.
 */
export function bookPageToChapterOffset(chapterLengths, targetPage, charsPerPage = 1500) {
  const step = Number.isFinite(charsPerPage) && charsPerPage > 0 ? charsPerPage : 1500;
  const lenArr = Array.isArray(chapterLengths) ? chapterLengths : [];
  if (!lenArr.length) return { ch: 0, off: 0 };

  const starts = estimateChapterStartPages(lenArr, step);
  const spanFor = (len) => Math.max(1, Math.ceil(Math.max(0, Number(len) || 0) / step));
  const totalPages = starts[starts.length - 1] + spanFor(lenArr[lenArr.length - 1]) - 1;
  const clamped = Math.max(1, Math.min(totalPages, Math.round(Number(targetPage) || 1)));

  let ch = 0;
  for (let i = 0; i < starts.length; i++) {
    if (starts[i] <= clamped) ch = i;
    else break;
  }
  const chStart = starts[ch] ?? 1;
  const chLen = Math.max(0, Number(lenArr[ch]) || 0);
  const chSpan = spanFor(chLen);
  const frac = chSpan > 1 ? Math.max(0, Math.min(1, (clamped - chStart) / chSpan)) : 0;
  const off = Math.floor(frac * chLen);
  return { ch, off };
}

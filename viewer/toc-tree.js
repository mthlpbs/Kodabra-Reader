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

      const customAttrs = getAttrs ? (getAttrs(node, depth) || {}) : {};
      const btn = makeEl('button', {
        type: 'button',
        class: 'toc-item',
        dir: 'auto',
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
        makeEl('span', { class: 'toc-label' }, String(getTitle(node) || '')),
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

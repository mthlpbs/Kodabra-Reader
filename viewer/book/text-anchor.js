// Stable text anchor utilities: represent reading position as (ch, block, offset, off)
// so it survives reflow and re-pagination across zooms and pane resizes.

export const BLOCK_SELECTOR = 'p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, tr, dd, dt, figcaption, figure, hr, img';

/**
 * Assign deterministic data-bk-block="0", "1", ... attributes to leaf blocks inside a chapter element.
 * O(N) using a Set + parent walk. Skips re-indexing if already stamped unless force=true.
 * Returns the ordered array of indexed block elements.
 */
export function indexChapterBlocks(chEl, { force = false } = {}) {
  if (!chEl) return [];
  if (!force) {
    const existing = chEl.querySelectorAll('[data-bk-block]');
    if (existing.length) return [...existing];
  }
  const all = [...chEl.querySelectorAll(BLOCK_SELECTOR)];
  const matched = new Set(all);
  const nonLeaf = new Set();
  for (const el of all) {
    let p = el.parentElement;
    while (p && p !== chEl) {
      if (matched.has(p)) {
        if (nonLeaf.has(p)) break;
        nonLeaf.add(p);
      }
      p = p.parentElement;
    }
  }
  const leaves = all.filter((el) => !nonLeaf.has(el));
  const blocks = leaves.length ? leaves : (chEl.children.length ? [...chEl.children] : [chEl]);
  blocks.forEach((el, idx) => el.setAttribute('data-bk-block', String(idx)));
  return blocks;
}

/**
 * Character offset of (node, nodeOffset) within root.
 */
export function offsetWithin(root, node, nodeOffset) {
  if (!root || !node) return 0;
  const doc = root.ownerDocument || document;
  const r = doc.createRange();
  r.setStart(root, 0);
  try {
    r.setEnd(node, nodeOffset);
  } catch {
    return 0;
  }
  return r.toString().length;
}

/**
 * Build a DOM Range inside root from [start, end] character offsets.
 */
export function rangeInNode(root, start, end = start) {
  const doc = root.ownerDocument || document;
  const r = doc.createRange();
  const NodeFilterRef = doc.defaultView?.NodeFilter || NodeFilter;
  const w = doc.createTreeWalker(root, NodeFilterRef.SHOW_TEXT);
  let n;
  let pos = 0;
  let sSet = false;
  while ((n = w.nextNode())) {
    const len = n.data.length;
    if (!sSet && start <= pos + len) {
      r.setStart(n, Math.max(0, start - pos));
      sSet = true;
    }
    if (sSet && end <= pos + len) {
      r.setEnd(n, Math.max(0, end - pos));
      return r;
    }
    pos += len;
  }
  if (!sSet) {
    r.selectNodeContents(root);
    r.collapse(false);
  } else {
    r.setEnd(root, root.childNodes.length);
  }
  return r;
}

/**
 * Capture a stable anchor { ch, block, offset, off } from a DOM node/offset inside chEl.
 */
export function captureAnchor(chEl, ch, node, nodeOffset) {
  const off = offsetWithin(chEl, node, nodeOffset);
  if (!chEl || !node) return { ch, block: 0, offset: 0, off };
  const el = node.nodeType === 3 ? node.parentElement : node;
  let blockEl = el?.closest?.('[data-bk-block]');
  if (!blockEl || !chEl.contains(blockEl)) {
    const blocks = indexChapterBlocks(chEl);
    blockEl = el?.closest?.('[data-bk-block]') || blocks[0] || chEl;
  }
  const blockIdx = Number(blockEl?.getAttribute?.('data-bk-block'));
  const block = Number.isFinite(blockIdx) && blockIdx >= 0 ? blockIdx : 0;
  const offset = blockEl && blockEl !== chEl ? offsetWithin(blockEl, node, nodeOffset) : off;
  return { ch, block, offset, off };
}

/**
 * Resolve a stored anchor back to a DOM Range inside chEl.
 * Prefers (block, offset) when the indexed block exists; falls back to chapter-wide (off).
 */
export function resolveAnchorRange(chEl, anchor, chapterTextLen = 0) {
  if (!chEl) return null;
  if (anchor && Number.isFinite(anchor.block) && anchor.block >= 0) {
    if (!chEl.querySelector('[data-bk-block]')) indexChapterBlocks(chEl);
    const blockEl = chEl.querySelector(`[data-bk-block="${anchor.block}"]`);
    if (blockEl) {
      const start = Math.max(0, anchor.offset || 0);
      const len = blockEl.textContent?.length || 0;
      if (len === 0) {
        const r = (chEl.ownerDocument || document).createRange();
        r.selectNodeContents(blockEl);
        return r;
      }
      const clampedStart = Math.min(start, Math.max(0, len - 1));
      return rangeInNode(blockEl, clampedStart, Math.min(clampedStart + 1, len));
    }
  }
  const off = Math.max(0, anchor?.off || 0);
  const maxLen = chapterTextLen || chEl.textContent?.length || 0;
  return rangeInNode(chEl, Math.min(off, maxLen), Math.min(off + 1, maxLen));
}

/**
 * Normalize legacy { ch, off } or modern { ch, block, offset, off } position objects.
 */
export function normalizeAnchor(raw, defaultCh = 0) {
  const ch = Number.isFinite(raw?.ch) ? raw.ch : defaultCh;
  const off = Math.max(0, Number.isFinite(raw?.off) ? raw.off : 0);
  const block = Number.isFinite(raw?.block) && raw.block >= 0 ? raw.block : null;
  const offset = Math.max(0, Number.isFinite(raw?.offset) ? raw.offset : 0);
  return { ch, block, offset, off };
}

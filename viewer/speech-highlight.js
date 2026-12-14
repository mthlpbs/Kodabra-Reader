// PDF.js breaks words across text runs. Map normalized characters back to
// UTF-16 offsets without wrapping, recoloring or splitting the reader's DOM.
const compact = text => text.normalize('NFKC').replace(/[\s\u00ad-]/gu, '');

export function clearSpeech() {
  globalThis.CSS?.highlights?.delete('speech-line');
  globalThis.CSS?.highlights?.delete('speech-word');
}

export function speechRanges(root, queue, index, selection) {
  if (!root?.isConnected || !globalThis.CSS?.highlights) return null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const chars = [];
  let text = '';
  function append(node) {
    if (selection && !selection.intersectsNode(node)) return;
    let offset = selection?.startContainer === node ? selection.startOffset : 0;
    const end = selection?.endContainer === node ? selection.endOffset : node.length;
    for (const ch of node.data.slice(offset, end)) {
      const normalized = compact(ch);
      text += normalized;
      for (let i = 0; i < normalized.length; i++) chars.push({ node, offset, end: offset + ch.length });
      offset += ch.length;
    }
  }
  if (root.nodeType === Node.TEXT_NODE) append(root);
  else while (walker.nextNode()) append(walker.currentNode);

  // Resolve repeated sentences in reading order, including when seeking backwards.
  const item = queue[index];
  const same = other => other && other.page === item.page && other.el === item.el;
  let first = index, cursor = 0;
  while (same(queue[first - 1])) first--;
  const positions = new Map();
  for (let i = first; same(queue[i]); i++) {
    const part = compact(queue[i].text);
    if (!part) continue;
    const start = text.indexOf(part, cursor);
    if (start < 0) continue;
    cursor = start + part.length;
    positions.set(queue[i], { start, end: cursor });
  }
  function mark(name, start, end) {
    const a = chars[start], b = chars[end - 1];
    if (!a || !b || end <= start) return;
    const range = new Range();
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.end);
    CSS.highlights.set(name, new Highlight(range));
    return range;
  }
  return { root, show(current, offset) {
    const pos = positions.get(current);
    if (!pos) { clearSpeech(); this.current = null; return; }
    if (this.current !== current) {
      clearSpeech();
      this.current = current;
      this.word = null;
      this.range = mark('speech-line', pos.start, pos.end);
    }
    const before = current.text.slice(0, offset);
    const start = before.lastIndexOf(' ') + 1;
    if (start === this.word) return;
    this.word = start;
    const word = current.text.slice(start).match(/^\S+/)?.[0];
    if (!word) return;
    const from = pos.start + compact(before.slice(0, start)).length;
    return mark('speech-word', from, from + compact(word).length);
  } };
}

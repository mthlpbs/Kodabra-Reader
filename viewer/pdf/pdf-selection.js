// DOM offsets exclude the implicit line breaks between positioned PDF lines.
export function captureTextRange(el) {
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed) return;
  const range = sel.getRangeAt(0);
  if (!el.contains(range.commonAncestorContainer)) return;
  const prefix = document.createRange();
  prefix.selectNodeContents(el);
  prefix.setEnd(range.startContainer, range.startOffset);
  const start = prefix.toString().replace(/\n/g, '').length;
  const end = start + range.toString().replace(/\n/g, '').length;
  if (end > start) return { start, end, rect: range.getBoundingClientRect(), text: sel.toString(), range: range.cloneRange() };
}

export function restoreTextRange(el, target) {
  const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const r = document.createRange();
  let offset = 0;
  for (let node; (node = nodes.nextNode());) {
    for (let i = 0; i < node.length; i++) {
      if (node.data[i] === '\n') continue;
      if (offset === target.start) r.setStart(node, i);
      if (++offset === target.end) {
        r.setEnd(node, i + 1);
        target.range = r;
        const sel = getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        return;
      }
    }
  }
}

export function formatRuns(runs, { start, end }, transform) {
  const result = [];
  let offset = 0;
  for (const { text, style } of runs) {
    for (const part of text.split(/(\n)/)) {
      if (!part) continue;
      const left = Math.max(0, Math.min(part.length, start - offset));
      const right = Math.max(0, Math.min(part.length, end - offset));
      if (part === '\n' || left === right) result.push({ text: part, style });
      else {
        if (left) result.push({ text: part.slice(0, left), style });
        result.push({ text: part.slice(left, right), style: transform(style || {}) });
        if (right < part.length) result.push({ text: part.slice(right), style });
      }
      if (part !== '\n') offset += part.length;
    }
  }
  return result;
}

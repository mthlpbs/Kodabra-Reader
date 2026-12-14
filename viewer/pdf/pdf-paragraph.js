// PDF text items describe positioned glyph runs. Group nearby runs before editing them as text.
export function findParagraph(runs, selectedIndex) {
  // Small raised or lowered glyphs belong to the neighboring body line.
  const baselines = new Map();
  runs.sort((a, b) => a.baselineY - b.baselineY);
  const radius = runs.reduce((max, run) => Math.max(max, run.size * 0.7), 0);
  let firstNearby = 0;
  for (const run of runs) {
    while (runs[firstNearby].baselineY < run.baselineY - radius) firstNearby++;
    let host;
    let distance = Infinity;
    for (let i = firstNearby; i < runs.length && runs[i].baselineY <= run.baselineY + radius; i++) {
      const candidate = runs[i];
      if (run.size > candidate.size * 0.83) continue;
      const dy = Math.abs(run.baselineY - candidate.baselineY);
      if (dy > candidate.size * 0.7) continue;
      const dx = Math.max(0, run.x - candidate.x - candidate.width, candidate.x - run.x - run.width);
      if (dx > candidate.size * 1.25 || dx + dy >= distance) continue;
      host = candidate;
      distance = dx + dy;
    }
    if (host) baselines.set(run, host);
  }
  const baseline = run => baselines.get(run)?.baselineY ?? run.baselineY;
  const rows = [];
  for (const run of runs.sort((a, b) => baseline(a) - baseline(b) || a.x - b.x)) {
    let row = rows.at(-1);
    const size = baselines.get(run)?.size ?? run.size;
    if (!row || baseline(run) - row.baselineY > Math.min(size, row.size) * 0.25) {
      row = { baselineY: baseline(run), size, runs: [] };
      rows.push(row);
    }
    row.runs.push(run);
  }

  // A shared baseline can contain several columns or table cells.
  for (const row of rows) row.runs.sort((a, b) => a.x - b.x);
  const lines = rows.flatMap((row, index) => {
    const neighbors = [rows[index - 1], rows[index + 1]].filter(Boolean);
    const segments = [];
    for (const run of row.runs) {
      let line = segments.at(-1);
      const gap = line ? run.x - line.right : 0;
      const repeatedGap = gap > run.size * 0.85 && neighbors.some(other => {
        const i = other.runs.findIndex(next => Math.abs(next.x - run.x) < run.size * 0.4);
        if (i <= 0) return false;
        const prev = other.runs[i - 1];
        return other.runs[i].x - (prev.x + prev.width) > run.size * 0.85;
      });
      if (!line || gap > 1.65 * Math.max(run.size, line.size) || repeatedGap) {
        line = { baselineY: row.baselineY, size: run.size, left: run.x, right: run.x, runs: [] };
        segments.push(line);
      }
      line.runs.push(run);
      line.right = Math.max(line.right, run.x + run.width);
      line.size = Math.max(line.size, run.size);
    }
    return segments;
  });
  const selected = lines.find(line => line.runs.some(run => run.index === selectedIndex));
  if (!selected) return null;

  const sameColumn = line =>
    Math.abs(line.left - selected.left) <= selected.size * 1.75 &&
    line.right > selected.left && selected.right > line.left;
  const column = lines.filter(sameColumn);
  const textStyles = column.map(line => {
    const counts = new Map();
    for (const { item } of line.runs) counts.set(item.fontName, (counts.get(item.fontName) || 0) + item.str.trim().length);
    const [font] = [...counts].reduce((largest, entry) => entry[1] > largest[1] ? entry : largest);
    return { font, uniform: counts.size === 1 };
  });

  const advances = column.slice(1).map((second, index) => {
    const first = column[index];
    const size = Math.min(first.size, second.size);
    const advance = second.baselineY - first.baselineY;
    if (advance < size * 0.7 || advance > size * 1.65 || Math.abs(first.size - second.size) > size * 0.17) return null;
    if (/^(?:[•●▪◦]|[-–—]\s|\(?\d+[.)]\s)/.test(second.runs.map(run => run.item.str).join('').trimStart())) return null;
    if (second.left - first.left > size * 0.75) return null; // first-line indent of a new paragraph

    const firstWidth = first.right - first.left;
    const secondWidth = second.right - second.left;
    const [firstStyle, secondStyle] = [textStyles[index], textStyles[index + 1]];
    // A single-font short heading can have the same point size as the body.
    if (firstStyle.font && secondStyle.font && firstStyle.font !== secondStyle.font &&
      ((firstStyle.uniform && firstWidth < secondWidth * 0.75) || (secondStyle.uniform && secondWidth < firstWidth * 0.75))) return null;
    const endsSentence = /[.!?。！？:]\s*$/.test(first.runs.at(-1).item.str);
    if (endsSentence && firstWidth < secondWidth * 0.77) return null;
    return { advance, size };
  });

  const together = (index) => {
    const step = advances[index];
    if (!step) return false;
    const nearbyLeading = (direction) => {
      let leading = 0;
      for (let offset = 1; offset <= 3; offset++) {
        const neighbor = advances[index + offset * direction];
        if (!neighbor || Math.abs(neighbor.size - step.size) > step.size * 0.12) break;
        leading = leading ? Math.min(leading, neighbor.advance) : neighbor.advance;
      }
      return leading;
    };
    // Compare the gap to local line spacing, since paragraph spacing can
    // still be smaller than the point-size cutoff above.
    const leading = Math.max(nearbyLeading(-1), nearbyLeading(1));
    return !leading || step.advance <= leading + Math.max(step.size, leading) * 0.12;
  };
  let first = column.indexOf(selected);
  let last = first;
  while (together(first - 1)) first--;
  while (together(last)) last++;
  const paragraph = column.slice(first, last + 1);
  const left = Math.min(...paragraph.map(line => line.left));
  const right = Math.max(...paragraph.map(line => line.right));
  return { lines: paragraph, left, right };
}

export function caretAtPoint(point, within) {
  if (!point) return null;
  const { clientX: x, clientY: y } = point;
  const caret = document.caretPositionFromPoint?.(x, y);
  const range = caret ? null : document.caretRangeFromPoint?.(x, y);
  const node = caret?.offsetNode ?? range?.startContainer;
  if (!node || !within.contains(node)) return null;
  return { node, offset: caret?.offset ?? range.startOffset };
}

export function setTextCaret(editor, position) {
  const selection = getSelection();
  if (typeof position === 'number') {
    const nodes = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let previousLine;
    for (let node; (node = nodes.nextNode());) {
      const line = node.parentElement.closest('[data-pdf-line]');
      if (previousLine && previousLine !== line) position--;
      if (line) previousLine = line;
      if (position <= node.length) { selection.collapse(node, Math.max(0, position)); return; }
      position -= node.length;
    }
  } else {
    const hit = caretAtPoint(position, editor);
    if (hit) { selection.collapse(hit.node, hit.offset); return; }
  }
  selection.collapse(editor, editor.childNodes.length);
}

export function renderParagraphText(editor, annotation) {
  const runs = annotation.runs || [{ text: annotation.text }];
  const fragment = (text, style, index) => {
    if (!style) return document.createTextNode(text);
    const span = document.createElement('span');
    span.dataset.textRun = index;
    span.textContent = text;
    Object.assign(span.style, {
      fontFamily: style.css?.family || '',
      color: style.color || '',
      textDecorationLine: [style.underline && 'underline', style.strike && 'line-through'].filter(Boolean).join(' '),
      textDecorationStyle: style.ulStyle || '',
      fontSize: `${(style.sizeRatio ?? 1) * 100}%`,
      fontStyle: style.css?.style || '',
      fontWeight: style.css?.weight || '',
      // Keep mixed-font glyphs from changing the paragraph's baseline grid.
      lineHeight: '0',
      position: style.raise ? 'relative' : '',
      top: style.raise ? `${-style.raise}em` : '',
    });
    return span;
  };
  if (!annotation.sourceLines) {
    editor.replaceChildren(...runs.map(({ text, style }, index) => fragment(text, style, index)));
    return;
  }
  const lines = [];
  const appendLine = () => {
    const line = document.createElement('div'), content = document.createElement('span');
    const source = annotation.sourceLines[lines.length];
    line.dataset.pdfLine = '';
    Object.assign(line.style, {
      textIndent: '0', textAlign: 'start', whiteSpace: 'pre',
      paddingInlineStart: source ? `${source.indent / annotation.w * 100}%` : '0',
    });
    Object.assign(content.style, { display: 'inline-block', transformOrigin: 'left center' });
    line.append(content);
    lines.push(line);
    return content;
  };
  let line = appendLine();
  runs.forEach(({ text, style }, index) => {
    const parts = text.split('\n');
    for (const [partIndex, part] of parts.entries()) {
      if (partIndex) line = appendLine();
      if (part) line.append(fragment(part, style, index));
    }
  });
  editor.replaceChildren(...lines);
}

export function paragraphFirstLine(editor) {
  return editor.querySelector('[data-pdf-line] > span') || editor;
}

export function fitParagraphLines(editor, annotation) {
  if (!annotation.sourceLines) return;
  const lines = editor.querySelectorAll('[data-pdf-line]');
  for (const [i, line] of lines.entries()) {
    const content = line.firstElementChild, source = annotation.sourceLines[i];
    if (!content || !source) continue;
    content.style.transform = '';
    content.style.wordSpacing = '';
    const available = line.clientWidth * (1 - source.indent / annotation.w);
    const sourceWidth = line.clientWidth * source.width / annotation.w;
    const text = content.textContent;
    const spaces = (text.match(/[ \u00a0]/g) || []).length;
    if (annotation.align === 'justify' && spaces && i < annotation.sourceLines.length - 1) {
      const style = getComputedStyle(content);
      const extra = Math.min(parseFloat(style.fontSize) * 0.35, Math.max(0, (sourceWidth - content.offsetWidth) / spaces));
      content.style.wordSpacing = ((parseFloat(style.wordSpacing) || 0) + extra) + 'px';
    }
    const width = content.offsetWidth;
    if (width > available && available > 0) content.style.transform = `scaleX(${available / width})`;
  }
}

export function readParagraphRuns(editor, text, previous) {
  if (!previous?.some(run => run.style)) return [{ text }];
  const runs = [];
  const nodes = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  let cursor = 0;
  for (let node; (node = nodes.nextNode());) {
    const offset = text.indexOf(node.data, cursor);
    if (offset < 0) continue;
    if (offset > cursor) runs.push({ text: text.slice(cursor, offset) });
    const span = node.parentElement.closest('[data-text-run]');
    runs.push({ text: node.data, style: previous[span?.dataset.textRun]?.style });
    cursor = offset + node.length;
  }
  if (cursor < text.length) runs.push({ text: text.slice(cursor) });
  return runs;
}

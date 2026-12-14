// A paragraph's element box also covers the whitespace after each line.
// Check the glyphs on either side of the nearest caret before starting a drag.
export function overReaderText(x, y) {
  const range = document.caretRangeFromPoint(x, y);
  const node = range?.startContainer;
  if (node?.nodeType !== Node.TEXT_NODE || !node.parentElement?.closest('.bk-content, .md-article, .md-edit-pane .cm-content')) return false;
  const offset = range.startOffset;
  range.setStart(node, Math.max(0, offset - 1));
  range.setEnd(node, Math.min(node.length, offset + 1));
  return [...range.getClientRects()].some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
}

// A grazed line should neither appear in the preview nor leak into copied text.
export function includesText(area, box) {
  const height = Math.min(area.bottom, box.bottom) - Math.max(area.top, box.top);
  const width = Math.min(area.right, box.right) - Math.max(area.left, box.left);
  return box.height > 0 && box.width > 0 && height >= box.height * .55 &&
    width >= Math.min(box.width, box.height * .6) * .5;
}

export function lineBoxes(words) {
  const lines = [];
  for (const word of words.slice().sort((a,b) => a.top - b.top || a.left - b.left)) {
    const center = word.top + word.height / 2;
    let line = lines.at(-1);
    if (!line || Math.abs(center - line.center) > word.height * .4) {
      line = { center, runs: [] };
      lines.push(line);
    }
    line.runs.push(word);
  }
  const boxes = [];
  for (const { runs } of lines) {
    let box;
    for (const run of runs.sort((a,b) => a.left - b.left)) {
      if (!box || run.left - (box.left + box.width) > run.height * 1.15) {
        box = { left: run.left, top: run.top, width: run.width, height: run.height };
        boxes.push(box);
      } else {
        box.width = Math.max(box.width, run.left + run.width - box.left);
        const bottom = Math.max(box.top + box.height, run.top + run.height);
        box.top = Math.min(box.top, run.top);
        box.height = bottom - box.top;
      }
    }
  }
  return boxes;
}

export function areaText(words) {
  const lines = [];
  for (const word of words.slice().sort((a,b) => a.top-b.top || a.left-b.left)) {
    const line = lines.at(-1);
    if (!line || Math.abs(line[0].top-word.top) > Math.min(line[0].height,word.height)*.5) lines.push([word]);
    else line.push(word);
  }
  // CodeMirror splits punctuation and its content into separate syntax spans.
  // Keep adjacent source tokens together and never wrap existing markup twice.
  for(const line of lines)line.sort((a,b)=>a.left-b.left);
  function formatLine(line,markdown){
    return line.map((word,i)=>{
      const prev=line[i-1];
      const joined=word.source && prev?.source && word.left-prev.left-prev.width<1;
      const value=markdown&&!word.source&&word.bold?'**'+word.text+'**':word.text;
      return (i&&!joined?' ':'')+value;
    }).join('');
  }
  const text = lines.map(line=>formatLine(line,false)).join('\n');
  const markdown = lines.map(line=>formatLine(line,true)).join(words.every(w=>w.source)?'\n':'  \n');
  return { text, markdown };
}

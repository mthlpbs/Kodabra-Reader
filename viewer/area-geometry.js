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

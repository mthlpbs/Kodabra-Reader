import { mathLatex, vectorDiagram, pdfMathText, positionedLatex } from './area-source.js';
import { includesText, lineBoxes } from './area-geometry.js';
import { tableRows } from './pdf/pdf-table.js';
import { graphicsSvgElement } from './pdf/pdf-graphics.js';
import { cloneSvgElement } from './book/book-media.js';

const ns = 'http://www.w3.org/2000/svg';
function element(tag, attrs) {
  const node = document.createElementNS(ns, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

function overlaps(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function parseSvg(xml) {
  // Tolerate SVG images exported without a namespace or with duplicate declarations.
  const clean = xml.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '')
    .replace(/<svg\b([^>]*)>/i, (_, attrs) =>
      '<svg xmlns="' + ns + '" xmlns:xlink="http://www.w3.org/1999/xlink"' +
      attrs.replace(/\s+xmlns(?::xlink)?\s*=\s*(["']).*?\1/gi, '') + '>');
  const doc = new DOMParser().parseFromString(clean, 'image/svg+xml');
  return doc.documentElement.localName === 'svg' && !doc.querySelector('parsererror') ? doc.documentElement : null;
}

async function pdfPage(pdf, pv, area, mark, tables, words, latex) {
  const firstWord = words.length;
  const page = pv.outer.getBoundingClientRect();
  const local = (clientX, clientY) => pdf.toLocal({ clientX, clientY }, pv);
  const [x1, y1] = local(area.left, area.top);
  const [x2, y2] = local(area.right, area.bottom);
  const bounds = new DOMRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2-x1), Math.abs(y2-y1));
  const rotation = pv.entry.rot || 0;
  function selected(item, text = false) {
    if (!item || !overlaps(bounds, new DOMRect(item.x, item.y, item.w, item.h))) return false;
    const { x, y, w, h } = item;
    const [left, top, width, height] = ({
      90: [pv.bh-y-h, x, h, w], 180: [pv.bw-x-w, pv.bh-y-h, w, h],
      270: [y, pv.bw-x-w, h, w],
    })[rotation] || [x, y, w, h];
    const box = new DOMRect(page.left + left * pdf.scale, page.top + top * pdf.scale, width * pdf.scale, height * pdf.scale);
    if (text) return mark.text(box) && box;
    mark(box);
    return true;
  }
  const annotations = pdf.tools.annots(pv.key);
  const graphics = pv.entry.src < 0 ? [] : await pdf.visibleGraphics(pv);
  const objects = [];
  for (const graphic of [...graphics, ...annotations.filter(a => a.type === 'graphic-object')]) {
    if (!selected(graphic)) continue;
    objects.push({ ...graphic, asset: await pdf.loadGraphicAsset(pv, graphic) });
  }
  const labels = [];
  const edits = annotations.filter(a => a.type === 'text');
  const replaced = new Set(edits.flatMap(a => a.sourceIndices || [a.sourceIndex]));
  for (const span of pv.inner.querySelectorAll('.textLayer span[role=presentation]')) {
    const box = span.getBoundingClientRect();
    if (!mark.text(box)) continue;
    const text = pdf.textGraphic(pv, span);
    if (text && !replaced.has(text.run.index)) labels.push({ ...pdf.svgLabel(pv, text, []), box });
  }
  for (const edit of edits) {
    const box = selected(edit, true);
    if (box) labels.push({ ...pdf.svgLabel(pv, pdf.editedTextGraphic(edit), edits), box });
  }
  if (objects.length && pv.entry.src >= 0) {
    for (const table of await pdf.pageTables(pv)) {
      if (!overlaps(bounds, new DOMRect(table.x, table.y, table.w, table.h))) continue;
      const rows = tableRows(table, pdf.tableTextLabels(pv, table));
      const selected = rows.flatMap((row, i) => {
        const y = table.rows[i], height = table.rows[i + 1] - y;
        if (Math.min(y + height, bounds.bottom) - Math.max(y, bounds.top) < height * .55) return [];
        const cells = row.filter((_, j) => table.columns[j + 1] > bounds.left && table.columns[j] < bounds.right);
        return cells.length ? [cells] : [];
      });
      if (selected.length) tables.push(selected);
    }
  }
  for (const label of labels) {
    const span = label.span;
    let box = label.box;
    let text = label.text;
    if (span?.firstChild?.nodeType === Node.TEXT_NODE && !label.annotation && box &&
        (box.left < area.left || box.right > area.right)) {
      const range = document.createRange();
      const node = span.firstChild;
      let first = -1, last = 0;
      for (let i = 0; i < node.length; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        if (!includesText(area, range.getBoundingClientRect())) continue;
        if (first < 0) first = i;
        last = i + 1;
      }
      if (first < 0) { label.text = ''; continue; }
      range.setStart(node, first);
      range.setEnd(node, last);
      box = range.getBoundingClientRect();
      text = node.data.slice(first, last);
      if (!rotation && !label.rotation) {
        label.anchorX += (box.left - label.box.left) / pdf.scale;
        label.advance = box.width / pdf.scale;
        label.text = text;
      }
    }
    const fontName = !label.annotation && label.run?.item.fontName;
    if (fontName && pv.page.commonObjs.has(fontName)) {
      const font = pv.page.commonObjs.get(fontName);
      text = pdfMathText(text, font);
      label.text = pdfMathText(label.text, font);
    }
    if (text.trim()) words.push({ text, bold: label.bold, top: box.top,
      left: box.left, width: box.width, height: box.height });
  }
  if (!rotation) {
    const equation = positionedLatex(words.slice(firstWord));
    if (equation) latex.push(equation);
  }
  const root = graphicsSvgElement(objects, labels, rotation, { x: 0, y: 0, w: pv.bw, h: pv.bh });
  const group = root.querySelector('g');
  for (const image of annotations.filter(a => a.type === 'image' && a.src)) {
    if (!selected(image)) continue;
    group.append(element('image', { x: image.x, y: image.y, width: image.w, height: image.h,
      href: image.src, opacity: image.opacity ?? 1, preserveAspectRatio: 'none' }));
  }
  for (const shape of pv.inner.querySelectorAll('.annot-layer svg.vec > [data-id]:not(.hit)')) {
    const box = shape.getBoundingClientRect();
    if (!overlaps(area, box)) continue;
    mark(box);
    const copy = shape.cloneNode(true);
    if (!copy.hasAttribute('fill')) copy.setAttribute('fill', 'none');
    group.append(copy);
  }
  return root;
}

async function documentContent(root, area, mark, place, words) {
  const source=root.matches('.cm-content');
  const skip=root.matches('.bk-content')?'svg,script,style':'svg,script,style,button,.md-mermaid-head,.cm-placeholder,.cm-widgetBuffer,annotation';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!node.data.trim() || parent.closest(skip) || !overlaps(area, parent.getBoundingClientRect())) continue;
    range.selectNodeContents(node);
    if (!overlaps(area, range.getBoundingClientRect())) continue;
    const style = getComputedStyle(parent);
    if(style.visibility!=='visible')continue;
    const runs = [];
    for (const match of node.data.matchAll(/\S+/gu)) {
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      const box = range.getBoundingClientRect();
      if (!mark.text(box)) continue;
      const width = Math.min(area.right, box.right) - Math.max(area.left, box.left);
      if (width < box.width / 2 && box.width < box.height * 12) continue;
      const last = runs.at(-1);
      if (last && Math.abs(last.box.top - box.top) < 1 && Math.abs(last.box.right - box.left) < box.height) {
        last.end = match.index + match[0].length;
        last.box.width = box.right - last.box.left;
      } else runs.push({ start: match.index, end: match.index + match[0].length, box });
    }
    for (const { start, end, box } of runs) {
      const value = node.data.slice(start, end);
      const text = element('text', { x: box.left, y: box.bottom - box.height * .18,
        'font-size': style.fontSize, 'font-family': style.fontFamily, 'font-weight': style.fontWeight,
        'font-style': style.fontStyle, fill: style.color, textLength: box.width, lengthAdjust: 'spacingAndGlyphs' });
      words.push({ text: value, source, width: box.width, top: box.top, left: box.left, height: box.height, bold: Number(style.fontWeight) >= 600 });
      text.textContent = value;
      place(text);
    }
  }
  for (const media of root.querySelectorAll('svg, img')) {
    const box = media.getBoundingClientRect();
    if (media.parentElement.closest(skip) || !overlaps(area, box)) continue;
    if(media.localName==='img'&&(!media.complete||!media.naturalWidth))continue;
    mark(box);
    if (media.localName === 'svg') {
      place(await cloneSvgElement(media), box);
    } else {
      const blob = await (await fetch(media.currentSrc || media.src)).blob();
      if (blob.type === 'image/svg+xml') {
        const vector = parseSvg(await blob.text());
        if (vector) place(vector, box);
        else place(null);
      }
      else {
        const reader = new FileReader();
        const href = await new Promise((resolve, reject) => {
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        });
        place(element('image', { href }), box);
      }
    }
  }
}

export async function collectArea(rect, pdf) {
  const area = new DOMRect(rect.x, rect.y, rect.w, rect.h);
  const root = element('svg', { width: rect.w, height: rect.h, viewBox: [rect.x, rect.y, rect.w, rect.h].join(' ') });
  const tables = [], words = [], latex = [], mermaid = [];
  const preview = document.createElement('div');
  preview.className = 'area-preview';
  Object.assign(preview.style, { left: rect.x+'px', top: rect.y+'px', width: rect.w+'px', height: rect.h+'px' });
  let top = area.top, bottom = area.bottom, first = Infinity, last = -Infinity;
  mark.text = box => {
    if (!overlaps(area, box)) return false;
    if (includesText(area, box)) return true;
    if (box.top < area.top) top = Math.max(top, box.bottom);
    if (box.bottom > area.bottom) bottom = Math.min(bottom, box.top);
    return false;
  };
  function mark(box) {
    first = Math.min(first, box.top);
    last = Math.max(last, box.top + box.height);
    const outline = document.createElement('div');
    Object.assign(outline.style, { left: box.left-rect.x+'px', top: box.top-rect.y+'px',
      width: Math.max(1, box.width)+'px', height: Math.max(1, box.height)+'px' });
    preview.append(outline);
  }
  let complete = true;
  function place(node, box) {
    if (!node) { complete = false; return; }
    if (box) {
      for (const key of ['x','y','width','height']) node.setAttribute(key, box[key]);
    }
    root.append(node);
  }
  if (pdf) {
    for (const pv of pdf.renderedViews) {
      const box = pv.outer.getBoundingClientRect();
      if (overlaps(area, box)) place(await pdfPage(pdf, pv, area, mark, tables, words, latex), box);
    }
  } else {
    for (const content of document.querySelectorAll('.bk-content, .md-article, .md-edit-pane .cm-content')) {
      if (!content.checkVisibility({ checkVisibilityCSS: true })) continue;
      if(!overlaps(area,content.getBoundingClientRect()))continue;
      for (const block of content.querySelectorAll('[data-latex],[data-mermaid],math')) {
        if (block.parentElement.closest('[data-latex],[data-mermaid],math')) continue;
        const body = block.querySelector('math,svg') || block;
        const box = body.getBoundingClientRect();
        if (!overlaps(area,box) || !includesText(area,box)) continue;
        const source = block.dataset.latex || block.querySelector('annotation[encoding*="tex" i]')?.textContent;
        if (block.dataset.mermaid) mermaid.push(block.dataset.mermaid.trim());
        else if (source) latex.push(source.trim());
        else if (block.localName==='math') latex.push(mathLatex(block));
      }
      await documentContent(content, area, mark, place, words);
      for (const table of content.querySelectorAll('table')) {
        const rows = Array.from(table.rows, row => Array.from(row.cells)
          .filter(cell => includesText(area, cell.getBoundingClientRect())).map(cell => cell.innerText.trim()))
          .filter(row => row.length);
        if (rows.length) tables.push(rows);
      }
    }
  }
  for (const box of lineBoxes(words)) mark(box);
  // Trim slivers only when the cut won't remove a selected graphic or text line.
  const crop = { ...rect };
  if (words.length) {
    crop.y = Math.max(area.top, Math.min(first, top));
    crop.h = Math.min(area.bottom, Math.max(last, bottom)) - crop.y;
    root.setAttribute('viewBox', [crop.x, crop.y, crop.w, crop.h].join(' '));
    root.setAttribute('height', crop.h);
  }
  // Ebook artwork may contain active elements that have no place in a copied graphic.
  root.querySelectorAll('script,foreignObject').forEach(node => node.remove());
  for (const node of root.querySelectorAll('*')) {
    for (const attr of [...node.attributes]) {
      if (/^on/i.test(attr.name) || (attr.localName === 'href' && !/^(#|data:image\/)/i.test(attr.value))) {
        node.removeAttributeNode(attr);
      }
    }
  }
  const drawing = !!root.querySelector('path,rect,circle,ellipse,line,polygon,polyline');
  if (drawing && !mermaid.length && !tables.length) {
    try {
      const diagram=vectorDiagram(root);
      if (diagram) mermaid.push(diagram);
    } catch { /* Unsupported geometry can still be copied as SVG. */ }
  }
  return {
    tables, words, crop, latex, mermaid, drawing,
    svg: complete && preview.childElementCount ? new XMLSerializer().serializeToString(root) : null,
    show() { document.body.append(preview); },
    watchMenu() {
      const menu = document.getElementById('ctx-menu');
      const observer = new MutationObserver(() => {
        if (menu.hidden) { preview.remove(); observer.disconnect(); }
      });
      observer.observe(menu, { attributes: true, attributeFilter: ['hidden'] });
    },
  };
}

import { areaSources } from '../area-source.js';
import { areaText } from '../area-geometry.js';
import { markdownRows } from './pdf-table.js';
import { searchLensArea, selectImageArea } from '../web-search.js';
import { downloadBlob, showMenu, toast } from '../util.js';
import { recognizeArea } from '../area-ocr.js';

const FORMATS = [['svg', 'SVG', 'image/svg+xml'], ['png', 'PNG', 'image/png'], ['jpeg', 'JPEG', 'image/jpeg'], ['avif', 'AVIF', 'image/avif'],
  ['jxl', 'JPEG XL', 'image/jxl'], ['webp', 'WebP', 'image/webp']];

export function imageCopyMenu(label, source) {
  return { icon: 'copy', label, items: FORMATS.map(([format, name, mime]) => ({
    label: name, run: () => copyImageFormat(format, name, mime, source),
  })) };
}

export function copyReaderArea(pdf, start) {
  selectImageArea(async (rect, x, y, capture) => {
    const { collectArea } = await import('../reader-area.js');
    // A malformed asset must not block capture, text recognition or Lens.
    const selection = await collectArea(rect, pdf).catch(error => {
      console.warn('Could not collect editable area content', error);
      return { crop: rect, words: [], tables: [], show() {}, watchMenu() {} };
    });
    // OCR needs the full rectangle, including image text beyond native text bounds.
    // Crop the same snapshot for export so a second screen capture isn't needed.
    const snapshot = await capture(rect).catch(() => null);
    let canvas = snapshot;
    const crop = selection.crop;
    if (snapshot && (crop.y !== rect.y || crop.h !== rect.h)) {
      const scale = snapshot.height / rect.h;
      canvas = document.createElement('canvas');
      canvas.width = snapshot.width;
      canvas.height = Math.max(1, Math.round(crop.h * scale));
      canvas.getContext('2d').drawImage(snapshot, 0, -Math.round((crop.y - rect.y) * scale));
    }
    if (!selection.svg && !canvas) throw new Error('Could not read this area.');
    const source = () => ({ canvas, svg: selection.svg });
    const choices = areaChoices(selection, source);
    selection.show();
    showMenu(x, y, [
      { label: 'Copy area as', icon: 'copy', items: choices.map(({ label, copy }) => ({ label, run: copy })) },
      { label: 'Save area as', icon: 'download', items: choices.filter(choice => choice.save).map(({ label, save }) => ({ label, run: save })) },
      '-',
      { label: 'Google Lens', icon: 'lens', title: 'Search this area with Google Lens',
        disabled: !snapshot, run: () => searchLensArea(snapshot) },
      { label: 'Recognize text (English)', icon: 'scan-text',
        disabled: !snapshot, run: () => recognizeArea(snapshot, rect) },
    ]);
    selection.watchMenu();
  }, start);
}

export async function imageCanvas(src, scale = 1) {
  const image = new Image();
  image.src = src;
  await image.decode();
  const canvas = document.createElement('canvas');
  const ratio = Math.min(scale, 8192 / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.ceil(image.naturalWidth * ratio));
  canvas.height = Math.max(1, Math.ceil(image.naturalHeight * ratio));
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function canvasBlob(canvas, mime) {
  if (mime === 'image/jpeg') {
    const opaque = document.createElement('canvas');
    opaque.width = canvas.width;
    opaque.height = canvas.height;
    const context = opaque.getContext('2d', { alpha: false });
    context.fillStyle = '#fff';
    context.fillRect(0, 0, opaque.width, opaque.height);
    context.drawImage(canvas, 0, 0);
    canvas = opaque;
  }
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (blob?.type === mime) resolve(blob);
    else reject(new Error(`Could not encode ${mime}`));
  }, mime, 0.94));
}

function canvasSvg(canvas) {
  const { width, height } = canvas;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><image width="${width}" height="${height}" href="${canvas.toDataURL('image/png')}"/></svg>`;
}

function wasmEncode(canvas, format, mime) {
  const { width, height } = canvas;
  const pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data.buffer;
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./pdf-image-encoder.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      worker.terminate();
      if (data.error) reject(new Error(data.error));
      else resolve(new Blob([data.result], { type: mime }));
    };
    worker.onerror = (error) => { worker.terminate(); reject(error); };
    worker.postMessage({ format, pixels, width, height }, [pixels]);
  });
}

function dataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Blob([reader.result], { type: 'text/plain' }));
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function copyImageFormat(format, name, mime, source) {
  const input = Promise.resolve().then(source);
  const supports = type => ClipboardItem.supports?.(type) ?? false;
  const result = {};
  if (format === 'svg') {
    const svg = input.then(value => value.svg || canvasSvg(value.canvas));
    result['text/plain'] = svg.then(text => new Blob([text], { type: 'text/plain' }));
    if (supports(mime)) result[mime] = svg.then(text => new Blob([text], { type: mime }));
  } else {
    const canvas = input.then(value => formatCanvas(value, format));
    if (format === 'png') result[mime] = canvas.then(c => canvasBlob(c, mime));
    else {
      const actual = canvas.then(c => encodeCanvas(c, format, mime));
      result['image/png'] = canvas.then(c => canvasBlob(c, 'image/png'));
      if (supports(mime)) result[mime] = actual;
      else if (supports(`web ${mime}`)) result[`web ${mime}`] = actual;
      result['text/plain'] = actual.then(dataUrl);
      if (format === 'jxl' && supports('image/svg+xml')) {
        const value = await input;
        if (value.svg) result['image/svg+xml'] = new Blob([value.svg], { type: 'image/svg+xml' });
      }
    }
  }
  try {
    await navigator.clipboard.write([new ClipboardItem(result)]);
    toast(`Copied as ${name}`);
    return true;
  } catch (error) {
    console.warn('Image copy failed', error);
    toast(`Could not copy as ${name}`, 'err');
    return false;
  }
}

function areaChoices(selection, source) {
  const { words, tables, drawing, svg } = selection;
  const options = [];
  function option(label, extension, encode, copy) {
    const save = encode && (async () => {
      try { downloadBlob(await encode(), 'Selection.' + extension); }
      catch (error) { toast(error.message || 'Could not save selection', 'err'); }
    });
    options.push({ label, save, copy: async () => {
      try {
        await copy();
      } catch (error) { toast(error.message || 'Could not copy selection', 'err'); }
    } });
  }
  function textOption(label, ext, text) {
    const encode = ext && (() => new Blob([text], { type: ext === 'md' ? 'text/markdown' : 'text/plain' }));
    option(label, ext, encode, async () => {
      await navigator.clipboard.writeText(text);
      toast('Copied ' + label.toLowerCase());
    });
  }
  const { text, markdown } = areaText(words);
  const { latex, mermaid } = areaSources(text, selection.latex, selection.mermaid);
  if (latex) textOption('LaTeX', null, latex);
  if (mermaid) textOption('Mermaid.js', null, mermaid);
  if (tables.length) {
    const html = tables.map(rows => {
      const table = document.createElement('table');
      table.border = '1';
      for (const row of rows) {
        const tr = table.insertRow();
        for (const cell of row) tr.insertCell().textContent = cell;
      }
      return table.outerHTML;
    }).join('<br>');
    const tsv = tables.map(rows => rows.map(row => row.join('\t')).join('\n')).join('\n\n');
    const tableBlob = () => new Blob(['<!doctype html><meta charset="utf-8">',html], {type:'text/html'});
    option('Editable table', 'html', tableBlob, async () => {
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': tableBlob(), 'text/plain': new Blob([tsv], {type:'text/plain'}),
      })]);
      toast('Copied table');
    });
    const md = tables.map(markdownRows).join('\n\n');
    textOption('Markdown table', 'md', md);
  }
  if (text) {
    textOption('Plain text', 'txt', text);
    textOption('Markdown', 'md', markdown);
  }
  if (svg && (drawing || tables.length)) {
    const encode = async () => {
      const { wordDrawing } = await import('../word-drawing.js');
      return wordDrawing(svg);
    };
    option('Word drawing (EMF)', 'emf', encode, async () => {
      const blob = await encode();
      if (blob.size > 524240) throw new Error('Drawing exceeds the clipboard transfer limit. Save it as EMF instead.');
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const emf = Array.from(bytes, byte => byte.toString(16).padStart(2,'0')).join('');
      const reply = await chrome.runtime.sendNativeMessage('com.kodabra.reader.companion', {cmd:'copy_drawing', emf}).catch(() => null);
      if (!reply?.copied) throw new Error('Word copy needs the updated Windows companion. You can save the EMF file instead.');
      toast('Copied Word drawing');
    });
  }
  for (const [format, name, mime] of FORMATS) {
    if (format === 'svg' && !svg) continue;
    option(name, format, async () => {
      if (format === 'svg') return new Blob([svg], {type:mime});
      const canvas = await formatCanvas(source(), format);
      return encodeCanvas(canvas, format, mime);
    }, () => copyImageFormat(format,name,mime,source));
  }
  return options;
}

function formatCanvas(value, format) {
  if (value.canvas && (format !== 'jxl' || !value.svg)) return value.canvas;
  return imageCanvas('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(value.svg), 2);
}

function encodeCanvas(canvas, format, mime) {
  return ['avif','jxl'].includes(format) ? wasmEncode(canvas, format, mime) : canvasBlob(canvas, mime);
}

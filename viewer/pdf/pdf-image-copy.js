import { toast } from '../util.js';

const FORMATS = [['svg', 'SVG', 'image/svg+xml'], ['png', 'PNG', 'image/png'], ['avif', 'AVIF', 'image/avif'],
  ['jxl', 'JPEG XL', 'image/jxl'], ['webp', 'WebP', 'image/webp']];

export function imageCopyMenu(label, source) {
  return { icon: 'copy', label, items: FORMATS.map(([format, name, mime]) => ({
    label: name, run: () => copyImageFormat(format, name, mime, source),
  })) };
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
    const canvas = input.then(value => value.canvas || imageCanvas(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(value.svg)}`, 2));
    if (format === 'png') result[mime] = canvas.then(c => canvasBlob(c, mime));
    else {
      const actual = canvas.then(c => format === 'webp' ? canvasBlob(c, mime) : wasmEncode(c, format, mime));
      result['image/png'] = canvas.then(c => canvasBlob(c, 'image/png'));
      if (supports(mime)) result[mime] = actual;
      else if (supports(`web ${mime}`)) result[`web ${mime}`] = actual;
      result['text/plain'] = actual.then(dataUrl);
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

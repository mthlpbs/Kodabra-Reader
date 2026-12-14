import { graphicBounds } from './pdf-graphics.js';
import { textFontSpec } from './pdf-export.js';

let workerPromise;

function loadWorker() {
  workerPromise ??= (async () => {
    const path = file => chrome.runtime.getURL(`lib/tesseract/${file}`);
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.onload = resolve;
      script.onerror = reject;
      script.src = path('tesseract.min.js');
      document.head.append(script);
    });
    const { createWorker, OEM, PSM } = globalThis.Tesseract;
    const worker = await createWorker('eng', OEM.LSTM_ONLY, {
      workerPath: path('worker.min.js'), corePath: path('tesseract-core-lstm.wasm.js'),
      langPath: path(''), workerBlobURL: false, cacheMethod: 'none',
    });
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_LINE });
    return worker;
  })();
  return workerPromise;
}

// Diagram exporters either paint a whole label together or paint each glyph separately.
// Group similarly sized neighboring paths on the same line before asking OCR to read them.
export function outlineLabelAt(graphics, [x, y]) {
  const ink = graphics.filter(g => g.kind === 'vector' && /^#[\da-f]{6}$/i.test(g.fill) && g.fillRule &&
    !g.strokeWidth && g.closed && g.h >= 2 && g.h <= 72 && g.w <= g.h * 40 && g.commands.length >= 5);
  const seeds = ink.filter(g => {
    const pad = Math.min(2, g.h * 0.2);
    return x >= g.x - pad && x <= g.x + g.w + pad && y >= g.y - pad && y <= g.y + g.h + pad;
  }).sort((a, b) => a.w * a.h - b.w * b.h);
  for (const seed of seeds) {
    const line = ink.filter(g => g.fill === seed.fill && g.h >= seed.h * 0.35 && g.h <= seed.h * 1.85 &&
      Math.abs(g.y + g.h - seed.y - seed.h) <= Math.max(g.h, seed.h) * 0.42);
    const group = [seed];
    let left = seed.x, right = seed.x + seed.w;
    for (const g of line.sort((a, b) => Math.abs(a.x + a.w / 2 - x) - Math.abs(b.x + b.w / 2 - x))) {
      if (g === seed || g.x >= right + seed.h * 0.8 || g.x + g.w <= left - seed.h * 0.8) continue;
      if (group.some(other => Math.min(g.x + g.w, other.x + other.w) - Math.max(g.x, other.x) > Math.min(g.w, other.w) * 0.4)) continue;
      left = Math.min(left, g.x);
      right = Math.max(right, g.x + g.w);
      group.push(g);
    }
    const box = graphicBounds(group);
    const contours = group.reduce((n, g) => n + g.commands.filter(([op]) => op === 'M').length, 0);
    const points = group.reduce((n, g) => n + g.commands.length, 0);
    if (box.w < box.h * 1.25 || box.w > box.h * 40 || contours < 2 || points < 12) continue;
    const ids = group.map(g => g.id).sort();
    return { ...box, group, ids, id: `outline:${ids.join(',')}`, kind: 'text', color: seed.fill };
  }
  return null;
}

export async function readOutlineLabel(candidate) {
  const { x, y, w, h, group } = candidate;
  const scale = Math.min(60 / h, 1800 / w);
  const pad = 16;
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(w * scale) + pad * 2;
  canvas.height = Math.ceil(h * scale) + pad * 2;
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.setTransform(scale, 0, 0, scale, pad - x * scale, pad - y * scale);
  context.fillStyle = '#000';
  for (const glyph of group) {
    context.save();
    for (let clip = glyph.clips; clip; clip = clip.previous) context.clip(clip.path, clip.rule);
    context.fill(glyph.path, glyph.fillRule);
    context.restore();
  }
  const { data } = await (await loadWorker()).recognize(canvas);
  const text = data.text.trim().replace(/\s+/g, ' ');
  if (data.confidence < 75 || (text.match(/[\p{L}\p{N}]/gu) || []).length < 2) return null;

  let style, best = Infinity;
  for (const font of ['Helvetica', 'Times', 'Courier']) for (const bold of [false, true]) {
    context.font = textFontSpec({ font, bold }, 100);
    const m = context.measureText(text);
    const inkWidth = m.actualBoundingBoxLeft + m.actualBoundingBoxRight;
    const inkHeight = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
    if (!inkWidth || !inkHeight) continue;
    const size = 100 * h / inkHeight;
    const scaleX = w / (inkWidth * size / 100);
    const error = Math.abs(Math.log(scaleX));
    if (error >= best) continue;
    best = error;
    style = { font, bold, size, scaleX, anchorX: x + m.actualBoundingBoxLeft * w / inkWidth,
      baseline: y + m.actualBoundingBoxAscent * h / inkHeight, advance: m.width * w / inkWidth };
  }
  return style && { ...candidate, ...style, text };
}

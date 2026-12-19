import { makeEnglishWorker } from './ocr-worker.js';
import { h, ib, icon, selectionMenu, showMenu, toast } from './util.js';

let active;

// Work only with the chosen pixels. A small margin helps with tightly cropped words.
function prepare(image) {
  const scale = Math.min(2, 3200 / Math.max(image.width, image.height));
  const pad = 12;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * scale) + 2 * pad;
  canvas.height = Math.round(image.height * scale) + 2 * pad;
  const ctx = canvas.getContext('2d');
  // Normalize dark paper before adding a white border. Mixed polarity around
  // short lines can cause the recognizer to discard the entire selection.
  ctx.drawImage(image, 0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (0.299 * r + 0.587 * g + 0.114 * b < 128) ctx.filter = 'invert(1)';
  ctx.drawImage(image, pad, pad, canvas.width - 2 * pad, canvas.height - 2 * pad);
  return { canvas, pad };
}

function textLayer(layer, blocks, rect, canvas, pad) {
  const sx = rect.w / (canvas.width - 2 * pad);
  const sy = rect.h / (canvas.height - 2 * pad);
  const spans = [];
  for (const block of blocks || []) for (const paragraph of block.paragraphs) {
    for (const line of paragraph.lines) {
      const row = h('div');
      for (const word of line.words) {
        const text = word.text.trim();
        const { x0, y0, x1, y1 } = word.bbox;
        if (!text || x1 <= x0 || y1 <= y0) continue;
        const span = h('span', { style: {
          left: (x0 - pad) * sx + 'px', top: (y0 - pad) * sy + 'px',
          fontSize: (y1 - y0) * sy + 'px',
        } }, text);
        if (row.childNodes.length) row.append(' ');
        row.append(span);
        spans.push({ span, width: (x1 - x0) * sx });
      }
      if (row.childNodes.length) layer.append(row);
    }
  }
  // Batch layout reads before writing transforms on dense pages.
  const scales = spans.map(({ span, width }) => width / Math.max(1, span.getBoundingClientRect().width));
  spans.forEach(({ span }, i) => span.style.transform = 'scaleX(' + scales[i] + ')');
  return spans.length;
}

function showResult(panel, layer, rect, close) {
  const text = Array.from(layer.children, row => row.textContent).join('\n');
  const content = h('div', { class: 'area-ocr-content', tabindex: 0 }, text);
  const copy = h('button', { class: 'btn ghost', type: 'button', html: icon('copy') + 'Copy all',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(text);
        toast('Text copied');
      } catch { toast('Could not copy text.', 'err'); }
    } });
  const toggle = ib('up', 'Collapse text', () => {
    content.hidden = !content.hidden;
    toggle.setAttribute('aria-expanded', String(!content.hidden));
    toggle.title = content.hidden ? 'Show text' : 'Collapse text';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.innerHTML = icon(content.hidden ? 'down' : 'up');
  }, { 'aria-expanded': 'true' });
  panel.append(h('div', { class: 'area-ocr-actions' },
    h('strong', {}, 'Extracted text'), copy, toggle, ib('x', 'Dismiss', close)), content);
  document.body.append(panel);
  const below = innerHeight - rect.y - rect.h;
  const above = rect.y;
  const space = Math.max(below, above);
  panel.style.left = Math.max(8, Math.min(rect.x, innerWidth - panel.offsetWidth - 8)) + 'px';
  const available = Math.max(48, space - 18);
  if (space < 115) {
    toggle.click();
    panel.style.bottom = '8px';
    return;
  }
  panel.style.maxHeight = available + 'px';
  if (below >= above) {
    panel.style.top = Math.min(rect.y + rect.h + 10, innerHeight - 56) + 'px';
  } else {
    panel.style.bottom = Math.min(innerHeight - rect.y + 10, innerHeight - 56) + 'px';
  }
}

export async function recognizeArea(image, rect) {
  active?.();
  const events = new AbortController();
  const { signal } = events;
  const layer = h('div', { class: 'area-ocr scanning', lang: 'en', style: {
    left: rect.x + 'px', top: rect.y + 'px', width: rect.w + 'px', height: rect.h + 'px',
  } });
  const status = h('div', { class: 'area-ocr-status', role: 'status' }, 'Recognizing text…');
  const panel = h('section', { class: 'area-ocr-result', 'aria-label': 'Extracted text', lang: 'en' });
  const inside = node => layer.contains(node) || panel.contains(node);
  const close = active = () => {
    events.abort();
    layer.remove();
    status.remove();
    panel.remove();
    window.InkLookup?.hideBubble();
    active = null;
  };
  getSelection().removeAllRanges();
  document.body.append(layer, status);
  const selection = () => {
    const s = getSelection();
    if (!s.rangeCount || s.isCollapsed || !inside(s.anchorNode)) return;
    const text = s.toString().trim();
    if (text) return [text, s.getRangeAt(0).getBoundingClientRect()];
  };
  for (const target of [layer, panel]) target.addEventListener('contextmenu', e => {
    e.preventDefault();
    const args = selection();
    if (args) showMenu(e.clientX, e.clientY, selectionMenu(...args));
  });
  window.addEventListener('mouseup', e => {
    if (e.button !== 0) return;
    const args = selection();
    if (args) window.InkLookup?.showBubble(...args, [], { iconsOnly: true });
  }, { signal });
  // The layer is aligned with a viewport snapshot. Retire it before the page moves.
  const capture = { signal, capture: true };
  window.addEventListener('scroll', e => {
    if (!panel.contains(e.target) && !e.target.closest?.('.menu,.tool-pop')) close();
  }, capture);
  window.addEventListener('resize', close, { signal });
  window.addEventListener('pointerdown', e => {
    if (!inside(e.target) && !e.target.closest('.menu') && !e.target.shadowRoot) close();
  }, capture);
  window.addEventListener('keydown', e => {
    if (panel.contains(e.target) && e.key !== 'Escape') { e.stopPropagation(); return; }
    if (['Escape', 'PageDown', 'PageUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', ' '].includes(e.key)) close();
  }, capture);
  let worker;
  try {
    const { canvas, pad } = prepare(image);
    worker = await makeEnglishWorker();
    if (signal.aborted) return;
    const output = { blocks: true, text: false };
    let { data } = await worker.recognize(canvas, {}, output);
    if (!signal.aborted && !data.blocks?.length) {
      await worker.setParameters({ tessedit_pageseg_mode: globalThis.Tesseract.PSM.SINGLE_BLOCK });
      data = (await worker.recognize(canvas, {}, output)).data;
    }
    if (signal.aborted) return;
    if (!textLayer(layer, data.blocks, rect, canvas, pad)) {
      close();
      toast('No English text found. Try zooming in or selecting a larger area.');
      return;
    }
    status.remove();
    layer.classList.remove('scanning');
    showResult(panel, layer, rect, close);
  } catch {
    if (!signal.aborted) {
      close();
      toast('Could not recognize text in this area.', 'err');
    }
  } finally {
    await worker?.terminate();
  }
}

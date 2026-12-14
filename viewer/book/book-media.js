// Media, SVG, table, and hyperlink helpers for the ebook reader (matching PDF reader actions).

import { toast, downloadBlob } from '../util.js';
import { imageCanvas, imageCopyMenu } from '../pdf/pdf-image-copy.js';
import { cleanCellText, tableGridToMarkdown } from './book-table-md.js';

export { cleanCellText, tableGridToMarkdown };

const XMLNS_SVG = 'http://www.w3.org/2000/svg';
const XMLNS_XLINK = 'http://www.w3.org/1999/xlink';

function escapeXml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function directTableRows(tableEl) {
  const rows = [];
  for (const child of tableEl.children || []) {
    const tag = child.tagName?.toUpperCase();
    if (tag === 'TR') rows.push(child);
    else if (tag === 'THEAD' || tag === 'TBODY' || tag === 'TFOOT') {
      for (const tr of child.children || []) {
        if (tr.tagName?.toUpperCase() === 'TR') rows.push(tr);
      }
    }
  }
  return rows;
}

function cellPlainText(cell) {
  const clone = cell.cloneNode(true);
  for (const br of clone.querySelectorAll('br')) br.replaceWith('\n');
  for (const blk of clone.querySelectorAll('p, div, li')) {
    if (blk.nextSibling) blk.after('\n');
  }
  return clone.textContent || '';
}

/**
 * Convert an HTML <table> element (including colspan/rowspan) into a GFM Markdown table.
 */
export function htmlTableToMarkdown(tableEl) {
  if (!tableEl) return '';
  const trs = directTableRows(tableEl);
  if (!trs.length) return '';

  const grid = [];
  const occupied = [];
  for (let r = 0; r < trs.length; r++) {
    if (!grid[r]) grid[r] = [];
    if (!occupied[r]) occupied[r] = [];
    let c = 0;
    const cells = [...trs[r].children].filter((el) => /^(TD|TH)$/i.test(el.tagName));
    for (const cell of cells) {
      while (occupied[r][c]) c++;
      const cs = Math.max(1, parseInt(cell.getAttribute('colspan') || '1', 10) || 1);
      const rs = Math.max(1, parseInt(cell.getAttribute('rowspan') || '1', 10) || 1);
      const val = cellPlainText(cell);
      for (let dr = 0; dr < rs; dr++) {
        if (!grid[r + dr]) grid[r + dr] = [];
        if (!occupied[r + dr]) occupied[r + dr] = [];
        for (let dc = 0; dc < cs; dc++) {
          occupied[r + dr][c + dc] = true;
          grid[r + dr][c + dc] = dr === 0 && dc === 0 ? val : '';
        }
      }
      c += cs;
    }
  }
  return tableGridToMarkdown(grid);
}

function isVisibleColor(color) {
  return color && color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)';
}

function wrapCellLines(text, maxWidth, fontSize) {
  const paragraphs = String(text || '').replace(/\r?\n/g, '\n').split('\n');
  const approxCharW = Math.max(4, fontSize * 0.54);
  const maxChars = Math.max(4, Math.floor(maxWidth / approxCharW));
  const lines = [];
  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    let cur = '';
    for (const w of words) {
      if (cur && cur.length + 1 + w.length > maxChars) {
        lines.push(cur);
        cur = w;
      } else {
        cur = cur ? `${cur} ${w}` : w;
      }
    }
    if (cur) lines.push(cur);
  }
  return lines;
}

/**
 * Render an HTML <table> into a self-contained vector SVG (no foreignObject) for crisp image export.
 */
export function htmlTableToSvg(tableEl, { scale = 1 } = {}) {
  const s = scale > 0 ? scale : 1;
  const tRect = tableEl.getBoundingClientRect();
  const width = Math.max(20, Math.round(tRect.width / s));
  const height = Math.max(20, Math.round(tRect.height / s));
  const tableStyle = getComputedStyle(tableEl);
  const wrapBg = getComputedStyle(tableEl.closest('.book-wrap') || document.body).backgroundColor;
  const bg = isVisibleColor(tableStyle.backgroundColor)
    ? tableStyle.backgroundColor
    : (isVisibleColor(wrapBg) ? wrapBg : '#ffffff');

  const parts = [
    `<svg xmlns="${XMLNS_SVG}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${escapeXml(bg)}"/>`,
  ];

  const trs = directTableRows(tableEl);
  for (const tr of trs) {
    const rowBg = getComputedStyle(tr).backgroundColor;
    for (const cell of [...tr.children].filter((el) => /^(TD|TH)$/i.test(el.tagName))) {
      const r = cell.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const x = (r.left - tRect.left) / s;
      const y = (r.top - tRect.top) / s;
      const w = r.width / s;
      const h = r.height / s;
      const cs = getComputedStyle(cell);
      const cellBg = isVisibleColor(cs.backgroundColor) ? cs.backgroundColor : (isVisibleColor(rowBg) ? rowBg : null);
      if (cellBg) {
        parts.push(`<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}" fill="${escapeXml(cellBg)}"/>`);
      }

      // Borders
      const bt = parseFloat(cs.borderTopWidth) || 0;
      const br = parseFloat(cs.borderRightWidth) || 0;
      const bb = parseFloat(cs.borderBottomWidth) || 0;
      const bl = parseFloat(cs.borderLeftWidth) || 0;
      if (bt > 0) parts.push(`<line x1="${x.toFixed(2)}" y1="${y.toFixed(2)}" x2="${(x + w).toFixed(2)}" y2="${y.toFixed(2)}" stroke="${escapeXml(cs.borderTopColor || '#ccc')}" stroke-width="${bt}"/>`);
      if (bb > 0) parts.push(`<line x1="${x.toFixed(2)}" y1="${(y + h).toFixed(2)}" x2="${(x + w).toFixed(2)}" y2="${(y + h).toFixed(2)}" stroke="${escapeXml(cs.borderBottomColor || '#ccc')}" stroke-width="${bb}"/>`);
      if (bl > 0) parts.push(`<line x1="${x.toFixed(2)}" y1="${y.toFixed(2)}" x2="${x.toFixed(2)}" y2="${(y + h).toFixed(2)}" stroke="${escapeXml(cs.borderLeftColor || '#ccc')}" stroke-width="${bl}"/>`);
      if (br > 0) parts.push(`<line x1="${(x + w).toFixed(2)}" y1="${y.toFixed(2)}" x2="${(x + w).toFixed(2)}" y2="${(y + h).toFixed(2)}" stroke="${escapeXml(cs.borderRightColor || '#ccc')}" stroke-width="${br}"/>`);

      const padL = parseFloat(cs.paddingLeft) || 6;
      const padR = parseFloat(cs.paddingRight) || 6;
      const padT = parseFloat(cs.paddingTop) || 4;
      const fontSize = parseFloat(cs.fontSize) || 14;
      const lineH = parseFloat(cs.lineHeight) || fontSize * 1.3;
      const text = cellPlainText(cell).trim();
      if (!text) continue;

      const lines = wrapCellLines(text, Math.max(12, w - padL - padR), fontSize);
      const align = cs.textAlign === 'center' ? 'middle' : cs.textAlign === 'right' || cs.textAlign === 'end' ? 'end' : 'start';
      const tx = align === 'middle' ? x + w / 2 : align === 'end' ? x + w - padR : x + padL;
      const fontFamily = cs.fontFamily || 'Georgia, serif';
      const fontWeight = cs.fontWeight || '400';
      const fontStyle = cs.fontStyle || 'normal';
      const fill = cs.color || '#1d1d1f';

      parts.push(`<text x="${tx.toFixed(2)}" y="${(y + padT + fontSize * 0.85).toFixed(2)}" text-anchor="${align}" font-family="${escapeXml(fontFamily)}" font-size="${fontSize}" font-weight="${escapeXml(fontWeight)}" font-style="${escapeXml(fontStyle)}" fill="${escapeXml(fill)}">`);
      lines.forEach((line, idx) => {
        const dy = idx === 0 ? 0 : lineH;
        parts.push(`<tspan x="${tx.toFixed(2)}" dy="${dy.toFixed(2)}">${escapeXml(line)}</tspan>`);
      });
      parts.push('</text>');
    }
  }
  parts.push('</svg>');
  return parts.join('');
}

async function blobUrlToDataUrl(url) {
  const res = await fetch(url);
  const blob = await res.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * Serialize an inline <svg> element as a standalone SVG document, embedding any blob: images.
 */
export async function serializeSvgElement(svgEl, scale = 1) {
  return new XMLSerializer().serializeToString(await cloneSvgElement(svgEl, scale));
}

export async function cloneSvgElement(svgEl, scale = 1) {
  const s = scale > 0 ? scale : 1;
  const clone = svgEl.cloneNode(true);
  // XMLSerializer supplies the correct declarations, including xlink when used.
  clone.removeAttribute('xmlns');
  clone.removeAttribute('xmlns:xlink');

  const rect = svgEl.getBoundingClientRect();
  const w = Math.max(1, Math.round(rect.width / s) || parseFloat(svgEl.getAttribute('width')) || 300);
  const h = Math.max(1, Math.round(rect.height / s) || parseFloat(svgEl.getAttribute('height')) || 150);
  if (!clone.getAttribute('width')) clone.setAttribute('width', String(w));
  if (!clone.getAttribute('height')) clone.setAttribute('height', String(h));
  if (!clone.getAttribute('viewBox')) clone.setAttribute('viewBox', `0 0 ${w} ${h}`);

  const cs = getComputedStyle(svgEl);
  if (!clone.getAttribute('color') && cs.color) clone.style.color = cs.color;
  if (!clone.getAttribute('font-family') && cs.fontFamily) clone.style.fontFamily = cs.fontFamily;
  if (!clone.getAttribute('font-size') && cs.fontSize) clone.style.fontSize = cs.fontSize;

  for (const img of clone.querySelectorAll('image')) {
    const hr = img.getAttributeNS(XMLNS_XLINK, 'href') || img.getAttribute('href');
    if (hr && hr.startsWith('blob:')) {
      try {
        const data = await blobUrlToDataUrl(hr);
        img.setAttribute('href', data);
        if (img.hasAttributeNS(XMLNS_XLINK, 'href')) img.setAttributeNS(XMLNS_XLINK, 'href', data);
      } catch { /* keep existing href */ }
    }
  }
  return clone;
}

async function isSvgImageSrc(src) {
  if (!src) return false;
  if (/\.svg(?:$|\?)/i.test(src) || src.startsWith('data:image/svg+xml')) return true;
  if (src.startsWith('blob:')) {
    try {
      const res = await fetch(src);
      const blob = await res.blob();
      return blob.type === 'image/svg+xml';
    } catch {
      return false;
    }
  }
  return false;
}

export function svgMenuItems(svgEl, { scale = 1 } = {}) {
  const source = async () => ({ svg: await serializeSvgElement(svgEl, scale) });
  return [
    imageCopyMenu('Copy graphic as image', source),
    {
      icon: 'download',
      label: 'Save SVG…',
      run: async () => {
        const svg = await serializeSvgElement(svgEl, scale);
        downloadBlob(new Blob([svg], { type: 'image/svg+xml' }), 'graphic.svg');
      },
    },
  ];
}

export function imgMenuItems(imgEl) {
  const src = imgEl.currentSrc || imgEl.src;
  const source = async () => {
    if (await isSvgImageSrc(src)) {
      const res = await fetch(src);
      return { svg: await res.text() };
    }
    return { canvas: await imageCanvas(src) };
  };
  return [
    imageCopyMenu('Copy image as', source),
    {
      icon: 'download',
      label: 'Save image…',
      run: async () => {
        try {
          const res = await fetch(src);
          const blob = await res.blob();
          const ext = (blob.type.split('/')[1] || 'png').replace(/\+xml$/, '');
          downloadBlob(blob, `image.${ext}`);
        } catch {
          toast('Could not save image', 'err');
        }
      },
    },
  ];
}

export function tableMenuItems(tableEl, { scale = 1 } = {}) {
  return [
    imageCopyMenu('Copy table as image', () => ({ svg: htmlTableToSvg(tableEl, { scale }) })),
    {
      icon: 'copy',
      label: 'Copy as Markdown table',
      run: async () => {
        const md = htmlTableToMarkdown(tableEl);
        if (!md) { toast('Table is empty', 'err'); return; }
        try {
          await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([md], { type: 'text/plain' }) })]);
          toast('Copied Markdown table');
        } catch {
          try {
            await navigator.clipboard.writeText(md);
            toast('Copied Markdown table');
          } catch {
            toast('Could not copy the Markdown table', 'err');
          }
        }
      },
    },
  ];
}

export function linkMenuItems(linkEl, { onOpen, onOpenNewTab } = {}) {
  const href = linkEl.getAttribute('href') || '';
  const isExternal = /^https?:\/\//i.test(href) || /^mailto:/i.test(href);
  const items = [];
  if (onOpen) {
    items.push({ icon: isExternal ? 'globe' : 'book', label: isExternal ? 'Open link' : 'Go to target', run: onOpen });
  }
  if (isExternal && /^https?:\/\//i.test(href) && onOpenNewTab) {
    items.push({ icon: 'full', label: 'Open link in new tab', run: onOpenNewTab });
  }
  if (isExternal) {
    items.push({
      icon: 'copy',
      label: 'Copy link',
      run: async () => {
        try {
          await navigator.clipboard.writeText(href);
          toast('Copied link');
        } catch {
          toast('Could not copy link', 'err');
        }
      },
    });
  }
  const text = linkEl.textContent?.trim();
  if (text && text !== href) {
    items.push({
      icon: 'copy',
      label: 'Copy link text',
      run: async () => {
        try {
          await navigator.clipboard.writeText(text);
          toast('Copied text');
        } catch {
          toast('Could not copy text', 'err');
        }
      },
    });
  }
  return items;
}

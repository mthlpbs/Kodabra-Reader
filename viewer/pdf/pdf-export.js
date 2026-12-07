// Builds the edited PDF with pdf-lib: page order/rotation, merged docs, blank pages,
// form values, and all annotations (highlights, ink, shapes, text, images, notes, whiteout).
const L = () => window.PDFLib;

export const hexToRgb = (hex) => {
  const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})/i.exec(hex || '#000000') || [0, '00', '00', '00'];
  return L().rgb(parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255);
};

function invert([a, b, c, d, e, f]) {
  const det = a * d - b * c;
  return (x, y) => [(d * (x - e) - c * (y - f)) / det, (-b * (x - e) + a * (y - f)) / det];
}

function pathFromPoints(pts, toPdf, close) {
  return pts.map(([x, y], i) => { const [px, py] = toPdf(x, y); return `${i ? 'L' : 'M'}${px.toFixed(2)} ${(-py).toFixed(2)}`; }).join(' ') + (close ? ' Z' : '');
}
const rectPts = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const ellipsePts = (x, y, w, h, n = 72) => Array.from({ length: n }, (_, i) => {
  const t = (i / n) * Math.PI * 2; return [x + w / 2 + (w / 2) * Math.cos(t), y + h / 2 + (h / 2) * Math.sin(t)];
});
export function arrowHead(x1, y1, x2, y2, size) {
  const a = Math.atan2(y2 - y1, x2 - x1), s = size;
  return [[x2 - s * Math.cos(a - 0.45), y2 - s * Math.sin(a - 0.45)], [x2, y2], [x2 - s * Math.cos(a + 0.45), y2 - s * Math.sin(a + 0.45)]];
}

/** Word-style line types shared by on-screen rendering and PDF export.
 *  Returns [{pts, width, dash:null|number[], round:boolean}] for a horizontal line from x1→x2 at y. */
export const LINE_STYLES = [
  ['solid', 'Single'], ['double', 'Double'], ['thick', 'Thick'], ['dotted', 'Dotted'],
  ['dashed', 'Dashed'], ['longdash', 'Long dash'], ['dashdot', 'Dash dot'], ['wavy', 'Wave'],
];
export function lineShapes(x1, x2, y, style = 'solid', w = 1) {
  const L = (yy, ww = w) => [[x1, yy], [x2, yy]];
  switch (style) {
    case 'double': return [{ pts: L(y - w * 0.85), width: w * 0.6 }, { pts: L(y + w * 0.85), width: w * 0.6 }];
    case 'thick': return [{ pts: L(y), width: w * 2.2 }];
    case 'dotted': return [{ pts: L(y), width: w * 1.2, dash: [0.01, w * 2.6], round: true }];
    case 'dashed': return [{ pts: L(y), width: w, dash: [w * 3.5, w * 2.2] }];
    case 'longdash': return [{ pts: L(y), width: w, dash: [w * 7, w * 3] }];
    case 'dashdot': return [{ pts: L(y), width: w * 1.1, dash: [w * 4.5, w * 2.2, 0.01, w * 2.2], round: true }];
    case 'wavy': {
      const amp = Math.max(0.8, w * 1.1), len = Math.max(3, w * 4.5), pts = [];
      for (let x = x1; x <= x2 + 0.01; x += len / 8) pts.push([Math.min(x, x2), y + Math.sin(((x - x1) / len) * Math.PI * 2) * amp]);
      return [{ pts, width: w * 0.9, round: true }];
    }
    default: return [{ pts: L(y), width: w }];
  }
}

/** Superscript / subscript: smaller glyphs shifted up / down (shared with on-screen rendering) */
export function scriptMetrics(a) {
  if (a.script === 'sup') return { size: a.fontSize * 0.65, dy: -a.fontSize * 0.12 };
  if (a.script === 'sub') return { size: a.fontSize * 0.65, dy: a.fontSize * 0.42 };
  return { size: a.fontSize, dy: 0 };
}

export const STD_FONTS = new Set(['Helvetica', 'Times', 'Courier']);
export function cssFontFamily(fam) {
  if (!fam || fam === 'Helvetica') return 'Helvetica, Arial, "Iskoola Potha", sans-serif';
  if (fam === 'Times') return '"Times New Roman", Times, "Iskoola Potha", serif';
  if (fam === 'Courier') return '"Courier New", Courier, "Iskoola Potha", monospace';
  return `"${String(fam).replace(/"/g, '')}", "Iskoola Potha", sans-serif`;
}

export function textFontSpec(a, size) {
  const family = a.css?.family || cssFontFamily(a.font);
  const weight = a.css?.weight ?? (a.bold ? 700 : 400);
  const style = a.css?.style ?? (a.italic ? 'italic' : 'normal');
  return `${style} ${weight} ${size}px ${family}`;
}

function firstBaseline(a, size, lh) {
  return a.baselineOffset ?? (a.fontSize * (lh - 1) / 2 + size * 0.8);
}

async function embedDataUrl(doc, url) {
  const bytes = Uint8Array.from(atob(url.split(',')[1]), (c) => c.charCodeAt(0));
  return /^data:image\/jpe?g/.test(url) ? doc.embedJpg(bytes) : doc.embedPng(bytes);
}

function textToPng(a) {
  const scale = 4, pad = a.pad ?? 2, lh = a.lh || 1.2;
  const { size, dy } = scriptMetrics(a);
  const fontSpec = textFontSpec(a, size);
  const scaleX = a.scaleX ?? 1;
  const measure = document.createElement('canvas').getContext('2d');
  measure.font = fontSpec;
  const lines = a.nowrap ? String(a.text).split('\n') : wrapCanvas(measure, a.text, Math.max(4, (a.w - pad * 2) / scaleX));
  const widths = lines.map((ln) => measure.measureText(ln).width * scaleX);
  const maxLw = Math.max(0, ...widths);
  const lineH = a.fontSize * lh;
  const w = Math.max(1, a.nowrap ? Math.max(a.w, maxLw + pad * 2) : a.w);
  const h = Math.max(1, a.h, lines.length * lineH + pad * 2);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w * scale)); c.height = Math.max(1, Math.ceil(h * scale));
  const g = c.getContext('2d'); g.scale(scale, scale);
  if (a.bg) { g.fillStyle = a.bg; g.fillRect(0, 0, w, h); }
  g.fillStyle = a.color || '#000000'; g.strokeStyle = a.color || '#000000';
  g.font = fontSpec; g.textBaseline = 'alphabetic';
  const avail = w - pad * 2;
  const t = Math.max(0.5, size * 0.065);
  lines.forEach((ln, i) => {
    const lw = widths[i];
    const ox = a.align === 'center' ? (avail - lw) / 2 : a.align === 'right' ? avail - lw : 0;
    const bx = pad + Math.max(0, ox);
    const by = pad + dy + firstBaseline(a, size, lh) + a.fontSize * i * lh;
    g.save();
    g.translate(bx, by);
    g.scale(scaleX, 1);
    g.fillText(ln, 0, 0);
    g.restore();
    const deco = [];
    if (a.underline && lw > 0) deco.push(...lineShapes(bx, bx + lw, by + size * 0.13 + (a.ulStyle === 'double' ? t : 0), a.ulStyle || 'solid', t));
    if (a.strike && lw > 0) deco.push(...lineShapes(bx, bx + lw, by - size * 0.28, 'solid', t));
    for (const sh of deco) {
      g.save();
      g.lineWidth = sh.width;
      g.lineCap = sh.round ? 'round' : 'butt';
      if (sh.dash) g.setLineDash(sh.dash);
      g.beginPath();
      sh.pts.forEach(([qx, qy], k) => (k ? g.lineTo(qx, qy) : g.moveTo(qx, qy)));
      g.stroke();
      g.restore();
    }
  });
  return { dataUrl: c.toDataURL('image/png'), w, h };
}
function wrapCanvas(g, text, maxW) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      if (g.measureText(line + word).width > maxW && line.trim()) { out.push(line.trimEnd()); line = word.trimStart(); } else line += word;
    }
    out.push(line);
  }
  return out;
}
function wrapPdf(font, size, text, maxW) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      if (font.widthOfTextAtSize(line + word, size) > maxW && line.trim()) { out.push(line.trimEnd()); line = word.trimStart(); } else line += word;
    }
    out.push(line);
  }
  return out;
}

export async function buildPdf(state, { onlyKeys = null, flattenForms = false } = {}) {
  const { PDFDocument, degrees, StandardFonts, PDFHexString, PDFName, PDFBool, LineCapStyle } = L();
  const main = state.docs[0];
  const out = await PDFDocument.load(main.bytes, { ignoreEncryption: true, updateMetadata: false });
  out.setProducer('kodabra Reader'); out.setModificationDate(new Date());

  /* ---- forms ---- */
  if (Object.keys(state.forms || {}).length) {
    const form = out.getForm();
    let needAppearances = false;
    for (const [name, val] of Object.entries(state.forms)) {
      try {
        const f = form.getField(name);
        if (f instanceof L().PDFTextField) {
          try { f.setText(String(val ?? '')); }
          catch { f.acroField.setValue(PDFHexString.fromText(String(val ?? ''))); needAppearances = true; }
        } else if (f instanceof L().PDFCheckBox) { val ? f.check() : f.uncheck(); }
        else if (f instanceof L().PDFRadioGroup) { if (val) f.select(val); }
        else if (f instanceof L().PDFDropdown || f instanceof L().PDFOptionList) { if (val) f.select(val); }
      } catch (e) { console.warn('form field', name, e); }
    }
    if (needAppearances) form.acroForm.dict.set(PDFName.of('NeedAppearances'), PDFBool.True);
    if (flattenForms) { try { form.flatten(); } catch (e) { console.warn(e); } }
  }

  /* ---- page objects ---- */
  const origPages = out.getPages();
  const extraDocs = {};
  const fonts = {};
  const font = async (fam, bold, italic) => {
    const map = {
      Helvetica: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
      Times: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
      Courier: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
    };
    const k = (map[fam] || map.Helvetica)[(bold ? 1 : 0) + (italic ? 2 : 0)];
    return fonts[k] || (fonts[k] = await out.embedFont(k));
  };

  const entries = state.pages.filter((p) => !onlyKeys || onlyKeys.includes(p.key));
  const pageObjs = [];
  const usedOrig = new Set();
  for (const e of entries) {
    let page;
    if (e.src === 0 && !usedOrig.has(e.index)) { page = origPages[e.index]; usedOrig.add(e.index); }
    else if (e.src >= 0) {
      const srcDoc = e.src === 0 ? out : (extraDocs[e.src] ||= await PDFDocument.load(state.docs[e.src].bytes, { ignoreEncryption: true }));
      [page] = await out.copyPages(srcDoc, [e.index]);
      out.addPage(page);
    } else page = out.addPage([e.w, e.h]);
    page.setRotation(degrees(((e.baseRot || 0) + (e.rot || 0)) % 360));
    await drawAnnots(out, page, e, state.annots[e.key] || [], { font, LineCapStyle, PDFHexString, degrees });
    pageObjs.push(page);
  }

  /* ---- rebuild page tree in the requested order ---- */
  for (let i = out.getPageCount() - 1; i >= 0; i--) out.removePage(i);
  pageObjs.forEach((p, i) => out.insertPage(i, p));
  return out.save({ useObjectStreams: true });
}

async function drawAnnots(doc, page, entry, annots, { font, LineCapStyle, PDFHexString, degrees }) {
  if (!annots.length) return;
  const toPdf = invert(entry.vt);
  const rot = degrees(entry.baseRot || 0);
  const BM = L().BlendMode;
  // covers for edited text go down first so later highlights / drawings stay visible on top
  for (const a of annots) if (a.type === 'text' && a.cover) {
    try { page.drawSvgPath(pathFromPoints(rectPts(...a.cover), toPdf, true), { x: 0, y: 0, color: hexToRgb(a.coverColor || '#ffffff'), borderWidth: 0 }); } catch { /* skip */ }
  }
  for (const a of annots) {
    try {
      const color = hexToRgb(a.color);
      const opacity = a.opacity ?? 1;
      switch (a.type) {
        case 'highlight':
          if (a.points?.length > 1) {
            page.drawSvgPath(pathFromPoints(a.points, toPdf), { x: 0, y: 0, borderColor: color, borderWidth: a.width || 18, borderOpacity: a.opacity ?? 0.4, borderLineCap: LineCapStyle.Round, ...(BM ? { blendMode: BM.Multiply } : {}) });
            break;
          }
          for (const [x, y, w, h] of a.rects) {
            page.drawSvgPath(pathFromPoints(rectPts(x, y, w, h), toPdf, true), { x: 0, y: 0, color, opacity: a.opacity ?? 0.4, borderWidth: 0, ...(BM ? { blendMode: BM.Multiply } : {}) });
            if (a.borderColor) page.drawSvgPath(pathFromPoints(rectPts(x, y, w, h), toPdf, true), { x: 0, y: 0, borderColor: hexToRgb(a.borderColor), borderWidth: a.borderWidth || 1 });
          }
          break;
        case 'underline': case 'strike':
          for (const [x, y, w, h] of a.rects) {
            const lw = a.lineWidth || Math.max(1, h * (a.type === 'underline' ? 0.07 : 0.08));
            const st = a.lineStyle || 'solid';
            const yy = a.type === 'underline' ? y + h - lw * (st === 'double' || st === 'wavy' ? 1.6 : 0.6) : y + h * 0.55;
            for (const sh of lineShapes(x, x + w, yy, st, lw))
              page.drawSvgPath(pathFromPoints(sh.pts, toPdf), { x: 0, y: 0, borderColor: color, borderWidth: sh.width, borderOpacity: opacity,
                borderDashArray: sh.dash || undefined, borderLineCap: sh.round ? LineCapStyle.Round : LineCapStyle.Butt });
          }
          break;
        case 'ink':
          if (a.points.length > 1)
            page.drawSvgPath(pathFromPoints(a.points, toPdf), { x: 0, y: 0, borderColor: color, borderWidth: a.width, borderOpacity: opacity, borderLineCap: LineCapStyle.Round });
          break;
        case 'rect': case 'ellipse': case 'whiteout': {
          const pts = a.type === 'ellipse' ? ellipsePts(a.x, a.y, a.w, a.h) : rectPts(a.x, a.y, a.w, a.h);
          const fill = a.type === 'whiteout' ? hexToRgb(a.fill || '#ffffff') : a.fill ? hexToRgb(a.fill) : undefined;
          page.drawSvgPath(pathFromPoints(pts, toPdf, true), {
            x: 0, y: 0, color: fill, opacity: a.type === 'whiteout' ? 1 : (a.fillOpacity ?? opacity),
            borderColor: a.type === 'whiteout' ? undefined : color, borderWidth: a.type === 'whiteout' ? 0 : a.width, borderOpacity: opacity,
          });
          break;
        }
        case 'line': case 'arrow': {
          page.drawSvgPath(pathFromPoints([[a.x1, a.y1], [a.x2, a.y2]], toPdf), { x: 0, y: 0, borderColor: color, borderWidth: a.width, borderOpacity: opacity, borderLineCap: LineCapStyle.Round });
          if (a.type === 'arrow')
            page.drawSvgPath(pathFromPoints(arrowHead(a.x1, a.y1, a.x2, a.y2, 6 + a.width * 3), toPdf), { x: 0, y: 0, borderColor: color, borderWidth: a.width, borderOpacity: opacity, borderLineCap: LineCapStyle.Round });
          break;
        }
        case 'text': {
          if (a.bg) page.drawSvgPath(pathFromPoints(rectPts(a.x, a.y, a.w, a.h), toPdf, true), { x: 0, y: 0, color: hexToRgb(a.bg), borderWidth: 0 });
          if (a.borderColor) {
            const bw = a.borderWidth || 1;
            page.drawSvgPath(pathFromPoints(rectPts(a.x - bw / 2, a.y - bw / 2, a.w + bw, a.h + bw), toPdf, true), { x: 0, y: 0, borderColor: hexToRgb(a.borderColor), borderWidth: bw, borderOpacity: opacity });
          }
          if (!String(a.text || '').trim()) break;
          const pad = a.pad ?? 2, lh = a.lh || 1.2;
          const { size, dy } = scriptMetrics(a);
          const drawAsPng = async () => {
            const { dataUrl, w, h } = textToPng({ ...a, bg: null });
            const img = await embedDataUrl(doc, dataUrl);
            const [px, py] = toPdf(a.x, a.y + h);
            page.drawImage(img, { x: px, y: py, width: w, height: h, rotate: rot, opacity });
          };
          if (!STD_FONTS.has(a.font || 'Helvetica')) {
            await drawAsPng();
            break;
          }
          try {
            const f = await font(a.font, a.bold, a.italic);
            const lines = a.nowrap ? String(a.text).split('\n') : wrapPdf(f, size, a.text, a.w - pad * 2);
            const avail = a.w - pad * 2;
            // Check the encoding of every line before drawing any of them. A fallback must draw the text only once.
            const fontWidths = lines.map((ln) => f.widthOfTextAtSize(ln, size));
            const measure = a.baselineOffset == null ? null : document.createElement('canvas').getContext('2d');
            if (measure) measure.font = textFontSpec(a, size);
            const pdfSize = measure ? size / Math.hypot(entry.vt[0], entry.vt[1]) : size;
            lines.forEach((ln, i) => {
              const naturalWidth = fontWidths[i];
              const lw = (measure?.measureText(ln).width ?? naturalWidth) * (a.scaleX ?? 1);
              const ox = a.align === 'center' ? (avail - lw) / 2 : a.align === 'right' ? avail - lw : 0;
              const bx = a.x + pad + Math.max(0, ox), by = a.y + pad + dy + firstBaseline(a, size, lh) + a.fontSize * i * lh;
              const [px, py] = toPdf(bx, by);
              const stretch = naturalWidth > 0 && lw > 0 ? lw / naturalWidth : 1;
              const options = { x: px, y: py, size: pdfSize, font: f, color, opacity, rotate: rot };
              if (stretch === 1) page.drawText(ln, options);
              else {
                const { pushGraphicsState, concatTransformationMatrix, popGraphicsState } = L();
                const [nextX] = toPdf(bx + 1, by);
                const sx = nextX !== px ? stretch : 1;
                const sy = nextX === px ? stretch : 1;
                page.pushOperators(pushGraphicsState(), concatTransformationMatrix(sx, 0, 0, sy, px * (1 - sx), py * (1 - sy)));
                try { page.drawText(ln, options); }
                finally { page.pushOperators(popGraphicsState()); }
              }
              const deco = [];
              const t = Math.max(0.5, size * 0.065);
              if (a.underline) deco.push(...lineShapes(bx, bx + lw, by + size * 0.13 + (a.ulStyle === 'double' ? t : 0), a.ulStyle || 'solid', t));
              if (a.strike) deco.push(...lineShapes(bx, bx + lw, by - size * 0.28, 'solid', t));
              for (const sh of deco)
                page.drawSvgPath(pathFromPoints(sh.pts, toPdf), { x: 0, y: 0, borderColor: color, borderWidth: sh.width, borderOpacity: opacity,
                  borderDashArray: sh.dash || undefined, borderLineCap: sh.round ? LineCapStyle.Round : LineCapStyle.Butt });
            });
          } catch {
            // Characters outside the standard PDF fonts (e.g. CJK, Sinhala) → embed as high-DPI image
            await drawAsPng();
          }
          break;
        }
        case 'image': {
          const img = await embedDataUrl(doc, a.src);
          const [px, py] = toPdf(a.x, a.y + a.h);
          page.drawImage(img, { x: px, y: py, width: a.w, height: a.h, rotate: rot, opacity });
          break;
        }
        case 'note': {
          const [x1, y1] = toPdf(a.x, a.y + 24), [x2, y2] = toPdf(a.x + 24, a.y);
          const c = hexToRgb(a.color);
          const annot = doc.context.obj({
            Type: 'Annot', Subtype: 'Text', Rect: [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)],
            Contents: PDFHexString.fromText(a.text || ''), T: PDFHexString.fromText(a.author || 'kodabra'),
            Name: 'Comment', C: [c.red, c.green, c.blue], F: 4, Open: false, M: PDFHexString.fromText(new Date().toISOString()),
          });
          page.node.addAnnot(doc.context.register(annot));
          break;
        }
      }
    } catch (e) { console.warn('annotation export failed', a, e); }
  }
}

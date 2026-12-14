const emptyBounds = () => [Infinity, Infinity, -Infinity, -Infinity];

function includePoint(bounds, [x, y]) {
  bounds[0] = Math.min(bounds[0], x);
  bounds[1] = Math.min(bounds[1], y);
  bounds[2] = Math.max(bounds[2], x);
  bounds[3] = Math.max(bounds[3], y);
}

function intersect(a, b) {
  return [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
}

class PagePath {
  path = new Path2D();
  bounds = emptyBounds();
  commands = [];

  move(point) {
    this.path.moveTo(...point);
    this.commands.push(['M', ...point]);
    includePoint(this.bounds, point);
    this.position = this.start = point;
  }

  line(point) {
    this.path.lineTo(...point);
    this.commands.push(['L', ...point]);
    includePoint(this.bounds, point);
    this.position = point;
  }

  close() {
    this.path.closePath();
    this.commands.push(['Z']);
    this.closed = true;
    this.position = this.start;
  }

  rect(matrix, x, y, w, h, util) {
    this.move(util.applyTransform([x, y], matrix));
    this.line(util.applyTransform([x + w, y], matrix));
    this.line(util.applyTransform([x + w, y + h], matrix));
    this.line(util.applyTransform([x, y + h], matrix));
    this.close();
  }

  append(ops, values, matrix, OPS, util) {
    let offset = 0;
    const point = () => util.applyTransform([values[offset++], values[offset++]], matrix);
    for (const op of ops) {
      switch (op) {
        case OPS.moveTo: this.move(point()); break;
        case OPS.lineTo: this.line(point()); break;
        case OPS.closePath: this.close(); break;
        case OPS.rectangle:
          this.rect(matrix, values[offset], values[offset + 1], values[offset + 2], values[offset + 3], util);
          offset += 4;
          break;
        case OPS.curveTo:
        case OPS.curveTo2:
        case OPS.curveTo3: {
          const first = op === OPS.curveTo2 ? this.position : point();
          const second = point();
          const end = op === OPS.curveTo3 ? second : point();
          if (first && this.position) {
            this.path.bezierCurveTo(...first, ...second, ...end);
            this.commands.push(['C', ...first, ...second, ...end]);
            util.bezierBoundingBox(...this.position, ...first, ...second, ...end, this.bounds);
            this.position = end;
          }
          break;
        }
      }
    }
  }
}

/** Collect only painted objects. Coordinates match the editor's scale-1 viewport. */
export function collectGraphics(list, viewport, { OPS, Util }, optionalContent) {
  const pageBounds = [0, 0, viewport.width, viewport.height];
  let state = { matrix: viewport.transform, bounds: pageBounds, clips: null, width: 1, fill: '#000000', stroke: '#000000', fillAlpha: 1, strokeAlpha: 1, cap: 0, join: 0, miter: 10, dash: [[], 0], mask: false };
  const stack = [];
  const contentVisibility = [];
  const graphics = [];
  let path = null;
  let pendingClip = null;
  let inText = false;
  let operator;
  let part;

  const setClip = (shape, rule) => {
    state = { ...state, bounds: intersect(state.bounds, shape.bounds), clips: { path: shape.path, commands: shape.commands, rule, previous: state.clips } };
  };
  const clipRect = (matrix, box) => {
    if (!box) return;
    const shape = new PagePath();
    shape.rect(matrix, box[0], box[1], box[2] - box[0], box[3] - box[1], Util);
    setClip(shape, 'nonzero');
  };
  const add = (shape, fields) => {
    const index = part++;
    if (state.mask || inText || contentVisibility.includes(false)) return;
    const extra = (fields.strokeWidth ?? 0) / 2;
    const b = shape.bounds;
    const [x, y, right, bottom] = intersect([b[0] - extra, b[1] - extra, b[2] + extra, b[3] + extra], state.bounds);
    if (!Number.isFinite(x + y + right + bottom) || right <= x || bottom <= y) return;
    graphics.push({ id: `${operator}:${index}`, operator, part: index, x, y, w: right - x, h: bottom - y, path: shape.path, commands: shape.commands, closed: shape.closed, clips: state.clips, ...fields });
  };
  const image = (raw, localMatrix = null, kind = 'image', crop = null) => {
    if (!state.fillAlpha) return;
    const shape = new PagePath();
    const matrix = localMatrix ? Util.transform(state.matrix, localMatrix) : state.matrix;
    shape.rect(matrix, 0, 0, 1, 1, Util);
    const imageMatrix = Util.transform(matrix, [1, 0, 0, -1, 0, 1]);
    add(shape, { kind, fillRule: 'nonzero', crop, imageMatrix, fillAlpha: state.fillAlpha,
      name: typeof raw === 'string' || typeof raw === 'number' ? raw : null,
      inline: raw && typeof raw === 'object' ? raw : null });
  };
  const paintedPaths = new Map([
    [OPS.stroke, { stroke: true }], [OPS.closeStroke, { stroke: true, close: true }],
    [OPS.fill, { fill: 'nonzero' }], [OPS.eoFill, { fill: 'evenodd' }],
    [OPS.fillStroke, { fill: 'nonzero', stroke: true }], [OPS.eoFillStroke, { fill: 'evenodd', stroke: true }],
    [OPS.closeFillStroke, { fill: 'nonzero', stroke: true, close: true }], [OPS.closeEOFillStroke, { fill: 'evenodd', stroke: true, close: true }],
  ]);
  for (let i = 0; i < list.fnArray.length; i++) {
    operator = i;
    part = 0;
    const op = list.fnArray[i];
    const args = list.argsArray[i] || [];
    const paint = paintedPaths.get(op);
    if (paint || op === OPS.endPath) {
      if (path && paint) {
        if (paint.close) path.close();
        const fillRule = state.fillAlpha && state.fill !== 'none' ? paint.fill : null;
        const m = state.matrix;
        const scale = Math.max(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3]));
        const strokeWidth = paint.stroke && state.strokeAlpha && state.stroke !== 'none' ? Math.max(0.25, state.width * scale) : 0;
        if (fillRule || strokeWidth) add(path, { kind: 'vector', fillRule, strokeWidth,
          fill: state.fill, stroke: state.stroke, fillAlpha: state.fillAlpha, strokeAlpha: state.strokeAlpha,
          cap: state.cap, join: state.join, miter: state.miter, dash: [state.dash[0].map(v => v * scale), state.dash[1] * scale] });
      }
      if (path && pendingClip) setClip(path, pendingClip);
      path = pendingClip = null;
      continue;
    }

    switch (op) {
      case OPS.save: stack.push(state); break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
      case OPS.endGroup:
        state = stack.pop() || state;
        pendingClip = null;
        break;
      case OPS.transform: state = { ...state, matrix: Util.transform(state.matrix, args) }; break;
      case OPS.paintFormXObjectBegin:
        stack.push(state);
        if (args[0]) state = { ...state, matrix: Util.transform(state.matrix, args[0]) };
        clipRect(state.matrix, args[1]);
        break;
      case OPS.beginGroup: {
        stack.push(state);
        const group = args[0];
        state = { ...state, mask: state.mask || !!group.smask, fillAlpha: 1, strokeAlpha: 1 };
        clipRect(group.matrix ? Util.transform(state.matrix, group.matrix) : state.matrix, group.bbox);
        break;
      }
      case OPS.beginText: inText = true; break;
      case OPS.endText: inText = false; break;
      case OPS.beginMarkedContent: contentVisibility.push(true); break;
      case OPS.beginMarkedContentProps:
        contentVisibility.push(args[0] !== 'OC' || !optionalContent || optionalContent.isVisible(args[1]));
        break;
      case OPS.endMarkedContent: contentVisibility.pop(); break;
      case OPS.setLineWidth: state = { ...state, width: args[0] }; break;
      case OPS.setLineCap: state = { ...state, cap: args[0] }; break;
      case OPS.setLineJoin: state = { ...state, join: args[0] }; break;
      case OPS.setMiterLimit: state = { ...state, miter: args[0] }; break;
      case OPS.setDash: state = { ...state, dash: args }; break;
      case OPS.setFillRGBColor: state = { ...state, fill: Util.makeHexColor(...args) }; break;
      case OPS.setStrokeRGBColor: state = { ...state, stroke: Util.makeHexColor(...args) }; break;
      case OPS.setFillColorN: state = { ...state, fill: null }; break;
      case OPS.setStrokeColorN: state = { ...state, stroke: null }; break;
      case OPS.setFillTransparent: state = { ...state, fill: 'none' }; break;
      case OPS.setStrokeTransparent: state = { ...state, stroke: 'none' }; break;
      case OPS.setGState: {
        const values = Object.fromEntries(args[0] || []);
        state = { ...state, width: values.LW ?? state.width, fillAlpha: values.ca ?? state.fillAlpha, strokeAlpha: values.CA ?? state.strokeAlpha,
          cap: values.LC ?? state.cap, join: values.LJ ?? state.join, miter: values.ML ?? state.miter, dash: values.D ?? state.dash };
        break;
      }
      case OPS.constructPath:
        path ??= new PagePath();
        path.append(args[0], args[1], state.matrix, OPS, Util);
        break;
      case OPS.closePath: path?.close(); break;
      case OPS.clip: pendingClip = 'nonzero'; break;
      case OPS.eoClip: pendingClip = 'evenodd'; break;
      case OPS.shadingFill: {
        if (!state.clips) break;
        const [x, y, r, b] = state.bounds;
        const shape = new PagePath();
        shape.rect([1, 0, 0, 1, 0, 0], x, y, r - x, b - y, Util);
        add(shape, { kind: 'shading', fillRule: 'nonzero' });
        break;
      }
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject: image(args[0]); break;
      case OPS.paintImageMaskXObject:
      case OPS.paintSolidColorImageMask: image(args[0], null, 'mask'); break;
      case OPS.paintInlineImageXObjectGroup:
        for (const { transform, x, y, w, h } of args[1]) image(args[0], transform, 'image', [x, y, w, h]);
        break;
      case OPS.paintImageMaskXObjectGroup:
        for (const mask of args[0]) image(mask, mask.transform, 'mask');
        break;
      case OPS.paintImageXObjectRepeat:
      case OPS.paintImageMaskXObjectRepeat: {
        const mask = op === OPS.paintImageMaskXObjectRepeat;
        const [raw, sx] = args;
        const [skewX, skewY, sy, positions] = mask ? args.slice(2) : [0, 0, args[2], args[3]];
        for (let p = 0; p < positions.length; p += 2) image(raw, [sx, skewX, skewY, sy, positions[p], positions[p + 1]], mask ? 'mask' : 'image');
        break;
      }
    }
  }
  return graphics;
}

/** Use the painted footprint, so the corners of a rotated image or hollow shape do not hit. */
export function graphicAt(graphics, [x, y], context, imagesOnly = false) {
  let smallestImage = null;
  let enclosure = null;
  for (let i = graphics.length - 1; i >= 0; i--) {
    const g = graphics[i];
    if (imagesOnly && g.kind !== 'image') continue;
    if (x < g.x - 2 || y < g.y - 2 || x > g.x + g.w + 2 || y > g.y + g.h + 2) continue;
    let clip = g.clips;
    while (clip && context.isPointInPath(clip.path, x, y, clip.rule)) clip = clip.previous;
    if (clip) continue;
    if (g.strokeWidth) {
      context.lineWidth = Math.max(4, g.strokeWidth);
      context.lineCap = ['butt', 'round', 'square'][g.cap] || 'butt';
      context.lineJoin = ['miter', 'round', 'bevel'][g.join] || 'miter';
    }
    if (!(g.fillRule && context.isPointInPath(g.path, x, y, g.fillRule)) && !(g.strokeWidth && context.isPointInStroke(g.path, x, y))) {
      if (!imagesOnly && g.closed && (!enclosure || g.w * g.h < enclosure.w * enclosure.h) && context.isPointInPath(g.path, x, y)) enclosure = g;
      continue;
    }
    if (!imagesOnly) return g;
    if (!smallestImage || g.w * g.h < smallestImage.w * smallestImage.h) smallestImage = g;
  }
  return smallestImage || enclosure;
}

export function graphicBounds(items) {
  const bounds = emptyBounds();
  for (const { x, y, w, h } of items) {
    includePoint(bounds, [x, y]);
    includePoint(bounds, [x + w, y + h]);
  }
  const [x, y, right, bottom] = bounds;
  return { x, y, w: right - x, h: bottom - y };
}

function isPageBackdrop(g, pageW, pageH) {
  return pageW > 0 && pageH > 0 && g.w >= pageW * 0.9 && g.h >= pageH * 0.9;
}

function isPageDividerRule(g, pageW) {
  return pageW > 0 && g.w >= pageW * 0.75 && g.h <= 3;
}

function boxContainsPoint(box, [px, py], pad = 0) {
  return px >= box.x - pad && px <= box.x + box.w + pad && py >= box.y - pad && py <= box.y + box.h + pad;
}

function boxesNear(a, b, gap = 0) {
  return a.x <= b.x + b.w + gap && a.x + a.w + gap >= b.x && a.y <= b.y + b.h + gap && a.y + a.h + gap >= b.y;
}

/** Hit-test whole tables (interior or border) and connected vector graphic clusters at a point. */
export function findGraphicClusterAt(vectors, tables, pt, pageSize = {}, opts = {}) {
  const pageW = pageSize?.width || 0;
  const pageH = pageSize?.height || 0;
  const pad = opts.pad ?? 4;
  const clusterGap = opts.clusterGap ?? 8;
  const hitTest = opts.hitTest ?? null;
  const onText = Boolean(opts.onText);

  // 1. Table hit first (interior OR border), preferring smallest enclosing table.
  let matchedTable = null;
  let matchedArea = Infinity;
  for (const t of tables || []) {
    if (!boxContainsPoint(t, pt, pad)) continue;
    const area = t.w * t.h;
    if (area < matchedArea) {
      matchedTable = t;
      matchedArea = area;
    }
  }
  if (matchedTable) {
    return {
      kind: 'table',
      table: matchedTable,
      items: [matchedTable],
      bounds: { x: matchedTable.x, y: matchedTable.y, w: matchedTable.w, h: matchedTable.h },
    };
  }

  // 2. Filter vector pool, removing table members and full-page backdrops.
  const tableMemberIds = new Set((tables || []).flatMap(t => (t.members || []).map(m => m.id)));
  const pool = (vectors || []).filter(g => !tableMemberIds.has(g.id) && !isPageBackdrop(g, pageW, pageH));
  if (!pool.length) return null;

  // 3. Find seed vector at pt.
  let seed = null;
  if (typeof hitTest === 'function') {
    const exact = hitTest(pool, pt);
    if (exact && pool.some(g => g.id === exact.id) && !(onText && isPageDividerRule(exact, pageW))) {
      seed = exact;
    }
  }
  if (!seed) {
    const seedPad = onText ? 1 : pad;
    let bestArea = Infinity;
    for (const g of pool) {
      if (onText && isPageDividerRule(g, pageW)) continue;
      if (!boxContainsPoint(g, pt, seedPad)) continue;
      const area = Math.max(0.01, g.w) * Math.max(0.01, g.h);
      if (area < bestArea) {
        bestArea = area;
        seed = g;
      }
    }
  }
  if (!seed) return null;

  // 4. Flood-fill (BFS) connected / nearby vectors into one whole graphic.
  const cluster = [seed];
  const visited = new Set([seed.id]);
  const queue = [seed];
  for (let q = 0; q < queue.length; q++) {
    const cur = queue[q];
    for (const cand of pool) {
      if (visited.has(cand.id) || isPageDividerRule(cand, pageW)) continue;
      if (boxesNear(cur, cand, clusterGap)) {
        visited.add(cand.id);
        cluster.push(cand);
        queue.push(cand);
      }
    }
  }

  let bounds = graphicBounds(cluster);
  let addedContained = false;
  for (const cand of pool) {
    if (visited.has(cand.id) || isPageDividerRule(cand, pageW)) continue;
    if (cand.x >= bounds.x - 1 && cand.y >= bounds.y - 1 &&
        cand.x + cand.w <= bounds.x + bounds.w + 1 && cand.y + cand.h <= bounds.y + bounds.h + 1) {
      visited.add(cand.id);
      cluster.push(cand);
      addedContained = true;
    }
  }
  if (addedContained) bounds = graphicBounds(cluster);

  // Guard against hijacking regular prose underlined by a single thin horizontal stroke.
  if (onText && cluster.length === 1 && bounds.h <= 3) return null;

  cluster.sort((a, b) => (a.operator ?? Infinity) - (b.operator ?? Infinity) || (a.part ?? 0) - (b.part ?? 0));
  return { kind: 'vector', seed, items: cluster, bounds };
}

export function graphicAsset({ kind, x, y, w, h, commands, clips, fillRule, fill, stroke, strokeWidth, fillAlpha, strokeAlpha, cap, join, miter, dash }) {
  const clipPaths = [];
  for (let c = clips; c; c = c.previous) clipPaths.push({ commands: c.commands, rule: c.rule });
  return { kind, x, y, w, h, commands, clipPaths, fillRule, fill, stroke, strokeWidth, fillAlpha, strokeAlpha, cap, join, miter, dash };
}

const SVG_NS = 'http://www.w3.org/2000/svg';
function node(tag, attrs) {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) if (value != null) element.setAttribute(key, value);
  return element;
}
const pathData = commands => commands.map(([op, ...args]) => `${op}${args.map(n => +n.toFixed(4)).join(' ')}`).join(' ');

/** Produce real SVG paths and text, with embedded bitmap data for raster content. */
export function graphicsSvg(...args) {
  return new XMLSerializer().serializeToString(graphicsSvgElement(...args));
}

export function graphicsSvgElement(items, labels = [], rotation = 0, bounds) {
  const { x, y, w, h } = bounds || graphicBounds([...items, ...labels]);
  const swapped = rotation % 180 !== 0;
  const width = swapped ? h : w, height = swapped ? w : h;
  const svg = node('svg', { width, height, viewBox: `0 0 ${width} ${height}` });
  const defs = node('defs', {});
  const layer = node('g', { transform: `${rotation ? `translate(${rotation === 270 ? 0 : width} ${rotation === 90 ? 0 : height}) rotate(${rotation}) ` : ''}translate(${-x} ${-y})` });
  svg.append(defs, layer);
  for (const [i, item] of items.entries()) {
    const a = item.asset;
    const group = node('g', { transform: `translate(${item.x} ${item.y}) scale(${item.w / a.w} ${item.h / a.h}) translate(${-a.x} ${-a.y})` });
    layer.append(group);
    let parent = group;
    for (const [j, clip] of (a.clipPaths || []).entries()) {
      const id = `clip-${i}-${j}`;
      const def = node('clipPath', { id });
      def.append(node('path', { d: pathData(clip.commands), 'clip-rule': clip.rule }));
      defs.append(def);
      const clipped = node('g', { 'clip-path': `url(#${id})` });
      parent.append(clipped);
      parent = clipped;
    }
    if (a.src) {
      parent.append(node('image', a.imageMatrix ? { href: a.src, width: 1, height: 1, preserveAspectRatio: 'none',
        transform: `matrix(${a.imageMatrix.join(' ')})`, opacity: a.fillAlpha } :
        { href: a.src, x: a.x, y: a.y, width: a.w, height: a.h, preserveAspectRatio: 'none' }));
    } else parent.append(node('path', { d: pathData(a.commands), fill: a.fillRule ? a.fill : 'none', 'fill-rule': a.fillRule,
      'fill-opacity': a.fillAlpha, stroke: a.strokeWidth ? a.stroke : 'none', 'stroke-width': a.strokeWidth,
      'stroke-opacity': a.strokeAlpha, 'stroke-linecap': ['butt', 'round', 'square'][a.cap], 'stroke-linejoin': ['miter', 'round', 'bevel'][a.join],
      'stroke-miterlimit': a.miter, 'stroke-dasharray': a.dash?.[0].length ? a.dash[0].join(' ') : null, 'stroke-dashoffset': a.dash?.[1] ? -a.dash[1] : null }));
  }
  for (const label of labels) {
    if (label.coverPoints) layer.append(node('polygon', { points: label.coverPoints.map(p => p.join(',')).join(' '), fill: label.coverColor }));
    else if (label.cover) {
      const [x, y, width, height] = label.cover;
      layer.append(node('rect', { x, y, width, height, fill: label.coverColor }));
    }
    const text = node('text', { x: label.anchorX, y: label.baseline, fill: label.color, 'font-family': label.font, 'font-size': label.size,
      'font-weight': label.bold ? 'bold' : null, 'font-style': label.italic ? 'italic' : null,
      direction: label.direction === 'rtl' ? 'rtl' : null, 'text-anchor': label.direction === 'rtl' ? 'end' : null,
      transform: label.rotation ? `rotate(${label.rotation} ${label.anchorX} ${label.baseline})` : null,
      'xml:space': 'preserve', textLength: label.advance, lengthAdjust: 'spacingAndGlyphs' });
    // Some PDF fonts map invisible glyphs to control codes forbidden in SVG XML.
    text.textContent = String(label.text ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '');
    layer.append(text);
  }
  if (!defs.childNodes.length) defs.remove();
  return svg;
}

const pathPaintOps = OPS => new Set([OPS.stroke, OPS.closeStroke, OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);

// Reuse the pinned PDF.js renderer with a complete, independent operator list. Keep
// its render state off the worker's cache key once the render task has captured it.
export function renderGraphicRegion(page, list, box, { OPS, AnnotationMode }, ids, mode = 'background') {
  const annotationMode = AnnotationMode.DISABLE;
  const states = page._intentStates;
  const key = page._transport?.getRenderingIntent('display', annotationMode).cacheKey;
  if (!(states instanceof Map) || !key || !list.lastChunk) throw new Error('PDF operator renderer unavailable');
  const paint = pathPaintOps(OPS);
  const images = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintSolidColorImageMask, OPS.shadingFill]);
  const groups = new Set([OPS.paintInlineImageXObjectGroup, OPS.paintImageMaskXObjectGroup, OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectRepeat]);
  const text = new Set([OPS.showText, OPS.showSpacedText, OPS.nextLineShowText, OPS.nextLineSetSpacingShowText]);
  const fnArray = [], argsArray = [];
  const keep = (i, part = 0) => mode !== 'text' && ids.has(`${i}:${part}`) === (mode === 'isolated');
  for (let i = 0; i < list.fnArray.length; i++) {
    let op = list.fnArray[i], args = list.argsArray[i];
    if (paint.has(op) && !keep(i)) {
      if (op === OPS.closeStroke || op === OPS.closeFillStroke || op === OPS.closeEOFillStroke) {
        fnArray.push(OPS.closePath); argsArray.push([]);
      }
      op = OPS.endPath;
      args = [];
    } else if ((images.has(op) && !keep(i)) || (mode === 'isolated' && text.has(op))) continue;
    else if (groups.has(op)) {
      if (op === OPS.paintInlineImageXObjectGroup) args = [args[0], args[1].filter((_, j) => keep(i, j))];
      else if (op === OPS.paintImageMaskXObjectGroup) args = [args[0].filter((_, j) => keep(i, j))];
      else {
        const positions = args.at(-1);
        args = [...args.slice(0, -1), positions.filter((_, offset) => keep(i, offset >> 1))];
      }
      if (!args.at(-1).length) continue;
    }
    fnArray.push(op); argsArray.push(args);
  }
  const scale = Math.min(3, 4096 / Math.max(box.w, box.h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(box.w * scale);
  canvas.height = Math.ceil(box.h * scale);
  const sx = canvas.width / box.w, sy = canvas.height / box.h;
  const state = { operatorList: { ...list, fnArray, argsArray }, displayReadyCapability: { promise: Promise.resolve(true) }, renderTasks: new Set() };
  const previous = states.get(key);
  const renderKey = Symbol('graphic render');
  states.set(key, state);
  let task;
  try {
    task = page.render({ canvasContext: canvas.getContext('2d'), viewport: page.getViewport({ scale: 1 }), annotationMode,
      transform: [sx, 0, 0, sy, -box.x * sx, -box.y * sy], background: mode === 'background' ? '#ffffff' : 'rgba(0,0,0,0)' });
    states.set(renderKey, state);
  } finally {
    if (previous) states.set(key, previous);
    else states.delete(key);
  }
  return task.promise.then(() => canvas.toDataURL('image/png')).finally(() => states.delete(renderKey));
}

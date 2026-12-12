/* Windows Enhanced Metafile. Coordinates are tenths of a CSS pixel. */
export function wordDrawing(svg) {
  const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
  const width = Math.round(root.width.baseVal.value * 10);
  const height = Math.round(root.height.baseVal.value * 10);
  const bounds = [0, 0, width, height];
  const records = [];
  let length = 0;
  function record(type, fields, size = 8 + fields.length * 4) {
    const bytes = new Uint8Array(size);
    new Int32Array(bytes.buffer).set([type, size, ...fields]);
    records.push(bytes);
    length += size;
    return bytes;
  }
  const header = record(1, [...bounds, 0, 0, Math.round(width * 254 / 96), Math.round(height * 254 / 96),
    0x464d4520, 0x10000, 0, 0, 4, 0, 0, 0, 9600, 9600, 254, 254]);
  record(18, [1]); // Transparent text background
  record(22, [24]); // Baseline alignment
  record(30, bounds);
  const context = document.createElement('canvas').getContext('2d');
  function color(css) {
    context.fillStyle = '#000';
    context.fillStyle = css;
    const hex = context.fillStyle;
    if (hex.startsWith('#')) return parseInt(hex.slice(5,7) + hex.slice(3,5) + hex.slice(1,3), 16);
    const [r,g,b] = hex.match(/\d+/g).map(Number);
    return r | g << 8 | b << 16;
  }
  function release(id, stock) {
    record(37, [0x80000000 | stock]);
    record(40, [id]);
  }
  function writeString(bytes, offset, value) {
    const chars = new Uint16Array(bytes.buffer, offset);
    for (let i = 0; i < value.length; i++) chars[i] = value.charCodeAt(i);
  }
  // Measure in an isolated SVG viewport so nested page transforms are applied.
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none';
  const shadow = host.attachShadow({mode:'closed'});
  shadow.append(root);
  document.body.append(host);
  try {
    for (const item of root.querySelectorAll('path,rect,ellipse,circle,line,polygon,polyline,text')) {
      if (item.closest('defs,clipPath,mask,symbol')) continue;
      const m = item.getScreenCTM();
      if (!m) continue;
      const point = (x,y) => [Math.round(10*(m.a*x+m.c*y+m.e)), Math.round(10*(m.b*x+m.d*y+m.f))];
      const style = getComputedStyle(item);
      if (style.display === 'none' || style.opacity === '0') continue;
      if (item.localName === 'text') {
        const text = item.textContent;
        if (!text) continue;
        const fontHeight = Math.round(parseFloat(style.fontSize) * Math.hypot(m.c,m.d) * 10);
        const angle = Math.round(-Math.atan2(m.b,m.a)*1800/Math.PI);
        const font = record(82, [3, -fontHeight, 0, angle, angle, parseInt(style.fontWeight), style.fontStyle === 'italic' ? 1 : 0], 332);
        writeString(font, 40, style.fontFamily.split(',')[0].replace(/["']/g,'').slice(0,31));
        record(37,[3]);
        record(24,[color(style.fill)]);
        const origin = point(parseFloat(item.getAttribute('x')) || 0, parseFloat(item.getAttribute('y')) || 0);
        const run = record(84,[...bounds,1,0x3f800000,0x3f800000,...origin,text.length,76,0,...bounds,0],76 + 4*Math.ceil(text.length/2));
        writeString(run,76,text);
        release(3,13);
        continue;
      }
      const fill = style.fill !== 'none' && style.fillOpacity !== '0';
      const stroke = style.stroke !== 'none' && parseFloat(style.strokeWidth) > 0;
      if (!fill && !stroke) continue;
      record(38,[1,stroke ? 0 : 5,Math.max(1,Math.round(parseFloat(style.strokeWidth)*Math.hypot(m.a,m.b)*10)),0,color(style.stroke)]);
      record(39,[2,fill ? 0 : 1,color(style.fill),0]);
      record(37,[1]);
      record(37,[2]);
      record(19,[style.fillRule === 'evenodd' ? 1 : 2]);
      record(59,[]);
      const path = item.getAttribute('d');
      if (path && !/[^MLCZ0-9.,\s+\-e]/.test(path)) {
        for (const [,op,args] of path.matchAll(/([MLCZ])([^MLCZ]*)/g)) {
          const n = args.trim().split(/[\s,]+/).map(Number);
          if (op === 'Z') record(61,[]);
          else if (op === 'C') record(5,[...bounds,3,...point(n[0],n[1]),...point(n[2],n[3]),...point(n[4],n[5])]);
          else record(op === 'M' ? 27 : 54, point(n[0],n[1]));
        }
      } else {
        const total = item.getTotalLength();
        const steps = Math.max(1,Math.min(512,Math.ceil(total/2)));
        for (let i = 0; i <= steps; i++) {
          const p = item.getPointAtLength(total*i/steps);
          record(i ? 54 : 27, point(p.x,p.y));
        }
      }
      record(60,[]);
      record(fill ? (stroke ? 63 : 62) : 64,bounds);
      release(1,7);
      release(2,0);
    }
  } finally { host.remove(); }
  record(14,[0,0,20]);
  new Uint32Array(header.buffer,48,2).set([length, records.length]);
  return new Blob(records,{type:'image/emf'});
}

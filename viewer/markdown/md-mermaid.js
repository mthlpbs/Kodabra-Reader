// Offline Mermaid diagram -> clean themed SVG renderer (flowchart/graph, sequence, state, pie).

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const PIE_PALETTE = ['#007aff', '#34c759', '#ff9500', '#af52de', '#ff3b30', '#5ac8fa', '#ffcc00', '#ff2d55'];

function measureLabel(text, pad = 28, minW = 84) {
  const lines = String(text || '').split(/\\n|\n|<br\s*\/?>/i);
  const maxLen = Math.max(1, ...lines.map((l) => l.length));
  return {
    lines,
    w: Math.max(minW, Math.min(240, maxLen * 7.6 + pad)),
    h: Math.max(40, lines.length * 18 + 20),
  };
}

function parseNodeToken(raw) {
  const s = raw.trim();
  if (s === '[*]') return { id: '__state_bound__', label: '', shape: 'dot' };
  const patterns = [
    [/^([A-Za-z0-9_.-]+)\(\((.+?)\)\)$/, 'circle'],
    [/^([A-Za-z0-9_.-]+)\(\[(.+?)\]\)$/, 'stadium'],
    [/^([A-Za-z0-9_.-]+)\[\[(.+?)\]\]$/, 'subroutine'],
    [/^([A-Za-z0-9_.-]+)\[\((.+?)\)\]$/, 'cylinder'],
    [/^([A-Za-z0-9_.-]+)\{(.+?)\}$/, 'diamond'],
    [/^([A-Za-z0-9_.-]+)\((.+?)\)$/, 'round'],
    [/^([A-Za-z0-9_.-]+)\[(.+?)\]$/, 'rect'],
  ];
  for (const [re, shape] of patterns) {
    const m = re.exec(s);
    if (m) {
      const label = m[2].replace(/^["']|["']$/g, '').trim();
      return { id: m[1], label, shape };
    }
  }
  const idMatch = /^[A-Za-z0-9_.-]+$/.exec(s);
  if (idMatch) return { id: s, label: s, shape: 'rect' };
  return null;
}

function splitEdgeLine(line) {
  // Match forms: A -->|label| B, A -- label --> B, A --> B, A -.-> B, A ==> B, A --- B
  const re = /^(.+?)\s+(?:(--|==|-\.)\s*([^->=\n]+?)\s*(-->|==>|-\.->|---)|(-->|-\.->|==>|---)(?:\|([^|]+)\|)?)\s+(.+?)$/;
  const m = re.exec(line.trim());
  if (!m) return null;
  const fromRaw = m[1].trim();
  const toRaw = m[7].trim();
  const op = m[4] || m[5];
  const label = (m[3] || m[6] || '').trim().replace(/^["']|["']$/g, '');
  const style = op.includes('-.') ? 'dashed' : op.includes('==') ? 'thick' : op === '---' ? 'plain' : 'solid';
  return { fromRaw, toRaw, label, style };
}

function renderFlowOrState(lines, isState = false) {
  let dir = 'TD';
  const head = lines[0].trim();
  const dirM = /\b(TD|TB|LR|RL|BT)\b/i.exec(head);
  if (dirM) dir = dirM[1].toUpperCase();
  if (dir === 'TB') dir = 'TD';

  const nodes = new Map();
  const edges = [];
  let startCount = 0;

  const ensureNode = (spec) => {
    if (!spec) return null;
    if (isState && spec.id === '__state_bound__') {
      const sid = `__bound_${++startCount}`;
      nodes.set(sid, { id: sid, label: '', shape: 'dot' });
      return nodes.get(sid);
    }
    const existing = nodes.get(spec.id);
    if (!existing) nodes.set(spec.id, { ...spec });
    else if (spec.label && spec.label !== spec.id) {
      existing.label = spec.label;
      existing.shape = spec.shape;
    }
    return nodes.get(spec.id);
  };

  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('%%') || /^(?:subgraph|end|direction|style|classDef|class|linkStyle)\b/i.test(raw)) continue;

    if (isState) {
      const colonM = /^([A-Za-z0-9_.*[\]-]+)\s*-->\s*([A-Za-z0-9_.*[\]-]+)(?:\s*:\s*(.+))?$/.exec(raw);
      if (colonM) {
        const a = ensureNode(parseNodeToken(colonM[1]) || { id: colonM[1], label: colonM[1], shape: 'round' });
        const b = ensureNode(parseNodeToken(colonM[2]) || { id: colonM[2], label: colonM[2], shape: 'round' });
        if (a && b) edges.push({ from: a.id, to: b.id, label: (colonM[3] || '').trim(), style: 'solid' });
        continue;
      }
      const descM = /^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)$/.exec(raw);
      if (descM) {
        ensureNode({ id: descM[2], label: descM[1], shape: 'round' });
        continue;
      }
    }

    const edge = splitEdgeLine(raw);
    if (edge) {
      const a = ensureNode(parseNodeToken(edge.fromRaw));
      const b = ensureNode(parseNodeToken(edge.toRaw));
      if (a && b) edges.push({ from: a.id, to: b.id, label: edge.label, style: edge.style });
      continue;
    }
    const single = parseNodeToken(raw);
    if (single) ensureNode(single);
  }

  if (!nodes.size) return { ok: false, kind: isState ? 'state' : 'flowchart', error: 'No nodes found' };

  // Assign dimensions
  for (const node of nodes.values()) {
    if (node.shape === 'dot') { node.w = 22; node.h = 22; node.lines = []; }
    else {
      const m = measureLabel(node.label);
      node.w = node.shape === 'diamond' ? Math.max(m.w + 26, 96) : m.w;
      node.h = node.shape === 'diamond' ? Math.max(m.h + 24, 64) : m.h;
      node.lines = m.lines;
    }
  }

  // Layer assignment via Kahn / relaxation with cycle break
  const inDeg = new Map([...nodes.keys()].map((id) => [id, 0]));
  const adj = new Map([...nodes.keys()].map((id) => [id, []]));
  for (const e of edges) {
    if (e.from === e.to) continue;
    adj.get(e.from)?.push(e.to);
    inDeg.set(e.to, (inDeg.get(e.to) || 0) + 1);
  }
  const layer = new Map([...nodes.keys()].map((id) => [id, 0]));
  const queue = [...inDeg.entries()].filter(([, d]) => d === 0).map(([id]) => id);
  const visited = new Set(queue);
  for (let qi = 0; qi < queue.length; qi++) {
    const u = queue[qi];
    for (const v of adj.get(u) || []) {
      layer.set(v, Math.max(layer.get(v) || 0, (layer.get(u) || 0) + 1));
      const nextDeg = (inDeg.get(v) || 1) - 1;
      inDeg.set(v, nextDeg);
      if (nextDeg <= 0 && !visited.has(v)) {
        visited.add(v);
        queue.push(v);
      }
    }
  }
  // Handle any nodes left in cycles
  for (const id of nodes.keys()) {
    if (!visited.has(id)) layer.set(id, Math.max(0, ...layer.values()));
  }

  const groups = new Map();
  for (const node of nodes.values()) {
    const l = layer.get(node.id) || 0;
    if (!groups.has(l)) groups.set(l, []);
    groups.get(l).push(node);
  }
  const maxLayer = Math.max(0, ...groups.keys());
  const horiz = dir === 'LR' || dir === 'RL';
  const reversed = dir === 'RL' || dir === 'BT';
  const gapMain = 64, gapCross = 32, pad = 28;

  const layerOffsets = [];
  let cursor = pad;
  for (let lIdx = 0; lIdx <= maxLayer; lIdx++) {
    const l = reversed ? (maxLayer - lIdx) : lIdx;
    const grp = groups.get(l) || [];
    const thickness = Math.max(40, ...grp.map((n) => (horiz ? n.w : n.h)));
    layerOffsets[l] = { start: cursor, thickness, grp };
    cursor += thickness + gapMain;
  }

  const maxCrossSpan = Math.max(120, ...[...groups.values()].map((grp) =>
    grp.reduce((s, n) => s + (horiz ? n.h : n.w), 0) + Math.max(0, grp.length - 1) * gapCross));

  for (const [l, info] of layerOffsets.entries()) {
    if (!info) continue;
    const grp = info.grp;
    const span = grp.reduce((s, n) => s + (horiz ? n.h : n.w), 0) + Math.max(0, grp.length - 1) * gapCross;
    let c = pad + (maxCrossSpan - span) / 2;
    for (const n of grp) {
      if (horiz) {
        n.x = info.start + (info.thickness - n.w) / 2;
        n.y = c;
        c += n.h + gapCross;
      } else {
        n.x = c;
        n.y = info.start + (info.thickness - n.h) / 2;
        c += n.w + gapCross;
      }
      n.cx = n.x + n.w / 2;
      n.cy = n.y + n.h / 2;
    }
  }

  const totalMain = Math.max(200, cursor - gapMain + pad);
  const totalCross = maxCrossSpan + pad * 2;
  const W = horiz ? totalMain : totalCross;
  const H = horiz ? totalCross : totalMain;

  const edgeSvg = edges.map((e) => {
    const a = nodes.get(e.from), b = nodes.get(e.to);
    if (!a || !b) return '';
    let x1 = a.cx, y1 = a.cy, x2 = b.cx, y2 = b.cy;
    if (horiz) {
      const fwd = a.cx <= b.cx;
      x1 = fwd ? a.x + a.w : a.x;
      x2 = fwd ? b.x : b.x + b.w;
    } else {
      const fwd = a.cy <= b.cy;
      y1 = fwd ? a.y + a.h : a.y;
      y2 = fwd ? b.y : b.y + b.h;
    }
    const dx = x2 - x1, dy = y2 - y1;
    const d = horiz
      ? `M${x1.toFixed(1)} ${y1.toFixed(1)} C${(x1 + dx * 0.5).toFixed(1)} ${y1.toFixed(1)}, ${(x2 - dx * 0.5).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`
      : `M${x1.toFixed(1)} ${y1.toFixed(1)} C${x1.toFixed(1)} ${(y1 + dy * 0.5).toFixed(1)}, ${x2.toFixed(1)} ${(y2 - dy * 0.5).toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;
    const dash = e.style === 'dashed' ? ' stroke-dasharray="5 4"' : '';
    const sw = e.style === 'thick' ? '2.6' : '1.6';
    const marker = e.style === 'plain' ? '' : ' marker-end="url(#md-m-arrow)"';
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    const lbl = e.label ? `<g transform="translate(${mx.toFixed(1)} ${my.toFixed(1)})"><rect x="${-(e.label.length * 3.8 + 8)}" y="-11" width="${e.label.length * 7.6 + 16}" height="22" rx="6" fill="var(--reader-bg, #fff)" stroke="var(--line, rgba(0,0,0,.15))" stroke-width="1"/><text y="4" text-anchor="middle" font-size="11.5" fill="var(--mut, #666)">${esc(e.label)}</text></g>` : '';
    return `<path d="${d}" fill="none" stroke="var(--acc, #007aff)" stroke-opacity=".75" stroke-width="${sw}"${dash}${marker}/>${lbl}`;
  }).join('');

  const nodeSvg = [...nodes.values()].map((n) => {
    let shapeEl;
    if (n.shape === 'dot') {
      shapeEl = `<circle cx="${n.cx}" cy="${n.cy}" r="10" fill="var(--acc, #007aff)"/>`;
    } else if (n.shape === 'diamond') {
      const pts = `${n.cx},${n.y} ${n.x + n.w},${n.cy} ${n.cx},${n.y + n.h} ${n.x},${n.cy}`;
      shapeEl = `<polygon points="${pts}" fill="var(--panel, #fff)" stroke="var(--acc, #007aff)" stroke-width="1.6"/>`;
    } else if (n.shape === 'circle') {
      const r = Math.max(n.w, n.h) / 2;
      shapeEl = `<circle cx="${n.cx}" cy="${n.cy}" r="${r.toFixed(1)}" fill="var(--panel, #fff)" stroke="var(--acc, #007aff)" stroke-width="1.6"/>`;
    } else {
      const rx = n.shape === 'stadium' ? n.h / 2 : n.shape === 'round' ? 10 : 6;
      shapeEl = `<rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="${rx}" fill="var(--panel, #fff)" stroke="var(--acc, #007aff)" stroke-width="1.6"/>`;
    }
    const textEls = n.lines.map((line, idx) => {
      const dy = (idx - (n.lines.length - 1) / 2) * 17 + 4.5;
      return `<text x="${n.cx}" y="${(n.cy + dy).toFixed(1)}" text-anchor="middle" font-size="13" font-weight="550" fill="var(--fg, #1d1d1f)">${esc(line)}</text>`;
    }).join('');
    return `<g>${shapeEl}${textEls}</g>`;
  }).join('');

  const svg = `<svg class="md-mermaid-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Math.ceil(W)} ${Math.ceil(H)}" width="${Math.ceil(W)}" height="${Math.ceil(H)}" role="img" aria-label="Mermaid ${isState ? 'state' : 'flowchart'} diagram">` +
    `<defs><marker id="md-m-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="var(--acc, #007aff)"/></marker></defs>` +
    `${edgeSvg}${nodeSvg}</svg>`;
  return { ok: true, kind: isState ? 'state' : 'flowchart', svg };
}

function renderSequence(lines) {
  const parts = [];
  const partMap = new Map();
  const msgs = [];
  const addPart = (id, label = id) => {
    if (!partMap.has(id)) {
      const p = { id, label: label.replace(/^["']|["']$/g, '') };
      partMap.set(id, p);
      parts.push(p);
    }
  };

  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('%%')) continue;
    const pm = /^(?:participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/i.exec(raw);
    if (pm) { addPart(pm[1], pm[2] || pm[1]); continue; }
    const nm = /^Note\s+(?:left of|right of|over)\s+([A-Za-z0-9_., -]+?)\s*:\s*(.+)$/i.exec(raw);
    if (nm) {
      const who = nm[1].split(',')[0].trim();
      addPart(who);
      msgs.push({ note: true, from: who, text: nm[2].trim() });
      continue;
    }
    const mm = /^([A-Za-z0-9_.-]+)\s*(-->>|->>|-->|->|-x|--x)\s*([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(raw);
    if (mm) {
      addPart(mm[1]); addPart(mm[3]);
      msgs.push({ from: mm[1], op: mm[2], to: mm[3], text: mm[4].trim() });
    }
  }
  if (!parts.length) return { ok: false, kind: 'sequence', error: 'No participants found' };

  const colW = 165, boxW = 120, boxH = 36, padX = 28, padY = 24, stepY = 48;
  parts.forEach((p, idx) => { p.cx = padX + boxW / 2 + idx * colW; });
  const W = padX * 2 + Math.max(0, parts.length - 1) * colW + boxW;
  const topY = padY;
  const startY = topY + boxH + 26;
  const botY = startY + msgs.length * stepY + 12;
  const H = botY + boxH + padY;

  const boxes = parts.map((p) => {
    const drawBox = (y) => `<rect x="${p.cx - boxW / 2}" y="${y}" width="${boxW}" height="${boxH}" rx="8" fill="var(--panel, #fff)" stroke="var(--acc, #007aff)" stroke-width="1.5"/>` +
      `<text x="${p.cx}" y="${y + 22}" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--fg, #1d1d1f)">${esc(p.label)}</text>`;
    const line = `<line x1="${p.cx}" y1="${topY + boxH}" x2="${p.cx}" y2="${botY}" stroke="var(--line, rgba(0,0,0,.22))" stroke-dasharray="4 4" stroke-width="1.3"/>`;
    return `${line}${drawBox(topY)}${drawBox(botY)}`;
  }).join('');

  const rows = msgs.map((m, idx) => {
    const y = startY + idx * stepY;
    const a = partMap.get(m.from);
    if (m.note) {
      const nw = Math.min(200, Math.max(96, m.text.length * 7.2 + 20));
      return `<rect x="${a.cx - nw / 2}" y="${y - 14}" width="${nw}" height="28" rx="6" fill="var(--acc-soft, rgba(0,122,255,.12))" stroke="var(--acc, #007aff)" stroke-opacity=".5"/>` +
        `<text x="${a.cx}" y="${y + 4}" text-anchor="middle" font-size="11.5" fill="var(--fg, #1d1d1f)">${esc(m.text)}</text>`;
    }
    const b = partMap.get(m.to);
    const dashed = m.op.startsWith('--') ? ' stroke-dasharray="5 4"' : '';
    const mid = (a.cx + b.cx) / 2;
    const arrow = a.id === b.id
      ? `<path d="M${a.cx} ${y - 6} h34 v18 h-34" fill="none" stroke="var(--acc, #007aff)" stroke-width="1.6"${dashed} marker-end="url(#md-s-arrow)"/>` +
        `<text x="${a.cx + 38}" y="${y + 7}" font-size="11.5" fill="var(--fg, #1d1d1f)">${esc(m.text)}</text>`
      : `<line x1="${a.cx}" y1="${y}" x2="${b.cx}" y2="${y}" stroke="var(--acc, #007aff)" stroke-width="1.6"${dashed} marker-end="url(#md-s-arrow)"/>` +
        `<text x="${mid}" y="${y - 7}" text-anchor="middle" font-size="11.5" fill="var(--fg, #1d1d1f)">${esc(m.text)}</text>`;
    return arrow;
  }).join('');

  const svg = `<svg class="md-mermaid-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Mermaid sequence diagram">` +
    `<defs><marker id="md-s-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="var(--acc, #007aff)"/></marker></defs>` +
    `${boxes}${rows}</svg>`;
  return { ok: true, kind: 'sequence', svg };
}

function renderPie(lines) {
  let title = '';
  const slices = [];
  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('%%')) continue;
    const tm = /^title\s+(.+)$/i.exec(raw);
    if (tm) { title = tm[1].trim(); continue; }
    const sm = /^"([^"]+)"\s*:\s*([0-9]+(?:\.[0-9]+)?)$/.exec(raw);
    if (sm) slices.push({ label: sm[1], value: parseFloat(sm[2]) });
  }
  const total = slices.reduce((s, x) => s + x.value, 0);
  if (!slices.length || total <= 0) return { ok: false, kind: 'pie', error: 'No data slices' };

  const cx = 130, cy = title ? 150 : 128, r = 92;
  const W = 440, H = cy + r + 32;
  let angle = -Math.PI / 2;
  const paths = [];
  const legend = [];

  slices.forEach((sl, idx) => {
    const frac = sl.value / total;
    const sweep = frac * Math.PI * 2;
    const color = PIE_PALETTE[idx % PIE_PALETTE.length];
    if (frac >= 0.999) {
      paths.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}"/>`);
    } else {
      const x1 = cx + r * Math.cos(angle), y1 = cy + r * Math.sin(angle);
      const x2 = cx + r * Math.cos(angle + sweep), y2 = cy + r * Math.sin(angle + sweep);
      const large = sweep > Math.PI ? 1 : 0;
      paths.push(`<path d="M${cx} ${cy} L${x1.toFixed(2)} ${y1.toFixed(2)} A${r} ${r} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z" fill="${color}" stroke="var(--reader-bg, #fff)" stroke-width="1.5"/>`);
    }
    angle += sweep;
    const ly = (title ? 72 : 52) + idx * 24;
    legend.push(`<rect x="256" y="${ly - 10}" width="12" height="12" rx="3" fill="${color}"/><text x="276" y="${ly}" font-size="12" fill="var(--fg, #1d1d1f)">${esc(sl.label)} (${Math.round(frac * 100)}%)</text>`);
  });

  const titleEl = title ? `<text x="${W / 2}" y="28" text-anchor="middle" font-size="14" font-weight="650" fill="var(--fg, #1d1d1f)">${esc(title)}</text>` : '';
  const svg = `<svg class="md-mermaid-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${Math.max(H, (slices.length * 24) + 96)}" width="${W}" height="${Math.max(H, (slices.length * 24) + 96)}" role="img" aria-label="Mermaid pie chart">${titleEl}${paths.join('')}${legend.join('')}</svg>`;
  return { ok: true, kind: 'pie', svg };
}

export function renderMermaidSvg(source) {
  const lines = String(source || '').replace(/\r\n?/g, '\n').split('\n');
  const first = lines.find((l) => l.trim() && !l.trim().startsWith('%%'))?.trim() || '';
  if (/^(?:flowchart|graph)\b/i.test(first)) return renderFlowOrState(lines, false);
  if (/^stateDiagram(?:-v2)?\b/i.test(first)) return renderFlowOrState(lines, true);
  if (/^sequenceDiagram\b/i.test(first)) return renderSequence(lines);
  if (/^pie\b/i.test(first)) return renderPie(lines);
  return { ok: false, kind: 'unknown', error: 'Diagram type rendered as source code' };
}

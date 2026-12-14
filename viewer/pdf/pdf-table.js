const tolerance = 0.9;

function borderLines(graphic) {
  const a = graphic.asset || graphic;
  const lines = [];
  const add = ([x, y], [u, v]) => {
    if (Math.abs(y - v) <= tolerance && Math.abs(x - u) >= 3) lines.push({ axis: 'h', at: (y + v) / 2, from: Math.min(x, u), to: Math.max(x, u), graphics: [graphic] });
    else if (Math.abs(x - u) <= tolerance && Math.abs(y - v) >= 3) lines.push({ axis: 'v', at: (x + u) / 2, from: Math.min(y, v), to: Math.max(y, v), graphics: [graphic] });
  };
  const position = (x, y) => a === graphic ? [x, y] : [graphic.x + (x - a.x) * graphic.w / a.w, graphic.y + (y - a.y) * graphic.h / a.h];
  if (!a.strokeWidth) {
    if (!a.fillRule) return lines;
    let points = [];
    const thin = () => {
      if (points.length < 4 || points.length > 5) return;
      const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
      const x1 = Math.min(...xs), x2 = Math.max(...xs), y1 = Math.min(...ys), y2 = Math.max(...ys);
      if (!points.every(([x, y]) => (x === x1 || x === x2) && (y === y1 || y === y2))) return;
      if (y2 - y1 <= 2.5) add([x1, (y1 + y2) / 2], [x2, (y1 + y2) / 2]);
      else if (x2 - x1 <= 2.5) add([(x1 + x2) / 2, y1], [(x1 + x2) / 2, y2]);
    };
    for (const [op, ...args] of a.commands) {
      if (op === 'M') { thin(); points = [position(...args)]; }
      else if (op === 'L' && points.length) points.push(position(...args));
      else if (op !== 'Z') points = [];
    }
    thin();
    return lines;
  }
  let previous, start;
  for (const [op, ...points] of a.commands) {
    if (op === 'Z') {
      if (previous && start) add(previous, start);
      previous = start;
      continue;
    }
    const end = position(...points.slice(-2));
    if (op === 'M') start = end;
    if (op === 'L' && previous) add(previous, end);
    previous = end;
  }
  return lines;
}

function joinLines(lines) {
  const groups = [];
  for (const line of lines.sort((a, b) => a.at - b.at)) {
    const group = groups.at(-1);
    if (group && Math.abs(line.at - group.at) <= tolerance) group.lines.push(line);
    else groups.push({ at: line.at, lines: [line] });
  }
  return groups.flatMap(({ at, lines }) => {
    const spans = [];
    for (const line of lines.sort((a, b) => a.from - b.from)) {
      const last = spans.at(-1);
      if (last && line.from <= last.to + tolerance) {
        last.to = Math.max(last.to, line.to);
        last.graphics.push(...line.graphics);
      } else spans.push({ ...line, at, graphics: [...line.graphics] });
    }
    return spans;
  });
}

export function findTables(graphics) {
  const all = graphics.flatMap(borderLines);
  const horizontal = joinLines(all.filter(l => l.axis === 'h'));
  const vertical = joinLines(all.filter(l => l.axis === 'v'));
  const coordinateRange = (line, p) => p >= line.from - tolerance && p <= line.to + tolerance;
  const components = [...horizontal, ...vertical].map((_, i) => i);
  const root = (i) => {
    while (components[i] !== i) { components[i] = components[components[i]]; i = components[i]; }
    return i;
  };
  for (const [i, h] of horizontal.entries()) {
    let from = 0, to = vertical.length;
    while (from < to) {
      const mid = (from + to) >> 1;
      if (vertical[mid].at < h.from - tolerance) from = mid + 1;
      else to = mid;
    }
    for (let j = from; j < vertical.length && vertical[j].at <= h.to + tolerance; j++) {
      if (coordinateRange(vertical[j], h.at)) components[root(i)] = root(horizontal.length + j);
    }
  }
  const groups = new Map();
  [...horizontal, ...vertical].forEach((line, i) => {
    const key = root(i);
    if (!groups.has(key)) groups.set(key, { h: [], v: [] });
    groups.get(key)[line.axis].push(line);
  });
  const tables = [];
  for (const { h, v } of groups.values()) {
    const rows = [...new Set(h.map(l => l.at))].sort((a, b) => a - b);
    const columns = [...new Set(v.map(l => l.at))].sort((a, b) => a - b);
    if (rows.length < 2 || columns.length < 2 || rows.length + columns.length < 5) continue;
    const y = rows[0], bottom = rows.at(-1), x = columns[0], right = columns.at(-1);
    const edge = (lines, at, first, last) => lines.some(l => l.at === at && coordinateRange(l, first) && coordinateRange(l, last));
    if (!edge(h, y, x, right) || !edge(h, bottom, x, right) || !edge(v, x, y, bottom) || !edge(v, right, y, bottom)) continue;
    if (rows.some((r, i) => i && r - rows[i - 1] < 3) || columns.some((c, i) => i && c - columns[i - 1] < 3)) continue;
    const borders = [...new Set([...h, ...v].flatMap(line => line.graphics))];
    const inside = graphics.filter(g => g.x >= x - tolerance && g.y >= y - tolerance && g.x + g.w <= right + tolerance && g.y + g.h <= bottom + tolerance);
    const members = [...new Set([...borders, ...inside])];
    tables.push({ kind: 'table', id: `table:${borders.map(g => g.id).sort().join(',')}`, x, y, w: right - x, h: bottom - y,
      rows, columns, lines: [...h, ...v], members, tableId: borders.find(g => g.tableId)?.tableId });
  }
  return tables;
}

export function tableBorderAt(tables, [x, y], pad) {
  return tables.filter(t => t.lines.some(l => {
    const [across, along] = l.axis === 'h' ? [y, x] : [x, y];
    return Math.abs(across - l.at) <= pad && along >= l.from - pad && along <= l.to + pad;
  })).sort((a, b) => a.w * a.h - b.w * b.h)[0];
}

export function tableRows(table, labels) {
  const cells = table.rows.slice(1).map(() => table.columns.slice(1).map(() => []));
  for (const label of labels) {
    const x = label.x + Math.min(2, label.w / 2), y = label.y + label.h / 2;
    const row = table.rows.findIndex(value => value > y) - 1;
    const col = table.columns.findIndex(value => value > x) - 1;
    if (cells[row]?.[col]) cells[row][col].push(label);
  }
  const lines = cells.map(row => row.map(cell => {
    let text = '', previous;
    for (const label of cell.sort((a, b) => Math.abs(a.y - b.y) < Math.min(a.h, b.h) / 2 ? a.x - b.x : a.y - b.y)) {
      if (previous) text += Math.abs(previous.y - label.y) >= Math.min(previous.h, label.h) / 2 ? '\n' : ' ';
      text += String(label.text).trim();
      previous = label;
    }
    return text;
  }));
  return lines;
}

export function markdownRows(rows) {
  const count = Math.max(...rows.map(row => row.length));
  const lines = rows.map(row => Array.from({ length: count }, (_, i) =>
    (row[i] || '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')));
  lines.splice(1, 0, Array(count).fill('---'));
  return lines.map(row => `| ${row.join(' | ')} |`).join('\n');
}

export function tableMarkdown(table, labels) {
  return markdownRows(tableRows(table, labels));
}

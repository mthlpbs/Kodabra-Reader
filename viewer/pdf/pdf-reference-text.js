const YEAR = '(?:17|18|19|20)\\d{2}[a-z]?';
const NAME = "[\\p{Lu}][\\p{L}\\p{M}’'\\-]+";
const AUTHORS = `${NAME}(?:\\s+et\\s+al\\.?|(?:\\s*(?:,\\s*(?:and\\s+|&\\s*)?|\\s+(?:and|&)\\s*)${NAME}){0,3})`;
const LABEL = 'figures?|figs?\\.?|charts?|schemes?|plates?|equations?|eqs?\\.?|sections?|secs?\\.?|appendix|appendices|footnotes?|endnotes?|captions?';
const NUMBER = '\\d+(?:[.\\-]\\d+)*[a-z]?';
const TABLE_SPACE = '[\\s\\u200b\\u2060\\u00ad]';
const TABLE_LABEL = `t${TABLE_SPACE}?a${TABLE_SPACE}?b${TABLE_SPACE}?l${TABLE_SPACE}?es?|tabs?\\.`;
const TABLE_ID = '(?:(?:[a-z][.\\-‐‑−]?)?\\d+(?:[.\\-‐‑−]\\d+)*[a-z]?|[IVXLCDMⅠ-Ⅿ]{1,8}|[A-Z])';
const TABLE_START = `\\b(${TABLE_LABEL})${TABLE_SPACE}*(?:\\(${TABLE_SPACE}*(${TABLE_ID})${TABLE_SPACE}*\\)|(${TABLE_ID}))(?=$|[^\\p{L}\\p{N}])`;
const REF_HEADING = /^(?:\d+(?:\.\d+)*[.)]?\s+)?(?:references|bibliography|works cited|literature cited|references and notes)\s*$/i;
const NOTE_HEADING = /^(?:endnotes|footnotes|notes)\s*$/i;
const SUPER = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const decodeSuper = text => [...text].map(c => SUPER.includes(c) ? SUPER.indexOf(c) : c).join('');
const normal = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const tableText = text => text.replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
const tableNumber = value => value?.normalize('NFKC').replace(/[‐‑−]/g, '-').toLowerCase();
const isTableNumber = value => /\d/.test(value) || value === value.toUpperCase();

function kindOf(label) {
  if (/^fig/i.test(label)) return 'figure';
  if (/^eq/i.test(label)) return 'equation';
  if (/^(?:foot|end)note/i.test(label)) return 'footnote';
  if (/^sec/i.test(label)) return 'section';
  if (/^append/i.test(label)) return 'appendix';
  return label.toLowerCase().replace(/s$/, '');
}

function people(value) {
  return [...value.matchAll(new RegExp(NAME, 'gu'))].map(m => normal(m[0]));
}

function linesFor(items, viewport) {
  const lines = [];
  for (const [index, item] of items.entries()) {
    if (!item || !item.str && !item.hasEOL) continue;
    const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
    const size = Math.hypot(item.transform[2], item.transform[3]) * viewport.userUnit || item.height || 10;
    const width = item.width * viewport.userUnit;
    let line = lines.at(-1);
    const raised = line && size < line.size * 0.85 && y >= line.y - line.size * 0.7 && y < line.y - line.size * 0.17;
    if (!line || line.eol || (!raised && Math.abs(y - line.y) > Math.max(1.5, size * 0.28)) ||
        x < line.endX - size || x - line.endX > Math.max(42, size * 5)) {
      if (!item.str.trim()) continue;
      lines.push(line = { text: '', parts: [], x, y, size, endX: x });
    }
    if (line.text && item.str && !/\s$/.test(line.text) && !/^\s/.test(item.str) && x > line.endX + size * 0.13 && !raised) line.text += ' ';
    if (item.str) line.parts.push({ index, start: line.text.length, end: line.text.length + item.str.length, raised });
    line.text += item.str;
    line.endX = Math.max(line.endX, x + width);
    line.eol = item.hasEOL;
  }
  return lines;
}

function addReference(result, parts, start, end, reference) {
  const selected = parts.filter(p => p.start < end && p.end > start).map(p => ({
    index: p.index, from: Math.max(start, p.start) - p.start, to: Math.min(end, p.end) - p.start,
  }));
  if (selected.length && !result.some(r => r.parts.some(p => selected.some(s => p.index === s.index && p.from < s.to && p.to > s.from)))) {
    result.push({ ...reference, parts: selected });
  }
}

function numericCitations(value) {
  const result = new Set();
  for (const number of value.split(/[,;]\s*/)) {
    const [start, end] = number.split(/[–—-]/).map(Number);
    result.add(start);
    if (end > start && end <= start + 10) for (let i = start + 1; i <= end; i++) result.add(i);
  }
  return [...result].filter(n => Number.isInteger(n) && n > 0);
}

function addTableLinks(matches, text, parts) {
  const tokens = tableText(text);
  for (const m of tokens.matchAll(new RegExp(TABLE_START, 'giu'))) {
    const number = m[2] || m[3];
    if (!isTableNumber(number)) continue;
    const end = m.index + m[0].length;
    const label = text.slice(m.index, end).replace(/[\u200b\u2060\u00ad]/g, '').trim();
    addReference(matches, parts, m.index, end, { kind: 'table', label, number: tableNumber(number) });
    if (!/s\.?$/i.test(m[1])) continue;
    const next = new RegExp(`(?:,${TABLE_SPACE}*(?:and${TABLE_SPACE}+)?|${TABLE_SPACE}+(?:and|&)${TABLE_SPACE}+)(${TABLE_ID})(?=$|[^\\p{L}\\p{N}])`, 'iyu');
    next.lastIndex = end;
    for (let n; (n = next.exec(tokens));) {
      const id = n[1];
      if (!isTableNumber(id)) break;
      addReference(matches, parts, next.lastIndex - id.length, next.lastIndex, { kind: 'table', label: `Table ${id}`, number: tableNumber(id) });
    }
  }
}

function readInline(lines, tablesOnly = false) {
  const matches = [];
  let block = { text: '', parts: [] };
  let bibliography = false;
  const parse = () => {
    const { text, parts } = block;
    addTableLinks(matches, text, parts);
    if (tablesOnly || bibliography) return;
    for (const p of parts) {
      const value = text.slice(p.start, p.end).trim();
      if (p.raised && /^(?:\d{1,3}|[*†‡§])$/.test(value)) addReference(matches, parts, p.start, p.end, { kind: 'footnote', label: `Footnote ${value}`, number: value });
    }
    for (const m of text.matchAll(new RegExp(`[${SUPER}]{1,3}`, 'g'))) {
      if (/(?:^|\s)(?:[a-z]|\d+|[a-z]\d)$/i.test(text.slice(0, m.index))) continue;
      const number = decodeSuper(m[0]);
      addReference(matches, parts, m.index, m.index + m[0].length, { kind: 'footnote', label: `Footnote ${number}`, number });
    }
    for (const m of text.matchAll(new RegExp(`\\b(${LABEL})\\s*\\(?(${NUMBER}|[A-Z])\\)?(?=$|[\\s,.;:–—()\\]\\-])`, 'gi'))) {
      const kind = kindOf(m[1]);
      if (/^[a-z]$/i.test(m[2]) && !['appendix', 'section'].includes(kind)) continue;
      const label = m[0].trim();
      addReference(matches, parts, m.index, m.index + label.length, { kind, label, number: normal(m[2]) });
    }
    for (const m of text.matchAll(/\[(\d{1,4}(?:\s*[,;–—-]\s*\d{1,4})*)\]/g)) {
      addReference(matches, parts, m.index, m.index + m[0].length, { kind: 'citation', label: m[0], numbers: numericCitations(m[1]) });
    }
    for (const m of text.matchAll(new RegExp(`(^|[^\\p{L}])(${AUTHORS})\\s+\\((${YEAR})\\)`, 'gu'))) {
      const start = m.index + m[1].length, label = m[0].slice(m[1].length);
      addReference(matches, parts, start, start + label.length, { kind: 'citation', label, authors: people(m[2]), year: m[3] });
    }
    for (const m of text.matchAll(new RegExp(`(?:[;(\\[]\\s*)(${AUTHORS})[,]?\\s+(${YEAR})(?=[;,\\])])`, 'gu'))) {
      const label = `${m[1]}${m[0].slice(m[0].indexOf(m[1]) + m[1].length)}`;
      const start = m.index + m[0].length - label.length;
      addReference(matches, parts, start, start + label.length, { kind: 'citation', label, authors: people(m[1]), year: m[2] });
    }
  };
  let previous;
  for (const line of lines) {
    if (REF_HEADING.test(line.text.trim())) {
      parse();
      block = { text: '', parts: [] };
      previous = null;
      bibliography = true;
      continue;
    }
    const wrappedTable = previous && new RegExp(`\\b(?:${TABLE_LABEL})${TABLE_SPACE}*$`, 'iu').test(tableText(previous.text)) &&
      new RegExp(`^${TABLE_SPACE}*\\(?${TABLE_SPACE}*${TABLE_ID}(?=$|[^\\p{L}\\p{N}])`, 'iu').test(tableText(line.text));
    if (previous && (line.y <= previous.y || line.y - previous.y > Math.max(line.size, previous.size) * 1.9 ||
        (!wrappedTable && (line.x >= previous.endX || previous.x >= line.endX)))) {
      parse();
      block = { text: '', parts: [] };
    }
    if (block.text) block.text += ' ';
    const offset = block.text.length;
    block.parts.push(...line.parts.map(p => ({ ...p, start: p.start + offset, end: p.end + offset })));
    block.text += line.text;
    previous = line;
  }
  parse();
  return matches.sort((a, b) => a.parts[0].index - b.parts[0].index || a.parts[0].from - b.parts[0].from);
}

function readTargets(lines, viewport) {
  const targets = [], citations = [];
  const fontSizes = lines.filter(l => l.text.length > 25).map(l => l.size).sort((a, b) => a - b);
  const body = fontSizes[Math.floor(fontSizes.length * 0.67)] || 10;
  const caption = new RegExp(`^(${LABEL})\\s*\\(?(${NUMBER}|[A-Z])\\)?(?=$|[\\s:.;–—−])([\\s\\S]*)`, 'i');
  const tableCaption = new RegExp(`^${TABLE_START}`, 'iu');
  const numbered = /^\s*(?:\[(\d{1,4})\]|(\d{1,4})[.)])\s*/;
  const authorStart = new RegExp(`^(?:${NAME}\\s*(?:,\\s*[\\p{Lu}]\\w*|\\s+[\\p{Lu}]\\.)|(?:${NAME}|[\\p{Lu}]\\.)\\s+${NAME}[,.])`, 'u');
  let bibliography = false, notes = false, entry;
  for (const [i, line] of lines.entries()) {
    const text = line.text.trim();
    if (!text) continue;
    if (REF_HEADING.test(text)) { bibliography = true; notes = false; entry = null; continue; }
    if (NOTE_HEADING.test(text)) { notes = true; bibliography = false; entry = null; continue; }
    const mark = text.match(numbered);
    const rest = text.slice(mark?.[0].length || 0);
    const year = new RegExp(`\\b${YEAR}\\b`, 'i').exec(rest)?.[0];
    const isAuthor = authorStart.test(rest) || bibliography && new RegExp(`^${AUTHORS}\\s*\\(${YEAR}\\)`, 'u').test(rest);
    const pos = { x: line.x, y: line.y - line.size, bottom: line.y + line.size * 0.25 };
    const table = tableCaption.exec(tableText(text));
    const tableId = table?.[2] || table?.[3];
    if (tableId && isTableNumber(tableId)) {
      const details = text.slice(table[0].length).trim();
      if (!details || /^[.:–—-]/.test(details) || !/^(?:shows?|presents?|reports?|summari[sz]es?|illustrates?|contains?|compares?|provides?|lists?|gives?|describes?|includes?|is|are|has|was|will|can|above|below|for|and|of)\b/i.test(details)) {
        const next = lines[i + 1];
        const title = !details && next && Math.abs(next.x - line.x) < line.size && next.y > line.y && next.y - line.y < line.size * 1.8
          && !tableCaption.test(tableText(next.text.trim())) ? `${text} ${next.text.trim()}` : text;
        targets.push({ ...pos, kind: 'table', number: tableNumber(tableId), text: title });
        entry = null;
        continue;
      }
    }
    if ((mark && (bibliography || isAuthor && year) || isAuthor && year && (bibliography || /\b[A-Z]\.\s/.test(rest)))) {
      entry = { ...pos, kind: 'citation', text, number: Number(mark?.[1] ?? mark?.[2]), column: line.x, lastY: line.y };
      citations.push(entry);
      continue;
    }
    if (entry && !mark && !isAuthor && line.y > entry.lastY && line.y - entry.lastY < line.size * 2.1 && line.x >= entry.column - 5 && line.x < entry.column + 65) {
      entry.text += ` ${text}`;
      entry.lastY = line.y;
      continue;
    }
    entry = null;
    const m = caption.exec(text);
    if (m && (!/^[a-z]$/i.test(m[2]) || ['section', 'appendix'].includes(kindOf(m[1])))) {
      const details = m[3].trim();
      if (!details || /^[.:–—-]/.test(details) || !/^(?:shows?|presents?|reports?|summari[sz]es?|illustrates?|contains?|compares?|provides?|lists?|is|are|has|was|will|above|below|for|and|of)\b/i.test(details)) {
        targets.push({ ...pos, kind: kindOf(m[1]), number: normal(m[2]), text });
      }
    }
    const section = /^(\d+\.\d+(?:\.\d+)*)(?:\.?\s+)([\p{Lu}].{2,100})$/u.exec(text);
    if (section && !bibliography) targets.push({ ...pos, kind: 'section', number: section[1], text });
    if (bibliography || m || section) continue;
    const note = new RegExp(`^([${SUPER}]+|[*†‡§]|\\d{1,3}[.)]?)\\s*(?=\\p{L})`, 'u').exec(text);
    if (note && (notes || line.y > viewport.height * 0.65 && (line.size < body * 0.92 || SUPER.includes(note[1][0])))) {
      const following = lines[i + 1];
      const content = following && following.size < body * 0.92 && following.y > line.y && following.y - line.y < line.size * 1.6 && !/^\d/.test(following.text.trim()) ? `${text} ${following.text.trim()}` : text;
      targets.push({ ...pos, kind: 'footnote', number: decodeSuper(note[1]).replace(/[.)]/g, ''), text: content });
    }
  }
  for (const citation of citations) {
    const text = citation.text.replace(numbered, '');
    const year = new RegExp(`\\b${YEAR}\\b`, 'i').exec(text);
    citation.year = year?.[0];
    citation.authors = people(year ? text.slice(0, year.index) : text.split(/\.\s/)[0]);
    const title = year && text.slice(year.index + year[0].length).replace(/^[).,;:\s]+/, '').split(/\.\s+(?=\p{Lu})/u)[0];
    citation.query = title && title.length >= 12 ? title : text.slice(0, 280);
  }
  return { targets, citations };
}

export function readReferencePage(items, viewport) {
  const lines = linesFor(items, viewport);
  return { ...readTargets(lines, viewport), links: readInline(lines), runs: items.map(item => item.str) };
}

export function readTableLinks(items, viewport) {
  return readInline(linesFor(items, viewport), true);
}

export function matchesCitation(candidate, reference) {
  if (reference.numbers?.length) return reference.numbers.includes(candidate.number);
  if (!reference.year || candidate.year !== reference.year || !reference.authors?.length) return false;
  return candidate.authors.slice(0, 2).includes(reference.authors[0]) && reference.authors.every(name => candidate.authors.includes(name));
}

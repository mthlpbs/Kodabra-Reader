export function slugifyHeading(text, seenMap = null) {
  const clean = String(text || '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s+/g, '-') || 'section';
  if (!seenMap) return clean;
  const count = seenMap.get(clean) || 0;
  seenMap.set(clean, count + 1);
  return count === 0 ? clean : `${clean}-${count}`;
}

export function parseFrontmatter(src) {
  const norm = String(src ?? '').replace(/\r\n?/g, '\n');
  const m = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(norm);
  if (!m) return { meta: [], body: norm, lineOffset: 0 };
  const meta = [];
  for (const line of m[1].split('\n')) {
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
    if (kv) meta.push([kv[1], kv[2].replace(/^["']|["']$/g, '').trim()]);
  }
  if (!meta.length) return { meta: [], body: norm, lineOffset: 0 };
  const lineOffset = m[0].split('\n').length - 1;
  return { meta, body: norm.slice(m[0].length), lineOffset };
}

export function computeMarkdownStats(src) {
  const { body } = parseFrontmatter(src);
  const lines = body ? body.split('\n') : [];
  let fence = null;
  let headings = 0, codeBlocks = 0, tables = 0, mathBlocks = 0, mermaidBlocks = 0, tasksTotal = 0, tasksDone = 0;
  const prose = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const fenceM = /^(```+|~~~+)\s*([A-Za-z0-9_-]*)/.exec(trimmed);
    if (fenceM) {
      if (!fence) {
        fence = fenceM[1][0];
        const lang = (fenceM[2] || '').toLowerCase();
        if (lang === 'mermaid') mermaidBlocks++;
        else if (lang === 'math' || lang === 'latex' || lang === 'tex') mathBlocks++;
        else codeBlocks++;
      } else if (trimmed.startsWith(fence.repeat(3))) {
        fence = null;
      }
      continue;
    }
    if (fence) continue;
    if (trimmed === '$$') { mathBlocks++; continue; }
    if (/^\$\$.+\$\$$/.test(trimmed)) { mathBlocks++; continue; }
    if (/^#{1,6}\s+/.test(trimmed)) headings++;
    if (/^\|?.+\|.+\n\|?\s*:?-{2,}:?/.test(line + '\n' + (lines[i + 1] || ''))) tables++;
    const tm = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+/.exec(line);
    if (tm) {
      tasksTotal++;
      if (tm[1] !== ' ') tasksDone++;
    }
    prose.push(line.replace(/[`*_#>\[\]()~|$]/g, ' '));
  }

  const text = prose.join(' ').trim();
  const words = text ? text.split(/\s+/).filter(Boolean).length : 0;
  const chars = String(src ?? '').length;
  return {
    words,
    chars,
    lines: String(src ?? '').replace(/\r\n?/g, '\n').split('\n').length,
    readingMinutes: Math.max(1, Math.round(words / 220)),
    headings,
    codeBlocks,
    tables,
    mathBlocks,
    mermaidBlocks,
    tasksTotal,
    tasksDone,
  };
}

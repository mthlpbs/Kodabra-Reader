// Full offline GFM + LaTeX math + Mermaid + Frontmatter Markdown parser & syntax highlighter.

import { renderMathHtml } from './md-math.js';
import { renderMermaidSvg } from './md-mermaid.js';

export const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

function decodeBasicEntities(s) {
  return String(s ?? '').replace(/&(amp|quot|#39|apos|lt|gt);/gi, (m, k) => ({
    amp: '&',
    quot: '"',
    '#39': "'",
    apos: "'",
    lt: '<',
    gt: '>',
  }[k.toLowerCase()] || m));
}

function safeUrl(url) {
  const s = String(url ?? '').trim();
  if (!s) return '#';
  if (/^\s*(?:javascript|vbscript|data:(?!image\/(?:png|jpeg|jpg|gif|webp|avif|bmp|x-icon|svg\+xml)(?:;base64|;charset=[^;,]+)?,))/i.test(s)) return '#';
  return s;
}

function resolveUrl(url, baseUrl = '') {
  const s = safeUrl(url);
  if (s === '#' || s.startsWith('#')) return s;
  const winM = /^([A-Za-z]):[\\/](.*)$/.exec(s);
  if (winM) return encodeURI(`file:///${winM[1].toUpperCase()}:/${winM[2].replace(/\\/g, '/')}`);
  if (s.startsWith('\\\\')) return encodeURI('file:' + s.replace(/\\/g, '/'));
  if (!baseUrl || /^(?:data:|blob:|mailto:|tel:|[a-z][a-z0-9+.-]*:)/i.test(s)) {
    return s;
  }
  try {
    return new URL(s, baseUrl).href;
  } catch {
    return s;
  }
}

const SAFE_HTML_TAGS = new Set([
  'div', 'span', 'p', 'br', 'hr', 'img', 'picture', 'source', 'a',
  'b', 'strong', 'i', 'em', 'u', 's', 'del', 'ins', 'sub', 'sup', 'small', 'mark', 'kbd',
  'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'dl', 'dt', 'dd',
  'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'details', 'summary', 'figure', 'figcaption',
  'center', 'abbr', 'q', 'cite', 'var', 'samp', 'time', 'wbr', 'ruby', 'rt', 'rp',
]);
const VOID_HTML_TAGS = new Set(['br', 'hr', 'img', 'source', 'col', 'wbr']);
const DANGEROUS_HTML_TAGS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button',
  'textarea', 'select', 'meta', 'link', 'base',
]);
const PAIRED_BLOCK_HTML_TAGS = new Set([
  'div', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre',
  'details', 'summary', 'figure', 'figcaption', 'center', 'li', 'dt', 'dd',
  'th', 'td', 'caption',
]);
const SAFE_ATTRS = new Set([
  'align', 'alt', 'title', 'src', 'srcset', 'media', 'href', 'width', 'height',
  'colspan', 'rowspan', 'open', 'start', 'reversed', 'type', 'id', 'name',
  'dir', 'lang', 'loading', 'decoding', 'cite', 'datetime', 'target', 'rel',
  'valign', 'border', 'cellpadding', 'cellspacing',
]);
const HTML_TAG_RE = /<\/?[A-Za-z][A-Za-z0-9]*(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\s*\/?>/g;

function sanitizeHtmlTag(rawTag, baseUrl = '') {
  const m = /^<(\/?)([A-Za-z][A-Za-z0-9]*)([\s\S]*?)(\/?)>$/.exec(rawTag);
  if (!m) return null;
  const isClose = m[1] === '/';
  const tagName = m[2].toLowerCase();
  if (!SAFE_HTML_TAGS.has(tagName)) return null;
  if (isClose) return VOID_HTML_TAGS.has(tagName) ? '' : `</${tagName}>`;

  const attrText = m[3] || '';
  const attrs = [];
  let hasLoading = false;
  let hasTarget = false;
  let hasRel = false;
  let isExternalHref = false;
  const attrRe = /([A-Za-z_:][A-Za-z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let am;
  while ((am = attrRe.exec(attrText))) {
    const attrName = am[1].toLowerCase();
    if (attrName.startsWith('on') || !SAFE_ATTRS.has(attrName)) continue;
    const hasVal = am[2] !== undefined || am[3] !== undefined || am[4] !== undefined;
    const rawVal = decodeBasicEntities(am[2] ?? am[3] ?? am[4] ?? '');

    if (attrName === 'open' || attrName === 'reversed') {
      attrs.push(` ${attrName}`);
      continue;
    }
    if (!hasVal) continue;

    if (attrName === 'src' || attrName === 'href') {
      const resolved = resolveUrl(rawVal, baseUrl);
      if (attrName === 'href' && /^https?:\/\//i.test(resolved)) isExternalHref = true;
      attrs.push(` ${attrName}="${escHtml(resolved)}"`);
    } else if (attrName === 'srcset') {
      const parts = rawVal.split(',').map((part) => {
        const trimmed = part.trim();
        if (!trimmed) return '';
        const ws = /\s+/.exec(trimmed);
        if (!ws) return resolveUrl(trimmed, baseUrl);
        const u = trimmed.slice(0, ws.index);
        const desc = trimmed.slice(ws.index);
        return resolveUrl(u, baseUrl) + desc;
      }).filter(Boolean);
      if (parts.length) attrs.push(` srcset="${escHtml(parts.join(', '))}"`);
    } else if (attrName === 'align') {
      const v = rawVal.trim().toLowerCase();
      if (/^(?:left|center|right|justify)$/.test(v)) attrs.push(` align="${v}"`);
    } else if (attrName === 'valign') {
      const v = rawVal.trim().toLowerCase();
      if (/^(?:top|middle|bottom|baseline)$/.test(v)) attrs.push(` valign="${v}"`);
    } else if (attrName === 'width' || attrName === 'height') {
      const v = rawVal.trim();
      if (/^\d+(?:%|px)?$/i.test(v)) attrs.push(` ${attrName}="${escHtml(v)}"`);
    } else if (attrName === 'colspan' || attrName === 'rowspan' || attrName === 'start' || attrName === 'border' || attrName === 'cellpadding' || attrName === 'cellspacing') {
      const v = rawVal.trim();
      if (/^\d+$/.test(v)) attrs.push(` ${attrName}="${v}"`);
    } else if (attrName === 'dir') {
      const v = rawVal.trim().toLowerCase();
      if (/^(?:ltr|rtl|auto)$/.test(v)) attrs.push(` dir="${v}"`);
    } else if (attrName === 'loading') {
      const v = rawVal.trim().toLowerCase();
      if (v === 'lazy' || v === 'eager') { hasLoading = true; attrs.push(` loading="${v}"`); }
    } else if (attrName === 'decoding') {
      const v = rawVal.trim().toLowerCase();
      if (/^(?:sync|async|auto)$/.test(v)) attrs.push(` decoding="${v}"`);
    } else if (attrName === 'target') {
      const v = rawVal.trim().toLowerCase();
      if (/^_(?:blank|self|parent|top)$/.test(v)) { hasTarget = true; attrs.push(` target="${v}"`); }
    } else if (attrName === 'rel') {
      hasRel = true;
      attrs.push(` rel="${escHtml(rawVal.trim())}"`);
    } else {
      attrs.push(` ${attrName}="${escHtml(rawVal)}"`);
    }
  }

  if (tagName === 'img' && !hasLoading) attrs.push(' loading="lazy"');
  if (tagName === 'a' && isExternalHref) {
    if (!hasTarget) attrs.push(' target="_blank"');
    if (!hasRel) attrs.push(' rel="noopener"');
  }
  return `<${tagName}${attrs.join('')}>`;
}

function trySanitizeStandaloneHtmlLine(line, baseUrl = '') {
  const withoutComments = String(line ?? '').replace(/<!--[\s\S]*?-->/g, '');
  if (!withoutComments.trim()) return null;
  let hasSafeTag = false;
  let allTagsRecognized = true;
  const parts = [];
  let last = 0;
  HTML_TAG_RE.lastIndex = 0;
  let m;
  while ((m = HTML_TAG_RE.exec(withoutComments))) {
    if (withoutComments.slice(last, m.index).trim()) return null;
    const rawTag = m[0];
    const nameM = /^<\/?([A-Za-z][A-Za-z0-9]*)/.exec(rawTag);
    const tagName = nameM ? nameM[1].toLowerCase() : '';
    const clean = sanitizeHtmlTag(rawTag, baseUrl);
    if (clean !== null) {
      hasSafeTag = true;
      parts.push(clean);
    } else if (DANGEROUS_HTML_TAGS.has(tagName)) {
      // strip dangerous tag
    } else {
      allTagsRecognized = false;
      break;
    }
    last = HTML_TAG_RE.lastIndex;
  }
  if (!hasSafeTag || !allTagsRecognized) return null;
  if (withoutComments.slice(last).trim()) return null;
  return parts.join('');
}

function matchSingleLinePairedBlockHtml(line) {
  const trimmed = String(line ?? '').trim();
  const m = /^(<([A-Za-z][A-Za-z0-9]*)(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?>)([\s\S]*?)(<\/\2\s*>)$/.exec(trimmed);
  if (!m) return null;
  const tagName = m[2].toLowerCase();
  if (!PAIRED_BLOCK_HTML_TAGS.has(tagName)) return null;
  // Reject cases like `<div>a</div><div>b</div>` matched across two siblings of the same tag
  const openTokenRe = new RegExp(`<${tagName}(?:\\s+(?:[^>"']|"[^"]*"|'[^']*')*)?>`, 'i');
  const closeTokenRe = new RegExp(`</${tagName}\\s*>`, 'i');
  if (closeTokenRe.test(m[3]) && openTokenRe.test(m[3]) === false) return null;
  return { openTag: m[1], tagName, inner: m[3], closeTag: m[4] };
}

const KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete',
  'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'from', 'function', 'if', 'import',
  'in', 'instanceof', 'interface', 'let', 'new', 'null', 'of', 'return', 'static', 'super', 'switch', 'this',
  'throw', 'true', 'try', 'typeof', 'undefined', 'var', 'void', 'while', 'with', 'yield',
  'def', 'elif', 'except', 'lambda', 'None', 'True', 'False', 'pass', 'raise', 'as', 'assert', 'global', 'nonlocal',
  'fn', 'impl', 'match', 'mut', 'pub', 'struct', 'trait', 'type', 'use', 'where', 'func', 'package', 'defer', 'go',
  'SELECT', 'FROM', 'WHERE', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'ON', 'GROUP', 'BY', 'ORDER', 'LIMIT', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE', 'TABLE',
]);

export function highlightCode(code, lang = '') {
  const raw = String(code ?? '');
  const l = String(lang || '').toLowerCase();
  if (l === 'json') {
    return raw.replace(/("(?:\\.|[^"\\])*")\s*:|("(?:\\.|[^"\\])*")|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g, (m, key, str, kw, num) => {
      if (key) return `<span class="tok-attr">${escHtml(key)}</span>:`;
      if (str) return `<span class="tok-str">${escHtml(str)}</span>`;
      if (kw) return `<span class="tok-kw">${escHtml(kw)}</span>`;
      if (num) return `<span class="tok-num">${escHtml(num)}</span>`;
      return escHtml(m);
    });
  }
  const tokenRe = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*)|(`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(<\/?[A-Za-z][A-Za-z0-9:-]*\b|\/>|>)|\b(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|0x[\da-fA-F]+)\b|\b([A-Za-z_$][A-Za-z0-9_$]*)\b/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = tokenRe.exec(raw))) {
    if (m.index > last) out += escHtml(raw.slice(last, m.index));
    const [full, com, str, tag, num, word] = m;
    if (com && (l === 'python' || l === 'py' || l === 'sh' || l === 'bash' || l === 'zsh' || l === 'yaml' || l === 'yml' || l === 'toml' || !full.startsWith('#'))) {
      out += `<span class="tok-com">${escHtml(com)}</span>`;
    } else if (str) {
      out += `<span class="tok-str">${escHtml(str)}</span>`;
    } else if (tag && (l === 'html' || l === 'xml' || l === 'svg' || l === 'jsx' || l === 'tsx' || !l)) {
      out += `<span class="tok-tag">${escHtml(tag)}</span>`;
    } else if (num) {
      out += `<span class="tok-num">${escHtml(num)}</span>`;
    } else if (word) {
      if (KEYWORDS.has(word)) out += `<span class="tok-kw">${escHtml(word)}</span>`;
      else if (raw[tokenRe.lastIndex] === '(') out += `<span class="tok-fn">${escHtml(word)}</span>`;
      else out += escHtml(word);
    } else {
      out += escHtml(full);
    }
    last = tokenRe.lastIndex;
  }
  if (last < raw.length) out += escHtml(raw.slice(last));
  return out;
}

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

export function toggleTaskInMarkdown(src, targetIndex) {
  const norm = String(src ?? '').replace(/\r\n?/g, '\n');
  const lines = norm.split('\n');
  let fence = null;
  let taskIdx = 0;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trimStart();
    const fenceM = /^(```+|~~~+)/.exec(trimmed);
    if (fenceM) {
      if (!fence) fence = fenceM[1][0];
      else if (trimmed.startsWith(fence.repeat(3))) fence = null;
      continue;
    }
    if (fence) continue;
    const taskM = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s+.*)$/.exec(lines[i]);
    if (taskM) {
      if (taskIdx === targetIndex) {
        lines[i] = taskM[1] + (taskM[2] === ' ' ? 'x' : ' ') + taskM[3];
        return lines.join('\n');
      }
      taskIdx++;
    }
  }
  return norm;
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

function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length) {
      cur += s[i + 1];
      i++;
    } else if (s[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += s[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableAlignRow(line) {
  if (!line || !line.includes('|') && !/:?-{2,}:?/.test(line)) return null;
  const cells = splitTableRow(line);
  if (!cells.length) return null;
  const aligns = [];
  for (const c of cells) {
    if (!/^:?-{2,}:?$/.test(c)) return null;
    if (c.startsWith(':') && c.endsWith(':')) aligns.push('center');
    else if (c.endsWith(':')) aligns.push('right');
    else if (c.startsWith(':')) aligns.push('left');
    else aligns.push('');
  }
  return aligns;
}

export function renderMarkdown(src, options = {}) {
  const baseUrl = options?.baseUrl || '';
  const { meta: frontmatter, body, lineOffset } = parseFrontmatter(src);
  const lines = body.split('\n');
  const seenSlugs = new Map();
  const headings = [];
  const footnoteDefs = new Map();
  const footnoteOrder = [];
  const footnoteSeen = new Set();
  const refDefs = new Map();

  // First pass: extract footnote and reference link/image definitions outside fences
  const bodyLines = [];
  let fFence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const tm = line.trimStart();
    const fm = /^(```+|~~~+)/.exec(tm);
    if (fm) {
      if (!fFence) fFence = fm[1][0];
      else if (tm.startsWith(fFence.repeat(3))) fFence = null;
      bodyLines.push({ text: line, lineNum: i + lineOffset + 1 });
      continue;
    }
    if (!fFence) {
      const fnM = /^\[\^([A-Za-z0-9_-]+)\]:\s*(.*)$/.exec(line);
      if (fnM) {
        const key = fnM[1];
        const parts = [fnM[2]];
        while (i + 1 < lines.length && /^(?: {2,4}|\t)\S/.test(lines[i + 1])) {
          i++;
          parts.push(lines[i].trim());
        }
        footnoteDefs.set(key, parts.join(' '));
        continue;
      }
      const refM = /^ {0,3}\[([^\^\]]+)\]:\s*<?([^\s>]+)>?(?:\s+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?\s*$/.exec(line);
      if (refM) {
        const key = refM[1].trim().replace(/\s+/g, ' ').toLowerCase();
        if (!refDefs.has(key)) {
          refDefs.set(key, {
            url: refM[2],
            title: refM[3] ?? refM[4] ?? refM[5] ?? '',
          });
        }
        continue;
      }
    }
    bodyLines.push({ text: line, lineNum: i + lineOffset + 1 });
  }

  let taskIdx = 0;

  function scanDelimitedLinks(str, isImage, onMatch) {
    let out = '';
    let i = 0;
    while (i < str.length) {
      if (isImage ? (str[i] === '!' && str[i + 1] === '[') : (str[i] === '[' && str[i + 1] !== '^' && !(i > 0 && str[i - 1] === '!'))) {
        const labelStart = i + (isImage ? 2 : 1);
        let depth = 1;
        let j = labelStart;
        while (j < str.length && depth > 0) {
          if (str[j] === '\\' && j + 1 < str.length) { j += 2; continue; }
          if (str[j] === '[') depth++;
          else if (str[j] === ']') depth--;
          if (depth > 0) j++;
        }
        if (depth === 0) {
          const label = str.slice(labelStart, j);
          const after = str[j + 1];
          // Inline destination: (...url... "title")
          if (after === '(') {
            let p = j + 2;
            while (p < str.length && (str[p] === ' ' || str[p] === '\t')) p++;
            let rawUrl = '';
            let validDest = false;
            if (str[p] === '<') {
              p++;
              const uStart = p;
              while (p < str.length && str[p] !== '>' && str[p] !== '\n') {
                if (str[p] === '\\' && p + 1 < str.length) { p += 2; continue; }
                p++;
              }
              if (str[p] === '>') {
                rawUrl = str.slice(uStart, p);
                p++;
                validDest = true;
              }
            } else {
              const uStart = p;
              let pDepth = 0;
              while (p < str.length) {
                const ch = str[p];
                if (ch === '\\' && p + 1 < str.length) { p += 2; continue; }
                if (ch === '(') { pDepth++; p++; continue; }
                if (ch === ')') {
                  if (pDepth === 0) break;
                  pDepth--;
                  p++;
                  continue;
                }
                if (ch === ' ' || ch === '\t' || ch === '\n') break;
                p++;
              }
              rawUrl = str.slice(uStart, p);
              validDest = rawUrl.length > 0 && pDepth === 0;
            }
            if (validDest) {
              while (p < str.length && (str[p] === ' ' || str[p] === '\t')) p++;
              let title = '';
              if (str[p] === '"' || str[p] === "'") {
                const quote = str[p++];
                const tStart = p;
                while (p < str.length && str[p] !== quote && str[p] !== '\n') {
                  if (str[p] === '\\' && p + 1 < str.length) { p += 2; continue; }
                  p++;
                }
                if (str[p] === quote) {
                  title = str.slice(tStart, p);
                  p++;
                  while (p < str.length && (str[p] === ' ' || str[p] === '\t')) p++;
                } else {
                  validDest = false;
                }
              }
              if (validDest && str[p] === ')') {
                out += onMatch(label, rawUrl, title);
                i = p + 1;
                continue;
              }
            }
          } else if (after === '[') {
            // Reference-style [text][ref] or collapsed [text][]
            let k = j + 2;
            while (k < str.length && str[k] !== ']' && str[k] !== '\n') k++;
            if (str[k] === ']') {
              const refKey = (str.slice(j + 2, k).trim() || label.trim()).replace(/\s+/g, ' ').toLowerCase();
              const def = refDefs.get(refKey);
              if (def) {
                out += onMatch(label, def.url, def.title);
                i = k + 1;
                continue;
              }
            }
          }
        }
      }
      out += str[i];
      i++;
    }
    return out;
  }

  function renderInline(text, sharedStash = null) {
    const isRoot = !sharedStash;
    const stash = sharedStash || [];
    const hold = (html) => {
      const id = `\x00MDH${stash.length}\x00`;
      stash.push(html);
      return id;
    };

    let s = String(text ?? '');

    // Escaped punctuation
    s = s.replace(/\\([\\`*_{}[\]()#+\-.!~|$>])/g, (_, ch) => hold(escHtml(ch)));

    // Inline code spans (supports double/multiple backticks)
    s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1/g, (_, _bt, code) => hold(`<code>${escHtml(code.trim())}</code>`));

    // Inline math $...$ (non-greedy single line, avoiding $$ or trailing space inside)
    s = s.replace(/(^|[^\\$])\$(?!\s)([^\n$]+?)(?<!\s)\$(?!\d)/g, (_, pre, expr) => {
      return pre + hold(renderMathHtml(expr, false));
    });

    // Images ![alt](url "title") and ![alt][ref] (runs before links so linked images stash safely)
    s = scanDelimitedLinks(s, true, (alt, url, title) => {
      const t = title ? ` title="${escHtml(title)}"` : '';
      return hold(`<img src="${escHtml(resolveUrl(url, baseUrl))}" alt="${escHtml(alt)}" loading="lazy"${t}>`);
    });

    // Links [text](url "title") and [text][ref]
    s = scanDelimitedLinks(s, false, (label, url, title) => {
      const href = resolveUrl(url, baseUrl);
      const t = title ? ` title="${escHtml(title)}"` : '';
      const ext = /^https?:\/\//i.test(href) ? ' target="_blank" rel="noopener"' : '';
      return hold(`<a href="${escHtml(href)}"${t}${ext}>${renderInline(label, stash)}</a>`);
    });

    // Footnote references [^id]
    s = s.replace(/\[\^([A-Za-z0-9_-]+)\]/g, (m, key) => {
      if (!footnoteDefs.has(key)) return m;
      if (!footnoteSeen.has(key)) { footnoteSeen.add(key); footnoteOrder.push(key); }
      const n = footnoteOrder.indexOf(key) + 1;
      return hold(`<sup class="md-fn-ref"><a href="#md-fn-${escHtml(key)}" id="md-fnref-${escHtml(key)}" title="Footnote ${n}">[${n}]</a></sup>`);
    });

    // Bare autolinks
    s = s.replace(/(^|[\s(])((?:https?:\/\/)[^\s<>()]+[^\s<>().,;:!?"'])/g, (_, pre, url) => {
      return pre + hold(`<a href="${escHtml(safeUrl(url))}" target="_blank" rel="noopener">${escHtml(url)}</a>`);
    });

    // Strip HTML comments and dangerous paired tags, then preserve sanitized safe HTML tags
    s = s.replace(/<!--[\s\S]*?-->/g, '');
    s = s.replace(/<(script|style|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
    s = s.replace(/<\/?[A-Za-z][A-Za-z0-9]*(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\s*\/?>/g, (tag) => {
      const nameM = /^<\/?([A-Za-z][A-Za-z0-9]*)/.exec(tag);
      const tagName = nameM ? nameM[1].toLowerCase() : '';
      const clean = sanitizeHtmlTag(tag, baseUrl);
      if (clean !== null) return hold(clean);
      if (DANGEROUS_HTML_TAGS.has(tagName)) return '';
      return tag;
    });

    // Escape remaining HTML safely
    s = escHtml(s);

    // Inline emphasis / strike / mark
    s = s.replace(/\*\*\*([^\n*]+?)\*\*\*/g, '<strong><em>$1</em></strong>');
    s = s.replace(/\*\*([^\n]+?)\*\*|__([^\n]+?)__/g, (_, a, b) => `<strong>${a || b}</strong>`);
    s = s.replace(/(?<!\*)\*([^\n*]+?)\*(?!\*)|(?<!_)_([^\n_]+?)_(?!_)/g, (_, a, b) => `<em>${a || b}</em>`);
    s = s.replace(/~~([^\n~]+?)~~/g, '<del>$1</del>');
    s = s.replace(/==([^\n=]+?)==/g, '<mark class="md-hl">$1</mark>');

    // Restore stashed HTML tokens only at root so nested tokens inside links survive intact
    if (isRoot) {
      let guard = 0;
      while (s.includes('\x00MDH') && guard++ < 8) {
        s = s.replace(/\x00MDH(\d+)\x00/g, (_, idx) => stash[+idx] ?? '');
      }
    }
    return s;
  }

  function renderBlocks(blockLines) {
    const out = [];
    let i = 0;
    const len = blockLines.length;

    while (i < len) {
      const item = blockLines[i];
      const line = item.text;
      const trimmed = line.trim();

      if (!trimmed) { i++; continue; }

      // Fenced code blocks (```, ~~~)
      const fenceM = /^ {0,3}(```+|~~~+)\s*([^\n]*)$/.exec(line);
      if (fenceM) {
        const fenceChar = fenceM[1][0];
        const fenceLen = fenceM[1].length;
        const info = fenceM[2].trim();
        const lang = (info.split(/\s+/)[0] || '').toLowerCase();
        const codeLines = [];
        i++;
        while (i < len) {
          const closeRe = new RegExp(`^ {0,3}${fenceChar === '~' ? '~' : '`'}{${fenceLen},}\\s*$`);
          if (closeRe.test(blockLines[i].text)) { i++; break; }
          codeLines.push(blockLines[i].text);
          i++;
        }
        const rawCode = codeLines.join('\n');
        if (lang === 'math' || lang === 'latex' || lang === 'tex') {
          out.push(renderMathHtml(rawCode, true));
        } else if (lang === 'mermaid') {
          const res = renderMermaidSvg(rawCode);
          if (res.ok) {
            out.push(`<div class="md-mermaid" data-mermaid="${escHtml(rawCode)}"><div class="md-mermaid-head"><span class="md-code-lang">Mermaid · ${escHtml(res.kind)}</span><div class="md-mermaid-actions"><button type="button" class="md-copy-btn" data-copy-svg="1">Copy SVG</button><button type="button" class="md-copy-btn" data-copy-mermaid="1">Copy Source</button></div></div><div class="md-mermaid-canvas">${res.svg}</div></div>`);
          } else {
            out.push(`<div class="md-code-wrap"><div class="md-code-head"><span class="md-code-lang">mermaid (${escHtml(res.error)})</span><button type="button" class="md-copy-btn" data-copy-code="1">Copy</button></div><pre><code class="language-mermaid">${escHtml(rawCode)}</code></pre></div>`);
          }
        } else {
          const label = lang || 'text';
          out.push(`<div class="md-code-wrap"><div class="md-code-head"><span class="md-code-lang">${escHtml(label)}</span><button type="button" class="md-copy-btn" data-copy-code="1">Copy</button></div><pre><code data-raw="${escHtml(rawCode)}" class="language-${escHtml(label)}">${highlightCode(rawCode, lang)}</code></pre></div>`);
        }
        continue;
      }

      // Display $$...$$ math blocks
      if (/^ {0,3}\$\$/.test(line)) {
        const singleM = /^ {0,3}\$\$(.+)\$\$\s*$/.exec(line);
        if (singleM) {
          out.push(renderMathHtml(singleM[1], true));
          i++;
          continue;
        }
        const mLines = [line.replace(/^ {0,3}\$\$/, '')];
        i++;
        while (i < len) {
          const cur = blockLines[i].text;
          if (/\$\$\s*$/.test(cur)) {
            mLines.push(cur.replace(/\$\$\s*$/, ''));
            i++;
            break;
          }
          mLines.push(cur);
          i++;
        }
        out.push(renderMathHtml(mLines.join('\n'), true));
        continue;
      }

      // ATX Heading (# ... ######)
      const hM = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (hM) {
        const level = hM[1].length;
        const text = hM[2];
        const id = slugifyHeading(text, seenSlugs);
        headings.push({ level, text: text.replace(/`([^`]*)`/g, '$1'), id, line: item.lineNum });
        out.push(`<h${level} id="${escHtml(id)}" data-line="${item.lineNum}"><a class="md-h-anchor" href="#${escHtml(id)}" aria-label="Section link">#</a>${renderInline(text)}</h${level}>`);
        i++;
        continue;
      }

      // Setext Heading (=== / ---)
      if (i + 1 < len && /^ {0,3}(=+|-+)\s*$/.test(blockLines[i + 1].text) && !/^ {0,3}[-*+>]|^\d+[.)]/.test(line)) {
        const level = blockLines[i + 1].text.trim()[0] === '=' ? 1 : 2;
        const id = slugifyHeading(trimmed, seenSlugs);
        headings.push({ level, text: trimmed, id, line: item.lineNum });
        out.push(`<h${level} id="${escHtml(id)}" data-line="${item.lineNum}"><a class="md-h-anchor" href="#${escHtml(id)}" aria-label="Section link">#</a>${renderInline(trimmed)}</h${level}>`);
        i += 2;
        continue;
      }

      // HTML comments (single-line or multi-line)
      if (/^ {0,3}<!--/.test(line)) {
        while (i < len && !blockLines[i].text.includes('-->')) i++;
        if (i < len) i++;
        continue;
      }

      // Dangerous HTML blocks (<script>, <style>, <iframe>, <object>, <embed>)
      const dangerM = /^ {0,3}<(script|style|iframe|object|embed)\b[^>]*>/i.exec(line);
      if (dangerM) {
        const closeRe = new RegExp(`</${dangerM[1]}\\s*>`, 'i');
        if (!closeRe.test(line)) {
          i++;
          while (i < len && !closeRe.test(blockLines[i].text)) i++;
        }
        if (i < len) i++;
        continue;
      }

      // Standalone HTML-only tag lines (e.g. <div align="center">, </div>, <br>, <img ...>)
      const standaloneHtml = trySanitizeStandaloneHtmlLine(line, baseUrl);
      if (standaloneHtml !== null) {
        if (standaloneHtml) out.push(standaloneHtml);
        i++;
        continue;
      }

      // Single-line paired block HTML tags (e.g. <summary>Title</summary>, <h1 align="center">Title</h1>)
      const pairedHtml = matchSingleLinePairedBlockHtml(line);
      if (pairedHtml) {
        let cleanOpen = sanitizeHtmlTag(pairedHtml.openTag, baseUrl);
        const cleanClose = sanitizeHtmlTag(pairedHtml.closeTag, baseUrl);
        if (cleanOpen !== null && cleanClose !== null) {
          const hm = /^h([1-6])$/.exec(pairedHtml.tagName);
          if (hm) {
            const level = +hm[1];
            const plain = pairedHtml.inner.replace(/`([^`]*)`/g, '$1').replace(/<[^>]+>/g, '').trim();
            const idM = /\bid="([^"]*)"/.exec(cleanOpen);
            const id = idM ? idM[1] : slugifyHeading(plain, seenSlugs);
            if (!idM) cleanOpen = cleanOpen.replace(/>$/, ` id="${escHtml(id)}">`);
            headings.push({ level, text: plain, id, line: item.lineNum });
          }
          out.push(`${cleanOpen}${renderInline(pairedHtml.inner)}${cleanClose}`);
          i++;
          continue;
        }
      }

      // Horizontal rule
      if (/^ {0,3}(?:(\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/.test(line)) {
        out.push('<hr>');
        i++;
        continue;
      }

      // Blockquote & GitHub Callout Alerts (> [!NOTE])
      if (/^ {0,3}>/.test(line)) {
        const qLines = [];
        while (i < len && (/^ {0,3}>/.test(blockLines[i].text) || (blockLines[i].text.trim() && qLines.length && !/^ {0,3}(?:#|```|~~~|[-*+] |\d+[.)] )/.test(blockLines[i].text)))) {
          qLines.push({
            text: blockLines[i].text.replace(/^ {0,3}>\s?/, ''),
            lineNum: blockLines[i].lineNum,
          });
          i++;
          if (i < len && !blockLines[i].text.trim()) break;
        }
        const alertM = qLines.length ? /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(qLines[0].text.trim()) : null;
        if (alertM) {
          const kind = alertM[1].toLowerCase();
          const label = alertM[1][0].toUpperCase() + alertM[1].slice(1).toLowerCase();
          const rest = alertM[2] ? [{ text: alertM[2], lineNum: qLines[0].lineNum }, ...qLines.slice(1)] : qLines.slice(1);
          out.push(`<div class="md-callout md-callout-${kind}" role="note"><div class="md-callout-title">${escHtml(label)}</div><div class="md-callout-body">${renderBlocks(rest)}</div></div>`);
        } else {
          out.push(`<blockquote>${renderBlocks(qLines)}</blockquote>`);
        }
        continue;
      }

      // GFM Table
      const aligns = i + 1 < len ? parseTableAlignRow(blockLines[i + 1].text) : null;
      if (aligns && line.includes('|')) {
        const headers = splitTableRow(line);
        i += 2;
        const bodyRows = [];
        while (i < len && blockLines[i].text.trim() && blockLines[i].text.includes('|')) {
          bodyRows.push(splitTableRow(blockLines[i].text));
          i++;
        }
        const colCount = Math.max(headers.length, aligns.length, ...bodyRows.map((r) => r.length));
        let thead = '<thead><tr>';
        for (let c = 0; c < colCount; c++) {
          const al = aligns[c] ? ` style="text-align:${aligns[c]}"` : '';
          thead += `<th data-col="${c}"${al}>${renderInline(headers[c] || '')}</th>`;
        }
        thead += '</tr></thead>';
        let tbody = '<tbody>';
        for (const row of bodyRows) {
          tbody += '<tr>';
          for (let c = 0; c < colCount; c++) {
            const al = aligns[c] ? ` style="text-align:${aligns[c]}"` : '';
            tbody += `<td${al}>${renderInline(row[c] || '')}</td>`;
          }
          tbody += '</tr>';
        }
        tbody += '</tbody>';
        out.push(`<div class="md-table-wrap"><table class="md-table">${thead}${tbody}</table></div>`);
        continue;
      }

      // Ordered / Unordered Lists (with nesting & GFM task checkboxes)
      const listM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (listM) {
        const baseIndent = listM[1].length;
        const ordered = /\d/.test(listM[2]);
        const listItems = [];
        while (i < len) {
          const cur = blockLines[i];
          if (!cur.text.trim()) { i++; break; }
          const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(cur.text);
          if (m && m[1].length === baseIndent && /\d/.test(m[2]) === ordered) {
            listItems.push({ indent: m[1].length, content: m[3], sub: [], lineNum: cur.lineNum });
            i++;
          } else if (m && m[1].length > baseIndent && listItems.length) {
            listItems[listItems.length - 1].sub.push(cur);
            i++;
          } else if (/^\s+/.test(cur.text) && listItems.length) {
            listItems[listItems.length - 1].content += ' ' + cur.text.trim();
            i++;
          } else {
            break;
          }
        }
        const tag = ordered ? 'ol' : 'ul';
        const lis = listItems.map((it) => {
          const taskM = /^\[([ xX])\]\s+(.*)$/.exec(it.content);
          let inner;
          if (taskM) {
            const checked = taskM[1] !== ' ' ? ' checked' : '';
            const idx = taskIdx++;
            inner = `<label class="md-task"><input type="checkbox" class="md-task-cb" data-task-idx="${idx}"${checked}><span>${renderInline(taskM[2])}</span></label>`;
          } else {
            inner = renderInline(it.content);
          }
          const subHtml = it.sub.length ? renderBlocks(it.sub) : '';
          return `<li${taskM ? ' class="md-task-item"' : ''}>${inner}${subHtml}</li>`;
        }).join('');
        out.push(`<${tag} class="md-list">${lis}</${tag}>`);
        continue;
      }

      // Paragraph
      const pLines = [];
      const startLine = item.lineNum;
      while (i < len) {
        const cur = blockLines[i];
        const t = cur.text;
        if (!t.trim()) break;
        if (/^ {0,3}(?:#{1,6}\s|```|~~~|\$\$|>|[-*+]\s|\d+[.)]\s|<!--|<(?:script|style|iframe|object|embed)\b|(?:(\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$)/.test(t)) break;
        if (trySanitizeStandaloneHtmlLine(t, baseUrl) !== null || matchSingleLinePairedBlockHtml(t)) break;
        if (i + 1 < len && parseTableAlignRow(blockLines[i + 1].text) && t.includes('|')) break;
        if (i + 1 < len && /^ {0,3}(=+|-+)\s*$/.test(blockLines[i + 1].text)) break;
        pLines.push(t.trim());
        i++;
      }
      if (pLines.length) {
        out.push(`<p data-line="${startLine}">${renderInline(pLines.join(' '))}</p>`);
      } else {
        i++;
      }
    }

    return out.join('\n');
  }

  let html = renderBlocks(bodyLines);

  if (footnoteOrder.length) {
    const fnItems = footnoteOrder.map((key) => {
      const def = footnoteDefs.get(key) || '';
      return `<li id="md-fn-${escHtml(key)}">${renderInline(def)} <a href="#md-fnref-${escHtml(key)}" class="md-fn-back" aria-label="Back to reference">↩</a></li>`;
    }).join('');
    html += `\n<section class="md-footnotes" aria-label="Footnotes"><hr><ol>${fnItems}</ol></section>`;
  }

  return {
    html,
    headings,
    frontmatter,
    stats: computeMarkdownStats(src),
  };
}

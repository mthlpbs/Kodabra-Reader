// Pure inline reference scanner and target/citation matcher for EPUB / eBook chapters.
// Mirrors viewer/pdf/pdf-reference-text.js without requiring PDF.js or DOM globals.

const YEAR = '(?:17|18|19|20)\\d{2}[a-z]?';
const NAME = "[\\p{Lu}][\\p{L}\\p{M}’'\\-]+";
const AUTHORS = `${NAME}(?:\\s+et\\s+al\\.?|(?:\\s*(?:,\\s*(?:and\\s+|&\\s*)?|\\s+(?:and|&)\\s*)${NAME}){0,3})`;
const LABEL = 'figures?|figs?\\.?|tables?|tabs?\\.?|charts?|schemes?|plates?|equations?|eqs?\\.?|sections?|secs?\\.?|appendix|appendices|footnotes?|endnotes?';
const NUMBER = '\\d+(?:[.\\-]\\d+)*[a-z]?';
const SUPER = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const REF_HEADING = /^(?:\d+(?:\.\d+)*[.)]?\s+)?(?:references|bibliography|works cited|literature cited|references and notes)\s*$/i;
const NOTE_HEADING = /^(?:endnotes|footnotes|notes)\s*$/i;

export const decodeSuper = (text) => [...String(text || '')].map((c) => (SUPER.includes(c) ? SUPER.indexOf(c) : c)).join('');
const normal = (value) => String(value || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function kindOfLabel(label) {
  if (/^fig/i.test(label)) return 'figure';
  if (/^tab/i.test(label)) return 'table';
  if (/^eq/i.test(label)) return 'equation';
  if (/^(?:foot|end)note/i.test(label)) return 'footnote';
  if (/^sec/i.test(label)) return 'section';
  if (/^append/i.test(label)) return 'appendix';
  return label.toLowerCase().replace(/s$/, '');
}

function people(value) {
  return [...String(value || '').matchAll(new RegExp(NAME, 'gu'))].map((m) => normal(m[0]));
}

function numericCitations(value) {
  const result = new Set();
  for (const part of String(value || '').split(/[,;]\s*/)) {
    const [start, end] = part.split(/[–—-]/).map(Number);
    if (Number.isInteger(start) && start > 0) result.add(start);
    if (Number.isInteger(end) && end > start && end <= start + 10) {
      for (let i = start + 1; i <= end; i++) result.add(i);
    }
  }
  return [...result];
}

function addNonOverlapping(out, item) {
  if (item.end <= item.start) return;
  if (out.some((x) => x.start < item.end && x.end > item.start)) return;
  out.push(item);
}

/**
 * Scan plain text for URLs, citations, cross-references (Figure/Table/Section/Equation/Appendix),
 * and Unicode superscript footnote markers. Returns sorted non-overlapping ranges.
 */
export function scanInlineReferences(text) {
  if (!text || typeof text !== 'string') return [];
  const matches = [];

  // 1. Bare external URLs
  for (const m of text.matchAll(/\bhttps?:\/\/[^\s<>[\]{}"']+/gi)) {
    let url = m[0];
    while (/[.,;:!?)]$/.test(url)) {
      if (url.endsWith(')') && (url.match(/\(/g)?.length || 0) >= (url.match(/\)/g)?.length || 0)) break;
      url = url.slice(0, -1);
    }
    if (url.length > 10) {
      addNonOverlapping(matches, {
        start: m.index,
        end: m.index + url.length,
        kind: 'url',
        label: url,
        url,
      });
    }
  }

  // 2. Named cross-references: Figure 1, Table 2, Section 3.1, Eq. (4), Appendix A, Footnote 2
  const refRe = new RegExp(`\\b(${LABEL})\\s*\\(?(${NUMBER}|[A-Z])\\)?(?=$|[\\s,.;:–—()\\]\\-])`, 'gi');
  for (const m of text.matchAll(refRe)) {
    const kind = kindOfLabel(m[1]);
    if (/^[a-z]$/i.test(m[2]) && !['appendix', 'section'].includes(kind)) continue;
    const label = m[0].trim();
    addNonOverlapping(matches, {
      start: m.index,
      end: m.index + label.length,
      kind,
      label,
      number: normal(m[2]),
    });
  }

  // 3. Numeric citations: [1], [1, 2], [1-3]
  for (const m of text.matchAll(/\[(\d{1,4}(?:\s*[,;–—-]\s*\d{1,4})*)\]/g)) {
    const numbers = numericCitations(m[1]);
    if (numbers.length) {
      addNonOverlapping(matches, {
        start: m.index,
        end: m.index + m[0].length,
        kind: 'citation',
        label: m[0],
        numbers,
      });
    }
  }

  // 4. Author (Year) citations
  for (const m of text.matchAll(new RegExp(`(^|[^\\p{L}])(${AUTHORS})\\s+\\((${YEAR})\\)`, 'gu'))) {
    const start = m.index + m[1].length;
    const label = m[0].slice(m[1].length);
    addNonOverlapping(matches, {
      start,
      end: start + label.length,
      kind: 'citation',
      label,
      authors: people(m[2]),
      year: m[3],
    });
  }

  // 5. (Author, Year) citations
  for (const m of text.matchAll(new RegExp(`(?:[;(\\[]\\s*)(${AUTHORS})[,]?\\s+(${YEAR})(?=[;,\\])])`, 'gu'))) {
    const label = `${m[1]}${m[0].slice(m[0].indexOf(m[1]) + m[1].length)}`;
    const start = m.index + m[0].length - label.length;
    addNonOverlapping(matches, {
      start,
      end: start + label.length,
      kind: 'citation',
      label,
      authors: people(m[1]),
      year: m[2],
    });
  }

  // 6. Unicode superscript footnote markers
  for (const m of text.matchAll(new RegExp(`[${SUPER}]{1,3}`, 'g'))) {
    if (/(?:^|\s)(?:[a-z]|\d+|[a-z]\d)$/i.test(text.slice(0, m.index))) continue;
    const number = decodeSuper(m[0]);
    addNonOverlapping(matches, {
      start: m.index,
      end: m.index + m[0].length,
      kind: 'footnote',
      label: `Footnote ${number}`,
      number,
    });
  }

  return matches.sort((a, b) => a.start - b.start);
}

export function matchBookCitation(candidate, ref) {
  if (!candidate || !ref) return false;
  if (ref.numbers?.length) return ref.numbers.includes(candidate.number);
  if (!ref.year || candidate.year !== ref.year || !ref.authors?.length) return false;
  return candidate.authors.slice(0, 2).includes(ref.authors[0])
    && ref.authors.every((name) => candidate.authors.includes(name));
}

/**
 * Parse a chapter's plain text blocks into target entries (captions, sections, footnotes, bibliography).
 */
export function extractTargetsFromBlocks(chIndex, blocks) {
  const targets = [];
  const citations = [];
  const captionRe = new RegExp(`^(${LABEL})\\s*\\(?(${NUMBER}|[A-Z])\\)?(?=$|[\\s:.;–—−])([\\s\\S]*)`, 'i');
  const numberedRe = /^\s*(?:\[(\d{1,4})\]|(\d{1,4})[.)])\s*/;
  const authorStartRe = new RegExp(`^(?:${NAME}\\s*(?:,\\s*[\\p{Lu}]\\w*|\\s+[\\p{Lu}]\\.)|(?:${NAME}|[\\p{Lu}]\\.)\\s+${NAME}[,.])`, 'u');

  let bibliography = false;
  let notes = false;

  for (const b of blocks) {
    const text = String(b.text || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if (REF_HEADING.test(text)) { bibliography = true; notes = false; continue; }
    if (NOTE_HEADING.test(text)) { notes = true; bibliography = false; continue; }

    const mark = numberedRe.exec(text);
    const rest = text.slice(mark?.[0].length || 0);
    const year = new RegExp(`\\b${YEAR}\\b`, 'i').exec(rest)?.[0];
    const isAuthor = authorStartRe.test(rest) || (bibliography && new RegExp(`^${AUTHORS}\\s*\\(${YEAR}\\)`, 'u').test(rest));

    if (!b.isFootnote && ((mark && (bibliography || (isAuthor && year))) || (isAuthor && year && (bibliography || /\b[A-Z]\.\s/.test(rest))))) {
      const bare = text.replace(numberedRe, '');
      const yM = new RegExp(`\\b${YEAR}\\b`, 'i').exec(bare);
      const queryTitle = yM && bare.slice(yM.index + yM[0].length).replace(/^[).,;:\s]+/, '').split(/\.\s+(?=\p{Lu})/u)[0];
      citations.push({
        ch: chIndex,
        block: b.block ?? null,
        id: b.id || null,
        kind: 'citation',
        number: mark ? Number(mark[1] ?? mark[2]) : null,
        year: yM?.[0] || null,
        authors: people(yM ? bare.slice(0, yM.index) : bare.split(/\.\s/)[0]),
        text,
        query: queryTitle && queryTitle.length >= 12 ? queryTitle : text.slice(0, 280),
      });
      continue;
    }

    const cap = captionRe.exec(text);
    if (cap && (!/^[a-z]$/i.test(cap[2]) || ['section', 'appendix'].includes(kindOfLabel(cap[1])))) {
      const details = cap[3].trim();
      if (!details || /^[.:–—-]/.test(details) || !/^(?:shows?|presents?|reports?|summari[sz]es?|illustrates?|contains?|compares?|provides?|lists?|is|are|has|was|will|above|below|for|and|of)\b/i.test(details)) {
        targets.push({
          ch: chIndex,
          block: b.block ?? null,
          id: b.id || null,
          kind: kindOfLabel(cap[1]),
          number: normal(cap[2]),
          text,
        });
      }
    }

    const sec = /^(\d+(?:\.\d+)*)(?:\.?\s+)([\p{Lu}].{2,120})$/u.exec(text);
    if (sec && !bibliography && (b.isHeading || sec[1].includes('.'))) {
      targets.push({
        ch: chIndex,
        block: b.block ?? null,
        id: b.id || null,
        kind: 'section',
        number: sec[1],
        text,
      });
    }

    if (notes || b.isFootnote) {
      const noteM = new RegExp(`^([${SUPER}]+|[*†‡§]|\\d{1,3}[.)]?)\\s*(?=\\S)`, 'u').exec(text);
      if (noteM) {
        targets.push({
          ch: chIndex,
          block: b.block ?? null,
          id: b.id || null,
          kind: 'footnote',
          number: decodeSuper(noteM[1]).replace(/[.)]/g, ''),
          text,
        });
      }
    }
  }

  return { targets, citations };
}

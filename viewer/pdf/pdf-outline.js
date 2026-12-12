import { pdfTitleText } from '../toc-tree.js';

// Resolve each bookmark once. Keep source indices so edits can change the
// displayed page order without another round of PDF worker requests.
export async function outlineDestinations(pdf, items) {
  const rows = [];
  function visit(list) {
    for (const item of list) {
      if (!item.url && item.dest != null) rows.push({ item });
      if (item.items?.length) visit(item.items);
    }
  }
  visit(items);
  for (let i = 0; i < rows.length; i += 16) {
    await Promise.all(rows.slice(i, i + 16).map(async row => {
      try {
        const dest = row.item.dest;
        const d = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
        if (d?.[0] == null) return;
        row.index = typeof d[0] === 'object' ? await pdf.getPageIndex(d[0]) : d[0];
        const mode = d[1]?.name;
        row.y = mode === 'XYZ' ? d[3] : mode === 'FitR' ? d[5] : ['FitH', 'FitBH'].includes(mode) ? d[2] : null;
      } catch { /* A broken bookmark must not prevent other sections from working. */ }
    }));
  }
  return rows;
}

export function outlinePositions(rows, pages) {
  const positions = new Map();
  pages.forEach((page, i) => { if (page.src === 0) positions.set(page.index, i); });
  const sections = [];
  for (const { item, index, y } of rows) {
    const pageIdx = positions.get(index);
    if (pageIdx == null) continue;
    const page = pages[pageIdx];
    const top = Number.isFinite(y) && !page.rot && page.vt?.[3]
      ? Math.max(0, Math.min(page.h, y * page.vt[3] + page.vt[5])) : 0;
    const title = pdfTitleText(item.title) || 'Page ' + (pageIdx + 1);
    sections.push({ item, pageIdx, top, title });
  }
  // Stable ordering chooses the deepest child at a shared chapter start.
  return sections.sort((a,b) => a.pageIdx - b.pageIdx || a.top - b.top);
}

export function sectionAt(sections, page, top) {
  let lo = 0, hi = sections.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1, row = sections[mid];
    if (row.pageIdx < page || (row.pageIdx === page && row.top <= top)) lo = mid + 1;
    else hi = mid;
  }
  // A page heading may sit below the reading line on a title page.
  if (sections[lo - 1]?.pageIdx !== page && sections[lo]?.pageIdx === page) return sections[lo];
  return sections[lo - 1] ?? null;
}

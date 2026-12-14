import test from 'node:test';
import assert from 'node:assert/strict';
import { nestFlatToc, hasNestedTocItems, estimateChapterStartPages } from './toc-tree.js';

test('nestFlatToc preserves flat lists at root level when all levels match', () => {
  const flat = [
    { title: 'Chapter 1', level: 0 },
    { title: 'Chapter 2', level: 0 },
    { title: 'Chapter 3', level: 0 },
  ];
  const tree = nestFlatToc(flat, (x) => x.level);
  assert.equal(tree.length, 3);
  assert.deepEqual(tree.map((n) => n.item.title), ['Chapter 1', 'Chapter 2', 'Chapter 3']);
  assert.equal(hasNestedTocItems(tree), false);
});

test('nestFlatToc nests multi-level eBook chapters and skipped Markdown heading levels accurately', () => {
  const headings = [
    { id: 'intro', text: 'Introduction', level: 1 },
    { id: 'deep', text: 'Key Concepts', level: 3 },
    { id: 'types', text: 'Values, Types, and Operators', level: 2 },
    { id: 'numbers', text: 'Numbers', level: 3 },
    { id: 'strings', text: 'Strings', level: 3 },
    { id: 'ch2', text: 'Program Structure', level: 1 },
  ];

  const tree = nestFlatToc(headings, (h) => h.level);
  assert.equal(hasNestedTocItems(tree), true);
  assert.deepEqual(tree.map((n) => n.item.text), ['Introduction', 'Program Structure']);
  assert.equal(tree[1].children.length, 0);

  const introKids = tree[0].children;
  assert.deepEqual(introKids.map((n) => n.item.text), ['Key Concepts', 'Values, Types, and Operators']);
  assert.equal(introKids[0].children.length, 0);
  assert.deepEqual(introKids[1].children.map((n) => n.item.text), ['Numbers', 'Strings']);
});

test('nestFlatToc handles documents starting at deeper levels and promotes shallower roots', () => {
  const items = [
    { title: 'Overview', level: 2 },
    { title: 'Detail', level: 4 },
    { title: 'Part I', level: 1 },
    { title: 'Section 1.1', level: 2 },
    { title: 'Overview 2', level: 2 },
  ];
  const tree = nestFlatToc(items, (x) => x.level);
  assert.deepEqual(tree.map((n) => n.item.title), ['Overview', 'Part I']);
  assert.deepEqual(tree[0].children.map((n) => n.item.title), ['Detail']);
  assert.deepEqual(tree[1].children.map((n) => n.item.title), ['Section 1.1', 'Overview 2']);
  assert.deepEqual(nestFlatToc([]), []);
});

test('estimateChapterStartPages calculates 1-based cumulative page starts', () => {
  assert.deepEqual(estimateChapterStartPages([]), []);
  assert.deepEqual(estimateChapterStartPages([500, 1800, 1500, 0, 4200]), [1, 2, 4, 5, 6]);
});

import { findOutlineSectionForPage, pdfTitleText } from './toc-tree.js';

test('PDF placeholder titles and missing page indices do not become visible sections', () => {
  for (const title of [null, undefined, ' null ', 'NULL', 'undefined']) {
    assert.equal(pdfTitleText(title), '');
  }
  assert.equal(pdfTitleText('Null pointers'), 'Null pointers');
  const entries = [{ title: 'null', pageIdx: 0 }, { title: 'Missing', pageIdx: null }];
  assert.equal(findOutlineSectionForPage(entries, 0), '');
  assert.equal(findOutlineSectionRange(entries, 0, 2), null);
});

test('findOutlineSectionForPage resolves deepest matching section for current page', () => {
  const outline = [
    {
      title: 'Part 1',
      pageIdx: 2,
      items: [
        { title: '1.1 Intro', pageIdx: 2 },
        { title: '1.2 Setup', pageIdx: 5 },
      ],
    },
    { title: 'Part 2', pageIdx: 10 },
  ];
  assert.equal(findOutlineSectionForPage(outline, 0), '');
  assert.equal(findOutlineSectionForPage(outline, 2), '1.1 Intro');
  assert.equal(findOutlineSectionForPage(outline, 4), '1.1 Intro');
  assert.equal(findOutlineSectionForPage(outline, 5), '1.2 Setup');
  assert.equal(findOutlineSectionForPage(outline, 10), 'Part 2');
  assert.equal(findOutlineSectionForPage([], 3), '');
});

import { estimateBookPageStats } from './toc-tree.js';

test('estimateBookPageStats calculates current page, total pages, and chapter end page across modes', () => {
  const lens = [3000, 4500, 1500]; // spans: 2, 3, 1 -> starts: 1, 3, 6 -> total: 6
  const single = estimateBookPageStats(lens, 1, { mode: 'paged', page: 1, pageCount: 3, cols: 1 });
  assert.deepEqual(single, {
    chapterStartPage: 3,
    chapterEndPage: 5,
    totalPages: 6,
    currentPage: 4,
    currentEndPage: 4,
    pagesLeftInChapter: 1,
  });

  const spread = estimateBookPageStats(lens, 1, { mode: 'paged', page: 0, pageCount: 3, cols: 2 });
  assert.deepEqual(spread, {
    chapterStartPage: 3,
    chapterEndPage: 5,
    totalPages: 6,
    currentPage: 3,
    currentEndPage: 4,
    pagesLeftInChapter: 1,
  });

  const scroll = estimateBookPageStats(lens, 1, { mode: 'scroll', off: 2250 });
  assert.equal(scroll.currentPage, 4);
  assert.equal(scroll.chapterEndPage, 5);
  assert.equal(scroll.totalPages, 6);

  const last = estimateBookPageStats(lens, 2, { mode: 'paged', page: 0, pageCount: 1, cols: 1 });
  assert.deepEqual(last, {
    chapterStartPage: 6,
    chapterEndPage: 6,
    totalPages: 6,
    currentPage: 6,
    currentEndPage: 6,
    pagesLeftInChapter: 0,
  });

  const empty = estimateBookPageStats([], 0);
  assert.equal(empty.totalPages, 1);
  assert.equal(empty.currentPage, 1);
  assert.equal(empty.chapterEndPage, 1);
});

import { resolveBookHeaderCenter, findOutlineSectionRange, bookPageToChapterOffset } from './toc-tree.js';

test('resolveBookHeaderCenter always shows author first on multi-chapter books and replaces once past opening section', () => {
  const toc = [
    { title: 'Cover', ch: 0 },
    { title: 'Chapter 1: Foundations', ch: 2 },
    { title: 'Chapter 2: Practice', ch: 3 },
  ];

  assert.deepEqual(
    resolveBookHeaderCenter({ toc, ch: 0, chapterTitle: 'Cover', author: 'Ada Lovelace', chapterCount: 4 }),
    { text: 'Ada Lovelace', kind: 'author', contentStarted: false }
  );
  assert.deepEqual(
    resolveBookHeaderCenter({ toc, ch: 1, chapterTitle: '', author: 'Ada Lovelace', chapterCount: 4 }),
    { text: 'Ada Lovelace', kind: 'author', contentStarted: false }
  );
  assert.deepEqual(
    resolveBookHeaderCenter({ toc, ch: 2, chapterTitle: 'Chapter 1: Foundations', author: 'Ada Lovelace', chapterCount: 4 }),
    { text: 'Chapter 1: Foundations', kind: 'chapter', contentStarted: true }
  );

  // Even when ch 0 has a TOC entry, multi-chapter book shows author first on ch 0
  assert.deepEqual(
    resolveBookHeaderCenter({ toc: [{ title: 'Intro', ch: 0 }, { title: 'Ch 2', ch: 1 }], ch: 0, chapterTitle: 'Intro', author: 'Ada Lovelace', chapterCount: 2 }),
    { text: 'Ada Lovelace', kind: 'author', contentStarted: false }
  );

  // Without author before content starts -> empty string
  assert.deepEqual(
    resolveBookHeaderCenter({ toc: [{ title: 'Chapter 1', ch: 1 }], ch: 0, chapterTitle: '', author: '', chapterCount: 2 }),
    { text: '', kind: 'empty', contentStarted: false }
  );

  // Single-chapter book without cover -> chapter shown immediately
  assert.deepEqual(
    resolveBookHeaderCenter({ toc: [{ title: '1. Introduction', ch: 0 }], ch: 0, chapterTitle: '1. Introduction', author: 'Ada Lovelace', chapterCount: 1 }),
    { text: '1. Introduction', kind: 'chapter', contentStarted: true }
  );
});

test('findOutlineSectionRange resolves active PDF section start and end pages', () => {
  const outline = [
    {
      title: 'Part 1',
      pageIdx: 2,
      items: [
        { title: '1.1 Intro', pageIdx: 2 },
        { title: '1.2 Setup', pageIdx: 5 },
      ],
    },
    { title: 'Part 2', pageIdx: 10 },
  ];
  assert.equal(findOutlineSectionRange(outline, 0, 20), null);
  assert.deepEqual(findOutlineSectionRange(outline, 2, 20), { title: '1.1 Intro', startPage: 3, endPage: 5 });
  assert.deepEqual(findOutlineSectionRange(outline, 6, 20), { title: '1.2 Setup', startPage: 6, endPage: 10 });
  assert.deepEqual(findOutlineSectionRange(outline, 15, 20), { title: 'Part 2', startPage: 11, endPage: 20 });
});

test('bookPageToChapterOffset maps estimated page numbers to chapter index and offset', () => {
  const lens = [3000, 4500, 1500]; // starts: 1, 3, 6 -> total 6
  assert.deepEqual(bookPageToChapterOffset(lens, 1), { ch: 0, off: 0 });
  assert.deepEqual(bookPageToChapterOffset(lens, 3), { ch: 1, off: 0 });
  assert.deepEqual(bookPageToChapterOffset(lens, 4), { ch: 1, off: 1500 });
  assert.deepEqual(bookPageToChapterOffset(lens, 99), { ch: 2, off: 0 });
});

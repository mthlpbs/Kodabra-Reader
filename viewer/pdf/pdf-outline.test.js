import test from 'node:test';
import assert from 'node:assert/strict';
import { outlineDestinations, outlinePositions, sectionAt } from './pdf-outline.js';

const page = index => ({ src: 0, index, h: 800, vt: [1, 0, 0, -1, 0, 800] });

test('nested sections follow the reading line in either direction, including on one page', async () => {
  const start = [1, { name: 'Fit' }];
  const chapter = { title: 'Chapter', dest: start, items: [
    { title: 'Intro', dest: start },
    { title: 'Details', dest: 'named' },
  ] };
  const pdf = {
    getDestination: async () => [{ num: 7 }, { name: 'XYZ' }, 0, 300],
    getPageIndex: async ref => ref.num === 7 ? 1 : -1,
  };
  const rows = await outlineDestinations(pdf, [chapter]);
  const sections = outlinePositions(rows, [page(0), page(1), page(2)]);
  assert.equal(sectionAt(sections, 0, 700), null);
  assert.equal(sectionAt(sections, 1, 0).item, chapter.items[0]);
  assert.equal(sectionAt(sections, 1, 500).item, chapter.items[1]);
  assert.equal(sectionAt(sections, 2, 0).title, 'Details');
  assert.equal(sectionAt(sections, 1, 499).title, 'Intro');
});

test('outline follows reordered pages and ignores broken links and deleted destinations', async () => {
  const rows = await outlineDestinations({}, [
    { title: 'Missing', dest: 'missing' },
    { title: 'Removed', dest: [1] },
    { title: 'External', url: 'https://example.com' },
    { title: 'First', dest: [0] },
    { title: 'Last', dest: [2] },
  ]);
  const sections = outlinePositions(rows, [page(2), { src: -1 }, page(0)]);
  assert.deepEqual(sections.map(s => [s.title, s.pageIdx]), [['Last', 0], ['First', 2]]);
});

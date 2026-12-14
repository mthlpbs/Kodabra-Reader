import test from 'node:test';
import assert from 'node:assert/strict';
import { splitRanges, mergePageIndices } from './pdf-split.js';

test('split after a page keeps both boundary pages', () => {
  assert.deepEqual(splitRanges(10, 'after', '4'), [[1,4],[5,10]]);
  for (const value of ['0','10','3.5','']) assert.throws(() => splitRanges(10, 'after', value));
});

test('fixed parts keep a short final group', () => {
  assert.deepEqual(splitRanges(7, 'every', '3'), [[1,3],[4,6],[7,7]]);
  assert.throws(() => splitRanges(7, 'every', '0'));
});

test('custom parts preserve order, single pages and inclusive ranges', () => {
  assert.deepEqual(splitRanges(7, 'ranges', '4–7, 2, 1 - 3'), [[4,7],[2,2],[1,3]]);
  for (const value of ['0','8','5-3','1,','1-9','2.5','x']) assert.throws(() => splitRanges(7, 'ranges', value));
});

test('merge accepts all pages, individual pages and ordered ranges per document', () => {
  assert.deepEqual(mergePageIndices(3, '  '), [0,1,2]);
  assert.deepEqual(mergePageIndices(7, '5-7, 1, 3–4'), [4,5,6,0,2,3]);
  assert.throws(() => mergePageIndices(2, '2-3'));
});

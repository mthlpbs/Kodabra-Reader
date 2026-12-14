import test from 'node:test';
import assert from 'node:assert/strict';
import { findVisiblePageIndex, computeSlotWindow, computeStripScrollLeft } from './comic-scroll.js';

test('findVisiblePageIndex handles empty, top, middle, boundaries, and scrolled past bottom', () => {
  assert.equal(findVisiblePageIndex([], 80), -1);

  const slots = [
    { offsetTop: 0, offsetHeight: 400 },
    { offsetTop: 404, offsetHeight: 500 },
    { offsetTop: 908, offsetHeight: 350 },
    { offsetTop: 1262, offsetHeight: 420 },
  ];

  // Top of document
  assert.equal(findVisiblePageIndex(slots, 80), 0);
  // Exactly on first slot bottom edge -> moves to slot 1
  assert.equal(findVisiblePageIndex(slots, 400), 1);
  // Inside slot 2
  assert.equal(findVisiblePageIndex(slots, 950), 2);
  // Past the bottom of all slots -> falls back to last index
  assert.equal(findVisiblePageIndex(slots, 5000), 3);

  // Works with { top, bottom } shape across 250 pages
  const many = Array.from({ length: 250 }, (_, i) => ({ top: i * 100, bottom: (i + 1) * 100 }));
  assert.equal(findVisiblePageIndex(many, 17450), 174);
  assert.equal(findVisiblePageIndex(many, 0), 0);
  assert.equal(findVisiblePageIndex(many, 25000), 249);
});

test('computeSlotWindow clamps cleanly at start, middle, end, and empty comic', () => {
  assert.deepEqual(computeSlotWindow(0, 0, 10), { start: 0, end: -1 });
  assert.deepEqual(computeSlotWindow(2, 200, 10), { start: 0, end: 12 });
  assert.deepEqual(computeSlotWindow(50, 200, 10), { start: 40, end: 60 });
  assert.deepEqual(computeSlotWindow(197, 200, 10), { start: 187, end: 199 });
  assert.deepEqual(computeSlotWindow(-5, 5, 10), { start: 0, end: 4 });
  assert.deepEqual(computeSlotWindow(999, 5, 10), { start: 0, end: 4 });
});

test('computeStripScrollLeft centers and clamps to valid scroll bounds', () => {
  // No overflow -> always 0
  assert.equal(computeStripScrollLeft(600, 500, 100, 50), 0);
  // Centered item in middle of scrollable strip (width=600, total=2000, max=1400)
  // itemLeft=1000, itemWidth=60 -> 1000 - (600 - 60)/2 = 730
  assert.equal(computeStripScrollLeft(600, 2000, 1000, 60), 730);
  // Near left edge -> clamps to 0
  assert.equal(computeStripScrollLeft(600, 2000, 20, 60), 0);
  // Near right edge -> clamps to max (1400)
  assert.equal(computeStripScrollLeft(600, 2000, 1920, 60), 1400);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { findGraphicClusterAt } from './pdf-graphics.js';

const PAGE = { width: 612, height: 792 };

const rect = (id, x, y, w, h, op = 1) => ({
  id,
  kind: 'vector',
  x,
  y,
  w,
  h,
  operator: op,
  part: 0,
  fillRule: 'nonzero',
  fill: '#336699',
  strokeWidth: 1,
  stroke: '#112233',
});

test('right-clicking table interior (not just border) hits whole table and prefers nested smallest table', () => {
  const outerTable = {
    id: 'table:outer',
    kind: 'table',
    x: 60,
    y: 100,
    w: 400,
    h: 220,
    members: [rect('t1', 60, 100, 400, 1), rect('t2', 60, 320, 400, 1)],
  };
  const innerTable = {
    id: 'table:inner',
    kind: 'table',
    x: 200,
    y: 140,
    w: 120,
    h: 80,
    members: [rect('t3', 200, 140, 120, 1)],
  };

  // Click open interior inside outerTable (outside innerTable)
  const hitOuter = findGraphicClusterAt([], [outerTable, innerTable], [100, 150], PAGE);
  assert.equal(hitOuter?.kind, 'table');
  assert.equal(hitOuter?.table.id, 'table:outer');
  assert.deepEqual(hitOuter?.bounds, { x: 60, y: 100, w: 400, h: 220 });

  // Click open interior inside innerTable
  const hitInner = findGraphicClusterAt([], [outerTable, innerTable], [250, 180], PAGE);
  assert.equal(hitInner?.kind, 'table');
  assert.equal(hitInner?.table.id, 'table:inner');
});

test('clusters connected and nearby vector paths plus enclosed elements into one whole graphic', () => {
  const frame = rect('v:frame', 80, 100, 260, 160, 1);
  const bar1 = rect('v:bar1', 110, 180, 30, 60, 2);
  const bar2 = rect('v:bar2', 160, 140, 30, 100, 3);
  const arrow = rect('v:arrow', 345, 160, 25, 10, 4); // gap 5 <= 8 from frame right=340
  const dotInside = { ...rect('v:dot', 260, 120, 6, 6, 5) }; // inside frame bounds

  const distantShape = rect('v:other', 450, 500, 80, 60, 6);

  const hit = findGraphicClusterAt([frame, bar1, bar2, arrow, dotInside, distantShape], [], [175, 190], PAGE);
  assert.equal(hit?.kind, 'vector');
  assert.deepEqual(hit?.items.map(g => g.id), ['v:frame', 'v:bar1', 'v:bar2', 'v:arrow', 'v:dot']);
  assert.deepEqual(hit?.bounds, { x: 80, y: 100, w: 290, h: 160 });
});

test('full-page background rect and horizontal divider rules do not merge unrelated figures', () => {
  const backdrop = rect('v:bg', 0, 0, 612, 792, 0);
  const headerRule = rect('v:rule', 36, 72, 540, 1, 1);
  const figA1 = rect('v:a1', 60, 100, 80, 60, 2);
  const figA2 = rect('v:a2', 144, 110, 40, 40, 3); // gap 4 <= 8 from figA1
  const figB = rect('v:b', 60, 300, 100, 80, 4);

  const hitA = findGraphicClusterAt([backdrop, headerRule, figA1, figA2, figB], [], [90, 130], PAGE);
  assert.equal(hitA?.kind, 'vector');
  assert.deepEqual(hitA?.items.map(g => g.id), ['v:a1', 'v:a2']);

  // Empty background click should not select page backdrop or distant figures
  const miss = findGraphicClusterAt([backdrop, headerRule, figA1, figA2, figB], [], [400, 600], PAGE);
  assert.equal(miss, null);
});

test('does not hijack prose text sitting over a single thin underline', () => {
  const underline = rect('v:ul', 100, 210, 80, 1.5, 1);
  const miss = findGraphicClusterAt([underline], [], [130, 206], PAGE, { onText: true });
  assert.equal(miss, null);

  // Clicking on prose inside a real box/shape (height > 3) still captures the shape
  const box = rect('v:box', 100, 190, 120, 36, 2);
  const hitBox = findGraphicClusterAt([box], [], [130, 206], PAGE, { onText: true });
  assert.equal(hitBox?.kind, 'vector');
  assert.deepEqual(hitBox?.items.map(g => g.id), ['v:box']);
});

test('excludes table border vectors from standalone vector clustering', () => {
  const tableBorder = rect('v:tb', 60, 100, 200, 1, 1);
  const table = { id: 'table:1', kind: 'table', x: 60, y: 100, w: 200, h: 100, members: [tableBorder] };
  const nearbyArrow = rect('v:arrow', 265, 120, 30, 12, 2);

  // Clicking the arrow outside table shouldn't pull in tableBorder
  const hitArrow = findGraphicClusterAt([tableBorder, nearbyArrow], [table], [280, 126], PAGE);
  assert.equal(hitArrow?.kind, 'vector');
  assert.deepEqual(hitArrow?.items.map(g => g.id), ['v:arrow']);
});

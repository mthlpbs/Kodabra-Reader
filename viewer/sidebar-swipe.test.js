import test from 'node:test';
import assert from 'node:assert/strict';
import { createSidebarSwipe } from './sidebar-swipe.js';

test('small trackpad deltas accumulate and momentum does not skip tabs', () => {
  const swipe = createSidebarSwipe();
  const steps = [6, 8, 9, 18, 24, 20, 13, 9, 6, 3, 1];
  assert.deepEqual(steps.map((dx, i) => swipe(dx, i * 16)).filter(Boolean), [1]);
});

test('a reversal or renewed push can change sections before momentum ends', () => {
  const swipe = createSidebarSwipe();
  const steps = [30, 12, 4, 10, 16, -8, -15];
  assert.deepEqual(steps.map((dx, i) => swipe(dx, i * 16)), [1, 0, 0, 0, 1, 0, -1]);
});

test('isolated tiny motions do not build up across gestures', () => {
  const swipe = createSidebarSwipe();
  assert.equal(swipe(15, 0), 0);
  assert.equal(swipe(15, 200), 0);
  assert.equal(swipe(8, 220), 1);
  assert.equal(swipe(35, 340), 1);
});

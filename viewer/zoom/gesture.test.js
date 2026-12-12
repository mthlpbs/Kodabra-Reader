import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wheelZoom, easedZoom } from './gesture.js';

test('pinches follow fine deltas and opposite gestures restore the starting zoom', () => {
  const zoom = deltaY => wheelZoom({ deltaMode: 0, deltaY }, 600);
  assert.equal(zoom(-3).continuous, true);
  assert.equal(zoom(-3).factor, Math.exp(.03));
  assert.equal(zoom(-100).continuous, false);
  for (const delta of [3, 20, 100, 300]) {
    assert.ok(Math.abs(zoom(delta).factor * zoom(-delta).factor - 1) < 1e-12);
  }
});

test('line and page wheel events are bounded and eased in both directions', () => {
  for (const deltaMode of [1, 2]) {
    for (const deltaY of [-3, 3]) {
      const { factor, continuous } = wheelZoom({ deltaMode, deltaY }, 600);
      assert.equal(continuous, false);
      assert.equal(factor, deltaY < 0 ? 1.25 : .8);
      assert.equal(easedZoom(1, factor, 0), 1);
      assert.equal(easedZoom(1, factor, 1), factor);
      const mid = easedZoom(1, factor, .5);
      assert.ok(mid > Math.min(1, factor) && mid < Math.max(1, factor));
    }
  }
});

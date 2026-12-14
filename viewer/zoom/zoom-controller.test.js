import { easedZoom } from './gesture.js';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ZOOM_PRESETS,
  MIN_ZOOM,
  MAX_ZOOM,
  EASE_DURATION_MS,
  SETTLE_DELAY_MS,
  sanitizeZoom,
  isSameZoom,
  stepPreset,
  computeFitZoom,
  isTinyPane,
  formatZoomPercent,
  ZoomController,
} from './zoom-controller.js';

function createFakeScheduler() {
  let time = 1000;
  let nextId = 1;
  const frames = new Map();
  const timers = new Map();

  return {
    get nowMs() { return time; },
    now: () => time,
    scheduleFrame: (fn) => {
      const id = nextId++;
      frames.set(id, { fn, at: time + 16 });
      return id;
    },
    cancelFrame: (id) => { frames.delete(id); },
    scheduleTimeout: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, at: time + ms });
      return id;
    },
    cancelTimeout: (id) => { timers.delete(id); },
    advanceBy(ms) {
      const target = time + ms;
      while (true) {
        let nextAt = Infinity;
        let kind = null;
        let nextKey = null;
        for (const [id, entry] of frames) {
          if (entry.at <= target && entry.at < nextAt) {
            nextAt = entry.at; kind = 'frame'; nextKey = id;
          }
        }
        for (const [id, entry] of timers) {
          if (entry.at <= target && entry.at < nextAt) {
            nextAt = entry.at; kind = 'timer'; nextKey = id;
          }
        }
        if (kind === null) break;
        time = nextAt;
        if (kind === 'frame') {
          const entry = frames.get(nextKey);
          frames.delete(nextKey);
          entry.fn(time);
        } else {
          const entry = timers.get(nextKey);
          timers.delete(nextKey);
          entry.fn();
        }
      }
      time = target;
    },
  };
}

describe('ZoomController & helpers', () => {
  it('eases book pinches from the visible scale and settles once after a reversal', () => {
    const sched = createFakeScheduler();
    const settled = [];
    const ctrl = new ZoomController({ ...sched, interpolate: easedZoom, pinchDuration: 85,
      onSettle: snap => settled.push(snap.rendered) });
    ctrl.pinch(1.25);
    assert.equal(ctrl.current, 1);
    sched.advanceBy(32);
    const midway = ctrl.current;
    assert.equal(midway, easedZoom(1, 1.25, 32 / 85));
    ctrl.pinch(0.8);
    assert.equal(ctrl.current, midway);
    sched.advanceBy(32);
    assert.ok(ctrl.current < midway && ctrl.current > 1);
    sched.advanceBy(SETTLE_DELAY_MS);
    assert.deepEqual(settled, [1]);
    assert.equal(ctrl.current, 1);
  });

  it('steps climb to the next preset, walk the whole ladder, and stop at 25% and 500%', () => {
    const sched = createFakeScheduler();
    const ctrl = new ZoomController({ initialZoom: 0.25, reducedMotion: true, ...sched });

    const visitedUp = [ctrl.target];
    while (ctrl.stepIn({ x: 400, y: 300 })) {
      visitedUp.push(ctrl.target);
    }
    assert.deepEqual(visitedUp, [...ZOOM_PRESETS]);
    assert.equal(ctrl.target, MAX_ZOOM);
    // Stepping past 500% does nothing
    assert.equal(ctrl.stepIn({ x: 400, y: 300 }), false);
    assert.equal(ctrl.target, MAX_ZOOM);

    const visitedDown = [ctrl.target];
    while (ctrl.stepOut({ x: 400, y: 300 })) {
      visitedDown.push(ctrl.target);
    }
    assert.deepEqual(visitedDown, [...ZOOM_PRESETS].reverse());
    assert.equal(ctrl.target, MIN_ZOOM);
    // Stepping past 25% does nothing
    assert.equal(ctrl.stepOut({ x: 400, y: 300 }), false);
    assert.equal(ctrl.target, MIN_ZOOM);
  });

  it('treats values within 0.5% as the same zoom when stepping', () => {
    assert.equal(isSameZoom(0.33, 1 / 3), true);
    assert.equal(isSameZoom(1.0, 1.004), true);
    assert.equal(isSameZoom(1.0, 1.006), false);

    // Starting at 33.3% (within 0.5% of 33%), stepping up goes to 50%, not 33%
    assert.equal(stepPreset(1 / 3, 1), 0.5);
    assert.equal(stepPreset(0.996, -1), 0.9);
  });

  it('fit page takes the tighter side (612x792 page in 612x396 room fits at 50%)', () => {
    const room = { width: 612, height: 396 };
    const page = { width: 612, height: 792 };

    assert.equal(computeFitZoom('page', room, page), 0.5);
    assert.equal(computeFitZoom('width', room, page), 1.0);
    // Reflowable EPUB fit resolves to pane scale (1.0)
    assert.equal(computeFitZoom('page', room, page, { isReflowable: true }), 1.0);
    assert.equal(computeFitZoom('width', room, page, { isReflowable: true }), 1.0);
  });

  it('clamps fits to [25%, 500%], remembers fitPage, and sanitizes NaN / Infinity to 25%', () => {
    // Huge room -> clamped to 500%
    assert.equal(computeFitZoom('page', { width: 10000, height: 10000 }, { width: 500, height: 500 }), MAX_ZOOM);
    // Very narrow room -> clamped to 25%
    assert.equal(computeFitZoom('width', { width: 100, height: 500 }, { width: 2000, height: 1000 }), MIN_ZOOM);

    // NaN / Infinity never reach layout
    assert.equal(sanitizeZoom(Number.NaN), MIN_ZOOM);
    assert.equal(sanitizeZoom(Number.POSITIVE_INFINITY), MIN_ZOOM);
    assert.equal(sanitizeZoom(Number.NEGATIVE_INFINITY), MIN_ZOOM);
    assert.equal(sanitizeZoom(undefined), MIN_ZOOM);
    assert.equal(formatZoomPercent(Number.NaN), '25%');

    const sched = createFakeScheduler();
    const ctrl = new ZoomController({ initialZoom: Number.NaN, ...sched });
    assert.equal(ctrl.target, MIN_ZOOM);
    assert.equal(ctrl.current, MIN_ZOOM);
    assert.equal(ctrl.rendered, MIN_ZOOM);

    ctrl.setZoom(Number.NaN);
    assert.equal(Number.isFinite(ctrl.target), true);
    assert.equal(ctrl.target, MIN_ZOOM);

    ctrl.setFit('page', { width: 612, height: 396 }, { width: 612, height: 792 }, { pageRef: { ch: 2, page: 4 }, immediate: true });
    assert.equal(ctrl.target, 0.5);
    assert.equal(ctrl.fitMode, 'page');
    assert.deepEqual(ctrl.fitPage, { ch: 2, page: 4 });
  });

  it('holds current zoom while pane is tiny (< 64 px on shortest side)', () => {
    assert.equal(isTinyPane({ width: 63, height: 400 }), true);
    assert.equal(isTinyPane({ width: 400, height: 63 }), true);
    assert.equal(isTinyPane({ width: 64, height: 64 }), false);

    const sched = createFakeScheduler();
    const ctrl = new ZoomController({ initialZoom: 1.5, ...sched });
    const changed = ctrl.setFit('page', { width: 50, height: 600 }, { width: 612, height: 792 });
    assert.equal(changed, false);
    assert.equal(ctrl.target, 1.5);
    assert.equal(ctrl.remeasureFit({ width: 40, height: 400 }, { width: 612, height: 792 }), false);
    assert.equal(ctrl.target, 1.5);
  });

  it('step eases linearly over 120 ms (halfway at 60 ms), leaves fit mode, and displays non-flickering target %', () => {
    const sched = createFakeScheduler();
    let settles = 0;
    const ctrl = new ZoomController({
      initialZoom: 1,
      fitMode: 'width',
      fitPage: { ch: 0, page: 1 },
      onSettle: () => { settles++; },
      ...sched,
    });

    const center = { x: 500, y: 400 };
    assert.equal(ctrl.stepIn(center), true);

    // Leaves fit mode immediately and shows target "125%" without flickering
    assert.equal(ctrl.fitMode, 'none');
    assert.equal(ctrl.fitPage, null);
    assert.equal(ctrl.target, 1.25);
    assert.equal(ctrl.displayPercent, '125%');
    assert.deepEqual(ctrl.pivot, center);
    assert.equal(ctrl.phase, 'easing');
    assert.equal(settles, 0);

    // Halfway through 120 ms ease (at 60 ms)
    sched.advanceBy(EASE_DURATION_MS / 2);
    ctrl.tick(sched.now());
    assert.ok(Math.abs(ctrl.current - 1.125) < 1e-6, `Expected 1.125 at 60ms, got ${ctrl.current}`);
    assert.equal(ctrl.displayPercent, '125%');
    assert.equal(ctrl.rendered, 1);
    assert.equal(settles, 0);

    // Finish ease at 120 ms, still waiting for 180 ms settle
    sched.advanceBy(EASE_DURATION_MS / 2);
    ctrl.tick(sched.now());
    assert.equal(ctrl.current, 1.25);
    assert.equal(settles, 0);

    // Settles at 180 ms after step input
    sched.advanceBy(SETTLE_DELAY_MS - EASE_DURATION_MS);
    assert.equal(settles, 1);
    assert.equal(ctrl.phase, 'idle');
    assert.equal(ctrl.rendered, 1.25);
    assert.equal(ctrl.previewScale, 1);
  });

  it('respects reduced-motion by skipping the ease and jumping straight to target', () => {
    const sched = createFakeScheduler();
    let settles = 0;
    const ctrl = new ZoomController({
      initialZoom: 1,
      reducedMotion: true,
      onSettle: () => { settles++; },
      ...sched,
    });

    ctrl.stepIn({ x: 300, y: 300 });
    assert.equal(ctrl.current, 1.25);
    assert.equal(ctrl.rendered, 1.25);
    assert.equal(ctrl.phase, 'idle');
    assert.equal(settles, 1);
  });

  it('pinch stretches first and only renders sharp after the 180 ms settle delay', () => {
    const sched = createFakeScheduler();
    let settles = 0;
    const updates = [];
    const ctrl = new ZoomController({
      initialZoom: 1,
      fitMode: 'page',
      onUpdate: (s) => updates.push(s),
      onSettle: () => { settles++; },
      ...sched,
    });

    const pointer = { x: 240, y: 180 };
    ctrl.pinch(1.2, pointer);
    assert.equal(ctrl.fitMode, 'none');
    assert.equal(ctrl.phase, 'pinching');
    assert.deepEqual(ctrl.pivot, pointer);
    assert.ok(Math.abs(ctrl.current - 1.2) < 1e-9);
    assert.equal(ctrl.rendered, 1);
    assert.ok(Math.abs(ctrl.previewScale - 1.2) < 1e-9);
    assert.equal(settles, 0);

    // Advance 100 ms (before 180 ms settle), pinch again -> resets settle delay
    sched.advanceBy(100);
    assert.equal(settles, 0);
    ctrl.pinch(1.25, { x: 245, y: 185 });
    assert.ok(Math.abs(ctrl.current - 1.5) < 1e-9);
    assert.equal(ctrl.rendered, 1);
    assert.equal(settles, 0);

    // Another 100 ms -> still stretching, not settled yet
    sched.advanceBy(100);
    assert.equal(settles, 0);
    assert.equal(ctrl.rendered, 1);

    // Remaining 80 ms -> 180 ms quiet elapsed -> settles sharp
    sched.advanceBy(80);
    assert.equal(settles, 1);
    assert.equal(ctrl.phase, 'idle');
    assert.ok(Math.abs(ctrl.rendered - 1.5) < 1e-9);
    assert.equal(ctrl.previewScale, 1);
    assert.ok(updates.length >= 3);
  });

  it('default scheduleFrame uses controller clock domain so frame 1 does not stall', () => {
    let clock = 50000;
    let capturedFn = null;
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (fn) => {
      capturedFn = fn;
      return 1;
    };
    try {
      const ctrl = new ZoomController({
        initialZoom: 1,
        now: () => clock,
      });
      ctrl.stepIn({ x: 400, y: 300 });
      assert.equal(ctrl.phase, 'easing');
      clock = 50060; // 60 ms into 120 ms ease
      // Even if host rAF passes a completely different timestamp (e.g. 16ms), controller uses its own clock
      capturedFn(16);
      assert.ok(Math.abs(ctrl.current - 1.125) < 1e-6, `Expected 1.125 at 60ms, got ${ctrl.current}`);
      ctrl.destroy();
    } finally {
      if (origRaf === undefined) delete globalThis.requestAnimationFrame;
      else globalThis.requestAnimationFrame = origRaf;
    }
  });
});

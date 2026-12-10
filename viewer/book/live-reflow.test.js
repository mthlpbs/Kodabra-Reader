import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  LiveReflowGovernor,
  LIVE_LAYOUT_BUDGET_MS,
  LIVE_FRAME_BUDGET_MS,
  LIVE_ZOOM_HYSTERESIS,
} from './live-reflow.js';

const smooth = { layoutMs: 6, frameMs: 16.7 };
const slowFrame = { layoutMs: 6, frameMs: LIVE_FRAME_BUDGET_MS + 10 };

describe('LiveReflowGovernor', () => {
  it('keeps reflowing live while frames stay within budget', () => {
    const g = new LiveReflowGovernor();
    g.start(0);
    for (let i = 0; i < 30; i++) assert.equal(g.record(1, smooth), true);
    assert.equal(g.limitFor(0), null);
  });

  it('counts paint time: slow full frames trip it even when layout itself is fast', () => {
    const g = new LiveReflowGovernor();
    g.start(0);
    assert.equal(g.record(0.25, slowFrame), true); // one slow frame is tolerated
    assert.equal(g.record(0.25, slowFrame), false); // two in a row: too slow at 25%
    assert.equal(g.limitFor(0), 0.25);
  });

  it('a recovered frame resets the slow counter', () => {
    const g = new LiveReflowGovernor();
    g.start(0);
    g.record(0.5, slowFrame);
    g.record(0.5, smooth);
    assert.equal(g.record(0.5, slowFrame), true);
    assert.equal(g.limitFor(0), null);
  });

  it('one very slow frame (layout or full frame) trips it immediately', () => {
    const g = new LiveReflowGovernor();
    g.start(0);
    assert.equal(g.record(0.33, { layoutMs: LIVE_LAYOUT_BUDGET_MS * 4, frameMs: 16 }), false);
    g.start(1);
    assert.equal(g.record(0.33, { layoutMs: 2, frameMs: LIVE_FRAME_BUDGET_MS * 4 }), false);
  });

  it('slowness at 25% does not stop live reflow when zooming back in (not stuck)', () => {
    const g = new LiveReflowGovernor();
    g.start(7);
    g.record(0.25, slowFrame);
    g.record(0.25, slowFrame);
    assert.equal(g.canReflow(0.25), false);
    // Next gesture zooms back in: only zooms close to 25% use the preview.
    g.start(7);
    assert.equal(g.canReflow(0.25 * LIVE_ZOOM_HYSTERESIS - 0.001), false);
    assert.equal(g.canReflow(0.33), true);
    assert.equal(g.canReflow(1), true);
    assert.equal(g.canReflow(5), true);
  });

  it('the threshold only ratchets up, and is per chapter', () => {
    const g = new LiveReflowGovernor();
    g.start(2);
    g.record(0.25, { frameMs: 500 });
    g.record(0.5, { frameMs: 500 });
    g.record(0.33, { frameMs: 500 });
    assert.equal(g.limitFor(2), 0.5);
    assert.equal(g.canReflow(0.25, 3), true);
  });

  it('reset() forgets thresholds', () => {
    const g = new LiveReflowGovernor();
    g.start(1);
    g.record(0.25, { frameMs: 1000 });
    g.reset();
    assert.equal(g.canReflow(0.25, 1), true);
  });
});

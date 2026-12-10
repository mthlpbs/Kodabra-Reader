// Decides, frame by frame, whether a zoom gesture can keep re-laying out text live,
// or whether it should show a stretched preview until the zoom settles.
//
// Cost depends on the zoom: at low zoom the layout page is many times the pane, so one
// page holds and paints far more text. So slowness is remembered per chapter as a zoom
// threshold ("too slow at or below this zoom"), never as "this whole chapter is slow".
// Pure and DOM-free so it can be unit tested.

export const LIVE_LAYOUT_BUDGET_MS = 20; // time spent laying out inside our frame callback
export const LIVE_FRAME_BUDGET_MS = 34; // whole frame incl. paint; more than this misses a vsync at 60 Hz
export const LIVE_ZOOM_HYSTERESIS = 1.12; // resume live reflow 12% above the slow zoom

export class LiveReflowGovernor {
  constructor({
    layoutBudgetMs = LIVE_LAYOUT_BUDGET_MS,
    frameBudgetMs = LIVE_FRAME_BUDGET_MS,
    maxSlowFrames = 2,
    hysteresis = LIVE_ZOOM_HYSTERESIS,
  } = {}) {
    this.layoutBudgetMs = layoutBudgetMs;
    this.frameBudgetMs = frameBudgetMs;
    this.maxSlowFrames = maxSlowFrames;
    this.hysteresis = hysteresis;
    this.slowAtOrBelow = new Map(); // key -> highest zoom known to be too slow
    this.key = null;
    this.slow = 0;
  }

  /** Begin a gesture on chapter `key`. */
  start(key) {
    this.key = key;
    this.slow = 0;
  }

  /** May this frame re-lay out text live at `zoom`? */
  canReflow(zoom, key = this.key) {
    const limit = this.slowAtOrBelow.get(key);
    if (limit == null || !Number.isFinite(zoom)) return true;
    return zoom >= limit * this.hysteresis;
  }

  /** Zoom at or below which this chapter falls back to a stretched preview, or null. */
  limitFor(key = this.key) {
    return this.slowAtOrBelow.get(key) ?? null;
  }

  /**
   * Record one live frame. `layoutMs` is the layout time we measured; `frameMs` is the
   * full frame interval (including paint). Returns whether live reflow may continue at `zoom`.
   */
  record(zoom, { layoutMs = 0, frameMs = 0 } = {}, key = this.key) {
    const l = Number.isFinite(layoutMs) ? layoutMs : 0;
    const f = Number.isFinite(frameMs) ? frameMs : 0;
    const verySlow = l > this.layoutBudgetMs * 3 || f > this.frameBudgetMs * 3;
    const slow = l > this.layoutBudgetMs || f > this.frameBudgetMs;
    if (verySlow) {
      this._markSlow(key, zoom);
    } else if (slow) {
      this.slow += 1;
      if (this.slow >= this.maxSlowFrames) this._markSlow(key, zoom);
    } else {
      this.slow = 0;
    }
    return this.canReflow(zoom, key);
  }

  /** Forget everything, e.g. after a text-size or font change. */
  reset() {
    this.slowAtOrBelow.clear();
    this.slow = 0;
  }

  _markSlow(key, zoom) {
    this.slow = 0;
    if (!Number.isFinite(zoom)) return;
    const prev = this.slowAtOrBelow.get(key) ?? 0;
    this.slowAtOrBelow.set(key, Math.max(prev, zoom));
  }
}

// Modular zoom state machine (target, fit, ease, settle, pivot) — pure, DOM-free ES module.

export const ZOOM_PRESETS = Object.freeze([
  0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5,
]);

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 5;
export const ZOOM_EPSILON = 0.005; // 0.5%
export const EASE_DURATION_MS = 120;
export const SETTLE_DELAY_MS = 180;
export const MIN_PANE_SIDE_PX = 64;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * Sanitize and clamp any zoom value to [MIN_ZOOM, MAX_ZOOM].
 * NaN, ±Infinity, or non-numeric values become MIN_ZOOM (25%).
 */
export function sanitizeZoom(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return MIN_ZOOM;
  return clamp(value, MIN_ZOOM, MAX_ZOOM);
}

/**
 * Values within 0.5% (0.005) of each other are treated as the same zoom.
 */
export function isSameZoom(a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) <= ZOOM_EPSILON;
}

/**
 * Step along ZOOM_PRESETS in the given direction (>0 in, <0 out).
 * Returns null if stepping past either end (25% or 500%).
 */
export function stepPreset(current, direction) {
  const z = sanitizeZoom(current);
  if (direction > 0) {
    for (const preset of ZOOM_PRESETS) {
      if (preset > z + ZOOM_EPSILON) return preset;
    }
    return null;
  }
  if (direction < 0) {
    for (let i = ZOOM_PRESETS.length - 1; i >= 0; i--) {
      if (ZOOM_PRESETS[i] < z - ZOOM_EPSILON) return ZOOM_PRESETS[i];
    }
    return null;
  }
  return null;
}

/**
 * True when the pane is too small to measure a zoom (< 64 px on its shortest side).
 */
export function isTinyPane(room) {
  if (!room || !Number.isFinite(room.width) || !Number.isFinite(room.height)) return true;
  if (room.width <= 0 || room.height <= 0) return true;
  return Math.min(room.width, room.height) < MIN_PANE_SIDE_PX;
}

/**
 * Compute zoom factor for a fit mode ('width' or 'page').
 * Returns null when fitMode is invalid or the pane is tiny (< 64 px).
 * For reflowable EPUBs, fit modes resolve to 1 (pane's own scale).
 * For fixed-size pages (PDF / fixed-layout EPUB), computes ratio against room.
 */
export function computeFitZoom(
  fitMode,
  room,
  page,
  { spreadCount = 1, spreadGap = 0, isReflowable = false } = {},
) {
  if (fitMode !== 'width' && fitMode !== 'page') return null;
  if (isTinyPane(room)) return null;
  if (isReflowable) return 1;

  if (!page || !Number.isFinite(page.width) || !Number.isFinite(page.height) || page.width <= 0 || page.height <= 0) {
    return MIN_ZOOM;
  }
  const cols = Number.isFinite(spreadCount) && spreadCount > 0 ? spreadCount : 1;
  const gap = cols > 1 && Number.isFinite(spreadGap) ? Math.max(0, spreadGap) : 0;
  const totalW = page.width * cols + gap;
  const wRatio = room.width / totalW;
  const hRatio = room.height / page.height;
  const raw = fitMode === 'width' ? wRatio : Math.min(wRatio, hRatio);
  return sanitizeZoom(raw);
}

/**
 * Whole-number percentage string for UI display (e.g. "125%").
 */
export function formatZoomPercent(value) {
  return Math.round(sanitizeZoom(value) * 100) + '%';
}

export class ZoomController {
  constructor(options = {}) {
    this._now = options.now || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this._scheduleFrame = options.scheduleFrame || ((fn) => {
      if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(() => fn(this._now()));
      return setTimeout(() => fn(this._now()), 16);
    });
    this._cancelFrame = options.cancelFrame || ((id) => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
      else clearTimeout(id);
    });
    this._scheduleTimeout = options.scheduleTimeout || ((fn, ms) => setTimeout(fn, ms));
    this._cancelTimeout = options.cancelTimeout || ((id) => clearTimeout(id));
    this.interpolate = options.interpolate ?? ((from, to, t) => from + (to - from) * t);
    this.pinchDuration = options.pinchDuration ?? 0;
    this.easeDuration = options.easeDuration ?? EASE_DURATION_MS;
    this.onUpdate = options.onUpdate || null;
    this.onSettle = options.onSettle || null;

    this.rendered = sanitizeZoom(options.initialZoom ?? 1);
    this.current = this.rendered;
    this.target = this.rendered;
    this.fitMode = options.fitMode === 'width' || options.fitMode === 'page' ? options.fitMode : 'none';
    this.fitPage = options.fitPage ?? null;
    this.phase = 'idle'; // 'idle' | 'easing' | 'pinching' | 'settling'
    this.pivot = null;
    this.reducedMotion = Boolean(options.reducedMotion);

    this._ease = null; // { from, to, start, duration }
    this._rafId = 0;
    this._settleTimerId = 0;
    this._settleAt = 0;
  }

  get displayPercent() {
    return formatZoomPercent(this.target);
  }

  get previewScale() {
    return this.rendered > 0 ? this.current / this.rendered : 1;
  }

  get isZooming() {
    return this.phase !== 'idle';
  }

  snapshot() {
    return {
      rendered: this.rendered,
      current: this.current,
      target: this.target,
      fitMode: this.fitMode,
      fitPage: this.fitPage,
      phase: this.phase,
      pivot: this.pivot,
      reducedMotion: this.reducedMotion,
      displayPercent: this.displayPercent,
      previewScale: this.previewScale,
      isZooming: this.isZooming,
    };
  }

  setReducedMotion(flag) {
    this.reducedMotion = Boolean(flag);
  }

  /**
   * Synchronize zoom state directly without firing settle callbacks.
   */
  sync(zoom, { fitMode, fitPage } = {}) {
    this._cancelPending();
    const z = sanitizeZoom(zoom);
    this.rendered = z;
    this.current = z;
    this.target = z;
    if (fitMode !== undefined) {
      this.fitMode = fitMode === 'width' || fitMode === 'page' ? fitMode : 'none';
    }
    if (fitPage !== undefined) {
      this.fitPage = this.fitMode === 'none' ? null : fitPage;
    } else if (this.fitMode === 'none') {
      this.fitPage = null;
    }
    this.phase = 'idle';
    this.pivot = null;
    return this.snapshot();
  }

  stepIn(centerPivot = null) {
    return this._step(1, centerPivot);
  }

  stepOut(centerPivot = null) {
    return this._step(-1, centerPivot);
  }

  _step(direction, centerPivot = null) {
    const next = stepPreset(this.target, direction);
    if (next == null) return false;
    this.fitMode = 'none';
    this.fitPage = null;
    this._transitionTo(next, centerPivot, { immediate: false });
    return true;
  }

  setZoom(value, pivot = null, { immediate = false } = {}) {
    const next = sanitizeZoom(value);
    this.fitMode = 'none';
    this.fitPage = null;
    if (isSameZoom(next, this.target) && this.phase === 'idle') return false;
    this._transitionTo(next, pivot, { immediate });
    return true;
  }

  /**
   * Multiplicative pinch / Ctrl+wheel zoom pivoted on pointer coordinates.
   * By default stretches immediately and schedules sharp settle 180 ms after input stops.
   */
  pinch(factor, pointerPivot = null) {
    if (typeof factor !== 'number' || !Number.isFinite(factor) || factor <= 0) return false;
    const next = sanitizeZoom(this.target * factor);
    this.fitMode = 'none';
    this.fitPage = null;
    if (this.pinchDuration > 0) {
      this._transitionTo(next, pointerPivot ?? this.pivot, { duration: this.pinchDuration });
      return true;
    }
    if (this._rafId) {
      this._cancelFrame(this._rafId);
      this._rafId = 0;
    }
    this._ease = null;
    this.target = next;
    this.current = next;
    this.pivot = pointerPivot ?? this.pivot;
    this.phase = 'pinching';
    this._scheduleSettle();
    this._emitUpdate();
    return true;
  }

  /**
   * Enter a fit mode ('width' or 'page') and remember the page it was measured on.
   * Holds current zoom if the pane is tiny (< 64 px).
   */
  setFit(mode, room, page, opts = {}) {
    if (mode !== 'width' && mode !== 'page') return false;
    const prevFit = this.fitMode;
    this.fitMode = mode;
    this.fitPage = opts.pageRef !== undefined ? opts.pageRef : this.fitPage;

    const computed = computeFitZoom(mode, room, page, opts);
    if (computed == null) {
      // Pane is tiny (< 64 px): hold current zoom until room returns.
      if (prevFit !== this.fitMode) this._emitUpdate();
      return false;
    }
    if (isSameZoom(computed, this.target) && this.phase === 'idle') {
      if (prevFit !== this.fitMode) this._emitUpdate();
      return false;
    }
    this._transitionTo(computed, opts.pivot ?? null, { immediate: Boolean(opts.immediate) });
    return true;
  }

  /**
   * Re-evaluate active fit mode after a pane resize.
   * Returns false if not in fit mode or pane is tiny (< 64 px).
   */
  remeasureFit(room, page, opts = {}) {
    if (this.fitMode !== 'width' && this.fitMode !== 'page') return false;
    const computed = computeFitZoom(this.fitMode, room, page, opts);
    if (computed == null) return false;
    if (isSameZoom(computed, this.target) && this.phase === 'idle') return false;
    this._transitionTo(computed, opts.pivot ?? null, { immediate: Boolean(opts.immediate) });
    return true;
  }

  _transitionTo(nextTarget, pivot, { immediate = false, duration } = {}) {
    const clampedTarget = sanitizeZoom(nextTarget);
    this.target = clampedTarget;
    this.pivot = pivot;

    if (immediate || this.reducedMotion) {
      this._cancelPending();
      this.current = clampedTarget;
      this.rendered = clampedTarget;
      this.phase = 'idle';
      this._emitUpdate();
      this._emitSettle();
      return;
    }

    const now = this._now();
    this._ease = {
      from: this.current,
      to: clampedTarget,
      start: now,
      duration: duration ?? this.easeDuration,
    };
    this.phase = 'easing';
    this._scheduleSettle(now);
    this._emitUpdate();
    this._ensureFrame();
  }

  _ensureFrame() {
    if (this._rafId) return;
    this._rafId = this._scheduleFrame((ts) => {
      this._rafId = 0;
      this.tick(typeof ts === 'number' && Number.isFinite(ts) ? ts : this._now());
    });
  }

  _scheduleSettle(now = this._now()) {
    if (this._settleTimerId) {
      this._cancelTimeout(this._settleTimerId);
      this._settleTimerId = 0;
    }
    this._settleAt = now + SETTLE_DELAY_MS;
    this._settleTimerId = this._scheduleTimeout(() => {
      this._settleTimerId = 0;
      this.flushSettle();
    }, SETTLE_DELAY_MS);
  }

  tick(timestamp = this._now()) {
    if (this.phase === 'idle') return this.snapshot();

    if (this._ease) {
      const elapsed = Math.max(0, timestamp - this._ease.start);
      const progress = clamp(elapsed / this._ease.duration, 0, 1);
      this.current = this.interpolate(this._ease.from, this._ease.to, progress);
      if (progress >= 1) {
        this.current = this._ease.to;
        this._ease = null;
        this.phase = 'settling';
      } else {
        this._ensureFrame();
      }
      this._emitUpdate();
    }

    if (this._settleAt > 0 && timestamp >= this._settleAt && !this._ease) {
      this.flushSettle();
    }
    return this.snapshot();
  }

  flushSettle() {
    if (this.phase === 'idle' && isSameZoom(this.rendered, this.target) && this.rendered === this.target) {
      return this.snapshot();
    }
    this._cancelPending();
    this.current = this.target;
    this.rendered = this.target;
    this.phase = 'idle';
    const snap = this.snapshot();
    this._emitUpdate();
    this._emitSettle();
    return snap;
  }

  _cancelPending() {
    if (this._rafId) {
      this._cancelFrame(this._rafId);
      this._rafId = 0;
    }
    if (this._settleTimerId) {
      this._cancelTimeout(this._settleTimerId);
      this._settleTimerId = 0;
    }
    this._ease = null;
    this._settleAt = 0;
  }

  _emitUpdate() {
    if (typeof this.onUpdate === 'function') this.onUpdate(this.snapshot());
  }

  _emitSettle() {
    if (typeof this.onSettle === 'function') this.onSettle(this.snapshot());
  }

  destroy() {
    this._cancelPending();
  }
}

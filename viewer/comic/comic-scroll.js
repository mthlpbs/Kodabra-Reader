// Pure layout and viewport helpers for comic vertical scroll & thumbnail strip.

/**
 * Find the first page slot whose bottom edge extends below `thresholdTop`.
 * Uses O(log N) binary search assuming `slots` are vertically ordered.
 */
export function findVisiblePageIndex(slots, thresholdTop) {
  const n = slots?.length || 0;
  if (!n) return -1;
  let lo = 0;
  let hi = n - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = slots[mid];
    const bottom = s.bottom ?? (s.offsetTop + s.offsetHeight);
    if (bottom > thresholdTop) {
      ans = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return ans >= 0 ? ans : n - 1;
}

/**
 * Compute inclusive [start, end] index window around `center` clamped to `[0, total - 1]`.
 */
export function computeSlotWindow(center, total, radius = 10) {
  if (!total || total <= 0) return { start: 0, end: -1 };
  const c = Math.max(0, Math.min(total - 1, Math.trunc(center) || 0));
  const r = Math.max(0, Math.trunc(radius) || 0);
  return {
    start: Math.max(0, c - r),
    end: Math.min(total - 1, c + r),
  };
}

/**
 * Compute centered `scrollLeft` target for a thumbnail inside the horizontal strip, clamped to bounds.
 */
export function computeStripScrollLeft(stripWidth, stripScrollWidth, itemLeft, itemWidth) {
  const maxScroll = Math.max(0, (stripScrollWidth || 0) - (stripWidth || 0));
  if (maxScroll <= 0) return 0;
  const target = (itemLeft || 0) - ((stripWidth || 0) - (itemWidth || 0)) / 2;
  return Math.max(0, Math.min(maxScroll, target));
}

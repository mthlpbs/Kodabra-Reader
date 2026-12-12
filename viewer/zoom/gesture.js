// Follow small trackpad deltas directly. Ease discrete wheel notches like button presses.
export function wheelZoom(event, height) {
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1;
  const dy = event.deltaY * unit;
  const limit = Math.log(1.25);
  return {
    factor: Math.exp(Math.max(-limit, Math.min(limit, -dy / 100))),
    continuous: event.deltaMode === 0 && Math.abs(dy) < 32,
  };
}

export function easedZoom(from, target, progress) {
  return from * (target / from) ** (1 - (1 - progress) ** 3);
}

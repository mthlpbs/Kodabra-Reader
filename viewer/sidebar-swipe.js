// Track the end of a swipe by its falling deltas. A new push or reversal can
// start before the previous gesture's momentum has completely stopped.
export function createSidebarSwipe() {
  let last = -Infinity, direction = 0, distance = 0, fired = false;
  let peak = 0, tail = Infinity;
  return (dx, time) => {
    const sign = Math.sign(dx), speed = Math.abs(dx);
    if (!sign) return 0;
    const renewed = fired && tail < peak * .45 && speed >= Math.max(4, tail * 2);
    if (time - last > 90 || direction !== sign || renewed) {
      distance = peak = 0;
      tail = Infinity;
      fired = false;
      direction = sign;
    }
    last = time;
    peak = Math.max(peak, speed);
    if (fired) {
      tail = Math.min(tail, speed);
      return 0;
    }
    distance += speed;
    if (distance < 22) return 0;
    fired = true;
    return sign;
  };
}

export function installSidebarSwipe(sidebar) {
  installTabSwipe(sidebar, '.sb-tabs', '.sb-tab:enabled', '.sb-body');
}

export function installTabSwipe(container, barSelector, tabSelector, bodySelector) {
  let swipe, tabBar, animation;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  container.addEventListener('wheel', event => {
    if (event.ctrlKey || event.metaKey || event.defaultPrevented) return;
    const dx = event.deltaX || (event.shiftKey ? event.deltaY : 0);
    if (!dx || (!event.shiftKey && Math.abs(dx) <= Math.abs(event.deltaY))) return;
    const bar = container.querySelector(barSelector);
    if (!bar) return;
    if (bar !== tabBar) {
      tabBar = bar;
      swipe = createSidebarSwipe();
    }
    if (event.cancelable) event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? container.clientWidth : 1;
    const direction = swipe(dx * unit, event.timeStamp);
    if (!direction) return;
    const tabs = [...bar.querySelectorAll(tabSelector)].filter(b => b.getClientRects().length);
    const index = tabs.findIndex(b => b.classList.contains('on'));
    const next = tabs[index + direction];
    if (index < 0 || !next) return;
    animation?.cancel();
    next.click();
    // Ebook tabs swap entire panels, so animate the newly mounted body.
    const body = container.querySelector(bodySelector);
    if (!body || reduced.matches) return;
    animation = body.animate([
      { transform: `translateX(${direction * 28}px)`, opacity: .55 },
      { transform: 'translateX(0)', opacity: 1 },
    ], { duration: 190, easing: 'cubic-bezier(.2,.75,.25,1)' });
  }, { capture: true, passive: false });
}

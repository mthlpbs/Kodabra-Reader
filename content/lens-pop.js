// Google Lens sheet for ordinary websites. Remembers the last size shared with the reader.
(() => {
  if (window.KodabraLens) return;
  const KEY = 'lensPopupBox';
  const BALL_KEY = 'lensBallPos';
  const BALL = 36;
  const EASE = 'cubic-bezier(.22,1,.36,1)';
  const LENS = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
  const MINUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
  const CLOSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

  const CSS = `
  :host{all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none}
  .panel{pointer-events:auto;position:fixed;display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box;
    background:#f7f7f8;color:#1d1d1f;border:1px solid rgba(0,0,0,.12);border-radius:18px;
    box-shadow:0 18px 50px rgba(0,0,0,.28);font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}
  @media (prefers-color-scheme:dark){
    .panel{background:#2c2c2e;color:#f2f2f5;border-color:rgba(255,255,255,.12);box-shadow:0 18px 50px rgba(0,0,0,.55)}
  }
  @media (prefers-reduced-motion:no-preference){
    .panel{transition:width .34s ${EASE},height .34s ${EASE},left .34s ${EASE},top .34s ${EASE},border-radius .34s ${EASE}}
    .bar,iframe,.ball{transition:opacity .2s ease}
  }
  .panel.is-drag{transition:none}
  .bar{height:30px;flex:none;display:flex;align-items:center;gap:4px;padding:0 6px 0 10px;cursor:grab;touch-action:none;user-select:none;border-bottom:1px solid rgba(127,127,127,.25)}
  .bar:active{cursor:grabbing}
  .title{flex:1;font-weight:650;letter-spacing:-.01em}
  .ib{width:22px;height:22px;border:0;border-radius:6px;background:transparent;color:inherit;display:grid;place-items:center;cursor:pointer}
  .ib:hover{background:rgba(127,127,127,.16)}
  .ib svg{width:13px;height:13px}
  iframe{flex:1;min-height:0;width:100%;border:0;color-scheme:light dark;background:Canvas}
  .grip{position:absolute;z-index:6;touch-action:none}
  .e,.w{top:16px;bottom:16px;width:8px;cursor:ew-resize}
  .n,.s{left:16px;right:16px;height:8px;cursor:ns-resize}
  .ne,.sw,.nw,.se{width:16px;height:16px}
  .ne,.sw{cursor:nesw-resize}
  .nw,.se{cursor:nwse-resize}
  .n,.ne,.nw{top:0}.s,.se,.sw{bottom:0}.e,.ne,.se{right:0}.w,.nw,.sw{left:0}
  .ball{position:absolute;inset:0;z-index:8;border:0;background:transparent;color:inherit;display:grid;place-items:center;opacity:0;pointer-events:none;cursor:pointer}
  .ball svg{width:16px;height:16px}
  .panel.is-ball{border-radius:999px;cursor:pointer}
  .panel.is-ball .bar,.panel.is-ball iframe,.panel.is-ball .grip{opacity:0;pointer-events:none}
  .panel.is-ball .ball{opacity:1;pointer-events:auto}
  .status{position:absolute;inset:30px 0 0;display:flex;align-items:center;justify-content:center;background:#0c0c0e;color:#c8c8d0;font-weight:650}
  .status[hidden]{display:none !important}
  .panel.is-ball .status{opacity:0}
  `;

  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
  function validBox(b) {
    if (!b) return null;
    const box = { x: +b.x, y: +b.y, w: +b.w, h: +b.h };
    if (![box.x, box.y, box.w, box.h].every(Number.isFinite)) return null;
    if (box.w < 280 || box.h < 320) return null;
    return box;
  }
  function loadBox() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get([KEY, BALL_KEY], (v) => {
          const pos = v?.[BALL_KEY];
          if (pos && Number.isFinite(+pos.x) && Number.isFinite(+pos.y)) ballPos = { x: +pos.x, y: +pos.y };
          resolve(validBox(v?.[KEY]));
        });
      } catch { resolve(null); }
    });
  }
  function saveBox(box) {
    try { chrome.storage.local.set({ [KEY]: box }); } catch { /* storage can be unavailable on this page */ }
  }

  let host, panel, frame, saved = null, ballFrom = null, ballPos = null, listening = false;

  function ensure() {
    if (host?.isConnected) return;
    host = document.createElement('kodabra-lens');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${CSS}</style>
      <section class="panel" role="dialog" aria-label="Google Lens">
        <div class="bar"><span class="title">Google Lens</span>
          <button type="button" class="ib min" title="Minimize" aria-label="Minimize">${MINUS}</button>
          <button type="button" class="ib close" title="Close" aria-label="Close">${CLOSE}</button>
        </div>
        <iframe title="Google Lens" name="kodabra-search" referrerpolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-forms allow-same-origin allow-downloads"></iframe>
        <div class="status" hidden>Opening Google Lens…</div>
        <button type="button" class="ball" aria-label="Restore Google Lens">${LENS}</button>
      </section>`;
    panel = root.querySelector('.panel');
    frame = root.querySelector('iframe');
    for (const side of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
      const grip = document.createElement('div');
      grip.className = 'grip ' + side;
      panel.append(grip);
      track(grip, side);
    }
    track(root.querySelector('.bar'), '');
    root.querySelector('.min').onclick = () => setBall(true);
    root.querySelector('.close').onclick = close;
    root.querySelector('.ball').addEventListener('pointerdown', (e) => dragBall(e));
    (document.body || document.documentElement).append(host);
    if (!listening) {
      listening = true;
      addEventListener('resize', () => { if (panel?.isConnected) layout(false); });
      addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || !host?.isConnected) return;
        if (panel.classList.contains('is-ball')) { setBall(false); e.preventDefault(); return; }
        close();
        e.preventDefault();
      }, true);
    }
  }

  function limits() {
    return { top: 8, available: Math.max(320, innerHeight - 16) };
  }
  function applyBox(box) {
    const { top, available } = limits();
    const w = Math.round(clamp(box.w, 280, innerWidth - 16));
    const h = Math.round(clamp(box.h, 320, available));
    panel.style.width = w + 'px';
    panel.style.height = h + 'px';
    panel.style.left = Math.round(clamp(box.x, 8, innerWidth - w - 8)) + 'px';
    panel.style.top = Math.round(clamp(box.y, top, innerHeight - h - 8)) + 'px';
    panel.style.borderRadius = '18px';
  }
  function defaultBox() {
    const w = Math.round(clamp(Math.max(720, innerWidth * 0.72), 280, innerWidth - 16));
    const h = Math.round(clamp(innerHeight - 48, 320, innerHeight - 16));
    return { x: innerWidth - w - 12, y: 12, w, h };
  }
  function layout(useDefault) {
    if (!panel || panel.classList.contains('is-drag')) return;
    if (panel.classList.contains('is-ball')) {
      const p = ballOrigin();
      panel.style.left = p.x + 'px';
      panel.style.top = p.y + 'px';
      panel.style.width = BALL + 'px';
      panel.style.height = BALL + 'px';
      return;
    }
    applyBox(useDefault ? defaultBox() : (saved || defaultBox()));
  }
  function ballOrigin() {
    if (ballPos) {
      return {
        x: clamp(ballPos.x, 8, innerWidth - BALL - 8),
        y: clamp(ballPos.y, 8, innerHeight - BALL - 8),
      };
    }
    return {
      x: Math.max(8, innerWidth - BALL - 16),
      y: Math.max(8, innerHeight - BALL - 68),
    };
  }
  function dragBall(e) {
    if (!panel?.classList.contains('is-ball') || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    e.stopPropagation();
    const origin = panel.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    let moved = false;
    const move = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
      moved = true;
      panel.classList.add('is-drag');
      const x = clamp(origin.left + ev.clientX - startX, 8, innerWidth - BALL - 8);
      const y = clamp(origin.top + ev.clientY - startY, 8, innerHeight - BALL - 8);
      panel.style.left = x + 'px';
      panel.style.top = y + 'px';
      ballPos = { x, y };
    };
    const stop = () => {
      panel.classList.remove('is-drag');
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', stop);
      if (moved) {
        try { chrome.storage.local.set({ [BALL_KEY]: ballPos }); } catch { /* keep the position for this page */ }
      } else setBall(false);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', stop);
  }
  function currentBox() {
    const r = panel.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }
  function setBall(on) {
    if (!panel || panel.classList.contains('is-ball') === on) return;
    if (on) {
      ballFrom = currentBox();
      panel.classList.add('is-ball');
      layout(false);
      panel.style.borderRadius = '999px';
    } else {
      panel.classList.remove('is-ball');
      applyBox(ballFrom || saved || defaultBox());
      ballFrom = null;
    }
  }
  function close() {
    host?.remove();
    host = panel = frame = null;
    ballFrom = null;
  }
  function track(handle, direction) {
    handle.addEventListener('pointerdown', (e) => {
      if (!e.isPrimary || e.button !== 0 || panel.classList.contains('is-ball') || e.target.closest('button')) return;
      e.preventDefault();
      e.stopPropagation();
      const start = panel.getBoundingClientRect();
      panel.classList.add('is-drag');
      const move = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        const dx = ev.clientX - e.clientX, dy = ev.clientY - e.clientY;
        let { left, right, top, bottom } = start;
        if (!direction) {
          left = clamp(left + dx, 8, innerWidth - start.width - 8);
          top = clamp(top + dy, 8, innerHeight - start.height - 8);
          right = left + start.width;
          bottom = top + start.height;
        } else {
          if (direction.includes('w')) left = clamp(left + dx, 8, right - 280);
          if (direction.includes('e')) right = clamp(right + dx, left + 280, innerWidth - 8);
          if (direction.includes('n')) top = clamp(top + dy, 8, bottom - 320);
          if (direction.includes('s')) bottom = clamp(bottom + dy, top + 320, innerHeight - 8);
        }
        panel.style.left = left + 'px';
        panel.style.top = top + 'px';
        panel.style.width = (right - left) + 'px';
        panel.style.height = (bottom - top) + 'px';
      };
      const stop = () => {
        panel.classList.remove('is-drag');
        removeEventListener('pointermove', move);
        removeEventListener('pointerup', stop);
        saved = currentBox();
        saveBox(saved);
      };
      addEventListener('pointermove', move);
      addEventListener('pointerup', stop);
    });
  }

  let generation = 0;
  function submit(shot) {
    const gen = ++generation;
    const status = panel.querySelector('.status');
    if (status) status.hidden = false;
    const arrived = () => {
      frame.addEventListener('load', function onResult() {
        if (gen !== generation) { frame.removeEventListener('load', onResult); return; }
        try {
          const href = frame.contentWindow.location.href;
          if (href === 'about:srcdoc' || href === 'about:blank') return;
        } catch { /* Lens has left the srcdoc page */ }
        frame.removeEventListener('load', onResult);
        if (status) status.hidden = true;
      });
    };
    frame.addEventListener('load', function onLoad() {
      if (gen !== generation || !frame.getAttribute('srcdoc')) return;
      let doc = null;
      try { doc = frame.contentDocument; } catch { return; }
      if (!doc?.body || doc.body.dataset.g !== String(gen)) return;
      frame.removeEventListener('load', onLoad);
      const form = doc.createElement('form');
      form.method = 'POST';
      form.enctype = 'multipart/form-data';
      form.action = 'https://lens.google.com/v3/upload?ep=ccm&s=&st=' + Date.now();
      const file = doc.createElement('input');
      file.type = 'file';
      file.name = 'encoded_image';
      const data = new DataTransfer();
      data.items.add(new File([shot.blob], 'image.jpg', { type: shot.blob.type || 'image/jpeg' }));
      file.files = data.files;
      const dim = doc.createElement('input');
      dim.type = 'hidden';
      dim.name = 'processed_image_dimensions';
      dim.value = shot.w + ',' + shot.h;
      form.append(file, dim);
      doc.body.append(form);
      arrived();
      form.submit();
    });
    frame.srcdoc = '<!doctype html><html><body style="margin:0;background:#0c0c0e" data-g="' + gen + '"></body></html>';
  }

  function reveal() {
    ensure();
    if (panel.classList.contains('is-ball')) {
      panel.classList.remove('is-ball');
      ballFrom = null;
    }
    panel.querySelector('.status').hidden = false;
    frame.title = 'Google Lens';
    const ball = panel.querySelector('.ball');
    if (ball) ball.innerHTML = LENS;
    if (!panel.style.width) layout(!saved);
  }
  function prepare() {
    reveal();
    if (!saved) {
      loadBox().then((box) => {
        saved = box;
        if (panel && !panel.classList.contains('is-drag') && !panel.classList.contains('is-ball')) layout(false);
      });
    }
  }
  async function shareCookies() {
    try { await chrome.runtime.sendMessage({ type: 'ink:popupCookies', url: 'https://lens.google.com/' }); }
    catch { /* Lens still opens when cookie sharing is unavailable */ }
  }
  async function open(shot) {
    if (!shot?.blob) return;
    prepare();
    frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-same-origin allow-downloads');
    await shareCookies();
    submit(shot);
  }

  window.KodabraLens = { open, prepare };

  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area !== 'local' || panel?.classList.contains('is-drag')) return;
    if (changes[KEY]) saved = validBox(changes[KEY].newValue);
    const pos = changes[BALL_KEY]?.newValue;
    if (pos && Number.isFinite(+pos.x) && Number.isFinite(+pos.y)) ballPos = { x: +pos.x, y: +pos.y };
  });
})();

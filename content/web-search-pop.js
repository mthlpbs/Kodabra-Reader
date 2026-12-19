// Website text search uses the same sheet as Search the web in the reader.
(() => {
  if (window.KodabraSearch) return;

  const PANEL_W = 486;
  const PANEL_H = 818;
  const deviceWidths = { desktop: 1280, tablet: 768, phone: 390 };
  const svg = (body) => `<svg viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
  const I = {
    left: svg('<path d="m15 18-6-6 6-6"/>'),
    right: svg('<path d="m9 18 6-6-6-6"/>'),
    rotate: svg('<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>'),
    pin: svg('<g transform="rotate(38 12 12)"><path d="M7 3h10l-1.5 2v5l3 3v1H5.5v-1l3-3V5z"/><path d="M12 14v7"/></g>'),
    external: svg('<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>'),
    x: svg('<path d="M18 6 6 18M6 6l12 12"/>'),
    check: svg('<path d="M20 6 9 17l-5-5"/>'),
    'device-auto': svg('<rect x="2" y="4" width="16" height="12" rx="2"/><path d="M7 20h5m-2-4v4"/><rect x="15" y="9" width="7" height="12" rx="1.5" fill="var(--pop-solid)"/>'),
    'device-desktop': svg('<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M7 21h10m-5-4v4"/>'),
    'device-tablet': svg('<rect x="4" y="2" width="16" height="20" rx="2.5"/><path d="M11 19h2"/>'),
    'device-phone': svg('<rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M11 19h2"/>'),
  };

  const CSS = `
  :host{all:initial;position:fixed;inset:0;z-index:2147483646;pointer-events:none}
  .sheet{pointer-events:auto;position:fixed;display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden;box-sizing:border-box;
    border-radius:18px;border:1px solid var(--line);background:var(--menu);color:var(--fg);
    box-shadow:var(--shadow),inset 0 .5px 0 rgba(255,255,255,.7);
    -webkit-backdrop-filter:blur(30px) saturate(180%);backdrop-filter:blur(30px) saturate(180%);
    font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;
    --bg:#eceef3;--menu:rgba(255,255,255,.86);--pop-solid:#fff;--fg:#1d1d1f;--mut:#6e6e73;
    --line:rgba(0,0,0,.09);--soft:rgba(118,118,128,.12);--acc:#007aff;--acc-soft:rgba(0,122,255,.13);
    --shadow:0 20px 50px rgba(20,20,40,.18),0 0 0 .5px rgba(0,0,0,.06)}
  @media(prefers-color-scheme:dark){.sheet{--bg:#2b2b2b;--menu:rgba(46,46,49,.92);--pop-solid:#363636;--fg:#f0f0f0;--mut:#a8a8a8;
    --line:rgba(255,255,255,.1);--soft:rgba(255,255,255,.08);--acc:#3b9eff;--acc-soft:rgba(59,158,255,.2);
    --shadow:0 18px 50px rgba(0,0,0,.55),0 0 0 1px rgba(255,255,255,.08);
    box-shadow:var(--shadow),inset 0 .5px 0 rgba(255,255,255,.08)}}
  .sheet.pinned{z-index:2147483647}
  svg{width:13px;height:13px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
  button{font:inherit;color:inherit}
  [hidden]{display:none !important}
  .drag{position:relative;z-index:3;display:flex;align-items:center;justify-content:space-between;height:30px;flex:none;padding:3px 6px;border-bottom:1px solid var(--line);cursor:grab;touch-action:none;user-select:none}
  .drag:active{cursor:grabbing}
  .grip{width:24px;height:3px;background:color-mix(in srgb,var(--fg) 20%,transparent);border-radius:3px;position:absolute;left:50%;transform:translateX(-50%);pointer-events:none}
  .capsule{display:flex;align-items:center;gap:1px}
  .ib{width:22px;height:22px;border:0;border-radius:6px;background:transparent;color:inherit;display:grid;place-items:center;cursor:pointer;position:relative}
  .ib.off{opacity:.35}
  .ib:hover{background:var(--soft)}
  .ib.on,.device[aria-expanded=true]{background:var(--acc-soft);color:var(--acc)}
  .pin.on svg{fill:currentColor}
  .exit{margin-left:5px}
  .exit:before{content:'';position:absolute;left:-4px;width:1px;height:12px;background:var(--line)}
  .layouts{position:absolute;z-index:7;top:28px;right:8px;width:min(168px,calc(100% - 16px));max-height:calc(100% - 36px);overflow:auto;padding:4px;background:var(--menu);border:1px solid var(--line);border-radius:11px;box-shadow:var(--shadow);color:var(--fg)}
  .layouts button{display:grid;grid-template-columns:14px 1fr 13px;gap:8px;align-items:center;width:100%;text-align:left;color:inherit;font:500 12px system-ui;background:transparent;border:0;border-radius:7px;padding:6px 8px;cursor:pointer}
  .layouts button:is(:hover,:focus-visible){background:var(--soft)}
  .layouts button[aria-checked=true]{background:var(--acc-soft);color:var(--acc)}
  .layouts [aria-checked=false] svg:last-child{visibility:hidden}
  .edge{position:absolute;z-index:4;top:28px;left:0;right:0;height:2px;overflow:hidden;pointer-events:none}
  .edge::after{content:'';display:block;width:36%;height:100%;background:linear-gradient(90deg,transparent,var(--acc),transparent);animation:ws-edge 1.35s ease-in-out infinite}
  @keyframes ws-edge{from{transform:translateX(-100%)}to{transform:translateX(280%)}}
  @media (prefers-reduced-motion:reduce){.edge::after{animation:none;width:100%}}
  .viewport{flex:1;min-height:0;overflow:hidden}
  iframe{display:block;transform-origin:top left;width:100%;height:100%;border:0;color-scheme:light dark;background:Canvas}
  .resize{position:absolute;z-index:6;touch-action:none;user-select:none}
  .e,.w{top:16px;bottom:16px;width:7px;cursor:ew-resize}
  .n,.s{left:16px;right:16px;height:7px;cursor:ns-resize}
  .ne,.sw,.nw,.se{width:16px;height:16px}
  .ne,.sw{cursor:nesw-resize}
  .nw,.se{cursor:nwse-resize}
  .n,.ne,.nw{top:0}.s,.se,.sw{bottom:0}.e,.ne,.se{right:0}.w,.nw,.sw{left:0}
  `;

  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }

  function createPanel(kind) {
    let host, sheet, frame, ball, pinned = false, custom = null, listening = false, loadTimer = 0;

    function ensure() {
      if (host?.isConnected) return;
      host = document.createElement('kodabra-search');
      host.dataset.panel = kind;
      const root = host.attachShadow({ mode: 'open' });
      const devices = ['auto', ...Object.keys(deviceWidths)].map((device) => `
        <button type="button" role="menuitemradio" tabindex="-1" data-layout="${device}" aria-checked="false">
          ${I['device-' + device]}${device[0].toUpperCase() + device.slice(1)}${I.check}
        </button>`).join('');
      root.innerHTML = `<style>${CSS}</style>
        <section class="sheet" role="dialog" aria-label="Search" hidden>
          <div class="edge" hidden role="progressbar" aria-label="Loading page"></div>
          <div class="drag" role="group" aria-label="Browser controls">
            <div class="capsule">
              <button type="button" class="ib off back" title="Back" aria-label="Back">${I.left}</button>
              <button type="button" class="ib off fwd" title="Forward" aria-label="Forward">${I.right}</button>
              <button type="button" class="ib reload" title="Refresh" aria-label="Refresh">${I.rotate}</button>
            </div>
            <span class="grip" aria-hidden="true"></span>
            <div class="capsule">
              <button type="button" class="ib device" aria-haspopup="menu" aria-expanded="false" aria-controls="layouts" title="Device layout" aria-label="Device layout">${I['device-auto']}</button>
              <button type="button" class="ib pin" title="Pin to this tab" aria-label="Pin to this tab" aria-pressed="false">${I.pin}</button>
              <button type="button" class="ib min" title="Minimize" aria-label="Minimize">${svg('<path d="M4 12h16"/>')}</button>
              <button type="button" class="ib max" title="Move to new tab" aria-label="Move to new tab">${I.external}</button>
              <button type="button" class="ib exit" title="Close" aria-label="Close">${I.x}</button>
            </div>
          </div>
          <div class="layouts" id="layouts" role="menu" aria-label="Device layout" hidden>${devices}</div>
          <div class="viewport"><iframe title="Web search" name="kodabra-search" credentialless referrerpolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-same-origin allow-downloads"></iframe></div>
        </section>`;
      sheet = root.querySelector('.sheet');
      frame = root.querySelector('iframe');
      if (kind === 'chat') {
        sheet.setAttribute('aria-label', 'ChatGPT');
        frame.title = 'ChatGPT';
      }
      sheet.querySelector('.back').onclick = () => drive('back');
      sheet.querySelector('.fwd').onclick = () => drive('forward');
      sheet.querySelector('.reload').onclick = () => drive('reload');
      sheet.querySelector('.pin').onclick = () => setPin(!pinned);
      const minimize = () => { sheet.hidden = true; ball.show(); };
      ball = window.KodabraPanel.floatingButton(frame, () => {
        sheet.hidden = false;
        place();
        fitDevice();
      }, minimize, kind);
      sheet.querySelector('.min').onclick = minimize;
      sheet.querySelector('.exit').onclick = close;
      sheet.querySelector('.max').onclick = () => {
        const url = sheet.dataset.tab;
        if (url && /^https?:\/\//i.test(url)) chrome.runtime.sendMessage({ type: 'ink:openTab', url });
      };
      frame.addEventListener('load', () => {
        drive('query');
        const src = frame.src || '';
        if (src && src !== 'about:blank') setLoading(false);
      });
      bindLayouts();
      track(sheet.querySelector('.drag'), '');
      for (const side of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
        const handle = document.createElement('div');
        handle.className = 'resize ' + side;
        sheet.append(handle);
        track(handle, side);
      }
      new ResizeObserver(() => fitDevice()).observe(sheet.querySelector('.viewport'));
      (document.body || document.documentElement).append(host);
      if (!listening) {
        listening = true;
        addEventListener('resize', () => { if (sheet && !sheet.hidden) place(); });
        addEventListener('keydown', (e) => {
          if (e.key !== 'Escape' || !host?.isConnected || sheet.hidden || pinned) return;
          const menu = sheet.querySelector('.layouts');
          if (menu && !menu.hidden) { menu.hidden = true; e.preventDefault(); return; }
          close();
          e.preventDefault();
        }, true);
        addEventListener('message', (e) => {
          const data = e.data;
          if (!data || data.source !== 'kodabra-frame' || !frame || e.source !== frame.contentWindow) return;
          if (data.type === 'loading') { setLoading(true); return; }
          if (data.type !== 'nav') return;
          paintNav(!!data.back, !!data.forward);
        });
        addEventListener('pointerdown', (e) => {
          const menu = sheet?.querySelector('.layouts');
          if (!menu || menu.hidden) return;
          const path = e.composedPath();
          if (path.includes(menu) || path.includes(sheet.querySelector('.device'))) return;
          menu.hidden = true;
          sheet.querySelector('.device').setAttribute('aria-expanded', 'false');
        }, true);
      }
    }

    function paintNav(back, forward) {
      sheet.querySelector('.back').classList.toggle('off', !back);
      sheet.querySelector('.fwd').classList.toggle('off', !forward);
    }
    function setPin(on) {
      pinned = on;
      sheet.classList.toggle('pinned', on);
      const pin = sheet.querySelector('.pin');
      pin.classList.toggle('on', on);
      pin.title = on ? 'Unpin from this tab' : 'Pin to this tab';
      pin.setAttribute('aria-label', pin.title);
      pin.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    function setLoading(on) {
      const edge = sheet?.querySelector('.edge');
      if (!edge) return;
      clearTimeout(loadTimer);
      edge.hidden = !on;
      if (on) loadTimer = setTimeout(() => setLoading(false), 12000);
    }
    function drive(command) {
      if (!frame) return;
      if (command === 'back' || command === 'forward' || command === 'reload') setLoading(true);
      try { frame.contentWindow.postMessage({ source: 'kodabra-sheet', type: command }, '*'); } catch { /* the frame is gone */ }
      if (command === 'back' || command === 'forward') setTimeout(() => drive('query'), 300);
    }
    function setDevice(device) {
      sheet.dataset.device = device;
      const picker = sheet.querySelector('.device');
      const menu = sheet.querySelector('.layouts');
      picker.classList.toggle('on', device !== 'auto');
      picker.innerHTML = I['device-' + device];
      for (const item of menu.querySelectorAll('button')) {
        const selected = item.dataset.layout === device;
        item.setAttribute('aria-checked', String(selected));
        if (selected) {
          picker.title = 'Device layout · ' + item.textContent.trim();
          picker.setAttribute('aria-label', picker.title);
        }
      }
    }
    function bindLayouts() {
      const picker = sheet.querySelector('.device');
      const menu = sheet.querySelector('.layouts');
      picker.onclick = (e) => {
        e.stopPropagation();
        menu.hidden = !menu.hidden;
        picker.setAttribute('aria-expanded', menu.hidden ? 'false' : 'true');
      };
      for (const item of menu.querySelectorAll('button')) {
        item.onclick = () => {
          setDevice(item.dataset.layout);
          custom = null;
          place();
          fitDevice();
          menu.hidden = true;
          picker.setAttribute('aria-expanded', 'false');
        };
      }
    }
    function fitDevice() {
      const viewport = sheet.querySelector('.viewport');
      const width = deviceWidths[sheet.dataset.device];
      const scale = width && viewport.clientWidth ? Math.min(1, viewport.clientWidth / width) : 1;
      frame.style.width = width ? width + 'px' : '100%';
      frame.style.height = (100 / scale) + '%';
      frame.style.transform = scale === 1 ? '' : 'scale(' + scale + ')';
    }
    function place() {
      const vw = innerWidth;
      const vh = innerHeight;
      const available = Math.max(1, vh - 16);
      const deviceWidth = deviceWidths[sheet.dataset.device];
      const width = deviceWidth ? deviceWidth + 2 : custom ? custom.w * vw : Math.min(PANEL_W, vw - 24);
      const height = custom ? custom.h * vh : Math.min(PANEL_H, available - 8);
      const w = Math.round(clamp(width, 280, vw - 16));
      const h = Math.round(clamp(height, 320, available));
      const x = custom ? custom.x * vw : vw - w - 12;
      const y = custom ? custom.y * vh : (vh - h) / 2;
      sheet.style.width = w + 'px';
      sheet.style.height = h + 'px';
      sheet.style.left = Math.round(clamp(x, 8, vw - w - 8)) + 'px';
      sheet.style.top = Math.round(clamp(y, 8, vh - h - 8)) + 'px';
    }
    function remember() {
      const r = sheet.getBoundingClientRect();
      custom = {
        x: r.left / innerWidth,
        y: r.top / innerHeight,
        w: r.width / innerWidth,
        h: r.height / innerHeight,
      };
    }
    function track(handle, direction) {
      handle.addEventListener('pointerdown', (e) => {
        if (!e.isPrimary || e.button !== 0 || e.target.closest('button')) return;
        e.preventDefault();
        e.stopPropagation();
        const start = sheet.getBoundingClientRect();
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
            const minW = Math.min(280, start.width), minH = Math.min(320, start.height);
            if (direction.includes('w')) left = clamp(left + dx, 8, right - minW);
            if (direction.includes('e')) right = clamp(right + dx, left + minW, innerWidth - 8);
            if (direction.includes('n')) top = clamp(top + dy, 8, bottom - minH);
            if (direction.includes('s')) bottom = clamp(bottom + dy, top + minH, innerHeight - 8);
            if (right - left !== start.width && sheet.dataset.device !== 'auto') setDevice('auto');
          }
          Object.assign(sheet.style, {
            left: left + 'px', top: top + 'px',
            width: (right - left) + 'px', height: (bottom - top) + 'px',
          });
          remember();
        };
        const stop = () => {
          removeEventListener('pointermove', move);
          removeEventListener('pointerup', stop);
        };
        addEventListener('pointermove', move);
        addEventListener('pointerup', stop);
      });
    }
    function close() {
      if (!sheet) return;
      const menu = sheet.querySelector('.layouts');
      if (menu) menu.hidden = true;
      setPin(false);
      paintNav(false, false);
      setLoading(false);
      sheet.hidden = true;
      frame.removeAttribute('srcdoc');
      ball.reset();
      frame.src = 'about:blank';
    }
    async function open(url, tabUrl) {
      const page = String(url || '');
      if (!/^https:\/\//i.test(page)) return;
      ensure();
      const tab = String(tabUrl || page);
      sheet.hidden = false;
      const reuseChat = kind === 'chat' && frame.src === page;
      sheet.dataset.tab = /^https:\/\//i.test(tab) ? tab : page;
      place();
      fitDevice();
      if (!reuseChat) ball.reset();
      ball.activate();
      if (reuseChat) return frame;
      paintNav(false, false);
      setLoading(true);
      frame.src = page;
      return frame;
    }

    return { open, close };
  }

  const search = createPanel('search');
  const chat = createPanel('chat');
  window.KodabraSearch = {
    open: (url, tabUrl, isChat = false) => (isChat ? chat : search).open(url, tabUrl),
    close() { chat.close(); search.close(); },
  };
})();

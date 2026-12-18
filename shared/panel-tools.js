(() => {
  function identifyChat(frame) {
    return new Promise((resolve, reject) => {
      const origin = 'https://chatgpt.com';
      const ping = () => frame.contentWindow?.postMessage({ type: 'kodabra:identify-chat' }, origin);
      const timer = setInterval(ping, 300);
      function stop() {
        clearInterval(timer);
        clearTimeout(timeout);
        removeEventListener('message', ready);
      }
      function ready(e) {
        if (e.source !== frame.contentWindow || e.origin !== origin ||
            e.data?.type !== 'kodabra:chat-ready' || !e.data.documentId) return;
        stop();
        resolve(e.data.documentId);
      }
      const timeout = setTimeout(() => {
        stop();
        reject(Error('ChatGPT could not load in this panel. Check your sign-in and try again.'));
      }, 20000);
      addEventListener('message', ready);
      ping();
    });
  }

  // One expanded sheet at a time. Minimizing leaves its document and history intact.
  let active;
  const balls = new Set();
  function floatingButton(frame, restore, minimize, kind = 'search') {
    const key = kind === 'chat' ? 'chatPanelBall' : 'panelBall';
    const host = document.createElement('kodabra-quick-ball');
    const size = 36;
    host.style.cssText = `all:initial;position:fixed;z-index:2147483647;width:${size}px;height:${size}px;display:none`;
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>
      button{position:absolute;inset:0;padding:0;border:1px solid #ffffff70;border-radius:50%;
        display:grid;place-items:center;touch-action:none;cursor:grab;user-select:none;
        background:#fafafaf5;color:#23252a;font:600 15px system-ui;box-shadow:0 2px 9px #0004;
        opacity:.48;transform:translateX(var(--slide));transition:transform .24s ease .8s,opacity .24s ease .8s}
      button:is(:hover,:focus-visible,.drag,.awake){transform:none;opacity:1;transition-delay:0s}
      button.drag{cursor:grabbing;transition:none}
      button:focus-visible{outline:2px solid #3584ff;outline-offset:2px}
      img{display:block;width:24px;height:24px;object-fit:contain;pointer-events:none}
      [hidden]{display:none}
      @media(prefers-reduced-motion:reduce){button{transition:none}}
    </style><button type="button" aria-label="Restore browser"><img alt="" draggable="false"><span></span></button>`;
    const button = root.querySelector('button');
    button.setAttribute('aria-label', kind === 'chat' ? 'Restore ChatGPT' : 'Restore search');
    host.dataset.panel = kind;
    balls.add(host);
    const img = root.querySelector('img');
    const letter = root.querySelector('span');
    document.body.append(host);
    let pos = { right: true, y: kind === 'chat' ? .82 : .72 }, drag, moved = false, iconUrl, preview, site, awake;
    const clamp = (n, max) => Math.max(0, Math.min(n, max));
    const position = (x, y) => {
      host.style.left = clamp(x, innerWidth - size) + 'px';
      host.style.top = clamp(y, innerHeight - size) + 'px';
    };
    function dock() {
      host.style.setProperty('--slide', pos.right ? '20px' : '-20px');
      const x = pos.right ? innerWidth - size : 0;
      let y = pos.y * (innerHeight - size);
      for (const other of balls) {
        if (other === host || !other.isConnected || other.style.display === 'none') continue;
        const r = other.getBoundingClientRect();
        if (Math.abs(x - r.left) < size && Math.abs(y - r.top) < size + 6) {
          y = r.top + (r.top > innerHeight / 2 ? -1 : 1) * (size + 6);
        }
      }
      position(x, y);
    }
    chrome.storage.local.get(key).then(({ [key]: panelBall }) => {
      if (!panelBall || moved || drag) return;
      pos = panelBall;
      dock();
    });
    function paint() {
      const url = new URL(site || frame.src);
      letter.textContent = url.hostname.replace(/^www\./, '').slice(0, 1).toUpperCase();
      button.title = 'Restore ' + url.hostname;
      const fallback = url.origin + '/favicon.ico';
      img.hidden = true;
      letter.hidden = false;
      img.onload = () => { img.hidden = false; letter.hidden = true; };
      img.onerror = async () => {
        if (img.src !== fallback) { img.src = fallback; return; }
        if (url.hostname !== 'chatgpt.com') return;
        const res = await chrome.runtime.sendMessage({ type: 'ink:chatIcon' }).catch(() => null);
        if (res?.icon && img.src === fallback) {
          img.onerror = null;
          img.src = res.icon;
        }
      };
      img.referrerPolicy = 'no-referrer';
      img.src = preview || iconUrl || fallback;
    }
    addEventListener('message', e => {
      if (e.source !== frame.contentWindow || e.data?.source !== 'kodabra-frame' ||
          !e.origin.startsWith('https://')) return;
      if (site !== e.origin) preview = iconUrl = '';
      site = e.origin;
      if (e.data.type === 'icon' && typeof e.data.png === 'string' && e.data.png.length < 20000 &&
          e.data.png.startsWith('data:image/png;base64,')) preview = e.data.png;
      else if (e.data.type === 'nav') iconUrl = e.data.icon?.startsWith?.(site + '/') ? e.data.icon : '';
      else return;
      if (host.style.display !== 'none') paint();
    });
    addEventListener('resize', () => { if (!drag) dock(); });
    button.onpointerdown = e => {
      if (!e.isPrimary || e.button !== 0) return;
      e.preventDefault();
      button.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
      moved = false;
      button.classList.add('drag');
    };
    button.onpointermove = e => {
      if (drag?.id !== e.pointerId) return;
      if (!moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
      moved = true;
      position(e.clientX - size / 2, e.clientY - size / 2);
    };
    button.onlostpointercapture = () => {
      drag = null;
      button.classList.remove('drag');
      dock();
    };
    button.onpointerup = e => {
      if (drag?.id !== e.pointerId || !moved) return;
      pos = { right: e.clientX > innerWidth / 2, y: clamp((e.clientY - size / 2) / Math.max(1, innerHeight - size), 1) };
      chrome.storage.local.set({ [key]: pos });
    };
    button.onclick = e => {
      if (e.detail && moved) return;
      activate();
      restore();
    };
    function activate() {
      if (active && active !== minimize) active();
      active = minimize;
      host.style.display = 'none';
    }
    function hide() {
      if (active === minimize) active = null;
      host.style.display = 'none';
    }
    return {
      activate,
      reset() { site = iconUrl = preview = ''; hide(); },
      show() {
        if (active === minimize) active = null;
        paint();
        dock();
        host.style.display = 'block';
        button.classList.add('awake');
        clearTimeout(awake);
        awake = setTimeout(() => button.classList.remove('awake'), 500);
      },
    };
  }
  window.KodabraPanel = { identifyChat, floatingButton };
})();

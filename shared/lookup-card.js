// kodabra Reader lookup card — shared by web pages (content script) and the reader viewer.
// Shows Translate / Dictionary results in an isolated Shadow DOM card.
(() => {
  if (window.InkLookup) return;

  const LANGS = [
    ['af','Afrikaans'],['sq','Albanian'],['am','Amharic'],['ar','Arabic'],['hy','Armenian'],['az','Azerbaijani'],
    ['eu','Basque'],['be','Belarusian'],['bn','Bengali'],['bs','Bosnian'],['bg','Bulgarian'],['ca','Catalan'],
    ['zh-CN','Chinese (Simplified)'],['zh-TW','Chinese (Traditional)'],['hr','Croatian'],['cs','Czech'],['da','Danish'],
    ['nl','Dutch'],['en','English'],['eo','Esperanto'],['et','Estonian'],['fil','Filipino'],['fi','Finnish'],['fr','French'],
    ['gl','Galician'],['ka','Georgian'],['de','German'],['el','Greek'],['gu','Gujarati'],['ht','Haitian Creole'],['he','Hebrew'],
    ['hi','Hindi'],['hu','Hungarian'],['is','Icelandic'],['id','Indonesian'],['ga','Irish'],['it','Italian'],['ja','Japanese'],
    ['kn','Kannada'],['kk','Kazakh'],['km','Khmer'],['ko','Korean'],['lo','Lao'],['la','Latin'],['lv','Latvian'],['lt','Lithuanian'],
    ['mk','Macedonian'],['ms','Malay'],['ml','Malayalam'],['mt','Maltese'],['mr','Marathi'],['mn','Mongolian'],['my','Myanmar'],
    ['ne','Nepali'],['no','Norwegian'],['fa','Persian'],['pl','Polish'],['pt','Portuguese'],['pa','Punjabi'],['ro','Romanian'],
    ['ru','Russian'],['sr','Serbian'],['si','Sinhala'],['sk','Slovak'],['sl','Slovenian'],['so','Somali'],['es','Spanish'],
    ['sw','Swahili'],['sv','Swedish'],['tg','Tajik'],['ta','Tamil'],['te','Telugu'],['th','Thai'],['tr','Turkish'],['uk','Ukrainian'],
    ['ur','Urdu'],['uz','Uzbek'],['vi','Vietnamese'],['cy','Welsh'],['xh','Xhosa'],['yi','Yiddish'],['zu','Zulu'],
  ];
  const langName = (c) => (LANGS.find((l) => l[0].toLowerCase() === String(c).toLowerCase()) || [c, c])[1];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const send = (msg) => new Promise((res) => {
    try { chrome.runtime.sendMessage(msg, (r) => res(r || { ok: false, error: chrome.runtime.lastError?.message || 'No response' })); }
    catch (e) { res({ ok: false, error: 'Extension was reloaded — refresh this page.' }); }
  });

  const hasSi = (s) => /[\u0D80-\u0DFF]/.test(String(s || ''));
  const SINHALA_FONT_CSS = `@font-face{font-family:"InkSinhala";src:local("Iskoola Potha"),local("IskoolaPotha");unicode-range:U+0D80-0DFF,U+200C-200D,U+25CC}`;

  const CSS = `
  ${SINHALA_FONT_CSS}
  :host{all:initial}
  .card{color-scheme:light;position:fixed;z-index:2147483647;width:380px;max-width:calc(100vw - 24px);max-height:calc(100vh - 24px);box-sizing:border-box;
    display:flex;flex-direction:column;background:var(--bg);color:var(--fg);border:0.5px solid var(--line);border-radius:16px;
    -webkit-backdrop-filter:blur(30px) saturate(180%);backdrop-filter:blur(30px) saturate(180%);
    box-shadow:0 22px 60px rgba(0,0,0,.22),0 0 0 0.5px rgba(0,0,0,.06),inset 0 0.5px 0 rgba(255,255,255,.6);
    font:13.5px/1.5 "InkSinhala",-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;
    overflow:hidden;animation:pop .16s cubic-bezier(.2,.8,.2,1);--bg:rgba(250,250,252,.78);--pop-solid:#ffffff;--fg:#1d1d1f;--mut:#6e6e73;--line:rgba(0,0,0,.1);--soft:rgba(118,118,128,.12);--acc:#007aff}
  .card.dark{color-scheme:dark;--bg:rgba(36,36,40,.78);--pop-solid:#26262b;--fg:#f2f2f5;--mut:#a0a0aa;--line:rgba(255,255,255,.12);--soft:rgba(118,118,128,.24);--acc:#0a84ff;box-shadow:0 22px 60px rgba(0,0,0,.5),inset 0 0.5px 0 rgba(255,255,255,.12)}
  @keyframes pop{from{opacity:0;transform:translateY(4px) scale(.98)}to{opacity:1;transform:none}}
  .hd{display:flex;align-items:center;gap:4px;padding:8px 8px 0 10px;cursor:move;user-select:none;flex:none}
  .tabs{display:flex;gap:2px;background:var(--soft);border-radius:9px;padding:2px;flex:1}
  .tab{flex:1;border:0;background:transparent;color:var(--mut);font:600 12.5px -apple-system,system-ui;padding:5px 8px;border-radius:7px;cursor:pointer}
  .tab.on{background:var(--bg);color:var(--fg);box-shadow:0 1px 3px rgba(0,0,0,.14),0 0 0 0.5px rgba(0,0,0,.04)}
  .ib{border:0;background:transparent;color:var(--mut);width:28px;height:28px;border-radius:7px;cursor:pointer;display:grid;place-items:center;flex:none}
  .ib:hover{background:var(--soft);color:var(--fg)}
  .ib svg{width:16px;height:16px}
  .bd{padding:10px 14px 14px;overflow:auto;flex:1 1 auto;min-height:0;overscroll-behavior:contain}
  .src{color:var(--mut);font-size:12.5px;max-height:72px;overflow:auto;border-left:3px solid var(--line);padding-left:8px;margin-bottom:10px;white-space:pre-wrap}
  .row{display:flex;align-items:center;gap:6px;margin-bottom:8px}
  select{font:12.5px system-ui;color:var(--fg);background:var(--soft);border:1px solid var(--line);border-radius:7px;padding:4px 6px;max-width:170px}
  select option,select optgroup{background-color:var(--pop-solid);color:var(--fg)}
  .lbl{font-size:11.5px;color:var(--mut);text-transform:uppercase;letter-spacing:.04em;font-weight:600}
  .out{font-size:16px;line-height:1.45;white-space:pre-wrap;word-break:break-word}
  .si{font-family:"Iskoola Potha","IskoolaPotha","InkSinhala",sans-serif!important}
  .out.si{line-height:1.65}
  .tr{color:var(--mut);font-style:italic;font-size:12.5px;margin-top:2px}
  .sec{margin-top:12px}
  .translation-details{margin-top:12px;padding-top:10px;border-top:1px solid var(--line)}
  .translation-details summary{cursor:pointer;color:var(--mut);font-weight:550;font-size:12px}
  .translation-details summary:hover{color:var(--fg)}
  .row .tl{min-width:0;cursor:pointer}
  .row .lbl{max-width:33%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .out{background:var(--soft);padding:10px 12px;border-radius:10px}
  .pos{display:inline-block;font:600 11px system-ui;color:var(--acc);background:color-mix(in srgb,var(--acc) 12%,transparent);padding:1px 8px;border-radius:99px;margin:4px 0}
  ol{margin:4px 0 0;padding-left:20px} li{margin:3px 0}
  .ex{color:var(--mut);font-style:italic}
  .chips{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
  .chip{font-size:12px;background:var(--soft);border:1px solid var(--line);border-radius:99px;padding:1px 8px;cursor:pointer;color:var(--fg)}
  .chip:hover{border-color:var(--acc)}
  .word{font:700 22px Georgia,serif}
  .ph{color:var(--mut);margin-left:6px}
  .ft{display:flex;gap:6px;align-items:center;padding:8px 12px;border-top:0.5px solid var(--line);background:var(--soft);font-size:12px;color:var(--mut);flex:none}
  .ft a{color:var(--acc);text-decoration:none;font-weight:600} .ft a:hover{text-decoration:underline}
  .sp{flex:1}
  .err{color:#d93025}
  .sk{height:12px;border-radius:6px;background:linear-gradient(90deg,var(--soft),var(--line),var(--soft));background-size:200% 100%;animation:sh 1.1s infinite;margin:8px 0}
  @keyframes sh{to{background-position:-200% 0}}
  .bubble{position:fixed;z-index:2147483646;display:flex;gap:2px;padding:4px;background:rgba(30,30,32,.82);-webkit-backdrop-filter:blur(30px) saturate(180%);backdrop-filter:blur(30px) saturate(180%);border-radius:11px;box-shadow:0 8px 24px rgba(0,0,0,.25),inset 0 0.5px 0 rgba(255,255,255,.15);animation:pop .12s ease-out}
  .bubble button{border:0;background:transparent;color:#fff;height:30px;padding:0 9px;border-radius:7px;cursor:pointer;display:flex;align-items:center;gap:5px;font:600 12px system-ui}
  .bubble button:hover{background:rgba(255,255,255,.14)}
  .bubble svg{width:15px;height:15px}
  @media (prefers-reduced-transparency:reduce),(forced-colors:active){
    .card,.bubble{backdrop-filter:none}
    .card{background:var(--pop-solid)}
    .bubble{background:#1e1e20}
  }
  `;
  const I = {
    speak: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    swap: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/></svg>',
    book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5v15z"/><path d="M20 17v5H6.5A2.5 2.5 0 0 1 4 19.5"/></svg>',
    globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>',
    highlight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/></svg>',
  };

  let host, root, card, bubble, state = { mode: 'translate', text: '', tl: 'en' };

  function ensureHost() {
    if (!document.getElementById('inkwell-sinhala-font') && document.head) {
      const docSt = document.createElement('style');
      docSt.id = 'inkwell-sinhala-font';
      docSt.textContent = SINHALA_FONT_CSS;
      document.head.appendChild(docSt);
    }
    if (host && host.isConnected) return;
    host = document.createElement('inkwell-lookup');
    host.style.cssText = 'all:initial;position:fixed;top:0;left:0;z-index:2147483647';
    root = host.attachShadow({ mode: 'open' });
    const st = document.createElement('style'); st.textContent = CSS; root.appendChild(st);
    (document.body || document.documentElement).appendChild(host);
  }
  const isDark = () => document.documentElement.dataset.theme
    ? /dark|black/.test(document.documentElement.dataset.theme)
    : matchMedia('(prefers-color-scheme: dark)').matches;

  // Ask the background for the target language at most once per page, and never make the card wait for it:
  // when the extension's background worker is asleep or busy, that round trip alone took seconds.
  let settingsP = null;
  function loadSettings() {
    settingsP ||= send({ type: 'ink:settings' }).then((r) => { if (r.ok) state.tl = r.data.targetLang || 'en'; else settingsP = null; });
    return settingsP;
  }
  try {
    chrome.storage?.onChanged?.addListener((ch) => { const tl = ch.settings?.newValue?.targetLang; if (tl) state.tl = tl; });
  } catch { /* storage not available here */ }

  // Fit the card inside the window: below the selection if it fits, else above,
  // else on the roomier side with a reduced (scrollable) height. Re-runs as content loads / window resizes.
  let anchor = null, dragged = false, ro = null;
  const M = 12;
  function place() {
    if (!card) return;
    const vw = innerWidth, vh = innerHeight;
    card.style.maxHeight = (vh - M * 2) + 'px';
    const W = card.offsetWidth;
    let H = card.offsetHeight, x, y;
    if (dragged) {
      const r = card.getBoundingClientRect();
      x = r.left; y = r.top;
    } else if (anchor) {
      const below = vh - anchor.bottom - 10 - M, above = anchor.top - 10 - M;
      if (H <= below) y = anchor.bottom + 10;
      else if (H <= above) y = anchor.top - 10 - H;
      else {
        const space = Math.max(below, above);
        if (space >= 240) {
          card.style.maxHeight = space + 'px'; H = card.offsetHeight;
          y = below >= above ? anchor.bottom + 10 : anchor.top - 10 - H;
        } else y = (vh - H) / 2;
      }
      x = anchor.left + anchor.width / 2 - W / 2;
    } else { x = (vw - W) / 2; y = (vh - H) / 2; }
    x = Math.min(Math.max(M, x), Math.max(M, vw - W - M));
    y = Math.min(Math.max(M, y), Math.max(M, vh - H - M));
    card.style.left = Math.round(x) + 'px'; card.style.top = Math.round(y) + 'px';
  }
  addEventListener('resize', () => place());

  function hideBubble() { bubble?.remove(); bubble = null; }
  function hide() { ro?.disconnect(); card?.remove(); card = null; hideBubble(); }
  // The selection bar is position:fixed, so it stays on screen while the page moves. Close it when the page scrolls. The right-click menu has its own handler.
  addEventListener('scroll', (e) => {
    if (!bubble) return;
    if (e.target instanceof Element && e.target.closest('.bubble')) return;
    hideBubble();
  }, true);
  addEventListener('wheel', (e) => {
    if (!bubble) return;
    const onBubble = e.composedPath().includes(bubble);
    hideBubble();
    if (!onBubble || e.ctrlKey || e.metaKey) return;
    const under = document.elementFromPoint(e.clientX, e.clientY);
    const scroller = under?.closest?.('.pdf-scroll, .book-viewport.scroll, .book-viewport.paged.fixed-layout, .md-read-pane, .md-textarea');
    if (scroller) {
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? (scroller.clientHeight || 600) : 1;
      scroller.scrollBy({ left: e.deltaX * unit, top: e.deltaY * unit });
    } else if (under?.closest?.('.book-wrap')) {
      under.dispatchEvent(new WheelEvent('wheel', {
        deltaX: e.deltaX, deltaY: e.deltaY, deltaZ: e.deltaZ, deltaMode: e.deltaMode,
        clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey,
        bubbles: true, cancelable: true,
      }));
    }
  }, { capture: true, passive: true });

  async function show({ mode = 'translate', text, rect } = {}) {
    text = (text || '').trim();
    if (!text) return;
    ensureHost(); hideBubble();
    loadSettings();
    state.mode = mode; state.text = text;
    anchor = rect ? { left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width } : null;
    dragged = false;
    if (!card) {
      card = document.createElement('div');
      card.className = 'card';
      root.appendChild(card);
      ro = new ResizeObserver(() => requestAnimationFrame(place));
      ro.observe(card);
    }
    card.classList.toggle('dark', isDark());
    render();
    place();
    makeDraggable();
  }

  function render() {
    const { mode, text } = state;
    const srcSi = hasSi(text);
    card.innerHTML = `
      <div class="hd">
        <div class="tabs">
          <button class="tab ${mode === 'translate' ? 'on' : ''}" data-m="translate">Translate</button>
          <button class="tab ${mode === 'dictionary' ? 'on' : ''}" data-m="dictionary">Dictionary</button>
        </div>
        <button class="ib" data-a="speak-src" title="Read aloud">${I.speak}</button>
        <button class="ib" data-a="close" title="Close (Esc)">${I.close}</button>
      </div>
      <div class="bd"><div class="src${srcSi ? ' si' : ''}"${srcSi ? ' lang="si"' : ''}>${esc(text.length > 600 ? text.slice(0, 600) + '…' : text)}</div><div class="res"><div class="sk"></div><div class="sk" style="width:70%"></div><div class="sk" style="width:85%"></div></div></div>
      <div class="ft"><span class="srcname"></span><span class="sp"></span><a class="more" target="_blank" rel="noopener"></a></div>`;
    card.querySelectorAll('.tab').forEach((b) => b.onclick = () => { state.mode = b.dataset.m; render(); });
    card.querySelector('[data-a=close]').onclick = hide;
    card.querySelector('[data-a=speak-src]').onclick = () => send({ type: 'ink:speak', text });
    mode === 'translate' ? doTranslate() : doDefine();
  }

  async function doTranslate() {
    const res = card.querySelector('.res');
    await loadSettings();
    if (!card || state.mode !== 'translate') return;
    const r = await send({ type: 'ink:translate', text: state.text, tl: state.tl });
    if (!card || state.mode !== 'translate') return;
    if (!r.ok) { res.innerHTML = `<div class="err">${esc(r.error)}</div>`; return; }
    const d = r.data;
    const isSi = state.tl === 'si' || hasSi(d.translation);
    res.innerHTML = `
      <div class="row"><span class="lbl">${esc(langName(d.detected))}</span><span>→</span>
        <select class="tl" aria-label="Translate to">${LANGS.map(([c, n]) => `<option value="${c}" ${c === state.tl ? 'selected' : ''}>${n}</option>`).join('')}</select>
        <span class="sp" style="flex:1"></span>
        <button class="ib" data-a="copy" title="Copy">${I.copy}</button>
      </div>
      <div class="out${isSi ? ' si' : ''}"${isSi ? ' lang="si"' : ''}>${esc(d.translation)}</div>
      ${d.targetTranslit ? `<div class="tr">${esc(d.targetTranslit)}</div>` : ''}
      ${d.alternatives.length || d.definitions.length ? '<details class="translation-details"><summary>More meanings</summary>' : ''}
      ${d.alternatives.length ? `<div class="sec">${d.alternatives.map((a) => `<span class="pos">${esc(a.pos || 'other')}</span><div class="chips">${a.terms.map((t) => { const cSi = state.tl === 'si' || hasSi(t); return `<span class="chip${cSi ? ' si' : ''}"${cSi ? ' lang="si"' : ''}>${esc(t)}</span>`; }).join('')}</div>`).join('')}</div>` : ''}
      ${d.definitions.length ? `<div class="sec"><div class="lbl">Definitions</div>${d.definitions.map((m) => `<span class="pos">${esc(m.pos)}</span><ol>${m.items.map((i) => `<li${hasSi(i.def) ? ' class="si" lang="si"' : ''}>${esc(i.def)}${i.example ? `<div class="ex${hasSi(i.example) ? ' si' : ''}">“${esc(i.example)}”</div>` : ''}</li>`).join('')}</ol>`).join('')}</div>` : ''}
      ${d.alternatives.length || d.definitions.length ? '</details>' : ''}`;
    card.querySelector('.srcname').textContent = '';
    const more = card.querySelector('.more'); more.href = d.link; more.textContent = 'Open in Google Translate ↗';
    res.querySelector('.tl').onchange = async (e) => {
      state.tl = e.target.value;
      const read = async (area) => (await chrome.storage[area].get('settings')).settings || {};
      let local = {}, sync = {};
      try { local = await read('local'); } catch { /* keep empty */ }
      try { sync = await read('sync'); } catch { /* sync can be unavailable */ }
      const base = (sync.savedAt || 0) > (local.savedAt || 0) ? sync : local;
      const settings = { ...base, targetLang: state.tl, savedAt: Date.now() };
      await chrome.storage.local.set({ settings });
      try { await chrome.storage.sync.set({ settings }); } catch { /* keep the local copy */ }
      render();
    };
    res.querySelector('[data-a=copy]').onclick = () => navigator.clipboard.writeText(d.translation);
  }

  async function doDefine() {
    const res = card.querySelector('.res');
    const word = state.text.split(/\s+/).slice(0, 4).join(' ');
    const r = await send({ type: 'ink:define', text: word });
    if (!card || state.mode !== 'dictionary') return;
    if (!r.ok) {
      res.innerHTML = `<div class="err">${esc(r.error)}</div><div style="margin-top:8px;color:var(--mut)">Tip: select a single word for dictionary lookups.</div>`;
      return;
    }
    const d = r.data;
    res.innerHTML = `
      <div class="row"><span class="word${hasSi(d.word) ? ' si' : ''}">${esc(d.word)}</span><span class="ph">${esc(d.phonetic)}</span><span style="flex:1"></span>
        <button class="ib" data-a="say" title="Pronounce">${I.speak}</button></div>
      ${d.meanings.map((m) => `
        <div class="sec"><span class="pos">${esc(m.pos)}</span>
          <ol>${m.items.map((i) => `<li${hasSi(i.def) ? ' class="si" lang="si"' : ''}>${esc(i.def)}${i.example ? `<div class="ex${hasSi(i.example) ? ' si' : ''}">“${esc(i.example)}”</div>` : ''}</li>`).join('')}</ol>
          ${m.synonyms?.length ? `<div class="chips"><span class="lbl" style="margin-right:4px">Synonyms</span>${m.synonyms.map((s) => `<span class="chip${hasSi(s) ? ' si' : ''}" data-w="${esc(s)}">${esc(s)}</span>`).join('')}</div>` : ''}
          ${m.antonyms?.length ? `<div class="chips"><span class="lbl" style="margin-right:4px">Antonyms</span>${m.antonyms.map((s) => `<span class="chip${hasSi(s) ? ' si' : ''}" data-w="${esc(s)}">${esc(s)}</span>`).join('')}</div>` : ''}
        </div>`).join('')}`;
    res.querySelector('[data-a=say]').onclick = () => {
      if (d.audio) new Audio(d.audio).play().catch(() => send({ type: 'ink:speak', text: d.word }));
      else send({ type: 'ink:speak', text: d.word });
    };
    res.querySelectorAll('.chip[data-w]').forEach((c) => c.onclick = () => { state.text = c.dataset.w; render(); });
    card.querySelector('.srcname').textContent = d.source;
    if (d.sourceUrl) { const more = card.querySelector('.more'); more.href = d.sourceUrl; more.textContent = 'Source ↗'; }
  }

  function makeDraggable() {
    const hd = card.querySelector('.hd');
    hd.onpointerdown = (e) => {
      if (e.target.closest('button')) return;
      const r = card.getBoundingClientRect(), ox = e.clientX - r.left, oy = e.clientY - r.top;
      const mv = (ev) => {
        dragged = true;
        const W = card.offsetWidth, H = card.offsetHeight;
        card.style.left = Math.min(Math.max(0, ev.clientX - ox), innerWidth - W) + 'px';
        card.style.top = Math.min(Math.max(0, ev.clientY - oy), innerHeight - H) + 'px';
      };
      const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
      addEventListener('pointermove', mv); addEventListener('pointerup', up);
    };
  }

  // Small floating toolbar shown after a text selection in the reader.
  function showBubble(text, rect, extra = []) {
    ensureHost(); hideBubble();
    bubble = document.createElement('div'); bubble.className = 'bubble';
    const btns = [
      ['speak', 'Read', () => window.InkLookup.read ? window.InkLookup.read(text) : send({ type: 'ink:speak', text })],
      ['book', 'Define', () => show({ mode: 'dictionary', text, rect })],
      ['globe', 'Translate', () => show({ mode: 'translate', text, rect })],
      ['search', 'Search', () => {
        if (window.InkLookup.search) window.InkLookup.search(text);
        else send({ type: 'ink:search', text }).then((res) => { if (res?.url) window.KodabraSearch?.open(res.url, res.tabUrl); });
      }],
      ...extra,
    ];
    for (const [ic, label, fn] of btns) {
      const b = document.createElement('button');
      b.innerHTML = (I[ic] || '') + label;
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = (e) => { e.stopPropagation(); hideBubble(); fn(); };
      bubble.appendChild(b);
    }
    root.appendChild(bubble);
    const W = bubble.offsetWidth;
    let x = rect.left + rect.width / 2 - W / 2, y = rect.top - 44;
    if (y < 8) y = rect.bottom + 8;
    bubble.style.left = Math.min(Math.max(8, x), innerWidth - W - 8) + 'px';
    bubble.style.top = y + 'px';
  }

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); }, true);
  // Reader gestures may cancel pointerdown, suppressing the compatibility mousedown.
  window.addEventListener('pointerdown', (e) => {
    if (!host || e.composedPath().includes(host)) return;
    if (bubble && e.button === 0 && !e.shiftKey && window.InkLookup.read) {
      // Blank-area gestures can leave the previous selection intact on mouseup.
      getSelection()?.removeAllRanges();
    }
    hide();
  }, true);

  window.InkLookup = { show, hide, showBubble, hideBubble, LANGS, langName, send };
})();

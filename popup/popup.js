import { getSettings, setSettings } from '../shared/settings.js';
import { enginesFrom, activeEngine, cleanEngine, DEFAULT_ENGINES } from '../shared/search.js';
import { getElevenKey, setElevenKey, listVoices, voiceLabel } from '../shared/eleven.js';

const FIELDS = ['targetLang', 'ttsRate', 'ttsVoice', 'autoOpenPdf', 'showSelectionBubble'];

async function save(patch) {
  return setSettings(patch);
}
export async function initSettings(root, themeRoot) {
  const $ = (id) => root.querySelector('#' + id);
  function paintTheme(id) {
    themeRoot.dataset.theme = id || 'light';
    for (const b of root.querySelectorAll('#themes button')) {
      const on = b.dataset.id === (id || 'light');
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    }
  }

  const s = await getSettings();
  if ((s.ttsVoice || '').startsWith('kokoro:')) { s.ttsVoice = ''; await save({ ttsVoice: '' }); }
  try { await caches.delete('kokoro-voices'); } catch { /* already gone */ }
  try {
    const cache = await caches.open('transformers-cache');
    for (const req of await cache.keys()) if (/kokoro/i.test(req.url)) await cache.delete(req);
  } catch { /* already gone */ }
  for (const b of root.querySelectorAll('#themes button')) {
    b.onclick = async () => { paintTheme(b.dataset.id); await save({ theme: b.dataset.id }); };
  }
  paintTheme(s.theme);

  $('targetLang').innerHTML = window.InkLookup.LANGS.map(([c, n]) => `<option value="${c}">${n}</option>`).join('');
  const systemVoices = await chrome.tts.getVoices();
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  async function paintVoices(eleven = []) {
    const el = $('ttsVoice');
    const cur = el.value || s.ttsVoice || '';
    const sys = systemVoices.map((v) => `<option value="${esc(v.voiceName)}">${esc(v.voiceName)}${v.lang ? ' (' + esc(v.lang) + ')' : ''}</option>`).join('');
    const lab = eleven.length ? `<optgroup label="ElevenLabs">${eleven.map((v) => `<option value="eleven:${esc(v.voice_id)}">${esc(voiceLabel(v))}</option>`).join('')}</optgroup>` : '';
    el.innerHTML = `<option value="">System default</option>${sys}${lab}`;
    if ([...el.options].some((o) => o.value === cur)) el.value = cur;
  }
  await paintVoices();
  const savedKey = await getElevenKey();
  $('elevenKey').value = savedKey;
  $('elevenState').textContent = savedKey ? 'A key is saved on this device.' : '';
  if (savedKey) {
    try { await paintVoices(await listVoices(savedKey)); }
    catch (err) { $('elevenState').textContent = err?.message || 'That key could not load voices.'; }
  }
  $('elevenShow').onclick = () => {
    const input = $('elevenKey');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    $('elevenShow').textContent = show ? 'Hide' : 'Show';
  };
  $('elevenSave').onclick = async () => {
    const key = $('elevenKey').value.trim();
    await setElevenKey(key);
    if (!key) { $('elevenState').textContent = 'Key removed.'; await paintVoices(); return; }
    $('elevenState').textContent = 'Checking the key…';
    try {
      await paintVoices(await listVoices(key));
      $('elevenState').textContent = 'Key saved. Hover Read aloud to choose a voice.';
    } catch (err) {
      $('elevenState').textContent = err?.message || 'That key could not load voices.';
    }
  };
  let engines = enginesFrom(s);
  let engineId = activeEngine(s).id;
  function paintEngines() {
    const box = $('engines');
    box.replaceChildren();
    for (const e of engines) {
      const row = document.createElement('label');
      row.className = 'eng';
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'engine';
      radio.checked = e.id === engineId;
      radio.onchange = async () => { engineId = e.id; await save({ searchEngineId: engineId }); };
      const name = document.createElement('span');
      name.textContent = e.name;
      name.title = e.url;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'remove';
      del.textContent = 'Remove';
      del.setAttribute('aria-label', 'Remove ' + e.name);
      del.onclick = async (ev) => {
        ev.preventDefault();
        engines = engines.filter((x) => x.id !== e.id);
        if (!engines.length) engines = DEFAULT_ENGINES.map((x) => ({ ...x }));
        if (!engines.some((x) => x.id === engineId)) engineId = engines[0].id;
        await save({ searchEngines: engines, searchEngineId: engineId });
        paintEngines();
      };
      row.append(radio, name, del);
      box.append(row);
    }
  }
  paintEngines();
  $('engAdd').onclick = async () => {
    const made = cleanEngine($('engName').value, $('engUrl').value);
    if (!made) {
      $('engState').textContent = 'Enter a name and an https address. Use {q} for the selected text.';
      return;
    }
    engines = [...engines, made];
    engineId = made.id;
    await save({ searchEngines: engines, searchEngineId: engineId });
    $('engName').value = '';
    $('engUrl').value = '';
    $('engState').textContent = made.name + ' is now the engine for Search the web.';
    paintEngines();
  };
  root.querySelectorAll('a[href^="http"]').forEach((a) => {
    a.addEventListener('click', (e) => { e.preventDefault(); chrome.tabs.create({ url: a.href }); });
  });
  const rateLabel = () => { $('ttsRateVal').textContent = (+$('ttsRate').value).toFixed(1) + '×'; };
  for (const k of FIELDS) {
    const el = $(k);
    if (el.type === 'checkbox') el.checked = !!s[k]; else el.value = s[k];
    if (k === 'ttsRate') { rateLabel(); el.addEventListener('input', rateLabel); }
    el.addEventListener('change', () => save({ [k]: el.type === 'checkbox' ? el.checked : el.type === 'range' ? +el.value : el.value }));
  }

  initCompanionUI($);
}

const NATIVE_HOST_ID = 'com.kodabra.reader.companion';

function detectBrowserName() {
  const brands = (navigator.userAgentData?.brands || []).map((b) => String(b?.brand || '')).filter(Boolean);
  const ua = navigator.userAgent || '';
  const all = brands.join(' ') + ' ' + ua;
  if (/\bDia\b/i.test(all)) return 'Dia';
  if (/\bArc\b/i.test(all)) return 'Arc';
  if (/\bEdg\b|Microsoft Edge/i.test(all)) return 'Microsoft Edge';
  if (/\bBrave\b/i.test(all)) return 'Brave';
  if (/\bVivaldi\b/i.test(all)) return 'Vivaldi';
  if (/\bOPR\b|\bOpera\b/i.test(all)) return 'Opera';
  if (brands.some((b) => /Google Chrome/i.test(b))) return 'Google Chrome';
  if (/\bChromium\b/i.test(all)) return 'Chromium';
  if (/\bChrome\b/i.test(ua)) return 'Google Chrome';
  return 'Chromium';
}

function sendCompanionMessage(payload) {
  return new Promise((resolve, reject) => {
    if (typeof chrome?.runtime?.sendNativeMessage !== 'function') {
      reject(new Error('Native messaging API unavailable'));
      return;
    }
    try {
      chrome.runtime.sendNativeMessage(NATIVE_HOST_ID, payload, (response) => {
        const err = chrome.runtime.lastError;
        if (err) reject(new Error(err.message || 'Native host unavailable'));
        else resolve(response || {});
      });
    } catch (e) {
      reject(e);
    }
  });
}

function initCompanionUI($) {
  const section = $('companion-section');
  const stateEl = $('companionState');
  const installBtn = $('companionInstall');
  const uninstallBtn = $('companionUninstall');
  const refreshBtn = $('companionRefresh');
  if (!section || !stateEl || !installBtn || !uninstallBtn || !refreshBtn) return;

  const detected = detectBrowserName();

  async function refreshStatus() {
    stateEl.textContent = `Checking companion status (${detected})…`;
    refreshBtn.disabled = true;
    try {
      const resp = await sendCompanionMessage({ cmd: 'status' });
      if (resp && resp.installed) {
        const b = resp.browser || detected;
        stateEl.textContent = `Installed for ${b}` + (resp.version ? ` (v${resp.version})` : '') + '.';
        installBtn.textContent = 'Reinstall';
        uninstallBtn.hidden = false;
      } else {
        stateEl.textContent = `Not installed · Detected browser: ${detected}.`;
        installBtn.textContent = 'Install companion';
        uninstallBtn.hidden = true;
      }
    } catch {
      stateEl.textContent = `Not installed · Detected browser: ${detected}.`;
      installBtn.textContent = 'Install companion';
      uninstallBtn.hidden = true;
    } finally {
      refreshBtn.disabled = false;
    }
  }

  installBtn.onclick = () => {
    const url = chrome.runtime.getURL('windows-shell/dist/KodabraReader-Setup.exe');
    const a = document.createElement('a');
    a.href = url;
    a.download = 'KodabraReader-Setup.exe';
    a.click();
    stateEl.textContent = `Downloading KodabraReader-Setup.exe — run it to install for ${detected}, then click Refresh.`;
  };

  uninstallBtn.onclick = async () => {
    uninstallBtn.disabled = true;
    installBtn.disabled = true;
    stateEl.textContent = 'Uninstalling Windows companion…';
    try {
      const resp = await sendCompanionMessage({ cmd: 'uninstall' });
      if (resp && resp.error) {
        stateEl.textContent = 'Uninstall failed: ' + resp.error;
      } else {
        await new Promise((r) => setTimeout(r, 1500));
        await refreshStatus();
        return;
      }
    } catch (e) {
      stateEl.textContent = 'Uninstall error: ' + (e?.message || e);
    } finally {
      uninstallBtn.disabled = false;
      installBtn.disabled = false;
    }
  };

  refreshBtn.onclick = () => { void refreshStatus(); };
  void refreshStatus();
}

if (location.pathname === '/popup/popup.html') {
  const viewer = chrome.runtime.getURL('viewer/viewer.html');
  document.getElementById('open').onclick = () => { chrome.tabs.create({ url: viewer + '?open=1' }); window.close(); };
  document.getElementById('library').onclick = () => { chrome.tabs.create({ url: viewer }); window.close(); };
  void initSettings(document, document.documentElement);
}

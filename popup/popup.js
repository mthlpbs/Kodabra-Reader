import { getSettings, setSettings } from '../shared/settings.js';
import { enginesFrom, activeEngine, cleanEngine, DEFAULT_ENGINES } from '../shared/search.js';
import { getElevenKey, setElevenKey, listVoices, voiceLabel } from '../shared/eleven.js';

const FIELDS = ['targetLang', 'ttsRate', 'ttsVoice', 'autoOpenPdf', 'showSelectionBubble'];
const $ = (id) => document.getElementById(id);

async function save(patch) {
  return setSettings(patch);
}
function paintTheme(id) {
  document.documentElement.dataset.theme = id || 'light';
  for (const b of document.querySelectorAll('#themes button')) {
    const on = b.dataset.id === (id || 'light');
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  }
}

(async () => {
  const s = await getSettings();
  if ((s.ttsVoice || '').startsWith('kokoro:')) { s.ttsVoice = ''; await save({ ttsVoice: '' }); }
  try { await caches.delete('kokoro-voices'); } catch { /* already gone */ }
  try {
    const cache = await caches.open('transformers-cache');
    for (const req of await cache.keys()) if (/kokoro/i.test(req.url)) await cache.delete(req);
  } catch { /* already gone */ }
  for (const b of document.querySelectorAll('#themes button')) {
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
  document.querySelectorAll('a[href^="http"]').forEach((a) => {
    a.addEventListener('click', (e) => { e.preventDefault(); chrome.tabs.create({ url: a.href }); });
  });
  const rateLabel = () => { $('ttsRateVal').textContent = (+$('ttsRate').value).toFixed(1) + '×'; };
  for (const k of FIELDS) {
    const el = $(k);
    if (el.type === 'checkbox') el.checked = !!s[k]; else el.value = s[k];
    if (k === 'ttsRate') { rateLabel(); el.addEventListener('input', rateLabel); }
    el.addEventListener('change', () => save({ [k]: el.type === 'checkbox' ? el.checked : el.type === 'range' ? +el.value : el.value }));
  }
})();

const viewer = chrome.runtime.getURL('viewer/viewer.html');
$('open').onclick = () => { chrome.tabs.create({ url: viewer + '?open=1' }); window.close(); };
$('library').onclick = () => { chrome.tabs.create({ url: viewer }); window.close(); };

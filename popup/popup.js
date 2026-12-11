import { getSettings, setSettings } from '../shared/settings.js';
import { enginesFrom, activeEngine, cleanEngine, DEFAULT_ENGINES } from '../shared/search.js';
import { getElevenKey, setElevenKey, listVoices, listSpeechModels, getSubscription, voicesForPlan, voiceLabel } from '../shared/eleven.js';
import { listFolders, addFolderHandle, addFolderByPath, removeFolder, setFolderRootUrl, onFoldersChanged } from '../shared/folders.js';
import { normalizeFolderRootUrl } from '../shared/folder-filter.js';

const FIELDS = ['targetLang', 'ttsRate', 'ttsVoice', 'elevenModel', 'autoOpenPdf', 'showSelectionBubble', 'syncThemeWithPage'];

async function save(patch) {
  return setSettings(patch);
}
export async function initSettings(root, themeRoot) {
  const $ = (id) => root.querySelector('#' + id);
  function paintTheme(id) {
    const safe = id || 'light';
    themeRoot.dataset.theme = safe;
    try { localStorage.setItem('kodabra:theme', safe); } catch {}
    for (const b of root.querySelectorAll('#themes button')) {
      const on = b.dataset.id === safe;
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
  const tabBar = root.querySelector('.tabs');
  const tabs = [...root.querySelectorAll('[role="tab"]')];
  const panes = [...root.querySelectorAll('[role="tabpanel"]')];
  const activateTab = (tabId, focusTab = false) => {
    const idx = Math.max(0, tabs.findIndex((t) => t.dataset.tab === tabId));
    tabBar?.style.setProperty('--tab-i', String(idx));
    for (const t of tabs) {
      const active = t.dataset.tab === tabId;
      t.classList.toggle('on', active);
      t.setAttribute('aria-selected', active ? 'true' : 'false');
      t.tabIndex = active ? 0 : -1;
      if (active && focusTab) t.focus();
    }
    for (const p of panes) {
      const show = p.dataset.pane === tabId;
      const wasHidden = p.hidden;
      p.hidden = !show;
      if (show && wasHidden) {
        p.classList.remove('pane-enter');
        void p.offsetWidth;
        p.classList.add('pane-enter');
      }
    }
  };
  tabs.forEach((t, idx) => {
    t.onclick = () => activateTab(t.dataset.tab);
    t.onkeydown = (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const next = tabs[(idx + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      if (next) activateTab(next.dataset.tab, true);
    };
  });
  for (const b of root.querySelectorAll('#themes button')) {
    b.onclick = async () => { paintTheme(b.dataset.id); await save({ theme: b.dataset.id }); };
  }
  paintTheme(s.theme);

  $('targetLang').innerHTML = window.InkLookup.LANGS.map(([c, n]) => `<option value="${c}">${n}</option>`).join('');
  const systemVoices = await chrome.tts.getVoices();
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let elevenVoices = [];
  let elevenModels = [];

  function syncElevenVoiceSelect() {
    const elVoice = $('elevenVoice');
    if (!elVoice) return;
    const cur = s.ttsVoice || '';
    if (cur.startsWith('eleven:') && [...elVoice.options].some((o) => o.value === cur)) {
      elVoice.value = cur;
    } else {
      elVoice.value = '';
    }
  }

  function paintModels(models = elevenModels) {
    elevenModels = Array.isArray(models) ? models : [];
    const elModel = $('elevenModel');
    if (!elModel) return;
    const cur = s.elevenModel || elModel.value || '';
    if (!elevenModels.length) {
      elModel.innerHTML = '<option value="eleven_flash_v2_5">Flash v2.5</option>';
    } else {
      elModel.innerHTML = elevenModels.map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
    }
    const pick = (cur && [...elModel.options].some((o) => o.value === cur))
      ? cur
      : ([...elModel.options].find((o) => o.value === 'eleven_flash_v2_5')?.value || elModel.options[0]?.value || '');
    if (pick) elModel.value = pick;
  }

  async function paintVoices(eleven = elevenVoices) {
    elevenVoices = Array.isArray(eleven) ? eleven : [];
    const el = $('ttsVoice');
    const elVoice = $('elevenVoice');
    const cur = s.ttsVoice ?? el.value ?? '';
    const sys = systemVoices.map((v) => `<option value="${esc(v.voiceName)}">${esc(v.voiceName)}${v.lang ? ' (' + esc(v.lang) + ')' : ''}</option>`).join('');
    const labOpts = elevenVoices.map((v) => `<option value="eleven:${esc(v.voice_id)}">${esc(voiceLabel(v))}</option>`).join('');
    const lab = elevenVoices.length ? `<optgroup label="ElevenLabs">${labOpts}</optgroup>` : '';
    el.innerHTML = `<option value="">System default</option>${sys}${lab}`;
    if ([...el.options].some((o) => o.value === cur)) el.value = cur;
    if (elVoice) {
      elVoice.innerHTML = `<option value="">Choose ElevenLabs voice…</option>${labOpts}`;
      syncElevenVoiceSelect();
    }
  }

  async function loadElevenData(key) {
    const controls = $('elevenControls');
    if (!key) {
      if (controls) controls.hidden = true;
      await paintVoices([]);
      paintModels([]);
      return;
    }
    const [voices, sub, models] = await Promise.all([
      listVoices(key),
      getSubscription(key).catch(() => null),
      listSpeechModels(key).catch(() => []),
    ]);
    const filtered = voicesForPlan(voices, sub);
    await paintVoices(filtered);
    paintModels(models);
    if (controls) controls.hidden = !(filtered.length || models.length);
  }

  await paintVoices([]);
  paintModels([]);
  const savedKey = await getElevenKey();
  $('elevenKey').value = savedKey;
  $('elevenState').textContent = savedKey ? 'A key is saved on this device.' : '';
  if (savedKey) {
    try { await loadElevenData(savedKey); }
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
    if (!key) {
      $('elevenState').textContent = 'Key removed.';
      await loadElevenData('');
      return;
    }
    $('elevenState').textContent = 'Checking the key…';
    try {
      await loadElevenData(key);
      $('elevenState').textContent = 'Key saved. Pick a voice and model below.';
    } catch (err) {
      if ($('elevenControls')) $('elevenControls').hidden = true;
      $('elevenState').textContent = err?.message || 'That key could not load voices.';
    }
  };
  $('elevenVoice')?.addEventListener('change', async () => {
    const val = $('elevenVoice').value;
    if (!val) return;
    s.ttsVoice = val;
    if ($('ttsVoice') && [...$('ttsVoice').options].some((o) => o.value === val)) {
      $('ttsVoice').value = val;
    }
    await save({ ttsVoice: val });
  });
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
      const copy = document.createElement('div');
      copy.className = 'eng-copy';
      const name = document.createElement('span');
      name.className = 'eng-name';
      name.textContent = e.name;
      const addr = document.createElement('span');
      addr.className = 'eng-url';
      addr.textContent = e.url;
      name.title = e.url;
      copy.append(name, addr);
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
      row.append(radio, copy, del);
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
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = !!s[k];
    else if (s[k] != null && (el.tagName !== 'SELECT' || [...el.options].some((o) => o.value === s[k]))) el.value = s[k];
    if (k === 'ttsRate') { rateLabel(); el.addEventListener('input', rateLabel); }
    el.addEventListener('change', async () => {
      const val = el.type === 'checkbox' ? el.checked : el.type === 'range' ? +el.value : el.value;
      s[k] = val;
      if (k === 'ttsVoice') syncElevenVoiceSelect();
      if (k === 'syncThemeWithPage' && val) {
        const latest = await getSettings();
        const p = latest.pageTheme;
        if (p && p !== 'adaptive') {
          paintTheme(p);
          await save({ syncThemeWithPage: true, theme: p });
          return;
        }
      }
      await save({ [k]: val });
    });
  }

  const onStorageChanged = (ch, area) => {
    if (!themeRoot?.isConnected) {
      chrome.storage?.onChanged?.removeListener?.(onStorageChanged);
      return;
    }
    if (area !== 'local') return;
    if (ch.elevenLabsKey) {
      const nextKey = ch.elevenLabsKey.newValue || '';
      if ($('elevenKey')) $('elevenKey').value = nextKey;
      $('elevenState').textContent = nextKey ? 'A key is saved on this device.' : 'Key removed.';
      loadElevenData(nextKey).catch(() => {});
    }
    const next = ch.settings?.newValue;
    if (!next) return;
    Object.assign(s, next);
    paintTheme(next.theme || 'light');
    for (const k of FIELDS) {
      const el = $(k);
      if (!el || next[k] == null) continue;
      if (el.type === 'checkbox') el.checked = !!next[k];
      else if (el.tagName !== 'SELECT' || [...el.options].some((o) => o.value === String(next[k]))) el.value = next[k];
    }
    rateLabel();
    syncElevenVoiceSelect();
  };
  chrome.storage?.onChanged?.addListener?.(onStorageChanged);

  initCompanionUI($);
  initFoldersUI($, themeRoot);
}

function formatFolderDisplayPath(rootUrl) {
  if (!rootUrl) return '';
  let s = String(rootUrl);
  if (/^file:\/\/\/[A-Za-z]:/i.test(s)) s = s.slice(8).replace(/\//g, '\\');
  else if (/^file:\/\//i.test(s)) s = '\\\\' + s.slice(7).replace(/\//g, '\\');
  try { return decodeURIComponent(s); }
  catch { return s; }
}

function initFoldersUI($, themeRoot) {
  const listEl = $('folderList');
  const stateEl = $('folderState');
  const addBtn = $('folderAdd');
  if (!listEl || !addBtn) return;

  async function paintFolders() {
    const folders = await listFolders();
    listEl.replaceChildren();
    if (!folders.length) {
      const empty = document.createElement('div');
      empty.className = 'folder-empty';
      empty.textContent = 'Add folders to browse supported books and Markdown files from Home.';
      listEl.append(empty);
      return;
    }
    for (const f of folders) {
      const item = document.createElement('div');
      item.className = 'folder-item';

      const row = document.createElement('div');
      row.className = 'folder-row';
      row.innerHTML = '<svg class="folder-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

      const copy = document.createElement('div');
      copy.className = 'folder-copy';
      const name = document.createElement('span');
      name.className = 'folder-name';
      name.textContent = f.name;
      name.title = f.name;
      copy.append(name);

      const displayPath = formatFolderDisplayPath(f.rootUrl);
      if (displayPath) {
        const pathEl = document.createElement('span');
        pathEl.className = 'folder-path';
        pathEl.textContent = displayPath;
        pathEl.title = displayPath;
        copy.append(pathEl);
      }

      const btns = document.createElement('div');
      btns.className = 'folder-row-btns';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'edit-path';
      editBtn.textContent = f.rootUrl ? 'Edit path' : 'Set path';
      editBtn.setAttribute('aria-label', 'Set disk path for ' + f.name);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'remove';
      del.textContent = 'Remove';
      del.setAttribute('aria-label', 'Remove folder ' + f.name);
      del.onclick = async () => {
        await removeFolder(f.key);
        if (stateEl) stateEl.textContent = `Removed "${f.name}".`;
        await paintFolders();
      };

      const editor = document.createElement('div');
      editor.className = 'folder-path-edit';
      editor.hidden = true;
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.placeholder = 'e.g. D:\\Books or file:///D:/Books';
      inp.value = displayPath;
      const savePathBtn = document.createElement('button');
      savePathBtn.type = 'button';
      savePathBtn.className = 'pri';
      savePathBtn.textContent = 'Save';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'quiet';
      cancelBtn.textContent = 'Cancel';

      const commitPath = async () => {
        const raw = inp.value.trim();
        if (raw && !normalizeFolderRootUrl(raw)) {
          if (stateEl) stateEl.textContent = 'Enter a full path like D:\\Books or file:///D:/Books.';
          return;
        }
        const saved = await setFolderRootUrl(f.key, raw);
        editor.hidden = true;
        if (stateEl) stateEl.textContent = saved ? `Saved path for "${f.name}".` : `Cleared path for "${f.name}".`;
        await paintFolders();
      };
      savePathBtn.onclick = commitPath;
      cancelBtn.onclick = () => { editor.hidden = true; };
      inp.onkeydown = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); void commitPath(); }
        else if (e.key === 'Escape') { e.preventDefault(); editor.hidden = true; }
      };
      editBtn.onclick = () => {
        editor.hidden = !editor.hidden;
        if (!editor.hidden) { inp.value = formatFolderDisplayPath(f.rootUrl); inp.focus(); inp.select(); }
      };
      editor.append(inp, savePathBtn, cancelBtn);

      btns.append(editBtn, del);
      row.append(copy, btns);
      item.append(row, editor);
      listEl.append(item);
    }
  }

  addBtn.onclick = async () => {
    if (location.pathname === '/popup/popup.html') {
      chrome.tabs.create({ url: chrome.runtime.getURL('viewer/viewer.html?addFolder=1') });
      window.close();
      return;
    }
    if (typeof window.showDirectoryPicker !== 'function') {
      if (stateEl) stateEl.textContent = 'Folder picking is unavailable in this browser.';
      return;
    }
    try {
      const handle = await window.showDirectoryPicker({ mode: 'read' });
      const res = await addFolderHandle(handle);
      if (res && stateEl) {
        stateEl.textContent = res.added ? `Added "${res.name}" to Home.` : `"${res.name}" is already in Home.`;
      }
      await paintFolders();
    } catch (e) {
      if (e?.name !== 'AbortError' && stateEl) {
        stateEl.textContent = e?.message || 'Could not add folder.';
      }
    }
  };

  const addPathBtn = $('folderAddPath');
  const addPathForm = $('folderAddPathForm');
  const addPathInp = $('folderAddPathInput');
  const addPathSave = $('folderAddPathSave');
  const addPathCancel = $('folderAddPathCancel');
  if (addPathBtn && addPathForm && addPathInp && addPathSave && addPathCancel) {
    addPathBtn.onclick = () => {
      addPathForm.hidden = !addPathForm.hidden;
      if (!addPathForm.hidden) {
        addPathInp.focus();
        addPathInp.select();
      }
    };
    addPathCancel.onclick = () => { addPathForm.hidden = true; };
    const submitPath = async () => {
      const raw = addPathInp.value.trim();
      if (!raw) return;
      const res = await addFolderByPath(raw);
      if (!res) {
        if (stateEl) stateEl.textContent = 'Enter a full path like D:\\Libraryspace or file:///D:/Libraryspace.';
        return;
      }
      addPathInp.value = '';
      addPathForm.hidden = true;
      if (stateEl) stateEl.textContent = res.added ? `Added "${res.name}" to Home.` : `"${res.name}" is already in Home.`;
      await paintFolders();
    };
    addPathSave.onclick = submitPath;
    addPathInp.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); void submitPath(); }
      else if (e.key === 'Escape') { e.preventDefault(); addPathForm.hidden = true; }
    };
  }

  const unsub = onFoldersChanged(() => {
    if (!themeRoot?.isConnected) {
      unsub();
      return;
    }
    void paintFolders();
  });

  void paintFolders();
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

function isWindowsPlatform() {
  const plat = String(navigator.userAgentData?.platform || navigator.platform || '').toLowerCase();
  if (plat) return plat.includes('win');
  return /windows/i.test(navigator.userAgent || '');
}

function initCompanionUI($) {
  const section = $('companion-section');
  const pill = $('companionStatusPill');
  const stateEl = $('companionState');
  const installBtn = $('companionInstall');
  const uninstallBtn = $('companionUninstall');
  const refreshBtn = $('companionRefresh');
  if (!section || !stateEl || !installBtn || !uninstallBtn || !refreshBtn) return;

  const setStatus = (state, text) => {
    if (pill) pill.dataset.state = state;
    stateEl.textContent = text;
  };

  if (!isWindowsPlatform()) {
    setStatus('unsupported', 'Unavailable on this OS — companion is currently available only for Windows.');
    installBtn.disabled = true;
    uninstallBtn.hidden = true;
    refreshBtn.onclick = () => setStatus('unsupported', 'Unavailable on this OS — companion is currently available only for Windows.');
    return;
  }

  const detected = detectBrowserName();

  async function refreshStatus() {
    setStatus('checking', `Checking companion status (${detected})…`);
    refreshBtn.disabled = true;
    try {
      const resp = await sendCompanionMessage({ cmd: 'status' });
      if (resp && resp.installed) {
        const b = resp.browser || detected;
        setStatus('installed', `Installed for ${b}` + (resp.version ? ` (v${resp.version})` : '') + '.');
        installBtn.textContent = 'Reinstall';
        uninstallBtn.hidden = false;
      } else {
        setStatus('missing', `Not installed · Detected browser: ${detected}.`);
        installBtn.textContent = 'Install companion';
        uninstallBtn.hidden = true;
      }
    } catch {
      setStatus('missing', `Not installed · Detected browser: ${detected}.`);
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
    setStatus('checking', `Downloading KodabraReader-Setup.exe — run it to install for ${detected}, then select Refresh.`);
  };

  uninstallBtn.onclick = async () => {
    uninstallBtn.disabled = true;
    installBtn.disabled = true;
    setStatus('checking', 'Uninstalling Windows companion…');
    try {
      const resp = await sendCompanionMessage({ cmd: 'uninstall' });
      if (resp && resp.error) {
        setStatus('missing', 'Uninstall failed: ' + resp.error);
      } else {
        await new Promise((r) => setTimeout(r, 1500));
        await refreshStatus();
        return;
      }
    } catch (e) {
      setStatus('missing', 'Uninstall error: ' + (e?.message || e));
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

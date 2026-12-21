import { showPdfAction } from './pdf/pdf-actions.js';
import { previewFor, isFilePreview } from './file-preview.js';
import { $, $$, h, icon, esc, toast, loading, modal, prompt as promptDialog, showMenu, hideMenu, Library, HistoryStore, formatIconUrl, openSettingsPanel } from './util.js';
import { formatSourcePath } from './source-path.js';
import { readFileProperties, showDocumentProperties } from './document-properties.js';
import {
  filterAndSortDirEntries,
  groupHistoryEntries,
  normalizeFolderRootUrl,
  buildFolderFileUrl,
  inferFolderRootUrl,
  candidateRootUrlsForFolderName,
} from '../shared/folder-filter.js';
import {
  listFolders,
  addFolderHandle,
  addFolderByPath,
  replaceFolderHandle,
  removeFolder,
  setFolderRootUrl,
  onFoldersChanged,
  queryFolderPermission,
  requestFolderPermission,
  readFolderEntries,
  readLocalFolderByUrl,
} from '../shared/folders.js';
import { getSyncThumb, getOrExtractThumb, peekSubfolderPreview } from './thumb-cache.js';
import { isLandscapeDimensions } from './thumb-helpers.js';

const FOLDER_UID_SEQ_INIT = 0;
let folderGradSeq = FOLDER_UID_SEQ_INIT;
function folderIconHtml() {
  const id = ++folderGradSeq;
  return `<div class="dir-folder-icon">
    <svg class="dir-back" viewBox="0 0 120 98" aria-hidden="true">
      <defs>
        <linearGradient id="fg-b-${id}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#f2b229"/>
          <stop offset="100%" stop-color="#d4890d"/>
        </linearGradient>
      </defs>
      <path d="M8 14C8 9.6 11.6 6 16 6H44C47.2 6 50.1 7.6 51.9 10.3L56.5 17H104C108.4 17 112 20.6 112 25V84C112 88.4 108.4 92 104 92H16C11.6 92 8 88.4 8 84V14Z" fill="url(#fg-b-${id})"/>
      <rect x="13" y="21" width="94" height="65" rx="5" fill="#fff3cf" opacity=".88"/>
    </svg>
    <div class="dir-peek"></div>
    <svg class="dir-front dir-front-closed" viewBox="0 0 120 98" aria-hidden="true">
      <defs>
        <linearGradient id="fg-f-${id}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#ffe175"/>
          <stop offset="55%" stop-color="#ffca38"/>
          <stop offset="100%" stop-color="#f0a818"/>
        </linearGradient>
      </defs>
      <path class="dir-front-path" d="M8 31C8 27.1 11.1 24 15 24H43.5C46.7 24 49.7 22.5 51.6 20L53.4 17.6C54.9 15.6 57.2 14.5 59.7 14.5H104C108.4 14.5 112 18.1 112 22.5V84C112 88.4 108.4 92 104 92H16C11.6 92 8 88.4 8 84V31Z" fill="url(#fg-f-${id})"/>
      <path class="dir-front-rim" d="M15 24.5H43.5C46.9 24.5 50 22.9 52 20.3L53.8 17.9C55.2 16 57.4 15 59.7 15H104C108.1 15 111.5 18.4 111.5 22.5" fill="none" stroke="#fff6c4" stroke-width="1.2" opacity=".75"/>
    </svg>
  </div>`;
}

const OPEN_FLAP_PATH = 'M8 54C8 50.7 10.7 48 14 48H106C109.3 48 112 50.7 112 54V84C112 88.4 108.4 92 104 92H16C11.6 92 8 88.4 8 84V54Z';
const OPEN_FLAP_RIM = 'M14 48.5H106C109 48.5 111.5 51 111.5 54';

function applyFolderPeek(tileEl, peek) {
  if (!tileEl || !peek) return;
  const iconBox = tileEl.querySelector('.dir-folder-icon');
  const peekBox = tileEl.querySelector('.dir-peek');
  if (!iconBox || !peekBox) return;
  if (peek.kind === 'cover' && peek.src) {
    peekBox.replaceChildren(h('img', { class: 'dir-peek-img', src: peek.src, alt: '' }));
  } else if (peek.kind === 'doc') {
    const tag = esc((peek.format || 'DOC').toUpperCase());
    peekBox.innerHTML = `<div class="dir-peek-doc"><span class="dir-peek-doc-tag" data-fmt="${esc(peek.format || '')}">${tag}</span><span class="dir-peek-lines"></span></div>`;
  } else {
    return;
  }
  iconBox.classList.add('has-peek');
  iconBox.querySelector('.dir-front-path')?.setAttribute('d', OPEN_FLAP_PATH);
  iconBox.querySelector('.dir-front-rim')?.setAttribute('d', OPEN_FLAP_RIM);
}

const DIRECTORY_PREFS = 'kodabra:directory:';
const VALID_SORTS = new Set(['recent', 'name', 'format', 'size']);
const SORT_LABELS = { recent: 'Recent', name: 'Name', format: 'Type', size: 'Size' };

const formatSize = (b) => (!b ? '' : b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.ceil(b / 1024) + ' KB');

const formatClockTime = (ts, sameDay) => {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    if (sameDay) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
};

function formatBadgeHtml(format) {
  const url = formatIconUrl(format);
  const label = esc((format || '').toUpperCase());
  return url ? `<img class="fmt-badge" src="${url}" alt="${label}">` : `<span class="fmt">${label}</span>`;
}

function coverHtml(item, src) {
  if (isFilePreview(src)) {
    const label = item.format === 'pdf' ? 'Password-protected PDF' : item.format.toUpperCase();
    return '<img class="cover-img file-preview" src="' + esc(src) + '" alt="' + label + '">';
  }
  if (!src) return '<div class="file-preview blank-sheet">' + formatBadgeHtml(item.format) + '</div>';
  return '<img class="cover-img" src="' + esc(src) + '" alt="">' + formatBadgeHtml(item.format);
}

function replaceCover(slot, item, src) {
  slot.querySelectorAll('.cover-img,.blank-sheet,.fmt-badge,.fmt').forEach(node => node.remove());
  slot.classList.remove('is-landscape');
  slot.style.aspectRatio = '';
  slot.insertAdjacentHTML('afterbegin', coverHtml(item, src));
  const img = slot.querySelector('.cover-img');
  if (img) syncCoverOrientation(slot, img);
}

function rowThumbHtml(item) {
  const src = previewFor(item);
  if (isFilePreview(src)) return '<div class="home-row-thumb is-icon">' + coverHtml(item, src) + '</div>';
  if (item.cover) {
    return `<div class="home-row-thumb"><img src="${esc(item.cover)}" alt=""></div>`;
  }
  return '<div class="home-row-thumb is-icon">' + coverHtml(item, '') + '</div>';
}

function syncCoverOrientation(coverEl, imgEl) {
  if (!coverEl || !imgEl) return;
  imgEl.addEventListener('error', () => {
    if (!coverEl.contains(imgEl)) return;
    const format = coverEl.querySelector('.fmt-badge')?.alt || imgEl.alt;
    replaceCover(coverEl, { format: format.toLowerCase() }, '');
  }, { once: true });
  const apply = () => {
    const w = imgEl.naturalWidth || 0;
    const hPx = imgEl.naturalHeight || 0;
    if (!w || !hPx) return;
    if (isLandscapeDimensions(w, hPx)) {
      coverEl.classList.add('is-landscape');
      coverEl.style.aspectRatio = `${w} / ${hPx}`;
    } else {
      coverEl.classList.remove('is-landscape');
      coverEl.style.aspectRatio = '';
    }
  };
  if (imgEl.complete && imgEl.naturalWidth > 0) apply();
  else imgEl.addEventListener('load', apply, { once: true });
}

function syncRowThumbOrientation(container) {
  if (!container) return;
  const thumb = container.querySelector('.home-row-thumb:not(.is-icon)');
  const img = thumb?.querySelector('img');
  if (!thumb || !img) return;
  const apply = () => {
    const w = img.naturalWidth || 0;
    const hPx = img.naturalHeight || 0;
    if (!w || !hPx) return;
    thumb.classList.toggle('is-landscape', isLandscapeDimensions(w, hPx));
  };
  if (img.complete && img.naturalWidth > 0) apply();
  else img.addEventListener('load', apply, { once: true });
}

export function initHome(actions) {
  let activeView = 'library'; // 'library' | 'history' | 'folder'
  let viewMode = 'grid';
  let sortBy = 'name';
  let searchQuery = '';
  let currentDirectory = '';

  function restoreDirectory() {
    const path = activeView === 'folder'
      ? [selectedRootKey, ...folderStack.slice(1).map(entry => entry.name)] : [];
    const key = DIRECTORY_PREFS + JSON.stringify([activeView, ...path]);
    if (key === currentDirectory) return;
    currentDirectory = key;
    let prefs;
    try { prefs = JSON.parse(localStorage.getItem(key)); } catch {}
    viewMode = prefs?.viewMode === 'list' ? 'list' : 'grid';
    sortBy = VALID_SORTS.has(prefs?.sortBy) ? prefs.sortBy : 'name';
  }

  function saveDirectory() {
    try { localStorage.setItem(currentDirectory, JSON.stringify({ viewMode, sortBy })); } catch {}
  }

  let folders = [];
  let libraryItems = [];
  let historyItems = [];
  let selectedRootKey = '';
  let folderStack = []; // [{ name, handle, rootKey? }]
  let visibleEntries = [];
  let rawDirEntries = [];
  let folderPerm = 'granted';
  let folderErr = '';
  let folderLoading = false;
  let folderPathDraft = '';
  let folderPathHint = '';
  let renderSeq = 0;
  let thumbObserver = null;
  let thumbAbort = null;

  function teardownThumbWork() {
    if (thumbObserver) {
      thumbObserver.disconnect();
      thumbObserver = null;
    }
    if (thumbAbort) {
      thumbAbort.abort();
      thumbAbort = null;
    }
  }

  const openBtn = $('#btn-home-open');
  const openPop = $('#home-open-pop');
  const openDrop = $('#open-drop');
  const openTabs = [...document.querySelectorAll('[data-open-tab]')];
  const paneFile = $('#open-pane-file');
  const paneUrl = $('#open-pane-url');
  const urlForm = $('#url-form');
  const urlInput = $('#url-input');
  const browseBtn = $('#btn-open-browse');
  const newMdBtn = $('#btn-open-new-md');

  const railLib = $('#rail-library');
  const railHist = $('#rail-history');
  const railLibCount = $('#rail-lib-count');
  const railHistCount = $('#rail-hist-count');
  const railFolders = $('#rail-folders');
  const railAddFolder = $('#btn-rail-add-folder');

  const homeTitle = $('#home-title');
  const homeCrumbs = $('#home-crumbs');
  const searchInput = $('#home-search');
  const searchClear = $('#home-search-clear');
  const sortBtn = $('#btn-home-sort');
  const sortLbl = $('#home-sort-lbl');
  const viewToggle = $('#home-view-toggle');
  const barActions = $('#home-bar-actions');
  const homeContent = $('#home-content');

  /* ---------------- Open Dropdown Popover ---------------- */
  function setOpenTab(tab) {
    const isUrl = tab === 'url';
    for (const t of openTabs) {
      const on = t.dataset.openTab === tab;
      t.classList.toggle('on', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    }
    if (paneFile) paneFile.hidden = isUrl;
    if (paneUrl) paneUrl.hidden = !isUrl;
    if (isUrl && urlInput) requestAnimationFrame(() => urlInput.focus());
  }

  function positionOpenPop() {
    if (!openBtn || !openPop) return;
    const r = openBtn.getBoundingClientRect();
    const top = Math.max(10, Math.round(r.bottom + 8));
    const right = Math.max(10, Math.round(innerWidth - r.right));
    openPop.style.top = `${top}px`;
    openPop.style.right = `${right}px`;
    openPop.style.left = 'auto';
  }

  function openDropdown(tab = 'file') {
    if (!openPop || !openBtn) return;
    hideMenu();
    setOpenTab(tab);
    openPop.hidden = false;
    openBtn.setAttribute('aria-expanded', 'true');
    positionOpenPop();
    if (tab === 'url' && urlInput) requestAnimationFrame(() => urlInput.select());
  }

  function closeDropdown() {
    if (!openPop || !openBtn || openPop.hidden) return;
    openPop.hidden = true;
    openBtn.setAttribute('aria-expanded', 'false');
    openDrop?.classList.remove('over');
  }

  if (openBtn) {
    openBtn.onclick = (e) => {
      e.stopPropagation();
      if (openPop?.hidden) openDropdown('file');
      else closeDropdown();
    };
  }
  for (const t of openTabs) {
    t.onclick = () => setOpenTab(t.dataset.openTab || 'file');
  }
  if (openDrop) {
    openDrop.onclick = () => { closeDropdown(); actions.pickLocalFile(); };
    openDrop.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        closeDropdown();
        actions.pickLocalFile();
      }
    };
    openDrop.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openDrop.classList.add('over');
    });
    openDrop.addEventListener('dragleave', (e) => {
      if (!openDrop.contains(e.relatedTarget)) openDrop.classList.remove('over');
    });
    openDrop.addEventListener('drop', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      openDrop.classList.remove('over');
      closeDropdown();
      await actions.openDroppedEntry(e.dataTransfer);
    });
  }
  if (browseBtn) browseBtn.onclick = () => { closeDropdown(); actions.pickLocalFile(); };
  if (newMdBtn) newMdBtn.onclick = () => { closeDropdown(); actions.newMarkdown(); };
  if (urlForm && urlInput) {
    urlForm.onsubmit = (e) => {
      e.preventDefault();
      const v = urlInput.value.trim();
      if (!v) return;
      closeDropdown();
      urlInput.value = '';
      actions.openUrl(v);
    };
  }

  addEventListener('pointerdown', (e) => {
    if (!openPop || openPop.hidden) return;
    if (e.target.closest?.('#home-open-pop, #btn-home-open, #ctx-menu, #ctx-submenu')) return;
    closeDropdown();
  }, true);
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && openPop && !openPop.hidden) {
      e.preventDefault();
      closeDropdown();
      openBtn?.focus();
    }
  });
  addEventListener('resize', () => {
    if (openPop && !openPop.hidden) positionOpenPop();
  });

  async function resolveFolderRootUrl(f) {
    if (!f) return '';
    if (f.rootUrl) return f.rootUrl;
    const cands = candidateRootUrlsForFolderName(f.name, [...libraryItems, ...historyItems]);
    for (const cand of cands) {
      try {
        await readLocalFolderByUrl(cand);
        f.rootUrl = cand;
        await setFolderRootUrl(f.key, cand, { silent: true });
        return cand;
      } catch (e) {
        if (e?.code === 'DIR_FETCH_BLOCKED') break;
      }
    }
    return '';
  }

  function tryInferAndSaveRootUrl(entries) {
    const rootFolder = folders.find((f) => f.key === selectedRootKey);
    if (!rootFolder) return '';
    if (rootFolder.rootUrl) return rootFolder.rootUrl;
    const stackNames = folderStack.map((c) => c.name);
    const inferred = inferFolderRootUrl(stackNames, entries, [...libraryItems, ...historyItems]);
    if (inferred) {
      rootFolder.rootUrl = inferred;
      void setFolderRootUrl(rootFolder.key, inferred, { silent: true });
    }
    return inferred;
  }

  function currentFolderFileContext(entry) {
    const rootFolder = folders.find((f) => f.key === selectedRootKey);
    const rootUrl = rootFolder?.rootUrl || (entry.kind === 'file' ? tryInferAndSaveRootUrl([entry]) : '');
    const subSegments = [...folderStack.slice(1).map((c) => c.name), entry.name];
    const relPath = [...folderStack.map((c) => c.name), entry.name].join('/');
    const fullFileUrl = entry?.fileUrl || (rootUrl ? buildFolderFileUrl(rootUrl, subSegments) : '');
    return { rootFolder, rootUrl, subSegments, relPath, fullFileUrl };
  }

  /* ---------------- Data Opening & Actions ---------------- */
  const opening = new Set();
  async function openItemRecord(m, pdfAction) {
    if (!m || opening.has(m.id)) return;
    opening.add(m.id);
    const history = activeView === 'history';
    const remove = {
      label: history ? 'Remove from history' : 'Remove from library',
      run: async () => {
        await (history ? HistoryStore : Library).remove(m.id);
        await render();
      },
    };
    loading(true, 'Opening in Kodabra Reader…', { filename: m.name });
    try {
      if (!pdfAction && await actions.openInPlace(m)) return;
      const handle = await Library.getHandle(m.id);
      if (handle && await actions.openFromHandle(handle, m, { pdfAction })) return;
      if (m.source) return await actions.openUrl(m.source, '', { libId: m.id, remove, pdfAction });
      await actions.fileUnavailable(m.name, { remove });
    } finally {
      opening.delete(m.id);
      loading(false);
    }
  }

  async function openFolderFileEntry(entry, pdfAction) {
    teardownThumbWork();
    const dirHandle = folderStack.at(-1)?.handle || null;
    const { relPath, fullFileUrl } = currentFolderFileContext(entry);
    loading(true, 'Opening in Kodabra Reader…', { filename: entry.name });
    try {
      if (!pdfAction && fullFileUrl && (entry.format === 'pdf' || entry.format === 'txt')) {
        if (await actions.openInPlace({ source: fullFileUrl, format: entry.format })) return;
      }
      if (entry.fileUrl && !entry.handle) {
        const res = await fetch(entry.fileUrl, { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        await actions.openBuffer(res, entry.name, {
          source: fullFileUrl, pdfAction,
          displayPath: relPath,
        });
        return;
      }
      const file = await entry.handle.getFile();
      await actions.openBuffer(file, file.name, {
        handle: entry.handle,
        dirHandle,
        source: fullFileUrl, pdfAction,
        displayPath: relPath,
        lastModified: file.lastModified,
      });
    } catch (e) {
      if (entry.handle && entry.fileUrl) {
        try {
          const res = await fetch(entry.fileUrl, { cache: 'no-store' });
          if (res.ok) {
            await actions.openBuffer(res, entry.name, {
              source: fullFileUrl, pdfAction,
              displayPath: relPath,
            });
            return;
          }
        } catch { /* fall through to toast */ }
      }
      await actions.fileUnavailable(entry.name, {
        checkAccess: !entry.handle && /^file:/i.test(entry.fileUrl),
        refresh: () => loadCurrentFolder(),
      });
    } finally {
      loading(false);
    }
  }

  async function openInNewTab(m) {
    if (!m) return;
    let url = chrome.runtime.getURL('viewer/viewer.html') + `?id=${encodeURIComponent(m.id)}`;
    if (m.source) {
      url = chrome.runtime.getURL('viewer/viewer.html') + `?file=${encodeURIComponent(m.source)}&id=${encodeURIComponent(m.id)}`;
    } else if (m.displayPath) {
      const encPath = String(m.displayPath).split('/').filter(Boolean).map(encodeURIComponent).join('/');
      if (encPath) url = chrome.runtime.getURL('viewer/viewer.html') + `?path=${encPath}&id=${encodeURIComponent(m.id)}`;
    }
    chrome.tabs.create({ url });
  }

  function showDetailsModal(m) {
    m = { ...libraryItems.find(({ id }) => id === m.id), ...m };
    return showFileProperties(m, async (signal) => {
      const handle = await Library.getHandle(m.id);
      return getPropertiesFile(handle, m.source, signal);
    });
  }

  async function getPropertiesFile(handle, source, signal) {
    if (handle) {
      try { return await handle.getFile(); }
      catch (error) { if (!source) throw error; }
    }
    if (!source) throw new Error('File is unavailable');
    const response = await fetch(source, { signal, cache: 'no-store' });
    if (!response.ok) throw new Error('Could not read file');
    return response.blob();
  }

  function showFolderFileProperties(entry, source, displayPath) {
    const cover = getSyncThumb(entry, libraryItems);
    const item = { ...entry, source, displayPath, cover, size: entry.size || undefined };
    return showFileProperties(item, (signal) => getPropertiesFile(entry.handle, source, signal));
  }

  function showFileProperties(item, readFile) {
    let filePromise;
    const getFile = (signal) => filePromise ??= readFile(signal);
    const inspectContents = item.format === 'pdf' || item.format === 'epub';
    const loadDetails = inspectContents || (!item.size && item.handle);
    return showDocumentProperties(item, loadDetails && (async (signal) => {
      const file = await getFile(signal);
      return { ...await readFileProperties(file, item.format, signal), size: file.size, lastModified: file.lastModified };
    }), (signal) => getOrExtractThumb(item, { signal, readFile: () => getFile(signal) }));
  }

  function paintRailSelection() {
    if (railLib) railLib.classList.toggle('on', activeView === 'library');
    if (railHist) railHist.classList.toggle('on', activeView === 'history');
    if (railFolders) {
      for (const el of $$('[data-folder-key]', railFolders)) {
        el.classList.toggle('on', activeView === 'folder' && el.dataset.folderKey === selectedRootKey);
      }
    }
  }

  /* ---------------- Folder Navigation ---------------- */
  async function loadCurrentFolder({ preferHandle = false } = {}) {
    const seq = ++renderSeq;
    const cur = folderStack.at(-1);
    if (!cur) {
      activeView = 'library';
      folderLoading = false;
      return render();
    }
    rawDirEntries = [];
    folderErr = '';
    folderLoading = true;
    paintHeaderAndControls();
    paintContent();

    if ((preferHandle || !cur.dirUrl) && cur.handle) {
      try {
        folderPerm = await queryFolderPermission(cur.handle);
        if (seq !== renderSeq) return;
        if (folderPerm === 'granted') {
          const entries = await readFolderEntries(cur.handle);
          if (seq !== renderSeq) return;
          rawDirEntries = entries;
          const inferred = tryInferAndSaveRootUrl(rawDirEntries);
          if (inferred && folderStack[0] && !folderStack[0].dirUrl) {
            folderStack[0].dirUrl = inferred;
          }
          folderPathHint = '';
          folderPathDraft = '';
          folderLoading = false;
          paintHeaderAndControls();
          paintContent();
          return;
        }
      } catch (e) {
        if (seq !== renderSeq) return;
        folderErr = e?.message || 'Could not read folder contents.';
        folderLoading = false;
        paintHeaderAndControls();
        paintContent();
        return;
      }
    }

    const rootFolder = folders.find((f) => f.key === selectedRootKey);
    let dirUrl = cur.dirUrl || '';
    if (!dirUrl && folderStack.length === 1 && rootFolder) {
      dirUrl = await resolveFolderRootUrl(rootFolder);
      if (seq !== renderSeq) return;
      if (dirUrl) cur.dirUrl = dirUrl;
    }

    if (dirUrl) {
      try {
        const entries = await readLocalFolderByUrl(dirUrl);
        if (seq !== renderSeq) return;
        rawDirEntries = entries;
        cur.dirUrl = dirUrl;
        folderPerm = 'granted';
        folderPathHint = '';
        folderPathDraft = '';
        folderLoading = false;
        paintHeaderAndControls();
        paintContent();
        return;
      } catch (e) {
        if (seq !== renderSeq) return;
        if (!cur.handle) {
          folderErr = e?.code === 'COMPANION_DIR_ERR'
            ? (e.message || 'Could not read folder.')
            : (e?.message || 'Could not read folder.') + ' Reinstall the Windows Companion in Settings → Desktop or add the folder via the + button.';
          folderPerm = 'granted';
          folderLoading = false;
          paintHeaderAndControls();
          paintContent();
          return;
        }
        if (e?.code === 'COMPANION_DIR_ERR') {
          folderPathHint = e.message || '';
        }
      }
    }

    if (!cur.handle) {
      folderErr = 'This folder is no longer available.';
      folderPerm = 'granted';
      folderLoading = false;
      paintHeaderAndControls();
      paintContent();
      return;
    }

    try {
      folderPerm = await queryFolderPermission(cur.handle);
      if (seq !== renderSeq) return;
      if (folderPerm === 'granted') {
        const entries = await readFolderEntries(cur.handle);
        if (seq !== renderSeq) return;
        rawDirEntries = entries;
        const inferred = tryInferAndSaveRootUrl(rawDirEntries);
        if (inferred && folderStack[0] && !folderStack[0].dirUrl) {
          folderStack[0].dirUrl = inferred;
        }
        folderPathHint = '';
        folderPathDraft = '';
      }
    } catch (e) {
      if (seq !== renderSeq) return;
      folderErr = e?.message || 'Could not read folder contents.';
    }
    if (seq !== renderSeq) return;
    folderLoading = false;
    paintHeaderAndControls();
    paintContent();
  }

  function selectFolder(f) {
    activeView = 'folder';
    selectedRootKey = f.key;
    folderStack = [{ name: f.name, handle: f.handle || null, dirUrl: f.rootUrl || '', rootKey: f.key }];
    folderLoading = true;
    folderErr = '';
    folderPathDraft = '';
    folderPathHint = '';
    paintRailSelection();
    paintHeaderAndControls();
    paintContent();
    void loadCurrentFolder();
  }

  async function addFolderInteractive() {
    if (typeof window.showDirectoryPicker !== 'function') {
      toast('Folder picking is unavailable in this browser.', 'err');
      return null;
    }
    try {
      const handle = await window.showDirectoryPicker({ mode: 'read' });
      const res = await addFolderHandle(handle);
      await refreshSidebarLists();
      if (res) {
        toast(res.added ? `Added "${res.name}"` : `"${res.name}" is already in Home`, '', 1500);
        selectFolder(res);
      }
      return res;
    } catch (e) {
      if (e?.name !== 'AbortError') toast('Could not add folder: ' + (e?.message || e), 'err');
      return null;
    }
  }

  function promptAddFolderFromPopup() {
    modal({
      title: 'Add folder to Kodabra',
      body: h('p', { class: 'hint', style: 'margin:0;line-height:1.5' },
        'Choose a folder on your device to browse supported PDF, EPUB, MOBI, FB2, comic, and Markdown files from Home.'),
      actions: [
        { label: 'Cancel', cls: 'ghost' },
        { label: 'Choose folder…', cls: 'primary', run: () => { void addFolderInteractive(); } },
      ],
    });
  }

  /* ---------------- Header, Controls & Rail Rendering ---------------- */
  const orderKey = 'kodabra:home-folder-order';
  const horizontalRail = matchMedia('(max-width:760px)');
  function orderedFolders(items) {
    // listFolders supplies alphabetical order for folders added since the last move.
    try {
      const keys = JSON.parse(localStorage.getItem(orderKey));
      if (!Array.isArray(keys)) return items;
      const rank = new Map(keys.map((key, index) => [key, index]));
      return items.sort((a, b) => (rank.get(a.key) ?? keys.length) - (rank.get(b.key) ?? keys.length));
    } catch { return items; }
  }

  function moveFolder(key, index) {
    const from = folders.findIndex(f => f.key === key);
    if (from < 0 || index < 0 || index >= folders.length || index === from) return;
    const next = folders.slice();
    next.splice(index, 0, next.splice(from, 1)[0]);
    try { localStorage.setItem(orderKey, JSON.stringify(next.map(f => f.key))); }
    catch { toast('Could not save the folder order.', 'err'); return; }
    folders = next;
    const row = railFolders.children[from];
    railFolders.insertBefore(row, railFolders.children[index + (from < index ? 1 : 0)] || null);
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  let draggedRow, marker;
  function clearDrag() {
    draggedRow?.classList.remove('dragging');
    marker?.removeAttribute('data-insert');
    draggedRow = marker = null;
  }
  railFolders.addEventListener('dragstart', e => {
    const row = e.target.closest('[data-folder-key]');
    if (!row || folders.length < 2) return;
    draggedRow = row;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-kodabra-folder', row.dataset.folderKey);
    row.classList.add('dragging');
  });
  railFolders.addEventListener('dragover', e => {
    if (!draggedRow) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    const row = e.target.closest('[data-folder-key]');
    if (!row) return;
    const rect = row.getBoundingClientRect();
    const after = horizontalRail.matches ? e.clientX > rect.left + rect.width / 2 : e.clientY > rect.top + rect.height / 2;
    if (marker !== row) marker?.removeAttribute('data-insert');
    marker = row;
    row.dataset.insert = after ? 'after' : 'before';
  });
  railFolders.addEventListener('dragleave', e => {
    if (!railFolders.contains(e.relatedTarget)) marker?.removeAttribute('data-insert');
  });
  railFolders.addEventListener('dragend', clearDrag);
  railFolders.addEventListener('drop', e => {
    if (!draggedRow) return;
    e.preventDefault();
    e.stopPropagation();
    const key = draggedRow.dataset.folderKey;
    const remaining = [...railFolders.children].filter(row => row !== draggedRow);
    const target = remaining.indexOf(marker);
    const side = marker?.dataset.insert;
    clearDrag();
    if (target >= 0 && side) moveFolder(key, target + (side === 'after' ? 1 : 0));
  });
  railFolders.addEventListener('keydown', e => {
    if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const key = e.target.dataset.folderKey;
    moveFolder(key, folders.findIndex(f => f.key === key) + (e.key === 'ArrowUp' ? -1 : 1));
  });
  addEventListener('storage', e => {
    if (e.key === orderKey) void refreshSidebarLists();
  });

  async function refreshSidebarLists() {
    const [lib, hist, flds] = await Promise.all([
      Library.list().catch(() => []),
      HistoryStore.list().catch(() => []),
      listFolders(),
    ]);
    libraryItems = lib;
    historyItems = hist;
    folders = orderedFolders(flds);

    if (railLibCount) railLibCount.textContent = String(libraryItems.length);
    if (railHistCount) railHistCount.textContent = String(historyItems.length);
    if (railLib) railLib.classList.toggle('on', activeView === 'library');
    if (railHist) railHist.classList.toggle('on', activeView === 'history');

    if (activeView === 'folder' && !folders.some((f) => f.key === selectedRootKey)) {
      activeView = 'library';
      selectedRootKey = '';
      folderStack = [];
    }

    if (railFolders) {
      clearDrag();
      railFolders.replaceChildren();
      if (!folders.length) {
        railFolders.append(h('div', { class: 'rail-folders-empty' }, 'No folders added. Click + or add in Settings.'));
      } else {
        for (const f of folders) {
          const on = activeView === 'folder' && selectedRootKey === f.key;
          const btn = h('button', {
            type: 'button',
            class: 'rail-folder-row' + (on ? ' on' : ''),
            'data-folder-key': f.key,
            draggable: String(folders.length > 1),
            'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
            title: folders.length > 1 ? f.name + ' · Drag to reorder' : f.name,
            onclick: () => selectFolder(f),
          },
            h('span', { html: icon('folder') }),
            h('span', { class: 'rail-lbl' }, f.name));
          railFolders.append(btn);
        }
      }
    }
    if (railLib) railLib.classList.toggle('on', activeView === 'library');
    if (railHist) railHist.classList.toggle('on', activeView === 'history');
  }

  function setViewMode(nextMode) {
    viewMode = nextMode === 'list' ? 'list' : 'grid';
    saveDirectory();
    paintHeaderAndControls();
    paintContent();
  }

  function setSortBy(nextSort) {
    if (!VALID_SORTS.has(nextSort)) return;
    sortBy = nextSort;
    saveDirectory();
    paintHeaderAndControls();
    paintContent();
  }

  function openSortMenu(anchorEl, x, y) {
    const items = ['recent', 'name', 'format', 'size'].map((k) => ({
      icon: 'sort',
      label: SORT_LABELS[k],
      on: sortBy === k,
      run: () => setSortBy(k),
    }));
    if (anchorEl) {
      const r = anchorEl.getBoundingClientRect();
      showMenu(r.left, r.bottom + 6, items);
    } else {
      showMenu(x, y, items);
    }
  }

  // Directory rows always sort by name. Keep the saved file layout intact
  // so it returns when the directory contains supported files again.
  function foldersOnly() {
    return activeView === 'folder' && rawDirEntries.length > 0 &&
      rawDirEntries.every(entry => entry.kind === 'directory');
  }

  function paintHeaderAndControls() {
    restoreDirectory();
    const hideFileControls = activeView === 'history' || foldersOnly();
    if (sortLbl) sortLbl.textContent = SORT_LABELS[sortBy] || 'Name';
    if (viewToggle) {
      for (const b of $$('[data-mode]', viewToggle)) {
        const on = b.dataset.mode === viewMode;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
      }
      viewToggle.hidden = hideFileControls;
    }
    if (sortBtn) sortBtn.hidden = hideFileControls;

    if (activeView === 'folder' && folderStack.length) {
      if (homeTitle) homeTitle.hidden = true;
      if (homeCrumbs) {
        homeCrumbs.hidden = false;
        homeCrumbs.replaceChildren();
        folderStack.forEach((crumb, idx) => {
          if (idx > 0) homeCrumbs.append(h('span', { class: 'home-crumb-sep', 'aria-hidden': 'true' }, '/'));
          const isCur = idx === folderStack.length - 1;
          const b = h('button', {
            type: 'button',
            class: 'home-crumb' + (isCur ? ' cur' : ''),
            title: crumb.name,
            disabled: isCur,
            onclick: () => {
              folderStack = folderStack.slice(0, idx + 1);
              void loadCurrentFolder();
            },
          }, crumb.name);
          homeCrumbs.append(b);
        });
      }
    } else {
      if (homeTitle) {
        homeTitle.hidden = false;
        homeTitle.textContent = activeView === 'history' ? 'History' : 'Library';
      }
      if (homeCrumbs) homeCrumbs.hidden = true;
    }

    if (barActions) {
      barActions.replaceChildren();
      if (activeView === 'library') {
        if (libraryItems.length) {
          barActions.append(h('button', {
            type: 'button',
            class: 'btn ghost',
            onclick: () => clearLibraryWithConfirm(),
          }, 'Clear'));
        }
      } else if (activeView === 'history') {
        if (historyItems.length) {
          barActions.append(h('button', {
            type: 'button',
            class: 'btn ghost',
            onclick: () => clearHistoryWithConfirm(),
          }, 'Clear history'));
        }
      } else if (activeView === 'folder') {
        if (folderStack.length > 1) {
          barActions.append(h('button', {
            type: 'button',
            class: 'btn ghost',
            title: 'Up one folder',
            html: `${icon('up')}<span>Up</span>`,
            onclick: () => {
              folderStack.pop();
              void loadCurrentFolder();
            },
          }));
        }
        barActions.append(h('button', {
          type: 'button',
          class: 'btn ghost',
          title: 'Refresh folder',
          html: icon('refresh'),
          onclick: () => loadCurrentFolder(),
        }));
      }
    }
  }

  function sortItems(items, dateKey = 'opened') {
    const arr = [...items];
    const cmpName = (a, b) => String(a.title || a.name || '').localeCompare(String(b.title || b.name || ''), undefined, { numeric: true, sensitivity: 'base' });
    arr.sort((a, b) => {
      if (sortBy === 'name') return cmpName(a, b);
      if (sortBy === 'format') {
        const fd = String(a.format || '').localeCompare(String(b.format || ''));
        return fd !== 0 ? fd : cmpName(a, b);
      }
      if (sortBy === 'size') {
        const sd = (Number(b.size) || 0) - (Number(a.size) || 0);
        return sd !== 0 ? sd : cmpName(a, b);
      }
      return (Number(b[dateKey]) || 0) - (Number(a[dateKey]) || 0);
    });
    return arr;
  }

  function filterItems(items) {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter((m) =>
      String(m.title || '').toLowerCase().includes(q) ||
      String(m.name || '').toLowerCase().includes(q) ||
      String(m.author || '').toLowerCase().includes(q) ||
      String(m.format || '').toLowerCase().includes(q) ||
      String(m.source || '').toLowerCase().includes(q));
  }

  function detailsList() {
    const list = h('div', { class: 'home-list home-details' });
    const head = h('div', { class: 'details-head' });
    for (const [key, label] of [['name', 'Name'], ['recent', activeView === 'folder' ? 'Date modified' : 'Last opened'], ['format', 'Type'], ['size', 'Size']]) {
      const active = key === sortBy;
      const descending = key === 'size' || key === 'recent';
      head.append(h('button', { type: 'button', class: active ? 'on' : '',
        'aria-pressed': String(active),
        'aria-label': active ? label + (descending ? ', descending' : ', ascending') : label,
        onclick: () => setSortBy(key) },
        label, active ? h('span', { 'aria-hidden': 'true', html: icon(descending ? 'down' : 'up') }) : null));
    }
    list.append(head);
    return list;
  }

  function detailsRow(item, thumb, attrs, menu) {
    const folder = item.kind === 'directory';
    const date = activeView === 'folder' ? item.lastModified : item.opened;
    const pct = Math.round((item.progress || 0) * 100);
    return h('div', { class: 'home-row', title: item.name, ...attrs },
      h('div', { class: 'details-name' }, thumb,
        h('span', { class: 'home-row-title' }, item.title || item.name),
        pct ? h('span', { class: 'home-prog-pill' }, pct + '%') : null),
      h('span', {}, date ? new Date(date).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : '—'),
      h('span', {}, folder ? 'Folder' : (item.format || '').toUpperCase()),
      h('span', {}, folder ? '' : item.size === 0 ? '0 KB' : formatSize(item.size)),
      menu ? h('button', { type: 'button', class: 'ib row-more', title: 'More options', html: icon('more'),
        onclick: e => { e.stopPropagation(); menu(e.clientX, e.clientY, item); } }) : null);
  }

  function renderLibraryContent() {
    const filtered = sortItems(filterItems(libraryItems), 'opened');
    if (!libraryItems.length) {
      homeContent.append(h('div', { class: 'home-empty' },
        h('div', { class: 'home-empty-ic', html: icon('book') }),
        h('h3', {}, 'Your library is empty'),
        h('p', {}, 'Use Open in the top right, drag a file onto this window, or add a folder to start reading.'),
        h('div', { class: 'home-empty-actions' },
          h('button', { type: 'button', class: 'btn primary', onclick: () => openDropdown('file') }, 'Open file or URL'),
          h('button', { type: 'button', class: 'btn', onclick: () => void addFolderInteractive() }, 'Add folder…'))));
      return;
    }
    if (!filtered.length) {
      homeContent.append(h('div', { class: 'home-empty' },
        h('h3', {}, 'No matching books'),
        h('p', {}, `Nothing in Library matches "${searchQuery}".`),
        h('button', { type: 'button', class: 'btn', onclick: () => clearSearch() }, 'Clear search')));
      return;
    }

    if (viewMode === 'list') {
      const list = detailsList();
      for (const m of filtered) {
        const row = detailsRow(m, h('div', { html: rowThumbHtml(m) }),
          { 'data-lib-id': m.id, onclick: () => void openItemRecord(m) }, showLibraryMenu);
        syncRowThumbOrientation(row);
        list.append(row);
      }
      homeContent.append(list);
      return;
    }

    const grid = h('div', { class: 'library-grid' });
    for (const m of filtered) {
      const pct = Math.round((m.progress || 0) * 100);
      const coverEl = h('div', {
        class: 'cover',
        html: coverHtml(m, previewFor(m)) + (pct ? `<div class="prog"><i style="width:${pct}%"></i></div>` : ''),
      },
        h('button', {
          type: 'button',
          class: 'ib card-more',
          title: 'Options',
          html: icon('more'),
          onclick: (e) => { e.stopPropagation(); showLibraryMenu(e.clientX, e.clientY, m); },
        }));
      const coverImg = coverEl.querySelector('img:not(.fmt-badge)');
      if (coverImg) syncCoverOrientation(coverEl, coverImg);
      const card = h('div', { class: 'book-card', 'data-lib-id': m.id, title: m.name, onclick: () => void openItemRecord(m) },
        h('div', { class: 'cover-slot' }, coverEl),
        h('div', { class: 't' }, m.title || m.name),
        h('div', { class: 'a' }, m.author || (pct ? pct + '% read' : formatSize(m.size))));
      grid.append(card);
    }
    homeContent.append(grid);
  }

  function renderHistoryContent() {
    const filtered = filterItems(historyItems);
    if (!historyItems.length) {
      homeContent.append(h('div', { class: 'home-empty' },
        h('div', { class: 'home-empty-ic', html: icon('clock') }),
        h('h3', {}, 'No reading history yet'),
        h('p', {}, 'Documents you open in Kodabra Reader will appear here in chronological order.')));
      return;
    }
    if (!filtered.length) {
      homeContent.append(h('div', { class: 'home-empty' },
        h('h3', {}, 'No matching history'),
        h('p', {}, `No entries match "${searchQuery}".`),
        h('button', { type: 'button', class: 'btn', onclick: () => clearSearch() }, 'Clear search')));
      return;
    }

    const groups = groupHistoryEntries(filtered);
    const wrap = h('div', { class: 'hist-groups' });
    for (const g of groups) {
      const sec = h('div', { class: 'hist-group' }, h('h2', { class: 'hist-group-h' }, g.label));
      const list = h('div', { class: 'home-list' });
      const sameDay = g.label === 'Today' || g.label === 'Yesterday';
      for (const item of g.items) {
        const pct = Math.round((item.progress || 0) * 100);
        const addr = formatSourcePath(item.source || '') || item.author || '';
        const sub = [addr, (item.format || '').toUpperCase(), formatSize(item.size)].filter(Boolean).join(' · ');
        const row = h('div', {
          class: 'home-row',
          'data-hist-id': item.id,
          title: item.name,
          onclick: () => void openItemRecord(item),
        },
          h('div', { html: rowThumbHtml(item) }),
          h('div', { class: 'home-row-main' },
            h('div', { class: 'home-row-title' }, item.title || item.name),
            h('div', { class: 'home-row-sub' }, sub)),
          h('div', { class: 'home-row-meta' },
            pct ? h('span', { class: 'home-prog-pill' }, `${pct}%`) : null,
            h('span', {}, formatClockTime(item.openedAt, sameDay)),
            h('button', {
              type: 'button',
              class: 'ib row-more',
              title: 'More options',
              html: icon('more'),
              onclick: (e) => { e.stopPropagation(); showHistoryMenu(e.clientX, e.clientY, item); },
            })));
        syncRowThumbOrientation(row);
        list.append(row);
      }
      sec.append(list);
      wrap.append(sec);
    }
    homeContent.append(wrap);
  }

  function renderFolderContent() {
    const cur = folderStack.at(-1);
    if (!cur) return;
    if (folderLoading) {
      homeContent.append(h('div', { class: 'home-empty' },
        h('div', { class: 'spinner', 'aria-hidden': 'true' }),
        h('h3', {}, `Opening ${cur.name}…`),
        h('p', {}, 'Reading supported books and folders.')));
      return;
    }
    if (folderPerm !== 'granted') {
      const rootFolder = folders.find((f) => f.key === selectedRootKey);
      const initialPath = folderPathDraft || (rootFolder?.rootUrl ? (formatSourcePath(rootFolder.rootUrl) || rootFolder.rootUrl) : '');
      const pathInp = h('input', {
        type: 'text',
        class: 'inp',
        value: initialPath,
        placeholder: `e.g. D:\\${cur.name}`,
        'aria-label': 'Folder path',
        oninput: () => {
          folderPathDraft = pathInp.value;
          if (folderPathHint) folderPathHint = '';
        },
      });
      const savePathAndOpen = async (e) => {
        e?.preventDefault?.();
        const raw = pathInp.value.trim();
        if (!raw) return;
        folderPathDraft = raw;
        const saved = await setFolderRootUrl(selectedRootKey, raw, { silent: true });
        if (!saved) {
          toast('Enter a full folder path like D:\\Libraryspace or file:///D:/Libraryspace', 'err');
          return;
        }
        const rf = folders.find((f) => f.key === selectedRootKey);
        if (rf) rf.rootUrl = saved;
        if (folderStack[0]) folderStack[0].dirUrl = saved;
        const seq = ++renderSeq;
        try {
          const entries = await readLocalFolderByUrl(saved);
          if (seq !== renderSeq) return;
          rawDirEntries = entries;
          cur.dirUrl = saved;
          folderPerm = 'granted';
          folderErr = '';
          folderPathHint = '';
          folderPathDraft = '';
          folderLoading = false;
          paintHeaderAndControls();
          paintContent();
          toast('Folder opened', '', 1400);
        } catch (err) {
          if (seq !== renderSeq) return;
          folderPathDraft = raw;
          folderPathHint = err?.code === 'COMPANION_DIR_ERR'
            ? (err.message || 'Could not open folder.')
            : 'Path saved, but your browser blocks direct file:// folder listing. Click “Grant folder access” above, or reinstall the Windows Companion in Settings → Desktop to browse folders without prompts.';
          paintContent();
        }
      };
      const grantBtn = cur.handle
        ? h('button', {
            type: 'button',
            class: 'btn primary',
            onclick: async () => {
              const perm = await requestFolderPermission(cur.handle);
              if (perm === 'granted') {
                folderPathHint = '';
                await loadCurrentFolder({ preferHandle: true });
              } else {
                folderPathHint = 'Permission was not granted by the browser. Click “Choose folder again…” to re-select it.';
                toast('Folder access not granted', 'err');
                paintContent();
              }
            },
          }, 'Grant folder access')
        : null;
      const repickBtn = typeof window.showDirectoryPicker === 'function'
        ? h('button', {
            type: 'button',
            class: cur.handle ? 'btn' : 'btn primary',
            onclick: async () => {
              try {
                const nextHandle = await window.showDirectoryPicker({ mode: 'read' });
                const replaced = await replaceFolderHandle(selectedRootKey, nextHandle);
                const rf = folders.find((f) => f.key === selectedRootKey);
                if (rf) {
                  rf.handle = nextHandle;
                  rf.name = replaced?.name || nextHandle.name || rf.name;
                }
                cur.handle = nextHandle;
                cur.name = nextHandle.name || cur.name;
                folderPathHint = '';
                await loadCurrentFolder({ preferHandle: true });
              } catch (err) {
                if (err?.name !== 'AbortError') {
                  toast('Could not choose folder: ' + (err?.message || err), 'err');
                }
              }
            },
          }, 'Choose folder again…')
        : null;
      homeContent.append(h('div', { class: 'home-empty folder-perm-card' },
        h('div', { class: 'home-empty-ic', html: icon('folder') }),
        h('h3', {}, 'Folder access needed'),
        h('p', {}, `Your browser resets folder permissions after closing tabs. Re-grant access to "${cur.name}", or save its disk path once so it opens immediately without future prompts.`),
        h('div', { class: 'home-empty-actions' }, grantBtn, repickBtn),
        folderPathHint ? h('p', { class: 'folder-perm-hint', role: 'status' }, folderPathHint) : null,
        h('form', { class: 'folder-perm-path', onsubmit: savePathAndOpen },
          h('label', { class: 'folder-perm-lbl' }, 'Or enter folder path to avoid future prompts'),
          h('div', { class: 'folder-perm-row' },
            pathInp,
            h('button', { type: 'submit', class: 'btn' }, 'Save & open')))));
      return;
    }
    if (folderErr) {
      homeContent.append(h('div', { class: 'home-empty' },
        h('h3', {}, 'Could not open folder'),
        h('p', {}, folderErr),
        h('button', { type: 'button', class: 'btn', onclick: () => loadCurrentFolder() }, 'Retry')));
      return;
    }

    visibleEntries = filterAndSortDirEntries(rawDirEntries, { query: searchQuery, sortBy });
    if (!visibleEntries.length) {
      const msg = searchQuery
        ? `No supported files or subfolders match "${searchQuery}".`
        : 'No supported files in this folder (PDF, EPUB, MOBI, FB2, CBZ, CBR, Markdown, TXT).';
      homeContent.append(h('div', { class: 'home-empty' },
        h('div', { class: 'home-empty-ic', html: icon('folder') }),
        h('h3', {}, searchQuery ? 'No matching items' : 'Nothing to display'),
        h('p', {}, msg),
        searchQuery ? h('button', { type: 'button', class: 'btn', onclick: () => clearSearch() }, 'Clear search') : null));
      return;
    }

    const pushDir = (entry) => {
      folderPathDraft = '';
      folderPathHint = '';
      folderStack.push({ name: entry.name, handle: entry.handle || null, dirUrl: entry.fileUrl || '' });
      void loadCurrentFolder();
    };

    const pendingThumbs = new Map();
    const signal = thumbAbort?.signal;
    const folderIcon = (entry, className) => {
      const stage = h('div', { class: className, html: folderIconHtml(), 'aria-hidden': 'true' });
      pendingThumbs.set(stage, async () => {
        const peek = await peekSubfolderPreview({ handle: entry.handle, fileUrl: entry.fileUrl }, { libraryItems, signal });
        if (peek && !signal?.aborted && stage.isConnected) applyFolderPeek(stage, peek);
      });
      return stage;
    };

    if (viewMode === 'list' && !foldersOnly()) {
      const list = detailsList();
      visibleEntries.forEach((entry, idx) => {
        if (entry.kind === 'directory') {
          list.append(detailsRow(entry, folderIcon(entry, 'home-row-thumb is-icon is-folder'),
            { 'data-dir-idx': String(idx), onclick: () => pushDir(entry) }));
          return;
        }
        const existing = getSyncThumb(entry, libraryItems);
        const thumb = h('div', { html: rowThumbHtml({ ...entry, cover: existing }) });
        if (!existing) {
          pendingThumbs.set(thumb, async () => {
            const cover = await getOrExtractThumb(entry, { libraryItems, signal }).catch(() => null);
            if (cover && !signal.aborted && thumb.isConnected) thumb.innerHTML = rowThumbHtml({ ...entry, cover });
          });
        }
        list.append(detailsRow(entry, thumb,
          { 'data-file-idx': String(idx), onclick: () => void openFolderFileEntry(entry) }, showFileEntryMenu));
      });
      homeContent.append(list);
      observeFolderThumbs(pendingThumbs);
      return;
    }

    const sections = h('div', { class: 'folder-sections' });
    const dirItems = [];
    const fileItems = [];
    visibleEntries.forEach((entry, idx) => {
      if (entry.kind === 'directory') dirItems.push({ entry, idx });
      else fileItems.push({ entry, idx });
    });

    if (dirItems.length) {
      const dirSec = h('div', { class: 'folder-sec' });
      if (fileItems.length) {
        dirSec.append(h('h2', { class: 'folder-sec-h' }, 'Folders ', h('span', { class: 'folder-sec-count' }, String(dirItems.length))));
      }
      const dirGrid = h('div', { class: 'folder-dir-grid' });
      for (const { entry, idx } of dirItems) {
        const tile = h('div', {
          class: 'dir-tile',
          'data-dir-idx': String(idx),
          title: entry.name,
          onclick: () => pushDir(entry),
        },
          folderIcon(entry, 'dir-stage'),
          h('div', { class: 't' }, entry.name));
        dirGrid.append(tile);
      }
      dirSec.append(dirGrid);
      sections.append(dirSec);
    }

    if (fileItems.length) {
      const fileSec = h('div', { class: 'folder-sec' });
      if (dirItems.length) {
        fileSec.append(h('h2', { class: 'folder-sec-h' }, 'Files ', h('span', { class: 'folder-sec-count' }, String(fileItems.length))));
      }
      const fileGrid = h('div', { class: 'library-grid' });
      for (const { entry, idx } of fileItems) {
        const existingCover = getSyncThumb(entry, libraryItems);
        const sub = [(entry.format || '').toUpperCase(), formatSize(entry.size)].filter(Boolean).join(' · ');
        const coverEl = h('div', {
          class: 'cover',
          html: coverHtml(entry, existingCover),
        },
          h('button', {
            type: 'button',
            class: 'ib card-more',
            title: 'Options',
            html: icon('more'),
            onclick: (e) => { e.stopPropagation(); showFileEntryMenu(e.clientX, e.clientY, entry); },
          }));
        const existingImg = coverEl.querySelector('img.cover-img');
        if (existingImg) syncCoverOrientation(coverEl, existingImg);
        const card = h('div', {
          class: 'book-card folder-file-card',
          'data-file-idx': String(idx),
          title: entry.name,
          onclick: () => void openFolderFileEntry(entry),
        },
          h('div', { class: 'cover-slot' }, coverEl),
          h('div', { class: 't' }, entry.name),
          h('div', { class: 'a' }, sub));
        fileGrid.append(card);
        if (existingCover === undefined) {
          pendingThumbs.set(card, async () => {
            const cover = await getOrExtractThumb(entry, { libraryItems, signal }).catch(() => null);
            if (signal?.aborted || !cover || !coverEl.isConnected) return;
            replaceCover(coverEl, entry, cover);
          });
        }
      }
      fileSec.append(fileGrid);
      sections.append(fileSec);
    }

    homeContent.append(sections);
    observeFolderThumbs(pendingThumbs);
  }

  function observeFolderThumbs(pendingThumbs) {
    if (pendingThumbs.size && typeof IntersectionObserver === 'function') {
      thumbObserver = new IntersectionObserver((entries, obs) => {
        for (const io of entries) {
          if (!io.isIntersecting) continue;
          const job = pendingThumbs.get(io.target);
          if (!job) continue;
          pendingThumbs.delete(io.target);
          obs.unobserve(io.target);
          void job();
        }
      }, { root: homeContent, rootMargin: '220px 0px' });
      for (const el of pendingThumbs.keys()) thumbObserver.observe(el);
    } else {
      for (const job of pendingThumbs.values()) void job();
    }
  }

  // Repair visible records from authorized local sources.
  function fillMissingCovers() {
    const signal = thumbAbort.signal;
    const jobs = new Map();
    const items = activeView === 'history' ? historyItems : libraryItems;
    for (const el of homeContent.querySelectorAll('[data-lib-id], [data-hist-id]')) {
      const item = items.find(m => m.id === (el.dataset.libId || el.dataset.histId));
      if (!item || previewFor(item)) continue;
      jobs.set(el, async () => {
        const cover = await getOrExtractThumb(item, { signal, readFile: async () => {
          const handle = await Library.getHandle(item.id);
          const local = /^file:/i.test(item.source) ? item.source : '';
          return handle || local ? getPropertiesFile(handle, local, signal) : null;
        } }).catch(() => '');
        if (!cover || signal.aborted || !el.isConnected) return;
        item.cover = cover;
        const slot = el.querySelector('.cover');
        if (slot) {
          replaceCover(slot, item, cover);
        } else {
          const row = el.querySelector('.home-row-thumb');
          if (row) row.outerHTML = rowThumbHtml(item);
        }
        await Library.update(item.id, { cover }).catch(() => {});
      });
    }
    observeFolderThumbs(jobs);
  }

  function paintContent() {
    if (!homeContent) return;
    teardownThumbWork();
    thumbAbort = new AbortController();
    homeContent.replaceChildren();
    if (activeView === 'history') renderHistoryContent();
    else if (activeView === 'folder') renderFolderContent();
    else renderLibraryContent();
    if (activeView !== 'folder') fillMissingCovers();
  }

  async function render() {
    await refreshSidebarLists();
    paintHeaderAndControls();
    if (activeView === 'folder' && folderStack.length) {
      await loadCurrentFolder();
    } else {
      paintContent();
    }
  }

  function clearSearch() {
    searchQuery = '';
    if (searchInput) searchInput.value = '';
    if (searchClear) searchClear.hidden = true;
    paintContent();
  }

  function clearLibraryWithConfirm() {
    modal({
      title: 'Clear library',
      body: h('p', { class: 'hint', style: 'margin:0;line-height:1.5' }, 'Remove all recent books from your Library? Reading history and added folders will be kept.'),
      actions: [
        { label: 'Cancel', cls: 'ghost' },
        { label: 'Clear library', cls: 'danger', run: async () => { await Library.clear(); await render(); } },
      ],
    });
  }

  function clearHistoryWithConfirm() {
    modal({
      title: 'Clear reading history',
      body: h('p', { class: 'hint', style: 'margin:0;line-height:1.5' }, 'Remove all entries from your reading history?'),
      actions: [
        { label: 'Cancel', cls: 'ghost' },
        { label: 'Clear history', cls: 'danger', run: async () => { await HistoryStore.clear(); await render(); } },
      ],
    });
  }

  /* ---------------- Context Menus (Zero Native Browser Menu) ---------------- */
  function showInputMenu(x, y, input) {
    const start = input.selectionStart ?? 0;
    const end = input.selectionEnd ?? 0;
    const hasSel = end > start;
    const selText = hasSel ? input.value.slice(start, end) : '';
    const replaceRange = (text) => {
      input.focus();
      input.setRangeText(text, start, end, 'end');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    showMenu(x, y, [
      { icon: 'copy', label: 'Cut', kbd: 'Ctrl+X', disabled: !hasSel, run: async () => { await navigator.clipboard?.writeText(selText).catch(() => {}); replaceRange(''); } },
      { icon: 'copy', label: 'Copy', kbd: 'Ctrl+C', disabled: !hasSel, run: () => { navigator.clipboard?.writeText(selText).catch(() => {}); } },
      { icon: 'copy', label: 'Paste', kbd: 'Ctrl+V', run: async () => { try { const t = await navigator.clipboard.readText(); if (t != null) replaceRange(t); } catch { toast('Clipboard read denied', 'err'); } } },
      '-',
      { icon: 'text', label: 'Select all', kbd: 'Ctrl+A', disabled: !input.value, run: () => { input.focus(); input.select(); } },
      ...(input.value ? [{ icon: 'x', label: 'Clear', run: () => { input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true })); } }] : []),
    ]);
  }

  function showLibraryMenu(x, y, m) {
    const pathText = formatSourcePath(m.source || '') || m.source || '';
    showMenu(x, y, [
      { icon: 'book', label: 'Open', run: () => void openItemRecord(m) },
      ...(m.format === 'pdf' ? [{
        icon: 'edit', label: 'Edit PDF metadata…', run: () => openItemRecord(m, 'metadata'),
      }] : []),
      { icon: 'external', label: 'Open in new tab', run: () => void openInNewTab(m) },
      ...(pathText ? [{ icon: 'copy', label: 'Copy file path', run: () => { navigator.clipboard?.writeText(pathText).catch(() => {}); toast('Copied path', '', 1200); } }] : []),
      { icon: 'info', label: 'Properties…', run: () => showDetailsModal(m) },
      '-',
      { icon: 'trash', label: 'Remove from library', danger: true, run: async () => { await Library.remove(m.id); await render(); } },
    ]);
  }

  function showHistoryMenu(x, y, item) {
    const pathText = formatSourcePath(item.source || '') || item.source || '';
    showMenu(x, y, [
      { icon: 'book', label: 'Open', run: () => void openItemRecord(item) },
      { icon: 'external', label: 'Open in new tab', run: () => void openInNewTab(item) },
      ...(pathText ? [{ icon: 'copy', label: 'Copy file path', run: () => { navigator.clipboard?.writeText(pathText).catch(() => {}); toast('Copied path', '', 1200); } }] : []),
      { icon: 'info', label: 'Properties…', run: () => showDetailsModal(item) },
      '-',
      { icon: 'trash', label: 'Remove from history', danger: true, run: async () => { await HistoryStore.remove(item.id); await render(); } },
    ]);
  }

  async function promptFolderPath(f) {
    const initial = f.rootUrl ? (formatSourcePath(f.rootUrl) || f.rootUrl) : '';
    const val = await promptDialog(
      `Location for “${f.name}”`,
      initial,
      { placeholder: 'e.g. D:\\Books or file:///D:/Books' },
    );
    if (val == null) return;
    const trimmed = val.trim();
    const saved = await setFolderRootUrl(f.key, trimmed);
    if (trimmed && !saved) {
      toast('Enter a full folder path like D:\\Books or file:///D:/Books', 'err');
      return;
    }
    f.rootUrl = saved;
    toast(saved ? 'Folder path saved' : 'Folder path cleared', '', 1400);
    await refreshSidebarLists();
  }

  function showRailFolderMenu(x, y, f) {
    const index = folders.indexOf(f);
    showMenu(x, y, [
      { icon: 'folder', label: 'Open folder', run: () => void selectFolder(f) },
      ...(folders.length > 1 ? [
        { icon: 'up', label: 'Move up', kbd: 'Alt+↑', disabled: index === 0, run: () => moveFolder(f.key, index - 1) },
        { icon: 'down', label: 'Move down', kbd: 'Alt+↓', disabled: index === folders.length - 1, run: () => moveFolder(f.key, index + 1) },
      ] : []),
      { icon: 'edit', label: f.rootUrl ? 'Edit folder path…' : 'Set folder path…', run: () => void promptFolderPath(f) },
      ...(activeView === 'folder' && selectedRootKey === f.key
        ? [{ icon: 'refresh', label: 'Refresh', run: () => void loadCurrentFolder() }]
        : []),
      { icon: 'info', label: 'Properties…', run: () => showDocumentProperties({ ...f, kind: 'directory', source: f.rootUrl }) },
      '-',
      { icon: 'trash', label: 'Remove folder', danger: true, run: async () => { await removeFolder(f.key); toast(`Removed "${f.name}"`, '', 1400); await render(); } },
    ]);
  }

  function showDirEntryMenu(x, y, entry) {
    const { relPath, fullFileUrl } = currentFolderFileContext(entry);
    showMenu(x, y, [
      {
        icon: 'folder',
        label: 'Open folder',
        run: () => {
          folderPathDraft = '';
          folderPathHint = '';
          folderStack.push({ name: entry.name, handle: entry.handle || null, dirUrl: entry.fileUrl || '' });
          void loadCurrentFolder();
        },
      },
      { icon: 'copy', label: 'Copy folder name', run: () => { navigator.clipboard?.writeText(entry.name).catch(() => {}); toast('Copied name', '', 1200); } },
      { icon: 'info', label: 'Properties…', run: () => showDocumentProperties({ ...entry, source: fullFileUrl, displayPath: relPath }) },
    ]);
  }

  function showFileEntryMenu(x, y, entry) {
    const { relPath, fullFileUrl } = currentFolderFileContext(entry);
    const copyPath = fullFileUrl ? (formatSourcePath(fullFileUrl) || fullFileUrl) : relPath;
    showMenu(x, y, [
      { icon: 'book', label: 'Open', run: () => void openFolderFileEntry(entry) },
      ...(entry.format === 'pdf' ? [{
        icon: 'edit', label: 'Edit PDF metadata…', run: () => openFolderFileEntry(entry, 'metadata'),
      }] : []),
      { icon: 'copy', label: 'Copy file name', run: () => { navigator.clipboard?.writeText(entry.name).catch(() => {}); toast('Copied name', '', 1200); } },
      { icon: 'copy', label: fullFileUrl ? 'Copy file path' : 'Copy folder path', run: () => { navigator.clipboard?.writeText(copyPath).catch(() => {}); toast('Copied path', '', 1200); } },
      { icon: 'info', label: 'Properties…', run: () => showFolderFileProperties(entry, fullFileUrl, relPath) },
    ]);
  }

  function showBackgroundMenu(x, y) {
    showMenu(x, y, [
      { icon: 'file', label: 'Open file…', kbd: 'Ctrl+O', run: () => actions.pickLocalFile() },
      { icon: 'globe', label: 'Open from URL…', run: () => openDropdown('url') },
      { icon: 'edit', label: 'New Markdown', run: () => actions.newMarkdown() },
      { icon: 'folder-plus', label: 'Add folder…', run: () => void addFolderInteractive() },
      ...(!foldersOnly() && activeView !== 'history' ? [
        '-',
        { icon: 'grid', label: 'Grid view', on: viewMode === 'grid', run: () => setViewMode('grid') },
        { icon: 'details', label: 'Details view', on: viewMode === 'list', run: () => setViewMode('list') },
        {
          icon: 'sort',
          label: 'Sort by',
          items: [
            { label: (sortBy === 'recent' ? '✓ ' : '') + 'Recent', run: () => setSortBy('recent') },
            { label: (sortBy === 'name' ? '✓ ' : '') + 'Name', run: () => setSortBy('name') },
            { label: (sortBy === 'format' ? '✓ ' : '') + 'Type', run: () => setSortBy('format') },
            { label: (sortBy === 'size' ? '✓ ' : '') + 'Size', run: () => setSortBy('size') },
          ],
        },
      ] : []),
      '-',
      ...(activeView === 'folder' ? [{ icon: 'refresh', label: 'Refresh folder', run: () => void loadCurrentFolder() }, '-'] : []),
      ...(activeView === 'library' && libraryItems.length ? [{ icon: 'trash', label: 'Clear library', danger: true, run: () => clearLibraryWithConfirm() }, '-'] : []),
      ...(activeView === 'history' && historyItems.length ? [{ icon: 'trash', label: 'Clear history', danger: true, run: () => clearHistoryWithConfirm() }, '-'] : []),
      { icon: 'settings', label: 'Settings', run: () => openSettingsPanel() },
    ]);
  }

  addEventListener('contextmenu', (e) => {
    if (!document.body.classList.contains('at-home')) return;
    if (e.target.closest?.('.modal-bg, dialog, #ctx-menu, #ctx-submenu')) return;
    if (!e.target.closest?.('#home, #topbar')) return;

    e.preventDefault();
    e.stopPropagation();

    const inp = e.target.closest?.('input[type="search"], input[type="url"], input[type="text"]');
    if (inp) return showInputMenu(e.clientX, e.clientY, inp);

    const libEl = e.target.closest?.('[data-lib-id]');
    if (libEl) {
      const m = libraryItems.find((x) => x.id === libEl.dataset.libId);
      if (m) return showLibraryMenu(e.clientX, e.clientY, m);
    }

    const histEl = e.target.closest?.('[data-hist-id]');
    if (histEl) {
      const item = historyItems.find((x) => x.id === histEl.dataset.histId);
      if (item) return showHistoryMenu(e.clientX, e.clientY, item);
    }

    const folderEl = e.target.closest?.('[data-folder-key]');
    if (folderEl) {
      const f = folders.find((x) => x.key === folderEl.dataset.folderKey);
      if (f) return showRailFolderMenu(e.clientX, e.clientY, f);
    }

    const dirEl = e.target.closest?.('[data-dir-idx]');
    if (dirEl) {
      const entry = visibleEntries[Number(dirEl.dataset.dirIdx)];
      if (entry) return showDirEntryMenu(e.clientX, e.clientY, entry);
    }

    const fileEl = e.target.closest?.('[data-file-idx]');
    if (fileEl) {
      const entry = visibleEntries[Number(fileEl.dataset.fileIdx)];
      if (entry) return showFileEntryMenu(e.clientX, e.clientY, entry);
    }

    if (e.target.closest('.home-rail')) return hideMenu();
    showBackgroundMenu(e.clientX, e.clientY);
  }, true);

  /* ---------------- Rail & Control Listeners ---------------- */
  addEventListener('keydown', event => {
    if (!document.body.classList.contains('at-home')) return;
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'a') return;
    if (event.target.closest?.('input,textarea,[contenteditable=true],dialog,.modal-bg,#reader-settings')) return;
    event.preventDefault();
  }, true);

  function initToolsMenu() {
    const trigger = $('#rail-tools');
    const menu = $('#rail-tools-menu');
    const group = menu?.querySelector('[focusgroup~="menu"]');
    if (!trigger || !menu || !group) return;

    const canHover = matchMedia('(hover: hover)');
    const supportsAnchor = typeof CSS !== 'undefined' && CSS.supports?.('position-area: block-end');
    const supportsToggleSource = typeof ToggleEvent !== 'undefined' && 'source' in ToggleEvent.prototype;
    const supportsInvoker = 'commandForElement' in HTMLButtonElement.prototype;
    const supportsFocusGroup = 'focusGroup' in HTMLElement.prototype;
    const items = () => [...group.querySelectorAll('button:not(:disabled)')];
    const isOpen = () => menu.matches?.(':popover-open') ?? false;

    let enterOnOpen = false;
    let openedByHover = false;
    let closeTimer = 0;
    let bridgeStop = null;
    let pointerTrigger = false;

    const cancelClose = () => {
      clearTimeout(closeTimer);
      closeTimer = 0;
    };

    const stopBridge = () => {
      if (bridgeStop) {
        bridgeStop();
        bridgeStop = null;
      }
    };

    const showMenuPop = (byHover = false) => {
      cancelClose();
      if (isOpen()) return;
      openedByHover = byHover;
      try {
        menu.showPopover({ source: trigger });
      } catch {
        menu.showPopover();
      }
    };

    const hideMenuPop = (restoreFocus = false) => {
      cancelClose();
      stopBridge();
      openedByHover = false;
      enterOnOpen = false;
      if (restoreFocus) trigger.focus({ preventScroll: true });
      if (isOpen()) {
        try { menu.hidePopover(); } catch { /* already closed */ }
      }
    };

    const scheduleClose = (delay = 180) => {
      cancelClose();
      closeTimer = setTimeout(() => {
        if (!trigger.matches(':hover') && !menu.matches(':hover')) {
          hideMenuPop(false);
        }
      }, delay);
    };

    const positionFallback = () => {
      if (supportsAnchor && supportsToggleSource) return;
      if (supportsAnchor && !supportsToggleSource) return;
      const r = trigger.getBoundingClientRect();
      const mw = menu.offsetWidth || 268;
      const mh = menu.offsetHeight || 280;
      const margin = 8;
      const mobile = innerWidth <= 760;
      let left, top;
      if (mobile) {
        left = Math.min(Math.max(margin, r.left), Math.max(margin, innerWidth - mw - margin));
        top = r.bottom + 6;
        if (top + mh > innerHeight - margin) top = Math.max(margin, r.top - mh - 6);
      } else {
        left = r.right + 8;
        if (left + mw > innerWidth - margin) left = Math.max(margin, r.left - mw - 8);
        top = Math.min(Math.max(margin, r.bottom - mh), Math.max(margin, innerHeight - mh - margin));
      }
      menu.style.left = Math.round(left) + 'px';
      menu.style.top = Math.round(top) + 'px';
    };

    const startBridge = (event) => {
      if (!canHover.matches || !isOpen()) return;
      stopBridge();
      const rect = menu.getBoundingClientRect();
      const left = event.clientX < rect.left;
      if (!left && event.clientX <= rect.right) return;
      menu.style.setProperty('--pointer-x', (event.clientX - rect.left) + 'px');
      menu.style.setProperty('--pointer-y', (event.clientY - rect.top) + 'px');
      menu.dataset.bridge = '';
      let timer = 0;
      let lastX = event.clientX;
      const stop = () => {
        clearTimeout(timer);
        menu.removeEventListener('pointermove', extend);
        menu.removeAttribute('data-bridge');
        if (bridgeStop === stop) bridgeStop = null;
      };
      const extend = ({ target, clientX }) => {
        if (target !== menu || (left ? clientX < lastX : clientX > lastX)) {
          stop();
          return;
        }
        lastX = clientX;
        clearTimeout(timer);
        timer = setTimeout(stop, 300);
      };
      timer = setTimeout(stop, 300);
      menu.addEventListener('pointermove', extend);
      menu.addEventListener('toggle', stop, { once: true });
      bridgeStop = stop;
    };

    if (!supportsFocusGroup) {
      group.setAttribute('role', 'menu');
      for (const item of items()) item.setAttribute('role', 'menuitem');
      group.addEventListener('keydown', (event) => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        const list = items();
        const current = list.indexOf(document.activeElement);
        if (current < 0 || !list.length) return;
        const next = event.key === 'Home' ? 0
          : event.key === 'End' ? list.length - 1
          : (current + (event.key === 'ArrowUp' ? -1 : 1) + list.length) % list.length;
        event.preventDefault();
        event.stopImmediatePropagation();
        list[next].focus({ preventScroll: true });
      }, true);
    }

    if (!supportsInvoker) {
      trigger.addEventListener('click', (event) => {
        event.preventDefault();
        if (isOpen() && !openedByHover) {
          hideMenuPop(false);
        } else if (isOpen() && openedByHover) {
          openedByHover = false;
          items()[0]?.focus({ preventScroll: true });
        } else {
          enterOnOpen = !pointerTrigger;
          showMenuPop(false);
        }
        pointerTrigger = false;
      });
    } else {
      trigger.addEventListener('click', (event) => {
        if (isOpen() && openedByHover && event.detail > 0) {
          event.preventDefault();
          openedByHover = false;
        } else if (!isOpen() && !pointerTrigger) {
          enterOnOpen = true;
        }
        pointerTrigger = false;
      });
    }

    trigger.addEventListener('pointerdown', () => {
      pointerTrigger = true;
    });

    trigger.addEventListener('pointerenter', () => {
      if (!canHover.matches) return;
      cancelClose();
      showMenuPop(true);
    });

    trigger.addEventListener('pointerleave', (event) => {
      if (!canHover.matches) return;
      startBridge(event);
      scheduleClose(240);
    });

    menu.addEventListener('pointerenter', () => {
      cancelClose();
    });

    menu.addEventListener('pointerleave', () => {
      if (!canHover.matches) return;
      scheduleClose(180);
    });

    group.addEventListener('pointermove', (event) => {
      const btn = event.target.closest?.('button[data-tool]');
      if (!btn || document.activeElement === btn) return;
      const topEl = document.elementFromPoint(event.clientX, event.clientY);
      if (topEl && btn.contains(topEl)) {
        btn.focus({ preventScroll: true });
      }
    });

    trigger.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        event.preventDefault();
        enterOnOpen = true;
        if (isOpen()) {
          items()[0]?.focus({ preventScroll: true });
          enterOnOpen = false;
        } else {
          showMenuPop(false);
        }
      } else if (event.key === 'Escape' && isOpen()) {
        event.preventDefault();
        hideMenuPop(true);
      }
    });

    menu.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' || event.key === 'ArrowLeft') {
        event.preventDefault();
        event.stopPropagation();
        hideMenuPop(true);
      } else if (event.key === 'Tab') {
        hideMenuPop(false);
      }
    });

    menu.addEventListener('toggle', (event) => {
      const open = event.newState === 'open';
      trigger.setAttribute('aria-expanded', String(open));
      if (open) {
        if (!supportsAnchor) positionFallback();
        if (enterOnOpen) {
          enterOnOpen = false;
          items()[0]?.focus({ preventScroll: true });
        }
      } else {
        stopBridge();
        cancelClose();
        openedByHover = false;
        enterOnOpen = false;
      }
    });

    document.addEventListener('focusin', (event) => {
      if (!isOpen()) return;
      if (trigger.contains(event.target) || menu.contains(event.target)) return;
      hideMenuPop(false);
    });

    addEventListener('resize', () => {
      if (isOpen() && !supportsAnchor) positionFallback();
    });

    for (const btn of items()) {
      btn.addEventListener('click', (event) => {
        const tool = btn.dataset.tool;
        const fromKeyboard = event.detail === 0;
        hideMenuPop(fromKeyboard);
        showPdfAction(null, tool);
      });
    }
  }
  initToolsMenu();
  $('#home-brand').onclick = () => {
    closeDropdown();
    clearSearch();
    railLib.click();
  };
  if (railLib) {
    railLib.onclick = () => {
      ++renderSeq;
      folderLoading = false;
      activeView = 'library';
      selectedRootKey = '';
      folderStack = [];
      void render();
    };
  }
  if (railHist) {
    railHist.onclick = () => {
      ++renderSeq;
      folderLoading = false;
      activeView = 'history';
      selectedRootKey = '';
      folderStack = [];
      void render();
    };
  }
  if (railAddFolder) railAddFolder.onclick = () => void addFolderInteractive();

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      searchQuery = searchInput.value;
      if (searchClear) searchClear.hidden = !searchQuery;
      paintContent();
    });
  }
  if (searchClear) searchClear.onclick = () => clearSearch();
  if (sortBtn) sortBtn.onclick = () => openSortMenu(sortBtn);
  if (viewToggle) {
    for (const b of $$('[data-mode]', viewToggle)) {
      b.onclick = () => setViewMode(b.dataset.mode);
    }
  }

  onFoldersChanged(async () => {
    const prevView = activeView;
    await refreshSidebarLists();
    if (activeView !== 'folder' || prevView !== activeView) {
      paintHeaderAndControls();
      paintContent();
    }
  });

  return {
    render,
    openDropdown,
    closeDropdown,
    addFolderInteractive,
    promptAddFolderFromPopup,
  };
}

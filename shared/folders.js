import {
  detectSupportedFormat,
  isSupportedDocumentName,
  normalizeFolderRootUrl,
  parseChromiumDirListing,
} from './folder-filter.js';

export const FOLDER_PREFIX = 'folder:';
export const FOLDERS_REV_KEY = 'kodabraFoldersRev';
const NATIVE_HOST_ID = 'com.kodabra.reader.companion';
const FOLDER_PATHS_KEY = 'kodabraFolderPaths';
const FOLDER_PATHS_LS_KEY = 'kodabra:folderPaths';

const DB = 'inkwell';
const META = 'meta';
const HANDLES = 'handles';
const HISTORY = 'history';
export const THUMBS = 'thumbs';

export function openInkwellDb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 5);
    r.onupgradeneeded = () => {
      const db = r.result;
      // Version 4 stored full documents here. Drop only the extension's
      // private copies. File handles refer to originals outside IndexedDB.
      if (db.objectStoreNames.contains('files')) db.deleteObjectStore('files');
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(HANDLES)) db.createObjectStore(HANDLES);
      if (!db.objectStoreNames.contains(HISTORY)) db.createObjectStore(HISTORY, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(THUMBS)) db.createObjectStore(THUMBS, { keyPath: 'k' });

      // Remove library entries which depended entirely on a cached document.
      const handles = r.transaction.objectStore(HANDLES);
      const entries = r.transaction.objectStore(META).openCursor();
      entries.onsuccess = () => {
        const cursor = entries.result;
        if (!cursor) return;
        if (cursor.value.source) {
          cursor.continue();
          return;
        }
        const link = handles.getKey(cursor.primaryKey);
        link.onsuccess = () => {
          if (link.result === undefined) cursor.delete();
          cursor.continue();
        };
      };
    };
    r.onsuccess = () => {
      const db = r.result;
      db.onversionchange = () => db.close();
      res(db);
    };
    r.onerror = () => rej(r.error);
  });
}

export function notifyFoldersChanged() {
  try {
    chrome.storage?.local?.set?.({ [FOLDERS_REV_KEY]: Date.now() });
  } catch { /* ignore */ }
}

export function onFoldersChanged(cb) {
  const listener = (ch, area) => {
    if (area === 'local' && ch && Object.prototype.hasOwnProperty.call(ch, FOLDERS_REV_KEY)) {
      cb();
    }
  };
  chrome.storage?.onChanged?.addListener?.(listener);
  return () => chrome.storage?.onChanged?.removeListener?.(listener);
}

async function readFolderPathsMap() {
  let lsMap = {};
  try {
    const raw = localStorage.getItem(FOLDER_PATHS_LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') lsMap = parsed;
    }
  } catch { /* ignore */ }
  try {
    if (chrome?.storage?.local?.get) {
      const res = await chrome.storage.local.get(FOLDER_PATHS_KEY);
      const stored = res?.[FOLDER_PATHS_KEY];
      if (stored && typeof stored === 'object') return { ...lsMap, ...stored };
    }
  } catch { /* ignore */ }
  return lsMap;
}

async function writeFolderPathsMap(map) {
  try { localStorage.setItem(FOLDER_PATHS_LS_KEY, JSON.stringify(map)); } catch { /* ignore */ }
  try {
    if (chrome?.storage?.local?.set) {
      await chrome.storage.local.set({ [FOLDER_PATHS_KEY]: map });
    }
  } catch { /* ignore */ }
}

function folderNameFromRootUrl(rootUrl) {
  const clean = String(rootUrl || '').replace(/\/+$/, '');
  const seg = clean.split('/').pop() || 'Folder';
  try { return decodeURIComponent(seg) || 'Folder'; }
  catch { return seg || 'Folder'; }
}

export async function listFolders() {
  try {
    const [db, paths] = await Promise.all([openInkwellDb(), readFolderPathsMap()]);
    const byKey = await new Promise((res) => {
      const map = new Map();
      const t = db.transaction(HANDLES, 'readonly');
      const req = t.objectStore(HANDLES).openCursor();
      req.onsuccess = () => {
        const c = req.result;
        if (!c) return;
        if (typeof c.key === 'string' && c.key.startsWith(FOLDER_PREFIX) && c.value?.kind === 'directory') {
          map.set(c.key, {
            key: c.key,
            name: c.value.name || 'Folder',
            handle: c.value,
            rootUrl: paths[c.key] || '',
          });
        }
        c.continue();
      };
      t.oncomplete = () => res(map);
      t.onerror = () => res(map);
    });
    for (const [key, rootUrl] of Object.entries(paths || {})) {
      if (!key.startsWith(FOLDER_PREFIX) || !rootUrl || byKey.has(key)) continue;
      byKey.set(key, {
        key,
        name: folderNameFromRootUrl(rootUrl),
        handle: null,
        rootUrl,
      });
    }
    const out = [...byKey.values()];
    out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    return out;
  } catch {
    return [];
  }
}

export async function setFolderRootUrl(key, rawPath, { silent = false } = {}) {
  if (!key) return '';
  const normalized = normalizeFolderRootUrl(rawPath);
  const paths = await readFolderPathsMap();
  if (normalized) paths[key] = normalized;
  else delete paths[key];
  await writeFolderPathsMap(paths);
  if (!silent) notifyFoldersChanged();
  return normalized;
}

export async function addFolderByPath(rawPath) {
  const rootUrl = normalizeFolderRootUrl(rawPath);
  if (!rootUrl) return null;
  const existing = await listFolders();
  const hit = existing.find((item) => item.rootUrl && item.rootUrl.toLowerCase() === rootUrl.toLowerCase());
  if (hit) return { ...hit, added: false };
  const id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const key = FOLDER_PREFIX + id;
  const paths = await readFolderPathsMap();
  paths[key] = rootUrl;
  await writeFolderPathsMap(paths);
  notifyFoldersChanged();
  return {
    key,
    name: folderNameFromRootUrl(rootUrl),
    handle: null,
    rootUrl,
    added: true,
  };
}

export async function addFolderHandle(handle) {
  if (!handle || handle.kind !== 'directory') return null;
  const existing = await listFolders();
  for (const item of existing) {
    try {
      if (item.handle && await item.handle.isSameEntry(handle)) {
        return { ...item, added: false };
      }
    } catch { /* ignore */ }
  }
  const id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const key = FOLDER_PREFIX + id;
  const db = await openInkwellDb();
  await new Promise((res, rej) => {
    const t = db.transaction(HANDLES, 'readwrite');
    t.objectStore(HANDLES).put(handle, key);
    t.oncomplete = () => res();
    t.onerror = () => rej(t.error);
  });
  notifyFoldersChanged();
  return { key, name: handle.name || 'Folder', handle, rootUrl: '', added: true };
}

export async function replaceFolderHandle(key, handle) {
  if (!key || !String(key).startsWith(FOLDER_PREFIX) || !handle || handle.kind !== 'directory') {
    return null;
  }
  const db = await openInkwellDb();
  await new Promise((res, rej) => {
    const t = db.transaction(HANDLES, 'readwrite');
    t.objectStore(HANDLES).put(handle, key);
    t.oncomplete = () => res();
    t.onerror = () => rej(t.error);
  });
  notifyFoldersChanged();
  return { key, name: handle.name || 'Folder', handle };
}

export async function removeFolder(key) {
  if (!key || !String(key).startsWith(FOLDER_PREFIX)) return;
  const db = await openInkwellDb();
  await new Promise((res, rej) => {
    const t = db.transaction(HANDLES, 'readwrite');
    t.objectStore(HANDLES).delete(key);
    t.oncomplete = () => res();
    t.onerror = () => rej(t.error);
  });
  const paths = await readFolderPathsMap();
  if (Object.prototype.hasOwnProperty.call(paths, key)) {
    delete paths[key];
    await writeFolderPathsMap(paths);
  }
  notifyFoldersChanged();
}

export async function queryFolderPermission(handle) {
  try {
    if (typeof handle?.queryPermission === 'function') {
      return await handle.queryPermission({ mode: 'read' });
    }
  } catch { /* ignore */ }
  return 'granted';
}

export async function requestFolderPermission(handle) {
  if (typeof handle?.requestPermission !== 'function') return 'granted';
  try {
    return await handle.requestPermission({ mode: 'read' });
  } catch {
    return 'denied';
  }
}

export async function listDirViaCompanion(dirUrl, timeoutMs = 2500) {
  const dir = String(dirUrl || '').trim();
  if (!dir || typeof chrome === 'undefined' || typeof chrome?.runtime?.sendNativeMessage !== 'function') {
    return { supported: false, entries: null, error: '' };
  }
  return await new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => {
      finish({ supported: false, entries: null, error: '' });
    }, timeoutMs);
    try {
      chrome.runtime.sendNativeMessage(NATIVE_HOST_ID, { cmd: 'list_dir', dir }, (resp) => {
        const err = chrome.runtime?.lastError;
        if (err || !resp || typeof resp !== 'object') {
          finish({ supported: false, entries: null, error: '' });
          return;
        }
        if (resp.ok === true && Array.isArray(resp.entries)) {
          finish({ supported: true, entries: resp.entries, error: '' });
          return;
        }
        if (resp.ok === false) {
          finish({ supported: true, entries: null, error: resp.error || 'Could not read folder.' });
          return;
        }
        finish({ supported: false, entries: null, error: '' });
      });
    } catch {
      finish({ supported: false, entries: null, error: '' });
    }
  });
}

export async function readFileUrlFolderEntries(dirUrl, signal) {
  const clean = String(dirUrl || '').replace(/\/+$/, '');
  if (!clean) throw new Error('Missing folder URL');
  const res = await fetch(clean + '/', { cache: 'no-store', signal });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const html = await res.text();
  const parsed = parseChromiumDirListing(html, clean);
  if (!parsed.isListing) throw new Error('Directory listing unavailable');
  return parsed.entries;
}

export async function readLocalFolderByUrl(dirUrl) {
  // Either source can be blocked by browser policy. Use the first listing that succeeds.
  const directRequest = new AbortController();
  const readNative = async () => {
    const result = await listDirViaCompanion(dirUrl);
    if (Array.isArray(result.entries)) return { native: true, entries: result.entries };
    const error = new Error(result.error || 'Companion unavailable.');
    if (result.supported && result.error) error.code = 'COMPANION_DIR_ERR';
    throw error;
  };
  const readDirect = async () => ({
    native: false,
    entries: await readFileUrlFolderEntries(dirUrl, directRequest.signal),
  });
  let listing;
  try {
    listing = await Promise.any([readNative(), readDirect()]);
  } catch (failure) {
    const companionError = failure.errors?.find((error) => error.code === 'COMPANION_DIR_ERR');
    if (companionError) throw companionError;
    const error = new Error('Direct folder listing is blocked by the browser.');
    error.code = 'DIR_FETCH_BLOCKED';
    throw error;
  }
  if (!listing.native) return listing.entries;
  directRequest.abort();
  const out = [];
  for (const raw of listing.entries) {
    if (!raw?.name || raw.name.startsWith('.')) continue;
    if (raw.kind === 'directory') {
      out.push({
        name: raw.name,
        kind: 'directory',
        fileUrl: raw.fileUrl || '',
      });
    } else if (raw.kind === 'file') {
      const format = raw.format || detectSupportedFormat(raw.name);
      if (!format) continue;
      out.push({
        name: raw.name,
        kind: 'file',
        format,
        size: Number(raw.size) || 0,
        lastModified: Number(raw.lastModified) || 0,
        fileUrl: raw.fileUrl || '',
      });
    }
  }
  return out;
}

export async function readFolderEntries(dirHandle) {
  const dirs = [];
  const rawFiles = [];
  if (!dirHandle || typeof dirHandle.values !== 'function') return [];
  for await (const entry of dirHandle.values()) {
    if (!entry?.name || entry.name.startsWith('.')) continue;
    if (entry.kind === 'directory') {
      dirs.push({ name: entry.name, kind: 'directory', handle: entry });
    } else if (entry.kind === 'file' && isSupportedDocumentName(entry.name)) {
      rawFiles.push(entry);
    }
  }
  const files = [];
  for (let i = 0; i < rawFiles.length; i += 16) {
    const batch = rawFiles.slice(i, i + 16);
    const resolved = await Promise.all(batch.map(async (entry) => {
      const format = detectSupportedFormat(entry.name);
      let size = 0;
      let lastModified = 0;
      try {
        const f = await entry.getFile();
        size = f.size || 0;
        lastModified = f.lastModified || 0;
      } catch { /* metadata optional */ }
      return { name: entry.name, kind: 'file', format, size, lastModified, handle: entry };
    }));
    files.push(...resolved);
  }
  return [...dirs, ...files];
}

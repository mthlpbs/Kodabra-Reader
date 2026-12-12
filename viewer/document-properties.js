import { h, ib, icon } from './util.js';
import { formatSourcePath } from './source-path.js';

const clockFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'short', timeStyle: 'medium' });

export function formatPropertyDate(date) {
  if (date == null || date === '' || date === 0) return '';
  const parsed = new Date(date);
  return Number.isNaN(parsed.getTime()) ? '' : clockFormat.format(parsed);
}

function fileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

function values(value) {
  return (Array.isArray(value) ? value : [value])
    .filter((item) => item != null)
    .map((item) => item instanceof Date ? formatPropertyDate(item) : String(item).trim())
    .filter(Boolean);
}

function section(title, rows) {
  if (!rows.length) return null;
  return h('section', { class: 'properties-section' },
    h('h2', {}, title),
    h('dl', {}, rows.map(([label, value, note]) => {
      const lines = values(value);
      return h('div', { class: 'properties-row' },
        h('dt', {}, label),
        h('dd', { class: lines.length ? '' : 'properties-unavailable' },
          lines.length ? lines.map((line) => h('div', {}, line)) : 'Not available',
          lines.length && note ? h('div', { class: 'properties-note' }, note) : null));
    })));
}

export async function readFileProperties(file, format, signal) {
  if (format === 'pdf') {
    const { inspectPdf } = await import('./pdf/pdf-document.js');
    return inspectPdf(file, signal);
  }
  if (format === 'epub') {
    const { openEpubPackage, readEpubProperties } = await import('./book/epub-package.js');
    const { opf } = await openEpubPackage(await file.arrayBuffer());
    return readEpubProperties(opf);
  }
  return {};
}

export async function showDocumentProperties(item, load, loadThumbnail) {
  if (document.querySelector('.properties-dialog[open]')) return;
  const folder = item.kind === 'directory';
  const type = folder ? 'Folder' : (item.format || '').toUpperCase() || 'Document';
  const location = formatSourcePath(item.source) || item.displayPath || '';
  const controller = new AbortController();
  const title = folder ? 'Folder properties' : 'Document properties';
  const dialog = h('dialog', { class: 'properties-dialog', 'aria-labelledby': 'properties-title', closedby: 'any' });
  const preview = h('div', { class: 'properties-preview', 'aria-hidden': 'true' },
    h('span', { class: 'properties-glyph', html: icon(folder ? 'folder' : 'file') }));
  const identityText = h('div', { class: 'properties-identity-text' });
  const identity = h('div', { class: 'properties-identity' }, preview, identityText);
  const body = h('div', { class: 'properties-content', tabindex: '0', role: 'region', 'aria-label': title });
  const status = h('p', { class: 'properties-status', role: 'status', hidden: true });
  const close = ib('x', 'Close properties', () => dialog.close(), { autofocus: true, 'aria-label': 'Close properties' });
  const copy = location ? h('button', { type: 'button', class: 'btn ghost', onclick: async () => {
    try { await navigator.clipboard.writeText(location); status.textContent = 'Copied location'; }
    catch { status.textContent = 'Could not copy location'; }
    status.hidden = false;
  } }, 'Copy location') : null;
  dialog.append(
    h('header', { class: 'properties-header' }, h('h1', { id: 'properties-title' }, title), close),
    body,
    h('footer', { class: 'properties-footer' }, status, copy,
      h('button', { type: 'button', class: 'btn primary', onclick: () => dialog.close() }, 'Close')),
  );
  dialog.addEventListener('keydown', (event) => event.stopPropagation());
  dialog.addEventListener('close', () => { controller.abort(); dialog.remove(); }, { once: true });

  const showThumbnail = async () => {
    try {
      const src = item.cover || await loadThumbnail?.(controller.signal);
      if (!src || controller.signal.aborted) return;
      const image = h('img', { alt: '', src });
      await image.decode();
      if (!controller.signal.aborted) preview.replaceChildren(image);
    } catch { /* Keep the placeholder if no thumbnail can be displayed. */ }
  };

  const render = (details = {}) => {
    const docTitle = values(details.title || item.title)[0] || item.name;
    const docAuthor = values(details.author).join(', ') || item.author;
    identityText.replaceChildren(
      h('p', { class: 'properties-name' }, docTitle),
      h('p', { class: 'properties-type' }, [type, docAuthor].filter(Boolean).join(' · ')),
    );
    const description = folder ? [['Name', item.name], ['Kind', type]] : [
      ['File name', item.name],
      ['File size', fileSize(details.size ?? item.size)],
      ...(details.description || (item.title || item.author ? [['Title', item.title], ['Author', item.author]] : [])),
    ];
    const modified = formatPropertyDate(details.lastModified || item.lastModified);
    const progress = Math.round((item.progress || 0) * 100);
    const advanced = [
      ['Location', location],
      ...(details.advanced || []),
      ...(modified ? [['File last modified', modified]] : []),
      ...(progress > 0 ? [['Reading progress', `${progress}%`]] : []),
    ];
    body.replaceChildren(identity, section('Description', description), section('Advanced', advanced));
    const additional = section('Additional metadata', details.additional || []);
    if (additional) body.append(additional);
  };

  render();
  document.body.append(dialog);
  dialog.showModal();
  void showThumbnail();
  if (!load) return;
  status.textContent = 'Loading metadata…';
  status.hidden = false;
  try {
    const details = await load(controller.signal);
    if (!dialog.open) return;
    render(details);
    status.hidden = true;
  } catch (error) {
    if (!dialog.open) return;
    status.textContent = error?.name === 'PasswordException'
      ? 'Open the password-protected PDF in the reader to view its metadata.'
      : 'Could not read document metadata.';
  }
}

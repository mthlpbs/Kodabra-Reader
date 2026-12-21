import { h, ib, modal, toast, downloadBlob, formatIconUrl, icon } from '../util.js';
import { splitRanges, mergePageIndices } from './pdf-split.js';
import { showEncryptDialog, showDecryptDialog } from './pdf-crypto.js';
import { showRestoreDialog } from './pdf-restore.js';

const hint = text => h('div', { class: 'hint' }, text);
const field = (name, control) => h('label', {}, name, control);
const select = choices => h('select', { class: 'sel' }, choices.map(([value, text]) => h('option', { value }, text)));
const pdfBlob = bytes => new Blob([bytes], { type: 'application/pdf' });

export function dialog(app, title, controls, label, submit, toolWidth = 0) {
  const message = h('div', { role: 'alert' });
  const body = h('div', { class: 'pdf-action' }, toolWidth ? null : hint(app.ctx.name + ' · ' + app.state.pages.length + (app.state.pages.length === 1 ? ' page' : ' pages')), controls, message);
  const { el } = modal({ title, body, width: toolWidth || 470, actions: [
    { label: 'Cancel', cls: 'ghost' },
    { label, cls: 'primary', run: async () => {
      if (el.inert) return false;
      el.inert = true;
      const button = el.querySelector('.mf .primary');
      const caption = button.textContent;
      button.textContent = 'Working…';
      message.textContent = '';
      try {
        return await submit(text => { button.textContent = text; });
      } catch (error) {
        message.textContent = error.message;
        return false;
      } finally {
        button.textContent = caption;
        el.inert = false;
      }
    } },
  ] });
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', title);
  el.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key !== 'Tab') return;
    const controls = el.querySelectorAll('button:enabled, input:enabled:not([hidden]), select:enabled');
    const first = controls[0], last = controls[controls.length - 1];
    if (event.shiftKey ? event.target === first : event.target === last) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  });
  if (toolWidth) el.classList.add('pdf-workshop');
  body.querySelector('input:not([hidden]),select,button')?.focus();
  return { el, message, save: el.querySelector('.mf .primary') };
}

async function sourceDocument(app) {
  app.tools.finishTextEdit();
  const bytes = app.serial() === app.originalState ? app.state.docs[0].bytes : await app.build();
  return window.PDFLib.PDFDocument.load(bytes, { updateMetadata: false });
}

function metadata(app) {
  const fields = ['Title', 'Author', 'Subject', 'Keywords', 'Creator'];
  const inputs = fields.map(key => h('input', { class: 'inp', value: app.documentInfo[key] || '' }));
  dialog(app, 'Edit PDF metadata', [...fields.map((key, i) => field(key, inputs[i])),
    hint('The copy includes your current edits. The original file stays unchanged.')], 'Save copy', async () => {
    const out = await sourceDocument(app);
    for (const [i, key] of fields.entries()) {
      const value = inputs[i].value.trim();
      if (key === 'Keywords') out.setKeywords(value ? [value] : []);
      else out['set' + key](value);
    }
    out.setModificationDate(new Date());
    downloadBlob(pdfBlob(await out.save()), app.fileName('-metadata'));
  });
}

const pageCount = n => n + (n === 1 ? ' page' : ' pages');
const baseName = name => name.replace(/\.pdf$/i, '');

function splitOptions(count, current, refresh) {
  const choices = [
    ['after', 'Two files', 'Choose the last page of the first PDF.', 'Split after page', current],
    ['every', 'Every few pages', 'The last file can have fewer pages.', 'Pages per file', 1],
    ['ranges', 'Choose pages', 'Use a dash for a range and a comma to start another PDF.', 'Pages to keep', '1, 2-' + count],
  ];
  const input = h('input', { class: 'inp', oninput: refresh });
  const label = h('span');
  const help = hint('');
  const tabs = h('div', { class: 'pdf-choices', role: 'group', 'aria-label': 'How to split' });
  let mode;
  function choose(index) {
    const choice = choices[index];
    mode = choice[0];
    [...tabs.children].forEach((tab, i) => tab.setAttribute('aria-pressed', String(i === index)));
    label.textContent = choice[3];
    help.textContent = choice[2];
    input.type = mode === 'ranges' ? 'text' : 'number';
    input.min = 1;
    input.max = mode === 'after' ? count - 1 : count;
    input.value = choice[4];
  }
  choices.forEach((choice, i) => tabs.append(h('button', { onclick: () => {
    choose(i);
    refresh();
    input.focus();
  } }, choice[1])));
  choose(0);
  return {
    el: h('div', { class: 'pdf-method' }, tabs, field(label, input), help),
    plan: () => splitRanges(count, mode, input.value),
  };
}

async function saveSplit(source, name, ranges, progress) {
  const zip = ranges.length > 1 ? new window.JSZip() : null;
  for (const [i, [start, end]] of ranges.entries()) {
    progress('Part ' + (i + 1) + ' of ' + ranges.length);
    const part = await window.PDFLib.PDFDocument.create();
    const pages = await part.copyPages(source, Array.from({ length: end - start + 1 }, (_, n) => start - 1 + n));
    for (const page of pages) part.addPage(page);
    const bytes = await part.save();
    const fileName = name + '-' + String(i + 1).padStart(String(ranges.length).length, '0') + '-p' + start + (start === end ? '' : '-' + end) + '.pdf';
    if (!zip) return downloadBlob(pdfBlob(bytes), fileName);
    zip.file(fileName, bytes);
    if (i % 8 === 0) await new Promise(resolve => setTimeout(resolve, 0));
  }
  downloadBlob(await zip.generateAsync({ type: 'blob' }), name + '-parts.zip');
}

async function saveMerged(files, progress) {
  const out = await window.PDFLib.PDFDocument.create();
  for (const [i, entry] of files.entries()) {
    progress('Combining ' + (i + 1) + ' of ' + files.length);
    const pages = await out.copyPages(entry.doc, entry.indices);
    for (const page of pages) out.addPage(page);
  }
  downloadBlob(pdfBlob(await out.save()), baseName(files[0].name) + '-merged.pdf');
}

// Home uses only the selected files in memory. An open reader supplies its edited page order.
function workshop(app, merging) {
  const files = [];
  const original = app && { name: app.ctx.name, count: app.state.pages.length };
  const picker = h('input', { hidden: true, type: 'file', accept: '.pdf,application/pdf', multiple: merging });
  const add = h('button', { class: 'pdf-choose', onclick: () => picker.click() });
  const list = h('div', { class: 'pdf-inputs' });
  const change = h('button', { class: 'pdf-change', onclick: () => picker.click() }, 'Change file');
  const settings = h('div', { class: 'pdf-options' });
  const result = h('div', { class: 'pdf-result', role: 'status' });
  const position = select([['end', 'After the last page'], ['start', 'Before the first page']]);
  if (app && app.cur < original.count - 1) position.append(h('option', { value: 'next' }, 'After page ' + (app.cur + 1)));
  const instructions = merging
    ? (app ? 'Add pages from other PDFs to your open document.' : 'Choose two or more PDFs to combine into one file.')
    : (app ? 'Choose how to divide this document into separate files.' : 'Choose one PDF, then decide where to split it.');
  const { el, message, save } = dialog(app, merging ? 'Merge PDFs' : 'Split PDF',
    [hint(instructions), picker, list, add, settings, result], merging ? (app ? 'Merge into document' : 'Save merged PDF') : 'Save parts',
    async progress => {
      if (merging) {
        if (!app) return saveMerged(files, progress);
        return app.mergeFiles(files.map(entry => entry.file), { start: 0, next: app.cur + 1, end: original.count }[position.value], files.map(entry => entry.indices));
      }
      const source = app ? await sourceDocument(app) : files[0].doc;
      return saveSplit(source, baseName((original || files[0]).name), options.plan(), progress);
    }, merging ? 740 : 532);
  const overlay = el.parentElement;
  let options, busy = false;

  function refresh() {
    result.replaceChildren();
    save.disabled = true;
    if (merging) {
      for (const entry of files) {
        try {
          entry.indices = mergePageIndices(entry.count, entry.selection);
          entry.input.setAttribute('aria-invalid', 'false');
        } catch (error) {
          entry.input.setAttribute('aria-invalid', 'true');
          result.append(h('strong', {}, entry.name), error.message);
          return;
        }
      }
      if (files.length < (app ? 1 : 2)) {
        if (files.length) result.append('Add one more PDF to combine these files.');
        return;
      }
      const total = files.reduce((n, file) => n + file.indices.length, original?.count || 0);
      result.append(h('strong', {}, 'One PDF · ' + pageCount(total)),
        hint(app ? 'Review the merged pages in the reader, then save.' : 'Files will appear in the order above. Your originals stay unchanged.'));
    } else {
      if (!options) return;
      try {
        const ranges = options.plan();
        const many = ranges.length > 1;
        save.textContent = many ? 'Save ZIP' : 'Save PDF';
        const pages = ranges.slice(0, 4).map(([a, b]) => a === b ? 'Page ' + a : 'Pages ' + a + '–' + b);
        if (ranges.length > 4) pages.push('+' + (ranges.length - 4) + ' more');
        result.append(h('strong', {}, many ? ranges.length + ' PDFs in one ZIP folder' : 'One PDF'),
          h('div', { class: 'pdf-parts' }, pages.map(text => h('span', {}, text))),
          hint('Your original stays unchanged. Forms and bookmarks may not carry over.'));
      } catch (error) {
        result.append(error.message);
        return;
      }
    }
    save.disabled = busy;
  }

  function row(entry, i) {
    function move(step) {
      files.splice(i, 1);
      files.splice(i + step, 0, entry);
      draw();
      list.querySelectorAll('.pdf-row:not(.original)')[i + step]?.focus();
    }
    const editable = merging && entry !== original;
    if (editable) {
      entry.input = h('input', { class: 'inp', placeholder: 'All pages', value: entry.selection || '',
        'aria-label': 'Pages from ' + entry.name, oninput: e => {
          entry.selection = e.target.value;
          refresh();
        } });
    }
    return h('div', { class: 'pdf-row' + (editable ? ' pdf-source' : entry === original ? ' original' : ''), tabindex: -1 },
      editable ? h('small', {}, i + 1) : null,
      h('img', { src: formatIconUrl('pdf'), alt: '', width: 30, height: 30 }),
      h('div', {}, h('strong', { title: entry.name }, entry.name), hint((entry === original ? 'Open PDF · ' : '') + pageCount(entry.count))),
      !merging && !app ? change : null,
      editable ? [
        field('Pages', entry.input),
        ib('up', 'Move up', () => move(-1), { disabled: !i }),
        ib('down', 'Move down', () => move(1), { disabled: i === files.length - 1 }),
        ib('trash', 'Remove', () => { files.splice(i, 1); draw(); add.focus(); }),
      ] : null);
  }

  function draw() {
    const empty = !files.length && !app;
    message.textContent = '';
    list.replaceChildren();
    if (original) list.append(row(original));
    files.forEach((entry, i) => list.append(row(entry, i)));
    add.hidden = !merging && !empty;
    add.classList.toggle('empty', empty);
    add.replaceChildren(h('span', { html: icon(empty ? 'folder' : 'plus') }),
      h('strong', {}, empty ? (merging ? 'Choose PDFs' : 'Choose a PDF') : 'Add PDFs'));
    if (empty) add.append(h('small', {}, 'or drop ' + (merging ? 'files' : 'a file') + ' here'));
    settings.replaceChildren();
    if (merging) {
      if (app) settings.append(field('Where should the new pages go?', position));
      if (files.length) settings.append(hint('Leave Pages blank for the whole PDF, or enter pages like 1–3, 5.' +
        (files.length > 1 ? ' Use the arrows to reorder files.' : '')));
    } else if (!empty) {
      const count = (original || files[0]).count;
      options = splitOptions(count, app ? Math.min(app.cur + 1, count - 1) : Math.floor(count / 2), refresh);
      settings.append(options.el);
    }
    refresh();
  }

  async function accept(selected) {
    if (busy || el.inert || !selected.length) return;
    if (!merging && selected.length !== 1) {
      message.textContent = 'Choose just one PDF to split.';
      return;
    }
    busy = true;
    save.disabled = add.disabled = list.inert = true;
    const pending = [];
    try {
      for (const file of selected) {
        message.textContent = 'Checking ' + file.name + '…';
        const doc = await window.PDFLib.PDFDocument.load(await file.arrayBuffer(), { ignoreEncryption: true, updateMetadata: false })
          .catch(() => { throw new Error('Could not read ' + file.name + '. Choose a valid PDF.'); });
        if (doc.isEncrypted) throw new Error(file.name + ' is protected. Choose an unlocked PDF.');
        const count = doc.getPageCount();
        if (!count || (!merging && count < 2)) throw new Error('Choose a PDF with at least ' + (merging ? 'one page.' : 'two pages.'));
        pending.push({ file, name: file.name, count, doc: app ? null : doc });
        if (!el.isConnected) return;
      }
      if (!merging) files.length = 0;
      files.push(...pending);
      draw();
      if (add.hidden) settings.querySelector('input')?.focus({ preventScroll: true });
      list.scrollTop = list.scrollHeight;
    } catch (error) {
      message.textContent = error.message;
    } finally {
      busy = false;
      add.disabled = list.inert = false;
      refresh();
    }
  }
  picker.onchange = () => { void accept([...picker.files]); picker.value = ''; };
  for (const event of ['dragenter', 'dragover', 'drop']) overlay.addEventListener(event, e => {
    e.preventDefault();
    e.stopPropagation();
    if (event === 'drop' && (merging || !app)) void accept([...e.dataTransfer.files]);
  });
  draw();
  if (add.hidden) settings.querySelector('input')?.focus();
}

export function showPdfAction(app, action) {
  if (action === 'encrypt') return showEncryptDialog(app, dialog, (file) => showDecryptDialog(app, dialog, file));
  if (action === 'decrypt') return showDecryptDialog(app, dialog);
  if (action === 'restore') return showRestoreDialog(app, dialog, (file) => showDecryptDialog(app, dialog, file));
  if (app?.passwordProtected) return toast('This PDF is protected and opens in read-only mode.');
  if (action === 'metadata') return metadata(app);
  if (action === 'split' && app?.state.pages.length < 2) return toast('This PDF has only one page.');
  return workshop(app, action === 'merge');
}

import { h, ib, toast, downloadBlob, formatIconUrl, icon } from '../util.js';
import {
  outputCryptoName,
  validateEncryptOptions,
  buildEncryptJob,
  buildDecryptJob,
  interpretDecryptFailure,
} from './pdf-crypto-core.js';

export { outputCryptoName, validateEncryptOptions, buildEncryptJob, buildDecryptJob };

const pdfBlob = (bytes) => new Blob([bytes], { type: 'application/pdf' });
const hint = (text) => h('div', { class: 'hint' }, text);
const field = (name, control) => h('label', {}, name, control);

export function runQpdfJob(job, bytes) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./qpdf-worker.js', import.meta.url));
    const input = bytes instanceof Uint8Array ? bytes.slice().buffer : bytes.slice(0);
    const finish = (fn, value) => {
      worker.terminate();
      fn(value);
    };
    worker.onmessage = (event) => finish(resolve, event.data);
    worker.onerror = (event) => finish(reject, new Error(event?.message || 'PDF security engine failed to run.'));
    worker.postMessage({ job, bytes: input }, [input]);
  });
}

export async function encryptPdfBytes(bytes, options) {
  const { code, errors, out } = await runQpdfJob(buildEncryptJob(options), bytes);
  if ((code === 0 || code === 3) && out?.byteLength) {
    return new Uint8Array(out);
  }
  const detail = (errors || []).map(s => s.replace(/^this\.program:\s*/i, '').trim()).filter(Boolean).pop();
  throw new Error(detail ? `Could not encrypt PDF: ${detail}` : 'Could not encrypt this PDF.');
}

export async function decryptPdfBytes(bytes, password = '') {
  const { code, errors, out } = await runQpdfJob(buildDecryptJob(password), bytes);
  if ((code === 0 || code === 3) && out?.byteLength) {
    return new Uint8Array(out);
  }
  throw new Error(interpretDecryptFailure(code, errors));
}

function passwordField(placeholder, ariaLabel) {
  const input = h('input', {
    class: 'inp',
    type: 'password',
    placeholder,
    'aria-label': ariaLabel,
    autocomplete: 'new-password',
  });
  let shown = false;
  const toggle = ib('eye', 'Show password', () => {
    shown = !shown;
    input.type = shown ? 'text' : 'password';
    toggle.innerHTML = icon(shown ? 'eye-off' : 'eye');
    toggle.title = shown ? 'Hide password' : 'Show password';
    toggle.setAttribute('aria-label', toggle.title);
    input.focus({ preventScroll: true });
  }, { type: 'button', 'aria-label': 'Show password' });
  const wrap = h('div', { class: 'pdf-crypto-pw' }, input, toggle);
  return { wrap, input };
}

function selectControl(choices, value) {
  return h('select', { class: 'sel' }, choices.map(([v, text]) => h('option', { value: v, selected: v === value }, text)));
}

async function readPdfEntry(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const doc = await window.PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })
    .catch(() => { throw new Error('Could not read ' + file.name + '. Choose a valid PDF.'); });
  return {
    file,
    name: file.name,
    bytes,
    count: doc.getPageCount(),
    isEncrypted: !!doc.isEncrypted,
  };
}

export function showEncryptDialog(app, dialogHelper, onSwitchToDecrypt) {
  let entry = null;
  let busy = false;
  const picker = h('input', { hidden: true, type: 'file', accept: '.pdf,application/pdf' });
  const add = h('button', { type: 'button', class: 'pdf-choose empty', onclick: () => picker.click() });
  const list = h('div', { class: 'pdf-inputs' });
  const change = h('button', { type: 'button', class: 'pdf-change', onclick: () => picker.click() }, 'Change file');

  const userPw = passwordField('Required to open this PDF', 'Open password');
  const confirmPw = passwordField('Re-enter open password', 'Confirm open password');
  const ownerPw = passwordField('Optional — overrides permissions', 'Permissions password');
  const confirmOwnerPw = passwordField('Re-enter permissions password', 'Confirm permissions password');
  const printSel = selectControl([['full', 'Full quality'], ['low', 'Low resolution'], ['none', 'Disabled']], 'full');
  const modifySel = selectControl([['all', 'Allowed'], ['annotate', 'Forms & comments only'], ['none', 'Not allowed']], 'all');
  const extractChk = h('input', { type: 'checkbox', checked: true });

  const formArea = h('div', { class: 'pdf-options' },
    h('div', { class: 'pdf-crypto-grid' },
      field('Open password', userPw.wrap),
      field('Confirm password', confirmPw.wrap),
    ),
    h('details', { class: 'pdf-adv' },
      h('summary', {}, 'Permissions & owner password (optional)'),
      h('div', { class: 'pdf-adv-body' },
        h('div', { class: 'pdf-crypto-grid' },
          field('Permissions password', ownerPw.wrap),
          field('Confirm permissions password', confirmOwnerPw.wrap),
        ),
        h('div', { class: 'pdf-crypto-grid' },
          field('Printing', printSel),
          field('Editing', modifySel),
        ),
        h('label', { class: 'pdf-check' }, extractChk, 'Allow copying text and images'),
      ),
    ),
  );
  const result = h('div', { class: 'pdf-result', role: 'status' });

  const { el, message, save } = dialogHelper(
    app,
    'Encrypt PDF',
    [hint('Protect a PDF with AES-256 encryption and optional permissions. Processing runs locally on your device.'), picker, list, add, formArea, result],
    'Encrypt & save PDF',
    async (progress) => {
      if (!entry || entry.isEncrypted) return false;
      const check = validateEncryptOptions({
        userPassword: userPw.input.value,
        confirmPassword: confirmPw.input.value,
        ownerPassword: ownerPw.input.value,
        confirmOwnerPassword: confirmOwnerPw.input.value,
      });
      if (!check.ok) {
        message.textContent = check.error;
        return false;
      }
      progress('Encrypting…');
      const encrypted = await encryptPdfBytes(entry.bytes, {
        userPassword: userPw.input.value,
        ownerPassword: ownerPw.input.value,
        print: printSel.value,
        modify: modifySel.value,
        extract: extractChk.checked ? 'y' : 'n',
      });
      const outName = outputCryptoName(entry.name, 'encrypted');
      downloadBlob(pdfBlob(encrypted), outName);
      toast('Saved encrypted PDF: ' + outName);
      return true;
    },
    540,
  );

  const overlay = el.parentElement;

  function draw() {
    list.replaceChildren();
    result.replaceChildren();
    message.textContent = '';
    const empty = !entry;
    add.hidden = !empty;
    add.replaceChildren(
      h('span', { html: icon('folder') }),
      h('strong', {}, 'Choose a PDF'),
      h('small', {}, 'or drop a file here'),
    );
    formArea.hidden = empty || entry.isEncrypted;
    save.disabled = busy || empty || entry.isEncrypted;
    if (empty) return;
    list.append(h('div', { class: 'pdf-row' },
      h('img', { src: formatIconUrl('pdf'), alt: '', width: 30, height: 30 }),
      h('div', {},
        h('strong', { title: entry.name }, entry.name),
        hint(entry.isEncrypted ? 'Already password-protected' : `${entry.count} ${entry.count === 1 ? 'page' : 'pages'}`),
      ),
      change,
    ));
    if (entry.isEncrypted) {
      message.replaceChildren(
        h('span', {}, 'This PDF is already encrypted. '),
        onSwitchToDecrypt ? h('button', {
          type: 'button',
          class: 'pdf-inline-link',
          onclick: () => {
            const file = entry.file;
            overlay.remove();
            onSwitchToDecrypt(file);
          },
        }, 'Open in Decrypt PDF') : null,
      );
      return;
    }
    result.append(
      h('strong', {}, 'AES-256 encryption'),
      hint('Your original file stays unchanged. Keep your password safe — it cannot be recovered.'),
    );
  }

  async function accept(files) {
    if (busy || el.inert || !files.length) return;
    if (files.length !== 1) {
      message.textContent = 'Choose just one PDF to encrypt.';
      return;
    }
    busy = true;
    save.disabled = add.disabled = true;
    message.textContent = 'Checking ' + files[0].name + '…';
    try {
      const next = await readPdfEntry(files[0]);
      if (!el.isConnected) return;
      entry = next;
      draw();
      if (!entry.isEncrypted) userPw.input.focus({ preventScroll: true });
    } catch (error) {
      message.textContent = error.message;
    } finally {
      busy = false;
      add.disabled = false;
      save.disabled = !entry || entry.isEncrypted;
    }
  }

  for (const inp of [userPw.input, confirmPw.input, ownerPw.input, confirmOwnerPw.input]) {
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !save.disabled) {
        e.preventDefault();
        save.click();
      }
    });
  }

  picker.onchange = () => { void accept([...picker.files]); picker.value = ''; };
  for (const event of ['dragenter', 'dragover', 'drop']) {
    overlay.addEventListener(event, (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (event === 'drop') void accept([...e.dataTransfer.files]);
    });
  }
  draw();
}

export function showDecryptDialog(app, dialogHelper, preloadedFile = null) {
  let entry = null;
  let ownerOnly = false;
  let busy = false;
  const picker = h('input', { hidden: true, type: 'file', accept: '.pdf,application/pdf' });
  const add = h('button', { type: 'button', class: 'pdf-choose empty', onclick: () => picker.click() });
  const list = h('div', { class: 'pdf-inputs' });
  const change = h('button', { type: 'button', class: 'pdf-change', onclick: () => picker.click() }, 'Change file');
  const pw = passwordField('Enter open or permissions password', 'PDF password');
  const pwWrap = h('div', { class: 'pdf-options' }, field('Password', pw.wrap));
  const result = h('div', { class: 'pdf-result', role: 'status' });

  const { el, message, save } = dialogHelper(
    app,
    'Decrypt PDF',
    [hint('Remove password protection and permission restrictions from a PDF. Supports AES-256, AES-128, and RC4 locally.'), picker, list, add, pwWrap, result],
    'Decrypt & save PDF',
    async (progress) => {
      if (!entry || !entry.isEncrypted) return false;
      if (!ownerOnly && !pw.input.value) {
        message.textContent = 'Enter the password to decrypt this PDF.';
        pw.input.focus();
        return false;
      }
      progress('Decrypting…');
      try {
        const decrypted = await decryptPdfBytes(entry.bytes, ownerOnly ? '' : pw.input.value);
        const outName = outputCryptoName(entry.name, 'decrypted');
        downloadBlob(pdfBlob(decrypted), outName);
        toast('Saved decrypted PDF: ' + outName);
        return true;
      } catch (error) {
        message.textContent = error.message;
        if (!ownerOnly) {
          pw.input.focus();
          pw.input.select();
        }
        return false;
      }
    },
    520,
  );

  const overlay = el.parentElement;

  function draw() {
    list.replaceChildren();
    result.replaceChildren();
    message.textContent = '';
    const empty = !entry;
    add.hidden = !empty;
    add.replaceChildren(
      h('span', { html: icon('folder') }),
      h('strong', {}, 'Choose a protected PDF'),
      h('small', {}, 'or drop a file here'),
    );
    pwWrap.hidden = empty || !entry.isEncrypted || ownerOnly;
    save.disabled = busy || empty || !entry.isEncrypted;
    if (empty) return;
    list.append(h('div', { class: 'pdf-row' },
      h('img', { src: formatIconUrl('pdf'), alt: '', width: 30, height: 30 }),
      h('div', {},
        h('strong', { title: entry.name }, entry.name),
        hint(!entry.isEncrypted ? 'Not encrypted' : ownerOnly ? 'Permission restrictions only' : 'Password-protected PDF'),
      ),
      change,
    ));
    if (!entry.isEncrypted) {
      message.textContent = 'This PDF is not password-protected.';
      return;
    }
    if (ownerOnly) {
      result.append(
        h('strong', {}, 'Ready to unlock'),
        hint('This PDF has permission restrictions without an open password. Click below to remove them.'),
      );
    } else {
      result.append(hint('Your original file stays unchanged. Processing runs locally in your browser.'));
    }
  }

  async function accept(files) {
    if (busy || el.inert || !files.length) return;
    if (files.length !== 1) {
      message.textContent = 'Choose just one PDF to decrypt.';
      return;
    }
    busy = true;
    save.disabled = add.disabled = true;
    ownerOnly = false;
    pw.input.value = '';
    message.textContent = 'Checking ' + files[0].name + '…';
    try {
      const next = await readPdfEntry(files[0]);
      if (!el.isConnected) return;
      if (next.isEncrypted) {
        const probe = await runQpdfJob(buildDecryptJob(''), next.bytes);
        if (!el.isConnected) return;
        ownerOnly = (probe.code === 0 || probe.code === 3) && !!probe.out?.byteLength;
      }
      entry = next;
      draw();
      if (entry.isEncrypted && !ownerOnly) pw.input.focus({ preventScroll: true });
    } catch (error) {
      message.textContent = error.message;
    } finally {
      busy = false;
      add.disabled = false;
      save.disabled = !entry || !entry.isEncrypted;
    }
  }

  pw.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !save.disabled) {
      e.preventDefault();
      save.click();
    }
  });

  picker.onchange = () => { void accept([...picker.files]); picker.value = ''; };
  for (const event of ['dragenter', 'dragover', 'drop']) {
    overlay.addEventListener(event, (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (event === 'drop') void accept([...e.dataTransfer.files]);
    });
  }
  draw();
  if (preloadedFile) void accept([preloadedFile]);
}

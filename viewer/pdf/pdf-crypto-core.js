// Pure helpers for PDF encryption/decryption jobs and validation (Node-testable).

export function outputCryptoName(filename, suffix) {
  const raw = String(filename || 'document.pdf');
  const base = raw.replace(/\.pdf$/i, '') || 'document';
  return `${base}-${suffix}.pdf`;
}

export function validateEncryptOptions({ userPassword = '', confirmPassword = '', ownerPassword = '', confirmOwnerPassword = '' } = {}) {
  const hasUser = userPassword.length > 0;
  const hasOwner = ownerPassword.length > 0;
  if (!hasUser && !hasOwner) {
    return { ok: false, error: 'Enter an open password or set a permissions password under Advanced options.' };
  }
  if (userPassword !== confirmPassword) {
    return { ok: false, error: 'The open passwords do not match.' };
  }
  if (confirmOwnerPassword !== undefined && confirmOwnerPassword !== null && ownerPassword !== confirmOwnerPassword) {
    return { ok: false, error: 'The permissions passwords do not match.' };
  }
  return { ok: true, error: '' };
}

export function buildEncryptJob({
  userPassword = '',
  ownerPassword = '',
  print = 'full',
  modify = 'all',
  extract = 'y',
} = {}) {
  const effectiveOwner = ownerPassword || userPassword;
  const safePrint = ['full', 'low', 'none'].includes(print) ? print : 'full';
  const safeModify = ['all', 'annotate', 'none'].includes(modify) ? modify : 'all';
  const safeExtract = extract === 'n' ? 'n' : 'y';
  return {
    inputFile: '/in.pdf',
    outputFile: '/out.pdf',
    encrypt: {
      userPassword,
      ownerPassword: effectiveOwner,
      '256bit': {
        print: safePrint,
        modify: safeModify,
        extract: safeExtract,
      },
    },
  };
}

export function buildDecryptJob(password = '') {
  const job = {
    inputFile: '/in.pdf',
    outputFile: '/out.pdf',
    decrypt: '',
  };
  if (password) job.password = String(password);
  return job;
}

export function interpretDecryptFailure(code, errors = []) {
  const text = errors.join('\n');
  if (/invalid password/i.test(text) || (code === 2 && !text.trim())) {
    return 'Incorrect password. Check the password and try again.';
  }
  if (/not encrypted/i.test(text)) {
    return 'This PDF is not password-protected.';
  }
  const detail = errors.map(line => line.replace(/^this\.program:\s*/i, '').trim()).filter(Boolean).pop();
  return detail ? `Could not decrypt PDF: ${detail}` : 'Could not decrypt this PDF.';
}

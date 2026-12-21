import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  outputCryptoName,
  validateEncryptOptions,
  buildEncryptJob,
  buildDecryptJob,
  interpretDecryptFailure,
} from './pdf-crypto-core.js';

const require = createRequire(import.meta.url);
const PDFLib = require('../../lib/pdf-lib.min.js');
const createQpdf = require('../../lib/qpdf/qpdf.js');
const qpdfDir = path.resolve('lib/qpdf');

async function runJob(job, bytes) {
  const errors = [];
  const qpdf = await createQpdf({
    locateFile: (file) => path.join(qpdfDir, file),
    noInitialRun: true,
    print: () => {},
    printErr: (line) => errors.push(String(line)),
  });
  qpdf.FS.writeFile('/in.pdf', new Uint8Array(bytes));
  qpdf.FS.writeFile('/job.json', JSON.stringify(job));
  let code = 0;
  try {
    code = qpdf.callMain(['--job-json-file=/job.json']);
  } catch (err) {
    if (typeof err?.status === 'number') code = err.status;
    else throw err;
  }
  let out = null;
  try {
    out = qpdf.FS.readFile('/out.pdf');
  } catch { /* no output written */ }
  return { code, errors, out };
}

test('outputCryptoName strips .pdf suffix case-insensitively', () => {
  assert.equal(outputCryptoName('report.pdf', 'encrypted'), 'report-encrypted.pdf');
  assert.equal(outputCryptoName('SCAN.PDF', 'decrypted'), 'SCAN-decrypted.pdf');
  assert.equal(outputCryptoName('notes', 'encrypted'), 'notes-encrypted.pdf');
});

test('validateEncryptOptions requires a password and matching confirmations', () => {
  assert.equal(validateEncryptOptions({}).ok, false);
  assert.equal(validateEncryptOptions({ userPassword: 'a', confirmPassword: 'b' }).ok, false);
  assert.equal(validateEncryptOptions({ ownerPassword: 'a', confirmOwnerPassword: 'b' }).ok, false);
  assert.equal(validateEncryptOptions({ userPassword: 'secret', confirmPassword: 'secret' }).ok, true);
  assert.equal(validateEncryptOptions({ ownerPassword: 'admin', confirmOwnerPassword: 'admin' }).ok, true);
});

test('buildEncryptJob configures AES-256 and permissions safely', () => {
  const job = buildEncryptJob({ userPassword: 'u1', print: 'low', modify: 'annotate', extract: 'n' });
  assert.equal(job.encrypt.userPassword, 'u1');
  assert.equal(job.encrypt.ownerPassword, 'u1');
  assert.deepEqual(job.encrypt['256bit'], { print: 'low', modify: 'annotate', extract: 'n' });
});

test('buildDecryptJob omits password when empty', () => {
  assert.deepEqual(buildDecryptJob(''), { inputFile: '/in.pdf', outputFile: '/out.pdf', decrypt: '' });
  assert.deepEqual(buildDecryptJob('pw'), { inputFile: '/in.pdf', outputFile: '/out.pdf', decrypt: '', password: 'pw' });
});

test('interpretDecryptFailure maps invalid password errors cleanly', () => {
  assert.match(interpretDecryptFailure(2, ['this.program: /in.pdf: invalid password']), /Incorrect password/);
  assert.match(interpretDecryptFailure(2, []), /Incorrect password/);
});

test('qpdf-wasm AES-256 encrypt/decrypt roundtrip handles special passwords', async () => {
  const doc = await PDFLib.PDFDocument.create();
  doc.addPage([300, 400]).drawText('Secret Kodabra Page');
  const plain = await doc.save();

  const pw = '-p@ss! word#1';
  const enc = await runJob(buildEncryptJob({ userPassword: pw, print: 'none', modify: 'none', extract: 'n' }), plain);
  assert.equal(enc.code, 0);
  assert.ok(enc.out?.length > 0);

  const encDoc = await PDFLib.PDFDocument.load(enc.out, { ignoreEncryption: true });
  assert.equal(encDoc.isEncrypted, true);

  const wrong = await runJob(buildDecryptJob('wrong-pw'), enc.out);
  assert.equal(wrong.code, 2);
  assert.equal(wrong.out, null);

  const dec = await runJob(buildDecryptJob(pw), enc.out);
  assert.equal(dec.code, 0);
  assert.ok(dec.out?.length > 0);

  const decDoc = await PDFLib.PDFDocument.load(dec.out);
  assert.equal(decDoc.isEncrypted, false);
  assert.equal(decDoc.getPageCount(), 1);
});

test('qpdf-wasm unlocks owner-only restricted PDF without a user password', async () => {
  const doc = await PDFLib.PDFDocument.create();
  doc.addPage([200, 200]).drawText('Restricted');
  const plain = await doc.save();

  const enc = await runJob(buildEncryptJob({ userPassword: '', ownerPassword: '-owner-secret', print: 'low', extract: 'n' }), plain);
  assert.equal(enc.code, 0);

  const encDoc = await PDFLib.PDFDocument.load(enc.out, { ignoreEncryption: true });
  assert.equal(encDoc.isEncrypted, true);

  const dec = await runJob(buildDecryptJob(''), enc.out);
  assert.equal(dec.code, 0);
  const decDoc = await PDFLib.PDFDocument.load(dec.out);
  assert.equal(decDoc.isEncrypted, false);
  assert.equal(decDoc.getPageCount(), 1);
});

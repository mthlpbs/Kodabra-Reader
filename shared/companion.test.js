import test from 'node:test';
import assert from 'node:assert/strict';
import { downloadCompanion, probeCompanion } from './companion.js';

test('setup uses an ordinary ZIP download and rejects missing or damaged archives', async t => {
  const original = { chrome: globalThis.chrome, document: globalThis.document };
  t.after(() => Object.assign(globalThis, original));
  globalThis.chrome = { runtime: { getURL: path => path } };
  const link = { click: t.mock.fn(), remove: t.mock.fn() };
  globalThis.document = { createElement: () => link, body: { append() {} } };
  let response = new Response('PK\x03\x04test');
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, 'windows-shell/dist/KodabraReader-Setup.zip');
    return response;
  });
  t.mock.method(globalThis, 'setTimeout', fn => fn());
  await downloadCompanion();
  assert.equal(link.download, 'KodabraReader-Setup.zip');
  assert.match(link.href, /^blob:/);
  assert.equal(link.remove.mock.callCount(), 1);
  response = new Response('missing', {status:404});
  await assert.rejects(downloadCompanion(), /missing/);
  response = new Response('invalid');
  await assert.rejects(downloadCompanion(), /damaged/);
  assert.equal(link.click.mock.callCount(), 1);
});

test('blocked companion access is distinct from a missing installation and can be retried', async t => {
  const original = globalThis.chrome;
  t.after(() => { globalThis.chrome = original; });
  const runtime = {
    lastError: { message: 'Access to the specified native messaging host is forbidden.' },
    sendNativeMessage(_host, _request, callback) { callback({installed:true}); },
  };
  globalThis.chrome = { runtime, storage: {} };
  await assert.rejects(probeCompanion(), /access is blocked/);
  runtime.lastError = { message: 'Specified native messaging host not found.' };
  assert.deepEqual(await probeCompanion(), {});
  runtime.lastError = undefined;
  assert.equal((await probeCompanion()).installed, true);
});

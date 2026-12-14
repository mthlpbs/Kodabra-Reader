import test from 'node:test';
import assert from 'node:assert/strict';
import { onlineRules, onlineRuleIds } from './online-files.js';
import { DEFAULTS, getSettings } from './settings.js';
import { SUPPORTED_EXT_MAP } from './folder-filter.js';

const viewer = 'chrome-extension://example/viewer/viewer.html';
const rules = onlineRules(viewer, true);
const matches = (rule, path) => new RegExp(rule.condition.regexFilter, 'i').test(path);

test('automatic web opening defaults on and preserves an earlier opt-out', async t => {
  const previous = globalThis.chrome;
  t.after(() => { globalThis.chrome = previous; });
  let settings;
  const store = { async get() { return { settings }; }, async set(data) { settings = data.settings; } };
  globalThis.chrome = { storage: { local: store, sync: store } };
  assert.equal(DEFAULTS.autoOpenOnline, true);
  assert.equal((await getSettings()).autoOpenOnline, true);
  settings = { autoOpenPdf: false };
  assert.equal((await getSettings()).autoOpenOnline, false);
  settings = { autoOpenPdf: false, autoOpenOnline: true };
  assert.equal((await getSettings()).autoOpenOnline, true);
});

test('online redirection only applies to top-level web GETs', () => {
  assert.deepEqual(rules.map(rule => rule.id), onlineRuleIds);
  for (const rule of rules) {
    assert.deepEqual(rule.condition.resourceTypes, ['main_frame']);
    assert.deepEqual(rule.condition.requestMethods, ['get']);
    assert.equal(matches(rule, 'file:///D:/read.epub'), false);
    assert.equal(matches(rule, viewer), false);
    assert.ok(rule.condition.excludedResponseHeaders[0].values.includes('text/html*'));
  }
  for (const ext of [...Object.keys(SUPPORTED_EXT_MAP), 'fb2.zip']) {
    const url = 'https://example.org/books/Test.' + ext.toUpperCase() + '?id=2&file=a%20b';
    assert.ok(matches(ext === 'pdf' ? rules[1] : rules[0], url), ext);
  }
  for (const url of ['https://site.test/path?file=a.txt', 'https://site.test/abc.md/info', 'https://site.txt/']) {
    assert.equal(matches(rules[0], url), false);
  }
  assert.ok(rules.slice(1).every(rule => rule.condition.responseHeaders));
});

test('older browsers keep inline text and PDF routing in the content script', () => {
  const [binary] = onlineRules(viewer, false);
  assert.ok(matches(binary, 'https://example.org/comic.cbz'));
  for (const ext of ['pdf', 'txt', 'md']) assert.equal(matches(binary, 'https://example.org/book.' + ext), false);
  assert.equal(binary.condition.excludedResponseHeaders, undefined);
});

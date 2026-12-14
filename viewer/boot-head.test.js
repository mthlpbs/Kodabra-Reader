import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const BOOT_HEAD_SRC = fs.readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'boot-head.js'), 'utf8');

test('Adaptive follows the system for controls and keeps paper white despite a cached Black theme', () => {
  const storage = { 'kodabra:theme': 'black', 'kodabra:pageTheme': 'adaptive' };
  assert.equal(runBootHead({ storage, dark: true }).dataset.theme, 'dark');
  assert.equal(runBootHead({ storage, dark: true }).dataset.page, 'light');
  assert.equal(runBootHead({ storage, dark: false }).dataset.theme, 'light');
  assert.equal(runBootHead({ storage, dark: false }).dataset.page, 'light');
  storage['kodabra:pageTheme'] = 'black';
  assert.equal(runBootHead({ storage }).dataset.page, 'black');
  assert.equal(runBootHead({ storage, embedded: true, search: '?theme=black&pageTheme=sepia' }).dataset.page, 'sepia');
});

function runBootHead({ search = '', storage = {}, embedded = false, dark = false } = {}) {
  const store = new Map(Object.entries(storage));
  const appended = [];
  const document = {
    title: '',
    documentElement: { dataset: {} },
    head: {
      appendChild(el) {
        appended.push(el);
        return el;
      },
    },
    createElement(tag) {
      return { tagName: tag.toUpperCase() };
    },
  };
  const localStorage = {
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(k, String(v));
    },
  };
  const window = { matchMedia: () => ({ matches: dark }) };
  window.top = embedded ? {} : window;
  const sandbox = {
    window,
    document,
    location: { search, pathname: '/viewer/viewer.html', hash: '' },
    history: { replaceState(_state, _title, path) { sandbox.location.search = new URL(path, 'https://example.org').search; } },
    localStorage,
    URLSearchParams,
  };
  vm.runInNewContext(BOOT_HEAD_SRC, sandbox);
  return {
    search: sandbox.location.search,
    dataset: document.documentElement.dataset,
    title: document.title,
    favicon: appended.find((el) => el.id === 'favicon') || null,
  };
}

test('boot-head restores saved theme and pageTheme and defaults invalid values', () => {
  const darkSepia = runBootHead({
    storage: { 'kodabra:theme': 'dark', 'kodabra:pageTheme': 'sepia' },
  });
  assert.equal(darkSepia.dataset.theme, 'dark');
  assert.equal(darkSepia.dataset.pageChoice, 'sepia');
  assert.equal(darkSepia.dataset.page, 'sepia');

  const adaptiveParchment = runBootHead({
    storage: { 'kodabra:theme': 'parchment', 'kodabra:pageTheme': 'adaptive' },
  });
  assert.equal(adaptiveParchment.dataset.theme, 'light');
  assert.equal(adaptiveParchment.dataset.pageChoice, 'adaptive');
  assert.equal(adaptiveParchment.dataset.page, 'light');
  const firstRun = runBootHead({ dark: true });
  assert.equal(firstRun.dataset.theme, 'dark');
  assert.equal(firstRun.dataset.page, 'light');

  const invalid = runBootHead({
    storage: { 'kodabra:theme': 'neon', 'kodabra:pageTheme': 'bogus' },
  });
  assert.equal(invalid.dataset.theme, 'light');
  assert.equal(invalid.dataset.pageChoice, 'adaptive');
  assert.equal(invalid.dataset.page, 'light');
});

test('embedded files use the host theme before partitioned storage is available', () => {
  const options = { search: '?file=https%3A%2F%2Fexample.com%2Fdoc.pdf&theme=parchment&pageTheme=light' };
  const embedded = runBootHead({ ...options, embedded: true });
  assert.equal(embedded.dataset.theme, 'parchment');
  assert.equal(embedded.dataset.page, 'light');
  assert.equal(runBootHead(options).dataset.theme, 'light');
  assert.equal(runBootHead({ search: '?theme=bad', embedded: true }).dataset.theme, 'light');
});

test('boot-head resolves format icon from file, src fallback, cached fmt, and Home default', () => {
  const epub = runBootHead({
    search: '?file=file%3A%2F%2F%2FC%3A%2FBooks%2FTest%2520Book.epub&id=abc',
  });
  assert.equal(epub.favicon?.href, '../icons/formats/epub.png');

  const mdViaSrc = runBootHead({
    search: '?file=http%3A%2F%2F127.0.0.1%3A9999%2Fkodabra-file%2Ftok&src=file%3A%2F%2F%2FC%3A%2FNotes%2FREADME.markdown',
  });
  assert.equal(mdViaSrc.favicon?.href, '../icons/formats/md.png');

  const fb2Zip = runBootHead({
    search: '?file=file%3A%2F%2F%2FC%3A%2FBooks%2Fstory.fb2.zip',
  });
  assert.equal(fb2Zip.favicon?.href, '../icons/formats/fb2.png');

  const cachedFmt = runBootHead({
    search: '?id=book123',
    storage: { 'kodabra:fmt:book123': 'cbz' },
  });
  assert.equal(cachedFmt.favicon?.href, '../icons/formats/cbz.png');

  const home = runBootHead({ search: '' });
  assert.equal(home.favicon?.href, '../icons/icon128.png');
});

test('boot-head sets early document.title from cached title, decoded src/file filename, or Home default', () => {
  const fromCache = runBootHead({
    search: '?file=file%3A%2F%2F%2FC%3A%2Fnote.md&id=md1',
    storage: { 'kodabra:title:md1': 'Design Notes', 'kodabra:fmt:md1': 'md' },
  });
  assert.equal(fromCache.title, 'Design Notes — Kodabra');

  const fromSrc = runBootHead({
    search: '?file=http%3A%2F%2F127.0.0.1%3A1234%2Fblob&src=file%3A%2F%2F%2FC%3A%2FBooks%2FMy%2520Guide.epub',
  });
  assert.equal(fromSrc.title, 'My Guide.epub — Kodabra');

  const fromFile = runBootHead({
    search: '?file=https%3A%2F%2Fexample.com%2Fdocs%2Fspec.md%3Fraw%3D1',
  });
  assert.equal(fromFile.title, 'spec.md — Kodabra');

  const fromPath = runBootHead({
    search: '?path=Books%2FRobert%20Sedgewick%2FAlgorithms.epub&id=abc',
  });
  assert.equal(fromPath.favicon?.href, '../icons/formats/epub.png');
  assert.equal(fromPath.title, 'Algorithms.epub — Kodabra');

  const home = runBootHead({ search: '' });
  assert.equal(home.title, 'Kodabra Reader');
});

test('web redirects treat nested query fields as part of the source URL', () => {
  const source = 'https://example.org/A%20book.EPUB?x=a+b&src=test&id=5&theme=dark';
  const result = runBootHead({ search: '?online=' + source });
  assert.deepEqual([...new URLSearchParams(result.search)], [['file', source]]);
  assert.equal(result.dataset.openingDocument, 'true');
});

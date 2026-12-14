import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveReaderTheme, linkedSettings, initializeBrowserColors, getSettings, setSettings } from './settings.js';

test('fresh browser ignores synced Black, restores other preferences and keeps local colors', async t => {
  const previous = globalThis.chrome;
  t.after(() => { globalThis.chrome = previous; });
  const store = data => ({
    get: async () => ({ ...data }),
    set: async values => Object.assign(data, values),
  });
  const sync = { settings: { savedAt: 1, theme: 'black', pageTheme: 'black', syncThemeWithPage: true, targetLang: 'si' } };
  globalThis.chrome = { storage: { local: store({}), sync: store(sync) } };
  await getSettings(); // Service worker may reconcile before onInstalled.
  await initializeBrowserColors();
  const initial = await getSettings();
  assert.equal(initial.pageTheme, 'adaptive');
  assert.equal(effectiveReaderTheme(initial, true), 'dark');
  assert.equal(effectiveReaderTheme(initial, false), 'light');
  const manual = linkedSettings(initial, { theme: 'sepia' });
  assert.equal(effectiveReaderTheme(manual, true), 'sepia');
  assert.equal(manual.pageTheme, 'light');
  assert.equal(initial.theme, 'light');
  assert.equal(initial.targetLang, 'si');
  await setSettings({ pageTheme: 'sepia', syncThemeWithPage: true });
  sync.settings = { ...sync.settings, savedAt: Date.now() + 100, theme: 'black', pageTheme: 'black' };
  assert.equal((await getSettings()).pageTheme, 'sepia');
  assert.equal((await getSettings()).theme, 'sepia');
});

const linked = { theme: 'parchment', pageTheme: 'adaptive', syncThemeWithPage: true };

test('recover older Parchment settings and update linked colors from either control', () => {
  for (const pageTheme of ['adaptive', 'light']) {
    const saved = linkedSettings({ ...linked, pageTheme });
    assert.equal(saved.pageTheme, 'parchment');
    assert.equal(effectiveReaderTheme(saved, false), 'parchment');
    assert.equal(linkedSettings(saved, { theme: 'dark' }).pageTheme, 'dark');
    assert.equal(linkedSettings(saved, { pageTheme: 'light' }).theme, 'light');
  }
});

test('explicit Adaptive follows system changes and remains adaptive on reload', () => {
  const settings = linkedSettings(linkedSettings(linked, { pageTheme: 'adaptive' }));
  assert.equal(settings.pageTheme, 'adaptive');
  assert.equal(effectiveReaderTheme(settings, true), 'dark');
  assert.equal(effectiveReaderTheme(settings, false), 'light');
});

test('unlinked colors remain independent', () => {
  const settings = linkedSettings({ ...linked, syncThemeWithPage: false }, { pageTheme: 'black' });
  assert.equal(effectiveReaderTheme(settings, true), 'parchment');
  assert.equal(linkedSettings(settings, { theme: 'sepia' }).pageTheme, 'black');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveReaderTheme, linkedSettings } from './settings.js';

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

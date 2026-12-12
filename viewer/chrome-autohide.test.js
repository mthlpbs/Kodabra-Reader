import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AUTO_HIDE,
  normalizeFormatKey,
  formatSupportsProgressBar,
  getAutoHideForFormat,
  setAutoHideForFormat,
  autoHideMenuItems,
} from './chrome-autohide.js';

test('normalizeFormatKey trims, lowercases, and normalizes markdown/leading dots', () => {
  assert.equal(normalizeFormatKey('PDF'), 'pdf');
  assert.equal(normalizeFormatKey('.Epub '), 'epub');
  assert.equal(normalizeFormatKey('markdown'), 'md');
  assert.equal(normalizeFormatKey(''), '');
});

test('formatSupportsProgressBar only enables progress-bar auto-hide on comic and markdown formats', () => {
  assert.equal(formatSupportsProgressBar('cbz'), true);
  assert.equal(formatSupportsProgressBar('cbr'), true);
  assert.equal(formatSupportsProgressBar('md'), true);
  assert.equal(formatSupportsProgressBar('pdf'), false);
  assert.equal(formatSupportsProgressBar('epub'), false);
  assert.equal(formatSupportsProgressBar('mobi'), false);
});

test('getAutoHideForFormat defaults both toggles to false', () => {
  assert.deepEqual(DEFAULT_AUTO_HIDE, { header: false, progress: false });
  assert.deepEqual(getAutoHideForFormat({}, 'epub'), { header: false, progress: false });
  assert.deepEqual(getAutoHideForFormat(null, 'pdf'), { header: false, progress: false });
});

test('setAutoHideForFormat keeps formats independent and prunes default false entries', () => {
  let map = setAutoHideForFormat({}, 'pdf', 'header', true);
  assert.deepEqual(getAutoHideForFormat(map, 'pdf'), { header: true, progress: false });
  assert.deepEqual(getAutoHideForFormat(map, 'epub'), { header: false, progress: false });

  map = setAutoHideForFormat(map, 'epub', 'progress', true);
  assert.deepEqual(getAutoHideForFormat(map, 'pdf'), { header: true, progress: false });
  assert.deepEqual(getAutoHideForFormat(map, 'epub'), { header: false, progress: true });

  map = setAutoHideForFormat(map, 'pdf', 'header', false);
  assert.equal('pdf' in map, false);
  assert.deepEqual(getAutoHideForFormat(map, 'epub'), { header: false, progress: true });
});

test('autoHideMenuItems includes both toggles for cbz/cbr/md and only header toggle for epub/pdf', () => {
  const toggled = [];
  const cbzItems = autoHideMenuItems('cbz', {
    getState: () => ({ header: true, progress: false }),
    onToggle: (part, on, fmt) => toggled.push({ part, on, fmt }),
  });
  assert.equal(cbzItems.length, 2);
  assert.equal(cbzItems[0].icon, 'eye');
  assert.equal(cbzItems[0].label, 'Auto-hide header');
  assert.equal(cbzItems[0].on, true);
  assert.equal(cbzItems[0].stay, true);
  assert.equal(cbzItems[1].label, 'Auto-hide progress bar');
  assert.equal(cbzItems[1].on, false);

  cbzItems[0].run(false);
  cbzItems[1].run(true);
  assert.deepEqual(toggled, [
    { part: 'header', on: false, fmt: 'cbz' },
    { part: 'progress', on: true, fmt: 'cbz' },
  ]);

  const pdfItems = autoHideMenuItems('pdf', { getState: () => ({ header: false, progress: true }) });
  assert.equal(pdfItems.length, 1);
  assert.equal(pdfItems[0].label, 'Auto-hide header');

  const epubItems = autoHideMenuItems('epub', { getState: () => ({ header: true, progress: false }) });
  assert.equal(epubItems.length, 1);
  assert.equal(epubItems[0].label, 'Auto-hide header');
  assert.equal(epubItems[0].on, true);
});

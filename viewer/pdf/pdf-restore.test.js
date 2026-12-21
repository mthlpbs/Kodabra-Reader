import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PAPERO_DEFAULTS,
  normalizeRestoreOptions,
  fitWorkingSize,
  restoredFileName,
  clampZoom,
  parseCustomZoom,
  normalizeCrop,
  hasActiveCrop,
  hasManualOverride,
} from './pdf-restore-core.js';

test('normalizeRestoreOptions applies defaults and clamps numeric controls', () => {
  assert.deepEqual(normalizeRestoreOptions(), PAPERO_DEFAULTS);
  const adjusted = normalizeRestoreOptions({
    straighten: false,
    contrast: 150,
    deyellow: -20,
    sharpen: 44.6,
    strength: 'bad',
  });
  assert.equal(adjusted.straighten, false);
  assert.equal(adjusted.center, true);
  assert.equal(adjusted.contrast, 100);
  assert.equal(adjusted.deyellow, 0);
  assert.equal(adjusted.sharpen, 45);
  assert.equal(adjusted.strength, PAPERO_DEFAULTS.strength);
});

test('fitWorkingSize caps the long edge while preserving aspect ratio', () => {
  assert.deepEqual(fitWorkingSize(1000, 800, 2048), { width: 1000, height: 800, scale: 1 });
  const scaled = fitWorkingSize(4000, 2000, 2000);
  assert.equal(scaled.width, 2000);
  assert.equal(scaled.height, 1000);
  assert.equal(scaled.scale, 0.5);
  assert.throws(() => fitWorkingSize(0, 100));
});

test('restoredFileName builds PDF and PNG output names', () => {
  assert.equal(restoredFileName('book.pdf', 'pdf'), 'book-restored.pdf');
  assert.equal(restoredFileName('photo.JPEG', 'png'), 'photo-restored.png');
  assert.equal(restoredFileName('page.webp', 'pdf'), 'page-restored.pdf');
});

test('clampZoom bounds zoom between 0.25 and 5', () => {
  assert.equal(clampZoom(0.1), 0.25);
  assert.equal(clampZoom(0.5), 0.5);
  assert.equal(clampZoom(2.5), 2.5);
  assert.equal(clampZoom(10), 5);
  assert.equal(clampZoom('bad'), 1);
});

test('parseCustomZoom accepts percentages and scale factors', () => {
  assert.equal(parseCustomZoom('135'), 1.35);
  assert.equal(parseCustomZoom('135%'), 1.35);
  assert.equal(parseCustomZoom('72.5%'), 0.725);
  assert.equal(parseCustomZoom('1.5'), 1.5);
  assert.equal(parseCustomZoom('5%'), 0.25);
  assert.equal(parseCustomZoom('900%'), 5);
  assert.equal(parseCustomZoom(''), null);
  assert.equal(parseCustomZoom('abc'), null);
  assert.equal(parseCustomZoom('-50'), null);
  assert.equal(parseCustomZoom('0'), null);
});

test('normalizeCrop and hasActiveCrop validate and collapse full-frame rects', () => {
  assert.equal(normalizeCrop(null), null);
  assert.equal(normalizeCrop({ x: 0, y: 0, w: 1, h: 1 }), null);
  assert.equal(normalizeCrop({ x: 0.001, y: 0.001, w: 0.998, h: 0.998 }), null);
  assert.equal(hasActiveCrop({ x: 0, y: 0, w: 1, h: 1 }), false);
  const c = normalizeCrop({ x: 0.1, y: 0.2, w: 0.5, h: 0.6 });
  assert.deepEqual(c, { x: 0.1, y: 0.2, w: 0.5, h: 0.6 });
  assert.equal(hasActiveCrop(c), true);
  const clamped = normalizeCrop({ x: -0.2, y: 0.98, w: 2, h: 0.01 });
  assert.equal(clamped.x, 0);
  assert.equal(clamped.y, 0.95);
  assert.equal(clamped.w, 1);
  assert.equal(clamped.h, 0.05);
});

test('hasManualOverride detects angle, shift, or active crop', () => {
  assert.equal(hasManualOverride(undefined), false);
  assert.equal(hasManualOverride({}), false);
  assert.equal(hasManualOverride({ angle: 0, shift: 0 }), false);
  assert.equal(hasManualOverride({ angle: -0.5, shift: 0 }), true);
  assert.equal(hasManualOverride({ angle: 0, shift: 2 }), true);
  assert.equal(hasManualOverride({}, { x: 0.1, y: 0.1, w: 0.8, h: 0.8 }), true);
  assert.equal(hasManualOverride({}, { x: 0, y: 0, w: 1, h: 1 }), false);
});

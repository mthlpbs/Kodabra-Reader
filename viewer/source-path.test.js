import test from 'node:test';
import assert from 'node:assert/strict';
import { formatSourcePath } from './source-path.js';
import { canKeepLocalAddress } from '../shared/original-file-address.js';

test('formatSourcePath formats Windows, UNC, POSIX file URLs and decodes percent-encoding', () => {
  assert.equal(formatSourcePath('file:///C:/Books/My%20Novel.epub'), 'C:\\Books\\My Novel.epub');
  assert.equal(formatSourcePath('file:///e:/Projects/Comics/Issue%20%231.cbz'), 'e:\\Projects\\Comics\\Issue #1.cbz');
  assert.equal(formatSourcePath('file://nas-server/library/Sci-Fi/Dune.epub'), '\\\\nas-server\\library\\Sci-Fi\\Dune.epub');
  assert.equal(formatSourcePath('file:///Users/alice/Documents/Book%20Two.epub'), '/Users/alice/Documents/Book Two.epub');
});

test('formatSourcePath handles HTTP(S) URLs and hides empty or chrome-extension URLs', () => {
  assert.equal(formatSourcePath('https://example.org/books/Alice%20Story.epub#'), 'https://example.org/books/Alice Story.epub');
  assert.equal(formatSourcePath('http://localhost:8080/test.pdf?v=1'), 'http://localhost:8080/test.pdf?v=1');
  assert.equal(formatSourcePath('chrome-extension://abcdefg/viewer/viewer.html?id=123'), '');
  assert.equal(formatSourcePath(''), '');
  assert.equal(formatSourcePath(null), '');
});

test('preserves original local PDF and TXT addresses Chromium can render in place', () => {
  assert.equal(canKeepLocalAddress('file:///D:/Research/Final%20Report.PDF#page=4'), true);
  assert.equal(canKeepLocalAddress('file://server/share/Notes.txt'), true);
  for (const source of [
    'file:///C:/Books/archive.cbz',
    'file:///C:/Books/guide.epub',
    'file:///C:/Books/document.pdf.exe',
    'https://example.org/test.pdf',
    'chrome-extension://example/viewer.html?file=file:///C:/doc.pdf',
    null,
  ]) assert.equal(canKeepLocalAddress(source), false);
});

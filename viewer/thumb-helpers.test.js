import test from 'node:test';
import assert from 'node:assert/strict';
import { thumbCacheKey, isLandscapeDimensions, pickComicCoverName, pickEpubCoverHref } from './thumb-helpers.js';

test('thumbCacheKey generates stable keys sensitive to format, name, size, and lastModified', () => {
  const k1 = thumbCacheKey({ format: 'epub', name: 'Algorithms.epub', size: 12345, lastModified: 1700000 });
  const k2 = thumbCacheKey({ format: 'epub', name: 'Algorithms.epub', size: 12345, lastModified: 1700000 });
  const k3 = thumbCacheKey({ format: 'epub', name: 'Algorithms.epub', size: 12346, lastModified: 1700000 });
  const k4 = thumbCacheKey({ format: 'epub', name: 'Algorithms.epub', size: 12345, lastModified: 1700001 });
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
  assert.notEqual(k1, k4);
});

test('pickComicCoverName skips non-images, directories, hidden files, and __MACOSX and sorts naturally', () => {
  const picked = pickComicCoverName([
    '__MACOSX/._001.jpg',
    'chapter1/',
    'chapter1/._cover.png',
    'chapter1/ComicInfo.xml',
    'chapter1/page10.jpg',
    'chapter1/page2.webp',
    'chapter1/README.txt',
  ]);
  assert.equal(picked, 'chapter1/page2.webp');

  assert.equal(pickComicCoverName(['META-INF/', 'notes.txt', '__MACOSX/foo.jpg']), '');
});

test('pickEpubCoverHref prioritizes cover-image property, meta cover, and cover item, never chapter diagrams', () => {
  const epub3Opf = `
    <package>
      <metadata><meta name="cover" content="old-cover"/></metadata>
      <manifest>
        <item id="old-cover" href="images/old.jpg" media-type="image/jpeg"/>
        <item id="c3" href="Images/Cover3.png" media-type="image/png" properties="cover-image"/>
      </manifest>
    </package>`;
  assert.equal(pickEpubCoverHref(epub3Opf, 'OEBPS/content.opf'), 'OEBPS/Images/Cover3.png');

  const epub2Opf = `
    <package>
      <metadata><meta content="img-cov" name="cover"/></metadata>
      <manifest>
        <item id="fig1" href="figs/chart.png" media-type="image/png"/>
        <item id="img-cov" href="../cover%20art/front.jpg" media-type="image/jpeg"/>
      </manifest>
    </package>`;
  assert.equal(pickEpubCoverHref(epub2Opf, 'EPUB/opf/package.opf'), 'EPUB/cover art/front.jpg');

  const namedCoverOpf = `
    <package>
      <manifest>
        <item id="fig1" href="images/diagram1.png" media-type="image/png"/>
        <item id="book-cover" href="images/title.jpg" media-type="image/jpeg"/>
      </manifest>
    </package>`;
  assert.equal(pickEpubCoverHref(namedCoverOpf, 'content.opf'), 'images/title.jpg');

  const coverlessOpf = `
    <package>
      <manifest>
        <item id="fig1" href="images/fig1.png" media-type="image/png"/>
        <item id="fig2" href="images/diagram.svg" media-type="image/svg+xml"/>
      </manifest>
    </package>`;
  assert.equal(pickEpubCoverHref(coverlessOpf, 'OEBPS/content.opf'), '');
});

test('isLandscapeDimensions distinguishes landscape slides from portrait, square, and invalid sizes', () => {
  assert.equal(isLandscapeDimensions(960, 540), true);
  assert.equal(isLandscapeDimensions(792, 612), true);
  assert.equal(isLandscapeDimensions(612, 792), false);
  assert.equal(isLandscapeDimensions(500, 500), false);
  assert.equal(isLandscapeDimensions(520, 500), false);
  assert.equal(isLandscapeDimensions(0, 400), false);
  assert.equal(isLandscapeDimensions(400, 0), false);
  assert.equal(isLandscapeDimensions(NaN, 400), false);
  assert.equal(isLandscapeDimensions(-800, 600), false);
});

import { isRasterImageBytes, extractMobiCoverBytes, extractCbrStoredCoverBytes } from './thumb-helpers.js';

const PNG_MAGIC = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

test('extractMobiCoverBytes resolves cover image from PalmDB EXTH 201 record', () => {
  // Build minimal PalmDB with record 0 (MOBI+EXTH 201 -> offset 1) + record 1 + record 2 (PNG cover)
  const r0 = new Uint8Array(0x84 + 28);
  r0.set([0x4d, 0x4f, 0x42, 0x49], 16); // 'MOBI'
  const dv0 = new DataView(r0.buffer);
  dv0.setUint32(20, 0x84 - 16, false); // mobiLen
  dv0.setUint32(0x6c, 1, false); // firstImage = 1
  dv0.setUint32(0x80, 0x40, false); // EXTH flag
  r0.set([0x45, 0x58, 0x54, 0x48], 0x84); // 'EXTH'
  dv0.setUint32(0x84 + 4, 24, false);
  dv0.setUint32(0x84 + 8, 1, false); // count = 1
  dv0.setUint32(0x84 + 12, 201, false); // type = 201 (cover offset)
  dv0.setUint32(0x84 + 16, 12, false); // len = 12
  dv0.setUint32(0x84 + 20, 1, false); // offset = 1 -> record 2

  const r1 = new Uint8Array(16);
  const r2 = new Uint8Array([...PNG_MAGIC, 1, 2, 3]);
  const hdrLen = 78 + 3 * 8;
  const out = new Uint8Array(hdrLen + r0.length + r1.length + r2.length);
  const dv = new DataView(out.buffer);
  dv.setUint16(76, 3, false);
  dv.setUint32(78, hdrLen, false);
  dv.setUint32(86, hdrLen + r0.length, false);
  dv.setUint32(94, hdrLen + r0.length + r1.length, false);
  out.set(r0, hdrLen);
  out.set(r1, hdrLen + r0.length);
  out.set(r2, hdrLen + r0.length + r1.length);

  const cov = extractMobiCoverBytes(out);
  assert.ok(isRasterImageBytes(cov));
  assert.deepEqual(cov, r2);
});

test('extractCbrStoredCoverBytes extracts naturally-first stored image from RAR4 archive', () => {
  const mkFileBlock = (name, data) => {
    const nameBytes = new TextEncoder().encode(name);
    const headSize = 32 + nameBytes.length;
    const buf = new Uint8Array(headSize + data.length);
    const dv = new DataView(buf.buffer);
    buf[2] = 0x74;
    dv.setUint16(3, 0x8000, true);
    dv.setUint16(5, headSize, true);
    dv.setUint32(7, data.length, true);
    dv.setUint32(11, data.length, true);
    buf[25] = 0x30; // STORE
    dv.setUint16(26, nameBytes.length, true);
    buf.set(nameBytes, 32);
    buf.set(data, headSize);
    return buf;
  };
  const sig = new Uint8Array([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]);
  const img10 = new Uint8Array([...PNG_MAGIC, 10]);
  const img2 = new Uint8Array([...PNG_MAGIC, 2]);
  const b1 = mkFileBlock('page10.png', img10);
  const b2 = mkFileBlock('page2.png', img2);
  const archive = new Uint8Array(sig.length + b1.length + b2.length);
  archive.set(sig, 0);
  archive.set(b1, sig.length);
  archive.set(b2, sig.length + b1.length);

  const cov = extractCbrStoredCoverBytes(archive);
  assert.deepEqual(cov, img2);
});

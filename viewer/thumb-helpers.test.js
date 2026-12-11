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

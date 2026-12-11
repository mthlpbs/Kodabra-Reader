import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectSupportedFormat,
  isSupportedDocumentName,
  filterAndSortDirEntries,
  groupHistoryEntries,
  normalizeFolderRootUrl,
  buildFolderFileUrl,
  inferFolderRootUrl,
  candidateRootUrlsForFolderName,
  parseChromiumDirListing,
} from './folder-filter.js';

test('detectSupportedFormat and isSupportedDocumentName accept supported formats and reject unsupported files', () => {
  const expected = {
    'book.pdf': 'pdf',
    'NOVEL.EPUB': 'epub',
    'legacy.mobi': 'mobi',
    'story.prc': 'mobi',
    'kindle.azw': 'mobi',
    'ru.fb2': 'fb2',
    'archive.fb2.zip': 'fb2',
    'packed.fbz': 'fb2',
    'issue1.cbz': 'cbz',
    'issue2.cbr': 'cbr',
    'issue3.cb7': 'cbr',
    'README.md': 'md',
    'notes.markdown': 'md',
    'draft.mdown': 'md',
    'guide.mkd': 'md',
    'spec.mkdn': 'md',
    'readme.TXT': 'txt',
  };
  for (const [name, fmt] of Object.entries(expected)) {
    assert.equal(detectSupportedFormat(name), fmt);
    assert.equal(isSupportedDocumentName(name), true);
  }

  for (const unsupported of [
    'cover.jpg',
    'diagram.png',
    'report.docx',
    'setup.exe',
    'package.json',
    'bundle.zip',
    'page.html',
    '.DS_Store',
    'noextension',
    '',
  ]) {
    assert.equal(detectSupportedFormat(unsupported), '');
    assert.equal(isSupportedDocumentName(unsupported), false);
  }
});

test('filterAndSortDirEntries excludes unsupported and hidden entries, filters query, and sorts folders-first', () => {
  const raw = [
    { name: '.git', kind: 'directory' },
    { name: '.hidden.md', kind: 'file' },
    { name: 'cover.jpg', kind: 'file', size: 12000, lastModified: 500 },
    { name: 'notes.txt', kind: 'file', size: 200, lastModified: 100 },
    { name: 'Chapter 10.epub', kind: 'file', size: 5000, lastModified: 300 },
    { name: 'Chapter 2.epub', kind: 'file', size: 8000, lastModified: 200 },
    { name: 'Spec.pdf', kind: 'file', size: 1000, lastModified: 400 },
    { name: 'Subfolder B', kind: 'directory' },
    { name: 'Subfolder A', kind: 'directory' },
  ];

  const byName = filterAndSortDirEntries(raw, { sortBy: 'name' });
  assert.deepEqual(
    byName.map((e) => e.name),
    ['Subfolder A', 'Subfolder B', 'Chapter 2.epub', 'Chapter 10.epub', 'notes.txt', 'Spec.pdf'],
  );

  const bySize = filterAndSortDirEntries(raw, { sortBy: 'size' });
  assert.deepEqual(
    bySize.map((e) => e.name),
    ['Subfolder A', 'Subfolder B', 'Chapter 2.epub', 'Chapter 10.epub', 'Spec.pdf', 'notes.txt'],
  );

  const byFormat = filterAndSortDirEntries(raw, { sortBy: 'format' });
  assert.deepEqual(
    byFormat.map((e) => e.name),
    ['Subfolder A', 'Subfolder B', 'Chapter 2.epub', 'Chapter 10.epub', 'Spec.pdf', 'notes.txt'],
  );

  const byModified = filterAndSortDirEntries(raw, { sortBy: 'modified' });
  assert.deepEqual(
    byModified.map((e) => e.name),
    ['Subfolder A', 'Subfolder B', 'Spec.pdf', 'Chapter 10.epub', 'Chapter 2.epub', 'notes.txt'],
  );

  const queried = filterAndSortDirEntries(raw, { query: 'epub', sortBy: 'name' });
  assert.deepEqual(
    queried.map((e) => e.name),
    ['Chapter 2.epub', 'Chapter 10.epub'],
  );
});

test('groupHistoryEntries groups items chronologically and omits empty buckets', () => {
  const now = new Date(2026, 11, 11, 15, 30, 0).getTime(); // Dec 11, 2026 15:30 local
  const items = [
    { id: '1', name: 'Today Early', openedAt: new Date(2026, 11, 11, 9, 0, 0).getTime() },
    { id: '2', name: 'Today Late', openedAt: new Date(2026, 11, 11, 14, 0, 0).getTime() },
    { id: '3', name: 'Yesterday Book', openedAt: new Date(2026, 11, 10, 20, 0, 0).getTime() },
    { id: '4', name: 'Five Days Ago', openedAt: new Date(2026, 11, 6, 12, 0, 0).getTime() },
    { id: '5', name: 'Two Weeks Ago', openedAt: new Date(2026, 10, 25, 12, 0, 0).getTime() },
  ];

  const groups = groupHistoryEntries(items, now);
  assert.deepEqual(
    groups.map((g) => [g.label, g.items.map((x) => x.id)]),
    [
      ['Today', ['2', '1']],
      ['Yesterday', ['3']],
      ['Earlier this week', ['4']],
      ['Earlier', ['5']],
    ],
  );

  const onlyTodayAndEarlier = groupHistoryEntries([items[0], items[4]], now);
  assert.deepEqual(
    onlyTodayAndEarlier.map((g) => g.label),
    ['Today', 'Earlier'],
  );
});

test('normalizeFolderRootUrl and buildFolderFileUrl format Windows, UNC, POSIX, and file URLs cleanly', () => {
  assert.equal(normalizeFolderRootUrl('D:\\Books\\'), 'file:///D:/Books');
  assert.equal(normalizeFolderRootUrl('"C:\\Users\\Me\\My Books"'), 'file:///C:/Users/Me/My%20Books');
  assert.equal(normalizeFolderRootUrl('\\\\nas\\share\\My Books\\'), 'file://nas/share/My%20Books');
  assert.equal(normalizeFolderRootUrl('/home/me/Library Books/'), 'file:///home/me/Library%20Books');
  assert.equal(normalizeFolderRootUrl('file:///D:/My%2520Books/'), 'file:///D:/My%20Books');
  assert.equal(normalizeFolderRootUrl('relative/path'), '');

  assert.equal(
    buildFolderFileUrl('file:///D:/Books/', ['Robert Sedgewick', 'Algorithms in C.epub']),
    'file:///D:/Books/Robert%20Sedgewick/Algorithms%20in%20C.epub',
  );
  assert.equal(buildFolderFileUrl('', ['a.pdf']), '');
});

test('inferFolderRootUrl infers root path from known Library/History items and rejects mismatches', () => {
  const known = [
    { name: 'Algorithms.epub', size: 4200, source: 'file:///D:/Learnspace/Books/Robert%20Sedgewick/Algorithms.epub' },
    { name: 'Note.md', size: 800, source: 'file:///C:/Other/Place/Note.md' },
  ];

  // Nested subfolder match
  assert.equal(
    inferFolderRootUrl(
      ['Books', 'Robert Sedgewick'],
      [{ name: 'algorithms.epub', size: 4200 }],
      known,
    ),
    'file:///D:/Learnspace/Books',
  );

  // Root-level match
  assert.equal(
    inferFolderRootUrl(
      ['Robert Sedgewick'],
      [{ name: 'Algorithms.epub', size: 4200 }],
      known,
    ),
    'file:///D:/Learnspace/Books/Robert%20Sedgewick',
  );

  // Rejects mismatched size
  assert.equal(
    inferFolderRootUrl(
      ['Books', 'Robert Sedgewick'],
      [{ name: 'Algorithms.epub', size: 9999 }],
      known,
    ),
    '',
  );

  // Rejects unrelated folder name
  assert.equal(
    inferFolderRootUrl(
      ['WrongFolder'],
      [{ name: 'Note.md', size: 800 }],
      known,
    ),
    '',
  );
});

test('parseChromiumDirListing parses Chromium addRow HTML and filters unsupported files', () => {
  const html = `
    <script>start("D:\\\\Libraryspace\\\\");</script>
    <script>addRow(".",".",1,0,"0 B",0,"");</script>
    <script>addRow("..","..",1,0,"0 B",0,"");</script>
    <script>addRow(".hidden-dir",".hidden-dir",1,0,"0 B",0,"");</script>
    <script>addRow("Sub Folder","Sub%20Folder/",1,0,"0 B",1700000000,"");</script>
    <script>addRow("Algorithms (2024).epub","Algorithms%20(2024).epub",0,524288,"512 kB",1700001000,"");</script>
    <script>addRow("README.markdown","README.markdown",0,1024,"1.0 kB",1700002000,"");</script>
    <script>addRow("cover.png","cover.png",0,4096,"4.0 kB",1700003000,"");</script>
    <script>addRow("notes.docx","notes.docx",0,8192,"8.0 kB",1700004000,"");</script>
    <script>addRow(".DS_Store",".DS_Store",0,512,"512 B",1700005000,"");</script>
  `;

  const parsed = parseChromiumDirListing(html, 'file:///D:/Libraryspace/');
  assert.equal(parsed.isListing, true);
  assert.deepEqual(parsed.entries, [
    { name: 'Sub Folder', kind: 'directory', fileUrl: 'file:///D:/Libraryspace/Sub%20Folder', handle: null },
    { name: 'Algorithms (2024).epub', kind: 'file', format: 'epub', size: 524288, lastModified: 1700001000000, fileUrl: 'file:///D:/Libraryspace/Algorithms%20(2024).epub', handle: null },
    { name: 'README.markdown', kind: 'file', format: 'md', size: 1024, lastModified: 1700002000000, fileUrl: 'file:///D:/Libraryspace/README.markdown', handle: null },
  ]);

  const notListing = parseChromiumDirListing('<html><body>Hello</body></html>', 'file:///D:/Libraryspace');
  assert.equal(notListing.isListing, false);
  assert.deepEqual(notListing.entries, []);
});

test('candidateRootUrlsForFolderName extracts unique directory matches from file:// URLs', () => {
  const known = [
    { source: 'https://example.com/Libraryspace/book.pdf' },
    { source: 'file:///D:/Libraryspace/ML/Designing%20ML.pdf' },
    { source: 'file:///D:/libraryspace/Robert%20Sedgewick/Algorithms.epub' },
    { source: 'file:///E:/Archive/Libraryspace/readme.md' },
    { source: 'file:///C:/Temp/Libraryspace.pdf' },
  ];
  assert.deepEqual(
    candidateRootUrlsForFolderName('Libraryspace', known),
    ['file:///D:/Libraryspace', 'file:///E:/Archive/Libraryspace'],
  );
  assert.deepEqual(
    candidateRootUrlsForFolderName('ML', known),
    ['file:///D:/Libraryspace/ML'],
  );
});

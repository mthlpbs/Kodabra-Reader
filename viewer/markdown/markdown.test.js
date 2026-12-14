import test from 'node:test';
import assert from 'node:assert/strict';
import { readerStyleValue } from '../book/book-style.js';
import { renderLatexToMathML, renderMathHtml } from './md-math.js';
import { renderMermaidSvg } from './md-mermaid.js';
import { renderMarkdown, toggleTaskInMarkdown, computeMarkdownStats, slugifyHeading, parseFrontmatter } from './md-parser.js';
import { classifyImageSource, rewriteOnlineImageUrl, mimeTypeForImagePath, normalizeRelativeAssetPath, fetchImageBlobUrl, inferRepoRawBaseUrls, ensureSvgNamespace } from './md-images.js';

test('readerStyleValue strips absolute font-size units/keywords and scales rem to em', () => {
  assert.equal(readerStyleValue('font-size', '14px'), '');
  assert.equal(readerStyleValue('font-size', '12pt'), '');
  assert.equal(readerStyleValue('font-size', 'small'), '');
  assert.equal(readerStyleValue('font-size', 'medium'), '');
  assert.equal(readerStyleValue('font-size', 'x-large'), '');
  assert.equal(readerStyleValue('font-size', '1.25rem'), '1.25em');
  assert.equal(readerStyleValue('font-size', '1.1em'), '1.1em');
  assert.equal(readerStyleValue('font-size', '120%'), '120%');
  assert.equal(readerStyleValue('font-weight', '700'), '700');
});

test('renderLatexToMathML renders fractions, roots, scripts, Greek, and matrices into MathML', () => {
  const frac = renderLatexToMathML('\\frac{\\alpha + 1}{\\sqrt{x^2 + y_i}}', true);
  assert.match(frac, /<math xmlns="http:\/\/www\.w3\.org\/1998\/Math\/MathML" display="block">/);
  assert.match(frac, /<mfrac>/);
  assert.match(frac, /<mi>α<\/mi>/);
  assert.match(frac, /<msqrt>/);
  assert.match(frac, /<msup><mi>x<\/mi><mn>2<\/mn><\/msup>/);
  assert.match(frac, /<msub><mi>y<\/mi><mi>i<\/mi><\/msub>/);

  const sum = renderLatexToMathML('\\sum_{i=1}^{n} x_i', true);
  assert.match(sum, /<munderover><mo>∑<\/mo>/);

  const mat = renderLatexToMathML('\\begin{pmatrix} 1 & 2 \\\\ 3 & 4 \\end{pmatrix}', false);
  assert.match(mat, /<mtable>.*<mtr><mtd>.*1.*<\/mtd><mtd>.*2.*<\/mtd><\/mtr>/);

  const wrapped = renderMathHtml('E = mc^2 <script>', false);
  assert.match(wrapped, /data-latex="E = mc\^2 &lt;script&gt;"/);
  assert.ok(!wrapped.includes('<script>'));
});

test('renderMermaidSvg generates offline SVGs for flowchart, sequence, state, and pie diagrams', () => {
  const flow = renderMermaidSvg('flowchart LR\n  A[Edit] -->|save| B{Valid?}\n  B --> C((Done))');
  assert.equal(flow.ok, true);
  assert.equal(flow.kind, 'flowchart');
  assert.match(flow.svg, /<svg[^>]+class="md-mermaid-svg"/);
  assert.match(flow.svg, /Edit/);
  assert.match(flow.svg, /save/);

  const seq = renderMermaidSvg('sequenceDiagram\n  Alice->>Bob: Hello\n  Bob-->>Alice: Hi');
  assert.equal(seq.ok, true);
  assert.equal(seq.kind, 'sequence');
  assert.match(seq.svg, /Alice/);
  assert.match(seq.svg, /Hello/);

  const state = renderMermaidSvg('stateDiagram-v2\n  [*] --> Draft\n  Draft --> Published : Publish');
  assert.equal(state.ok, true);
  assert.equal(state.kind, 'state');
  assert.match(state.svg, /Draft/);

  const pie = renderMermaidSvg('pie\n  title Docs\n  "Markdown" : 75\n  "EPUB" : 25');
  assert.equal(pie.ok, true);
  assert.equal(pie.kind, 'pie');
  assert.match(pie.svg, /Markdown \(75%\)/);

  const unknown = renderMermaidSvg('gantt\n  title Project');
  assert.equal(unknown.ok, false);
});

test('renderMarkdown handles frontmatter, GFM tables, alerts, task checkboxes, code, math, mermaid, and footnotes', () => {
  const md = [
    '---',
    'title: Design Doc',
    'author: Alice',
    '---',
    '',
    '# Overview',
    '',
    'Text with inline math $a^2 + b^2 = c^2$ and citation[^1].',
    '',
    '> [!NOTE]',
    '> Remember offline CSP.',
    '',
    '| Feature | Status |',
    '| :--- | ---: |',
    '| Math | Ready |',
    '',
    '- [ ] Open item',
    '- [x] Closed item',
    '',
    '```javascript',
    'const x = 42;',
    '```',
    '',
    '```mermaid',
    'flowchart TD',
    '  Start --> End',
    '```',
    '',
    '[^1]: Reference note.',
  ].join('\n');

  const res = renderMarkdown(md);
  assert.deepEqual(res.frontmatter, [['title', 'Design Doc'], ['author', 'Alice']]);
  assert.equal(res.headings.length, 1);
  assert.equal(res.headings[0].id, 'overview');
  assert.match(res.html, /<div class="md-callout md-callout-note"/);
  assert.match(res.html, /<table class="md-table">/);
  assert.match(res.html, /style="text-align:right"/);
  assert.match(res.html, /data-task-idx="0"/);
  assert.match(res.html, /data-task-idx="1" checked/);
  assert.match(res.html, /<span class="tok-kw">const<\/span>/);
  assert.match(res.html, /<svg class="md-mermaid-svg"/);
  assert.match(res.html, /class="md-math md-math-inline"/);
  assert.match(res.html, /id="md-fn-1"/);

  assert.equal(res.stats.headings, 1);
  assert.equal(res.stats.tables, 1);
  assert.equal(res.stats.codeBlocks, 1);
  assert.equal(res.stats.mermaidBlocks, 1);
  assert.equal(res.stats.tasksTotal, 2);
  assert.equal(res.stats.tasksDone, 1);
});

test('toggleTaskInMarkdown toggles targeted task and ignores code blocks', () => {
  const src = [
    '```md',
    '- [ ] Ignored inside fence',
    '```',
    '- [ ] Real first',
    '- [x] Real second',
  ].join('\n');

  const after1 = toggleTaskInMarkdown(src, 0);
  assert.match(after1, /- \[ \] Ignored inside fence/);
  assert.match(after1, /- \[x\] Real first/);

  const after2 = toggleTaskInMarkdown(after1, 1);
  assert.match(after2, /- \[ \] Real second/);
});

test('slugifyHeading and parseFrontmatter generate deterministic results', () => {
  const seen = new Map();
  assert.equal(slugifyHeading('Setup & Config', seen), 'setup-config');
  assert.equal(slugifyHeading('Setup & Config', seen), 'setup-config-1');

  const fm = parseFrontmatter('---\ntitle: "Test"\n---\n# Hi');
  assert.deepEqual(fm.meta, [['title', 'Test']]);
  assert.equal(fm.body, '# Hi');
});

test('renderMarkdown renders safe GitHub-style HTML blocks and inline HTML alongside Markdown', () => {
  const md = [
    '<div align="center">',
    '',
    '<img src="docs/brand/lumo-logo.svg" alt="Lumo logo" width="72">',
    '',
    '# Lumo',
    '',
    'A living island.<br> Close at **hand**.',
    '',
    '[Features](#features) · [Guides](docs/guides.md)',
    '',
    '<sub>Desktop preview caption</sub>',
    '',
    '</div>',
    '',
    '<details open>',
    '<summary>Keyboard shortcut</summary>',
    'Press <kbd>Ctrl+E</kbd> to switch mode.',
    '</details>',
  ].join('\n');

  const res = renderMarkdown(md);
  assert.match(res.html, /^<div align="center">\n<img src="docs\/brand\/lumo-logo\.svg" alt="Lumo logo" width="72" loading="lazy">\n<h1 id="lumo"/);
  assert.match(res.html, /A living island\.<br> Close at <strong>hand<\/strong>\./);
  assert.match(res.html, /<a href="#features">Features<\/a>/);
  assert.match(res.html, /<sub>Desktop preview caption<\/sub>/);
  assert.match(res.html, /\n<\/div>\n<details open>\n<summary>Keyboard shortcut<\/summary>/);
  assert.match(res.html, /Press <kbd>Ctrl\+E<\/kbd> to switch mode\./);
  assert.ok(!res.html.includes('&lt;div'));
  assert.ok(!res.html.includes('&lt;img'));
  assert.ok(!res.html.includes('&lt;br&gt;'));
  assert.ok(!res.html.includes('<p data-line="1"><div'));
});

test('renderMarkdown resolves relative HTML and Markdown URLs against baseUrl while preserving #fragments', () => {
  const md = [
    '<img src="docs/logo.png" width="48">',
    '[Guide](docs/guide.md) and [Section](#overview) and ![Banner](assets/banner.png)',
  ].join('\n\n');

  const res = renderMarkdown(md, { baseUrl: 'https://raw.githubusercontent.com/org/repo/main/README.md' });
  assert.match(res.html, /src="https:\/\/raw\.githubusercontent\.com\/org\/repo\/main\/docs\/logo\.png"/);
  assert.match(res.html, /href="https:\/\/raw\.githubusercontent\.com\/org\/repo\/main\/docs\/guide\.md"/);
  assert.match(res.html, /href="#overview"/);
  assert.match(res.html, /src="https:\/\/raw\.githubusercontent\.com\/org\/repo\/main\/assets\/banner\.png"/);
});

test('renderMarkdown strips dangerous HTML/XSS while keeping unknown generics escaped', () => {
  const md = [
    '<!-- hidden comment -->',
    '<script>alert(1)</script>',
    '<img src="x.png" onerror="alert(2)">',
    '<a href="javascript:alert(3)" onclick="evil()">bad</a>',
    'Generic type `Map<K, V>` and Array<T> stay escaped.',
  ].join('\n\n');

  const res = renderMarkdown(md);
  assert.ok(!res.html.includes('hidden comment'));
  assert.ok(!res.html.includes('<script'));
  assert.ok(!res.html.includes('alert(1)'));
  assert.ok(!res.html.includes('onerror'));
  assert.ok(!res.html.includes('onclick'));
  assert.ok(!res.html.includes('javascript:'));
  assert.match(res.html, /<img src="x\.png" loading="lazy">/);
  assert.match(res.html, /<a href="#">bad<\/a>/);
  assert.match(res.html, /Array&lt;T&gt;/);
});

test('renderMarkdown preserves linked images, reference-style images, balanced parens, angle brackets, entities, and Windows paths', () => {
  const md = [
    '[![Build badge](https://img.shields.io/badge/build-passing-green)](https://github.com/org/repo)',
    '',
    '![Wiki](https://en.wikipedia.org/wiki/Foo_(bar).png \'Wiki Image\')',
    '',
    '![Local space](<assets/my image.png>)',
    '',
    '<img src="https://example.com/photo.png?w=600&amp;fit=cover" alt="A &amp; B">',
    '',
    '![Windows local](C:\\Users\\demo\\pic.png)',
    '',
    '![Logo][logo] and [Docs][docs]',
    '',
    '[logo]: docs/logo.svg "Project Logo"',
    '[docs]: https://example.com/docs',
  ].join('\n');

  const res = renderMarkdown(md);
  assert.match(res.html, /<a href="https:\/\/github\.com\/org\/repo"[^>]*><img src="https:\/\/img\.shields\.io\/badge\/build-passing-green" alt="Build badge" loading="lazy"><\/a>/);
  assert.match(res.html, /<img src="https:\/\/en\.wikipedia\.org\/wiki\/Foo_\(bar\)\.png" alt="Wiki" loading="lazy" title="Wiki Image">/);
  assert.match(res.html, /<img src="assets\/my image\.png" alt="Local space" loading="lazy">/);
  assert.match(res.html, /<img src="https:\/\/example\.com\/photo\.png\?w=600&amp;fit=cover" alt="A &amp; B" loading="lazy">/);
  assert.ok(!res.html.includes('&amp;amp;'));
  assert.match(res.html, /<img src="file:\/\/\/C:\/Users\/demo\/pic\.png" alt="Windows local" loading="lazy">/);
  assert.match(res.html, /<img src="docs\/logo\.svg" alt="Logo" loading="lazy" title="Project Logo">/);
  assert.match(res.html, /<a href="https:\/\/example\.com\/docs"[^>]*>Docs<\/a>/);
});

test('md-images helpers classify sources, rewrite GitHub blob URLs, infer SVG/raster MIMEs, normalize relative paths, and hydrate via fetch', async () => {
  assert.equal(classifyImageSource(''), 'empty');
  assert.equal(classifyImageSource('data:image/png;base64,AAA'), 'data');
  assert.equal(classifyImageSource('blob:https://x/1'), 'blob');
  assert.equal(classifyImageSource('https://example.com/a.png'), 'http');
  assert.equal(classifyImageSource('file:///C:/a.png'), 'file');
  assert.equal(classifyImageSource('C:\\a\\b.png'), 'file');
  assert.equal(classifyImageSource('docs/logo.svg'), 'relative');

  assert.equal(
    rewriteOnlineImageUrl('https://github.com/org/repo/blob/main/docs/logo.svg?raw=true'),
    'https://raw.githubusercontent.com/org/repo/main/docs/logo.svg'
  );
  assert.equal(
    rewriteOnlineImageUrl('https://github.com/org/repo/blob/main/docs/banner.png?plain=1#top'),
    'https://raw.githubusercontent.com/org/repo/main/docs/banner.png#top'
  );
  assert.equal(
    rewriteOnlineImageUrl('https://img.shields.io/badge/a-b-blue'),
    'https://img.shields.io/badge/a-b-blue'
  );

  const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  assert.equal(mimeTypeForImagePath('badge', 'text/plain; charset=utf-8', svgBytes), 'image/svg+xml');
  assert.equal(mimeTypeForImagePath('docs/logo.svg', 'text/plain'), 'image/svg+xml');
  assert.equal(mimeTypeForImagePath('banner.png', 'application/octet-stream'), 'image/png');

  assert.deepEqual(normalizeRelativeAssetPath('./docs/brand\\logo%201.svg?v=2#h'), ['docs', 'brand', 'logo 1.svg']);
  assert.deepEqual(normalizeRelativeAssetPath('a/b/../c.png'), ['a', 'c.png']);
  assert.equal(normalizeRelativeAssetPath('../../etc/passwd'), null);

  const mockFetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'text/plain; charset=utf-8' : '') },
    arrayBuffer: async () => svgBytes.buffer,
  });
  const blobUrl = await fetchImageBlobUrl('https://raw.githubusercontent.com/org/repo/main/logo.svg', { fetchImpl: mockFetch });
  assert.match(blobUrl, /^blob:/);
  URL.revokeObjectURL(blobUrl);

  const htmlErrorFetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'text/html; charset=utf-8' },
    arrayBuffer: async () => new TextEncoder().encode('<html>404</html>').buffer,
  });
  await assert.rejects(
    fetchImageBlobUrl('https://example.com/missing.png', { fetchImpl: htmlErrorFetch }),
    /Unexpected HTML response/
  );

  let seenFileOpts = 'unset';
  const fileFetch = async (_url, opts) => {
    seenFileOpts = opts;
    return {
      ok: false,
      status: 0,
      headers: { get: () => '' },
      arrayBuffer: async () => svgBytes.buffer,
    };
  };
  const fileBlobUrl = await fetchImageBlobUrl('file:///E:/Lumo/docs/logo.svg', { fetchImpl: fileFetch });
  assert.equal(seenFileOpts, undefined);
  assert.match(fileBlobUrl, /^blob:/);
  URL.revokeObjectURL(fileBlobUrl);
});

test('md-images resolves nested subfolder baseSegs, infers GitHub repo raw bases, and injects missing SVG xmlns', async () => {
  assert.deepEqual(normalizeRelativeAssetPath('../brand/logo.svg', ['docs', 'guides']), ['docs', 'brand', 'logo.svg']);
  assert.deepEqual(normalizeRelativeAssetPath('img/shot.png', ['docs', 'guides']), ['docs', 'guides', 'img', 'shot.png']);
  assert.deepEqual(normalizeRelativeAssetPath('/docs/logo.svg', ['nested']), ['docs', 'logo.svg']);
  assert.equal(normalizeRelativeAssetPath('../../outside.png', ['docs']), null);

  const readme = [
    '![Release](https://img.shields.io/github/v/release/pluk-inc/lumo)',
    '[Downloads](https://github.com/pluk-inc/lumo/releases/latest)',
    '[License](https://github.com/pluk-inc/lumo/blob/main/LICENSE)',
    'git clone https://github.com/pluk-inc/lumo.git',
  ].join('\n');
  assert.deepEqual(inferRepoRawBaseUrls(readme), [
    'https://raw.githubusercontent.com/pluk-inc/lumo/main/',
    'https://raw.githubusercontent.com/pluk-inc/lumo/HEAD/',
  ]);
  assert.deepEqual(inferRepoRawBaseUrls('# Plain doc\nNo repo links here.'), []);

  const bareSvg = new TextEncoder().encode('<svg viewBox="0 0 24 24"><path d="M0 0h24"/></svg>');
  const patched = ensureSvgNamespace(bareSvg, 'image/svg+xml');
  assert.match(new TextDecoder().decode(patched), /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 24 24">/);

  const alreadyValid = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"></svg>');
  assert.equal(ensureSvgNamespace(alreadyValid, 'image/svg+xml'), alreadyValid);

  const svgFetch = async () => ({
    ok: true,
    status: 200,
    headers: { get: () => 'image/svg+xml' },
    arrayBuffer: async () => bareSvg.buffer,
  });
  const svgBlobUrl = await fetchImageBlobUrl('https://example.com/icon.svg', { fetchImpl: svgFetch });
  assert.match(svgBlobUrl, /^blob:/);
  URL.revokeObjectURL(svgBlobUrl);
});

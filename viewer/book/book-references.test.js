import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { scanInlineReferences, matchBookCitation, extractTargetsFromBlocks } from './book-ref-parser.js';

describe('book-ref-parser inline reference detection & matching', () => {
  it('detects bare URLs, citations, cross-references, and superscript footnotes', () => {
    const text = 'See Smith (2021) and [1, 2] for details in Figure 3, Table 2.1, Section 4, and https://example.com/docs. Also note¹.';
    const refs = scanInlineReferences(text);

    assert.ok(refs.some((r) => r.kind === 'citation' && r.label === 'Smith (2021)' && r.year === '2021'));
    assert.ok(refs.some((r) => r.kind === 'citation' && r.label === '[1, 2]' && r.numbers.join(',') === '1,2'));
    assert.ok(refs.some((r) => r.kind === 'figure' && r.label === 'Figure 3' && r.number === '3'));
    assert.ok(refs.some((r) => r.kind === 'table' && r.label === 'Table 2.1' && r.number === '2.1'));
    assert.ok(refs.some((r) => r.kind === 'section' && r.label === 'Section 4' && r.number === '4'));
    assert.ok(refs.some((r) => r.kind === 'url' && r.url === 'https://example.com/docs'));
    assert.ok(refs.some((r) => r.kind === 'footnote' && r.number === '1'));
  });

  it('extracts bibliography and caption targets and matches citations', () => {
    const { targets, citations } = extractTargetsFromBlocks(2, [
      { block: 0, isHeading: true, text: 'References' },
      { block: 1, text: '[1] Ada Lovelace (1843). Sketch of the Analytical Engine. Scientific Memoirs.' },
      { block: 2, text: 'Figure 3: Architecture diagram of the engine.' },
      { block: 3, isFootnote: true, text: '1. Original translation note.' },
    ]);

    assert.equal(citations.length, 1);
    assert.equal(matchBookCitation(citations[0], { numbers: [1] }), true);
    assert.equal(matchBookCitation(citations[0], { numbers: [2] }), false);
    assert.ok(targets.some((t) => t.kind === 'figure' && t.number === '3'));
    assert.ok(targets.some((t) => t.kind === 'footnote' && t.number === '1'));
  });
});

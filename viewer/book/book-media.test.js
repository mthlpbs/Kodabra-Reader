import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { cleanCellText, tableGridToMarkdown } from './book-table-md.js';

describe('book-media Markdown table conversion', () => {
  it('formats a rectangular header + body grid into a GFM Markdown table', () => {
    const md = tableGridToMarkdown([
      ['Name', 'Score', 'Notes'],
      ['Ada', '98', 'First'],
      ['Grace', '100', 'Compiler'],
    ]);
    assert.equal(
      md,
      '| Name | Score | Notes |\n| --- | --- | --- |\n| Ada | 98 | First |\n| Grace | 100 | Compiler |',
    );
  });

  it('escapes pipes and backslashes and collapses newlines into <br>', () => {
    assert.equal(cleanCellText('a | b \\ c\nnext   line'), 'a \\| b \\\\ c<br>next line');
  });

  it('pads ragged rows and handles empty tables safely', () => {
    assert.equal(tableGridToMarkdown([]), '');
    assert.equal(tableGridToMarkdown([[]]), '');
    assert.equal(
      tableGridToMarkdown([
        ['Col A', 'Col B'],
        ['Only one'],
      ]),
      '| Col A | Col B |\n| --- | --- |\n| Only one |  |',
    );
  });
});

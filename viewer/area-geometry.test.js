import { test } from 'node:test';
import assert from 'node:assert/strict';
import { includesText, lineBoxes, areaText } from './area-geometry.js';

test('selection skips shallow slices along each edge', () => {
  const box = { left: 10, right: 110, top: 10, bottom: 30, width: 100, height: 20 };
  for (const edge of [{ top: 28 }, { bottom: 14 }, { left: 109 }, { right: 12 }]) {
    assert.equal(includesText({ ...box, ...edge }, box), false);
  }
  assert.equal(includesText({ ...box, top: 19 }, box), true);
  assert.equal(includesText({ ...box, left: 40, right: 65 }, box), true);
});

test('inline styles share a line highlight while separate columns and rows stay distinct', () => {
  const run = (left, top) => ({ left, top, width: 40, height: 18 });
  assert.deepEqual(lineBoxes([run(55, 9), run(10, 10), run(180, 10), run(10, 34)]), [
    { left: 10, top: 9, width: 85, height: 19 },
    run(180, 10), run(10, 34),
  ]);
});

test('rectangular copy keeps Markdown source tokens together without doubling formatting', () => {
  const run = (left, text, top=0) => ({ left, top, width:text.length*8, height:16, text, source:true, bold:true });
  const source = [run(0,'**'),run(16,'bold'),run(48,'**'),run(72,'text'),run(0,'next',20)];
  assert.deepEqual(areaText(source), {text:'**bold** text\nnext', markdown:'**bold** text\nnext'});
  const rendered = [{...run(0,'bold'),source:false},{...run(40,'text'),source:false,bold:false}];
  assert.deepEqual(areaText(rendered), {text:'bold text', markdown:'**bold** text'});
});

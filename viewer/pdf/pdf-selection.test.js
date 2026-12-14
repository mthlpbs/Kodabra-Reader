import test from 'node:test';
import assert from 'node:assert/strict';
import { formatRuns } from './pdf-selection.js';

test('formatting one letter leaves both neighbours unchanged across repeated actions', () => {
  const range = { start: 2, end: 3 };
  const initial = [{ text:'Sample text' }];
  const bold = formatRuns(initial, range, style => ({ ...style, bold:true }));
  const underlined = formatRuns(bold, range, style => ({ ...style, underline:true }));
  assert.deepEqual(underlined, [
    { text:'Sa', style:undefined },
    { text:'m', style:{ bold:true, underline:true } },
    { text:'ple text', style:undefined },
  ]);
  assert.equal(initial[0].text, 'Sample text');
});

test('selection across PDF lines skips implicit breaks and preserves mixed styles', () => {
  const runs = [{ text:'One\n', style:{italic:true} },{text:'Two', style:{sizeRatio:0.8}}];
  const result = formatRuns(runs, { start:2, end:5 }, s => ({ ...s, color:'#123456' }));
  assert.equal(result.map(r=>r.text).join(''), 'One\nTwo');
  assert.deepEqual(result.filter(r=>r.style?.color), [
    {text:'e',style:{italic:true,color:'#123456'}},
    {text:'Tw',style:{sizeRatio:0.8,color:'#123456'}},
  ]);
});

test('a collapsed range never applies a character change', () => {
  const runs = [{text:'Text',style:{bold:true}}];
  assert.deepEqual(formatRuns(runs, {start:1,end:1}, () => assert.fail()),runs);
});

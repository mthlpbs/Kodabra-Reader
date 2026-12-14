import test from 'node:test';
import assert from 'node:assert/strict';
import { areaSources, mathLatex, flowchart, pdfMathText, positionedLatex } from './area-source.js';

test('keeps authored sources and extracts Markdown fences without formatting them', () => {
  const latex = '\\frac{a}{b} = x^2';
  const mermaid = 'flowchart LR\nA[Start] --> B[Finish]';
  assert.deepEqual(areaSources('a b = x2', [latex], [mermaid]), { latex, mermaid });
  assert.deepEqual(areaSources('$$\n'+latex+'\n$$\n~~~mermaid\n'+mermaid+'\n~~~'), { latex, mermaid });
  assert.equal(areaSources('This costs $4 and $5').latex, '');
});

test('an equation and an inferred diagram can share the same rectangle', () => {
  const result = areaSources('E = mc²\nStart   Finish', [], ['flowchart LR\nA --- B']);
  assert.equal(result.latex,'E = mc^{2}');
  assert.ok(result.mermaid);
  assert.equal(areaSources('α ≤ π').latex,'\\alpha \\leq \\pi');
});

test('MathML fractions, roots and powers preserve grouping', () => {
  const term = textContent => ({localName:'mi', textContent, children:[]});
  const el = (localName,...children)=>({localName,children});
  assert.equal(mathLatex(el('mfrac',el('msqrt',term('x')),el('msup',term('y'),term('2')))),
    '\\frac{\\sqrt{x}}{{y}^{2}}');
});

test('diagram export uses connected nodes and ignores unrelated lines', () => {
  const nodes = [{left:0,right:60,top:5,bottom:35,label:'Start'},
    {left:120,right:180,top:5,bottom:35,label:'Finish'}];
  assert.equal(flowchart(nodes,[{start:[55,12],end:[50,34]}]),'');
  assert.equal(flowchart(nodes,[{start:[60,20],end:[117,20],arrow:true},
    {start:[0,80],end:[120,80]}]),'flowchart LR\n  N0["Start"]\n  N1["Finish"]\n  N0 --> N1');
});

test('legacy mathematical fonts use glyph names specific to each subset', () => {
  const pi = {name:'ABCDEF+MathematicalPi-One',differences:[,'H11002','H11001','H11005']};
  assert.equal(pdfMathText('\x03\x02\x01',pi),'=+−');
  assert.equal(pdfMathText('\x02',{name:'MathematicalPi-Three',differences:[,,'H11011']}),'∼');
  assert.equal(pdfMathText('rdug',{name:'Grk'}),'ρδθγ');
  assert.equal(pdfMathText('a',{name:'ISUIP'}),'∑');
  assert.equal(pdfMathText('a',{name:'Times-Roman'}),'a');
});

test('multi-line equations recover scripts and summation limits independent of paint order', () => {
  const word = (text,left,top,width=10,height=15) => ({text,left,top,width,height});
  const words = [
    word('2',12,58,5,10),word('t',12,67,4,10),word('h',2,60),word('=',22,60),word('δ',38,60),
    word('i',28,42,3,10),word('=',31,42,6,10),word('1',37,42,5,10),word('10',30,12,10,10),
    word('∑',28,29,12),word('=',14,24),word('X',0,24),word('a',50,24),word('i',60,31,4,10)
  ];
  for (const scale of [1,2.38]) {
    const tex = positionedLatex(words.map(w=>({text:w.text, left:w.left*scale, top:w.top*scale,
      width:w.width*scale, height:w.height*scale})));
    assert.ok(tex.includes('X = \\sum_{i=1}^{10} a_{i}'));
    assert.ok(tex.includes('h_{t}^{2} = \\delta'));
    assert.ok(tex.startsWith('\\begin{aligned}'));
  }
});

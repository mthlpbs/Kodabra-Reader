import test from 'node:test';
import assert from 'node:assert/strict';
import {sourceRange,formatBlock,diagrams,equations} from './md-composer-data.js';

test('each built-in example can be reopened without adding another wrapper',()=>{
  for(const [type,examples] of [['display',equations],['diagram',diagrams]]){
    for(const value of Object.values(examples).filter(Boolean)){
      const block=formatBlock(value,type),text='Intro\n\n'+block+'\n\nEnd';
      const from=text.indexOf(value);
      const range=sourceRange(text,from,from+value.length,type==='diagram');
      assert.equal(range.kind,type);
      assert.equal(range.value,value);
      assert.equal(text.slice(range.from,range.to),block);
    }
  }
});

test('inline equations update only the expression containing the caret',()=>{
  const text='One $a$ and $b+c$ end';
  const pos=text.indexOf('+');
  const range=sourceRange(text,pos,pos,false);
  assert.equal(range.kind,'inline');
  assert.equal(text.slice(0,range.from)+formatBlock('x+y',range.kind)+text.slice(range.to),'One $a$ and $x+y$ end');
  assert.equal(sourceRange(text,range.to,range.to,false).kind,undefined);
});

test('LaTeX imports accept common delimiters and fenced blocks',()=>{
  for(const [value,kind] of [['\\(x^2\\)','inline'],['\\[x^2\\]','display'],['```latex\nx^2\n```','display'],['$$x^2$$','display']]){
    const range=sourceRange(value,0,value.length,false);
    assert.equal(range.kind,kind);
    assert.equal(range.value,'x^2');
  }
});

test('a new expression preserves a plain selection for editing',()=>{
  assert.deepEqual(sourceRange('abc',1,2,false),{from:1,to:2,value:'b'});
});

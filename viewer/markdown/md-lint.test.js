import test from 'node:test';
import assert from 'node:assert/strict';
import {createLintSource} from './md-lint.js';
import {positions,placed} from './md-flow-layout.js';
import {diagrams,equations,formatBlock} from './md-composer-data.js';

function check(source){
  const text=source.split('\n');
  const doc={toString:()=>source,lines:text.length,line(number){
    const from=text.slice(0,number-1).reduce((n,line)=>n+line.length+1,0);
    return {number,from,to:from+text[number-1].length,length:text[number-1].length,text:text[number-1]};
  }};
  return createLintSource({sourceVisible:true})({state:{doc}});
}
test('lint respects front matter, examples, and intentional hard breaks',async()=>{
  const text=['---','title: Demo','---','# Test','~~~text','#literal','$$','~~~','Wrap  ','here','### Section'].join('\n');
  const issues=await check(text);
  assert.equal(issues.length,1);
  assert.match(issues[0].message,/Line 11 .*Heading/);
});
test('equation examples pass, invalid inline, display and fenced LaTeX report errors',async()=>{
  for(const value of Object.values(equations).filter(Boolean))assert.deepEqual(await check(formatBlock(value,'display')),[]);
  for(const value of ['$\\notacommand{a}$','$$\n\\frac{a\n$$','~~~tex\n\\unknown{}\n~~~','$$\nx+y']){
    const issues=await check(value);
    assert.equal(issues[0]?.source,'LaTeX',value);
  }
});
test('unclosed fences and unsafe Mermaid report errors',async()=>{
  assert.equal((await check('~~~js\nlet x'))[0]?.source,'Markdown');
  const issues=await check(formatBlock('flowchart LR\n A --> B\n click A handler','diagram'));
  assert.equal(issues[0]?.source,'Mermaid');
});
test('manual placements round-trip and auto layout keeps the Mermaid graph',()=>{
  const graph=diagrams.Flowchart+'\n  %% Keep this note';
  const points=new Map([['A',[-20,12]],['B',[10,30]]]);
  const text=placed(graph,points);
  assert.deepEqual(positions(text),points);
  assert.equal(placed(text,new Map()),graph);
});

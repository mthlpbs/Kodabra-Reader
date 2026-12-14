import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spokenDialogue} from './comic-dialogue.js';
import {balloons,dialogue} from './comic-ocr.js';

function block(text,x,y,confidence=90){
  return {paragraphs:[{lines:[{text,confidence,bbox:{x0:x,y0:y,x1:x+100,y1:y+20}}]}]};
}

test('OCR groups stacked lines without merging neighboring speech balloons',()=>{
  const lines=[block('HELLO',20,90),block('WORLD!',22,116),block('WHO?',200,90),block('NEXT',20,300)];
  const regions=balloons(lines,400,500);
  assert.deepEqual(regions.map(r=>r.text),['HELLO WORLD!','WHO?','NEXT']);
  assert.deepEqual(regions[0],{text:'HELLO WORLD!',x:.05,y:.18,w:102/400,h:46/500});
});

test('OCR ignores low-confidence marks and empty pages',()=>{
  assert.deepEqual(balloons([block('noise',0,0,12),block('?!',130,0)],300,400),[]);
  assert.deepEqual(balloons(null,300,400),[]);
});

test('comic lettering is normalized before translation',()=>{
  assert.equal(dialogue('| DON’T KNOW YET. THAT’S WHY I M HERE !'),"I don't know yet. That's why I'm here!");
  assert.equal(dialogue("YOU RE NOT THE FBI !"),"You're not the FBI!");
  assert.equal(dialogue('Meet Sarah at 1 pm.'),'Meet Sarah at 1 pm.');
});

test('speech keeps short pronouns but rejects stray article fragments',()=>{
  const result=balloons([block('I',20,90),block('NEED HELP!',20,115),block('AN',200,210),block('NO!',20,300)],400,500);
  assert.deepEqual(result.map(r=>r.text),['I NEED HELP!','NO!']);
});

test('paper masks follow the individual lines and reject flat artwork',()=>{
  const data=new Uint8ClampedArray(200*200*4).fill(255);
  for(const y of [30,55])for(let i=0;i<20;i++)for(let x=40;x<136;x+=4){
    const k=((y+i)*200+x)*4;
    data.fill(0,k,k+3);
  }
  const regions=balloons([block('SOME',40,30),block('DIALOGUE',40,55),block('STRAY',40,120)],200,200,{width:200,height:200,data});
  assert.equal(regions.length,1);
  assert.equal(regions[0].strips.length,2);
  assert.deepEqual(regions[0].paper,[255,255,255]);
});

test('Sinhala conversation changes whole phrases only and leaves other languages alone',()=>{
  assert.equal(spokenDialogue('ඔබ ඇය සමඟ කතා කළ යුතුයි.', 'si'),'ඔයා ඇය එක්ක කතා කරන්න ඕනේ.');
  assert.equal(spokenDialogue('ඔබලා', 'si'),'ඔබලා');
  assert.equal(spokenDialogue('ඔබට', 'ta'),'ඔබට');
});

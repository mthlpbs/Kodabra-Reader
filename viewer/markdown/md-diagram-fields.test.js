import test from 'node:test';
import assert from 'node:assert/strict';
import {diagramFields} from './md-diagram-fields.js';
import {diagrams} from './md-composer-data.js';
import {mimeTypeForImagePath} from './md-images.js';

test('visual fields preserve the source of every diagram template',()=>{
  for(const [name,text] of Object.entries(diagrams)){
    const model=diagramFields(text);
    if(text)assert.ok(model.rows.length,name);
    assert.equal(model.serialize(),text,name);
  }
});

test('editing labels, shapes and arrows leaves other Mermaid source intact',()=>{
  const model=diagramFields(diagrams.Flowchart);
  const [label,open]=model.rows[0];
  label.value='New start';
  [open.value,open.close.value]=['[',']'];
  model.rows[1].find(f=>f.name==='Arrow label').value='OK';
  assert.equal(model.serialize(),diagrams.Flowchart.replace('([Start])','[New start]').replace('|Yes|','|OK|'));
});

test('duplicate diagram labels are independently editable',()=>{
  const model=diagramFields('flowchart LR\n  A["Same"] --> B["Same"]\n  %% Same');
  model.rows[0].find(f=>f.name==='B').value='Other';
  assert.equal(model.serialize(),'flowchart LR\n  A["Same"] --> B["Other"]\n  %% Same');
});

test('image chooser can infer types when the platform returns no MIME type',()=>{
  for(const ext of ['jxl','heic','heif','tiff','avif','bmp']){
    assert.equal(mimeTypeForImagePath('picture.'+ext),'image/'+ext);
  }
});

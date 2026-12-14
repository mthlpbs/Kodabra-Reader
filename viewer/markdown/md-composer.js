import {h,icon} from '../util.js';
import {katex} from '../../lib/markdown/render.mjs';
import {renderDocument,drawDiagrams} from './md-preview.js';
import {diagrams,equations,mathTools,sourceRange,formatBlock} from './md-composer-data.js';

import {renderDiagramFields} from './md-diagram-fields.js';
import {layout,positions,placed} from './md-flow-layout.js';

const button=(label,handler,attrs={})=>h('button',{type:'button',onclick:handler,...attrs},label);
const select=(label,items)=>h('select',{'aria-label':label},...items.map(value=>h('option',{value},value)));
const shapes={
  'Process':'A[Process]','Decision':'B{Decision?}','Start / end':'C([Start])','Database':'D[(Database)]',
  'Input':'E[/Input/]','Connection':'A --> B','Labelled arrow':'A -->|Yes| B','Dotted arrow':'A -.-> B',
  'Group':'subgraph Group\n  A --> B\nend','Comment':'%% Note',
};

export function compose(app,name,existing) {
  app.closeInsert?.();
  const view=app.editor,dialog=app.insertDialog;
  const isChart=name.startsWith('Mermaid'),library=isChart?diagrams:equations;
  const selection=view.state.selection.main;
  const target=existing??sourceRange(app.source,selection.from,selection.to,isChart);
  let kind=target.kind||(isChart?'diagram':name==='Inline math'?'inline':'display');
  const label=isChart?'diagram':'equation',verb=target.kind?'Update':'Insert';
  const initial=({'Mermaid sequence':'Sequence','Mermaid class diagram':'Class diagram','Mermaid pie chart':'Pie chart'})[name]||Object.keys(library)[0];
  const title=verb+' '+label;
  const close=()=>dialog.close();
  const header=h('header',{},h('span',{class:'md-form-icon',html:icon(isChart?'shapes':'text-size')}),
    h('h2',{},title),button('',close,{class:'ib',title:'Close','aria-label':'Close',html:icon('x')}));
  const source=h('textarea',{'aria-label':isChart?'Mermaid source':'LaTeX source',spellcheck:'false',autocapitalize:'off',
    placeholder:isChart?'Type or paste a Mermaid definition…':'Type or paste a LaTeX expression…'});
  source.value=target.value||library[initial];
  const templates=select('Template',Object.keys(library));
  templates.prepend(h('option',{value:'',disabled:true},'Custom'));
  templates.value=target.value?'':initial;
  const tools=h('div',{class:'md-composer-tools'});
  const mode=h('div',{class:'md-source-tabs',role:'group','aria-label':'Equation layout'});
  const canvas=h('div',{class:'md-rendered'});
  const status=h('div',{role:'status',class:'md-validation'});
  const submit=button(title,save,{class:'btn primary',disabled:true});
  const upload=h('input',{type:'file',hidden:true,accept:isChart?'.mmd,.mermaid,.txt,.md':'.tex,.latex,.txt,.md'});
  let timer,revision=0,zoom=1;
  const drafts=new Map();
  if(target.value)drafts.set('',target.value);
  function refreshOptions(){
    templates.firstChild.disabled=!drafts.has('');
    updateChartTools();
  }
  let updateChartTools=()=>{};
  function setKind(next) {
    kind=next;
    for(const child of mode.children)child.setAttribute('aria-pressed',String(child.dataset.kind===kind));
    schedule();
  }
  function markCustom(){
    if(templates.value)drafts.set(templates.value,source.value);
    templates.value='';
    drafts.set('',source.value);
    refreshOptions();
    schedule();
  }
  const visual=h('div',{class:'md-visual'});
  const visualTab=button('Visual',()=>switchEditor(true));
  const rawTab=button(isChart?'Mermaid':'LaTeX',()=>switchEditor(false));
  let field;
  function updateSource(text){
    source.value=text;
    markCustom();
  }
  function refreshVisual(){
    if(visual.hidden)return;
    if(isChart){
      renderDiagramFields(h,visual,source.value,updateSource);
    }else if(field){
      field.setValue(source.value,{silenceNotifications:true});
      field.position=field.lastOffset;
    }
  }
  function switchEditor(showVisual){
    visual.hidden=!showVisual;
    source.hidden=showVisual;
    visualTab.setAttribute('aria-pressed',String(showVisual));
    rawTab.setAttribute('aria-pressed',String(!showVisual));
    if(showVisual)refreshVisual();
    else source.focus({preventScroll:true});
  }
  async function loadFormula(){
    try{
      const {MathfieldElement}=await import('../../lib/markdown/formula.mjs');
      if(!visual.isConnected)return;
      MathfieldElement.fontsDirectory=new URL('../../lib/markdown/fonts',import.meta.url).href;
      MathfieldElement.soundsDirectory=null;
      field=new MathfieldElement();
      field.mathVirtualKeyboardPolicy='manual';
      field.setAttribute('aria-label','Visual equation');
      visual.replaceChildren(field,h('small',{},'Click inside the equation to type or insert a symbol above.'));
      field.addEventListener('input',()=>updateSource(field.value));
      refreshVisual();
    }catch(error){
      console.warn('Visual equation editor unavailable',error);
      visualTab.disabled=true;
      if(visual.isConnected)switchEditor(false);
    }
  }
  function add(text){
    if(!visual.hidden && field){
      field.focus();
      field.insert(text,{format:'latex',selectionMode:'after'});
      if(source.value!==field.value)updateSource(field.value);
      return;
    }
    source.setRangeText(text,source.selectionStart,source.selectionEnd,'end');
    if(!source.hidden)source.focus();
    markCustom();refreshVisual();
  }
  function showMessage(text,error=false){
    canvas.removeAttribute('aria-busy');
    status.classList.toggle('error',error);
    status.textContent=text;
    canvas.replaceChildren(status);
  }
  function schedule(){
    const current=++revision;
    clearTimeout(timer);
    submit.disabled=true;
    if(!source.value.trim()){
      showMessage(isChart?'Enter a Mermaid definition.':'Enter a LaTeX expression.');
      return;
    }
    // Keep the last valid result in place until the next render is ready.
    canvas.setAttribute('aria-busy','true');
    timer=setTimeout(async()=>{
      try{
        if(kind==='inline' && source.value.trim().includes('\n'))throw Error('Use Display for a multiline equation.');
        if(isChart && /^```/m.test(source.value))throw Error('Enter only the Mermaid definition, without code fences.');
        const parsed=sourceRange(source.value.trim(),0,source.value.trim().length,isChart);
        const raw=formatBlock(parsed.value,kind);
        const {fragment}=renderDocument(raw,'');
        const el=fragment.querySelector(isChart?'.md-mermaid':'.md-math');
        if(!el || (!isChart && !el.querySelector('math')))throw Error(el?.querySelector('.md-invalid')?.title||'Check your LaTeX syntax and delimiters.');
        el.querySelectorAll('.md-copy-btn,.md-mermaid-head').forEach(n=>n.remove());
        const frame=h('div',{class:'md-formula-frame'},el);
        if(isChart){
          // Mermaid requires a connected container. Stage it outside the
          // visible layout so its temporary loading text never moves the dialog.
          frame.hidden=true;
          canvas.append(frame);
          try { await drawDiagrams(frame,app.diagrams); }
          finally { frame.remove(); }
          if(current!==revision||!dialog.open)return;
          frame.hidden=false;
        }
        const error=frame.querySelector('.md-invalid');
        if(error)throw Error(error.textContent);
        if(isChart&&!el.querySelector('svg'))throw Error('Check the diagram syntax.');
        canvas.replaceChildren(frame);
        if(isChart)layout(el.querySelector('svg'),positions(source.value));
        canvas.removeAttribute('aria-busy');
        submit.disabled=false;
      }catch(error){
        if(current!==revision)return;
        showMessage(String(error.message).replace(/^KaTeX parse error: /,'').slice(0,240),true);
      }
    },isChart?260:85);
  }
  function save(){
    if(submit.disabled)return;
    const {from,to}=target;
    const doc=view.state.doc;
    const start=kind!=='inline' && doc.lineAt(from).from<from?'\n\n':'';
    const end=kind!=='inline' && doc.lineAt(to).to>to?'\n\n':'';
    const trimmed=source.value.trim();
    const insert=start+formatBlock(sourceRange(trimmed,0,trimmed.length,isChart).value,kind)+end;
    close();
    view.dispatch({changes:{from,to,insert},selection:{anchor:from+insert.length},scrollIntoView:true,userEvent:'input'});
    view.focus();
  }
  function loadText(value){
    const text=value.replace(/\r\n?/g,'\n').trim();
    const parsed=sourceRange(text,0,text.length,isChart);
    source.value=parsed.value;
    if(parsed.kind)setKind(parsed.kind);
    markCustom();refreshVisual();
  }
  async function importFile(file){
    if(!file)return;
    try{const text=await file.text();if(source.isConnected)loadText(text);}
    catch{showMessage('Unable to read this file.',true);}
  }
  source.oninput=markCustom;
  source.onpaste=e=>{
    const text=e.clipboardData.getData('text/plain').trim();
    if(source.selectionEnd-source.selectionStart===source.value.length && sourceRange(text,0,text.length,isChart).kind){
      e.preventDefault();loadText(text);
    }
  };
  upload.onchange=()=>{importFile(upload.files[0]);upload.value='';};
  templates.onchange=()=>{
    source.value=drafts.get(templates.value)??library[templates.value];
    source.setSelectionRange(source.value.length,source.value.length);
    refreshVisual();
    source.scrollTop=0;
    schedule();
  };
  const settings=h('div',{class:'md-composer-settings'},h('label',{},isChart?'Diagram type':'Template',templates));
  if(isChart){
    const direction=select('Diagram direction',['Left to right','Top to bottom','Right to left','Bottom to top']);
    const directions=['LR','TD','RL','BT'];
    const updateDirection=()=>{
      const match=/^(?:graph|flowchart)\s+(LR|TD|TB|RL|BT)\b/m.exec(source.value);
      direction.disabled=!match;
      direction.selectedIndex=match?directions.indexOf(match[1]==='TB'?'TD':match[1]):-1;
    };
    direction.onchange=()=>{
      source.value=placed(source.value,new Map()).replace(/^(graph|flowchart)\s+(LR|TD|TB|RL|BT)\b/m,'$1 '+directions[direction.selectedIndex]);
      markCustom();refreshVisual();
    };
    settings.append(h('label',{},'Direction',direction));
    const shape=select('Add flowchart element',Object.keys(shapes));
    shape.prepend(h('option',{value:'',disabled:true},'+ Flowchart element'));shape.value='';
    shape.onchange=()=>{
      source.setSelectionRange(source.value.length,source.value.length);
      add('\n  '+shapes[shape.value]);shape.value='';
    };
    settings.append(h('label',{},'Add element',shape));
    updateChartTools=()=>{
      updateDirection();
      shape.disabled=direction.disabled;
      shape.firstChild.textContent=shape.disabled?'Flowcharts only':'+ Flowchart element';
    };
    templates.addEventListener('change',refreshOptions);
    refreshOptions();
    tools.hidden=true;
  }else{
    const group=select('Symbol category',Object.keys(mathTools));
    for(const key of ['inline','display'])mode.append(button(key==='inline'?'Inline':'Display',()=>setKind(key),{'data-kind':key,'aria-pressed':String(kind===key)}));
    settings.append(h('label',{},'Symbols',group),h('div',{},'Layout',mode));
    group.onchange=()=>{
      tools.scrollTop=0;
      tools.replaceChildren(...mathTools[group.value].map(expr=>{
        const b=button('',()=>add(expr+(/\\[a-z]+$/i.test(expr)?' ':'')),{title:expr,'aria-label':expr});
        katex.render(expr,b,{output:'mathml',throwOnError:false,trust:false});
        return b;
      }));
    };
    group.onchange();
  }
  const editor=h('section',{},h('div',{class:'md-composer-row'},h('div',{class:'md-editor-tabs',role:'group','aria-label':'Editing mode'},visualTab,rawTab),upload,
    button('Import file',()=>upload.click()),button('Clear',()=>{updateSource('');refreshVisual();(visual.hidden?source:field)?.focus();})),source,visual);
  const zoomButton=button('100%',()=>scale(1),{title:'Reset preview zoom'});
  function scale(next){
    zoom=Math.max(.5,Math.min(3,next));
    canvas.style.setProperty('--preview-scale',zoom);
    zoomButton.textContent=Math.round(zoom*100)+'%';
  }
  const preview=h('section',{},h('div',{class:'md-composer-row'},h('strong',{},'Preview'),
    button('−',()=>scale(zoom-.25),{'aria-label':'Zoom out'}),zoomButton,button('+',()=>scale(zoom+.25),{'aria-label':'Zoom in'})),canvas);
  dialog.classList.add('md-composer');
  dialog.dataset.kind=label;
  dialog.setAttribute('aria-label',title);
  dialog.replaceChildren(header,settings,tools,h('div',{class:'md-composer-body'},editor,preview),
    h('footer',{},h('small',{},'Ctrl + Enter to '+verb.toLowerCase()),button('Cancel',close,{class:'btn'}),submit));
  dialog.ondrop=e=>{e.preventDefault();e.stopPropagation();importFile(e.dataTransfer.files[0]);};
  dialog.ondragover=e=>{e.preventDefault();e.stopPropagation();};
  dialog.onkeydown=e=>{
    if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();save();}
  };
  dialog.onclose=()=>{
    ++revision;clearTimeout(timer);
    dialog.replaceChildren();
    dialog.onkeydown=dialog.ondrop=dialog.ondragover=null;
    if(!app.destroyed)view.focus();
  };
  source.setSelectionRange(source.value.length,source.value.length);
  switchEditor(true);
  dialog.showModal();
  if(!isChart)loadFormula();
  refreshOptions();
  schedule();
}

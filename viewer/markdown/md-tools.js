import {h,icon,placeAnchoredPop} from '../util.js';
import {tableFields,imageFields} from './md-insert.js';

const paths={
  Link:'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  Table:'M3 4h18v16H3zM3 9h18M3 14.5h18M9 9v11M15 9v11',
  Quote:'M4 6h6v7q0 5-6 6l3-6H4zM14 6h6v7q0 5-6 6l3-6h-3z',
  'Bullet list':'M3 6h1m5 0h12M3 12h1m5 0h12M3 18h1m5 0h12',
  'Numbered list':'M3 4h1v5m-2 5q2-4 4 0l-4 5h4M10 6h11M10 12h11M10 18h11',
  'Task list':'M2 5l2 2 3-4M2 12l2 2 3-4M2 19l2 2 3-4M11 6h10M11 13h10M11 20h10',
  'Display equation':'M4 14h3l3 6 4-16h7M15 12l6 6M21 12l-6 6',
  'Inline code':'M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16',
  'Mermaid flowchart':'M9 3h6v5H9zM2 16h7v5H2zM15 16h7v5h-7zM12 8v4M5 16v-4h14v4',
};
const symbols={Image:'image',Undo:'undo',Redo:'redo',Preview:'eye',Insert:'plus',Highlight:'highlight',Underline:'underline',Strikethrough:'strike'};
const letters={Bold:'B',Italic:'I',Superscript:'x²',Subscript:'x₂'};
function glyph(name) {
  if(paths[name])return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+paths[name]+'"/></svg>';
  if(letters[name])return '<span class="md-letter">'+letters[name]+'</span>';
  return icon(symbols[name]||'code');
}

const sections=[
  ['Editing',['Undo','Redo']],
  ['Text formatting',['Bold','Italic','Underline','Strikethrough','Highlight','Inline code','Superscript','Subscript','Clear formatting']],
  ['Lists and paragraphs',['Bullet list','Numbered list','Task list','Quote','Callout','Horizontal rule']],
  ['Links and media',['Link','Image','Table','Footnote']],
  ['Math and diagrams',['Inline math','Display equation','Mermaid flowchart','Mermaid sequence','Mermaid class diagram','Mermaid pie chart']],
  ['Code and HTML',['Code block','HTML disclosure','HTML keyboard key','HTML block','HTML comment']],
];
const synonyms={'Display equation':'LaTeX math formula','Inline math':'LaTeX equation formula','Quote':'quotation blockquote','Task list':'checkbox checklist','Image':'picture photo','Horizontal rule':'divider separator','HTML disclosure':'details summary'};
const labels={'Display equation':'Equation','Mermaid flowchart':'Flowchart','Mermaid sequence':'Sequence diagram','Mermaid class diagram':'Class diagram','Mermaid pie chart':'Pie chart'};
const shortcuts={Bold:'Ctrl+B',Italic:'Ctrl+I',Link:'Ctrl+K',Undo:'Ctrl+Z',Redo:'Ctrl+Shift+Z',Insert:'Ctrl+Shift+I'};

export function makeTools(app,heading,execute){
  const bar=h('div',{class:'md-tools',role:'group','aria-label':'Markdown editing tools'});
  const palette=app.palette=h('dialog',{class:'md-insert','aria-label':'All Markdown tools'});
  const search=h('input',{type:'search',placeholder:'Find a tool or insert a block…','aria-label':'Search Markdown tools'});
  const results=h('div',{class:'md-results'});
  palette.append(search,results);
  app.insertDialog=h('dialog',{class:'md-setup','aria-label':'Insert content'});
  document.body.append(palette,app.insertDialog);
  const use=name=>{
    if(palette.open)palette.close();
    if(name==='Preview')return app.togglePreview();
    if(name==='Insert')return app.insertBlock();
    if(!app.sourceVisible)app.setMode('edit');
    execute(name);
  };
  function refresh(){
    const q=search.value.trim().toLowerCase();
    results.replaceChildren();
    for(const [category,items] of sections){
      const matches=items.filter(n=>[category,n,synonyms[n]].join(' ').toLowerCase().includes(q));
      if(!matches.length)continue;
      results.append(h('h3',{},category));
      for(const name of matches)results.append(h('button',{type:'button',onclick:()=>use(name),html:glyph(name)+'<span>'+(labels[name]||name)+'</span>'+(shortcuts[name]?'<kbd>'+shortcuts[name]+'</kbd>':'')}));
    }
    if(!results.childElementCount)results.append(h('p',{},'No matching tools'));
    results.scrollTop=0;
  }
  search.oninput=refresh;
  palette.onkeydown=e=>{
    const items=[search,...results.querySelectorAll('button')];
    if(e.key==='Enter'&&e.target===search){e.preventDefault();items[1]?.click();}
    if(['ArrowDown','ArrowUp'].includes(e.key)){
      e.preventDefault();
      items[(items.indexOf(e.target)+(e.key==='ArrowDown'?1:-1)+items.length)%items.length].focus();
    }
  };
  app.insertBlock=()=>{search.value='';refresh();palette.showModal();search.focus();};
  const tool=name=>{
    const label=name==='Mermaid flowchart'?'Diagram':labels[name]||name;
    const title=shortcuts[name]?label+' ('+shortcuts[name]+')':label;
    const text=name==='Insert'?'<span>'+label+'</span>':'';
    return h('button',{type:'button',class:'ib',title,'data-tool':name,'aria-label':label,html:glyph(name)+text,onclick:()=>use(name)});
  };
  const group=(label,...names)=>h('div',{class:'group',role:'group','aria-label':label},...names.map(tool));
  app.previewBtn=tool('Preview');
  bar.append(group('History','Undo','Redo'),heading,group('Format','Bold','Italic','Underline','Strikethrough','Inline code'),
    group('Paragraphs','Bullet list','Numbered list','Task list','Quote'),
    group('Insert elements','Link','Image','Table','Display equation','Mermaid flowchart'),tool('Insert'));
  return bar;
}

export function setupInsert(app,name,apply){
  const view=app.editor;
  const tool=app.toolbar.querySelector('[data-tool="'+name+'"]');
  const anchor=tool?.offsetWidth?tool:app.toolbar.querySelector('[data-tool=Insert]');
  const toggle=app.activeInsert===name;
  app.closeInsert?.();
  if(toggle)return;
  app.closeAppearancePop();
  const dialog=h('div',{class:'tool-pop md-setup md-flyout',role:'dialog'});
  const listeners=new AbortController();
  const signal=listeners.signal;
  const place=()=>{
    const r=anchor.getBoundingClientRect();
    dialog.style.maxHeight=Math.max(100,innerHeight-r.bottom-22)+'px';
    placeAnchoredPop(dialog,anchor);
  };
  const observer=new ResizeObserver(place);
  const dismiss=(focus=true)=>{
    listeners.abort();
    observer.disconnect();
    dialog.remove();
    anchor.setAttribute('aria-expanded','false');
    app.closeInsert=null;
    app.activeInsert=null;
    if(focus && !app.destroyed)view.focus();
  };
  app.activeInsert=name;
  app.closeInsert=dismiss;
  anchor.setAttribute('aria-expanded','true');
  const selection=view.state.sliceDoc(view.state.selection.main.from,view.state.selection.main.to);
  const submit=h('button',{class:'btn primary',type:'submit'},'Insert '+name.toLowerCase());
  const form=h('form');
  dialog.setAttribute('aria-label','Insert '+name.toLowerCase());
  dialog.dataset.kind=name;
  const close=h('button',{class:'ib',type:'button','aria-label':'Close',html:icon('x'),onclick:()=>dismiss()});
  form.append(h('header',{},h('span',{class:'md-form-icon',html:glyph(name)}),h('h2',{},'Insert '+name.toLowerCase()),close));
  let build;
  if(name==='Table') build=tableFields(form,selection,submit);
  else if(name==='Image') build=imageFields(form,selection,submit);
  else {
    const caption=h('input',{value:selection,placeholder:'Text to display'});
    const url=h('input',{required:true,placeholder:'https://example.com'});
    form.append(h('label',{},'Link text',caption),h('label',{},'Destination',url));
    build=()=>{
      const href=url.value.trim().replaceAll(' ','%20').replaceAll('(','%28').replaceAll(')','%29');
      if(!href || /^(javascript|vbscript):/i.test(href)){url.setCustomValidity('Enter a valid address.');url.reportValidity();return;}
      return '['+(caption.value||href).replace(/[[\]]/g,'\\$&')+']('+href+')';
    };
    url.oninput=()=>url.setCustomValidity('');
  }
  form.append(h('footer',{},h('button',{type:'button',class:'btn',onclick:()=>dismiss()},'Cancel'),submit));
  form.onsubmit=e=>{
    e.preventDefault();
    if(submit.disabled)return;
    const value=build();
    if(!value)return;
    dismiss(false);
    apply(value);
  };
  form.ondrop=e=>{e.preventDefault();e.stopPropagation();};
  dialog.append(form);
  document.body.append(dialog);
  observer.observe(dialog);
  observer.observe(anchor);
  place();
  window.addEventListener('resize',place,{signal});
  document.addEventListener('pointerdown',e=>{
    if(!dialog.contains(e.target) && !anchor.contains(e.target))dismiss(false);
  },{capture:true,signal});
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'){
      e.preventDefault();e.stopPropagation();dismiss();
    }
  },{capture:true,signal});
  dialog.addEventListener('keydown',e=>e.stopPropagation(),{signal});
  if(name==='Table')dialog.tabIndex=-1;
  (name==='Table'?dialog:dialog.querySelector('input:not([hidden]),.md-source-tabs button'))?.focus({preventScroll:true});
}

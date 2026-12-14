import {h,icon,clamp} from '../util.js';

import {mimeTypeForImagePath} from './md-images.js';

function button(label,onclick,attrs={}) {
  return h('button',{type:'button',onclick,...attrs},label);
}

export function tableFields(form,selection,submit) {
  const data=selection.split('\n').map(line=>line.split('\t'));
  const minCols=data.reduce((n,row)=>Math.max(n,row.length),1);
  const minRows=data.length;
  const summary=h('output',{'aria-live':'polite'});
  const grid=h('div',{class:'md-size-grid','aria-hidden':'true'});
  const warning=h('div',{class:'md-field-error',role:'alert'});
  function stepper(label,initial,max) {
    const input=h('input',{type:'number',inputmode:'numeric',min:1,max,value:Math.min(initial,max),required:true,'aria-label':label});
    const change=delta=>{
      input.value=clamp(+input.value+delta,1,max);
      refresh();
    };
    const less=button('−',()=>change(-1),{'aria-label':'Decrease '+label.toLowerCase()});
    const more=button('+',()=>change(1),{'aria-label':'Increase '+label.toLowerCase()});
    const control=h('div',{class:'md-count'},h('span',{},label),h('div',{},less,input,more));
    input.oninput=()=>refresh();
    return {input,control,update(){
      less.disabled=+input.value<=1;
      more.disabled=+input.value>=max;
    }};
  }
  const columns=stepper('Columns',Math.max(3,minCols),40);
  const rows=stepper('Data rows',Math.max(2,minRows),500);
  const width=10,height=6;
  function draw(x,y){
    summary.textContent=x+' × '+y;
    for(const cell of grid.children) {
      const selected=+cell.dataset.x<=x && +cell.dataset.y<=y;
      cell.classList.toggle('chosen',selected);
      cell.classList.toggle('corner',+cell.dataset.x===x && +cell.dataset.y===y);
    }
  }
  function refresh(){
    columns.update();rows.update();
    const x=+columns.input.value,y=+rows.input.value;
    draw(x,y);
    const valid=columns.input.validity.valid && rows.input.validity.valid;
    warning.textContent=!valid?'Use 1–40 columns and 1–500 data rows.':
      x<minCols||y<minRows?'The selected text needs at least '+minCols+' columns and '+minRows+' data rows.':'';
    submit.disabled=!!warning.textContent;
  }
  for(let y=1;y<=height;y++)for(let x=1;x<=width;x++){
    const cell=button('',()=>{
      columns.input.value=x;
      rows.input.value=y;
      refresh();
    },{'data-x':x,'data-y':y,tabindex:-1});
    cell.onpointerenter=()=>draw(x,y);
    grid.append(cell);
  }
  grid.onpointerleave=refresh;
  form.append(h('section',{class:'md-grid-panel'},
      h('div',{},h('span',{},'Select table size'),summary),grid),
    h('div',{class:'md-counts'},columns.control,rows.control),
    h('small',{},'A header row is added above your data.'),warning);
  refresh();
  return ()=>{
    const row=fn=>'| '+Array.from({length:+columns.input.value},(_,i)=>fn(i)).join(' | ')+' |';
    const lines=Array.from({length:+rows.input.value},(_,r)=>row(c=>(data[r]?.[c]||'').replaceAll('|','\\|')));
    return [row(i=>'Column '+(i+1)),row(()=>'---'),...lines].join('\n');
  };
}

export function imageFields(form,selection,submit) {
  let local=true,embedded='',version=0,loading=false;
  const fileTab=button('From device',()=>switchTo(true));
  const pathTab=button('URL or path',()=>switchTo(false));
  const tabs=h('div',{class:'md-source-tabs',role:'group','aria-label':'Image source'},fileTab,pathTab);
  const picker=h('input',{type:'file',accept:'image/*,.avif,.svg,.ico,.jxl,.heic,.heif,.tif,.tiff',hidden:true});
  const error=h('div',{role:'alert',class:'md-field-error'});
  const browse=button('Choose image',()=>picker.click(),{class:'btn'});
  const drop=h('div',{class:'md-image-drop'},
    h('span',{class:'md-drop-icon',html:icon('image')}),
    h('strong',{},'Drop or paste an image here'),h('small',{},'Choose any image file'),browse);
  const picture=h('img',{alt:'Selected image preview'});
  const info=h('div',{class:'md-image-info'});
  const replace=button('Replace',()=>picker.click(),{class:'btn'});
  const preview=h('div',{class:'md-image-preview',hidden:true},picture,h('div',{},info,replace));
  const localPane=h('div',{},picker,drop,preview,h('small',{},'The image will be embedded in your Markdown file.'));
  const url=h('input',{type:'text',placeholder:'https://example.com/photo.jpg or images/photo.jpg',autocomplete:'off'});
  const pathPane=h('label',{},'Image URL or relative path',url);
  const caption=h('input',{placeholder:'Describe the image for screen readers',value:selection});
  function sync(){
    submit.disabled=local?(loading||!embedded):!url.value.trim();
  }
  function switchTo(useFile){
    local=useFile;
    localPane.hidden=!local;pathPane.hidden=local;
    fileTab.setAttribute('aria-pressed',String(local));
    pathTab.setAttribute('aria-pressed',String(!local));
    error.textContent='';
    sync();
    if(!local)url.focus();
  }
  async function load(file){
    if(!file)return;
    switchTo(true);
    const current=++version;
    embedded='';
    preview.hidden=true;
    drop.hidden=false;
    loading=true;
    sync();
    try{
      const type=mimeTypeForImagePath(file.name,file.type,await file.slice(0,512).arrayBuffer());
      if(!/^image\/[a-z0-9.+-]+$/i.test(type))throw Error();
      const src=await new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result);
        reader.onerror=reject;
        reader.readAsDataURL(file.slice(0,file.size,type));
      });
      const image=new Image();
      image.src=src;
      const decoded=await image.decode().then(()=>true,()=>false);
      if(current!==version||!form.isConnected)return;
      embedded=src;
      picture.hidden=!decoded;
      if(decoded)picture.src=src;
      const size=file.size<1048576?Math.ceil(file.size/1024)+' KB':(file.size/1048576).toFixed(1)+' MB';
      info.replaceChildren(h('strong',{title:file.name},file.name),h('small',{},(decoded?image.naturalWidth+' × '+image.naturalHeight+' px':'No browser preview · Embed original')+' · '+size));
      preview.hidden=false;
      drop.hidden=true;
    }catch{
      if(current===version)error.textContent='Could not read this image. Choose a different file.';
    }finally{
      if(current===version){loading=false;sync();}
    }
  }
  picker.onchange=()=>{load(picker.files[0]);picker.value='';};
  url.oninput=()=>{error.textContent='';sync();};
  form.ondragover=e=>{e.preventDefault();e.stopPropagation();localPane.classList.add('dragging');};
  form.ondragleave=e=>{if(!form.contains(e.relatedTarget))localPane.classList.remove('dragging');};
  form.addEventListener('drop',e=>{
    e.preventDefault();e.stopPropagation();
    localPane.classList.remove('dragging');
    load(e.dataTransfer.files[0]);
  });
  form.onpaste=e=>{
    const file=e.clipboardData.files[0];
    if(file){e.preventDefault();load(file);}
  };
  form.append(tabs,localPane,pathPane,error,h('label',{},'Alt text',caption));
  switchTo(true);
  return ()=>{
    const href=local?embedded:url.value.trim().replaceAll('\\','/').replaceAll(' ','%20').replaceAll('(','%28').replaceAll(')','%29');
    if(!href || /^(?:javascript|vbscript):/i.test(href)){
      error.textContent='Enter a valid image URL or file path.';
      return;
    }
    return '!['+caption.value.replace(/[[\]]/g,'\\$&')+']('+href+')';
  };
}

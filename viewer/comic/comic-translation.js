import {h,toast,modal,getSettings} from '../util.js';
import {translatePopover} from './comic-translate-pop.js';
import {readingQueue} from './comic-window.js';
import {spokenDialogue} from './comic-dialogue.js';
import {makeEnglishWorker} from '../ocr-worker.js';
import {recognizePage,dialogue} from './comic-ocr.js';

async function request(text,lang){
  if(lang==='en')return text;
  const reply=await chrome.runtime.sendMessage({type:'ink:translate',text,tl:lang,sl:'en'});
  const translated=reply?.data?.translation?.trim();
  if(!reply?.ok||!translated)throw Error('Could not translate the page. Check your connection and try again.');
  return translated;
}

export function comicTranslation(comic){
  const wrap=comic.wrapEl, pages=comic.pagesEl;
  const cache=new Map(),visible=new Map();
  const manual=new Map(),failed=new Set();
  let conversational=true,lang='en',ready=false,auto=false;
  let worker,job,closed=false,idle,recognition,timer,revision=0,settleAt=0;
  const advance=readingQueue();
  const spread=()=>comic.s.mode==='double'?comic.shown||1:1;
  let queue=advance(comic.i,comic.pages.length,spread());
  const pop=translatePopover(()=>{
    const indices=queue;
    const done=indices.filter(i=>valid(cache.get(i))).length;
    const range=indices.length===1?'Page '+(comic.i+1):
      'Pages '+(Math.min(...indices)+1)+'–'+(Math.max(...indices)+1);
    const status=auto?range+' · '+done+' ready'+(job?' · '+job.status:''):
      job?.status||'Right-click a page to translate it on its own.';
    return {lang,conversational,auto,ready,status,busy:!!job};
  },on=>{
    auto=on;manual.clear();failed.clear();
    job?.abort.abort();
    sync();
  });
  const button=pop.button;
  function settings(s){
    if(closed)return;
    const next=s.targetLang||'en';
    const changed=!ready||next!==lang;
    const spoken=s.comicConversationalSinhala!==false;
    if(changed||spoken!==conversational){
      for(const i of [...visible.keys()])hide(i);
    }
    conversational=spoken;
    if(!changed){sync();return;}
    ++revision;
    job?.abort.abort();
    lang=next;
    failed.clear();
    ready=true;
    sync();
  }
  const onSettings=(changes,area)=>{
    if(area==='local'&&changes.settings)settings(changes.settings.newValue||{});
  };
  chrome.storage.onChanged.addListener(onSettings);
  getSettings().then(s=>{if(!revision)settings(s);}).catch(()=>settings({}));
  const resize=new ResizeObserver(position);
  resize.observe(wrap);
  resize.observe(pages);
  function position(){
    const origin=wrap.getBoundingClientRect();
    for(const {layer,img} of visible.values()){
      const r=img.getBoundingClientRect();
      Object.assign(layer.style,{left:(r.left-origin.left+wrap.scrollLeft)+'px',
        top:(r.top-origin.top+wrap.scrollTop)+'px',width:r.width+'px',height:r.height+'px'});
    }
  }
  function hide(index){
    const item=visible.get(index);
    if(!item)return;
    resize.unobserve(item.img);
    item.layer.remove();
    visible.delete(index);
  }
  function stopWorker(){
    clearTimeout(idle);
    // Tesseract encodes the canvas asynchronously before posting to its worker.
    // Let a pending recognition settle so cancellation cannot post to a dead worker.
    const retiring=worker;
    worker=null;
    if(retiring)Promise.allSettled([retiring,recognition]).then(async ([result])=>{
      if(result.status==='fulfilled')await result.value.terminate();
    }).catch(()=>{});
    recognition=null;
  }
  function image(index){
    return pages.querySelector('img[data-comic-page="'+index+'"]');
  }
  function indices(){
    const result=queue.slice(0,auto?queue.length:spread());
    // A webtoon viewport can straddle multiple pages. A right-click applies
    // to the image under the pointer even before it becomes the active page.
    if(comic.s.mode==='vertical'){
      for(const img of pages.querySelectorAll('img[data-comic-page]')){
        const index=Number(img.dataset.comicPage);
        if(manual.has(index)&&!result.includes(index))result.push(index);
      }
    }
    return result;
  }
  function wants(i){return manual.get(i)??auto;}
  function valid(record){
    return record?.lang===lang;
  }
  function sync(){
    if(closed)return;
    const moved=queue[0]!==comic.i;
    queue=advance(comic.i,comic.pages.length,spread());
    if(moved){
      settleAt=comic.s.mode==='vertical'?performance.now()+90:0;
      // Retry a transient prefetch failure once the reader reaches that page.
      for(const i of queue.slice(0,spread())){
        if(cache.get(i)?.regions.length!==0)failed.delete(i);
      }
    }
    const windowPages=indices();
    // Keep cached captions on adjacent images while they straddle the viewport.
    // Displaying a cached neighbour must never enqueue more OCR.
    const displayPages=new Set(windowPages);
    if(auto&&comic.s.mode==='vertical'){
      for(const img of pages.querySelectorAll('img[data-comic-page]')){
        const i=Number(img.dataset.comicPage);
        if(valid(cache.get(i)))displayPages.add(i);
      }
    }
    for(const [i,item] of visible){
      if(!item.img.isConnected||!displayPages.has(i)||!!item.lang!==!!(wants(i)&&valid(cache.get(i))))hide(i);
    }
    for(const i of displayPages){
      const record=cache.get(i),img=image(i);
      if(!img||!record?.regions.length||visible.has(i))continue;
      if(wants(i)&&valid(record))display(i,img,record.regions,lang);
    }
    if(job){
      const shown=queue.slice(0,spread());
      const needsPage=moved&&auto&&shown.some(i=>wants(i)&&!valid(cache.get(i))&&!failed.has(i));
      if(!windowPages.includes(job.index)||(needsPage&&!shown.includes(job.index)))job.abort.abort();
    }
    pop.refresh();
    position();
    if(job||!ready)return;
    clearTimeout(timer);
    const next=windowPages.find(i=>wants(i)&&!failed.has(i)&&!valid(cache.get(i)));
    if(next==null)return;
    // Coalesce fast scroll jumps before starting expensive OCR on transient pages.
    const delay=Math.max(0,settleAt-performance.now());
    timer=setTimeout(()=>processPage(next),delay);
  }
  function editCaption(index,label){
    const page=visible.get(index);
    const region=page.regions[Array.from(page.layer.children).indexOf(label)];
    if(!region)return;
    const source=h('textarea',{class:'inp',rows:3,lang:'en',spellcheck:true});
    const output=h('textarea',{class:'inp',rows:4,lang:page.lang,dir:'auto'});
    source.value=region.text;
    output.value=region.translation;
    const retry=h('button',{type:'button',class:'btn ghost'},'Translate corrected text');
    const status=h('small',{role:'status'});
    retry.onclick=async()=>{
      const input=source.value.trim();
      if(!input)return;
      retry.disabled=source.disabled=output.disabled=true;
      status.textContent='Translating…';
      try{
        const answer=await request(page.lang==='en'?input:dialogue(input),page.lang);
        output.value=conversational?spokenDialogue(answer,page.lang):answer;
        status.textContent='';
      }catch(err){status.textContent=err.message;}
      finally{retry.disabled=source.disabled=output.disabled=false;}
    };
    const body=h('div',{class:'comic-caption-editor'},
      h('label',{},'Recognized English',source),retry,h('label',{},'On-page text',output),status);
    modal({title:'Edit caption',width:470,body,actions:[
      {label:'Cancel',cls:'ghost'},
      {label:'Apply',cls:'primary',run:()=>{
        if(retry.disabled)return false;
        if(!source.value.trim()||!output.value.trim()){status.textContent='Fill in both fields.';return false;}
        if(closed||visible.get(index)!==page)return;
        region.text=source.value.trim();
        region.translation=output.value.trim();
        region.edited=true;
        display(index,page.img,page.regions,page.lang);
      }},
    ]});
    source.focus();
  }
  function menu(index,label){
    const result=visible.get(index);
    const actions=[];
    if(result?.lang&&label&&result.layer.contains(label))actions.push({icon:'edit',label:'Edit caption',run:()=>editCaption(index,label)});
    if(result?.lang||job?.index===index){
      actions.push({icon:result?.lang?'eye':'stop',label:result?.lang?'Show original page':'Cancel translation',run:()=>{
        manual.set(index,false);
        if(job?.index===index)job.abort.abort();
        sync();
      }});
    }
    if(result?.lang||job?.index!==index)actions.push({
      icon:'translate',label:result?.lang?'Translate again':'Translate page',run:()=>{
        if(result?.lang)cache.get(index).lang=null;
        failed.delete(index);
        manual.set(index,true);
        if(job&&job.index!==index)job.abort.abort();
        sync();
      }});
    return actions;
  }
  function display(index,img,regions,lang){
    hide(index);
    const layer=h('div',{class:'comic-translation',lang});
    for(const region of regions){
      if(!region.edited&&region.raw)region.translation=conversational?spokenDialogue(region.raw,lang):region.raw;
      const text=h('span',{dir:'auto'},region.translation);
      const label=h('button',{type:'button',class:'comic-balloon',title:region.text,
        'aria-label':region.translation,'aria-pressed':'false',
        style:{left:region.x*100+'%',top:region.y*100+'%',width:region.w*100+'%',height:region.h*100+'%'}},text);
      if(region.strips){
        label.classList.add('masked');
        for(const [x,y,w,hgt] of region.strips){
          label.prepend(h('i',{'aria-hidden':'true',style:{left:100*(x-region.x)/region.w+'%',
            top:100*(y-region.y)/region.h+'%',width:100*w/region.w+'%',height:100*hgt/region.h+'%'}}));
        }
      }
      if(region.paper){
        const [r,g,b]=region.paper;
        label.style.setProperty('--paper','rgb('+region.paper.join(',')+')');
        label.style.color=(r*.299+g*.587+b*.114)<130?'white':'#151515';
      }
      label.onclick=e=>{
        e.stopPropagation();
        const original=label.classList.toggle('original');
        label.setAttribute('aria-pressed',String(original));
        label.setAttribute('aria-label',original?region.text:region.translation);
        label.title=original?region.translation:region.text;
      };
      layer.append(label);
    }
    layer.dataset.comicPage=index;
    visible.set(index,{img,layer,regions,lang});
    wrap.append(layer);
    resize.observe(img);
    position();
    // Size in page units so zooming never needs another OCR or translation pass.
    const fits=Array.from(layer.children,(label,i)=>({label,low:.35,high:Math.min(2.6,regions[i].lineHeight*145||2.6)}));
    for(let step=0;step<7;step++){
      for(const f of fits){
        f.size=(f.low+f.high)/2;
        f.label.style.fontSize=f.size+'cqw';
      }
      for(const f of fits){
        const el=f.label;
        const text=el.lastElementChild;
        if(text.scrollHeight>el.clientHeight||text.scrollWidth>el.clientWidth)f.high=f.size;
        else f.low=f.size;
      }
    }
    for(const {label,low} of fits)label.style.fontSize=low*.97+'cqw';
  }
  async function processPage(index){
    if(closed||job||!ready||!wants(index)||!indices().includes(index))return;
    const target=lang;
    const abort=new AbortController(),signal=abort.signal;
    const current=job={index,abort,status:'Recognizing page '+(index+1)+'…'};
    pop.refresh();
    clearTimeout(idle);
    try{
      let regions=cache.get(index)?.regions;
      if(!regions){
        let img=image(index);
        if(!img){
          img=new Image();
          img.src=await comic.url(index);
        }
        if(!img.naturalWidth)await img.decode();
        signal.throwIfAborted();
        const engine=await (worker??=makeEnglishWorker());
        signal.throwIfAborted();
        recognition=recognizePage(engine,img);
        regions=await recognition;
        signal.throwIfAborted();
        if(cache.size>=24){
          const old=[...cache.keys()].find(i=>!indices().includes(i));
          cache.delete(old);
        }
        cache.set(index,{regions});
      }
      if(!regions.length){
        if(index===comic.i||manual.get(index))toast('No readable English text found on this page.');
        failed.add(index);
        return;
      }
      current.status='Translating page '+(index+1)+'…';
      pop.refresh();
      const translated=[];
      for(let i=0;i<regions.length;){
        const batch=[regions[i++]];
        let length=batch[0].text.length;
        while(i<regions.length&&length+regions[i].text.length<1200&&batch.length<16){
          length+=regions[i].text.length+1;
          batch.push(regions[i++]);
        }
        const inputs=batch.map(b=>target==='en'?b.text:dialogue(b.text));
        signal.throwIfAborted();
        const lines=(await request(inputs.join('\n'),target)).split(/\r?\n/);
        signal.throwIfAborted();
        const drafts=[];
        for(let j=0;j<batch.length;j++){
          drafts.push(lines.length===batch.length&&lines[j].trim()?lines[j].trim():await request(inputs[j],target));
          signal.throwIfAborted();
        }
        signal.throwIfAborted();
        for(const [j,b] of batch.entries())translated.push({...b,translation:drafts[j],raw:drafts[j],edited:false});
      }
      cache.set(index,{lang:target,regions:translated});
    }catch(err){
      if(!signal.aborted){
        failed.add(index);
        if(index===comic.i||manual.get(index))toast(err.message||'Could not translate this page.','err');
        if(!cache.has(index))stopWorker();
      }
    }finally{
      job=null;
      if(!closed){idle=setTimeout(stopWorker,45000);sync();}
    }
  }
  return {button,menu,sync,destroy(){
    closed=true;job?.abort.abort();stopWorker();resize.disconnect();pop.close();
    clearTimeout(timer);
    chrome.storage.onChanged.removeListener(onSettings);
    for(const index of visible.keys())hide(index);
    cache.clear();
  }};
}

import {h,icon,placeAnchoredPop,toast,setSettings} from '../util.js';

export function translatePopover(state,changeMode){
  let pop,events,refresh;
  const button=h('button',{class:'btn ghost comic-translate-btn',title:'Translate',type:'button',
    'aria-label':'Translate','aria-haspopup':'dialog','aria-expanded':'false',onclick:toggle},
    h('span',{html:icon('translate')}),h('span',{},'Translate'));
  function close(){
    events?.abort();pop?.remove();pop=refresh=null;
    button.setAttribute('aria-expanded','false');
  }
  function toggle(){
    if(pop)return close();
    events=new AbortController();
    const signal=events.signal;
    const status=h('small',{role:'status'});
    const target=h('select',{'aria-label':'Translate to',title:'Default translation language',
      onchange:async()=>{
        try{await setSettings({targetLang:target.value});}
        catch{refresh?.();toast('Could not save the language.','err');}
      }},(window.InkLookup?.LANGS||[]).map(([code,name])=>h('option',{value:code},name)));
    const option=(name,setting)=>{
      const input=h('input',{type:'checkbox',role:'switch',onchange:async()=>{
        try{await setSettings({[setting]:input.checked});}
        catch{refresh?.();toast('Could not save translation settings.','err');}
      }});
      return {input,row:h('label',{class:'comic-translate-row'},name,input)};
    };
    const si=option('Conversational Sinhala','comicConversationalSinhala');
    const action=h('button',{type:'button',class:'btn primary',onclick:()=>changeMode(!state().auto)});
    const options=h('details',{class:'comic-translate-options'},
      h('summary',{},'Translation options'),si.row,
      h('small',{},'Right-click a page to translate it separately.'));
    options.ontoggle=()=>{if(pop)placeAnchoredPop(pop,button);};
    pop=h('section',{class:'tool-pop comic-translate-pop',role:'dialog','aria-label':'Translate comic'},
      h('div',{class:'tool-pop-scroll'},
        h('div',{class:'comic-translate-row'},h('strong',{},'Translate comic'),
          h('button',{type:'button',class:'ib',title:'Close','aria-label':'Close',html:icon('x'),onclick:close})),
        h('div',{class:'comic-languages'},h('span',{title:'Text recognition supports English only'},'English'),
          h('span',{'aria-hidden':'true',html:icon('right')}),target),
        status,action,options,
        h('small',{},'Google Translate receives text only. Images stay on this device.')));
    refresh=()=>{
      const s=state();
      if(!Array.from(target.options).some(o=>o.value===s.lang))target.add(new Option(s.lang,s.lang));
      target.value=s.lang;
      si.row.hidden=s.lang!=='si';
      si.input.checked=s.conversational;
      status.textContent=s.auto||s.busy?s.status:'This page and up to 5 more as you read.';
      action.textContent=s.auto?'Show original pages':'Translate as I read';
      action.disabled=!s.ready;
      placeAnchoredPop(pop,button);
    };
    document.body.append(pop);
    button.setAttribute('aria-expanded','true');
    refresh();
    window.addEventListener('resize',refresh,{signal});
    document.addEventListener('pointerdown',e=>{
      if(!button.contains(e.target)&&!pop.contains(e.target))close();
    },{capture:true,signal});
    window.addEventListener('keydown',e=>{
      if(e.key==='Escape'){e.stopPropagation();e.preventDefault();close();button.focus();}
    },{capture:true,signal});
  }
  return {button,close,refresh:()=>{
    const s=state();
    button.classList.toggle('on',s.auto);
    button.setAttribute('aria-busy',String(s.busy));
    refresh?.();
  }};
}


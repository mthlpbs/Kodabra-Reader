// Store source spans so changing a field leaves unrelated Mermaid syntax intact.
const shapes={'Trapezoid':['[/','\\]'],'Inverted':['[\\','/]'],'Hexagon':['{{','}}'],'Subroutine':['[[',']]'],'Double circle':['(((',')))'],'Process':['[',']'],'Decision':['{','}'],'Terminal':['([','])'],'Round':['(',')'],'Circle':['((', '))'],'Database':['[(',')]'],'Input':['[/','/]']};
export function diagramFields(text){
  const rows=[],ids=new Set();
  const flow=/^\s*(?:graph|flowchart)\b/m.test(text);
  for(const line of text.matchAll(/^([^\n]*)$/gm)){
    const raw=line[0],fields=[];
    if(!raw.trim()||/^\s*%%/.test(raw))continue;
    function field(name,m,i,options){
      const [a,b]=m.indices[i];
      fields.push({name,start:line.index+a,end:line.index+b,value:m[i],options});
    }
    function capture(re,...names){
      for(const m of raw.matchAll(re))names.forEach((name,i)=>{
        if(m[i+1]!=null)field(name,m,i+1);
      });
      return fields.length>0;
    }
    if(flow){
      const node=/([A-Za-z_][\w-]*?)\s*(\(\(\(|\{\{|\[\[|\(\(|\(\[|\[\(|\[\/|\[\\|\[|\{|\()("[^"]*"|[^\]{}()[\n]*?)(\)\)\)|\}\}|\]\]|\)\)|\]\)|\)\]|\/\]|\\\]|\]|\}|\))/gd;
      for(const m of raw.matchAll(node)){
        const shape=Object.keys(shapes).find(k=>shapes[k][0]===m[2]&&shapes[k][1]===m[4]);
        if(!shape)continue;
        ids.add(m[1]);
        field(m[1],m,3);
        const label=fields.at(-1);
        if(label.value.startsWith('"')){label.start++;label.end--;label.value=label.value.slice(1,-1);}
        field('Shape',m,2,Object.keys(shapes));
        const open=fields.at(-1);
        open.choice=shape;
        field('Close',m,4);
        open.close=fields.at(-1);
      }
      for(const m of raw.matchAll(/\|([^|\n]*)\|/gd)){
        if(!fields.some(f=>f.start<=line.index+m.index&&f.end>line.index+m.index))field('Arrow label',m,1);
      }
      if(!fields.length){
        const edge=/^\s*([\w-]+?)\s*(-->|-\.->|==>|---)\s*([\w-]+)\s*;?\s*$/d.exec(raw);
        if(edge){
          ids.add(edge[1]);ids.add(edge[3]);
          field('From',edge,1,ids);field('Arrow',edge,2,['-->','-.->','==>','---']);field('To',edge,3,ids);
        }
      }
    }else if(line.index || /^\s*pie\b/.test(raw)){
      capture(/^\s*pie(?:\s+showData)?\s+title\s+(.+)$/gd,'Title') ||
      capture(/^\s*"([^"]*)"\s*:\s*([\d.]+)/gd,'Label','Value') ||
      capture(/^\s*(?:participant|actor)\s+(\S+)\s+as\s+(.+)/gd,'ID','Name') ||
      capture(/^\s*([\w]+)(?:--?>>?|--?x|--?\))[-+]?(\w+)\s*:\s*(.+)/gd,'From','To','Message') ||
      capture(/"([^"]*)"/gd,'Label') ||
      capture(/(?:\[|\(\()([^[\]()]+)(?:\]|\)\))/gd,'Label') ||
      capture(/^\s*(title|section|branch|checkout|merge|commit|dateFormat)\s+(.+)$/gd,'Action','Value') ||
      capture(/^\s*(\S.*?)\s*:\s*(.+)$/gd,'Item','Value') ||
      capture(/^\s*(\S.*?)\s*-->\s*(.+)$/gd,'From','To') ||
      capture(/^\s*([^,]+),([^,]+),([\d.]+)$/gd,'From','To','Value') ||
      capture(/^\s*([^{}]+?)\s*$/gd,'Item');
    }
    if(fields.length)rows.push(fields);
  }
  const parts=rows.flat().sort((a,b)=>a.start-b.start);
  return {rows,ids,flow,serialize(){
    let out='',pos=0;
    for(const part of parts){
      if(part.start<pos)continue;
      out+=text.slice(pos,part.start)+part.value;
      pos=part.end;
    }
    return out+text.slice(pos);
  }};
}

export function renderDiagramFields(h,panel,text,change){
  const model=diagramFields(text);
  function append(line){
    const next=model.serialize().trimEnd()+'\n  '+line;
    change(next);
    renderDiagramFields(h,panel,next,change);
    panel.scrollTop=panel.scrollHeight;
  }
  panel.replaceChildren();
  for(const fields of model.rows){
    const row=h('div',{class:'md-diagram-row'});
    for(const f of fields){
      if(f.name==='Close')continue;
      const input=f.options?h('select',{},...Array.from(f.options,v=>h('option',{value:v},v))):h('input',{type:'text'});
      input.value=f.choice??f.value;
      input.oninput=()=>{
        if(f.close)[f.value,f.close.value]=shapes[input.value];
        else f.value=input.value;
        change(model.serialize());
      };
      row.append(h('label',{},f.name,input));
    }
    panel.append(row);
  }
  const action=(title,onclick)=>h('button',{type:'button',class:'btn',onclick},title);
  if(model.flow){
    let i=1;
    while(model.ids.has('N'+i)||text.includes('N'+i+'['))i++;
    panel.append(action('+ Node',()=>append('N'+i+'[New step]')));
    const [a,b]=model.ids;
    if(b)panel.append(action('+ Connection',()=>append(a+' --> '+b)));
  }else if(/^\s*pie\b/.test(text))panel.append(action('+ Slice',()=>append('"New slice" : 10')));
  else if(/^\s*sequenceDiagram\b/.test(text)){
    const [a='A',b='B']=Array.from(text.matchAll(/^\s*(?:participant|actor)\s+(\w+)/gm),m=>m[1]);
    panel.append(action('+ Message',()=>append(a+'->>'+b+': Message')));
  }
  if(!panel.childElementCount)panel.append(h('small',{},'Choose a diagram type above or enter a definition in Mermaid.'));
}

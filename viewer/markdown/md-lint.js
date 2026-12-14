import {katex} from '../../lib/markdown/render.mjs';
import {markdownTokens,validateDiagram} from './md-preview.js';
import {parseFrontmatter} from './md-stats.js';

// Use the preview parser to distinguish prose, code samples and actual formulas.
export function createLintSource(app){
  const cache=new Map();
  return async view=>{
    if(!app.sourceVisible||app.destroyed)return [];
    const doc=view.state.doc,issues=[];
    const {body,lineOffset}=parseFrontmatter(doc.toString());
    const tokens=markdownTokens(body);
    const ignored=new Set();
    let heading=0,display=0;
    function report(number,message,source='Markdown',severity='warning',col=0,length){
      const line=doc.line(Math.max(1,Math.min(number,doc.lines)));
      const from=Math.min(line.to,line.from+Math.max(0,col));
      issues.push({from,to:Math.min(line.to,from+(length||line.length)),severity,source,message:'Line '+line.number+' · '+message});
    }
    function formula(value,line,col=0){
      try{
        if(!value.trim())throw Error('Enter an equation.');
        katex.renderToString(value,{output:'mathml',trust:false,maxExpand:1000,maxSize:20,strict:'ignore'});
      }catch(e){
        const before=value.slice(0,Math.min(e.position??0,value.trimEnd().length)).split('\n');
        report(line+before.length-1,e.message.replace(/^KaTeX parse error: /,''),'LaTeX','error',
          (before.length===1?col:0)+before.at(-1).length,e.length||1);
      }
    }
    for(const token of tokens){
      if(!token.map)continue;
      const start=token.map[0]+1+lineOffset,end=token.map[1]+lineOffset;
      if(token.type==='heading_open'){
        const level=Number(token.tag.slice(1));
        if(heading&&level>heading+1)report(start,'Heading skips a level. Use H'+(heading+1)+' here.');
        heading=level;
      }
      if(['code_block','fence','html_block','math_block','math_block_eqno'].includes(token.type)){
        for(let i=start;i<=end;i++)ignored.add(i);
      }
      if(token.type==='fence'){
        const lang=token.info.trim().split(/\s/)[0].toLowerCase();
        const tail=doc.line(Math.min(end,doc.lines)).text.trim().replace(/^(?:>\s*)+/,'');
        if(start===end||!tail.startsWith(token.markup)||[...tail].some(c=>c!==token.markup[0])){
          report(start,'Close this code fence with '+token.markup+'.','Markdown','error');
          continue;
        }
        if(lang==='mermaid'){
          const src=token.content;
          if(!cache.has(src)){
            if(cache.size>=24)cache.delete(cache.keys().next().value);
            cache.set(src,validateDiagram(src).then(()=>null,e=>String(e.message||e)));
          }
          const error=await cache.get(src);
          if(app.destroyed||view.state.doc!==doc)return [];
          if(error){
            const n=Number(error.match(/line\s+(\d+)/i)?.[1]||1);
            report(Math.min(end,start+n),error.slice(0,350),'Mermaid','error');
          }
        }else if(['latex','tex','math'].includes(lang))formula(token.content,start+1);
      }
      if(token.type.startsWith('math_block')){
        const col=doc.line(start).text.indexOf(token.content.split('\n')[0]);
        formula(token.content,start,Math.max(0,col));
      }
      if(token.type==='inline'){
        let line=start,offset=0;
        for(const item of token.children){
          if(item.type==='softbreak'||item.type==='hardbreak'){line++;offset=0;continue;}
          if(line>doc.lines)break;
          if(item.type.startsWith('math_inline')){
            const col=Math.max(0,doc.line(line).text.indexOf(item.content,offset));
            formula(item.content,line,col);
            offset=col+item.content.length;
          }
          if(item.type==='image'&&!item.content.trim())report(line,'Add descriptive alt text for this image.');
          if(item.type==='link_open'&&!item.attrGet('href'))report(line,'Add a destination to this link.');
        }
      }
    }
    for(let i=lineOffset+1;i<=doc.lines;i++){
      if(ignored.has(i))continue;
      const {text}=doc.line(i);
      if(/^\s*\$\$\s*$/.test(text)){display=display?0:i;continue;}
      if(display)continue;
      if(/^ {0,3}#{1,6}[^#\s]/.test(text))report(i,'Add a space after the heading marker.');
      if(text.trim() && /(?:\t+|[^ ] | {3,})$/.test(text))report(i,'Remove trailing whitespace. Use two spaces for a hard break.');
      if(/^\s+$/.test(text))report(i,'Remove whitespace from this blank line.');
    }
    if(display)report(display,'Close this display equation with $$.','LaTeX','error');
    return issues;
  };
}

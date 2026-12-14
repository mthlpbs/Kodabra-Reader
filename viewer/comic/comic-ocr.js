// Retain the raw lettering for comparison. Clean only the translator input.
export function dialogue(text){
  const clean=text.replace(/[‘’]/g,"'").replace(/\s+/g,' ').trim()
    .replace(/(^|\s)[|1l](?=\s+(?:am|can|could|will|would|do|did|have|had|(?:do|did|ca|wo|would|could|have|had)n'?t|think|know|want|need|was|just|feel|mean|guess|said|see)\b|'(?:m|ve|ll|d)\b)/gi,'$1I')
    .replace(/\s+([,.!?;:])/g,'$1')
    .replace(/\b([a-z]+)\s*'\s*(s|d|ll|re|ve|m|t)\b/gi,"$1'$2")
    .replace(/\b(?:I M|I VE|YOU RE|WE RE|THEY RE|WE VE|THEY VE|YOU VE)\b/gi,match=>match.replace(' ',"'"))
    .replace(/\b(CAN|DON|DOESN|DIDN|ISN|AREN|WASN|WEREN|WON|WOULDN|COULDN|SHOULDN|HAVEN|HASN|HADN)\s+T\b/gi,"$1't");
  if(/[a-z]/.test(text)||!/\b[A-Z]{2,}\b/.test(clean))return clean;
  // Sentence case for all-caps lettering. Leave initials and acronyms intact.
  return clean.replace(/\b[A-Z]+\b/g,word=>/^(I|OK|TV|FBI|CIA|NASA|NYC|DNA|USA|UK|AI|CEO|HQ|ID|GPS|SOS)$/.test(word)?word:word.toLowerCase())
    .replace(/(^|[.!?]\s+)(["'(\s]*)([a-z])/g,(_,sep,quote,letter)=>sep+quote+letter.toUpperCase());
}

// Sparse OCR returns individual lines. Merge nearby, vertically stacked
// lines so a balloon is translated as a sentence rather than word by word.
export function balloons(blocks,width,height,pixels){
  const lines=[];
  for(const block of blocks||[])for(const p of block.paragraphs||[])for(const line of p.lines||[]){
    const text=line.text.trim().replace(/^\|(?=\s|[’'])/,'I').replace(/\s+/g,' ');
    if(line.confidence<45||(!/[a-z]{2}/i.test(text)&&!/^([ia]|I['’]m)[!?.,…]*$/i.test(text)))continue;
    const box=line.bbox;
    if(!box||box.x1<=box.x0||box.y1<=box.y0)continue;
    const paper=pixels?linePaper(box,pixels):null;
    if(pixels&&!paper)continue;
    lines.push({...box,text,paper,confidence:line.confidence});
  }
  const groups=[];
  for(const line of lines.sort((a,b)=>a.y0-b.y0||a.x0-b.x0)){
    const h=line.y1-line.y0;
    const prev=groups.findLast(g=>{
      const gap=line.y0-g.y1;
      const overlap=Math.min(line.x1,g.x1)-Math.max(line.x0,g.x0);
      const centered=Math.abs((line.x0+line.x1)-(g.x0+g.x1))<h*2;
      if(pixels&&line.paper.some((c,i)=>Math.abs(c-g.paper[i])>28))return false;
      const continuation=centered&&!/[.!?]$/.test(g.text);
      return gap>=-h*.15&&gap<Math.min(g.h,h)*(continuation?1.25:.9)&&Math.max(g.h,h)<Math.min(g.h,h)*2 &&
        overlap>Math.min(line.x1-line.x0,g.x1-g.x0)*.45;
    });
    if(!prev){groups.push({...line,h,lines:[line]});continue;}
    prev.lines.push(line);
    prev.x0=Math.min(prev.x0,line.x0);
    prev.x1=Math.max(prev.x1,line.x1);
    prev.y1=line.y1;
    // Rejoin words split across lines, retaining meaningful compound hyphens.
    prev.text=/[a-z]-$/i.test(prev.text)&&/^[a-z]/i.test(line.text)
      ?prev.text.replace(/-$/, /^(?:ing|tion|ment|ness|able|ous|ly)\b/i.test(line.text)?'':'-')+line.text
      :prev.text+' '+line.text;
  }
  const regions=[];
  for(const g of groups){
    const letters=g.text.replace(/[^a-z]/gi,'');
    if(letters.length<2)continue;
    // Single isolated letter fragments are common in hair, clothes and shading.
    if(g.lines.length===1){
      if(/^(an|the|of|to|in|on|at|and|or|is|as|it|he|she|we|my|by|for|so|us|be)$/i.test(g.text))continue;
      if(letters.length<=3&&(!/^(?:no|ok|go|hi|oh|why|who|hey|yes|wow|huh|bye|uh|ha|ow|ah|run|yo|hmm|shh|ugh|yum|boo|nah|yep|yup|omg|i'm)[.?!…]*$/i.test(g.text)||g.confidence<65))continue;
      if(letters.length<6&&g.confidence<60)continue;
    }
    const region={text:g.text,x:g.x0/width,y:g.y0/height,w:(g.x1-g.x0)/width,h:(g.y1-g.y0)/height};
    if(pixels){
      // Mask each original line separately. A single rectangular background
      // would paint over the curved border and artwork in the corners.
      region.paper=g.paper;
      region.lines=g.lines.map(l=>l.text);
      region.strips=g.lines.map(l=>[l.x0/width,l.y0/height,(l.x1-l.x0)/width,(l.y1-l.y0)/height]);
      region.lineHeight=g.h/width;
      const inset=Math.min(region.w*.12,Math.max(0,region.w-Math.min(region.strips[0][2],region.strips.at(-1)[2]))/4);
      region.x+=inset;region.w-=2*inset;
    }
    regions.push(region);
  }
  return regions;
}

export async function recognizePage(worker,img){
  const canvas=document.createElement('canvas');
  const scale=Math.min(2,3200/Math.max(img.naturalWidth,img.naturalHeight),1800/img.naturalWidth);
  canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));
  canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='white';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(img,0,0,canvas.width,canvas.height);
  const {data}=await worker.recognize(canvas,{},{blocks:true,text:false});
  return balloons(data.blocks,canvas.width,canvas.height,ctx.getImageData(0,0,canvas.width,canvas.height));
}

// A text line needs a consistent background on both sides of the lettering.
// Sample the line interior too, to reject outlines surrounding artwork.
function linePaper({x0,x1,y0,y1},{data,width,height}){
  const samples=[],inside=[];
  const pixel=(x,y,out)=>{
    if(x<0||x>=width||y<0||y>=height)return;
    const i=4*(y*width+x);
    out.push([data[i],data[i+1],data[i+2]]);
  };
  const step=Math.max(1,Math.floor((x1-x0)/80));
  for(let x=x0;x<x1;x+=step){
    pixel(x,y0-2,samples);pixel(x,y1+1,samples);
    for(let y=y0;y<y1;y+=Math.max(1,Math.floor((y1-y0)/10)))pixel(x,y,inside);
  }
  if(!samples.length||!inside.length)return null;
  const paper=[0,1,2].map(i=>samples.map(c=>c[i]).sort((a,b)=>a-b)[Math.floor(samples.length/2)]);
  const coverage=colors=>colors.filter(c=>c.every((v,i)=>Math.abs(v-paper[i])<32)).length/colors.length;
  if(coverage(samples)<.65||coverage(inside)<.36)return null;
  const contrast=inside.filter(c=>c.some((v,i)=>Math.abs(v-paper[i])>90)).length/inside.length;
  return contrast>=.035&&contrast<=.62?paper:null;
}

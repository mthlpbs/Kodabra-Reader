// Mermaid auto-arranges flowcharts. Preserve hand placement in portable comments.
// Other Mermaid renderers can ignore the hints and still render the same graph.
const position=/^[ \t]*%% kodabra-position ([\w-]+) (-?\d+) (-?\d+)[ \t]*$/gm;
export function positions(text){
  return new Map(Array.from(text.matchAll(position),m=>[m[1],[+m[2],+m[3]]]));
}
export function placed(text,points){
  const code=text.replace(position,'').trimEnd();
  return code+Array.from(points,([id,[x,y]])=>'\n  %% kodabra-position '+id+' '+Math.round(x)+' '+Math.round(y)).join('');
}
export function nodeId(node){
  return node.id.match(/-flowchart-([\w-]+)-\d+$/)?.[1];
}
export function flowNodes(svg){
  return new Map(Array.from(svg.querySelectorAll('g.node'),node=>[nodeId(node),node]).filter(([id])=>id));
}
export function centers(nodes){
  return new Map(Array.from(nodes,([id,node])=>{
    const m=node.transform.baseVal.consolidate()?.matrix;
    return [id,[m?.e||0,m?.f||0]];
  }));
}
export function endpoints(path,nodes){
  const id=path.dataset.id?.replace(/^L_/,'').replace(/_\d+$/,'');
  if(!id)return;
  for(const from of nodes.keys()){
    if(id.startsWith(from+'_')&&nodes.has(id.slice(from.length+1)))return [from,id.slice(from.length+1)];
  }
}
function border(node,[x,y],[u,v],pad){
  const {width,height}=node.getBBox(),dx=u-x,dy=v-y;
  const a=Math.abs(dx)/(width/2||1),b=Math.abs(dy)/(height/2||1);
  const scale=1/(Math.max(a,b)||1)+pad/(Math.hypot(dx,dy)||1);
  return [x+scale*dx,y+scale*dy];
}
export function layout(svg,points,fit=true){
  if(!points.size)return;
  const nodes=flowNodes(svg);
  for(const [id,[x,y]] of points)nodes.get(id)?.setAttribute('transform','translate('+x+','+y+')');
  const coords=centers(nodes);
  const labels=new Map(Array.from(svg.querySelectorAll('g.edgeLabel [data-id]'),el=>[el.dataset.id,el.parentNode]));
  for(const path of svg.querySelectorAll('path.flowchart-link')){
    const pair=endpoints(path,nodes);
    if(!pair)continue;
    const [a,b]=pair,p=coords.get(a),q=coords.get(b);
    if(!points.has(a)&&!points.has(b))continue;
    if(a===b)continue;
    const start=border(nodes.get(a),p,q,0),end=border(nodes.get(b),q,p,4);
    path.setAttribute('d','M'+start+' L'+end);
    if(path.classList.contains('edge-pattern-solid'))path.style.strokeDasharray='none';
    labels.get(path.dataset.id)?.setAttribute('transform','translate('+((p[0]+q[0])/2)+','+((p[1]+q[1])/2)+')');
  }
  if(fit&&nodes.size){
    const {x,y,width,height}=svg.getBBox();
    if(width&&height)svg.setAttribute('viewBox',[x-24,y-24,width+48,height+48].join(' '));
  }
}

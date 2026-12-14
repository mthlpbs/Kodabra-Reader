// Prefer the author's source. Fall back to structured math or simple printed equations.
const symbols = {
  '−':'-', '×':'times', '÷':'div', '·':'cdot', '±':'pm', '∞':'infty', '≈':'approx',
  '≠':'neq', '≤':'leq', '≥':'geq', '→':'to', '∑':'sum', '∫':'int', '∏':'prod',
  '∈':'in', '∂':'partial', '∇':'nabla', '∪':'cup', '∩':'cap', '∝':'propto',
  'α':'alpha','β':'beta','γ':'gamma','δ':'delta','θ':'theta','π':'pi','λ':'lambda',
  'ρ':'rho','ε':'epsilon','η':'eta','κ':'kappa','ν':'nu','τ':'tau','χ':'chi','ψ':'psi','ζ':'zeta','ξ':'xi','υ':'upsilon','σ':'sigma','φ':'phi','ω':'omega','μ':'mu','Δ':'Delta','Σ':'Sigma','Ω':'Omega',
};
function mathText(text) {
  return text.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/gu, n => '^{'+Array.from(n, c=>'⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(c)).join('')+'}')
    .replace(/[₀-₉]+/gu, n => '_{'+Array.from(n, c=>'₀₁₂₃₄₅₆₇₈₉'.indexOf(c)).join('')+'}')
    .replace(/√\(([^()]+)\)|√(\w+)/gu, (_,group,atom)=>'\\sqrt{'+(group||atom)+'}')
    .replace(/[\u2061-\u2064]/gu, '')
    .replace(/[^\x00-\x7f]/gu, c=>symbols[c] ? (c==='−'?'-':'\\'+symbols[c]+' ') : c)
    .replace(/[ \t]+/g, ' ').trim();
}

// In legacy symbol fonts the glyph name, not the character code, identifies
// the operator. The same code can mean different things in adjacent text runs.
const piGlyphs = { H11005:'=', H11001:'+', H11002:'−', H11011:'∼' };
const greek = {a:'α',b:'β',g:'γ',d:'δ',e:'ε',z:'ζ',h:'η',u:'θ',i:'ι',k:'κ',
  l:'λ',m:'μ',n:'ν',p:'π',r:'ρ',s:'σ',t:'τ',f:'φ',x:'χ',c:'ξ',y:'ψ',w:'ω'};
export function pdfMathText(text, font) {
  const name = (font.name || '').replace(/^[A-Z]{6}\+/, '');
  if (/^MathematicalPi-/i.test(name)) {
    return text.replace(/[\x00-\x1f]/g, ch => piGlyphs[font.differences?.[ch.charCodeAt(0)]] || ch);
  }
  if (name === 'ISUIP') return text.replace(/a/g, '∑');
  if (name === 'Grk') return text.replace(/[a-z]/g, ch => greek[ch] || ch);
  return text;
}

// PDF text runs often arrive in paint order (limits first, equation last).
// Group full-size runs by row, then attach smaller runs by position.
export function positionedLatex(words) {
  if (!words.some(w => /[=∑∫∏∼≠≈≤≥]/.test(w.text))) return '';
  const heights = words.map(w=>w.height).sort((a,b)=>a-b);
  const size = heights[Math.floor(heights.length*.75)];
  if (!size) return '';
  const rows = [], small = [];
  for (const word of words.slice().sort((a,b)=>a.top-b.top)) {
    if (word.height < size*.8) { small.push(word); continue; }
    const last = rows.at(-1);
    if (last && word.top-last.top < size*.55) last.main.push(word);
    else rows.push({top:word.top,main:[word],scripts:[]});
  }
  if (!small.length && !words.some(w=>/[∑∫∏∼]/.test(w.text))) return '';
  let rowIndex = 0;
  for (const w of small) {
    const mid = w.top + w.height/2;
    while (rowIndex+1 < rows.length && mid > (rows[rowIndex].top+rows[rowIndex+1].top+size)/2) rowIndex++;
    const row = rows[rowIndex];
    if (Math.abs(mid-row.top-size/2) < size*1.35) row.scripts.push(w);
  }
  const lines = [];
  for (const {main, scripts, top} of rows) {
    main.sort((a,b)=>a.left-b.left);
    const raw = main.map(w=>w.text).join(' ').trim();
    if (/\b[a-z]{8,}\b/i.test(raw) || !(/[=∑∫∏∼≠≈≤≥]/.test(raw) ||
        (lines.length && /^[+−-]/.test(raw)) || (scripts.length && /[+−]/.test(raw)))) continue;
    const tokens = main.map(w=>({w, sub:[], sup:[]}));
    const sums = tokens.filter(t=>/^[∑∏∫]$/.test(t.w.text));
    for (const script of scripts.sort((a,b)=>a.left-b.left)) {
      const x = script.left+script.width/2;
      const limit = sums.find(({w})=>Math.abs(w.left+w.width/2-x)<size*.9 &&
        (script.top < top-size*.4 || script.top > top+size*.85));
      const token = limit || tokens.findLast(({w})=>w.left < x && w.left+w.width <= script.left+size*.35);
      if (!token || (!limit && script.left-token.w.left-token.w.width > size)) continue;
      token[script.top+script.height/2 < top+size*.5 ? 'sup' : 'sub'].push(script.text);
    }
    const parts = tokens.map(({w,sub,sup})=>{
      const base = mathText(w.text).replace(/∼/g,'\\sim').replace(/\*/g,'\\ast');
      return base + (sub.length?'_{'+mathText(sub.join(''))+'}':'') +
        (sup.length?'^{'+mathText(sup.join(''))+'}':'');
    });
    if (/^\(\d+\)$/.test(parts.at(-1))) parts[parts.length-1]='\\qquad '+parts.at(-1);
    lines.push(parts.join(' '));
  }
  if (lines.length<2) return lines[0] || '';
  return '\\begin{aligned}\n' + lines.map(line=>'&'+line).join(' \\\\\n') + '\n\\end{aligned}';
}

export function mathLatex(node) {
  const tag = node.localName;
  if (tag === 'semantics' && node.firstElementChild) return mathLatex(node.firstElementChild);
  if (!node.children.length) return mathText(node.textContent);
  const parts = Array.from(node.children, mathLatex);
  const [a,b,c] = parts;
  switch (tag) {
    case 'mfrac': return '\\frac{'+a+'}{'+b+'}';
    case 'msqrt': return '\\sqrt{'+parts.join(' ')+'}';
    case 'mroot': return '\\sqrt['+b+']{'+a+'}';
    case 'munder': case 'msub': return '{'+a+'}_{'+b+'}';
    case 'mover': case 'msup': return '{'+a+'}^{'+b+'}';
    case 'munderover': case 'msubsup': return '{'+a+'}_{'+b+'}^{'+c+'}';
    case 'mtable': return '\\begin{matrix}'+parts.join(' \\\\ ')+'\\end{matrix}';
    case 'mtr': return parts.join(' & ');
    case 'mfenced': return (node.getAttribute('open')??'(')+parts.join(',')+(node.getAttribute('close')??')');
    default: return parts.join(' ');
  }
}

export function areaSources(text, latex=[], mermaid=[]) {
  const math = [...latex], diagrams = [...mermaid];
  const remaining = text.replace(/^(?:\x60{3}|~{3})(mermaid|math|latex|tex)[ \t]*\n([\s\S]*?)^(?:\x60{3}|~{3})\s*$/gmi,
    (_,kind,body)=>{
      (kind.toLowerCase()==='mermaid'?diagrams:math).push(body.trim());
      return '';
    }).trim();
  if (!diagrams.length && /^(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|mindmap|pie|journey|timeline|gitGraph)\b/.test(remaining)) diagrams.push(remaining);
  if (!math.length && !diagrams.includes(remaining)) {
    for (const m of remaining.matchAll(/\$\$([\s\S]+?)\$\$|\$(?!\s)([^$\n]+?)(?<!\s)\$|\\\[([\s\S]+?)\\\]|\\\((.+?)\\\)/g))
      math.push((m[1]||m[2]||m[3]||m[4]).trim());
    if (!math.length) {
      for (const line of remaining.split('\n')) {
        if (/\\(?:frac|sqrt|sum|int|begin)\b/.test(line)) math.push(line);
        else if (/[=≠≤≥≈∫∑√±×÷²³]/u.test(line) && !/[a-z]{7,}/i.test(line)) math.push(mathText(line));
      }
    }
  }
  return { latex:math.filter(Boolean).join('\n\n'), mermaid:diagrams.filter(Boolean).join('\n\n') };
}

// Recover only connections whose endpoints actually meet two different nodes.
export function flowchart(nodes, lines) {
  const nearest = ([x,y]) => {
    let index=-1, best=13;
    nodes.forEach((n,i)=>{
      const distance=Math.hypot(Math.max(n.left-x,0,x-n.right),Math.max(n.top-y,0,y-n.bottom));
      if (distance<best) { best=distance; index=i; }
    });
    return index;
  };
  const links=new Set(), used=new Set();
  let horizontal=0;
  for (const {start,end,arrow} of lines) {
    const a=nearest(start), b=nearest(end);
    if (a<0||b<0||a===b) continue;
    used.add(a); used.add(b);
    links.add('  N'+a+(arrow?' --> ':' --- ')+'N'+b);
    if (Math.abs(start[0]-end[0])>Math.abs(start[1]-end[1])) horizontal++;
  }
  if (!links.size) return '';
  const rows=['flowchart '+(horizontal>links.size/2?'LR':'TD')];
  for (const i of used) {
    const n=nodes[i];
    const text=(n.label||'Node '+(i+1)).replace(/\s+/g,' ').replace(/["<>#]/g,c=>'#'+c.charCodeAt(0)+';');
    rows.push('  N'+i+(n.round?'("'+text+'")':'["'+text+'"]'));
  }
  return [...rows,...links].join('\n');
}

// Measure inert geometry only. Never attach the document's SVG scripts, links,
// images or styles while recovering a diagram.
export function vectorDiagram(svg) {
  const shapes = 'rect,ellipse,circle,polygon,path,polyline,line';
  const count = svg.querySelectorAll(shapes).length;
  if (count < 3 || count > 1500) return '';
  const host=document.createElement('div');
  host.style.cssText='position:fixed;top:0;left:0;visibility:hidden;pointer-events:none';
  const copy=svg.cloneNode(true);
  for (const item of copy.querySelectorAll('*')) {
    if (!item.matches('svg,g,text,tspan,'+shapes)) item.remove();
    else item.removeAttribute('style');
  }
  host.attachShadow({mode:'closed'}).append(copy);
  document.body.append(host);
  try {
    const nodes=[], lines=[], labels=[];
    for (const el of copy.querySelectorAll(shapes+',text')) {
      const box=el.getBoundingClientRect();
      if (box.right<0||box.bottom<0||box.left>host.offsetWidth||box.top>host.offsetHeight) continue;
      if (el.localName==='text') {
        labels.push({x:box.left+box.width/2,y:box.top+box.height/2,text:el.textContent});
        continue;
      }
      const path=el.getAttribute('d')||'';
      if (el.matches('rect,ellipse,circle,polygon') || /z\s*$/i.test(path)) {
        if (box.width<16||box.height<10 || nodes.some(n=>Math.abs(n.left-box.left)+Math.abs(n.top-box.top)+
            Math.abs(n.right-box.right)+Math.abs(n.bottom-box.bottom)<5)) continue;
        nodes.push({left:box.left,top:box.top,right:box.right,bottom:box.bottom,round:el.matches('ellipse,circle')});
      } else if (el instanceof SVGGeometryElement && (box.width>4||box.height>4)) {
        const matrix=el.getScreenCTM();
        if (!matrix || !el.getTotalLength()) continue;
        const at=d=>{ const p=el.getPointAtLength(d).matrixTransform(matrix); return [p.x,p.y]; };
        lines.push({start:at(0),end:at(el.getTotalLength()),arrow:el.hasAttribute('marker-end')});
      }
    }
    if (nodes.length<2 || !lines.length) return '';
    for (const node of nodes) node.label=labels.filter(l=>l.x>=node.left&&l.x<=node.right&&l.y>=node.top&&l.y<=node.bottom)
      .map(l=>l.text).join(' ').trim();
    return flowchart(nodes,lines);
  } finally { host.remove(); }
}

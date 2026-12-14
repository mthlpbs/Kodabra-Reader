import { MarkdownIt, footnotes, sub, sup, mark, emoji, texmath, katex, hljs, purify } from '../../lib/markdown/render.mjs';
import { parseFrontmatter, slugifyHeading, computeMarkdownStats } from './md-stats.js';

import {layout,positions} from './md-flow-layout.js';

const md = new MarkdownIt({ html: true, linkify: true, breaks: false })
  .use(footnotes).use(mark).use(sub).use(sup).use(emoji)
  .use(texmath, { engine: katex, delimiters: ['dollars', 'brackets'] });
// Markdown-it accepts only a few data image formats by default. The final
// sanitizer still restricts data URLs to passive media, never anchor hrefs.
const validateLink=md.validateLink;
md.validateLink=url=>validateLink(url)||/^data:image\/[a-z0-9.+-]+;base64,/i.test(url);
const esc = md.utils.escapeHtml;
// Keep source containing arrows, quotes or markup out of the HTML parser.
const encodeSource = text => encodeURIComponent(text.toWellFormed());
const copy = (kind, label) => `<button type="button" class="md-copy-btn" data-copy-${kind}="1">${label}</button>`;
function equation(raw, display, line) {
  const tag = display ? 'div' : 'span';
  return `<${tag} class="md-math md-math-${display ? 'block' : 'inline'}" data-line="${line||1}" data-latex="${encodeSource(raw)}"><span class="md-math-inner"></span>${display ? copy('latex', 'Copy LaTeX') : ''}</${tag}>`;
}
for (const name of ['math_block','math_block_eqno','math_inline','math_inline_double']) {
  md.renderer.rules[name] = (tokens, i) => equation(tokens[i].content, name.startsWith('math_block') || name.endsWith('double'), tokens[i].attrGet('data-line'));
}
md.renderer.rules.fence = md.renderer.rules.code_block = (tokens, i) => {
  const t = tokens[i], code = t.content.replace(/\n$/, '');
  const lang = t.info.trim().split(/\s/)[0].toLowerCase();
  const line = t.attrGet('data-line');
  if (lang === 'mermaid') return `<figure class="md-mermaid" data-line="${line}" data-mermaid="${encodeSource(code)}">
    <figcaption class="md-mermaid-head">Mermaid<span>${copy('mermaid','Copy source')}${copy('svg','Copy SVG')}</span></figcaption>
    <div class="md-mermaid-canvas" aria-busy="true">Drawing diagram…</div></figure>`;
  if (['math','tex','latex'].includes(lang)) return equation(code, true, line);
  const html = code.length < 100000 && hljs.getLanguage(lang)
    ? hljs.highlight(code, {language:lang, ignoreIllegals:true}).value : esc(code);
  return `<div class="md-code-wrap" data-line="${line}"><div class="md-code-head"><span>${esc(lang || 'Code')}</span>${copy('code','Copy')}</div><pre><code>${html}</code></pre></div>`;
};

// Only passive document markup crosses into the extension DOM. Keep user HTML
// out of application selectors, command attributes, styles and form controls.
const tags = 'p div span a b strong i em u del s ins sub sup small mark br hr h1 h2 h3 h4 h5 h6 ol ul li dl dt dd table caption colgroup col thead tbody tfoot tr th td img picture source figure figcaption pre code kbd samp var blockquote q cite details summary time abbr ruby rt rp bdi bdo wbr center address article section aside header footer'.split(' ');
const attrs = 'href id title alt src srcset media type width height align colspan rowspan scope open reversed start dir lang datetime'.split(' ');
const passive = { ALLOWED_TAGS:tags, ALLOWED_ATTR:attrs, ALLOW_DATA_ATTR:false, ALLOW_ARIA_ATTR:false,
  ALLOWED_URI_REGEXP:/^(?:(?:https?|mailto|tel|file):|[^a-z]|[a-z+.\d-]+(?:[^a-z+.\d-:]|$))/i };
md.renderer.rules.html_block = (tokens,i) => purify.sanitize(tokens[i].content, passive);
md.renderer.rules.html_inline = (tokens,i) => {
  const raw = tokens[i].content;
  const name = raw.match(/^<\/?([a-z0-9]+)\b/i)?.[1]?.toLowerCase();
  if (!tags.includes(name)) return esc(raw);
  if (raw.startsWith('</')) return '</' + name + '>';
  // Preserve the opening tag only. The complete tree is sanitized below.
  return purify.sanitize(raw, passive).replace(/<\/[^>]+>$/, '');
};

function prepare(tokens, offset) {
  const parents = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.map) token.attrSet('data-line', String(token.map[0] + offset + 1));
    if (token.nesting < 0) parents.pop();
    if (token.nesting > 0) parents.push(token);
    if (token.type !== 'inline') continue;
    for(const child of token.children){
      if(child.type.startsWith('math_'))child.attrSet('data-line',token.attrGet('data-line'));
    }
    const text = token.children[0];
    if (text?.type !== 'text') continue;
    if (tokens[i-2]?.type === 'list_item_open') {
      const task = text.content.match(/^\[([ xX])\]\s+/);
      if (task) {
        tokens[i-2].attrJoin('class', 'md-task-item');
        text.content = text.content.slice(task[0].length);
        token.children.unshift({ type:'task', checked:task[1] !== ' ', line:token.attrGet('data-line') });
      }
    }
    const alert = text.content.match(/^\[!(NOTE|TIP|WARNING|IMPORTANT|CAUTION)\]/i);
    const quote = parents.at(-2);
    if (alert && quote?.type === 'blockquote_open') {
      quote.attrSet('class', 'md-callout md-callout-' + alert[1].toLowerCase());
      text.content = text.content.slice(alert[0].length);
      token.children.unshift({type:'alert', label:alert[1].toUpperCase()});
    }
  }
}
md.renderer.rules.task = (ts,i) => `<input class="md-task-cb" type="checkbox" data-task-line="${ts[i].line}" aria-label="Toggle task" ${ts[i].checked ? 'checked' : ''}> `;
md.renderer.rules.alert = (ts,i) => `<strong class="md-callout-title">${ts[i].label}</strong> `;

export const markdownTokens=source=>md.parse(source,{});

export function renderDocument(source, base) {
  const { body, meta, lineOffset } = parseFrontmatter(source);
  const env = {};
  const tokens = md.parse(body, env);
  prepare(tokens, lineOffset);
  const raw = md.renderer.render(tokens, md.options, env);
  const fragment = purify.sanitize(raw, { ...passive, RETURN_DOM_FRAGMENT:true,
    ADD_URI_SAFE_ATTR:['data-mermaid','data-latex'],
    ALLOWED_TAGS:[...tags, 'button','input'], ALLOWED_ATTR:[...attrs, 'class','checked','aria-label','aria-busy',
      'data-line','data-task-line','data-mermaid','data-latex','data-copy-code','data-copy-latex','data-copy-svg','data-copy-mermaid'] });
  for (const el of fragment.querySelectorAll('[data-latex],[data-mermaid]')) {
    const key = el.hasAttribute('data-latex') ? 'latex' : 'mermaid';
    el.dataset[key] = decodeURIComponent(el.dataset[key]);
  }
  const headings = [], seen = new Map();
  for (const el of fragment.querySelectorAll('[id]')) el.id = 'md-' + el.id;
  for (const el of fragment.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
    const text = el.textContent.trim();
    el.id ||= 'md-' + slugifyHeading(text, seen);
    headings.push({text, level:Number(el.tagName[1]), id:el.id, line:Number(el.dataset.line)});
    const a = document.createElement('a');
    a.className = 'md-h-anchor'; a.href = '#' + encodeURIComponent(el.id); a.textContent = '#';
    a.setAttribute('aria-label','Link to section'); el.prepend(a);
  }
  for (const el of fragment.querySelectorAll('a:not(.md-h-anchor),img,source')) {
    for (const attr of ['href','src','srcset']) {
      const value = el.getAttribute(attr);
      if (!value) continue;
      if (value.startsWith('#')) { el.setAttribute(attr, '#md-' + value.slice(1)); continue; }
      if (!/^https?:/i.test(base) || /^(data|blob):/i.test(value)) continue;
      try {
        if (attr !== 'srcset') { el.setAttribute(attr, new URL(value, base).href); continue; }
        el.setAttribute(attr, value.split(',').map(v => {
          const [url,...rest] = v.trim().split(/\s+/);
          return [new URL(url, base).href, ...rest].join(' ');
        }).join(', '));
      } catch { el.removeAttribute(attr); }
    }
  }
  for (const table of fragment.querySelectorAll('table')) {
    table.className = 'md-table';
    const box = document.createElement('div'); box.className = 'md-table-wrap';
    table.replaceWith(box); box.append(table);
  }
  for (const node of fragment.querySelectorAll('.md-math')) {
    const slot = node.querySelector('.md-math-inner');
    try {
      katex.render(node.dataset.latex, slot, { displayMode:node.classList.contains('md-math-block'),
        output:'mathml', trust:false, maxExpand:1000, maxSize:20, strict:'ignore' });
    } catch (err) {
      slot.textContent = node.dataset.latex;
      slot.classList.add('md-invalid'); slot.title = err.message;
    }
  }
  const stats = computeMarkdownStats(source);
  stats.headings = headings.length;
  stats.mathBlocks = fragment.querySelectorAll('.md-math-block').length;
  return { fragment, headings, stats, frontmatter:meta };
}

let engine, diagramId = 0;
async function loadDiagrams() {
  const {default:mermaid} = await import('../../lib/markdown/diagrams.mjs');
  mermaid.initialize({startOnLoad:false, securityLevel:'strict', htmlLabels:false,
    flowchart:{htmlLabels:false}, suppressErrorRendering:true, maxTextSize:50000, maxEdges:500});
  return mermaid;
}

function guardDiagram(src){
  if (/%%\s*\{|^\s*---|^\s*click\s/im.test(src)) throw new Error('Remove diagram configuration or click actions.');
  if(src.length>50000)throw new Error('Diagram exceeds 50,000 characters.');
}

export async function validateDiagram(src){
  guardDiagram(src);
  const mermaid=await (engine ??= loadDiagrams());
  await mermaid.parse(src);
}

export async function drawDiagrams(root, cache) {
  const figures = [...root.querySelectorAll('.md-mermaid')];
  if (!figures.length) return;
  const mermaid = await (engine ??= loadDiagrams());
  for (const figure of figures) {
    if (!figure.isConnected) return;
    const src = figure.dataset.mermaid, slot = figure.querySelector('.md-mermaid-canvas');
    try {
      let svg = cache.get(src);
      if (!svg) {
        // No document-supplied configuration or callbacks in the extension.
        guardDiagram(src);
        const result = await mermaid.render('kodabraDiagram' + ++diagramId, src);
        if (!figure.isConnected) return;
        svg = purify.sanitize(result.svg, {USE_PROFILES:{svg:true,svgFilters:true},
          FORBID_TAGS:['foreignObject','image','a','animate','set','script']});
        if (cache.size >= 24) cache.delete(cache.keys().next().value);
        cache.set(src,svg);
      }
      // A cached diagram can be mounted in the editor, preview and dialog
      // concurrently. Give its CSS and marker references a unique namespace.
      const instance = 'kodabraDiagram' + ++diagramId;
      slot.innerHTML = svg.replace(/kodabraDiagram\d+/g,instance);
      const drawing=slot.querySelector('svg');
      if(drawing && !drawing.closest('[hidden]'))layout(drawing,positions(src));
    } catch (err) {
      slot.classList.add('md-invalid');
      slot.textContent = String(err.message || err).slice(0,400);
    }
    slot.removeAttribute('aria-busy');
  }
}

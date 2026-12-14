import {overReaderText} from '../area-geometry.js';
import {copyReaderArea} from '../pdf/pdf-image-copy.js';
import {createLintSource} from './md-lint.js';
import { linter,lintGutter,diagnosticCount,openLintPanel,closeLintPanel,forceLinting,basicSetup, EditorView, keymap, placeholder, Prec, indentWithTab, undo, redo, undoDepth, redoDepth,
  openSearchPanel, markdown, markdownLanguage, HighlightStyle, syntaxHighlighting, tags, styleTags,
  javascriptLanguage, htmlLanguage, cssLanguage, pythonLanguage } from '../../lib/markdown/editor.mjs';
import { compose } from './md-composer.js';
import { makeTools, setupInsert } from './md-tools.js';
import { h, clamp, downloadBlob, showMenu, selectionMenu, toast } from '../util.js';

// Corresponding light and dark inks keep the chosen page background readable.
// Only the source text inherits these variables, never the preview or gutters.
const inks=['text','heading','keyword','string','number','function','comment'];
export const editorThemes={
  GitHub:['24292f 0969da cf222e 0a3069 0550ae 8250df 57606a 953800',
          'e1e4e8 79b8ff f97583 9ecbff 79b8ff b392f0 959da5 ffab70'],
  'No colors':null,
  'VS Code Modern':['3b3b3b 005fb8 af00db a31515 098658 795e26 008000',
                    'cccccc 569cd6 c586c0 ce9178 b5cea8 dcdcaa 80a970'],
  'VS Code Light+ / Dark+':['000000 000080 0000ff a31515 098658 795e26 008000',
                            'd4d4d4 9cdcfe 569cd6 ce9178 b5cea8 dcdcaa 80a970'],
  'VS Code Monokai':['312e34 006879 c51756 785c00 7344a5 477200 686655',
                     'f8f8f2 66d9ef ff6188 e6db74 ae81ff a6e22e a9a58f'],
  'VS Code Solarized':['586e75 116ca5 657600 18746d b34713 635eaa 627578',
                       'b2c3c7 55a9df a3b930 47b9ad f08552 9996ee 93a1a1'],
  'VS Code Kimbie':['53412f 665795 97540e 647214 a24a27 146978 71634e',
                    'd3af86 a9a1e1 f79a32 aaba79 f06431 8ab1b0 b8a48a'],
};
export function applyEditorTheme(view,name){
  const palette=editorThemes[Object.hasOwn(editorThemes,name)?name:'GitHub'];
  if(!palette){
    for(const ink of [...inks,'list','code'])view.contentDOM.style.setProperty('--ink-'+ink,'var(--reader-fg)');
    return;
  }
  const [light,dark]=palette.map(row=>row.split(' '));
  view.contentDOM.style.setProperty('--ink-list','light-dark(#'+(light[7]||light[2])+',#'+(dark[7]||dark[2])+')');
  view.contentDOM.style.setProperty('--ink-code',name==='GitHub'?'var(--ink-heading)':'var(--ink-string)');
  inks.forEach((ink,i)=>view.contentDOM.style.setProperty('--ink-'+ink,'light-dark(#'+light[i]+',#'+dark[i]+')'));
}

export function lintButton(app){
  return h('button',{type:'button',class:'md-lint-count',title:'Markdown, LaTeX and Mermaid issues (Ctrl+Shift+M)',
    onclick:()=>{
      const view=app.editor;
      if(view.dom.querySelector('.cm-panel-lint'))closeLintPanel(view);
      else { forceLinting(view); openLintPanel(view); }
    }},'Issues 0');
}
export function refreshLint(app){
  app.issues.hidden=!app.sourceVisible;
  if(app.sourceVisible){
    app.editor.dispatch({userEvent:'lint.open'});
    forceLinting(app.editor);
  }
}

export const findSource = openSearchPanel;
export function jumpToLine(view, number) {
  const anchor = view.state.doc.line(clamp(number,1,view.state.doc.lines)).from;
  view.dispatch({selection:{anchor},effects:EditorView.scrollIntoView(anchor,{y:'start',yMargin:20})});
  view.focus();
}

const snippets = [
  ['Code block', '```js\n', 'console.log("Hello")', '\n```'],
  ['HTML block','<div>\n','Content','\n</div>'],
  ['HTML comment','<!-- ','Comment',' -->'],
  ['Callout', '> [!NOTE]\n> ', 'Note'],
  ['Footnote','[^1]\n\n[^1]: ','Reference'],
  ['HTML disclosure','<details>\n<summary>More</summary>\n\n','Details','\n\n</details>'],
  ['HTML keyboard key','<kbd>','Ctrl','</kbd>'],
  ['Horizontal rule','\n---\n',''],
];

function insert(view, [,before,sample,after='']) {
  const {from,to} = view.state.selection.main;
  const content = view.state.sliceDoc(from,to) || sample;
  const block = (before + after).includes('\n') || /^(- |1\. |> )/.test(before);
  const prefix = block && view.state.doc.lineAt(from).from < from ? '\n\n' + before : before;
  if (block && to < view.state.doc.lineAt(to).to) after += '\n\n';
  const anchor = from + prefix.length;
  view.dispatch({changes:{from,to,insert:prefix+content+after}, selection:{anchor,head:anchor+content.length}, scrollIntoView:true, userEvent:'input'});
  view.focus();
}

function wrap(view, mark, end=mark) {
  const {from,to} = view.state.selection.main;
  if (from >= mark.length && view.state.sliceDoc(from-mark.length,from) === mark && view.state.sliceDoc(to,to+end.length) === end) {
    view.dispatch({changes:[{from:from-mark.length,to:from},{from:to,to:to+end.length}],selection:{anchor:from-mark.length,head:to-mark.length}});
    view.focus();
  } else insert(view,['',mark,'Text',end]);
}

export function createEditor(app) {
  const languages = {js:javascriptLanguage,javascript:javascriptLanguage,html:htmlLanguage,css:cssLanguage,python:pythonLanguage,py:pythonLanguage};
  const highlight = HighlightStyle.define([
    {tag:tags.heading,fontWeight:'700',color:'var(--ink-heading)'},
    {tag:tags.strong,fontWeight:'750'}, {tag:tags.emphasis,fontStyle:'italic'},
    {tag:[tags.url,tags.link],color:'var(--ink-heading)',textDecoration:'underline'},
    {tag:tags.monospace,color:'var(--ink-code)'},
    {tag:tags.string,color:'var(--ink-string)'},
    {tag:tags.list,color:'var(--ink-list)'},
    {tag:tags.processingInstruction,color:'inherit'},
    {tag:[tags.keyword,tags.meta,tags.tagName],color:'var(--ink-keyword)'},
    {tag:[tags.number,tags.bool,tags.null],color:'var(--ink-number)'},
    {tag:[tags.function(tags.variableName),tags.className,tags.attributeName],color:'var(--ink-function)'},
    {tag:tags.comment,fontStyle:'italic',color:'var(--ink-comment)'},
  ]);
  return new EditorView({doc:app.source, extensions:[
    basicSetup, linter(createLintSource(app),{delay:550,needsRefresh:u=>u.transactions.some(t=>t.isUserEvent('lint.open'))}), lintGutter(), EditorView.lineWrapping, placeholder('Start writing in Markdown…'),
    EditorView.contentAttributes.of({'aria-label':'Markdown source'}),
    markdown({base:markdownLanguage,extensions:[{props:[styleTags({
      // Color only the marker. A list can contain any other Markdown syntax.
      'OrderedList BulletList':tags.content,
      ListMark:tags.list,
      HeaderMark:tags.heading,
      CodeMark:tags.monospace,
      'InlineCode/...':tags.monospace,
    })]}],codeLanguages:name=>Object.hasOwn(languages,name)?languages[name]:null}),
    syntaxHighlighting(highlight),
    Prec.highest(keymap.of([indentWithTab,...['b','i','k'].map((key,i)=>({
      key:'Mod-'+key,run:view=>{if(i===2) app.executeTool('Link'); else wrap(view,i?'*':'**');return true;}
    }))])),
    EditorView.updateListener.of(update=>{
      if(app.issues && diagnosticCount(update.state)!==diagnosticCount(update.startState)){
        const count=diagnosticCount(update.state);
        app.issues.textContent='Issues '+count;
        app.issues.classList.toggle('has-issues',count>0);
      }
      if (update.docChanged) {
        app.source = update.state.doc.toString();
        app.setDirty(app.source !== app.savedSource);
        app.schedulePreviewRender();
      }
      if (update.selectionSet || update.focusChanged) app.updateDockStatus();
    }),
  ]});
}

export function createToolbar(app) {
  const view = app.editor;
  const heading = h('select',{'aria-label':'Paragraph style'}, ...['Text','Heading 1','Heading 2','Heading 3','Heading 4','Heading 5','Heading 6'].map((title,i)=>h('option',{value:i},title)));
  heading.onchange = ()=>{
    const line = view.state.doc.lineAt(view.state.selection.main.head);
    const prefix = /^#{1,6}\s+/.exec(line.text)?.[0] || '';
    view.dispatch({changes:{from:line.from,to:line.from+prefix.length,insert:+heading.value ? '#'.repeat(+heading.value)+' ':''}});
    view.focus();
  };
  app.heading = heading;
  const marks={Bold:'**',Italic:'*',Strikethrough:'~~','Inline code':'`',Highlight:'==',Superscript:'^',Subscript:'~'};
  const prefixes={'Task list':'- [ ] ','Bullet list':'- ','Numbered list':'1. ',Quote:'> '};
  app.executeTool=name=>{
    const {from,to}=view.state.selection.main;
    if(name.startsWith('Mermaid') || name==='Inline math' || name==='Display equation') {
      compose(app,name);
    } else if(name==='Undo'||name==='Redo'){
      (name==='Undo'?undo:redo)(view);
      view.focus();
    } else if(marks[name]) wrap(view,marks[name]);
    else if(name==='Underline') wrap(view,'<u>','</u>');
    else if(prefixes[name]){
      const doc=view.state.doc;
      const first=doc.lineAt(from).number,last=doc.lineAt(to>from?to-1:to).number;
      const lines=Array.from({length:last-first+1},(_,i)=>doc.line(first+i));
      const pattern=name==='Quote'?/^> /:name==='Numbered list'?/^\d+\. /:name==='Task list'?/^- \[[ xX]\] /:/^- (?!\[[ xX]\] )/;
      const remove=lines.every(line=>pattern.test(line.text));
      view.dispatch({changes:lines.map((line,i)=>{
        const prefix=name==='Numbered list'?(i+1)+'. ':prefixes[name];
        const old=(name==='Quote'?pattern:/^(?:[-*+] (?:\[[ xX]\] )?|\d+\. )/).exec(line.text)?.[0]||'';
        return {from:line.from,to:line.from+old.length,insert:remove?'':prefix};
      }),scrollIntoView:true});
      view.focus();
    } else if(name==='Clear formatting'){
      const line=view.state.doc.lineAt(from);
      const start=from===to?line.from:from,stop=from===to?line.to:to;
      const plain=view.state.sliceDoc(start,stop).replace(/^#{1,6} /gm,'').replace(/<\/?u>/gi,'')
        .replace(/(\*\*|~~|==|`|\*)([^\n]+?)\1/g,'$2');
      view.dispatch({changes:{from:start,to:stop,insert:plain},selection:{anchor:start,head:start+plain.length}});
      view.focus();
    } else if(['Link','Image','Table'].includes(name)){
      setupInsert(app,name,value=>{
        const table=name==='Table';
        const line=view.state.doc.lineAt(from);
        const afterFence=from===line.to && /^\s*(?:\$\$|`{3,}|~{3,})\s*$/.test(line.text);
        const prefix=afterFence || (table && line.from<from)?'\n\n':'';
        const suffix=table?'\n\n':'';
        const anchor=from+prefix.length+(table?2:value.length);
        view.dispatch({changes:{from,to,insert:prefix+value+suffix},selection:{anchor},scrollIntoView:true});
        view.focus();
      });
    } else insert(view,snippets.find(item=>item[0]===name));
  };
  return makeTools(app,heading,app.executeTool);
}

function startArea(app,event){
  clearTimeout(app.selBubbleTimer);
  window.InkLookup?.hideBubble();
  getSelection()?.removeAllRanges();
  copyReaderArea(null,event);
}

function areaDrag(app,event){
  if(event.button!==0 || event.pointerType!=='mouse' || event.defaultPrevented ||
      event.shiftKey || event.ctrlKey || event.metaKey ||
      event.target.closest('button,input,select,textarea,a,.md-col-resizer,.cm-foldPlaceholder,[role=button]'))return;
  const source=app.editor.contentDOM.contains(event.target);
  if(!source && !app.readPane.contains(event.target))return;
  if(!event.altKey && overReaderText(event.clientX,event.clientY))return;
  const pane=source?app.editor.scrollDOM:app.readPane;
  const bounds=pane.getBoundingClientRect();
  if(event.clientX>=bounds.left+pane.clientWidth || event.clientY>=bounds.top+pane.clientHeight)return;
  event.preventDefault();
  if(source){
    // A click in empty space should still place the caret on the nearest line.
    const anchor=app.editor.posAtCoords({x:event.clientX,y:event.clientY},false);
    if(anchor!=null)app.editor.dispatch({selection:{anchor}});
    app.editor.focus();
  }
  startArea(app,event);
}

function sourceMenu(app,event){
  if(event.target.closest('input,textarea,select'))return;
  event.preventDefault();
  window.InkLookup?.hideBubble();
  const view=app.editor;
  const keyboard=event.button!==2;
  const pos=keyboard?null:view.posAtCoords({x:event.clientX,y:event.clientY},false);
  const {from,to}=view.state.selection.main;
  // Keep the selection for a click inside it. Otherwise insert at the pointer.
  if(pos!=null&&(pos<from||pos>to))view.dispatch({selection:{anchor:pos}});
  view.focus();
  const {doc,selection}=view.state;
  const range=selection.main;
  const text=selection.ranges.filter(r=>!r.empty).map(r=>view.state.sliceDoc(r.from,r.to)).join('\n');
  const rect=view.coordsAtPos(range.head);
  const x=keyboard&&rect?rect.left:event.clientX;
  const y=keyboard&&rect?rect.bottom:event.clientY;
  const tool=name=>()=>app.executeTool(name);
  const choices=names=>names.map(name=>({label:name==='Mermaid flowchart'?'Diagram':name,run:tool(name)}));
  async function clipboard(cut){
    try{
      let insert='';
      if(cut)await navigator.clipboard.writeText(text);
      else insert=await navigator.clipboard.readText();
      if(app.destroyed||view.state.doc!==doc||!view.state.selection.eq(selection)||(!cut&&!insert))return;
      view.dispatch({...view.state.replaceSelection(insert),scrollIntoView:true,userEvent:cut?'delete.cut':'input.paste'});
      view.focus();
    }catch{
      toast(cut?'Could not cut. Try Ctrl+X.':'Could not paste. Try Ctrl+V.','err');
    }
  }
  const items=[
    {icon:'undo',label:'Undo',kbd:'Ctrl+Z',disabled:!undoDepth(view.state),run:tool('Undo')},
    {icon:'redo',label:'Redo',kbd:'Ctrl+Y',disabled:!redoDepth(view.state),run:tool('Redo')},'-',
    {icon:'cut',label:'Cut',kbd:'Ctrl+X',disabled:!text,run:()=>clipboard(true)},
    {icon:'copy',label:'Copy',kbd:'Ctrl+C',disabled:!text,run:()=>app.copyText(text)},
    {icon:'paste',label:'Paste',kbd:'Ctrl+V',run:()=>clipboard(false)},
    app.areaMenuItem,
    {icon:'text',label:'Select all',kbd:'Ctrl+A',run:()=>{
      view.dispatch({selection:{anchor:0,head:doc.length}});view.focus();
    }},'-',
    {icon:'text-size',label:'Format',items:choices(['Bold','Italic','Underline','Strikethrough','Highlight','Inline code','Bullet list','Numbered list','Task list','Quote','Clear formatting'])},
    {icon:'plus',label:'Insert',items:choices(['Link','Image','Table','Inline math','Display equation','Mermaid flowchart','Code block','Horizontal rule'])},
  ];
  if(text.trim())items.push({icon:'book',label:'Reading tools',items:selectionMenu(text.trim(),rect||new DOMRect(x,y)).filter(item=>item!=='-'&&item.icon!=='copy')});
  items.push('-',
    {icon:'search',label:'Find in document',kbd:'Ctrl+F',run:()=>app.searchDocument()},
    {icon:'eye',label:app.previewing?'Hide preview':'Show preview',kbd:'Ctrl+Shift+P',run:()=>app.togglePreview()},
    {icon:'book',label:'Switch to Read view',kbd:'Ctrl+E',run:()=>app.setMode('read')});
  showMenu(x,y,items);
}

export function bindWorkspace(app) {
  const view=app.editor;
  app.areaMenuItem={icon:'area-copy',label:'Copy rectangular area',kbd:'Alt+Drag',run:()=>startArea(app)};
  app.workspace.addEventListener('pointerdown',event=>areaDrag(app,event),true);
  app.editPane.addEventListener('contextmenu',event=>sourceMenu(app,event));
  app.article.onchange=e=>{
    const cb=e.target.closest('.md-task-cb');
    if (!cb || app.renderedSource!==app.source) return;
    const line=view.state.doc.line(+cb.dataset.taskLine);
    const match=/^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[([ xX])\]/.exec(line.text);
    if (!match) return;
    const from=line.from+match[0].length-2;
    view.dispatch({changes:{from,to:from+1,insert:cb.checked?'x':' '}});
  };
  app.article.addEventListener('click',e=>{
    const block=e.target.closest('[data-line]');
    if (!block || !e.altKey || !+block.dataset.line) return;
    e.preventDefault();e.stopImmediatePropagation();
    if (!app.sourceVisible) app.setMode('edit');
    jumpToLine(view,+block.dataset.line);
  },true);
  app.onKey=e=>{
    if (!(e.ctrlKey||e.metaKey) || app.palette.open || app.insertDialog.open || e.defaultPrevented) return;
    const key=e.key.toLowerCase();
    if (key==='s' && e.shiftKey) downloadBlob(new Blob([app.source],{type:'text/markdown'}),app.ctx.name);
    else if (key==='s') app.save();
    else if (key==='p' && e.shiftKey && app.s.mode==='edit') app.togglePreview();
    else if (key==='p') app.print();
    else if (key==='f') app.searchDocument();
    else if (key==='e') app.setMode(app.s.mode==='read'?'edit':'read');
    else if (key==='i' && e.shiftKey) { if(!app.sourceVisible) app.setMode('edit');app.insertBlock(); }
    else return;
    e.preventDefault();
  };
  window.addEventListener('keydown',app.onKey);
}

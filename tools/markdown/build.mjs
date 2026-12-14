// Run npm ci and npm run build here. No runtime network dependencies.
import { build } from 'esbuild';
import { cp, mkdir, readFile, writeFile, readdir } from 'node:fs/promises';

const outdir = '../../lib/markdown';
await mkdir(outdir, { recursive: true });
await cp('node_modules/mathlive/fonts',outdir+'/fonts',{recursive:true});
const packages = new Set();
for (const [name, source] of Object.entries({
  editor: `
    export {linter,lintGutter,diagnosticCount,openLintPanel,closeLintPanel,forceLinting} from '@codemirror/lint';
    export {basicSetup} from 'codemirror';
    export {EditorView, keymap, placeholder} from '@codemirror/view';
    export {EditorState, Prec} from '@codemirror/state';
    export {indentWithTab, undo, redo, undoDepth, redoDepth} from '@codemirror/commands';
    export {openSearchPanel, gotoLine} from '@codemirror/search';
    export {markdown, markdownLanguage} from '@codemirror/lang-markdown';
    export {HighlightStyle, syntaxHighlighting} from '@codemirror/language';
    export {tags, styleTags} from '@lezer/highlight';
    export {javascriptLanguage} from '@codemirror/lang-javascript';
    export {htmlLanguage} from '@codemirror/lang-html';
    export {cssLanguage} from '@codemirror/lang-css';
    export {pythonLanguage} from '@codemirror/lang-python';
  `,
  render: `
    export {default as MarkdownIt} from 'markdown-it';
    export {default as footnotes} from 'markdown-it-footnote';
    export {default as mark} from 'markdown-it-mark';
    export {default as sub} from 'markdown-it-sub';
    export {default as sup} from 'markdown-it-sup';
    export {full as emoji} from 'markdown-it-emoji';
    export {default as texmath} from 'markdown-it-texmath';
    export {default as katex} from 'katex';
    export {default as purify} from 'dompurify';
    export {default as hljs} from 'highlight.js/lib/common';
  `,
  formula: "export { MathfieldElement } from 'mathlive';",
  diagrams: "export { default } from 'mermaid';",
})) {
  const result = await build({stdin:{contents:source,resolveDir:process.cwd()},bundle:true,
    minify:true,format:'esm',target:'chrome120',legalComments:'eof',metafile:true,
    outfile:outdir+'/'+name+'.mjs'});
  for (const path of Object.keys(result.metafile.inputs)) {
    const match=path.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/);
    if(match) packages.add(match[1]);
  }
}
const notices=[];
for (const path of [...packages].sort()) {
  const info=JSON.parse(await readFile(path+'/package.json','utf8'));
  const files=(await readdir(path)).filter(f=>/^(license|licence|notice|copying)([.-]|$)/i.test(f));
  notices.push(info.name+' '+info.version+' ('+info.license+')');
  for(const file of files) notices.push(await readFile(path+'/'+file,'utf8'));
}
await writeFile(outdir+'/NOTICES.txt', notices.join('\n\n'));

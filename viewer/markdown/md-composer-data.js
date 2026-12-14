export const diagrams = {
  Flowchart:'flowchart LR\n  A([Start]) --> B{Ready?}\n  B -->|Yes| C[Publish]\n  B -->|No| D[Revise]\n  D --> B',
  Sequence:'sequenceDiagram\n  participant A as Reader\n  participant B as Library\n  A->>B: Request book\n  B-->>A: Return book',
  'Class diagram':'classDiagram\n  Library "1" --> "*" Book\n  class Book {\n    +String title\n    +open()\n  }',
  'Pie chart':'pie title Progress\n  "Complete" : 75\n  "Remaining" : 25',
  'Entity relationship':'erDiagram\n  AUTHOR ||--o{ BOOK : writes\n  BOOK ||--|{ CHAPTER : contains',
  'State diagram':'stateDiagram-v2\n  [*] --> Draft\n  Draft --> Review\n  Review --> Published\n  Published --> [*]',
  'Mind map':'mindmap\n  root((Project))\n    Research\n      Interviews\n    Design\n    Delivery',
  Timeline:'timeline\n  title Project milestones\n  January : Research\n  February : Design\n  March : Launch',
  Gantt:'gantt\n  title Project plan\n  dateFormat YYYY-MM-DD\n  section Work\n  Research :a, 2026-01-01, 5d\n  Build :after a, 8d',
  'User journey':'journey\n  title Read a book\n  section Library\n    Search: 4: Reader\n    Open: 5: Reader',
  'Git graph':'gitGraph\n  commit\n  branch feature\n  checkout feature\n  commit\n  checkout main\n  merge feature',
  'XY chart':'xychart-beta\n  title "Weekly progress"\n  x-axis [Mon, Tue, Wed, Thu, Fri]\n  y-axis "Pages" 0 --> 100\n  bar [20, 40, 65, 80, 95]',
  Quadrant:'quadrantChart\n  x-axis Low effort --> High effort\n  y-axis Low impact --> High impact\n  Option A: [0.2, 0.8]\n  Option B: [0.6, 0.4]',
  Sankey:'sankey-beta\n\nInput,Processing,80\nInput,Storage,20\nProcessing,Output,80',
  'Block diagram':'block-beta\n  columns 3\n  A["Input"] B["Process"] C["Output"]',
  'Network packet':'packet-beta\n  0-15: "Source"\n  16-31: "Destination"\n  32-63: "Data"',
  Architecture:'architecture-beta\n  service api(server)[API]\n  service db(database)[Storage]\n  api:R -- L:db',
  Kanban:'kanban\n  todo[To do]\n    a[Research]\n  doing[In progress]\n    b[Write]\n  done[Done]\n    c[Plan]',
  'C4 context':'C4Context\n  Person(reader, "Reader")\n  System(library, "Library")\n  Rel(reader, library, "Uses")',
  Requirements:'requirementDiagram\n  requirement search {\n    id: 1\n    text: Find a book\n    risk: low\n    verifymethod: test\n  }',
  Radar:'radar-beta\n  axis a["Speed"], b["Quality"], c["Cost"]\n  curve x["Project"]{80, 90, 60}',
  Treemap:'treemap-beta\n"Library"\n    "Fiction": 30\n    "Nonfiction": 20',
  'Blank Mermaid':'',
};

export const equations = {
  'Quadratic formula':'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
  'Pythagorean theorem':'a^2 + b^2 = c^2',
  'Finite sum':'\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}',
  'Definite integral':'\\int_0^1 x^2\\,dx = \\frac{1}{3}',
  Limit:'\\lim_{x\\to 0}\\frac{\\sin x}{x}=1',
  Derivative:'\\frac{d}{dx} x^n = n x^{n-1}',
  'Binomial theorem':'(x+y)^n=\\sum_{k=0}^n \\binom{n}{k}x^{n-k}y^k',
  Matrix:'A = \\begin{bmatrix}a & b \\\\ c & d\\end{bmatrix}',
  'Piecewise function':'f(x)=\\begin{cases}x^2 & x \\ge 0 \\\\ -x & x<0\\end{cases}',
  'Aligned equations':'\\begin{aligned}x+y &= 5 \\\\ x-y &= 1\\end{aligned}',
  'Blank equation':'',
};

const commands = text=>text.split(' ').map(key=>'\\'+key);
export const mathTools = {
  Essentials:['\\frac{a}{b}','\\sqrt{x}','\\sqrt[n]{x}','x^{n}','x_{i}','\\sum_{i=1}^{n} x_i','\\int_a^b f(x)\\,dx','\\lim_{x\\to 0} f(x)','\\pi','\\infty','\\pm','\\times','\\div','\\neq','\\leq','\\geq','\\approx','\\rightarrow'],
  'Greek letters':commands('alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi omicron pi varpi rho sigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega'),
  'Operators and relations':commands('pm mp times div cdot ast circ bullet cap cup subset subseteq supset supseteq in notin emptyset forall exists neg land lor neq leq geq equiv approx sim propto perp parallel angle therefore because'),
  Calculus:['\\frac{d}{dx}','\\frac{\\partial f}{\\partial x}','\\lim_{x\\to\\infty}','\\sum_{k=1}^n','\\prod_{k=1}^n','\\int_a^b','\\iint_D','\\iiint_V','\\oint_C','\\partial','\\nabla','\\infty','\\binom{n}{k}'],
  Functions:commands('sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh log ln exp min max det gcd mod').concat(['\\log_b{x}','e^{x}','\\lvert x\\rvert','\\lfloor x\\rfloor','\\lceil x\\rceil']),
  'Matrices and arrays':['matrix','pmatrix','bmatrix','Bmatrix','vmatrix','Vmatrix'].map(t=>'\\begin{'+t+'}a & b \\\\ c & d\\end{'+t+'}').concat([equations['Piecewise function'],equations['Aligned equations']]),
  Arrows:commands('leftarrow rightarrow leftrightarrow Leftarrow Rightarrow Leftrightarrow uparrow downarrow mapsto longrightarrow implies iff to'),
  'Accents and styles':['\\vec{x}','\\hat{x}','\\bar{x}','\\tilde{x}','\\dot{x}','\\ddot{x}','\\overline{AB}','\\overrightarrow{AB}','\\underbrace{x+y}_{n}','\\boxed{x}','\\mathbf{x}','\\mathbb{R}','\\mathcal{F}','\\text{word}'],
};

export function formatBlock(value,kind){
  const body=value.trim();
  if(kind==='inline')return '$'+body+'$';
  if(kind==='display')return '$$\n'+body+'\n$$';
  return '```mermaid\n'+body+'\n```';
}

// Reopen an existing expression when the caret or selection is inside it.
export function sourceRange(text,from,to,diagram){
  if(!diagram){
    const other=/^(`{3,}|~{3,})(?:math|tex|latex)[ \t]*\n([\s\S]*?)^\1[ \t]*$|\\\((.+?)\\\)|\\\[([\s\S]*?)\\\]/gm;
    for(const match of text.matchAll(other)){
      const end=match.index+match[0].length;
      if(match.index>from)break;
      if(to>end || (from===to&&(from===match.index||to===end)))continue;
      return {from:match.index,to:end,value:(match[2]??match[3]??match[4]).trim(),kind:match[3]?'inline':'display'};
    }
  }
  const pattern=diagram?/^(`{3,}|~{3,})mermaid[ \t]*\n([\s\S]*?)^\1[ \t]*$/gm:
    /^(\$\$)[ \t]*\n([\s\S]*?)^\$\$[ \t]*$|(?<![\\$])(\${1,2})(?!\$)([^\n$]+?)\3(?!\$)/gm;
  for(const match of text.matchAll(pattern)){
    if(match.index>from)break;
    const end=match.index+match[0].length;
    if(to>end || (from===to && (from===match.index||to===end)))continue;
    return {from:match.index,to:end,value:(match[2]??match[4]).trim(),kind:diagram?'diagram':match[3]==='$'?'inline':'display'};
  }
  return {from,to,value:text.slice(from,to)};
}

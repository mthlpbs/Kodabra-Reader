// Offline LaTeX math -> HTML5 MathML renderer (CSP-clean, zero external dependencies).

const escXml = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const SYMBOLS = new Map([
  // Lowercase Greek
  ['alpha', 'α'], ['beta', 'β'], ['gamma', 'γ'], ['delta', 'δ'], ['epsilon', 'ϵ'], ['varepsilon', 'ε'],
  ['zeta', 'ζ'], ['eta', 'η'], ['theta', 'θ'], ['vartheta', 'ϑ'], ['iota', 'ι'], ['kappa', 'κ'],
  ['lambda', 'λ'], ['mu', 'μ'], ['nu', 'ν'], ['xi', 'ξ'], ['pi', 'π'], ['varpi', 'ϖ'],
  ['rho', 'ρ'], ['varrho', 'ϱ'], ['sigma', 'σ'], ['varsigma', 'ς'], ['tau', 'τ'], ['upsilon', 'υ'],
  ['phi', 'ϕ'], ['varphi', 'φ'], ['chi', 'χ'], ['psi', 'ψ'], ['omega', 'ω'],
  // Uppercase Greek
  ['Gamma', 'Γ'], ['Delta', 'Δ'], ['Theta', 'Θ'], ['Lambda', 'Λ'], ['Xi', 'Ξ'], ['Pi', 'Π'],
  ['Sigma', 'Σ'], ['Upsilon', 'Υ'], ['Phi', 'Φ'], ['Psi', 'Ψ'], ['Omega', 'Ω'],
  // Operators, relations, arrows, symbols
  ['pm', '±'], ['mp', '∓'], ['times', '×'], ['div', '÷'], ['cdot', '·'], ['ast', '∗'], ['star', '⋆'],
  ['circ', '∘'], ['bullet', '•'], ['oplus', '⊕'], ['otimes', '⊗'], ['ominus', '⊖'],
  ['le', '≤'], ['leq', '≤'], ['ge', '≥'], ['geq', '≥'], ['ne', '≠'], ['neq', '≠'],
  ['approx', '≈'], ['equiv', '≡'], ['sim', '∼'], ['simeq', '≃'], ['cong', '≅'], ['propto', '∝'],
  ['ll', '≪'], ['gg', '≫'], ['prec', '≺'], ['succ', '≻'],
  ['infty', '∞'], ['partial', '∂'], ['nabla', '∇'], ['forall', '∀'], ['exists', '∃'], ['nexists', '∄'],
  ['in', '∈'], ['notin', '∉'], ['ni', '∋'], ['subset', '⊂'], ['supset', '⊃'], ['subseteq', '⊆'], ['supseteq', '⊇'],
  ['cup', '∪'], ['cap', '∩'], ['setminus', '∖'], ['emptyset', '∅'], ['varnothing', '∅'],
  ['neg', '¬'], ['lnot', '¬'], ['land', '∧'], ['lor', '∨'], ['wedge', '∧'], ['vee', '∨'],
  ['to', '→'], ['rightarrow', '→'], ['leftarrow', '←'], ['leftrightarrow', '↔'], ['mapsto', '↦'],
  ['Rightarrow', '⇒'], ['Leftarrow', '⇐'], ['Leftrightarrow', '⇔'], ['iff', '⇔'], ['implies', '⟹'],
  ['uparrow', '↑'], ['downarrow', '↓'], ['ldots', '…'], ['cdots', '⋯'], ['vdots', '⋮'], ['ddots', '⋱'], ['dots', '…'],
  ['prime', '′'], ['angle', '∠'], ['perp', '⊥'], ['parallel', '∥'], ['hbar', 'ℏ'], ['ell', 'ℓ'],
  ['Re', 'ℜ'], ['Im', 'ℑ'], ['aleph', 'ℵ'], ['mid', '∣'], ['nmid', '∤'], ['therefore', '∴'], ['because', '∵'],
  ['{', '{'], ['}', '}'], ['%', '%'], ['$', '$'], ['&', '&'], ['#', '#'], ['_', '_'],
]);

const BIG_OPS = new Map([
  ['sum', '∑'], ['prod', '∏'], ['coprod', '∐'], ['int', '∫'], ['iint', '∬'], ['iiint', '∭'],
  ['oint', '∮'], ['bigcup', '⋃'], ['bigcap', '⋂'], ['bigoplus', '⨁'], ['bigotimes', '⨂'],
]);

const FUNCS = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
  'log', 'ln', 'lg', 'exp', 'lim', 'limsup', 'liminf', 'sup', 'inf', 'max', 'min', 'argmax', 'argmin',
  'det', 'dim', 'ker', 'hom', 'deg', 'gcd', 'lcm', 'mod', 'bmod', 'pmod', 'Pr',
]);

const ACCENTS = new Map([
  ['hat', '^'], ['widehat', '^'], ['bar', '¯'], ['overline', '¯'], ['vec', '→'], ['tilde', '~'],
  ['widetilde', '~'], ['dot', '˙'], ['ddot', '¨'],
]);

const BLACKBOARD = new Map([
  ['R', 'ℝ'], ['N', 'ℕ'], ['Z', 'ℤ'], ['Q', 'ℚ'], ['C', 'ℂ'], ['P', 'ℙ'], ['E', '𝔼'], ['F', '𝔽'], ['H', 'ℍ'],
]);

const SPACES = new Map([
  [',', '0.167em'], [':', '0.222em'], [';', '0.278em'], ['!', '-0.167em'], ['quad', '1em'], ['qquad', '2em'], [' ', '0.25em'],
]);

function tokenize(src) {
  const tokens = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '\\') {
      i++;
      if (i >= n) break;
      if (src[i] === '\\') {
        tokens.push({ type: 'cmd', val: '\\' });
        i++;
      } else if (/[a-zA-Z]/.test(src[i])) {
        let j = i;
        while (j < n && /[a-zA-Z]/.test(src[j])) j++;
        tokens.push({ type: 'cmd', val: src.slice(i, j) });
        i = j;
      } else {
        tokens.push({ type: 'cmd', val: src[i] });
        i++;
      }
      continue;
    }
    if (ch === '{' || ch === '}' || ch === '^' || ch === '_' || ch === '&') {
      tokens.push({ type: ch, val: ch });
      i++;
      continue;
    }
    if (/\d/.test(ch)) {
      let j = i;
      while (j < n && /[\d.]/.test(src[j])) j++;
      tokens.push({ type: 'num', val: src.slice(i, j) });
      i = j;
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      tokens.push({ type: 'ident', val: ch });
      i++;
      continue;
    }
    tokens.push({ type: 'op', val: ch });
    i++;
  }
  return tokens;
}

export function renderLatexToMathML(latex, display = false) {
  const tokens = tokenize(String(latex || ''));
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  function readGroupRawText() {
    const t = peek();
    if (!t || t.type !== '{') return t ? (next().val || '') : '';
    next();
    let out = '';
    let depth = 1;
    while (pos < tokens.length && depth > 0) {
      const cur = next();
      if (cur.type === '{') { depth++; out += '{'; }
      else if (cur.type === '}') { depth--; if (depth > 0) out += '}'; }
      else out += cur.type === 'cmd' ? (SYMBOLS.get(cur.val) || '\\' + cur.val) : cur.val;
    }
    return out;
  }

  function parseMatrixBody(env) {
    const rows = [[]];
    let cell = [];
    const flushCell = () => {
      rows[rows.length - 1].push(cell.length === 1 ? cell[0] : `<mrow>${cell.join('')}</mrow>`);
      cell = [];
    };
    while (pos < tokens.length) {
      const t = peek();
      if (t.type === 'cmd' && t.val === 'end') {
        next();
        readGroupRawText();
        break;
      }
      if (t.type === 'cmd' && t.val === '\\') {
        next();
        flushCell();
        rows.push([]);
        continue;
      }
      if (t.type === '&') {
        next();
        flushCell();
        continue;
      }
      cell.push(parseAtom());
    }
    flushCell();
    if (rows.length > 1 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '<mrow></mrow>') rows.pop();
    const trs = rows.map((r) => `<mtr>${r.map((c) => `<mtd>${c}</mtd>`).join('')}</mtr>`).join('');
    const table = `<mtable>${trs}</mtable>`;
    const fences = {
      pmatrix: ['(', ')'], bmatrix: ['[', ']'], Bmatrix: ['{', '}'],
      vmatrix: ['|', '|'], Vmatrix: ['‖', '‖'], cases: ['{', ''],
    }[env];
    if (fences) {
      return `<mrow><mo>${escXml(fences[0])}</mo>${table}${fences[1] ? `<mo>${escXml(fences[1])}</mo>` : ''}</mrow>`;
    }
    return table;
  }

  function parseArg() {
    const t = peek();
    if (!t) return '<mrow></mrow>';
    if (t.type === '{') {
      next();
      const inner = parseList('}');
      if (peek()?.type === '}') next();
      return inner;
    }
    return parseAtom();
  }

  function parseAtom() {
    const t = peek();
    if (!t) return '';
    if (t.type === '}') return '';
    next();
    if (t.type === 'num') return `<mn>${escXml(t.val)}</mn>`;
    if (t.type === 'ident') return `<mi>${escXml(t.val)}</mi>`;
    if (t.type === 'op') return `<mo>${escXml(t.val)}</mo>`;
    if (t.type === '&') return '<mspace width="0.5em"/>';
    if (t.type === '{') {
      const inner = parseList('}');
      if (peek()?.type === '}') next();
      return inner;
    }
    if (t.type === 'cmd') {
      const cmd = t.val;
      if (cmd === 'frac' || cmd === 'dfrac' || cmd === 'tfrac') {
        const a = parseArg(), b = parseArg();
        return `<mfrac>${a}${b}</mfrac>`;
      }
      if (cmd === 'sqrt') {
        if (peek()?.type === 'op' && peek().val === '[') {
          next();
          const degParts = [];
          while (peek() && !(peek().type === 'op' && peek().val === ']')) degParts.push(parseScriptable());
          if (peek()?.type === 'op' && peek().val === ']') next();
          const rad = parseArg();
          return `<mroot>${rad}<mrow>${degParts.join('')}</mrow></mroot>`;
        }
        return `<mroot>${parseArg()}<mrow></mrow></mroot>`.replace('<mroot>', '<msqrt>').replace('<mrow></mrow></mroot>', '</msqrt>');
      }
      if (cmd === 'begin') {
        const env = readGroupRawText().trim();
        return parseMatrixBody(env);
      }
      if (cmd === 'left') {
        const d = next();
        const open = d ? (d.val === '.' ? '' : (SYMBOLS.get(d.val) || d.val)) : '(';
        const body = parseList('right');
        if (peek()?.type === 'cmd' && peek().val === 'right') next();
        const closeTok = next();
        const close = closeTok ? (closeTok.val === '.' ? '' : (SYMBOLS.get(closeTok.val) || closeTok.val)) : ')';
        return `<mrow>${open ? `<mo stretchy="true">${escXml(open)}</mo>` : ''}${body}${close ? `<mo stretchy="true">${escXml(close)}</mo>` : ''}</mrow>`;
      }
      if (cmd === 'right') return '';
      if (cmd === 'text' || cmd === 'textrm' || cmd === 'mbox') {
        return `<mtext>${escXml(readGroupRawText())}</mtext>`;
      }
      if (cmd === 'mathrm' || cmd === 'operatorname') {
        return `<mi mathvariant="normal">${escXml(readGroupRawText())}</mi>`;
      }
      if (cmd === 'mathbf' || cmd === 'boldsymbol' || cmd === 'bm') {
        const inner = parseArg();
        return inner.includes('<mi>') ? inner.replaceAll('<mi>', '<mi mathvariant="bold">') : `<mstyle mathvariant="bold">${inner}</mstyle>`;
      }
      if (cmd === 'mathit') return `<mstyle mathvariant="italic">${parseArg()}</mstyle>`;
      if (cmd === 'mathbb') {
        const raw = readGroupRawText().trim();
        return `<mi>${[...raw].map((ch) => BLACKBOARD.get(ch) || escXml(ch)).join('')}</mi>`;
      }
      if (cmd === 'underline') return `<munder>${parseArg()}<mo>_</mo></munder>`;
      if (ACCENTS.has(cmd)) return `<mover accent="true">${parseArg()}<mo>${escXml(ACCENTS.get(cmd))}</mo></mover>`;
      if (SPACES.has(cmd)) return `<mspace width="${SPACES.get(cmd)}"/>`;
      if (BIG_OPS.has(cmd)) return `<mo data-big="1">${BIG_OPS.get(cmd)}</mo>`;
      if (FUNCS.has(cmd)) return `<mi>${escXml(cmd)}</mi>`;
      if (SYMBOLS.has(cmd)) {
        const sym = SYMBOLS.get(cmd);
        const isIdent = /[α-ωΑ-Ωa-zA-Zℏℓℜℑℵ]/.test(sym);
        return isIdent ? `<mi>${escXml(sym)}</mi>` : `<mo>${escXml(sym)}</mo>`;
      }
      return `<mi>${escXml(cmd)}</mi>`;
    }
    return '';
  }

  function parseScriptable() {
    const base = parseAtom();
    if (!base) return '';
    let sub = null, sup = null;
    while (peek() && (peek().type === '^' || peek().type === '_')) {
      const kind = next().type;
      const arg = parseArg();
      if (kind === '_') sub = arg;
      else sup = arg;
    }
    if (!sub && !sup) return base;
    const isBig = base.includes('data-big="1"');
    const cleanBase = isBig ? base.replace(' data-big="1"', '') : base;
    if (isBig && display) {
      if (sub && sup) return `<munderover>${cleanBase}${sub}${sup}</munderover>`;
      if (sub) return `<munder>${cleanBase}${sub}</munder>`;
      return `<mover>${cleanBase}${sup}</mover>`;
    }
    if (sub && sup) return `<msubsup>${cleanBase}${sub}${sup}</msubsup>`;
    if (sub) return `<msub>${cleanBase}${sub}</msub>`;
    return `<msup>${cleanBase}${sup}</msup>`;
  }

  function parseList(stopType = null) {
    const parts = [];
    while (pos < tokens.length) {
      const t = peek();
      if (stopType && (t.type === stopType || (t.type === 'cmd' && t.val === stopType))) break;
      const node = parseScriptable();
      if (!node) break;
      parts.push(node.replace(' data-big="1"', ''));
    }
    return parts.length === 1 ? parts[0] : `<mrow>${parts.join('')}</mrow>`;
  }

  const inner = parseList();
  return `<math xmlns="http://www.w3.org/1998/Math/MathML" display="${display ? 'block' : 'inline'}">${inner}</math>`;
}

export function renderMathHtml(latex, display = false) {
  const raw = String(latex ?? '').trim();
  const mathml = renderLatexToMathML(raw, display);
  if (display) {
    return `<div class="md-math md-math-block" data-latex="${escXml(raw)}"><div class="md-math-inner">${mathml}</div><button type="button" class="md-copy-btn md-math-copy" data-copy-latex="1" title="Copy LaTeX source">Copy LaTeX</button></div>`;
  }
  return `<span class="md-math md-math-inline" data-latex="${escXml(raw)}">${mathml}</span>`;
}

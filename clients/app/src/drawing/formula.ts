// The formulas of a graph's curves: numbers, variables, + - * / ^, brackets and
// the functions below. Read into closures, never run as code. The server checks
// them first, in the same language (ai/drawing/formula.rs).
const LIMIT = 200;
const DEPTH = 20;
const ONE: Record<string, (x: number) => number> = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
  exp: Math.exp, ln: Math.log, log: Math.log10, sqrt: Math.sqrt, abs: Math.abs, floor: Math.floor, ceil: Math.ceil
};
const TWO: Record<string, (x: number, y: number) => number> = { min: Math.min, max: Math.max };
const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E };
const has = (of: object, name: string) => Object.hasOwn(of, name);

export type Vars = Record<string, number>;
export type Formula = (vars: Vars) => number;

// `text` as a function of `names`, whose value isn't finite where the curve
// has a gap. Null when it can't be read.
export function readFormula(text: string, names: readonly string[]): Formula | null {
  if (text.length > LIMIT) return null;
  const tokens = text.match(/\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|[A-Za-z]\w*|[^\s]/g) ?? [];
  let at = 0;
  const take = (sign: string) => tokens[at] === sign && !!++at;
  const need = (sign: string) => { if (!take(sign)) throw new SyntaxError(sign); };

  const sum = (depth: number): Formula => {
    if (depth > DEPTH) throw new SyntaxError("depth");
    let left = product(depth);
    for (;;) {
      const a = left;
      if (take("+")) { const b = product(depth); left = (v) => a(v) + b(v); }
      else if (take("-")) { const b = product(depth); left = (v) => a(v) - b(v); }
      else return left;
    }
  };
  const product = (depth: number): Formula => {
    let left = signed(depth);
    for (;;) {
      const a = left;
      if (take("*")) { const b = signed(depth); left = (v) => a(v) * b(v); }
      else if (take("/")) { const b = signed(depth); left = (v) => a(v) / b(v); }
      else return left;
    }
  };
  // -x^2 is -(x^2).
  const signed = (depth: number): Formula => {
    if (depth > DEPTH) throw new SyntaxError("depth");
    if (take("-")) { const a = signed(depth + 1); return (v) => -a(v); }
    const a = single(depth);
    if (!take("^")) return a;
    const b = signed(depth + 1);
    return (v) => a(v) ** b(v);
  };
  const single = (depth: number): Formula => {
    if (take("(")) { const a = sum(depth + 1); need(")"); return a; }
    const token = tokens[at++] ?? "";
    if (/^[\d.]/.test(token)) {
      const value = Number(token);
      if (Number.isNaN(value)) throw new SyntaxError(token);
      return () => value;
    }
    if (has(ONE, token)) {
      const f = ONE[token]!;
      need("(");
      const a = sum(depth + 1);
      need(")");
      return (v) => f(a(v));
    }
    if (has(TWO, token)) {
      const f = TWO[token]!;
      need("(");
      const a = sum(depth + 1);
      need(",");
      const b = sum(depth + 1);
      need(")");
      return (v) => f(a(v), b(v));
    }
    if (names.includes(token)) return (v) => v[token] ?? NaN;
    if (has(CONSTANTS, token)) return () => CONSTANTS[token]!;
    throw new SyntaxError(token);
  };

  try {
    const read = sum(0);
    return at === tokens.length ? read : null;
  } catch {
    return null;
  }
}

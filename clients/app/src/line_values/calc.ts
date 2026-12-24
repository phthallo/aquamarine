import { addCycle, type CycleUnit } from "../calendar";
import { datePhrases, type DateOrder } from "../date_phrases";
import { fmtDayMonth } from "../format";
import { MASK } from "../suggestions";
import { convert, findUnit, ounce, type Dimension, type Unit } from "./units";
import { convertTime } from "./zones";

// The calculator in notes: a line that is one calculation as a whole
// ("25*18+120", "5 km in mi", "120 EUR in AUD", "today + 10 days") gets
// its answer. Parsed and worked out on the device; nothing is evaluated as
// code.

// Units of each currency per euro, as GET /rates answers.
export interface Rates { date: string | null; rates: Record<string, number> }

// How the device writes numbers: its decimal and group separators, and its
// region, which decides what "$" and a cup are.
export interface NumberLocale { tag: string; decimal: string; group: string; region: string }

export interface CalcOptions {
  today: string;
  rates?: Rates | null;
  locale?: NumberLocale;
  order?: DateOrder;
  // Values named by lines above ("rent = $1,200"), by lower-case name.
  names?: ReadonlyMap<string, Quantity>;
}

// A line's answer. `unit` is what totals add it up by: a unit's label or
// a currency's code. `shown` is false for a line that only states an
// amount ("$4.50", "2 h"), which counts in totals but has nothing to work
// out.
export interface LineValue {
  number: number;
  unit: string | null;
  text: string;
  kind: "number" | "quantity" | "currency" | "date";
  shown: boolean;
}

export interface Calculation {
  value: LineValue;
  // The line ends in "=": the answer is offered after the caret.
  ghost: boolean;
  // The line names its value ("rent = $1,200") for the lines below it.
  defines?: { name: string; quantity: Quantity };
  // The line's value counts in no total: it uses a name, so it is worked
  // out from other lines, or it names a plain number ("people = 4").
  uncounted?: boolean;
  // The answer as a quantity, which "that" on the next line stands for.
  quantity?: Quantity;
}

export function deviceLocale(tag = typeof navigator === "undefined" ? "en-US" : navigator.language || "en-US"): NumberLocale {
  let decimal = ".";
  let group = ",";
  let region = "US";
  try {
    for (const part of new Intl.NumberFormat(tag).formatToParts(12345.6)) {
      if (part.type === "decimal") decimal = part.value;
      if (part.type === "group") group = part.value;
    }
    region = new Intl.Locale(tag).maximize().region ?? region;
  } catch { /* an unknown tag keeps the defaults */ }
  return { tag, decimal, group, region };
}

const EN: NumberLocale = { tag: "en-US", decimal: ".", group: ",", region: "US" };

const CURRENCY_SYMBOLS: Record<string, string> = { "€": "EUR", "£": "GBP", "¥": "JPY", "₹": "INR", "₩": "KRW", "₪": "ILS", "₱": "PHP", "฿": "THB" };
const DOLLAR: Record<string, string> = { AU: "AUD", NZ: "NZD", CA: "CAD", SG: "SGD", HK: "HKD", MX: "MXN" };
const CODES = new Set(["USD", "EUR", "GBP", "AUD", "NZD", "CAD", "JPY", "CNY", "CHF", "SEK", "NOK", "DKK", "INR", "SGD", "HKD", "KRW", "MXN", "BRL", "ZAR", "PLN", "CZK", "HUF", "THB", "IDR", "ILS", "MYR", "PHP", "TRY", "RON", "ISK", "BGN"]);
const CONVERT = new Set(["in", "to", "as", "into"]);

// A quantity while a line is worked out: a plain number, an amount of a
// unit or of a currency, or a percentage. `oz` is an ounce not yet known
// to be weight or fluid.
interface Q { n: number; unit: Unit | null; cur: string | null; pct?: boolean; oz?: boolean }
export type Quantity = Readonly<Q>;

// `range`: a dash between two numbers with no space around it ("2-3",
// "20–25", "$5-$10"), which may be a range rather than a subtraction.
type Token =
  | { t: "num"; n: number }
  | { t: "op"; op: string; range?: boolean }
  | { t: "word"; w: string }
  | { t: "cur"; code: string };

const measured = (q: Q) => !!(q.unit || q.cur || q.oz);

class Fail extends Error {}
const fail = (): never => { throw new Fail(); };

const LINE_MARKER = /^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)?(?:\[[ xX]\]\s+)?/;
const MONEY = /[$€£¥₹₩₪₱฿]/;

// Whether a line may need the currency rates.
export function mentionsCurrency(text: string) {
  return MONEY.test(text) || (text.match(/\b[a-z]{3}\b/gi) ?? []).some((w) => CODES.has(w.toUpperCase()));
}

function tokenize(text: string, locale: NumberLocale): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/\d/.test(c) || (c === "." && /\d/.test(text[i + 1] ?? ""))) {
      const m = text.slice(i).match(/^\d*(?:[.,]\d+)*/)!;
      const raw = m[0];
      const n = readNumber(raw, locale);
      i += raw.length;
      // "5k" is five thousand.
      if (text[i] === "k" && !/\p{L}/u.test(text[i + 1] ?? "")) { out.push({ t: "num", n: n * 1000 }); i++; continue; }
      out.push({ t: "num", n });
      continue;
    }
    if (c === "-" || c === "–") {
      const range = /\d/.test(text[i - 1] ?? "") && /[\d.$€£¥₹₩₪₱฿]/.test(text[i + 1] ?? "");
      out.push({ t: "op", op: "-", ...(range ? { range } : {}) });
      i++;
      continue;
    }
    if ("+*/^()%".includes(c)) { out.push({ t: "op", op: c }); i++; continue; }
    if (c === "−") { out.push({ t: "op", op: "-" }); i++; continue; }
    if (c === "×") { out.push({ t: "op", op: "*" }); i++; continue; }
    if (c === "÷") { out.push({ t: "op", op: "/" }); i++; continue; }
    if (c === "$") { out.push({ t: "cur", code: DOLLAR[locale.region] ?? "USD" }); i++; continue; }
    if (CURRENCY_SYMBOLS[c]) { out.push({ t: "cur", code: CURRENCY_SYMBOLS[c] }); i++; continue; }
    const w = text.slice(i).match(/^°?\p{L}+\.?/u);
    if (w) {
      const word = w[0].replace(/\.$/, "");
      out.push(word === "x" ? { t: "op", op: "*" } : { t: "word", w: word });
      i += w[0].length;
      continue;
    }
    fail();
  }
  return out;
}

// A number as written: a separator is the device's decimal mark, its group
// mark before exactly three digits, or else the decimal mark when it can be
// nothing else ("2,5", "1.25").
function readNumber(raw: string, locale: NumberLocale): number {
  const parts = raw.split(/([.,])/);
  let int = parts[0];
  let frac = "";
  for (let k = 1; k < parts.length; k += 2) {
    const sep = parts[k];
    const digits = parts[k + 1];
    const last = k + 2 >= parts.length;
    if (sep === locale.group && digits.length === 3) { int += digits; continue; }
    if (!last) fail();
    frac = digits;
  }
  // A number written with a leading zero ("0412 345") is a phone number or
  // a code.
  if (int.length > 1 && int.startsWith("0")) fail();
  return Number(`${int || "0"}.${frac || "0"}`);
}

class Parser {
  private i = 0;
  constructor(private tokens: Token[], private opts: Required<Pick<CalcOptions, "rates">> & { locale: NumberLocale; names: ReadonlyMap<string, Quantity> }) {}

  private peek(k = 0) { return this.tokens[this.i + k]; }
  private isOp(op: string, k = 0) { const t = this.peek(k); return t?.t === "op" && t.op === op; }
  private isWord(k = 0) { const t = this.peek(k); return t?.t === "word" ? t.w.toLowerCase() : null; }

  operators = 0;
  named = 0;

  line(): Q {
    const q = this.expr();
    const word = this.isWord();
    if (word && CONVERT.has(word) && this.i < this.tokens.length - 1) {
      this.i++;
      this.operators++;
      const target = this.target();
      if (this.i !== this.tokens.length) fail();
      return this.convertTo(q, target);
    }
    if (this.i !== this.tokens.length) fail();
    return q;
  }

  private target(): Unit | "oz" | string {
    const t = this.peek();
    if (t?.t === "cur") { this.i++; return t.code; }
    const unit = this.unit();
    if (unit) return unit;
    const code = this.code();
    if (code) return code;
    return fail();
  }

  private expr(): Q {
    let q = this.term();
    while (this.isOp("+") || this.isOp("-")) {
      const op = this.peek() as { op: string; range?: boolean };
      this.i++;
      this.operators++;
      const b = this.term();
      // "2-3 cups", "$5-10", "20-25 min": a range of an amount, not a sum.
      // "€100-10%" is a discount.
      if (op.range && !b.pct && (measured(q) || measured(b))) fail();
      q = this.add(q, b, op.op === "+" ? 1 : -1);
    }
    return q;
  }

  private term(): Q {
    let q = this.unary();
    for (;;) {
      if (this.isOp("*") || this.isOp("/")) {
        const op = (this.peek() as { op: string }).op;
        this.i++;
        this.operators++;
        q = op === "*" ? this.mul(q, this.unary()) : this.div(q, this.unary());
      } else if (this.isWord() === "of" && q.pct) {
        this.i++;
        this.operators++;
        q = this.mul(q, this.unary());
      } else {
        return q;
      }
    }
  }

  // "-2^2" is -4, as written maths reads it.
  private unary(): Q {
    if (this.isOp("-")) { this.i++; const q = this.unary(); return { ...q, n: -q.n }; }
    if (this.isOp("+")) { this.i++; return this.unary(); }
    return this.power();
  }

  private power(): Q {
    const base = this.postfix();
    if (!this.isOp("^")) return base;
    this.i++;
    this.operators++;
    const exp = this.unary();
    if (base.unit || base.cur || exp.unit || exp.cur || base.pct || exp.pct || base.oz || exp.oz) fail();
    return { n: base.n ** exp.n, unit: null, cur: null };
  }

  private postfix(): Q {
    let cur: string | null = null;
    const first = this.peek();
    if (first?.t === "cur") { cur = first.code; this.i++; }
    let q: Q;
    const t = this.peek();
    const name = t?.t === "word" && !cur ? this.opts.names.get(t.w.toLowerCase()) : undefined;
    if (name) { this.i++; this.named++; return { ...name }; }
    if (t?.t === "num") { this.i++; q = { n: t.n, unit: null, cur: null }; }
    else if (this.isOp("(") && !cur) {
      this.i++;
      q = this.expr();
      if (!this.isOp(")")) fail();
      this.i++;
      return q;
    } else return fail();
    if (cur) return { ...q, cur };
    if (this.isOp("%")) { this.i++; return { ...q, pct: true }; }
    const after = this.peek();
    if (after?.t === "cur") { this.i++; return { ...q, cur: after.code }; }
    // "in" right after a number is inches only when nothing but an
    // operator, a conversion or the end follows: "12 in" but "5 in cm".
    if (this.isWord() === "in" && this.peek(1)?.t === "word" && !CONVERT.has(this.isWord(1)!)) return q;
    const unit = this.unit();
    if (unit === "oz") return { ...q, oz: true };
    if (unit) return { ...q, unit };
    const code = this.code();
    if (code) return { ...q, cur: code };
    return q;
  }

  // A unit word at the cursor, taken when it is one.
  private unit(): Unit | "oz" | null {
    const word = this.isWord();
    if (!word) return null;
    if (word === "fl" && this.isWord(1) === "oz") { this.i += 2; return findUnit("floz", this.opts.locale.region); }
    const unit = findUnit(word, this.opts.locale.region);
    if (unit) this.i++;
    return unit;
  }

  private code(): string | null {
    const t = this.peek();
    if (t?.t !== "word") return null;
    const upper = t.w.toUpperCase();
    if (upper.length !== 3 || !(CODES.has(upper) || upper in (this.opts.rates?.rates ?? {}))) return null;
    this.i++;
    return upper;
  }

  private rate(code: string) {
    const r = this.opts.rates?.rates[code];
    return r && r > 0 ? r : fail();
  }

  private money(n: number, from: string, to: string) {
    return from === to ? n : n / this.rate(from) * this.rate(to);
  }

  // Ounces take the kind of what they meet.
  private settle(a: Q, b: Q): [Q, Q] {
    if (a.oz && b.unit) a = { ...a, oz: false, unit: ounce(b.unit.dim) ?? fail() };
    if (b.oz && a.unit) b = { ...b, oz: false, unit: ounce(a.unit.dim) ?? fail() };
    return [a, b];
  }

  private add(a: Q, b: Q, sign: number): Q {
    if (a.pct && !b.pct) fail();
    if (b.pct) return a.pct ? { ...a, n: a.n + sign * b.n } : { ...a, n: a.n * (1 + sign * b.n / 100) };
    [a, b] = this.settle(a, b);
    if (a.cur || b.cur) {
      if (a.unit || b.unit || a.oz || b.oz) fail();
      const cur = a.cur ?? b.cur!;
      return { n: a.n + sign * (b.cur ? this.money(b.n, b.cur, cur) : b.n), unit: null, cur };
    }
    if (a.oz || b.oz) return { n: a.n + sign * b.n, unit: null, cur: null, oz: true };
    if (a.unit && b.unit) {
      // 20 °C + 5 °F is neither 25 °C nor 5 °C: one scale's zero is not another's.
      if (a.unit.dim === "temperature" && a.unit.label !== b.unit.label) fail();
      return { n: a.n + sign * (convert(b.n, b.unit, a.unit) ?? fail()), unit: a.unit, cur: null };
    }
    return { n: a.n + sign * b.n, unit: a.unit ?? b.unit, cur: null };
  }

  private mul(a: Q, b: Q): Q {
    if (a.pct) a = { n: a.n / 100, unit: null, cur: null };
    if (b.pct) b = { n: b.n / 100, unit: null, cur: null };
    if (measured(a) && measured(b)) fail();
    const m = measured(a) ? a : b;
    return { n: a.n * b.n, unit: m.unit, cur: m.cur, ...(m.oz ? { oz: true } : {}) };
  }

  private div(a: Q, b: Q): Q {
    if (b.n === 0) fail();
    if (a.pct || b.pct) fail();
    [a, b] = this.settle(a, b);
    if (!measured(b)) return { ...a, n: a.n / b.n };
    if (!measured(a)) fail();
    if (a.cur && b.cur) return { n: a.n / this.money(b.n, b.cur, a.cur), unit: null, cur: null };
    if (a.unit && b.unit) return { n: a.n / (convert(b.n, b.unit, a.unit) ?? fail()), unit: null, cur: null };
    if (a.oz && b.oz) return { n: a.n / b.n, unit: null, cur: null };
    return fail();
  }

  private convertTo(q: Q, target: Unit | "oz" | string): Q {
    if (typeof target === "string" && target !== "oz") {
      if (!q.cur) fail();
      return { n: this.money(q.n, q.cur!, target), unit: null, cur: target };
    }
    if (q.cur || q.pct) fail();
    const dim: Dimension | null = q.unit?.dim ?? null;
    const to = target === "oz" ? ounce(dim) ?? fail() : target;
    const from = q.oz ? ounce(to.dim) ?? fail() : q.unit ?? fail();
    return { n: convert(q.n, from, to) ?? fail(), unit: to, cur: null };
  }
}

const tidy = (n: number) => Number(n.toPrecision(12));

export function formatNumber(n: number, locale: NumberLocale, fraction = 6) {
  n = tidy(n);
  if (Math.abs(n) >= 1e15) return n.toExponential(6).replace(/\.?0+e/, "e");
  const small = n !== 0 && Math.abs(n) < 10 ** -fraction * 10;
  try {
    return new Intl.NumberFormat(locale.tag, small ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: fraction }).format(n);
  } catch {
    return String(n);
  }
}

// A number for a box the person edits: without group separators, which
// some locales write as spaces or apostrophes ("1 250", "1’250", "1,25,000")
// that `typedValue` can't read back.
export function editableNumber(n: number, locale: NumberLocale) {
  n = tidy(n);
  try {
    // Latin digits, a "." or "," decimal mark and no direction marks, which
    // the tokenizer reads ("١٢٥٠٫٥" and "‎-450" it can't).
    const parts = new Intl.NumberFormat(locale.tag, { useGrouping: false, maximumFractionDigits: 6, numberingSystem: "latn" }).formatToParts(n);
    return parts.map((p) => (p.type === "decimal" ? (p.value === "," ? "," : ".") : p.type === "minusSign" ? "-" : p.type === "integer" || p.type === "fraction" ? p.value : "")).join("");
  } catch {
    return String(n);
  }
}

// What was typed in a value's box: a number or a sum ("2*150"), with or
// without a unit. Null when it is neither.
export function typedValue(text: string, locale: NumberLocale): { number: number; unit: string | null; currency: boolean } | null {
  // A number alone is no calculation, so it goes in as one.
  const calc = calculate(`(${text}) * 1`, { today: "2000-01-01", rates: null, locale });
  if (!calc || calc.value.kind === "date") return null;
  return { number: calc.value.number, unit: calc.value.unit, currency: calc.value.kind === "currency" };
}

export function formatMoney(n: number, code: string, locale: NumberLocale) {
  n = tidy(n);
  if (Math.abs(n) >= 1e15) return `${n.toExponential(6).replace(/\.?0+e/, "e")} ${code}`;
  try {
    return new Intl.NumberFormat(locale.tag, { style: "currency", currency: code }).format(n);
  } catch {
    return `${formatNumber(n, locale, 2)} ${code}`;
  }
}

function valueOf(q: Q, shown: boolean, locale: NumberLocale): LineValue | null {
  if (!Number.isFinite(q.n)) return null;
  // An ounce nothing says is weight or fluid shows nothing.
  if (q.pct || q.oz) return null;
  if (q.cur) return { number: q.n, unit: q.cur, text: formatMoney(q.n, q.cur, locale), kind: "currency", shown };
  if (q.unit) return { number: q.n, unit: q.unit.label, text: `${formatNumber(q.n, locale, 2)} ${q.unit.label}`, kind: "quantity", shown };
  return shown ? { number: q.n, unit: null, text: formatNumber(q.n, locale), kind: "number", shown } : null;
}

const STEP_UNIT: Record<string, CycleUnit> = {
  d: "day", day: "day", days: "day",
  w: "week", wk: "week", wks: "week", week: "week", weeks: "week",
  mo: "month", mos: "month", month: "month", months: "month",
  y: "year", yr: "year", yrs: "year", year: "year", years: "year"
};

// The day a whole phrase names, or null when it is not one day phrase.
function wholeDay(text: string, opts: CalcOptions) {
  const phrases = datePhrases(text, opts.today, opts.order ?? null);
  const p = phrases.length === 1 ? phrases[0] : null;
  return p && p.from === 0 && p.to === text.length && p.date && !p.time ? p.date : null;
}

function dayText(ymd: string, today: string) {
  const [y, m, d] = ymd.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  const weekday = date.toLocaleDateString(undefined, { weekday: "short" });
  const year = ymd.slice(0, 4) !== today.slice(0, 4) ? ` ${y}` : "";
  return `${weekday} ${fmtDayMonth(date)}${year}`;
}

const WEEKDAY = /^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?$/i;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// "days until dec 25", "until fri", "weeks until 1 march", "days since
// jan 1": undefined when the line is not one, null when it counts to a
// day on the wrong side of today.
function countdown(expr: string, opts: CalcOptions): LineValue | null | undefined {
  const m = expr.match(/^(?:(days|weeks)\s+)?(until|till|since)\s+(\S.*)$/i);
  if (!m) return undefined;
  const at = expr.length - m[3].length;
  const phrase = datePhrases(expr, opts.today, opts.order ?? null).find((p) => p.from <= at && p.to === expr.length && p.date && !p.time);
  if (!phrase?.date) return undefined;
  const since = m[2].toLowerCase() === "since";
  let day = phrase.date;
  // The day phrase reads as the next such day; counted since, a date
  // without its year is last year's and a weekday last week's. Other words
  // for a day still to come ("tomorrow", "next week") show nothing.
  if (since && day > opts.today) {
    const words = m[3].trim();
    if (/\d/.test(words) && !/\b\d{4}\b/.test(words)) day = addCycle(day, { every: -1, unit: "year" });
    else if (WEEKDAY.test(words)) day = addCycle(day, { every: -7, unit: "day" });
    else return null;
  }
  const days = (since ? -1 : 1) * Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${opts.today}T00:00:00Z`)) / 86400000);
  if (days < 0) return null;
  const weeks = m[1]?.toLowerCase() === "weeks" ? Math.floor(days / 7) : 0;
  const text = weeks ? [plural(weeks, "week"), ...(days % 7 ? [plural(days % 7, "day")] : [])].join(" ") : plural(days, "day");
  return { number: days, unit: "days", text, kind: "date", shown: true };
}

// "today + 10 days", "fri + 3 weeks", "jan 31 + 1 month", "dec 25 - today".
// A month or year without the day ends on its last day, as repeats do.
function dateMath(expr: string, opts: CalcOptions): LineValue | null {
  const count = countdown(expr, opts);
  if (count !== undefined) return count;
  const step = expr.match(/^(.+?)\s*([+-])\s*(\d{1,4})\s*(d|days?|w|wks?|weeks?|mos?|months?|y|yrs?|years?)$/i);
  if (step) {
    const day = wholeDay(step[1].trim(), opts);
    if (!day) return null;
    const ymd = addCycle(day, { every: (step[2] === "+" ? 1 : -1) * Number(step[3]), unit: STEP_UNIT[step[4].toLowerCase()] });
    // Past year 9999 or before 1000 the date no longer has four digits.
    if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(ymd)) return null;
    return { number: 0, unit: null, text: dayText(ymd, opts.today), kind: "date", shown: true };
  }
  const between = expr.match(/^(.+?)\s+-\s+(.+)$/);
  if (between) {
    const [a, b] = [wholeDay(between[1].trim(), opts), wholeDay(between[2].trim(), opts)];
    if (!a || !b) return null;
    const days = Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);
    return { number: days, unit: "days", text: `${days} ${Math.abs(days) === 1 ? "day" : "days"}`, kind: "quantity", shown: true };
  }
  return null;
}

// Two numbers joined by "-" with no spaces, each of three digits or more,
// read as a phone number, a range of years or a code ("555-1234",
// "1990-2000"), not a subtraction.
const JOINED = /\d{3,}-\d{3,}/;

// The answer of a line of note text, or null when the line is not one
// calculation. `text` is the line as written, with any list marker.
export function calculate(text: string, opts: CalcOptions): Calculation | null {
  const locale = opts.locale ?? EN;
  if (text.includes(MASK) || /[`|\n]|\]\(|\[\[|^\s*#/.test(text)) return null;
  const body = text.replace(LINE_MARKER, "").trim();
  const ghost = /=\s*$/.test(body);
  const expr = body.replace(/=\s*$/, "").trim();
  const definition = expr.match(DEFINITION);
  if (definition && nameable(definition[1], opts)) return define(definition[1].toLowerCase(), definition[2], ghost, definition[3] != null, opts, locale);
  // Answered ("25*18+120 = 570", as Tab writes it): shows nothing, but its
  // sum still counts in totals.
  const answered = expr.match(/^([^=]+)=[^=]+$/);
  if (answered) {
    const sum = calculate(answered[1], opts);
    return sum?.value.shown ? { ...sum, value: { ...sum.value, shown: false }, ghost: false } : null;
  }
  if (!expr || expr.includes("=") || expr.length > 200 || JOINED.test(expr)) return null;
  const found = evaluate(expr, ghost, opts, locale);
  if (found || !ghost) return found;
  // Asked for with "=", the sum after a label: "Total: 4 + 6 =", "Total 4 + 6 =".
  const labelled = expr.match(LABELLED);
  return labelled ? evaluate(labelled[1], ghost, opts, locale) : null;
}

// Words, then a colon or not, before a line's first number or amount.
const LABELLED = /^\p{L}[\p{L}' ]*?:?\s+([\d$€£¥(.].*)$/u;

// "rent = $1,200", "trip = villa + flights": one word of two letters or
// more, then "=" and what it stands for, and the answer when Tab wrote it
// in ("trip = villa + flights = $3,250.00").
const DEFINITION = /^(\p{L}{2,})\s*=\s*([^=]+?)(\s*=\s*[^=]+)?$/u;

// A name may not be a word the calculator already reads, or a day.
function nameable(word: string, opts: CalcOptions) {
  const w = word.toLowerCase();
  if (CONVERT.has(w) || w === "of" || w === "that" || CODES.has(w.toUpperCase())) return false;
  if (findUnit(w, (opts.locale ?? EN).region)) return false;
  return datePhrases(word, opts.today, opts.order ?? null).length === 0;
}

function parse(expr: string, opts: CalcOptions, locale: NumberLocale) {
  const parser = new Parser(tokenize(expr, locale), { rates: opts.rates ?? null, locale, names: opts.names ?? new Map() });
  return { q: parser.line(), parser };
}

// The answer shows when there is something to work out; a plain amount
// ("rent = $1,200") is only named.
function define(name: string, expr: string, ghost: boolean, answered: boolean, opts: CalcOptions, locale: NumberLocale): Calculation | null {
  try {
    const { q, parser } = parse(expr.trim(), opts, locale);
    const worked = !answered && (parser.operators > 0 || parser.named > 0);
    const value = valueOf(q, true, locale);
    if (!value) return null;
    const plain = value.kind === "number" && parser.operators === 0 && parser.named === 0;
    return { value: { ...value, shown: worked }, ghost: ghost && worked, defines: { name, quantity: q }, ...(parser.named || plain ? { uncounted: true } : {}) };
  } catch (e) {
    if (e instanceof Fail) return null;
    throw e;
  }
}

function evaluate(expr: string, ghost: boolean, opts: CalcOptions, locale: NumberLocale): Calculation | null {
  const time = convertTime(expr, opts.today, locale.tag);
  if (time) return { value: { number: 0, unit: null, text: time, kind: "date", shown: true }, ghost };
  const phrases = datePhrases(expr, opts.today, opts.order ?? null);
  if (phrases.length) {
    const value = dateMath(expr, opts);
    return value ? { value, ghost } : null;
  }
  try {
    const { q, parser } = parse(expr, opts, locale);
    // A name on its own line repeats a value without working anything out.
    if (parser.operators === 0 && parser.named > 0) return null;
    const value = valueOf(q, parser.operators > 0, locale);
    if (!value || (ghost && !value.shown)) return null;
    return { value, ghost, quantity: q, ...(parser.named ? { uncounted: true } : {}) };
  } catch (e) {
    if (e instanceof Fail) return null;
    throw e;
  }
}

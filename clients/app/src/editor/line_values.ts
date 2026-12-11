import type { Block } from "../suggestions";
import { calculate, mentionsCurrency, type CalcOptions, type Calculation, type LineValue } from "../line_values/calc";

// Answers at the end of calculation lines, and the answer offered after a
// trailing "=", for both editors (see suggest.ts, which draws them). They
// only add decorations: the text changes only when Tab writes an answer in.

export interface ValueHooks {
  // "Work out sums".
  on: () => boolean;
  options: () => CalcOptions;
  // A line names a currency and no rates are kept yet.
  wantRates: () => void;
}

// A line's value: `label` is what shows at the line's end, null for an
// amount that only counts in totals.
export interface PlacedValue { at: number; block: number; value: LineValue; label: string | null; title?: string }

// The answer offered at the caret; Tab writes `insert` there.
export interface Ghost { at: number; text: string; insert: string; key: string }

export interface ValueFrame { values: PlacedValue[]; ghost: Ghost | null; ghostLine: string | null }

export const NO_VALUES: ValueFrame = { values: [], ghost: null, ghostLine: null };

// Lines worked out before, by their text and what reading them depends
// on, so a long note works out only the lines that changed.
const LIMIT = 4000;
const worked = new Map<string, Calculation | null>();

function cached(text: string, opts: CalcOptions) {
  const key = `${opts.today}|${opts.rates?.date ?? ""}|${opts.locale?.tag ?? ""}|${opts.order ?? ""}|${text}`;
  if (worked.has(key)) return worked.get(key)!;
  const calc = calculate(text, opts);
  if (worked.size >= LIMIT) worked.delete(worked.keys().next().value!);
  worked.set(key, calc);
  return calc;
}

// `dismissed` is the line whose offered answer a key other than Tab
// turned down; it is offered again once the line is no longer a sum
// ending in "=".
export function placeValues(blocks: Block[], caret: number | null, hooks: ValueHooks, dismissed: string | null): ValueFrame {
  if (!hooks.on()) return NO_VALUES;
  const opts = hooks.options();
  const values: PlacedValue[] = [];
  let ghost: Ghost | null = null;
  let ghostLine: string | null = null;
  blocks.forEach((block, i) => {
    if (block.heading != null) return;
    const text = block.text;
    const calc = cached(text, opts);
    if (!calc) {
      if (!opts.rates && mentionsCurrency(text)) hooks.wantRates();
      return;
    }
    const end = block.from + text.length;
    const title = calc.value.kind === "currency" && opts.rates?.date ? `Rates from ${opts.rates.date}` : undefined;
    const typedTo = block.from + text.trimEnd().length;
    if (calc.ghost && caret != null && caret >= typedTo && caret <= end) {
      const key = `${block.from}|${text.trimEnd()}`;
      ghostLine = key;
      if (key !== dismissed) {
        ghost = { at: caret, text: calc.value.text, insert: `${/=$/.test(text.slice(0, caret - block.from)) ? " " : ""}${calc.value.text}`, key };
        values.push({ at: end, block: i, value: calc.value, label: null, title });
        return;
      }
    }
    // A line already ending in "=" shows the answer without another "=".
    const label = calc.value.shown ? (calc.ghost ? calc.value.text : `= ${calc.value.text}`) : null;
    values.push({ at: end, block: i, value: calc.value, label, title });
  });
  return { values, ghost, ghostLine };
}

export function valueElement(v: PlacedValue) {
  const el = document.createElement("span");
  el.className = "line-value";
  el.contentEditable = "false";
  el.textContent = v.label ?? "";
  if (v.title) el.title = v.title;
  return el;
}

export function ghostElement(g: Ghost) {
  const el = document.createElement("span");
  el.className = "line-value-ghost";
  el.contentEditable = "false";
  el.setAttribute("aria-hidden", "true");
  el.textContent = g.insert;
  el.title = "Tab writes it in";
  return el;
}

export const valueId = (v: PlacedValue) => `${v.label}|${v.title ?? ""}`;

// What a key does while an answer is offered: Tab writes it in, a key
// that types or moves turns it down. Modifier keys alone change nothing.
export function ghostKey(event: KeyboardEvent): "insert" | "dismiss" | null {
  if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) return "insert";
  if (["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(event.key)) return null;
  return "dismiss";
}

import { plainLine, type Block } from "../suggestions";
import { calculate, deviceLocale, mentionsCurrency, type CalcOptions, type Calculation, type LineValue, type Quantity } from "../line_values/calc";
import { checklistCounts, noteTotals } from "../line_values/totals";
import { isCurrency, valueText } from "../line_values/ai_values";
import { anchor } from "../ui/anchored";

// Answers at the end of calculation lines, and the answer offered after a
// trailing "=", for both editors (see suggest.ts, which draws them). They
// only add decorations: the text changes only when Tab writes an answer in.

export interface ValueHooks {
  // "Work out sums".
  on: () => boolean;
  options: () => CalcOptions;
  // A line names a currency: rates are fetched when none are kept or the
  // kept ones are old.
  wantRates: () => void;
  // The AI values of a note that asks for them, null otherwise.
  ai?: () => AiLines | null;
}

// A line's value from the model or the person, for a line with no sum.
// `written`: the line already says it, so it only counts in totals.
export interface AiLineValue { key: string; number: number; unit: string; confirmed: boolean; written?: boolean | undefined }

export interface AiLines {
  // The values of the lines not in `skip`, by block; asks the model about
  // lines it has not answered yet. `caret` is the line being typed.
  values: (blocks: Block[], skip: Set<number>, caret: number | null) => Map<number, AiLineValue>;
  // Opens the value's card; called from its label.
  open: (key: string) => void;
}

// A line's value: `label` is what shows at the line's end, null for an
// amount that only counts in totals. `ai` marks a value from the model,
// which counts in totals only once confirmed.
export interface PlacedValue { at: number; block: number; value: LineValue; label: string | null; title?: string | undefined; ai?: { key: string; confirmed: boolean; open: () => void } }

// The answer offered at the caret; Tab writes `insert` there.
export interface Ghost { at: number; text: string; insert: string; key: string }

// A section's total at the end of its heading or ":" line, and the lines
// it adds up, listed when it is clicked.
export interface PlacedTotal { at: number; text: string; lines: { text: string; value: string }[] }

export interface ValueFrame {
  values: PlacedValue[];
  ghost: Ghost | null;
  ghostLine: string | null;
  totals: PlacedTotal[];
  // The note's totals, in a row before its first line.
  note: { at: number; text: string } | null;
  // How many items of a checklist are ticked ("3/7"), at the end of its
  // heading or ":" line.
  counts: PlacedCount[];
}

export interface PlacedCount { at: number; text: string; label: string }

export const NO_VALUES: ValueFrame = { values: [], ghost: null, ghostLine: null, totals: [], note: null, counts: [] };

function placeCounts(blocks: Block[]): PlacedCount[] {
  return checklistCounts(blocks).map((c) => {
    const header = blocks[c.header];
    return { at: header.from + header.text.length, text: `${c.ticked}/${c.items}`, label: `${c.ticked} of ${c.items} ticked` };
  });
}

// Lines worked out before, by their text and what reading them depends
// on, so a long note works out only the lines that changed.
const LIMIT = 4000;
const worked = new Map<string, Calculation | null>();

// The named values a line may use, as part of its cache key.
function namesIn(text: string, names: ReadonlyMap<string, Quantity>) {
  if (!names.size) return "";
  const used = new Set((text.toLowerCase().match(/\p{L}+/gu) ?? []).filter((w) => names.has(w)));
  return [...used].sort().map((w) => { const q = names.get(w)!; return `${w}:${q.n}:${q.unit?.label ?? ""}:${q.cur ?? ""}`; }).join(",");
}

function cached(text: string, opts: CalcOptions) {
  const key = `${opts.today}|${opts.rates?.date ?? ""}|${opts.locale?.tag ?? ""}|${opts.order ?? ""}|${namesIn(text, opts.names ?? new Map())}|${text}`;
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
  const sums = hooks.on();
  const ai = hooks.ai?.() ?? null;
  const counts = placeCounts(blocks);
  if (!sums && !ai) return { ...NO_VALUES, counts };
  const opts = hooks.options();
  const values: PlacedValue[] = [];
  let ghost: Ghost | null = null;
  let ghostLine: string | null = null;
  let currency = false;
  const names = new Map<string, Quantity>();
  const uncounted = new Set<number>();
  // "that" stands for the answer or amount of the line with text above.
  let that: Quantity | null = null;
  blocks.forEach((block, i) => {
    if (!sums) return;
    if (block.heading != null) { that = null; return; }
    const text = block.text;
    if (!plainLine(text)) return;
    currency ||= mentionsCurrency(text);
    if (that) names.set("that", that);
    else names.delete("that");
    const calc = cached(text, { ...opts, names });
    that = calc?.quantity ?? calc?.defines?.quantity ?? null;
    if (!calc) return;
    if (calc.defines) names.set(calc.defines.name, calc.defines.quantity);
    if (calc.uncounted) uncounted.add(i);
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
  // Kept rates are fetched again once old; wantRates asks at most so often.
  if (currency) hooks.wantRates();
  const locale = opts.locale ?? deviceLocale();
  if (ai) {
    const typing = caret == null ? null : blocks.findIndex((b) => caret >= b.from && caret <= b.from + b.text.length);
    for (const [i, v] of ai.values(blocks, new Set(values.map((p) => p.block)), typing != null && typing >= 0 ? typing : null)) {
      const text = valueText(v, locale);
      const value: LineValue = { number: v.number, unit: v.unit, text, kind: isCurrency(v.unit) ? "currency" : "quantity", shown: true };
      values.push({
        at: blocks[i].from + blocks[i].text.length, block: i, value,
        label: v.written ? null : v.confirmed ? text : `~${text}`,
        title: v.confirmed ? "Your value. Click to change it" : "Estimated by AI. Click to confirm or change it",
        ai: { key: v.key, confirmed: v.confirmed, open: () => ai.open(v.key) }
      });
    }
    values.sort((a, b) => a.at - b.at);
  }
  const counted = values.filter((v) => (!v.ai || v.ai.confirmed) && !uncounted.has(v.block));
  const found = noteTotals(blocks, counted.map((v) => ({ block: v.block, value: v.value })), locale);
  const totals = found.sections.map((s) => {
    const header = blocks[s.header];
    return {
      at: header.from + header.text.length,
      text: s.totals.map((t) => t.text).join("\u2003"),
      lines: s.lines.map((c) => ({ text: plainLine(blocks[c.block].text), value: c.value.text }))
    };
  });
  const note = found.note && blocks.length ? { at: blocks[0].from, text: found.note.map((t) => t.text).join("\u2003") } : null;
  return { values, ghost, ghostLine, totals, note, counts };
}

// A button with the total, listing the lines it adds up when clicked.
export function totalElement(t: PlacedTotal) {
  const el = document.createElement("span");
  el.className = "line-value line-total";
  el.contentEditable = "false";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "line-total-button";
  button.textContent = t.text;
  button.setAttribute("aria-expanded", "false");
  const list = document.createElement("ul");
  list.className = "line-total-lines";
  for (const line of t.lines) {
    const item = document.createElement("li");
    const text = document.createElement("span");
    text.textContent = line.text;
    const value = document.createElement("span");
    value.textContent = line.value;
    item.append(text, value);
    list.append(item);
  }
  button.addEventListener("mousedown", (e) => e.preventDefault());
  let shut: (() => void) | undefined;
  // On the body while it shows, over the AI cards that lie over a full screen
  // pane. It goes when its total leaves the screen.
  const show = () => {
    document.body.append(list);
    const release = anchor(button, list, "bottom-end");
    const seen = typeof IntersectionObserver === "function" ? new IntersectionObserver((all) => { if (!all.at(-1)!.isIntersecting) shut?.(); }) : undefined;
    seen?.observe(button);
    button.setAttribute("aria-expanded", "true");
    shut = () => {
      shut = undefined;
      seen?.disconnect();
      release();
      list.remove();
      button.setAttribute("aria-expanded", "false");
    };
  };
  button.addEventListener("click", (e) => {
    e.preventDefault();
    if (shut) shut();
    else show();
  });
  el.append(button);
  return el;
}

export const totalId = (t: PlacedTotal) => `${t.text}|${t.lines.map((l) => `${l.text}=${l.value}`).join("\n")}`;

export function countElement(c: PlacedCount) {
  const el = document.createElement("span");
  el.className = "line-value line-count";
  el.contentEditable = "false";
  el.textContent = c.text;
  el.title = c.label;
  return el;
}

export function noteTotalsElement(text: string) {
  const el = document.createElement("span");
  el.className = "line-totals-note";
  el.contentEditable = "false";
  el.textContent = text;
  return el;
}

export function valueElement(v: PlacedValue) {
  const el = document.createElement("span");
  el.className = "line-value";
  el.contentEditable = "false";
  el.textContent = v.label ?? "";
  if (v.title) el.title = v.title;
  const ai = v.ai;
  if (ai) {
    el.classList.add("line-value-ai");
    if (!ai.confirmed) el.dataset.estimate = "";
    el.setAttribute("role", "button");
    el.addEventListener("mousedown", (e) => e.preventDefault());
    el.addEventListener("click", (e) => { e.preventDefault(); ai.open(); });
  }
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

export const valueId = (v: PlacedValue) => `${v.label}|${v.title ?? ""}|${v.ai?.key ?? ""}`;

// What a key does while an answer is offered: Tab writes it in, a key
// that types or moves turns it down. Modifier keys alone change nothing.
export function ghostKey(event: KeyboardEvent): "insert" | "dismiss" | null {
  if (event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) return "insert";
  if (["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(event.key)) return null;
  return "dismiss";
}

import { createSignal } from "solid-js";
import { ApiError } from "../api";
import { MAX_CHARS, MAX_PARAGRAPHS, paragraphHash } from "../ai_suggest";
import { contextText, noteStructure, plainLine, type Block } from "../suggestions";
import type { AiSuggestionAnswer, AiSuggestionRequest } from "../types";
import { formatMoney, formatNumber, type NumberLocale } from "./calc";

// Values per line from the model, for a note that asks for them in its
// frontmatter (`values: calories`). The model only estimates; the person
// confirms a value, and only confirmed ones count in totals.

export const PRESETS = [
  { id: "budget", label: "Budget" },
  { id: "calories", label: "Calories" },
  { id: "protein", label: "Protein" },
  { id: "time_log", label: "Time log" },
  { id: "estimates", label: "Estimates" },
  { id: "prices", label: "Prices" }
] as const;

export interface ValuesSpec { preset: string; prompt: string | null; goal: string | null }

// A YAML double-quoted value has JSON's escapes; a single-quoted one doubles
// its quotes.
function unquote(s: string) {
  s = s.trim();
  if (/^".*"$/s.test(s)) {
    try { return String(JSON.parse(s)).trim(); } catch { return s.slice(1, -1).trim(); }
  }
  return /^'.*'$/s.test(s) ? s.slice(1, -1).replaceAll("''", "'").trim() : s;
}

// `values: calories`, `values: "calories; goal: 2000 kcal"` or
// `values: "custom: caffeine in mg"`; null for anything else.
export function readValuesSpec(raw: string | null | undefined): ValuesSpec | null {
  const text = unquote(raw ?? "");
  if (!text) return null;
  const [head, ...rest] = text.split(/;\s*goal:\s*/i);
  const goal = rest.join("; ").trim() || null;
  const custom = head.match(/^custom:\s*(.*)$/is);
  if (custom) return custom[1].trim() ? { preset: "custom", prompt: custom[1].trim(), goal } : null;
  const id = head.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return PRESETS.some((p) => p.id === id) ? { preset: id, prompt: null, goal } : null;
}

// The frontmatter value for a spec, quoted when YAML needs it.
export function writeValuesSpec(spec: ValuesSpec | null): string | null {
  if (!spec) return null;
  const head = spec.preset === "custom" ? `custom: ${spec.prompt ?? ""}` : spec.preset;
  const text = spec.goal ? `${head}; goal: ${spec.goal}` : head;
  return /[:#"'\\]/.test(text) ? JSON.stringify(text) : text;
}

export const specLabel = (spec: ValuesSpec) => (spec.preset === "custom" ? spec.prompt ?? "Custom" : PRESETS.find((p) => p.id === spec.preset)?.label ?? spec.preset);

// "eggs" is a calorie line, so a line needs only this many characters.
const MIN_TEXT = 2;

// A line a value is kept for. `key` files its decisions; it changes with
// the line's words and the lines it sits under, and is the same in both
// editors, which write list markers differently.
export interface ValueLine { block: number; key: string; text: string; context: string }

export const lineKey = (context: string, text: string) => `value:${paragraphHash(`${context}\n${plainLine(text)}`)}`;

export function valueLines(blocks: Block[]): (ValueLine | null)[] {
  const places = noteStructure(blocks);
  return blocks.map((block, i) => {
    const text = block.text.trimEnd();
    if (block.heading != null || places[i].leadIn || text.length > MAX_CHARS || plainLine(text).length < MIN_TEXT) return null;
    const context = places[i].chain.length ? contextText(blocks, places[i]) : "";
    return { block: i, key: lineKey(context, text), text, context };
  });
}

export interface Estimate { number: number; unit: string }

// A unit of three capitals is a currency code.
export const isCurrency = (unit: string) => /^[A-Z]{3}$/.test(unit);

export function valueText(v: Estimate, locale: NumberLocale) {
  return isCurrency(v.unit) ? formatMoney(v.number, v.unit, locale) : `${formatNumber(v.number, locale, 1)} ${v.unit}`;
}

// "Remember this value": the same line in any note of the workspace that
// tracks the same thing gets the value without asking the model, on this
// device only. The key holds the line's words, so nothing is kept in a
// workspace whose notes are end-to-end encrypted.
const REMEMBERED = "aquamarine.remembered-line-values";
// The earlier store, kept for every workspace and spec alike.
const OLD_REMEMBERED = "aquamarine.remembered-values";
const REMEMBER_LIMIT = 500;
const [remembered, setRemembered] = createSignal(loadRemembered());

function loadRemembered(): Record<string, Estimate> {
  try {
    localStorage.removeItem(OLD_REMEMBERED);
    const raw = JSON.parse(localStorage.getItem(REMEMBERED) ?? "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

// Where a remembered value applies. `sealed`: the workspace's notes are
// encrypted, or that is not known yet.
export interface RememberScope { account: string; spec: ValuesSpec; sealed: boolean }

const rememberKey = (scope: RememberScope, text: string) =>
  JSON.stringify([scope.account, scope.spec.preset, scope.spec.prompt ?? "", plainLine(text).toLowerCase().replace(/\s+/g, " ")]);

export function rememberedValue(scope: RememberScope, text: string): Estimate | null {
  if (scope.sealed) return null;
  const v = remembered()[rememberKey(scope, text)];
  return v && Number.isFinite(v.number) && typeof v.unit === "string" && v.unit ? v : null;
}

// Drops a workspace's values once its notes are found to be encrypted:
// they were kept while it was not.
export function forgetRemembered(account: string) {
  const next = Object.fromEntries(Object.entries(remembered()).filter(([key]) => {
    try { return JSON.parse(key)[0] !== account; } catch { return false; }
  }));
  if (Object.keys(next).length === Object.keys(remembered()).length) return;
  setRemembered(next);
  try { localStorage.setItem(REMEMBERED, JSON.stringify(next)); } catch { /* kept for this session */ }
}

// False where nothing may be kept.
export function rememberValue(scope: RememberScope, text: string, value: Estimate) {
  if (scope.sealed) return false;
  const key = rememberKey(scope, text);
  // Moved to the end, so the oldest are dropped first.
  const rest = { ...remembered() };
  delete rest[key];
  const next = Object.fromEntries(Object.entries({ ...rest, [key]: value }).slice(-REMEMBER_LIMIT));
  setRemembered(next);
  try { localStorage.setItem(REMEMBERED, JSON.stringify(next)); } catch { /* kept for this session */ }
  return true;
}

const PAUSE_MS = 2000;
const RATE_PAUSE = 60_000;
const ERROR_PAUSE = 30_000;
const CACHE_LIMIT = 1000;

export interface ValueDeps {
  request: (body: AiSuggestionRequest) => Promise<AiSuggestionAnswer>;
  // Null when nothing may be sent; otherwise whether the opt-in for
  // encrypted notes goes along.
  allowed: () => { allowSealed: boolean } | null;
  pageId: () => string | null;
  // An answer came; the editor draws again.
  changed: () => void;
  now?: () => number;
}

// Asks the model for the values of lines it has not answered yet, a pause
// after typing stops and never for the line being typed. Answers are kept
// for the session by spec and line, so a line is asked about once.
export class ValueSuggester {
  private answers = new Map<string, Estimate | null>();
  private asking = new Set<string>();
  private pending: { spec: ValuesSpec; lines: ValueLine[] } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pausedUntil = 0;
  private busy = false;

  constructor(private deps: ValueDeps) {}

  private id(spec: ValuesSpec, line: ValueLine) {
    return `${spec.preset}|${spec.prompt ?? ""}|${spec.goal ?? ""}|${line.key}`;
  }

  // The model's value for a line: null when it gave none, undefined while
  // it has not been asked.
  value(spec: ValuesSpec, line: ValueLine): Estimate | null | undefined {
    return this.answers.get(this.id(spec, line));
  }

  want(spec: ValuesSpec, lines: ValueLine[], typing: number | null) {
    const todo = lines.filter((l) => l.block !== typing && !this.answers.has(this.id(spec, l)) && !this.asking.has(this.id(spec, l)));
    clearTimeout(this.timer);
    this.pending = todo.length ? { spec, lines: todo } : null;
    if (this.pending) this.timer = setTimeout(() => void this.send(), Math.max(PAUSE_MS, this.pausedUntil - this.now()));
  }

  stop() {
    clearTimeout(this.timer);
    this.pending = null;
  }

  private now() { return this.deps.now?.() ?? Date.now(); }

  private async send() {
    const allowed = this.deps.allowed();
    if (!this.pending || this.busy || !allowed || this.now() < this.pausedUntil) return;
    const { spec, lines } = this.pending;
    this.pending = null;
    const batch = lines.slice(0, MAX_PARAGRAPHS);
    const ids = batch.map((l) => this.id(spec, l));
    for (const id of ids) this.asking.add(id);
    this.busy = true;
    try {
      const answer = await this.deps.request({
        page_id: this.deps.pageId(),
        paragraphs: batch.map((l, i) => ({ id: String(i), text: l.text, hash: l.key, ...(l.context ? { context: l.context } : {}) })),
        values: { preset: spec.preset, prompt: spec.prompt, goal: spec.goal },
        ...(allowed.allowSealed ? { allow_sealed: true } : {})
      });
      const got = new Map((answer.values ?? []).map((v) => [v.paragraph_id, v]));
      batch.forEach((_, i) => {
        const v = got.get(String(i));
        if (this.answers.size >= CACHE_LIMIT) this.answers.delete(this.answers.keys().next().value!);
        this.answers.set(ids[i], v && Number.isFinite(v.number) && v.unit ? { number: v.number, unit: v.unit } : null);
      });
    } catch (e) {
      this.pausedUntil = this.now() + (e instanceof ApiError && e.status === 429 ? RATE_PAUSE : ERROR_PAUSE);
    } finally {
      for (const id of ids) this.asking.delete(id);
      this.busy = false;
    }
    // Draws again, which asks for the lines still waiting.
    this.deps.changed();
  }
}

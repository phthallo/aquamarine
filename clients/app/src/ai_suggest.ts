import { ApiError } from "./api";
import type { AnswerStore, Kept } from "./ai_answers";
import { contextText, MASK, maskText, noteStructure, typedText, type Block } from "./suggestions";
import { datePhrases } from "./date_phrases";
import { wasmLoaded } from "./wasm";
import { withoutBox } from "./suggest_card";
import type { AiCandidate, AiCheck, AiEntryCandidate, AiSuggestion, AiSuggestionAnswer, AiSuggestionRequest, AiSuggestionTrace } from "./types";
import { workspaceZone } from "./format";
import { dayOf, instant } from "./zone";

// The AI layer of suggestions while writing: at settle points the
// paragraphs that changed since the note was opened go to
// POST /ai/suggestions. The answers are kept on this device by the
// paragraph's text. A paragraph typed again uses its kept answer, except one
// that names a day or a time in a note without a date, where only one from
// today counts.

// The server's limits; past them it answers 422, which here means only
// that no provider is set.
export const MAX_PARAGRAPHS = 8;
export const MAX_CHARS = 2000;
// A pause this long is a settle point when no match is still being typed.
export const PAUSE_MS = 4000;
// After a finished sentence a shorter pause will do, but typing on into the
// next sentence still waits.
export const SENTENCE_PAUSE_MS = 1500;
// A paragraph is checked for mistakes once the caret leaves it, or after
// this long without typing, so half-written sentences are not checked.
export const CHECK_PAUSE_MS = 10_000;
// Shorter paragraphs say too little to propose a record from, unless the
// lines they sit under say the rest ("pay rent" under "next week:").
const MIN_TEXT = 12;
const MIN_WITH_CONTEXT = 3;
const CACHE_LIMIT = 300;
const RATE_PAUSE = 60_000;
const ERROR_PAUSE = 30_000;
const SENTENCE_DONE = /[.!?]["')\]]?\s?$/;
const LINE_MARKER = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:\[[ xX]\]\s+)?/;

// "failed": an error other than a rate limit; a rate limit shows nothing,
// and either asks again after its pause.
export type AiStatus = "checking" | "nothing" | "failed";
export const AI_STATUS_TEXT: Record<AiStatus, string> = { checking: "checking…", nothing: "nothing found", failed: "AI didn't answer" };

// A task title keeps the writer's case: the model capitalises titles. Words
// it copied from the paragraph take their typed form; a reworded title only
// loses a capital its first word did not have where it was typed.
function typedTitle(title: string, text: string): string {
  const at = text.toLowerCase().indexOf(title.toLowerCase());
  const copied = at < 0 ? "" : text.slice(at, at + title.length);
  if (copied && copied.toLowerCase() === title.toLowerCase()) return copied;
  const first = /^\p{L}+/u.exec(title)?.[0];
  if (!first) return title;
  const typed = new RegExp(`(?:^|[^\\p{L}])(${first})(?!\\p{L})`, "iu").exec(text)?.[1];
  return typed && typed !== first && typed.toLowerCase() === first.toLowerCase() ? typed + title.slice(first.length) : title;
}

// An earlier answer's suggestions after one edit to its paragraph, until
// the new text is answered: those before the edit stay, those after it
// move with the text, those around it grow with it (a task over a sentence
// whose name was just linked), and those it cut into are dropped.
function carried(before: string, after: string, items: AiSuggestion[]): AiSuggestion[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  const changed = before.length - end;
  const shift = after.length - before.length;
  return items.flatMap((s) => {
    if (s.span[1] <= start) return [s];
    if (s.span[0] >= changed) return [{ ...s, span: [s.span[0] + shift, s.span[1] + shift] as [number, number] }];
    if (s.span[0] <= start && s.span[1] >= changed && s.span[1] - s.span[0] > changed - start) return [{ ...s, span: [s.span[0], s.span[1] + shift] as [number, number] }];
    return [];
  });
}

// FNV-1a over the UTF-16 code units, as hex.
export function paragraphHash(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

// A paragraph as it is sent: its text, the lines it sits under and the
// note's date, any of which changes the answer. `leadIn` lines are only
// read as context for the lines under them.
interface Sent { block: Block; context: string; hash: string; leadIn: boolean }

function sendable(blocks: Block[], anchor: string | null): Sent[] {
  const places = noteStructure(blocks);
  return blocks.map((block, i) => {
    const context = places[i].chain.length ? contextText(blocks, places[i]) : "";
    // Trailing spaces change nothing a model reads, so they keep the answer.
    const text = typedText(block).trimEnd();
    const hash = context || anchor ? paragraphHash(`${anchor ?? ""}\n${context}\n${text}`) : paragraphHash(text);
    return { block, context, hash, leadIn: places[i].leadIn };
  });
}

// Days that datePhrases leaves out. One too many only asks the model again.
const DAY_WORD = /\b(?:(?:mon|tue|wed|thu|fri|sat|sun)(?:[a-z]*day)?s?|tonight|tonite|yest(?:erday)?|yday|weekend|(?:this|next|last|past|coming)\s+(?:week|month|year|spring|summer|autumn|fall|winter|morning|afternoon|evening|night|january|february|march|april|may|june|july|august|september|october|november|december)|(?:in|by)\s+(?:january|february|march|april|may|june|july|august|september|october|november|december)|\d{1,2}(?:st|nd|rd|th)|(?:days|weeks|months)\s+(?:ago|from\s+now))\b/i;

// Whether a paragraph, or a line it sits under, names a day or a time, which
// another day may read as another one.
function namesDay({ block, context }: Sent) {
  const words = `${context}\n${typedText(block)}`;
  return DAY_WORD.test(words) || !wasmLoaded() || datePhrases(maskText(words)).length > 0;
}

// Whether a paragraph goes to the model once changed.
function asked({ block, context, leadIn }: Sent) {
  // A line of nothing but links and code asks for nothing.
  return !leadIn && !block.done && block.text.length <= MAX_CHARS && /[\p{L}\p{N}]/u.test(block.text) && typedText(block).replaceAll(MASK, "").trim().length >= (context ? MIN_WITH_CONTEXT : MIN_TEXT);
}

// The hover text of "nothing found": which model sorted the paragraphs and
// how many survived each step.
function traceText(trace: AiSuggestionTrace | null | undefined) {
  if (!trace) return "Answered from memory";
  return `Sorted by: ${trace.labelled_by}. Paragraphs flagged: ${trace.flagged}. Proposed: ${trace.proposed}. Kept: ${trace.kept}.`;
}

// A suggestion placed in the editor: offsets are the editor's.
export interface AiShown {
  from: number;
  to: number;
  text: string;
  key: string;
  block: Block;
  suggestion: AiSuggestion;
  // From an answer to the paragraph's earlier text, kept until the new
  // text is answered.
  carried?: boolean;
  // Kept on the device for a paragraph the note opened with; what was done
  // with it then is not known, so it is never applied without asking.
  reopened?: boolean;
  // The time written for a task or event whose day nothing names.
  at?: { time: string; end: string | null };
}

// A match the editor already shows, in editor offsets, sent so the server
// leaves it out.
export interface KnownSpan { from: number; to: number; kind: string; ref?: string | undefined }

export interface AiDeps {
  request: (body: AiSuggestionRequest) => Promise<AiSuggestionAnswer>;
  // Null when nothing may be sent; otherwise whether the opt-in for
  // encrypted notes goes along.
  allowed: () => { allowSealed: boolean } | null;
  pageId: () => string | null;
  // The note's own day (YYYY-MM-DD), which relative dates are read from.
  anchor?: () => string | null;
  // Existing records the paragraphs may be about, sent so the server can
  // say a suggestion is the same thing as one of them.
  candidates?: (blocks: Block[]) => (AiCandidate | AiEntryCandidate)[];
  // An answer or a status changed; the editor draws again.
  changed: () => void;
  // The note's title, tags and what it looks like, sent with the paragraphs.
  note?: () => AiSuggestionRequest["note"] | null;
  // Answers kept on the device; null where they may not be kept. `note` is
  // the page's id when the note has no day of its own.
  answers?: (note: string | null) => AnswerStore | null;
  // Whether paragraphs are also checked for mistakes.
  checks?: () => boolean;
  now?: () => number;
}

// A mistake placed in the editor. `dismissKey` stays the same when its
// words move.
export interface CheckShown { from: number; to: number; key: string; dismissKey: string; block: Block; check: AiCheck }

interface FrameIn { blocks: Block[]; caret: number | null; changed: boolean }

export class AiSuggester {
  // What the model last said the note is ("D&D session notes"); null for
  // the writer's own notes.
  noteKind: string | null = null;
  private baseline: Set<string> | null = null;
  private cache = new Map<string, AiSuggestion[]>();
  private retitled = new WeakMap<AiSuggestion, { text: string; s: AiSuggestion }>();
  private checked = new Map<string, AiCheck[]>();
  private inflight = new Set<string>();
  private checking = new Set<string>();
  private checkTimer: ReturnType<typeof setTimeout> | undefined;
  private caretAt: number | null = null;
  private off = false;
  private pausedUntil = 0;
  private state: { hash: string; status: AiStatus; detail?: string } | null = null;
  // The last answered text per block index, so a paragraph keeps its
  // underlines while its new text is checked, where the words still match.
  private previous = new Map<number, { text: string; context: string; items: AiSuggestion[] }>();
  private blocks: Block[] = [];
  private caret: number | null = null;
  private known: KnownSpan[] = [];
  private pending = false;
  private count = 0;
  private sent = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private deps: AiDeps) {}

  private now() { return this.deps.now?.() ?? Date.now(); }

  // Asked once for each to-do line when a frame is drawn, so a long note
  // would otherwise be walked once per line.
  private lastSent: { blocks: Block[]; anchor: string | null; sent: Sent[] } | null = null;
  private sendable(blocks: Block[]) {
    const anchor = this.deps.anchor?.() ?? null;
    if (this.lastSent?.blocks !== blocks || this.lastSent.anchor !== anchor) this.lastSent = { blocks, anchor, sent: sendable(blocks, anchor) };
    return this.lastSent.sent;
  }

  // Called with each frame the editor draws. `pending` is true while a
  // match at the caret is still being typed (the stability rule).
  observe(frame: FrameIn, known: KnownSpan[], pending: boolean) {
    this.blocks = frame.blocks;
    this.caret = frame.caret;
    this.known = known;
    this.pending = pending;
    if (!this.baseline) {
      this.baseline = new Set(this.sendable(frame.blocks).map((s) => s.hash));
      this.count = frame.blocks.length;
      this.restore();
      return;
    }
    const grew = frame.blocks.length > this.count;
    this.count = frame.blocks.length;
    const block = this.caretBlock();
    const at = block ? frame.blocks.indexOf(block) : null;
    const left = this.caretAt != null && at !== this.caretAt;
    this.caretAt = at;
    if (this.deps.checks?.()) {
      if (frame.changed) { clearTimeout(this.checkTimer); this.checkTimer = setTimeout(() => void this.check(true), CHECK_PAUSE_MS); }
      if (left) queueMicrotask(() => void this.check(false));
    }
    if (!frame.changed) return;
    if (this.state?.status === "nothing") this.state = null;
    clearTimeout(this.timer);
    const before = block && this.caret != null ? block.text.slice(0, this.caret - block.from) : "";
    // A new paragraph answers the last one at once. A finished sentence
    // only shortens the wait, so a paragraph of several sentences is not
    // sent once per sentence.
    if (grew) { void this.send(); return; }
    const wait = SENTENCE_DONE.test(before) ? SENTENCE_PAUSE_MS : PAUSE_MS;
    this.timer = setTimeout(() => { if (!this.pending) void this.send(); }, wait);
  }

  dispose() { clearTimeout(this.timer); clearTimeout(this.checkTimer); }

  // Forgets the answers, as when the layer is turned off and on again.
  reset() {
    clearTimeout(this.timer);
    clearTimeout(this.checkTimer);
    this.cache.clear();
    this.checked.clear();
    this.previous.clear();
    this.state = null;
    this.off = false;
    this.pausedUntil = 0;
  }

  // Shows the answers kept for the paragraphs the note opened with.
  restore() {
    if (this.baseline) void this.kept([...this.baseline]).then((n) => { if (n) this.deps.changed(); });
  }

  private answers() { return this.deps.answers?.(this.deps.anchor?.() ? null : this.deps.pageId()) ?? null; }

  // Fills the cache from the answers kept on the device; how many were found.
  private async kept(hashes: string[], since?: number): Promise<number> {
    const store = this.answers();
    const missing = hashes.filter((h) => !this.cache.has(h));
    if (!store || !missing.length) return 0;
    const found = await store.get(missing, since);
    for (const [h, kept] of found) {
      this.cache.set(h, kept.items);
      if (kept.checks) this.checked.set(h, kept.checks);
    }
    return found.size;
  }

  // Sends the changed paragraphs not yet checked for mistakes, except the
  // one at the caret unless the writer has paused.
  async check(paused: boolean) {
    if (!this.deps.checks?.()) return;
    const caretBlock = paused ? null : this.caretBlock();
    const baseline = this.baseline ?? new Set<string>();
    const wanted = this.sendable(this.blocks)
      // A paragraph not answered yet is checked with its answer instead.
      .filter((s) => asked(s) && s.block !== caretBlock && !baseline.has(s.hash) && this.cache.has(s.hash) && !this.checked.has(s.hash) && !this.checking.has(s.hash) && !this.inflight.has(s.hash));
    if (wanted.length) await this.send(wanted.slice(0, MAX_PARAGRAPHS));
  }

  private caretBlock() {
    const caret = this.caret;
    return caret == null ? null : this.blocks.find((b) => caret >= b.from && caret <= b.from + b.text.length) ?? null;
  }

  // Sends the changed paragraphs not yet answered, or, given `toCheck`,
  // those paragraphs with a check for mistakes.
  async send(toCheck?: Sent[]) {
    const blocks = this.blocks;
    const caret = this.caret ?? 0;
    if (this.off) return;
    if (this.now() < this.pausedUntil) {
      // After an error the line being written shows it too.
      const failed = this.state?.status === "failed" ? this.state : null;
      if (toCheck || !failed) return;
      const block = this.caretBlock();
      const at = block ? this.sendable(blocks).find((s) => s.block === block) : null;
      if (at && at.hash !== failed.hash) { this.state = { ...failed, hash: at.hash }; this.deps.changed(); }
      return;
    }
    if (!this.deps.allowed()) return;
    const baseline = this.baseline ?? new Set<string>();
    const anchor = this.deps.anchor?.() ?? null;
    const distance = (b: Block) => (caret < b.from ? b.from - caret : Math.max(0, caret - b.from - b.text.length));
    const unanswered = () => (toCheck ?? this.sendable(blocks)).filter((s) => asked(s) && !baseline.has(s.hash) && !this.inflight.has(s.hash) && (toCheck ? !this.checking.has(s.hash) && !this.checked.has(s.hash) : !this.cache.has(s.hash)));
    if (this.answers()) {
      const first = unanswered().filter((s) => !this.cache.has(s.hash));
      for (const s of first) this.inflight.add(s.hash);
      // Without a date of the note's own, "friday" typed today is not the
      // Friday of an earlier day's answer.
      const since = anchor ? undefined : instant(dayOf(new Date(this.now()), workspaceZone()), 0, 0, workspaceZone()).getTime();
      const dated = since == null ? [] : first.filter(namesDay);
      const hashes = (list: Sent[]) => list.map((s) => s.hash);
      const restored = await Promise.all([this.kept(hashes(dated), since), this.kept(hashes(first.filter((s) => !dated.includes(s))))]).then(([a, b]) => a + b).finally(() => { for (const s of first) this.inflight.delete(s.hash); });
      if (restored) this.deps.changed();
    }
    // Asked again: it may have been turned off during the wait above.
    const allowed = this.deps.allowed();
    if (!allowed) return;
    const wanted = unanswered()
      .sort((a, b) => distance(a.block) - distance(b.block))
      .slice(0, MAX_PARAGRAPHS);
    if (!wanted.length) return;
    // Paragraphs the caret has left are checked in the same request.
    const caretBlock = this.caretBlock();
    const checks = !!this.deps.checks?.() && (!!toCheck || wanted.every((w) => w.block !== caretBlock));
    const pending = toCheck ? this.checking : this.inflight;
    const paragraphs = wanted.map(({ block, hash, context }, i) => ({ id: String(i), text: typedText(block), hash, ...(context ? { context } : {}) }));
    const candidates = this.deps.candidates?.(wanted.map((w) => w.block)) ?? [];
    // A match on an entry sent as a candidate is left for the server to
    // confirm with same_as, which may then link it without asking.
    const confirmable = new Set(candidates.map((c) => `record:${c.id}`));
    const known = wanted.flatMap(({ block }, i) => this.known
      .filter((k) => k.from >= block.from && k.to <= block.from + block.text.length && !(k.ref && confirmable.has(k.ref)))
      .map((k) => ({ paragraph_id: String(i), span: [k.from - block.from, k.to - block.from] as [number, number], kind: k.kind, ...(k.ref ? { ref: k.ref } : {}) })));
    for (const w of wanted) pending.add(w.hash);
    if (!toCheck) {
      this.state = { hash: wanted[0].hash, status: "checking" };
      this.deps.changed();
    }
    const sent = ++this.sent;
    let answer: AiSuggestionAnswer;
    try {
      const note = this.deps.note?.() ?? null;
      answer = await this.deps.request({ page_id: this.deps.pageId(), paragraphs, known, ...(note ? { note } : {}), ...(anchor ? { anchor_date: anchor } : {}), ...(candidates.length ? { candidates } : {}), ...(allowed.allowSealed ? { allow_sealed: true } : {}), ...(checks ? { checks: true } : {}), ...(toCheck ? { checks_only: true } : {}) });
    } catch (e) {
      for (const w of wanted) pending.delete(w.hash);
      const status = e instanceof ApiError ? e.status : 0;
      // AI off, no provider, or encrypted notes without the opt-in: the
      // layer stays quiet until the note is opened again.
      if (status === 403 || status === 409 || status === 422) {
        this.off = true;
        this.state = null;
      } else if (status === 429) {
        this.pausedUntil = this.now() + RATE_PAUSE;
        this.state = null;
      } else {
        this.pausedUntil = this.now() + ERROR_PAUSE;
        const reason = e instanceof Error && e.message ? e.message : "No answer";
        this.state = { hash: wanted[0].hash, status: "failed", detail: reason };
      }
      this.deps.changed();
      return;
    }
    let shown = 0;
    // A group names the same thing only within one answer, and kept answers
    // from earlier sessions sit beside this one.
    const tag = `${this.now().toString(36)}.${sent}`;
    const unchecked = new Set(answer.unchecked ?? []);
    const answered: [string, Kept][] = wanted.map(({ hash }, i) => {
      pending.delete(hash);
      const id = String(i);
      if (checks && !unchecked.has(id)) this.checked.set(hash, (answer.checks ?? []).filter((c) => c.paragraph_id === id));
      const found = this.checked.get(hash);
      // A checks-only answer has no suggestions; the paragraph keeps any it has.
      const mine = toCheck ? this.cache.get(hash) : (answer.suggestions ?? []).filter((s) => s.paragraph_id === id).map((s) => (s.group ? { ...s, group: `${tag}:${s.group}` } : s));
      if (!mine) return null;
      shown += mine.length;
      this.cache.set(hash, mine);
      return [hash, { items: mine, ...(found ? { checks: found } : {}) }] as [string, Kept];
    }).filter((x): x is [string, Kept] => !!x);
    this.answers()?.put(answered);
    while (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value!);
    while (this.checked.size > CACHE_LIMIT) this.checked.delete(this.checked.keys().next().value!);
    if (answer.note_kind !== undefined) this.noteKind = answer.note_kind?.trim().slice(0, 60) || null;
    if (!toCheck) this.state = shown ? null : { hash: wanted[0].hash, status: "nothing", detail: traceText(answer.trace) };
    this.deps.changed();
    // The caret may have left a paragraph while it was being answered.
    if (!toCheck && !checks) void this.check(false);
  }

  // The mistakes found in `blocks` whose words are still as written.
  checks(blocks: Block[]): CheckShown[] {
    const out: CheckShown[] = [];
    const seen = new Map<string, number>();
    for (const { block, hash } of this.sendable(blocks)) {
      for (const check of this.checked.get(hash) ?? []) {
        // Inline code is masked here, so no mistake is marked in it.
        if (block.text.slice(check.span[0], check.span[1]) !== check.quote) continue;
        const base = `check|${check.quote.toLowerCase()}`;
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        out.push({ from: block.from + check.span[0], to: block.from + check.span[1], key: `${base}|${n}`, dismissKey: `${base}|${check.message.toLowerCase()}`, block, check });
      }
    }
    return out;
  }

  // The answers placed in `blocks`, in document order.
  // The same object on every call, so a shown suggestion keeps its identity.
  private typed(s: AiSuggestion, text: string): AiSuggestion {
    const title = s.kind === "task" || s.kind === "event" ? s.fields.title : undefined;
    if (!title) return s;
    const kept = this.retitled.get(s);
    if (kept?.text === text) return kept.s;
    const typed = s.kind === "task" ? typedTitle(withoutBox(title), text) : withoutBox(title);
    const out = typed === title ? s : { ...s, fields: { ...s.fields, title: typed } };
    this.retitled.set(s, { text, s: out });
    return out;
  }

  items(blocks: Block[]): AiShown[] {
    const out: AiShown[] = [];
    const seen = new Map<string, number>();
    this.sendable(blocks).forEach(({ block, hash, context }, i) => {
      const words = typedText(block);
      let list = this.cache.get(hash);
      const carriedOver = !list;
      if (list) {
        this.previous.set(i, { text: words, context, items: list });
      } else {
        const prev = this.previous.get(i);
        list = prev && prev.context === context ? carried(prev.text, words, prev.items) : [];
      }
      // A span that takes in the line's list marker or checkbox starts after
      // it, so linking the words keeps the checkbox.
      const lead = block.text.match(LINE_MARKER)![0].length;
      for (const s of list) {
        const start = s.span[0] < lead && s.span[1] > lead ? lead : s.span[0];
        const text = words.slice(start, s.span[1]);
        const base = `ai|${s.kind}|${text.toLowerCase()}`;
        const n = seen.get(base) ?? 0;
        seen.set(base, n + 1);
        out.push({ from: block.from + start, to: block.from + s.span[1], text, key: `${base}|${n}`, block, suggestion: this.typed(s, words),...(carriedOver ? { carried: true } : {}), ...(this.baseline?.has(hash) ? { reopened: true } : {}) });
      }
    });
    return out;
  }

  // "old" for a paragraph unchanged since the note opened, which is never
  // sent; "waiting" while an answer for its text may still come.
  answer(block: Block, blocks: Block[]): "old" | "waiting" | "answered" {
    const s = this.sendable(blocks).find((x) => x.block === block);
    if (!s || this.baseline?.has(s.hash) !== false) return "old";
    if (this.cache.has(s.hash)) return "answered";
    const waiting = !this.off && this.now() >= this.pausedUntil && !!this.deps.allowed() && asked(s);
    return waiting ? "waiting" : "answered";
  }

  // The quiet status line and the end of the paragraph it belongs to.
  status(blocks: Block[]): { at: number; status: AiStatus; detail?: string } | null {
    if (!this.state) return null;
    const { hash, status, detail } = this.state;
    if (status === "failed" && this.now() >= this.pausedUntil) return null;
    const block = this.sendable(blocks).find((s) => s.hash === hash)?.block;
    return block ? { at: block.from + block.text.length, status, ...(detail ? { detail } : {}) } : null;
  }

  dropStatus() { this.state = null; }
}

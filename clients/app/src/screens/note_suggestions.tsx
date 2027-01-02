import { createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, untrack, For, Show, type Accessor } from "solid-js";
import { Portal } from "solid-js/web";
import type { Fragment, Mark } from "prosemirror-model";
import { referenceHref, referenceLabel, referenceMarkdown, referenceOver } from "../references";
import { BLANK, contextDay, dayGone, dayInContext, daysNamed, lineAt, MASK, maskText, noteStructure, onlyPeople, plainLine, refKey, saysEnough, taskAt, TASK_AT, timeLabel, typedText, SuggestionTracker, Vocabulary, type Block, type ContextDay, type Extra, type Frame, type Known, type Place, type Result, type Shown, type SuggestionRef } from "../suggestions";
import { addDays } from "../calendar";
import { fmtDate, fmtDay, fmtDayLabel, fmtDayMonth, fmtFullDate, fmtWeekday, isoDate, localDay, noteTitle, workspaceToday, workspaceZone } from "../format";
import { keysFor } from "../collection_keys";
import { dateOrder, datePhrases, type DateOrder, type DatePhrase } from "../date_phrases";
import { typoName } from "../fuzzy";
import { useStore } from "../solid";
import { signalPer } from "../signal_per";
import { textScale } from "../text_size";
import { isLocal, type Store } from "../store";
import { hostFor } from "../extensions/host";
import { CORE, coreRef, savedName } from "../link_search";
import { cellPipes, clauseBounds, CODE_CHAR, dayIsFor, hideCode, isRepeat, likelyTime, linkBeside, linkBounds, localSameAs, MAX_CANDIDATES, onlyLeadIn, pickCandidates, sentenceBounds, sentenceTitle, timesOf, titleBounds, type Span } from "../suggest_card";
import { aiSuggestionsOn, mistakeChecksOn, autonomyIn, countDismissal, countSuggestion, dropAutonomy, markTrustOffered, noteSuggestMode, notesSealed, saveAutonomy, savedAiSuggestions, suggestionCounts, suggestionSaves, suggestionsOn, syncSuggestionCounts, trustOffer } from "../suggest_setting";
import { offerOff, turnOff, type OffOffer, type SwitchedKind } from "../suggest_off";
import { keepAskLater, openAskLater, type AskItem } from "../ask_later";
import { decidedValues, dismissedElsewhere, noteDecisions, recordDecision, type DecidedValue } from "../suggest_decisions";
import { forgetDecision, isDismissed, namesDiffer, planSubject, type Proposed } from "../suggest_subject";
import { askAbout, COMMENT_LIMIT, dismissComment, noteComments } from "../note_comments";
import { notice, taskEditedSince, undoNote } from "../notify";
import { contextAt, KINDS, noteContext, OVERRIDDEN, type NoteContext } from "../note_context";
import { checklistOf, todoLines } from "../todo_lines";
import { derivedFields, properties } from "../markdown";
import { decide, linkWins, POLICY_KINDS, QUIET_BELOW, type Autonomy, type Counts, type Moment, type PolicyKind } from "../suggest_policy";
import { AI_STATUS_TEXT, AiSuggester, type AiShown, type CheckShown, type KnownSpan } from "../ai_suggest";
import type { AnswerStore } from "../ai_answers";
import { answerStore, forgetAnswers } from "../answer_store";
import { ApiError } from "../api";
import type { AiCandidate, AiEntryCandidate, AiSuggestion, AiSuggestionAnswer, AiSuggestionRequest, JournalCapture, NoteComment, PersonDetails, SuggestionDecision, SuggestionSubject, SuggestionVerdict } from "../types";
import { addRefs, currentFields, eventStart, fromStamp, removeRefs, loadAccepted, localStamp, makeRecord, peopleClaim, removeMade, saveAccepted, sameSentence, takeBack, updateMade, updateProposal, type Accepted, type Fields, type Made } from "./suggest_records";
import { knownTags } from "./shared_fields";
import type { Nav } from "./shell";
import { wasmLoaded } from "../wasm";
import { afterText, type Anchor, type SuggestHooks } from "../editor/suggest";
import type { AiLines, AiLineValue } from "../editor/line_values";
import { DOCK_LEFT, MARK_X, markHue, ROWS_AT, suggestionLane } from "../editor/marks";
import { deviceLocale, editableNumber, typedValue, type Rates } from "../line_values/calc";
import { lineKey, readValuesSpec, rememberedValue, rememberValue, valueLines, ValueSuggester, valueText, type Estimate, type RememberScope, type ValueLine, type ValuesSpec } from "../line_values/ai_values";
import { currencyRates, wantRates } from "../line_values/rates";
import { sumsOn } from "../line_values/setting";
import { Calculator, CalendarDays, FileText, Hash, Link2, ListChecks, MessageCircle, RefreshCw, SpellCheck, Square, UserRound, type LucideProps } from "lucide-solid";
import { SuggestCard, SuggestChip, SuggestItem, SuggestNote, SuggestRow, SuggestText, SuggestTitle, type CardAction } from "../ui/suggest-card";
import { MarkDot, MarkTint, type TintBox } from "../ui/mark-dot";
import { safeEdges } from "../ui/safe_edges";
import { forgetRemembered } from "../note_words";
import type { Component } from "solid-js";
import { noteLinkParts } from "../note_links";
import { proseDates } from "../note_dates";
import { openTwin } from "../task_twin";
import { madeLines, sameRecords, type MadeRecord, type Plan } from "../made_lines";
import { isClosed } from "../task_status";

// The margin key of a kept answer.
const ANSWER = "answer|";
// The open key of a line value's card.
const VALUE = "value|";
interface ValueShown { line: ValueLine; block: Block; value: AiLineValue }
const QUOTE_SHOWN = 160;
const ICONS: Record<string, Component<LucideProps>> = { check: SpellCheck, answer: MessageCircle, task: Square, event: CalendarDays, date: CalendarDays, person: UserRound, note: FileText, tag: Hash, link: Link2, record: Link2, outdated: RefreshCw, batch: ListChecks };
const iconFor = (kind: string) => ICONS[kind] ?? Link2;
// An accept and the done line it added come this close together.
const OFFER_WITHIN_MS = 2000;

// A suggestion the person accepted: its kind, when, and its dismissal key
// and words.
interface Accept { kind: PolicyKind; at: number; about: { key: string; text: string } }

// What a note editor needs to offer suggestions while writing: the records
// to match, and what the menu's actions do outside the editor.
export interface SuggestSource {
  // The suggestions made on the device, and the AI's.
  on: Accessor<boolean>;
  ai: Accessor<{ on: boolean; sealed: boolean }>;
  known: Accessor<Known>;
  // The note's own title and aliases, never suggested inside it.
  self: Accessor<string[]>;
  pageId: () => string | null;
  // The note's own day, which relative dates in it are read from.
  anchor: () => string | null;
  timeFormat: () => string;
  dateOrder: () => DateOrder;
  autonomy: Accessor<Record<PolicyKind, Autonomy>>;
  counts: () => Partial<Record<PolicyKind, Counts>>;
  // Counts the decision and keeps it with the note. `key` is the
  // suggestion's dismissal key, `about` what a dismissed one proposed.
  count: (kind: PolicyKind, decision: SuggestionVerdict, of: { key: string; text: string; about?: SuggestionSubject }) => void;
  // After a proposal was added with other values than it had: those are
  // refused for the record that it made.
  edited: (key: string, made: Made, was: Fields, now: Fields) => void;
  // The trust ladder: whether "Do this without asking" is offered for the
  // kind, taking it (the kind becomes Auto), and Auto dropping to Ask after
  // an Undo of something it applied. `last`: what the person last
  // accepted, and when.
  // The offer to turn off one of the kinds just dismissed, and taking it.
  off?: { offer: (kinds: SwitchedKind[]) => OffOffer | null; take: (kind: SwitchedKind) => { text: string; undo: () => void } };
  trust?: { offer: (kind: PolicyKind) => boolean; shown: (kind: PolicyKind) => void; take: (kind: PolicyKind) => void; drop: (kind: PolicyKind) => void; last: () => Accept | null };
  // Keeps the Ask-tier suggestions still unanswered as the note closes, for
  // Needs you on this device.
  askLater?: (pageId: string, items: AskItem[]) => void;
  // The note's decisions made on any device, and the people not in People
  // dismissed in any note.
  decisions: () => { note: SuggestionDecision[]; people: SuggestionDecision[] };
  // Keeps with the note what was dismissed before it was first saved.
  saved: (dismissed: SuggestionDecision[]) => void;
  open: (ref: SuggestionRef) => void;
  // Settings › Models and tools, from "AI didn't answer".
  settings?: () => void;
  request: (body: AiSuggestionRequest) => Promise<AiSuggestionAnswer>;
  // The model's answers kept on the device; null in an encrypted workspace.
  answers: (note?: string | null) => AnswerStore | null;
  // Opens the full task or event sheet prefilled; blanks stay empty.
  // `refs` are linked records besides the note.
  more: (kind: CardKind, fields: Fields, refs: string[], onCreated: (made: Made) => void) => void;
  make: (kind: AiSuggestion["kind"], fields: Fields, refs?: string[]) => Promise<Made | null>;
  // The open task of this title, if any: the AI then proposes no new one.
  openTask: (title: string) => Made | null;
  // The tasks made from this note, open or closed, and the events that link to
  // it. Under a journal every event, as Capture's AI once linked none to it.
  // Those in `accepted` are left to it, with its offer to update them.
  madeHere: Accessor<MadeRecord[]>;
  // The same, read from the store again.
  madeNow: () => MadeRecord[];
  // What Capture did with the note's journal entries; null while that can't be told.
  captures: Accessor<JournalCapture[] | null>;
  // Whether the record still exists and, for a task, is not finished.
  live: (made: Made) => boolean;
  // Open tasks and events on this device, as candidates for "same as".
  records: () => AiCandidate[];
  // Links entries ("people/<id>") from an existing task or event; returns
  // those newly linked.
  addRefs: (record: AiCandidate, refs: string[]) => string[];
  removeRefs: (record: AiCandidate, refs: string[]) => void;
  // Writes `markdown` in place of `words` in note `pageId` as saved, for a
  // link that comes after its editor closed. False when the words are not
  // there exactly once.
  linkSaved: (pageId: string, words: string, markdown: string) => boolean;
  // Returns what makes a task or event again.
  remove: (made: Made) => Promise<(() => Promise<Made>) | undefined>;
  // remove, returning what makes a task again; null for other records.
  takeBack: (made: Made, written: Fields | null) => Promise<(() => Promise<Made>) | null>;
  // Called right after the record was made: whether it was edited since.
  editedSince: (made: Made) => () => boolean;
  // The server's id of a task or event made here, once its create is sent,
  // or null when that takes too long. A link holding the id the device
  // gave it would break once the record has the server's.
  settled: (made: Made) => Promise<string | null>;
  current: (made: Made) => Fields | null;
  update: (made: Made, patch: Fields) => Promise<void>;
  note: (title: string) => { id: string; title: string } | null;
  createNote: (title: string) => { id: string; title: string };
  // Adds a person to People and returns the reference to link; null
  // without the People extension, or when a name alone cannot make one.
  // `details`: what a suggestion says of them that People can keep.
  person: { collection: string; details: (fields: AiSuggestion["fields"]) => PersonDetails; add: (name: string, details: PersonDetails) => Promise<SuggestionRef | null> } | null;
  accepted: { load: () => Accepted[]; save: (list: Accepted[]) => void };
  // Asks the model about the words and keeps its answer on the note; null
  // when they may not be sent or the note is not saved yet.
  ask: ((question: string, text: string) => void) | null;
  // The note's kept answers, oldest first, and dismissing one.
  comments: () => NoteComment[];
  dismissComment: (id: string) => void;
  // Whether the AI also points out mistakes, and dismissing one for good.
  checks: () => boolean;
  dismissCheck: (key: string, text: string) => void;
  // Takes back the last dismissal of a kind with this key.
  restore: (kind: Dismissal["kind"], key: string) => void;
  related: (term: string) => { label: string; open: () => void }[];
  // Whether the note's tasks and events are the writer's own, and whether
  // the person chose Suggestions › Always for it.
  context: Accessor<NoteContext>;
  anyway: Accessor<boolean>;
  // What the AI is told about the note.
  hint: () => AiSuggestionRequest["note"] | null;
  // GET /rates, for currencies in calculation lines.
  fetchRates?: () => Promise<Rates>;
  // Values per line: what the note's frontmatter asks for, the values
  // decided on it by key, and keeping a decision.
  values?: {
    spec: () => ValuesSpec | null;
    // The workspace remembered values are kept for.
    account: () => string;
    decided: () => Map<string, DecidedValue>;
    decide: (key: string, decision: "confirmed" | "typed" | "dismissed", text: string, value: (Estimate & { written?: boolean }) | null) => void;
  };
}

// How the editor puts a link where the match was, and reads its line.
export interface SuggestEdit {
  // Null when nothing was written: [from, to) is not words of one line.
  link: (from: number, to: number, link: Link) => { was?: Replaced } | null;
  // Puts `text` back where the link written as `markdown` is: the first
  // such link from `near` on, else the first in the note. `was`: the same
  // words as `link` answered them, with their marks.
  unlink: (markdown: string, text: string, near: number, was?: Replaced) => void;
  // Points the link written as `markdown` at `link`, which has the same words,
  // outside the editor's undo history so a redo still waiting stays.
  relink: (markdown: string, link: { markdown: string; href: string }) => void;
  text: (from: number, to: number) => string;
  // `text` answers Markdown, as in Source, and not plain words.
  markdown?: boolean;
  // The selection head, and where `pos` is in the window: null in a line the
  // editor hasn't drawn.
  caret: () => number | null;
  anchor: (pos: number) => DOMRect | null;
  // The element of the text block `pos` is in.
  block: (pos: number) => HTMLElement | null;
  focus: () => void;
  refresh: () => void;
  composing: () => boolean;
  focused: () => boolean;
  // The page column (`.doc`) the margin rows are placed beside.
  host: () => HTMLElement | null;
  // Where the first line of `text` starts in the note, and where the note
  // ends.
  find: (text: string) => number | null;
  end: () => number;
}

// What a link replaced in the rich editor, and the marks that the link got.
export interface Replaced { content: Fragment; marks: readonly Mark[] }

// What "Link" writes, as Markdown and as the rich editor's node.
export type Link =
  | { kind: "wikilink"; markdown: string }
  // A Markdown link to a note's file, where the workspace writes those.
  | { kind: "notelink"; markdown: string; text: string; href: string }
  | { kind: "reference"; markdown: string; href: string; label: string }
  | { kind: "text"; markdown: string };

// The link for `ref` in place of `text`, or null when the name cannot be
// written as one.
export function linkFor(ref: SuggestionRef, text: string): Link | null {
  if (ref.kind === "note") {
    if (/[[\]|#^\n]/.test(ref.title)) return null;
    const parts = noteLinkParts(ref.title, /\n/.test(text) ? undefined : text);
    return parts.link ? { kind: "notelink", markdown: parts.markdown, ...parts.link } : { kind: "wikilink", markdown: parts.markdown };
  }
  if (ref.kind === "record") {
    const name = ref.saved ?? ref.name;
    return { kind: "reference", markdown: referenceMarkdown(ref.prefix, name, ref.extensionId, ref.recordId), href: referenceHref(ref.extensionId, ref.recordId), label: referenceLabel(ref.prefix, name) };
  }
  if (ref.kind === "tag") return /^[\p{L}\p{N}_/-]+$/u.test(ref.name) ? { kind: "text", markdown: `#${ref.name}` } : null;
  return null;
}

// Collection entries read once per editor and again when extension records
// change, per collection; the picker's search returns too few to match
// against.
const RECORDS_LIMIT = 500;
// Of the candidates sent with a request, at most this many are collection
// entries; the rest are tasks and events.
const MAX_ENTRY_CANDIDATES = 10;

// "people" as "People", "meal_plans" as "Meal plans".
const collectionLabel = (collection: string) => {
  const words = collection.replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

type Entry = Known["records"][number];

// Whether `name` is written in `text` as whole words, in any case.
export function namedIn(text: string, name: string) {
  const lower = text.toLowerCase();
  const want = name.trim().toLowerCase();
  if (want.length < 3) return false;
  for (let at = lower.indexOf(want); at >= 0; at = lower.indexOf(want, at + 1)) {
    const before = lower[at - 1];
    const after = lower[at + want.length];
    if ((!before || !/[\p{L}\p{N}]/u.test(before)) && (!after || !/[\p{L}\p{N}]/u.test(after))) return true;
  }
  return false;
}

// People entries a suggested name may be, the closest first: the same
// name or alias in any case, then names it is part of ("Greg" in "Greg
// Smith"), then names one typo away ("Alcie" for Alice).
function peopleNamed(records: Entry[], name: string): Entry[] {
  const want = name.trim().toLowerCase();
  if (!want) return [];
  const people = records.filter((r) => r.person);
  const exact = people.filter((r) => [r.name, ...(r.aliases ?? [])].some((n) => n.trim().toLowerCase() === want));
  const part = people.filter((r) => !exact.includes(r) && namedIn(r.name, want));
  return [...exact, ...part, ...people.filter((r) => !exact.includes(r) && !part.includes(r) && [r.name, ...(r.aliases ?? [])].some((n) => typoName(want, n)))];
}

const entryRef = (r: Entry): Extract<SuggestionRef, { kind: "record" }> => ({ kind: "record", extensionId: r.extensionId, recordId: r.recordId, name: r.name, prefix: r.prefix, saved: r.saved, collection: r.collection, person: r.person });
const entryId = (r: { extensionId: string; recordId: string }) => `${r.extensionId}/${r.recordId}`;
const RELATED_LIMIT = 5;
// How far after a journal's day its events are read.
const EVENT_DAYS = 31;
const SETTLE_MS = 10_000;

type Names = Known["notes"];
const sameNames = (a: Names, b: Names) => a.length === b.length && a.every((n, i) => n.id === b[i].id && n.title === b[i].title && n.aliases.join("\n") === b[i].aliases.join("\n"));
const sameList = (a: string[], b: string[]) => a.join("\n") === b.join("\n");

// From this owner score up the model's proposal counts as the writer's own.
const OWNER_AT = 0.8;

// What the model last read each open note as, for the note's menu.
const [aiNoteKinds, setAiNoteKinds] = createSignal(new Map<string, string | null>());
export const aiNoteKind = (pageId: string) => aiNoteKinds().get(pageId) ?? null;

// The source of a note's suggestions from the store: its notes, tags and
// People records, the settings, and the create flows.
export function suggestSource(store: Store, nav: Pick<Nav, "go" | "task"> & { ai?: () => void }, page: { account?: string; pageId: Accessor<string | null>; self: Accessor<string[]>; anchor?: () => string | null; note?: Accessor<{ title: string; body: string }>; open: (link: { wiki?: string; href?: string; text?: string }) => void }): SuggestSource {
  const watched = useStore(store);
  // The note's workspace. The note can stay open for a while after a switch
  // to another one: what is kept from it still goes under its own, by the
  // id it had there.
  const account = page.account ?? store.accountId ?? "";
  const moved = () => (store.accountId ?? "") !== account;
  const openId = page.pageId;
  let lastId = untrack(openId);
  page = { ...page, pageId: () => {
    const id = openId();
    return moved() ? lastId : (lastId = id);
  } };
  const [enabled, setEnabled] = createSignal(false);
  // Both are read again on every store change, a keystroke included. Equal
  // values must not notify: each notification recomputes the note's
  // suggestions (edit.refresh below).
  const [ai, setAi] = createSignal({ on: false, sealed: true }, { equals: (a, b) => a.on === b.on && a.sealed === b.sealed });
  const [autonomy, setAutonomy] = createSignal(autonomyIn(store, page.pageId()), { equals: (a, b) => POLICY_KINDS.every((k) => a[k] === b[k]) });
  const [sealed, setSealed] = createSignal(true);
  const checksOn = createMemo(() => (suggestionSaves(), mistakeChecksOn(store)));
  let asked = 0;
  // Tiers changed on another device, or by the trust ladder, arrive with the
  // member's preferences.
  const tiers = createMemo(() => JSON.stringify(watched().preferences.suggest_tiers ?? null));
  createEffect(on([suggestionSaves, page.pageId, () => watched().aiEnabled, tiers], () => {
    const current = ++asked;
    if (moved()) return;
    setAutonomy(autonomyIn(store, page.pageId()));
    // An "off" doesn't wait for the settings below, which may ask the server.
    if (savedAiSuggestions(store) === "off") setAi((model) => ({ ...model, on: false }));
    void Promise.all([suggestionsOn(store), aiSuggestionsOn(store), notesSealed(store)]).then(([local, model, isSealed]) => {
      if (current !== asked || moved()) return;
      if (isSealed) {
        forgetAnswers(account);
        forgetRemembered(account);
      }
      setEnabled(local);
      setAi(model);
      setSealed(isSealed);
      loaded = null;
    });
  }));
  // Suggestions held for Needs you show in the note again once it is open.
  const opened = createMemo(page.pageId);
  createEffect(on(opened, (id) => { if (id) openAskLater(store, store.serverId(id), account); }));
  const notes = createMemo<Names>(() => watched().noteNames().map(({ page: p, aliases }) => ({ id: p.id, title: p.title, aliases })), [], { equals: sameNames });
  const tags = createMemo(() => (watched(), knownTags(store)), [], { equals: sameList });
  const self = createMemo(() => page.self().map((s) => s.trim()).filter(Boolean), [], { equals: sameList });
  // Capture's events that link to no note are told by their day. This
  // device may not hold that day yet.
  const hasJournal = createMemo(() => /^##\s+journal\s*$/im.test(page.note?.().body ?? ""));
  const journalDay = createMemo(() => (hasJournal() ? page.anchor?.() ?? null : null));
  const [eventsRead, setEventsRead] = createSignal(0);
  createEffect(on([() => (enabled() || ai().on ? journalDay() : null), () => watched().calendarVersion], ([day]) => {
    if (day && !moved()) void store.calendar(day, addDays(day, EVENT_DAYS)).then(() => setEventsRead((n) => n + 1), () => {});
  }));
  // Read again on every key.
  const clocks = new Map<string, string>();
  const clock = (iso: string | null | undefined) => {
    const key = `${workspaceZone()} ${iso}`;
    let at = clocks.get(key);
    if (at === undefined) clocks.set(key, at = localStamp(iso));
    return at;
  };
  const readMade = (): MadeRecord[] => {
    const id = page.pageId();
    if (!id) return [];
    const note = store.serverId(id);
    const { tasks, subtasks } = watched();
    const daily = !!journalDay();
    const refs = new Set([coreRef("note", id), coreRef("note", note)]);
    // A locked task has no title on this device.
    const title = (x: { title: string | null }) => x.title ?? "";
    const out: MadeRecord[] = [];
    const body = page.note?.().body ?? "";
    // `linked`, or from an entry of another note with a stamp that is here.
    const from = (x: { page_id?: string | null; source_anchor?: string | null }) =>
      (!x.page_id ? null : store.serverId(x.page_id) === note ? { linked: true } : hasJournal() && x.source_anchor && body.includes(`**${x.source_anchor}`) ? { linked: false } : null);
    for (const t of [...tasks.values(), ...[...subtasks.values()].flat()]) {
      const made = from(t);
      if (!made) continue;
      const at = clock(t.scheduled_at);
      // The day of a repeating task moves on.
      out.push({ type: "task", id: t.id, title: title(t), day: t.recurrence ? null : t.due_on || at.slice(0, 10) || null, time: at.slice(11, 16) || null, entry: t.source_anchor ?? null, open: !isClosed(t), ...made });
    }
    for (const e of store.cachedEvents()) {
      const made = from(e);
      const linked = made ? made.linked : !!e.record_refs?.some((r) => refs.has(r));
      if (e.locked || !(linked || made || daily)) continue;
      const at = clock(e.starts_at);
      out.push({ type: "event", id: e.id, title: title(e), day: at.slice(0, 10), time: e.all_day ? null : at.slice(11, 16), entry: made ? e.source_anchor ?? null : null, open: true, linked });
    }
    return out;
  };
  const madeHere = createMemo<MadeRecord[]>(() => (eventsRead(), readMade()), [], { equals: sameRecords });
  const [captures, setCaptures] = createSignal<JournalCapture[] | null>(null);
  // Again once something is made from the note or deleted.
  createEffect(on([() => (hasJournal() && (enabled() || ai().on) ? page.pageId() : null), madeHere], ([id], before) => {
    if (id !== before?.[0]) setCaptures(null);
    if (!id || moved()) return;
    const mine = () => page.pageId() === id && !moved();
    if (isLocal(store.serverId(id))) return void setCaptures([]);
    // A server from before this has no such list.
    store.api.journalCaptures(store.serverId(id)).then((found) => { if (mine()) setCaptures(found); }, (e) => { if (mine() && e instanceof ApiError && !e.unreachable) setCaptures([]); });
  }));
  const recordsVersion = createMemo(() => watched().extensionRecordsVersion);
  // On a reload the note opens before the extensions with collections start.
  const collections = createMemo(() => (watched(), hostFor(store)?.references().map((c) => `${c.extensionId} ${c.prefix}`).join("\n")));
  const [records, setRecords] = createSignal<Known["records"]>([]);
  let request = 0;
  createEffect(on([() => enabled() || ai().on, recordsVersion, collections], async ([wanted]) => {
    const host = hostFor(store);
    const current = ++request;
    if (!wanted || !host) return;
    const claims = host.references().filter((c) => c.extensionId !== CORE);
    const people = peopleClaim(store);
    const lists = await Promise.all(claims.map(async (claim) => {
      const [rows, saved] = await Promise.all([host.findReferences(claim, "", RECORDS_LIMIT).catch(() => []), savedName(store, claim)]);
      const collection = collectionLabel(claim.collection);
      const person = claim.extensionId === people?.extensionId && claim.prefix === people.prefix;
      return rows.map((r) => ({ extensionId: claim.extensionId, recordId: r.id, name: r.title, prefix: claim.prefix, saved: saved ?? undefined, aliases: person && r.subtitle ? [r.subtitle] : [], collection, person }));
    }));
    if (current === request) setRecords(lists.flat());
  }));
  // The open note is never a link target in itself, whatever its title.
  const others = createMemo(() => notes().filter((n) => n.id !== page.pageId()), [], { equals: sameNames });
  const known = createMemo<Known>(() => ({ notes: others(), records: records(), tags: tags() }));
  const context = createMemo(() => {
    const note = page.note?.();
    return note ? noteContext({ ...note, people: records().filter((r) => r.person).map((r) => r.name), today: workspaceToday() }) : { kind: null, score: 1, lines: new Map<string, number>() };
  });
  const anyway = createMemo(() => (suggestionSaves(), noteSuggestMode(store, page.pageId()) === "always"));
  syncSuggestionCounts(store);
  const noteRef = (title: string) => {
    const lower = title.trim().toLowerCase();
    const found = others().find((n) => n.title.toLowerCase() === lower || n.aliases.some((a) => a.toLowerCase() === lower));
    return found ? { id: found.id, title: found.title } : null;
  };
  let lastAccept: Accept | null = null;
  const made = (onCreated?: (m: Made) => void) => onCreated && ((type: "task" | "event", id: string) => onCreated({ type, id }));
  // Read on every frame, so kept here until the next save, in this window
  // or another.
  let loaded: { id: string; list: Accepted[] } | null = null;
  const stored = () => { loaded = null; };
  window.addEventListener("storage", stored);
  onCleanup(() => window.removeEventListener("storage", stored));
  const accepted = {
    load: () => {
      const id = page.pageId();
      if (!id) return [];
      if (loaded?.id !== id) loaded = { id, list: loadAccepted(store, id, account) };
      return loaded.list;
    },
    save: (list: Accepted[]) => {
      const id = page.pageId();
      if (!id) return;
      saveAccepted(store, id, sealed(), list, account);
      loaded = null;
    }
  };
  const notAdded = (list: MadeRecord[]) => {
    const added = new Set(list.length ? accepted.load().map((a) => store.serverId(a.made.id)) : []);
    return added.size ? list.filter((m) => m.entry || !added.has(m.id)) : list;
  };

  return {
    on: enabled,
    ai,
    known,
    self,
    pageId: page.pageId,
    anchor: () => page.anchor?.() ?? null,
    timeFormat: () => store.timeFormat,
    // Only a date format the user chose; the default says nothing of how
    // they write 11/12.
    dateOrder: () => dateOrder(String(store.me?.account?.preferences?.date_format ?? "")),
    autonomy,
    counts: () => suggestionCounts(store),
    count(kind, decision, of) {
      if (decision === "accepted") lastAccept = { kind, at: Date.now(), about: of };
      if (!moved()) countSuggestion(store, kind, decision === "accepted" || decision === "kept");
      if (!moved() && decision === "dismissed") countDismissal(store, kind);
      const id = page.pageId();
      if (id) recordDecision(store, id, kind, decision, { key: of.key, text: of.text.slice(0, 500), ...(of.about ? { about: of.about } : {}) }, account);
    },
    off: { offer: (kinds) => (moved() ? null : offerOff(store, kinds)), take: (kind) => turnOff(store, kind) },
    edited(key, made, was, now) {
      const id = page.pageId();
      const record = store.serverId(made.id);
      const about = { title: was.title, ...(isLocal(record) ? {} : { record: `aquamarine/${made.type}-${record}` }) };
      for (const [field, value] of Object.entries(was)) {
        if (id && value && value !== now[field]) recordDecision(store, id, "change", "dismissed", { key, text: was.title ?? "", about, fields: { [field]: value }, of: made.type }, account);
      }
    },
    trust: {
      offer: (kind) => trustOffer(store, kind),
      shown: (kind) => markTrustOffered(store, kind),
      take: (kind) => saveAutonomy(store, kind, "auto"),
      drop: (kind) => dropAutonomy(store, kind),
      last: () => lastAccept
    },
    askLater: (pageId, items) => keepAskLater(store, store.serverId(pageId), items, sealed(), account),
    decisions() {
      const id = page.pageId();
      return { note: id ? noteDecisions(store, id, account)() : [], people: dismissedElsewhere(store, account)() };
    },
    saved(dismissed) {
      const id = page.pageId();
      if (id) for (const d of [...dismissed].reverse()) if (d.data) recordDecision(store, id, d.kind, "dismissed", d.data, account);
    },
    open(ref) {
      if (ref.kind === "note") page.open({ wiki: ref.title });
      else if (ref.kind === "record") page.open({ href: referenceHref(ref.extensionId, ref.recordId), text: referenceLabel(ref.prefix, ref.name) });
      else if (ref.kind === "tag") nav.go(`tag/${encodeURIComponent(ref.name)}`);
    },
    settings: () => nav.go("settings/models-and-tools"),
    request: (body) => store.api.aiSuggestions(body),
    values: {
      spec: () => readValuesSpec(properties(page.note?.().body ?? "").values),
      account: () => account,
      decided() {
        const id = page.pageId();
        return id ? decidedValues(noteDecisions(store, id, account)()) : new Map();
      },
      decide(key, decision, text, value) {
        const id = page.pageId();
        if (id) recordDecision(store, id, "value", decision, { key, text: text.slice(0, 500), ...(value ? { number: value.number, unit: value.unit, ...(value.written ? { written: true } : {}) } : {}) }, account);
      }
    },
    answers: (note) => (ai().on && !ai().sealed ? answerStore(account, note ? store.serverId(note) : null) : null),
    // The day and time were read on the device, so the title, which may be
    // from an encrypted note, is not sent to be parsed.
    async more(kind, f, refs, onCreated) {
      const pageId = page.pageId();
      if (kind === "task") {
        const { taskEditor } = await import("./task_editor");
        void taskEditor(store, { patch: { title: f.title ?? "", page_id: pageId, due_on: f.due_on || null, scheduled_at: f.scheduled_at ? fromStamp(f.scheduled_at).toISOString() : null, ...(refs.length ? { record_refs: refs } : {}) }, parseTitle: false, onCreated: made(onCreated) });
        return;
      }
      const { eventEditor } = await import("./calendar");
      const start = f.starts_at ? fromStamp(f.starts_at, eventStart(store)) : undefined;
      const end = f.ends_at ? fromStamp(f.ends_at, eventStart(store)) : start && new Date(start.getTime() + 3600000);
      void eventEditor(store, { title: f.title ?? "", parseTitle: false, start, end, recordRefs: [...(pageId ? [coreRef("note", pageId)] : []), ...refs], onCreated: made(onCreated) });
    },
    make: (kind, fields, refs) => makeRecord(store, kind, fields, page.pageId(), refs),
    madeHere: () => notAdded(madeHere()),
    madeNow: () => notAdded(readMade()),
    captures,
    openTask: (title) => { const twin = openTwin(store, title); return twin ? { type: "task", id: twin.id } : null; },
    live(m) {
      const task = m.type === "task" ? store.tasks.get(store.serverId(m.id)) : undefined;
      return task ? !isClosed(task) : !!currentFields(store, m);
    },
    records() {
      const events = store.cachedEvents().filter((e) => !e.locked).map((e) => ({ id: e.id, kind: "event" as const, title: e.title, start: localStamp(e.starts_at), end: localStamp(e.ends_at) }));
      const tasks = [...store.tasks.values()].filter((t) => !isClosed(t) && !t.completed_at).map((t) => ({ id: t.id, kind: "task" as const, title: t.title, ...(t.due_on ? { due: t.due_on } : t.scheduled_at ? { due: localStamp(t.scheduled_at).slice(0, 10) } : {}) }));
      return [...events, ...tasks];
    },
    addRefs: (r, refs) => addRefs(store, r, refs),
    removeRefs: (r, refs) => removeRefs(store, r, refs),
    linkSaved(pageId, words, markdown) {
      const body = store.pages.get(pageId)?.body ?? "";
      const at = words ? body.indexOf(words) : -1;
      if (at < 0 || body.indexOf(words, at + 1) >= 0) return false;
      void store.updatePage(pageId, { body: body.slice(0, at) + markdown + body.slice(at + words.length) });
      return true;
    },
    remove: (m) => removeMade(store, m),
    takeBack: (m, w) => takeBack(store, m, w),
    editedSince: (m) => (m.type === "task" ? taskEditedSince(store, m.id) : () => false),
    settled: (m) => new Promise((done) => {
      const sent = () => { const id = store.serverId(m.id); return isLocal(id) ? null : id; };
      if (sent()) { done(sent()); return; }
      const timer = setTimeout(() => { stop(); done(null); }, SETTLE_MS);
      const stop = store.subscribe(() => {
        const id = sent();
        if (id) { stop(); clearTimeout(timer); done(id); }
      });
    }),
    current: (m) => currentFields(store, m),
    update: (m, patch) => updateMade(store, m, patch),
    note: noteRef,
    createNote: (title) => noteRef(title) ?? { id: store.createPage(title, "").id, title },
    get person() {
      const claim = peopleClaim(store);
      const host = hostFor(store);
      if (!claim || !host?.canCreateReference(claim)) return null;
      const collection = collectionLabel(claim.collection);
      return {
        collection,
        details: (fields: AiSuggestion["fields"]): PersonDetails => {
          // The words of an encrypted note stay out of a plain record.
          if (sealed() && !keysFor(store).encrypted(claim.extensionId, claim.collection)) return {};
          const { birthday, contacts, job } = fields as PersonDetails;
          return host.referenceFields(claim, { birthday, contacts, job });
        },
        add: async (name: string, details: PersonDetails) => {
          const row = await host.createReference(claim, name, { ...details });
          const saved = await savedName(store, claim);
          return row ? entryRef({ extensionId: claim.extensionId, recordId: row.id, name, prefix: claim.prefix, saved: saved ?? undefined, collection, person: true }) : null;
        }
      };
    },
    accepted,
    context,
    anyway,
    fetchRates: () => store.api.rates(),
    hint() {
      const note = page.note?.();
      if (!note) return null;
      // An encrypted note's title and tags stay on the device; its
      // paragraphs go only under the opt-in.
      const open = !ai().sealed;
      const title = open ? note.title.trim().slice(0, 200) : "";
      const tags = open ? derivedFields(note.body).tags.slice(0, 20).map((t) => t.slice(0, 60)) : [];
      const found = anyway() ? null : context().kind;
      const kind = found ? KINDS[found].label : null;
      return title || tags.length || kind ? { ...(title ? { title } : {}), ...(tags.length ? { tags } : {}), ...(kind ? { kind } : {}) } : null;
    },
    get ask() {
      const model = ai();
      const id = page.pageId();
      if (!watched().aiEnabled || (model.sealed && !model.on) || !id || isLocal(store.serverId(id))) return null;
      return (question: string, text: string) => {
        void askAbout(store, id, text, question).then((kept) => { if (!kept) notice({ text: `A note keeps at most ${COMMENT_LIMIT} answers. Dismiss one first.` }); });
      };
    },
    comments: () => noteComments(store, page.pageId()),
    dismissComment: (id) => { const p = page.pageId(); if (p) dismissComment(store, p, id); },
    checks: () => ai().on && checksOn(),
    dismissCheck(key, text) {
      const id = page.pageId();
      if (id) recordDecision(store, id, "check", "dismissed", { key, text: text.slice(0, 500) }, account);
      if (!moved()) countDismissal(store, "check");
    },
    restore(kind, key) {
      const id = page.pageId();
      const row = id && noteDecisions(store, id)().find((d) => d.kind === kind && d.decision === "dismissed" && d.data?.key === key);
      if (row) forgetDecision(store, id, row);
      if (!moved()) countDismissal(store, kind, true);
    },
    related(term) {
      const found = store.localSearch(term);
      const self = page.pageId();
      return [
        ...found.pages.filter((p) => p.id !== self).map((p) => ({ label: noteTitle(p), open: () => page.open({ wiki: p.title }) })),
        ...found.tasks.map((t) => ({ label: t.title, open: () => nav.task(t.id) }))
      ].slice(0, RELATED_LIMIT);
    }
  };
}

// `card`: the kind of record the action opens the card for. `same` links
// to the record the card already offers. `slot` puts it beside the
// primary action ("dismiss") or behind "More options" ("more"). `to`: the
// record or note a link goes to, which the card names when the link is its
// only action.
interface Action { label: string; run: () => void; card?: CardKind; batch?: true; same?: true; slot?: "dismiss" | "more"; to?: LinkTarget }
// `collection`: of a record; a note has none.
interface LinkTarget { name: string; collection?: string }
const linkAction = (to: LinkTarget, run: () => void): Action => ({ label: `Link to ${to.name} (${to.collection ?? "Note"})`, to, run });
interface Group { head: string; icon?: Component<LucideProps>; notes?: string[] | undefined; actions: Action[] }
// `dock`: where the card stands in the margin beside its line, when the
// pane has room for it.
// `sheet`: shown along the bottom of a phone-sized window.
// `keys`: the proposals of a line with several, which the card lists.
interface Open { key: string; keys?: string[]; below: number; above: number; left: number; dock: { top: number; left: number; width: number } | null; sheet: boolean }

// A margin row: the suggestion `key` beside its line, `top` from the top
// of the page column.
interface Row { key: string; from: number; to: number; label: string; kind: string; top: number }

// The dot beside a paragraph with suggestions or put-away lines: their keys
// and what each does, and the middle of the paragraph's first line from the
// top of the page column. `ai` when one is the AI's. `id` stays the
// paragraph's while anything it holds does.
interface Dot { id: number; keys: string[]; labels: string[]; blocks: Block[]; ai: boolean; outdated: boolean; y: number }
// Dots closer than this are on one line of text.
const SAME_LINE = 12;
// The width of a dot's button (mark-dot.css).
const DOT_BUTTON = 24;
// The open key of the list of a paragraph's suggestions.
const LINE = "line|";
// Suggestions of the device kept for Needs you from one note.
const ASK_LOCAL = 5;
// From ROWS_AT the card docks beside its line, filling the margin up to
// DOCK_WIDTH and keeping DOCK_EDGE clear (suggestionLane places the rows).
const DOCK_EDGE = 16;
const DOCK_WIDTH = 256;
const ROW_HEIGHT = 28;
// The height of a dot's preview with one suggestion (.sg-preview).
const PREVIEW_LINE = 28;
const SHEET_BELOW = 640;

// An AI proposal on screen, or an accepted one whose words changed since.
// `link`: the record it would link the words to rather than make a new one.
type Placed =
  | { type: "ai"; item: AiShown; link: string | null }
  | { type: "outdated"; item: AiShown; entry: Accepted; patch: Fields };

// A record made or words linked, with an Undo after the last word of its
// paragraph for UNDO_MS. Then what the person did goes, and what Auto did
// stays behind the paragraph's dot (`put`) until the note closes. An edit of
// the paragraph moves either behind the dot at once (`moved`). `due`: its
// time is over. `cut`: its task's link went other than by an editor undo. `block` is the paragraph's index, -1 while it isn't in the
// note, and `was` its text when last seen. `kind` is counted as kept or
// undone; null when the person did it and it was counted then. `linked` is
// the record a link went to and the entries it then linked, which undo takes
// back. Records Auto made share one line: those under one lead-in or heading
// (`lead`), else those from one checklist (`list`, its first line), else
// those made in one frame (`pass`).
interface Auto { key: string; kind: PolicyKind | null; block: number; was: string; made: Made | null; written?: Fields | null; edited?: () => boolean; cut?: boolean; link: { markdown: string; text: string; was?: Replaced | undefined } | null; linked?: { record: AiCandidate; refs: string[] }; text: string; title: string; undone?: boolean; due?: boolean; put?: boolean; moved?: boolean; kept?: boolean; lead?: number | null; list?: number | null; pass?: number; restore?: () => void; off?: OffOffer | null | undefined }
type Undoable = Pick<Auto, "link" | "linked">;
const madeLinkedTask = (a: Auto) => a.made?.type === "task" && !!a.link;
const shareKey = (a: Auto) => (a.moved ? null : a.lead != null ? `lead|${a.lead}` : a.list != null ? `list|${a.list}` : a.pass != null ? `pass|${a.pass}` : null);

// Text beside a paragraph's last word, such as "checking…" or "Added
// automatically Undo", where that line has room: it takes none in the text.
// Without room, or once `hidden`, the ones with an action go behind the
// paragraph's dot under `label`. `offer`: a second action. `fades`: hidden
// shortly after it shows.
interface LineNote { from: number; at: number; key: string; text: string; label: string; icon: string; action?: string; offer?: { key: string; label: string }; title?: string; fades?: boolean; hidden?: boolean }
const lineId = (l: LineNote) => `${l.key} ${l.text} ${l.action ?? ""} ${l.offer?.key ?? ""} ${l.title ?? ""}`;
// A dot's key of a line behind it.
const ENTRY = "entry|";
const holdsLink = (b: Block, markdown: string) => {
  const href = /\]\(([^)]*)\)$/.exec(markdown)?.[1];
  return b.text.includes(markdown) || (!!href && !!b.linked?.some((l) => l.href === href));
};
const MADE_PLACE: Record<Made["type"], string> = { task: "Lists", event: "Calendar", note: "Notes", person: "People" };

interface Dismissal { kind: PolicyKind | "check"; of: { key: string; text: string; about?: SuggestionSubject } }

// "Dismissed", "Dismissed 3 suggestions, Sam in all notes". Only a person
// not in People is dismissed in every note.
function dismissedText(list: Dismissal[]) {
  const people = list.flatMap((d) => (d.kind === "person" && !d.of.about?.record ? d.of.about?.names?.slice(0, 1) ?? [] : []));
  if (list.length === 1) return people.length ? "Dismissed in all notes" : "Dismissed";
  const everywhere = people.length ? `, ${people.length === 1 ? people[0] : `${people.length} people`} in all notes` : "";
  return `Dismissed ${list.length} suggestions${everywhere}`;
}

// "Added 3 tasks", "Added 2 tasks and 1 event".
function addedText(entries: Auto[]) {
  const n = (kind: string) => entries.filter((a) => a.made?.type === kind).length;
  const parts = [[n("task"), "task"], [n("event"), "event"]].filter(([c]) => c).map(([c, w]) => `${c} ${w}${c === 1 ? "" : "s"}`);
  return `Added ${parts.join(" and ")}`;
}

export type CardKind = "task" | "event";
type DateRef = Extract<SuggestionRef, { kind: "date" }>;
interface Same { record: AiCandidate; p: number }
// The days and times of each block, and those the words don't say have been.
type DaysRead = Map<Block, { all: DatePhrase[]; ahead?: DatePhrase[] }>;

// The small card a task or event is made from.
interface Card {
  kind: CardKind;
  title: string;
  // The title when the card opened.
  first: string;
  // "YYYY-MM-DD" or "YYYY-MM-DDTHH:MM"; "" is a blank to fill.
  when: string;
  // The day in `when` as the card opened, which the words name.
  day: string;
  end: string;
  // The time the words give without a day, put on the day that is picked.
  at?: AiShown["at"];
  editing: boolean;
  who: { name: string; ref: string }[];
  // A task of this title was open already when the card opened.
  twin: boolean;
  same: Same | null;
  linkFirst: boolean;
  // The words the card is about, read again before they are linked.
  from: number;
  to: number;
  text: string;
  done: (made: Made) => void;
  linked: () => void;
}

// "tomorrow", else the weekday and the whole date: "Tue 29 Dec".
function dayInFull(ymd: string) {
  const today = workspaceToday();
  const near = fmtDay(ymd, today);
  if (/^[a-z]/.test(near)) return near;
  return (ymd.slice(0, 4) === today.slice(0, 4) ? fmtDate : fmtFullDate)(localDay(ymd));
}

// Violet for the AI's own suggestions, grey for what the device found.
const dotHue = (ai: boolean) => (ai ? markHue("agent") : "var(--ink-3)");

// "Mon 9 Nov 10:00", or "tomorrow 10:00" close by.
function whenText(stamp: string, format: string) {
  const [day, time] = stamp.split("T");
  const label = fmtDay(day, workspaceToday());
  return time ? `${label} ${timeLabel(time, format)}` : label;
}

// A link to an existing task or event in place of the words. `markdown`:
// `title` holds words cut from the note's Markdown, not plain ones.
function recordLink(r: AiCandidate, markdown: boolean): Link {
  const id = `${r.kind}-${r.id}`;
  return { kind: "reference", markdown: markdown ? referenceOver(r.title, CORE, id) : referenceMarkdown("", r.title, CORE, id), href: referenceHref(CORE, id), label: referenceLabel("", r.title) };
}

const RECORD_HREF = /^aquamarine:aquamarine\/(task|event)-/;

// Whether the words hold a link to a task or event, written as Markdown or
// as a rich editor node.
function linksRecord(item: AiShown) {
  const start = item.from - item.block.from;
  const end = item.to - item.block.from;
  if (/\]\(aquamarine:aquamarine\/(?:task|event)-/.test(item.text)) return true;
  return (item.block.linked ?? []).some((l) => l.at >= start && l.at < end && RECORD_HREF.test(l.href));
}

// A wikilink or Markdown link written in source text; group 1 is the target.
const WRITTEN_LINK = /\[\[[^\]\n]*\]\]|\[[^\]\n]*\]\(([^)\s]*)\)/g;

// `text` with its Markdown links as the words they show.
const labelled = (text: string) => text.replace(/\[([^\]\n]*)\]\([^)\s]*\)/g, "$1");

// The words of `item` without inline code that the editor masks, so that no
// day or pipe in it is read.
const maskedText = ({ block, from, to }: AiShown) => block.text.slice(from - block.from, to - block.from);

// The words in [start, end) of `block`, with its links as the words they
// show.
function shownWords(block: Block, start: number, end: number): string {
  const words = typedText(block);
  let text = "";
  let at = start;
  for (const l of block.linked ?? []) {
    if (l.at < at || l.at >= end) continue;
    text += words.slice(at, l.at) + l.text;
    at = Math.min(l.at + l.size, end);
  }
  return labelled(text + words.slice(at, end));
}

// The links in `block` that hold `text` as part of them.
const linksOver = (block: string, text: string) => [...block.matchAll(WRITTEN_LINK)].filter((m) => m[0].length > text.length && m[0].includes(text));

// Where `text` is in `block` outside those links.
function unlinkedAt(block: string, text: string): number[] {
  const out: number[] = [];
  for (let at = block.indexOf(text); at >= 0; at = block.indexOf(text, at + 1)) out.push(at);
  const links = out.length ? linksOver(block, text) : [];
  return out.filter((at) => !links.some((m) => m.index! <= at && at + text.length <= m.index! + m[0].length));
}

// A link to a collection entry: group 1 is "<extension>/<record id>".
const ENTRY_HREF = /^aquamarine:((?!aquamarine\/)[^/\s]+\/[^\s]+)$/;

// A link written in words, at [start, end) within them, and its target
// ("" when it has none, as a wikilink).
interface Written { start: number; end: number; href: string }

// What an AI suggestion links its words to in place of a new record.
type SameTarget = { record: AiCandidate } | { link: Link };

type Draft = Pick<Card, "kind" | "title" | "when" | "end">;

function cardFields(c: Draft): Fields {
  const title = c.title.trim();
  if (c.kind === "event") return { title, starts_at: c.when, ...(c.end ? { ends_at: c.end } : {}) };
  return { title, due_on: c.when.slice(0, 10), ...(c.when.includes("T") ? { scheduled_at: c.when } : {}) };
}

// The day a task or event with these fields is on.
const fieldsDay = (f: Fields) => (f.starts_at || f.due_on || f.scheduled_at || "").slice(0, 10) || null;

const canAdd = (c: Draft) => !!c.title.trim() && (c.kind === "task" || !!c.when);

// The tasks and events proposed for the lines under one lead-in, accepted
// together.
interface BatchRow extends Draft { item: AiShown }
interface Batch { summary: string; rows: BatchRow[] }

const counted = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// "Create 3 tasks and 1 event for next week".
function batchSummary(rows: Pick<Draft, "kind">[], day: string | null, lead: string) {
  const tasks = rows.filter((r) => r.kind === "task").length;
  const events = rows.length - tasks;
  const what = [tasks ? counted(tasks, "task") : "", events ? counted(events, "event") : ""].filter(Boolean).join(" and ");
  if (day) return `Create ${what} for ${day.replace(/^(?:on|by|due|for)\s+/i, "")}`;
  return lead ? `Create ${what} from ${lead}` : `Create ${what}`;
}

// Matches --sg-width in screens.css.
const MENU_WIDTH = 300;
const MAX_REFS = 3;
const UNDO_MS = 30000;
const SENTENCE_END = /[.!?;:](?:\s|$)/;

const KIND_NAME: Record<string, string> = { note: "Note", person: "Person", tag: "Tag", date: "Date", task: "Task", event: "Event", link: "Link" };

// A task Auto makes from a day the device found, the words its link
// replaces, the people it is with and the lead-in it sits under.
interface LocalAuto { id: string; hold: string; v: Shown; block: Block; title: string; fields: Fields; words: { from: number; to: number; text: string }; who: string[]; lead: number | null; list: number | null }

// "Add event: Dentist, Tue 29 Dec, 09:00", "Add task: Pay rent, due tomorrow".
function planLabel(task: boolean, title: string, day: string | null, time: string | null, format: string) {
  const when = [day ? dayInFull(day) : null, time ? timeLabel(time, format) : null].filter(Boolean).join(", ");
  const missing = task || time ? "" : day ? "no time" : "no day";
  return [`Add ${task ? "task" : "event"}${title ? `: ${title}` : ""}`, when && (task ? `due ${when}` : when), missing].filter(Boolean).join(", ");
}

// What a proposal would do, for its dot and the list of a line's proposals.
// `fields` are its own with the day of the lines above.
function proposalLabel(p: Placed, fields: Fields, src: SuggestSource) {
  const { kind } = p.item.suggestion;
  const name = fields.title || fields.name || p.item.text;
  if (p.type === "outdated") return `Update ${p.entry.made.type}: ${name}`;
  if (p.link) return `Link to ${p.link}`;
  if (kind === "task" || kind === "event") {
    const day = fieldsDay(fields);
    const [on, time] = ((kind === "task" ? fields.scheduled_at : fields.starts_at) ?? "").split("T");
    const label = planLabel(kind === "task", name, day, p.item.at ? p.item.at.time : time && on === day ? time.slice(0, 5) : null, src.timeFormat());
    return p.item.at ? `${label}, no day` : label;
  }
  if (kind !== "note" && kind !== "link") return `Add ${kind}: ${fields.name && kind === "person" ? fields.name : name}`;
  return src.note(name) ? `Link to ${name}` : `Create note: ${name}`;
}

// "3 May · omar@example.org · physics teacher". A birthday without a year
// keeps the month's name in the numeric formats, as People shows it.
function detailsText({ birthday, contacts, job }: PersonDetails, order: DateOrder) {
  const [y, m, d] = (birthday ?? "").replace("--", "0-").split("-").map(Number);
  const day = new Date(y || 2000, m - 1, d);
  return [birthday && (y ? fmtDayLabel(day, "") : fmtDayMonth(day, order === "mdy" ? "month_day" : "day_month")), ...(contacts ?? []).map((c) => c.value), job].filter(Boolean).join(" · ");
}

// The one of `all` that names the person of `item` in full: "Ines B" for
// "Ines", and "Ines Bakker" for both. None when two people have the name.
function longerName(item: AiShown, all: AiShown[]): AiShown | null {
  const words = (x: AiShown) => (x.suggestion.fields.name ?? "").toLowerCase().match(/[\p{L}\p{N}'’-]+/gu) ?? [];
  const starts = (a: string[], b: string[]) => a.length > 0 && a.length <= b.length && a.join(" ") !== b.join(" ") && a.every((w, i) => w === b[i] || (i > 0 && w.length === 1 && b[i].startsWith(w)));
  if (item.suggestion.kind !== "person") return null;
  const own = words(item);
  const longer = all.filter((x) => x.suggestion.kind === "person" && starts(own, words(x)) && (!item.suggestion.same_as || !x.suggestion.same_as || item.suggestion.same_as.id === x.suggestion.same_as.id));
  const full = longer.reduce<AiShown | null>((a, x) => (!a || words(x).join(" ").length > words(a).join(" ").length ? x : a), null);
  return full && longer.every((x) => x === full || words(x).join(" ") === words(full).join(" ") || starts(words(x), words(full))) ? full : null;
}

// Whether `title` is the open note's own title or alias.
const ownTitle = (src: SuggestSource, title: string) => src.self().some((s) => s.toLowerCase() === title.trim().toLowerCase());

// Fields an Auto record needs; without one it is only suggested.
function complete(s: AiSuggestion, src: SuggestSource) {
  const f = s.fields;
  if (s.kind === "note" && ownTitle(src, f.title ?? "")) return false;
  if (s.kind === "event") return !!f.title && !!f.starts_at;
  // Never a new person while someone in People may be them.
  if (s.kind === "person") return !!f.name && !!src.person && !peopleNamed(src.known().records, f.name).length && !src.known().records.some((r) => entryId(r) === s.same_as?.id);
  if (s.kind === "link") return !!f.title && !!src.note(f.title);
  return !!f.title;
}

// Two letters tell the weekdays apart, typos included ("Satruday", "Thurs").
const WEEKDAY_STARTS = ["su", "mo", "tu", "we", "th", "fr", "sa"];

// A weekday and a date in `text` that disagree ("Friday" in "on Friday 19
// Dec", a Saturday): the word as written, the date, and the day with that
// weekday nearest the date (Friday 18 Dec), the two readings a card offers.
export function weekdayReadings(text: string, order: DateOrder) {
  const p = datePhrases(text, workspaceToday(), order).find((p) => p.weekday_differs && p.date);
  const word = p && text.slice(p.from, p.to).match(/[A-Za-z]+/g)?.find((w) => !/^(?:on|next|nxt|this|by|due|before|b4|until|till)$/i.test(w));
  const want = word ? WEEKDAY_STARTS.indexOf(word.slice(0, 2).toLowerCase()) : -1;
  if (!p?.date || !word || want < 0) return null;
  const at = new Date(`${p.date}T00:00:00Z`);
  const ahead = (want - at.getUTCDay() + 7) % 7;
  at.setUTCDate(at.getUTCDate() + (ahead > 3 ? ahead - 7 : ahead));
  return { word, date: p.date, weekdayDate: at.toISOString().slice(0, 10) };
}

const fieldName = (f: string) => f.replace("_at", "").replace("_on", "").replace("_", " ");
const shownValue = (v: string | undefined) => (v ? v.replace("T", " ") : BLANK);

// The suggestions' tracker, dots and menu for one editor. The editor installs
// `hooks` in its plugin and hands keys to `key` before its own.
const NUMBER_LOCALE = deviceLocale();

export function noteSuggestions(source: () => SuggestSource | null, edit: SuggestEdit) {
  const vocab = createMemo(() => {
    const s = source();
    return new Vocabulary(s?.on() ? s.known() : { notes: [], records: [], tags: [] }, s?.self() ?? []);
  });
  const tracker = new SuggestionTracker(vocab, { today: () => workspaceToday(), anchor: () => source()?.anchor() ?? null, dateOrder: () => source()?.dateOrder() ?? null });
  const ai = new AiSuggester({
    request: (body) => source()!.request(body),
    allowed: () => {
      const s = source();
      const model = s?.ai();
      if (!s || !model?.on || POLICY_KINDS.every((k) => k === "file" || s.autonomy()[k] === "off")) return null;
      return { allowSealed: model.sealed };
    },
    pageId: () => source()?.pageId() ?? null,
    anchor: () => source()?.anchor() ?? null,
    note: () => source()?.hint() ?? null,
    answers: (note) => source()?.answers(note) ?? null,
    checks: () => source()?.checks() ?? false,
    // Titles of an encrypted workspace's records stay on the device; there
    // "same as" is the device's guess alone.
    candidates: (blocks) => {
      const s = source();
      if (!s || s.ai().sealed) return [];
      const inside = (v: Shown) => blocks.some((b) => v.from >= b.from && v.to <= b.from + b.text.length);
      const days = base.visible.filter((v) => v.kind === "date" && inside(v)).map((v) => (v.refs[0] as DateRef).date).filter((d): d is string => !!d);
      const text = blocks.map(typedText).join("\n");
      // Entries of an encrypted collection (those with a saved name) stay
      // on the device.
      const entries: AiEntryCandidate[] = s.known().records
        .filter((r) => !r.saved && entryId(r).length <= 100 && r.name.length <= 200 && r.collection.length <= 60 && [r.name, ...(r.aliases ?? [])].some((n) => namedIn(text, n)))
        .slice(0, MAX_ENTRY_CANDIDATES)
        .map((r) => ({ id: entryId(r), kind: r.person ? "person" : "record", title: r.name, collection: r.collection }));
      return [...entries, ...pickCandidates(s.records(), days, text).slice(0, MAX_CANDIDATES - entries.length)];
    },
    changed: () => {
      const page = source()?.pageId();
      if (page && aiNoteKinds().get(page) !== ai.noteKind) setAiNoteKinds((m) => new Map(m).set(page, ai.noteKind));
      edit.refresh();
    }
  });
  onCleanup(() => ai.dispose());
  // Set when the editor closes; a record made before that may settle after.
  let closed = false;
  onCleanup(() => { closed = true; });

  // Values per line, for a note whose frontmatter asks for them.
  const estimates = new ValueSuggester({
    request: (body) => source()!.request(body),
    allowed: () => {
      const model = source()?.ai();
      return model?.on ? { allowSealed: model.sealed } : null;
    },
    pageId: () => source()?.pageId() ?? null,
    changed: () => edit.refresh()
  });
  onCleanup(() => estimates.stop());
  // The values placed in the last frame by key, for their card.
  let valuesShown = new Map<string, ValueShown>();
  const rememberScope = (spec: ValuesSpec): RememberScope => ({ account: source()?.values?.account() ?? "", spec, sealed: source()?.ai().sealed ?? true });
  const aiLines: AiLines = {
    values(blocks, skip, typing) {
      const out = new Map<number, AiLineValue>();
      valuesShown = new Map();
      const s = source();
      const spec = s?.values?.spec();
      if (!s?.values || !spec || !s.ai().on) {
        estimates.stop();
        return out;
      }
      const decided = s.values.decided();
      const scope = rememberScope(spec);
      const ask: ValueLine[] = [];
      for (const line of valueLines(blocks)) {
        if (!line || skip.has(line.block)) continue;
        const d = decided.get(line.key);
        if (d?.decision === "dismissed") continue;
        let value: AiLineValue | null = null;
        const kept = d && d.number != null && d.unit ? { number: d.number, unit: d.unit } : rememberedValue(scope, line.text);
        if (kept) value = { key: line.key, ...kept, confirmed: true, written: d?.written };
        else {
          const guess = estimates.value(spec, line);
          if (guess) value = { key: line.key, ...guess, confirmed: false };
          else if (guess === undefined) ask.push(line);
        }
        if (!value) continue;
        out.set(line.block, value);
        valuesShown.set(line.key, { line, block: blocks[line.block], value });
      }
      estimates.want(spec, ask, typing);
      return out;
    },
    open(key) {
      const shown = valuesShown.get(key);
      if (!shown) return;
      setCard(null);
      setBatch(null);
      setOpen({ key: VALUE + key, ...placeAt(anchorOf(shown.block.from + shown.block.text.length)) });
    }
  };

  let latest: Result = { visible: [] };
  // The tracker's matches before the settings filter them, and the blocks
  // they are in.
  let base: Result = { visible: [] };
  let blocks: Block[] = [];
  let places: Place[] = [];
  let lastCaret: { pageId: string | null; at: number } | null = null;
  let todoMap = new Map<number, number>();
  // Read once per frame; null until a frame needs them.
  let frameRecords: AiCandidate[] | null = null;
  // A record named again in its paragraph, or a day or time in its sentence's
  // words, stands for the first one.
  const alias = new Map<string, string>();
  const matchAt = (key: string) => latest.visible.find((v) => v.key === key);
  const lineOf = (key: string) => (key.startsWith(ENTRY) ? lineNotes.find((l) => ENTRY + l.key === key) : undefined);
  const placed = new Map<string, Placed>();
  // What is dismissed in a note not yet saved, newest first; the note takes
  // it over once it has an id.
  let dismissed: SuggestionDecision[] = [];
  const keepDismissed = (kind: SuggestionDecision["kind"], data: NonNullable<SuggestionDecision["data"]>) => {
    if (!source()?.pageId()) dismissed = [{ id: data.key, kind, decision: "dismissed", data, created_at: "" }, ...dismissed];
  };
  createEffect(on(() => source()?.pageId() ?? null, (id) => {
    if (!id || !dismissed.length) return;
    const rows = dismissed;
    dismissed = [];
    source()!.saved(rows);
  }, { defer: true }));
  // The mistakes underlined in the last frame, by key.
  const checksShown = new Map<string, CheckShown>();
  const aiQuote = (item: AiShown) => `ai|${item.suggestion.kind}|${item.text.toLowerCase()}`;
  const localQuote = (v: Shown) => `local|${v.kind}|${v.text.toLowerCase()}`;
  // What each proposes, as a dismissal of it is kept and looked up.
  const aiSubject = (item: AiShown, s: SuggestSource): SuggestionSubject => {
    const { kind, fields, same_as } = item.suggestion;
    if (kind === "task" || kind === "event") return planSubject(fields, typedText(item.block), item.from - item.block.from, item.to - item.block.from);
    const [entry] = entriesFor(s, item.suggestion);
    return { names: [fields.name || fields.title || item.text], record: same_as?.id ?? (entry ? entryId(entry) : null) };
  };
  const localSubject = (v: Shown): SuggestionSubject => {
    if (v.kind === "date") {
      const { date, time } = v.refs[0] as DateRef;
      const block = blockAt(v.from);
      const at = date ? `${date}${time ? `T${time}` : ""}` : time ? `T${time}` : "";
      return block ? planSubject({ title: localTitle(v.from, v.to), due_on: at }, typedText(block), v.from - block.from, v.to - block.from) : {};
    }
    const id = (r: SuggestionRef) => (r.kind === "record" ? entryId(r) : r.kind === "note" ? r.id : r.kind === "tag" ? `#${r.name}` : null);
    return {
      names: [...new Set([v.text, ...v.refs.map((r) => (r.kind === "note" ? r.title : r.kind === "record" || r.kind === "tag" ? r.name : v.text))])],
      record: v.refs.length === 1 ? id(v.refs[0]) : null
    };
  };
  const applied = new Set<string>();
  // What a suggestion's card or menu was opened on, by kind and sentence: the
  // person decides on it, so Auto leaves it alone. A match's own key won't
  // do: it counts the same words from the top of the note.
  const held = new Set<string>();
  const holdKey = (kind: PolicyKind, { from, to }: { from: number; to: number }) => {
    const block = blockAt(from);
    if (!block) return "";
    const [start, end] = sentenceBounds(block.text, from - block.from, to - block.from);
    return `${kind === "event" ? "task" : kind}|${typedText(block).slice(start, end)}`;
  };
  const hold = (key: string) => {
    const v = latest.visible.find((x) => x.key === key);
    const item = placed.get(key)?.item;
    if (v) held.add(holdKey(localKind(v, blockAt(v.from), blocks, places), v));
    else if (item) held.add(holdKey(item.suggestion.kind, item));
  };
  // The words records are being made from, until they are linked.
  const making = new Set<{ kind: string; text: string }>();
  // A task and an event are two readings of the same words.
  const madeKind = (kind: AiSuggestion["kind"]) => (kind === "event" ? "task" : kind);
  // Set while text from outside this editor is loaded.
  let arriving = false;
  let autos: Auto[] = [];
  // Tasks the person added whose Undo line has gone: the editor's own undo can
  // still take their links out.
  let past: Auto[] = [];
  // The note `autos` are of, and how many blocks it had in the last frame.
  let autosOf: string | null = null;
  let blockCount = 0;
  let lineNotes: LineNote[] = [];
  // The lines behind a dot, as last measured.
  let behind: LineNote[] = [];
  let passes = 0;
  let writing = false;
  // Paragraphs as the note opened: Auto leaves their days alone.
  let opened: Set<string> | null = null;
  // Paragraphs as they read after an Undo: Auto makes nothing more there.
  const declined = new Set<string>();
  // Lines as they were pasted: only a checkbox counts as written, so Auto
  // leaves the others alone until they are edited.
  const pasted = new Set<string>();
  let done = 0;
  // The Ask-tier suggestions on screen in the last frame, kept for Needs you
  // when the note closes, the editor moves to another note or the window
  // goes. `keep` is taken from the source then: by the time the editor's
  // cleanup runs, the source may be gone.
  let asking: { pageId: string | null; items: AskItem[]; keep?: SuggestSource["askLater"] } = { pageId: null, items: [] };
  const keepAsking = () => {
    if (asking.keep && asking.pageId) asking.keep(asking.pageId, asking.items);
    asking = { pageId: null, items: [] };
  };
  onCleanup(keepAsking);
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", keepAsking);
    onCleanup(() => window.removeEventListener("pagehide", keepAsking));
  }
  // The trust offer on a done line: the line's key and the kind accepted.
  let offering: { key: string; kind: PolicyKind } | null = null;
  // When each done line was added, and the kind of the accept it is for.
  const doneAt = new Map<string, number>();
  const doneKind = new Map<string, Accept>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  onCleanup(() => timers.forEach(clearTimeout));
  const [open, setOpen] = createSignal<Open | null>(null);
  const [index, setIndex] = createSignal(0);
  // Whether the arrow keys moved the highlight since the menu opened.
  const [keyed, setKeyed] = signalPer(open, false);
  const [related, setRelated] = createSignal<string | null>(null);
  const [question, setQuestion] = createSignal("");
  const [card, setCard] = createSignal<Card | null>(null);
  const patchCard = (patch: Partial<Card>) => setCard((c) => (c ? { ...c, ...patch } : c));
  const [batch, setBatch] = createSignal<Batch | null>(null);
  const [skipped, setSkipped] = createSignal(new Set<BatchRow>());
  // Why a card closed on its own, for a screen reader.
  const [told, setTold] = createSignal("");
  // What Auto added or the person dismissed last, for a screen reader.
  const [added, setAdded] = createSignal("");
  // The AI's new tasks and events shown in this frame, by the lead-in or
  // heading their lines sit under.
  const batches = new Map<number, AiShown[]>();
  // The dot that opened the card from the keyboard, which Escape returns to.
  let returnTo: HTMLElement | null = null;
  const closeMenu = () => {
    returnTo = null;
    setOpen(null);
    setCard(null);
    setBatch(null);
  };
  // A press outside the card closes it. A dot closes its own.
  createEffect(on(() => open() != null, (on) => {
    if (!on) return;
    const outside = (e: PointerEvent) => {
      const to = e.target as Element | null;
      if (!menuEl?.contains(to) && !to?.closest?.(".sg-dots")) closeMenu();
    };
    document.addEventListener("pointerdown", outside, true);
    onCleanup(() => document.removeEventListener("pointerdown", outside, true));
  }));

  // The margin: the page column, where its text ends (from the column's
  // left) and the room from there to the pane's right edge.
  const [hostEl, setHostEl] = createSignal<HTMLElement | null>(null);
  const [geom, setGeom] = createSignal({ left: 0, free: 0 }, { equals: (a, b) => a.left === b.left && a.free === b.free });
  const [rows, setRows] = createSignal<Row[]>([]);
  const [dots, setDots] = createSignal<Dot[]>([]);
  // The dot under the pointer or with the focus.
  const [hot, setHot] = createSignal<number | null>(null);
  // Leaving a dot waits a moment, so the pointer can reach its preview and
  // scroll it.
  let leaving: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(leaving));
  const point = (id: number | null) => { clearTimeout(leaving); setHot(id); };
  const unpoint = () => { clearTimeout(leaving); leaving = setTimeout(() => setHot(null), 150); };
  let dotIds = 0;
  const [lines, setLines] = createSignal<LineNote[]>([]);
  const [spots, setSpots] = createSignal(new Map<string, { left: number; top: number; height: number }>());
  const lineEls = new Map<string, HTMLElement>();
  // The line whose button is pointed at or has the focus.
  const [hotLine, setHotLine] = createSignal<string | null>(null);
  const lane = () => suggestionLane(geom().free);
  const mode = () => lane().mode;
  // The middles of a proposal's dot and of its button past the text. A
  // narrow pane keeps both clear of its edge, or it would scroll sideways.
  const dotAt = createMemo(() => ({ dot: Math.min(MARK_X, geom().free - 8), button: Math.min(MARK_X, geom().free - DOT_BUTTON / 2) }));
  const resized = typeof ResizeObserver === "function" ? new ResizeObserver(() => measureSoon()) : null;
  onCleanup(() => resized?.disconnect());
  let frameId = 0;
  onCleanup(() => cancelAnimationFrame(frameId));
  const measureSoon = () => { cancelAnimationFrame(frameId); frameId = requestAnimationFrame(measure); };

  function measure() {
    const host = edit.host();
    if (host !== hostEl()) {
      resized?.disconnect();
      if (host && resized) { resized.observe(host); resized.observe(host.closest(".main") ?? host.parentElement ?? host); }
      setHostEl(host);
    }
    if (!host || !host.isConnected) { setRows([]); setDots([]); setLines([]); return; }
    const box = host.getBoundingClientRect();
    const left = box.width - (parseFloat(getComputedStyle(host).paddingRight) || 0);
    // Up to the pane's vertical scrollbar, which takes room from its content.
    const pane = host.closest(".main") ?? host.parentElement ?? host;
    const right = pane.getBoundingClientRect().left + pane.clientLeft + pane.clientWidth;
    setGeom({ left, free: Math.floor(right - box.left - left) });
    let last = -Infinity;
    const gap = mode() === "rows" ? ROW_HEIGHT * textScale() + 4 : 12;
    placeLines(box);
    const marks = dotsOf(latest, box.top);
    setDots(marks);
    setRows(rowItems()
      .flatMap((r) => {
        const at = edit.anchor(r.from);
        if (!at) return [];
        // A narrow margin has room for one dot on a line: the suggestions'. A
        // mistake's words still open its card.
        const crowded = mode() === "dots" && r.kind !== "answer" && at.height > 0 && marks.some((d) => Math.abs(d.y - middle(at, box.top)) < SAME_LINE);
        return crowded ? [] : [{ ...r, top: at.top - box.top }];
      })
      .sort((a, b) => a.top - b.top)
      .map((r) => { const top = Math.max(r.top, last + gap); last = top; return { ...r, top }; }));
  }

  // Draws the lines, then stands each after its paragraph's last word where
  // it has room.
  function placeLines(box: DOMRect) {
    const all = lineNotes;
    setLines(all.filter((l) => !l.hidden));
    const next = new Map<string, { left: number; top: number; height: number }>();
    const used = new Map<number, number>();
    behind = all.filter((l) => l.hidden);
    for (const l of lines()) {
      const width = lineEls.get(lineId(l))?.offsetWidth;
      const el = edit.block(l.at);
      const start = edit.anchor(l.from);
      const end = edit.anchor(l.at);
      // Not drawn, such as a paragraph far below the window.
      if (!width || !el || !start || !end?.height) continue;
      const spot = afterText(el, start, end, width, used.get(l.at));
      if (!spot) { if (l.action) behind.push(l); continue; }
      next.set(lineId(l), { left: spot.left - box.left, top: spot.top - box.top, height: spot.height });
      used.set(l.at, (used.get(l.at) ?? 0) + width + 12);
    }
    setSpots(next);
  }

  // Typed text may run under the line after its paragraph's last word before
  // the next frame moves it.
  function clearTyped() {
    const at = document.getSelection()?.anchorNode;
    if (!at || !spots().size) return;
    const over = lines().filter((l) => spots().has(lineId(l)) && edit.block(l.at)?.contains(at));
    if (over.length) setSpots((m) => { const next = new Map(m); for (const l of over) next.delete(lineId(l)); return next; });
  }
  createEffect(on(hostEl, (host) => {
    host?.addEventListener("input", clearTyped);
    onCleanup(() => host?.removeEventListener("input", clearTyped));
  }));

  const middle = (at: DOMRect, top: number) => at.top + at.height / 2 - top;
  // Where a card about `pos` opens: at the page column when its line isn't drawn.
  const anchorOf = (pos: number): Anchor => edit.anchor(pos) ?? (edit.host() ?? document.body).getBoundingClientRect();
  // Where a card about a whole paragraph opens: under its last line and
  // toward its dot, so it covers none of the words it is about.
  function around(blocks: Block[]): Anchor {
    const first = anchorOf(blocks[0].from);
    const ends = blocks.map((b) => anchorOf(b.from + b.text.length).bottom);
    return { top: first.top, bottom: Math.max(first.bottom, ...ends), left: (hostEl()?.getBoundingClientRect().left ?? 0) + geom().left - MENU_WIDTH };
  }

  // What the suggestion `key` would do, for its dot and the paragraph's list.
  function labelOf(key: string, src: SuggestSource): string {
    const line = lineOf(key);
    if (line) return line.label;
    const p = placed.get(key);
    if (p) return proposalLabel(p, taskFields(p.item), src);
    const v = matchAt(key);
    if (!v) return "";
    const ref = v.refs[0];
    if (ref.kind !== "date") return ref.kind === "tag" ? `Tag #${ref.name}` : `Link ${v.refs.length > 1 ? v.text : ref.kind === "note" ? ref.title : ref.name}`;
    const block = blockAt(v.from);
    const task = localKind(v, block, blocks, places) === "task";
    return planLabel(task, localTitle(v.from, v.to), ref.date ?? null, ref.time ?? null, src.timeFormat());
  }

  // One dot for each paragraph with suggestions, in the order of the text.
  // `top` is the page column's. Table cells side by side are blocks of one
  // line and share one.
  function dotsOf(r: Result, top: number): Dot[] {
    const src = source();
    if (!src) return [];
    const found = [
      ...behind.map((l) => ({ key: ENTRY + l.key, from: l.from, block: blockAt(l.from), p: null })),
      ...r.visible.filter((v) => !alias.has(v.key)).map((v) => ({ key: v.key, from: v.from, block: blockAt(v.from), p: null })),
      ...[...new Set((r.extra ?? []).map((x) => x.key))].flatMap((key) => { const p = placed.get(key); return p ? [{ key, from: p.item.from, block: p.item.block, p }] : []; })
    ].sort((a, b) => a.from - b.from);
    const byBlock = new Map<Block, typeof found>();
    for (const f of found) if (f.block) byBlock.set(f.block, [...(byBlock.get(f.block) ?? []), f]);
    const out: Omit<Dot, "id">[] = [];
    for (const [block, here] of byBlock) {
      const at = edit.anchor(block.from);
      if (!at) continue;
      const y = middle(at, top);
      const offers = here.filter((f) => !f.key.startsWith(ENTRY));
      const dot = { keys: here.map((f) => f.key), labels: here.map((f) => labelOf(f.key, src)), blocks: [block], ai: here.some((f) => f.p), outdated: offers.length > 0 && offers.every((f) => f.p?.type === "outdated"), y };
      const beside = at.height > 0 ? out.find((d) => Math.abs(d.y - y) < SAME_LINE) : undefined;
      if (!beside) { out.push(dot); continue; }
      beside.keys.push(...dot.keys);
      beside.labels.push(...dot.labels);
      beside.blocks.push(block);
      beside.ai ||= dot.ai;
      beside.outdated &&= dot.outdated;
    }
    const before = untrack(dots);
    const ids = new Map(before.flatMap((d) => d.keys.map((k) => [k, d.id] as const)));
    const used = new Set<number>();
    return out.map((d) => {
      const was = d.keys.map((k) => ids.get(k)).find((id) => id != null && !used.has(id)) ?? ++dotIds;
      used.add(was);
      return { ...d, id: was };
    });
  }

  function dotLabel(d: Dot) {
    const lines = d.labels.filter((_, i) => d.keys[i].startsWith(ENTRY));
    const rest = d.labels.filter((_, i) => !d.keys[i].startsWith(ENTRY));
    return [...lines, ...(rest.length > 1 ? [`${rest.length} suggestions: ${rest.join("; ")}`] : rest)].join("; ");
  }
  const hotDot = () => dots().find((d) => d.id === hot());

  // What the dot pointed at holds, one line for each: in the margin beside
  // it, else under its paragraph. An open card says it already.
  const preview = createMemo(() => {
    const d = hotDot();
    const host = hostEl();
    if (!d || !host || open()) return null;
    if (mode() === "rows") return { labels: d.labels, top: d.y - PREVIEW_LINE * textScale() / 2, left: geom().left + DOCK_LEFT, width: Math.min(DOCK_WIDTH, geom().free - DOCK_LEFT - DOCK_EDGE), below: false };
    const top = host.getBoundingClientRect().top;
    const ends = d.blocks.flatMap((b) => { const at = edit.anchor(b.from + b.text.length); return at ? [at.bottom - top] : []; });
    return { labels: d.labels, top: Math.max(d.y, ...ends) + 4, left: 0, width: geom().left, below: true };
  });
  createEffect(on(() => !!preview(), (shown) => {
    if (!shown) return;
    const hide = (e: KeyboardEvent) => { if (e.key === "Escape") point(null); };
    document.addEventListener("keydown", hide, true);
    onCleanup(() => document.removeEventListener("keydown", hide, true));
  }));

  // The words of the suggestions whose dot is pointed at or whose card is
  // open, in the hue of who found them.
  const tints = createMemo<(TintBox & { hue: string })[]>(() => {
    const host = hostEl();
    const o = open();
    const keys = new Set([...(o ? o.keys ?? [o.key] : []), ...(hotDot()?.keys ?? [])]);
    if (!host || !keys.size) return [];
    const box = host.getBoundingClientRect();
    const out: (TintBox & { hue: string })[] = [];
    for (const el of host.querySelectorAll<HTMLElement>("[data-suggest], [data-suggest-extra]")) {
      const { suggest, suggestExtra } = el.dataset;
      const key = suggest ? alias.get(suggest) ?? suggest : suggestExtra!;
      if (!keys.has(key) || (!suggest && !placed.has(key))) continue;
      const hue = dotHue(placed.has(key));
      for (const r of el.getClientRects()) {
        const next = { left: r.left - box.left, top: r.top - box.top, width: r.width, height: r.height, hue };
        // A name inside a longer proposal splits it; the pieces are one tint.
        const last = out.at(-1);
        if (last && last.hue === hue && Math.abs(last.top - next.top) < 1 && Math.abs(last.left + last.width - next.left) < 1) last.width += next.width;
        else out.push(next);
      }
    }
    return out;
  });

  // One row per mistake and kept answer.
  function rowItems(): Omit<Row, "top">[] {
    const out: Omit<Row, "top">[] = [];
    for (const c of checksShown.values()) out.push({ key: c.key, from: c.from, to: c.to, label: c.check.message, kind: "check" });
    // Kept answers beside their words; one whose words are gone, at the end.
    for (const c of source()?.comments() ?? []) {
      const at = c.data ? edit.find(c.data.quote) : null;
      const from = at ?? edit.end();
      out.push({ key: ANSWER + c.id, from, to: from, label: c.data?.question ?? "Answer on a locked note", kind: "answer" });
    }
    return out;
  }

  const answerOpen = () => {
    const key = open()?.key;
    return key?.startsWith(ANSWER) ? source()?.comments().find((c) => ANSWER + c.id === key) ?? null : null;
  };
  createEffect(on(() => source()?.comments(), () => measureSoon()));

  // Docked beside its line when the margin has room, else under `anchor`;
  // along the bottom on a phone.
  function placeAt(anchor: Anchor): Omit<Open, "key"> {
    const sheet = window.innerWidth < SHEET_BELOW;
    const safe = safeEdges();
    const popover = { below: anchor.bottom + 4, above: anchor.top - 4, left: Math.max(8 + safe.left, Math.min(window.innerWidth - MENU_WIDTH - 8 - safe.right, anchor.left)), dock: null, sheet };
    const host = hostEl();
    if (sheet || !host || geom().free < ROWS_AT) return popover;
    const width = Math.min(DOCK_WIDTH, geom().free - DOCK_LEFT - DOCK_EDGE);
    return { ...popover, dock: { top: anchor.top - host.getBoundingClientRect().top, left: geom().left + DOCK_LEFT, width } };
  }

  const anyOn = () => { const s = source(); return !!s && (s.on() || s.ai().on); };
  createEffect(on(vocab, () => edit.refresh(), { defer: true }));
  createEffect(on([sumsOn, currencyRates], () => edit.refresh(), { defer: true }));
  // The note's values setting, or decisions loaded from the server.
  // The decisions and dismissals are read again on every store change, a
  // keystroke included; the memos hold back the refresh until they differ.
  const valuesSpec = createMemo(() => JSON.stringify(source()?.values?.spec() ?? null));
  const decided = createMemo(() => JSON.stringify([...(source()?.values?.decided() ?? [])]));
  const dismissals = createMemo(() => {
    const d = source()?.decisions();
    return d && [...d.note.filter((x) => x.decision === "dismissed"), ...d.people].map((x) => x.id).join(" ");
  });
  createEffect(on([valuesSpec, decided], () => edit.refresh(), { defer: true }));
  createEffect(on(() => source()?.ai().on ?? false, (on) => { if (!on) ai.reset(); edit.refresh(); }, { defer: true }));
  createEffect(on(() => source()?.autonomy(), () => edit.refresh(), { defer: true }));
  createEffect(on(dismissals, () => edit.refresh(), { defer: true }));
  // What is being made refreshes once it is linked (see whileMaking).
  createEffect(on(() => [source()?.madeHere(), source()?.captures()], () => { if (!making.size) edit.refresh(); }, { defer: true }));
  // The note's Suggestions choice and the reading of what kind of note it is.
  const anyway = createMemo(() => source()?.anyway());
  const noteKind = createMemo(() => source()?.context().kind);
  createEffect(on([anyway, noteKind], () => edit.refresh(), { defer: true }));
  // The settings load after the first frame; kept answers wait for them.
  createEffect(on(() => !!source()?.answers(), (kept) => { if (kept) ai.restore(); }, { defer: true }));
  createEffect(on(anyOn, (on) => { if (!on) { tracker.reset(); closeMenu(); } }, { defer: true }));

  function moment(to: number, block: Block, caret: number | null, caretBlock: Block | null): Moment {
    if (block !== caretBlock || caret == null || caret < to) return "settle";
    return SENTENCE_END.test(block.text.slice(to - block.from, caret - block.from)) ? "settle" : "typing";
  }

  function layer(frame: Frame, input: Result): Result {
    base = input;
    // Auto is for the window the text is written in; a second one with the
    // same note open would make each record again.
    if (arriving) {
      const had = new Set(blocks.map((b) => b.text));
      for (const b of frame.blocks) if (!had.has(b.text)) declined.add(b.text);
    }
    blocks = frame.blocks;
    frameRecords = null;
    const s = source();
    if (!s) return input;
    const caret = frame.caret;
    const caretBlock = caret == null ? null : frame.blocks.find((b) => caret >= b.from && caret <= b.from + b.text.length) ?? null;
    const autonomy = s.autonomy();
    const counts = s.counts();
    const { note, people } = s.decisions();
    const decisions = [...dismissed, ...note].filter((d) => d.decision === "dismissed");
    // The note's text without the sentence holding [from, to).
    const others = (from: number, to: number) => () => {
      const own = blockAt(from);
      return frame.blocks.flatMap((b) => {
        const words = typedText(b);
        if (b !== own) return [words];
        const [start, end] = sentenceBounds(b.text, from - b.from, to - b.from);
        return [words.slice(0, start), words.slice(end)];
      });
    };
    const gone = (x: { from: number; to: number }, p: () => Proposed) => (decisions.length + people.length > 0) && isDismissed(decisions, people, p(), others(x.from, x.to));

    const ctx = s.context();
    const today = workspaceToday();
    // The model's word on whether a proposal is the writer's own outranks
    // the device's reading of the note. Questions and cancellations stay
    // quiet even with Always.
    const contextOf = (block: Block | undefined, from: number, owner?: number) => {
      const c = owner != null ? (owner >= OWNER_AT ? 1 : owner) : block ? contextAt(ctx, typedText(block), from - block.from) : ctx.score;
      return s.anyway() && c > 0 && c < 1 ? Math.max(c, OVERRIDDEN) : c;
    };
    const lines = linesRead(s);
    places = noteStructure(frame.blocks);
    todoMap = todoLines(frame.blocks);
    opened ??= new Set(frame.blocks.map((b) => b.text));
    for (const r of frame.pasted ?? []) {
      for (const b of frame.blocks) if (!b.box && b.from >= r.from && b.from + b.text.length <= r.to) pasted.add(b.text);
    }
    const localAutos: LocalAuto[] = [];
    let visible = s.on() ? input.visible.filter((v) => {
      if (gone(v, () => ({ key: localQuote(v), kind: v.kind === "date" ? "task" : "link", text: v.text, about: localSubject(v) }))) return false;
      const block = blockAt(v.from);
      if (v.kind === "date" && block) {
        // A task or event made here can't repeat yet.
        if (isRepeat(block.text, v.from - block.from, v.to - block.from)) return false;
        if (isMaking("task", v.text, block) || datedByLink(s, block, v.from, v.to, v.refs[0] as DateRef)) return false;
        const [start, end] = localWords(block, v.from, v.to);
        const { date, time } = v.refs[0] as DateRef;
        // A link can't cross a table's cells, and a day alone in a cell is
        // about the rest of its row.
        if (block.row && (cellPipes(block.text.slice(start - block.from, end - block.from)).length || daysIn(block).some((d) => !d.made && !localTitle(block.from + d.from, block.from + d.to)))) return false;
        const on = date ?? (time ? s.anchor() ?? today : null);
        if (lines.wasRead(block, v.from, () => ({ texts: [localTitle(v.from, v.to)], day: on, time }))) return false;
        if (madeFrom(s, typedText(block).slice(start - block.from, end - block.from), on)) return false;
      }
      const kind = localKind(v, block, frame.blocks, places);
      const p = kind === "task" && block ? Math.min(taskAt(frame.blocks, places[frame.blocks.indexOf(block)], block, v.from, v.to, !!(v.refs[0] as DateRef).time, daysIn(block)), v.confidence + 0.15) : v.confidence;
      const at = block ? moment(v.to, block, caret, caretBlock) : "settle";
      // A day gone by is a record of what happened, not a plan.
      const day = v.kind === "date" ? (v.refs[0] as DateRef).date : null;
      const context = day && day < today ? 0 : contextOf(block, v.from);
      const d = decide({ kind, p, autonomy: autonomy[kind], moment: at, counts: counts[kind], context });
      // Only on a line that reads as a to-do: a day in a paragraph of prose
      // stays a suggestion.
      if (d === "auto" && kind === "task" && block && saysEnough(block) && todoMap.has(frame.blocks.indexOf(block)) && block !== caretBlock && !opened!.has(block.text) && !declined.has(block.text) && !pasted.has(block.text) && !edit.composing()) {
        const auto = held.has(holdKey(kind, v)) ? null : localAuto(s, v, block, p);
        if (auto) { localAutos.push(auto); return false; }
      }
      if (d !== "hide") return true;
      // A day or time not worth a new record may still be worth linking
      // to one that exists, in the writer's own lines.
      const same = v.kind === "date" && block && context >= QUIET_BELOW ? sameFor(s, block, v.from, v.to, (v.refs[0] as DateRef).date, null) : null;
      return !!same && linkWins(kind, v.confidence, same.p) && decide({ kind: "link", p: same.p, autonomy: autonomy.link, moment: at, counts: counts.link, context }) !== "hide";
    }) : [];
    // A name read through a typo may be wrong, so the server still reads those words.
    const known: KnownSpan[] = visible.filter((v) => !v.fuzzy).map((v) => ({ from: v.from, to: v.to, kind: v.kind, ref: v.kind === "date" ? undefined : refKey(v.refs[0]) }));
    ai.observe(frame, known, !!base.pending);

    placed.clear();
    const accepted = s.ai().on ? s.accepted.load() : [];
    const present = (quote: string) => frame.blocks.some((b) => typedText(b).includes(quote));
    let shownAi: AiShown[] = [];
    const namesShown = new Map<string, string>();
    let inNote: Map<string, number> | null = null;
    const linkedNow = () => (inNote ??= linkedRefs());
    const links = new Map<AiShown, string>();
    const taken: Shown[] = [];
    const outdated: Extra[] = [];
    // Suggestions about the same thing are one proposal under the first;
    // the others are marked with its key.
    const grouped = new Map<string, string>();
    const also: Extra[] = [];
    batches.clear();
    // The words, days and times of the AI's tasks and events, by key.
    const aiRecords = new Map<string, Span[]>();
    const answered = s.ai().on ? ai.items(frame.blocks) : [];
    const pass = ++passes;
    const deciding = untrack(card);
    const daysRead: DaysRead = new Map();
    for (const found of [...answered, ...(s.on() ? todos(frame.blocks, caretBlock, answered) : [])]) {
      const { item, short, near } = withDays(s, found, answered, daysRead);
      const sug = item.suggestion;
      // Checking an item keeps its text, so an earlier answer still matches.
      if (item.block.done || (item.block.row && cellPipes(maskedText(item)).length)) continue;
      // Inline code names no note, person or entry.
      if (sug.kind !== "task" && sug.kind !== "event" && !/[\p{L}\p{N}]/u.test(maskedText(item))) continue;
      if ((sug.kind === "task" || sug.kind === "event") && lines.wasRead(item.block, item.from, () => aiPlan(item))) continue;
      if (sug.kind === "task" && !item.block.box && onlyPeople(lineAt(typedText(item.block), item.from - item.block.from))) continue;
      // A line already made into a task or event, by the device or an
      // earlier answer, gets no second one.
      const repeated = (a: Accepted) => repeats(s, a, fieldsDay(taskFields(item)));
      if ((sug.kind === "task" || sug.kind === "event") && accepted.some((a) => a.quote !== item.text && typedText(item.block).includes(a.quote) && (a.quote.includes(item.text) || item.text.includes(a.quote)) && repeated(a))) continue;
      // An answer from before the line had a list under it.
      if ((sug.kind === "task" || sug.kind === "event") && (places[frame.blocks.indexOf(item.block)]?.leadIn || onlyRepeats(s, item))) continue;
      if (sug.kind === "task" || sug.kind === "event") aiRecords.set(item.key, [item, ...near]);
      // A group holds within one answer; the same existing record holds
      // across answers, as does a name already offered.
      const name = sug.kind === "person" || sug.kind === "link" || sug.kind === "note" ? (sug.fields.name || sug.fields.title || "").trim().toLowerCase() : "";
      const ids = [sug.group, sug.same_as ? `same:${sug.same_as.id}` : null].filter((x): x is string => !!x);
      const group = ids.map((id) => grouped.get(id)).find(Boolean) ?? namesShown.get(name);
      if (group) { also.push({ from: item.from, to: item.to, key: group, style: "ai" }); continue; }
      for (const id of ids) grouped.set(id, item.key);
      if (applied.has(item.key) || isMaking(sug.kind, item.text, item.block)) continue;
      if (gone(item, () => ({ key: aiQuote(item), kind: sug.kind, text: item.text, about: aiSubject(item, s) }))) continue;
      // An answer about the words of the card that is open.
      if (deciding && typedText(item.block).includes(deciding.text) && item.from < deciding.to && deciding.from < item.to) held.add(holdKey(sug.kind, item));
      if ((sug.kind === "task" || sug.kind === "event") && accepted.length) {
        if (accepted.some((a) => a.quote === item.text && repeated(a))) continue;
        const entry = accepted.find((a) => (a.made.type === sug.kind) && !present(a.quote) && sameSentence(a.quote, item.text));
        if (entry) {
          const now = s.current(entry.made);
          const patch = now && updateProposal(entry.written, now, sug.fields);
          if (patch) {
            placed.set(item.key, { type: "outdated", item, entry, patch });
            outdated.push({ from: item.from, to: item.to, key: item.key, style: "outdated" });
          }
          continue;
        }
      }
      const kind = sug.kind;
      const entries = entriesFor(s, sug);
      if (name && ((linkedNow().get(`title:${name}`) ?? Infinity) < item.from || (entries.length > 0 && linkedBefore(linkedNow(), entryRef(entries[0]), item.from)))) continue;
      const named = sug.same_as && entries.length && entryId(entries[0]) === sug.same_as.id ? linkFor(entryRef(entries[0]), item.text) : null;
      // One menu per span: words the device already found keep its,
      // unless the server named the entry they are.
      const under = kind === "person" || kind === "link" ? visible.filter((v) => v.kind !== "date" && v.from < item.to && item.from < v.to) : [];
      if (under.length && !named) continue;
      if (kind === "person" && !s.person && !entries.length) continue;
      if (kind === "link" && !sug.fields.title) continue;
      // The open note can't link to itself, which leaves nothing to propose.
      if ((kind === "note" || kind === "link") && !entries.length && ownTitle(s, sug.fields.title ?? "")) continue;
      // Words already linked to a task or event are done, until the server
      // answers their new text.
      if ((kind === "task" || kind === "event") && (linksRecord(item) || datesLinked(s, item))) continue;
      const at = moment(item.to, item.block, caret, caretBlock);
      const day = fieldsDay(sug.fields);
      const same = kind === "task" || kind === "event" ? sameFor(s, item.block, item.from, item.to, day, sug.same_as ?? null) : null;
      const target: { to: SameTarget; p: number } | null = same ? { to: { record: same.record }, p: same.p } : named ? { to: { link: named }, p: sug.same_as!.p } : null;
      const context = contextOf(item.block, item.from, sug.owner);
      const own = decide({ kind, p: sug.confidence, autonomy: autonomy[kind], moment: at, counts: counts[kind], context });
      let linked = target && linkWins(kind, sug.confidence, target.p) && ((kind !== "task" && kind !== "event") || context >= QUIET_BELOW) ? decide({ kind: "link", p: target.p, autonomy: autonomy.link, moment: at, counts: counts.link, context }) : "hide";
      // Linking without asking only on the server's word, not the device's guess.
      if (linked === "auto" && !sug.same_as) linked = "show";
      const viaLink = linked !== "hide";
      if (kind === "task" && !viaLink && s.openTask(sug.fields.title ?? "")) continue;
      const d = viaLink ? linked : own;
      if (d === "hide") continue;
      // Auto would make this one but for the day or time it left out, and the
      // device read the same task with it.
      if (short && d === "auto" && !viaLink && localAutos.some((a) => sameTask(a, item))) { aiRecords.delete(item.key); continue; }
      taken.push(...under, ...[...visible, ...localAutos.map((a) => a.v)].filter((v) => v.kind === "date" && near.some((p) => p.from < v.to && v.from < p.to)));
      // A record is made without asking only from an answer to the words as
      // they are now.
      // A device to-do leaves lines from when the note opened alone, as a day does.
      const kept = item.key.startsWith("todo|") && opened!.has(item.block.text);
      // As with a day the app read itself, two readings wait for the person.
      const twoReadings = (sug.kind === "task" || sug.kind === "event") && !!weekdayReadings(maskedText(item), s.dateOrder());
      const enough = viaLink || (kind !== "task" && kind !== "event") || saysEnough(item.block);
      if (d === "auto" && enough && !held.has(holdKey(kind, item)) && !twoReadings && !longerName(item, answered) && !short && !item.reopened && item.block !== caretBlock && !declined.has(item.block.text) && !pasted.has(item.block.text) && !kept && !edit.composing() && (viaLink || (!item.carried && complete(sug, s)))) {
        applied.add(item.key);
        const block = frame.blocks.indexOf(item.block);
        const plan = autoPlan(item);
        queueMicrotask(() => void applyAuto(item, block, viaLink ? target!.to : null, plan, pass));
        continue;
      }
      shownAi.push(item);
      if (name) namesShown.set(name, item.key);
      const known = same && viaLink ? same.record.title : entries[0]?.name;
      if (known) links.set(item, known);
      const lead = (kind === "task" || kind === "event") && !viaLink ? leadOf(frame.blocks.indexOf(item.block)) : null;
      if (lead != null) batches.set(lead, [...(batches.get(lead) ?? []), item]);
    }
    // "Ines" beside "Ines B" is the same person, offered by the longer name.
    for (const a of shownAi.filter((x) => x.suggestion.kind === "person")) {
      const longer = longerName(a, shownAi);
      if (!longer) continue;
      shownAi = shownAi.filter((x) => x !== a);
      for (const x of also) if (x.key === a.key) x.key = longer.key;
      also.push({ from: a.from, to: a.to, key: longer.key, style: "ai" });
    }
    // The AI's answer about the same words decides instead.
    const aiSpans = [...aiRecords.values()].flat();
    for (const a of localAutos) {
      // A frame asked for while this one is read has made it.
      if (applied.has(a.id)) continue;
      if (aiSpans.some((x) => [a.v, a.words].some((w) => x.from < w.to && w.from < x.to))) { visible.push(a.v); continue; }
      applied.add(a.id);
      const block = frame.blocks.indexOf(a.block);
      queueMicrotask(() => void applyLocal(a, block, pass));
    }
    visible.sort((a, b) => a.from - b.from);
    // A day or time under an AI task or event is offered once, by the AI's.
    visible = visible.filter((v) => !taken.includes(v) && (v.kind !== "date" || !shownAi.some((a) => (a.suggestion.kind === "task" || a.suggestion.kind === "event") && a.from < v.to && v.from < a.to)));
    visible = oncePerNote(s, visible, input.visible, shownAi, caretBlock, linkedNow);
    alias.clear();
    const first = new Map<string, string>();
    for (const v of visible) {
      const r = v.refs[0];
      const block = blockAt(v.from)!;
      const title = r.kind === "date" ? localTitle(v.from, v.to) : "";
      if (r.kind === "date" && !title) continue;
      const id = `${block.from}|${r.kind === "date" ? `${r.date}|${r.time}|${title.toLowerCase()}` : v.refs.map(refKey).join(" ")}`;
      const key = first.get(id);
      if (key) alias.set(v.key, key);
      else first.set(id, v.key);
    }

    const pageNow = s.pageId();
    if (asking.pageId && asking.pageId !== pageNow) keepAsking();
    // Needs you keeps a few of a note's matches, those nearest the last caret
    // and a record once, so one long note doesn't push out the others.
    if (caret != null) lastCaret = { pageId: pageNow, at: caret };
    const near = lastCaret?.pageId === pageNow ? lastCaret.at : 0;
    const distance = (x: { from: number; to: number }) => (x.to < near ? near - x.to : x.from > near ? x.from - near : 0);
    const askedFor = new Set<string>();
    const askable = visible
      .filter((v) => !alias.has(v.key) && autonomy[localKind(v, blockAt(v.from), frame.blocks, places)] === "ask")
      .sort((a, b) => distance(a) - distance(b))
      .filter((v) => v.kind === "date" || (!askedFor.has(refKey(v.refs[0])) && !!askedFor.add(refKey(v.refs[0]))))
      .slice(0, ASK_LOCAL)
      .sort((a, b) => a.from - b.from);
    // What the button of each one's card does.
    const planAs = (kind: PolicyKind, block: Block, x: { from: number; to: number }, day: string | null, p: number, server: AiSuggestion["same_as"]): PolicyKind => {
      const same = sameFor(s, block, x.from, x.to, day, server ?? null);
      return same && linkWins(kind, p, same.p) ? "link" : kind;
    };
    const askedAs = (a: AiShown): PolicyKind => {
      const { kind, fields, confidence, same_as } = a.suggestion;
      if (kind === "task" || kind === "event") return planAs(kind, a.block, a, fieldsDay(taskFields(a)), confidence, same_as);
      if (links.has(a)) return "link";
      // A new note is what a link to a missing one makes.
      return kind === "note" || kind === "link" ? (s.note(fields.title ?? "") ? "link" : "note") : kind;
    };
    asking = {
      pageId: pageNow,
      keep: s.askLater,
      items: [
        ...shownAi.filter((a) => autonomy[a.suggestion.kind] === "ask").map((a) => ({ key: aiQuote(a), kind: a.suggestion.kind, as: askedAs(a), text: a.text, about: aiSubject(a, s) })),
        ...askable.map((v) => {
          const block = blockAt(v.from);
          const kind = localKind(v, block, frame.blocks, places);
          const ref = v.refs[0];
          const as = ref.kind === "date" && block ? { as: planAs(kind, block, v, ref.date ?? (ref.time ? s.anchor() ?? today : null), v.confidence, null) } : {};
          return { key: localQuote(v), kind, ...as, text: v.text, about: localSubject(v) };
        })
      ]
    };

    const extra: Extra[] = [...outdated];
    for (const item of shownAi) {
      placed.set(item.key, { type: "ai", item, link: links.get(item) ?? null });
      extra.push({ from: item.from, to: item.to, key: item.key, style: "ai" });
    }
    extra.push(...also.filter((x) => placed.has(x.key)));
    checksShown.clear();
    if (s.ai().on && s.checks()) {
      for (const c of ai.checks(frame.blocks)) {
        if (decisions.some((d) => d.data?.key === c.dismissKey) || extra.some((x) => x.from < c.to && c.from < x.to)) continue;
        checksShown.set(c.key, c);
        extra.push({ from: c.from, to: c.to, key: c.key, style: "check" });
      }
    }

    const notes: LineNote[] = [];
    if (frame.history) followEditorUndo(s, frame);
    for (const a of [...autos, ...past]) if (madeLinkedTask(a)) a.cut = !frame.blocks.some((b) => holdsLink(b, a.link!.markdown));
    // A first save only gives the note its id.
    if (pageNow && autosOf && autosOf !== pageNow && !isLocal(autosOf)) forgetAutos();
    if (pageNow) autosOf = pageNow;
    const sameCount = frame.blocks.length === blockCount;
    blockCount = frame.blocks.length;
    for (const a of autos) {
      a.block = findAuto(a, frame.blocks, sameCount);
      const block = frame.blocks[a.block];
      if (!block) continue;
      // What Auto added is kept once its paragraph is written in again.
      if (frame.changed && !writing && block === caretBlock && block.text !== a.was) {
        a.moved = true;
        if (a.kind && !a.kept) { a.kept = true; s.count(a.kind, "kept", { key: a.key, text: block.text }); }
      }
      a.was = block.text;
      if (a.lead != null) a.lead = leadOf(a.block);
      if (a.list != null) a.list = checklistOf(frame.blocks, a.block);
    }
    // The done line of an accept may carry "Do this without asking", once
    // per run of accepts of its kind.
    if (offering && !autos.some((a) => a.key === offering!.key)) offering = null;
    const last = s.trust?.last();
    const newest = autos.filter((a) => doneAt.has(a.key)).at(-1);
    if (last && newest && !doneKind.has(newest.key) && Math.abs(last.at - doneAt.get(newest.key)!) < OFFER_WITHIN_MS) {
      doneKind.set(newest.key, last);
      if (!offering && s.trust?.offer(last.kind)) {
        offering = { key: newest.key, kind: last.kind };
        s.trust.shown(last.kind);
      }
    }
    const byShare = new Map<string, Auto[]>();
    for (const a of autos) {
      const k = shareKey(a);
      if (k) byShare.set(k, [...(byShare.get(k) ?? []), a]);
    }
    for (const a of autos) {
      const k = shareKey(a);
      const shared = k ? byShare.get(k)! : [];
      if (shared.length > 1) {
        // Once, after the last of them.
        const last = Math.max(...shared.map((x) => x.block));
        const block = frame.blocks[last];
        const text = addedText(shared);
        if (a === shared.find((x) => x.block === last) && block) notes.push({ from: block.from, at: block.from + block.text.length, key: k!, text, label: `${text}: ${shared.map((x) => x.title).join(", ")}`, icon: "batch", action: "Undo", hidden: shared.every((x) => x.put) });
        continue;
      }
      const block = frame.blocks[a.block];
      if (!block) continue;
      const offer = a.off ? { key: `off|${a.key}`, label: a.off.label } : offering?.key === a.key ? { key: `trust|${offering.kind}`, label: "Do this without asking" } : null;
      notes.push({ from: block.from, at: block.from + block.text.length, key: a.key, text: a.text, label: `${a.text}: ${a.title}`, icon: a.made?.type ?? "link", action: "Undo", hidden: !!(a.put || a.moved), ...(offer ? { offer } : {}) });
    }
    // Two in one paragraph say what each Undo takes back.
    const undos = notes.filter((l) => !l.hidden);
    for (const l of undos) if (undos.some((o) => o !== l && o.from === l.from)) l.text = l.label;
    const status = s.ai().on ? ai.status(frame.blocks) : null;
    const statusBlock = status && blockAt(status.at);
    if (status?.status === "nothing" && notes.some((n) => n.from === statusBlock?.from && !n.hidden)) {
      // For good, so it does not appear when the Undo leaves.
      ai.dropStatus();
    } else if (status && statusBlock) {
      const text = AI_STATUS_TEXT[status.status];
      notes.unshift({ from: statusBlock.from, at: status.at, key: "status", text, label: text, icon: "outdated", ...(status.detail ? { title: status.detail } : {}), ...(status.status === "nothing" ? { fades: true } : {}), ...(status.status === "failed" && s.settings ? { action: "Settings" } : {}) });
    }
    lineNotes = notes;
    return { ...input, visible, extra };
  }

  // Where the note first links each thing, by refKey; notes by title.
  function linkedRefs() {
    const out = new Map<string, number>();
    const add = (key: string, at: number) => { if (at < (out.get(key) ?? Infinity)) out.set(key, at); };
    const addLink = (href: string, text: string, at: number) => {
      const id = href.match(ENTRY_HREF)?.[1];
      add(id ? `record:${id}` : `title:${text.trim().toLowerCase()}`, at);
    };
    for (const b of blocks) {
      for (const l of b.linked ?? []) addLink(l.href, l.text, b.from + l.at);
      for (const m of b.text.matchAll(WRITTEN_LINK)) addLink(m[1] ?? "", /^\[\[?((?:[^\]|#\\]|\\(?!\|))*)/.exec(m[0])![1], b.from + m.index!);
      for (const m of b.text.matchAll(/(?<![^\s(])#([\p{L}\p{N}_/-]+)/gu)) add(`tag:${m[1].toLowerCase()}`, b.from + m.index!);
    }
    return out;
  }
  const linkedBefore = (links: Map<string, number>, r: SuggestionRef, at: number) => (links.get(r.kind === "note" ? `title:${r.title.trim().toLowerCase()}` : refKey(r)) ?? Infinity) < at;

  // A note, record or tag is offered at its first mention only, and not
  // after a link to it or where an AI proposal names it. "Priya", when it
  // may be several people, counts for that word and not for any one of them.
  // The paragraph being written in keeps its place as the first while its
  // own suggestions wait.
  function oncePerNote(s: SuggestSource, visible: Shown[], all: Shown[], shownAi: AiShown[], caretBlock: Block | null, linkedNow: () => Map<string, number>): Shown[] {
    const shown = new Set(visible);
    const named = all.filter((v) => v.kind !== "date" && (shown.has(v) || (caretBlock && blockAt(v.from) === caretBlock))).sort((a, b) => a.from - b.from);
    if (!named.length) return visible;
    const links = linkedNow();
    const offered = new Map<string, Block | null>(shownAi.flatMap((a) => entriesFor(s, a.suggestion).map((e) => [refKey(entryRef(e)), null] as const)));
    const repeated = new Set<Shown>();
    for (const v of named) {
      const block = blockAt(v.from) ?? null;
      const before = (key: string) => { const at = offered.get(key); return at !== undefined && at !== block; };
      const own = v.refs.map(refKey).sort().join("|");
      if (before(own) || v.refs.some((r) => linkedBefore(links, r, v.from) || before(refKey(r)))) repeated.add(v);
      else offered.set(own, block);
    }
    return visible.filter((v) => !repeated.has(v));
  }

  // The paragraph an entry is in now: the nearest with its link, else with
  // its text as last seen, else the one in its place.
  function findAuto(a: Auto, list: Block[], sameCount: boolean) {
    const nearest = (is: (b: Block) => boolean) => {
      if (list[a.block] && is(list[a.block])) return a.block;
      let best = -1;
      list.forEach((b, i) => { if ((best < 0 || Math.abs(i - a.block) < Math.abs(best - a.block)) && is(b)) best = i; });
      return best;
    };
    const { link } = a;
    const linked = link ? nearest((b) => holdsLink(b, link.markdown)) : -1;
    if (linked >= 0) return linked;
    const same = nearest((b) => b.text === a.was);
    return same >= 0 || !sameCount ? same : a.block;
  }

  function forgetAutos() {
    timers.forEach(clearTimeout);
    timers.clear();
    autos = [];
    past = [];
    unlinked = [];
    offering = null;
    doneAt.clear();
    doneKind.clear();
  }

  // Shows `entry` and its Undo for UNDO_MS.
  function track(entry: Auto) {
    autos.push(entry);
    const timer = setTimeout(() => {
      timers.delete(timer);
      entry.due = true;
      settle();
    }, UNDO_MS);
    timers.add(timer);
    edit.refresh();
  }

  // Puts away the entries whose time is over, except one whose button or dot
  // is pointed at or focused, or whose list is open.
  function settle() {
    const using = [hotLine() && ENTRY + hotLine(), ...(hotDot()?.keys ?? []), ...(open()?.keys ?? [])];
    const late = autos.filter((a) => a.due && !a.put && !using.includes(ENTRY + a.key) && !using.includes(ENTRY + shareKey(a)));
    if (!late.length) return;
    for (const a of late) {
      if (a.kind) { a.put = true; continue; }
      if (madeLinkedTask(a)) past.push(a);
      autos = autos.filter((x) => x !== a);
      doneAt.delete(a.key);
      doneKind.delete(a.key);
    }
    edit.refresh();
  }
  createEffect(on([hotLine, hot, open], () => untrack(settle), { defer: true }));

  // Several added in one frame are said together.
  let saying: { pass: number; titles: string[] } = { pass: 0, titles: [] };
  function announce(pass: number, title: string) {
    saying = { pass, titles: [...(saying.pass === pass ? saying.titles : []), title] };
    setAdded(`Added automatically: ${saying.titles.join(", ")}`);
  }

  function lineAction(key: string) {
    if (key === "status") source()?.settings?.();
    else if (key.startsWith("trust|")) trust(key.slice(6) as PolicyKind);
    else if (key.startsWith("off|")) takeOff(key.slice(4));
    else void undo(key);
  }

  // The device's tasks for lines that read as to-dos without a day, in the
  // same shape as the AI's so both are shown and applied the same way. A
  // day found by the device offers the task for a line with one. Only once the line
  // is left and the AI has answered for it, and not where it proposed a
  // task or event itself.
  function todos(list: Block[], caretBlock: Block | null, answered: AiShown[]): AiShown[] {
    const out: AiShown[] = [];
    const seen = new Map<string, number>();
    for (const [i, p] of todoMap) {
      const block = list[i];
      if (block === caretBlock || ai.answer(block, list) !== "answered") continue;
      if (answered.some((a) => a.block === block && (a.suggestion.kind === "task" || a.suggestion.kind === "event"))) continue;
      if (base.visible.some((v) => v.kind === "date" && v.from >= block.from && v.to <= block.from + block.text.length)) continue;
      const start = block.text.match(/^\s*(?:>\s*|(?:(?:[-*+]|\d+[.)])\s+)?(?:\[[ xX]\]\s+)?)/)![0].length;
      const end = block.text.trimEnd().length;
      if (end <= start) continue;
      const title = sentenceTitle(block.text, start, start, [], block.words);
      if (!title) continue;
      const kind = "task";
      const fields: Fields = { title };
      const text = typedText(block).slice(start, end);
      const id = `todo|${text.toLowerCase()}`;
      const n = seen.get(id) ?? 0;
      seen.set(id, n + 1);
      out.push({ from: block.from + start, to: block.from + end, text, key: `${id}|${n}`, block, suggestion: { paragraph_id: "", span: [start, end], kind, fields, blanks: [], confidence: p, label: title, same_as: null, group: null } });
    }
    return out;
  }

  function blockAt(pos: number) {
    return blocks.find((b) => pos >= b.from && pos <= b.from + b.text.length);
  }

  // The day named by the lines `block` sits under.
  function dayAbove(block: Block): ContextDay | null {
    const place = places[blocks.indexOf(block)];
    return place?.chain.length ? contextDay(blocks, place, source()?.anchor() ?? workspaceToday()) : null;
  }

  // The lead-in line, else the nearest heading, that block `i` sits under.
  function leadOf(i: number): number | null {
    const chain = places[i]?.chain ?? [];
    for (const j of [...chain].reverse()) if (blocks[j].level == null) return j;
    return null;
  }

  // What would be made for each suggestion under the same lead as `item`,
  // when that is more than one record.
  function batchFor(item: AiShown): Batch | null {
    const lead = leadOf(blocks.indexOf(item.block));
    if (lead == null) return null;
    const rows = batchRows(batches.get(lead) ?? []);
    if (rows.length < 2 || !rows.some((r) => r.item === item)) return null;
    const day = contextDay(blocks, { chain: [lead], leadIn: true }, source()?.anchor() ?? workspaceToday());
    return { summary: batchSummary(rows, day?.text ?? null, plainLine(blocks[lead].text).replace(/:\s*$/, "")), rows };
  }

  // The tasks and events among `items` that are complete enough to add.
  function batchRows(items: AiShown[]): BatchRow[] {
    return items.flatMap((it) => {
      const sug = it.suggestion;
      const blank = (field: string) => sug.blanks.includes(field);
      const tf = taskFields(it);
      const kind = sug.kind as CardKind;
      const draft = {
        kind,
        title: blank("title") ? "" : sug.fields.title,
        when: kind === "event" ? (blank("starts_at") ? "" : sug.fields.starts_at || "") : tf.scheduled_at || tf.due_on || "",
        end: kind === "event" && !blank("ends_at") ? sug.fields.ends_at || "" : ""
      };
      return canAdd(draft) ? [{ ...draft, item: it }] : [];
    });
  }

  // Makes every checked row, one at a time so each is remembered as
  // accepted like a single Add.
  async function addBatch(b: Batch) {
    const src = source();
    const rows = b.rows.filter((r) => !skipped().has(r));
    if (!src || !rows.length) return;
    close();
    let failed = 0;
    // Another window may have made some since the card opened.
    const left = rows.filter((r) => !linkedAs(r.item.text) && !alreadyMade(src, { ...r, day: r.when.slice(0, 10), text: r.item.text, from: r.item.from }));
    const had = rows.length - left.length;
    await whileMaking("task", left.map((r) => r.item.text), async () => {
      for (const row of left) {
        const made = await src.make(row.kind, cardFields(row), whoNear(row.item).map((w) => w.ref)).catch(() => null);
        if (!made) { failed++; continue; }
        applied.add(row.item.key);
        src.count(row.kind, "accepted", { key: aiQuote(row.item), text: row.item.text });
        accept(src, row.item.text, made);
      }
    });
    if (failed) notice({ kind: "failed", text: `Added ${left.length - failed} of ${rows.length}. ${had ? `${had} already added, ` : ""}${failed} couldn't be added.` });
    else if (had) notice({ text: left.length ? `Added ${left.length} of ${rows.length}. The rest were already added.` : "Already added" });
  }

  // Remembers what was made from `quote`, words of the note that name `day`,
  // and returns what the record holds.
  function accept(s: SuggestSource, quote: string, made: Made, day: string | null = null): Fields | null {
    const written = s.current(made);
    if (written) s.accepted.save([...s.accepted.load(), { quote, made, written, ...(day ? { day } : {}) }]);
    return written;
  }

  // A task's fields, due on the day the lines above name when its own
  // words name none ("pay rent" under "next week:").
  function taskFields(item: AiShown): Fields {
    const f = item.suggestion.fields;
    if (item.suggestion.kind !== "task" || f.due_on || f.scheduled_at) return f;
    const day = dayAbove(item.block);
    return day ? { ...f, due_on: day.date } : f;
  }

  // The existing record the words of the day at [from, to) are about: the
  // server's answer when there is one, else the device's guess. Another plan
  // of the sentence, and its link, are not read. Never one that names
  // someone else.
  function sameFor(s: SuggestSource, block: Block, from: number, to: number, day: string | null, server: { id: string; p: number } | null): Same | null {
    const records = (frameRecords ??= s.records());
    const [a, b] = [from - block.from, to - block.from];
    const days = daysIn(block);
    // "Fri" in "dentist Tue and Fri" has no words but the title "dentist".
    const title = days.some((d) => d.from === a && d.to === b) ? sentenceTitle(block.text, a, b, days, block.words) : "";
    const text = `${shownWords(block, ...clauseBounds(hideCode(block.text, block.words), a, b, days))}. ${title}`;
    if (server) {
      const record = records.find((r) => r.id === server.id);
      return record && !namesDiffer(text, record.title) ? { record, p: server.p } : null;
    }
    return localSameAs(records.filter((r) => !namesDiffer(text, r.title)), day, text);
  }

  // The collection entries an AI person or link may be, best first: the
  // one the server named, then People entries with the name.
  function entriesFor(s: SuggestSource, sug: AiSuggestion): Entry[] {
    if (sug.kind !== "person" && sug.kind !== "link") return [];
    const records = s.known().records;
    const named = sug.same_as ? records.find((r) => entryId(r) === sug.same_as!.id) : undefined;
    const out = named ? [named] : [];
    if (sug.kind === "person") out.push(...peopleNamed(records, sug.fields.name || "").filter((r) => r !== named));
    return out.slice(0, MAX_REFS);
  }

  // `link` as it is written at `from`: in a row of a table in Source, a pipe
  // in it would end the cell.
  function inRow(from: number, link: Link): Link {
    return blockAt(from)?.row ? { ...link, markdown: link.markdown.replace(/(?<!\\)\|/g, "\\|") } : link;
  }

  // Writes a link over the words at [from, to) when they are still `text`.
  // The edit is not the person writing in the paragraph again, so it keeps
  // the paragraph's Undo line.
  function writeLink(from: number, to: number, text: string, link: Link | null) {
    if (!link || edit.text(from, to) !== text) return null;
    link = inRow(from, link);
    writing = true;
    let wrote: ReturnType<SuggestEdit["link"]> = null;
    try { wrote = edit.link(from, to, link); } finally { writing = false; }
    return wrote && { markdown: link.markdown, text, was: wrote.was };
  }

  function linkOver(item: AiShown, link: Link | null) {
    return writeLink(item.from, item.to, item.text, link);
  }

  // Shows `text` and Undo in the paragraph `block` for UNDO_MS, for
  // something the person did from a menu or card.
  function remember(block: number, text: string, title: string, undoable: Undoable | null, made: Made | null = null) {
    if (block < 0 || (!undoable?.link && !made)) return undefined;
    const entry: Auto = { key: `done|${++done}`, kind: null, block, was: blocks[block]?.text ?? "", made, written: (made && source()?.current(made)) ?? null, link: undoable?.link ?? null, ...(undoable?.linked ? { linked: undoable.linked } : {}), text, title };
    doneAt.set(entry.key, Date.now());
    track(entry);
    return entry;
  }

  const blockIndex = (pos: number) => { const b = blockAt(pos); return b ? blocks.indexOf(b) : -1; };

  // Links the words to the task or event `made` once it has the server's
  // id, unless `entry` was undone first. Its Undo then takes the link back
  // too. Returns what an Undo of the link needs.
  async function linkMade(src: SuggestSource, made: Made, title: string, words: { from: number; to: number; text: string }, entry?: Auto): Promise<Undoable | null> {
    if (made.type !== "task" && made.type !== "event") return null;
    const pageId = src.pageId();
    // In the rich editor, words with inline code have no backticks, so the
    // saved note may have them only in another line.
    const coded = blocks.some((b) => unlinkedAt(typedText(b), words.text).some((at) => !b.text.startsWith(words.text, at)));
    const id = await src.settled(made);
    if (!id || entry?.undone) return null;
    // The editor is gone, so the link goes into the note as saved.
    if (closed) {
      if (pageId && !coded) {
        const [start, end] = linkedPart(src, words.text, [...words.text.matchAll(WRITTEN_LINK)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, href: m[1] ?? "" })), title);
        const own = labelled(words.text.slice(start, end)).trim();
        const link = recordLink({ kind: made.type, id, title: own || title }, !!own);
        src.linkSaved(pageId, words.text, `${words.text.slice(0, start)}${link.markdown}${start === end ? " " : ""}${words.text.slice(end)}`);
      }
      return null;
    }
    const at = wordsNow(words, entry?.block);
    const done = at != null ? linkTo(at, at + words.text.length, words.text, { kind: made.type, id, title }) : null;
    // The link may have put people on the task, which is no edit.
    if (entry && done) Object.assign(entry, done, { edited: src.editedSince(made) });
    return done;
  }

  // Where `words` start now: where they were, else where they are in
  // paragraph `block` after links written before them in it moved them. Null
  // when a link holds them already.
  function wordsNow(words: { from: number; to: number; text: string }, block?: number) {
    if (edit.text(words.from, words.to) === words.text) {
      const here = blockAt(words.from);
      const at = here ? words.from - here.from : 0;
      const line = here ? typedText(here) : "";
      return line.startsWith(words.text, at) && !unlinkedAt(line, words.text).includes(at) ? null : words.from;
    }
    const b = block != null ? blocks[block] : undefined;
    const places = b ? unlinkedAt(typedText(b), words.text) : [];
    return b && places.length === 1 ? b.from + places[0] : null;
  }

  // linkRecord, as what its Undo takes back.
  function linkTo(from: number, to: number, words: string, record: AiCandidate): Undoable | null {
    const done = linkRecord(from, to, words, record);
    return done && { link: { markdown: done.markdown, text: done.text, was: done.was }, linked: { record, refs: done.refs } };
  }

  // The links written in `words`, which start at `from`: Markdown in the
  // source editor, nodes and linked text in the rich one.
  function writtenIn(from: number, words: string): Written[] {
    const out: Written[] = [...words.matchAll(WRITTEN_LINK)].map((m) => ({ start: m.index!, end: m.index! + m[0].length, href: m[1] ?? "" }));
    const block = blockAt(from);
    for (const l of block?.linked ?? []) {
      const start = block!.from + l.at - from;
      if (start >= 0 && start < words.length) out.push({ start, end: start + l.size, href: l.href });
    }
    // Other inline nodes, such as a wikilink in the rich editor.
    for (const m of words.matchAll(new RegExp(MASK, "g"))) if (!out.some((w) => m.index! >= w.start && m.index! < w.end)) out.push({ start: m.index!, end: m.index! + 1, href: "" });
    return out.sort((a, b) => a.start - b.start);
  }

  // [start, end) of the words that a link to their task or event replaces:
  // the days and the other links in them stay, except words that `title`, the
  // record's, repeats. `hidden` is the words with their inline code hidden.
  function linkedPart(s: SuggestSource, words: string, written: Written[], title: string, hidden = hideCode(words)) {
    const daysOf = (text: string) => datePhrases(maskText(text), workspaceToday(), s.dateOrder());
    return linkBounds(hidden, daysOf(hidden), written.filter((w) => !ENTRY_HREF.test(w.href)).map((w) => ({ from: w.start, to: w.end })), { text: title, dated: daysOf(title).length > 0 }, words);
  }

  // Links the clause [from, to) to an existing task or event when its words
  // are still `words`, under the words as typed. People and other entries
  // linked in the clause go onto the record ("meet with [@Alice](…) on
  // friday" becomes the task, with Alice, before "on friday").
  function linkRecord(from: number, to: number, words: string, record: AiCandidate): { markdown: string; text: string; was: Replaced | undefined; refs: string[] } | null {
    const s = source();
    if (!s || edit.text(from, to) !== words) return null;
    const written = writtenIn(from, words);
    const refs = written.flatMap((w) => w.href.match(ENTRY_HREF)?.[1] ?? []);
    const block = blockAt(from);
    // Only the block tells which of the words are code in the rich editor.
    const code = block?.words && hideCode(block.text, block.words).slice(from - block.from);
    const [start, end] = linkedPart(s, words, written, record.title, code ? words.replace(/[^]/g, (c, i: number) => (code[i] === CODE_CHAR ? CODE_CHAR : c)) : undefined);
    // In the rich editor a linked name reads as its label.
    const replaced = words.slice(start, end);
    const text = block?.linked ? replaced.replace(new RegExp(MASK, "g"), (_, i: number) => block.linked!.find((l) => block.from + l.at === from + start + i)?.text ?? "") : replaced;
    // The link's text is the writer's words as typed, not the record's
    // title; a person linked in them is named by the link's text.
    const typed = labelled(text).replace(new RegExp(MASK, "g"), "").replace(/\s+/g, " ").trim();
    const link = inRow(from, recordLink({ ...record, title: typed || record.title }, !!typed && !!edit.markdown));
    writing = true;
    let wrote: ReturnType<SuggestEdit["link"]> = null;
    try {
      // Words that are only another link keep it, after the record's.
      if (start === end) edit.link(from + start, from + start, { kind: "text", markdown: " " });
      wrote = edit.link(from + start, from + end, link);
    } finally { writing = false; }
    if (!wrote) return null;
    const added = refs.length ? s.addRefs(record, refs) : [];
    return { markdown: link.markdown, text, was: wrote.was, refs: added };
  }

  // What a record Auto makes from `item` needs from the frame it was found
  // in; an earlier Auto in that frame may change the note before it runs.
  function autoPlan(item: AiShown) {
    const record = item.suggestion.kind === "task" || item.suggestion.kind === "event";
    const i = blocks.indexOf(item.block);
    return { hold: holdKey(item.suggestion.kind, item), fields: taskFields(item), who: record ? whoNear(item).map((w) => w.ref) : [], lead: record ? leadOf(i) : null, list: record ? checklistOf(blocks, i) : null };
  }

  // Runs `run`, which makes records from `texts`. Until it ends, the note
  // proposes and adds nothing else from those words.
  async function whileMaking(kind: AiSuggestion["kind"], texts: string[], run: () => Promise<void>) {
    const mine = texts.map((text) => ({ kind: madeKind(kind), text }));
    for (const m of mine) making.add(m);
    try { await run(); } finally {
      for (const m of mine) making.delete(m);
      edit.refresh();
    }
  }

  const isMaking = (kind: AiSuggestion["kind"], text: string, block: Block) =>
    [...making].some((m) => m.kind === madeKind(kind) && typedText(block).includes(m.text) && (m.text.includes(text) || text.includes(m.text)));

  // Whether adding the words of `a` again, for `day`, would repeat its
  // record. "Team lunch on friday" written a week later means another one.
  const repeats = (s: SuggestSource, a: Accepted, day: string | null) => {
    if (!s.live(a.made)) return false;
    const days = [a.day ?? fieldsDay(a.written), fieldsDay(s.current(a.made) ?? {})].filter(Boolean);
    return !day || !days.length || days.includes(day);
  };

  // The record made from these words of the note for the day they mean now,
  // unless it is gone or finished; of `kind` only, when given.
  const madeFrom = (s: SuggestSource, text: string, day: string | null, kind?: CardKind): Made | null =>
    s.accepted.load().find((a) => a.quote === text && (!kind || a.made.type === kind) && repeats(s, a, day))?.made ?? null;

  // The note's lines beside what was made from it.
  function linesRead(s: SuggestSource, made = s.madeHere()) {
    return madeLines(blocks, made, s.captures(), s.anchor() ?? workspaceToday(), s.dateOrder());
  }

  const aiPlan = (item: AiShown): Plan => {
    const f = taskFields(item);
    return { texts: [f.title ?? "", item.text], day: fieldsDay(f), time: (f.starts_at || f.scheduled_at || "").slice(11, 16) || null };
  };

  // The record that adding `c` would repeat: one being made or made from its
  // words, or an open task of its title, unless the person saw that `twin`.
  // Another window's may be known only by its title.
  const alreadyMade = (s: SuggestSource, c: Pick<Card, "kind" | "title" | "when" | "day" | "text" | "from">, twin = false): Made | "making" | null => {
    const block = blockAt(c.from);
    if (block && isMaking(c.kind, c.text, block)) return "making";
    const at = { day: c.when.slice(0, 10) || null, time: c.when.slice(11, 16) || null };
    return madeFrom(s, c.text, c.day || null, c.kind) ?? (block && linesRead(s, s.madeNow()).record(block, { texts: [c.title, c.text], ...at })) ?? (c.kind === "task" && !twin ? s.openTask(c.title) : null);
  };

  // Whether `text` is in the note outside a link: once it is the text of a
  // record's link, there is nothing more to make from it.
  const stillWritten = (text: string) => blocks.some((b) => unlinkedAt(typedText(b), text).length > 0);

  // The kind of record that `text` or a part of it is linked to, when that
  // is so everywhere in the note.
  function linkedAs(text: string): CardKind | null {
    if (stillWritten(text)) return null;
    const words = labelled(text);
    for (const b of blocks) {
      // The line as it reads, and where in it a task or event is linked.
      const typed = typedText(b);
      let line = "";
      let at = 0;
      const made: { start: number; end: number; kind: string }[] = [];
      for (const w of writtenIn(b.from, b.text)) {
        if (w.start < at) continue;
        const label = b.linked?.find((l) => l.at === w.start)?.text ?? labelled(typed.slice(w.start, w.end));
        line += typed.slice(at, w.start);
        const kind = w.href.match(RECORD_HREF)?.[1];
        if (kind) made.push({ start: line.length, end: line.length + label.length, kind });
        line += label;
        at = w.end;
      }
      line += typed.slice(at);
      for (let i = line.indexOf(words); words && i >= 0; i = line.indexOf(words, i + 1)) {
        const hit = made.find((m) => m.start < i + words.length && m.end > i);
        if (hit) return hit.kind as CardKind;
      }
    }
    return null;
  }

  function applyAuto(item: AiShown, block: number, same: SameTarget | null, plan: ReturnType<typeof autoPlan>, pass: number) {
    return whileMaking(same ? "link" : item.suggestion.kind, [item.text], () => makeAuto(item, block, same, plan, pass));
  }

  async function makeAuto(item: AiShown, block: number, same: SameTarget | null, plan: ReturnType<typeof autoPlan>, pass: number) {
    const s = source();
    if (!s) return;
    const sug = item.suggestion;
    let made: Made | null = null;
    let written: Fields | null = null;
    let link: Auto["link"] = null;
    let linked: Auto["linked"];
    if (same) {
      if ("record" in same) ({ link, linked } = linkTo(item.from, item.to, item.text, same.record) ?? { link: null });
      else link = linkOver(item, same.link);
      if (!link) return;
    } else if (sug.kind === "link") {
      const note = s.note(sug.fields.title);
      link = note ? linkOver(item, linkFor({ kind: "note", ...note }, item.text)) : null;
      if (!link) return;
    } else if (sug.kind === "person") {
      const ref = await s.person?.add(sug.fields.name, s.person.details(sug.fields)).catch(() => null);
      if (ref?.kind !== "record") { offerAgain(item.key, plan.hold); return; }
      made = { type: "person", id: ref.recordId, extensionId: ref.extensionId };
      link = linkOver(item, linkFor(ref, item.text));
    } else {
      made = await s.make(sug.kind, plan.fields, plan.who).catch(() => null);
      if (!made) { offerAgain(item.key, plan.hold); return; }
      written = made.type === "task" || made.type === "event" ? accept(s, item.text, made) : null;
      if (made.type === "note") link = linkOver(item, linkFor({ kind: "note", id: made.id, title: sug.fields.title }, item.text));
    }
    const lead = same ? null : plan.lead;
    const list = same ? null : plan.list;
    const record = made?.type === "task" || made?.type === "event";
    const title = sug.fields.title || sug.fields.name || item.text;
    const entry: Auto = { key: `auto|${item.key}`, kind: same ? "link" : sug.kind, block, was: item.block.text, made, written, link, ...(linked ? { linked } : {}), text: "Added automatically", title, ...(lead != null ? { lead } : list != null ? { list } : record ? { pass } : {}) };
    track(entry);
    announce(pass, title);
    if (made && !link) await linkMade(s, made, sug.fields.title || item.text, item, entry);
  }

  // Auto couldn't make it: it stands as a suggestion again, held so that Auto
  // doesn't try once per frame.
  function offerAgain(id: string, key: string) {
    applied.delete(id);
    held.add(key);
  }

  // A task Auto makes from the day at `v`: only with a title and the day,
  // once per title and day in this note, and not when an existing record is
  // more likely what the words mean.
  function localAuto(s: SuggestSource, v: Shown, block: Block, p: number): LocalAuto | null {
    const when = v.refs[0] as DateRef;
    // A weekday that is not the date's leaves two readings for the person
    // to pick between on the card.
    if (!when.date || when.weekdayDiffers) return null;
    const title = localTitle(v.from, v.to);
    const id = `local|${title.toLowerCase()}|${when.date}`;
    if (!title || applied.has(id) || s.openTask(title)) return null;
    const same = sameFor(s, block, v.from, v.to, when.date, null);
    if (same && linkWins("task", p, same.p)) return null;
    const [start, end] = localWords(block, v.from, v.to);
    const fields: Fields = { title, due_on: when.date, ...(when.time ? { scheduled_at: `${when.date}T${when.time}` } : {}) };
    return { id, hold: holdKey("task", v), v, block, title, fields, words: { from: start, to: end, text: typedText(block).slice(start - block.from, end - block.from) }, who: whoNear(v).map((w) => w.ref), lead: leadOf(blocks.indexOf(block)), list: checklistOf(blocks, blocks.indexOf(block)) };
  }

  // Whether the AI's `item`, with its day and time filled in, is the task
  // `a`. A lead-in ("remember to") may be part of either one's words.
  function sameTask(a: LocalAuto, item: AiShown) {
    if (item.suggestion.kind !== "task" || item.block !== a.block) return false;
    const f = taskFields(item);
    if (f.due_on !== a.fields.due_on || f.scheduled_at !== a.fields.scheduled_at) return false;
    const text = (from: number, to: number) => (from < to ? typedText(item.block).slice(from - item.block.from, to - item.block.from) : "");
    return onlyLeadIn(text(item.from, a.words.from)) && onlyLeadIn(text(a.words.from, item.from)) && !/[\p{L}\p{N}]/u.test(text(a.words.to, item.to));
  }

  function applyLocal(a: LocalAuto, block: number, pass: number) {
    return whileMaking("task", [a.words.text], async () => {
      const s = source();
      const made = await s?.make("task", a.fields, a.who).catch(() => null);
      if (!s) return;
      if (!made) { offerAgain(a.id, a.hold); return; }
      const entry: Auto = { key: `auto|${a.id}`, kind: "task", block, was: a.block.text, made, written: accept(s, a.words.text, made), link: null, text: "Added automatically", title: a.title, ...(a.lead != null ? { lead: a.lead } : a.list != null ? { list: a.list } : { pass }) };
      track(entry);
      announce(pass, a.title);
      await linkMade(s, made, a.title, a.words, entry);
    });
  }

  // "Do this without asking": the kind becomes Auto and the offer goes.
  function trust(kind: PolicyKind) {
    source()?.trust?.take(kind);
    offering = null;
    edit.refresh();
  }

  // Turns off the kind that the line `key` offers to, whose Undo turns it on.
  function takeOff(key: string) {
    const entry = autos.find((a) => a.key === key);
    const off = entry?.off && source()?.off?.take(entry.off.kind);
    if (!off) return;
    autos = autos.filter((a) => a !== entry);
    setAdded(off.text);
    track({ key: `done|${++done}`, kind: null, block: entry.block, was: entry.was, made: null, link: null, text: off.text, title: "", restore: off.undo });
  }

  // Undoes the entry `key`, or every entry on one combined line.
  async function undo(key: string) {
    const s = source();
    const undone = autos.filter((x) => x.key === key || shareKey(x) === key);
    if (!s || !undone.length) return;
    autos = autos.filter((x) => !undone.includes(x));
    for (const a of undone) {
      a.undone = true;
      if (a.kind) s.count(a.kind, "undone", { key: a.key, text: blocks[a.block]?.text ?? "" });
      // An accept taken back ends the run of accepts too.
      const accepted = a.kind ? null : doneKind.get(a.key);
      if (accepted) s.count(accepted.kind, "undone", accepted.about);
      a.restore?.();
      if (a.link) {
        // Not the person writing there, so another Undo of the paragraph stays.
        writing = true;
        try { edit.unlink(a.link.markdown, a.link.text, blocks[a.block]?.from ?? 0, a.link.was); } finally { writing = false; }
      }
      if (a.linked?.refs.length) s.removeRefs(a.linked.record, a.linked.refs);
    }
    // An Undo of what Auto applied sets that kind to Ask, once.
    for (const kind of new Set(undone.map((a) => a.kind))) if (kind) s.trust?.drop(kind);
    // With the words back, the paragraph reads as before Auto.
    for (const a of undone) if (a.kind && blocks[a.block]) declined.add(blocks[a.block].text);
    const gone = undone.flatMap((a) => (a.made ? [{ a, made: a.made, done: s.remove(a.made) }] : []));
    // The editor's own undo may bring a link back, each on its own.
    for (const { a, made, done } of gone) if (a.link && (made.type === "task" || made.type === "event")) unlinked.push({ entries: [a], remake: [() => done.then((again) => again?.() ?? made, () => made)], quiet: true });
    await removeAll(s, gone.map((g) => g.made), gone.map((g) => g.done));
    edit.refresh();
  }

  // The note's tasks whose links an editor undo took out. They are removed
  // then, as the margin's Undo does, and made again when a redo writes the
  // links back or the notice's Undo is used. `quiet`: removed by the margin's
  // Undo, which has no notice, and made again when an editor undo writes the
  // link back.
  let unlinked: { entries: Auto[]; remake: ((() => Promise<Made>) | null)[]; quiet?: boolean }[] = [];

  // Read from the frame: while it is made, the editor's state is still the
  // one before the change.
  function followEditorUndo(s: SuggestSource, frame: Frame) {
    const has = (markdown: string) => frame.blocks.some((b) => holdsLink(b, markdown));
    const gone = [...past, ...autos].filter((a) => madeLinkedTask(a) && !a.cut && !has(a.link!.markdown));
    if (gone.length) void removeUnlinked(s, gone);
    for (const group of unlinked) if (group.entries.every((a) => has(a.link!.markdown))) void remakeUnlinked(s, group, true);
  }

  async function removeUnlinked(s: SuggestSource, gone: Auto[]) {
    autos = autos.filter((a) => !gone.includes(a));
    past = past.filter((a) => !gone.includes(a));
    for (const a of gone) {
      a.undone = true;
      if (a.kind) s.count(a.kind, "undone", { key: a.key, text: blocks[a.block]?.text ?? "" });
      if (a.kind && blocks[a.block]) declined.add(blocks[a.block].text);
    }
    for (const kind of new Set(gone.map((a) => a.kind))) if (kind) s.trust?.drop(kind);
    // A task changed since it was made, or not on this device, is kept and
    // only loses the link.
    const remake = await Promise.all(gone.map((a) => (a.edited?.() ? null : s.takeBack(a.made!, a.written ?? null).catch(() => null))));
    edit.refresh();
    const entries = gone.filter((_, i) => remake[i]);
    if (!entries.length) return;
    unlinked.push({ entries, remake: remake.filter((r) => r) });
    // One notice for undos in a row; its Undo makes all of them again.
    const told = () => unlinked.filter((g) => !g.quiet);
    const removed = told().reduce((n, g) => n + g.entries.length, 0);
    undoNote(`Removed ${removed} ${removed === 1 ? "task" : "tasks"}`, () => Promise.all(told().map((g) => remakeUnlinked(s, g, false))));
  }

  // With `written`, a redo put the old links back: they point at the
  // removed tasks, so they are pointed at the new ones.
  async function remakeUnlinked(s: SuggestSource, group: (typeof unlinked)[number], written: boolean) {
    if (!unlinked.includes(group)) return;
    unlinked = unlinked.filter((g) => g !== group);
    await Promise.all(group.entries.map(async (a, i) => {
      const made = await group.remake[i]?.().catch(() => null);
      if (!made) return;
      const words = a.link!.text;
      const entry: Auto = { ...a, made, edited: s.editedSince(made), link: null, undone: false, due: false, put: false, moved: false };
      track(entry);
      if (!written) { await linkMade(s, made, words, { from: -1, to: -1, text: words }, entry); return; }
      const id = await s.settled(made);
      if (!id) return;
      const href = referenceHref(CORE, `${made.type}-${id}`);
      const markdown = a.link!.markdown.replace(/[^(]*(?=\)$)/, href);
      writing = true;
      try { edit.relink(a.link!.markdown, { markdown, href }); } finally { writing = false; }
      entry.link = { ...a.link!, markdown };
    }));
  }

  // Removes records an undo made; the ones still there get a note with Retry.
  async function removeAll(s: SuggestSource, made: Made[], done = made.map((m) => s.remove(m))) {
    const left = (await Promise.all(made.map((m, i) => done[i].then(() => null, () => m)))).filter((m): m is Made => m != null);
    if (!left.length) return;
    const first = left[0];
    // Only tasks and events have a title to read here.
    const title = s.current(first)?.title;
    const what = left.length > 1 ? `${title || "One"} and ${left.length - 1} more are` : `${title || "It"} is`;
    notice({ kind: "failed", text: `Couldn't undo: ${what} still in ${MADE_PLACE[first.type]}.`, action: { label: "Retry", run: () => { void removeAll(s, left); } } });
  }

  let layered = false;
  const hooks: SuggestHooks = {
    tracker,
    on: anyOn,
    focused: edit.focused,
    composing: edit.composing,
    layer: (frame, result) => { layered = true; return layer(frame, result); },
    values: {
      on: () => !!source() && sumsOn(),
      options: () => ({ today: isoDate(new Date()), rates: currencyRates(), locale: NUMBER_LOCALE, order: source()?.dateOrder() ?? null }),
      wantRates: () => { const fetch = source()?.fetchRates; if (fetch) wantRates(fetch); },
      ai: () => aiLines
    },
    onResult(result) {
      latest = result;
      // With suggestions off the editor sends a result without the layer's.
      if (!layered) lineNotes = [];
      layered = false;
      const o = open();
      const c = card();
      // The card holds what it needs, so an answer that replaces its
      // suggestion leaves it open. It closes once its words are gone or
      // linked, as when another window made the record, but keeps a title the
      // person has typed.
      if (c && !retitled(c) && !stillWritten(c.text)) {
        const inside = !!menuEl?.contains(document.activeElement);
        closeMenu();
        if (linkedAs(c.text)) setTold("Already added");
        // The editor is in the middle of an update here.
        if (inside) queueMicrotask(() => edit.focus());
      }
      else if (o && !c && !o.key.startsWith(ANSWER) && !o.key.startsWith(VALUE) && !checksShown.has(o.key) && !(o.keys ?? [o.key]).some((k) => placed.has(k) || matchAt(k) || lineOf(k))) closeMenu();
      measureSoon();
    },
    onPick(key, anchor) { returnTo = null; pick(key, anchor); }
  };

  const shown = (): Shown | null => latest.visible.find((s) => s.key === open()?.key) ?? null;

  function close(refocus = true) {
    closeMenu();
    if (refocus) edit.focus();
  }

  // Closes the card back to the dot it was opened from with the keyboard.
  function leave() {
    const to = returnTo;
    closeMenu();
    if (to?.isConnected) to.focus();
    else edit.focus();
  }

  function openMenu(key: string, anchor: Anchor, keys?: string[]) {
    setIndex(0);
    setRelated(null);
    setQuestion("");
    setCard(null);
    setBatch(null);
    setTold("");
    for (const k of keys ?? [key]) hold(k);
    setOpen({ key, ...(keys ? { keys } : {}), ...placeAt(anchor) });
  }

  // A day or an AI task or event opens its card at once, or the grouped card
  // of its lead-in; the rest open their menu.
  function pick(picked: string, anchor: Anchor) {
    const key = alias.get(picked) ?? picked;
    openMenu(key, anchor);
    actions().find((a) => a.batch || a.card)?.run();
    // A day on the device's word alone may lack its day or time: ready to fill.
    const ref = matchAt(key)?.refs[0];
    const c = card();
    if (ref?.kind === "date" && c && (!ref.date || (c.kind === "event" && !ref.time))) patchCard({ editing: true });
  }

  // Whether the open card or list is about the dot's line.
  const isOpen = (d: Dot) => { const o = open(); return !!o && d.keys.some((k) => (o.keys ?? [o.key]).includes(k)); };

  // Opens the suggestions of one paragraph: the only one's card, the grouped
  // card when all are the AI's new tasks and events, else a list to pick
  // from. `el` is the dot when the keyboard pressed it.
  function pickDot(d: Dot, el: HTMLElement | null = null) {
    if (isOpen(d)) { if (returnTo) leave(); else closeMenu(); return; }
    returnTo = el;
    const anchor = around(d.blocks);
    if (d.keys.length === 1 && !d.keys[0].startsWith(ENTRY)) { pick(d.keys[0], anchor); return; }
    openMenu(LINE + d.keys[0], anchor, d.keys);
    const fresh = d.keys.flatMap((k) => { const p = placed.get(k); return p?.type === "ai" && !p.link ? [p.item] : []; });
    const rows = batchRows(fresh.filter((i) => i.suggestion.kind === "task" || i.suggestion.kind === "event"));
    if (rows.length < d.keys.length) return;
    showBatch({ summary: batchSummary(rows, null, ""), rows });
  }

  // The list of a paragraph's suggestions; each opens its own card.
  function lineGroups(keys: string[], src: SuggestSource, run: (fn: () => void) => () => void): Group[] {
    const here = keys.flatMap((key) => { const p = placed.get(key); const at = p?.item ?? matchAt(key); return at ? [{ key, p, from: at.from }] : []; });
    const actions: Action[] = here.map(({ key, p, from: at }) => ({ label: labelOf(key, src), run: () => {
      // The editor doesn't take the focus: on a phone its keyboard would open.
      const from = returnTo;
      closeMenu();
      from?.focus();
      returnTo = from;
      const block = blockAt(at);
      pick(key, block ? around([block]) : anchorOf(at));
    } }));
    const dismissable = here.flatMap(({ key, p }): Dismissal[] => {
      if (p) return p.type === "ai" ? [aiDismissal(p.item, src)] : [];
      const v = matchAt(key)!;
      return [localDismissal(v, localKind(v, blockAt(v.from), blocks, places))];
    });
    if (dismissable.length) actions.push({ label: "Dismiss", slot: "dismiss", run: run(() => dismiss(dismissable, here[0].from)) });
    const lines = keys.flatMap((key): Group[] => {
      const l = lineOf(key);
      if (!l) return [];
      const act = (label: string, k: string): Action => ({ label, run: run(() => lineAction(k)) });
      return [{ head: l.label, icon: iconFor(l.icon), notes: l.title ? [l.title] : undefined, actions: [act(l.action!, l.key), ...(l.offer ? [act(l.offer.label, l.offer.key)] : [])] }];
    });
    return [...lines, ...(here.length ? [{ head: `${here.length} ${here.length === 1 ? "suggestion" : "suggestions"}`, icon: ListChecks, actions }] : [])];
  }

  const aiDismissal = (item: AiShown, src: SuggestSource): Dismissal => ({ kind: item.suggestion.kind, of: { key: aiQuote(item), text: item.text, about: aiSubject(item, src) } });
  const localDismissal = (s: Shown, kind: PolicyKind): Dismissal => ({ kind, of: { key: localQuote(s), text: s.text, about: localSubject(s) } });

  // Dismisses `list`, the suggestions of the paragraph at `at`, with one
  // Undo for them all.
  function dismiss(list: Dismissal[], at: number) {
    const src = source();
    if (!src) return;
    for (const { kind, of } of list) {
      keepDismissed(kind, of);
      if (kind === "check") src.dismissCheck(of.key, of.text);
      else src.count(kind, "dismissed", of);
    }
    const block = blockIndex(at);
    const text = dismissedText(list);
    const title = list.map((d) => d.of.text).join(", ");
    setAdded(`${text}: ${title}`);
    if (block < 0) { edit.refresh(); return; }
    const restore = () => {
      setAdded("");
      const keys = new Set(list.map((d) => d.of.key));
      dismissed = dismissed.filter((d) => !keys.has(d.data!.key));
      for (const { kind, of } of list) src.restore(kind, of.key);
    };
    track({ key: `done|${++done}`, kind: null, block, was: blocks[block].text, made: null, link: null, text, title, restore, off: src.off?.offer(list.map((d) => d.kind)) });
  }

  // Words to look for related records with.
  function term(): string {
    const s = shown();
    if (s) {
      const ref = s.refs[0];
      return ref.kind === "note" ? ref.title : ref.kind === "record" ? ref.name : ref.kind === "tag" ? `#${ref.name}` : localTitle(s.from, s.to);
    }
    const p = placed.get(open()?.key ?? "");
    return p ? p.item.suggestion.fields.title || p.item.suggestion.fields.name || p.item.text : "";
  }

  // The days `block` names and the tasks and events it links, which share
  // out the words of a sentence.
  function daysIn(block: Block): Span[] {
    const days = base.visible.filter((v) => v.kind === "date" && v.from >= block.from && v.to <= block.from + block.text.length).map((v) => ({ from: v.from - block.from, to: v.to - block.from }));
    const made = writtenIn(block.from, block.text).filter((w) => RECORD_HREF.test(w.href)).map((w) => ({ from: w.start, to: w.end, made: true }));
    return [...days, ...made];
  }

  // The kind of the action a match on the device leads to.
  function localKind(s: Shown, block: Block | undefined, blocks: Block[], places: Place[]): PolicyKind {
    if (s.kind === "date") return block && taskAt(blocks, places[blocks.indexOf(block)], block, s.from, s.to, !!(s.refs[0] as DateRef).time, daysIn(block)) >= TASK_AT ? "task" : "event";
    return "link";
  }

  // Whether the day `ref` at [from, to) is the one of a task or event linked
  // beside it, whose link leaves the day as text. A day with words of its
  // own past a comma or an "and" is that record's only when the two agree.
  function datedByLink(s: SuggestSource, block: Block, from: number, to: number, ref: Pick<DateRef, "date">) {
    const beside = linkBeside(block.text, from - block.from, to - block.from, daysIn(block), block.words);
    if (!beside?.apart) return !!beside;
    const href = writtenIn(block.from, block.text).find((w) => w.start === beside.link.from)?.href.match(/^aquamarine:aquamarine\/(task|event)-(.+)$/);
    const now = href && s.current({ type: href[1] as "task" | "event", id: href[2] });
    return !!now && !!ref.date && fieldsDay(now) === ref.date;
  }

  const daysOf = (s: SuggestSource, item: AiShown) => datePhrases(maskText(maskedText(item)), s.anchor() ?? undefined, s.dateOrder());

  // Whether the day in an AI task's or event's words is a linked record's.
  const datesLinked = (s: SuggestSource, item: AiShown) =>
    daysOf(s, item).some((d) => datedByLink(s, item.block, item.from + d.from, item.from + d.to, d));

  // Whether an AI task or event is `short` of a day or time in its words,
  // or of one written beside them ("gym" in "gym 6pm") that isn't in the words
  // of another of the AI's `answered`, and the item with the one it leaves
  // out. A task that gains a time is the kind the device reads. Where its day
  // is another one, neither is picked. A time whose day nothing names leaves
  // the day blank. `near` is where those days and times are. `daysRead`
  // keeps the days and times of each block for the other items of the frame.
  function withDays(s: SuggestSource, item: AiShown, answered: AiShown[], daysRead: DaysRead): { item: AiShown; short: boolean; near: Span[] } {
    const { kind, fields, blanks } = item.suggestion;
    if (kind !== "task" && kind !== "event") return { item, short: false, near: [] };
    if (!wasmLoaded()) return { item, short: true, near: [] };
    const { block } = item;
    const [a, b] = [item.from - block.from, item.to - block.from];
    const above = dayAbove(block);
    const days = daysIn(block);
    const written = fieldsDay(fields);
    const today = s.anchor() ?? workspaceToday();
    // A day that the words say has been is no day to fill in.
    const read = daysRead.get(block) ?? { all: daysNamed(maskText(block.text), today, s.dateOrder()) };
    daysRead.set(block, read);
    const all = written ? read.all : (read.ahead ??= read.all.filter((p) => !dayGone(block.text, p, vocab(), today)));
    const phrases = all.filter((p) => p.from < b && a < p.to);
    const quotes = answered
      .filter((o) => o.block === block && (o.suggestion.kind === "task" || o.suggestion.kind === "event") && (o.to <= item.from || o.from >= item.to))
      .map((o) => ({ from: o.from - block.from, to: o.to - block.from }));
    // One day and one time from outside the words, the nearest after them
    // first: "dentist Tue and Fri" leaves Friday its own suggestion.
    for (const p of [...all.filter((p) => p.from >= b), ...all.filter((p) => p.to <= a).reverse()]) {
      if (p.date ? phrases.some((q) => q.date) : phrases.some((q) => q.time)) continue;
      if (!quotes.some((q) => q.from < p.to && p.from < q.to) && dayIsFor(block.text, { from: a, to: b }, p, days)) phrases.push(p);
    }
    const near = phrases.map((p) => ({ from: block.from + p.from, to: block.from + p.to }));
    const stored = [fields.starts_at || fields.scheduled_at, fields.ends_at].filter((v): v is string => !!v);
    const day = fieldsDay(taskFields(item));
    const dates = [...new Set(phrases.flatMap((p) => dayInContext(p, above) ?? []))];
    const timed = phrases.filter((p) => p.time);
    const times = stored.map((v) => v.slice(11, 16));
    const noDay = dates.some((d) => d !== day && !stored.some((v) => v.startsWith(d)));
    const noTime = timed.some((p) => !timesOf(block.text, p).some((t) => times.includes(t.time) && (!t.end || times.includes(t.end))));
    if (!noDay && !noTime) return { item, short: false, near };
    if (dates.length > 1 || timed.length > 1 || (written && noDay)) return { item, short: true, near };
    if (stored.some((v) => v.length > 10)) {
      const end = kind === "event" && !fields.ends_at ? timesOf(block.text, timed[0]).find((t) => t.time === times[0])?.end : null;
      if (!end || end <= times[0]) return { item, short: true, near };
      return { short: true, near, item: { ...item, suggestion: { ...item.suggestion, fields: { ...fields, ends_at: `${written}T${end}` }, blanks: blanks.filter((f) => f !== "ends_at") } } };
    }
    const { time, end } = timed.length ? likelyTime(block.text, timed[0], block.text.slice(...clauseBounds(block.text, timed[0].from, timed[0].to, days))) : { time: null, end: null };
    const task = kind === "task" && (!time || taskAt(blocks, places[blocks.indexOf(block)], block, block.from + timed[0].from, block.from + timed[0].to, true, days) >= TASK_AT);
    const on = dates[0] ?? written ?? (above ? (above.week && !task ? null : above.date) : s.anchor());
    const { due_on: _due, scheduled_at: _at, ...rest } = fields;
    if (!on) return { short: true, near, item: { ...item, at: { time: time!, end }, suggestion: { ...item.suggestion, kind: task ? "task" : "event", fields: rest, blanks: [...new Set([...blanks, task ? "due_on" : "starts_at"])] } } };
    const at = time ? `${on}T${time}` : on;
    const now: Fields = task ? { ...rest, due_on: on, ...(time ? { scheduled_at: at } : {}) } : { ...rest, starts_at: at, ...(end && end > time! ? { ends_at: `${on}T${end}` } : {}) };
    return {
      short: true,
      near,
      item: { ...item, suggestion: { ...item.suggestion, kind: task ? "task" : "event", fields: now, blanks: blanks.filter((f) => !now[f]), label: `${task ? "task due" : "event at"} ${at.replace("T", " ")}` } }
    };
  }

  // Whether every day an AI task or event names repeats ("every friday").
  function onlyRepeats(s: SuggestSource, item: AiShown) {
    const days = daysOf(s, item);
    const at = item.from - item.block.from;
    return days.length > 0 && days.every((d) => isRepeat(item.block.text, at + d.from, at + d.to));
  }

  function localTitle(from: number, to: number) {
    const block = blockAt(from);
    return block ? sentenceTitle(block.text, from - block.from, to - block.from, daysIn(block), block.words) : "";
  }

  // [start, end) of the words localTitle takes, the day included.
  function localWords(block: Block, from: number, to: number) {
    return titleBounds(block.text, from - block.from, to - block.from, daysIn(block), block.words).map((at) => at + block.from);
  }

  // People named in the sentence around [from, to), linked to what is made.
  // A name that several records have names nobody.
  function whoNear({ from, to }: { from: number; to: number }) {
    const block = blockAt(from);
    if (!block) return [];
    const [start, end] = sentenceBounds(block.text, from - block.from, to - block.from).map((at) => at + block.from);
    const out = new Map<string, string>();
    for (const v of base.visible) {
      if (v.fuzzy || v.from < start || v.to > end) continue;
      const named = v.refs.flatMap((r) => (r.kind === "record" && r.person ? [r] : []));
      if (named.length === 1) out.set(`${named[0].extensionId}/${named[0].recordId}`, named[0].saved ?? named[0].name);
    }
    // People already linked in the sentence.
    const people = source()?.known().records.filter((r) => r.person) ?? [];
    for (const w of writtenIn(start, edit.text(start, end))) {
      const id = w.href.match(ENTRY_HREF)?.[1];
      const person = id && people.find((r) => entryId(r) === id);
      if (person) out.set(id, person.saved ?? person.name);
    }
    return [...out].map(([ref, name]) => ({ ref, name }));
  }

  function showBatch(b: Batch) {
    setSkipped(new Set<BatchRow>());
    for (const r of b.rows) held.add(holdKey(r.kind, r.item));
    setBatch(b);
  }

  const retitled = (c: Card) => c.title.trim() !== c.first.trim();

  function showCard(c: Omit<Card, "first" | "day" | "editing" | "who" | "twin" | "linkFirst">, p: number) {
    setIndex(0);
    setBatch(null);
    setCard({ ...c, first: c.title, day: c.when.slice(0, 10), editing: false, who: whoNear(c), twin: c.kind === "task" && !!source()?.openTask(c.title), linkFirst: !!c.same && linkWins(c.kind, p, c.same.p) });
    const o = open();
    if (menuEl && o) place(menuEl, o);
  }

  // Links the words to the record the card says they are the same as.
  function linkSame(c: Card) {
    const same = c.same;
    close();
    if (!same) return;
    const block = blockIndex(c.from);
    const done = linkTo(c.from, c.to, c.text, same.record);
    if (!done) return;
    c.linked();
    remember(block, "Linked", c.text, done);
  }

  function addCard(c: Card) {
    const src = source();
    if (!src || !canAdd(c)) return;
    close();
    const block = blockIndex(c.from);
    // Another window may have made it since the card opened. A title the
    // person typed, or a task they saw was open, is theirs to add, unless
    // the words have a record's link by now.
    const linked = linkedAs(c.text);
    const made = linked || retitled(c) ? null : alreadyMade(src, c, c.twin);
    if (linked || made) {
      notice({ text: `Already in ${MADE_PLACE[linked ?? (made && made !== "making" ? made.type : c.kind)]}` });
      if (made && made !== "making") void linkMade(src, made, c.title, c).then((done) => { if (done) { c.linked(); remember(block, "Linked", c.text, done); } });
      return;
    }
    const fields = cardFields(c);
    void whileMaking(c.kind, [c.text], async () => {
      const made = await src.make(c.kind, fields, c.who.map((w) => w.ref)).catch(() => null);
      if (!made) { notice({ kind: "failed", text: `Couldn't add ${fields.title}` }); return; }
      c.done(made);
      await linkMade(src, made, fields.title!, c, remember(block, "Added", fields.title!, null, made));
    });
  }

  function moreCard(c: Card) {
    const src = source();
    if (!src) return;
    close();
    src.more(c.kind, cardFields(c), c.who.map((w) => w.ref), c.done);
  }

  function localGroups(s: Shown, src: SuggestSource, run: (fn: () => void) => () => void): Group[] {
    // The block index is read before the link, which may run a frame.
    const linked = (at: number, write: () => Undoable | null, text = "Linked") => {
      const block = blockIndex(at);
      const done = write();
      if (!done) return;
      src.count("link", "accepted", { key: localQuote(s), text: s.text });
      remember(block, text, s.text, done);
    };
    if (s.kind === "date") {
      const when = s.refs[0] as DateRef;
      const today = workspaceToday();
      const head = [when.date ? fmtDay(when.date, today) : null, when.time ? timeLabel(when.time, src.timeFormat()) : null, when.weekdayDiffers ? "(not the weekday written)" : null].filter(Boolean).join(" ");
      const day = when.date ?? (when.time ? src.anchor() ?? today : null);
      const block = blockAt(s.from);
      frameRecords = null;
      const same = block ? sameFor(src, block, s.from, s.to, day, null) : null;
      // A link to the same record replaces the words its title came from,
      // not only the day.
      const [from, to] = block ? localWords(block, s.from, s.to) : [s.from, s.to];
      const words = edit.text(from, to);
      const open = (kind: CardKind) => () => showCard({
        kind,
        title: localTitle(s.from, s.to),
        when: day ? (when.time ? `${day}T${when.time}` : day) : "",
        end: day && when.time && when.end ? `${day}T${when.end}` : "",
        same,
        from,
        to,
        text: words,
        done: (made) => { src.count(kind, "accepted", { key: localQuote(s), text: words }); accept(src, words, made, day); },
        linked: () => src.count("link", "accepted", { key: localQuote(s), text: words })
      }, s.confidence);
      const actions: Action[] = [];
      const kind = localKind(s, block, blocks, places);
      if (same && linkWins(kind, s.confidence, same.p)) actions.push({ label: `Link to ${same.record.title}`, same: true, run: run(() => linked(from, () => linkTo(from, to, words, same.record))) });
      const event: Action = { label: "Create event…", run: open("event"), card: "event" };
      const task: Action = { label: "Create task…", run: open("task"), card: "task" };
      actions.push(...(kind === "task" ? [task, event] : [event, task]));
      actions.push(dismissLocal(s, kind, src, run));
      return [{ head, icon: iconFor("date"), actions }];
    }
    // One group for the words.
    const refs = s.refs.slice(0, MAX_REFS);
    const actions: Action[] = [];
    const lone = refs.length === 1 ? refs[0] : null;
    for (const ref of refs) {
      const link = linkFor(ref, s.text);
      if (!link || ref.kind === "date") continue;
      const act = run(() => linked(s.from, () => { const done = writeLink(s.from, s.to, edit.text(s.from, s.to), link); return done && { link: done }; }, ref.kind === "tag" ? "Tagged" : "Linked"));
      actions.push(ref.kind === "tag" ? { label: lone ? "Tag" : `Tag #${ref.name}`, run: act } : linkAction(ref.kind === "record" ? ref : { name: ref.title }, act));
    }
    if (refs.length === 1) actions.push({ label: "Open", slot: "more", run: run(() => src.open(refs[0])) });
    actions.push(dismissLocal(s, "link", src, run));
    const ref = refs[0];
    const kind = ref.kind === "record" && ref.person ? "person" : ref.kind;
    return [{ head: lone?.kind === "tag" ? `#${lone.name}` : s.text, icon: iconFor(kind), actions }];
  }

  function dismissLocal(s: Shown, kind: PolicyKind, src: SuggestSource, run: (fn: () => void) => () => void): Action {
    return { label: "Dismiss", slot: "dismiss", run: run(() => dismiss([localDismissal(s, kind)], s.from)) };
  }

  function aiGroups(p: Placed, src: SuggestSource, run: (fn: () => void) => () => void): Group[] {
    const { item } = p;
    const sug = item.suggestion;
    const f = sug.fields;
    if (p.type === "outdated") {
      const now = src.current(p.entry.made) ?? {};
      const what = KIND_NAME[p.entry.made.type];
      const reanchor = (written: Fields) => src.accepted.save(src.accepted.load().map((a) => (a === p.entry || (a.quote === p.entry.quote && a.made.id === p.entry.made.id) ? { ...a, quote: item.text, written } : a)));
      return [{
        head: `${what} changed in the note`,
        icon: RefreshCw,
        notes: Object.entries(p.patch).map(([field, value]) => `${fieldName(field)}: ${shownValue(now[field])} → ${shownValue(value)}`),
        actions: [
          { label: `Update ${what.toLowerCase()}`, run: run(() => { void src.update(p.entry.made, p.patch).then(() => reanchor({ ...p.entry.written, ...p.patch })); }) },
          { label: "Keep as is", slot: "dismiss", run: run(() => reanchor(p.entry.written)) }
        ]
      }];
    }
    const name = f.title || f.name || item.text;
    const actions: Action[] = [];
    let said = "";
    const accepted = (kind: PolicyKind) => { applied.add(item.key); src.count(kind, "accepted", { key: aiQuote(item), text: item.text }); edit.refresh(); };
    const linkItem = (write: () => Undoable | null, kind: PolicyKind) => {
      const block = blockIndex(item.from);
      const done = write();
      if (!done) return;
      accepted(kind);
      remember(block, "Linked", item.text, done);
    };
    const linkWords = (link: Link | null, kind: PolicyKind) => linkItem(() => { const done = linkOver(item, link); return done && { link: done }; }, kind);
    if (sug.kind === "task" || sug.kind === "event") {
      const kind = sug.kind;
      const tf = taskFields(item);
      const day = fieldsDay(tf);
      frameRecords = null;
      const same = sameFor(src, item.block, item.from, item.to, day, sug.same_as ?? null);
      const blank = (field: string) => sug.blanks.includes(field);
      const linked = () => accepted("link");
      if (same && linkWins(kind, sug.confidence, same.p)) actions.push({ label: `Link to ${same.record.title}`, same: true, run: run(() => linkItem(() => linkTo(item.from, item.to, item.text, same.record), "link")) });
      const all = batchFor(item);
      if (all) actions.push({ label: `${all.summary}…`, batch: true, run: () => { setIndex(0); showBatch(all); const o = open(); if (menuEl && o) place(menuEl, o); } });
      const proposed = {
        kind,
        title: blank("title") ? "" : f.title || localTitle(item.from, item.to),
        when: kind === "event" ? (blank("starts_at") ? "" : f.starts_at || "") : tf.scheduled_at || tf.due_on || "",
        end: kind === "event" && !blank("ends_at") ? f.ends_at || "" : ""
      };
      actions.push({ label: kind === "task" ? "Create task…" : "Create event…", card: kind, run: () => showCard({
        ...proposed,
        at: item.at,
        same,
        from: item.from,
        to: item.to,
        text: item.text,
        done: (made) => {
          accepted(kind);
          const now = accept(src, item.text, made, day);
          if (now) src.edited(item.key, made, cardFields(proposed), now);
        },
        linked
      }, sug.confidence) });
    } else {
      // Linking to what the user has comes before making something new.
      const entries = entriesFor(src, sug);
      for (const entry of entries) actions.push(linkAction(entry, run(() => linkWords(linkFor(entryRef(entry), item.text), "link"))));
      const person = src.person;
      if (sug.kind === "person") {
        // Beside someone of that name, the details may be theirs.
        const details = person && !entries.length ? person.details(f) : {};
        said = detailsText(details, src.dateOrder());
        if (person) actions.push({ label: `Add to ${person.collection}`, run: run(() => void whileMaking("person", [item.text], async () => {
          const ref = await person.add(f.name, details);
          if (ref?.kind !== "record") return;
          accepted("person");
          const block = blockIndex(item.from);
          const link = linkOver(item, linkFor(ref, item.text));
          remember(block, "Added", f.name, { link }, { type: "person", id: ref.recordId, extensionId: ref.extensionId });
        }).catch(() => {})) });
      } else {
        const title = f.title;
        const note = src.note(title);
        // The open note's own name is neither linked nor made again.
        const own = ownTitle(src, title);
        if (note && !own) actions.push(linkAction({ name: noteTitle(note) }, run(() => linkWords(linkFor({ kind: "note", ...note }, item.text), sug.kind))));
        else if (!note && !own && !entries.length) actions.push({ label: "Create note", run: run(() => { const made = src.createNote(title); accepted(sug.kind); linkOver(item, linkFor({ kind: "note", ...made }, item.text)); }) });
      }
    }
    // Above a lone link stand the words in the note; the card names the rest.
    const head = actions.length === 1 && actions[0].to ? item.text : name;
    actions.push({ label: "Dismiss", slot: "dismiss", run: run(() => dismiss([aiDismissal(item, src)], item.from)) });
    return [{ head, icon: iconFor(sug.kind), notes: said ? [said] : undefined, actions }];
  }

  const menu = createMemo(() => {
    const src = source();
    const o = open();
    if (!src || !o) return [];
    const run = (fn: () => void) => () => { close(); fn(); };
    const s = shown();
    const p = s ? null : placed.get(o.key);
    const groups = o.keys ? lineGroups(o.keys, src, run) : s ? localGroups(s, src, run) : p ? aiGroups(p, src, run) : [];
    if (!groups.length) return [];
    const words = related();
    if (words == null) {
      if (!o.keys) groups[0].actions.push({ label: "Find related", slot: "more", run: () => { setIndex(0); setRelated(term()); } });
    } else {
      const found = src.related(words);
      groups.push({ head: "Related", notes: found.length ? undefined : ["Nothing related on this device"], actions: found.map((r) => ({ label: r.label, run: run(r.open) })) });
    }
    let start = 0;
    return groups.map((g) => { const main = g.actions.filter((a) => !a.slot); const at = start; start += main.length; return { ...g, main, start: at }; });
  });
  const all = () => menu().flatMap((g) => g.actions);
  // What the arrow keys move through: the menu's items, then Dismiss.
  const actions = () => [...menu().flatMap((g) => g.main), ...all().filter((a) => a.slot === "dismiss")];
  const slotted = (slot: "dismiss" | "more") => all().filter((a) => a.slot === slot);

  // The words the open menu is about, for the ask box.
  function menuText() {
    const s = shown();
    if (s) return s.text;
    const o = open();
    const key = o?.keys?.find((k) => placed.has(k) || matchAt(k)) ?? o?.key ?? "";
    const item = placed.get(key)?.item ?? matchAt(key);
    return (o?.keys && item ? blockAt(item.from)?.text : item?.text) ?? "";
  }

  // Opens the card of the words the caret is in, if any: a match on the
  // device first, then the AI's. Elsewhere in the paragraph, its dot's.
  function openAtCaret() {
    const at = edit.caret();
    if (at == null) return false;
    const s = latest.visible.find((v) => at >= v.from && at <= v.to);
    const x = s ? null : (latest.extra ?? []).find((v) => at >= v.from && at <= v.to);
    const hit = s ?? x;
    const block = hit && blockAt(hit.from);
    if (hit) { hooks.onPick(hit.key, block ? around([block]) : anchorOf(hit.from)); return true; }
    const dot = dotsOf(latest, 0).find((d) => d.blocks.some((b) => at >= b.from && at <= b.from + b.text.length));
    if (dot) pickDot(dot);
    return !!dot;
  }

  // On a dot, whose own Enter and Space open the card: with its card open and
  // the focus still here, the keys move through it as from the editor.
  // Another dot's card only closes, on Escape.
  function dotKey(e: KeyboardEvent, d: Dot) {
    if (!open() || !["Enter", "Escape", "ArrowDown", "ArrowUp"].includes(e.key)) return;
    if (!isOpen(d)) { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeMenu(); } return; }
    if (e.repeat && e.key === "Enter") e.preventDefault();
    else key(e);
  }

  // The row that Enter would choose, for a screen reader: the focus stays on
  // the dot or in the editor while the arrow keys move through the menu.
  const highlighted = () => (open() && !card() && !batch() && (keyed() || returnTo) ? actions()[index()]?.label ?? "" : "");

  function key(e: KeyboardEvent) {
    if (card() || batch()) {
      if (e.key !== "Escape") { closeMenu(); return false; }
      leave();
      e.preventDefault();
      e.stopPropagation();
      return true;
    }
    if (!open()) {
      if (e.key !== "Enter" || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !openAtCaret()) return false;
      e.preventDefault();
      e.stopPropagation();
      return true;
    }
    const n = actions().length;
    if (e.key === "Escape") leave();
    else if (e.key === "ArrowDown" && n) { setKeyed(true); setIndex((index() + 1) % n); }
    else if (e.key === "ArrowUp" && n) { setKeyed(true); setIndex((index() - 1 + n) % n); }
    else if (e.key === "Enter" && n) actions()[index()]?.run();
    else { closeMenu(); return false; }
    e.preventDefault();
    e.stopPropagation();
    return true;
  }

  function askKey(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.key === "Escape") { e.preventDefault(); leave(); return; }
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    const q = question().trim();
    const ask = source()?.ask;
    if (!q || !ask) return;
    const text = menuText();
    close(false);
    ask(q, text);
  }

  function cardKey(e: KeyboardEvent) {
    e.stopPropagation();
    const c = card();
    if (!c) return;
    if (e.key === "Escape") { e.preventDefault(); leave(); return; }
    if (e.key !== "Enter" || e.isComposing || (e.target as HTMLElement).tagName === "BUTTON") return;
    e.preventDefault();
    if (c.same && c.linkFirst) linkSame(c);
    else addCard(c);
  }

  function batchKey(e: KeyboardEvent) {
    e.stopPropagation();
    const b = batch();
    if (!b) return;
    if (e.key === "Escape") { e.preventDefault(); leave(); return; }
    if (e.key !== "Enter" || e.isComposing || (e.target as HTMLElement).tagName === "BUTTON") return;
    e.preventDefault();
    void addBatch(b);
  }

  // Below its anchor, or above it when the window has no room below. With
  // room in neither, at the foot of the window.
  function place(el: HTMLElement, o: Open) {
    if (o.dock || o.sheet) return;
    queueMicrotask(() => {
      const height = el.getBoundingClientRect().height;
      const safe = safeEdges();
      const highest = 8 + safe.top;
      const lowest = window.innerHeight - 8 - safe.bottom - height;
      if (o.below > lowest) el.style.top = `${o.above - height > highest ? o.above - height : Math.max(highest, lowest)}px`;
    });
  }

  // The words the open card or menu is about.
  function openSpan() {
    const key = open()?.key;
    const s = latest.visible.find((v) => v.key === key);
    return s ?? placed.get(key ?? "")?.item ?? null;
  }

  const askBox = () => (
    <Show when={source()?.ask}>
      <input class="sg-ask" type="text" placeholder="Ask about this…" aria-label="Ask AI about this" value={question()} onInput={(e) => setQuestion(e.currentTarget.value)} onKeyDown={askKey} />
    </Show>
  );
  const asCard = (a: Action | undefined, active = false): CardAction | null => (a ? { label: a.label, run: a.run, active } : null);

  // A kept answer: the question, the words it was about, and the answer.
  const answerView = (c: Accessor<NoteComment>) => {
    const data = () => c().data;
    const dismiss = () => { const id = c().id; close(); source()?.dismissComment(id); };
    return (
      <SuggestCard label="Answer" icon={MessageCircle} head={<SuggestText title={data()?.question}>{data()?.question ?? "Answer on a locked note"}</SuggestText>}
        dismiss={{ label: "Dismiss", run: dismiss }}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape") { e.preventDefault(); close(); } }}>
        <Show when={data()} fallback={<SuggestNote>This device has no key for it.</SuggestNote>}>{(d) => (
          <>
            <SuggestNote>“{d().quote.length > QUOTE_SHOWN ? `${d().quote.slice(0, QUOTE_SHOWN)}…` : d().quote}”</SuggestNote>
            <div class="sg-answer" data-waiting={d().answer == null ? "" : undefined} aria-live="polite">{d().answer != null ? proseDates(d().answer!) : "Working…"}</div>
          </>
        )}</Show>
      </SuggestCard>
    );
  };

  // The heading of the open card, and the line that says what its main button
  // writes. One card is open at a time.
  const headId = createUniqueId();
  const aboutId = createUniqueId();

  const checkOpen = () => checksShown.get(open()?.key ?? "") ?? null;

  // A mistake: what is wrong, and the words to write instead when there are any.
  const checkView = (c: Accessor<CheckShown>) => {
    const fix = () => c().check.fix;
    const apply = () => {
      const { from, to, check } = c();
      close();
      if (edit.text(from, to) === check.quote) edit.link(from, to, { kind: "text", markdown: check.fix });
    };
    const dismissIt = () => {
      const { dismissKey, check, from } = c();
      close();
      dismiss([{ kind: "check", of: { key: dismissKey, text: check.quote } }], from);
    };
    return (
      <SuggestCard label="Check" icon={SpellCheck} head={<SuggestText id={headId} title={c().check.quote}>“{c().check.quote}”</SuggestText>}
        primary={fix() ? { label: "Apply", run: apply, describedBy: `${headId} ${aboutId}` } : null}
        dismiss={{ label: "Dismiss", run: dismissIt }}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape") { e.preventDefault(); close(); } }}>
        <SuggestNote>{c().check.message}</SuggestNote>
        <Show when={fix()}><div id={aboutId} class="sg-answer">“{fix()}”</div></Show>
      </SuggestCard>
    );
  };

  const valueOpen = () => {
    const key = open()?.key;
    return key?.startsWith(VALUE) ? valuesShown.get(key.slice(VALUE.length)) ?? null : null;
  };

  // A line's value: the number to confirm or change, in the value's unit.
  const valueView = (c: Accessor<ValueShown>) => {
    const v = () => c().value;
    const [typed, setTyped] = createSignal(editableNumber(v().number, NUMBER_LOCALE));
    // A sum works too ("2*150"); a unit typed with it is kept.
    const number = (): Estimate | null => {
      const t = typedValue(typed(), NUMBER_LOCALE);
      return t && { number: t.number, unit: t.currency || !t.unit ? v().unit : t.unit };
    };
    const decide = (decision: "confirmed" | "typed" | "dismissed", value: (Estimate & { written?: boolean }) | null, key = c().line.key, text = c().line.text) => {
      close();
      source()?.values?.decide(key, decision, text, value);
      edit.refresh();
    };
    const confirm = () => {
      const n = number();
      if (n) decide(n.number === v().number && n.unit === v().unit ? "confirmed" : "typed", n);
    };
    // Writes " — 450 kcal" at the end of the line; the new line's value is
    // then counted without showing it twice.
    const insert = () => {
      const n = number();
      if (!n) return;
      const { block, line } = c();
      const end = block.from + block.text.trimEnd().length;
      const words = ` — ${valueText(n, NUMBER_LOCALE)}`;
      close();
      edit.link(end, end, { kind: "text", markdown: words });
      const text = line.text + words;
      source()?.values?.decide(lineKey(line.context, text), "typed", text, { ...n, written: true });
      edit.refresh();
    };
    // Not offered where notes are encrypted: the line's words would be kept
    // in plain storage.
    const rememberIn = () => {
      const spec = source()?.values?.spec();
      const scope = spec ? rememberScope(spec) : null;
      return scope && !scope.sealed ? scope : null;
    };
    const remember = () => {
      const n = number();
      const scope = rememberIn();
      if (!n || !scope) return;
      rememberValue(scope, c().line.text, n);
      decide("confirmed", n);
    };
    return (
      <SuggestCard label="Value" icon={Calculator} head={<SuggestText title={c().line.text}>{plainLine(c().line.text)}</SuggestText>}
        primary={{ label: "Confirm", run: confirm, disabled: !number() }}
        dismiss={{ label: "Not this", run: () => decide("dismissed", null) }}
        more={[{ label: "Insert as text", run: insert, disabled: !number() }, ...(rememberIn() ? [{ label: "Remember this value", run: remember, disabled: !number() }] : [])]}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") { e.preventDefault(); close(); }
          if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") { e.preventDefault(); confirm(); }
        }}>
        <label class="sg-value">
          <input class="sg-value-input" aria-label={`Value in ${v().unit}`} inputMode="decimal" value={typed()} onInput={(e) => setTyped(e.currentTarget.value)} />
          <span>{v().unit}</span>
        </label>
        <Show when={!v().confirmed}><SuggestNote>Estimated by AI. Only confirmed values count in totals.</SuggestNote></Show>
      </SuggestCard>
    );
  };

  // The menu of a match with several ways to act: one way is the primary
  // button, more are listed.
  const menuView = () => {
    const main = () => menu().flatMap((g) => g.main);
    const lone = () => (menu().length === 1 && main().length === 1 ? main()[0] : undefined);
    const dismiss = () => slotted("dismiss")[0];
    const first = () => menu()[0];
    const target = () => lone()?.to;
    // Without the name when the heading reads the same.
    const about = () => {
      const to = target();
      if (!to || to.name.toLowerCase() === first()?.head.toLowerCase()) return to?.collection;
      return to.collection ? `${to.name} (${to.collection})` : to.name;
    };
    const primary = (): CardAction | null => {
      const card = asCard(lone(), keyed() && index() === 0);
      return card && target() ? { ...card, label: "Link", describedBy: about() ? `${headId} ${aboutId}` : headId } : card;
    };
    return (
      <SuggestCard label={first()?.head || "Suggestion"} icon={first()?.icon ?? Link2} head={<SuggestText id={headId} title={first()?.head}>{first()?.head || openSpan()?.text}</SuggestText>}
        primary={primary()} dismiss={asCard(dismiss(), keyed() && index() === main().length)} more={slotted("more").map((a) => asCard(a)!)} extra={source()?.ask && menuText() ? askBox() : undefined}>
        <Show when={!lone()} fallback={<Show when={about()} fallback={<For each={first()?.notes ?? []}>{(note) => <SuggestNote>{note}</SuggestNote>}</For>}>{(name) => <SuggestNote id={aboutId}>{name()}</SuggestNote>}</Show>}>
          <For each={menu()}>{(g, gi) => (
            <div class="sg-group" role="menu" aria-label={g.head || "Suggestion"}>
              <Show when={gi() > 0 && g.head}><div class="sg-subhead">{g.head}</div></Show>
              <For each={g.notes ?? []}>{(note) => <SuggestNote>{note}</SuggestNote>}</For>
              <For each={g.main}>{(a, i) => <SuggestItem label={a.label} active={g.start + i() === index()} onHover={() => setIndex(g.start + i())} onClick={a.run} />}</For>
            </div>
          )}</For>
        </Show>
      </SuggestCard>
    );
  };

  const cardView = (c: Accessor<Card>) => {
    const fmt = () => source()?.timeFormat() ?? "24h";
    const noteTitle = () => source()?.self()[0] ?? null;
    const readings = createMemo(() => weekdayReadings(c().text, source()?.dateOrder() ?? null));
    const day = () => c().when.slice(0, 10);
    // Named only while the card is on the date as read.
    const wrote = () => (readings()?.date === day() ? readings()!.word : null);
    // The reading the card is not on, while it is on one of the two.
    const otherReading = () => {
      const r = readings();
      return !r ? null : day() === r.date ? r.weekdayDate : day() === r.weekdayDate ? r.date : null;
    };
    const focus = (el: HTMLElement) => queueMicrotask(() => el.focus());
    const pick = (value: string) => {
      const at = c().at;
      if (!at || !value) return patchCard({ when: value, ...(at ? { end: "" } : {}) });
      patchCard({ when: `${value}T${at.time}`, end: c().kind === "event" && at.end && at.end > at.time ? `${value}T${at.end}` : "" });
    };
    const add = (): CardAction => ({ label: "Add", run: () => addCard(c()), disabled: !canAdd(c()) });
    const link = (): CardAction | null => {
      const same = c().same;
      return same ? { label: c().linkFirst ? "Link" : `Link to ${same.record.title}`, run: () => linkSame(c()), describedBy: aboutId } : null;
    };
    const primary = () => (c().same && c().linkFirst ? link() : add());
    // The other kind of record, the grouped card, then the full form.
    const more = (): CardAction[] => [
      ...(c().same && c().linkFirst ? [add()] : c().same ? [link()!] : []),
      ...all().filter((a) => !a.slot && !a.same && (a.batch || (a.card && a.card !== c().kind))).map((a) => asCard(a)!),
      { label: "More…", run: () => moreCard(c()) }
    ];
    const dismiss = (): CardAction => asCard(slotted("dismiss")[0]) ?? { label: "Dismiss", run: () => close() };
    return (
      <SuggestCard label={c().kind === "event" ? "New event" : "New task"} icon={iconFor(c().kind)} role="dialog" onKeyDown={cardKey}
        head={<SuggestTitle value={c().title} placeholder="Title" onInput={(title) => patchCard({ title })} ref={focus} />}
        primary={primary()} dismiss={dismiss()} more={more()} extra={askBox()}>
        <Show when={c().same}>{(same) => (
          <SuggestNote id={aboutId}>Same as {same().record.title}{same().record.start || same().record.due ? `, ${whenText((same().record.start || same().record.due)!, fmt())}` : ""}</SuggestNote>
        )}</Show>
        <div class="sg-chips">
          <Show when={c().editing} fallback={
            <SuggestChip icon={CalendarDays} blank={!c().when} label={c().when ? `Change ${c().kind === "event" ? "time" : "due date"}${wrote() ? `, ${whenText(c().when, fmt())}, you wrote ${wrote()}` : ""}` : undefined} onClick={() => patchCard({ editing: true })}>
              {c().when ? whenText(c().when, fmt()) : c().at ? `${timeLabel(c().at!.time, fmt())}, add day` : c().kind === "event" ? "Add time" : "Add due date"}
              <Show when={wrote()}>{(w) => <>{" "}<span class="sg-chip-aside">you wrote {w()}</span></>}</Show>
            </SuggestChip>
          }>
            <input class="sg-chip-input" type={!c().at && (c().kind === "event" || c().when.includes("T")) ? "datetime-local" : "date"} aria-label={c().kind === "event" ? "When" : "Due"} value={c().at ? day() : c().kind === "event" && c().when && !c().when.includes("T") ? `${c().when}T09:00` : c().when} onChange={(e) => pick(e.currentTarget.value)} ref={focus} />
          </Show>
          <Show when={!c().editing && otherReading()}>{(d) => {
            const when = () => d() + c().when.slice(10);
            // Always the weekday, which is what tells the two readings apart.
            const text = () => {
              const [y, m, day] = d().split("-").map(Number);
              const date = new Date(y, m - 1, day);
              const time = c().when.slice(11);
              return `${fmtWeekday(date)} ${fmtDayMonth(date)}${time ? ` ${timeLabel(time, fmt())}` : ""}`;
            };
            return <SuggestChip label={`Use ${text()} instead`} onClick={() => patchCard({ when: when() })}>or {text()}</SuggestChip>;
          }}</Show>
          <For each={c().who}>{(w) => <SuggestChip icon={UserRound}>{w.name}</SuggestChip>}</For>
          <Show when={noteTitle()}>{(t) => <SuggestChip icon={FileText}>{t()}</SuggestChip>}</Show>
        </div>
      </SuggestCard>
    );
  };

  const batchView = (b: Accessor<Batch>) => {
    const fmt = () => source()?.timeFormat() ?? "24h";
    const checked = () => b().rows.length - skipped().size;
    const toggle = (row: BatchRow) => setSkipped((s) => { const next = new Set(s); if (!next.delete(row)) next.add(row); return next; });
    return (
      <SuggestCard label={b().summary} icon={ListChecks} role="dialog" onKeyDown={batchKey} head={<SuggestText>{b().summary}</SuggestText>}
        primary={{ label: checked() ? `Add ${checked()}` : "Add", run: () => void addBatch(b()), disabled: !checked() }} dismiss={{ label: "Dismiss", run: () => close() }}
        more={all().filter((a) => a.card).map((a) => asCard(a)!)}>
        <ul class="sg-batch">
          <For each={b().rows}>{(row, i) => (
            <li>
              <label>
                <input type="checkbox" checked={!skipped().has(row)} onChange={() => toggle(row)} ref={(el) => { if (i() === 0) queueMicrotask(() => el.focus()); }} />
                <span class="sg-batch-title" title={row.title}>{row.title}</span>
                <Show when={row.when}><span class="sg-batch-when">{whenText(row.when, fmt())}</span></Show>
              </label>
            </li>
          )}</For>
        </ul>
      </SuggestCard>
    );
  };

  let menuEl: HTMLDivElement | undefined;
  const panel = (o: Accessor<Open>) => (
    <div class="suggest-menu" data-dock={o().dock ? "" : undefined} data-sheet={o().sheet ? "" : undefined}
      style={o().dock ? { top: `${o().dock!.top}px`, left: `${o().dock!.left}px`, width: `${o().dock!.width}px` } : o().sheet ? {} : { top: `${o().below}px`, left: `${o().left}px` }}
      onMouseDown={(e) => { if (!(e.target as HTMLElement).closest("input")) e.preventDefault(); }}
      onFocusOut={(e) => { if (!menuEl?.contains(e.relatedTarget as Node)) close(false); }}
      ref={(el) => { menuEl = el; place(el, o()); }}>
      <Show when={valueOpen()} fallback={<Show when={checkOpen()} fallback={<Show when={answerOpen()} fallback={<Show when={batch()} fallback={<Show when={card()} fallback={menuView()}>{cardView}</Show>}>{batchView}</Show>}>{answerView}</Show>}>{checkView}</Show>}>{valueView}</Show>
    </div>
  );

  const view = (
    <>
      <Show when={hostEl()}>{(host) => (
        <Portal mount={host()}>
          <div class="sg-rows" data-mode={mode()} style={{ left: `${geom().left + lane().left}px`, width: `${lane().width}px`, "--sg-room": `${geom().free - lane().left - lane().width}px` }}>
            <For each={rows()}>{(r) => (
              <SuggestRow label={r.label} top={r.top} icon={iconFor(r.kind)} compact={mode() === "dots"} open={open()?.key === r.key}
                onPick={() => hooks.onPick(r.key, anchorOf(r.from))} />
            )}</For>
          </div>
          <div class="sg-dots" style={{ "--sg-room": `${geom().free - dotAt().button - DOT_BUTTON / 2}px`, "--sg-text": `${DOT_BUTTON / 2 - dotAt().button}px` }}>
            <For each={tints()}>{(box) => <MarkTint box={box} hue={box.hue} strong />}</For>
            {/* By id, so a focused dot stays its paragraph's while the editor draws other lines. */}
            <For each={dots().map((d) => d.id)}>{(id) => {
              const d = createMemo<Dot>((was) => dots().find((x) => x.id === id) ?? was!);
              return (
                <MarkDot x={geom().left + dotAt().dot} shift={dotAt().dot - dotAt().button} y={d().y} hue={dotHue(d().ai)} kind={d().outdated ? "outdated" : "proposal"}
                  label={dotLabel(d())} open={isOpen(d())}
                  onPointerEnter={(e) => { if (e.pointerType !== "touch") point(id); }} onPointerLeave={unpoint} onFocus={() => point(id)} onBlur={() => point(null)}
                  onMouseDown={(e) => e.preventDefault()} onKeyDown={(e) => dotKey(e, d())} onClick={(e) => pickDot(d(), e.detail === 0 ? e.currentTarget : null)} />
              );
            }}</For>
            <Show when={preview()}>{(p) => (
              <div class="sg-preview" data-below={p().below ? "" : undefined} aria-hidden="true" style={{ top: `${p().top}px`, left: `${p().left}px`, width: `${p().width}px` }}>
                <div onPointerEnter={() => point(hot())} onPointerLeave={unpoint} onMouseDown={(e) => e.preventDefault()} onClick={() => point(null)}><For each={p().labels}>{(label) => <span>{label}</span>}</For></div>
              </div>
            )}</Show>
          </div>
          {/* By id, so a line's fade doesn't start over with each frame. */}
          <For each={lines().map(lineId)}>{(id) => {
            const l = createMemo<LineNote>((was) => lines().find((x) => lineId(x) === id) ?? was!);
            const spot = () => spots().get(id);
            const button = (label: string, key: string) => (
              <>{" "}<button type="button" class="suggest-line-action" onMouseDown={(e) => e.preventDefault()} onPointerEnter={() => setHotLine(l().key)} onPointerLeave={() => setHotLine(null)} onFocus={() => setHotLine(l().key)} onBlur={() => setHotLine(null)}
                onClick={(e) => { if (e.detail === 0) edit.focus(); setHotLine(null); lineAction(key); }}>{label}</button></>
            );
            onCleanup(() => { lineEls.delete(id); setHotLine((k) => (k === l().key ? null : k)); });
            return (
              <span class="suggest-line" classList={{ "suggest-line-fades": !!l().fades }} data-line={l().key} title={l().title} ref={(el) => { lineEls.set(id, el); }}
                style={spot() ? { left: `${spot()!.left}px`, top: `${spot()!.top}px`, "line-height": `${spot()!.height}px` } : { visibility: "hidden" }}>
                {l().text}
                <Show when={l().action}>{(label) => button(label(), l().key)}</Show>
                <Show when={l().offer}>{(offer) => button(offer().label, offer().key)}</Show>
              </span>
            );
          }}</For>
          <div class="sr-only" role="status">{highlighted() || told()}</div>
          <div class="sr-only" role="status">{added()}</div>
          <Show when={open()?.dock && (valueOpen() || checkOpen() || answerOpen() || card() || batch() || menu().length) ? open() : null}>{(o) => panel(o)}</Show>
        </Portal>
      )}</Show>
      <Show when={open() && !open()!.dock && (valueOpen() || checkOpen() || answerOpen() || card() || batch() || menu().length) ? open() : null}>
        {(o) => <Portal>{panel(o)}</Portal>}
      </Show>
    </>
  );

  // Whether focus moving to `target` stays in the menu, so the editor's
  // blur leaves it open.
  const holdsFocus = (target: EventTarget | null) => !!menuEl && open() != null && menuEl.contains(target as Node);

  // A docked card scrolls with its line; only the floating popover and
  // sheet close on scroll, and not when the scroll is inside the card.
  const scrolled = (target: EventTarget | null) => {
    if (!open() || open()!.dock || (menuEl && target instanceof Node && menuEl.contains(target))) return;
    close(false);
  };
  // Runs `load`, which puts text from outside this editor in it.
  const outside = (load: () => void) => {
    arriving = true;
    try { load(); } finally { arriving = false; }
  };
  // Whether the editor's own undo or redo adds or removes a task made here.
  // Another editor doesn't know those tasks, so it can't take over the list.
  const undoRemoves = () => past.length > 0 || unlinked.length > 0 || autos.some(madeLinkedTask);
  return { hooks, key, view, outside, undoRemoves, holdsFocus, close: () => close(false), scrolled, measure: measureSoon, openAtCaret: () => { edit.focus(); openAtCaret(); } };
}

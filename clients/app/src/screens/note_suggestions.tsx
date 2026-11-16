import { createEffect, createMemo, createSignal, on, For, Show, type Accessor } from "solid-js";
import { Portal } from "solid-js/web";
import { referenceHref, referenceLabel, referenceMarkdown } from "../references";
import { dayLabel, timeLabel, SuggestionTracker, Vocabulary, type Known, type Result, type Shown, type SuggestionRef } from "../suggestions";
import { isoDate } from "../format";
import { useStore } from "../solid";
import type { Store } from "../store";
import { hostFor } from "../extensions/host";
import { coreRef, savedName } from "../links";
import { suggestionSaves, suggestionsOn } from "../suggest_setting";
import { knownTags } from "./shared_fields";
import type { Nav } from "./shell";
import type { SuggestHooks } from "../editor/suggest";

// What a note editor needs to offer suggestions while writing: the records
// to match, and what the menu's actions do outside the editor.
export interface SuggestSource {
  on: Accessor<boolean>;
  known: Accessor<Known>;
  // The note's own title and aliases, never suggested inside it.
  self: Accessor<string[]>;
  timeFormat: () => string;
  open: (ref: SuggestionRef) => void;
  // `title` is the line with the day and time phrase taken out.
  create: (kind: "event" | "task", when: Extract<SuggestionRef, { kind: "date" }>, title: string) => void;
}

// How the editor puts a link where the match was, and reads its line.
export interface SuggestEdit {
  link: (from: number, to: number, link: Link) => void;
  lineAt: (pos: number) => string;
  // The selection head, and where the menu goes for a match at `pos`.
  caret: () => number | null;
  anchor: (pos: number) => DOMRect;
  focus: () => void;
  refresh: () => void;
  composing: () => boolean;
  focused: () => boolean;
}

// What "Link" writes, as Markdown and as the rich editor's node.
export type Link =
  | { kind: "wikilink"; markdown: string }
  | { kind: "reference"; markdown: string; href: string; label: string }
  | { kind: "text"; markdown: string };

// The link for `ref` in place of `text`, or null when the name cannot be
// written as one.
export function linkFor(ref: SuggestionRef, text: string): Link | null {
  if (ref.kind === "note") {
    if (/[[\]|#^\n]/.test(ref.title)) return null;
    const label = text.toLowerCase() === ref.title.toLowerCase() || /[[\]|\n]/.test(text) ? "" : `|${text}`;
    return { kind: "wikilink", markdown: `[[${ref.title}${label}]]` };
  }
  if (ref.kind === "person") {
    const name = ref.saved ?? ref.name;
    return { kind: "reference", markdown: referenceMarkdown(ref.prefix, name, ref.extensionId, ref.recordId), href: referenceHref(ref.extensionId, ref.recordId), label: referenceLabel(ref.prefix, name) };
  }
  if (ref.kind === "tag") return /^[\p{L}\p{N}_/-]+$/u.test(ref.name) ? { kind: "text", markdown: `#${ref.name}` } : null;
  return null;
}

// The line a task or event is made from: without the phrase, list markers
// and a trailing "at" or "on" the phrase left behind.
export function titleFrom(line: string, phrase: string) {
  const at = line.toLowerCase().indexOf(phrase.toLowerCase());
  const rest = at < 0 ? line : line.slice(0, at) + " " + line.slice(at + phrase.length);
  return rest
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
    .replace(/^#{1,6}\s+/, "")
    .replace(/\s+/g, " ")
    .replace(/\s+(?:at|on|by|due)\s*$/i, "")
    .replace(/[\s,;:.-]+$/, "")
    .trim();
}

// People records read once per editor and again when extension records
// change; the picker's search returns too few to match against.
const PEOPLE_LIMIT = 500;
const PEOPLE = "people";

type Names = Known["notes"];
const sameNames = (a: Names, b: Names) => a.length === b.length && a.every((n, i) => n.id === b[i].id && n.title === b[i].title && n.aliases.join("\n") === b[i].aliases.join("\n"));
const sameList = (a: string[], b: string[]) => a.join("\n") === b.join("\n");

// The source of a note's suggestions from the store: its notes, tags and
// People records, the setting, and the create flows.
export function suggestSource(store: Store, nav: Pick<Nav, "go">, page: { pageId: Accessor<string | null>; self: Accessor<string[]>; open: (link: { wiki?: string; href?: string; text?: string }) => void }): SuggestSource {
  const watched = useStore(store);
  const [enabled, setEnabled] = createSignal(false);
  let asked = 0;
  createEffect(on(suggestionSaves, () => {
    const current = ++asked;
    void suggestionsOn(store).then((on) => { if (current === asked) setEnabled(on); });
  }));
  const notes = createMemo<Names>(() => watched().noteNames().map(({ page: p, aliases }) => ({ id: p.id, title: p.title, aliases })), [], { equals: sameNames });
  const tags = createMemo(() => (watched(), knownTags(store)), [], { equals: sameList });
  const self = createMemo(() => page.self().map((s) => s.trim()).filter(Boolean), [], { equals: sameList });
  const recordsVersion = createMemo(() => watched().extensionRecordsVersion);
  const [people, setPeople] = createSignal<Known["people"]>([]);
  let request = 0;
  createEffect(on([enabled, recordsVersion], async ([wanted]) => {
    const host = hostFor(store);
    const current = ++request;
    if (!wanted || !host) return;
    const claims = host.references().filter((c) => c.extensionId === PEOPLE);
    const found = await Promise.all(claims.map(async (claim) => {
      const [rows, saved] = await Promise.all([host.findReferences(claim, "", PEOPLE_LIMIT).catch(() => []), savedName(store, claim)]);
      return rows.map((r) => ({ extensionId: claim.extensionId, recordId: r.id, name: r.title, prefix: claim.prefix, saved: saved ?? undefined, aliases: r.subtitle ? [r.subtitle] : [] }));
    }));
    if (current === request) setPeople(found.flat());
  }));
  const known = createMemo<Known>(() => ({ notes: notes(), people: people(), tags: tags() }));

  return {
    on: enabled,
    known,
    self,
    timeFormat: () => store.timeFormat,
    open(ref) {
      if (ref.kind === "note") page.open({ wiki: ref.title });
      else if (ref.kind === "person") page.open({ href: referenceHref(ref.extensionId, ref.recordId), text: referenceLabel(ref.prefix, ref.name) });
      else if (ref.kind === "tag") nav.go(`tag/${encodeURIComponent(ref.name)}`);
    },
    async create(kind, when, title) {
      const date = when.date ?? isoDate(new Date());
      const [y, m, d] = date.split("-").map(Number);
      const [hh, mm] = (when.time ?? store.pref("work_start")).split(":").map(Number);
      const start = new Date(y, m - 1, d, hh || (when.time ? 0 : 9), mm || 0);
      const pageId = page.pageId();
      // The day and time are read here, so the line, which may be from an
      // encrypted note, is not sent to be parsed.
      if (kind === "task") {
        const { taskEditor } = await import("./task_editor");
        void taskEditor(store, { patch: { title, page_id: pageId, due_on: when.date, scheduled_at: when.time ? start.toISOString() : null }, parseTitle: false });
        return;
      }
      const { eventEditor } = await import("./calendar");
      void eventEditor(store, { title, parseTitle: false, start, end: new Date(start.getTime() + 3600000), recordRefs: pageId ? [coreRef("note", pageId)] : [] });
    }
  };
}

interface Action { label: string; run: () => void }
interface Group { head: string; actions: Action[] }
interface Open { key: string; below: number; above: number; left: number }

// Matches `.suggest-menu` in app.css.
const MENU_WIDTH = 240;
const MAX_REFS = 3;

function kindName(ref: SuggestionRef) {
  return ref.kind === "note" ? "Note" : ref.kind === "person" ? "Person" : ref.kind === "tag" ? "Tag" : "Date";
}

// The underlines' tracker and menu for one editor. The editor installs
// `hooks` in its plugin and hands keys to `key` before its own.
export function noteSuggestions(source: () => SuggestSource | null, edit: SuggestEdit) {
  const vocab = createMemo(() => {
    const s = source();
    return new Vocabulary(s?.on() ? s.known() : { notes: [], people: [], tags: [] }, s?.self() ?? []);
  });
  const tracker = new SuggestionTracker(vocab, { today: () => isoDate(new Date()), timeFormat: () => source()?.timeFormat() ?? "24h" });
  let latest: Result = { visible: [], plan: null };
  const [open, setOpen] = createSignal<Open | null>(null);
  const [index, setIndex] = createSignal(0);

  createEffect(on(vocab, () => edit.refresh(), { defer: true }));
  createEffect(on(() => source()?.on() ?? false, (on) => { if (!on) { tracker.reset(); setOpen(null); } }, { defer: true }));

  const hooks: SuggestHooks = {
    tracker,
    on: () => source()?.on() ?? false,
    focused: edit.focused,
    composing: edit.composing,
    onResult(result) {
      latest = result;
      const o = open();
      if (o && !result.visible.some((s) => s.key === o.key)) setOpen(null);
    },
    onPick(key, anchor) {
      setIndex(0);
      setOpen({ key, below: anchor.bottom + 4, above: anchor.top - 4, left: Math.max(8, Math.min(window.innerWidth - MENU_WIDTH - 8, anchor.left)) });
    }
  };

  const shown = (): Shown | null => latest.visible.find((s) => s.key === open()?.key) ?? null;

  function close(refocus = true) {
    setOpen(null);
    if (refocus) edit.focus();
  }

  function groups(s: Shown): Group[] {
    const src = source();
    if (!src) return [];
    const run = (fn: () => void) => () => { close(); fn(); };
    if (s.kind === "date") {
      const when = s.refs[0] as Extract<SuggestionRef, { kind: "date" }>;
      const head = [when.date ? dayLabel(when.date, isoDate(new Date())) : null, when.time ? timeLabel(when.time, src.timeFormat()) : null].filter(Boolean).join(" ");
      const title = () => titleFrom(edit.lineAt(s.from), s.text);
      return [{ head, actions: [
        { label: "Create event…", run: run(() => src.create("event", when, title())) },
        { label: "Create task…", run: run(() => src.create("task", when, title())) }
      ] }];
    }
    return s.refs.slice(0, MAX_REFS).map((ref) => {
      const link = linkFor(ref, s.text);
      const name = ref.kind === "note" ? ref.title : ref.kind === "person" ? ref.name : ref.kind === "tag" ? `#${ref.name}` : "";
      const actions: Action[] = [];
      if (link) actions.push({ label: ref.kind === "tag" ? "Tag" : "Link", run: run(() => edit.link(s.from, s.to, link)) });
      actions.push({ label: "Open", run: run(() => src.open(ref)) });
      return { head: `${kindName(ref)} · ${name}`, actions };
    });
  }

  const menu = createMemo(() => {
    const s = open() && shown();
    let start = 0;
    return (s ? groups(s) : []).map((g) => { const at = start; start += g.actions.length; return { ...g, start: at }; });
  });
  const actions = () => menu().flatMap((g) => g.actions);

  // Opens the menu of the underline the caret is in, if any.
  function openAtCaret() {
    const at = edit.caret();
    const s = at == null ? null : latest.visible.find((v) => at >= v.from && at <= v.to);
    if (s) hooks.onPick(s.key, edit.anchor(s.from));
    return !!s;
  }

  function key(e: KeyboardEvent) {
    if (!open()) {
      if (e.key !== "Enter" || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !openAtCaret()) return false;
      e.preventDefault();
      e.stopPropagation();
      return true;
    }
    const n = actions().length;
    if (e.key === "Escape") close();
    else if (e.key === "ArrowDown" && n) setIndex((index() + 1) % n);
    else if (e.key === "ArrowUp" && n) setIndex((index() - 1 + n) % n);
    else if (e.key === "Enter" && n) actions()[index()]?.run();
    else { setOpen(null); return false; }
    e.preventDefault();
    e.stopPropagation();
    return true;
  }

  // Below the underline, or above it when the window has no room below.
  function place(el: HTMLElement, o: Open) {
    queueMicrotask(() => {
      const height = el.getBoundingClientRect().height;
      if (o.below + height > window.innerHeight - 8 && o.above - height > 8) el.style.top = `${o.above - height}px`;
    });
  }

  const view = (
    <Show when={open() && menu().length ? open() : null}>
      {(o) => (
        <Portal>
          <div class="suggest-menu" role="menu" aria-label="Suggestion" style={{ top: `${o().below}px`, left: `${o().left}px` }} onMouseDown={(e) => e.preventDefault()} ref={(el) => place(el, o())}>
            <For each={menu()}>{(g) => (
              <div class="suggest-group">
                <Show when={g.head}><div class="suggest-head">{g.head}</div></Show>
                <For each={g.actions}>{(a, i) => (
                  <button type="button" role="menuitem" class="suggest-item" data-active={g.start + i() === index() ? "" : undefined} onMouseEnter={() => setIndex(g.start + i())} onClick={a.run}>{a.label}</button>
                )}</For>
              </div>
            )}</For>
          </div>
        </Portal>
      )}
    </Show>
  );

  return { hooks, key, view, close: () => close(false), openAtCaret: () => { edit.focus(); openAtCaret(); } };
}

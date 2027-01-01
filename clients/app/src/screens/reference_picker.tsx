import { createEffect, createMemo, createSignal, on, onCleanup, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { CaretMenu, stepIndex } from "./caret_menu";
import type { ReferenceEntry, ReferenceMatch } from "../extensions/host";
import { typedReference } from "../references";
import { iconElement } from "../extensions/icons";
import { typedWikilink } from "../editor/note_titles";
import { noteTitle } from "../format";
import type { Pill } from "../links";
import { COARSE, useMedia } from "../ui/responsive";
import { anchor, rectAnchor } from "../ui/anchored";
import { EmptyState, NothingMatches } from "../ui/empty-state";
import { nextTask } from "../next_task";
import type { ReferenceElement } from "@floating-ui/dom";

// What `[[` opens: the notes, to insert a [[wikilink]] to one.
export const WIKILINK_CLAIM: ReferenceEntry = {
  prefix: "[[", keyword: null, icon: "file", collection: "pages", title: "title", subtitle: null, view: "", extensionId: "aquamarine", extensionName: "Notes"
};

// `@` lists people (and any other extension that claims `@`), notes and
// tasks in one list; `+` lists projects.
export const MENTION = "@";
export const PROJECT = "+";
const PROJECT_CLAIM: ReferenceEntry = {
  prefix: "", keyword: "project", icon: "folder", collection: "project", title: "title", subtitle: null, view: "", extensionId: "aquamarine", extensionName: "Projects"
};

// Rows of the `@` list at most, shared out between its kinds.
const MENTION_ROWS = 8;

// A result and the claim it was found under.
interface Row { claim: ReferenceEntry; match: ReferenceMatch }

// Up to `limit` rows from `groups`, taken in turn so each kind shows, and
// returned kind by kind in the order given.
function shareRows<T>(groups: T[][], limit: number): T[][] {
  const taken = groups.map(() => 0);
  let left = limit;
  while (left > 0 && groups.some((g, i) => taken[i] < g.length)) {
    groups.forEach((g, i) => { if (left > 0 && taken[i] < g.length) { taken[i]++; left--; } });
  }
  return groups.map((g, i) => g.slice(0, taken[i]));
}

// What a note editor needs to offer references: the extensions' claims and
// a search over one claim's records.
export interface ReferenceSource {
  claims(): ReferenceEntry[];
  find(claim: ReferenceEntry, query: string): Promise<ReferenceMatch[]>;
  // Notes whose title matches, for `[[`.
  notes?(query: string): ReferenceMatch[];
  // The record's current name and icon, or null when it cannot be read.
  label(extensionId: string, recordId: string, saved: string): Promise<Pill | null>;
  // The pill to show from the saved label until `label` answers.
  saved(extensionId: string, recordId: string, saved: string): Pill;
  // For a row that makes something when picked, such as an agent's task:
  // what to insert in its place, taking `taken` characters before the
  // trigger too; null when nothing can be linked yet. Not called for rows
  // it answers null for synchronously.
  resolve?(claim: ReferenceEntry, match: ReferenceMatch, before: string): Promise<{ claim: ReferenceEntry; match: ReferenceMatch; taken: number } | null> | null;
  // Ask in place (G38): the agents "@" over a selection offers, and the ask
  // itself, with the member's words (empty when they gave none).
  askable?(): Promise<ReferenceMatch[]>;
  ask?(agent: ReferenceMatch, text: string, words: string): void;
}

// A selection "@" was typed over: its text and where it starts on screen.
export interface Selected { text: string; coords: () => { left: number; top: number; bottom: number } | null; context: Element }

interface Asking { text: string; anchor: ReferenceElement; query: string; agent: ReferenceMatch | null }

// Where the typed prefix is: `from` is its position in the editor, `before`
// the text from the start of the line or block to the cursor.
// `context` is the editor's element, which the list follows as it scrolls.
export interface Typed { before: string; from: (length: number) => number; to: number; coords: (pos: number) => { left: number; top: number; bottom: number } | null; context: Element }

// `prefix` is what opened the list: a claim's prefix or "<keyword>:".
// `before` is the text before the prefix.
interface Open { prefix: string; query: string; from: number; to: number; before: string; anchor: ReferenceElement }

const SEARCH_DELAY = 120;

// The list that opens on a claimed prefix. The editor reports the cursor
// with `update`, hands it keys with `key`, and inserts what is chosen.
// `expect`, when given, is the text from `from` to `to` the insert replaces;
// the editor inserts nothing when the text there has changed.
export function referencePicker(source: () => ReferenceSource | null, insert: (from: number, to: number, claim: ReferenceEntry, match: ReferenceMatch, expect?: string) => void) {
  const [open, setOpen] = createSignal<Open | null>(null);
  const coarse = useMedia(COARSE);
  // The extension chosen when several claim the prefix.
  const [chosen, setChosen] = createSignal<ReferenceEntry | null>(null);
  const [results, setResults] = createSignal<Row[]>([]);
  const [searching, setSearching] = createSignal(false);
  const [index, setIndex] = createSignal(0);
  // Escape closes the list until the person types somewhere else.
  let dismissedAt: number | null = null;
  // A trigger typed alone that Tab or the insert menu opened; one typed
  // alone otherwise only shows its hint.
  let openedAt: number | null = null;
  // The person moved through the rows with the arrow keys.
  let moved = false;
  // "@" typed over a selection: the agents to ask, then the ask's field.
  // The selection stays as it was, so the name is typed into the list.
  const [asking, setAsking] = createSignal<Asking | null>(null);
  // Every agent that can be asked, fetched once per "@"; the typed name
  // filters them at once, so Enter picks from what is shown.
  const [agents, setAgents] = createSignal<ReferenceMatch[] | null>(null);
  const askable = createMemo(() => {
    const all = agents();
    const q = asking()?.query.trim().toLowerCase() ?? "";
    return all && all.filter((m) => !q || m.title.toLowerCase().startsWith(q) || m.title.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)));
  });
  let askField: HTMLInputElement | undefined;
  let askRequest = 0;

  // Opens the agents for the selection; false when there is nothing to ask.
  function askOn(selected: Selected) {
    const s = source();
    if (!s?.askable || !selected.text.trim()) return false;
    close();
    setAgents(null);
    const current = ++askRequest;
    void s.askable().catch(() => []).then((found) => { if (current === askRequest) { setAgents(found); setIndex(0); } });
    const { coords, context } = selected;
    setAsking({ text: selected.text, anchor: rectAnchor(() => { try { return coords(); } catch { return null; } }, context), query: "", agent: null });
    return true;
  }
  function stopAsking() {
    setAsking(null);
    setAgents(null);
  }
  function pickAgent(i: number) {
    const a = asking();
    const agent = askable()?.[i];
    if (!a || !agent) return;
    setAsking({ ...a, agent });
    // After the editor has finished with the key or click that picked.
    nextTask(() => askField?.focus());
  }
  function sendAsk(words: string) {
    const a = asking();
    if (!a?.agent) return;
    stopAsking();
    source()?.ask?.(a.agent, a.text, words);
  }
  // Keys while the agents are listed: the name is typed into the list.
  function askKey(e: KeyboardEvent) {
    const a = asking();
    if (!a || a.agent) return false;
    const n = askable()?.length ?? 0;
    if (e.key === "Escape") stopAsking();
    else if (stepIndex(e.key, index(), n) != null) setIndex(stepIndex(e.key, index(), n)!);
    else if (e.key === "Enter" || e.key === "Tab") pickAgent(index());
    else if (e.key === "Backspace") { if (a.query) { setAsking({ ...a, query: a.query.slice(0, -1) }); setIndex(0); } else stopAsking(); }
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { setAsking({ ...a, query: a.query + e.key }); setIndex(0); }
    else return false;
    e.preventDefault();
    return true;
  }

  // The claims `@` searches together: those of extensions that claim it,
  // then agents, notes and tasks.
  const mentionClaims = (s: ReferenceSource) => [
    ...s.claims().filter((c) => c.prefix === MENTION),
    ...s.claims().filter((c) => c.extensionId === WIKILINK_CLAIM.extensionId && c.keyword === "agent"),
    ...(s.notes ? [WIKILINK_CLAIM] : []),
    ...s.claims().filter((c) => c.extensionId === WIKILINK_CLAIM.extensionId && c.keyword === "task")
  ];
  // The trigger characters in use.
  const prefixes = () => {
    const s = source();
    return s ? [...new Set([MENTION, PROJECT, ...s.claims().map((c) => c.prefix).filter(Boolean)])] : [];
  };
  // One list for every claim, with no first step to choose a kind.
  const merged = () => open()?.prefix === MENTION || open()?.prefix === PROJECT;
  const claims = () => {
    const o = open();
    const s = source();
    if (!o || !s) return [];
    if (o.prefix === WIKILINK_CLAIM.prefix) return [WIKILINK_CLAIM];
    if (o.prefix === MENTION) return mentionClaims(s);
    if (o.prefix === PROJECT) return [PROJECT_CLAIM];
    return s.claims().filter((c) => c.prefix === o.prefix || (c.keyword && `${c.keyword}:` === o.prefix));
  };
  const claim = () => (merged() || claims().length === 1 ? claims()[0] : chosen());
  const choosingClaim = () => !merged() && !claim() && claims().length > 1;
  const rows = () => (choosingClaim() ? claims().length : results().length);
  const listName = () => (open()?.prefix === MENTION ? "" : claim()?.extensionName ?? "");

  let request = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(on([claim, () => open()?.query], ([c, query]) => {
    clearTimeout(timer);
    const current = ++request;
    if (!c || query == null) { setResults([]); return; }
    setSearching(true);
    const searched = merged() ? claims() : [c];
    timer = setTimeout(async () => {
      const s = source();
      const groups = await Promise.all(searched.map(async (claim) => {
        const found = claim === WIKILINK_CLAIM ? s?.notes?.(query) ?? [] : await s?.find(claim, query).catch(() => []) ?? [];
        return found.map((match): Row => ({ claim, match }));
      }));
      if (current !== request) return;
      setResults(groups.length > 1 ? shareRows(groups, MENTION_ROWS).flat() : groups.flat());
      setIndex(0);
      setSearching(false);
    }, SEARCH_DELAY);
  }));
  onCleanup(() => clearTimeout(timer));

  // The ask's field keeps focus away from the editor, so only its own
  // Escape, Enter or blur closes it.
  function close() {
    setOpen(null);
    setChosen(null);
    setResults([]);
    if (!asking()?.agent) stopAsking();
  }

  function update(typed: Typed | null) {
    const all = source()?.claims() || [];
    const keywords = [...new Set(all.flatMap((c) => (c.keyword ? [c.keyword] : [])))];
    const wiki = typed && source()?.notes ? typedWikilink(typed.before) : null;
    const found = wiki ? { trigger: WIKILINK_CLAIM.prefix, ...wiki } : typed ? typedReference(typed.before, prefixes(), keywords) : null;
    const from = found ? typed!.from(found.length) : null;
    if (from !== openedAt) openedAt = null;
    // A trigger character alone waits for Tab, like `/` (editor/slash.ts).
    const waiting = found && found.trigger.length === 1 && !found.query && from !== openedAt;
    // "+61 …" and "+1" are numbers, not projects.
    const number = found?.trigger === PROJECT && /^\d/.test(found.query);
    if (!found || from == null || from === dismissedAt || waiting || number) {
      if (from !== dismissedAt) dismissedAt = null;
      if (open()) close();
      return;
    }
    if (!typed!.coords(from)) return close();
    const same = open()?.from === from;
    if (!same || open()?.prefix !== found.trigger) { setChosen(null); setIndex(0); moved = false; }
    const { coords, context } = typed!;
    const anchor = same ? open()!.anchor : rectAnchor(() => { try { return coords(from); } catch { return null; } }, context);
    setOpen({ prefix: found.trigger, query: found.query, from, to: typed!.to, before: typed!.before.slice(0, typed!.before.length - found.length), anchor });
  }

  function pick(i: number) {
    const o = open();
    if (!o) return;
    if (choosingClaim()) { setChosen(claims()[i] ?? null); setIndex(0); return; }
    const row = results()[i];
    if (!row) return;
    close();
    const made = source()?.resolve?.(row.claim, row.match, o.before);
    if (!made) return insert(o.from, o.to, row.claim, row.match);
    // Made on the server first: the text is replaced only if it is still
    // what was typed when the row was picked.
    const typed = o.before + o.prefix + o.query;
    void made.then((r) => { if (r) insert(o.from - r.taken, o.to, r.claim, r.match, typed.slice(typed.length - r.taken - (o.to - o.from))); });
  }

  // Opens the list on the trigger character just before the cursor, as Tab
  // does after one typed alone and the insert menu's rows do.
  function openHere(typed: Typed | null) {
    if (!typed) return;
    openedAt = typed.from(1);
    dismissedAt = null;
    update(typed);
  }

  function key(e: KeyboardEvent) {
    if (askKey(e)) return true;
    const o = open();
    if (!o) return false;
    const n = rows();
    // "Note:" also starts ordinary sentences, so a bare keyword keeps Enter
    // and Tab for the text until a name is begun or a row is chosen with the arrows.
    const bare = o.prefix.endsWith(":") && !o.query && !moved;
    if (e.key === "Escape") {
      dismissedAt = o.from;
      close();
    } else if (stepIndex(e.key, index(), n) != null) {
      moved = true;
      setIndex(stepIndex(e.key, index(), n)!);
    } else if ((e.key === "Enter" || e.key === "Tab") && n && !bare) {
      pick(index());
    } else {
      return false;
    }
    e.preventDefault();
    return true;
  }

  const askView = (
    <Show when={asking()}>
      {(a) => (
        <Portal>
          <Show when={a().agent} fallback={
            <CaretMenu
              label="Ask an agent"
              items={askable() ?? []}
              index={index()}
              onHover={setIndex}
              onPick={pickAgent}
              anchor={coarse() ? null : a().anchor}
              row={(m) => <span class="ref-title">{iconElement("bot")}{m.title}</span>}
              empty={askable() && a().query ? <NothingMatches words={a().query} /> : <EmptyState size="line" title={askable() == null ? "Searching" : "No agent can be asked yet"} />}
            />
          }>
            {(agent) => (
              <AskField anchor={coarse() ? null : a().anchor} name={agent().title} ref={(el) => (askField = el)}
                onSend={sendAsk} onCancel={stopAsking} />
            )}
          </Show>
        </Portal>
      )}
    </Show>
  );

  const view = (
    <>{askView}<Show when={open()}>
      {(o) => {
        const at = () => (coarse() ? null : o().anchor);
        return (
          <Portal>
            <Show when={choosingClaim()} fallback={
              <CaretMenu
                label={listName() ? `${listName()} records` : "People, notes and tasks"}
                items={results()}
                index={index()}
                onHover={setIndex}
                onPick={pick}
                anchor={at()}
                row={(r) => (
                  <>
                    <span class="ref-title">{r.claim.icon ? iconElement(r.claim.icon) : r.claim.prefix}{r.claim === WIKILINK_CLAIM ? noteTitle(r.match) : r.match.title}</span>
                    <Show when={r.match.subtitle}><span class="ref-sub">{r.match.subtitle}</span></Show>
                  </>
                )}
                empty={!searching() && o().query ? <NothingMatches words={o().query} /> : <EmptyState size="line" title={searching() ? "Searching" : "Type a name"} />}
              />
            }>
              <CaretMenu
                label="Refer to"
                items={claims()}
                index={index()}
                onHover={setIndex}
                onPick={pick}
                anchor={at()}
                head={<div class="ref-head">Several kinds of record use {o().prefix}. Which one?</div>}
                row={(c) => <span class="ref-title">{c.extensionName}</span>}
              />
            </Show>
          </Portal>
        );
      }}
    </Show></>
  );

  return { update, key, close, view, openHere, askOn, chars: () => prefixes().join("") };
}

// The one line after an agent is picked: Enter asks, with or without words.
function AskField(props: { anchor: ReferenceElement | null; name: string; ref: (el: HTMLInputElement) => void; onSend: (words: string) => void; onCancel: () => void }) {
  let el!: HTMLDivElement;
  createEffect(() => {
    const a = props.anchor;
    if (a) onCleanup(anchor(a, el));
  });
  return (
    <div ref={el} class="ref-picker ref-ask" classList={{ docked: !props.anchor }}>
      <form onSubmit={(e) => { e.preventDefault(); props.onSend(e.currentTarget.querySelector("input")!.value); }}>
        <input ref={props.ref} type="text" maxLength={500} aria-label={`Ask ${props.name}`} placeholder={`Ask ${props.name} (optional)`}
          onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); props.onCancel(); } }}
          onBlur={() => props.onCancel()} />
      </form>
    </div>
  );
}

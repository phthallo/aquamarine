import { batch, createMemo, createSignal, createEffect, on, onCleanup, For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { BookOpen, CalendarDays, Circle, CircleCheck, CircleX, FileText, Folder, MessageSquare, Repeat, Search, Shapes } from "lucide-solid";
import type { Action, Icon } from "../actions/action";
import type { Store } from "../store";
import { ApiError } from "../api";
import { dayLabel, noteTitle, parseTime, titleDay } from "../format";
import type { CalendarEvent, SearchResults, Task } from "../types";
import { dayOf } from "../zone";
import { todayOf } from "../needs";
import type { Nav } from "./shell";
import { openEvent, openFoundRecord, openMessage } from "./open_reference";
import { recentOpened } from "../recent";
import { isClosed, isWontDo } from "../task_status";
import { useStore } from "../solid";
import { nextTask } from "../next_task";
import { holds, Snippet, snippetOf } from "../ui/snippet";
import { inSaved } from "../saved_folder";
import { oneForSaved } from "../saved_search";
import { keyLabel, keysOf } from "../shortcuts";
import { NoExactMatches, NothingMatches } from "~/ui/empty-state";
import { Facts } from "~/ui/facts";

export type { Icon };
export { keyLabel };

// Something the palette can run: an app action, a screen's own action or a
// record to open. The palette always shows a glyph.
export interface Command extends Action {
  glyph: string | Icon;
}

export interface PaletteItem extends Command {
  kind: string;
  // A record's day, time or folder after its kind: "Today", "12:00". Called
  // only for the rows shown.
  detail?: (() => string) | undefined;
  // What an extension says it is for. A word that starts in it finds the
  // extension, below every name that has a word starting so.
  about?: string | undefined;
  // The line of its text that matched, when its name doesn't say why it is
  // in the list. Called only for the rows shown.
  line?: (() => { text: string; query: string } | undefined) | undefined;
  // What running it does that its name doesn't say, on a line of its own.
  note?: (() => string | undefined) | undefined;
  // Its place among the actions offered while nothing is typed.
  suggested?: number | undefined;
  // Takes the words typed whatever they are, so a result comes before it.
  fallback?: boolean | undefined;
  // Asks the AI, which can hold the question, so `run` closes the search.
  asks?: boolean | undefined;
  // The record it names, for the right-click menu (menu_target.ts) and to
  // tell apart records with the same name.
  of?: { "data-ref": string } | { "data-routine": string } | undefined;
}

// The kinds that name a record; every other kind is an action.
const RECORD_KINDS = new Set(["Note", "Task", "Done", "Event", "Project", "Routine", "Saved", "Record", "Message"]);
const isRecord = (item: PaletteItem) => RECORD_KINDS.has(item.kind);

// A day as a task row writes it, or the time when it is today.
function dayOrTime(store: Store, at: string, allDay = false) {
  const when = parseTime(at);
  if (!when) return "";
  const today = todayOf(store);
  const day = dayOf(when, store.timezone);
  return day === today && !allDay ? store.clock(at) : dayLabel(day, today);
}

// A found task's kind and icon: closed ones say how they were closed.
export const taskKind = (task: Pick<Task, "status">) => (task.status === "done" ? "Done" : isWontDo(task) ? "Won't do" : "Task");
export const taskGlyph = (task: Pick<Task, "status">) => (task.status === "done" ? CircleCheck : isWontDo(task) ? CircleX : Circle);

export function taskDetail(store: Store, task: Task) {
  if (isClosed(task)) return "";
  if (task.scheduled_at) return dayOrTime(store, task.scheduled_at);
  return task.due_on ? dayLabel(task.due_on, todayOf(store)) : "";
}

export function eventDetail(store: Store, event: CalendarEvent) {
  return dayOrTime(store, event.starts_at, event.all_day);
}

export function Glyph(props: { of: string | Icon }) {
  return (
    <span class="glyph">
      <Show when={typeof props.of === "string"} fallback={<Dynamic component={props.of as Icon} size={16} />}>{props.of as string}</Show>
    </span>
  );
}

// Higher is better; null is no match. Prefix beats word start beats
// substring, and the label beats an alias. Letters in order ("nwnt" for
// "New note") match last.
export function score(query: string, item: Command & Pick<PaletteItem, "about">): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const rank = (text: string) => {
    const t = text.toLowerCase();
    if (t.startsWith(q)) return 4;
    if (t.includes(` ${q}`)) return 3;
    if (t.includes(q)) return 2;
    let at = 0;
    for (const ch of t) if (ch === q[at] && ++at === q.length) return 1;
    return 0;
  };
  const label = rank(item.label);
  const alias = Math.max(0, ...(item.aliases || []).map(rank));
  // Not "with" or "your".
  const about = q.length > 4 && ` ${item.about?.toLowerCase()}`.includes(` ${q}`) ? 3 : 0;
  const best = Math.max(label * 2, alias * 2 - 1, about);
  return best > 0 ? best : null;
}

// dayWords runs for every task and note on each keystroke, and
// toLocaleString builds a formatter each call.
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

// A day written out, "14 December", so a month's name finds a daily note or
// a task due that day whatever the date format shows.
export function dayWords(ymd: string | null | undefined): string[] {
  const day = ymd ? titleDay(ymd) : null;
  return day ? [`${day.getDate()} ${MONTHS[day.getMonth()]} ${day.getFullYear()}`] : [];
}

// Letters in order is the loosest match, a score of 2 or less: such
// matches go after the server's results.
const LOOSE = 2;

// Below this many local matches the palette also asks the server.
const LOCAL_ENOUGH = 4;
const DEBOUNCE = 250;
// How long Enter waits for the server's answer, in ms.
const ENTER_WAIT = 1000;
// A press this soon after the server's results moved the rows, in ms, was
// aimed at the rows as they were.
const AIMED = 500;
// The longest that results wait for a press to end, in ms. A release outside
// the window may never be reported.
const PRESS_WAIT = 2000;
const SHOWN = 20;
const RECENT = 5;
// While typing, the records come first and this many actions follow them.
const TYPED_ACTIONS = 2;

type Section = { title: string; start: number; items: PaletteItem[] };
// A repeating task leaves a finished copy each time, so those share a row.
const itemKey = (i: PaletteItem): string => (i.of && i.kind !== "Done" ? Object.values(i.of)[0]! : `${i.kind}:${i.label}`);

export type PaletteNav = Pick<Nav, "go" | "page" | "task" | "routine" | "open">;

export interface SearchProps {
  store: Store;
  nav: PaletteNav;
  commands: () => PaletteItem[];
  onClose: (picked?: boolean) => void;
  // Offers "Ask AI about …" for the words typed, when the AI is on.
  ask?: ((text: string) => void) | undefined;
  askNote?: (() => string | undefined) | undefined;
}

export type PaletteState = ReturnType<typeof paletteSearch>;

// Keyboard-first search over the app's actions and the records it can open.
// The last row hands the query to the full search screen. The header's
// field (head_search.tsx) and the launcher window both draw it.
export function paletteSearch(props: SearchProps) {
  const s = props.store;
  const [query, setQuery] = createSignal("");
  const [selected, setSelected] = createSignal(0);
  const ranked = createMemo(() => {
    const q = query();
    return props.commands()
      .map((item, i) => ({ item, i, rank: score(q, item) }))
      .filter((m) => m.rank != null)
      .sort((a, b) => b.rank! - a.rank! || a.i - b.i);
  });
  const local = () => ranked().filter((m) => m.rank! > LOOSE).map((m) => m.item);
  const loose = () => ranked().filter((m) => m.rank! <= LOOSE).map((m) => m.item);
  // The store only holds synced, open records; when few of them match, the
  // server's search fills the rest of the list (done tasks, page bodies).
  const [remote, setRemote] = createSignal<PaletteItem[]>([]);
  // Nothing matches, and `remote` comes close.
  const [close, setClose] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  // The server may still add results for the words typed.
  let waiting = false;
  let searchNow = () => {};
  // Set when Enter is pressed on a row while waiting. The answer or the timer
  // ends the wait, whichever is first.
  let entered: { item: PaletteItem; timer: ReturnType<typeof setTimeout> } | undefined;
  // The rows just before the server's results moved them, when that was, and
  // where the first row was just after.
  let before: { items: PaletteItem[]; boxes: DOMRect[]; at: number; top?: number } | undefined;
  let pressed: { clientX: number; clientY: number; at: number } | undefined;
  // Results that arrive during a press wait for its end: a browser sends no
  // click when the row pressed has been redrawn.
  let pressing = false;
  let pressTimer: ReturnType<typeof setTimeout> | undefined;
  let held: (() => void) | undefined;
  createEffect(on(query, (raw) => {
    clearTimeout(timer);
    const mine = ++generation;
    const q = raw.trim();
    waiting = q.length >= 2 && local().filter(isRecord).length < LOCAL_ENOUGH;
    setRemote([]);
    setClose(false);
    if (!waiting) return;
    let sent = false;
    searchNow = async () => {
      if (sent) return;
      sent = true;
      clearTimeout(timer);
      const rowsOf = async (results: SearchResults) => {
        const r = await oneForSaved(s, results);
        // The words searched for, without any filters typed with them.
        const words = r.query;
        const line = (name: string, row: Parameters<typeof snippetOf>[0]) => () => {
          const text = holds(name, words) ? "" : snippetOf(row, words);
          return text ? { text, query: words } : undefined;
        };
        return [
          ...r.pages.map((p) => ({ label: noteTitle(p), kind: "Note", line: line(noteTitle(p), p), glyph: p.icon || FileText, run: () => props.nav.page(p.id), of: { "data-ref": `page:${p.id}` } })),
          ...r.tasks.map((t) => ({ label: t.title, kind: taskKind(t), line: line(t.title, { snippet: t.snippet, body: t.notes }), detail: () => taskDetail(s, t), glyph: taskGlyph(t), run: () => props.nav.task(t.id), of: { "data-ref": `task:${t.id}` } })),
          ...r.routines.map((routine) => ({ label: routine.name, kind: "Routine", glyph: routine.icon || Repeat, run: () => props.nav.routine(routine.id), of: { "data-routine": routine.id } })),
          ...r.projects.map((p) => ({ label: p.name, kind: "Project", glyph: Folder, run: () => props.nav.open("tasks/list", { filter: { project_id: p.id } }), of: { "data-ref": `project:${p.id}` } })),
          ...r.events.map((e) => ({ label: e.title, kind: "Event", detail: () => eventDetail(s, e), glyph: CalendarDays, run: () => openEvent(s, props.nav, e), of: { "data-ref": `event:${e.id}` } })),
          ...r.records.map((rec) => ({
            label: rec.title, kind: rec.note ? "Saved" : "Record", glyph: rec.note ? BookOpen : Shapes, run: () => openFoundRecord(s, props.nav, rec),
            line: rec.note && line(rec.title, rec.note), of: rec.note && { "data-ref": `page:${rec.note.id}` }
          })),
          ...(r.messages ?? []).map((m) => ({
            label: `${m.author.name} in ${m.channel_name}`, kind: "Message", detail: () => dayOrTime(s, m.at), glyph: MessageSquare, run: () => openMessage(props.nav, m),
            line: () => ({ text: m.snippet, query: words }), of: { "data-ref": `message:${m.id}` }
          }))
        ];
      };
      const add = (found: PaletteItem[], near = false) => {
        const put = () => {
          if (mine !== generation) return;
          before = { items: items(), boxes: rows().map((row) => row.getBoundingClientRect()), at: performance.now() };
          waiting = false;
          // The highlight stays where it is, so that Enter opens no close match.
          const item = items()[selected()];
          if (near && item) pinned = itemKey(item);
          batch(() => { setClose(near); setRemote(found); });
          before.top = firstTop();
          if (entered) finishEnter();
        };
        if (pressing) held = put;
        else put();
      };
      // Local matches stand on their own when the server is unreachable.
      let found: PaletteItem[] = [], failed: unknown;
      await s.search(q).then(rowsOf).then((list) => { found = list; }, (e) => { failed = e; });
      if (mine !== generation) return;
      add(found);
      const offline = failed instanceof ApiError && failed.unreachable;
      if (found.length || (failed && !offline) || local().some(isRecord)) return;
      const near = await import("../close_matches").then((m) => m.closeMatches(s, q, {}, () => mine === generation, offline)).catch(() => null);
      if (near) add(await rowsOf(near), true);
    };
    timer = setTimeout(searchNow, DEBOUNCE);
  }, { defer: true }));
  onCleanup(() => { clearTimeout(timer); cancelEnter(); generation++; });
  const store = useStore(s);
  // The notes, tasks and events opened lately, offered while nothing is typed.
  const recent = (): PaletteItem[] => {
    store();
    return recentOpened(s, RECENT).map((row): PaletteItem => {
      if (row.kind === "page") return { label: noteTitle(row.page), kind: "Note", glyph: row.page.icon || FileText, run: () => props.nav.page(row.page.id), of: { "data-ref": `page:${row.page.id}` } };
      if (row.kind === "event") return { label: row.event.title, kind: "Event", detail: () => eventDetail(s, row.event), glyph: CalendarDays, run: () => openEvent(s, props.nav, row.event), of: { "data-ref": `event:${row.event.id}` } };
      return { label: row.task.title, kind: taskKind(row.task), detail: () => taskDetail(s, row.task), glyph: taskGlyph(row.task), run: () => props.nav.task(row.task.id), of: { "data-ref": `task:${row.task.id}` } };
    });
  };
  const folderOf = (note: PaletteItem) => {
    const parent = s.pages.get(s.pages.get(itemKey(note).slice("page:".length))?.parent_id ?? "");
    return parent ? noteTitle(parent) : "";
  };
  // Notes with the same name show their folders. A saved page's kind is
  // already its folder's name.
  const withFolders = (list: PaletteItem[]) => list.map((i) =>
    i.kind === "Note" && list.some((o) => o !== i && (o.kind === "Note" || o.kind === "Saved") && o.label === i.label) ? { ...i, detail: () => folderOf(i) } : i);
  const isSavedNote = ({ of }: PaletteItem) => !!of && "data-ref" in of && inSaved(s, s.pages.get(of["data-ref"].slice("page:".length)));
  const sections = createMemo((): Section[] => {
    const q = query().trim();
    const groups: [string, PaletteItem[]][] = [];
    if (!q) {
      const offered = props.commands().filter((c) => c.suggested != null).sort((a, b) => a.suggested! - b.suggested!);
      groups.push(["Recent", recent()], ["Actions", offered]);
    } else {
      const seen = new Set<string>();
      const records: PaletteItem[] = [];
      for (const found of [...local(), ...remote(), ...loose()]) {
        const i = found.kind === "Note" && isSavedNote(found) ? { ...found, kind: "Saved", glyph: BookOpen } : found;
        if (!isRecord(i) || seen.has(itemKey(i))) continue;
        seen.add(itemKey(i));
        records.push(i);
      }
      // Counted before the server answers, so its results don't cut the
      // actions already on screen.
      const known = [...local(), ...loose()].some(isRecord);
      const actions = [...local(), ...loose()].filter((i) => !isRecord(i)).slice(0, known ? TYPED_ACTIONS : SHOWN);
      const ask = props.ask;
      const asking: PaletteItem[] = ask && s.aiEnabled ? [{ label: `Ask AI about “${q}”`, kind: "Do", fallback: true, asks: true, glyph: MessageSquare, keys: keysOf("ask"), note: props.askNote, run: () => ask(q) }] : [];
      groups.push(["Results", withFolders(records.slice(0, SHOWN))], ["Actions", [...actions, ...asking, { label: `Search everything for “${q}”`, kind: "Search", fallback: true, glyph: Search, run: () => props.nav.go(`search/${encodeURIComponent(q)}`) }]]);
    }
    let start = 0;
    return groups.filter(([, list]) => list.length).map(([title, list]) => {
      const section = { title, start, items: list };
      start += list.length;
      return section;
    });
  });
  const items = () => sections().flatMap((sec) => sec.items);
  const rows = () => [...document.querySelectorAll("#palette-list [role=option]")];
  const firstTop = () => rows()[0]?.getBoundingClientRect().top;
  // The results can scroll the list themselves, and that event comes later,
  // with the rows still where the results left them.
  const scrolled = () => { if (before && firstTop() !== before.top) before = undefined; };
  // On the window, because on a phone the list's parent scrolls.
  window.addEventListener("scroll", scrolled, true);
  onCleanup(() => window.removeEventListener("scroll", scrolled, true));
  const show = (row: number) => document.getElementById(`palette-opt-${row}`)?.scrollIntoView?.({ block: "nearest" });
  // The highlighted row, kept when the server's results arrive and move it if
  // the person moved to it or its name has the words. A fallback row quotes
  // them, but gives way to a result.
  let pinned: string | null = null;
  let moved = false;
  const keeps = (item: PaletteItem) => moved || (!(waiting && item.fallback) && (score(query(), item) ?? 0) > LOOSE);
  createEffect(on(items, (list) => {
    const at = pinned == null ? -1 : list.findIndex((i) => itemKey(i) === pinned);
    if (at >= 0) {
      if (at !== selected()) { setSelected(at); if (!close()) show(at); }
      return;
    }
    const n = Math.min(selected(), Math.max(0, list.length - 1));
    setSelected(n);
    pinned = list[n] && keeps(list[n]) ? itemKey(list[n]) : null;
  }));
  function cancelEnter() {
    clearTimeout(entered?.timer);
    entered = undefined;
  }
  function hover(to: number) {
    // The pointer resting on the row that Enter was pressed on.
    if (entered && to === selected()) return;
    select(to);
  }
  function select(to: number) {
    cancelEnter();
    moved = true;
    setSelected(to);
    const item = items()[to];
    pinned = item ? itemKey(item) : null;
  }
  function pick(item: PaletteItem | undefined) {
    if (!item) return;
    cancelEnter();
    if (!item.asks) props.onClose(true);
    item.run();
  }
  function press(e: PointerEvent) {
    pressed = { clientX: e.clientX, clientY: e.clientY, at: performance.now() };
    // A right press can open a menu that takes its pointerup.
    if (e.button !== 0) return;
    pressing = true;
    const ended = new AbortController();
    const end = () => {
      clearTimeout(pressTimer);
      ended.abort();
      // A mouse's click comes right after its pointerup.
      nextTask(() => {
        pressing = false;
        held?.();
        held = undefined;
      });
    };
    clearTimeout(pressTimer);
    pressTimer = setTimeout(end, PRESS_WAIT);
    for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, end, { capture: true, signal: ended.signal });
  }
  function click(e: MouseEvent) {
    // A click without a pointer, as assistive technology sends, has no detail.
    if (e.detail && pressed && before && pressed.at - before.at < AIMED) {
      const { items: were, boxes } = before;
      const rowAt = (p: { clientX: number; clientY: number }) => boxes.findIndex((b) => p.clientX >= b.left && p.clientX < b.right && p.clientY >= b.top && p.clientY < b.bottom);
      const row = rowAt(pressed);
      if (row === rowAt(e)) pick(were[row]);
      return;
    }
    const row = (e.target as Element).closest("[role=option]");
    if (row) pick(items()[rows().indexOf(row)]);
  }
  function move(to: number) {
    select(to);
    show(to);
  }
  // Moves to the row that asks the AI. False when it was there already.
  function toAsk() {
    const at = items().findIndex((i) => i.asks);
    if (at < 0 || at === selected()) return false;
    move(at);
    return true;
  }
  // On a fallback row, Enter waits for a result that may take its place. A
  // second press doesn't.
  function enter(held: boolean) {
    if (entered && held) return;
    const item = items()[selected()];
    if (!waiting || moved || entered || !item?.fallback) return pick(item);
    entered = { item, timer: setTimeout(finishEnter, ENTER_WAIT) };
    searchNow();
  }
  // Commands can load above the row while Enter waits. Only a result may
  // take its place.
  function finishEnter() {
    const first = items()[0];
    pick(first && isRecord(first) ? first : entered?.item);
  }
  function keydown(e: KeyboardEvent) {
    if (e.isComposing) return;
    // The launcher's window hides a moment after Escape.
    if (e.key === "Escape") cancelEnter();
    // The first press reaches the best close match.
    else if (e.key === "ArrowDown") { move(close() && !moved ? 0 : Math.min(items().length - 1, selected() + 1)); e.preventDefault(); }
    else if (e.key === "ArrowUp") { move(Math.max(0, selected() - 1)); e.preventDefault(); }
    else if (e.key === "Enter") { e.preventDefault(); enter(e.repeat); }
  }
  function type(text: string) {
    pinned = null;
    moved = false;
    before = undefined;
    cancelEnter();
    // The rows change before the effect above can tell whether to wait.
    if (text !== query()) waiting = true;
    setSelected(0);
    setQuery(text);
  }
  return { query, type, sections, items, close, selected, hover, press, click, keydown, cancelEnter, toAsk };
}

// The field's attributes as a combobox over PaletteList.
export function comboboxProps(search: PaletteState, expanded: () => boolean) {
  return {
    role: "combobox",
    "aria-expanded": expanded() ? "true" : "false",
    "aria-controls": "palette-list",
    "aria-autocomplete": "list",
    get "aria-activedescendant"() { return expanded() && search.items().length ? `palette-opt-${search.selected()}` : undefined; },
    // Leaving the field closes the results or hides the launcher.
    onBlur: search.cancelEnter
  } as const;
}

export function PaletteList(props: { search: PaletteState; class?: string }) {
  const search = props.search;
  return (
    // `on:click`, because iOS sends no click for a tap on a heading, where a
    // row may just have been, when only the document listens.
    <ul id="palette-list" class={props.class} role="listbox" aria-label="Search and commands" onPointerDown={search.press} on:click={search.click}>
      <Show when={search.close()}><li class="none [&>.empty]:p-0!" role="presentation"><NoExactMatches /></li></Show>
      <For each={search.sections()} fallback={<li class="none [&>.empty]:p-0!" role="presentation"><NothingMatches words={search.query()} /></li>}>{(section, g) => (
        <li class="palette-group" role="group" aria-labelledby={`palette-group-${g()}`}>
          <div class="palette-head" id={`palette-group-${g()}`}>{section.title}</div>
          <ul role="none">
            <For each={section.items}>{(item, i) => {
              const idx = () => section.start + i();
              const detail = () => item.detail?.();
              return (
                <li {...item.of} id={`palette-opt-${idx()}`} role="option" aria-selected={idx() === search.selected()} onMouseMove={() => search.hover(idx())}>
                  <Glyph of={item.glyph} /><span class="label">{item.label}</span>
                  <Show when={item.keys}>{(keys) => <kbd>{keyLabel(keys())}</kbd>}</Show>
                  <Show when={isRecord(item)}><span class="kind"><Facts of={[item.kind, detail()]} /></span></Show>
                  <Show when={item.line?.()}>{(line) => <Snippet {...line()} />}</Show>
                  <Show when={item.note?.()}>{(note) => <span class="text-sent">{note()}</span>}</Show>
                </li>
              );
            }}</For>
          </ul>
        </li>
      )}</For>
    </ul>
  );
}

// The field and results together, as the launcher window shows them.
export function PaletteSearch(props: SearchProps) {
  const search = paletteSearch(props);
  return (
    <>
      <input
        type="search"
        enterkeyhint="search"
        placeholder="Search or run a command"
        aria-label="Search or run a command"
        {...comboboxProps(search, () => true)}
        value={search.query()}
        onInput={(e) => search.type(e.currentTarget.value)}
        onKeyDown={search.keydown}
        ref={(el) => queueMicrotask(() => el.focus())}
      />
      <PaletteList search={search} />
    </>
  );
}

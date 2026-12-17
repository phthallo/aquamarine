import { createMemo, createSignal, createEffect, on, onCleanup, For, Show, type Component } from "solid-js";
import { Dynamic } from "solid-js/web";
import { CalendarDays, Circle, CircleCheck, FileText, Folder, Repeat, Search, Shapes, type LucideProps } from "lucide-solid";
import type { Store } from "../store";
import { noteTitle, titleDay } from "../format";
import type { Nav } from "./shell";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { openEvent, openFoundRecord } from "./open_reference";
import { recentRecords } from "../recent";
import { useStore } from "../solid";

export type Icon = Component<LucideProps>;

// Something the palette can run: an app action, a screen's own action or a
// record to open.
export interface Command {
  label: string;
  // A page's own emoji, or an icon component.
  glyph: string | Icon;
  run: () => void;
  // The shortcut that does the same, written with "Mod" for Ctrl or Cmd.
  keys?: string | undefined;
  // Other words that find it.
  aliases?: string[];
}

export interface PaletteItem extends Command {
  kind: string;
}

export function Glyph(props: { of: string | Icon }) {
  return (
    <span class="glyph">
      <Show when={typeof props.of === "string"} fallback={<Dynamic component={props.of as Icon} size={15} />}>{props.of as string}</Show>
    </span>
  );
}

export const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

// Cmd+K on a Mac, where Option+K types a character; Alt+K elsewhere. AltGr
// arrives as Ctrl+Alt on Windows, so a Ctrl in the chord rules it out.
export function isPaletteKey(e: KeyboardEvent) {
  const k = e.key.toLowerCase() === "k" || e.code === "KeyK";
  if (!k || e.shiftKey) return false;
  return isMac() ? e.metaKey && !e.altKey && !e.ctrlKey : e.altKey && !e.ctrlKey && !e.metaKey;
}

export function keyLabel(keys: string) {
  const parts = keys.split("+");
  if (!isMac()) return parts.map((p) => (p === "Mod" ? "Ctrl" : p)).join("+");
  const mac: Record<string, string> = { Mod: "⌘", Alt: "⌥", Shift: "⇧", Ctrl: "⌃" };
  return parts.map((p) => mac[p] ?? p).join("");
}

export const paletteKeys = () => (isMac() ? "Mod+K" : "Alt+K");

// Higher is better; null is no match. Prefix beats word start beats
// substring, and the label beats an alias. Letters in order ("nwnt" for
// "New note") match last.
export function score(query: string, item: Command): number | null {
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
  const best = Math.max(label * 2, alias * 2 - 1);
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
const SHOWN = 20;

export type PaletteNav = Pick<Nav, "go" | "page" | "task" | "routine" | "open">;

// Keyboard-first search over the app's actions and the records it can open.
// The last row hands the query to the full search screen.
export function Palette(props: { store: Store; nav: Nav; commands: () => PaletteItem[]; onClose: (picked?: boolean) => void }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <DialogContent variant="launcher" class="palette">
        <DialogTitle class="sr-only">Search and commands</DialogTitle>
        <PaletteSearch {...props} />
      </DialogContent>
    </Dialog>
  );
}

// The palette's field and results, which the launcher window shows without the dialog.
export function PaletteSearch(props: { store: Store; nav: PaletteNav; commands: () => PaletteItem[]; onClose: (picked?: boolean) => void }) {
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
  const local = () => ranked().filter((m) => !query().trim() || m.rank! > LOOSE).map((m) => m.item);
  const loose = () => ranked().filter((m) => m.rank! <= LOOSE).map((m) => m.item);
  // The store only holds synced, open records; when few of them match, the
  // server's search fills the rest of the list (done tasks, page bodies).
  const [remote, setRemote] = createSignal<PaletteItem[]>([]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  createEffect(on(query, (raw) => {
    clearTimeout(timer);
    const mine = ++generation;
    setRemote([]);
    const q = raw.trim();
    if (q.length < 2 || local().length >= LOCAL_ENOUGH) return;
    timer = setTimeout(async () => {
      try {
        const r = await s.search(q);
        if (mine !== generation) return;
        setRemote([
          ...r.pages.map((p) => ({ label: noteTitle(p), kind: "Note", glyph: p.icon || FileText, run: () => props.nav.page(p.id) })),
          ...r.tasks.map((t) => ({ label: t.title, kind: t.status === "done" ? "Done" : "Task", glyph: t.status === "done" ? CircleCheck : Circle, run: () => props.nav.task(t.id) })),
          ...r.routines.map((routine) => ({ label: routine.name, kind: "Routine", glyph: routine.icon || Repeat, run: () => props.nav.routine(routine.id) })),
          ...r.projects.map((p) => ({ label: p.name, kind: "Project", glyph: Folder, run: () => props.nav.open("tasks/list", { filter: { project_id: p.id } }) })),
          ...r.events.map((e) => ({ label: e.title, kind: "Event", glyph: CalendarDays, run: () => openEvent(s, props.nav, e) })),
          ...r.records.map((rec) => ({ label: rec.title, kind: "Record", glyph: Shapes, run: () => openFoundRecord(s, props.nav, rec) }))
        ]);
      } catch {
        // Local matches stand on their own when the server is unreachable.
      }
    }, DEBOUNCE);
  }, { defer: true }));
  onCleanup(() => { clearTimeout(timer); generation++; });
  const store = useStore(s);
  // The notes and tasks opened lately, above the commands while nothing is typed.
  const recent = (): PaletteItem[] => {
    store();
    return recentRecords(s).map((row) => row.kind === "page"
      ? { label: noteTitle(row.page), kind: "Recent", glyph: row.page.icon || FileText, run: () => props.nav.page(row.page.id) }
      : { label: row.task.title, kind: "Recent", glyph: row.task.status === "done" ? CircleCheck : Circle, run: () => props.nav.task(row.task.id) });
  };
  const items = (): PaletteItem[] => {
    const q = query().trim();
    const mine = q ? local() : [...recent(), ...local()];
    const seen = new Set(mine.map((i) => `${i.kind}:${i.label}`));
    const found = remote().filter((i) => !seen.has(`${i.kind}:${i.label}`));
    for (const i of found) seen.add(`${i.kind}:${i.label}`);
    const shown = [...mine, ...found, ...(q ? loose().filter((i) => !seen.has(`${i.kind}:${i.label}`)) : [])].slice(0, SHOWN);
    if (!q) return shown;
    return [...shown, { label: `Search everything for “${q}”`, kind: "Search", glyph: Search, run: () => props.nav.go(`search/${encodeURIComponent(q)}`) }];
  };
  function pick(idx: number) {
    const item = items()[idx];
    if (!item) return;
    props.onClose(true);
    item.run();
  }
  function move(to: number) {
    setSelected(to);
    document.getElementById(`palette-opt-${to}`)?.scrollIntoView?.({ block: "nearest" });
  }
  function keydown(e: KeyboardEvent) {
    if (e.key === "ArrowDown") { move(Math.min(items().length - 1, selected() + 1)); e.preventDefault(); }
    else if (e.key === "ArrowUp") { move(Math.max(0, selected() - 1)); e.preventDefault(); }
    else if (e.key === "Enter") { e.preventDefault(); pick(selected()); }
  }
  return (
    <>
      <input
        type="search"
        enterkeyhint="search"
        placeholder="Search or run a command"
        aria-label="Search or run a command"
        role="combobox"
        aria-expanded="true"
        aria-controls="palette-list"
        aria-autocomplete="list"
        aria-activedescendant={items().length ? `palette-opt-${selected()}` : undefined}
        value={query()}
        onInput={(e) => { setQuery(e.currentTarget.value); setSelected(0); }}
        onKeyDown={keydown}
        ref={(el) => queueMicrotask(() => el.focus())}
      />
      <ul id="palette-list" role="listbox" aria-label="Results">
        <For each={items()} fallback={<li class="none" role="presentation">Nothing matches</li>}>{(item, idx) => (
          <li id={`palette-opt-${idx()}`} role="option" aria-selected={idx() === selected()} onClick={() => pick(idx())} onMouseMove={() => setSelected(idx())}>
            <Glyph of={item.glyph} />{item.label}
            <Show when={item.keys}>{(keys) => <kbd>{keyLabel(keys())}</kbd>}</Show>
            <span class="kind">{item.kind}</span>
          </li>
        )}</For>
      </ul>
    </>
  );
}

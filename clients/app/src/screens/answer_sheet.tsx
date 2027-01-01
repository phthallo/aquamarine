// A sheet: an answer to a plan as up to four parts that the member fills with a
// press (answer_sheet.ts). It is the same part in the day's note, the answer
// card, the AI chat widget and Needs you, and in the history with `past`, where
// nothing can be pressed. Each thing can be asked about, in a field under it
// (sheet_box.ts). All words in it but the app's own are the model's, so
// they are only ever text nodes.
import { batch, createEffect, createMemo, createResource, createSignal, createUniqueId, For, Index, on, onCleanup, onMount, Show, untrack, type JSX } from "solid-js";
import { ChevronDown, ChevronUp } from "lucide-solid";
import { Button } from "~/ui/button";
import { Composer } from "~/ui/composer";
import { IconButton } from "~/ui/icon-button";
import { COARSE } from "~/ui/responsive";
import { addTasks, axisOf, busyOn, chosen, CHOICE, fits, follow, followReply, held, isAdded, openQuestions, passed, pickedName, press, readSheet, refetch, SLIDER, sheetKey, sheetNow, sliderAt, spanOf, takeBackTasks, toAdd, whoIs, whoOf, wordsOf, type Named, type ReadSheet } from "../answer_sheet";
import { fmtDate, fmtTimeOfDay, localDay } from "../format";
import { plainText } from "../markdown";
import { change, type SheetNeed } from "../needs";
import { proseDates } from "../note_dates";
import { attempt } from "../notify";
import { createPlace, PAST } from "../one_place";
import { askedOf, askThing, draftFor, justAsked, stopAsking, writeTo } from "../sheet_box";
import { useNow, useStore } from "../solid";
import type { Store } from "../store";
import type { AiRun, AnswerSheet, SheetItem, SheetOption } from "../types";
import { openRecord } from "./open_reference";
import { Graph, withUnit } from "./drawing";
import { ProjectLine } from "./needs_run";
import type { Nav } from "./shell";
import "../styles/answer_sheet.css";

const KEPT = 7 * 864e5;
const hour = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

// The sheets that are folded on this device, by run, the last one folded last.
const FOLDED = "sheets_folded", FOLDED_MOST = 200;
const [folds, setFolds] = createSignal(0);
function foldedOn(store: Store): string[] {
  folds();
  const key = store.keptKey(FOLDED);
  try { return JSON.parse((key && store.read(key)) || "[]"); } catch { return []; }
}
function fold(store: Store, run: string, folded: boolean) {
  const key = store.keptKey(FOLDED), others = untrack(() => foldedOn(store)).filter((id) => id !== run);
  if (key) store.write(key, JSON.stringify(folded ? [...others, run].slice(-FOLDED_MOST) : others));
  setFolds((n) => n + 1);
}

// What a folded sheet says: what was picked and added, else what it asks.
function stateOf(store: Store, sheet: AnswerSheet, read: ReadSheet) {
  const day = chosen(sheet, read), added = sheet.added?.flat().length ?? 0, x = sliderAt(sheet, read);
  const names = (read.list?.items ?? []).flatMap((i) => { const name = pickedName(sheet, i)?.name; return name ? [`${wordsOf(i, x)}: ${name}`] : []; });
  const done = [day && fmtDate(localDay(day.date)), ...names, added > 0 && `${tasks(added)} added`].filter(Boolean);
  if (done.length) return done.join(", ");
  return openQuestions(store, sheet, read).join(" ") || (read.graph ? `${read.graph.part.title}: ${withUnit(read.graph.formulas[0]!({ x }), read.graph.part.y.unit)}` : "");
}
const tasks = (n: number) => `${n} ${n === 1 ? "task" : "tasks"}`;

// From the sheet's row in Needs you to the sheet `el`: it opens, the write box
// writes to it, and with the keyboard the focus goes to its first open part.
const drawn = new WeakMap<Element, () => void>();
export function comeTo(el: HTMLElement, keyboard: boolean) {
  drawn.get(el)?.();
  if (keyboard) focusOpen(el);
}

// The focus goes to the first part that is open.
function focusOpen(el: HTMLElement) {
  const group = el.querySelector<HTMLElement>("[role=radiogroup][data-open]");
  (group?.querySelector<HTMLElement>("[tabindex='0']") ?? el.querySelector<HTMLElement>("button:enabled"))?.focus({ preventScroll: true });
}

// Arrow keys, Home and End pick in a radio group, as they do in a browser's.
function radioKeys(e: KeyboardEvent & { currentTarget: HTMLElement }) {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=radio]:enabled")];
  const at = all.indexOf(e.target as HTMLButtonElement);
  const next = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 }[e.key];
  if (at < 0 || next === undefined) return;
  e.preventDefault();
  const to = all[(next + all.length) % all.length]!;
  to.focus();
  to.click();
}

export function Sheet(props: { store: Store; nav?: Pick<Nav, "go"> | undefined; run: AiRun; past?: boolean | undefined; filled?: (undo: () => void) => void }): JSX.Element {
  const store = useStore(props.store);
  // One that is the same keeps its parts, and with them the focus.
  const sheet = createMemo(() => sheetNow(store(), props.run), undefined, { equals: (a, b) => a === b || (!!a && !!b && a.v === b.v && JSON.stringify(a) === JSON.stringify(b)) });
  const read = createMemo(() => { const now = sheet(); return now && readSheet(now); });
  const [el, setEl] = createSignal<HTMLElement>();
  const can = () => !props.past;
  const folded = () => foldedOn(store()).includes(props.run.id);
  // Nothing in it waits any more: its tasks are added or, with none to add, each
  // part is filled. A slider is never done.
  const done = (plan: ReadSheet) => (plan.tasks ? !toAdd(sheet()!, plan).length : !plan.graph && !openQuestions(store(), sheet()!, plan).length);
  const used = () => untrack(() => { if (!held(props.run)) writeTo(props.store, props.run); });
  // What the arrow keys are on is sent once the focus leaves the group, as Needs
  // you gives way to its next card when the last part is filled.
  const [arrowed, setArrowed] = createSignal<{ store: Store; generation: number; run: AiRun; part: string; value: string } | null>(null);
  const shown = createMemo(() => {
    const now = sheet(), on = arrowed();
    return now && on && fits(now, on.part, on.value) ? { ...now, picks: { ...now.picks, [on.part]: { value: on.value, at: 0, press: "" } } } : now;
  });
  // `filled` hears of the press that leaves no part open.
  const send = (to: Store, run: AiRun, part: string, value: string | number, filled?: (undo: () => void) => void) => {
    const before = sheetNow(to, run);
    if (!before || !fits(before, part, value) || before.picks?.[part]?.value === value) return;
    const id = press(to, run, { part, value }), now = sheetNow(to, run), plan = now && readSheet(now);
    if (plan && !openQuestions(to, now, plan).length) filled?.(() => undo(id));
    void attempt(() => follow(to, run, before));
  };
  const settle = (filled?: (undo: () => void) => void) => {
    const on = arrowed();
    if (on && !on.store.stale(on.generation)) send(on.store, on.run, on.part, on.value, filled);
    setArrowed(null);
  };
  const pick: Picks = (part, value, arrow) => {
    const { store: to, run, filled } = props;
    if (arrow) return void setArrowed({ store: to, generation: to.generation, run, part, value: String(value) });
    setArrowed(null);
    send(to, run, part, value, filled);
    used();
  };
  const left = () => {
    if (arrowed()) used();
    settle(props.filled);
  };
  const undo = (id: string) => {
    const { store: to, run } = props, before = sheetNow(to, run)!;
    press(to, run, { undo: id });
    void attempt(() => follow(to, run, before));
    used();
  };
  onCleanup(() => settle());
  if (untrack(() => can() && !held(props.run))) {
    createPlace(PAST, el, () => [sheetKey(props.run.id)]);
    const again = () => void refetch(props.store, props.run.id);
    props.store.sheetWatch.add(again);
    onCleanup(() => props.store.sheetWatch.delete(again));
    onMount(() => { if (props.store.sheets.has(props.run.id)) again(); });
    createEffect(() => { const at = el(); if (at) drawn.set(at, () => { fold(props.store, props.run.id, false); used(); }); });
    // The next line goes on with what was just asked.
    createEffect(() => { if (store() && read() && props.run.status === "done" && justAsked(props.store, props.run)) used(); });
    createEffect(on(() => store() && props.run, (run) => void attempt(() => followReply(props.store, run))));
    const now = useNow();
    // The run's own question comes first in Needs you.
    const asks = () => {
      const { id, question } = props.run;
      return !!question && !question.dismissed && !store().ai.threads.some((t) => t.runs.some((r) => r.id === id) && t.runs.at(-1)!.id !== id);
    };
    // Needs you has its open questions at once, also offline.
    createEffect(on(() => {
      const plan = read();
      return plan && !asks() && props.run.status === "done" && (now(), Date.now() - Date.parse(props.run.created_at) < KEPT) ? [plan.title, ...openQuestions(store(), sheet()!, plan)].join("\n") : null;
    }, (key) => {
      if (key === null) return;
      const [title = "", ...questions] = key.split("\n");
      const { id, created_at } = props.run, project_id = untrack(sheet)?.project_id;
      change((all) => {
        const before = (!props.store.stale(all.generation) && all.sheets) || [], known = before.find((s) => s.id === id);
        if (known ? known.title === title && known.questions.join("\n") === questions.join("\n") : !questions.length) return all;
        const need: SheetNeed = { id, at: created_at, title, questions, ...(project_id && { project_id }) };
        // A list of another workspace is not added to.
        const now = props.store.stale(all.generation) ? { generation: props.store.generation, items: [], channels: [], access: [], paused: [], capped: [], browser: [], toStart: [], leftOff: [] } : all;
        return { ...now, sheets: [...before.filter((s) => s.id !== id), ...(questions.length ? [need] : [])] };
      });
    }));
  }
  return (
    <Show when={read()} fallback={<p class="asheet-text" dir="auto">{sheet()?.text}</p>}>{(plan) => (
      <section class="answer-sheet" ref={setEl} aria-label={plan().title} data-untrusted="true" data-folded={folded() ? "" : undefined} data-done={done(plan()) ? "" : undefined}>
        <div class="asheet-head">
          <p class="asheet-title" role="heading" aria-level="3" dir="auto">{plan().title}</p>
          <Show when={folded()}><p class="asheet-state" dir="auto">{stateOf(store(), sheet()!, plan())}</p></Show>
          <Show when={can() && !folded() && sheet()!.last}>{(last) => <Button variant="link" size="sm" onClick={() => { undo(last().id); el()?.querySelector<HTMLElement>("[role=radio][tabindex='0']")?.focus({ preventScroll: true }); }}>Undo</Button>}</Show>
          <IconButton label={`${folded() ? "Open" : "Fold"} ${plan().title}`} class="asheet-fold" onClick={() => fold(props.store, props.run.id, !folded())}><Show when={folded()} fallback={<ChevronUp size={12} aria-hidden="true" />}><ChevronDown size={12} aria-hidden="true" /></Show></IconButton>
        </div>
        <Show when={!folded()}>
        <ProjectLine name={store().projects.get(sheet()!.project_id ?? "")?.name} />
        <Show when={plan().choice}>{(choice) => <Days store={props.store} choice={choice()} sheet={shown()!} read={plan()} can={can()} pick={(value, arrow) => pick(CHOICE, value, arrow)} left={left} />}</Show>
        <Parts {...props} can={can()} sheet={shown()!} read={plan()} pick={pick} left={left} used={used} />
        </Show>
      </section>
    )}</Show>
  );
}

type Choice = NonNullable<ReadSheet["choice"]>;
type Picks = (part: string, value: string | number, arrow?: boolean) => void;
const leaves = (e: FocusEvent & { currentTarget: HTMLElement }) => !e.currentTarget.contains(e.relatedTarget as Node | null);

// An event that the calendar has then. A box too narrow for its name is empty,
// and the name stands under the bar with its hours.
function BusyBox(props: { title: string; hours: string; style: JSX.CSSProperties }) {
  const [cut, setCut] = createSignal(false);
  const ref = (box: HTMLElement) => {
    if (typeof ResizeObserver !== "function") return;
    // The words keep their width while they are hidden.
    const observer = new ResizeObserver(() => setCut(box.scrollWidth > box.clientWidth));
    observer.observe(box);
    onCleanup(() => observer.disconnect());
  };
  return <>
    <span class="asheet-busy" data-cut={cut() ? "" : undefined} ref={ref} title={props.title} style={props.style}><span>{props.title}</span></span>
    <Show when={cut()}><span class="asheet-under">{props.title}, {props.hours}</span></Show>
  </>;
}

// The days or times as rows on one time axis, with what the calendar has then.
function Days(props: { store: Store; choice: Choice; sheet: AnswerSheet; read: ReadSheet; can: boolean; pick: (id: string, arrow: boolean) => void; left: () => void }) {
  const store = useStore(props.store);
  const now = useNow();
  const id = createUniqueId();
  const axis = createMemo(() => axisOf(props.choice.options)!);
  const days = createMemo(() => [...new Set(props.choice.options.map((o) => o.date))].join(" "));
  // One request where the days are near each other.
  const ranges = (list: string[]): [string, string][] => (Date.parse(list.at(-1)!) - Date.parse(list[0]!) < 32 * 864e5 ? [[list[0]!, list.at(-1)!]] : list.map((d) => [d, d]));
  const [loaded] = createResource(days, async (list) => { await Promise.all(ranges(list.split(" ")).map(([from, to]) => props.store.calendar(from, to).catch(() => null))); return true; });
  const busy = createMemo(() => {
    loaded();
    const found = ranges(days().split(" ")).flatMap(([from, to]) => store().keptCalendar(from, to)?.days ?? []);
    return new Map(days().split(" ").map((day) => [day, busyOn(store(), day, found.find((d) => d.date === day)?.events ?? [])]));
  });
  const picked = () => chosen(props.sheet, props.read);
  const gone = (o: SheetOption) => (now(), passed(store(), o));
  const clock = (time: string) => fmtTimeOfDay(time, store().timeFormat);
  const span = (b: { from: number; to: number }) => `${clock(hour(Math.round(b.from)))} – ${clock(hour(Math.round(b.to) % 1440))}`;
  const hours = (o: SheetOption) => (o.from ? `${clock(o.from)} – ${clock(o.to!)}` : "");
  const name = (o: SheetOption) => {
    const [from, to] = spanOf(o) ?? [axis().from, axis().to];
    const label = props.choice.label.toLowerCase();
    return [
      localDay(o.date).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }),
      hours(o) && `${label ? `${label} ` : ""}${hours(o)}`,
      ...busy().get(o.date)!.filter((b) => b.allDay || (b.to > Math.min(from, axis().from) && b.from < Math.max(to, axis().to))).map((b) => (b.allDay ? `${b.title}, all day` : `${b.title} ${span(b)}`)),
      gone(o) && "passed"
    ].filter(Boolean).join(", ");
  };
  // One tab stop: the day picked, else the first that can be.
  const stop = () => { const at = picked(); return (at && !gone(at) ? at : props.choice.options.find((o) => !gone(o)))?.id; };
  const place = (from: number, to: number) => {
    const { from: first, to: last } = axis(), left = Math.max(first, from), right = Math.min(last, to);
    return { left: `${((left - first) / (last - first)) * 100}%`, width: `${((right - left) / (last - first)) * 100}%` };
  };
  return (
    <>
      <p class="asheet-question" id={id} dir="auto">{picked() ? [fmtDate(localDay(picked()!.date)), hours(picked()!)].filter(Boolean).join(", ") : props.choice.question}</p>
      <div class="asheet-days" role="radiogroup" aria-labelledby={id} data-open={picked() ? undefined : ""} onKeyDown={radioKeys} onFocusOut={(e) => { if (leaves(e)) props.left(); }}>
        <div class="asheet-axis" aria-hidden="true"><For each={axis().ticks}>{(tick) => <span>{clock(hour(tick % 1440))}</span>}</For></div>
        <Index each={props.choice.options}>{(option) => (
          <button type="button" role="radio" class="asheet-day" aria-checked={picked()?.id === option().id} aria-label={name(option())} tabIndex={stop() === option().id ? 0 : -1} disabled={!props.can || gone(option())} onClick={(e) => props.pick(option().id, !e.isTrusted)}>
            <span class="asheet-date"><span class="asheet-dot" aria-hidden="true" />{fmtDate(localDay(option().date))}</span>
            <span class="asheet-track">
              <Show when={spanOf(option())}>{(span) => <span class="asheet-bar" style={place(...span())}>{props.choice.label || hours(option())}</span>}</Show>
              <For each={busy().get(option().date)!.filter((b) => b.allDay)}>{(b) => <span class="asheet-under">{b.title}</span>}</For>
              <For each={busy().get(option().date)!.filter((b) => !b.allDay && b.to > axis().from && b.from < axis().to)}>{(b) => <BusyBox title={b.title} hours={span(b)} style={place(b.from, b.to)} />}</For>
            </span>
          </button>
        )}</Index>
      </div>
    </>
  );
}

// The list and the graph side by side, and the button. The slider moves what
// both show, and is kept once it is let go.
function Parts(props: { store: Store; nav?: Pick<Nav, "go"> | undefined; run: AiRun; sheet: AnswerSheet; read: ReadSheet; can: boolean; pick: Picks; left: () => void; used: () => void }) {
  const store = useStore(props.store);
  const [moving, setMoving] = createSignal<number | null>(null);
  const x = () => moving() ?? sliderAt(props.sheet, props.read);
  // Drawn anew only when it is another one, so that the slider keeps the focus.
  const graph = createMemo(() => props.read.graph, undefined, { equals: (a, b) => JSON.stringify(a?.part) === JSON.stringify(b?.part) });
  const left = () => toAdd(props.sheet, props.read);
  const added = () => props.sheet.added?.flat().length ?? 0;
  const [busy, setBusy] = createSignal(false);
  let foot: HTMLDivElement | undefined;
  const run = async (what: (store: Store, run: AiRun) => Promise<void>) => {
    if (busy()) return;
    setBusy(true);
    props.used();
    try { await attempt(() => what(props.store, props.run)); } finally { setBusy(false); }
    // The button that was pressed went, and the app's focus watcher can have
    // chosen the page's heading.
    if (!document.activeElement || document.activeElement.matches("body, h1")) foot?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  };
  // The things that are open, by id, and the last one pressed, which has the field.
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = createSignal<string | null>(null);
  const show = (id: string, on: boolean) => batch(() => {
    const next = new Set(open());
    if (on) next.add(id); else next.delete(id);
    setOpen(next);
    setAsking(on ? id : asking() === id ? null : asking());
  });
  // The AI answers about its own sheets only, and an agent's card has "Reply".
  const asks = () => props.can && !held(props.run);
  // Words that weren't sent, or are being read, are in sight again after a reload.
  const found = new Set<string>();
  createEffect(() => {
    store();
    for (const { id } of asks() ? props.read.list?.items ?? [] : []) {
      const draft = askedOf(props.store, props.run, id);
      if (found.has(id) || !draft || !(untrack(draft.words[0]).trim() || draft.sent.length)) continue;
      found.add(id);
      untrack(() => show(id, true));
    }
  });
  let list: HTMLUListElement | undefined;
  // An answer can take its own thing off the list, and the field goes with it.
  createEffect(on(() => (props.read.list?.items ?? []).map((i) => i.id), (ids, before) => {
    const at = before?.indexOf(untrack(asking) ?? "") ?? -1;
    if (at < 0 || ids.includes(before![at]!)) return;
    setAsking(null);
    queueMicrotask(() => { if (!document.activeElement || document.activeElement.matches("body, h1")) list?.children[Math.min(at, ids.length - 1)]?.querySelector<HTMLElement>(".asheet-thing")?.focus({ preventScroll: true }); });
  }));
  const ask = (id: string): Ask | undefined => (asks() && store().aiEnabled ? {
    run: props.run, open: open().has(id), field: asking() === id, show: (on) => { found.add(id); show(id, on); if (on) props.used(); }
  } : undefined);
  return (
    <>
      <div class="asheet-parts">
        <Show when={props.read.list}>{(things) => (
          <div class="asheet-list">
            <p class="asheet-question" dir="auto">{things().title}</p>
            <ul ref={list}><Index each={things().items}>{(item) => <Thing {...props} item={item()} x={x()} ask={ask(item().id)} pick={(value, arrow) => props.pick(item().id, value, arrow)} />}</Index></ul>
          </div>
        )}</Show>
        <Show when={graph()} keyed>{(graph) => (
          <div class="asheet-graph">
            <p class="asheet-question" dir="auto">{graph.part.title}</p>
            <p class="asheet-number" aria-live="off">{withUnit(graph.formulas[0]!({ x: x() }), graph.part.y.unit)}</p>
            <div class="ai-drawing"><Graph read={graph} at={{ get value() { return x(); }, set: setMoving, get disabled() { return !props.can; }, done: (value) => batch(() => {
              setMoving(null);
              if (value !== sliderAt(props.sheet, props.read)) props.pick(SLIDER, value);
            }) }} /></div>
          </div>
        )}</Show>
      </div>
      <Show when={props.read.tasks && (added() > 0 || (props.can && left().length > 0))}>
        <div class="asheet-foot" ref={foot}>
          <Show when={props.can && left().length}>{(n) => <Button size="sm" aria-disabled={busy()} onClick={() => void run(addTasks)}>Add {tasks(n())}</Button>}</Show>
          <Show when={added()}>{(n) => <span role="status">{tasks(n())} added <Show when={props.can}><Button variant="link" size="sm" aria-label={`Undo, ${tasks(n())} added`} aria-disabled={busy()} onClick={() => void run(takeBackTasks)}>Undo</Button></Show></span>}</Show>
        </div>
      </Show>
    </>
  );
}

// Asking about a thing. `field`: it is the last one that was pressed.
interface Ask { run: AiRun; open: boolean; field: boolean; show: (on: boolean) => void }

// A thing and who does it. An open one has the names to press. Pressing the
// name that was picked shows them again.
function Thing(props: { store: Store; nav?: Pick<Nav, "go"> | undefined; sheet: AnswerSheet; item: SheetItem; x: number; can: boolean; ask: Ask | undefined; pick: (id: string, arrow: boolean) => void; left: () => void }) {
  const store = useStore(props.store);
  const [changing, setChanging] = createSignal(false);
  const picked = () => pickedName(props.sheet, props.item);
  const words = () => wordsOf(props.item, props.x);
  const who = () => whoOf(props.sheet, props.item);
  const [named] = createResource(() => (props.item.names ? undefined : who()), (name): Promise<Named> => whoIs(props.store, name));
  const names = () => (props.can && props.item.names && (changing() || !picked()) ? props.item.names : undefined);
  let row!: HTMLLIElement;
  const focus = (what: string) => queueMicrotask(() => row.querySelector<HTMLElement>(what)?.focus({ preventScroll: true }));
  // Arrow keys go on through the names (radioKeys clicks the next one).
  const pick = (id: string, arrow: boolean) => {
    if (arrow) return batch(() => { setChanging(true); props.pick(id, true); });
    props.pick(id, false);
    setChanging(false);
    focus(".asheet-who");
  };
  const answer = () => props.sheet.asked?.[props.item.id]?.text;
  const draft = createMemo(() => { const id = props.item.id, { run, open } = props.ask ?? {}; return run && open ? untrack(() => draftFor(props.store, run, id, words())) : undefined; });
  const writing = () => (store(), !!draft()?.sent.length);
  const field = () => !!props.ask?.field || !!draft()?.words[0]().trim();
  const open = () => !!draft() && (field() || writing() || !!answer());
  const press = () => {
    const on = !open() || !props.ask!.field;
    props.ask!.show(on);
    // An answer is read without the keyboard of a phone.
    if (on && !(answer() && matchMedia(COARSE).matches)) focus(".asheet-ask textarea");
  };
  const why = () => (store().offline ? "Needs a connection" : draft()?.error[0]());
  return (
    <li ref={row} data-added={isAdded(props.sheet, props.item.id) ? "" : undefined}
      onKeyDown={(e) => { if (e.key === "Escape" && !e.isComposing && !e.defaultPrevented && open()) { e.preventDefault(); e.stopPropagation(); props.ask!.show(false); focus("button.asheet-thing"); } }}>
      <Show when={props.ask} fallback={<span class="asheet-thing" dir="auto">{words()}</span>}>
        <button type="button" class="asheet-thing" dir="auto" aria-expanded={open()} onClick={press}>{words()}</button>
      </Show>
      <Show when={names()} fallback={
        <Show when={who()} fallback={<Show when={props.item.names}>{(all) => <span class="asheet-name" dir="auto">{all().map((n) => n.name).join(" or ")}</span>}</Show>}>{(name) => (
          <Show when={props.can && props.item.names} fallback={
            <Show when={named()?.person && props.nav} fallback={<span class="asheet-name" dir="auto">{name()}</span>}><Button variant="link" tone="quiet" size="sm" onClick={() => openRecord(props.store, props.nav!, "people", named()!.person!)}>{name()}</Button></Show>
          }><Button variant="ghost" size="sm" class="asheet-who" aria-label={`${words()}: ${name()}. Change`} onClick={() => { setChanging(true); focus("[role=radio][tabindex='0']"); }}>{name()}</Button></Show>
        )}</Show>
      }>{(list) => (
        <span class="asheet-names" role="radiogroup" aria-label={props.item.question} data-open={picked() ? undefined : ""} onKeyDown={(e) => { if (e.key === "Escape" && changing()) { e.stopPropagation(); props.left(); setChanging(false); focus(".asheet-who"); } else radioKeys(e); }} onFocusOut={(e) => { if (leaves(e)) { props.left(); setChanging(false); } }}>
          <Index each={list()}>{(one, n) => <Button variant="outline" size="sm" role="radio" aria-checked={picked()?.id === one().id} tabIndex={(picked() ? picked()!.id === one().id : n === 0) ? 0 : -1} onClick={(e: MouseEvent) => pick(one().id, !e.isTrusted)}>{one().name}</Button>}</Index>
        </span>
      )}</Show>
      <Show when={open() && draft()}>{(draft) => (
        <div class="asheet-ask">
          <div class="asheet-answer" role="status">
            <Show when={writing()} fallback={<Show when={answer()}>{(text) => <p dir="auto">{plainText(proseDates(text()))}</p>}</Show>}>Working…</Show>
          </div>
          <Show when={writing()}><Button variant="ghost" size="sm" onClick={() => { void attempt(() => stopAsking(props.store, draft())); focus(".asheet-ask textarea"); }}>Stop</Button></Show>
          <Show when={field()}>
            <Composer placeholder="Ask or change this" label={`Ask or change: ${words()}`} text={draft().words}
              context={why() && <p class="tray-unsent" role="alert">{why()}</p>}
              onSend={async (text) => { if (store().offline) return false; void askThing(props.store, draft(), text); return true; }} />
          </Show>
        </div>
      )}</Show>
    </li>
  );
}

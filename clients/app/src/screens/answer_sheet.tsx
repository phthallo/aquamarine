// A sheet: an answer to a plan as up to four parts that the member fills with a
// press (answer_sheet.ts). It is the same part in the day's note, the answer
// card, the AI chat widget and Needs you, and in the history with `past`, where
// nothing can be pressed. All words in it but the app's own are the model's, so
// they are only ever text nodes.
import { batch, createEffect, createMemo, createResource, createSignal, createUniqueId, For, Index, on, onCleanup, onMount, Show, untrack, type JSX } from "solid-js";
import { Button } from "~/ui/button";
import { addTasks, axisOf, busyOn, chosen, CHOICE, follow, isAdded, openQuestions, passed, pickedName, press, readSheet, refetch, SLIDER, sheetNow, sliderAt, spanOf, takeBackTasks, toAdd, whoIs, whoOf, wordsOf, type Named, type ReadSheet } from "../answer_sheet";
import { fmtDate, fmtTimeOfDay, localDay } from "../format";
import { change, type SheetNeed } from "../needs";
import { attempt } from "../notify";
import { createPlace, PAST } from "../one_place";
import { useNow, useStore } from "../solid";
import type { Store } from "../store";
import type { AiRun, AnswerSheet, SheetItem, SheetOption } from "../types";
import { openRecord } from "./open_reference";
import { Graph, withUnit } from "./drawing";
import { ProjectLine } from "./needs_run";
import type { Nav } from "./shell";
import "../styles/answer_sheet.css";

export const sheetKey = (run: string) => `sheet:${run}`;
const KEPT = 7 * 864e5;
const hour = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

// The focus goes to the first part that is open.
export function focusOpen(el: HTMLElement) {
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
  // `filled` hears of the press that leaves no part open.
  const pick = (part: string, value: string | number) => {
    const { store: to, run, filled } = props;
    const before = sheet()!, id = press(to, run.id, { part, value }), now = sheetNow(to, run), plan = now && readSheet(now);
    if (plan && !openQuestions(to, now, plan).length) filled?.(() => undo(id));
    void attempt(() => follow(to, run, before));
  };
  const undo = (id: string) => {
    const { store: to, run } = props, before = sheetNow(to, run)!;
    press(to, run.id, { undo: id });
    void attempt(() => follow(to, run, before));
  };
  if (untrack(can)) {
    createPlace(PAST, el, () => [sheetKey(props.run.id)]);
    const again = () => void refetch(props.store, props.run.id);
    props.store.sheetWatch.add(again);
    onCleanup(() => props.store.sheetWatch.delete(again));
    onMount(() => { if (props.store.sheets.has(props.run.id)) again(); });
    const now = useNow();
    // Needs you has its open questions at once, also offline.
    createEffect(on(() => {
      const plan = read();
      return plan && props.run.status === "done" && (now(), Date.now() - Date.parse(props.run.created_at) < KEPT) ? [plan.title, ...openQuestions(store(), sheet()!, plan)].join("\n") : null;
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
      <section class="answer-sheet" ref={setEl} aria-label={plan().title} data-untrusted="true">
        <div class="asheet-head">
          <p class="asheet-title" role="heading" aria-level="3" dir="auto">{plan().title}</p>
          <Show when={can() && sheet()!.last}>{(last) => <Button variant="link" size="sm" onClick={() => { undo(last().id); el()?.querySelector<HTMLElement>("[role=radio][tabindex='0']")?.focus({ preventScroll: true }); }}>Undo</Button>}</Show>
        </div>
        <ProjectLine name={store().projects.get(sheet()!.project_id ?? "")?.name} />
        <Show when={plan().choice}>{(choice) => <Days store={props.store} choice={choice()} sheet={sheet()!} read={plan()} can={can()} pick={(value) => pick(CHOICE, value)} />}</Show>
        <Parts {...props} can={can()} sheet={sheet()!} read={plan()} pick={pick} />
      </section>
    )}</Show>
  );
}

type Choice = NonNullable<ReadSheet["choice"]>;

// The days or times as rows on one time axis, with what the calendar has then.
function Days(props: { store: Store; choice: Choice; sheet: AnswerSheet; read: ReadSheet; can: boolean; pick: (id: string) => void }) {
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
  const hours = (o: SheetOption) => (o.from ? `${clock(o.from)} to ${clock(o.to!)}` : "");
  const name = (o: SheetOption) => {
    const [from, to] = spanOf(o) ?? [axis().from, axis().to];
    const label = props.choice.label.toLowerCase();
    return [
      localDay(o.date).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }),
      hours(o) && `${label ? `${label} ` : ""}${hours(o)}`,
      ...busy().get(o.date)!.filter((b) => b.allDay || (b.to > Math.min(from, axis().from) && b.from < Math.max(to, axis().to))).map((b) => (b.allDay ? `${b.title}, all day` : `${b.title} ${clock(hour(Math.round(b.from)))} to ${clock(hour(Math.round(b.to) % 1440))}`)),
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
      <div class="asheet-days" role="radiogroup" aria-labelledby={id} data-open={picked() ? undefined : ""} onKeyDown={radioKeys}>
        <div class="asheet-axis" aria-hidden="true"><For each={axis().ticks}>{(tick) => <span>{clock(hour(tick % 1440))}</span>}</For></div>
        <Index each={props.choice.options}>{(option) => (
          <button type="button" role="radio" class="asheet-day" aria-checked={picked()?.id === option().id} aria-label={name(option())} tabIndex={stop() === option().id ? 0 : -1} disabled={!props.can || gone(option())} onClick={() => { if (picked()?.id !== option().id) props.pick(option().id); }}>
            <span class="asheet-date"><span class="asheet-dot" aria-hidden="true" />{fmtDate(localDay(option().date))}</span>
            <span class="asheet-track">
              <Show when={spanOf(option())}>{(span) => <span class="asheet-bar" style={place(...span())}>{props.choice.label || hours(option())}</span>}</Show>
              <For each={busy().get(option().date)!.filter((b) => !b.allDay && b.to > axis().from && b.from < axis().to)}>{(b) => <span class="asheet-busy" title={b.title} style={place(b.from, b.to)}>{b.title}</span>}</For>
              <For each={busy().get(option().date)!.filter((b) => b.allDay)}>{(b) => <span class="asheet-allday">{b.title}</span>}</For>
            </span>
          </button>
        )}</Index>
      </div>
    </>
  );
}

// The list and the graph side by side, and the button. The slider moves what
// both show, and is kept once it is let go.
function Parts(props: { store: Store; nav?: Pick<Nav, "go"> | undefined; run: AiRun; sheet: AnswerSheet; read: ReadSheet; can: boolean; pick: (part: string, value: string | number) => void }) {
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
    try { await attempt(() => what(props.store, props.run)); } finally { setBusy(false); }
    // The button that was pressed went, and the app's focus watcher can have
    // chosen the page's heading.
    if (!document.activeElement || document.activeElement.matches("body, h1")) foot?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  };
  const tasks = (n: number) => `${n} ${n === 1 ? "task" : "tasks"}`;
  return (
    <>
      <div class="asheet-parts">
        <Show when={props.read.list}>{(list) => (
          <div class="asheet-list">
            <p class="asheet-question" dir="auto">{list().title}</p>
            <ul><Index each={list().items}>{(item) => <Thing {...props} item={item()} x={x()} pick={(value) => props.pick(item().id, value)} />}</Index></ul>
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

// A thing and who does it. An open one has the names to press. Pressing the
// name that was picked shows them again.
function Thing(props: { store: Store; nav?: Pick<Nav, "go"> | undefined; sheet: AnswerSheet; item: SheetItem; x: number; can: boolean; pick: (id: string) => void }) {
  const [changing, setChanging] = createSignal(false);
  const picked = () => pickedName(props.sheet, props.item);
  const words = () => wordsOf(props.item, props.x);
  const who = () => whoOf(props.sheet, props.item);
  const [named] = createResource(() => (props.item.names ? undefined : who()), (name): Promise<Named> => whoIs(props.store, name));
  const names = () => (props.can && props.item.names && (changing() || !picked()) ? props.item.names : undefined);
  let row!: HTMLLIElement;
  const focus = (what: string) => queueMicrotask(() => row.querySelector<HTMLElement>(what)?.focus({ preventScroll: true }));
  const pick = (id: string, keyboard: boolean) => {
    if (picked()?.id !== id) props.pick(id);
    // Arrow keys go on through the names (radioKeys clicks the next one).
    if (keyboard) return void setChanging(true);
    setChanging(false);
    focus(".asheet-who");
  };
  return (
    <li ref={row} data-added={isAdded(props.sheet, props.item.id) ? "" : undefined}>
      <span class="asheet-thing" dir="auto">{words()}</span>
      <Show when={names()} fallback={
        <Show when={who()} fallback={<Show when={props.item.names}>{(all) => <span class="asheet-name" dir="auto">{all().map((n) => n.name).join(" or ")}</span>}</Show>}>{(name) => (
          <Show when={props.can && props.item.names} fallback={
            <Show when={named()?.person && props.nav} fallback={<span class="asheet-name" dir="auto">{name()}</span>}><Button variant="link" tone="quiet" size="sm" onClick={() => openRecord(props.store, props.nav!, "people", named()!.person!)}>{name()}</Button></Show>
          }><Button variant="ghost" size="sm" class="asheet-who" aria-label={`${words()}: ${name()}. Change`} onClick={() => { setChanging(true); focus("[role=radio][tabindex='0']"); }}>{name()}</Button></Show>
        )}</Show>
      }>{(list) => (
        <span class="asheet-names" role="radiogroup" aria-label={props.item.question} data-open={picked() ? undefined : ""} onKeyDown={(e) => { if (e.key === "Escape" && changing()) { e.stopPropagation(); setChanging(false); focus(".asheet-who"); } else radioKeys(e); }} onFocusOut={(e) => { if (changing() && !e.currentTarget.contains(e.relatedTarget as Node | null)) setChanging(false); }}>
          <Index each={list()}>{(one, n) => <Button variant="outline" size="sm" role="radio" aria-checked={picked()?.id === one().id} tabIndex={(picked() ? picked()!.id === one().id : n === 0) ? 0 : -1} onClick={(e: MouseEvent) => pick(one().id, !e.isTrusted)}>{one().name}</Button>}</Index>
        </span>
      )}</Show>
    </li>
  );
}

import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { X } from "lucide-solid";
import type { Store } from "../store";
import type { CalendarEvent, Task } from "../types";
import type { Nav } from "./shell";
import { attempt, type silentUndo } from "../notify";
import { convertRecord, type Original } from "../convert";
import { coveredBy, shownLines } from "../near_open";
import { useStore } from "../solid";
import { dayLabel, fmtMinutes, fmtTimeSpan } from "../format";
import { repeatLabel } from "../repeat";
import { dayOf } from "../zone";
import { Button } from "../ui/button";
import { IconButton } from "../ui/icon-button";
import { CoveredLine } from "./covered_line";

import "../styles/landed.css";

// What the composer just made, as a line above its box with Undo, while focus
// stays in the box (plan U4). Loaded with the first record made, so the
// startup bundle stays as it was.
export type Landed =
  | { kind: "task"; ids: string[]; undo: ReturnType<typeof silentUndo> }
  | { kind: "event"; id: string; attrs: Partial<CalendarEvent>; undo: ReturnType<typeof silentUndo> }
  | { kind: "events"; count: number; undo: ReturnType<typeof silentUndo> };

export function LandedLine(props: { store: Store; nav: Pick<Nav, "go" | "task">; landed: Landed; onClose: (made: Landed) => void; focusBox: () => void; ref: (el: HTMLElement) => void }) {
  const store = useStore(props.store);
  let line!: HTMLElement;
  const task = (id: string): Task | undefined => (store(), props.store.knownTask(props.store.serverId(id)) ?? props.store.knownTask(id));
  // The tasks that are still there.
  const tasks = () => (props.landed.kind === "task" ? props.landed.ids.flatMap((id) => task(id) ?? []) : []);
  const events = () => (props.landed.kind === "events" ? props.landed.count : 0);
  const many = () => events() > 1 || tasks().length > 1;
  const event = () => (props.landed.kind === "event" ? props.landed.attrs : null);
  createEffect(() => {
    const { landed } = props;
    shownLines.add(landed);
    onCleanup(() => shownLines.delete(landed));
  });
  // The open task that took the record's place.
  const check = createMemo(() => coveredBy(props.store, props.landed));
  const covered = () => { const c = check()(); return typeof c === "object" ? c : null; };
  createEffect(() => { if (check()() === "closed" || (!check()() && !event() && !events() && !tasks().length)) props.onClose(props.landed); });
  // A key pressed on a button here goes on in the box, as the button goes.
  const toBox = () => { if (line.contains(document.activeElement)) props.focusBox(); };
  const close = () => { toBox(); props.onClose(props.landed); };
  const [undoing, setUndoing] = createSignal(false);
  async function undo() {
    const { landed } = props;
    if (undoing()) return;
    toBox();
    setUndoing(true);
    try { if (await landed.undo()) props.onClose(landed); } finally { setUndoing(false); }
  }
  // The event as it is now, with the server's id once it has one.
  const eventNow = (): CalendarEvent => {
    const id = props.store.serverId((props.landed as Landed & { kind: "event" }).id);
    return props.store.eventNow(id) ?? { source: "aquamarine", ...event()!, id } as CalendarEvent;
  };
  const open = () => {
    if (event()) {
      const now = eventNow();
      void attempt(async () => (await import("./calendar")).eventEditor(props.store, { event: now }));
    } else props.nav.task(tasks()[0]!.id);
    props.onClose(props.landed);
  };
  const [converting, setConverting] = createSignal(false);
  async function convert() {
    const { landed } = props;
    if (converting()) return;
    toBox();
    setConverting(true);
    const from = (): Original => {
      if (event()) return { kind: "event", event: eventNow() };
      const now = tasks()[0]!;
      return { kind: "task", task: now, subtasks: props.store.subtasks.get(now.id) ?? [] };
    };
    try {
      await attempt(async () => { if (await convertRecord(props.store, from(), event() ? "task" : "event", "convert")) props.onClose(landed); });
    } finally { setConverting(false); }
  }
  const today = () => store().today?.date || undefined;
  const day = (at: string) => dayLabel(dayOf(new Date(at), props.store.timezone), today());
  const title = () => event() ? event()!.title || "Event" : events() ? `${events()} events` : many() ? `${tasks().length} tasks` : tasks()[0]?.title || "Task";
  const when = () => {
    const e = event();
    if (e) return !e.starts_at ? null : e.all_day ? day(e.starts_at) : `${day(e.starts_at)}, ${fmtTimeSpan(e.starts_at, e.ends_at, props.store.timeFormat, props.store.timezone)}`;
    const t = many() ? undefined : tasks()[0];
    if (t?.scheduled_at) return `${day(t.scheduled_at)}, ${props.store.clock(t.scheduled_at)}`;
    return t?.due_on ? dayLabel(t.due_on, today()) : null;
  };
  const details = () => {
    const t = many() ? undefined : tasks()[0];
    const of = event() ?? t;
    const assignee = props.store.memberName(t?.assignee_id);
    return [
      t?.project_id && props.store.projects.get(t.project_id)?.name,
      ...(of?.tags ?? []).map((tag) => `#${tag}`),
      t?.recurrence && repeatLabel(t.recurrence, today() || ""),
      t && fmtMinutes(t.duration_minutes),
      of?.location,
      assignee && `For ${assignee}`
    ].filter((text): text is string => !!text);
  };
  return (
    <div class="landed" role="status" ref={(el) => { line = el; props.ref(el); }}
      onMouseDown={(e) => e.preventDefault()}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } }}>
      <div class="landed-row">
        <Show when={!covered()} fallback={<div class="landed-covered"><CoveredLine store={props.store} nav={props.nav} tasks={[covered()!]} /></div>}>
          <Show when={!many()} fallback={<span class="landed-title" title={title()}><span class="sr-only">Saved: </span>{title()}</span>}>
            <button type="button" class="landed-title" title={title()} disabled={check()() === "taking"} onClick={open}><span class="sr-only">Saved: </span>{title()}</button>
          </Show>
          <Show when={when()}><span class="landed-when">{when()}</span></Show>
          <Show when={details().length}><span class="landed-more"><For each={details()}>{(text) => <span>{text}</span>}</For></span></Show>
        </Show>
        <span class="landed-actions">
          <Button variant="link" tone="quiet" size="sm" disabled={undoing()} onClick={() => void undo()}>{many() ? "Undo all" : "Undo"}</Button>
          <Show when={!many() && !covered()}><Button variant="link" tone="quiet" size="sm" disabled={converting() || check()() === "taking"} onClick={() => void convert()}>{event() ? "Make it a task" : "Make it an event"}</Button></Show>
          <IconButton label="Close" size="sm" onClick={close}><X size={16} aria-hidden="true" /></IconButton>
        </span>
      </div>
    </div>
  );
}

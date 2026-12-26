import { createEffect, createSignal, For, Match, Show, Switch } from "solid-js";
import type { Store } from "../store";
import type { CalendarEvent, Task } from "../types";
import type { Nav } from "./shell";
import { useStore } from "../solid";
import { fmtDay, fmtMinutes } from "../format";
import { repeatLabel } from "../repeat";
import { dayOf } from "../zone";
import { Button } from "../ui/button";
import { Sheet } from "../ui/sheet";

import "../styles/landed.css";

// What the composer just made, shown in a sheet beside the screen with
// "Saved · Undo" while focus stays in the box (plan U4). Loaded with the
// first record made, so the startup bundle stays as it was.
export type Landed =
  | { kind: "task"; ids: string[]; undo: () => Promise<boolean> }
  | { kind: "event"; id: string; attrs: Partial<CalendarEvent>; undo: () => Promise<boolean> };

const dayAt = (store: Store, at: string) => dayOf(new Date(at), store.timezone);

export function LandedSheet(props: { store: Store; nav: Pick<Nav, "go" | "task">; landed: Landed | null; onClose: () => void; avoid?: () => Element | undefined }) {
  const store = useStore(props.store);
  const today = () => store().today?.date || undefined;
  const task = (id: string): Task | undefined => (store(), props.store.knownTask(props.store.serverId(id)) ?? props.store.knownTask(id));
  // The tasks that are still there.
  const ids = (l: Landed) => (l.kind === "task" ? l.ids.filter(task) : []);
  const many = (l: Landed) => ids(l).length > 1;
  createEffect(() => { if (props.landed?.kind === "task" && !ids(props.landed).length) props.onClose(); });
  const [undoing, setUndoing] = createSignal(false);
  async function undo(l: Landed) {
    if (undoing()) return;
    setUndoing(true);
    try { if (await l.undo()) props.onClose(); } finally { setUndoing(false); }
  }
  const day = (l: Landed) => {
    if (l.kind === "event") return l.attrs.starts_at ? dayAt(props.store, l.attrs.starts_at) : null;
    const t = many(l) ? undefined : task(ids(l)[0]);
    return t?.scheduled_at ? dayAt(props.store, t.scheduled_at) : t?.due_on ?? null;
  };
  const title = (l: Landed) => (l.kind === "event" ? l.attrs.title || "Event" : many(l) ? `${ids(l).length} tasks` : task(ids(l)[0])?.title || "Task");
  const kind = (l: Landed) => (l.kind === "event" ? "Event" : many(l) ? "Tasks" : "Task");
  return (
    <Show when={props.landed}>{(l) => (
      <Sheet open onClose={props.onClose} title={title(l())} class="landed" avoid={props.avoid}
        head={<div class="landed-head">
          <h2 class="landed-title"><span class="landed-kind">{kind(l())}</span> {title(l())}</h2>
          <p class="landed-saved" role="status">
            <span>{day(l()) ? `Saved to ${fmtDay(day(l())!, today())}` : "Saved"}</span>
            <span aria-hidden="true">·</span>
            <Button variant="link" size="sm" class="landed-undo" disabled={undoing()} onClick={() => void undo(l())}>{many(l()) ? "Undo all" : "Undo"}</Button>
          </p>
        </div>}
        actions={<>
          <Show when={ids(l()).length === 1}>
            <Button onClick={() => { props.nav.task(props.store.serverId(ids(l())[0])); props.onClose(); }}>Open task</Button>
          </Show>
          <Show when={l().kind === "event"}>
            <Button onClick={() => { props.nav.go("calendar"); props.onClose(); }}>Open calendar</Button>
          </Show>
        </>}>
        <Switch>
          <Match when={l().kind === "event" && l()}>{(e) => <EventFields store={props.store} attrs={(e() as Extract<Landed, { kind: "event" }>).attrs} />}</Match>
          <Match when={many(l())}>
            <ul class="landed-list">
              <For each={ids(l())}>{(id) => <li classList={{ sub: !!task(id)?.parent_id }}>{task(id)?.title}<Show when={task(id)?.due_on}>{(d) => <span class="muted"> · {fmtDay(d(), today())}</span>}</Show></li>}</For>
            </ul>
          </Match>
          <Match when={task(ids(l())[0])}>{(t) => <TaskFields store={props.store} task={t()} />}</Match>
        </Switch>
      </Sheet>
    )}</Show>
  );
}

function Fields(props: { rows: [string, string | null | undefined][] }) {
  return (
    <dl class="landed-fields">
      <For each={props.rows.filter(([, v]) => v)}>{([label, value]) => <><dt>{label}</dt><dd>{value}</dd></>}</For>
    </dl>
  );
}

function TaskFields(props: { store: Store; task: Task }) {
  const today = () => props.store.today?.date || undefined;
  const when = () => {
    const t = props.task;
    if (t.scheduled_at) return `${fmtDay(dayAt(props.store, t.scheduled_at), today())}, ${props.store.clock(t.scheduled_at)}`;
    return t.due_on ? fmtDay(t.due_on, today()) : null;
  };
  const project = () => (props.task.project_id ? props.store.projects.get(props.task.project_id)?.name : null);
  const repeat = () => (props.task.recurrence ? repeatLabel(props.task.recurrence, today() || "") : null);
  return (
    <Fields rows={[
      ["When", when()],
      ["Length", fmtMinutes(props.task.duration_minutes) || null],
      ["Repeats", repeat()],
      ["Project", project()],
      ["Tags", props.task.tags?.length ? props.task.tags.map((t) => `#${t}`).join(" ") : null],
      ["Where", props.task.location],
      ["For", props.store.memberName(props.task.assignee_id)]
    ]} />
  );
}

function EventFields(props: { store: Store; attrs: Partial<CalendarEvent> }) {
  const today = () => props.store.today?.date || undefined;
  const when = () => {
    const a = props.attrs;
    if (!a.starts_at) return null;
    const day = fmtDay(dayAt(props.store, a.starts_at), today());
    return a.all_day ? day : `${day}, ${props.store.clock(a.starts_at)}–${props.store.clock(a.ends_at)}`;
  };
  return (
    <Fields rows={[
      ["When", when()],
      ["Where", props.attrs.location],
      ["Tags", props.attrs.tags?.length ? props.attrs.tags.map((t) => `#${t}`).join(" ") : null]
    ]} />
  );
}

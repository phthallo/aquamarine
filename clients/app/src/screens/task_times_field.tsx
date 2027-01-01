import { createSignal, For, Show, type Accessor } from "solid-js";
import type { Store } from "../store";
import type { Task } from "../types";
import { Plus, X } from "lucide-solid";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { focusAfterRemove } from "~/ui/repeat_rows";
import { addDays } from "../calendar";
import { fmtDate, fmtMinutes } from "../format";
import { undoNote } from "../notify";
import { durationChoices } from "../task_choices";
import { TIME_LIMIT } from "../task_time_edits";
import { timeId } from "../task_times";
import { fromInput, toInput } from "../zone";
import { DateButton, fmtClockTime, TimeInput } from "./when_field";

// One time in the sheet. `at` is on the workspace's clock, and "" once the
// time is removed; `minutes` is "" for no length. The first is the sheet's own
// Scheduled and Duration, which "Read from the title" can fill too.
interface TimeRow {
  id: string;
  at: Accessor<string>;
  setAt: (value: string) => void;
  minutes: Accessor<string>;
  setMinutes: (value: string) => void;
  done: Accessor<boolean>;
  setDone: (on: boolean) => void;
  // As last saved.
  was?: string;
}

const read = (r: TimeRow) => JSON.stringify([r.at(), r.minutes(), r.done()]);

export type TaskTimes = ReturnType<typeof taskTimes>;

// The sheet's times. They are saved with its other fields, each on its own.
export function taskTimes(store: Store, task: Partial<Task>, first: Pick<TimeRow, "at" | "setAt" | "minutes" | "setMinutes">) {
  const [firstDone, setFirstDone] = createSignal(false);
  const row = (id: string, at: string, minutes: string, isDone: boolean): TimeRow => {
    const [a, setAt] = createSignal(at), [m, setMinutes] = createSignal(minutes), [d, setDone] = createSignal(isDone);
    return { id, at: a, setAt, minutes: m, setMinutes, done: d, setDone };
  };
  const own: TimeRow = { id: task.id ? timeId(task as Task) : "", ...first, done: firstDone, setDone: setFirstDone };
  const others = (task.other_times ?? []).map((t) => {
    const r = row(t.id, toInput(new Date(t.starts_at), store.timezone), t.minutes ? String(t.minutes) : "", t.done);
    return { ...r, was: read(r) };
  });
  const byStart = (list: TimeRow[]) => [...list].sort((a, b) => a.at().localeCompare(b.at()));
  const [all, setAll] = createSignal(byStart([own, ...others]));
  const shown = () => all().filter((r) => r.at());
  let closed = false;

  return {
    // The id of the time in Scheduled when the sheet opened.
    own: own.id,
    shown,
    several: () => shown().length > 1,
    unsaved: () => firstDone() || all().some((r) => r !== own && read(r) !== (r.was ?? read({ ...r, at: () => "" }))),
    close: () => { closed = true; },
    // The day after the last one, at its time and for its length.
    add() {
      const last = byStart(shown()).at(-1)!;
      const made = row(crypto.randomUUID(), `${addDays(last.at().slice(0, 10), 1)}T${last.at().slice(11)}`, last.minutes(), false);
      setAll((list) => byStart([...list, made]));
    },
    remove(r: TimeRow) {
      const at = r.at();
      r.setAt("");
      undoNote(`Removed ${fmtDate(new Date(at))} ${fmtClockTime(at.slice(11), store.timeFormat)}`, () => {
        if (!closed) return r.setAt(at);
        // The sheet has saved without it.
        if (task.id) return store.changeTime(store.serverId(task.id), r.id || store.serverId(task.id), { starts_at: fromInput(at, store.timezone).toISOString(), minutes: Number(r.minutes()) || null, done: r.done() }, true);
      });
    },
    // Whether the last open time was ticked here, which finishes the task.
    finished: () => shown().length > 1 && shown().every((r) => r.done()) && (firstDone() || shown().some((r) => r !== own && !(r.was && JSON.parse(r.was)[2]))),
    // Saves the times but the sheet's own fields, on the task `id`.
    async save(id: string) {
      for (const r of all()) {
        if (r === own || read(r) === r.was || (!r.was && !r.at())) continue;
        const set = r.at() ? { starts_at: fromInput(r.at(), store.timezone).toISOString(), minutes: Number(r.minutes()) || null, done: r.done() } : null;
        await store.changeTime(id, r.id, set, !r.was);
        r.was = read(r);
      }
      if (firstDone() && own.at() && !shown().every((r) => r.done())) {
        await store.changeTime(id, own.id || id, { done: true });
        setFirstDone(false);
      }
    }
  };
}

// The rows of a task with several times.
export function TaskTimeRows(props: { store: Store; times: TaskTimes }) {
  function remove(r: TimeRow, button: HTMLElement) {
    const box = button.closest(".te-times")!.parentElement!;
    const at = props.times.shown().indexOf(r);
    props.times.remove(r);
    const left = [...box.querySelectorAll<HTMLElement>('.te-times [data-do="remove"]')];
    focusAfterRemove(left, Math.min(at, left.length - 1), box.querySelector(".te-add-time"));
  }
  return (
    <ul class="te-times" data-clock={props.store.timeFormat === "12h" ? "12h" : "24h"}>
      <For each={props.times.shown()}>{(r) => {
        const name = () => `${fmtDate(new Date(r.at()))} ${fmtClockTime(r.at().slice(11), props.store.timeFormat)}`;
        const id = `task-time-${r.id || "first"}`;
        return (
          <li classList={{ done: r.done() }}>
            <input type="checkbox" checked={r.done()} aria-label={`${name()} done`} onChange={(e) => r.setDone(e.currentTarget.checked)} />
            <DateButton id={id} label={`Date, ${name()}`} value={r.at().slice(0, 10)} onPick={(day) => r.setAt(`${day}T${r.at().slice(11)}`)} />
            <TimeInput id={`${id}-at`} label={`Time, ${name()}`} value={r.at().slice(11)} timeFormat={props.store.timeFormat} onPick={(time) => r.setAt(`${r.at().slice(0, 10)}T${time}`)} />
            <select aria-label={`Duration, ${name()}`} value={r.minutes()} onInput={(e) => r.setMinutes(e.currentTarget.value)}>
              <option value="">No duration</option>
              <For each={durationChoices(Number(r.minutes()))}>{(m) => <option value={String(m)}>{fmtMinutes(m)}</option>}</For>
            </select>
            <IconButton size="sm" data-do="remove" label={`Remove ${name()}`} onClick={(e) => remove(r, e.currentTarget)}><X size={16} /></IconButton>
          </li>
        );
      }}</For>
    </ul>
  );
}

export function AddTime(props: { times: TaskTimes }) {
  return (
    <Show when={props.times.shown().length && props.times.shown().length < TIME_LIMIT}>
      <Button variant="ghost" size="sm" class="te-add-time" onClick={() => props.times.add()}><Plus size={16} />Add a time</Button>
    </Show>
  );
}

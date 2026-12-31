// A project's card: its name with how many tasks are open, or as many of the
// next open tasks as the card's height holds. It follows the store.
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { Folder } from "lucide-solid";
import type { Store } from "../../store";
import { useStore } from "../../solid";
import { attempt, finishTask } from "../../notify";
import { projectTasks } from "../../project_tasks";
import { openRecord } from "../../screens/open_reference";
import { taskDetail } from "../../screens/palette";
import { byDue } from "../../screens/task_row";
import { isClosed, isWontDo } from "../../task_status";
import type { Task } from "../../types";
import { CheckButton } from "../../ui/check-button";
import { COARSE, useMedia } from "../../ui/responsive";
import type { CardNav } from ".";
import { projectHeight, projectRoom } from "./resolve";

// How long a task ticked here stays, so the next one doesn't come under the
// pointer at once.
const LINGER_MS = 700;

export function ProjectBody(props: { store: Store; nav: CardNav; id: string; record: string; height: number }) {
  const store = useStore(props.store);
  const coarse = useMedia(COARSE);
  const project = () => store().projects.get(props.id)!;
  const [ticked, setTicked] = createSignal<readonly string[]>([]);
  const timers = new Set<ReturnType<typeof setTimeout>>();
  onCleanup(() => timers.forEach(clearTimeout));
  const open = createMemo(() => projectTasks(store(), props.id).open);
  const listed = createMemo(() => [
    ...open(), ...ticked().map((id) => store().tasks.get(id)).filter((t): t is Task => !!t && isClosed(t) && t.project_id === props.id)
  ].sort(byDue));
  const room = createMemo(() => projectRoom(props.height, coarse()));
  // Too low for its tasks: the name alone.
  const small = () => room() < 2 && listed().length > room();
  const low = () => props.height < projectHeight(1, coarse());
  const shown = createMemo(() => (small() ? [] : listed().length > room() ? listed().slice(0, room() - 1) : listed()));
  const go = () => openRecord(props.store, props.nav, props.record.slice(0, props.record.indexOf("/")), props.record.slice(props.record.indexOf("/") + 1));
  function tick(task: Task) {
    if (isClosed(task)) return void attempt(() => props.store.reopenTask(task.id));
    // Before the store closes it, which takes it off the open tasks at once.
    setTicked([...ticked().filter((id) => id !== task.id), task.id]);
    const timer = setTimeout(() => { timers.delete(timer); setTicked(ticked().filter((id) => id !== task.id)); }, LINGER_MS);
    timers.add(timer);
    void finishTask(props.store, task.id);
  }
  const state = () => (project().archived_at ? "Archived" : small() && open().length ? `${open().length} open` : low() && !open().length ? "No open tasks" : "");
  return (
    <div class="card-project" classList={{ "card-project-small": small() || low() }} data-ref={`project:${props.id}`}>
      <div class="card-project-head">
        <Folder size={16} aria-hidden="true" />
        <button type="button" class="card-title" data-canvas-live onClick={go}>{project().name}</button>
        <Show when={state()}>{(s) => <span class="card-when">{s()}</span>}</Show>
      </div>
      <Show when={!small() && !low()}>
        <Show when={shown().length} fallback={<p class="card-project-none">No open tasks</p>}>
          <ul>
            <For each={shown()}>{(t) => (
              <li classList={{ done: isClosed(t) }}>
                <CheckButton class="card-check" data-canvas-live done={isClosed(t)} wontDo={isWontDo(t)} label={t.title} onCheck={() => tick(t)} />
                <span class="card-project-task" title={t.title}>{t.title}</span>
                <span class="card-when">{taskDetail(store(), t)}</span>
              </li>
            )}</For>
          </ul>
          <Show when={listed().length > shown().length}>
            <button type="button" class="card-project-more" data-canvas-live onClick={go}>{listed().length - shown().length} more</button>
          </Show>
        </Show>
      </Show>
    </div>
  );
}

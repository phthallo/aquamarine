import { Show, For } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Task } from "../types";
import { CheckButton } from "~/ui/check-button";
import { Button } from "~/ui/button";
import { isoDate } from "../format";
import { openBlockers, taskMeta } from "../views/task_meta";
import { attempt, deleteNote, finishTask } from "../notify";
import { draggable } from "../dnd";
import { TaskChanges } from "./ai_inline";
import { noteOpened } from "../recent";

// Drops a task the server refused to make, held like a delete so the note
// can bring it back.
export function discardDraft(store: Store, id: string) {
  deleteNote(`Discarded ${store.tasks.get(id)?.title || "task"}`, store.holdDelete("task", id));
}

// A task the server refused to make: why, with Try again and Discard. Its
// clicks stay off the row, which opens the task. Not a live region: the
// shell says once how many changes are not saved.
export function DraftNotice(props: { store: Store; id: string }) {
  const store = useStore(props.store);
  return (
    <Show when={store().draftError(props.id)}>{(reason) => (
      <div class="draft-error" onClick={(e) => e.stopPropagation()}>
        <span>Not saved: {reason()}</span>
        <Button variant="link" size="sm" class="h-auto p-0" onClick={() => attempt(() => props.store.retryDraft(props.id))}>Try again</Button>
        <Button variant="link" size="sm" class="h-auto p-0" onClick={() => discardDraft(props.store, props.id)}>Discard</Button>
      </div>
    )}</Show>
  );
}

// `showParent`: a subtask says which task it is in, for lists outside that task.
export function TaskRow(props: { store: Store; task: Task; showTime?: boolean; showDue?: boolean; showParent?: boolean }) {
  const store = useStore(props.store);
  const live = () => store().tasks.get(props.task.id) || props.task;
  const done = () => live().status === "done";
  const project = () => store().project(live().project_id);
  const overdue = () => !!props.showDue && !done() && !!live().due_on && live().due_on! < todayDate(store());
  const meta = () => {
    const t = live();
    const parent = props.showParent && t.parent_id ? store().tasks.get(t.parent_id) : undefined;
    const blockers = openBlockers(t, (id) => store().tasks.get(id)).map((b) => b.title);
    const parts = taskMeta(t, { today: todayDate(store()), project: project() ?? undefined, due: props.showDue, blockers });
    return parent ? [`in ${parent.title}`, ...parts] : parts;
  };
  const toggle = (e: MouseEvent) => {
    e.stopPropagation();
    if (done()) attempt(() => props.store.reopenTask(live().id));
    else finishTask(props.store, live().id);
  };
  return (
    <div class={done() ? "task done" : overdue() ? "task overdue" : "task"} tabIndex={-1} data-task-id={live().id} data-lift onClick={() => taskSheet(props.store, live().id)} {...draggable(() => ({ type: "task", task_id: live().id }), () => live().title)}>
      <Show when={props.showTime}><span class="time">{store().clock(live().scheduled_at)}</span></Show>
      <CheckButton done={done()} label={live().title} onCheck={toggle} />
      <div class="body">
        <button type="button" class="title open-task">{live().title}</button>
        <Show when={meta().length}>
          <div class="meta">
            <For each={meta()}>{(m, i) => (
              <>
                {i() ? " · " : ""}
                {typeof m === "string" ? m
                  : m.kind === "tag" ? <span class="tag-link" data-tag={m.tag}>#{m.tag}</span>
                  : m.kind === "due" ? <span class="due">{m.text}</span>
                  : m.kind === "project" ? <span class="project-link" data-project={m.project.id}><span class={m.project.color ? `dot c-${m.project.color}` : "dot"} /> {m.project.name}</span>
                  : m.kind === "planned" ? null : m.text}
              </>
            )}</For>
          </div>
        </Show>
        <DraftNotice store={props.store} id={live().id} />
        <TaskChanges store={props.store} task={live()} />
      </div>
      <Show when={(live().priority || 0) >= 2}>
        <span class="flag" role="img" aria-label={live().priority === 3 ? "High priority" : "Medium priority"} title={live().priority === 3 ? "High priority" : "Medium priority"}>{"!".repeat(live().priority! - 1)}</span>
      </Show>
    </div>
  );
}

// The editor is imported on open: the home page draws task rows, and must
// not load the editor with them.
export function taskSheet(store: Store, id: string) {
  noteOpened(store, "task", id);
  return import("./task_editor").then((m) => m.taskEditor(store, { id }));
}

export const todayDate = (store: Store) => store.today?.date || isoDate(new Date());

// Open tasks by due date, undated last; then position and age.
export function byDue(a: Task, b: Task) {
  return (a.due_on || "9999").localeCompare(b.due_on || "9999")
    || (a.position ?? 0) - (b.position ?? 0)
    || (a.created_at || "").localeCompare(b.created_at || "");
}

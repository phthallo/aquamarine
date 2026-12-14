import { Show, For } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Task } from "../types";
import { CheckButton } from "~/ui/check-button";
import { Button } from "~/ui/button";
import { fmtMinutes, fmtDay, isoDate } from "../format";
import { attempt, finishTask } from "../notify";
import { draggable } from "../dnd";
import { discardDraft, taskEditor } from "./task_editor";
import { TaskChanges } from "./ai_inline";
import { noteOpened } from "../recent";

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
    const out: (string | { tag: string } | { due: string } | { id: string; color?: string | null | undefined; name: string })[] = [];
    const parent = props.showParent && t.parent_id ? store().tasks.get(t.parent_id) : undefined;
    if (parent) out.push(`in ${parent.title}`);
    if (props.showDue && t.due_on) out.push({ due: `due ${fmtDay(t.due_on, store().today?.date)}` });
    if (t.duration_minutes) out.push(fmtMinutes(t.duration_minutes));
    if (t.subtasks_total) out.push(`${t.subtasks_done ?? 0}/${t.subtasks_total}`);
    const p = project();
    if (p) out.push({ id: p.id, color: p.color, name: p.name });
    for (const tag of t.tags || []) out.push({ tag });
    return out;
  };
  const toggle = (e: MouseEvent) => {
    e.stopPropagation();
    if (done()) attempt(() => props.store.reopenTask(live().id));
    else finishTask(props.store, live().id);
  };
  return (
    <div class={done() ? "task done" : overdue() ? "task overdue" : "task"} tabIndex={-1} data-task-id={live().id} onClick={() => taskSheet(props.store, live().id)} {...draggable(() => ({ type: "task", task_id: live().id }), () => live().title)}>
      <Show when={props.showTime}><span class="time">{store().clock(live().scheduled_at)}</span></Show>
      <CheckButton done={done()} onCheck={toggle} />
      <div class="body">
        <button type="button" class="title open-task">{live().title}</button>
        <Show when={meta().length}>
          <div class="meta">
            <For each={meta()}>{(m, i) => (
              <>
                {i() ? " · " : ""}
                {typeof m === "string" ? m
                  : "tag" in m ? <span class="tag-link" data-tag={m.tag}>#{m.tag}</span>
                  : "due" in m ? <span class="due">{m.due}</span>
                  : <span class="project-link" data-project={m.id}><span class={m.color ? `dot c-${m.color}` : "dot"} /> {m.name}</span>}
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

export function taskSheet(store: Store, id: string) {
  noteOpened(store, "task", id);
  return taskEditor(store, { id });
}

export const todayDate = (store: Store) => store.today?.date || isoDate(new Date());

// Open tasks by due date, undated last; then position and age.
export function byDue(a: Task, b: Task) {
  return (a.due_on || "9999").localeCompare(b.due_on || "9999")
    || (a.position ?? 0) - (b.position ?? 0)
    || (a.created_at || "").localeCompare(b.created_at || "");
}

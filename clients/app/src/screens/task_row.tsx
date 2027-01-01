import { Show, Suspense } from "solid-js";
import { lazy } from "../lazy";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Task } from "../types";
import { CheckButton } from "~/ui/check-button";
import { todayOf } from "../needs";
import { openBlockers, taskMeta } from "../views/task_meta";
import { isClosed, isWontDo } from "../task_status";
import { RowEnd, TaskMetaLine, type MetaItem } from "../views/task_meta_line";
import { SourceLine } from "~/ui/source-line";
import { attempt, finishTask } from "../notify";
import { draggable } from "../dnd";
import { DraftNotice, taskSheet } from "./tasks";

// Loads with the first waiting change, so plain lists come without the AI views.
const TaskChanges = lazy(() => import("./ai_inline").then((m) => ({ default: m.TaskChanges })));

// `showParent`: a subtask says which task it is in, for lists outside that task.
export function TaskRow(props: { store: Store; task: Task; showTime?: boolean; showDue?: boolean; showParent?: boolean }) {
  const store = useStore(props.store);
  const live = () => store().tasks.get(props.task.id) || props.task;
  const done = () => isClosed(live());
  const project = () => store().project(live().project_id);
  const overdue = () => !!props.showDue && !done() && !!live().due_on && live().due_on! < todayOf(store());
  const meta = (): MetaItem[] => {
    const t = live();
    const parent = props.showParent && t.parent_id ? store().tasks.get(t.parent_id) : undefined;
    const blockers = openBlockers(t, (id) => store().tasks.get(id)).map((b) => b.title);
    const parts = taskMeta(t, { today: todayOf(store()), project: project() ?? undefined, due: props.showDue, blockers });
    return parent ? [{ kind: "text", text: `in ${parent.title}` }, ...parts] : parts;
  };
  const toggle = (e: MouseEvent) => {
    e.stopPropagation();
    if (done()) attempt(() => props.store.reopenTask(live().id));
    else finishTask(props.store, live().id);
  };
  return (
    <div class={done() ? "task done" : overdue() ? "task overdue" : "task"} tabIndex={-1} data-task-id={live().id} data-lift onClick={() => taskSheet(props.store, live().id)} {...draggable(() => ({ type: "task", task_id: live().id }), () => live().title)}>
      <Show when={props.showTime}><span class="time">{store().clock(live().scheduled_at)}</span></Show>
      <CheckButton done={done()} wontDo={isWontDo(live())} label={live().title} onCheck={toggle} />
      <div class="body">
        <button type="button" class="title open-task">{live().title}</button>
        <SourceLine store={props.store} source={live().source} />
        <TaskMetaLine parts={meta()} />
        <DraftNotice store={props.store} id={live().id} />
        <Suspense><TaskChanges store={props.store} task={live()} /></Suspense>
      </div>
      <Show when={(live().priority || 0) >= 2}>
        <span class="flag" role="img" aria-label={live().priority === 3 ? "High priority" : "Medium priority"} title={live().priority === 3 ? "High priority" : "Medium priority"}>{"!".repeat(live().priority! - 1)}</span>
      </Show>
      <RowEnd store={props.store} parts={meta()} source={live().source} />
    </div>
  );
}

// Open tasks by due date, undated last; then position and age.
export function byDue(a: Task, b: Task) {
  return (a.due_on || "9999").localeCompare(b.due_on || "9999")
    || (a.position ?? 0) - (b.position ?? 0)
    || (a.created_at || "").localeCompare(b.created_at || "");
}

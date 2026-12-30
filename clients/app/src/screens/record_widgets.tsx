import { createMemo, For, Show } from "solid-js";
import { useStore } from "../solid";
import type { Task } from "../types";
import { attempt, finishTask } from "../notify";
import { isClosed, isWontDo } from "../task_status";
import { draggable } from "../dnd";
import { dayLabel } from "../format";
import { todayOf } from "../needs";
import { render } from "../markdown_render";
import { tagChipClass, taskDay } from "../views/task_day";
import { CheckButton } from "~/ui/check-button";
import { WidgetBody, WidgetEmpty } from "~/ui/widget";
import { atLeast } from "~/ui/responsive";
import { OpenButton, type WidgetProps } from "./widgets";
import { SourceLine } from "~/ui/source-line";

// The task's title as the widget's heading, with its date and tags under it;
// a medium or full tile adds its notes and subtasks. The tab says "Task",
// so the title is not shown twice.
export function TaskWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const task = () => (store().tasks.get(props.config.task_id!) as Task | undefined) || null;
  const today = () => todayOf(store());
  const roomy = () => atLeast(props.size(), "medium");
  const subtasks = createMemo(() => {
    const id = props.config.task_id;
    return ([...store().tasks.values()] as Task[]).filter((t) => t.parent_id === id).sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  });
  const check = (e: MouseEvent, t: Task) => {
    e.stopPropagation();
    if (isClosed(t)) attempt(() => props.store.reopenTask(t.id));
    else finishTask(props.store, t.id);
  };
  return (
    <WidgetBody class="task-widget">
      <Show when={task()} fallback={<WidgetEmpty text="Task deleted" />}>{(t) => {
        const day = () => taskDay(t(), store().pref("timezone"));
        return (
          <>
            <OpenButton head={props.head} label="Open task" onOpen={() => props.nav.task(t().id)} />
            <div class="task-head">
              <CheckButton done={isClosed(t())} wontDo={isWontDo(t())} label={t().title} onCheck={(e) => check(e, t())} />
              <button type="button" class="task-title" onClick={() => props.nav.task(t().id)} {...draggable({ type: "task", task_id: t().id }, t().title)}>{t().title}</button>
            </div>
            <SourceLine store={props.store} source={t().source} open />
            <Show when={day() || (t().tags || []).length}>
              <div class="task-meta">
                <Show when={day()}>{(d) => <span classList={{ overdue: d() < today() }}>{dayLabel(d(), today())}</span>}</Show>
                <For each={t().tags || []}>{(tag) => <span class={tagChipClass(store().tagColors[tag])}><span class="name">{tag}</span></span>}</For>
              </div>
            </Show>
            <Show when={roomy() && t().notes?.trim()}>
              <div class="prose task-notes" innerHTML={render(t().notes!)} />
            </Show>
            <Show when={roomy() && subtasks().length}>
              <ul class="task-subtasks">
                <For each={subtasks()}>{(s) => (
                  <li classList={{ done: isClosed(s) }}>
                    <CheckButton done={isClosed(s)} wontDo={isWontDo(s)} label={s.title} onCheck={(e) => check(e, s)} />
                    <button type="button" class="title" onClick={() => props.nav.task(s.id)}>{s.title}</button>
                  </li>
                )}</For>
              </ul>
            </Show>
          </>
        );
      }}</Show>
    </WidgetBody>
  );
}

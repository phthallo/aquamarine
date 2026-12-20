import { createEffect, createMemo, For, Show } from "solid-js";
import { useStore } from "../solid";
import type { Page, Task } from "../types";
import { attempt, finishTask } from "../notify";
import { draggable } from "../dnd";
import { dayLabel, isoDate } from "../format";
import { render } from "../markdown_render";
import { tagChipClass, taskDay } from "../views/task_views";
import { CheckButton } from "~/ui/check-button";
import { WidgetBody, WidgetEmpty } from "~/ui/widget";
import { atLeast } from "~/ui/responsive";
import { ensureBody, OpenButton, type WidgetProps } from "./widgets";

export function NoteWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const page = () => (store().pages.get(props.config.page_id!) as Page | undefined) || null;
  const linkTarget = createMemo(() => store().linkResolver());
  createEffect(() => ensureBody(props.store, page()));
  function click(e: MouseEvent) {
    const link = (e.target as HTMLElement).closest("a");
    if (link?.dataset.attachment != null) {
      e.preventDefault();
      void props.store.attachments.download(link.dataset.attachment);
      return;
    }
    if (!link || link.dataset.wiki == null) return;
    e.preventDefault();
    const target = store().linkTarget(link.dataset.wiki) as Page | null;
    target ? props.nav.page(target.id) : props.nav.newPage(link.dataset.wiki);
  }
  return (
    <WidgetBody>
      <Show when={page()} fallback={<WidgetEmpty text="Note deleted" />}>{(p) => (
        <>
          <Show when={p().body != null} fallback={<WidgetEmpty text="Loading" />}>
            <Show when={p().body!.trim()} fallback={<WidgetEmpty text="Empty note" />}>
              <div class="prose" innerHTML={render(p().body!, { exists: (t) => linkTarget()(t) != null, attachment: store().attachments.lookup })} onClick={click} />
            </Show>
          </Show>
          <OpenButton head={props.head} label="Open note" onOpen={() => props.nav.page(p().id)} />
        </>
      )}</Show>
    </WidgetBody>
  );
}

// The task's title as the widget's heading, with its date and tags under it;
// a medium or full tile adds its notes and subtasks. The tab says "Task",
// so the title is not shown twice.
export function TaskWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const task = () => (store().tasks.get(props.config.task_id!) as Task | undefined) || null;
  const today = () => store().today?.date || isoDate(new Date());
  const roomy = () => atLeast(props.size(), "medium");
  const subtasks = createMemo(() => {
    const id = props.config.task_id;
    return ([...store().tasks.values()] as Task[]).filter((t) => t.parent_id === id).sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  });
  const check = (e: MouseEvent, t: Task) => {
    e.stopPropagation();
    if (t.status === "done") attempt(() => props.store.reopenTask(t.id));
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
              <CheckButton done={t().status === "done"} label={t().title} onCheck={(e) => check(e, t())} />
              <button type="button" class="task-title" onClick={() => props.nav.task(t().id)} {...draggable({ type: "task", task_id: t().id }, t().title)}>{t().title}</button>
            </div>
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
                  <li classList={{ done: s.status === "done" }}>
                    <CheckButton done={s.status === "done"} label={s.title} onCheck={(e) => check(e, s)} />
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

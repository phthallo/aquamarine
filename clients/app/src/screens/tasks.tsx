import { createRoot, createSignal, onCleanup, Show, For } from "solid-js";
import { render } from "solid-js/web";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Parsed, Task } from "../types";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { fmtTime, fmtMinutes, fmtDay, isoDate, parseTime } from "../format";
import { attempt, note } from "../notify";
import { draggable, dropTarget, type Payload } from "../dnd";
import { PRIORITIES, REPEATS, taskEditor } from "./task_editor";
import { TaskChanges } from "./ai_inline";

// Schedules unscheduled open tasks into the free time of the days from
// `from` to `to` and says how many landed.
export async function autoplan(store: Store, from?: string, to?: string) {
  await attempt(async () => {
    const planned = await store.autoplan(from, to);
    note(planned ? `Planned ${planned} ${planned === 1 ? "task" : "tasks"}` : "Nothing left to plan.");
  });
}

// Makes `list`, which renders `.task` rows in position order, reorder its
// tasks by drag: the insertion index comes from the pointer against each
// row's middle. `ids()` is the order the list shows. Call from a ref.
export function reorderTarget(list: HTMLElement, store: Store, ids: () => string[]) {
  const rows = () => [...list.querySelectorAll<HTMLElement>(":scope > .task")];
  const indexAt = (e: MouseEvent) => {
    const i = rows().findIndex((r) => { const b = r.getBoundingClientRect(); return e.clientY < b.top + b.height / 2; });
    return i < 0 ? rows().length : i;
  };
  const clear = () => { for (const r of rows()) r.classList.remove("drop-before", "drop-after"); };
  onCleanup(dropTarget(list, {
    accepts: (p: Payload) => p.type === "task" && p.task_id != null && ids().includes(p.task_id),
    over: (_p, e) => {
      clear();
      const all = rows();
      const i = indexAt(e);
      (all[i] || all[all.length - 1])?.classList.add(all[i] ? "drop-before" : "drop-after");
    },
    leave: clear,
    drop: (p, e) => {
      if (p.type !== "task" || p.task_id == null) return;
      const order = ids();
      const from = order.indexOf(p.task_id);
      if (from < 0) return;
      let to = indexAt(e);
      order.splice(from, 1);
      if (to > from) to -= 1;
      order.splice(to, 0, p.task_id);
      attempt(() => store.reorderTasks(order));
    }
  }));
}

// One task row with a check button. Clicking the row opens the task sheet.
export function TaskRow(props: { store: Store; task: Task; showTime?: boolean; showDue?: boolean }) {
  const store = useStore(props.store);
  const live = () => store().tasks.get(props.task.id) || props.task;
  const done = () => live().status === "done";
  const project = () => store().project(live().project_id);
  const overdue = () => !!props.showDue && !done() && !!live().due_on && live().due_on! < todayDate(store());
  const meta = () => {
    const t = live();
    const out: (string | { tag: string } | { due: string } | { id: string; color?: string | null; name: string })[] = [];
    if (props.showDue && t.due_on) out.push({ due: `due ${fmtDay(t.due_on, store().today?.date)}` });
    if (t.duration_minutes) out.push(fmtMinutes(t.duration_minutes));
    const p = project();
    if (p) out.push({ id: p.id, color: p.color, name: p.name });
    for (const tag of t.tags || []) out.push({ tag });
    return out;
  };
  const toggle = (e: MouseEvent) => {
    e.stopPropagation();
    attempt(() => (done() ? props.store.reopenTask(live().id) : props.store.completeTask(live().id)));
  };
  return (
    <div class={done() ? "task done" : overdue() ? "task overdue" : "task"} tabIndex={-1} data-task-id={live().id} onClick={() => taskSheet(props.store, live().id)} {...draggable(() => ({ type: "task", task_id: live().id }), () => live().title)}>
      <Show when={props.showTime}><span class="time">{fmtTime(live().scheduled_at, store().timeFormat)}</span></Show>
      <button class={done() ? "check-btn on" : "check-btn"} aria-label={done() ? "Reopen" : "Done"} onClick={toggle}>{done() ? "✓" : ""}</button>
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
                  : <span class="project-link" data-project={m.id}><span class="dot" style={m.color ? { background: m.color } : undefined} /> {m.name}</span>}
              </>
            )}</For>
          </div>
        </Show>
        <TaskChanges store={props.store} task={live()} />
      </div>
      <Show when={(live().priority || 0) >= 2}><span class="flag">!</span></Show>
    </div>
  );
}

// For screens not yet in Solid. The row is static; the caller redraws it.
export function taskRow(store: Store, task: Task, options: { showTime?: boolean; showDue?: boolean } = {}) {
  return createRoot(() => (<TaskRow store={store} task={task} {...options} />) as HTMLElement);
}

export function taskSheet(store: Store, id: string) {
  return taskEditor(store, { id });
}

export const todayDate = (store: Store) => store.today?.date || isoDate(new Date());

// Open tasks by due date, undated last; then position and age.
export function byDue(a: Task, b: Task) {
  return (a.due_on || "9999").localeCompare(b.due_on || "9999")
    || (a.position ?? 0) - (b.position ?? 0)
    || (a.created_at || "").localeCompare(b.created_at || "");
}

// The most recently completed first.
export function byCompleted(a: Task, b: Task) {
  return (b.completed_at || "").localeCompare(a.completed_at || "");
}

const PARSE_AFTER_MS = 300;

// The capture preview: the title the task gets and the fields the server
// read, or "" when it read nothing from `line`.
function describeCapture(store: Store, parsed: Parsed, line: string) {
  const today = todayDate(store);
  const parts: string[] = [];
  const at = parseTime(parsed.scheduled_at);
  if (at) parts.push(`${fmtDay(isoDate(at), today)} ${fmtTime(parsed.scheduled_at, store.timeFormat)}`);
  if (parsed.due_on) parts.push(`due ${fmtDay(parsed.due_on, today)}`);
  if (parsed.duration_minutes) parts.push(fmtMinutes(parsed.duration_minutes));
  if (parsed.recurrence) parts.push(REPEATS.find(([value]) => value === parsed.recurrence)?.[1] || parsed.recurrence);
  if (parsed.location) parts.push(`@ ${parsed.location}`);
  parts.push(...parsed.tags.map((t) => `#${t}`));
  const project = parsed.project_id ? store.projects.get(parsed.project_id) : undefined;
  if (project) parts.push(project.name);
  if (parsed.priority > 0 && PRIORITIES[parsed.priority]) parts.push(PRIORITIES[parsed.priority][1]);
  if (!parts.length && parsed.title === line) return "";
  return [`Saved as “${parsed.title}”`, ...parts].join(" · ");
}

// Quick capture. The server parses durations, dates and project keywords
// out of the text, the same as the web capture box. A line is parsed again
// once typing pauses, to preview what it will save as.
export function CaptureDialog(props: { store: Store; open: boolean; onOpenChange: (open: boolean) => void; initialText?: string }) {
  const [text, setText] = createSignal(props.initialText || "");
  const [busy, setBusy] = createSignal(false);
  const [preview, setPreview] = createSignal("");
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  function edited(value: string) {
    setText(value);
    setPreview("");
    clearTimeout(timer);
    const line = value.trim();
    // Several lines become several tasks; only one line is previewed.
    if (!line || line.includes("\n")) return;
    timer = setTimeout(async () => {
      let parsed: Parsed;
      // Offline, or when the server refuses, there is no preview.
      try { parsed = await props.store.api.parse(line); } catch { return; }
      if (text().trim() === line) setPreview(describeCapture(props.store, parsed, line));
    }, PARSE_AFTER_MS);
  }
  async function save() {
    const value = text().trim();
    if (!value || busy()) return;
    setBusy(true);
    if (await attempt(() => props.store.capture(value))) props.onOpenChange(false);
    setBusy(false);
  }
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent class="capture">
        <DialogTitle>Capture</DialogTitle>
        <textarea
          value={text()}
          onInput={(e) => edited(e.currentTarget.value)}
          placeholder="Call the dentist tomorrow 15m #home"
          ref={(el) => queueMicrotask(() => el.focus())}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); save(); } }}
        />
        <p class="hint preview" aria-live="polite">{preview()}</p>
        <div class="row">
          <Button onClick={save} disabled={busy()}>Add to inbox</Button>
          <span class="hint">Enter to add, <span class="kbd">Shift+Enter</span> for a new line</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// Opens the capture dialog on its own and unmounts it once closed.
export function captureDialog(store: Store, initialText = "") {
  const dispose = render(() => {
    const [open, setOpen] = createSignal(true);
    return <CaptureDialog store={store} open={open()} onOpenChange={(next) => { setOpen(next); if (!next) queueMicrotask(dispose); }} initialText={initialText} />;
  }, document.createElement("div"));
}

import { createRoot, createSignal, Show, For } from "solid-js";
import { render } from "solid-js/web";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Task } from "../types";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { fmtTime, fmtMinutes, fmtDay } from "../format.js";
import { attempt } from "../dom.js";
import { draggable } from "../dnd.js";
import { taskEditor } from "./task_editor.js";

// One task row with a check button. Clicking the row opens the task sheet.
export function TaskRow(props: { store: Store; task: Task; showTime?: boolean; showDue?: boolean }) {
  const store = useStore(props.store);
  const live = () => store().tasks.get(props.task.id) || props.task;
  const done = () => live().status === "done";
  const project = () => store().project(live().project_id);
  const meta = () => {
    const t = live();
    const out: (string | { color?: string | null; name: string })[] = [];
    if (props.showDue && t.due_on) out.push(`due ${fmtDay(t.due_on, store().today?.date)}`);
    if (t.duration_minutes) out.push(fmtMinutes(t.duration_minutes));
    const p = project();
    if (p) out.push({ color: p.color, name: p.name });
    for (const tag of t.tags || []) out.push(`#${tag}`);
    return out;
  };
  const toggle = (e: MouseEvent) => {
    e.stopPropagation();
    attempt(() => (done() ? props.store.reopenTask(live().id) : props.store.completeTask(live().id)));
  };
  return (
    <div class={done() ? "task done" : "task"} onClick={() => taskSheet(props.store, live().id)} {...draggable(() => ({ type: "task", task_id: live().id }), () => live().title)}>
      <Show when={props.showTime}><span class="time">{fmtTime(live().scheduled_at, store().timeFormat)}</span></Show>
      <button class={done() ? "check-btn on" : "check-btn"} aria-label={done() ? "Reopen" : "Done"} onClick={toggle}>{done() ? "✓" : ""}</button>
      <div class="body">
        <div class="title">{live().title}</div>
        <Show when={meta().length}>
          <div class="meta">
            <For each={meta()}>{(m, i) => (
              <>
                {i() ? " · " : ""}
                {typeof m === "string" ? m : <span><span class="dot" style={m.color ? { background: m.color } : undefined} /> {m.name}</span>}
              </>
            )}</For>
          </div>
        </Show>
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
  // The editor is still untyped JS; its `id` default of null narrows the inferred type.
  return (taskEditor as unknown as (store: Store, options: { id: string }) => Promise<unknown>)(store, { id });
}

// Quick capture. The server parses durations, dates and project keywords
// out of the text, the same as the web capture box.
export function CaptureDialog(props: { store: Store; open: boolean; onOpenChange: (open: boolean) => void; initialText?: string }) {
  const [text, setText] = createSignal(props.initialText || "");
  const [busy, setBusy] = createSignal(false);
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
          onInput={(e) => setText(e.currentTarget.value)}
          placeholder="Call the dentist tomorrow 15m #home"
          ref={(el) => queueMicrotask(() => el.focus())}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); save(); } }}
        />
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

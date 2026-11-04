import { createSignal, onCleanup, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { useStore } from "../solid";
import { isLocal, type Store } from "../store";
import type { Parsed, Task } from "../types";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { attempt } from "../notify";
import { confirm } from "./confirm";
import { Field, TagsField, CategoryField, DateField, splitTags } from "./shared_fields";

const PRIORITIES = [["0", "None"], ["1", "Low"], ["2", "Medium"], ["3", "High"]];
const REPEATS = [["", "Never"], ["daily", "Daily"], ["weekdays", "Weekdays"], ["weekly", "Weekly"], ["monthly", "Monthly"]];

export interface TaskEditorOptions {
  id?: string | null;
  patch?: Partial<Task>;
}

// Edits one task, or makes one from `patch` (the fields a view gave it from
// where the click was). Resolves true once the task was saved, completed or
// deleted, null when the sheet was dismissed.
export function taskEditor(store: Store, { id = null, patch = {} }: TaskEditorOptions = {}): Promise<true | null> {
  return new Promise((resolve) => {
    const dispose = render(() => {
      const close = (result: true | null) => {
        queueMicrotask(dispose);
        resolve(result);
      };
      return (
        <Dialog open onOpenChange={(next) => { if (!next) close(null); }}>
          <DialogContent class="task-editor max-w-2xl">
            <Show when={!id || store.tasks.has(id)} fallback={<p class="muted">This task was deleted.</p>}>
              <TaskEditor store={store} id={id} patch={patch} onClose={close} />
            </Show>
          </DialogContent>
        </Dialog>
      );
    }, document.createElement("div"));
  });
}

// While the title is typed the server parses it with the capture rules and
// fills the fields the person has not set by hand; the title is saved
// without the parsed fragments.
function TaskEditor(props: { store: Store; id: string | null; patch: Partial<Task>; onClose: (result: true | null) => void }) {
  const store = useStore(props.store);
  const id = props.id;
  const existing = id ? props.store.tasks.get(id) : undefined;
  const task: Partial<Task> = existing || { title: "", tags: [], priority: 0, ...props.patch };
  const touched = new Set<string>(Object.keys(props.patch));

  const [title, setTitle] = createSignal(task.title || "");
  const [notes, setNotes] = createSignal(task.notes || "");
  const [dueOn, setDueOn] = createSignal(task.due_on || "");
  const [scheduled, setScheduled] = createSignal(toLocalInput(task.scheduled_at));
  const [duration, setDuration] = createSignal(task.duration_minutes ? String(task.duration_minutes) : "");
  const [priority, setPriority] = createSignal(String(task.priority ?? 0));
  const [projectId, setProjectId] = createSignal(task.project_id || "");
  const [recurrence, setRecurrence] = createSignal(task.recurrence || "");
  const [tags, setTags] = createSignal((task.tags || []).join(", "));
  const [category, setCategory] = createSignal(task.category || "");
  const [location, setLocation] = createSignal(task.location || "");
  const [parsed, setParsed] = createSignal<(Parsed & { raw: string }) | null>(null);
  const [subtasks, setSubtasks] = createSignal<Task[]>([]);
  const [pending, setPending] = createSignal<string[]>([]);
  const [subtaskText, setSubtaskText] = createSignal("");
  const [status, setStatus] = createSignal("");
  let titleInput!: HTMLInputElement;

  // A field edited by hand keeps its value when the title parses later.
  const typed = (key: string, set: (value: string) => void) => (value: string) => {
    touched.add(key);
    set(value);
  };
  const edit = (key: string, set: (value: string) => void) => {
    const apply = typed(key, set);
    return (e: { currentTarget: { value: string } }) => apply(e.currentTarget.value);
  };

  let parseTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(parseTimer));

  async function parseNow() {
    const raw = title().trim();
    if (!raw || parsed()?.raw === raw) return;
    let result: Parsed;
    try {
      result = await props.store.api.parse(raw);
    } catch {
      return; // the fields stay editable by hand
    }
    if (title().trim() !== raw) return;
    setParsed({ raw, ...result });
    applyParsed(result);
  }

  function onTitle(value: string) {
    setTitle(value);
    setParsed(null);
    clearTimeout(parseTimer);
    parseTimer = setTimeout(parseNow, 300);
  }

  function applyParsed(p: Parsed) {
    const set = (key: string, apply: () => void) => { if (!touched.has(key)) apply(); };
    if (p.due_on) set("due_on", () => setDueOn(p.due_on!));
    if (p.scheduled_at) set("scheduled_at", () => setScheduled(toLocalInput(p.scheduled_at)));
    if (p.duration_minutes) set("duration_minutes", () => setDuration(String(p.duration_minutes)));
    if (p.priority) set("priority", () => setPriority(String(p.priority)));
    if (p.project_id) set("project_id", () => setProjectId(p.project_id!));
    if (p.recurrence) set("recurrence", () => setRecurrence(p.recurrence!));
    if (p.location) set("location", () => setLocation(p.location!));
    if (p.tags.length) set("tags", () => setTags([...new Set([...(task.tags || []), ...p.tags])].join(", ")));
  }

  const saveAs = () => {
    const p = parsed();
    return p && p.title !== p.raw ? `Saved as “${p.title}”` : "";
  };

  function attrs(): Partial<Task> {
    const raw = title().trim();
    const p = parsed();
    return {
      title: p && p.raw === raw ? p.title : raw,
      notes: notes(),
      due_on: dueOn() || null,
      scheduled_at: scheduled() ? new Date(scheduled()).toISOString() : null,
      duration_minutes: duration() ? Number(duration()) : null,
      priority: Number(priority()),
      project_id: projectId() || null,
      recurrence: recurrence() || null,
      tags: splitTags(tags()),
      category: category().trim(),
      location: location().trim()
    };
  }

  async function save() {
    if (!title().trim()) {
      titleInput.focus();
      return;
    }
    clearTimeout(parseTimer);
    setStatus("Saving");
    // Enter inside the debounce window: parse first so fragments still get their fields.
    await parseNow();
    const ok = await attempt(async () => {
      // A view's placement (board column, matrix cell) has no control here.
      const saved = id ? await props.store.updateTask(id, attrs()) : await props.store.createTask({ ...props.patch, ...attrs() });
      for (const line of pending()) await props.store.createTask({ title: line, parent_id: saved.id });
    });
    setStatus("");
    if (ok) props.onClose(true);
  }

  async function addSubtask() {
    const line = subtaskText().trim();
    if (!line) return;
    setSubtaskText("");
    if (!id) {
      setPending((list) => [...list, line]);
      return;
    }
    let made: Task | undefined;
    if (await attempt(async () => { made = await props.store.createTask({ title: line, parent_id: id }); })) {
      setSubtasks((list) => [...list, made!]);
    }
  }

  // Subtasks are not in the store's map, so the answer only carries the status.
  function toggleSubtask(s: Task) {
    attempt(async () => {
      const next = s.status === "done" ? await props.store.reopenTask(s.id) : await props.store.completeTask(s.id);
      setSubtasks((list) => list.map((x) => (x.id === s.id ? { ...x, status: next.status, completed_at: next.completed_at } : x)));
    });
  }

  async function removeSubtask(s: Task) {
    if (await attempt(() => props.store.deleteTask(s.id))) setSubtasks((list) => list.filter((x) => x.id !== s.id));
  }

  if (id) props.store.api.task(id).then((full) => setSubtasks(full.subtasks || [])).catch(() => {});

  const done = existing?.status === "done";
  const paused = !!existing?.paused_at;
  async function finish() {
    if (await attempt(() => (done ? props.store.reopenTask(id!) : props.store.completeTask(id!)))) props.onClose(true);
  }
  async function pause() {
    if (await attempt(() => (paused ? props.store.resumeTask(id!) : props.store.pauseTask(id!)))) props.onClose(true);
  }
  // Back to the inbox without a time; the due date stays.
  async function unschedule() {
    if (await attempt(() => props.store.unscheduleTask(id!))) props.onClose(true);
  }
  async function remove() {
    if (!(await confirm(`Delete “${existing!.title}”?`, { body: "Its subtasks are deleted too.", action: "Delete", danger: true }))) return;
    if (await attempt(() => props.store.deleteTask(id!))) props.onClose(true);
  }
  // The sheet has no Nav; the shell follows the hash.
  async function focus() {
    if (!(await attempt(() => props.store.startFocus(id!)))) return;
    props.onClose(null);
    window.location.hash = "#/focus";
  }

  return (
    <form
      class="stack"
      novalidate
      onSubmit={(e) => { e.preventDefault(); save(); }}
      onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } }}
    >
      <DialogTitle>{id ? "Task" : "New task"}</DialogTitle>
      <Field id="task-title" label="Title" after={<div class="save-as">{saveAs()}</div>}>
        <input ref={titleInput} id="task-title" type="text" value={title()} onInput={(e) => onTitle(e.currentTarget.value)} placeholder="Call mum tomorrow at 5pm #family" autofocus maxlength="300" autocomplete="off" />
      </Field>
      <div class="form-grid">
        <DateField prefix="task" label="Due" value={dueOn()} onInput={typed("due_on", setDueOn)} />
        <Field id="task-scheduled_at" label="Scheduled">
          <input id="task-scheduled_at" type="datetime-local" value={scheduled()} onInput={edit("scheduled_at", setScheduled)} />
        </Field>
        <Field id="task-duration_minutes" label="Minutes">
          <input id="task-duration_minutes" type="number" min="1" max="1440" value={duration()} onInput={edit("duration_minutes", setDuration)} />
        </Field>
        <Field id="task-priority" label="Priority">
          <select id="task-priority" value={priority()} onInput={edit("priority", setPriority)}>
            <For each={PRIORITIES}>{([value, name]) => <option value={value}>{name}</option>}</For>
          </select>
        </Field>
        <Field id="task-project_id" label="Project">
          <select id="task-project_id" value={projectId()} onInput={edit("project_id", setProjectId)}>
            <option value="">No project</option>
            <For each={store().projectList}>{(p) => <option value={p.id}>{p.name}</option>}</For>
          </select>
        </Field>
        <Field id="task-recurrence" label="Repeat">
          <select id="task-recurrence" value={recurrence()} onInput={edit("recurrence", setRecurrence)}>
            <For each={REPEATS}>{([value, name]) => <option value={value}>{name}</option>}</For>
          </select>
        </Field>
        <TagsField store={props.store} prefix="task" value={tags()} onInput={typed("tags", setTags)} />
        <CategoryField store={props.store} prefix="task" value={category()} onInput={typed("category", setCategory)} />
        <Field id="task-location" label="Location">
          <input id="task-location" type="text" value={location()} autocomplete="off" onInput={edit("location", setLocation)} />
        </Field>
      </div>
      <Field id="task-notes" label="Notes">
        <textarea id="task-notes" rows="2" value={notes()} onInput={edit("notes", setNotes)} />
      </Field>
      <div class="field">
        <label for="task-subtask">Subtasks</label>
        <ul class="subtasks">
          <For each={subtasks()}>{(s) => (
            <li class={s.status === "done" ? "done" : ""}>
              <input type="checkbox" checked={s.status === "done"} aria-label={s.title} onChange={() => toggleSubtask(s)} />
              <span>{s.title}</span>
              <button type="button" class="btn-quiet small" aria-label={`Remove ${s.title}`} onClick={() => removeSubtask(s)}>×</button>
            </li>
          )}</For>
          <For each={pending()}>{(line, i) => (
            <li>
              <input type="checkbox" disabled />
              <span>{line}</span>
              <button type="button" class="btn-quiet small" aria-label={`Remove ${line}`} onClick={() => setPending((list) => list.filter((_, n) => n !== i()))}>×</button>
            </li>
          )}</For>
        </ul>
        <input
          id="task-subtask"
          type="text"
          placeholder="Add a subtask"
          autocomplete="off"
          value={subtaskText()}
          onInput={(e) => setSubtaskText(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addSubtask(); } }}
        />
      </div>
      <div class="form-actions">
        <Button type="submit">Save</Button>
        <Show when={existing}>
          <Button variant="outline" onClick={finish}>{done ? "Reopen" : "Done"}</Button>
          <Show when={!done && !isLocal(id)}><Button variant="outline" onClick={focus}>Focus</Button></Show>
          <Show when={!done}><Button variant="outline" onClick={pause}>{paused ? "Resume" : "Pause"}</Button></Show>
          <Show when={existing!.scheduled_at}><Button variant="outline" onClick={unschedule}>Unschedule</Button></Show>
          <Button variant="ghost" onClick={remove}>Delete</Button>
        </Show>
        <Button variant="ghost" onClick={() => props.onClose(null)}>Cancel</Button>
        <span class="muted">{status()}</span>
      </div>
    </form>
  );
}

// A datetime-local value in the device's clock, or blank.
function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}

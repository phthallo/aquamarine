import { createComputed, createEffect, createMemo, createSignal, lazy, onCleanup, For, Show, Suspense } from "solid-js";
import { Dynamic } from "solid-js/web";
import { useStore } from "../solid";
import { isLocal, type Store } from "../store";
import type { Parsed, Task } from "../types";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { Button, buttonVariants } from "~/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { addedTasks, attempt, deleteNote, finishTask, notice, skipTask, undoNote } from "../notify";
import { isClosed, isWontDo } from "../task_status";
import { convertRecord, type ConvertMode, type RecordKind } from "../convert";
import { ConvertItems } from "./convert_menu";
import { fmtBefore, fmtDate, fmtMinutes, fmtTime, isoDate } from "../format";
import { formatRule, parseRule } from "../recurrence";
import { repeatLabel, taskRepeatToRule } from "../repeat";
import { RepeatField } from "./repeat_field";
import { unsavedGuard } from "./confirm";
import { EditorRow, Field, TagsField, CategoryField, LocationField, PageLinkField, BlockedByField, SnoozeField, linkedPage, splitTags } from "./shared_fields";
import { biasSource, biasedMinutes, durationBias, estimateMinutes, isSnoozed } from "../views/task_meta";
import { Chip } from "~/ui/chip";
import { AlarmClock, Bell, CalendarDays, Hourglass, CalendarX2, Clock, Ellipsis, Flag, Folder, History, Link2, ListChecks, MapPin, MessageSquare, Pause, Play, Plus, Repeat, Shapes, Tag, Timer, Trash2, UserRound, X } from "lucide-solid";
import { CheckButton } from "~/ui/check-button";
import { IconButton } from "~/ui/icon-button";
import { LinkedFrom, RecordLinksField, hashNav, refParts } from "./record_links_field";
import { coreRef } from "../link_search";
import { openRecord } from "./open_reference";
import { dayOf, fromInput, instant, toInput } from "../zone";
import { DateButton, TimeInput } from "./when_field";
import { timeId } from "../task_times";
import { AddTime, TaskTimeRows, taskTimes } from "./task_times_field";
import { askForAlerts } from "../push_state";
import { nextTask } from "../next_task";
import { replyOf } from "../needs";
import { PRIORITIES, REPEATS, durationChoices } from "../task_choices";
import { parseLine } from "../quick_parse";
import { discardDraft } from "./tasks";
import { appOf, assign, AssigneePicker, loadApps, ownApps, TakeBack, whoHas } from "./assignee_picker";
import { ClaimLine } from "./claim_line";
import { holderOf, watchClaims } from "../claims";
import { wasmLoaded, wasmReady } from "../wasm";
import { handwritingOn } from "../ink/setting";
import { Facts } from "~/ui/facts";
import { SourceLine, WithReply } from "~/ui/source-line";
import "../styles/later/task_editor.css";

// Handwriting over a task's notes, only once the setting is on.
const InkSurface = lazy(() => import("../ink/surface"));

export interface TaskEditorOptions {
  id?: string | null;
  patch?: Partial<Task> | undefined;
  // False when the patch's title had its day and time read on the device:
  // it is not sent to the server to be parsed unless it is retyped.
  parseTitle?: boolean;
  // Called with the new task's id once one is made.
  onCreated?: ((kind: "task" | "event", id: string) => void) | undefined;
  // Aborted when the task is gone, as on Undo of the convert that made it:
  // the sheet closes and a Save from it writes nothing.
  signal?: AbortSignal;
}

// A subtask with the status and completion time a complete or reopen answered.
export function withCompletion(task: Task, next: Task): Task {
  const { completed_at: _completedAt, ...rest } = task;
  return { ...rest, status: next.status, ...(next.completed_at !== undefined && { completed_at: next.completed_at }) };
}

// A record sheet's onOpenAutoFocus: a new record's title (`field`) takes
// focus at once, inside the tap, as iOS opens the keyboard only then. An
// existing record (no `field`) focuses the sheet: its first control finishes
// a task, and its title would open the keyboard on a touch screen.
export function focusOnOpen(e: Event, field: string | null) {
  const sheet = e.currentTarget as HTMLElement;
  const title = field ? sheet.querySelector<HTMLElement>(field) : null;
  e.preventDefault();
  (title ?? sheet).focus({ preventScroll: true });
}

// The task whose sheet shows task `id`: a subtask is not in the store's map,
// and is edited in its parent's sheet.
async function listedAs(store: Store, id: string) {
  let at: string | null | undefined = id;
  while (at && !store.tasks.has(at)) at = (store.knownTask(at) ?? await store.api.task(at).catch(() => null))?.parent_id;
  return at || id;
}

// Edits one task, or makes one from `patch` (the fields a view gave it from
// where the click was). Resolves true once the task was saved, completed or
// deleted, null when the sheet was dismissed.
export async function taskEditor(store: Store, { id = null, patch = {}, parseTitle = true, onCreated, signal }: TaskEditorOptions = {}): Promise<true | null> {
  // Its repeat rule is read and written by the WebAssembly.
  if (!wasmLoaded()) await wasmReady;
  // One made on this device may have its server id by now.
  if (id && !store.tasks.has(id = store.serverId(id))) id = await listedAs(store, id);
  if (signal?.aborted) return null;
  return openDialog<true | null>((close) => {
    signal?.addEventListener("abort", () => close(null), { once: true });
    // Subtasks save as they are made, so only the sheet's own fields count.
    let unsaved = () => false;
    const guard = unsavedGuard(() => close(null), () => unsaved());
    return (
      <Dialog open onOpenChange={(next) => { if (!next) guard.dismiss(); }}>
        <DialogContent class="task-editor sheet overflow-visible" sheetAction="Save" onOpenAutoFocus={(e: Event) => focusOnOpen(e, id ? null : "#task-title")}>
          <Show when={!id || store.tasks.has(store.serverId(id))} fallback={<p class="muted">This task was deleted.</p>}>
            <TaskEditor store={store} id={id} patch={patch} parseTitle={parseTitle} onCreated={onCreated} signal={signal} onClose={close} unsaved={(check) => { unsaved = check; }} />
          </Show>
        </DialogContent>
      </Dialog>
    );
  });
}

// While the title is typed the server parses it with the capture rules and
// fills the fields the person has not set by hand; the title is saved
// without the parsed fragments.
function TaskEditor(props: { store: Store; id: string | null; patch: Partial<Task>; parseTitle: boolean; onCreated?: ((kind: "task", id: string) => void) | undefined; signal?: AbortSignal | undefined; onClose: (result: true | null) => void; unsaved: (check: () => boolean) => void }) {
  const store = useStore(props.store);
  let id = props.id;
  // A task made on this device takes its server id while the sheet is open.
  createComputed(() => { if (id) id = store().serverId(id); });
  const existing = id ? props.store.tasks.get(id) : undefined;
  const isSubtask = !!existing?.parent_id;
  const task: Partial<Task> = existing || { title: "", tags: [], priority: 0, ...props.patch };
  const touched = new Set<string>(Object.keys(props.patch));

  const [title, setTitle] = createSignal(task.title || "");
  const [notes, setNotes] = createSignal(task.notes || "");
  // Handwriting over the notes, once the task is saved and the setting is on.
  const [notesField, setNotesField] = createSignal<HTMLTextAreaElement>();
  const inkTarget = () => {
    const saved = id ? props.store.serverId(id) : null;
    return handwritingOn() && saved && !isLocal(saved) ? { kind: "task" as const, id: saved } : null;
  };
  const notesInput = () => (
    <textarea
      id="task-notes"
      dir="auto"
      rows="2"
      placeholder="Notes"
      data-ink-field
      value={notes()}
      ref={(el) => { setNotesField(el); queueMicrotask(() => grow(el)); }}
      onInput={(e) => { grow(e.currentTarget); edit("notes", setNotes)(e); }}
    />
  );
  const [dueOn, setDueOn] = createSignal(task.due_on || "");
  // On the workspace's clock, as the task views show it.
  const zone = props.store.timezone;
  const toLocalInput = (iso: string | null | undefined) => (iso ? toInput(new Date(iso), zone) : "");
  const [scheduled, setScheduled] = createSignal(toLocalInput(task.scheduled_at));
  const [duration, setDuration] = createSignal(task.duration_minutes ? String(task.duration_minutes) : "");
  const times = taskTimes(props.store, task, {
    at: scheduled, setAt: (value) => typed("scheduled_at", setScheduled)(value),
    minutes: duration, setMinutes: (value) => typed("duration_minutes", setDuration)(value)
  });
  onCleanup(times.close);
  const [took, setTook] = createSignal(task.actual_minutes ? String(task.actual_minutes) : "");
  const [priority, setPriority] = createSignal(String(task.priority ?? 0));
  const [projectId, setProjectId] = createSignal(task.project_id || "");
  const [pageId, setPageId] = createSignal(task.page_id || "");
  const [recurrence, setRecurrence] = createSignal(task.recurrence || "");
  const [fromCompletion, setFromCompletion] = createSignal(!!task.repeat_from_completion);
  const [reminder, setReminder] = createSignal(task.reminder_minutes != null ? String(task.reminder_minutes) : "");
  // Only a shared workspace has assignees; the members may load after the
  // editor opens. Until one is picked or read from the title, the server
  // decides: a new task there is the member's own.
  const shared = () => store().shared;
  const [picked, setAssignee] = createSignal<string | undefined>();
  const assignee = () => picked() ?? (existing ? whoHas(store(), { ...existing, id: id! }) : shared() ? store().me?.user.id ?? "" : "");
  // An agent has the task or gets it, which isn't a field of the task to save.
  const held = () => !!id && !!holderOf(id);
  const gives = () => picked() !== undefined && (held() ? picked() !== whoHas(store(), { ...existing!, id: id! }) : !!appOf(picked()!));
  if (existing) watchClaims(props.store, store);
  void loadApps(props.store);
  const [tags, setTags] = createSignal((task.tags || []).join(", "));
  const [category, setCategory] = createSignal(task.category || "");
  const [location, setLocation] = createSignal(task.location || "");
  const [refs, setRefs] = createSignal<string[]>(task.record_refs || []);
  // The day it wakes; a snooze already over reads as none.
  const [snooze, setSnooze] = createSignal(task.snoozed_until && isSnoozed(task as Task) ? dayOf(new Date(task.snoozed_until), zone) : "");
  const [blockedBy, setBlockedBy] = createSignal<string[]>(task.blocked_by || []);
  // What autoplan would give the task without a duration, offered under
  // the title; with a duration, how long tasks like it really took.
  const estimate = createMemo(() => estimateMinutes(store().tasks.values(), store().focusSessions.values(), title()));
  const bias = createMemo(() => (Number(duration()) > 0 && title().trim()
    ? durationBias(store().tasks.values(), store().focusSessions.values(), title(), projectId()) : null));
  const biasLine = createMemo(() => {
    const b = bias();
    if (!b) return null;
    const set = Number(duration());
    const took = biasedMinutes(set, b);
    if (took === set) return null;
    const source = biasSource(b, store().projects.get(projectId())?.name);
    return { took, text: `You set ${fmtMinutes(set)}. ${source} took ${fmtMinutes(took)} (${b.count} tasks)` };
  });
  const studyRef = () => refs().find((r) => r.startsWith("study/"));
  const [parsed, setParsed] = createSignal<(Parsed & { raw: string }) | null>(null);
  const [subtasks, setSubtasks] = createSignal<Task[]>([]);
  const [pending, setPending] = createSignal<string[]>([]);
  const [subtaskText, setSubtaskText] = createSignal("");
  const [subtaskNote, setSubtaskNote] = createSignal("");
  const [status, setStatus] = createSignal("");
  let titleInput!: HTMLTextAreaElement;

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
    // Back to the saved title: whatever an earlier parse read goes back.
    if (existing?.title === raw) {
      applyParsed({ title: raw, due_on: null, scheduled_at: null, duration_minutes: null, priority: 0, tags: [], project_id: null, recurrence: null, location: null });
      return;
    }
    if (!raw || parsed()?.raw === raw || (!props.parseTitle && raw === props.patch.title?.trim())) return;
    let result: Parsed;
    try {
      result = await parseLine(props.store, raw);
    } catch {
      return; // the WebAssembly did not load: the fields stay editable by hand
    }
    if (title().trim() !== raw) return;
    setParsed({ raw, ...result });
    applyParsed(result);
  }

  function onTitle(value: string) {
    // One line, though it wraps: a pasted newline becomes a space.
    if (/[\r\n]/.test(value)) {
      value = value.replace(/[\r\n]+/g, " ");
      titleInput.value = value;
    }
    grow(titleInput);
    setTitle(value);
    setParsed(null);
    clearTimeout(parseTimer);
    parseTimer = setTimeout(parseNow, 300);
  }

  // What the last parse put in each field, and what the field held before.
  // A fragment deleted from the title puts its field back.
  const fromParse = new Map<string, string>();
  const unparsed = new Map<string, string>();
  // An existing task: what the parse filled, shown as chips, and what it read
  // for a field that already held a value, offered instead of set.
  const [filled, setFilled] = createSignal<{ key: string; value: string }[]>([]);
  const [offers, setOffers] = createSignal<{ key: string; value: string; was: string }[]>([]);
  // A chip removed with ×: the words it was read from stay in the title.
  const [keptWords, setKeptWords] = createSignal(false);
  const setters: Record<string, (value: string) => void> = {
    due_on: setDueOn, scheduled_at: setScheduled, duration_minutes: setDuration, priority: setPriority,
    project_id: setProjectId, recurrence: setRecurrence, location: setLocation, tags: setTags, assignee_id: setAssignee
  };
  const holdsValue = (key: string, value: string) => value !== "" && !(key === "priority" && value === "0");
  function applyParsed(p: Parsed) {
    const fields: [string, () => string, (value: string) => void, string | null][] = [
      ["due_on", dueOn, setDueOn, p.due_on || null],
      ["scheduled_at", scheduled, setScheduled, p.scheduled_at ? toLocalInput(p.scheduled_at) : null],
      ["duration_minutes", duration, setDuration, p.duration_minutes ? String(p.duration_minutes) : null],
      ["priority", priority, setPriority, p.priority ? String(p.priority) : null],
      ["project_id", projectId, setProjectId, p.project_id || null],
      ["recurrence", recurrence, setRecurrence, p.recurrence || null],
      ["location", location, setLocation, p.location || null],
      ["assignee_id", assignee, setAssignee, p.assignee_id || null],
      ["tags", tags, setTags, p.tags.length ? [...new Set([...(task.tags || []), ...p.tags])].join(", ") : null]
    ];
    const offered: { key: string; value: string; was: string }[] = [];
    for (const [key, get, set, value] of fields) {
      if (touched.has(key) || (key === "recurrence" && times.several())) continue;
      if (!unparsed.has(key)) unparsed.set(key, get());
      const was = unparsed.get(key)!;
      // Renaming never overwrites a field the task already had; tags only add.
      if (existing && key !== "tags" && holdsValue(key, was)) {
        if (value != null && value !== was) offered.push({ key, value, was });
        continue;
      }
      // Nothing new read, as tags the task already has: no chip.
      if (existing && value === was && !fromParse.has(key)) continue;
      if (value != null) {
        set(value);
        fromParse.set(key, value);
      } else if (fromParse.has(key)) {
        set(unparsed.get(key)!);
        fromParse.delete(key);
      }
    }
    if (existing) {
      setOffers(offered);
      setFilled([...fromParse].map(([key, value]) => ({ key, value })));
    }
  }

  // Use sets the field as a filled chip, whose × puts the old value back.
  function useOffer(key: string) {
    const offer = offers().find((o) => o.key === key);
    if (!offer) return;
    setters[key]!(offer.value);
    fromParse.set(key, offer.value);
    setOffers((list) => list.filter((o) => o.key !== key));
    setFilled((list) => [...list, { key, value: offer.value }]);
  }
  function dropFilled(key: string) {
    setters[key]!(unparsed.get(key) ?? "");
    fromParse.delete(key);
    touched.add(key);
    setFilled((list) => list.filter((f) => f.key !== key));
    setKeptWords(true);
  }

  // The parsed title drops the words of every field read, so it is used only
  // when each of them went into its field.
  const parsedTitle = () => {
    const p = parsed();
    return p && p.raw === title().trim() && !keptWords() && offers().length === 0 ? p.title : null;
  };
  const saveAs = () => {
    const t = parsedTitle();
    return t != null && t !== parsed()!.raw ? `Saved as “${t}”` : "";
  };

  // A field's value as a chip reads it: "Sat 7 Nov", "High priority".
  const day = (iso: string) => fmtDate(new Date(`${iso.slice(0, 10)}T00:00`));
  function describe(key: string, value: string): string {
    switch (key) {
      case "due_on": return `Due ${day(value)}`;
      case "scheduled_at": return `Scheduled ${day(value)} ${value.slice(11, 16)}`;
      case "duration_minutes": return fmtMinutes(Number(value));
      case "priority": return `${PRIORITY_NAMES[Number(value)] || PRIORITY_NAMES[0]} priority`;
      case "project_id": return props.store.projects.get(value)?.name || "Project";
      case "recurrence": return repeatLabel(value, props.store.today?.date || "");
      case "location": return `@ ${value}`;
      case "assignee_id": return `For ${props.store.memberName(value) || "a former member"}`;
      default: return splitTags(value).filter((t) => !(task.tags || []).includes(t)).map((t) => `#${t}`).join(" ");
    }
  }
  const was = (key: string, value: string) => describe(key, value).replace(/^(Due|Scheduled) /, "");

  function values(): Partial<Task> {
    const raw = title().trim();
    return {
      title: parsedTitle() ?? raw,
      notes: notes(),
      due_on: dueOn() || null,
      scheduled_at: scheduled() ? fromInput(scheduled(), zone).toISOString() : null,
      duration_minutes: duration() ? Number(duration()) : null,
      actual_minutes: took() ? Number(took()) : null,
      priority: Number(priority()),
      project_id: projectId() || null,
      page_id: pageId() || null,
      recurrence: recurrence() || null,
      repeat_from_completion: !!recurrence() && fromCompletion(),
      reminder_minutes: reminder() ? Number(reminder()) : null,
      tags: splitTags(tags()),
      category: category().trim(),
      location: location().trim(),
      record_refs: refs(),
      snoozed_until: snooze() ? instant(snooze(), 0, 0, zone).toISOString() : null,
      blocked_by: blockedBy(),
      ...(picked() !== undefined && !held() && !gives() && { assignee_id: picked() || null })
    };
  }
  // The fields as last saved. Read through values() so a field's untouched
  // form value equals its baseline.
  let before = values();
  // A project made on this device gets another id once the server has it.
  createComputed(() => {
    const was = projectId(), now = store().serverId(was);
    if (now === was) return;
    if (before.project_id === was) before.project_id = now;
    setProjectId(now);
  });
  // The sheet's saves, each with the values its fields had before it.
  const saves: Partial<Task>[] = [];
  // A refused save's fields count as unsaved again. A later save of the same
  // field started from a value the server never got, so it takes the earlier one.
  function refused(save: Partial<Task>) {
    const later = saves.splice(saves.indexOf(save)).slice(1);
    saves.push(...later);
    for (const [key, value] of Object.entries(save)) {
      const from = later.find((s) => key in s) ?? before;
      Object.assign(from, { [key]: value });
    }
  }

  // An existing task gets only the fields that changed.
  function attrs(): Partial<Task> {
    const now = values();
    if (!existing) return now;
    const changed = (key: string) => JSON.stringify(now[key as keyof Task]) !== JSON.stringify(before[key as keyof Task]);
    return Object.fromEntries(Object.entries(now).filter(([key]) => changed(key)));
  }
  const unsavedFields = () => {
    const now = values();
    return Object.keys(now).some((key) => JSON.stringify(now[key as keyof Task]) !== JSON.stringify(before[key as keyof Task]));
  };
  props.unsaved(() => unsavedFields() || gives() || times.unsaved() || pending().length > 0 || !!subtaskText().trim());

  // Saves first so edits made in the sheet are not lost on the way out.
  async function openPage() {
    if (await save()) window.location.hash = `#/page/${pageId()}`;
  }
  async function openRef(ref: string) {
    const parts = refParts(ref);
    if (parts && await save()) openRecord(props.store, hashNav, parts[0], parts[1]);
  }

  async function save() {
    const ok = await persist();
    if (ok) props.onClose(true);
    return ok;
  }

  // Saves the sheet's fields without closing it.
  async function persist() {
    if (props.signal?.aborted) return false;
    if (!title().trim()) {
      titleInput.focus();
      return false;
    }
    clearTimeout(parseTimer);
    setStatus("Saving");
    // Enter inside the debounce window: parse first so fragments still get their fields.
    await parseNow();
    setPageId(linkedPage(props.store, pageId(), title()) || "");
    let given = true;
    const ok = await attempt(async () => {
      // A view's placement (board column, matrix cell) has no control here.
      const changes = attrs();
      let parentId = id;
      if (!id) {
        parentId = (await props.store.createTask({ ...props.patch, ...changes })).id;
        props.onCreated?.("task", parentId);
      }
      else if (Object.keys(changes).length) {
        const replaced = Object.fromEntries(Object.keys(changes).map((key) => [key, before[key as keyof Task]])) as Partial<Task>;
        saves.push(replaced);
        // Another time can be the next one since the sheet opened.
        const known = props.store.tasks.get(id), time = store().serverId(times.own);
        await props.store.updateTask(id, known && timeId(known) !== time ? { ...changes, time_id: time } : changes, before.notes ?? "", () => refused(replaced));
        before = { ...before, ...changes };
      }
      if (times.unsaved()) {
        const all = times.finished() && !(existing && isClosed(existing));
        await times.save(parentId!);
        if (all) void finishTask(props.store, parentId!);
      }
      if (id && props.store.draftError(id)) void props.store.retryDraft(id);
      for (const line of pending()) await props.store.createTask({ title: line, parent_id: parentId });
      // A caller that takes the new task offers an Undo of its own.
      if (!id && !props.onCreated && !gives()) {
        const { text, undo, redo } = addedTasks(props.store, [parentId!]);
        undoNote(text, undo, redo);
      }
      // After its fields, which the agent is given. Refused ones stay in the sheet, with
      // a note that says why, and nothing is given.
      if (gives()) {
        if (await props.store.refusalOf(parentId!) && Object.keys(changes).length) { given = false; return; }
        const now = props.store.serverId(parentId!);
        given = await assign(props.store, { title: title().trim(), assignee_id: null, ...props.store.tasks.get(now), id: now }, picked()!);
      }
    });
    setStatus("");
    // A new task was made all the same, so the sheet closes.
    return ok && (given || !id);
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
      const next = isClosed(s) ? await props.store.reopenTask(s.id) : await props.store.completeTask(s.id);
      setSubtasks((list) => list.map((x) => (x.id === s.id ? withCompletion(x, next) : x)));
    });
  }

  function removeSubtask(s: Task) {
    const at = subtasks().findIndex((x) => x.id === s.id);
    const held = props.store.holdDelete("task", s.id);
    setSubtasks((list) => list.filter((x) => x.id !== s.id));
    deleteNote(`Deleted ${s.title || "subtask"}`, {
      ...held,
      undo: () => {
        held.undo();
        setSubtasks((list) => (at < 0 || list.some((x) => x.id === s.id) ? list : [...list.slice(0, at), s, ...list.slice(at)]));
      }
    });
  }

  function renameSubtask(s: Task, input: HTMLInputElement) {
    const title = input.value.trim();
    if (!title || title === s.title) { input.value = s.title; return; }
    attempt(async () => {
      await props.store.updateTask(s.id, { title });
      if (props.store.draftError(s.id)) void props.store.retryDraft(s.id);
      setSubtasks((list) => list.map((x) => (x.id === s.id ? { ...x, title } : x)));
    }).then((ok) => { if (!ok) input.value = s.title; });
  }

  // The store's list once it has one, so a subtask the server refuses
  // leaves it and one it accepts takes its server id.
  const shownSubtasks = () => (id && store().subtasks.get(id)) || subtasks();

  if (id) {
    props.store.loadSubtasks(id).then(
      (list) => (list ? setSubtasks(list) : setSubtaskNote("This task's subtasks show once the server can be reached.")),
      () => setSubtaskNote("The subtasks could not be loaded.")
    );
  }

  const done = existing?.status === "done";
  const closed = !!existing && isClosed(existing);
  const paused = !!existing?.paused_at;
  // Edits made in the sheet save first, so ticking the box doesn't drop them.
  async function finish() {
    if ((unsavedFields() || times.unsaved()) && !(await persist())) return;
    if (await (closed ? attempt(() => props.store.reopenTask(id!)) : finishTask(props.store, id!))) props.onClose(true);
  }
  async function wontDo() {
    if ((unsavedFields() || times.unsaved()) && !(await persist())) return;
    if (await skipTask(props.store, id!)) props.onClose(true);
  }
  async function pause() {
    if (await attempt(() => (paused ? props.store.resumeTask(id!) : props.store.pauseTask(id!)))) props.onClose(true);
  }
  // Back to the inbox without a time; the due date stays.
  async function unschedule() {
    if (await attempt(() => props.store.unscheduleTask(id!))) props.onClose(true);
  }
  function discard() {
    props.onClose(true);
    discardDraft(props.store, id!);
  }
  function remove() {
    props.onClose(true);
    deleteNote(`Deleted ${existing!.title || "task"}`, props.store.holdDelete("task", id!));
  }
  // Saves first so edits made in the sheet carry over. Subtasks that
  // couldn't be loaded would be deleted with the task and not carried over.
  async function convertTo(to: RecordKind, mode: ConvertMode) {
    if (!(await save())) return;
    const task = props.store.tasks.get(id!);
    if (!task) return;
    const list = await props.store.loadSubtasks(id!).catch(() => null);
    if (!list && (task.subtasks_total ?? 0) > 0) {
      notice({ kind: "failed", text: "This task's subtasks couldn't be loaded. Try again once the server can be reached." });
      return;
    }
    await convertRecord(props.store, { kind: "task", task, subtasks: list ?? [] }, to, mode);
  }
  // The sheet closes first, so the AI takes focus once the dialog gave it back.
  function askAbout() {
    props.onClose(null);
    nextTask(() => props.store.ai.askAbout(`task:${id}`, existing!.title));
  }
  // The sheet has no Nav; the shell follows the hash.
  async function focus() {
    if (!(await attempt(() => props.store.startFocus(id!)))) return;
    props.onClose(null);
    window.location.hash = "#/focus";
  }
  function history() {
    props.onClose(null);
    window.location.hash = `#/activity/task/${id}`;
  }

  // Rarely used fields stay behind the Add row until they hold a value or
  // are picked there. Once shown, a field stays for the life of the sheet,
  // so clearing it does not pull it out from under the cursor.
  const has: Record<Extra, () => boolean> = {
    subtasks: () => shownSubtasks().length + pending().length > 0 || (!isSubtask && !!subtaskNote()),
    tags: () => splitTags(tags()).length > 0,
    recurrence: () => !!recurrence(),
    reminder: () => !!reminder(),
    links: () => !!pageId() || refs().length > 0,
    location: () => !!location().trim(),
    category: () => !!category().trim(),
    snooze: () => !!snooze(),
    blocked: () => blockedBy().length > 0
  };
  const [opened, setOpened] = createSignal<Extra[]>([]);
  createEffect(() => {
    const set = EXTRAS.filter((x) => has[x.key]() && !opened().includes(x.key)).map((x) => x.key);
    if (set.length) setOpened((list) => [...list, ...set]);
  });
  // A task that repeats has one time.
  const extras = () => EXTRAS.filter((x) => (x.key !== "subtasks" || !isSubtask) && (x.key !== "recurrence" || !times.several()));
  const shows = (key: Extra) => opened().includes(key) || has[key]();
  // A rule that isn't one of the words shows as Custom, with its form.
  const repeatChoice = () => (REPEATS.some(([value]) => value === recurrence()) ? recurrence() : "custom");
  const repeatStart = () => dueOn() || scheduled().slice(0, 10) || isoDate(new Date());
  // What a reminder counts back from, as the server does (reminders.rs).
  const reminderBase = () => scheduled() || (dueOn() ? `${dueOn()}T${store().pref("work_start") || "09:00"}` : "");
  const pickRepeat = (value: string) =>
    typed("recurrence", setRecurrence)(value === "custom" ? taskRepeatToRule(recurrence()) ?? "FREQ=WEEKLY;INTERVAL=2" : value);
  function reveal(extra: (typeof EXTRAS)[number]) {
    setOpened((list) => [...list, extra.key]);
    const el = document.getElementById(extra.focus);
    el?.focus();
    // A select opens its list on the same click, so Repeat and Reminder take one click to set.
    if (el instanceof HTMLSelectElement) {
      try { el.showPicker(); } catch { /* Refused outside a click; focus is enough. */ }
    }
  }


  return (
    <form
      class="te"
      novalidate
      onSubmit={(e) => { e.preventDefault(); save(); }}
      onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } }}
    >
      <DialogTitle class="sr-only">{id ? (existing?.title ? `Task: ${existing.title}` : "Task") : "New task"}</DialogTitle>
      <div class="te-body">
        <div class="te-main">
          <Show when={id ? store().draftError(id) : null}>{(reason) => (
            <div class="draft-notice" role="alert">
              <span>Not saved: {reason()}. Save to try again.</span>
              <Button variant="ghost" size="sm" onClick={discard}>Discard</Button>
            </div>
          )}</Show>
          <div class="te-title">
            <Show when={existing}>
              <CheckButton done={closed} wontDo={isWontDo(existing!)} label={title().trim() || existing!.title} onCheck={finish} />
            </Show>
            <Field id="task-title" label="Title" class="title" after={<div class="save-as">{title().trim() ? saveAs() : "Try “call mum tomorrow 5pm @ home #family”"}</div>}>
              <textarea
                ref={(el) => { titleInput = el; queueMicrotask(() => grow(el)); }}
                id="task-title"
                dir="auto"
                rows="1"
                value={title()}
                onInput={(e) => onTitle(e.currentTarget.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); save(); } }}
                placeholder="Add title"
                enterkeyhint="done"
                maxlength="300"
                autocomplete="off"
              />
            </Field>
          </div>
          <WithReply store={props.store} task={id ? store().tasks.get(id) : undefined} finished={() => { if (!unsavedFields()) props.onClose(true); }}><SourceLine store={props.store} source={existing?.source} open whole /></WithReply>
          <Show when={!duration() && estimate()}>{(m) => (
            <div class="te-suggest">
              <Chip onClick={() => typed("duration_minutes", setDuration)(String(m()))}><Facts of={[`Tasks like this took about ${fmtMinutes(m())}`, `Use ${fmtMinutes(m())}`]} /></Chip>
            </div>
          )}</Show>
          <Show when={filled().length || offers().length}>
            <div class="te-read" role="group" aria-label="Read from the title">
              <For each={filled()}>{(f) => (
                <span class="chip">
                  <span>{describe(f.key, f.value)}</span>
                  <button type="button" aria-label={`Remove ${describe(f.key, f.value)}`} onClick={() => dropFilled(f.key)}><X size={12} /></button>
                </span>
              )}</For>
              <For each={offers()}>{(o) => (
                <span class="chip offer">
                  <span>{describe(o.key, o.value)}, was {was(o.key, o.was)}</span>
                  <button type="button" class="link" onClick={() => useOffer(o.key)}>Use</button>
                </span>
              )}</For>
            </div>
          </Show>
          <Field id="task-notes" label="Notes" class="notes">
            <Show when={inkTarget()} fallback={notesInput()}>
              {(target) => (
                <Suspense fallback={notesInput()}>
                  <InkSurface store={props.store} target={target()} field={notesField} version={notes}>{notesInput()}</InkSurface>
                </Suspense>
              )}
            </Show>
          </Field>
          <Show when={shows("subtasks")}>
            <div class="field subtasks-field">
              <label for="task-subtask">Subtasks</label>
              <Show when={!isSubtask && subtaskNote()}><p class="muted subtask-note">{subtaskNote()}</p></Show>
              <ul class="subtasks">
                <For each={shownSubtasks()}>{(s) => (
                  <li class={isClosed(s) ? "done" : ""}>
                    <input type="checkbox" checked={isClosed(s)} aria-label={isWontDo(s) ? `${s.title} (won't do)` : s.title} onChange={() => toggleSubtask(s)} />
                    <input
                      type="text"
                      class="subtask-title"
                      aria-label="Subtask title"
                      autocomplete="off"
                      enterkeyhint="done"
                      value={s.title}
                      onChange={(e) => renameSubtask(s, e.currentTarget)}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
                    />
                    <Show when={store().draftError(s.id)}>{(reason) => <span class="draft-error" title={reason()}>Not saved</span>}</Show>
                    <IconButton size="sm" label={`Remove ${s.title}`} onClick={() => removeSubtask(s)}><X size={16} /></IconButton>
                  </li>
                )}</For>
                <For each={pending()}>{(line, i) => (
                  <li>
                    <input type="checkbox" disabled aria-label={line} />
                    <span>{line}</span>
                    <IconButton size="sm" label={`Remove ${line}`} onClick={() => setPending((list) => list.filter((_, n) => n !== i()))}><X size={16} /></IconButton>
                  </li>
                )}</For>
              </ul>
              <Show when={!isSubtask}>
                <div class="subtask-add">
                  <Plus aria-hidden="true" />
                  <input
                    id="task-subtask"
                    type="text"
                    placeholder="Subtask"
                    autocomplete="off"
                    enterkeyhint="done"
                    value={subtaskText()}
                    onInput={(e) => setSubtaskText(e.currentTarget.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addSubtask(); } }}
                  />
                </div>
              </Show>
            </div>
          </Show>
        </div>
        <div class="te-props">
          <EditorRow icon={<Clock />}>
            <Show when={!times.several()} fallback={<TaskTimeRows store={props.store} times={times} />}>
            <Field id="task-scheduled-date" label="Scheduled" class="shown">
              <DateButton id="task-scheduled-date" label="Scheduled date" empty="No time" value={scheduled().slice(0, 10)}
                onPick={(day) => typed("scheduled_at", setScheduled)(`${day}T${scheduled().slice(11) || "09:00"}`)}
                onClear={() => typed("scheduled_at", setScheduled)("")}>
                <Show when={scheduled()}>
                  <TimeInput id="task-scheduled-time" label="Scheduled time" value={scheduled().slice(11)} timeFormat={props.store.timeFormat}
                    onPick={(time) => typed("scheduled_at", setScheduled)(`${scheduled().slice(0, 10)}T${time}`)} />
                </Show>
              </DateButton>
            </Field>
            <Field id="task-duration_minutes" label="Duration">
              <select id="task-duration_minutes" value={duration()} onInput={edit("duration_minutes", setDuration)}>
                <option value="">No duration</option>
                <For each={durationChoices(Number(duration()))}>{(m) => <option value={String(m)}>{fmtMinutes(m)}</option>}</For>
              </select>
            </Field>
            </Show>
            <Show when={!recurrence() && !isSubtask}><AddTime times={times} /></Show>
            <Show when={!times.several() && biasLine()}>{(line) => (
              <p class="te-bias muted">{line().text}{" "}
                <Button variant="link" size="sm" onClick={() => typed("duration_minutes", setDuration)(String(line().took))}>Use {fmtMinutes(line().took)}</Button>
              </p>
            )}</Show>
            <Show when={done}>
              <Field id="task-actual_minutes" label="Took">
                <select id="task-actual_minutes" value={took()} onInput={edit("actual_minutes", setTook)}>
                  <option value="">Not recorded</option>
                  <For each={durationChoices(Number(took()))}>{(m) => <option value={String(m)}>{fmtMinutes(m)}</option>}</For>
                </select>
              </Field>
            </Show>
            <Show when={shows("recurrence")}>
              <Field id="task-recurrence" label="Repeat">
                <select id="task-recurrence" value={repeatChoice()} onInput={(e) => pickRepeat(e.currentTarget.value)}>
                  <For each={REPEATS}>{([value, name]) => <option value={value}>{name}</option>}</For>
                  <option value="custom">Custom…</option>
                </select>
              </Field>
              <Show when={repeatChoice() === "custom"}>
                <RepeatField id="task-repeat" label="Frequency" noCount value={parseRule(recurrence())} start={repeatStart()}
                  onChange={(rule) => typed("recurrence", setRecurrence)(rule ? formatRule(rule) : "")} />
              </Show>
              <Show when={recurrence()}>
                <label class="check"><input type="checkbox" checked={fromCompletion()} onChange={(e) => setFromCompletion(e.currentTarget.checked)} />Count from completion</label>
              </Show>
            </Show>
          </EditorRow>
          <EditorRow icon={<CalendarDays />}>
            <Field id="task-date" label="Due" class="shown">
              <DateButton id="task-date" label="Due date" empty="No date" value={dueOn()} onPick={typed("due_on", setDueOn)} onClear={() => typed("due_on", setDueOn)("")} />
            </Field>
            <Show when={dueOn() && studyRef()}>{(ref) => (
              <p class="te-bias muted">Due date from Study{" "}
                <Button variant="link" size="sm" onClick={() => void openRef(ref())}>Change it in Study</Button>
              </p>
            )}</Show>
          </EditorRow>
          <EditorRow icon={<Flag />}>
            <Field id="task-priority" label="Priority" class="priority">
              <select id="task-priority" value={priority()} data-level={priority()} onInput={edit("priority", setPriority)}>
                <For each={PRIORITY_NAMES}>{(name, i) => <option value={String(i())}>{i() ? `${name} priority` : name}</option>}</For>
              </select>
            </Field>
          </EditorRow>
          <Show when={shared() || store().agents.length || held() || (!closed && ownApps(store()).length)}>
            <EditorRow icon={<UserRound />}>
              <Field id="task-assignee" label="Assignee">
                <AssigneePicker store={props.store} id="task-assignee" task={existing} value={assignee()} onChange={typed("assignee_id", setAssignee)} />
              </Field>
              <Show when={store().tasks.get(id ?? "")}>{(task) => <TakeBack store={props.store} task={task()} />}</Show>
              <Show when={id}>{(id) => <ClaimLine store={props.store} task={id()} />}</Show>
            </EditorRow>
          </Show>
          <Show when={shows("reminder")}>
            <EditorRow icon={<Bell />}>
              <Field id="task-reminder" label="Reminder">
                <select id="task-reminder" value={reminder()} onInput={(e) => {
                  typed("reminder", setReminder)(e.currentTarget.value);
                  if (e.currentTarget.value) void askForAlerts(props.store);
                }}>
                  <option value="">No reminder</option>
                  <For each={[...new Set([...REMINDERS, ...(reminder() ? [Number(reminder())] : [])])].sort((a, b) => a - b)}>
                    {(m) => <option value={String(m)}>{reminderLabel(m, reminderBase(), store().timeFormat)}</option>}
                  </For>
                </select>
              </Field>
              <Show when={reminder() && !scheduled() && !dueOn()}>
                <p class="hint">Set a scheduled time or a due date for the reminder.</p>
              </Show>
            </EditorRow>
          </Show>
          <EditorRow icon={<Folder />}>
            <Field id="task-project_id" label="Project">
              <select id="task-project_id" value={projectId()} onInput={edit("project_id", setProjectId)}>
                <option value="">No project</option>
                <For each={store().projectList}>{(p) => <option value={p.id} selected={p.id === projectId()}>{p.name}</option>}</For>
              </select>
            </Field>
            <Show when={shows("category")}>
              <CategoryField store={props.store} prefix="task" placeholder="Category" value={category()} onInput={typed("category", setCategory)} />
            </Show>
          </EditorRow>
          <Show when={shows("tags")}>
            <EditorRow icon={<Tag />}>
              <TagsField store={props.store} prefix="task" placeholder="Tags" value={tags()} onInput={typed("tags", setTags)} />
            </EditorRow>
          </Show>
          <Show when={shows("links")}>
            <EditorRow icon={<Link2 />}>
              <Field id="task-page_id" label="Linked note">
                <PageLinkField store={props.store} id="task-page_id" value={pageId()} newTitle={title} onChange={typed("page_id", setPageId)} onOpen={openPage} />
              </Field>
              <Field id="task-record_refs" label="Linked">
                <RecordLinksField store={props.store} id="task-record_refs" self={id ? coreRef("task", id) : undefined} value={refs()} onChange={setRefs} onOpen={openRef} />
              </Field>
            </EditorRow>
          </Show>
          <Show when={shows("location")}>
            <EditorRow icon={<MapPin />}>
              <LocationField store={props.store} prefix="task" placeholder="Location" value={location()} onInput={typed("location", setLocation)} />
            </EditorRow>
          </Show>
          <Show when={shows("blocked")}>
            <EditorRow icon={<Hourglass />}>
              <BlockedByField store={props.store} id="task-blocked_by" self={id ?? undefined} value={blockedBy()} onChange={setBlockedBy} onOpen={(other) => openRef(coreRef("task", other))} />
            </EditorRow>
          </Show>
          <Show when={shows("snooze")}>
            <EditorRow icon={<AlarmClock />}>
              <SnoozeField id="task-snooze" value={snooze()} onChange={typed("snoozed_until", setSnooze)} />
            </EditorRow>
          </Show>
          <Show when={extras().some((x) => !shows(x.key))}>
            <div class="te-add" role="group" aria-label="Add">
              <For each={extras()}>{(x) => (
                <Show when={!shows(x.key)}>
                  <button type="button" onClick={() => reveal(x)}><Dynamic component={x.icon} aria-hidden="true" />{x.label}</button>
                </Show>
              )}</For>
            </div>
          </Show>
          <Show when={id}>
            <LinkedFrom store={props.store} self={coreRef("task", id!)} onOpen={openRef} />
          </Show>
          <Show when={existing?.created_by}>{(by) => <MadeBy store={props.store} by={by()} workflow={existing!.created_by_kind === "workflow"} />}</Show>
        </div>
      </div>
      <div class="te-actions">
        <Show when={existing}>
          <Show when={!closed && !isLocal(id)}><Button size="icon" variant="ghost" aria-label="Focus" title="Focus" onClick={focus}><Timer /></Button></Show>
          <DropdownMenu>
            <DropdownMenuTrigger as="button" type="button" class={buttonVariants({ variant: "ghost", size: "icon" })} aria-label="More actions" title="More actions"><Ellipsis /></DropdownMenuTrigger>
            <DropdownMenuContent class="[&_svg]:size-4">
              <Show when={!closed}><DropdownMenuItem onSelect={pause}>{paused ? <><Play /> Resume</> : <><Pause /> Pause</>}</DropdownMenuItem></Show>
              <Show when={!closed && existing!.scheduled_at && !existing!.other_times?.length}><DropdownMenuItem onSelect={unschedule}><CalendarX2 /> Unschedule</DropdownMenuItem></Show>
              <Show when={!closed}><DropdownMenuItem onSelect={wontDo}><X /> Won't do</DropdownMenuItem></Show>
              <Show when={!closed}><DropdownMenuSeparator /></Show>
              <Show when={props.store.aiEnabled}><DropdownMenuItem onSelect={askAbout}><MessageSquare /> Ask about this</DropdownMenuItem></Show>
              <ConvertItems from="task" convert onPick={convertTo} />
              <Show when={!isLocal(id)}><DropdownMenuItem onSelect={history}><History /> History</DropdownMenuItem></Show>
              <DropdownMenuSeparator />
              <DropdownMenuItem danger onSelect={remove}><Trash2 /> Delete</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </Show>
        <span class="muted end" aria-live="polite">{status()}</span>
        <Button type="submit" variant={existing && replyOf(store(), existing) ? "outline" : "default"}>Save</Button>
      </div>
    </form>
  );
}

// Who made the task, when an agent or a workflow did. A workflow's task is
// named "Workflow: <name>" by the server, and only its kind marks it as one,
// since any token may take that name. The name links to the workflow once
// the list says which one it is.
function MadeBy(props: { store: Store; by: string; workflow: boolean }) {
  const name = () => (props.workflow ? props.by.replace(/^Workflow: /, "") : props.by);
  const [id, setId] = createSignal<string | null>(null);
  if (props.workflow) {
    props.store.api.workflows().then((all) => setId(all.find((w) => w.name === name())?.id ?? null), () => {});
  }
  return (
    <p class="muted te-made-by">
      <Show when={props.workflow} fallback={<>Made by {name()}</>}>
        Made by the workflow <a href={id() ? `#/workflows?workflow=${encodeURIComponent(id()!)}` : "#/workflows"}>{name()}</a>
      </Show>
    </p>
  );
}

type Extra = "subtasks" | "tags" | "recurrence" | "reminder" | "links" | "location" | "category" | "snooze" | "blocked";

// Minutes before the task's time; 1440 and up read as days.
const REMINDERS = [0, 5, 10, 15, 30, 60, 120, 1440, 2880];

// A reminder option: when it comes, counted back from `at` (the scheduled
// time, or work start on the due date, as wall-clock "YYYY-MM-DDTHH:MM"),
// with how far before it is. Without `at` only the distance shows.
export function reminderLabel(minutes: number, at: string, timeFormat?: string) {
  const base = at ? new Date(at) : null;
  if (!base || Number.isNaN(base.getTime())) return fmtBefore(minutes);
  const when = new Date(base.getTime() - minutes * 60000);
  const moment = `At ${fmtTime(when.toISOString(), timeFormat)} on ${fmtDate(when)}`;
  return minutes === 0 ? moment : `${moment}, ${fmtBefore(minutes)}`;
}

// The Add row, in the order people reach for them; `focus` is the control
// that takes focus once the field shows.
const EXTRAS: { key: Extra; label: string; icon: typeof Plus; focus: string }[] = [
  { key: "subtasks", label: "Subtasks", icon: ListChecks, focus: "task-subtask" },
  { key: "tags", label: "Tags", icon: Tag, focus: "task-tags" },
  { key: "recurrence", label: "Repeat", icon: Repeat, focus: "task-recurrence" },
  { key: "reminder", label: "Reminder", icon: Bell, focus: "task-reminder" },
  { key: "links", label: "Links", icon: Link2, focus: "task-page_id" },
  { key: "location", label: "Location", icon: MapPin, focus: "task-location" },
  { key: "category", label: "Category", icon: Shapes, focus: "task-category" },
  { key: "blocked", label: "Blocked by", icon: Hourglass, focus: "task-blocked_by" },
  { key: "snooze", label: "Snooze", icon: AlarmClock, focus: "task-snooze" }
];

const PRIORITY_NAMES = ["No priority", "Low", "Medium", "High"];

// Fits a textarea to its text so the sheet scrolls instead of the box.
export function grow(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
}

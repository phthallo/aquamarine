import { createEffect, createSignal, For, on, Show, type JSX } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { AiAction, Task } from "../types";
import { extensionOf, groupLabel, itemLabel, pendingTask, targetOf, type Verb } from "../ai_session";
import { fmtDay, fmtMinutes, fmtTime, isoDate, parseTime } from "../format";
import { PRIORITIES } from "./task_editor";
import { todayDate } from "./tasks";
import { compose, diffText, hunks, type Part } from "../text_diff";

// The proposal under the pointer, in the bar or on the screen; both
// highlight it.
const [hovered, setHovered] = createSignal<string | null>(null);
export { hovered, setHovered };

// What every in-place marker carries: the attribute the bar finds it by,
// and the shared hover.
export function marks(action: AiAction) {
  return {
    "data-ai-action": action.id,
    onMouseEnter: () => setHovered(action.id),
    onMouseLeave: () => setHovered((id) => (id === action.id ? null : id)),
    get classList() { return { "ai-hot": hovered() === action.id }; }
  };
}

// Scrolls to the action's marker, or its record's row, and flashes it.
// Answers false when neither is on screen.
export function revealOnScreen(action: AiAction, root: ParentNode = document) {
  const target = targetOf(action);
  const el = root.querySelector<HTMLElement>(`.content [data-ai-action="${action.id}"]`)
    || (target ? root.querySelector<HTMLElement>(`.content [data-ref="${target.kind}:${target.id}"]`) : null);
  if (!el) return false;
  el.scrollIntoView?.({ block: "nearest" });
  el.classList.remove("ai-flash");
  void el.offsetWidth;
  el.classList.add("ai-flash");
  setTimeout(() => el.classList.remove("ai-flash"), 1200);
  return true;
}

// Where a change's record lives, for a link that the screen can't reveal.
function placeOf(store: Store, action: AiAction): { path?: string; task?: string; page?: string } | null {
  const target = targetOf(action);
  if (target?.kind === "task" && store.tasks.has(target.id)) return { task: target.id };
  if (target?.kind === "page") return { page: target.id };
  if (target?.kind === "event" || action.tool === "events_create") return { path: "calendar" };
  if (action.tool === "tasks_create") {
    const t = pendingTask(action);
    if (t.page_id) return { page: t.page_id };
    if (t.project_id) return { path: `project/${t.project_id}` };
    const at = parseTime(t.scheduled_at);
    if (t.due_on === todayDate(store) || (at && isoDate(at) === todayDate(store))) return { path: "today" };
    return { path: t.scheduled_at ? "tasks" : "inbox" };
  }
  return null;
}

// Reveals the change on this screen, or opens the screen it lives on and
// reveals it there. Answers false when it has no place to go.
export function showChange(store: Store, nav: Pick<Nav, "go" | "task" | "page">, action: AiAction) {
  if (revealOnScreen(action)) return true;
  const place = placeOf(store, action);
  if (!place) return false;
  if (place.task) nav.task(place.task);
  else if (place.page) nav.page(place.page);
  else if (place.path) nav.go(place.path);
  setTimeout(() => revealOnScreen(action), 150);
  return true;
}

// Accept and Skip for a proposal, or Undo once accepted. Clicks stay off
// the row they sit in, which opens its record.
export function Decide(props: { store: Store; action: AiAction; icons?: boolean }) {
  const [busy, setBusy] = createSignal(false);
  const run = async (e: MouseEvent, verb: Verb) => {
    e.stopPropagation();
    if (busy()) return;
    setBusy(true);
    await props.store.ai.decide(props.action, verb);
    setBusy(false);
  };
  return (
    <span class="ai-decide" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
      <Show when={props.action.status === "proposed"} fallback={
        <Show when={props.action.status === "applied" && props.action.undoable}>
          <button type="button" class="ai-link" disabled={busy()} onClick={(e) => run(e, "undo")}>Undo</button>
        </Show>
      }>
        <button type="button" class="ai-act accept" disabled={busy()} title={props.icons ? "Accept" : undefined} aria-label="Accept" onClick={(e) => run(e, "apply")}>{props.icons ? "✓" : "Accept"}</button>
        <button type="button" class="ai-act" disabled={busy()} title={props.icons ? "Skip" : undefined} aria-label="Skip" onClick={(e) => run(e, "reject")}>{props.icons ? "✕" : "Skip"}</button>
      </Show>
    </span>
  );
}

const DOING: Record<Verb, string> = { apply: "Accepting", reject: "Skipping", undo: "Undoing" };

// Progress of Accept all and the like, then what failed and why.
export function BulkStatus(props: { store: Store; bulkKey: string }) {
  const store = useStore(props.store);
  const bulk = () => store().ai.bulks.get(props.bulkKey);
  const retry = () => {
    const b = bulk()!;
    props.store.ai.bulk(props.bulkKey, b.failed.map((f) => store().ai.latest(f.action)), b.verb, true);
  };
  return (
    <Show when={bulk()}>{(b) => (
      <Show when={b().running} fallback={
        <Show when={b().failed.length}>
          <span class="ai-bulk" role="status" title={b().failed.map((f) => f.error).join("\n")}>
            {b().done} {b().past}, {b().failed.length} failed: {b().failed[0].error}
            <button type="button" class="ai-act" onClick={retry}>Try again</button>
          </span>
        </Show>
      }>
        <span class="ai-bulk" role="status">{DOING[b().verb]} {Math.min(b().done + b().failed.length + 1, b().total)} of {b().total}</span>
      </Show>
    )}</Show>
  );
}

// Accept all and Skip all over the proposals shown in one place. Given
// `nav`, the label goes to the changes, the next one on each click; a
// change no screen shows opens the list of changes instead.
export function ProposalBar(props: { store: Store; bulkKey: string; actions: AiAction[]; label?: string; nav?: Pick<Nav, "go" | "task" | "page"> }) {
  const store = useStore(props.store);
  const running = () => !!store().ai.bulks.get(props.bulkKey)?.running;
  const failed = () => !!store().ai.bulks.get(props.bulkKey)?.failed.length;
  const [listed, setListed] = createSignal(false);
  const text = () => props.label
    || (props.actions.length === 1 ? `Proposed: ${props.actions[0].summary}` : `${props.actions.length} proposed changes`);
  let next = 0;
  const showNext = () => {
    if (listed()) return setListed(false);
    const list = props.actions;
    if (!showChange(props.store, props.nav!, list[next++ % list.length])) setListed(true);
  };
  return (
    <Show when={props.actions.length || running() || failed()}>
      <div class="ai-proposal-bar" role="group" aria-label="Proposed changes">
        <Show when={props.actions.length}>
          <Show when={props.nav} fallback={<span class="label" title={props.label}>{text()}</span>}>
            <button type="button" class="label ai-link" title={props.actions.map((a) => a.summary).join("\n")} aria-expanded={listed() ? "true" : "false"} onClick={showNext}>{text()}</button>
          </Show>
        </Show>
        <Show when={listed() && props.actions.length}>
          <ul class="ai-proposal-list">
            <For each={props.actions}>{(action) => (
              <li {...marks(action)}>
                <span class="summary">{action.summary}</span>
                <Decide store={props.store} action={action} icons />
              </li>
            )}</For>
          </ul>
        </Show>
        <BulkStatus store={props.store} bulkKey={props.bulkKey} />
        <Show when={props.actions.length && !running() && !failed()}>
          <span class="ai-decide">
            <button type="button" class="ai-act accept" onClick={() => props.store.ai.bulk(props.bulkKey, props.actions, "apply")}>Accept all</button>
            <button type="button" class="ai-act" onClick={() => props.store.ai.bulk(props.bulkKey, props.actions, "reject")}>Skip all</button>
          </span>
        </Show>
      </div>
    </Show>
  );
}

function taskMeta(store: Store, task: Task, showTime?: boolean) {
  const today = todayDate(store);
  const out: string[] = [];
  if (task.scheduled_at && !showTime) {
    const at = parseTime(task.scheduled_at);
    if (at) out.push(`${fmtDay(isoDate(at), today)} ${fmtTime(task.scheduled_at, store.timeFormat)}`);
  }
  if (task.due_on) out.push(`due ${fmtDay(task.due_on, today)}`);
  if (task.duration_minutes) out.push(fmtMinutes(task.duration_minutes));
  const project = task.project_id ? store.projects.get(task.project_id) : undefined;
  if (project) out.push(project.name);
  for (const tag of task.tags) out.push(`#${tag}`);
  return out.join(" · ");
}

// A task the AI proposes to make, drawn where it would land.
export function PendingTaskRow(props: { store: Store; action: AiAction; showTime?: boolean }) {
  const store = useStore(props.store);
  const task = () => pendingTask(props.action);
  return (
    <div class="task ai-pending" {...marks(props.action)} aria-label={`Proposed task: ${task().title}`}>
      <Show when={props.showTime}><span class="time">{fmtTime(task().scheduled_at, store().timeFormat)}</span></Show>
      <span class="check-btn ai-ghost" aria-hidden="true" />
      <div class="body">
        <span class="title">{task().title}</span>
        <Show when={taskMeta(store(), task(), props.showTime)}>{(meta) => <div class="meta">{meta()}</div>}</Show>
      </div>
      <Decide store={props.store} action={props.action} icons />
    </div>
  );
}

// The proposed new tasks that belong in a list.
export function pendingTasks(store: Store, where: (task: Task) => boolean): AiAction[] {
  return store.ai.proposals.filter((a) => a.tool === "tasks_create" && where(pendingTask(a)));
}

// The proposed new tasks of one list, at its top, in one outlined group;
// two or more get one Accept all bar above them.
export function PendingTasks(props: { store: Store; bulkKey: string; where: (task: Task) => boolean; showTime?: boolean }) {
  const store = useStore(props.store);
  const actions = () => pendingTasks(store(), props.where);
  const bulk = () => {
    const b = store().ai.bulks.get(props.bulkKey);
    return !!b && (b.running || b.failed.length > 0);
  };
  return (
    <Show when={actions().length || bulk()}>
      <div class="ai-pending-group" role="group" aria-label="Proposed tasks">
        <Show when={actions().length > 1 || bulk()}>
          <ProposalBar store={props.store} bulkKey={props.bulkKey} actions={actions()} label={`${actions().length} proposed ${actions().length === 1 ? "task" : "tasks"}`} />
        </Show>
        <For each={actions()}>{(a) => <PendingTaskRow store={props.store} action={a} showTime={props.showTime} />}</For>
      </div>
    </Show>
  );
}

// One field of a proposed task change as "old → new".
function fieldChange(store: Store, task: Task, key: string, next: unknown): { label: string; from: string; to: string } | null {
  const today = todayDate(store);
  const show = (value: unknown): string => {
    if (value == null || value === "" || (Array.isArray(value) && !value.length)) return "none";
    switch (key) {
      case "due_on": return fmtDay(String(value), today);
      case "scheduled_at": { const at = parseTime(String(value)); return at ? `${fmtDay(isoDate(at), today)} ${fmtTime(String(value), store.timeFormat)}` : String(value); }
      case "duration_minutes": return fmtMinutes(Number(value)) || "none";
      case "priority": return PRIORITIES[Number(value)]?.[1] || String(value);
      case "project_id": return store.projects.get(String(value))?.name || "a project";
      case "page_id": return store.pages.get(String(value))?.title || "a note";
      case "parent_id": return store.tasks.get(String(value))?.title || "a task";
      case "tags": return (value as string[]).map((t) => `#${t}`).join(" ");
      case "notes": return "edited";
      case "record_refs": return `${(value as unknown[]).length} links`;
      default: return String(value);
    }
  };
  const label = LABELS[key] || key;
  if (key === "notes") return { label, from: "", to: "edited" };
  const from = show(task[key]), to = show(next);
  return from === to ? null : { label, from, to };
}

const LABELS: Record<string, string> = {
  title: "Title", priority: "Priority", due_on: "Due", scheduled_at: "Scheduled", duration_minutes: "Duration",
  project_id: "Project", page_id: "Note", parent_id: "Parent", tags: "Tags", notes: "Notes", record_refs: "Links"
};

function changeLines(store: Store, task: Task, action: AiAction): JSX.Element {
  if (action.tool === "tasks_complete") return <span class="ai-field">Mark done</span>;
  if (action.tool === "tasks_reopen") return <span class="ai-field">Reopen</span>;
  const changes = Object.entries(action.arguments)
    .filter(([key]) => key !== "id")
    .map(([key, value]) => fieldChange(store, task, key, value))
    .filter((c): c is NonNullable<typeof c> => !!c);
  return (
    <For each={changes} fallback={<span class="ai-field">No visible change</span>}>{(c) => (
      <span class="ai-field">
        {c.label} <Show when={c.from}><del>{c.from}</del> → </Show><ins>{c.to}</ins>
      </span>
    )}</For>
  );
}

// A proposed edit to the open note, drawn over its text: removed lines and
// words struck, added ones marked. Each change can be kept or skipped on
// its own; once all are decided, or on Accept, the kept ones are saved as
// one edit. The saved note is not touched until then. Several edits to
// one note show the newest; accepting it skips the older ones.
export function NoteProposal(props: { store: Store; pageId: string; body: string; title: string }) {
  const store = useStore(props.store);
  const mine = () => store().ai.proposals.filter((a) => a.tool === "notes_update" && a.arguments.id === props.pageId);
  const latest = () => mine().at(-1);
  const undoable = () => store().ai.undoable.filter((a) => a.tool === "notes_update" && a.arguments.id === props.pageId).at(-1);
  const parts = (): Part[] => {
    const next = latest()?.arguments.body;
    return typeof next === "string" ? diffText(props.body, next) : [{ op: "eq", text: props.body }];
  };
  const nextTitle = () => {
    const t = latest()?.arguments.title;
    return typeof t === "string" && t !== props.title ? t : null;
  };
  const total = () => hunks(parts());
  const count = () => Math.max(1, total() + (nextTitle() ? 1 : 0));
  // Per change: true kept, false skipped; reset when a newer edit arrives.
  const [choices, setChoices] = createSignal<Map<number, boolean>>(new Map());
  createEffect(on(() => latest()?.id, () => setChoices(new Map())));
  const [busy, setBusy] = createSignal(false);
  const finish = async (accept: boolean) => {
    const action = latest();
    if (!action || busy()) return;
    setBusy(true);
    const older = mine().slice(0, -1);
    const skipped = new Set([...choices()].filter(([, keep]) => !keep).map(([hunk]) => hunk));
    const done = !accept
      ? await props.store.ai.decide(action, "reject")
      : skipped.size
        ? await props.store.ai.editAndApply(action, { ...action.arguments, body: compose(parts(), skipped) })
        : await props.store.ai.decide(action, "apply");
    if (done) for (const a of older) await props.store.ai.decide(a, "reject");
    setBusy(false);
  };
  const choose = (hunk: number, keep: boolean) => {
    const next = new Map(choices()).set(hunk, keep);
    setChoices(next);
    if (next.size < total()) return;
    // With every text change skipped, a new title is still accepted.
    void finish([...next.values()].some(Boolean) || !!nextTitle());
  };
  const segments = () => {
    const out: { hunk?: number; parts: Part[] }[] = [];
    for (const part of parts()) {
      const last = out.at(-1);
      if (last && last.hunk === part.hunk && part.hunk !== undefined) last.parts.push(part);
      else out.push({ hunk: part.hunk, parts: [part] });
    }
    return out;
  };
  // A hunk's buttons go before its closing line break, so they sit at the
  // end of the changed line rather than at the start of the next one.
  const split = (parts: Part[]) => {
    const last = parts[parts.length - 1];
    if (!last.text.endsWith("\n")) return { parts, br: "" };
    return { parts: [...parts.slice(0, -1), { ...last, text: last.text.slice(0, -1) }], br: "\n" };
  };
  return (
    <>
      <Show when={latest()}>{(action) => (
        <>
          <div class="ai-proposal-bar" role="group" aria-label="Proposed changes" {...marks(action())}>
            <span class="label">{count()} proposed {count() === 1 ? "change" : "changes"}</span>
            <span class="ai-decide">
              <button type="button" class="ai-act accept" disabled={busy()} onClick={() => finish(true)}>{choices().size ? "Accept rest" : "Accept all"}</button>
              <button type="button" class="ai-act" disabled={busy()} onClick={() => finish(false)}>Skip all</button>
            </span>
          </div>
          <Show when={nextTitle()}>{(t) => <p class="ai-field">Title <del>{props.title}</del> → <ins>{t()}</ins></p>}</Show>
          <div class="ai-diff" aria-label="Proposed text">
            <For each={segments()}>{(s) => s.hunk === undefined ? s.parts[0].text : (
              <span class="ai-hunk" data-choice={choices().has(s.hunk) ? (choices().get(s.hunk) ? "kept" : "skipped") : undefined}>
                <For each={split(s.parts).parts}>{(p) => p.op === "eq" ? p.text : p.op === "del" ? <del>{p.text}</del> : <ins>{p.text}</ins>}</For>
                <Show when={total() > 1 && !choices().has(s.hunk)}>
                  <span class="ai-decide">
                    <button type="button" class="ai-act accept" disabled={busy()} title="Keep this change" aria-label="Keep this change" onClick={() => choose(s.hunk!, true)}>✓</button>
                    <button type="button" class="ai-act" disabled={busy()} title="Skip this change" aria-label="Skip this change" onClick={() => choose(s.hunk!, false)}>✕</button>
                  </span>
                </Show>
                {split(s.parts).br}
              </span>
            )}</For>
          </div>
        </>
      )}</Show>
      <Show when={!latest() && undoable()}>{(action) => (
        <div class="ai-proposal-bar applied" {...marks(action())}>
          <span class="label">Edited by AI</span>
          <Decide store={props.store} action={action()} />
        </div>
      )}</Show>
    </>
  );
}

// The AI's proposed records for an extension's tab, above its view. The view
// is sandboxed HTML the extension draws, so these sit beside it rather
// than among its rows.
export function ExtensionProposals(props: { store: Store; extensionId: string }) {
  const store = useStore(props.store);
  const actions = () => store().ai.proposals.filter((a) => extensionOf(a, props.extensionId));
  const key = () => `ext:${props.extensionId}`;
  return (
    <Show when={actions().length || store().ai.bulks.get(key())}>
      <div class="ai-ext-proposals">
        <ProposalBar store={props.store} bulkKey={key()} actions={actions()} label={groupLabel(actions())} />
        <For each={actions()}>{(a) => (
          <div class="ai-item ai-pending" {...marks(a)}>
            <span class="name" title={a.summary}>{itemLabel(a)}</span>
            <Decide store={props.store} action={a} icons />
          </div>
        )}</For>
      </div>
    </Show>
  );
}

// Changes waiting on an existing task, or ones just accepted that can be
// undone, shown on its row.
export function TaskChanges(props: { store: Store; task: Task }) {
  const store = useStore(props.store);
  const mine = () => [...store().ai.proposals, ...store().ai.undoable].filter((a) => {
    const t = targetOf(a);
    return t?.kind === "task" && t.id === props.task.id;
  });
  return (
    <For each={mine()}>{(action) => (
      <div class={action.status === "proposed" ? "ai-change" : "ai-change applied"} {...marks(action)}>
        <Show when={action.status === "proposed"}>{changeLines(store(), props.task, action)}</Show>
        <Decide store={props.store} action={action} />
      </div>
    )}</For>
  );
}

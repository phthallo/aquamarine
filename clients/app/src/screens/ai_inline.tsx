import { createMemo, createSignal, For, Show, type JSX } from "solid-js";
import { Check, ChevronDown, ChevronRight, X } from "lucide-solid";
import { useNow, useStore } from "../solid";
import { signalPer } from "../signal_per";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { Decide, ProposalRow } from "~/ui/proposal-row";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { AiAction, Task } from "../types";
import { allVerb, extensionOf, groupLabel, itemLabel, pendingTask, summaryText, targetOf, type BulkVerb } from "../ai_session";
import { FIELD_LABELS } from "../field_labels";
import { fmtBefore, fmtDay, fmtMinutes, isoDate, noteTitle, parseTime } from "../format";
import { PRIORITIES } from "../task_choices";
import { TIME_PASSED, timePassed } from "../event_times";
import { leftOutText, passedText, UsesPassed, usesTexts, withUsers } from "../linked_changes";
import { todayOf } from "../needs";
import { compose, diffText, hunks, type Part } from "../text_diff";
import { marks } from "./ai_marks";

export { hovered, marks, setHovered } from "./ai_marks";

// Scrolls to the action's marker, or its record's row, and flashes it.
// Answers false when neither is on screen.
export function revealOnScreen(action: AiAction, root: ParentNode = document) {
  const target = targetOf(action);
  // Not the answer card's own copy, which sits inside the page.
  const onPage = (selector: string) => [...root.querySelectorAll<HTMLElement>(`.content ${selector}`)].find((el) => !el.closest("[data-ai-ui]")) ?? null;
  const el = onPage(`[data-ai-action="${action.id}"]`) || (target ? onPage(`[data-ref="${target.kind}:${target.id}"]`) : null);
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
    if (t.due_on === todayOf(store) || (at && isoDate(at) === todayOf(store))) return { path: "today" };
    return { path: t.scheduled_at ? "tasks" : "inbox" };
  }
  return null;
}

// Reveals the change on this screen, or opens the screen it lives on and
// reveals it there. Answers false when it has no place to go.
export function showChange(store: Store, nav: Pick<Nav, "go" | "task" | "page">, action: AiAction) {
  const place = placeOf(store, action);
  // A task already saved opens in its editor, as a list row does; the row
  // found on screen may be the one clicked.
  if (action.status === "applied" && place?.task) {
    nav.task(place.task);
    return true;
  }
  if (revealOnScreen(action)) return true;
  if (!place) return false;
  if (place.task) nav.task(place.task);
  else if (place.page) nav.page(place.page);
  else if (place.path) nav.go(place.path);
  setTimeout(() => revealOnScreen(action), 150);
  return true;
}

export { Decide };

const DOING: Record<BulkVerb, string> = { apply: "Accepting", reject: "Dismissing", undo: "Undoing", reopen: "Putting back" };

// The changes of `actions` whose time has passed, and those that accepting
// all of them adds: the ones that neither have passed nor use one that has.
// `among`: every change waiting, for what they use on other screens.
function splitPassed(store: Store, actions: AiAction[], now: number, among = actions) {
  const past = actions.filter((a) => timePassed(store, a, now));
  const left = withUsers(among, past.map((a) => a.id));
  return { past, current: actions.filter((a) => !left.has(a.id)) };
}

// The failed changes that "Try again" sends: not an event whose time has
// passed since.
function useRetryable(store: () => Store, key: () => string) {
  const now = useNow();
  return createMemo(() => {
    const bulk = store().ai.bulks.get(key());
    if (!bulk || bulk.running) return [];
    const failed = bulk.failed.map((f) => store().ai.latest(f.action));
    return bulk.verb === "apply" ? splitPassed(store(), failed, now()).current : failed;
  });
}

// Progress of Accept all and the like, then what failed and why.
export function BulkStatus(props: { store: Store; bulkKey: string }) {
  const store = useStore(props.store);
  const bulk = () => store().ai.bulks.get(props.bulkKey);
  const retryable = useRetryable(store, () => props.bulkKey);
  const retry = () => props.store.ai.bulk(props.bulkKey, retryable(), bulk()!.verb, true);
  return (
    <Show when={bulk()}>{(b) => (
      <Show when={b().running} fallback={
        <Show when={b().failed.length}>
          <span class="ai-bulk" data-failed="" role="status" title={b().failed.map((f) => f.error).join("\n")}>
            {b().done} {b().past}, {b().failed.length} failed: {b().failed[0].error}
            <Show when={retryable().length}><Button variant="ghost" size="sm" onClick={retry}>Try again</Button></Show>
          </span>
        </Show>
      }>
        <span class="ai-bulk" role="status">{DOING[b().verb]} {Math.min(b().done + b().failed.length + 1, b().total)} of {b().total}</span>
      </Show>
    )}</Show>
  );
}

// Add all (or the verb all the changes share) and Dismiss all over the
// proposals shown in one place. Given
// `nav`, the label goes to the changes, the next one on each click; a
// change no screen shows opens the list of changes instead. With `list`
// the label always opens that list, where each change is decided alone.
// `earlier`: changes of other answers, counted beside the label and listed
// under their own heading. The buttons never decide them. `when` is a
// change's day and time, shown after its name in the list. `among`: every
// change waiting, when `actions` leaves out some that link the others.
export function ProposalBar(props: { store: Store; bulkKey: string; actions: AiAction[]; earlier?: AiAction[]; among?: AiAction[]; when?: (action: AiAction) => string; label?: string; list?: boolean; nav?: Pick<Nav, "go" | "task" | "page"> }) {
  const store = useStore(props.store);
  const now = useNow();
  const split = createMemo(() => splitPassed(store(), props.actions, now(), props.among));
  const past = () => split().past;
  const current = () => split().current;
  const passed = () => props.actions.length > 0 && past().length === props.actions.length;
  // Accepting leaves out the changes whose time has passed, and those that
  // use them, unless that leaves none.
  const accepts = () => (current().length ? current() : props.actions);
  const leftOut = () => props.actions.filter((a) => !accepts().includes(a));
  const running = () => !!store().ai.bulks.get(props.bulkKey)?.running;
  const failed = () => !!store().ai.bulks.get(props.bulkKey)?.failed.length;
  const retryable = useRetryable(store, () => props.bulkKey);
  const deciding = () => running() || retryable().length > 0;
  // What accepting leaves out, or that it adds events that have passed. The
  // rows of an open list say the same.
  const notice = () => {
    if (listed()) return null;
    if (passed()) return TIME_PASSED;
    if (!past().length || deciding()) return null;
    return current().length ? leftOutText(past(), leftOut().filter((a) => !past().includes(a))) : passedText(past());
  };
  const uses = createMemo(() => {
    const all = props.among ?? props.actions;
    return usesTexts(all, all.filter((a) => timePassed(store(), a, now())));
  });
  const [listed, setListed] = createSignal(false);
  // A workflow's changes say which workflow proposed them: on the label
  // when all of them are one workflow's, otherwise on each change.
  const workflow = () => {
    const name = props.actions[0]?.workflow_name;
    return name && props.actions.every((a) => a.workflow_name === name) ? name : null;
  };
  const named = (name: string | null | undefined, text: string) => (name ? `${name}: ${text}` : text);
  const summary = (a: AiAction) => (workflow() ? summaryText(a) : named(a.workflow_name, summaryText(a)));
  const text = () => props.label || named(workflow(), groupLabel(props.actions));
  const earlier = () => props.earlier ?? [];
  // "Add 2" says how many where "Add all" could take in the earlier ones.
  const all = (verb: string) => (earlier().length && props.actions.length > 1 ? verb.replace(/ all$/, ` ${props.actions.length}`) : verb);
  const acceptLabel = () => {
    const verb = allVerb(accepts());
    return accepts().length < props.actions.length ? `${verb.replace(/ all$/, "")} ${accepts().length}` : all(verb);
  };
  const row = (action: AiAction) => (
    <ProposalRow as="li" store={props.store} action={action} icons {...marks(action)} name={
      <span class="summary">{summary(action)}<Show when={props.when?.(action)}>{(when) => <>{" "}<span class="when">{when()}</span></>}</Show></span>
    } />
  );
  let next = 0;
  const showNext = () => {
    if (listed()) return setListed(false);
    const list = props.actions;
    if (!props.nav || !showChange(props.store, props.nav, list[next++ % list.length])) setListed(true);
  };
  return (
    <Show when={props.actions.length || running() || failed()}>
      <div class="ai-proposal-bar" role="group" aria-label="Proposed changes">
        {/* Above the label: the calendar's bar grows upwards, so its buttons
            stay where they are when the time passes. */}
        <Show when={notice()}>{(text) => <span class="wait-reason passed">{text()}</span>}</Show>
        <Show when={props.actions.length}>
          <Show when={props.nav || props.list} fallback={<span class="label" title={props.label}>{text()}</span>}>
            <button type="button" class="link label ai-link" data-tone="quiet" title={props.actions.map(summary).join("\n")} aria-expanded={listed() ? "true" : "false"} onClick={showNext}>{text()}<Show when={props.list}>{" "}{listed() ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}</Show><Show when={earlier().length}><span class="earlier">{earlier().length} more from earlier</span></Show></button>
          </Show>
        </Show>
        <Show when={listed() && props.actions.length}>
          <UsesPassed.Provider value={uses}>
            <ul class="ai-proposal-list">
              {/* First, so a list that scrolls shows why the button adds fewer. */}
              <For each={[...leftOut(), ...accepts()]}>{row}</For>
              <Show when={earlier().length}>
                <li class="heading">From earlier</li>
                <For each={earlier()}>{row}</For>
              </Show>
            </ul>
          </UsesPassed.Provider>
        </Show>
        <BulkStatus store={props.store} bulkKey={props.bulkKey} />
        <Show when={props.actions.length && !deciding()}>
          <span class="ai-decide" data-passed={passed() ? "" : undefined}>
            <Button variant={passed() ? "ghost" : "outline"} size="sm" class="accept" onClick={() => props.store.ai.bulk(props.bulkKey, accepts(), "apply")}>{acceptLabel()}</Button>
            <Button variant={passed() ? "outline" : "ghost"} size="sm" onClick={() => props.store.ai.bulk(props.bulkKey, props.actions, "reject")}>{props.actions.length === 1 ? "Dismiss" : all("Dismiss all")}</Button>
          </span>
        </Show>
      </div>
    </Show>
  );
}

function taskMeta(store: Store, task: Task, showTime?: boolean) {
  const today = todayOf(store);
  const out: string[] = [];
  if (task.scheduled_at && !showTime) {
    const at = parseTime(task.scheduled_at);
    if (at) out.push(`${fmtDay(isoDate(at), today)} ${store.clock(task.scheduled_at)}`);
  }
  if (task.due_on) out.push(`due ${fmtDay(task.due_on, today)}`);
  if (task.duration_minutes) out.push(fmtMinutes(task.duration_minutes));
  const project = task.project_id ? store.projects.get(task.project_id) : undefined;
  if (project) out.push(project.name);
  for (const tag of task.tags) out.push(`#${tag}`);
  return out.join(" · ");
}

// A task the AI proposes to make, drawn where it would land.
export function PendingTaskRow(props: { store: Store; action: AiAction; showTime?: boolean | undefined }) {
  const store = useStore(props.store);
  const task = () => pendingTask(props.action);
  return (
    <ProposalRow class="task ai-pending" store={props.store} action={props.action} icons {...marks(props.action)} aria-label={`Proposed task: ${task().title}`} name={
      <>
        <Show when={props.showTime}><span class="time">{store().clock(task().scheduled_at)}</span></Show>
        <span class="check-btn ai-ghost" aria-hidden="true" />
        <div class="body">
          <span class="title">{task().title}</span>
          <Show when={taskMeta(store(), task(), props.showTime)}>{(meta) => <div class="meta">{meta()}</div>}</Show>
        </div>
      </>
    } />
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
          <ProposalBar store={props.store} bulkKey={props.bulkKey} actions={actions()} />
        </Show>
        <For each={actions()}>{(a) => <PendingTaskRow store={props.store} action={a} showTime={props.showTime} />}</For>
      </div>
    </Show>
  );
}

// One field of a proposed task change as "old → new".
function fieldChange(store: Store, task: Task, key: string, next: unknown): { label: string; from: string; to: string } | null {
  const today = todayOf(store);
  const show = (value: unknown): string => {
    if (value == null || value === "" || (Array.isArray(value) && !value.length)) return "none";
    switch (key) {
      case "due_on": return fmtDay(String(value), today);
      case "scheduled_at": case "snoozed_until": { const at = parseTime(String(value)); return at ? `${fmtDay(isoDate(at), today)} ${store.clock(String(value))}` : String(value); }
      case "duration_minutes": return fmtMinutes(Number(value)) || "none";
      case "priority": return PRIORITIES[Number(value)]?.[1] || String(value);
      case "project_id": return store.projects.get(String(value))?.name || "a project";
      case "page_id": { const page = store.pages.get(String(value)); return page?.title ? noteTitle(page) : "a note"; }
      case "parent_id": return store.tasks.get(String(value))?.title || "a task";
      case "reminder_minutes": return fmtBefore(Number(value));
      case "assignee": return String(value).toLowerCase() === "me" ? store.memberName(store.me?.user.id) || "you" : store.memberName(String(value)) || String(value);
      case "blocked_by": return (value as string[]).map((id) => store.tasks.get(id)?.title || "a task").join(", ");
      case "tags": return (value as string[]).map((t) => `#${t}`).join(" ");
      case "notes": return "edited";
      case "record_refs": return `${(value as unknown[]).length} links`;
      default: return String(value);
    }
  };
  const label = FIELD_LABELS[key] || key;
  if (key === "notes") return { label, from: "", to: "edited" };
  const now = key === "assignee" ? task.assignee_id && (store.memberName(task.assignee_id) || "a former member") : task[key as keyof Task];
  const from = show(now), to = show(next);
  return from === to ? null : { label, from, to };
}

function changeLines(store: Store, task: Task, action: AiAction): JSX.Element {
  if (action.tool === "tasks_complete") return <span class="ai-field">Mark done</span>;
  if (action.tool === "tasks_reopen") return <span class="ai-field">Reopen</span>;
  if (action.tool === "tasks_pause") return <span class="ai-field">Pause</span>;
  if (action.tool === "tasks_resume") return <span class="ai-field">Resume</span>;
  if (action.tool === "tasks_unschedule") return <span class="ai-field">Unschedule</span>;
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
// one note show the newest; accepting it skips the older ones. `reading`
// leaves out the bar that undoes an edit already applied.
export function NoteProposal(props: { store: Store; pageId: string; body: string; title: string; reading?: boolean }) {
  const store = useStore(props.store);
  const mine = () => store().ai.proposals.filter((a) => a.tool === "notes_update" && a.arguments.id === props.pageId);
  const latest = () => mine().at(-1);
  // The server refuses Undo once the note was edited after the change, so
  // the bar goes when the note no longer reads as the change left it.
  const undoable = () => {
    const action = store().ai.undoable.filter((a) => a.tool === "notes_update" && a.arguments.id === props.pageId).at(-1);
    const { body, title } = action?.arguments ?? {};
    if (typeof body === "string" && body !== props.body) return undefined;
    if (typeof title === "string" && title !== props.title) return undefined;
    return action;
  };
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
  const [choices, setChoices] = signalPer<Map<number, boolean>>(() => latest()?.id, new Map());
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
    const out: { hunk?: number | undefined; parts: Part[] }[] = [];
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
            <span class="label">{groupLabel([action()])}</span>
            <span class="ai-decide">
              <Button variant="outline" size="sm" class="accept" disabled={busy()} onClick={() => finish(true)}>{choices().size ? "Accept rest" : "Accept all"}</Button>
              <Button variant="ghost" size="sm" disabled={busy()} onClick={() => finish(false)}>Dismiss all</Button>
            </span>
          </div>
          <Show when={nextTitle()}>{(t) => <p class="ai-field">Title <del>{props.title}</del> → <ins>{t()}</ins></p>}</Show>
          <div class="ai-diff" aria-label="Proposed text">
            <For each={segments()}>{(s) => s.hunk === undefined ? s.parts[0].text : (
              <span class="ai-hunk" data-choice={choices().has(s.hunk) ? (choices().get(s.hunk) ? "kept" : "skipped") : undefined}>
                <For each={split(s.parts).parts}>{(p) => p.op === "eq" ? p.text : p.op === "del" ? <del>{p.text}</del> : <ins>{p.text}</ins>}</For>
                <Show when={total() > 1 && !choices().has(s.hunk)}>
                  <span class="ai-decide">
                    <IconButton class="accept" label="Keep this change" disabled={busy()} onClick={() => choose(s.hunk!, true)}><Check size={14} /></IconButton>
                    <IconButton label="Dismiss this change" disabled={busy()} onClick={() => choose(s.hunk!, false)}><X size={14} /></IconButton>
                  </span>
                </Show>
                {split(s.parts).br}
              </span>
            )}</For>
          </div>
        </>
      )}</Show>
      <Show when={!props.reading && !latest() && undoable()}>{(action) => (
        <div class="ai-proposal-bar applied" {...marks(action())}>
          <span class="label">Edited by the assistant</span>
          <Decide store={props.store} action={action()} />
        </div>
      )}</Show>
    </>
  );
}

// The AI's proposed records for an extension's tab, above its view: the ones
// the view has no place for among its own entries (extensions/suggest.ts),
// and what failed of the ones it has.
export function ExtensionProposals(props: { store: Store; extensionId: string; inPage: (id: string) => boolean }) {
  const store = useStore(props.store);
  const actions = () => store().ai.proposals.filter((a) => extensionOf(a, props.extensionId) && !props.inPage(a.id));
  const key = () => `ext:${props.extensionId}`;
  const rowsKey = () => `timeline:${props.extensionId}`;
  const rowsFailed = () => { const b = store().ai.bulks.get(rowsKey()); return !!b && !b.running && b.failed.length > 0; };
  return (<>
    <Show when={rowsFailed()}><ProposalBar store={props.store} bulkKey={rowsKey()} actions={[]} /></Show>
    <Show when={actions().length || store().ai.bulks.get(key())}>
      <div class="ai-ext-proposals">
        <ProposalBar store={props.store} bulkKey={key()} actions={actions()} />
        <For each={actions()}>{(a) => (
          <ProposalRow class="ai-item ai-pending" store={props.store} action={a} icons {...marks(a)} name={<span class="name" title={summaryText(a)}>{itemLabel(a)}</span>} />
        )}</For>
      </div>
    </Show>
  </>);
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
      <ProposalRow class={action.status === "proposed" ? "ai-change" : "ai-change applied"} store={props.store} action={action} {...marks(action)}
        name={<Show when={action.status === "proposed"}>{changeLines(store(), props.task, action)}</Show>} />
    )}</For>
  );
}

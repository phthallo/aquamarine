import { createEffect, createSignal, For, Index, Match, on, onCleanup, Show, Switch } from "solid-js";
import { CalendarDays, ChevronRight, FileText, SquareCheckBig } from "lucide-solid";
import type { Store } from "../store";
import type { AiAction, AiBlock, AiContext, AiRecordItem, AiRun } from "../types";
import type { Nav } from "./shell";
import { useStore } from "../solid";
import { render } from "../markdown";
import { fmtDay, fmtTime, isoDate, parseTime } from "../format";
import { acceptVerb, groupActions, itemLabel, pastOf, pastOfAll, pendingTask, targetOf, type Group, type Thread, type Verb } from "../ai_session";
import { BulkStatus, marks, revealOnScreen } from "./ai_inline";
import { todayDate } from "./tasks";
import { calendarZone } from "../zone";

const SELECTION_LIMIT = 8000;
const REFS_LIMIT = 20;

// Rows and blocks that stand for a record carry `data-ref="task:<id>"`
// (or event:, page:). A record is selected when the text selection runs
// through its element, or when it has focus or is under the pointer.
export function collectContext(route: string, withSelection: boolean, doc: Document = document): AiContext {
  const [head, id] = route.split("/");
  const context: AiContext = { screen: head };
  if (head === "page" && id) context.page_id = id;
  if (head === "ext" && id) context.extension_id = id;
  const zone = head === "calendar" ? calendarZone() : undefined;
  if (zone) context.timezone = zone;
  if (!withSelection) return context;

  const selection = doc.getSelection();
  const text = selection?.toString().trim();
  if (text) context.selection = text.slice(0, SELECTION_LIMIT);

  const refs = new Set<string>();
  const range = selection && selection.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
  if (range) doc.querySelectorAll<HTMLElement>("[data-ref]").forEach((el) => { if (range.intersectsNode(el)) refs.add(el.dataset.ref!); });
  for (const el of [doc.activeElement, ...doc.querySelectorAll(":hover")].reverse()) {
    const ref = (el as HTMLElement | null)?.closest?.<HTMLElement>("[data-ref]")?.dataset.ref;
    if (ref) { refs.add(ref); break; }
  }
  for (const ref of [...refs].slice(0, REFS_LIMIT)) {
    const [kind, refId] = ref.split(":");
    const key = kind === "task" ? "task_ids" : kind === "event" ? "event_ids" : kind === "page" ? "page_ids" : null;
    if (key && refId) (context[key] ||= []).push(refId);
  }
  return context;
}

export function describe(context: AiContext) {
  const count = (n: number | undefined, one: string) => (n ? `${n} ${one}${n === 1 ? "" : "s"}` : null);
  return [
    context.selection ? "selected text" : null,
    context.page_id ? "this page" : null,
    count(context.task_ids?.length, "task"),
    count(context.event_ids?.length, "event"),
    count(context.page_ids?.length, "page")
  ].filter(Boolean).join(", ");
}

const STATUS: Record<AiAction["status"], string> = { proposed: "", applied: "Done", rejected: "Skipped", failed: "Failed", undone: "Undone", replaced: "Replaced" };

// One message of a past conversation: what the user asked, the reply, and
// what became of the changes it proposed.
export function AiRunView(props: { run: AiRun }) {
  return (
    <div class="ai-run">
      <p class="ai-prompt">{props.run.prompt}</p>
      <Show when={props.run.reply}>{(reply) => <div class="ai-reply prose" innerHTML={render(reply(), { remoteImages: "drop" })} />}</Show>
      <Show when={props.run.status === "failed" && props.run.error}><p class="ai-error" role="alert">{props.run.error}</p></Show>
      <Show when={props.run.actions.length}>
        <ul class="ai-actions">
          <For each={props.run.actions}>{(action) => (
            <li data-status={action.status}>
              <span class="summary">{action.summary}</span>
              <Show when={Object.keys(action.arguments || {}).length}>
                <details class="ai-args">
                  <summary>{action.remote ? `Sent to ${action.server}` : "Details"}</summary>
                  <dl>
                    <For each={Object.entries(action.arguments)}>{([key, value]) => (
                      <><dt>{key}</dt><dd>{typeof value === "string" ? value : JSON.stringify(value, null, 2)}</dd></>
                    )}</For>
                  </dl>
                </details>
              </Show>
              <Show when={action.error}><span class="hint">{action.error}</span></Show>
              <span class="muted">{STATUS[action.status] || "Not accepted"}</span>
            </li>
          )}</For>
        </ul>
      </Show>
    </div>
  );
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

type Navigate = Pick<Nav, "go" | "task" | "page">;

// Edits of a card's proposals still on their way to the server; accepting
// waits for them so it applies what the user typed.
type Saving = Set<Promise<boolean>>;

// A proposed task's title and due date, editable while it waits.
function TaskFields(props: { store: Store; action: AiAction; saving: Saving }) {
  const store = useStore(props.store);
  const task = () => pendingTask(props.action);
  const [dating, setDating] = createSignal(false);
  const save = (patch: Record<string, unknown>) => {
    const saved = props.store.ai.edit(props.action, { ...props.action.arguments, ...patch });
    props.saving.add(saved);
    saved.finally(() => props.saving.delete(saved));
  };
  const rename = (value: string) => {
    const title = value.trim();
    if (title && title !== task().title) save({ title });
  };
  const due = () => task().due_on;
  return (
    <>
      <SquareCheckBig size={14} class="ai-kind" aria-hidden="true" />
      <input
        class="ai-title"
        aria-label="Title"
        value={task().title}
        size={Math.max(4, Math.min(task().title.length, 48))}
        onChange={(e) => rename(e.currentTarget.value)}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
      />
      <Show when={task().scheduled_at} fallback={
        <Show when={dating()} fallback={
          <button type="button" class="ai-due" classList={{ empty: !due() }} onClick={() => setDating(true)}>
            {due() ? fmtDay(due()!, todayDate(store())) : "add date"}
          </button>
        }>
          <input
            type="date"
            class="ai-date"
            aria-label="Due date"
            value={due() || ""}
            ref={(el) => queueMicrotask(() => el.focus())}
            onChange={(e) => { save({ due_on: e.currentTarget.value || null }); setDating(false); }}
            onBlur={() => setDating(false)}
          />
        </Show>
      }>
        {(at) => <span class="ai-due">{fmtDay(isoDate(parseTime(at())!), todayDate(store()))} {fmtTime(at(), store().timeFormat)}</span>}
      </Show>
    </>
  );
}

// One change, one line: what it does, which finds it on screen, then its
// buttons right after it. A new task's title and date edit in place. The
// arguments open beneath it when asked for. Under a group head the name is
// enough; alone, the row needs the verb too.
function Item(props: { store: Store; nav: Navigate; action: AiAction; alone?: boolean; saving: Saving }) {
  const store = useStore(props.store);
  const action = () => store().ai.latest(props.action);
  const [details, setDetails] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const editable = () => action().tool === "tasks_create" && action().status === "proposed";
  const show = () => {
    const a = action();
    if (revealOnScreen(a)) return;
    const place = placeOf(props.store, a);
    if (!place) return setDetails(!details());
    if (place.task) props.nav.task(place.task);
    else if (place.page) props.nav.page(place.page);
    else if (place.path) props.nav.go(place.path);
    setTimeout(() => revealOnScreen(a), 150);
  };
  const decide = async (verb: Verb) => {
    if (busy()) return;
    setBusy(true);
    await Promise.all(props.saving);
    await props.store.ai.decide(action(), verb);
    setBusy(false);
  };
  return (
    <li class="ai-item" data-status={action().status} {...marks(action())}>
      <Show when={editable()} fallback={
        <button type="button" class="name" title={action().summary} onClick={show}>{props.alone ? action().summary : itemLabel(action())}</button>
      }>
        <TaskFields store={props.store} action={action()} saving={props.saving} />
      </Show>
      <Show when={action().error}><span class="err" title={action().error!}>{action().error}</span></Show>
      <Show when={STATUS[action().status]}><span class="state">{action().status === "applied" ? capitalized(pastOf(action())) : STATUS[action().status]}</span></Show>
      <Show when={!editable() && Object.keys(action().arguments || {}).length}>
        <button type="button" class="ai-more" aria-expanded={details() || (action().remote && action().status === "proposed") ? "true" : "false"} aria-label="Details" title={action().remote ? `Sent to ${action().server}` : "Details"} onClick={() => setDetails(!details())}><ChevronRight size={14} class="chev" /></button>
      </Show>
      <span class="ai-decide">
        <Show when={action().status === "proposed"} fallback={
          <Show when={action().status === "applied" && action().undoable}>
            <button type="button" class="ai-act" disabled={busy()} onClick={() => decide("undo")}>Undo</button>
          </Show>
        }>
          <button type="button" class="ai-act primary" disabled={busy()} onClick={() => decide("apply")}>{acceptVerb(action())}</button>
          <button type="button" class="ai-act" disabled={busy()} onClick={() => decide("reject")}>Skip</button>
        </Show>
      </span>
      <Show when={details() || (action().remote && action().status === "proposed")}>
        <dl class="ai-args">
          <For each={Object.entries(action().arguments)}>{([key, value]) => (
            <><dt>{key}</dt><dd>{typeof value === "string" ? value : JSON.stringify(value, null, 2)}</dd></>
          )}</For>
        </dl>
      </Show>
    </li>
  );
}

const capitalized = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// The word on a card's accept-all button: "Add all" when every change adds.
function allVerb(actions: AiAction[]) {
  const verbs = new Set(actions.map(acceptVerb));
  return `${verbs.size === 1 ? [...verbs][0] : "Accept"} all`;
}

// A run's changes as one card: "Add 3 tasks" with Add all and Skip all,
// then one line per change. Accepted ones fold into "6 added · Undo all".
function GroupRow(props: { store: Store; nav: Navigate; group: Group; route: () => string }) {
  const store = useStore(props.store);
  const actions = () => props.group.actions.map((a) => store().ai.latest(a));
  const proposed = () => actions().filter((a) => a.status === "proposed");
  const applied = () => actions().filter((a) => a.status === "applied");
  const undoable = () => applied().filter((a) => a.undoable);
  const running = () => !!store().ai.bulks.get(props.group.key)?.running;
  // Where the screen already shows every waiting change in place, if it
  // does; the group then folds to one line, since the rows are right there.
  const [shownIn, setShownIn] = createSignal<string | null>(null);
  createEffect(on([props.route, proposed], ([, waiting]) => {
    const frame = requestAnimationFrame(() => {
      const content = document.querySelector(".content");
      const all = !!content && waiting.length > 0 && waiting.every((a) => content.querySelector(`[data-ai-action="${a.id}"]`));
      setShownIn(all ? content!.querySelector("h1")?.textContent?.trim() || "this screen" : null);
    });
    onCleanup(() => cancelAnimationFrame(frame));
  }));
  const [chosen, setChosen] = createSignal<boolean | null>(null);
  const open = () => chosen() ?? (props.group.actions.length <= 3 && !shownIn());
  const setOpen = (next: boolean) => setChosen(next);
  const visible = () => actions().filter((a) => a.status !== "applied" || open());
  const saving: Saving = new Set();
  const bulk = async (list: () => AiAction[], verb: Verb) => {
    await Promise.all(saving);
    props.store.ai.bulk(props.group.key, list(), verb);
  };
  return (
    <div class="ai-group" data-settled={proposed().length ? undefined : ""} {...(props.group.actions.length === 1 ? marks(actions()[0]) : {})}>
      <Show when={props.group.actions.length > 1}>
        <div class="ai-group-head">
          <button type="button" class="toggle" aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(!open())}>
            <ChevronRight size={12} class="chev" /><span class="label" title={props.group.label}>{props.group.label}</span>
            <Show when={shownIn()}>{(where) => <span class="where">· shown in {where()}</span>}</Show>
          </button>
          <BulkStatus store={props.store} bulkKey={props.group.key} />
          <Show when={!running() && proposed().length}>
            <span class="ai-decide">
              <button type="button" class="ai-act primary" onClick={() => bulk(proposed, "apply")}>{allVerb(proposed())}</button>
              <button type="button" class="ai-act" onClick={() => bulk(proposed, "reject")}>Skip all</button>
            </span>
          </Show>
        </div>
      </Show>
      <Show when={applied().length && props.group.actions.length > 1}>
        <div class="ai-applied">
          <span>{applied().length} {pastOfAll(applied())}</span>
          <Show when={!running() && undoable().length}>
            <button type="button" class="ai-act" onClick={() => bulk(undoable, "undo")}>Undo all</button>
          </Show>
        </div>
      </Show>
      <Show when={open() || props.group.actions.length === 1}>
        <ul class="ai-items">
          <For each={visible()}>{(a) => <Item store={props.store} nav={props.nav} action={a} alone={props.group.actions.length === 1} saving={saving} />}</For>
        </ul>
      </Show>
    </div>
  );
}

const REPLY_LINES = 3;

// The reply as plain text, cut to its first lines until asked for more.
// Beside changes that list themselves, it is cut to two lines, since the
// model sometimes restates them anyway.
const BRIEF_CHARS = 90;
function Reply(props: { text: string; brief?: boolean }) {
  const [all, setAll] = createSignal(false);
  const lines = () => props.text.trim().split("\n");
  const long = () => (props.brief ? props.text.trim().length > BRIEF_CHARS : lines().length > REPLY_LINES || props.text.length > 280);
  const shown = () => (all() || !long() || props.brief ? props.text.trim() : lines().slice(0, REPLY_LINES).join("\n").slice(0, 280) + "…");
  return (
    <div class="ai-reply" classList={{ brief: props.brief && long() && !all() }}>
      <Show when={props.brief} fallback={shown()}><span class="text">{shown()}</span></Show>
      <Show when={long()}><button type="button" class="ai-link" onClick={() => setAll(!all())}>{all() ? "Less" : "More"}</button></Show>
    </div>
  );
}

type RecordsBlock = Extract<AiBlock, { type: "records" }>;
type QuestionBlock = Extract<AiBlock, { type: "question" }>;
const RECORD_ICONS = { task: SquareCheckBig, event: CalendarDays, note: FileText };

// When a record is: "tomorrow 09:00", or a due date's day.
function whenOf(item: AiRecordItem, today: string, timeFormat?: string) {
  if (!item.when) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(item.when)) return fmtDay(item.when, today);
  const at = parseTime(item.when);
  if (!at) return "";
  const day = fmtDay(isoDate(at), today);
  return item.all_day ? day : `${day} ${fmtTime(item.when, timeFormat)}`;
}

// Records the assistant looked up, under a heading such as "Next week".
// Tasks and events are rows with their time; notes are chips. Each opens
// its record. Titles follow the record as it is now when this device has it.
function Records(props: { store: Store; nav: Navigate; block: RecordsBlock }) {
  const store = useStore(props.store);
  const notes = () => props.block.items.length > 0 && props.block.items.every((i) => i.kind === "note");
  const titleOf = (item: AiRecordItem) =>
    (item.kind === "task" ? store().tasks.get(item.id)?.title : item.kind === "note" ? store().pages.get(item.id)?.title : null)
    || item.title || "Untitled";
  const open = (item: AiRecordItem) => {
    if (item.kind === "task") props.nav.task(item.id);
    else if (item.kind === "note") props.nav.page(item.id);
    else props.nav.go("calendar");
  };
  return (
    <div class="ai-records" classList={{ chips: notes() }} role="group" aria-label={props.block.title || undefined}>
      <Show when={props.block.title}><div class="ai-records-title">{props.block.title}</div></Show>
      <Show when={props.block.items.length} fallback={<p class="ai-records-empty">{props.block.empty || "Nothing found"}</p>}>
        <ul>
          <For each={props.block.items}>{(item) => {
            const Icon = RECORD_ICONS[item.kind] || FileText;
            const done = () => item.kind === "task" && (store().tasks.get(item.id)?.status ?? item.status) === "done";
            return (
              <li>
                <button type="button" class="ai-ref" classList={{ done: done() }} data-ref={`${item.kind === "note" ? "page" : item.kind}:${item.id}`} onClick={() => open(item)}>
                  <Icon size={14} class="ref-icon" aria-hidden="true" />
                  <span class="t">{titleOf(item)}</span>
                  <Show when={whenOf(item, todayDate(store()), store().timeFormat)}>{(when) => <span class="when">{when()}</span>}</Show>
                </button>
              </li>
            );
          }}</For>
        </ul>
      </Show>
    </div>
  );
}

// A run's answer in the order the server gives: the reply, record lists,
// its proposed changes as one card, then the next steps it offers, which
// show only under the latest answer. A run from before answers had blocks
// shows its reply and changes. A block type this client does not know
// shows its text, if it has any.
export function Answer(props: { store: Store; nav: Navigate; route: () => string; run: AiRun; latest: boolean; send: (text: string) => void; other: () => void; brief?: boolean }) {
  const blocks = (): AiBlock[] => {
    const run = props.run;
    let list: AiBlock[] = run.blocks?.length ? [...run.blocks] : run.reply ? [{ type: "text", text: run.reply }] : [];
    if (!run.blocks?.length && run.question) {
      const asked = run.question.text;
      list = list.map((b) => (b.type === "text" && b.text.endsWith(asked) ? { ...b, text: b.text.slice(0, -asked.length).trim() } : b));
      list.push({ type: "question", ...run.question });
    }
    if (run.actions.length && !list.some((b) => b.type === "proposals")) {
      const at = list.findIndex((b) => b.type === "actions");
      list.splice(at < 0 ? list.length : at, 0, { type: "proposals" });
    }
    return list;
  };
  return (
    <Index each={blocks()}>{(block) => (
      <Switch fallback={
        <Show when={typeof (block() as { text?: unknown }).text === "string" && (block() as { text: string }).text}>{(text) => <Reply text={text()} brief={!!props.brief && props.run.actions.length > 0} />}</Show>
      }>
        <Match when={block().type === "text" && (block() as { text: string }).text}>{(text) => <Reply text={text()} brief={!!props.brief && props.run.actions.length > 0} />}</Match>
        <Match when={block().type === "records" && (block() as RecordsBlock)}>{(b) => <Records store={props.store} nav={props.nav} block={b()} />}</Match>
        <Match when={block().type === "journal" && (block() as { text: string }).text}>{(text) => (
          <p class="ai-journal" title={text()}>Added to today's note: {text()}</p>
        )}</Match>
        <Match when={block().type === "proposals"}>
          <Index each={groupActions(props.run)}>{(group) => <GroupRow store={props.store} nav={props.nav} group={group()} route={props.route} />}</Index>
        </Match>
        <Match when={block().type === "question" && (block() as QuestionBlock)}>{(q) => (
          <div class="ai-question">
            <p>{q().text}</p>
            <Show when={props.latest}>
              <div class="ai-next" role="group" aria-label={q().text}>
                <For each={q().options}>{(option) => <button type="button" class="ai-chip" onClick={() => props.send(option)}>{option}</button>}</For>
                <button type="button" class="ai-chip other" onClick={props.other}>Other</button>
              </div>
            </Show>
          </div>
        )}</Match>
        <Match when={block().type === "actions"}>
          <Show when={props.latest}>
            <div class="ai-next" role="group" aria-label="Next steps">
              <For each={(block() as Extract<AiBlock, { type: "actions" }>).items}>{(item) => (
                <button type="button" class="ai-chip" title={item.prompt !== item.label ? item.prompt : undefined} onClick={() => props.send(item.prompt)}>{item.label}</button>
              )}</For>
            </div>
          </Show>
        </Match>
      </Switch>
    )}</Index>
  );
}

// The AI bar, docked under the screen rather than over it: the screen stays
// usable while a run works and while its changes wait. Each message after
// the first replies to the one before. Escape folds it to the count in the
// status bar; changes keep showing on the screens they change.
// `thread` keeps the bar on one thread, such as a card opened in full;
// without it the bar follows the active one.
// Messages waiting for the run before them to end.
export function QueuedList(props: { store: Store; thread: Thread }) {
  const store = useStore(props.store);
  return (
    <For each={(store(), [...props.thread.queued])}>{(q) => (
      <div class="ai-queued">
        <p class="ai-prompt" title={q.prompt}>{q.prompt}</p>
        <span class="muted">Queued</span>
        <button type="button" class="ai-link" aria-label={`Remove “${q.prompt}” from the queue`} onClick={() => props.store.ai.unqueue(props.thread.id, q.id)}>Remove</button>
      </div>
    )}</For>
  );
}

export function AiBar(props: { store: Store; nav: Pick<Nav, "go" | "task" | "page">; route: () => string; onClose: () => void; register?: (focus: () => void) => void; thread?: string }) {
  const store = useStore(props.store);
  const ai = () => (store(), props.store.ai.find(props.thread) || props.store.ai.thread);
  const [prompt, setPrompt] = createSignal("");
  const [context, setContext] = createSignal<AiContext>(collectContext(props.route(), true));
  let input!: HTMLTextAreaElement;
  let thread: HTMLDivElement | undefined;
  let bar!: HTMLElement;

  // What is selected on the screen, as it changes. Selecting inside the bar
  // keeps what was there before.
  const track = () => {
    if (bar?.contains(document.activeElement)) return;
    setContext(collectContext(props.route(), true));
  };
  document.addEventListener("selectionchange", track);
  document.addEventListener("focusin", track);
  createEffect(on(props.route, track, { defer: true }));
  onCleanup(() => {
    document.removeEventListener("selectionchange", track);
    document.removeEventListener("focusin", track);
  });

  const runs = () => ai().runs;
  const reveal = () => queueMicrotask(() => { if (thread) thread.scrollTop = thread.scrollHeight; });
  createEffect(on(() => runs().length + ai().queued.length, reveal));

  // A typed message clears the input once sent; a button's leaves what is
  // typed there.
  async function send(text: string, typed = false) {
    text = text.trim();
    if (!text) return;
    if (await props.store.ai.ask(text, context(), ai().id) && typed) setPrompt("");
    if (!typed) input.focus();
  }
  const last = () => runs().at(-1);
  const question = () => (!ai().busy && last()?.status === "done" ? last()!.question : null);

  function keydown(e: KeyboardEvent) {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.target === input) {
      e.preventDefault();
      send(prompt(), true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
    }
  }
  props.register?.(() => input?.focus());

  return (
    <section class="ai-bar" data-ai-ui aria-label="Ask AI" ref={bar} onKeyDown={keydown}>
      <Show when={runs().length || ai().queued.length}>
        <div class="ai-thread" ref={thread}>
          <For each={runs()}>{(run) => (
            <div class="ai-run">
              <p class="ai-prompt" title={run.prompt}>{run.prompt}</p>
              <Answer store={props.store} nav={props.nav} route={props.route} run={run} latest={run === last() && run.status === "done" && !ai().busy} send={send} other={() => input.focus()} />
              <Show when={run.status === "failed" && run.error}><p class="ai-error" role="alert">{run.error}</p></Show>
            </div>
          )}</For>
          <QueuedList store={props.store} thread={ai()} />
        </div>
      </Show>
      <textarea
        rows={1}
        placeholder={ai().busy ? "Queue a message" : runs().length ? (question() ? "Or type an answer" : "Reply") : "Ask, or describe a change"}
        aria-label="Ask AI"
        value={prompt()}
        aria-busy={ai().busy ? "true" : undefined}
        onInput={(e) => setPrompt(e.currentTarget.value)}
        ref={(el) => { input = el; queueMicrotask(() => el.focus()); }}
      />
      <div class="ai-context">
        <span class="with" title={describe(context())}>{describe(context()) ? `With ${describe(context())}` : "No selection"}</span>
        <Show when={ai().busy}><span class="ai-busy">Working…</span></Show>
        <Show when={runs().length && !ai().busy}><button type="button" class="ai-link" onClick={() => { props.store.ai.restart(ai().id); input.focus(); }}>New conversation</button></Show>
        <button type="button" class="ai-link" title="Every past conversation" onClick={() => props.nav.go("settings/ai")}>History</button>
        <button type="button" class="ai-link" title="Hide (Esc)" onClick={props.onClose}>Hide</button>
      </div>
      <Show when={ai().error}><p class="ai-error" role="alert">{ai().error}</p></Show>
    </section>
  );
}

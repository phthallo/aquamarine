import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import { ChevronRight } from "lucide-solid";
import type { Store } from "../store";
import type { AiAction, AiContext, AiRun } from "../types";
import type { Nav } from "./shell";
import { useStore } from "../solid";
import { render } from "../markdown";
import { isoDate, parseTime } from "../format";
import { groupActions, itemLabel, pastOf, pendingTask, targetOf, type Group } from "../ai_session";
import { BulkStatus, Decide, marks, revealOnScreen } from "./ai_inline";
import { todayDate } from "./tasks";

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

function describe(context: AiContext) {
  const count = (n: number | undefined, one: string) => (n ? `${n} ${one}${n === 1 ? "" : "s"}` : null);
  return [
    context.selection ? "selected text" : null,
    context.page_id ? "this page" : null,
    count(context.task_ids?.length, "task"),
    count(context.event_ids?.length, "event"),
    count(context.page_ids?.length, "page")
  ].filter(Boolean).join(", ");
}

const STATUS: Record<AiAction["status"], string> = { proposed: "", applied: "Done", rejected: "Skipped", failed: "Failed", undone: "Undone" };

// One message of a past conversation: what the user asked, the reply, and
// what became of the changes it proposed.
export function AiRunView(props: { run: AiRun }) {
  return (
    <div class="ai-run">
      <p class="ai-prompt">{props.run.prompt}</p>
      <Show when={props.run.reply}>{(reply) => <div class="ai-reply prose" innerHTML={render(reply())} />}</Show>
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

// One change, one line: its name, which finds it on screen, and accept,
// skip or undo. The arguments open beneath it when asked for.
// Under a group head the name is enough; alone, the row needs the verb too.
function Item(props: { store: Store; nav: Pick<Nav, "go" | "task" | "page">; action: AiAction; alone?: boolean }) {
  const store = useStore(props.store);
  const action = () => store().ai.latest(props.action);
  const [details, setDetails] = createSignal(false);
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
  return (
    <li class="ai-item" data-status={action().status} {...marks(action())}>
      <button type="button" class="name" title={action().summary} onClick={show}>{props.alone ? action().summary : itemLabel(action())}</button>
      <Show when={action().error}><span class="err" title={action().error!}>{action().error}</span></Show>
      <Show when={STATUS[action().status]}><span class="state">{STATUS[action().status]}</span></Show>
      <Show when={Object.keys(action().arguments || {}).length}>
        <button type="button" class="ai-more" aria-expanded={details() || (action().remote && action().status === "proposed") ? "true" : "false"} aria-label="Details" title={action().remote ? `Sent to ${action().server}` : "Details"} onClick={() => setDetails(!details())}><ChevronRight size={14} class="chev" /></button>
      </Show>
      <Decide store={props.store} action={action()} icons />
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

// A run's changes of one kind, "Add 8 people", as one row with Accept all
// and Skip all. It opens to one line per change. Accepted ones fold into
// "6 added · Undo all".
function GroupRow(props: { store: Store; nav: Pick<Nav, "go" | "task" | "page">; group: Group; route: () => string }) {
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
  const bulk = (list: AiAction[], verb: "apply" | "reject" | "undo") => props.store.ai.bulk(props.group.key, list, verb);
  return (
    <div class="ai-group" {...(props.group.actions.length === 1 ? marks(actions()[0]) : {})}>
      <Show when={props.group.actions.length > 1}>
        <div class="ai-group-head">
          <button type="button" class="toggle" aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(!open())}>
            <ChevronRight size={12} class="chev" /><span class="label" title={props.group.label}>{props.group.label}</span>
            <Show when={shownIn()}>{(where) => <span class="where">· shown in {where()}</span>}</Show>
          </button>
          <BulkStatus store={props.store} bulkKey={props.group.key} />
          <Show when={!running() && proposed().length}>
            <span class="ai-decide">
              <button type="button" class="ai-act accept" onClick={() => bulk(proposed(), "apply")}>Accept all</button>
              <button type="button" class="ai-act" onClick={() => bulk(proposed(), "reject")}>Skip all</button>
            </span>
          </Show>
        </div>
      </Show>
      <Show when={applied().length && props.group.actions.length > 1}>
        <div class="ai-applied">
          <span>{applied().length} {pastOf(applied()[0])}</span>
          <Show when={!running() && undoable().length}>
            <button type="button" class="ai-act" onClick={() => bulk(undoable(), "undo")}>Undo all</button>
          </Show>
        </div>
      </Show>
      <Show when={open() || props.group.actions.length === 1}>
        <ul class="ai-items">
          <For each={visible()}>{(a) => <Item store={props.store} nav={props.nav} action={a} alone={props.group.actions.length === 1} />}</For>
        </ul>
      </Show>
    </div>
  );
}

const REPLY_LINES = 3;

// The reply as plain text, cut to its first lines until asked for more.
function Reply(props: { text: string }) {
  const [all, setAll] = createSignal(false);
  const lines = () => props.text.trim().split("\n");
  const long = () => lines().length > REPLY_LINES || props.text.length > 280;
  const shown = () => (all() || !long() ? props.text.trim() : lines().slice(0, REPLY_LINES).join("\n").slice(0, 280) + "…");
  return (
    <div class="ai-reply">
      {shown()}
      <Show when={long()}><button type="button" class="ai-link" onClick={() => setAll(!all())}>{all() ? "Less" : "More"}</button></Show>
    </div>
  );
}

// The AI bar, docked under the screen rather than over it: the screen stays
// usable while a run works and while its changes wait. Each message after
// the first replies to the one before. Escape folds it to the count in the
// status bar; changes keep showing on the screens they change.
export function AiBar(props: { store: Store; nav: Pick<Nav, "go" | "task" | "page">; route: () => string; onClose: () => void; register?: (focus: () => void) => void }) {
  const store = useStore(props.store);
  const ai = () => store().ai;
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
  createEffect(on(() => runs().length, reveal));

  async function send(text: string) {
    text = text.trim();
    if (!text || ai().busy) return;
    if (await props.store.ai.ask(text, context())) setPrompt("");
  }
  const last = () => runs().at(-1);
  const question = () => (!ai().busy && last()?.status === "done" ? last()!.question : null);

  function keydown(e: KeyboardEvent) {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.target === input) {
      e.preventDefault();
      send(prompt());
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
    }
  }
  props.register?.(() => input?.focus());

  return (
    <section class="ai-bar" aria-label="Ask AI" ref={bar} onKeyDown={keydown}>
      <Show when={runs().length}>
        <div class="ai-thread" ref={thread}>
          <For each={runs()}>{(run) => (
            <div class="ai-run">
              <p class="ai-prompt" title={run.prompt}>{run.prompt}</p>
              <Show when={run.reply}>{(reply) => <Reply text={reply()} />}</Show>
              <Show when={run.status === "failed" && run.error}><p class="ai-error" role="alert">{run.error}</p></Show>
              <For each={groupActions(run)}>{(group) => <GroupRow store={props.store} nav={props.nav} group={group} route={props.route} />}</For>
            </div>
          )}</For>
          <Show when={question()?.options.length}>
            <div class="ai-options" role="group" aria-label={question()!.text}>
              <For each={question()!.options}>{(option) => <button type="button" class="ai-act" onClick={() => send(option)}>{option}</button>}</For>
            </div>
          </Show>
        </div>
      </Show>
      <textarea
        rows={1}
        placeholder={runs().length ? (question() ? "Or type an answer" : "Reply") : "Ask, or describe a change"}
        aria-label="Ask AI"
        value={prompt()}
        // Read-only rather than disabled, so focus and Escape stay in the bar.
        readOnly={ai().busy}
        aria-busy={ai().busy ? "true" : undefined}
        onInput={(e) => setPrompt(e.currentTarget.value)}
        ref={(el) => { input = el; queueMicrotask(() => el.focus()); }}
      />
      <div class="ai-context">
        <span class="with" title={describe(context())}>{describe(context()) ? `With ${describe(context())}` : "No selection"}</span>
        <Show when={ai().busy}><span class="ai-busy">Working…</span></Show>
        <Show when={runs().length && !ai().busy}><button type="button" class="ai-link" onClick={() => { props.store.ai.restart(); input.focus(); }}>New conversation</button></Show>
        <button type="button" class="ai-link" title="Hide (Esc)" onClick={props.onClose}>Hide</button>
      </div>
      <Show when={ai().error}><p class="ai-error" role="alert">{ai().error}</p></Show>
    </section>
  );
}

import { createEffect, createMemo, createSignal, ErrorBoundary, For, Index, lazy, Match, on, onCleanup, Show, Suspense, Switch, type JSX } from "solid-js";
import { ChevronRight, GripVertical, SquareCheckBig } from "lucide-solid";
import { draggable } from "../dnd";
import { canvasFor } from "../canvas/hub";
import { answerCardText } from "../canvas/ai";
import type { Store } from "../store";
import type { AiAction, AiBlock, AiContext, AiRun } from "../types";
import type { Nav } from "./shell";
import { timePassed } from "../event_times";
import { workflowRequestQuery } from "../composer_readings";
import { useStore } from "../solid";
import { render } from "../markdown_render";
import { proseDates } from "../note_dates";
import { fmtDay, noteTitle } from "../format";
import { answeredText, blocksOf, doneLabel, groupActions, groupLabel, isDraftAction, isSentNotification, makesView, pastOf, pastOfAll, pendingTask, rowLabel, sentText, summaryText, type Group, type Thread, type Verb } from "../ai_session";
import { changeText, doneWords } from "../done_words";
import { BulkStatus, marks, showChange } from "./ai_inline";
import { createPlace, PAST, PlaceProvider, questionKey, TALK } from "../one_place";
import { Leads, QuestionLead } from "../one_place_links";
import { keepQuestion } from "../needs_talk";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { Decide, TimePassed } from "~/ui/proposal-row";
import { bulkWithUndo, heldReason, ProposalRow } from "~/ui/proposal-item";
import { ChangeSet } from "~/ui/change-set";
import { NARROW, useMedia } from "~/ui/responsive";
import { todayOf } from "../needs";
import { saysDay, type RefKey } from "../ai_refs";
import { placedViews } from "../extensions/placed";
import { ActionArgs, askedLine, hasDetails, isTask, taskText } from "./ai_args";
import { changeDetail } from "../change_detail";
import { ownTitle, ownAsk } from "../own_changes";
import { OwnDone } from "./own_change";
import { type CoveredBlock, CoveredLine } from "./covered_line";
import { openNote, Records, repeatedNames, Reply, savedWhen } from "./ai_records";
import { taskSheet } from "./tasks";
import { RunFailure } from "./run_failure";
import { Chip } from "~/ui/chip";
import type { AsksAgain } from "./ai_sign_in";
import "../styles/related.css";

const SignIn = lazy(() => import("./ai_sign_in").then((m) => ({ default: m.SignIn })));
const OwnResult = lazy(() => import("./own_result").then((m) => ({ default: m.OwnResult })));
const RunDrafts = lazy(() => import("./run_drafts").then((m) => ({ default: m.RunDrafts })));
const ViewProposal = lazy(() => import("./view_proposal"));
const ViewPreview = lazy(() => import("./view_proposal").then((m) => ({ default: m.ViewPreview })));
const waitingView = (action: AiAction) => action.status === "proposed" && makesView(action);
const PictureLinks = lazy(() => import("./picture_links").then((m) => ({ default: m.PictureLinks })));
const SuggestedTask = lazy(() => import("./browser_task").then((m) => ({ default: m.SuggestedTask })));

type DrawingBlock = Extract<AiBlock, { type: "drawing" }>;

// Its code loads with the first drawing. When it can't, Try again loads it anew.
function Drawn(props: { store?: Store | undefined; nav?: Pick<Nav, "page">; route?: () => string; block: DrawingBlock }) {
  return (
    <ErrorBoundary fallback={(_, again) => <p class="muted">This drawing stopped working. <Button variant="link" size="sm" onClick={again}>Try again</Button></p>}>
      {(() => {
        const Drawing = lazy(() => import("./drawing").then((m) => ({ default: m.Drawing })));
        return <Suspense><Drawing store={props.store} nav={props.nav} route={props.route} block={props.block} /></Suspense>;
      })()}
    </ErrorBoundary>
  );
}

// A sheet, whose code loads with the first one (answer_sheet.tsx).
function Plan(props: { store: Store; nav?: Pick<Nav, "go">; run: AiRun; past?: boolean }) {
  return (
    <ErrorBoundary fallback={(_, again) => <p class="muted">This sheet stopped working. <Button variant="link" size="sm" onClick={again}>Try again</Button></p>}>
      {(() => {
        const Sheet = lazy(() => import("./answer_sheet").then((m) => ({ default: m.Sheet })));
        return <Suspense><Sheet store={props.store} nav={props.nav} run={props.run} past={props.past} /></Suspense>;
      })()}
    </ErrorBoundary>
  );
}

// The sheet that this answer changed, or that its message was to, shows under the
// message it was made for, or here while that is folded away. A changed one is
// asked for again, as it was drawn before.
function PlanChanged(props: { store: Store; nav: Pick<Nav, "go">; run: string; changed: boolean; hidden: AiRun[] | undefined }) {
  createEffect(() => { if (props.changed) void import("../answer_sheet").then((m) => m.refetch(props.store, props.run)).catch(() => {}); });
  return <Show when={props.hidden?.find((run) => run.id === props.run)}>{(run) => <Plan store={props.store} nav={props.nav} run={run()} />}</Show>;
}

const count = (n: number | undefined, one: string) => (n ? `${n} ${one}${n === 1 ? "" : "s"}` : null);
const LIST_NAMES: [RefKey, string][] = [["task_ids", "task"], ["event_ids", "event"], ["page_ids", "note"], ["project_ids", "project"], ["days", "day"], ["records", "record"]];

export function describe(context: AiContext) {
  return [
    context.selection ? "selected text" : null,
    context.page_id ? "this note" : null,
    ...LIST_NAMES.map(([key, one]) => count(context[key]?.length, one))
  ].filter(Boolean).join(", ");
}

// What a message can carry from the screen; each can be switched off
// before it is sent.
export type ContextPart = "selection" | "page_id" | RefKey;
const PARTS: ContextPart[] = ["selection", "page_id", ...LIST_NAMES.map(([key]) => key)];

function partLabel(part: ContextPart, context: AiContext, store: Store): string | null {
  switch (part) {
    case "selection": {
      const lines = context.selection?.split("\n").filter((l) => l.trim()).length ?? 0;
      return !lines ? null : lines > 1 ? `Selection: ${lines} lines` : `Selection: “${context.selection!.trim()}”`;
    }
    case "page_id": return context.page_id ? `Note: ${noteTitle(store.pages.get(store.serverId(context.page_id)))}` : null;
    default: return count(context[part]?.length, LIST_NAMES.find(([key]) => key === part)![1]);
  }
}

// What the next message sends from the screen, as chips that switch each
// part off or back on.
export function ContextChips(props: { store: Store; context: AiContext; off: ReadonlySet<ContextPart>; toggle: (part: ContextPart) => void }) {
  const store = useStore(props.store);
  // One chip for each thing: a day's own words go with the day.
  const parts = () => PARTS.flatMap((part) => {
    if (part === "selection" && saysDay(props.context)) return [];
    const label = partLabel(part, props.context, store());
    return label ? [{ part, label }] : [];
  });
  // The row stays when empty: it holds the space before the bar's links.
  return (
    <div class="ai-chips" role="group" aria-label="Sent with the message">
      <For each={parts()}>{({ part, label }) => (
        <Chip class="ai-part" pressed={!props.off.has(part)} title={label} onClick={() => props.toggle(part)}>{label}</Chip>
      )}</For>
    </div>
  );
}

// The parts of the screen's context switched off for the next message.
export function useContextParts() {
  const [off, setOff] = createSignal<ReadonlySet<ContextPart>>(new Set());
  const toggle = (part: ContextPart) => {
    const next = new Set(off());
    if (!next.delete(part)) next.add(part);
    setOff(next);
  };
  return { off, toggle, reset: () => setOff(new Set<ContextPart>()) };
}

const STATUS: Record<AiAction["status"], string> = { proposed: "", applied: "Done", rejected: "Dismissed", failed: "Failed", undone: "Undone", replaced: "Replaced", tried: "" };

// The word beside a change's own words, none where those say that it is done.
export const stateOf = (action: AiAction) => (action.status !== "applied" ? STATUS[action.status] : doneWords(action) ? "" : capitalized(pastOf(action)));

// What became of a change in a past run. A write to an encrypted note that
// a device applies without asking says which side of that it is on.
function outcome(action: AiAction) {
  const held = heldReason(action);
  if (held) return held;
  if (isDraftAction(action)) return action.status === "proposed" ? "Draft" : STATUS[action.status];
  if (action.auto_apply && action.status === "proposed") return "Waiting for one of your devices";
  if (action.auto_apply && action.status === "applied") return "Added when you opened the app";
  if (action.status === "rejected" && askedLine(action)) return "Kept";
  // Its words say so.
  if (action.status === "applied" && doneWords(action)) return "";
  return STATUS[action.status];
}

function argsHeading(action: AiAction) {
  if (action.remote && !action.reply) {
    if (action.status === "proposed") return `Will be sent to ${action.server}`;
    if (action.status === "applied") return `Sent to ${action.server}`;
  }
  return "Details";
}

// One message of a past conversation: what the user asked, the reply, and
// what became of the changes it proposed. With `onUndo`, an applied change
// that can be undone gets an Undo button. With `store` alone, each change
// shows as the AI session now has it, with Accept, Dismiss and Undo. `when` is
// shown in place of the prompt, for a run nobody typed a prompt for.
// `detail`: a line after the reply, such as whose access a limited run had.
// `bare`: no heading and no "Stopped", for a run whose row already says both.
// `retry` and `workflow` as in `RunFailure`.
export function AiRunView(props: { run: AiRun; onUndo?: (action: AiAction) => void; store?: Store; when?: string; detail?: JSX.Element; bare?: boolean; retry?: (() => void) | undefined; workflow?: string }) {
  const session = props.store && !props.onUndo ? useStore(props.store) : undefined;
  const [el, setEl] = createSignal<HTMLElement>();
  const place = createPlace(PAST, el, () => (session ? props.run.actions.map((a) => session().ai.latest(a)).filter((a) => a.status === "proposed").map((a) => a.id) : []));
  return (
    <div class="ai-run" ref={setEl}>
      <PlaceProvider value={place}>
      <Show when={!props.bare}>
        <Show when={props.when} fallback={<p class="ai-prompt">{props.run.prompt}</p>}><p class="ai-run-when">{props.when}</p></Show>
      </Show>
      <Show when={props.run.pictures}>{(ids) => <Show when={props.store}>{(store) => <Suspense><PictureLinks store={store()} ids={ids()} /></Suspense>}</Show>}</Show>
      <Show when={props.run.reply}>{(reply) => <div class="ai-reply prose" innerHTML={render(reply(), { remoteImages: "drop", dates: true })} />}</Show>
      <Show when={props.run.blocks?.find((b): b is DrawingBlock => b.type === "drawing")}>{(b) => <Drawn store={props.store} block={b()} />}</Show>
      <Show when={props.store}>{(store) => {
        const nav: Navigate = { go: (path) => { location.hash = `#/${path}`; }, page: (id) => nav.go(`page/${id}`), task: (id) => taskSheet(store(), id) };
        return <For each={props.run.blocks}>{(b) => (
          <Switch>
            <Match when={b.type === "records" && !!(b.items.length || b.empty) && b}>{(b) => <Records store={store()} nav={nav} block={b()} />}</Match>
            <Match when={b.type === "sheet"}><Plan store={store()} nav={nav} run={props.run} past /></Match>
            <Match when={b.type === "answered" && b}>{(b) => <p class="muted">{answeredText(b())}</p>}</Match>
            <Match when={b.type === "sources" && !!(b.notes.length || b.web) && b}>{(b) => <Sources store={store()} nav={nav} block={b()} />}</Match>
          </Switch>
        )}</For>;
      }}</Show>
      <Show when={props.run.blocks?.find((b): b is CoveredBlock => b.type === "covered")?.text}>{(text) => <p class="muted">{text()}</p>}</Show>
      {props.detail}
      <Show when={props.run.status === "failed"}><RunFailure run={props.run} store={props.store} retry={props.retry} workflow={props.workflow} /></Show>
      <Show when={props.run.status === "cancelled" && !props.bare}><p class="muted">Stopped</p></Show>
      <Show when={props.run.actions.length}>
        <ul class="ai-actions">
          <For each={props.run.actions}>{(given) => {
            const action = () => session?.().ai.latest(given) ?? given;
            return (
              <li data-status={action().status}>
                <span class="summary">{changeText(action())}</span>
                <Show when={hasDetails(action(), props.store)}>
                  <details class="ai-args" open={(action().remote && !action().reply && action().status === "proposed") || !!ownAsk(action())}>
                    <summary>{argsHeading(action())}</summary>
                    <ActionArgs action={action()} store={props.store} />
                  </details>
                </Show>
                <Show when={action().error}><span class="hint">{action().error}</span></Show>
                <Show when={!props.onUndo && props.store} fallback={
                  <>
                    <span class="muted">{outcome(action()) || (action().status === "proposed" ? "Waiting" : action().status === "applied" ? "" : "Dismissed")}</span>
                    <Show when={props.onUndo && action().status === "applied" && action().undoable}>
                      <Button variant="ghost" size="sm" onClick={() => props.onUndo!(action())}>Undo</Button>
                    </Show>
                  </>
                }>{(store) => (
                  <>
                    <Show when={outcome(action())}>{(text) => <span class="muted">{text()}</span>}</Show>
                    <Decide store={store()} action={action()} />
                    <TimePassed store={store()} action={action()} />
                  </>
                )}</Show>
              </li>
            );
          }}</For>
        </ul>
      </Show>
      </PlaceProvider>
    </div>
  );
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
      <SquareCheckBig size={16} class="ai-kind" aria-hidden="true" />
      {/* data-value is a hidden copy of the title that sizes the field, so a
          long title wraps instead of being cut off (ai.css). */}
      <span class="ai-title" data-value={task().title}>
        <textarea
          aria-label="Title"
          rows={1}
          value={task().title}
          onInput={(e) => {
            const flat = e.currentTarget.value.replace(/\s*[\r\n]+\s*/g, " ");
            if (flat !== e.currentTarget.value) e.currentTarget.value = flat;
            e.currentTarget.parentElement!.dataset.value = flat;
          }}
          onChange={(e) => rename(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
        />
      </span>
      <Show when={task().scheduled_at} fallback={
        <Show when={dating()} fallback={
          <button type="button" class="ai-due" classList={{ empty: !due() }} onClick={() => setDating(true)}>
            {due() ? `due ${fmtDay(due()!, todayOf(store()))}` : "add date"}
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
        {(at) => <span class="ai-due">{changeDetail(store(), { ...props.action, arguments: { scheduled_at: at() } })}</span>}
      </Show>
    </>
  );
}

// A question that comes in shows from its first line, under the card's head.
// Its buttons stay at the card's end.
function showAsk(el: HTMLElement) {
  queueMicrotask(() => {
    const box = el.closest(".ai-answer, .ai-card-body");
    if (box) box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - (box.querySelector<HTMLElement>(".ai-answer-head")?.offsetHeight ?? 0);
  });
}

// One change, one line: what it does, which finds it on screen, then its
// buttons right after it. A new task's title and date edit in place. Under
// that, its day, time and changed fields, so nothing is accepted unseen; the
// other arguments open beneath when asked for. Under a group head the name is
// enough; alone, the row needs the verb too. `detail` tells apart rows with
// the same name; `icons` fits the buttons into a narrow card;
// `headSaysDone` leaves out "Added" when the group head already says it. A
// change whose words say that it is done (done_words.ts) has no state.
function Item(props: { store: Store; nav: Navigate; action: AiAction; alone?: boolean; saving: Saving; detail?: string | undefined; icons?: boolean; headSaysDone?: boolean; tick?: JSX.Element | null }) {
  const store = useStore(props.store);
  const action = () => store().ai.latest(props.action);
  const [details, setDetails] = createSignal(false);
  const editable = () => action().tool === "tasks_create" && action().status === "proposed";
  const done = () => (action().status === "applied" ? doneWords(action()) : null);
  // A collection made or changed shows with its first records, and one that
  // asks says what goes above its buttons.
  const collection = () => (action().status === "applied" ? action().collection : undefined);
  const asks = () => ownAsk(action());
  const waitsToSend = () => action().remote && action().status === "proposed";
  // An editable task shows its time, else its due date, in its own field.
  const sets = () => changeDetail(store(), action(), editable() ? [action().arguments.scheduled_at ? "scheduled_at" : "due_on"] : []);
  // The line under a task's name already holds what its details would, but
  // for its notes.
  const folds = () => !collection() && !asks() && (isTask(action()) ? !!taskText(action()) : hasDetails(action(), props.store));
  // The lines under a done change give its day and fields already.
  const label = () => {
    const words = done();
    if (props.alone || (words && !sets().length)) return changeText(action());
    return words ? `${words.lead} ${words.name}` : rowLabel(action());
  };
  const show = () => {
    if (!showChange(props.store, props.nav, action())) setDetails(!details());
  };
  return (
    <ProposalRow as="li" class="ai-item" store={props.store} action={action()} icons={props.icons && !asks()} before={() => Promise.all(props.saving)} {...marks(action())}
      name={
        <>
          {props.tick}
          <Show when={editable()} fallback={
            <Show when={collection()} fallback={
              <Show when={asks()} fallback={<button type="button" class="name" title={changeText(action())} onClick={show}>{label()}</button>}>
                <div class="own-ask" ref={showAsk}><p class="own-question">{ownTitle(action())}</p><ActionArgs action={action()} store={props.store} /></div>
              </Show>
            }><OwnDone action={action()} /></Show>
          }>
            <TaskFields store={props.store} action={action()} saving={props.saving} />
          </Show>
          <Show when={props.detail}><span class="state">{props.detail}</span></Show>
          <Show when={action().error}><span class="err" title={action().error!}>{action().error}</span></Show>
          <For each={sets()}>{(line) => <span class="detail">{line}</span>}</For>
        </>
      }
      state={
        <>
          <Show when={!collection() && stateOf(action()) && !(props.headSaysDone && action().status === "applied")}><span class="state">{stateOf(action())}</span></Show>
          <Show when={!waitsToSend() && folds()}>
            <button type="button" class="ai-more" aria-expanded={details() ? "true" : "false"} aria-label="Details" title={argsHeading(action())} onClick={() => setDetails(!details())}><ChevronRight size={12} class="chev" /></button>
          </Show>
        </>
      }>
      <Show when={!props.alone && waitingView(action())}><div class="ai-view-row"><Suspense><ViewPreview store={props.store} nav={props.nav} action={action()} /></Suspense></div></Show>
      <Show when={(details() && folds()) || waitsToSend()}>
        <div class="ai-args"><ActionArgs action={action()} store={props.store} named /></div>
      </Show>
      <Show when={collection()}><Suspense><OwnResult store={props.store} nav={props.nav} action={action()} /></Suspense></Show>
    </ProposalRow>
  );
}

const capitalized = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

type GroupProps = { store: Store; nav: Navigate; group: Group; route: () => string; narrow?: boolean; open?: boolean | undefined };

// A run's changes, unless an extension's page already shows all of them among
// its entries. When it shows only some, the card still lists every one, so
// that its count and buttons cover the whole set. For the ones on another tab
// of that page, a button to them, which closes a card that could cover them
// (`leave`).
function RunGroup(props: GroupProps & { leave?: (() => void) | undefined }) {
  const store = useStore(props.store);
  const onPage = createMemo(() => {
    const shown = new Set(placedViews(props.store).flatMap((v) => [...v.rows, ...v.tabs]));
    return props.group.actions.every((a) => shown.has(a.id));
  });
  const away = () => props.group.actions.filter((a) => store().ai.latest(a).status === "proposed" && placedViews(props.store).some((v) => v.tabs.has(a.id)));
  const show = () => {
    const { id } = away()[0];
    const view = placedViews(props.store).find((v) => v.tabs.has(id));
    props.leave?.();
    view?.show(id);
  };
  return (
    <>
      <Show when={!onPage()}><GroupRow {...props} /></Show>
      <Show when={away().length}><Button class="ai-show-entry" variant="outline" size="sm" onClick={show}>{away().length === 1 ? "Show the entry" : "Show the entries"}</Button></Show>
    </>
  );
}

// The changes as one card: a change set (ui/change-set.tsx) with one line
// per change, or the one change's row.
function GroupRow(props: GroupProps) {
  const store = useStore(props.store);
  const actions = () => props.group.actions.map((a) => store().ai.latest(a));
  const twice = createMemo(() => repeatedNames(actions().map(rowLabel)));
  const detail = (a: AiAction) =>
    twice().has(rowLabel(a)) ? savedWhen(store(), a.tool.startsWith("notes_") ? "note" : "task", a.arguments.id) : undefined;
  const proposed = () => actions().filter((a) => a.status === "proposed");
  const applied = () => actions().filter((a) => a.status === "applied");
  const running = () => !!store().ai.bulks.get(props.group.key)?.running;
  const done = () => (!proposed().length && applied().length === actions().length ? doneLabel(props.group.label) : null);
  const [groupEl, setGroupEl] = createSignal<HTMLDivElement>();
  // A message to another person is sent from its card only.
  const place = createPlace(props.open ? TALK : PAST, groupEl, () => proposed().filter((a) => !a.reply).map((a) => a.id));
  // The changes that a row or a card on this screen decides are links to it,
  // in place of a second copy of them and their buttons.
  const there = createMemo(() => proposed().filter((a) => place.elsewhere(a.id)));
  const allThere = () => there().length > 0 && there().length === proposed().length;
  const here = createMemo(() => (there().length ? actions().filter((a) => !there().includes(a)) : actions()));
  const label = () => (there().length ? groupLabel(here()) : props.group.label);
  const saving: Saving = new Set();
  const bulk = (list: AiAction[], verb: Verb) => bulkWithUndo(props.store, props.group.key, list, verb, false, () => Promise.all(saving));
  const item = (a: AiAction, tick: JSX.Element | null = null) => (
    <Item store={props.store} nav={props.nav} action={a} alone={here().length === 1} saving={saving} detail={detail(a)} icons={!!props.narrow} headSaysDone={!!done()?.endsWith(pastOf(a))} tick={tick} />
  );
  return (
    <div class="ai-group" ref={setGroupEl} data-settled={proposed().length ? undefined : ""} {...(props.group.actions.length === 1 ? marks(actions()[0]) : {})}>
      <PlaceProvider value={place}>
      <Show when={!allThere() && here().length > 1}>
        <ChangeSet
          label={label()}
          actions={here()}
          busy={running()}
          status={<BulkStatus store={props.store} bulkKey={props.group.key} />}
          decide={bulk}
          item={item}
          passed={(a, at) => timePassed(store(), a, at)}
        />
      </Show>
      <Show when={!allThere() && here().length === 1}>
        <Show when={waitingView(here()[0])} fallback={<ul class="ai-items">{item(here()[0])}</ul>}>
          <Suspense><ViewProposal store={props.store} nav={props.nav} action={here()[0]} /></Suspense>
        </Show>
      </Show>
      </PlaceProvider>
      <Show when={there().length}>
        <div class="ai-group-head">
          <Leads place={place} actions={there()} />
          <Show when={allThere() && applied().length}><span class="ai-applied">{applied().length} {pastOfAll(applied())}</span></Show>
        </div>
      </Show>
    </div>
  );
}

type RecordsBlock = Extract<AiBlock, { type: "records" }>;
type QuestionBlock = Extract<AiBlock, { type: "question" }>;
type AnsweredBlock = Extract<AiBlock, { type: "answered" }>;
type SourcesBlock = Extract<AiBlock, { type: "sources" }>;

// Where a search-first answer came from, as one quiet line: the notes it
// drew on, the sites it read, or that it is not from the notes.
function Sources(props: { store: Store; nav: Navigate; block: SourcesBlock }) {
  const store = useStore(props.store);
  const sites = () => [...new Set(props.block.urls.map((url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } }).filter(Boolean))];
  const titleOf = (note: SourcesBlock["notes"][number]) => noteTitle({ title: store().pages.get(note.id)?.title || note.title || "" });
  return (
    <p class="related-strip ai-sources">
      <Show when={props.block.notes.length}>
        <span class="related-label">From your notes</span>
        <For each={props.block.notes}>{(note) => (
          <button type="button" class="link related-link" data-tone="quiet" title={titleOf(note)} onClick={() => openNote(props.nav, note)}>{titleOf(note)}</button>
        )}</For>
      </Show>
      <Show when={props.block.web}>
        <span class="related-label">From the web</span>
        <For each={sites()}>{(site) => <span class="related-site">{site}</span>}</For>
      </Show>
      <Show when={!props.block.notes.length && !props.block.web}>
        <span class="related-label">Not from your notes</span>
      </Show>
    </p>
  );
}

// Where a shown block sits in the run, as an answer drag names it: -1 for
// the reply of a run without blocks, -2 for a block the run doesn't hold.
function blockIndex(run: AiRun, block: AiBlock) {
  if (!run.blocks?.length) return -1;
  const i = run.blocks.indexOf(block);
  return i < 0 ? -2 : i;
}

// Sent from "Place on canvas" once the answer is placed, so a layout that
// covers the canvas, such as the phone's command box, can close.
export const AI_PLACED = "aquamarine:ai-placed";

// While a canvas is open: a handle that drags the answer onto it, and
// "Place on canvas", which puts it on the spot the thread was started on,
// else in the middle of the view. A block a drag can't name (-2) shows
// neither.
function ToCanvas(props: { store: Store; route: () => string; run: AiRun; block: number; text: string }) {
  const store = useStore(props.store);
  const spot = () => (store(), props.store.ai.threads.find((t) => t.runs.some((r) => r.id === props.run.id))?.spot);
  const target = () => {
    const [head, id] = props.route().split("/");
    return canvasFor(spot()?.page, head === "page" ? id : undefined);
  };
  const card = () => answerCardText(props.run.prompt, props.text);
  return (
    <Show when={props.block >= -1 && props.run.status === "done" && target()}>{(canvas) => (
      <div class="ai-to-canvas">
        {/* A drag handle only: "Place on canvas" beside it is the keyboard's way. */}
        <IconButton size="sm" class="ai-grip" label="Drag onto the canvas" title="Drag onto the canvas" tabindex="-1" {...draggable({ type: "answer", run_id: props.run.id, block: props.block }, () => props.text.slice(0, 40), true)}>
          <GripVertical size={16} />
        </IconButton>
        <button type="button" class="link ai-link" data-tone="quiet" onClick={(e) => { if (canvas().place(card(), spot())) e.currentTarget.dispatchEvent(new CustomEvent(AI_PLACED, { bubbles: true })); }}>Place on canvas</button>
      </div>
    )}</Show>
  );
}

// A failed run's reason; `retry`, given for the latest run only, sends its
// message again.
export function RunError(props: { run: AiRun; store: Store; retry?: (() => void) | undefined }) {
  return (
    <Show when={props.run.status === "failed"}><RunFailure run={props.run} store={props.store} retry={props.retry} chat /></Show>
  );
}

const countChanges = (n: number) => `${n} ${n === 1 ? "change" : "changes"}`;

// Reads out the latest answer once it finishes, so a screen reader hears
// each answer once rather than every streamed word or the whole thread.
export function AnswerAnnouncer(props: { run: () => AiRun | undefined }) {
  const [text, setText] = createSignal("");
  // What showed when the region was drawn is not read out.
  let seen: string | undefined;
  let first = true;
  createEffect(() => {
    const run = props.run();
    const key = run && `${run.id}:${run.status}`;
    if (key === seen && !first) return;
    const ended = !first && run?.status === "done";
    seen = key;
    first = false;
    if (!ended) return;
    const count = (status: AiAction["status"]) => run.actions.filter((a) => a.status === status).length;
    const sent = run.actions.filter(isSentNotification).length;
    const proposed = count("proposed"), saved = count("applied") - sent, failed = count("failed");
    const did = [
      proposed && `${countChanges(proposed)} proposed`,
      saved && `${countChanges(saved)} saved`,
      failed && `${countChanges(failed)} failed`,
      sent && sentText(sent)
    ].filter(Boolean).join(", ");
    setText(run.question?.text || run.reply || did || "Answered");
  });
  return <p class="sr-only" aria-live="polite">{text()}</p>;
}

// A run's answer in the order the server gives: the reply, record lists,
// its proposed changes as one card, then the next steps it offers, which
// show only under the latest answer. A run from before answers had blocks
// shows its reply and changes. A block type this client does not know
// shows its text, if it has any, but a journal block never does: in an older
// run its text is not the reply. `whole` shows the reply uncut, for an answer
// the person opened. `again` asks its question again after a sign-in; a
// capture has none. `open`: the latest answer of a conversation with its write
// box under it. A question that another place decides (one_place.ts) is one line
// here. `skip`: the blocks that what is above the answer says already. `left`:
// those of its changes to draw, where the others are drawn elsewhere. `hidden`:
// the earlier messages that are folded away: a sheet of one that this answer
// changed shows here.
export function Answer(props: { store: Store; nav: Navigate; route: () => string; run: AiRun; latest: boolean; send: (text: string) => void; other?: (() => void) | undefined; leave?: (() => void) | undefined; brief?: boolean; narrow?: boolean; whole?: boolean; again?: AsksAgain; open?: boolean; skip?: ((block: AiBlock) => boolean) | undefined; left?: AiAction[] | undefined; hidden?: AiRun[] }) {
  const store = useStore(props.store);
  const drafted = () => store().ai.draftIds(props.run).length > 0;
  const blocks = (): AiBlock[] => {
    const run = props.run;
    let list = [...blocksOf(run)];
    if ((run.actions.length || drafted()) && !list.some((b) => b.type === "proposals")) {
      const at = list.findIndex((b) => b.type === "actions");
      list.splice(at < 0 ? list.length : at, 0, { type: "proposals" });
    }
    // Proposed changes are not an answer to label as not from the notes.
    if (list.some((b) => b.type === "proposals")) list = list.filter((b) => b.type !== "sources" || b.notes.length || b.web);
    return list.filter((b) => b.type !== "journal" && b.type !== "sheet_at" && !props.skip?.(b));
  };
  const changed = createMemo(() => props.run.blocks?.find((b) => b.type === "sheet_at")?.run);
  const plan = createMemo(() => changed() ?? props.hidden?.find((r) => r.id === props.run.answers && r.blocks?.some((b) => b.type === "sheet"))?.id);
  const phone = useMedia(NARROW);
  const tight = () => props.latest && (!!props.narrow || phone()) && blocks().some((b) => b.type === "actions");
  return (<>
    <Index each={blocks()}>{(block) => (
      <Switch fallback={
        <Show when={typeof (block() as { text?: unknown }).text === "string" && (block() as { text: string }).text}>{(text) => <Reply text={text()} brief={!!props.brief && props.run.actions.length > 0} whole={!!props.whole} />}</Show>
      }>
        <Match when={block().type === "text" && (block() as { text: string }).text}>{(text) => (
          <>
            <Reply text={text()} brief={!!props.brief && props.run.actions.length > 0} whole={!!props.whole} tight={tight()} />
            <ToCanvas store={props.store} route={props.route} run={props.run} block={blockIndex(props.run, block())} text={text()} />
          </>
        )}</Match>
        <Match when={block().type === "drawing" && (block() as DrawingBlock)}>{(b) => <Drawn store={props.store} nav={props.nav} route={props.route} block={b()} />}</Match>
        <Match when={block().type === "sheet"}><Plan store={props.store} nav={props.nav} run={props.run} /></Match>
        <Match when={block().type === "sources" && (block() as SourcesBlock)}>{(b) => <Sources store={props.store} nav={props.nav} block={b()} />}</Match>
        <Match when={block().type === "records" && (block() as RecordsBlock)}>{(b) => (
          <Show when={b().items.length || b().empty || blocks().length === 1}><Records store={props.store} nav={props.nav} block={b()} /></Show>
        )}</Match>
        <Match when={block().type === "covered" && (block() as CoveredBlock)}>{(b) => <CoveredLine store={props.store} nav={props.nav} tasks={b().tasks} />}</Match>
        <Match when={block().type === "answered" && (block() as AnsweredBlock)}>{(b) => <p class="muted">{answeredText(b())}</p>}</Match>
        <Match when={block().type === "link" && (block() as Extract<AiBlock, { type: "link" }>)}>{(link) => (
          <a class="ai-link-card" href={link().url} target="_blank" rel="noopener noreferrer" title={link().url}>
            <span class="title">{link().title}</span>
            <span class="site">{link().site}</span>
          </a>
        )}</Match>
        <Match when={block().type === "browser_task" && (block() as Extract<AiBlock, { type: "browser_task" }>)}>{(b) => (
          <SuggestedTask store={props.store} nav={props.nav} route={props.route} run={props.run} at={blockIndex(props.run, block())} block={b()} />
        )}</Match>
        <Match when={block().type === "sign_in" && (block() as Extract<AiBlock, { type: "sign_in" }>)}>{(b) => (
          <SignIn store={props.store} run={props.run} block={b()} again={props.again} />
        )}</Match>
        <Match when={block().type === "proposals"}>
          <Index each={groupActions(props.left ? { ...props.run, actions: props.left } : props.run)}>{(group) => <RunGroup store={props.store} nav={props.nav} group={group()} route={props.route} narrow={!!props.narrow} leave={props.leave} open={props.open} />}</Index>
          <Show when={drafted()}><RunDrafts store={props.store} nav={props.nav} run={props.run} /></Show>
        </Match>
        <Match when={block().type === "question" && (block() as QuestionBlock)}>{(q) => (
          <Question store={props.store} run={props.run} question={q()} latest={props.latest} send={props.send} other={props.other} open={props.open} />
        )}</Match>
        <Match when={block().type === "actions"}>
          <Show when={props.latest}>
            <div class="ai-next" role="group" aria-label="Next steps">
              <For each={(block() as Extract<AiBlock, { type: "actions" }>).items}>{(item) => (
                <Chip size="md" class="ai-chip" title={!item.open && item.prompt !== item.label ? item.prompt : undefined} onClick={() => (item.open === "workflows" ? props.nav.go(item.draft ? `workflows?draft=${encodeURIComponent(JSON.stringify(item.draft))}` : workflowRequestQuery(props.store, props.run)) : item.open ? props.nav.go(item.open) : props.send(item.prompt))}>{item.label}</Chip>
              )}</For>
            </div>
          </Show>
        </Match>
      </Switch>
    )}</Index>
    <Show when={plan()} keyed>{(run) => <PlanChanged store={props.store} nav={props.nav} run={run} changed={props.latest && !!changed()} hidden={props.hidden} />}</Show>
  </>);
}

// `other`: turns a box elsewhere on the screen to the question. Without it the
// box the answer is typed in is right there.
function Question(props: { store: Store; run: AiRun; question: QuestionBlock; latest: boolean; send: (text: string) => void; other?: (() => void) | undefined; open?: boolean | undefined }) {
  const [el, setEl] = createSignal<HTMLElement>();
  const asks = () => props.latest && !props.run.question?.dismissed;
  // The conversation can go while its question shows here.
  if (props.open) {
    const { store } = props, { generation } = store;
    let run: AiRun | null = null;
    createEffect(() => { run = asks() ? props.run : null; });
    // Into view under a long reply. The chat widget follows its own end.
    createEffect(on(asks, (now) => { const box = now && el()?.closest(".ai-answer, .ai-card-body"); if (box) box.scrollTop = box.scrollHeight; }));
    onCleanup(() => queueMicrotask(() => { if (run && !store.stale(generation)) keepQuestion(store, run); }));
  }
  const place = createPlace(props.open ? TALK : PAST, el, () => (asks() ? [questionKey(props.run.id)] : []));
  return (
    <div class="ai-question" ref={setEl}>
      <Show when={asks() && place.elsewhere(questionKey(props.run.id))} fallback={<>
        <p>{proseDates(props.question.text)}</p>
        <Show when={props.latest && (props.question.options.length || props.other)}>
          <div class="ai-next" role="group" aria-label={proseDates(props.question.text)}>
            <For each={props.question.options}>{(option) => <Chip size="md" class="ai-chip" onClick={() => props.send(option)}>{proseDates(option)}</Chip>}</For>
            <Show when={props.other}>{(other) => <Chip size="md" class="ai-chip other" onClick={() => other()()}>Other</Chip>}</Show>
          </div>
        </Show>
      </>}>{(spot) => <QuestionLead spot={spot()} run={props.run.id} />}</Show>
    </div>
  );
}

// Messages waiting for the run before them to end.
export function QueuedList(props: { store: Store; thread: Thread }) {
  const store = useStore(props.store);
  return (
    <For each={(store(), [...props.thread.queued])}>{(q) => (
      <div class="ai-queued">
        <p class="ai-prompt" title={q.prompt}>{q.prompt}</p>
        <span class="muted">Queued</span>
        <button type="button" class="link ai-link" data-tone="quiet" aria-label={`Remove “${q.prompt}” from the queue`} onClick={() => props.store.ai.unqueue(props.thread.id, q.id)}>Remove</button>
      </div>
    )}</For>
  );
}

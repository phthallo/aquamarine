import { createEffect, createMemo, createResource, createSignal, For, Index, lazy, Match, on, onCleanup, Show, Suspense, Switch, type JSX } from "solid-js";
import { CalendarDays, ChevronRight, FileText, GripVertical, SquareCheckBig } from "lucide-solid";
import { draggable } from "../dnd";
import { canvasFor } from "../canvas/hub";
import { answerCardText } from "../canvas/ai";
import type { Store } from "../store";
import type { AiAction, AiBlock, AiContext, AiRecordItem, AiRun } from "../types";
import type { Nav } from "./shell";
import { timePassed } from "../event_times";
import { useStore } from "../solid";
import { render } from "../markdown_render";
import { proseDates } from "../note_links";
import { fmtDay, fmtTime, isoDate, noteTitle, parseTime } from "../format";
import { countLabel, doneLabel, groupActions, isDraftAction, isSentNotification, mergeContext, pastOf, pastOfAll, pendingTask, rowLabel, sentText, summaryText, type Group, type Thread, type Verb } from "../ai_session";
import { BulkStatus, marks, revealOnScreen, showChange } from "./ai_inline";
import { Button } from "~/ui/button";
import { Composer } from "~/ui/composer";
import { IconButton } from "~/ui/icon-button";
import { Decide, heldReason, ProposalRow, TimePassed } from "~/ui/proposal-row";
import { ChangeSet } from "~/ui/change-set";
import { useBox } from "~/ui/responsive";
import { todayOf } from "../needs";
import type { RefKey } from "../ai_refs";
import { screenContext } from "../screen_context";
import { followBottom } from "../follow_bottom";
import { keepFocus } from "../keep_focus";
import { aiHost, captureAiAgreed, notesSealed } from "../suggest_setting";
import { Sealed } from "./ai_answer";
import { placedViews } from "../extensions/placed";
import { ActionArgs, hasDetails } from "./ai_args";
import { Chip } from "~/ui/chip";
import "../styles/related.css";

const RunDrafts = lazy(() => import("./run_drafts").then((m) => ({ default: m.RunDrafts })));
const SuggestedTask = lazy(() => import("./browser_task").then((m) => ({ default: m.SuggestedTask })));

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
  const parts = () => PARTS.flatMap((part) => {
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

// What became of a change in a past run. A write to an encrypted note that
// a device applies without asking says which side of that it is on.
function outcome(action: AiAction) {
  const held = heldReason(action);
  if (held) return held;
  if (isDraftAction(action)) return action.status === "proposed" ? "Draft" : STATUS[action.status];
  if (action.auto_apply && action.status === "proposed") return "Waiting for one of your devices";
  if (action.auto_apply && action.status === "applied") return "Added when you opened the app";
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
// that can be undone gets an Undo button. With `store`, each change shows
// as the AI session now has it, with Accept, Dismiss and Undo. `when` is
// shown in place of the prompt, for a run nobody typed a prompt for.
// `detail`: a line after the reply, such as whose access a limited run had.
// `bare`: no heading and no "Stopped", for a run whose row already says both.
export function AiRunView(props: { run: AiRun; onUndo?: (action: AiAction) => void; store?: Store; when?: string; detail?: JSX.Element; bare?: boolean }) {
  const session = props.store && useStore(props.store);
  return (
    <div class="ai-run">
      <Show when={!props.bare}>
        <Show when={props.when} fallback={<p class="ai-prompt">{props.run.prompt}</p>}><p class="ai-run-when">{props.when}</p></Show>
      </Show>
      <Show when={props.run.reply}>{(reply) => <div class="ai-reply prose" innerHTML={render(reply(), { remoteImages: "drop", dates: true })} />}</Show>
      {props.detail}
      <Show when={props.run.status === "failed" && props.run.error}><p class="ai-error" role="alert">{props.run.error}</p></Show>
      <Show when={props.run.status === "cancelled" && !props.bare}><p class="muted">Stopped</p></Show>
      <Show when={props.run.actions.length}>
        <ul class="ai-actions">
          <For each={props.run.actions}>{(given) => {
            const action = () => session?.().ai.latest(given) ?? given;
            return (
              <li data-status={action().status}>
                <span class="summary">{summaryText(action())}</span>
                <Show when={hasDetails(action(), props.store)}>
                  <details class="ai-args" open={action().remote && !action().reply && action().status === "proposed"}>
                    <summary>{argsHeading(action())}</summary>
                    <ActionArgs action={action()} store={props.store} />
                  </details>
                </Show>
                <Show when={action().error}><span class="hint">{action().error}</span></Show>
                <Show when={props.store} fallback={
                  <>
                    <span class="muted">{outcome(action()) || "Dismissed"}</span>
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
      <SquareCheckBig size={14} class="ai-kind" aria-hidden="true" />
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
        {(at) => <span class="ai-due">{fmtDay(isoDate(parseTime(at())!), todayOf(store()))} {store().clock(at())}</span>}
      </Show>
    </>
  );
}

// One change, one line: what it does, which finds it on screen, then its
// buttons right after it. A new task's title and date edit in place. The
// arguments open beneath it when asked for. Under a group head the name is
// enough; alone, the row needs the verb too. `detail` tells apart rows with
// the same name; `icons` fits the buttons into a narrow card;
// `headSaysDone` leaves out "Added" when the group head already says it.
function Item(props: { store: Store; nav: Navigate; action: AiAction; alone?: boolean; saving: Saving; detail?: string | undefined; icons?: boolean; headSaysDone?: boolean; tick?: JSX.Element | null }) {
  const store = useStore(props.store);
  const action = () => store().ai.latest(props.action);
  const [details, setDetails] = createSignal(false);
  const editable = () => action().tool === "tasks_create" && action().status === "proposed";
  const waitsToSend = () => action().remote && action().status === "proposed";
  const show = () => {
    if (!showChange(props.store, props.nav, action())) setDetails(!details());
  };
  return (
    <ProposalRow as="li" class="ai-item" store={props.store} action={action()} icons={props.icons} before={() => Promise.all(props.saving)} {...marks(action())}
      name={
        <>
          {props.tick}
          <Show when={editable()} fallback={
            <button type="button" class="name" title={summaryText(action())} onClick={show}>{props.alone ? summaryText(action()) : rowLabel(action())}</button>
          }>
            <TaskFields store={props.store} action={action()} saving={props.saving} />
          </Show>
          <Show when={props.detail}><span class="state">{props.detail}</span></Show>
          <Show when={action().error}><span class="err" title={action().error!}>{action().error}</span></Show>
        </>
      }
      state={
        <>
          <Show when={STATUS[action().status] && !(props.headSaysDone && action().status === "applied")}><span class="state">{action().status === "applied" ? capitalized(pastOf(action())) : STATUS[action().status]}</span></Show>
          <Show when={!editable() && !props.icons && !waitsToSend() && hasDetails(action(), props.store)}>
            <button type="button" class="ai-more" aria-expanded={details() ? "true" : "false"} aria-label="Details" title={argsHeading(action())} onClick={() => setDetails(!details())}><ChevronRight size={14} class="chev" /></button>
          </Show>
        </>
      }>
      <Show when={details() || waitsToSend()}>
        <ActionArgs action={action()} store={props.store} class="ai-args" />
      </Show>
    </ProposalRow>
  );
}

const capitalized = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// When a note or task was last saved: a time today, else the day.
function savedWhen(store: Store, kind: string, id: unknown) {
  if (typeof id !== "string") return "";
  const at = (kind === "note" ? store.pages.get(id) : kind === "task" ? store.tasks.get(id) : undefined)?.updated_at;
  const d = parseTime(at);
  if (!d) return "";
  const today = todayOf(store);
  return isoDate(d) === today ? store.clock(at) : fmtDay(isoDate(d), today);
}

// The names that occur more than once.
function repeatedNames(names: string[]) {
  const seen = new Set<string>(), twice = new Set<string>();
  for (const name of names) (seen.has(name) ? twice : seen).add(name);
  return twice;
}

type GroupProps = { store: Store; nav: Navigate; group: Group; route: () => string; narrow?: boolean };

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
  // Whether the screen shows every waiting change in place, and on which
  // side of the group: the group is then one link to those rows instead of
  // a second copy of them and their buttons.
  const [inPlace, setInPlace] = createSignal<"above" | "below" | null>(null);
  const [groupEl, setGroupEl] = createSignal<HTMLDivElement>();
  const box = useBox(groupEl);
  // Not in a folded card, whose side is worked out once it opens.
  const drawn = createMemo(() => box().height > 0);
  const measure = (waiting: AiAction[]) => {
    const content = document.querySelector(".content");
    // The answer card sits inside the page under the composer, so its own
    // copies of the rows are left out.
    const rows = content && waiting.length ? waiting.map((a) => [...content.querySelectorAll(`[data-ai-action="${a.id}"]`)].find((r) => !r.closest("[data-ai-ui]"))) : [];
    if (!rows.length || rows.some((r) => !r)) return setInPlace(null);
    const row = rows[0]!.getBoundingClientRect(), own = groupEl()?.getBoundingClientRect();
    if (!own?.height) return setInPlace((side) => side ?? "below");
    setInPlace(row.top + row.height / 2 < own.top + own.height / 2 ? "above" : "below");
  };
  createEffect(on([props.route, proposed, drawn], ([, waiting]) => {
    let frame = requestAnimationFrame(() => measure(waiting));
    const again = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => measure(waiting)); };
    document.addEventListener("scroll", again, true);
    onCleanup(() => { cancelAnimationFrame(frame); document.removeEventListener("scroll", again, true); });
  }));
  const saving: Saving = new Set();
  const bulk = async (list: AiAction[], verb: Verb) => {
    await Promise.all(saving);
    props.store.ai.bulk(props.group.key, list, verb);
  };
  const item = (a: AiAction, tick: JSX.Element | null = null) => (
    <Item store={props.store} nav={props.nav} action={a} alone={props.group.actions.length === 1} saving={saving} detail={detail(a)} icons={!!props.narrow} headSaysDone={!!done()?.endsWith(pastOf(a))} tick={tick} />
  );
  return (
    <div class="ai-group" ref={setGroupEl} data-settled={proposed().length ? undefined : ""} {...(props.group.actions.length === 1 ? marks(actions()[0]) : {})}>
      <Show when={inPlace()}>{(where) => (
        <div class="ai-group-head">
          <Button variant="ghost" size="sm" class="ai-to-rows" onClick={() => revealOnScreen(proposed()[0])}>{countLabel(proposed())} {where()}</Button>
          <Show when={applied().length}><span class="ai-applied">{applied().length} {pastOfAll(applied())}</span></Show>
        </div>
      )}</Show>
      <Show when={!inPlace() && props.group.actions.length > 1}>
        <ChangeSet
          label={props.group.label}
          actions={actions()}
          busy={running()}
          status={<BulkStatus store={props.store} bulkKey={props.group.key} />}
          decide={bulk}
          item={item}
          passed={(a, at) => timePassed(store(), a, at)}
        />
      </Show>
      <Show when={!inPlace() && props.group.actions.length === 1}>
        <ul class="ai-items">{item(actions()[0])}</ul>
      </Show>
    </div>
  );
}

const REPLY_LINES = 3;

// Bold, italic and code marks taken out, for a reply shown on one line.
const plain = (text: string) => text.replace(/(\*\*|\*|`)(\S(?:[^]*?\S)?)\1/g, "$2");
// Replies break lines with single newlines, which Markdown would join.
const lineBreaks = (text: string) => text.replace(/([^\n])\n(?=[^\n])/g, "$1  \n");

// The reply rendered as Markdown, cut to its first lines until asked for
// more. Beside changes that list themselves, it is one plain line, since
// the model sometimes restates them anyway. `whole` shows it all at once,
// where opening the answer already asked for more.
const BRIEF_CHARS = 90;
function Reply(props: { text: string; brief?: boolean; whole?: boolean }) {
  const [all, setAll] = createSignal(false);
  const lines = () => props.text.trim().split("\n");
  const long = () => !props.whole && (props.brief ? props.text.trim().length > BRIEF_CHARS : lines().length > REPLY_LINES || props.text.length > 280);
  const shown = () => (all() || !long() || props.brief ? props.text.trim() : lines().slice(0, REPLY_LINES).join("\n").slice(0, 280) + "…");
  return (
    <div class="ai-reply" classList={{ brief: props.brief && long() && !all(), prose: !props.brief }}>
      <Show when={props.brief} fallback={<div innerHTML={render(lineBreaks(shown()), { remoteImages: "drop", dates: true })} />}><span class="text">{plain(proseDates(shown()))}</span></Show>
      <Show when={long()}><button type="button" class="link ai-link" data-tone="quiet" onClick={() => setAll(!all())}>{all() ? "Less" : "More"}</button></Show>
    </div>
  );
}

type RecordsBlock = Extract<AiBlock, { type: "records" }>;
type QuestionBlock = Extract<AiBlock, { type: "question" }>;
const RECORD_ICONS = { task: SquareCheckBig, event: CalendarDays, note: FileText };

// When a record is: "tomorrow 09:00", or a due date's day.
function whenOf(item: AiRecordItem, today: string, timeFormat?: string, tz?: string) {
  if (!item.when) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(item.when)) return fmtDay(item.when, today);
  const at = parseTime(item.when);
  if (!at) return "";
  const day = fmtDay(isoDate(at), today);
  return item.all_day ? day : `${day} ${fmtTime(item.when, timeFormat, tz)}`;
}

// Records the assistant looked up, under a heading such as "Next week".
// Tasks and events are rows with their time; notes are chips. Each opens
// its record. Titles follow the record as it is now when this device has it.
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
          <button type="button" class="link related-link" data-tone="quiet" title={titleOf(note)} onClick={() => props.nav.page(note.id)}>{titleOf(note)}</button>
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

function Records(props: { store: Store; nav: Navigate; block: RecordsBlock }) {
  const store = useStore(props.store);
  const notes = () => props.block.items.length > 0 && props.block.items.every((i) => i.kind === "note");
  const titleOf = (item: AiRecordItem) =>
    item.kind === "note" ? noteTitle({ title: store().pages.get(item.id)?.title || item.title })
      : (item.kind === "task" ? store().tasks.get(item.id)?.title : null) || item.title || "Untitled";
  const twice = createMemo(() => repeatedNames(props.block.items.map(titleOf)));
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
            const done = () => item.kind === "task" && ["done", "wont_do"].includes(store().tasks.get(item.id)?.status ?? item.status ?? "");
            return (
              <li>
                <button type="button" class="ai-ref" classList={{ done: done() }} {...draggable({ type: "record", kind: item.kind, id: item.id, title: titleOf(item) }, () => titleOf(item))} data-ref={`${item.kind === "note" ? "page" : item.kind}:${item.id}`} onClick={() => open(item)}>
                  <Icon size={14} class="ref-icon" aria-hidden="true" />
                  <span class="t">{titleOf(item)}</span>
                  <Show when={whenOf(item, todayOf(store()), store().timeFormat, store().timezone) || (twice().has(titleOf(item)) && savedWhen(store(), item.kind, item.id))}>{(when) => <span class="when">{when()}</span>}</Show>
                </button>
              </li>
            );
          }}</For>
        </ul>
      </Show>
    </div>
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
          <GripVertical size={14} />
        </IconButton>
        <button type="button" class="link ai-link" data-tone="quiet" onClick={(e) => { if (canvas().place(card(), spot())) e.currentTarget.dispatchEvent(new CustomEvent(AI_PLACED, { bubbles: true })); }}>Place on canvas</button>
      </div>
    )}</Show>
  );
}

// A failed run's reason; `retry`, given for the latest run only, sends its
// message again.
export function RunError(props: { run: AiRun; retry?: (() => void) | undefined }) {
  return (
    <Show when={props.run.status === "failed" && props.run.error}>
      <p class="ai-error" role="alert">
        {props.run.error}
        <Show when={props.retry}>{(retry) => <> <button type="button" class="link ai-link" onClick={() => retry()()}>Try again</button></>}</Show>
      </p>
    </Show>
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
// the person opened.
export function Answer(props: { store: Store; nav: Navigate; route: () => string; run: AiRun; latest: boolean; send: (text: string) => void; other: () => void; leave?: (() => void) | undefined; brief?: boolean; narrow?: boolean; whole?: boolean }) {
  const store = useStore(props.store);
  const drafted = () => store().ai.draftIds(props.run).length > 0;
  const blocks = (): AiBlock[] => {
    const run = props.run;
    let list: AiBlock[] = run.blocks?.length ? [...run.blocks] : run.reply ? [{ type: "text", text: run.reply }] : [];
    if (!run.blocks?.length && run.question) {
      const asked = run.question.text;
      list = list.map((b) => (b.type === "text" && b.text.endsWith(asked) ? { ...b, text: b.text.slice(0, -asked.length).trim() } : b));
      list.push({ type: "question", ...run.question });
    }
    if ((run.actions.length || drafted()) && !list.some((b) => b.type === "proposals")) {
      const at = list.findIndex((b) => b.type === "actions");
      list.splice(at < 0 ? list.length : at, 0, { type: "proposals" });
    }
    // Proposed changes are not an answer to label as not from the notes.
    if (list.some((b) => b.type === "proposals")) list = list.filter((b) => b.type !== "sources" || b.notes.length || b.web);
    return list.filter((b) => b.type !== "journal");
  };
  return (
    <Index each={blocks()}>{(block) => (
      <Switch fallback={
        <Show when={typeof (block() as { text?: unknown }).text === "string" && (block() as { text: string }).text}>{(text) => <Reply text={text()} brief={!!props.brief && props.run.actions.length > 0} whole={!!props.whole} />}</Show>
      }>
        <Match when={block().type === "text" && (block() as { text: string }).text}>{(text) => (
          <>
            <Reply text={text()} brief={!!props.brief && props.run.actions.length > 0} whole={!!props.whole} />
            <ToCanvas store={props.store} route={props.route} run={props.run} block={blockIndex(props.run, block())} text={text()} />
          </>
        )}</Match>
        <Match when={block().type === "sources" && (block() as SourcesBlock)}>{(b) => <Sources store={props.store} nav={props.nav} block={b()} />}</Match>
        <Match when={block().type === "records" && (block() as RecordsBlock)}>{(b) => (
          <Show when={b().items.length || b().empty || blocks().length === 1}><Records store={props.store} nav={props.nav} block={b()} /></Show>
        )}</Match>
        <Match when={block().type === "link" && (block() as Extract<AiBlock, { type: "link" }>)}>{(link) => (
          <a class="ai-link-card" href={link().url} target="_blank" rel="noopener noreferrer" title={link().url}>
            <span class="title">{link().title}</span>
            <span class="site">{link().site}</span>
          </a>
        )}</Match>
        <Match when={block().type === "browser_task" && (block() as Extract<AiBlock, { type: "browser_task" }>)}>{(b) => (
          <SuggestedTask store={props.store} nav={props.nav} route={props.route} run={props.run} at={blockIndex(props.run, block())} block={b()} />
        )}</Match>
        <Match when={block().type === "proposals"}>
          <Index each={groupActions(props.run)}>{(group) => <RunGroup store={props.store} nav={props.nav} group={group()} route={props.route} narrow={!!props.narrow} leave={props.leave} />}</Index>
          <Show when={drafted()}><RunDrafts store={props.store} nav={props.nav} run={props.run} /></Show>
        </Match>
        <Match when={block().type === "question" && (block() as QuestionBlock)}>{(q) => (
          <div class="ai-question">
            <p>{proseDates(q().text)}</p>
            <Show when={props.latest}>
              <div class="ai-next" role="group" aria-label={proseDates(q().text)}>
                <For each={q().options}>{(option) => <Chip size="md" class="ai-chip" onClick={() => props.send(option)}>{proseDates(option)}</Chip>}</For>
                <Chip size="md" class="ai-chip other" onClick={props.other}>Other</Chip>
              </div>
            </Show>
          </div>
        )}</Match>
        <Match when={block().type === "actions"}>
          <Show when={props.latest}>
            <div class="ai-next" role="group" aria-label="Next steps">
              <For each={(block() as Extract<AiBlock, { type: "actions" }>).items}>{(item) => (
                <Chip size="md" class="ai-chip" title={item.prompt !== item.label ? item.prompt : undefined} onClick={() => props.send(item.prompt)}>{item.label}</Chip>
              )}</For>
            </div>
          </Show>
        </Match>
      </Switch>
    )}</Index>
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

// Docked under the screen so the screen stays usable while a run works.
// `thread` pins the bar to one thread; without it the bar follows the
// active one.
export function AiBar(props: { store: Store; nav: Pick<Nav, "go" | "task" | "page">; route: () => string; onClose: () => void; register?: (focus: () => void) => void; thread?: string | undefined }) {
  const store = useStore(props.store);
  const ai = () => (store(), props.store.ai.find(props.thread) || props.store.ai.thread);
  // What is selected on the screen; selecting inside an AI surface or the
  // composer keeps what was there before (screen_context.ts).
  const context = createMemo(() => screenContext(props.route()));
  let input!: HTMLTextAreaElement;
  let thread: HTMLDivElement | undefined;
  let bar!: HTMLElement;

  const runs = () => ai().runs;
  const follow = followBottom(() => thread);
  const asked = createMemo(() => runs().length + ai().queued.length);
  createEffect(on(asked, () => follow.reveal(true)));
  // The last run's reply grows while it streams.
  const lastRun = createMemo(() => runs().at(-1));
  createEffect(on(lastRun, () => follow.reveal(), { defer: true }));

  // A typed message clears the input once sent; a button's leaves what is
  // typed there.
  const parts = useContextParts();
  async function send(text: string, typed = false) {
    text = text.trim();
    if (!text) return false;
    const sent = await props.store.ai.ask(text, context(), ai().id, parts.off());
    if (sent) parts.reset();
    if (!typed) input.focus();
    return sent;
  }
  async function retry(run: AiRun) {
    if (await props.store.ai.retry(run, context(), ai().id, parts.off())) parts.reset();
    input.focus();
  }
  // Without the text of an encrypted note that AiSession.allowed() leaves out.
  const [notesHost] = createResource(() => ai().noteText && ai().id, async () => ((await notesSealed(props.store)) ? aiHost(props.store) : null));
  const sentContext = () => {
    const all = mergeContext(ai().context, context());
    if (!ai().noteText) return all;
    const host = notesHost.state === "ready" ? notesHost() : { endpoint: null };
    if (!host || (host.endpoint && captureAiAgreed(props.store, host.endpoint))) return all;
    const { selection: _, days, ...rest } = all;
    return days && !ai().context?.days ? { ...rest, days } : rest;
  };
  const last = () => runs().at(-1);
  const question = () => (!ai().busy && last()?.status === "done" ? last()!.question : null);

  function keydown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
    }
  }
  props.register?.(() => input?.focus());

  return (
    <section class="ai-bar" data-ai-ui aria-label="Ask AI" tabIndex={-1} ref={(el) => { bar = el; keepFocus(el, () => input.focus()); }} onKeyDown={keydown}>
      <AnswerAnnouncer run={last} />
      <Show when={runs().length || ai().queued.length}>
        <div class="ai-thread" ref={thread} onScroll={follow.onScroll}>
          <For each={runs()}>{(run) => (
            <div class="ai-run">
              <p class="ai-prompt" title={run.prompt}>{run.prompt}</p>
              <Answer store={props.store} nav={props.nav} route={props.route} run={run} latest={run === last() && run.status === "done" && !ai().busy} send={send} other={() => input.focus()} />
              <RunError run={run} retry={run === last() && !ai().busy ? () => retry(run) : undefined} />
              <Show when={run.status === "cancelled"}><p class="muted">Stopped</p></Show>
            </div>
          )}</For>
          <QueuedList store={props.store} thread={ai()} />
        </div>
      </Show>
      <Composer class="ai-ask ai-bar-ask"
        placeholder={ai().busy ? "Queue a message" : runs().length ? (question() ? "Or type an answer" : "Reply") : "Ask, or describe a change"}
        label="Ask AI"
        busy={ai().busy}
        onSend={(text) => send(text, true)}
        ref={(el) => { input = el; queueMicrotask(() => el.focus()); }}
      />
      <Suspense><Sealed store={props.store} thread={ai()} /></Suspense>
      <div class="ai-context">
        {/* A branch's own context is listed too: it goes with every message. */}
        <ContextChips store={props.store} context={sentContext()} off={parts.off()} toggle={parts.toggle} />
        <Show when={ai().busy}><Button variant="outline" size="sm" class="ai-stop" onClick={() => props.store.ai.cancel(ai().id)}>Stop</Button></Show>
        <Show when={runs().length && !ai().busy}><button type="button" class="link ai-link" data-tone="quiet" onClick={() => { props.store.ai.restart(ai().id); input.focus(); }}>New conversation</button></Show>
        <button type="button" class="link ai-link" data-tone="quiet" onClick={() => props.nav.go("settings/history")}>History</button>
        <button type="button" class="link ai-link" data-tone="quiet" title="Hide (Esc)" onClick={props.onClose}>Hide</button>
      </div>
      <Show when={ai().error}><p class="ai-error" role="alert">{ai().error}</p></Show>
    </section>
  );
}

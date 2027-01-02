import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import type { Store } from "../store";
import type { AiAction } from "../types";
import { diffText, labelled } from "../text_diff";
import { fmtDay, noteTitle, workspaceToday } from "../format";
import { CORE, makesView } from "../ai_session";
import { changeClock, fieldValue, isBlank, labelOf, moment, taskDetail } from "../change_detail";
import { changeTime } from "../event_times";
import { openNoteLine } from "../journal_link";
import { addedNow } from "../note_log";
import { ownLabel, ownOf, ownPerson } from "../own_words";
import { asText, SentArgs } from "./sent_args";
import { OwnChange } from "./own_change";

// The text a note tool writes, under the argument that holds it.
const NOTE_TEXT: Record<string, string> = { notes_create: "body", notes_update: "body", notes_append: "text", notes_upsert: "entries", notes_replace_section: "text" };

// What a card asks about with "Still true?", in quotes: an instruction that a
// newer note may contradict (routes/ai/old_instructions.rs), or a line that
// states a fact which may have changed (routes/ai/fact_doubts.rs).
export const askedLine = (action: AiAction | undefined): string | undefined =>
  action && ["instructions_remove_line", "facts_end"].includes(action.tool) ? action.summary.match(/“.*”(?= (?:from your instructions|as no longer true)$)/s)?.[0] : undefined;

// The note as it would read after the change, next to how it reads now.
// Only a waiting change is compared with the note: once applied, the note
// already holds it. A change sent to another server shows its arguments.
function noteChange(action: AiAction, store: Store | undefined): { before: string; after: string } | null {
  // Its title has the line.
  if (askedLine(action) || action.tool.startsWith("facts_")) return null;
  if (action.memory) return { before: asText(action.arguments.line), after: action.arguments.remove ? "" : asText(action.arguments.text) };
  const key = NOTE_TEXT[action.tool];
  const args = action.arguments;
  const entries = Array.isArray(args.entries) ? args.entries.filter((e): e is string => typeof e === "string") : [];
  const text = action.tool === "notes_upsert" ? entries.map((e) => `- ${e}`).join("\n") : key ? args[key] : undefined;
  if (action.remote || typeof text !== "string") return null;
  const id = typeof args.id === "string" ? args.id : null;
  const page = action.status === "proposed" && id ? store?.pages.get(id) : undefined;
  const now = page?.body ?? "";
  if (page?.body != null && store && (action.tool === "notes_upsert" || action.tool === "notes_append")) {
    const after = addedNow(action.tool, now, args, store.logContext(page.title, new Date(action.created_at)));
    if (after != null) return { before: now, after };
  }
  if (action.tool === "notes_upsert") return { before: "", after: `## ${typeof args.section === "string" ? args.section : ""}\n${text}` };
  if (action.tool === "notes_update") return { before: now, after: text };
  if (action.tool === "notes_append") return { before: now, after: now ? `${now.replace(/\n*$/, "")}\n${text}` : text };
  return { before: "", after: text };
}

// The note whose text a waiting change replaces, while this device doesn't
// have that text to show what goes.
function unread(action: AiAction, store: Store | undefined): string | null {
  const { id, body } = action.arguments;
  if (action.remote || action.tool !== "notes_update" || action.status !== "proposed" || typeof id !== "string" || typeof body !== "string") return null;
  return store?.pages.get(id)?.body == null ? id : null;
}

// Unchanged text keeps two lines on each side of a change.
function around(text: string, first: boolean, last: boolean): string {
  const lines = text.split("\n");
  if (lines.length <= 5) return text;
  const head = first ? [] : lines.slice(0, 2);
  const tail = last ? [] : lines.slice(-3);
  return [...head, "…", ...tail].join("\n");
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

// A date or time as the lists write it: "tomorrow", "tomorrow 09:30".
function readable(value: string, action: AiAction, store: Store | undefined) {
  const clock = store && changeClock(store, action);
  const today = clock?.today || workspaceToday();
  if (ISO_DAY.test(value)) return fmtDay(value, today);
  if (!ISO_TIME.test(value)) return value;
  if (!store || !clock) return `${fmtDay(value.slice(0, 10), today)} ${value.slice(11, 16)}`;
  const at = changeTime(store, action, value);
  return at ? moment(at, clock) : value;
}

// A task change in one line, as its row in a list would read.
function taskLine(action: AiAction, store: Store | undefined) {
  const line = taskDetail(store, action).join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}

// Arguments of the app's own tools that the card leaves out: the notes that
// the summary names, where a change came from, and the versions of the note
// and cards it was made from. What `confirm` skips is the change's wait
// reason. The words a line is suggested from are under the change's name.
const UNLISTED = new Set(["differs_from", "parent_id", "page_id", "note_id", "source_anchor", "source_text", "confirm", "confirm_takedown", "version", "card_versions"]);
// Those of a change of a collection made without an extension: the summary
// names the collection, and the rest says how the change was worked out.
const OF_COLLECTION = new Set(["collection", "columns", "from", "separate"]);
// The summary names the record, and the domain that a note goes to.
const hidden = (key: string, value: unknown, tool: string) => key === "id" || (tool.startsWith("collections_") && OF_COLLECTION.has(key)) || (tool in CORE && (UNLISTED.has(key) || (key === "domain_id" && !!value)));

// The name of a record that an argument holds the id of, where this device has it.
function recordName(store: Store | undefined, id: string) {
  const page = store?.pages.get(id);
  return page ? noteTitle(page) : store?.tasks.get(id)?.title ?? store?.cachedEvents().find((e) => e.id === id)?.title;
}

// The fields of an event whose values are codes.
const IN_CODE = new Set(["recurrence", "reminder", "excluded_dates", "record_refs"]);

// The title of a new task that is too long for the summary.
function cutTitle(action: AiAction): string | null {
  const title = action.tool === "tasks_create" && typeof action.arguments.title === "string" ? action.arguments.title.trim().split(/\s+/).join(" ") : "";
  return action.summary.includes(title) ? null : title;
}

// What a task change writes and `taskLine` only mentions.
export const taskText = (action: AiAction) => (isTask(action) && typeof action.arguments.notes === "string" && action.arguments.notes) || null;

export const isTask = (action: AiAction) => !action.remote && (action.tool === "tasks_create" || action.tool === "tasks_update");

// The arguments listed by name: all of them for another server, else those
// that neither the diff nor `hidden` covers, without the id of a repeating
// event that this device doesn't have.
const listed = (action: AiAction, inDiff: boolean, store: Store | undefined) => Object.entries((!action.memory && action.arguments) || {})
  .filter(([k, v]) => action.remote || (!hidden(k, v, action.tool) && (!inDiff || k !== NOTE_TEXT[action.tool]) && (k !== "series_id" || !v || !!recordName(store, String(v)))));

// Whether ActionArgs shows anything for the action.
export function hasDetails(action: AiAction, store: Store | undefined): boolean {
  // A saved view is drawn, or named by its summary.
  if (!Object.keys(action.arguments || {}).length || makesView(action)) return false;
  if (isTask(action)) return !!(taskLine(action, store) || cutTitle(action));
  if (action.collection?.parts.length) return true;
  const change = noteChange(action, store);
  return !!(change && (change.before || change.after)) || !!unread(action, store) || listed(action, !!change, store).length > 0;
}

// What an action sends when accepted: a task as one line, a note's change as
// a diff, and other arguments as name and value. `named`: the row above
// already has a task's title and line.
export function ActionArgs(props: { action: AiAction; store?: Store | undefined; class?: string; named?: boolean }) {
  return (
    <Show when={!props.action.remote} fallback={<SentArgs action={props.action} class={props.class} />}>
      <Show when={props.action.collection?.parts.length} fallback={<OwnArgs {...props} />}><OwnChange store={props.store} action={props.action} named={props.named} /></Show>
    </Show>
  );
}

function OwnArgs(props: { action: AiAction; store?: Store | undefined; class?: string; named?: boolean }) {
  // Not a resource, which would blank the screen's Suspense while it loads.
  const [loaded, setLoaded] = createSignal(0);
  createEffect(() => {
    const id = unread(props.action, props.store);
    if (id) props.store?.loadPage(id).then(() => setLoaded((n) => n + 1), () => {});
  });
  const change = () => (loaded(), noteChange(props.action, props.store));
  const parts = createMemo(() => {
    const c = change();
    return c ? labelled(diffText(c.before, c.after)) : [];
  });
  const own = createMemo(() => ownOf(props.store, props.action));
  const rest = () => {
    const at = (key: string) => own()?.order.indexOf(key) ?? 0;
    return listed(props.action, !!change(), props.store).sort(([a], [b]) => at(a) - at(b));
  };
  // The link itself goes to the note.
  const findLine = (page: string) => { const { quote } = props.action.arguments; if (typeof quote === "string") openNoteLine(() => {}, page, quote); };
  // `tasks` of a meeting's note, each as the change that would make it.
  const taskRow = (args: Record<string, unknown>) => [args.title, ...taskDetail(props.store, { ...props.action, tool: "tasks_create", arguments: args })].join(", ");
  const shown = (key: string, value: unknown) => {
    if (props.action.tool === "meetings_tasks" && key === "tasks" && Array.isArray(value) && value.length) return value.map(taskRow).join("\n");
    if (props.action.tool.startsWith("events_") && IN_CODE.has(key) && !isBlank(value) && value !== "off") return fieldValue(props.store, key, value);
    if (typeof value !== "string" || !value) return asText(value);
    const person = own() && ownPerson(props.store!, value);
    if (person !== undefined) return person;
    return (key.endsWith("_id") && recordName(props.store, value)) || readable(value, props.action, props.store);
  };
  return (
    <Show when={!isTask(props.action)} fallback={
      <>
        <Show when={!props.named}>
          <Show when={cutTitle(props.action)}>{(title) => <p class={props.class}>{title()}</p>}</Show>
          <Show when={taskLine(props.action, props.store)}>{(line) => <p class={props.class}>{line()}</p>}</Show>
        </Show>
        <Show when={taskText(props.action)}>{(notes) => <div class="ai-diff"><ins>{labelled([{ op: "ins", text: notes() }])[0]!.text}</ins></div>}</Show>
      </>
    }>
      <Show when={(loaded(), unread(props.action, props.store))}><p class={props.class}>Replaces the note's text</p></Show>
      <Show when={parts().length}>
        <div class="ai-diff">
          <For each={parts()}>{(p, i) =>
            p.op === "eq" ? around(p.text, i() === 0, i() === parts().length - 1) : p.op === "del" ? <del>{p.text}</del> : <ins>{p.text}</ins>}</For>
        </div>
      </Show>
      <Show when={props.action.arguments.reason ? props.action.memory : null}>{(memory) => (
        <p class={props.class}>
          {asText(props.action.arguments.reason)}
          <Show when={memory().note}>{(note) => <>{" "}<a class="link" href={`#/page/${note().id}`} onClick={() => findLine(note().id)}>{noteTitle(note())}</a></>}</Show>
        </p>
      )}</Show>
      <Show when={rest().length}>
        <dl class={props.class}>
          <For each={rest()}>{([key, value]) => (
            <><dt>{ownLabel(own(), key) ?? labelOf(key)}</dt><dd>{shown(key, value)}</dd></>
          )}</For>
        </dl>
      </Show>
    </Show>
  );
}

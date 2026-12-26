import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import type { Store } from "../store";
import type { AiAction } from "../types";
import { diffText } from "../text_diff";
import { fmtDay, isoDate, noteTitle } from "../format";
import { CORE } from "../ai_session";
import { changeClock, labelOf, moment, taskDetail } from "../change_detail";
import { changeTime } from "../event_times";
import { addedNow } from "../note_log";
import { withSection } from "../note_section";
import { asText, SentArgs } from "./sent_args";

// The text a note tool writes, under the argument that holds it.
const NOTE_TEXT: Record<string, string> = { notes_create: "body", notes_update: "body", notes_append: "text", notes_upsert: "entries", notes_replace_section: "text" };

// The tools that replace text the note has.
const REPLACES = new Set(["notes_update", "notes_replace_section"]);

// The note a change names, by the id as this device keeps it. The server also
// takes an id in upper case, without hyphens, in braces or after "urn:uuid:".
function noteId(action: AiAction): string | null {
  const { id } = action.arguments;
  if (typeof id !== "string") return null;
  const hex = id.toLowerCase().replace(/^urn:uuid:|[{}-]/g, "");
  return /^[0-9a-f]{32}$/.test(hex) ? hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-") : id;
}

// What agents are not sent of their instructions: characters that show nothing
// or change the order of what is shown (`invisible` in
// crates/aquamarine-core/src/untrusted.rs).
export const UNSENT = /[\0-\x08\x0b-\x1f\x7f-\x9f\xad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0e\ufeff\uffa0\ufff9-\ufffb\u{1d173}-\u{1d17a}\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu;

// The note as it would read after the change, next to how it reads now.
// Only a waiting change is compared with the note: once applied, the note
// already holds it. A change sent to another server shows its arguments.
function noteChange(action: AiAction, store: Store | undefined): { before: string; after: string } | null {
  const key = NOTE_TEXT[action.tool];
  const args = action.arguments;
  const entries = Array.isArray(args.entries) ? args.entries.filter((e): e is string => typeof e === "string") : [];
  const text = action.tool === "notes_upsert" ? entries.map((e) => `- ${e}`).join("\n") : key ? args[key] : undefined;
  if (action.remote || typeof text !== "string") return null;
  const id = noteId(action);
  const page = action.status === "proposed" && id ? store?.pages.get(id) : undefined;
  const now = page?.body ?? "";
  if (page?.body != null && store && (action.tool === "notes_upsert" || action.tool === "notes_append")) {
    const after = addedNow(action.tool, now, args, store.logContext(page.title, new Date(action.created_at)));
    if (after != null) return { before: now, after };
  }
  if (action.tool === "notes_upsert") return { before: "", after: `## ${typeof args.section === "string" ? args.section : ""}\n${text}` };
  if (action.tool === "notes_update") return { before: now, after: text };
  if (action.tool === "notes_replace_section" && page?.body != null) {
    const after = withSection(now, typeof args.heading === "string" ? args.heading : "", text);
    if (after != null) return { before: now, after };
  }
  if (action.tool === "notes_append") return { before: now, after: now ? `${now.replace(/\n*$/, "")}\n${text}` : text };
  return { before: "", after: text };
}

// The note whose text a waiting change replaces, while this device doesn't
// have that text to show what goes.
function unread(action: AiAction, store: Store | undefined): string | null {
  const id = noteId(action);
  if (action.remote || !REPLACES.has(action.tool) || action.status !== "proposed" || !id || typeof action.arguments[NOTE_TEXT[action.tool]] !== "string") return null;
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
  const today = clock?.today || isoDate(new Date());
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
const UNLISTED = new Set(["parent_id", "page_id", "note_id", "source_anchor", "source_text", "confirm", "confirm_takedown", "version", "card_versions"]);
// The summary names the record, and the domain that a note goes to.
const hidden = (key: string, value: unknown, tool: string) => key === "id" || (tool in CORE && (UNLISTED.has(key) || (key === "domain_id" && !!value)));

// The name of a record that an argument holds the id of, where this device has it.
function recordName(store: Store | undefined, id: string) {
  const page = store?.pages.get(id);
  return page ? noteTitle(page) : store?.tasks.get(id)?.title ?? store?.cachedEvents().find((e) => e.id === id)?.title;
}

// The title of a new task that is too long for the summary.
function cutTitle(action: AiAction): string | null {
  const title = action.tool === "tasks_create" && typeof action.arguments.title === "string" ? action.arguments.title.trim().split(/\s+/).join(" ") : "";
  return action.summary.includes(title) ? null : title;
}

// What a task change writes and `taskLine` only mentions.
export const taskText = (action: AiAction) => (isTask(action) && typeof action.arguments.notes === "string" && action.arguments.notes) || null;

export const isTask = (action: AiAction) => !action.remote && (action.tool === "tasks_create" || action.tool === "tasks_update");

// The arguments listed by name: all of them for another server, else those
// that neither the diff nor `hidden` covers.
const listed = (action: AiAction, inDiff: boolean) => Object.entries(action.arguments || {})
  .filter(([k, v]) => action.remote || (!hidden(k, v, action.tool) && (!inDiff || k !== NOTE_TEXT[action.tool])));

// Whether ActionArgs shows anything for the action.
export function hasDetails(action: AiAction, store: Store | undefined): boolean {
  if (!Object.keys(action.arguments || {}).length) return false;
  if (isTask(action)) return !!(taskLine(action, store) || cutTitle(action));
  const change = noteChange(action, store);
  return !!(change && (change.before || change.after)) || !!unread(action, store) || listed(action, !!change).length > 0;
}

// What an action sends when accepted: a task as one line, a note's change as
// a diff, and other arguments as name and value. `named`: the row above
// already has a task's title and line.
export function ActionArgs(props: { action: AiAction; store?: Store | undefined; class?: string; named?: boolean }) {
  return (
    <Show when={!props.action.remote} fallback={<SentArgs action={props.action} class={props.class} />}>
      <OwnArgs {...props} />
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
  const asSent = (text: string) => (props.action.agent_instructions ? text.replace(UNSENT, "") : text);
  const parts = createMemo(() => {
    const c = change();
    return c ? diffText(asSent(c.before), asSent(c.after)) : [];
  });
  const rest = () => listed(props.action, !!change());
  // `tasks` of a meeting's note, each as the change that would make it.
  const taskRow = (args: Record<string, unknown>) => [args.title, ...taskDetail(props.store, { ...props.action, tool: "tasks_create", arguments: args })].join(", ");
  const shown = (key: string, value: unknown) => {
    if (props.action.tool === "meetings_tasks" && key === "tasks" && Array.isArray(value) && value.length) return value.map(taskRow).join("\n");
    if (typeof value !== "string" || !value) return asText(value);
    return (key.endsWith("_id") && recordName(props.store, value)) || readable(asSent(value), props.action, props.store);
  };
  return (
    <Show when={!isTask(props.action)} fallback={
      <>
        <Show when={!props.named}>
          <Show when={cutTitle(props.action)}>{(title) => <p class={props.class}>{title()}</p>}</Show>
          <Show when={taskLine(props.action, props.store)}>{(line) => <p class={props.class}>{line()}</p>}</Show>
        </Show>
        <Show when={taskText(props.action)}>{(notes) => <div class="ai-diff"><ins>{notes()}</ins></div>}</Show>
      </>
    }>
      <Show when={(loaded(), unread(props.action, props.store))}><p class={props.class}>Replaces the note's text</p></Show>
      <Show when={parts().length}>
        <div class="ai-diff" classList={{ whole: props.action.agent_instructions }}>
          <For each={parts()}>{(p, i) =>
            p.op === "eq" ? around(p.text, i() === 0, i() === parts().length - 1) : p.op === "del" ? <del>{p.text}</del> : <ins>{p.text}</ins>}</For>
        </div>
      </Show>
      <Show when={rest().length}>
        <dl class={props.class}>
          <For each={rest()}>{([key, value]) => (
            <><dt>{labelOf(key)}</dt><dd>{shown(key, value)}</dd></>
          )}</For>
        </dl>
      </Show>
    </Show>
  );
}

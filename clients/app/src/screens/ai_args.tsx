import { createMemo, For, Show } from "solid-js";
import type { Store } from "../store";
import type { AiAction } from "../types";
import { diffText } from "../text_diff";
import { fmtDay, isoDate, parseTime } from "../format";
import { addedNow } from "../note_log";
import { SentArgs } from "./sent_args";

// The text a note tool writes, under the argument that holds it.
const NOTE_TEXT: Record<string, string> = { notes_create: "body", notes_update: "body", notes_append: "text", notes_upsert: "entries", notes_replace_section: "text" };

// The note as it would read after the change, next to how it reads now.
// Only a waiting change is compared with the note: once applied, the note
// already holds it. A change sent to another server shows its arguments.
function noteChange(action: AiAction, store: Store | undefined): { before: string; after: string } | null {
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
function readable(value: string, store: Store | undefined) {
  const today = store?.today?.date || isoDate(new Date());
  if (ISO_DAY.test(value)) return fmtDay(value, today);
  const at = ISO_TIME.test(value) ? parseTime(value) : null;
  return at ? `${fmtDay(isoDate(at), today)} ${store ? store.clock(value) : value.slice(11, 16)}` : value;
}

// A task change in one line, as its row in a list would read: day and time,
// project, tags. Ids and the note it came from are left out.
function taskLine(action: AiAction, store: Store | undefined) {
  const a = action.arguments;
  const text = (key: string) => (typeof a[key] === "string" && a[key] ? (a[key] as string) : null);
  const at = text("scheduled_at"), due = text("due_on"), project = text("project_id");
  const parts = [
    action.tool === "tasks_update" && text("title") ? `“${text("title")}”` : null,
    at ? readable(at, store) : due ? `due ${readable(due, store)}` : null,
    project ? store?.projects.get(project)?.name ?? null : null,
    Array.isArray(a.tags) && a.tags.length ? a.tags.map((t) => `#${String(t)}`).join(" ") : null
  ].filter((p): p is string => !!p);
  const line = parts.join(" · ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}

// Arguments no one reads: ids, where a change came from, and the versions of
// the note and cards it was made from.
const hidden = (key: string, tool: string) => key === "id" || key.endsWith("_id") || key === "source_anchor"
  || ((key === "version" || key === "card_versions") && tool.startsWith("notes_"));

const isTask = (action: AiAction) => !action.remote && (action.tool === "tasks_create" || action.tool === "tasks_update");

// The arguments listed by name: all of them for another server, else those
// that neither the diff nor `hidden` covers.
const listed = (action: AiAction, inDiff: boolean) => Object.entries(action.arguments || {})
  .filter(([k]) => action.remote || (!hidden(k, action.tool) && (!inDiff || k !== NOTE_TEXT[action.tool])));

// Whether ActionArgs shows anything for the action.
export function hasDetails(action: AiAction, store: Store | undefined): boolean {
  if (!Object.keys(action.arguments || {}).length) return false;
  if (isTask(action)) return !!taskLine(action, store);
  const change = noteChange(action, store);
  return !!(change && (change.before || change.after)) || listed(action, !!change).length > 0;
}

// What an action sends when accepted: a task as one line, a note's change as
// a diff, and other arguments as name and value.
export function ActionArgs(props: { action: AiAction; store?: Store | undefined; class?: string }) {
  return (
    <Show when={!props.action.remote} fallback={<SentArgs action={props.action} class={props.class} />}>
      <OwnArgs {...props} />
    </Show>
  );
}

function OwnArgs(props: { action: AiAction; store?: Store | undefined; class?: string }) {
  const change = () => noteChange(props.action, props.store);
  const parts = createMemo(() => {
    const c = change();
    return c ? diffText(c.before, c.after) : [];
  });
  const rest = () => listed(props.action, !!change());
  const shown = (value: unknown) => typeof value === "string" ? readable(value, props.store) : JSON.stringify(value, null, 2);
  return (
    <Show when={!isTask(props.action)} fallback={<Show when={taskLine(props.action, props.store)}>{(line) => <p class={props.class}>{line()}</p>}</Show>}>
      <Show when={parts().length}>
        <div class="ai-diff">
          <For each={parts()}>{(p, i) =>
            p.op === "eq" ? around(p.text, i() === 0, i() === parts().length - 1) : p.op === "del" ? <del>{p.text}</del> : <ins>{p.text}</ins>}</For>
        </div>
      </Show>
      <Show when={rest().length}>
        <dl class={props.class}>
          <For each={rest()}>{([key, value]) => (
            <><dt>{key}</dt><dd>{shown(value)}</dd></>
          )}</For>
        </dl>
      </Show>
    </Show>
  );
}

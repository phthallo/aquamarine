// Receipts: what `GET /activity` answers, and the words a receipt row
// shows. Loaded with the Activity screen, a record's History and the
// notifications panel, never at startup.
import type { Api } from "./api";
import type { AiAction } from "./types";
import { isSentNotification, itemLabel, kindSummary } from "./ai_session";
import { fieldWord } from "./field_labels";

export type WriterKind = "you" | "member" | "ai" | "workflow" | "agent" | "mcp" | "client" | "extension" | "sync" | "server";

export interface ReceiptItem {
  record_type: string;
  record_id: string;
  action: "created" | "updated" | "deleted" | "completed";
  fields: string[];
  // Null where the record is end-to-end encrypted; the device names it.
  title: string | null;
  // False once the record is deleted or in the trash.
  present: boolean;
  sealed?: boolean;
  extension_id?: string;
  collection?: string | null;
  // On a record of finished work: the changes that its Undo takes back, without
  // their words. None where it has no Undo.
  actions?: AiAction[];
}

export interface Receipt {
  // `c:` a save of the change log, `a:` an AI run's or MCP call's changes.
  id: string;
  at: string;
  writer: { kind: WriterKind; name: string | null; extension_id: string | null };
  // Records or changes in all; `items` and `actions` hold the first 50.
  count: number;
  // Saves of one record by one writer folded into this receipt.
  saves?: number;
  items: ReceiptItem[];
  actions: AiAction[];
  // The deleted tasks, events and collections it can bring back, each with what went with it.
  restore?: ReceiptItem[];
}

export interface ActivityPage { receipts: Receipt[]; next: string | null }

// The filters as `?writer=` names them.
export type WriterFilter = "everyone" | "you" | "ai" | "workflows" | "agents" | "clients" | "extensions";

export interface ActivityQuery {
  writer?: WriterFilter;
  record?: { type: string; id: string } | undefined;
  q?: string;
  after?: string | null;
  limit?: number;
  // Only changes by others since the member was last away.
  away?: boolean;
  // Leaves the member's own out.
  others?: boolean;
}

export function fetchActivity(api: Api, query: ActivityQuery = {}): Promise<ActivityPage> {
  const sent: Record<string, string> = {};
  if (query.writer && query.writer !== "everyone") sent.writer = query.writer;
  if (query.record) { sent.record_type = query.record.type; sent.record_id = query.record.id; }
  if (query.q?.trim()) sent.q = query.q.trim();
  if (query.after) sent.after = query.after;
  if (query.limit) sent.limit = String(query.limit);
  if (query.away) sent.away = "1";
  if (query.others) sent.others = "1";
  return api.get<ActivityPage>("/activity", sent);
}

export { RECORD_TYPES } from "./record_types";

const NOUNS: Record<string, [string, string]> = {
  Task: ["task", "tasks"], Page: ["note", "notes"], CalendarEvent: ["event", "events"], Project: ["project", "projects"],
  Routine: ["routine", "routines"], Attachment: ["file", "files"], Collection: ["collection", "collections"], ExtensionRecord: ["record", "records"]
};
const PAST: Record<ReceiptItem["action"], string> = { created: "added", updated: "updated", deleted: "deleted", completed: "completed" };

const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// A record's noun: an extension's collection in the singular where known.
export function noun(item: Pick<ReceiptItem, "record_type" | "collection">, plural = false) {
  if (item.record_type === "ExtensionRecord" && item.collection) {
    const word = item.collection.replace(/[-_]/g, " ");
    return plural ? word : word.replace(/ies$/, "y").replace(/s$/, "");
  }
  return (NOUNS[item.record_type] ?? ["record", "records"])[plural ? 1 : 0];
}

// The one record a receipt is about. A deleted task stands for its subtasks.
export function single(r: Receipt): ReceiptItem | null {
  if (r.actions.length) return null;
  if (r.restore?.length === 1) return r.restore[0];
  return r.items.length === 1 && r.count === 1 ? r.items[0] : null;
}

// What the receipt did, before the record's name: "Added task", or for
// several records "Added 3 tasks, updated 1 note". `named` is false when
// the line names no single record.
// Changes that failed did nothing: "Didn't edit note".
export function verbLine(r: Receipt): { text: string; named: boolean } {
  if (r.actions.length) {
    const done = r.actions.filter((a) => a.status !== "failed");
    const said = kindSummary(done.length ? done : r.actions, done.length > 0, ", ");
    const text = done.length ? said : `Didn't ${said.charAt(0).toLowerCase()}${said.slice(1)}`;
    if (r.actions.length > 1) return { text, named: false };
    // A line is part of the note it names: "Edited a line in Plans".
    return { text: text.replace(/ 1 /, " ").replace(/\b(add|added) line$/i, "$1 a line to").replace(/ line$/, " a line in"), named: true };
  }
  const item = single(r);
  if (item) {
    return { text: `${upper(PAST[item.action])} ${noun(item)}`, named: true };
  }
  const kinds = new Map<string, { item: ReceiptItem; n: number }>();
  for (const item of r.items) {
    const key = `${item.action} ${item.record_type} ${item.collection ?? ""}`;
    kinds.set(key, { item, n: (kinds.get(key)?.n ?? 0) + 1 });
  }
  const parts = [...kinds.values()].sort((a, b) => b.n - a.n)
    .map(({ item, n }) => `${PAST[item.action]} ${n} ${noun(item, n !== 1)}`);
  const more = r.count - r.items.length;
  if (more > 0) parts.push(`${more} more`);
  return { text: upper(parts.join(", ")), named: false };
}

// The single record a receipt names, with the title it has now. `title`
// resolves a sealed or extension record on this device.
export function named(r: Receipt, title: (item: ReceiptItem) => string | null): string | null {
  if (r.actions.length === 1) return itemLabel(r.actions[0]);
  const item = single(r);
  if (!item) return null;
  const found = title(item) ?? item.title;
  if (found) return found;
  if (item.sealed) return `an encrypted ${noun(item)}`;
  const word = noun(item);
  return `${/^[aeiou]/.test(word) ? "an" : "a"} ${word}`;
}

export function writerLabel(kind: WriterKind) {
  return ({ you: "You", member: "Member", ai: "AI", workflow: "Workflow", agent: "Agent", mcp: "MCP client", client: "API client", extension: "Extension", sync: "Sync", server: "Aquamarine" } as const)[kind];
}

// The writer's hue, beside its name. Section U: you ink, AI violet,
// workflows teal, MCP blue, extensions amber.
export function writerHue(kind: WriterKind) {
  switch (kind) {
    case "ai": case "agent": return "var(--hue-violet)";
    case "workflow": return "var(--hue-teal)";
    case "mcp": case "client": return "var(--hue-blue)";
    case "extension": return "var(--hue-amber)";
    case "you": return "var(--ink)";
    default: return "var(--ink-3)";
  }
}

// A receipt has no values, so it can't say which of the two happened.
const SWITCHED: Record<string, string> = {
  archived_at: "archived or restored", paused_at: "paused or resumed", favorite: "starred or unstarred",
  all_day: "all day turned on or off", template: "started or stopped using as template", draft: "kept or returned to draft",
  merged_into: "merged into another or separated"
};

// The fields an item changed, in the app's words: "changed title, due date
// +1, paused or resumed", with at most `most` named after "changed". "" for none.
export function changedFields(item: ReceiptItem, most = Infinity): string {
  const word = (f: string) => {
    if (f === "parent_id" && item.record_type === "Page") return "folder";
    if (f === "page_id" && item.record_type === "Project") return "note";
    return fieldWord(f);
  };
  // Completing a task sets its status and ends a pause.
  const fields = item.action === "completed" ? item.fields.filter((f) => f !== "status" && f !== "paused_at") : item.fields;
  // Encrypting a note changes both its body and its encrypted text.
  const set = [...new Set(fields.filter((f) => !SWITCHED[f]).map(word))];
  const more = set.length > most ? ` +${set.length - most}` : "";
  const changed = set.length ? [`changed ${set.slice(0, most).join(", ")}${more}`] : [];
  return [...changed, ...fields.flatMap((f) => SWITCHED[f] ?? [])].join(", ");
}

// The line under the verb: where the change came from and what it touched.
export function sourceLine(r: Receipt): string {
  const parts: string[] = [];
  // The writer's name is beside the row; its kind says what that name is.
  if (!["you", "member", "ai", "server"].includes(r.writer.kind)) parts.push(writerLabel(r.writer.kind));
  const fields = r.items.length === 1 ? changedFields(r.items[0], 3) : "";
  if (fields) parts.push(fields);
  if (r.saves && r.saves > 1) parts.push(`${r.saves} saves`);
  const status = statusWords(r);
  if (status) parts.push(status);
  return parts.join(", ");
}

// "undone", also of a delete just taken back, "failed" or "some failed"; "" where the changes stand.
export function statusWords(r: Receipt): string {
  if (r.restore?.every((i) => i.present)) return "undone";
  const statuses = new Set(r.actions.map((a) => a.status));
  // A sent notification stays sent when the rest of its run is undone.
  const kept = r.actions.some((a) => a.status !== "undone" && !isSentNotification(a));
  if (statuses.has("undone") && !kept) return "undone";
  return statuses.has("failed") ? (statuses.size === 1 ? "failed" : "some failed") : "";
}

// What Undo does for a receipt, when it can work: the AI's own undo while
// it is kept, bringing back what was deleted, or deleting records the person
// added that are still there.
export type UndoPlan = { kind: "actions"; actions: AiAction[] } | { kind: "restore"; items: ReceiptItem[] } | { kind: "delete"; items: ReceiptItem[] } | null;

const DELETABLE = new Set(["Task", "Project", "Routine"]);

export function undoPlan(r: Receipt): UndoPlan {
  if (r.actions.length) {
    const actions = r.actions.filter((a) => a.status === "applied" && a.undoable);
    if (actions.length) return { kind: "actions", actions };
  }
  if (r.restore?.some((i) => !i.present)) return { kind: "restore", items: r.restore };
  if (r.actions.length || r.writer.kind !== "you" || r.count !== r.items.length) return null;
  const all = r.items.every((i) => i.action === "created" && i.present && DELETABLE.has(i.record_type));
  return all && r.items.length ? { kind: "delete", items: r.items } : null;
}

// Receipts by the day `dayOf` gives `at`, newest first, for day headers.
export function byDay(receipts: Receipt[], dayOf: (at: string) => string): { day: string; receipts: Receipt[] }[] {
  const out: { day: string; receipts: Receipt[] }[] = [];
  for (const r of receipts) {
    const day = dayOf(r.at);
    const last = out[out.length - 1];
    if (last?.day === day) last.receipts.push(r);
    else out.push({ day, receipts: [r] });
  }
  return out;
}

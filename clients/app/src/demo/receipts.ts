// The demo's Activity: one receipt for each request that changed records, as
// the server's routes/activity.rs answers them. Titles are read when asked
// for, so a receipt always has its record's present name.
import type { Receipt, ReceiptItem } from "../activity";
import type { AiAction } from "../types";

const KEPT = 200;
const PAGE = 30;
// Saves of one record by one writer this close together are one receipt.
const MERGE_WITHIN = 10 * 60_000;
// Set by the workspace itself, not by the person.
const DERIVED = new Set(["updated_at", "edited_at", "position", "links", "completed_at", "subtasks_done", "subtasks_total"]);
const WRITERS: Record<string, string> = { you: "you", ai: "ai", extensions: "extension" };

export type KeptItem = Pick<ReceiptItem, "record_type" | "record_id" | "action" | "fields" | "extension_id" | "collection">;
export type KeptReceipt = Pick<Receipt, "id" | "at" | "writer" | "saves"> & { items: KeptItem[]; actions: string[] };
export type Named = (item: KeptItem) => { title: string | null; present: boolean };

// What saving `after` over `before` says in a receipt; null when the person
// would see no difference.
export function itemOf(record_type: string, before: object | undefined, after: object & { id: string }): KeptItem | null {
  const item = { record_type, record_id: after.id };
  if (!before) return { ...item, action: "created", fields: [] };
  const [was, is] = [before, after] as Record<string, unknown>[];
  const fields = Object.keys(is).filter((k) => !DERIVED.has(k) && JSON.stringify(was[k] ?? null) !== JSON.stringify(is[k] ?? null))
    // Planning a task moves it out of the inbox by itself.
    .filter((k) => k !== "status" || ![was.status, is.status].every((s) => s === "inbox" || s === "planned"));
  if (!fields.length) return null;
  return { ...item, action: record_type === "Task" && fields.includes("status") && is.status === "done" ? "completed" : "updated", fields };
}

// Adds a receipt to `list`, newest first.
export function keepReceipt(list: KeptReceipt[], writer: Receipt["writer"], items: KeptItem[], at = new Date()) {
  if (!items.length) return;
  const last = list[0];
  const only = items.length === 1 ? items[0] : null;
  if (only?.action === "updated" && last?.items.length === 1 && last.items[0].action === "updated" && last.items[0].record_id === only.record_id
    && last.writer.kind === writer.kind && last.writer.extension_id === writer.extension_id && at.getTime() - new Date(last.at).getTime() <= MERGE_WITHIN) {
    last.at = at.toISOString();
    last.saves = (last.saves ?? 1) + 1;
    last.items = [{ ...only, fields: [...new Set([...only.fields, ...last.items[0].fields])] }];
    return;
  }
  list.unshift({ id: `c:${crypto.randomUUID()}`, at: at.toISOString(), writer, items, actions: [] });
  list.splice(KEPT);
}

// Accepted changes of one answer share one receipt, as those of a run do.
export function keepActions(list: KeptReceipt[], actions: AiAction[], at = new Date()) {
  for (const action of actions) {
    const id = `a:${action.created_at}`;
    const n = list.findIndex((r) => r.id === id);
    const [had] = n < 0 ? [undefined] : list.splice(n, 1);
    list.unshift({ id, at: at.toISOString(), writer: { kind: "ai", name: null, extension_id: null }, items: [], actions: [...(had?.actions ?? []), action.id] });
  }
  list.splice(KEPT);
}

export function activityPage(list: KeptReceipt[], actions: AiAction[], named: Named, q: URLSearchParams) {
  // Only what others changed while the person was away: nobody else is here.
  if (q.get("away")) return { receipts: [], next: null };
  const writer = q.get("writer");
  const record = q.get("record_id");
  const text = (q.get("q") ?? "").trim().toLowerCase();
  const found = list.map((r) => ({
    ...r, count: r.items.length + r.actions.length,
    items: r.items.map((i) => ({ ...i, ...named(i) })),
    actions: r.actions.flatMap((id) => actions.find((a) => a.id === id) ?? [])
  })).filter((r) => (!writer || r.writer.kind === WRITERS[writer])
    && (!record || r.items.some((i) => i.record_id === record) || JSON.stringify(r.actions).includes(record))
    && (!text || [...r.items.map((i) => i.title), ...r.actions.map((a) => a.summary)].some((t) => t?.toLowerCase().includes(text))));
  const from = q.get("after") ? found.findIndex((r) => r.id === q.get("after")) + 1 : 0;
  const receipts = found.slice(from, from + Number(q.get("limit") || PAGE));
  return { receipts, next: from + receipts.length < found.length ? receipts.at(-1)!.id : null };
}

// What the notifications panel's rows say, and which of them share a row.
import { type Receipt, type ReceiptItem } from "./activity";
import { isOffer, isSentNotification, itemLabel, TOOL_OFFER } from "./ai_session";
import { isRoutineNotification, notificationRow } from "./store";
import type { AiAction, Notification } from "./types";
import type { NoticeSource } from "~/ui/notice-row";

export interface Words { source: NoticeSource; name: string; result?: string; tone?: "review" | "failed" }

// The server writes a workflow's notification as one sentence that begins
// with the workflow's name (routes/workflows.rs, routes/workflow_notices.rs).
const SENTENCES: [string, RegExp, (m: RegExpMatchArray) => Omit<Words, "source" | "name">][] = [
  // Older servers counted the changes.
  ["workflow_review", /^(.+) in Needs you$/, () => ({ tone: "review" })],
  ["workflow_review", /^(.+) has (\d+) changes? to review$/, (m) => ({ result: `${m[2]} to review`, tone: "review" })],
  ["workflow_review", /^(.+) has (\d+) changes? that failed$/, (m) => ({ result: `${m[2]} failed`, tone: "failed" })],
  ["workflow_failed", /^(.+) failed$/, () => ({ result: "Failed", tone: "failed" })],
  ["workflow_failed", /^(.+) didn't run$/, () => ({ result: "Didn't run", tone: "failed" })],
  ["workflow_paused", /^(.+) was paused after \d+ failures$/, () => ({ result: "Paused", tone: "failed" })],
  ["digest", /^(Digest)(?: ·|,) (\d+ notifications?)$/, (m) => ({ result: m[2] })]
];

const NOTHING_LEFT = / has nothing left to review$/;

export function wordsOf(n: Notification): Words {
  const source: NoticeSource = n.kind.startsWith("workflow_") ? "workflow" : n.kind === "event_reminder" ? "event" : n.kind === "member_joined" ? "member" : "notice";
  for (const [kind, sentence, rest] of SENTENCES) {
    const m = kind === n.kind ? n.title.match(sentence) : null;
    if (m) return { source, name: m[1], ...rest(m) };
  }
  return { source, name: n.title };
}

// A review whose changes have a card in Needs you, or, for one without, such as
// a card put off until tomorrow, how many wait.
export function reviewWords(n: Notification, carded: boolean): Words {
  const words = wordsOf(n);
  if (carded) return { ...words, result: "in Needs you", tone: "review" };
  const waiting = n.change_ids?.length;
  return waiting ? { ...words, result: `${waiting} to review`, tone: "review" } : words;
}

// The records the changes a review counts are for, or what the server wrote
// where this device doesn't hold them.
export function reviewDetail(n: Notification, proposals: AiAction[]): string {
  const names = new Set(proposals.filter((a) => n.change_ids?.includes(a.id)).map(itemLabel));
  return names.size ? [...names].join(", ") : joined(n.body);
}

// An older server joins the parts of a review or a digest with " · ".
export const joined = (body: string | null | undefined) => (body ?? "").split(" · ").join(", ");

// `n`: the newest of `all`. `waits`: undecided or unanswered, read or not.
// `over`: a reminder of an event that has started.
export interface NoticeGroup { id: string; n: Notification; all: Notification[]; waits: boolean; unread: boolean; over: boolean }

export const newestFirst = (a: string, b: string) => Date.parse(b) - Date.parse(a);

// Whether it waits for the person until they decide or answer. The server
// tells it for its own.
const waits = (n: Notification) => !!n.waits || n.kind === "crash_reports_off";

// Every notification but extension updates, newest first. A workflow's
// notifications of a kind share a row, which tells of the newest: the server
// keeps only that one up to date, so an older one may still say it waits.
// A review with nothing left has no row. `started` and `ended` tell which
// events are; a reminder of one that has ended counts as read.
export function noticeGroups(list: Notification[], started: (n: Notification) => boolean, ended: (n: Notification) => boolean): NoticeGroup[] {
  const rows = new Map<string, Notification[]>();
  for (const n of [...list].sort((a, b) => newestFirst(a.created_at, b.created_at))) {
    if (isRoutineNotification(n)) continue;
    const id = notificationRow(n);
    rows.set(id, [...(rows.get(id) ?? []), n]);
  }
  return [...rows].filter(([, all]) => !(all[0].kind === "workflow_review" && NOTHING_LEFT.test(all[0].title))).map(([id, all]) => (
    { id, n: all[0], all, waits: waits(all[0]), unread: all.some((n) => !n.read_at) && !ended(all[0]), over: started(all[0]) }
  ));
}

export interface ExtensionUpdate { id: string; name: string; version: string; at: string; path: string | null | undefined }

// The latest update of each extension, newest first. The server titles them
// "Updated <name> to <version>".
export function extensionUpdates(list: Notification[]): ExtensionUpdate[] {
  const latest = new Map<string, ExtensionUpdate>();
  for (const n of [...list].sort((a, b) => b.created_at.localeCompare(a.created_at))) {
    const m = isRoutineNotification(n) ? n.title.match(/^Updated (.+) to (\S+)$/) : null;
    if (m && !latest.has(m[1])) latest.set(m[1], { id: m[1], name: m[1], version: m[2], at: n.created_at, path: n.path });
  }
  return [...latest.values()];
}

export const acceptedLast = (offer: AiAction) => `You accepted the last ${offer.arguments.accepted}.`;

export function offerWords(offer: AiAction) {
  if (offer.tool === TOOL_OFFER) return { name: "", title: offer.summary, detail: acceptedLast(offer) };
  const m = offer.summary.match(/^You accepted all of (.+)'s changes (\d+) times in 2 weeks\./);
  const name = m?.[1] ?? offer.workflow_name;
  if (!name) return { name: "This workflow", title: offer.summary, detail: undefined };
  return { name, title: `Let ${name} save without asking?`, detail: m ? `You accepted its last ${m[2]} sets of changes` : undefined };
}

// `receipt` is the line's receipts as one, with the newest's id and time.
// `calls`: the lines of the calls it stands for, each with its own Undo.
export interface ChangeLine { id: string; receipt: Receipt; ids: string[]; calls?: ChangeLine[] }

// The Changes tab: one line for each run, and one a day for each writer that
// has no runs, whose saves and calls are receipts of their own. Calls with
// Undo share a line only when they follow each other and are of one kind.
export function changeLines(receipts: Receipt[], dayOf: (at: string) => string): ChangeLine[] {
  const lines = new Map<string, Receipt[]>();
  // By line id, what a call shares with those it folds with.
  const kinds = new Map<string, string>();
  for (const r of receipts) {
    const actions = r.actions.filter((a) => !isSentNotification(a) && !isOffer(a));
    if (r.actions.length && !actions.length) continue;
    const run = r.actions.length > 0 && ["workflow", "agent", "ai"].includes(r.writer.kind);
    const call = !run && actions.some((a) => a.undoable || a.status === "undone");
    const writer = [r.writer.kind, r.writer.extension_id, r.writer.name, dayOf(r.at)].join(" ");
    const key = run || call ? r.id : `${r.actions.length ? "a" : "c"} ${writer}`;
    if (call) kinds.set(key, [writer, ...new Set(actions.map((a) => a.tool))].join(" "));
    lines.set(key, [...(lines.get(key) ?? []), { ...r, actions }]);
  }
  const folds: ChangeLine[][] = [];
  for (const [id, all] of lines) {
    const line = { id, receipt: all.length > 1 ? merged(all) : all[0], ids: all.map((r) => r.id) };
    const last = folds.at(-1);
    if (last && kinds.has(id) && kinds.get(last[0].id) === kinds.get(id)) last.push(line);
    else folds.push([line]);
  }
  return folds.map((calls) => (calls.length > 1 ? folded(calls) : calls[0]));
}

// Named after its oldest call, so that it stays the same line when more come.
const folded = (calls: ChangeLine[]): ChangeLine => (
  { id: `calls ${calls[calls.length - 1].id}`, receipt: merged(calls.map((c) => c.receipt)), ids: calls.flatMap((c) => c.ids), calls }
);

// `lines` with `receipt` on the line `id`, also inside a fold.
export const withReceipt = (lines: ChangeLine[], id: string, receipt: Receipt): ChangeLine[] => lines.map((line) => (
  line.id === id ? { ...line, receipt } : line.calls?.some((c) => c.id === id) ? folded(withReceipt(line.calls, id, receipt)) : line
));

// Newest first. A record saved several times counts once.
function merged(all: Receipt[]): Receipt {
  const items = new Map<string, ReceiptItem>();
  let more = 0;
  for (const r of all) {
    more += r.actions.length ? 0 : r.count - r.items.length;
    for (const item of r.items) {
      const key = `${item.record_type} ${item.record_id}`;
      const later = items.get(key);
      items.set(key, later && item.action === "created" && later.action !== "deleted" ? { ...later, action: "created" } : later ?? item);
    }
  }
  const actions = all.flatMap((r) => r.actions);
  return { id: all[0].id, at: all[0].at, writer: all[0].writer, items: [...items.values()], actions, count: actions.length || items.size + more };
}

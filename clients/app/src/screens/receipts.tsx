// A receipt as the app shows it, wherever it does: its writer's name, its
// record's name and how to open it, and the one button at its end. The
// Activity screen and the notifications panel both load this module when
// they first show.
import { createSignal, Show } from "solid-js";
import type { Store } from "../store";
import type { Nav } from "./shell";
import { attempt, deleteNote, notice, partly } from "../notify";
import { noteTitle } from "../format";
import { fieldWord } from "../field_labels";
import { hostFor } from "../extensions/hosts";
import { openRecord } from "./open_reference";
import { named, single, sourceLine, undoPlan, verbLine, writerHue, writerLabel, type Receipt, type ReceiptItem } from "../activity";
import { Button } from "~/ui/button";
import { ReceiptRow } from "~/ui/receipt-row";
import { FileText, History, Undo2 } from "lucide-solid";
import { ownMenu } from "../menu_target";
import type { Action } from "../actions/action";

// What a receipt needs to open its record.
export type Go = Pick<Nav, "go" | "task">;

// The record's name as this device knows it: an encrypted note or task is
// named from the store, which holds it decrypted.
export function itemTitle(store: Store, item: ReceiptItem): string | null {
  switch (item.record_type) {
    case "Task": return store.tasks.get(item.record_id)?.title ?? item.title;
    case "Page": { const page = store.pages.get(item.record_id); return page ? noteTitle(page) : item.title; }
    case "Routine": return store.routines.get(item.record_id)?.name ?? item.title;
    case "Project": return store.projects.get(item.record_id)?.name ?? item.title;
    default: return item.title;
  }
}

// Opens a receipt's record; null for one that is gone or can't be opened.
export function opener(store: Store, nav: Go, item: ReceiptItem): (() => void) | null {
  if (!item.present) return null;
  const id = item.record_id;
  switch (item.record_type) {
    case "Task": return () => nav.task(id);
    case "Page": return () => nav.go(`page/${id}`);
    case "Routine": return () => nav.go(`routines/${id}`);
    case "Project": return () => nav.go(`project/${id}`);
    case "CalendarEvent": return () => openRecord(store, nav, "aquamarine", `event-${id}`);
    case "Collection": return item.extension_id ? () => nav.go(`ext/${item.extension_id}`) : null;
    case "ExtensionRecord": return item.extension_id ? () => openRecord(store, nav, item.extension_id!, id) : null;
    default: return null;
  }
}

export function writerName(store: Store, r: Receipt): string {
  const { kind, name, extension_id } = r.writer;
  if (kind === "you" || kind === "ai" || kind === "server") return writerLabel(kind);
  if (kind === "extension") {
    const id = extension_id ?? name;
    return hostFor(store)?.states().find((s) => s.id === id)?.manifest.name ?? id ?? writerLabel(kind);
  }
  return name || writerLabel(kind);
}

const HELD: Record<string, "task" | "project" | "routine"> = { Task: "task", Project: "project", Routine: "routine" };

const restorePath = (item: ReceiptItem) => (item.record_type === "Collection" ? `/collections/${item.extension_id}`
  : `/${item.record_type === "Task" ? "tasks" : "calendar_events"}/${item.record_id}`) + "/restore";
const listed = new Intl.ListFormat("en-GB");

// Takes a receipt back where that can work; answers the receipt as it
// stands after, or null when nothing changed.
export async function undoReceipt(store: Store, r: Receipt): Promise<Receipt | null> {
  const plan = undoPlan(r);
  if (!plan) return null;
  if (plan.kind === "restore") {
    // The fields that came back without what they named, as it is gone too.
    const left = new Set<string>();
    const back = await attempt(async () => {
      for (const item of plan.items) {
        const answer = await store.api.post<{ left_out?: string[] } | null>(restorePath(item));
        for (const field of answer?.left_out ?? []) left.add(fieldWord(field));
      }
      void store.sync();
    });
    if (!back) return null;
    notice({ text: left.size ? `Undone, except its ${listed.format(left)}` : "Undone" });
    const there = (i: ReceiptItem) => (i.action === "deleted" ? { ...i, present: true } : i);
    return { ...r, items: r.items.map(there), restore: plan.items.map(there) };
  }
  if (plan.kind === "delete") {
    // One note, whose Undo brings every record back.
    const tasks = plan.items.filter((i) => i.record_type === "Task").map((i) => i.record_id);
    // A subtask goes or stays with its task, also when this device doesn't
    // have it yet.
    if (tasks.some((id) => !store.knownTask(id))) await Promise.all(tasks.map((id) => store.loadSubtasks(id).catch(() => null)));
    const own = plan.items.filter((i) => !tasks.includes(store.knownTask(i.record_id)?.parent_id ?? ""));
    const held = own.map((item) => store.holdDelete(HELD[item.record_type], item.record_id, undefined, tasks));
    const one = plan.items.length === 1 ? itemTitle(store, plan.items[0]) : null;
    deleteNote(one ? `Deleted ${one}` : `Deleted ${plan.items.length} records`, {
      undo: () => { for (const h of held) h.undo(); },
      settled: Promise.all(held.map((h) => h.settled)).then(() => {})
    });
    return { ...r, items: r.items.map((i) => (plan.items.includes(i) ? { ...i, present: false } : i)) };
  }
  const key = `activity:${r.id}`;
  const [refused] = await store.ai.bulk(key, plan.actions, "undo");
  const undone = plan.actions.filter((a) => store.ai.latest(a).status === "undone").length;
  if (refused) notice({ kind: "failed", text: undone ? `${undone} of ${plan.actions.length} undone. ${refused.error}` : refused.error });
  else if (undone && !partly(plan.actions.map((a) => store.ai.latest(a))).kept) notice({ text: undone === 1 ? "Undone" : `${undone} changes undone` });
  return { ...r, actions: r.actions.map((a) => store.ai.latest(a)) };
}

// One receipt row, with Undo where it can work; the record's name opens it.
export function ReceiptLine(props: {
  store: Store;
  nav: Go;
  receipt: Receipt;
  onChange?: (next: Receipt) => void;
  onSelect?: (() => void) | undefined;
  selected?: boolean | undefined;
}) {
  const [busy, setBusy] = createSignal(false);
  const r = () => props.receipt;
  const verb = () => verbLine(r());
  const open = () => { const item = single(r()); return item ? opener(props.store, props.nav, item) : null; };
  const name = () => (verb().named ? named(r(), (i) => itemTitle(props.store, i)) : null);
  const undo = async () => {
    setBusy(true);
    try {
      const next = await undoReceipt(props.store, r());
      if (next) props.onChange?.(next);
    } finally {
      setBusy(false);
    }
  };
  // A right-click offers the row's links and its Undo.
  const menu = (): Action[] => {
    const out: Action[] = [];
    const record = open();
    if (record) out.push({ label: "Open", glyph: FileText, run: record });
    if (props.onSelect) out.push({ label: "Show details", glyph: History, run: props.onSelect });
    if (undoPlan(r()) && !busy()) out.push({ label: "Undo", glyph: Undo2, run: () => void undo() });
    return out;
  };
  return (
    <ReceiptRow
      ref={(el) => ownMenu(el, menu)}
      time={props.store.clock(r().at)}
      hue={writerHue(r().writer.kind)}
      writer={writerName(props.store, r())}
      verb={verb().text}
      record={name() ? { name: name()!, open: open() ?? undefined } : null}
      source={sourceLine(r())}
      selected={props.selected}
      onSelect={props.onSelect}
      action={
        <Show when={undoPlan(r())}>
          <Button variant="ghost" size="sm" disabled={busy()} onClick={undo}>Undo</Button>
        </Show>
      }
    />
  );
}

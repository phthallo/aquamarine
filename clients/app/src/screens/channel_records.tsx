// The records that finished work changed, as the server knows them, but for those
// that nothing here opens. Under the agent's words on its card. Each has the Undo of
// its receipt in Activity.
import { createMemo, createSignal, For, Show, untrack } from "solid-js";
import { CalendarDays, Circle, FileText, Folder, Repeat, Shapes } from "lucide-solid";
import { Button } from "~/ui/button";
import { RecordRow } from "~/ui/record-row";
import { noun, statusWords, undoPlan, type Receipt, type ReceiptItem } from "../activity";
import { hostFor } from "../extensions/hosts";
import { useStore } from "../solid";
import type { Store } from "../store";
import { itemTitle, opener, undoReceipt, type Go } from "./receipts";

const ICONS: Record<string, typeof FileText> = { Task: Circle, Page: FileText, CalendarEvent: CalendarDays, Project: Folder, Routine: Repeat };
const SHOWN = 3;

export default function ChangedRecords(props: { store: Store; nav: Go; records: ReceiptItem[]; off: { disabled: boolean; title?: string }; undone: () => void }) {
  const store = useStore(props.store);
  const [all, setAll] = createSignal(false);
  const opens = (item: ReceiptItem) => (item.record_type !== "ExtensionRecord" || hostFor(store())?.referenceFor(item.extension_id!, "")) && !!opener(store(), props.nav, item);
  const rows = createMemo(() => props.records.filter(opens));
  // The same rows, with their focus, when the work is heard of again.
  const ids = createMemo(() => rows().map((item) => item.record_id), [], { equals: (a, b) => a.join() === b.join() });
  const name = (item: ReceiptItem) => itemTitle(store(), item) || (item.sealed ? `An encrypted ${noun(item)}` : "Untitled");
  const receipt = (item: ReceiptItem): Receipt => ({ id: `w:${item.record_id}`, at: "", writer: { kind: "mcp", name: null, extension_id: null }, count: 1, items: [item], actions: (item.actions ?? []).map((a) => store().ai.latest(a)) });
  const [busy, setBusy] = createSignal<string>();
  let list: HTMLDivElement | undefined;
  const undo = async (item: ReceiptItem) => {
    if (busy()) return;
    setBusy(item.record_id);
    try { if (await undoReceipt(props.store, receipt(item))) props.undone(); } finally { setBusy(undefined); }
    // Its button went.
    if (!document.activeElement || document.activeElement.matches("body, h1")) list?.querySelector<HTMLElement>(`[data-record="${item.record_id}"] > .page-row`)?.focus({ preventScroll: true });
  };
  return (
    <Show when={rows().length}>
      <div class="card-records" ref={list}>
        <For each={all() ? ids() : ids().slice(0, SHOWN)}>{(id) => {
          const item = createMemo((was: ReceiptItem) => rows().find((r) => r.record_id === id) ?? was, untrack(rows).find((r) => r.record_id === id)!);
          return (
            <div class="card-record" data-record={id}>
              <RecordRow onClick={() => opener(store(), props.nav, item())!()} icon={ICONS[item().record_type] ?? Shapes} title={name(item())} when={statusWords(receipt(item())) || undefined} />
              <Show when={undoPlan(receipt(item()))}><Button variant="ghost" size="sm" {...props.off} aria-disabled={!!busy()} aria-label={`Undo, ${name(item())}`} onClick={() => void undo(item())}>Undo</Button></Show>
            </div>
          );
        }}</For>
      </div>
      <Show when={rows().length > SHOWN}>
        <p><Button variant="link" size="sm" tone="quiet" aria-expanded={all()} onClick={() => setAll(!all())}>{all() ? "Show fewer" : `Show all ${rows().length}`}</Button></p>
      </Show>
    </Show>
  );
}

// The records that finished work changed, as the server knows them, but for those
// that nothing here opens. Under the agent's words on its card.
import { createMemo, createSignal, For, Show } from "solid-js";
import { CalendarDays, Circle, FileText, Folder, Repeat, Shapes } from "lucide-solid";
import { Button } from "~/ui/button";
import { RecordRow } from "~/ui/record-row";
import { noun, type ReceiptItem } from "../activity";
import { hostFor } from "../extensions/hosts";
import { useStore } from "../solid";
import type { Store } from "../store";
import { itemTitle, opener, type Go } from "./receipts";

const ICONS: Record<string, typeof FileText> = { Task: Circle, Page: FileText, CalendarEvent: CalendarDays, Project: Folder, Routine: Repeat };
const SHOWN = 3;

export default function ChangedRecords(props: { store: Store; nav: Go; records: ReceiptItem[] }) {
  const store = useStore(props.store);
  const [all, setAll] = createSignal(false);
  const opens = (item: ReceiptItem) => (item.record_type !== "ExtensionRecord" || hostFor(store())?.referenceFor(item.extension_id!, "")) && !!opener(store(), props.nav, item);
  // The same rows, with their focus, when the work is heard of again.
  const key = (all: ReceiptItem[]) => all.map((item) => `${item.record_id} ${item.title}`).join("\n");
  const rows = createMemo(() => props.records.filter(opens), [], { equals: (a, b) => key(a) === key(b) });
  const name = (item: ReceiptItem) => itemTitle(store(), item) || (item.sealed ? `An encrypted ${noun(item)}` : "Untitled");
  return (
    <Show when={rows().length}>
      <div class="card-records">
        <For each={all() ? rows() : rows().slice(0, SHOWN)}>{(item) => <RecordRow onClick={() => opener(store(), props.nav, item)!()} icon={ICONS[item.record_type] ?? Shapes} title={name(item)} />}</For>
      </div>
      <Show when={rows().length > SHOWN}>
        <p><Button variant="link" size="sm" tone="quiet" aria-expanded={all()} onClick={() => setAll(!all())}>{all() ? "Show fewer" : `Show all ${rows().length}`}</Button></p>
      </Show>
    </Show>
  );
}

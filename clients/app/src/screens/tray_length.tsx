import { createMemo, Show } from "solid-js";
import type { Store } from "../store";
import { useStore } from "../solid";
import { fmtMinutes } from "../format";
import { estimateMinutes } from "../views/task_meta";
import { Chip } from "../ui/chip";
import { Facts } from "~/ui/facts";

// The length done tasks like a new one took, offered above the Today
// composer. Loaded on its own to keep the estimate code out of startup.
export default function TrayLength(props: { store: Store; title: string; value: number | null; onPick: (minutes: number | null) => void }) {
  const store = useStore(props.store);
  const minutes = createMemo(() => estimateMinutes(store().tasks.values(), store().focusSessions.values(), props.title));
  return (
    <Show when={minutes()}>{(m) => (
      <Chip class="tray-length" pressed={props.value === m()} onClick={() => props.onPick(props.value === m() ? null : m())}>
        <Facts of={[`Tasks like this took about ${fmtMinutes(m())}`, `Use ${fmtMinutes(m())}`]} />
      </Chip>
    )}</Show>
  );
}

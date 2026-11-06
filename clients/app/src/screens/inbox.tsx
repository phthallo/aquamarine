import { For, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import { Plus } from "lucide-solid";
import { OverflowMenu } from "~/ui/overflow-menu";
import { TaskRow, reorderTarget } from "./tasks";
import { Section } from "./today";

// Inbox tasks in their order; rows drag to reorder.
export function Inbox(props: { store: Store; nav: Pick<Nav, "capture"> }) {
  const store = useStore(props.store);
  const inbox = () => store().inbox;
  const planned = () => store().openTasks.filter((t) => t.status === "planned");
  return (
    <>
      <header>
        <h1>Inbox</h1>
        <OverflowMenu actions={[{ label: "Capture", icon: Plus, collapse: "never", run: () => props.nav.capture() }]} />
      </header>
      <div class="list" ref={(el) => reorderTarget(el, props.store, () => props.store.inbox.map((t) => t.id))}>
        <For each={inbox()} fallback={<div class="empty">Inbox is empty</div>}>{(t) => <TaskRow store={props.store} task={t} showDue />}</For>
      </div>
      <Show when={planned().length}>
        <Section title="Planned" count={planned().length}>
          <For each={planned()}>{(t) => <TaskRow store={props.store} task={t} showDue />}</For>
        </Section>
      </Show>
    </>
  );
}

export function inboxScreen(store: Store, nav: Nav) {
  return mountScreen(() => <Inbox store={store} nav={nav} />);
}

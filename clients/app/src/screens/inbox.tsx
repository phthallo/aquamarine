import { For, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import { Button } from "~/ui/button";
import { taskRow } from "./tasks.js";
import { section } from "./today.js";

export function Inbox(props: { store: any; nav: { capture(): void } }) {
  const store = useStore(props.store);
  const inbox = () => store().inbox as any[];
  const planned = () => (store().openTasks as any[]).filter((t) => t.status === "planned");
  return (
    <>
      <header>
        <h1>Inbox</h1>
        <div class="actions">
          <Button size="sm" variant="outline" onClick={() => props.nav.capture()}>Capture</Button>
        </div>
      </header>
      <Show when={inbox().length} fallback={<div class="empty">Inbox is empty</div>}>
        <For each={inbox()}>{(t) => taskRow(props.store, t, { showDue: true })}</For>
      </Show>
      <Show when={planned().length}>
        {section("Planned", planned().map((t) => taskRow(props.store, t, { showDue: true })), planned().length)}
      </Show>
    </>
  );
}

export function inboxScreen(store: any, nav: { capture(): void }) {
  return mountScreen(() => <Inbox store={store} nav={nav} />);
}

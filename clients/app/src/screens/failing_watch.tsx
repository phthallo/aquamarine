import { For } from "solid-js";
import type { Store } from "../store";
import { useStore } from "../solid";
import { failingWatches, stopWatching } from "../web_watches";
import { Button } from "~/ui/button";

// Needs you: one quiet line for each watched page the server could not read
// 3 times in a row.
export function FailingWatches(props: { store: Store }) {
  const store = useStore(props.store);
  return (
    <For each={(store(), failingWatches(props.store))}>{(watch) => (
      <p class="needs-done" data-watch={watch.id}>
        <span>Can't read {watch.site} to check it for changes</span>
        <Button variant="link" size="sm" tone="quiet" class="h-auto p-0" onClick={() => void stopWatching(props.store, watch)}>Stop watching</Button>
      </p>
    )}</For>
  );
}

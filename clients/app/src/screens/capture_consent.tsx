import { Show } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import { Button } from "../ui/button";

// Asked once per AI host before the assistant reads what is written to an
// encrypted workspace's journal.
export function CaptureConsent(props: { store: Store }) {
  const store = useStore(props.store);
  const asked = () => (store(), props.store.captureChat.consent);
  return (
    <Show when={asked()}>{(endpoint) => (
      <div class="capture-consent flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border px-3 py-2.5 text-sm" role="status">
        <span class="min-w-0 flex-1">
          This is encrypted, so the assistant didn't read it. To let it, what you write, your folder and note titles, the names of your workflows, and the names of records you ask about are sent without encryption to the server and to {endpoint().name} ({endpoint().host}). The server opens links you write, and the page text goes to {endpoint().name} too.
        </span>
        <span class="flex gap-2">
          <Button variant="outline" size="sm" onClick={() => props.store.captureChat.allowAi()}>Allow</Button>
          <Button variant="ghost" size="sm" onClick={() => props.store.captureChat.declineAi()}>Not now</Button>
        </span>
      </div>
    )}</Show>
  );
}

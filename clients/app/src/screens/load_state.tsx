import { createSignal, onCleanup, Show } from "solid-js";
import { Button } from "~/ui/button";

// A load that finishes sooner than this never shows "Loading".
export const LOADING_DELAY = 300;

// What a screen shows until its data arrives, or with a way to retry when
// the load failed.
export function LoadState(props: { error?: string | null; retry: () => void }) {
  const [slow, setSlow] = createSignal(false);
  const timer = setTimeout(() => setSlow(true), LOADING_DELAY);
  onCleanup(() => clearTimeout(timer));
  return (
    <Show when={props.error} fallback={<div class="empty" role="status">{slow() ? "Loading" : ""}</div>}>
      <div class="load-failed" role="alert">
        <span>{props.error}</span>
        <Button size="sm" variant="outline" onClick={props.retry}>Try again</Button>
      </div>
    </Show>
  );
}

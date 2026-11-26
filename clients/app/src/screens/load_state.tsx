import { Show } from "solid-js";
import { Button } from "~/ui/button";

// What a screen shows until its data arrives, or with a way to retry when
// the load failed.
export function LoadState(props: { error?: string | null; retry: () => void }) {
  return (
    <Show when={props.error} fallback={<div class="empty" role="status">Loading</div>}>
      <div class="empty load-failed" role="alert">
        <span>{props.error}</span>
        <Button size="sm" variant="outline" onClick={props.retry}>Try again</Button>
      </div>
    </Show>
  );
}

import { createSignal } from "solid-js";

// Changes dismissed on this device whose dismiss is not sent yet: in a
// workspace with an encrypted collection the server strips a dismissed
// change, so the dismiss waits until its Undo line goes. Hidden from the
// list and the counts meanwhile. The bell counts at start-up, when `needs.ts`
// isn't loaded.
const [laterDismissed, setLaterDismissed] = createSignal<ReadonlySet<string>>(new Set());
export { laterDismissed };
export function hideUntilSent(ids: string[], hidden: boolean) {
  const next = new Set(laterDismissed());
  for (const id of ids) hidden ? next.add(id) : next.delete(id);
  setLaterDismissed(next);
}

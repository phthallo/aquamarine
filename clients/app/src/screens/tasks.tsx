import { Show } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import { Button } from "~/ui/button";
import { attempt, deleteNote } from "../notify";
import { noteOpened } from "../recent";

// Drops a task the server refused to make, held like a delete so the note
// can bring it back.
export function discardDraft(store: Store, id: string) {
  deleteNote(`Discarded ${store.tasks.get(id)?.title || "task"}`, store.holdDelete("task", id));
}

// A task the server refused to make: why, with Try again and Discard. Its
// clicks stay off the row, which opens the task. Not a live region: the
// shell says once how many changes are not saved.
export function DraftNotice(props: { store: Store; id: string }) {
  const store = useStore(props.store);
  return (
    <Show when={store().draftError(props.id)}>{(reason) => (
      <div class="draft-error" onClick={(e) => e.stopPropagation()}>
        <span>Not saved: {reason()}</span>
        <Button variant="link" size="sm" class="h-auto p-0" onClick={() => attempt(() => props.store.retryDraft(props.id))}>Try again</Button>
        <Button variant="link" size="sm" class="h-auto p-0" onClick={() => discardDraft(props.store, props.id)}>Discard</Button>
      </div>
    )}</Show>
  );
}

// The editor is imported on open: the home page draws task rows, and must
// not load the editor with them.
export function taskSheet(store: Store, id: string) {
  noteOpened(store, "task", id);
  return import("./task_editor").then((m) => m.taskEditor(store, { id }));
}

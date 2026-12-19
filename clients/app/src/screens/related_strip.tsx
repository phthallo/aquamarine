// Resurfacing's "Related" line (G33) on Today's Now card and, from 30
// minutes before it starts until it ends, an event's row. Quiet links only:
// the Now card stays the focal point. Empty while loading, so nothing moves.
import { createResource, createSignal, For, onCleanup, Show } from "solid-js";
import type { Store } from "../store";
import { relatedNotes } from "../related";
import "../styles/related.css";

const LEAD_MS = 30 * 60_000;

export function RelatedStrip(props: { store: Store; kind: "task" | "event"; id: string; open: (page: string) => void; starts?: number; ends?: number }) {
  const [now, setNow] = createSignal(Date.now());
  if (props.starts !== undefined) {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    onCleanup(() => clearInterval(timer));
  }
  const due = () => props.starts === undefined || (now() >= props.starts - LEAD_MS && now() < (props.ends ?? props.starts));
  const [notes] = createResource(() => due() && ([props.kind, props.id] as const), ([kind, id]) => relatedNotes(props.store, kind, id));
  return (
    <Show when={due() && notes()?.length}>
      <p class="related-strip">
        <span class="related-label">Related</span>
        <For each={notes()}>{(note) => (
          <button type="button" class="link related-link" data-tone="quiet" title={note.title} onClick={() => props.open(note.id)}>{note.title}</button>
        )}</For>
      </p>
    </Show>
  );
}

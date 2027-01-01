// The records that were merged into one: what stayed only on each, and Undo.
import { createEffect, createMemo, createResource, createSignal, For, Match, on, Show, Switch } from "solid-js";
import { drawNode } from "../extensions/frame_suggest.js";
import { kept } from "../kept";
import { mergedLine } from "../merged_line";
import { loadMerges, mergesInto } from "../merges";
import { attempt, notice } from "../notify";
import { hiddenRecords, takeBack, type Hidden, type Of } from "../same_person";
import { useStore } from "../solid";
import type { Store } from "../store";
import { LoadState } from "./load_state";
import { labelOf, UNSHOWN } from "./same_person";
import { Button } from "~/ui/button";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import "../styles/facts.css";
import "../styles/needs_you.css";
import "../styles/merge_with.css";

// The line in the app's own dialogs. `leave`: closes the dialog that it is in,
// whose fields Undo can change, and runs the rest once that has closed.
export default function MergedLine(props: { store: Store; of: Of; id: string; leave: (then: () => void) => void }) {
  const store = useStore(props.store);
  let root!: HTMLDivElement;
  let drawn = "";
  const draw = () => {
    const tree = line.tree(), now = JSON.stringify(tree);
    if (now === drawn) return;
    drawn = now;
    root.replaceChildren(...tree.map((node) => drawNode(document, node, () => props.leave(() => void line.press()))));
  };
  const line = mergedLine(props.store, props.of, props.id, draw);
  createEffect(() => { store(); line.read(); draw(); });
  return <div ref={root} />;
}

export function openMerged(store: Store, of: Of, id: string): Promise<void> {
  return openDialog((close) => (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent class="merge-with">
        <MergedFrom store={store} of={of} id={id} close={() => close()} />
      </DialogContent>
    </Dialog>
  ));
}

function MergedFrom(props: { store: Store; of: Of; id: string; close: () => void }) {
  const store = useStore(props.store);
  const merges = createMemo(() => (store(), mergesInto(props.store, props.id)), undefined, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const [read] = createResource(() => merges().length > 0 && merges(), (all) => hiddenRecords(props.store, props.of, all));
  // The list stays while it is read again.
  const hidden = createMemo<Map<string, Hidden> | undefined>((was) => (read.state === "ready" ? read() : was));
  const [busy, setBusy] = createSignal(false);
  let body!: HTMLDivElement;
  // Undone here or on another device, or the record was itself merged or deleted.
  createEffect(on(merges, (all) => { if (!all.length) props.close(); }, { defer: true }));
  const name = (id: string) => <bdi>{hidden()?.get(id)?.name}</bdi>;
  const shown = () => merges().filter((m) => hidden()?.has(m.from_id));

  async function undo(merge: ReturnType<typeof merges>[number]) {
    const said = hidden()!.get(merge.from_id)!.name;
    setBusy(true);
    try {
      const done = await attempt(async () => {
        if (!await takeBack(props.store, props.of, [merge.from_id, merge.into_id], merge.id!)) notice({ text: `Undone: Merged from ${said}` });
      });
      if (!done) await loadMerges(props.store).catch(() => {});
    } finally { setBusy(false); }
    queueMicrotask(() => { if (!body.contains(document.activeElement)) body.querySelector<HTMLElement>("button:not(:disabled)")?.focus(); });
  }

  return (
    <div ref={body} class="stack">
      <DialogTitle>Merged from <Show when={merges().length === 1 && hidden()} fallback={merges().length === 1 ? "1 record" : `${merges().length} records`}>{name(merges()[0]!.from_id)}</Show></DialogTitle>
      <Switch fallback={<LoadState retry={() => {}} />}>
        <Match when={hidden()}>
          <ul class="merged-list">
            <For each={shown()}>{(merge) => (
              <li>
                <Show when={merges().length > 1}><h3>{name(merge.from_id)}</h3></Show>
                <Left hidden={hidden()!.get(merge.from_id)!} />
                <div class="needs-actions">
                  {/* A chain ends with the last merge first. */}
                  <Show when={merge.into_id === props.id} fallback={<p class="muted">Undo {name(merge.into_id)} first</p>}>
                    <Button size="sm" variant="outline" disabled={busy() || store().offline || !merge.id} onClick={() => void undo(merge)}>Undo</Button>
                    <Show when={store().offline}><span class="muted" role="status">Connect to merge</span></Show>
                  </Show>
                </div>
              </li>
            )}</For>
          </ul>
        </Match>
        <Match when={read.state === "errored"}><p class="muted" role="status">{(read.error as Error).message}</p></Match>
      </Switch>
    </div>
  );
}

function Left(props: { hidden: Hidden }) {
  const left = () => props.hidden.left.filter(({ field }) => !UNSHOWN.has(field));
  return (
    <Show when={left().length}>
      <dl class="same-fields">
        <For each={left()}>{({ field, lines }) => <div><dt>{labelOf(field)}</dt><dd><For each={lines}>{(line) => <p><bdi>{line}</bdi></p>}</For></dd></div>}</For>
      </dl>
    </Show>
  );
}

// "Merge with…" on a person, an organisation, a place or a project: a search
// for another record of its kind, then the card of Needs you with the two.
import { createEffect, createMemo, createSignal, on, Show } from "solid-js";
import { kept } from "../kept";
import type { Store } from "../store";
import { errorText, notice, undoNote } from "../notify";
import { choices, type Asked, type Choices, type Of } from "../same_person";
import { useStore } from "../solid";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { EmptyState } from "~/ui/empty-state";
import { SearchList } from "~/ui/search-list";
import { LoadState } from "./load_state";
import SamePersonCard from "./same_person";
import "../styles/needs_you.css";
import "../styles/merge_with.css";

const PLURAL: Record<string, string> = { person: "people", organisation: "organisations", place: "places", project: "projects" };
const SHOWN = 50;

// Resolves with the record that stays, or null when nothing was merged.
export function mergeWith(store: Store, of: Of, id: string): Promise<string | null> {
  return openDialog<string | null>((close) => (
    <Dialog open onOpenChange={(open) => { if (!open) close(null); }}>
      <DialogContent class="merge-with">
        <MergeWith store={store} of={of} id={id} close={close} />
      </DialogContent>
    </Dialog>
  ));
}

function MergeWith(props: { store: Store; of: Of; id: string; close: (kept: string | null) => void }) {
  const store = useStore(props.store);
  const [found, setFound] = createSignal<Choices>();
  const [asked, setAsked] = createSignal<Asked>();
  // Why there is nothing to choose.
  const [stopped, setStopped] = createSignal("");
  let body!: HTMLDivElement;

  // `again`: the two of the card, after a merge that was refused.
  async function read(again?: Asked) {
    try {
      const now = await choices(props.store, props.of, props.id);
      if (typeof now === "string") return setStopped(now);
      const other = again?.halves.find((half) => half.id !== props.id)!.id;
      if (other && !now.others.some((o) => o.id === other)) return setStopped("The other one was deleted, archived or merged meanwhile.");
      setFound(now);
      if (other) setAsked(now.ask(other, again!.halves[0].id));
    } catch (e) {
      // What the card shows stays, and its Merge says what is wrong.
      if (!again) setStopped(errorText(e));
    }
  }
  const offline = createMemo(() => store().offline);
  createEffect(on(offline, (off) => { if (!off && !found()) { setStopped(""); void read(); } else if (off && !found()) setStopped("Connect to merge"); }));

  const kind = () => found()?.kind ?? "";
  // The card or the reason takes the place of what had the keyboard.
  createEffect(on([() => !!found(), () => !!asked(), stopped], () => queueMicrotask(() => { if (!body.contains(document.activeElement)) body.querySelector<HTMLElement>("input, [tabindex='-1']")?.focus(); }), { defer: true }));

  return (
    <div ref={body} class="stack">
      <DialogTitle class={asked() && !stopped() ? "sr-only" : undefined}>{found() ? <>Merge <bdi>{found()!.name}</bdi> with…</> : "Merge with…"}</DialogTitle>
      <Show when={!stopped()} fallback={<p class="muted" role="status" tabindex="-1">{stopped()}</p>}>
        <Show when={asked()} fallback={
          <Show when={found()} fallback={<LoadState retry={() => void read()} />}>{(all) => (
            <Show when={all().others.length} fallback={<div tabindex="-1"><EmptyState size="line" title={`No other ${PLURAL[kind()] ?? "records"}`} /></div>}>
              <SearchList open label={PLURAL[kind()] ?? "records"} placeholder="Search" empty="Nothing matches" value="" limit={SHOWN}
                options={all().others.map((o) => ({ value: o.id, label: o.name, hint: o.hint, text: o.text }))}
                onChoose={(id) => setAsked(all().ask(id))} />
            </Show>
          )}</Show>
        }>{(pair) => (
          <SamePersonCard store={props.store} id={pair().key} asked={pair()} primary compact={false} failed={() => void read(pair())}
            done={(text, undo, undoes) => {
              props.close(undoes ? kept(props.id) : null);
              // A merge is in the list of Ctrl+Z already.
              if (undoes) notice({ text, action: { label: "Undo", run: () => void undo!() } });
              else undoNote(text, undo!);
            }} />
        )}</Show>
      </Show>
    </div>
  );
}

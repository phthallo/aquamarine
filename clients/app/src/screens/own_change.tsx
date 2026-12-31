// A change that an agent makes to a collection without an extension: what it
// asks with what is lost, or what it did. What the agent wrote is shown as
// text only.
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import { Check } from "lucide-solid";
import type { Store } from "../store";
import type { AiAction, OwnPart } from "../types";
import { viewRoute } from "../ext_routes";
import { hostFor } from "../extensions/hosts";
import { OWN_VIEW } from "../extensions/own";
import { lossText, lossTitles, partText } from "../own_changes";
import { useStore } from "../solid";
import "../styles/own_change.css";

export const routeOf = (id: string) => viewRoute(id, OWN_VIEW);
export const DELETED = "This collection was deleted.";

function CollectionLink(props: { action: AiAction }) {
  const collection = () => props.action.collection!;
  return <Show when={!collection().deleted} fallback={<bdi>{collection().name}</bdi>}><a class="link" href={`#/${routeOf(collection().id)}`}><bdi>{collection().name}</bdi></a></Show>;
}

// The values that a part takes out of sight. This device counts those of an
// encrypted collection that it has the key of.
function Loss(props: { store: Store; id: string; part: OwnPart }) {
  const store = useStore(props.store);
  const [counted, setCounted] = createSignal<{ values: number; titles: string[] } | null>(null);
  const sealed = () => props.part.values === null && !!props.part.field;
  const ready = createMemo(() => (store(), sealed() && !!hostFor(props.store)?.ownCollection(props.id) && `${props.part.field} ${props.part.to} ${store().extensionRecordsVersion}`));
  createEffect(on(ready, (now) => {
    if (!now) return;
    let over = false;
    onCleanup(() => { over = true; });
    const { field, op, to } = props.part;
    const ops = op === "type" ? { change: [{ field: field!, type: to! }] } : { remove: [field!] };
    hostFor(props.store)!.changeOwn(props.id, ops, true).then((found) => { if (!over && typeof found.values === "number") setCounted(found); }, () => {});
  }));
  const values = () => (sealed() ? counted()?.values ?? null : props.part.values ?? 0);
  const titles = () => (sealed() ? counted()?.titles : props.part.titles) ?? [];
  return (
    <Show when={!props.part.gone} fallback={<p class="own-loss">This field was already deleted</p>}>
      <Show when={lossText(props.part, values())}>{(text) => (
        <p class="own-loss">{text()}<Show when={titles().length}><span class="own-titles">{lossTitles(titles(), values()!)}</span></Show></p>
      )}</Show>
    </Show>
  );
}

// Who asks, for the reason that they gave.
const askerOf = (action: AiAction) => action.client ?? action.agent?.name ?? action.workflow_name ?? "AI";

// What stands under the title of a change that waits, and in the details of
// one that was decided. `named`: the title has the collection's name.
export function OwnChange(props: { store: Store | undefined; action: AiAction; named?: boolean | undefined }) {
  const collection = () => props.action.collection!;
  const waits = () => props.action.status === "proposed";
  const done = () => props.action.status === "applied" || props.action.status === "undone";
  const why = () => (typeof props.action.arguments.why === "string" ? props.action.arguments.why.trim() : "");
  const loss = (part: OwnPart) => <Show when={waits() && props.store}>{(store) => <Loss store={store()} id={collection().id} part={part} />}</Show>;
  return (
    <div class="own-change">
      <Show when={!props.named}><p class="own-in">In <CollectionLink action={props.action} /></p></Show>
      <Show when={waits() && collection().deleted}><p class="own-loss">{DELETED}</p></Show>
      <Show when={why()}><p class="own-why"><bdi>{askerOf(props.action)}</bdi>: <span dir="auto" data-untrusted="true">“{why()}”</span></p></Show>
      <Show when={waits() && collection().parts.length === 1} fallback={
        <ul class="own-parts"><For each={collection().parts}>{(part) => <li>{partText(part, done())}{loss(part)}</li>}</For></ul>
      }>{loss(collection().parts[0]!)}</Show>
    </div>
  );
}

// The parts of a change that is done.
export const OwnParts = (props: { parts: OwnPart[] }) => <Show when={props.parts.length}><ul class="own-parts"><For each={props.parts}>{(part) => <li>{partText(part, true)}</li>}</For></ul></Show>;

// A made or changed collection in the answer that made it: that it is done,
// where it is, and its first records.
export function OwnDone(props: { action: AiAction }) {
  return <span class="own-done"><Check size={16} aria-hidden="true" /><span>{props.action.tool === "collections_create" ? "Made" : "Changed"} <CollectionLink action={props.action} /></span></span>;
}

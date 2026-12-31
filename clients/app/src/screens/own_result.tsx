// The first records of a collection made without an extension, in the answer
// that made or changed it.
import { createEffect, createMemo, createSignal, Match, on, Show, Switch } from "solid-js";
import type { Store } from "../store";
import type { AiAction } from "../types";
import type { Nav } from "./shell";
import { hostFor } from "../extensions/hosts";
import type { OwnCollection } from "../extensions/own";
import { todayOf } from "../needs";
import { useStore } from "../solid";
import { Button } from "~/ui/button";
import { ownListView } from "../views/generic/own_view";
import { RecordView } from "../views/generic/record_view";
import { useSource, type Source } from "../views/generic/sources";
import { DELETED, OwnParts, routeOf } from "./own_change";
import "../styles/saved_views.css";

// How many records an answer shows.
const FIRST = 5;

// The collection's first records, as its own page shows them in a narrow pane.
function FirstRecords(props: { store: Store; nav: Pick<Nav, "go" | "task" | "page">; own: OwnCollection }) {
  const store = useStore(props.store);
  const view = createMemo(() => ownListView(props.store, props.own, true), undefined, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const source = useSource(props.store, props.nav, view, () => null);
  // The other parts of a source follow what it reads, so they stay its own.
  const first = createMemo((): Source => Object.create(source(), { items: { value: () => source().items().slice(0, FIRST) } }));
  const more = () => source().items().length - FIRST;
  return (
    <>
      <RecordView view={view()} source={first()} size="medium" anchor="" today={todayOf(store())} weekStart="monday" tagColors={store().tagColors} onAnchor={() => {}} />
      <Show when={more() > 0}><Button variant="link" size="sm" tone="quiet" onClick={() => props.nav.go(routeOf(props.own.id))}>and {more()} more</Button></Show>
    </>
  );
}

export function OwnResult(props: { store: Store; nav: Pick<Nav, "go" | "task" | "page">; action: AiAction }) {
  const store = useStore(props.store);
  const collection = () => props.action.collection!;
  const host = () => (store(), hostFor(props.store));
  const own = () => host()?.ownCollection(collection().id);
  // The change can be known here before the collections are read again.
  const [read, setRead] = createSignal(false);
  createEffect(on(() => !!host() && !own(), (missing) => { if (missing) void host()!.readOwn().then(() => setRead(true)); }));
  const note = () => { const { note } = (props.action.result ?? {}) as { note?: unknown }; return typeof note === "string" ? note : ""; };
  return (
    <div class="own-result">
      <OwnParts parts={collection().parts} />
      <Switch>
        <Match when={note()}>{(text) => <p class="own-in">{text()}</p>}</Match>
        <Match when={own()}>{(own) => <FirstRecords store={props.store} nav={props.nav} own={own()} />}</Match>
        <Match when={collection().deleted || read()}><p class="own-in">{collection().deleted ? DELETED : host()?.ownMissing()}</p></Match>
      </Switch>
    </div>
  );
}

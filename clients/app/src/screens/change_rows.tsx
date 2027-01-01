// The changes that the AI proposes or made, as the rows of ui/result-row.tsx:
// the same in the chat, its card, a list, an extension's page and the history.
import { createEffect, createMemo, createSignal, createUniqueId, on, Show, type JSX } from "solid-js";
import { acceptVerb, groupLabel } from "../ai_session";
import { TIME_PASSED, timePassed } from "../event_times";
import { notice } from "../notify";
import { createPlace, PlaceProvider, ROW, usePlaced, type Rank } from "../one_place";
import { Leads } from "../one_place_links";
import { isSetClosed, setSetClosed } from "../result_folds";
import { useNow, useStore } from "../solid";
import type { Store } from "../store";
import type { AiAction, CalendarEvent } from "../types";
import { Button } from "~/ui/button";
import { ChangeSet } from "~/ui/change-set";
import { bulkWithUndo, decideMenu, heldReason } from "~/ui/proposal-item";
import { Decide, TimePassed } from "~/ui/proposal-row";
import { ResultRow, type ResultRowProps } from "~/ui/result-row";
import { BulkStatus } from "./ai_inline";
import { marks } from "./ai_marks";
import { changeWords } from "./entry_rows";

// What a set tells its rows. `alone`: the row has the buttons, as no other is
// with it. `mixed`: the set has other kinds of change, so each says its own.
export interface InSet { tick: JSX.Element | null; alone: boolean; mixed: boolean }

type ChangeRowProps = Partial<InSet> & Pick<ResultRowProps, "onOpen" | "field" | "lead" | "children" | "below" | "class"> & {
  store: Store;
  action: AiAction;
  // Awaited before a decision is sent, such as edits still saving.
  before?: (() => Promise<unknown>) | undefined;
  // The fields that `field` and `lead` show.
  leaveOut?: string[] | undefined;
  // The fields that stand over the set, for all its rows.
  above?: string[] | undefined;
  // False: not one of the places on the page that a change is shown at.
  marked?: boolean;
  quiet?: boolean | undefined;
  // In place of Decide, where the change is not one of this session's. Given
  // the row's name and the id of the line that describes them.
  buttons?: ((row: () => { name: string; describedBy: string | undefined }) => JSX.Element) | undefined;
};

// The event that a waiting change is about, asked for once where this device
// doesn't hold it, so that the row can say what it replaces.
export function eventBefore(store: Store, action: () => AiAction | undefined) {
  const [found, setFound] = createSignal<CalendarEvent>();
  createEffect(on(() => { const a = action(); return a?.status === "proposed" && a.tool === "events_update" && !a.remote && a.arguments.id; }, (id) => {
    if (typeof id !== "string" || store.offline || store.cachedEvents().some((e) => e.id === id)) return;
    const { generation } = store;
    void store.api.event(id).then((event) => { if (!store.stale(generation)) setFound(event); }, () => {});
  }));
  return found;
}

// The changes that waited in a row since the app started. Undo brings back one
// of them that was dismissed; of an older one the server can have let the
// contents go.
const waited = new Set<string>();

// One change, waiting or decided.
export function ChangeRow(props: ChangeRowProps) {
  const store = useStore(props.store);
  const action = () => props.action;
  const before = eventBefore(props.store, action);
  const words = createMemo(() => changeWords(store(), action(), { mixed: props.mixed, leaveOut: props.leaveOut, above: props.above, before: before() }));
  const stateId = createUniqueId();
  const describedBy = () => (words().state || words().was?.length || words().note ? stateId : undefined);
  const [el, setEl] = createSignal<HTMLElement>();
  const place = usePlaced() ?? createPlace(ROW, el);
  createEffect(() => { if (action().status === "proposed") waited.add(action().id); });
  const dismissedHere = () => action().status === "rejected" && waited.has(action().id);
  const putBack = async () => {
    const [failed] = await props.store.ai.bulk(`back:${action().id}`, [action()], "reopen");
    if (failed) notice({ kind: "failed", text: failed.error });
  };
  return (
    <ResultRow {...(props.marked === false ? {} : marks(action()))} class={props.class ?? "ai-item"} data-status={action().status}
      ref={(row) => { setEl(row); decideMenu(row, place, { store: props.store, get action() { return action(); }, before: props.before }); }}
      icon={words().icon} name={words().name} stateId={stateId} state={words().state} was={words().was} note={words().note} tone={words().tone ?? (action().status === "proposed" ? "ask" : undefined)}
      tick={props.tick} onOpen={props.onOpen} field={props.field} lead={props.lead} below={props.below}
      buttons={props.buttons ? props.buttons(() => ({ name: words().name, describedBy: describedBy() })) : (
        <PlaceProvider value={place}>
          <Show when={props.alone || action().status === "applied"}><Decide store={props.store} action={action()} before={props.before} name={words().name} describedBy={describedBy()} quiet={props.quiet} /></Show>
          <Show when={dismissedHere() && !action().read_updated_at}><span class="ai-decide"><Button variant="link" tone="quiet" size="sm" class="uc-result-act" aria-label={`Undo ${words().name}`} aria-describedby={describedBy()} onClick={() => void putBack()}>Undo</Button></span></Show>
        </PlaceProvider>
      )}>
      <TimePassed store={props.store} action={action()} />
      <Show when={heldReason(action())}>{(reason) => <span class="wait-reason">{reason()}</span>}</Show>
      <Show when={action().error}>{(error) => <span class="wait-reason err">{error()}</span>}</Show>
      {props.children}
    </ResultRow>
  );
}

// The changes of one answer, list or page: their rows, the buttons for all of
// them, and a line in their place once closed, which this device remembers by
// `of`. Those that another place on the screen decides are links to it.
export function ChangeRows(props: {
  store: Store;
  of: string;
  rank: Rank;
  actions: AiAction[];
  before?: (() => Promise<unknown>) | undefined;
  item: (action: AiAction, set: InSet) => JSX.Element;
  class?: string;
  // Within something that closes as a whole, such as an entry of the day.
  within?: boolean;
}) {
  const store = useStore(props.store);
  const now = useNow();
  const [el, setEl] = createSignal<HTMLElement>();
  // For a store that keeps nothing.
  const [closedHere, setClosedHere] = createSignal<boolean>();
  const open = createMemo(() => !!props.within || !(closedHere() ?? isSetClosed(store(), props.of)));
  const toggle = () => { const was = open(); setClosedHere(was); setSetClosed(props.store, props.of, was); };
  const proposed = createMemo(() => props.actions.filter((a) => a.status === "proposed"));
  // A message to another person is sent from its card only. Closed, this has no buttons.
  const place = createPlace(props.rank, el, () => (open() ? proposed().filter((a) => !a.reply).map((a) => a.id) : []));
  const there = createMemo(() => proposed().filter((a) => place.elsewhere(a.id)));
  const here = createMemo(() => (there().length ? props.actions.filter((a) => !there().includes(a)) : props.actions));
  const mixed = createMemo(() => here().length > 1 && here().some((a) => acceptVerb(a) !== "Add"));
  const running = () => !!store().ai.bulks.get(props.of)?.running;
  const line = createMemo(() => {
    const all = here(), waits = proposed(), done = all.filter((a) => a.status === "applied"), failed = all.filter((a) => a.status === "failed");
    const words = changeWords(store(), waits[0] ?? failed[0] ?? done[0] ?? all[0]!);
    const late = waits.length > 0 && waits.every((a) => timePassed(store(), a, now()));
    const todo = [waits.length && (late ? TIME_PASSED : `${waits.length} to review`), failed.length && `${failed.length} failed`].filter(Boolean).join(", ");
    return { icon: words.icon, name: words.name, state: todo || (done.length > 1 ? `and ${done.length - 1} more` : words.state ?? words.note), asks: waits.length > 0 };
  });
  return (
    <div class={props.class ?? "ai-group"} ref={setEl} data-settled={proposed().length ? undefined : ""}>
      <PlaceProvider value={place}>
        <Show when={here().length} fallback={<Leads place={place} actions={there()} />}>
          <ChangeSet label={groupLabel(here())} actions={here()} busy={running()} status={<BulkStatus store={props.store} bulkKey={props.of} />} layout="foot" ticks="quiet" primary shown={10}
            fold={{ open: open(), toggle: props.within ? undefined : toggle, line: line() }}
            leads={there().length ? <Leads place={place} actions={there()} /> : undefined}
            decide={(list, verb) => bulkWithUndo(props.store, props.of, list, verb, false, props.before)}
            item={(a, tick) => props.item(a, { tick, get alone() { return here().length === 1; }, get mixed() { return mixed(); } })}
            passed={(a, at) => timePassed(store(), a, at)} />
        </Show>
      </PlaceProvider>
    </div>
  );
}

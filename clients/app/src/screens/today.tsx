import { createMemo, createSignal, onMount, Show, type JSX } from "solid-js";
import { CalendarClock, RotateCcw } from "lucide-solid";
import { mountScreen, useNow, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import { TimelineScreen } from "./today_timeline";

// Today loads with the app (routes.ts); Autoplan loads on first use.
const autoplan = () => import("./autoplan");

export function Section(props: { title: string; count?: number; children: JSX.Element }) {
  return (
    <div class="section">
      <h2>{props.title}<Show when={props.count}><span class="count">{props.count}</span></Show></h2>
      {props.children}
    </div>
  );
}

export function Today(props: { store: Store; nav: Nav }) {
  const store = useStore(props.store);
  // The preview takes a moment to arrive; a second click would ask twice.
  const [planning, setPlanning] = createSignal(false);
  async function plan(run = async () => (await autoplan()).autoplanSheet(props.store, store().today?.date)) {
    setPlanning(true);
    try { await run(); } finally { setPlanning(false); }
  }

  const now = useNow();
  // Loaded after the page, as only the menu needs it.
  const [later, setLater] = createSignal<typeof import("./move_later")>();
  onMount(() => void import("./move_later").then(setLater, () => {}));
  const [moving, setMoving] = createSignal<HTMLElement>();
  const moveLater = createMemo(() => later()?.moveLaterAction(store(), now(), setMoving) ?? []);

  return (<>
    <TimelineScreen store={props.store} nav={props.nav} actions={(_, isToday) => isToday ? [
      // Autoplan fills today's free time; other days have none to fill from here.
      { label: "Autoplan", icon: CalendarClock, collapse: "medium" as const, title: store().offline ? "Needs a connection" : "Schedule unscheduled tasks into today's free time", disabled: store().offline || planning(), run: () => plan() },
      { label: "Replan", icon: RotateCcw, collapse: "full" as const, ...(store().offline && { title: "Needs a connection" }), disabled: store().offline || planning(), run: () => plan(async () => (await autoplan()).resetMyDay(props.store)) },
      ...moveLater()
    ] : []} />
    <Show when={moving()}>{(anchor) => later()!.MoveLater({ store: props.store, anchor: anchor(), onClose: () => setMoving() })}</Show>
  </>);
}

export function todayScreen(store: Store, nav: Nav) {
  return mountScreen(() => <Today store={store} nav={nav} />);
}

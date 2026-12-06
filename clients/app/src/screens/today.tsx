import { createSignal, Show, type JSX } from "solid-js";
import { CalendarClock } from "lucide-solid";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import { autoplanSheet } from "./autoplan";
import { TimelineScreen } from "./today_timeline";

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
  async function plan() {
    setPlanning(true);
    try { await autoplanSheet(props.store, store().today?.date); } finally { setPlanning(false); }
  }

  return (
    <TimelineScreen store={props.store} nav={props.nav} actions={(_, isToday) => isToday ? [
      // Autoplan fills today's free time; other days have none to fill from here.
      { label: "Autoplan", icon: CalendarClock, collapse: "medium" as const, title: store().offline ? "Autoplan needs the server" : "Schedule unscheduled tasks into today's free time", disabled: store().offline || planning(), run: plan }
    ] : []} />
  );
}

export function todayScreen(store: Store, nav: Nav) {
  return mountScreen(() => <Today store={store} nav={nav} />);
}

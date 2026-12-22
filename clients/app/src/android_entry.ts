// What a home-screen widget asked the app to open (MainActivity.kt
// `ACTION_ASK`, `ACTION_OPEN`). Any app on the phone can send these intents,
// so a question is only put in the box, and a route is opened only when it
// has one of the shapes below, which show something and change nothing.
import { askEntry, navEntry } from "./entry_point";
import { isoDate, localDay } from "./format";
import { attempt } from "./notify";
import { openEvent } from "./screens/open_reference";
import type { Nav } from "./screens/shell";
import type { Store } from "./store";

const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const DAY = "\\d{4}-\\d{2}-\\d{2}";
const CALENDAR = new RegExp(`^calendar/(${DAY})$`);
const TASK = new RegExp(`^task/(${UUID})$`);
const EVENT = new RegExp(`^event/(${UUID})/(${DAY})$`);

export const dayRoute = (date: string) => `calendar/${date}`;
// A record this device made and has not sent yet has no id of the server's:
// its row opens the day.
export const taskRoute = (id: string, date: string) => (TASK.test(`task/${id}`) ? `task/${id}` : dayRoute(date));
export const eventRoute = (id: string, date: string) => (EVENT.test(`event/${id}/${date}`) ? `event/${id}/${date}` : dayRoute(date));

const realDay = (date: string) => isoDate(localDay(date)) === date;

function openRoute(store: Store, route: string) {
  const task = TASK.exec(route)?.[1];
  if (task) return navEntry.send((nav) => nav.task(task));
  const [, id, day] = EVENT.exec(route) ?? [];
  const date = day ?? CALENDAR.exec(route)?.[1];
  if (!date || !realDay(date)) return;
  navEntry.send((nav: Nav) => {
    nav.open("calendar", { filter: { date } });
    // The day shows while the event is looked up, and stays when it is gone.
    if (id) void attempt(async () => {
      const calendar = await store.calendar(date, date);
      const event = calendar.days[0]?.events.find((e) => e.id === id);
      if (event) await openEvent(store, nav, event);
    });
  });
}

// `json`: Host.takeEntry's {"ask": question} or {"open": route}.
export function runEntry(store: Store, json: string) {
  const { ask, open } = JSON.parse(json) as { ask?: unknown; open?: unknown };
  if (typeof ask === "string") askEntry.send(ask);
  else if (typeof open === "string") openRoute(store, open);
}

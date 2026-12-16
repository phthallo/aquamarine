import { Store } from "../store";
import { CalendarView } from "../screens/calendar";
import { addDays } from "../calendar";
import { isoDate } from "../format";
import { instant } from "../zone";
import { NOOP_NAV, previewRecords, SAMPLE_DAY } from "../ui/today_preview";
import type { Calendar, CalendarEvent, Task } from "../types";
import { HOME_CSS, type Mount } from "./frame";

// The Calendar screen with a student's week: lectures and a tutorial as
// events, and coursework on the days it is due. The store is in memory and
// answers the calendar from this sample instead of the server.

const LECTURES: [number, string, string, number][] = [[0, "Lecture 7", "09:00", 50], [2, "Lecture 8", "09:00", 50], [2, "Tutorial", "14:00", 50], [4, "Lab", "11:00", 120]];
const DUE: [number, string][] = [[1, "Read chapter 4.2"], [3, "Problem set 7"], [4, "Lab report"]];

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; }
  };
}

function sample(from: string, to: string, zone: string): Calendar {
  const today = isoDate(new Date());
  const days: Calendar["days"] = [];
  for (let d = from, i = 0; d <= to; d = addDays(d, 1), i++) {
    const at = (hm: string, plus = 0) => {
      const [h, m] = hm.split(":").map(Number);
      return new Date(instant(d, h!, m! + plus, zone).getTime()).toISOString();
    };
    const offset = i % 7;
    const events: CalendarEvent[] = LECTURES.filter(([day]) => day === offset).map(([, title, hm, minutes]) => ({ id: `e-${d}-${title}`, title, starts_at: at(hm), ends_at: at(hm, minutes) }));
    const due: Task[] = DUE.filter(([day]) => day === offset).map(([, title]) => ({ id: `t-${d}-${title}`, title, status: "planned", tags: [], due_on: d, duration_minutes: 60 }));
    days.push({ date: d, events, scheduled: [], due });
  }
  return { from, to, today, hours: [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18], days };
}

function previewStore() {
  const store = new Store(memoryStorage());
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const { me, today, pages } = previewRecords(SAMPLE_DAY, isoDate(new Date()), zone);
  store.me = me;
  store.today = today;
  store.pages = new Map(pages.map((p) => [p.id, p]));
  store.syncedAt = new Date();
  const answer = (from: string, to: string, z?: string) => sample(from, to, z || zone);
  store.calendar = async (from, to, z) => answer(from, to, z);
  store.keptCalendar = (from, to, z) => answer(from, to, z);
  return store;
}

export function mountCalendar(slot: HTMLElement, mount: Mount) {
  const store = previewStore();
  mount(slot, () => (
    <div class="app-preview is-bare calendar-copy" aria-hidden="true" inert>
      <div class="workspace"><div class="leaf main-leaf"><div class="leaf-body"><div class="main"><div class="page">
        <CalendarView store={store} nav={NOOP_NAV} />
      </div></div></div></div></div>
    </div>
  ), HOME_CSS);
}

// The entries whose results the person closed, by day and stamp, on this
// device. Every other entry's are open.
import type { Store } from "./store";

const NAME = "closed_results";
type Closed = Record<string, string[]>;

function read(store: Store): Closed {
  const key = store.keptKey(NAME);
  try { return JSON.parse((key && store.read(key)) || "{}") as Closed; } catch { return {}; }
}

export const isClosed = (store: Store, day: string, anchor: string) => !!read(store)[day]?.includes(anchor);

function write(store: Store, day: string, change: (anchors: string[]) => string[]) {
  const key = store.keptKey(NAME), { [day]: was = [], ...all } = read(store);
  const now = change(was);
  if (!key || now.join() === was.join()) return;
  if (now.length) all[day] = now;
  store.write(key, Object.keys(all).length ? JSON.stringify(all) : null);
  store.changed();
}

export const setClosed = (store: Store, day: string, anchor: string, closed: boolean) =>
  write(store, day, (was) => [...was.filter((a) => a !== anchor), ...(closed ? [anchor] : [])]);

// Forgets the entries of a day that are not among `anchors` any more.
export const keepClosed = (store: Store, day: string, anchors: string[]) => write(store, day, (was) => was.filter((a) => anchors.includes(a)));

// The sets of changes that the person closed, by what each is of. The oldest
// are forgotten.
const SETS = "closed_sets", KEPT = 200;
const closedSets = (store: Store): string[] => {
  const key = store.keptKey(SETS);
  try { return JSON.parse((key && store.read(key)) || "[]") as string[]; } catch { return []; }
};
export const isSetClosed = (store: Store, set: string) => closedSets(store).includes(set);
export function setSetClosed(store: Store, set: string, closed: boolean) {
  const key = store.keptKey(SETS), rest = closedSets(store).filter((of) => of !== set);
  if (!key) return;
  store.write(key, JSON.stringify(closed ? [...rest, set].slice(-KEPT) : rest));
  store.changed();
}

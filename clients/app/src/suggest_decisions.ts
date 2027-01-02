// What the person did with each suggestion on a note, kept on the server so
// a dismissed one stays dismissed on every device. One list per note, read
// when first needed and again after a while away, and added to as decisions
// are made.
import { createSignal, untrack, type Accessor, type Setter } from "solid-js";
import { ApiError } from "./api";
import { isLocal, type Store } from "./store";
import type { PolicyKind } from "./suggest_policy";
import type { SuggestionDecision, SuggestionVerdict } from "./types";

// The server keeps this many per person and note, and line values apart
// from the rest.
const LIMIT = 200;
const VALUE_LIMIT = 2000;
// Coming back to the window reads the lists again after this long.
const AWAY_MS = 5 * 60_000;

// Starts the key of a line that Capture made a task from and Undo took back.
// Apart from a dismissal by hand, which capturing the words again must leave.
export const UNDONE_LINE = "undone|task|";
const undoneLine = (d: SuggestionDecision) => !!d.data?.key?.startsWith(UNDONE_LINE);

// A dismissal by hand is the last to go, as on the server.
const capped = (list: SuggestionDecision[]) => {
  const byHand = (d: SuggestionDecision) => d.kind !== "value" && d.decision === "dismissed" && !undoneLine(d);
  let values = 0;
  let others = 0;
  let room = LIMIT - list.filter(byHand).length;
  return list.filter((d) => (d.kind === "value" ? ++values <= VALUE_LIMIT : byHand(d) ? ++others <= LIMIT : --room >= 0));
};

// A decision the server does not have yet; without `row`, one to delete.
interface Unsent { account: string; page: string; id: string; row: SuggestionDecision | null; change: boolean; tried: boolean }

// Refused for good, such as a note deleted meanwhile, or a create whose
// first answer was lost and whose id is taken by itself.
const refused = (e: unknown) => e instanceof ApiError && e.status >= 400 && e.status < 500 && ![401, 408, 429].includes(e.status);

// Raised to have every list read again when it is next looked at.
const [round, setRound] = createSignal(0);

class Outgoing {
  private list: Unsent[] = [];
  private sending = false;
  private online: boolean;
  private syncedAt: Date | null;
  private readAt = Date.now();

  constructor(private store: Store) {
    this.online = store.online();
    this.syncedAt = store.syncedAt;
    store.subscribe(() => this.look());
    if (typeof window === "undefined") return;
    const back = () => { if (!document.hidden && Date.now() - this.readAt > AWAY_MS) this.reread(); };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
  }

  private reread() {
    this.readAt = Date.now();
    setRound((n) => n + 1);
  }

  private look() {
    const { store } = this;
    const online = store.online();
    const synced = store.syncedAt !== this.syncedAt;
    if (online && !this.online) this.reread();
    this.online = online;
    this.syncedAt = store.syncedAt;
    if (this.list.some((u) => (u.tried ? synced && online : !isLocal(store.serverId(u.page))))) void this.send();
  }

  has(id: string) { return this.list.some((u) => u.id === id && u.row); }
  deletes(id: string) { return this.list.some((u) => u.id === id && !u.row); }

  // A later decision on the same row takes the place of one still waiting.
  add(page: string, id: string, row: SuggestionDecision | null, change = false, account = this.store.accountId ?? "") {
    const waiting = this.list.find((u) => u.id === id);
    this.list = this.list.filter((u) => u !== waiting);
    const never = waiting?.row && !waiting.change && !waiting.tried;
    if (never && !row) return;
    this.list.push({ account, page, id, row, change: change && !never, tried: false });
    void this.send();
  }

  private async send() {
    if (this.sending) return;
    this.sending = true;
    const met = new Set<Unsent>();
    try {
      for (;;) {
        const { store } = this;
        const next = this.list.find((u) => !met.has(u) && u.account === store.accountId && !isLocal(store.serverId(u.page)));
        if (!next) return;
        met.add(next);
        const done = await this.sendOne(next).then(() => true, refused);
        if (done) this.list = this.list.filter((u) => u !== next);
      }
    } finally {
      this.sending = false;
    }
  }

  private async sendOne(u: Unsent) {
    const { api } = this.store;
    const page = this.store.serverId(u.page);
    u.tried = true;
    if (!u.row) return void (await api.deleteSuggestionDecision(page, u.id));
    if (u.change) {
      try {
        return void (await api.updateSuggestionDecision(page, u.row));
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 404)) throw e;
      }
    }
    await api.createSuggestionDecision(page, u.row);
  }
}

const outgoing = new WeakMap<Store, Outgoing>();
function outgoingOf(store: Store): Outgoing {
  let o = outgoing.get(store);
  if (!o) outgoing.set(store, (o = new Outgoing(store)));
  return o;
}

interface Entry { page: string; list: Accessor<SuggestionDecision[]>; set: Setter<SuggestionDecision[]>; round: number; reading?: Promise<void> }

function newEntry(page: string): Entry {
  const [list, set] = createSignal<SuggestionDecision[]>([]);
  return { page, list, set, round: -1 };
}

// Reads the server's list into `e`, once per round. What was decided here
// since the reading began, or has not reached the server, stays as it is.
function read(store: Store, e: Entry, rows: () => Promise<SuggestionDecision[]>, tidy: (list: SuggestionDecision[]) => SuggestionDecision[]) {
  const out = outgoingOf(store);
  if (e.round === round()) return;
  e.round = untrack(round);
  const had = new Set(untrack(e.list).filter((d) => !out.has(d.id)));
  e.reading = rows().then((found) => {
    e.set((now) => {
      const mine = now.filter((d) => !had.has(d) || out.has(d.id));
      const ids = new Set(mine.map((d) => d.id));
      return tidy([...mine, ...found.filter((d) => !ids.has(d.id) && !out.deletes(d.id))]);
    });
  }, () => { /* offline: what this device has */ });
}

const notes = new Map<string, Entry>();

// `account`: the note's workspace. Only the open one's lists can be read.
function entry(store: Store, pageId: string, account = store.accountId ?? ""): Entry {
  const page = store.serverId(pageId);
  const key = `${account}/${page}`;
  let e = notes.get(key);
  if (!e) {
    // The list of a note made on this device moves to the id the server gave.
    const from = [...notes].find(([k, x]) => isLocal(x.page) && k === `${account}/${x.page}` && store.serverId(x.page) === page);
    if (from) notes.delete(from[0]);
    e = from?.[1] ?? newEntry(page);
    e.page = page;
    notes.set(key, e);
  }
  if (!isLocal(page) && account === (store.accountId ?? "")) read(store, e, () => store.api.suggestionDecisions(page), capped);
  return e;
}

// After a refusal was taken back by its id.
export const readAgain = () => void setRound((n) => n + 1);

// The note's decisions, newest first.
export function noteDecisions(store: Store, pageId: string, account?: string): Accessor<SuggestionDecision[]> {
  return () => entry(store, pageId, account).list();
}

// The same once the server's list is in, or can't be read. `again`: also when
// it was read before, as another device may have added to it since.
export async function decisionsRead(store: Store, pageId: string, again = false): Promise<SuggestionDecision[]> {
  const known = again && notes.get(`${store.accountId ?? ""}/${store.serverId(pageId)}`);
  if (known) {
    await known.reading;
    known.round = -1;
  }
  const e = entry(store, pageId);
  await e.reading;
  return e.list();
}

// A person with no entry in People, whose dismissal holds in every note.
const isNewPerson = (d: SuggestionDecision) => d.kind === "person" && d.decision === "dismissed" && !!d.data?.about?.names?.length && !d.data.about.record;

// The people not in People that were dismissed in any note, and what was
// refused on none, newest first: these hold in every note.
const everywhere = new Map<string, Entry>();

function peopleEntry(store: Store, key = store.accountId ?? ""): Entry {
  let e = everywhere.get(key);
  if (!e) everywhere.set(key, (e = newEntry("")));
  if (key === (store.accountId ?? "")) read(store, e, () => store.api.get<SuggestionDecision[]>("/suggestion_decisions/people"), (list) => list.filter((d) => isNewPerson(d) || d.page_id === null));
  return e;
}

export function dismissedElsewhere(store: Store, account?: string): Accessor<SuggestionDecision[]> {
  return () => peopleEntry(store, account).list();
}

// The same once the server's list is in, or can't be read.
export async function elsewhereRead(store: Store): Promise<SuggestionDecision[]> {
  const e = peopleEntry(store);
  await e.reading;
  return e.list();
}

type Data = NonNullable<SuggestionDecision["data"]>;

export function recordDecision(store: Store, pageId: string, kind: SuggestionDecision["kind"], decision: SuggestionVerdict, data: Data, account?: string): SuggestionDecision {
  const e = entry(store, pageId, account);
  // A line keeps one value row, changed in place, so editing a value again
  // and again does not add rows.
  const kept = kind === "value" ? e.list().find((d) => d.kind === "value" && d.data?.key === data.key) : undefined;
  const row: SuggestionDecision = { id: kept?.id ?? crypto.randomUUID(), kind, decision, data, created_at: kept?.created_at ?? new Date().toISOString() };
  const now = [row, ...untrack(e.list).filter((d) => d.id !== row.id)];
  const list = capped(now);
  const out = outgoingOf(store);
  // The server can't tell a sealed undone line from a dismissal by hand, so
  // those without room are deleted here, before it has to choose.
  for (const d of now) if (d !== row && undoneLine(d) && !list.includes(d)) out.add(pageId, d.id, null, false, account);
  // Before the lists change, so that a reading under way leaves the row in.
  if (list.includes(row)) out.add(pageId, row.id, row, !!kept, account);
  e.set(list);
  if (isNewPerson(row)) peopleEntry(store, account).set((now) => [{ ...row, page_id: pageId }, ...now]);
  return row;
}

// Takes these dismissals back, in the note and in the list of people.
export function removeDecisions(store: Store, pageId: string, rows: SuggestionDecision[]) {
  const here = entry(store, pageId);
  const people = peopleEntry(store);
  const page = store.serverId(pageId);
  const gone = new Map(rows.map((d) => [d.id, d.page_id ?? page]));
  here.set((now) => now.filter((d) => !gone.has(d.id)));
  people.set((now) => now.filter((d) => !gone.has(d.id)));
  for (const [id, from] of gone) {
    notes.get(`${store.accountId ?? ""}/${store.serverId(from)}`)?.set((now) => now.filter((d) => d.id !== id));
    outgoingOf(store).add(from, id, null);
  }
}

// What was decided for each line's value, by its key: the newest row wins.
export interface DecidedValue { id: string; decision: SuggestionVerdict; number: number | null; unit: string | null; written: boolean }
export function decidedValues(list: SuggestionDecision[]): Map<string, DecidedValue> {
  const out = new Map<string, DecidedValue>();
  for (const d of list) {
    if (d.kind !== "value" || !d.data || out.has(d.data.key)) continue;
    const number = typeof d.data.number === "number" && Number.isFinite(d.data.number) ? d.data.number : null;
    out.set(d.data.key, { id: d.id, decision: d.decision, number, unit: typeof d.data.unit === "string" ? d.data.unit : null, written: d.data.written === true });
  }
  return out;
}

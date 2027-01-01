// The ink of each note, task, calendar and extension view, loaded when its
// surface first shows and kept on this device in IndexedDB for the most
// recently opened ones.
//
// The device copy holds the rows as the server sent them, so where the
// target's collection is end-to-end encrypted it holds ciphertext, opened
// on every read, as the snapshot does with notes. Writes show at once and
// are sent in order; one the server could not be reached for waits in the
// copy, sealed as it would have been sent, and is sent again on the next
// load or sync. A write that could not be sealed (keys not loaded) waits in
// memory only, and is sealed on a later sync. A group the server refuses stays
// in the copy and on screen with the server's reason, and is not sent again.
import { createSignal, getOwner, onCleanup, untrack, type Accessor, type Setter } from "solid-js";
import { ApiError, staysQueued } from "../api";
import { keysFor } from "../collection_keys";
import { request } from "../idb";
import { errorText, notice } from "../notify";
import type { Store } from "../store";
import { QUIET_CHANGE, webLocks } from "../store/shared";
import type { Change } from "../types";
import { onInkChange } from "./feed";
import type { InkData } from "./group";
import { targets, waitingKeys } from "./waiting";

export type TargetKind = "page" | "task" | "event" | "day" | "record";
// What a group is on. `field` is the part of it: an event's "block" or
// "description" (with "@" and the date of one occurrence of a repeating
// event), a day's date (`id` is then the workspace), a record's part of a
// view. A record's ink is sealed under its collection's key, so a record
// target names its extension and collection.
export interface Target { kind: TargetKind; id: string; field?: string; extension?: string; collection?: string }
// The groups one surface shows: one target's, every group of a kind (all
// of the calendar's), or the groups on one extension's records.
export interface Scope { kind: TargetKind; id?: string; extension?: string }

export interface InkGroup {
  id: string;
  target_kind: TargetKind;
  target_id: string;
  field?: string;
  // A record's extension and collection.
  extension_id?: string;
  collection?: string;
  user_id: string | null;
  data: InkData | null;
  // Sealed under a key this device does not hold.
  locked?: boolean;
  updated_at?: string;
}

type Raw = Record<string, unknown>;
// A write waiting to be sent: the request body, sealed when it had to be.
// `uid` tells it from every other write, so that two tabs can match theirs.
// `by`: who made it (Store.writer). Members of one workspace share a device's
// copy, and a write shows and is sent only for the person who made it.
// `refused`: why the server refused the group for good.
type Op = { uid: string; id: string; by: string; refused?: string } & ({ method: "POST"; body: Raw } | { method: "DELETE" });
// One that is not sealed yet.
type Held = { uid: string; id: string; by: string; method: "POST"; body: { data: InkData; target: Target } };
// `done`: the last writes that were sent or withdrawn, by `uid`. Only these
// are known not to wait any more: the browser can clear the copy.
interface Kept { rows: Raw[]; pending: Op[]; done?: string[]; at: number }

// Targets kept on the device; the least recently opened go first.
const KEPT = 200;
const DONE = 500;
const PAGE = 200;
// How long sending waits for the device copy to answer.
const COPY_WAIT = 1000;

const answered = (copy: Promise<unknown>) => Promise.race([copy, new Promise((r) => setTimeout(r, COPY_WAIT))]);

// The copy at `key`, without the writes kept before they had a `by`: anyone
// who used the workspace on this device may have made those.
async function kept(store: IDBObjectStore, key: string): Promise<Kept | undefined> {
  const copy = await request(store.get(key) as IDBRequest<Kept | undefined>);
  return copy && { ...copy, pending: copy.pending.filter((op) => op.by) };
}

// Joins what this tab has with the device copy, in one transaction, so that
// tabs never overwrite each other's waiting writes. `dropped`: another tab
// sent or withdrew a write that waited here. `added`: another tab left one,
// which waits here too now.
async function writeKept(e: Entry) {
  let dropped = false;
  let added = false;
  try {
    await targets.transaction("readwrite", async (store, tx) => {
      const committed = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
      // Where a request below fails first, nothing awaits it.
      committed.catch(() => {});
      const copy = await kept(store, e.key);
      const done = new Set([...(copy?.done ?? []), ...e.done]);
      const mine = e.pending.filter((op) => op === e.current || !done.has(op.uid));
      dropped = mine.length < e.pending.length;
      const own = new Set(mine.map((op) => op.uid));
      const others = (copy?.pending ?? []).filter((op) => !own.has(op.uid) && !done.has(op.uid));
      added = others.length > 0;
      // Another tab sent it and the server refused it.
      for (const { uid, refused } of copy?.pending ?? []) if (refused) for (const op of mine) if (op.uid === uid) op.refused = refused;
      e.pending = [...others, ...mine];
      const saved = new Set(e.pending.map((op) => op.uid));
      const told = [...e.done];
      await request(store.put({ rows: e.rows, pending: e.pending, done: [...done].slice(-DONE), at: Date.now() } satisfies Kept, e.key));
      const all = await request(store.getAll() as IDBRequest<Kept[]>);
      if (all.length > KEPT) {
        const keys = await request(store.getAllKeys());
        // Never drop a target with writes still to send.
        const old = keys.map((k, i) => [k, all[i]] as const).filter(([, k]) => !k.pending.length).sort((a, b) => a[1].at - b[1].at);
        for (const [k] of old.slice(0, all.length - KEPT)) store.delete(k);
      }
      await committed;
      e.saved = saved;
      for (const uid of told) e.done.delete(uid);
    });
  } catch { /* kept for this session only */ }
  return { dropped, added };
}

// One tab at a time sends a scope's writes, so that a write is never sent
// by a second tab while the first waits for its answer.
function alone<T>(e: Entry, work: () => Promise<T>): Promise<T> {
  const locks = webLocks();
  return locks ? locks.request(`aquamarine-ink:${e.key}`, {}, work) as Promise<T> : Promise.resolve().then(work);
}

interface Entry {
  scope: Scope;
  key: string;
  // The server and workspace the scope is in: its writes go nowhere else.
  workspace: string;
  list: Accessor<InkGroup[]>;
  set: Setter<InkGroup[]>;
  rows: Raw[];
  pending: Op[];
  // The waiting write being sent.
  current: Op | null;
  // Writes of `pending` that the device copy holds.
  saved: Set<string>;
  // Writes sent or withdrawn that the device copy may still hold.
  done: Set<string>;
  held: Held[];
  loading: Promise<void> | null;
  // The device copy was read. Until then it can hold writes this session has
  // not seen, so it is not written.
  read: boolean;
  reading: Promise<boolean> | null;
  // Groups added or removed before the device copy was read: what it says of
  // them is out of date.
  touched: Set<string>;
  // `rows` are the server's, newer than the device copy's.
  refreshed: boolean;
  sending: Promise<boolean> | null;
  // The surfaces that show it now. The server is asked only while there is one.
  open: number;
  // `rows` may lack a change: the server has to be asked.
  unread: boolean;
  asking: Promise<void> | null;
  // `Store.cursorsRead` when the server was last asked.
  asked: number;
  // The changes since the last answer was asked for, by group, which an answer
  // can be too old to have. `n` orders them, `row` is null for a deletion, and
  // `group` is one the feed brought opened, which can't go in `rows`.
  since: Map<string, { n: number; row?: Raw | null; group?: InkGroup }>;
}

// Whether a group belongs to what a scope shows.
function within(scope: Scope, g: { target_kind: string; target_id: string; extension_id?: string }) {
  return g.target_kind === scope.kind && (!scope.id || g.target_id === scope.id) && (!scope.extension || g.extension_id === scope.extension);
}

// Reads back `InkCache.key` without its workspace.
function scopeOf(key: string): Scope {
  const [, kind, rest] = /^(\w+):(.*)$/s.exec(key)!;
  const end = kind === "record" ? rest.lastIndexOf(":") : -1;
  const id = end < 0 ? rest : rest.slice(0, end);
  return { kind: kind as TargetKind, ...(id !== "*" && { id }), ...(end >= 0 && { extension: rest.slice(end + 1) }) };
}

// The target a waiting write is for: kept with it while it could not be
// sealed, else read back from the request body.
function targetOf(body: Raw): Target {
  if (body.target) return body.target as Target;
  return { kind: body.target_kind as TargetKind, id: body.target_id as string, ...(typeof body.field === "string" && { field: body.field }) };
}

export class InkCache {
  private entries = new Map<string, Entry>();
  private changes = 0;
  private stop: () => void;

  constructor(private store: Store) {
    const stopFeed = onInkChange((c) => this.heard(c));
    const online = () => { this.retry(); void this.sendKept(); };
    window.addEventListener("online", online);
    let workspace = this.workspace();
    let person = store.personId();
    let synced = store.syncedAt;
    const changed = () => {
      const learned = person !== store.personId() && store.personId() != null;
      person = store.personId();
      if (learned) this.recognised();
      if (workspace !== this.workspace()) {
        workspace = this.workspace();
        // No workspace is open once a session ended. What it showed must not
        // stay for the next person, whose keys may not open it.
        if (!store.accountId) for (const e of this.entries.values()) e.set([]);
        this.returned();
      } else if (learned) {
        for (const e of this.entries.values()) void this.show(e);
        this.retry();
      } else if (synced !== store.syncedAt) {
        this.retry();
      }
      synced = store.syncedAt;
    };
    store.addEventListener("change", changed);
    store.addEventListener(QUIET_CHANGE, changed);
    this.stop = () => {
      stopFeed();
      window.removeEventListener("online", online);
      store.removeEventListener("change", changed);
      store.removeEventListener(QUIET_CHANGE, changed);
    };
    if (person != null) this.recognised();
    void this.sendKept();
  }

  close() { this.stop(); }

  private workspace() { return `${this.store.server ?? ""}|${this.store.accountId ?? ""}|`; }
  private here(e: Entry) { return e.workspace === this.workspace(); }
  private mine(op: Op | Held) { return this.store.wrote(op.by) === true; }
  private sendable(e: Entry) { return e.pending.find((op) => !op.refused && this.mine(op)); }

  // Puts the person's id on their writes once it is known, and drops the
  // writes that no one can be found to have made. True when the device copy
  // has to be written for it.
  private claim(e: Entry) {
    const person = this.store.personId();
    let changed = false;
    const claimed = <T extends Op | Held>(ops: T[]) => ops.filter((op) => {
      const mine = this.store.wrote(op.by);
      if (mine && person && op.by !== person) {
        op.by = person;
        changed = true;
      }
      if (mine !== null || op === e.current) return true;
      e.done.add(op.uid);
      changed = true;
      return false;
    });
    e.pending = claimed(e.pending);
    e.held = claimed(e.held);
    return changed;
  }

  // The app knows who is signed in. The session's writes get the person's id
  // in every workspace, also where this tab has not read the device copy: once
  // the session ends, no one can tell whose they are.
  private recognised() {
    for (const e of this.entries.values()) if (this.claim(e)) void this.keep(e);
    const person = this.store.personId()!;
    const session = this.store.sessionWriter;
    targets.transaction("readwrite", async (store) => {
      const [keys, copies] = await Promise.all([request(store.getAllKeys()), request(store.getAll() as IDBRequest<Kept[]>)]);
      await Promise.all(copies.map((copy, i) => {
        const own = copy.pending.filter((op) => op.by === session);
        for (const op of own) op.by = person;
        return own.length ? request(store.put(copy, keys[i])) : null;
      }));
    }).catch(() => { /* claimed where a scope is loaded */ });
  }

  // A single target keeps the key it had before scopes, so its device copy stays.
  private key(s: Scope) { return `${this.workspace()}${s.kind}:${s.id ?? "*"}${s.extension ? `:${s.extension}` : ""}`; }

  // The scope's groups, loaded on first use, and kept in step with the server
  // until the owner that asked is disposed.
  groups(scope: Scope): Accessor<InkGroup[]> {
    const e = this.entry(scope);
    if (!e.open++) untrack(() => this.opened(e));
    // Later, because a memo that runs again cleans up before it asks again.
    if (getOwner()) onCleanup(() => queueMicrotask(() => { e.open--; }));
    return e.list;
  }

  // Reads what changed while no surface showed the scope. What it had stays
  // on screen until the answer.
  private opened(e: Entry) {
    if (e.unread) void e.loading!.then(() => this.read(e));
  }

  // Whether a write of this person's to the group is still to be sent.
  private waits(e: Entry, id: string) { return [...e.pending, ...e.held].some((op) => op.id === id && this.mine(op)); }

  private entry(scope: Scope): Entry {
    const key = this.key(scope);
    let e = this.entries.get(key);
    if (e) return e;
    const [list, set] = createSignal<InkGroup[]>([]);
    e = { scope: { kind: scope.kind, ...(scope.id && { id: scope.id }), ...(scope.extension && { extension: scope.extension }) }, key, workspace: this.workspace(), list, set, rows: [], pending: [], current: null, saved: new Set(), done: new Set(), held: [], loading: null, read: false, reading: null, touched: new Set(), refreshed: false, sending: null, open: 0, unread: true, asking: null, asked: -1, since: new Map() };
    this.entries.set(key, e);
    e.loading = this.load(e);
    return e;
  }

  // Shows what the device kept, then what the server has.
  private async load(e: Entry) {
    await answered(this.recall(e));
    await this.send(e);
    await this.read(e);
  }

  // Reads the device copy once and joins it with what this session has. False
  // when it could not be read; the next call tries again.
  private recall(e: Entry): Promise<boolean> {
    if (e.read) return Promise.resolve(true);
    return (e.reading ??= targets.transaction("readonly", (store) => kept(store, e.key)).then(async (copy) => {
      e.read = true;
      if (copy) {
        e.saved = new Set(copy.pending.map((op) => op.uid));
        for (const op of copy.pending) if (e.touched.has(op.id)) e.done.add(op.uid);
        e.pending = [...copy.pending.filter((op) => !e.touched.has(op.id)), ...e.pending];
        if (!e.refreshed) e.rows = [...copy.rows.filter((r) => !e.touched.has(String(r.id)) && !e.rows.some((mine) => mine.id === r.id)), ...e.rows];
      }
      e.touched.clear();
      if (this.claim(e)) void this.keep(e);
      if (copy) await this.show(e);
      return true;
    }, () => false).finally(() => { e.reading = null; }));
  }

  // Writes the device copy. Where it could not be read before, what waited in
  // it is joined first, and sent.
  private async keep(e: Entry) {
    const late = !e.read;
    if (!(await this.recall(e))) return;
    const { dropped, added } = await writeKept(e);
    if (added && this.claim(e)) await writeKept(e);
    if (added) await this.show(e);
    if (dropped || added || (late && this.sendable(e))) void this.send(e).then(() => this.refresh(e));
  }

  // Reads the scope's groups from the server again, now or when it next opens.
  private refresh(e: Entry): Promise<void> {
    e.unread = true;
    return this.read(e);
  }

  private read(e: Entry): Promise<void> {
    if (!e.unread || !e.open || !this.here(e)) return e.asking ?? Promise.resolve();
    return (e.asking ??= this.ask(e));
  }

  private async ask(e: Entry) {
    try {
      // Once more where something changed meanwhile. What changes during that
      // one is read after the next sync: a person who keeps drawing would
      // otherwise have it asked without end.
      for (let i = 0; i < 2 && e.unread && e.open; i++) {
        // Asked before a refresh has its cursor, it would be asked again.
        await answered(Promise.resolve(this.store.cursorRead));
        if (!this.here(e)) return;
        const before = this.changes;
        e.unread = false;
        e.asked = this.store.cursorsRead;
        const rows = await this.fetched(e.scope).catch(() => null);
        if (!rows || !this.here(e)) {
          e.unread = true;
          return; /* the device copy stays */
        }
        for (const [id, change] of e.since) if (change.n <= before) e.since.delete(id);
        const newer = [...e.since].filter(([, change]) => change.row !== undefined);
        const ids = new Set(newer.map(([id]) => id));
        e.rows = [...rows.filter((r) => !ids.has(String(r.id))), ...newer.flatMap(([, { row }]) => (row ? [row] : []))];
        e.refreshed = true;
        // Refused, and there all the same: the answer to an earlier attempt was lost.
        for (const op of e.pending) if (op.refused && rows.some((r) => r.id === op.id)) e.done.add(op.uid);
        e.pending = e.pending.filter((op) => !e.done.has(op.uid));
        await this.show(e);
        void this.keep(e);
      }
    } finally {
      e.asking = null;
    }
  }

  private async fetched(scope: Scope): Promise<Raw[]> {
    const { api } = this.store;
    const rows: Raw[] = [];
    for (let after = ""; ;) {
      const query: Record<string, string> = { target_kind: scope.kind, limit: String(PAGE) };
      if (scope.id) query.target_id = scope.id;
      if (scope.extension) query.extension_id = scope.extension;
      if (after) query.after = after;
      const response = await api.request("GET", "/ink", { query });
      const page = (await response.json()) as Raw[];
      rows.push(...page);
      if (page.length < PAGE) return rows;
      after = String(page[page.length - 1].id);
    }
  }

  // The server has the group as `row`, or no longer has it.
  private took(e: Entry, id: string, row: Raw | null) {
    e.rows = [...e.rows.filter((r) => r.id !== id), ...(row ? [row] : [])];
    e.since.set(id, { n: ++this.changes, row });
    if (e.asking) e.unread = true;
  }

  // Opens rows: notes', tasks' and the calendar's through the workspace's
  // sealing, records' under their own collection's key.
  private async open(rows: Raw[]): Promise<InkGroup[]> {
    const raw = structuredClone(rows);
    const out = (this.store.api.sealing ? await this.store.api.sealing.open(raw) : raw) as unknown as InkGroup[];
    const sealed = out.filter((g) => g.target_kind === "record" && typeof (g as unknown as Raw).ciphertext === "string");
    if (!sealed.length) return out;
    const keys = keysFor(this.store);
    try { await keys.ready(); } catch { /* opened below as far as the keys go */ }
    for (const g of sealed) {
      const row = g as unknown as Raw;
      const record = { id: g.id, extension_id: g.extension_id ?? "", collection: g.collection ?? "", created_at: "", updated_at: "", ciphertext: row.ciphertext as string, key_version: row.key_version as number };
      const opened = await keys.open(record).catch(() => null);
      const data = (opened?.data as { data?: InkData } | undefined)?.data ?? null;
      delete row.ciphertext;
      delete row.key_version;
      g.data = data;
      if (!data) g.locked = true;
    }
    return out;
  }

  // Opens the rows and lays the unsent writes over them. Rows that could not
  // be opened leave what shows as it is. The keys are the open workspace's,
  // so another workspace's scope is shown when the person returns to it.
  private async show(e: Entry): Promise<void> {
    if (!this.here(e)) return;
    const generation = this.store.generation;
    const { rows } = e;
    // What an earlier session sealed is in the copy only.
    const sealed = e.pending.flatMap((op) => (op.method === "POST" && !op.body.data && this.mine(op) && !e.list().some((g) => g.id === op.id && g.data) ? [{ user_id: null, data: null, ...op.body }] : []));
    const all = await this.open([...rows, ...sealed]).catch(() => null);
    const opened = all?.slice(0, rows.length) ?? e.list();
    const unsent = new Map(all?.slice(rows.length).map((g) => [g.id, g]));
    // Opened with the keys of a session or workspace that was left meanwhile,
    // or without a write that was accepted meanwhile.
    if (this.store.stale(generation) || rows !== e.rows) return this.show(e);
    const byId = new Map(opened.map((g) => [g.id, g]));
    for (const [id, { group }] of e.since) if (group) byId.set(id, group);
    for (const op of [...e.pending, ...e.held]) {
      if (!this.mine(op)) continue;
      if (op.method === "DELETE") byId.delete(op.id);
      else if (op.body.data) byId.set(op.id, this.local(op.id, targetOf(op.body), op.body.data as InkData));
      else if (unsent.has(op.id)) byId.set(op.id, unsent.get(op.id)!);
    }
    // Writes this device sealed show from memory until the server answers.
    for (const g of e.list()) if (!byId.has(g.id) && e.pending.some((op) => op.id === g.id && op.method === "POST" && this.mine(op))) byId.set(g.id, g);
    e.set([...byId.values()]);
  }

  private local(id: string, target: Target, data: InkData): InkGroup {
    return {
      id, target_kind: target.kind, target_id: target.id, user_id: this.store.me?.user?.id ?? null, data,
      ...(target.field && { field: target.field }),
      ...(target.extension && { extension_id: target.extension, collection: target.collection })
    };
  }

  // The write's body, sealed under the target's collection key while that
  // collection is end-to-end encrypted.
  private async sealed(target: Target, id: string, data: InkData): Promise<Raw> {
    if (target.kind === "record") {
      if (!target.extension || !target.collection) throw new Error("a record's ink needs its collection");
      const keys = keysFor(this.store);
      await keys.ready();
      if (!keys.encrypted(target.extension, target.collection)) return { data };
      const { ciphertext, key_version } = await keys.seal(target.extension, target.collection, id, { data });
      return { ciphertext, key_version };
    }
    const collection = target.kind === "event" || target.kind === "day" ? "calendar_events" : "pages";
    const sealing = this.store.api.sealing;
    return sealing && (await sealing.encrypts(collection)) ? await sealing.wrapped(id, data, collection) : { data };
  }

  // Adds a group on `target`, shown in `scope` (the target's own by default).
  async add(target: Target, id: string, data: InkData, scope: Scope = target) {
    const e = this.entry(scope);
    // Made before the group shows: `writer` fails where storage is full.
    const op: Held = { uid: crypto.randomUUID(), by: this.store.writer, method: "POST", id, body: { data, target } };
    if (!e.read) e.touched.add(id);
    e.held.push(op);
    e.set((now) => [...now.filter((g) => g.id !== id), this.local(id, target, data)]);
    await this.release(e, op);
  }

  // Seals a held write and queues it. It stays held where it could not be
  // sealed, and where the workspace changed meanwhile: the keys follow the
  // open workspace, so it may be sealed with another's.
  private async release(e: Entry, op: Held) {
    if (!this.mine(op)) return;
    const { target, data } = op.body;
    let body: Raw;
    try { body = await this.sealed(target, op.id, data); } catch { return; }
    // Erased, or queued by another call, while it was sealed.
    if (!this.here(e) || !e.held.includes(op) || !this.mine(op)) return;
    e.held = e.held.filter((h) => h !== op);
    const field = target.field ? { field: target.field } : {};
    const record = target.extension ? { extension_id: target.extension, collection: target.collection } : {};
    await this.queue(e, { uid: op.uid, by: op.by, method: "POST", id: op.id, body: { target_kind: target.kind, target_id: target.id, ...field, ...record, id: op.id, ...body } });
  }

  async remove(scope: Scope, id: string) {
    const e = this.entry(scope);
    const op: Op = { uid: crypto.randomUUID(), by: this.store.writer, method: "DELETE", id };
    if (!e.read) e.touched.add(id);
    e.set((now) => now.filter((g) => g.id !== id));
    e.held = e.held.filter((h) => h.id !== id);
    await this.queue(e, op);
  }

  private async queue(e: Entry, op: Op) {
    if (op.method === "DELETE") {
      // A create still waiting is dropped with its group. The server may have
      // the group all the same, from another tab or from an attempt whose
      // answer was lost, so the delete is sent.
      const withdrawn = e.pending.filter((p) => p.id === op.id && p.method === "POST" && p !== e.current);
      for (const p of withdrawn) e.done.add(p.uid);
      e.pending = e.pending.filter((p) => !withdrawn.includes(p));
    }
    if (op.method === "POST" || !e.pending.some((p) => p.id === op.id && p.method === "DELETE" && this.mine(p))) e.pending.push(op);
    void this.keep(e);
    await this.send(e);
  }

  // Sends the waiting writes in order, stopping at the first that has to stay
  // queued. A group the server refuses stays with the reason. A refused erase
  // is dropped, and the scope is read again so the screen shows what the
  // server keeps.
  private async send(e: Entry) {
    if (!this.here(e) || !this.sendable(e)) return void (await answered(this.keep(e)));
    if (await (e.sending ??= alone(e, () => this.drain(e)))) await this.refresh(e);
  }

  // True when the server refused a write that was dropped.
  private async drain(e: Entry) {
    let refused = false;
    let reason = "";
    // Another tab may have sent or withdrawn a write the device copy held.
    if (e.pending.some((op) => e.saved.has(op.uid))) await answered(this.keep(e));
    for (let op; this.here(e) && (op = this.sendable(e));) {
      e.current = op;
      try {
        if (op.method === "POST") {
          const saved = await this.store.api.request("POST", "/ink", { body: op.body });
          this.took(e, op.id, (await saved.json()) as Raw);
        } else {
          await this.store.api.request("DELETE", `/ink/${op.id}`).catch((err) => { if (!(err instanceof ApiError && err.status === 404)) throw err; });
          this.took(e, op.id, null);
        }
      } catch (err) {
        if (!(err instanceof ApiError) || staysQueued(err)) break;
        // Erased while it was sent, or there from an attempt whose answer was lost.
        const gone = e.pending.some((p) => p.id === op.id && p.method === "DELETE") || err.message.includes("Id has already been taken");
        if (op.method === "POST" && !gone) {
          reason = op.refused = errorText(err);
          continue;
        }
        refused = true;
      }
      e.pending = e.pending.filter((p) => p !== op);
      e.done.add(op.uid);
    }
    e.current = null;
    e.sending = null;
    // The next tab has to find what was sent here.
    await answered(this.keep(e));
    if (reason) notice({ kind: "failed", text: `Couldn't save your handwriting: ${reason}` });
    return refused;
  }

  // Sends what waits for every loaded scope of the open workspace, and reads
  // what an earlier read missed: after each sync, and when the network returns.
  retry() {
    for (const e of this.entries.values()) {
      if (!this.here(e)) continue;
      for (const op of e.held) void this.release(e, op);
      if (this.sendable(e) || !e.read) void this.send(e);
      void this.read(e);
    }
  }

  // Sends what the device copy holds for the open workspace, also for scopes
  // that nothing has shown yet and from tabs that are gone.
  private async sendKept() {
    const workspace = this.workspace();
    const keys = await waitingKeys(workspace).catch(() => []);
    if (workspace !== this.workspace()) return;
    for (const key of keys) {
      const e = this.entries.get(key);
      if (e) void this.keep(e).then(() => this.send(e));
      else this.entry(scopeOf(key.slice(workspace.length)));
    }
  }

  // The person is in another workspace than before. Changes to its ink were
  // not heard while it was closed.
  private returned() {
    for (const e of this.entries.values()) {
      if (!this.here(e)) continue;
      for (const op of e.held) void this.release(e, op);
      void this.show(e).then(() => this.send(e)).then(() => this.refresh(e));
    }
    void this.sendKept();
  }

  // Every group of one kind of target in the workspace, opened, for the
  // workspace folder. Not kept on the device: the folder is the copy.
  async all(kind: TargetKind): Promise<InkGroup[]> {
    const out: InkGroup[] = [];
    for (let after = ""; ;) {
      const query: Record<string, string> = { target_kind: kind, limit: String(PAGE) };
      if (after) query.after = after;
      const page = await this.store.api.get<InkGroup[]>("/ink", query);
      out.push(...page);
      if (page.length < PAGE) return out;
      after = page[page.length - 1].id;
    }
  }

  // A change from another device. A note's, task's or calendar group
  // arrives opened; a record's arrives sealed when its collection is.
  private heard(change: Change | null) {
    const record = change?.record as unknown as InkGroup | null;
    for (const e of this.entries.values()) {
      if (!this.here(e)) continue;
      if (!change) {
        // Not where it was asked for after the refresh had its cursor.
        if (e.asked < this.store.cursorsRead) void this.refresh(e);
      } else if (change.action === "deleted") {
        const id = change.record_id;
        if (!e.read) e.touched.add(id);
        if (!e.asking && !e.since.has(id) && !e.rows.some((r) => r.id === id)) continue;
        this.took(e, id, null);
        if (!this.waits(e, id)) e.set((now) => now.filter((g) => g.id !== id));
        void this.keep(e);
      } else if (record && within(e.scope, record)) {
        // The opened record cannot go in the device copy, so the scope is read
        // again. One deleted meanwhile may be older than the deletion.
        if (record.data && !this.waits(e, record.id) && e.since.get(record.id)?.row !== null) {
          e.since.set(record.id, { n: ++this.changes, group: record });
          e.set((now) => [...now.filter((g) => g.id !== record.id), record]);
        }
        void this.refresh(e);
      }
    }
  }
}

const caches = new WeakMap<Store, InkCache>();
export function inkCache(store: Store): InkCache {
  let c = caches.get(store);
  if (!c) caches.set(store, (c = new InkCache(store)));
  return c;
}

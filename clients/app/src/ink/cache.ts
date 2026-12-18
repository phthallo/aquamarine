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
// memory only.
import { createSignal, type Accessor, type Setter } from "solid-js";
import { ApiError } from "../api";
import { keysFor } from "../collection_keys";
import { request } from "../idb";
import type { Store } from "../store";
import type { Change } from "../types";
import { onInkChange } from "./feed";
import type { InkData } from "./group";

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
type Op = { method: "POST"; id: string; body: Raw } | { method: "DELETE"; id: string };
interface Kept { rows: Raw[]; pending: Op[]; at: number }

const DB = "aquamarine-ink";
const STORE = "targets";
// Targets kept on the device; the least recently opened go first.
const KEPT = 200;
const PAGE = 200;

let opened: Promise<IDBDatabase> | null = null;
function database() {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("no IndexedDB"));
  if (!opened) {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    opened = request(open);
    opened.catch(() => { opened = null; });
  }
  return opened;
}

async function readKept(key: string): Promise<Kept | undefined> {
  try {
    const db = await database();
    return await request(db.transaction(STORE).objectStore(STORE).get(key) as IDBRequest<Kept | undefined>);
  } catch { return undefined; }
}

async function writeKept(key: string, kept: Kept) {
  try {
    const db = await database();
    const store = db.transaction(STORE, "readwrite").objectStore(STORE);
    await request(store.put(kept, key));
    const all = await request(store.getAll() as IDBRequest<Kept[]>);
    if (all.length <= KEPT) return;
    const keys = await request(store.getAllKeys());
    // Never drop a target with writes still to send.
    const old = keys.map((k, i) => [k, all[i]] as const).filter(([, k]) => !k.pending.length).sort((a, b) => a[1].at - b[1].at);
    for (const [k] of old.slice(0, all.length - KEPT)) store.delete(k);
  } catch { /* kept for this session only */ }
}

interface Entry { scope: Scope; list: Accessor<InkGroup[]>; set: Setter<InkGroup[]>; rows: Raw[]; pending: Op[]; held: Op[]; loading: Promise<void> | null }

const unreachable = (e: unknown) => e instanceof ApiError && e.unreachable;

// Whether a group belongs to what a scope shows.
function within(scope: Scope, g: { target_kind: string; target_id: string; extension_id?: string }) {
  return g.target_kind === scope.kind && (!scope.id || g.target_id === scope.id) && (!scope.extension || g.extension_id === scope.extension);
}

// The target a waiting write is for: kept with it while it could not be
// sealed, else read back from the request body.
function targetOf(body: Raw): Target {
  if (body.target) return body.target as Target;
  return { kind: body.target_kind as TargetKind, id: body.target_id as string, ...(typeof body.field === "string" && { field: body.field }) };
}

export class InkCache {
  private entries = new Map<string, Entry>();
  private stop: () => void;

  constructor(private store: Store) {
    const stopFeed = onInkChange((c) => this.heard(c));
    const online = () => this.retry();
    window.addEventListener("online", online);
    this.stop = () => { stopFeed(); window.removeEventListener("online", online); };
  }

  close() { this.stop(); }

  private prefix() { return `${this.store.server ?? ""}|${this.store.accountId ?? ""}|`; }
  // A single target keeps the key it had before scopes, so its device copy stays.
  private key(s: Scope) { return `${this.prefix()}${s.kind}:${s.id ?? "*"}${s.extension ? `:${s.extension}` : ""}`; }

  // The scope's groups, loaded on first use.
  groups(scope: Scope): Accessor<InkGroup[]> {
    return this.entry(scope).list;
  }

  private entry(scope: Scope): Entry {
    const key = this.key(scope);
    let e = this.entries.get(key);
    if (e) return e;
    const [list, set] = createSignal<InkGroup[]>([]);
    e = { scope: { kind: scope.kind, ...(scope.id && { id: scope.id }), ...(scope.extension && { extension: scope.extension }) }, list, set, rows: [], pending: [], held: [], loading: null };
    this.entries.set(key, e);
    e.loading = this.load(key, e);
    return e;
  }

  // Shows what the device kept, then what the server has.
  private async load(key: string, e: Entry) {
    const kept = await readKept(key);
    if (kept) {
      e.rows = kept.rows;
      e.pending = kept.pending;
      await this.show(e);
    }
    await this.send(key, e);
    await this.refresh(key, e);
  }

  // Reads the scope's groups from the server again.
  async refresh(key: string, e: Entry) {
    const rows: Raw[] = [];
    try {
      for (let after = ""; ;) {
        const query: Record<string, string> = { target_kind: e.scope.kind, limit: String(PAGE) };
        if (e.scope.id) query.target_id = e.scope.id;
        if (e.scope.extension) query.extension_id = e.scope.extension;
        if (after) query.after = after;
        const response = await this.store.api.request("GET", "/ink", { query });
        const page = (await response.json()) as Raw[];
        rows.push(...page);
        if (page.length < PAGE) break;
        after = String(page[page.length - 1].id);
      }
    } catch { return; /* the device copy stays */ }
    e.rows = rows;
    await this.show(e);
    void writeKept(key, { rows: e.rows, pending: e.pending, at: Date.now() });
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

  // Opens the rows and lays the unsent writes over them.
  private async show(e: Entry) {
    const opened = await this.open(e.rows);
    const byId = new Map(opened.map((g) => [g.id, g]));
    for (const op of [...e.pending, ...e.held]) {
      if (op.method === "DELETE") byId.delete(op.id);
      else if (op.body.data) byId.set(op.id, this.local(op.id, targetOf(op.body), op.body.data as InkData));
    }
    // Writes this device sealed show from memory until the server answers.
    for (const g of e.list()) if (!byId.has(g.id) && e.pending.some((op) => op.id === g.id && op.method === "POST")) byId.set(g.id, g);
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
    e.set((now) => [...now.filter((g) => g.id !== id), this.local(id, target, data)]);
    let body: Raw;
    try {
      body = await this.sealed(target, id, data);
    } catch {
      e.held.push({ method: "POST", id, body: { data, target } });
      return;
    }
    const field = target.field ? { field: target.field } : {};
    const record = target.extension ? { extension_id: target.extension, collection: target.collection } : {};
    await this.queue(scope, e, { method: "POST", id, body: { target_kind: target.kind, target_id: target.id, ...field, ...record, id, ...body } });
  }

  async remove(scope: Scope, id: string) {
    const e = this.entry(scope);
    e.set((now) => now.filter((g) => g.id !== id));
    e.held = e.held.filter((op) => op.id !== id);
    await this.queue(scope, e, { method: "DELETE", id });
  }

  private async queue(scope: Scope, e: Entry, op: Op) {
    // A create still waiting is dropped with its group rather than sent.
    if (op.method === "DELETE" && e.pending.some((p) => p.id === op.id && p.method === "POST")) e.pending = e.pending.filter((p) => p.id !== op.id);
    else e.pending.push(op);
    const key = this.key(scope);
    await writeKept(key, { rows: e.rows, pending: e.pending, at: Date.now() });
    await this.send(key, e);
  }

  // Sends the waiting writes in order, stopping at the first the server
  // cannot be reached for. One the server refuses is dropped, and the
  // scope is read again so the screen shows what the server keeps.
  private async send(key: string, e: Entry) {
    let refused = false;
    while (e.pending.length) {
      const op = e.pending[0];
      try {
        if (op.method === "POST") {
          const saved = await this.store.api.request("POST", "/ink", { body: op.body });
          e.rows = [...e.rows.filter((r) => r.id !== op.id), (await saved.json()) as Raw];
        } else {
          await this.store.api.request("DELETE", `/ink/${op.id}`).catch((err) => { if (!(err instanceof ApiError && err.status === 404)) throw err; });
          e.rows = e.rows.filter((r) => r.id !== op.id);
        }
      } catch (err) {
        if (unreachable(err)) break;
        refused = true;
      }
      e.pending.shift();
    }
    await writeKept(key, { rows: e.rows, pending: e.pending, at: Date.now() });
    if (refused) await this.refresh(key, e);
  }

  // Sends what waits for every loaded scope, as after the network returns.
  retry() {
    for (const [key, e] of this.entries) if (e.pending.length) void this.send(key, e);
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
  private heard(change: Change) {
    const record = change.record as unknown as InkGroup | null;
    for (const [key, e] of this.entries) {
      if (change.action === "deleted") {
        if (!e.rows.some((r) => r.id === change.record_id)) continue;
        e.rows = e.rows.filter((r) => r.id !== change.record_id);
        e.set((now) => now.filter((g) => g.id !== change.record_id));
        void writeKept(key, { rows: e.rows, pending: e.pending, at: Date.now() });
      } else if (record && within(e.scope, record)) {
        // The opened record cannot go in the device copy, so the scope is read again.
        if (record.data) e.set((now) => [...now.filter((g) => g.id !== record.id), record]);
        void this.refresh(key, e);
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

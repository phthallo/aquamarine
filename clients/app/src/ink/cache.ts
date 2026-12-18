// The ink of each note and task, loaded when its surface first shows and
// kept on this device in IndexedDB for the most recently opened targets.
//
// The device copy holds the rows as the server sent them, so where pages
// are end-to-end encrypted it holds ciphertext, opened on every read, as
// the snapshot does with notes. Writes show at once and are sent in order;
// one the server could not be reached for waits in the copy, sealed as it
// would have been sent, and is sent again on the next load or sync. A write
// that could not be sealed (keys not loaded) waits in memory only.
import { createSignal, type Accessor, type Setter } from "solid-js";
import { ApiError } from "../api";
import { request } from "../idb";
import type { Store } from "../store";
import type { Change } from "../types";
import { onInkChange } from "./feed";
import type { InkData } from "./group";

export type TargetKind = "page" | "task";
export interface Target { kind: TargetKind; id: string }

export interface InkGroup {
  id: string;
  target_kind: TargetKind;
  target_id: string;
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

interface Entry { target: Target; list: Accessor<InkGroup[]>; set: Setter<InkGroup[]>; rows: Raw[]; pending: Op[]; held: Op[]; loading: Promise<void> | null }

const unreachable = (e: unknown) => e instanceof ApiError && e.unreachable;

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
  private key(t: Target) { return `${this.prefix()}${t.kind}:${t.id}`; }

  // The target's groups, loaded on first use.
  groups(target: Target): Accessor<InkGroup[]> {
    return this.entry(target).list;
  }

  private entry(target: Target): Entry {
    const key = this.key(target);
    let e = this.entries.get(key);
    if (e) return e;
    const [list, set] = createSignal<InkGroup[]>([]);
    e = { target, list, set, rows: [], pending: [], held: [], loading: null };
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

  // Reads the target's groups from the server again.
  async refresh(key: string, e: Entry) {
    const rows: Raw[] = [];
    try {
      for (let after = ""; ;) {
        const query: Record<string, string> = { target_kind: e.target.kind, target_id: e.target.id, limit: String(PAGE) };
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

  // Opens the rows and lays the unsent writes over them.
  private async show(e: Entry) {
    const raw = structuredClone(e.rows);
    const opened = (this.store.api.sealing ? await this.store.api.sealing.open(raw) : raw) as unknown as InkGroup[];
    const byId = new Map(opened.map((g) => [g.id, g]));
    for (const op of [...e.pending, ...e.held]) {
      if (op.method === "DELETE") byId.delete(op.id);
      else if (op.body.data) byId.set(op.id, { id: op.id, target_kind: e.target.kind, target_id: e.target.id, user_id: this.store.me?.user?.id ?? null, data: op.body.data as InkData });
    }
    // Writes this device sealed show from memory until the server answers.
    for (const g of e.list()) if (!byId.has(g.id) && e.pending.some((op) => op.id === g.id && op.method === "POST")) byId.set(g.id, g);
    e.set([...byId.values()]);
  }

  async add(target: Target, id: string, data: InkData) {
    const e = this.entry(target);
    e.set((now) => [...now.filter((g) => g.id !== id), { id, target_kind: target.kind, target_id: target.id, user_id: this.store.me?.user?.id ?? null, data }]);
    const sealing = this.store.api.sealing;
    let body: Raw;
    try {
      body = sealing && (await sealing.encrypts("pages")) ? await sealing.wrapped(id, data) : { data };
    } catch {
      e.held.push({ method: "POST", id, body: { data } });
      return;
    }
    await this.queue(target, e, { method: "POST", id, body: { target_kind: target.kind, target_id: target.id, id, ...body } });
  }

  async remove(target: Target, id: string) {
    const e = this.entry(target);
    e.set((now) => now.filter((g) => g.id !== id));
    e.held = e.held.filter((op) => op.id !== id);
    await this.queue(target, e, { method: "DELETE", id });
  }

  private async queue(target: Target, e: Entry, op: Op) {
    // A create still waiting is dropped with its group rather than sent.
    if (op.method === "DELETE" && e.pending.some((p) => p.id === op.id && p.method === "POST")) e.pending = e.pending.filter((p) => p.id !== op.id);
    else e.pending.push(op);
    const key = this.key(target);
    await writeKept(key, { rows: e.rows, pending: e.pending, at: Date.now() });
    await this.send(key, e);
  }

  // Sends the waiting writes in order, stopping at the first the server
  // cannot be reached for. One the server refuses is dropped, and the
  // target is read again so the screen shows what the server keeps.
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

  // Sends what waits for every loaded target, as after the network returns.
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

  // A change from another device: the record arrives opened.
  private heard(change: Change) {
    const record = change.record as unknown as InkGroup | null;
    for (const [key, e] of this.entries) {
      if (change.action === "deleted") {
        if (!e.rows.some((r) => r.id === change.record_id)) continue;
        e.rows = e.rows.filter((r) => r.id !== change.record_id);
        e.set((now) => now.filter((g) => g.id !== change.record_id));
        void writeKept(key, { rows: e.rows, pending: e.pending, at: Date.now() });
      } else if (record && record.target_kind === e.target.kind && record.target_id === e.target.id) {
        // The opened record cannot go in the device copy, so the target is read again.
        e.set((now) => [...now.filter((g) => g.id !== record.id), record]);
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

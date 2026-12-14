// @vitest-environment jsdom
// Two devices adding lines to one note their workspace encrypts, each
// through its own random outages, restarts and crashes. No body is ever sent
// or stored plain, every line a device kept is on the server in the note or
// in a conflict copy, and both devices end with the server's note.
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import * as cc from "../src/collection_crypto";
import { CORE } from "../src/collection_keys";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages } from "./account_key_fixture";

// The fake server approves one device key, so both devices use it, and it
// outlives restarts as IndexedDB would.
vi.mock("../src/device_key", async (load) => {
  const real = await load<typeof import("../src/device_key")>();
  let shared: ReturnType<typeof real.deviceKeys> | undefined;
  return { ...real, deviceKeys: () => (shared ??= real.deviceKeys()) };
});

const SEEDS = 10;
const STEPS = 60;
// Edits and outages come up more often, so both devices edit apart and meet.
const WEIGHTED = ["edit", "edit", "edit", "save", "save", "offline", "offline", "sync", "wait", "restart", "crash"];
const signedIn = { server: "https://s", token: "tok", account: "a1" };
const MARK = "plaintext-marker";

function random(seed: number) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
}

interface Device {
  name: string;
  storage: ReturnType<typeof memoryStorage>;
  session: ReturnType<typeof memoryStorage>;
  offline: boolean;
  life: { alive: boolean };
  store: Store;
  pending: string[];
}

// `script`: steps such as "a.edit" to take instead of random ones.
async function run(seed: number, script?: string[]) {
  const rand = random(seed);
  const pick = <T,>(list: T[]) => list[Math.floor(rand() * list.length)];
  const server = fakeServer();
  const log: string[] = [];

  // The fake records no change for page writes; the real server records
  // one for every write, which is how the other device hears of it.
  const serverFetch = async (url: string, init?: RequestInit) => {
    const res = await server.fetch(url, init);
    const path = new URL(url).pathname.replace(/^\/api\/v1/, "");
    const write = init?.method === "PATCH" || init?.method === "POST";
    if (res.ok && write && /^\/pages(\/[^/]+)?$/.test(path)) {
      const page = (await res.clone().json()) as { id: string };
      server.change("Page", server.state.pages.find((p: { id: string }) => p.id === page.id));
    }
    return res;
  };

  const open = async (d: Omit<Device, "store" | "life"> & Partial<Device>) => {
    const life: { alive: boolean } = (d.life = { alive: true });
    const fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
      if (d.offline) throw new TypeError("fetch failed");
      if (!life.alive) return new Promise<Response>(() => {});
      const res = await serverFetch(String(url), init);
      return life.alive ? res : new Promise<Response>(() => {});
    };
    // A run that ended writes nothing more.
    const view = (base: ReturnType<typeof memoryStorage>) => ({
      getItem: (k: string) => base.getItem(k),
      setItem: (k: string, v: string) => { if (life.alive) base.setItem(k, v); },
      removeItem: (k: string) => { if (life.alive) base.removeItem(k); },
      key: (i: number) => base.key(i),
      get length() { return base.length; }
    });
    d.store = await Store.open(view(d.storage), { fetch, session: view(d.session) });
    return d as Device;
  };
  const device = (name: string) => open({ name, storage: memoryStorage(signedIn), session: memoryStorage(), offline: false, pending: [] });

  const a = await device("a");
  await a.store.refresh();
  const sealed = await encryptPages(server, a.store, `${MARK} start`);
  const id = sealed.id;
  const b = await device("b");
  await b.store.refresh();
  for (const d of [a, b]) {
    await d.store.loadPage(id);
    await d.store.saveNow();
  }
  const devices = [a, b];
  const made: string[] = [];
  const kept: string[] = [];
  let n = 0;

  const stop = (d: Device) => {
    d.store.stop();
    d.life.alive = false;
  };
  const steps: Record<string, (d: Device) => Promise<unknown>> = {
    async edit(d) {
      const known = d.store.pages.get(id);
      const page = known?.body != null ? known : await d.store.loadPage(id).catch(() => null);
      if (page?.body == null || page.locked) return;
      const line = `${MARK} ${d.name}${++n}`;
      made.push(line);
      d.pending.push(line);
      await d.store.updatePage(id, { body: `${page.body}\n${line}` });
    },
    async save(d) {
      await d.store.saveNow();
      if (!d.store.outboxAtRisk) kept.push(...d.pending.splice(0));
    },
    async offline(d) { d.offline = !d.offline; },
    async sync(d) { await d.store.sync().catch(() => {}); },
    async wait() { await new Promise((r) => setTimeout(r, 0)); },
    async restart(d) {
      await steps.save(d);
      stop(d);
      await open(d);
    },
    async crash(d) {
      d.pending = [];
      stop(d);
      await open(d);
    }
  };

  const plan = script ?? Array.from({ length: STEPS }, () => `${pick(devices).name}.${pick(WEIGHTED)}`);
  for (const step of plan) {
    const [who, name] = step.split(".");
    log.push(step);
    await steps[name](devices.find((d) => d.name === who)!);
  }
  for (const d of devices) d.offline = false;
  for (let round = 0; round < 3; round++) {
    for (const d of devices) {
      await steps.save(d);
      await vi.waitFor(() => expect(d.store.syncing).toBe(false));
      await d.store.sync();
    }
  }

  const where = `seed ${seed}: ${log.join(" ")}`;
  for (const r of server.state.requests) expect(JSON.stringify(r.body ?? ""), `${r.method} ${r.path} sent a body plain. ${where}`).not.toContain(MARK);
  for (const d of devices) {
    for (let i = 0; i < d.storage.length; i++) {
      const key = d.storage.key(i);
      expect(d.storage.getItem(key!), `${d.name} ${key} holds a body plain. ${where}`).not.toContain(MARK);
    }
  }

  const texts = new Map<string, string>();
  for (const p of server.state.pages as { id: string; ciphertext?: string; key_version: number }[]) {
    if (!p.ciphertext) continue;
    const opened = JSON.parse(await cc.decrypt(sealed.pagesKey, p.ciphertext, cc.recordAad("a1", CORE, "pages", p.id, p.key_version)));
    texts.set(p.id, opened.body);
  }
  const everywhere = [...texts.values()].join("\n").split("\n");
  for (const line of kept) expect(everywhere, `${line} was kept but is not on the server. ${where}`).toContain(line);
  for (const d of devices) {
    const local = d.store.pages.get(id);
    if (local?.body != null && !local.locked) expect(local.body, `${d.name} has a different note. ${where}`).toBe(texts.get(id));
    stop(d);
  }
}

describe("a note two devices edit in a workspace that encrypts notes", () => {
  for (let seed = 1; seed <= SEEDS; seed++) {
    it(`is never sent or kept plain, keeps every line either device kept, and ends the same on both (seed ${seed})`, () => run(seed));
  }
  // The answer to a send arrives while the edits after it are being sealed
  // for the saved copy, just before the app closes.
  it("keeps edits saved while an earlier one was being sent, after a restart", () =>
    run(0, "b.offline b.offline a.edit b.crash b.offline b.offline b.edit a.edit a.edit a.restart".split(" ")));
});

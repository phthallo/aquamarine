// @vitest-environment jsdom
// One device editing a note its workspace encrypts, through random outages,
// restarts, crashes and key changes made on another device. No body is ever
// sent or stored plain, and the server ends with the last edit the device
// kept, sealed under the current key.
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import * as cc from "../src/collection_crypto";
import { CORE } from "../src/collection_keys";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages, grant } from "./account_key_fixture";

// A browser keeps its device key in IndexedDB across restarts; jsdom has
// none, so every run of the app shares one store of keys instead.
vi.mock("../src/device_key", async (load) => {
  const real = await load<typeof import("../src/device_key")>();
  let shared: ReturnType<typeof real.deviceKeys> | undefined;
  return { ...real, deviceKeys: () => (shared ??= real.deviceKeys()) };
});

const SEEDS = 10;
const STEPS = 30;
const signedIn = { server: "https://s", token: "tok", account: "a1" };
// Every body written starts with this, so a plain copy is found by search.
const MARK = "plaintext-marker";

function random(seed: number) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
}

async function run(seed: number) {
  const rand = random(seed);
  const pick = <T,>(list: T[]) => list[Math.floor(rand() * list.length)];
  const server = fakeServer();
  const storage = memoryStorage(signedIn);
  const session = memoryStorage();
  let offline = false;
  let life = { alive: true };
  // As the real server: a note written plain, or sealed under a key older
  // than the current one, is refused as locked.
  const refusal = (url: string, init?: RequestInit) => {
    const current = server.state.encrypted[CORE]?.pages;
    const write = init?.method === "POST" || init?.method === "PATCH";
    if (!current || !write || !/\/pages(\/[^/]+)?$/.test(new URL(url).pathname) || typeof init?.body !== "string") return null;
    const sent = JSON.parse(init.body);
    const plain = !sent.ciphertext && (sent.body != null || sent.title != null);
    if (!plain && !(sent.ciphertext && sent.key_version < current)) return null;
    server.state.requests.push({ method: init.method!, path: new URL(url).pathname, query: "", body: sent, headers: init.headers });
    return new Response(JSON.stringify({ error: "pages are end-to-end encrypted, and this request does not carry their key", locked: true }), { status: 403, headers: { "content-type": "application/json" } });
  };
  const open = async () => {
    const run: { alive: boolean } = (life = { alive: true });
    const fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
      if (offline) throw new TypeError("fetch failed");
      if (!run.alive) return new Promise<Response>(() => {});
      const res = refusal(String(url), init) ?? await server.fetch(String(url), init);
      return run.alive ? res : new Promise<Response>(() => {});
    };
    // A run that ended writes nothing more.
    const view = (base: ReturnType<typeof memoryStorage>) => ({
      getItem: (k: string) => base.getItem(k),
      setItem: (k: string, v: string) => { if (run.alive) base.setItem(k, v); },
      removeItem: (k: string) => { if (run.alive) base.removeItem(k); },
      key: (i: number) => base.key(i),
      get length() { return base.length; }
    });
    return Store.open(view(storage), { fetch, session: view(session) });
  };

  let store = await open();
  await store.refresh();
  const { id, pagesKey, me, key } = await encryptPages(server, store, `${MARK} start`);
  const pagesKeys: Record<number, Uint8Array> = { 1: pagesKey };
  const aad = (version: number) => cc.recordAad("a1", CORE, "pages", id, version);
  await store.loadPage(id);
  await store.saveNow();
  const log: string[] = [];
  const made: string[] = [];
  const kept: string[] = [];
  let pending: string[] = [];
  let n = 0;

  const steps: Record<string, () => Promise<unknown>> = {
    async edit() {
      const known = store.pages.get(id);
      const page = known?.body != null ? known : await store.loadPage(id).catch(() => null);
      if (page?.body == null || page.locked) return;
      const body = `${MARK} ${seed}-${++n}`;
      made.push(body);
      pending.push(body);
      await store.updatePage(id, { body });
    },
    async save() {
      await store.saveNow();
      if (!store.outboxAtRisk) kept.push(...pending.splice(0));
    },
    async offline() { offline = !offline; },
    async sync() { await store.sync().catch(() => {}); },
    async wait() { await new Promise((r) => setTimeout(r, 0)); },
    // Another device replaces the notes key and seals the note again under it.
    async rotate() {
      const note = server.state.pages.find((p: { id: string }) => p.id === id);
      const version: number = server.state.encrypted[CORE].pages + 1;
      pagesKeys[version] = cc.randomBytes(32);
      const signed = await grant("a1", CORE, "pages", pagesKeys[version], key, me, key.id, version);
      // The server swaps keys in one transaction: a write that lands while
      // this seals is sealed again.
      let ciphertext;
      let sealedFrom;
      do {
        sealedFrom = note.ciphertext;
        const text = await cc.decrypt(pagesKeys[note.key_version], sealedFrom, aad(note.key_version));
        ciphertext = await cc.encrypt(pagesKeys[version], text, aad(version));
      } while (note.ciphertext !== sealedFrom);
      Object.assign(note, { ciphertext, key_version: version, updated_at: server.stamp() });
      server.state.grants.push(signed);
      server.state.encrypted[CORE] = { pages: version };
      // The feed answers each change with the record as it is now.
      server.change("Page", note);
    },
    async restart() {
      await steps.save();
      store.stop();
      life.alive = false;
      store = await open();
    },
    async crash() {
      pending = [];
      store.stop();
      life.alive = false;
      store = await open();
    }
  };

  for (let i = 0; i < STEPS; i++) {
    const name = pick(Object.keys(steps));
    log.push(name);
    await steps[name]();
  }
  offline = false;
  await steps.save();
  for (let round = 0; round < 3; round++) {
    await vi.waitFor(() => expect(store.syncing).toBe(false));
    await store.sync();
  }
  await store.saveNow();

  const where = `seed ${seed}: ${log.join(" ")}`;
  for (const r of server.state.requests) expect(JSON.stringify(r.body ?? ""), `${r.method} ${r.path} sent a body plain. ${where}`).not.toContain(MARK);
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)!;
    expect(storage.getItem(key), `${key} holds a body plain. ${where}`).not.toContain(MARK);
  }

  const note = server.state.pages.find((p: { id: string }) => p.id === id);
  expect(note.key_version, `the server's note is not sealed under the current key. ${where}`).toBe(server.state.encrypted[CORE].pages);
  const opened = JSON.parse(await cc.decrypt(pagesKeys[note.key_version], note.ciphertext, aad(note.key_version)));
  // An edit made after the last kept one may have been sent before a crash.
  if (kept.length) expect(made.slice(made.indexOf(kept.at(-1)!)), `the server's note is not the last kept edit or a later one. ${where}`).toContain(opened.body);
  const local = store.pages.get(id);
  if (local?.body != null && !local.locked) expect(local.body, `the device has a different note. ${where}`).toBe(opened.body);
  store.stop();
}

describe("a note its workspace encrypts", () => {
  for (let seed = 1; seed <= SEEDS; seed++) {
    it(`is never sent or kept plain, and the server ends with the last edit kept, under the current key (seed ${seed})`, () => run(seed));
  }
});

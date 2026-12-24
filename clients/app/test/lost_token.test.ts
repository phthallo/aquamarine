// The desktop and Android apps keep the session token in the system keychain
// and the offline copy in local storage, so the token can go without a sign-out.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";

const ADA = { id: "u1", name: "Ada", ai_enabled: false };
const BEN = { id: "u2", name: "Ben", ai_enabled: false };

let token: string | null;
let locked: boolean;
let server: ReturnType<typeof fakeServer>;
let storage: ReturnType<typeof memoryStorage>;
let launcherStorage: typeof storage;
let stores: Store[];

const open = async (launcher = false) => {
  const store = await Store.open((launcher ? launcherStorage : storage) as never, { fetch: server.fetch, session: memoryStorage() as never, ownOutbox: launcher });
  stores.push(store);
  return store;
};
const signIn = (store: Store, user: typeof ADA | null) => {
  server.me.user = (user ?? BEN) as never;
  return store.finishSignIn({ token: "tok", user, accounts: user ? server.me.accounts : [] } as never);
};
const synced = (store: Store) => vi.waitFor(() => expect([store.syncedAt != null, store.syncing]).toEqual([true, false]));
const shown = (store: Store) => ({ person: store.personId(), tasks: store.tasks.size });
const sent = () => server.state.requests.filter((r: { method: string; body?: { text?: string } }) => r.method === "POST" && r.body?.text === "Call mum").length;

beforeEach(async () => {
  token = "tok";
  locked = false;
  stores = [];
  mockIPC((cmd, args) => {
    if (!cmd.startsWith("session_token_")) return null;
    if (locked) throw { kind: "locked", message: "The keychain is locked." };
    if (cmd === "session_token_set") token = (args as { token: string | null }).token;
    return cmd === "session_token_get" ? token : null;
  });
  server = fakeServer();
  server.me.user = ADA as never;
  storage = memoryStorage({ server: "https://s", account: "a1" });
  // The same values, as the launcher window's own object.
  launcherStorage = Object.create(storage, { setItem: { value: storage.setItem } });
});

afterEach(() => {
  for (const store of stores) store.stop();
  clearMocks();
});

// The browser tells the other window of a change by the main window, not of
// the same value again, and never the window that wrote it.
function tellLauncher() {
  const write = storage.setItem;
  storage.setItem = (key: string, value: unknown) => {
    const changed = storage.getItem(key) !== String(value);
    const result = write(key, value);
    if (changed) queueMicrotask(() => window.dispatchEvent(Object.assign(new Event("storage"), { key, newValue: String(value), storageArea: launcherStorage })));
    return result;
  };
}

// Ada used the app; `unsent` leaves one change of hers on this device.
async function adaWasHere({ unsent = false } = {}) {
  const store = await open();
  await synced(store);
  if (unsent) {
    server.state.down = true;
    await store.capture("Call mum");
  }
  await store.saveNow();
  store.stop();
  token = null;
  // Her own tries to send it are not counted below.
  server.state.requests.length = 0;
}

describe("a sign-in after the keychain lost the token", () => {
  it.each([["another person", BEN], ["a new person with no profile", null]])("shows %s nothing of the last person, also after a restart offline", async (_who, user) => {
    await adaWasHere();
    const store = await open();
    expect(shown(store)).toEqual({ person: null, tasks: 0 });

    server.state.down = true;
    await signIn(store, user);
    expect(shown(store)).toEqual({ person: null, tasks: 0 });
    store.stop();
    expect(shown(await open())).toEqual({ person: null, tasks: 0 });
  });

  it("shows the same person their copy at once, offline too", async () => {
    await adaWasHere();
    const store = await open();
    server.state.down = true;
    await signIn(store, ADA);
    expect(shown(store)).toEqual({ person: "u1", tasks: 1 });
  });

  it.each(["before launch", "while it was locked"])("keeps the last person's unsent change for them when the token went %s", async (when) => {
    await adaWasHere({ unsent: true });
    locked = when === "while it was locked";
    const store = await open();
    if (locked) {
      expect(shown(store)).toEqual({ person: "u1", tasks: 2 });
      locked = false;
      await store.refresh();
      expect([store.signedIn, shown(store)]).toEqual([false, { person: null, tasks: 0 }]);
    }

    server.state.down = false;
    await signIn(store, BEN);
    await synced(store);
    expect(store.personId()).toBe("u2");
    expect(sent()).toBe(0);
    await store.signOut();

    await signIn(store, ADA);
    await vi.waitFor(() => expect(server.state.tasks.map((t: { title: string }) => t.title)).toContain("Call mum"));
    expect(sent()).toBe(1);
  });

  it.each([["the same person their last workspace", ADA, "a1"], ["another person the workspace list", BEN, null]])("opens for %s when they have several", async (_who, user, workspace) => {
    await adaWasHere();
    const store = await open();
    server.me.accounts = [{ id: "a1", name: "Personal" }, { id: "a2", name: "Work" }];
    await signIn(store, user as typeof ADA);
    expect(store.accountId).toBe(workspace);
    if (workspace) await synced(store);
  });

  it.each([ADA, BEN])("reaches the launcher window for $name, who is known there once the server answers", async (user) => {
    await adaWasHere({ unsent: true });
    const main = await open(), launcher = await open(true);
    server.state.down = false;
    tellLauncher();
    await signIn(main, user);
    await synced(launcher);
    expect(launcher.personId()).toBe(user.id);
    await synced(main);
    expect(sent()).toBe(user === ADA ? 1 : 0);
  });

  it.each([["once it hears of the sign-in", true], ["before it hears of the sign-in", false]])("never sends as the next person what the last one typed in a launcher that is still locked, %s", async (_when, hears) => {
    await adaWasHere();
    locked = true;
    const main = await open(), launcher = await open(true);
    await launcher.capture("Call mum");
    // The capture asks the keychain once more: that answer is "locked" too.
    await new Promise((resolve) => setTimeout(resolve, 300));
    locked = false;
    await main.refresh();
    expect([main.signedIn, launcher.personId()]).toEqual([false, "u1"]);

    if (hears) tellLauncher();
    await signIn(main, BEN);
    await synced(main);
    await launcher.sync();
    await vi.waitFor(() => expect(launcher.personId()).toBe(hears ? "u2" : null));
    if (hears) await synced(launcher);
    expect(sent()).toBe(0);
    if (!hears) tellLauncher();
    await main.signOut();

    await signIn(main, ADA);
    await vi.waitFor(() => expect(sent()).toBe(1));
  });

  it("never sends as the next person what a launcher took before it knew who was signed in", async () => {
    server.state.down = true;
    const main = await open(), launcher = await open(true);
    await launcher.capture("Call mum");
    expect(launcher.personId()).toBeNull();
    main.dropSession();
    await signIn(main, BEN);
    // The launcher hears of it only now, after the sign-in cleared the mark.
    await launcher.switchWorkspace("a2");
    launcher.stop();
    server.state.down = false;
    // An outbox is taken over only where locks tell that its window is closed.
    const locks = { request: (_name: string, _options: object, run: (lock: unknown) => unknown) => Promise.resolve(run({})), query: async () => ({ held: [] }) };
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    try {
      await main.refresh();
      await synced(main);
      expect([main.personId(), sent()]).toEqual(["u2", 0]);
    } finally {
      delete (navigator as { locks?: unknown }).locks;
    }
  });

  it("reaches a launcher that still holds the last person's token", async () => {
    const launcher = await open(true);
    await synced(launcher);
    await launcher.saveNow();
    token = null;
    const main = await open();
    tellLauncher();
    await signIn(main, BEN);
    await vi.waitFor(() => expect(launcher.personId()).toBe("u2"));
  });
});

describe("a token the keychain kept from an earlier sign-in", () => {
  it("is not used for the next person's copy or unsent changes", async () => {
    await adaWasHere();
    token = "tok";
    locked = true;
    const store = await open();
    await store.signOut();
    await signIn(store, BEN);
    await synced(store);
    server.state.down = true;
    await store.capture("Call mum");
    await store.saveNow();
    store.stop();

    server.state.down = false;
    locked = false;
    server.state.requests.length = 0;
    const next = await open();
    expect([next.signedIn, shown(next)]).toEqual([false, { person: null, tasks: 0 }]);
    await signIn(next, BEN);
    await vi.waitFor(() => expect(sent()).toBe(1));
  });

  it("gives way to a newer one in local storage", async () => {
    storage.setItem("token", "newer");
    const store = await open();
    await synced(store);
    expect(server.state.requests[0].headers.Authorization).toBe("Bearer newer");
    store.stop();
    server.state.requests.length = 0;
    await synced(await open());
    expect(server.state.requests[0].headers.Authorization).toBe("Bearer newer");
  });
});

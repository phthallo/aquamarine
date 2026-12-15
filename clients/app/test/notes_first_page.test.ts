import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { renameNote } from "../src/note_rename";
import { fakeServer, memoryStorage } from "./fake_server.js";

const SNAPSHOT = "snapshot:https://s|a1";

// A folder and `count` notes, newest first, so the fake server's first
// request holds notes 0 to 199 and later ones the rest.
function workspace(count: number) {
  const at = (i: number) => new Date(Date.UTC(2026, 10, 3, 12) - i * 60_000).toISOString();
  const notes = Array.from({ length: count }, (_, i) => ({ id: `n${i}`, title: `Note ${i}`, icon: null, body: `Text ${i}`, links: [] as string[], updated_at: at(i) }));
  return [{ id: "f1", title: "Folder", kind: "folder", icon: null, updated_at: at(0) }, ...notes];
}

// The fake server, with the notes requests after the first held until
// `release` and failed instead when `fail` is set.
function held(pages: ReturnType<typeof workspace>) {
  const server = fakeServer({ pages });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const state = { fail: false };
  const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith("/pages") && u.searchParams.get("offset")) {
      await gate;
      if (state.fail) return new Response(JSON.stringify({ error: "down" }), { status: 503 });
    }
    return server.fetch(String(url), init);
  };
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
  return { server, store, release, state };
}

describe("a cold refresh with more notes than one request holds", () => {
  it("shows the first request's notes while the rest load, and ends the refresh only once all are in", async () => {
    const { server, store, release } = held(workspace(450));
    const done = store.refresh();
    await vi.waitFor(() => expect(store.pages.size).toBe(201));
    expect(store.pages.get("n0")?.title).toBe("Note 0");
    expect(store.today).not.toBeNull();
    // Nothing that stands for "this device has every note" has moved yet.
    expect(store.notesMissing).toBe(true);
    expect(store.syncing).toBe(true);
    expect(store.cursor).toBe(0);
    expect(store.syncedAt).toBeNull();
    expect(store.read(SNAPSHOT)).toBeNull();
    let waited = false;
    const all = store.allNotes().then(() => { waited = true; });
    await new Promise((r) => setTimeout(r, 0));
    expect(waited).toBe(false);

    release();
    await done;
    await all;
    expect(store.pages.size).toBe(451);
    expect(store.notesMissing).toBe(false);
    expect(store.syncing).toBe(false);
    expect(store.cursor).toBe(server.state.cursor);
    expect(store.syncedAt).not.toBeNull();
    await vi.waitFor(() => expect(store.read(SNAPSHOT)).toContain("Note 449"));
  });

  it("finds a note that links the renamed one among the notes still loading", async () => {
    const pages = workspace(450);
    const linking = pages.find((p) => p.id === "n420")!;
    Object.assign(linking, { body: "See [[Note 3]].", links: ["Note 3"] });
    const { store, release } = held(pages);
    const done = store.refresh();
    await vi.waitFor(() => expect(store.pages.size).toBe(201));
    const renamed = renameNote(store, store.pages.get("n3")!, "Third");
    release();
    await done;
    expect(await renamed).toBe(0);
    expect(store.pages.get("n420")?.body).toBe("See [[Third]].");
  });

  it("keeps a note made meanwhile, and a sync after a failed load fetches every note again", async () => {
    const { store, release, state } = held(workspace(450));
    const done = store.refresh();
    await vi.waitFor(() => expect(store.pages.size).toBe(201));
    const made = store.createPage("Made meanwhile", "");
    state.fail = true;
    release();
    await done;
    // The refresh failed: the notes shown stay, nothing is dropped for the
    // ones that never came, and the cursor has not moved.
    expect(store.error).toBeTruthy();
    expect(store.notesMissing).toBe(true);
    expect(store.pages.has(made.id)).toBe(true);
    expect(store.pages.size).toBe(202);
    expect(store.cursor).toBe(0);

    state.fail = false;
    await store.sync();
    await vi.waitFor(() => expect(store.notesMissing).toBe(false));
    expect(store.pages.size).toBe(452);
    expect([...store.pages.values()].some((p) => p.title === "Made meanwhile")).toBe(true);
  });
});

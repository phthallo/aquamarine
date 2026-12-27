import { describe, it, expect, onTestFinished, vi } from "vitest";
import { Store } from "../src/store";
import * as cc from "../src/collection_crypto";
import { CORE } from "../src/collection_keys";
import type { AiAction } from "../src/types";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages } from "./account_key_fixture";
import { askAbout } from "../src/note_comments";

const signedIn = { server: "https://s", token: "tok", account: "a1" };
const TEXT = "News: rain all week";
const DAY = "2026-12-07";

type Proposed = Pick<AiAction, "id" | "tool" | "arguments"> & { auto_apply?: boolean; created_at?: string; read_updated_at?: string; workflow_name?: string };

// A workspace whose notes are end-to-end encrypted, on a device that holds
// their key. The server has the encrypted note "Diary" ("Lunch with Anna").
// AI is off until `start`, so a test sets the workspace up before anything
// is applied.
// `fail`: by action id, why the server refuses to apply it, with 422.
async function workspace(options: Record<string, unknown> = {}, fail: Record<string, string> = {}) {
  let before: ((stored: Map<string, AiAction>) => void) | null = null;
  const server = fakeServer(options);
  const ai = fakeAi(server, [], { saved: true, fail, beforeApply: (_a: AiAction, stored: Map<string, AiAction>) => before?.(stored) });
  // The encrypted notes with their ciphertext, which the fake server's list
  // of pages does not answer apart; the app opens note bodies from it.
  let hold: { part: string; asked: () => void; gate: Promise<void> } | null = null;
  const elsewhere: string[] = [];
  const fetch: typeof ai.fetch = async (input: unknown, init?: RequestInit) => {
    if (new Headers(init?.headers).get("X-Aquamarine-Account") === "a2") {
      const path = new URL(String(input)).pathname;
      if (!path.includes("/ai/")) return server.fetch(input, init);
      if ((init?.method ?? "GET") !== "GET") elsewhere.push(path);
      return Response.json([]);
    }
    const held = hold && String(input).includes(hold.part) ? hold : null;
    if (held) { hold = null; held.asked(); await held.gate; }
    return answer(input, init);
  };
  const answer: typeof ai.fetch = (input: unknown, init?: object) => new URL(String(input)).pathname.endsWith("/encryption/pages/records")
    ? Promise.resolve(Response.json(server.state.pages.filter((p: { ciphertext?: string }) => p.ciphertext).map(({ id, updated_at, ciphertext, key_version }: Record<string, unknown>) => ({ id, updated_at, ciphertext, key_version }))))
    : ai.fetch(input, init);
  const store = new Store(memoryStorage(signedIn), { fetch });
  await store.refresh();
  const { id, pagesKey } = await encryptPages(server, store, "Lunch with Anna");
  const aad = (pageId: string) => cc.recordAad("a1", CORE, "pages", pageId, 1);
  // How often the app asked for the changes it applies without asking.
  const asked = () => ai.requests.filter((r: { query: string }) => r.query === "?auto_apply=1").length;
  return {
    server, store, ai, id, elsewhere,
    // Switches to workspace a2, which has no changes, while the next
    // request whose address has `part` waits for its answer.
    switchDuring: async <T,>(part: string, run: () => Promise<T>): Promise<T> => {
      server.me.accounts = [{ id: "a1", name: "Home" }, { id: "a2", name: "Work" }];
      let release = () => {};
      const asked = new Promise<void>((done) => { hold = { part, asked: done, gate: new Promise((open) => { release = open; }) }; });
      const running = run();
      await asked;
      await store.switchWorkspace("a2");
      release();
      return running;
    },
    propose: (action: Proposed) => ai.propose({ summary: "Add to a note", created_at: "2026-12-07T06:00:00Z", ...action }),
    // Turns AI on and fetches the changes proposed since the store's first
    // load, as a run's end notice has the app do.
    start: async () => { server.me.user.ai_enabled = true; await store.refresh(); await store.ai.loadProposals(true); },
    // What another device does just before the first accept is decided,
    // or with `always` before each one.
    race: (play: (stored: Map<string, AiAction>) => void, always = false) => {
      before = always ? play : (stored) => { before = null; play(stored); };
    },
    seal: (pageId: string, note: { title: string; body: string }) => cc.encrypt(pagesKey, JSON.stringify(note), aad(pageId)),
    opened: async (sealed: { id: string; ciphertext: string }) => JSON.parse(await cc.decrypt(pagesKey, sealed.ciphertext, aad(sealed.id))),
    accepts: () => ai.requests.filter((r: { path: string }) => r.path.endsWith("/apply")).map((r: { body: any }) => r.body),
    // The ids of the changes the app dismissed on the server.
    rejects: () => ai.requests.filter((r: { path: string }) => r.path.endsWith("/reject")).map((r: { path: string }) => r.path.split("/")[3]),
    // One more pass over the waiting changes, once any pass under way ended.
    pass: () => vi.waitFor(async () => {
      const before = asked();
      await store.ai.applyWaiting();
      expect(asked()).toBe(before + 1);
    }),
    action: (actionId: string) => store.ai.latest({ id: actionId } as AiAction)
  };
}

const errorShown = () => document.querySelector("#note.error:not([hidden])")?.textContent ?? null;

describe("an agent's note writes in an encrypted workspace", () => {
  it("seals and accepts a waiting workflow append after a sync, and Undo reads the note again", async () => {
    const { store, id, propose, start, opened, accepts, action } = await workspace();
    propose({ id: "w1", tool: "notes_append", arguments: { id, text: TEXT }, auto_apply: true });
    await start();
    await vi.waitFor(() => expect(action("w1").status).toBe("applied"));

    expect(accepts()).toEqual([{ sealed: { id, ciphertext: expect.stringMatching(/^v1\./), key_version: 1, category: null, date: null, tag_names: ["friends"], base_updated_at: "2026-11-01T10:00:00Z" } }]);
    expect(JSON.stringify(accepts())).not.toMatch(/rain|Anna/);
    expect(await opened(accepts()[0].sealed)).toEqual({ title: "Diary", body: `Lunch with Anna\n\n${TEXT}\n` });
    expect(store.pages.get(id)!.body).toBe(`Lunch with Anna\n\n${TEXT}\n`);
    expect(errorShown()).toBeNull();

    expect(await store.ai.decide(action("w1"), "undo")).toBe(true);
    await vi.waitFor(() => expect(store.pages.get(id)!.body).toBe("Lunch with Anna"));
    store.stop();
  });

  it("adds to an encrypted note, run after run, only the days its section lacks, in day order", async () => {
    const { store, id, propose, start, pass, opened, accepts, action } = await workspace();
    const section = "December 2026";
    propose({ id: "w1", tool: "notes_upsert", arguments: { id, section, entries: ["7 Dec 2026: it rained all week"] }, auto_apply: true });
    await start();
    await vi.waitFor(() => expect(action("w1").status).toBe("applied"));
    const entries = ["[[2026-12-07|7 December]]: rain all week", "[[2026-12-05|5 December]]: market", "[[2026-12-08|8 December]]: sun"];
    propose({ id: "w2", tool: "notes_upsert", arguments: { id, section, entries }, auto_apply: true });
    await pass();
    await vi.waitFor(() => expect(action("w2").status).toBe("applied"));

    const body = "Lunch with Anna\n\n## December 2026\n- [[2026-12-05|5 December]]: market\n- 7 Dec 2026: it rained all week\n- [[2026-12-08|8 December]]: sun\n";
    expect(await opened(accepts()[1].sealed)).toEqual({ title: "Diary", body });
    await vi.waitFor(() => expect(store.pages.get(id)!.body).toBe(body));
    store.stop();
  });

  it("appends after the text typed on this device that was still waiting to be sent", async () => {
    const { store, id, propose, start, opened, accepts, action } = await workspace();
    await store.loadPage(id);
    propose({ id: "w1", tool: "notes_append", arguments: { id, text: TEXT }, auto_apply: true });
    void store.updatePage(id, { body: "Lunch with Anna and Carl" });
    await start();
    await vi.waitFor(() => expect(action("w1").status).toBe("applied"));

    expect(await opened(accepts()[0].sealed)).toEqual({ title: "Diary", body: `Lunch with Anna and Carl\n\n${TEXT}\n` });
    store.stop();
  });

  it("adds the appended text to an edit that began while the accept was out, encrypted and with no conflict copy", async () => {
    const { server, store, id, propose, start, race, opened, action } = await workspace();
    await store.loadPage(id);
    const notes = server.state.pages.length;
    propose({ id: "w1", tool: "notes_append", arguments: { id, text: TEXT }, auto_apply: true });
    race(() => { void store.updatePage(id, { body: "Lunch with Anna and Carl" }); });
    await start();
    await vi.waitFor(() => expect(action("w1").status).toBe("applied"));
    await vi.waitFor(() => expect(store.pending).toBe(0));

    const merged = `Lunch with Anna and Carl\n\n${TEXT}\n`;
    expect(await opened(server.state.pages.find((p: { id: string }) => p.id === id))).toEqual({ title: "Diary", body: merged });
    expect(server.state.pages).toHaveLength(notes);
    expect(JSON.stringify(server.state.pages)).not.toMatch(/rain|Carl/);
    expect(store.pages.get(id)!.body).toBe(merged);
    expect(errorShown()).toBeNull();
    store.stop();
  });

  it("reads the note again and retries once when another device saved it first", async () => {
    const { server, store, id, propose, start, race, seal, opened, accepts, action } = await workspace();
    propose({ id: "w1", tool: "notes_append", arguments: { id, text: TEXT }, auto_apply: true });
    const theirs = await seal(id, { title: "Diary", body: "Lunch with Anna\n\nCall Bob" });
    let saved = "";
    race(() => {
      saved = server.stamp();
      Object.assign(server.state.pages.find((p: { id: string }) => p.id === id), { ciphertext: theirs, updated_at: saved });
    });
    await start();
    await vi.waitFor(() => expect(action("w1").status).toBe("applied"));

    expect(accepts().map((b: any) => b.sealed.base_updated_at)).toEqual(["2026-11-01T10:00:00Z", saved]);
    expect(await opened(accepts()[1].sealed)).toEqual({ title: "Diary", body: `Lunch with Anna\n\nCall Bob\n\n${TEXT}\n` });
    expect(errorShown()).toBeNull();
    store.stop();
  });

  it("leaves a change refused twice waiting without an error, applies the one after it, and tries again only after five minutes", async () => {
    const { server, store, id, propose, start, race, accepts, pass, action } = await workspace();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-07T08:00:00Z") });
    onTestFinished(() => { vi.useRealTimers(); });
    propose({ id: "w1", tool: "notes_append", arguments: { id, text: TEXT }, auto_apply: true });
    propose({ id: "w2", tool: "notes_create", arguments: { title: "Trip", body: "Pack" }, auto_apply: true });
    // Every accept of w1 finds the note saved again since it was read.
    const page = server.state.pages.find((p: { id: string }) => p.id === id);
    race(() => { page.updated_at = server.stamp(); }, true);
    await start();
    await vi.waitFor(() => expect(action("w2").status).toBe("applied"));
    expect(accepts()).toHaveLength(3);

    vi.setSystemTime(new Date("2026-12-07T08:04:00Z"));
    await pass();
    expect(accepts()).toHaveLength(3);
    expect(action("w1").status).not.toBe("applied");
    expect(await store.api.aiAutoApply()).toHaveLength(1);
    expect(errorShown()).toBeNull();

    race(() => {}, true);
    vi.setSystemTime(new Date("2026-12-07T08:06:00Z"));
    await pass();
    expect(action("w1").status).toBe("applied");
    store.stop();
  });

  it("dismisses a waiting change whose note was deleted, or that the server refuses for good, and applies the one after them", async () => {
    const { store, id, propose, start, accepts, rejects, action } = await workspace({}, { w2: "This note is in the trash." });
    propose({ id: "w1", tool: "notes_append", arguments: { id: crypto.randomUUID(), text: TEXT }, auto_apply: true });
    propose({ id: "w2", tool: "notes_append", arguments: { id, text: TEXT }, auto_apply: true });
    propose({ id: "w3", tool: "notes_append", arguments: { id, text: "Then sun" }, auto_apply: true });
    await start();
    await vi.waitFor(() => expect(action("w3").status).toBe("applied"));

    expect(rejects()).toEqual(["w1", "w2"]);
    expect([action("w1").status, action("w2").status]).toEqual(["rejected", "rejected"]);
    expect(store.pages.get(id)!.body).toBe("Lunch with Anna\n\nThen sun\n");
    // w2 was sent once and refused; w1 never was.
    expect(accepts()).toHaveLength(2);
    expect(await store.api.aiAutoApply()).toEqual([]);
    expect(errorShown()).toBeNull();
    store.stop();
  });

  it("applies only note writes, whatever else the server lists as applied without asking", async () => {
    const { store, propose, start, accepts, pass, action } = await workspace();
    propose({ id: "t1", tool: "tasks_create", arguments: { title: "Call the bank" }, auto_apply: true });
    await start();
    await pass();

    expect(accepts()).toEqual([]);
    expect(action("t1").status).not.toBe("applied");
    expect(await store.api.aiAutoApply()).toHaveLength(1);
    store.stop();
  });

  it("makes the day's note again when it vanished between the read and the accept", async () => {
    const { server, store, propose, start, race, seal, opened, accepts, action } = await workspace();
    propose({ id: "w1", tool: "notes_append", arguments: { date: DAY, text: TEXT }, auto_apply: true });
    const daily = crypto.randomUUID();
    const saved = server.stamp();
    server.state.pages.push({ id: daily, kind: "page", title: null, ciphertext: await seal(daily, { title: DAY, body: "Morning walk" }), key_version: 1, tags: [], links: [], updated_at: saved });
    // Another device deletes the day's note; this one still lists it.
    race(() => { server.state.pages = server.state.pages.filter((p: { id: string }) => p.id !== daily); });
    await start();
    await vi.waitFor(() => expect(action("w1").status).toBe("applied"));

    expect(accepts().map((b: any) => b.sealed)).toEqual([
      { id: daily, ciphertext: expect.any(String), key_version: 1, category: null, date: null, tag_names: [], base_updated_at: saved },
      { id: expect.not.stringMatching(daily), ciphertext: expect.any(String), key_version: 1, category: null, date: null, tag_names: [], created: true, parent_id: expect.any(String) }
    ]);
    expect(await opened(accepts()[1].sealed)).toEqual({ title: DAY, body: `${TEXT}\n` });
    expect(errorShown()).toBeNull();
    store.stop();
  });

  it("sends a day's whole new daily note, from the template, when the day has none", async () => {
    const { server, store, propose, start, seal, opened, accepts, action } = await workspace();
    const template = crypto.randomUUID();
    server.state.pages.push({ id: template, kind: "page", template: true, title: null, ciphertext: await seal(template, { title: "Daily note", body: "# {{date}}\n\n## Journal" }), key_version: 1, tags: [], links: [], updated_at: "2026-11-01T10:00:00Z" });
    propose({ id: "w1", tool: "notes_append", arguments: { date: DAY, text: TEXT }, auto_apply: true });
    await start();
    await vi.waitFor(() => expect(action("w1").status).toBe("applied"));

    const [{ sealed }] = accepts();
    expect(sealed).toEqual({ id: expect.any(String), ciphertext: expect.any(String), key_version: 1, category: null, date: null, tag_names: [], created: true, parent_id: expect.any(String) });
    expect(JSON.stringify(sealed)).not.toContain("rain");
    expect(await opened(sealed)).toEqual({ title: DAY, body: `# ${DAY}\n\n## Journal\n\n${TEXT}\n` });
    const folder = server.state.pages.find((p: { id: string }) => p.id === sealed.parent_id);
    expect(folder.kind).toBe("folder");
    expect(await opened(folder)).toMatchObject({ title: "Daily notes" });
    expect(store.pageByTitle(DAY)!.body).toBe(`# ${DAY}\n\n## Journal\n\n${TEXT}\n`);
    store.stop();
  });

  it("appends to the daily note another device made, for the day the change was proposed", async () => {
    const { server, store, propose, start, seal, opened, accepts, action } = await workspace({ preferences: { timezone: "Australia/Sydney" } });
    // 07:00 on 7 December in Sydney.
    propose({ id: "w1", tool: "notes_append", arguments: { date: "today", text: TEXT }, auto_apply: true, created_at: "2026-12-06T20:00:00Z" });
    const daily = crypto.randomUUID();
    const saved = server.stamp();
    server.state.pages.push({ id: daily, kind: "page", title: null, ciphertext: await seal(daily, { title: DAY, body: "Morning walk" }), key_version: 1, tags: [], links: [], updated_at: saved });
    await start();
    await vi.waitFor(() => expect(action("w1").status).toBe("applied"));

    expect(accepts().map((b: any) => b.sealed)).toEqual([{ id: daily, ciphertext: expect.any(String), key_version: 1, category: null, date: null, tag_names: [], base_updated_at: saved }]);
    expect(await opened(accepts()[0].sealed)).toEqual({ title: DAY, body: `Morning walk\n\n${TEXT}\n` });
    store.stop();
  });

  it("shows no error when another device accepted the change first", async () => {
    const { store, id, propose, start, race, accepts, action } = await workspace();
    propose({ id: "w1", tool: "notes_append", arguments: { id, text: TEXT }, auto_apply: true });
    race((stored) => stored.set("w1", { ...stored.get("w1")!, status: "applied", arguments: { id } }));
    await start();
    await vi.waitFor(() => expect(action("w1").status).toBe("applied"));
    await store.sync();

    expect(accepts()).toHaveLength(1);
    expect(errorShown()).toBeNull();
    store.stop();
  });

  it("leaves the change waiting on a device without the notes key", async () => {
    const server = fakeServer();
    const ai = fakeAi(server, [], { saved: true });
    server.me.user.ai_enabled = true;
    server.state.encrypted[CORE] = { pages: 1 };
    server.state.pages = [{ id: "n1", kind: "page", title: null, ciphertext: "v1.a.b", key_version: 1, tags: [], links: [], updated_at: "2026-11-01T10:00:00Z" }];
    ai.propose({ id: "w1", tool: "notes_append", summary: "Add to a note", arguments: { id: "n1", text: TEXT }, auto_apply: true, created_at: "2026-12-07T06:00:00Z" });
    const store = new Store(memoryStorage(signedIn), { fetch: ai.fetch });
    await store.refresh();
    await store.ai.applyWaiting();

    expect(store.aiEnabled).toBe(true);
    expect(store.pages.get("n1")!.locked).toBe(true);
    expect(ai.requests.filter((r: { path: string; query: string }) => r.path.endsWith("/apply") || r.query === "?auto_apply=1")).toEqual([]);
    expect(await store.api.aiAutoApply()).toHaveLength(1);
    store.stop();
  });

  it("seals a new note when the member accepts it, with its tags beside the ciphertext", async () => {
    const { store, propose, start, opened, accepts, action } = await workspace();
    propose({ id: "c1", tool: "notes_create", arguments: { title: "Trip", body: "Pack the #travel bags", tags: ["plans"] } });
    await start();
    await vi.waitFor(() => expect(store.ai.proposals.map((a) => a.id)).toEqual(["c1"]));

    expect(await store.ai.decide(action("c1"), "apply")).toBe(true);
    const [{ sealed }] = accepts();
    expect(sealed).toEqual({ id: expect.any(String), ciphertext: expect.any(String), key_version: 1, category: null, date: null, tag_names: ["plans", "travel"], created: true });
    expect(JSON.stringify(sealed)).not.toMatch(/Trip|Pack/);
    expect(await opened(sealed)).toEqual({ title: "Trip", body: "Pack the #travel bags" });
    expect(store.pages.get(sealed.id)).toMatchObject({ title: "Trip", body: "Pack the #travel bags" });
    store.stop();
  });

  it("dismisses a workflow's new note whose title an encrypted note already has, whatever its case, files the rest in System, and still makes a chat's", async () => {
    const { server, store, propose, start, opened, accepts, rejects, action } = await workspace();
    const workflow = { workflow_name: "Update Personal pages", auto_apply: true };
    propose({ id: "w1", tool: "notes_create", arguments: { title: " diary ", body: "Health" }, ...workflow });
    propose({ id: "w2", tool: "notes_create", arguments: { title: "Trip", body: "Pack" }, ...workflow });
    propose({ id: "c1", tool: "notes_create", arguments: { title: "Diary", body: "Second diary" } });
    const notes = server.state.pages.length;
    await start();
    await vi.waitFor(() => expect(action("w2").status).toBe("applied"));

    expect(rejects()).toEqual(["w1"]);
    expect(action("w1").status).toBe("rejected");
    expect(await opened(accepts()[0].sealed)).toEqual({ title: "Trip", body: "Pack" });
    // The workflow named no folder, so its note goes in "System", made on the server first.
    const folder = server.state.pages.find((p: { id: string }) => p.id === accepts()[0].sealed.parent_id);
    expect([folder?.kind, folder?.parent_id, (await opened(folder)).title]).toEqual(["folder", null, "System"]);
    expect(server.state.pages).toHaveLength(notes + 2);

    expect(await store.ai.decide(action("c1"), "apply")).toBe(true);
    expect(await opened(accepts()[1].sealed)).toEqual({ title: "Diary", body: "Second diary" });
    expect(accepts()[1].sealed.parent_id).toBeUndefined();
    store.stop();
  });

  it("seals a proposed append when the member accepts it, and shows why when it is refused", async () => {
    const { store, id, propose, start, opened, accepts, action } = await workspace();
    propose({ id: "p1", tool: "notes_append", arguments: { id, text: TEXT } });
    propose({ id: "p2", tool: "notes_append", arguments: { id: "gone", text: TEXT } });
    await start();
    await vi.waitFor(() => expect(store.ai.proposals.map((a) => a.id).sort()).toEqual(["p1", "p2"]));
    expect(accepts()).toEqual([]);

    expect(await store.ai.decide(action("p1"), "apply")).toBe(true);
    expect(accepts()).toHaveLength(1);
    expect(JSON.stringify(accepts())).not.toContain("rain");
    expect(await opened(accepts()[0].sealed)).toEqual({ title: "Diary", body: `Lunch with Anna\n\n${TEXT}\n` });
    expect(store.pages.get(id)!.body).toBe(`Lunch with Anna\n\n${TEXT}\n`);

    expect(await store.ai.decide(action("p2"), "apply")).toBe(false);
    expect(errorShown()).not.toBeNull();
    expect(accepts()).toHaveLength(1);
    store.stop();
  });

  it("seals a section edit and a rewrite that a device run proposed, made to the note as it is now", async () => {
    const { server, store, propose, start, opened, accepts, action, seal } = await workspace();
    const id = crypto.randomUUID();
    const body = "Intro\n\n## Health\nOld text\n\n```\n## Not a heading\n```\n\n## Money\nSaved";
    server.state.pages.push({ id, title: null, ciphertext: await seal(id, { title: "Life", body }), key_version: 1, tags: ["personal"], links: [], updated_at: "2026-11-02T10:00:00Z" });
    await store.refresh();
    propose({ id: "s1", tool: "notes_replace_section", arguments: { id, heading: "health", text: "Runs twice a week" } });
    propose({ id: "s2", tool: "notes_replace_section", arguments: { id, heading: "Not a heading", text: "Lost" } });
    propose({ id: "u1", tool: "notes_update", arguments: { id, title: "My life", body: "All new" } });
    await start();
    await vi.waitFor(() => expect(store.ai.proposals.map((a) => a.id).sort()).toEqual(["s1", "s2", "u1"]));

    expect(await store.ai.decide(action("s1"), "apply")).toBe(true);
    expect(JSON.stringify(accepts())).not.toContain("twice");
    expect(await opened(accepts()[0].sealed)).toEqual({ title: "Life", body: "Intro\n\n## Health\nRuns twice a week\n\n## Money\nSaved\n" });
    expect(await store.ai.decide(action("s2"), "apply")).toBe(false);
    expect(accepts()).toHaveLength(1);

    expect(await store.ai.decide(action("u1"), "apply")).toBe(true);
    expect(await opened(accepts()[1].sealed)).toEqual({ title: "My life", body: "All new" });
    store.stop();
  });

  it("refuses a device run's change to a note saved after the run read it, and leaves one that saves at once waiting", async () => {
    const { server, store, propose, start, accepts, rejects, pass, action, seal } = await workspace();
    const id = crypto.randomUUID();
    server.state.pages.push({ id, title: null, ciphertext: await seal(id, { title: "Life", body: "## Health\nOld text" }), key_version: 1, tags: ["personal"], links: [], updated_at: "2026-11-02T10:00:00.000Z" });
    await store.refresh();
    const earlier = "2026-11-02T09:00:00.000Z";
    propose({ id: "s1", tool: "notes_replace_section", arguments: { id, heading: "Health", text: "Runs" }, read_updated_at: earlier });
    propose({ id: "s2", tool: "notes_replace_section", arguments: { id, heading: "Health", text: "Walks" }, auto_apply: true, read_updated_at: earlier });
    // The same instant as the note's, written with an offset.
    propose({ id: "s3", tool: "notes_replace_section", arguments: { id, heading: "Health", text: "Swims" }, read_updated_at: "2026-11-02T21:00:00+11:00" });
    await start();
    await vi.waitFor(() => expect(store.ai.proposals.map((a) => a.id).sort()).toEqual(["s1", "s3"]));
    await pass();
    expect(action("s2").status).toBe("proposed");

    expect(await store.ai.decide(action("s1"), "apply")).toBe(false);
    expect(errorShown()).toBe("This note changed after the update read it.");
    expect(accepts()).toEqual([]);
    expect(rejects()).toEqual([]);

    expect(await store.ai.decide(action("s3"), "apply")).toBe(true);
    expect(accepts()).toHaveLength(1);
    store.stop();
  });

  it("keeps a change applied without asking out of the workspace switched to meanwhile", async () => {
    const { store, propose, start, switchDuring, accepts, elsewhere } = await workspace();
    await start();
    propose({ id: "w1", tool: "notes_append", arguments: { date: "2026-12-07", text: TEXT }, auto_apply: true });
    await switchDuring("/w1/apply", () => store.ai.applyWaiting());
    expect(accepts()).toHaveLength(1);
    expect([...store.ai.actions.keys()]).toEqual([]);
    expect(elsewhere).toEqual([]);
    store.stop();
  });

  it("does not accept in the workspace switched to a change that was being asked for again", async () => {
    const { server, store, propose, start, switchDuring, action, seal, elsewhere } = await workspace();
    const id = crypto.randomUUID();
    server.state.pages.push({ id, title: null, ciphertext: await seal(id, { title: "Life", body: "## Health\nOld text" }), key_version: 1, tags: [], links: [], updated_at: "2026-11-02T10:00:00.000Z" });
    await store.refresh();
    const change = { id: "s1", tool: "notes_replace_section", arguments: { id, heading: "Health", text: "Runs" } };
    propose({ ...change, read_updated_at: "2026-11-02T09:00:00.000Z" });
    await start();
    const stale = action("s1");
    propose({ ...change, read_updated_at: "2026-11-02T10:00:00.000Z" });
    expect(await switchDuring("status=proposed", () => store.ai.decide(stale, "apply"))).toBe(false);
    expect([...store.ai.actions.keys()]).toEqual([]);
    expect(elsewhere).toEqual([]);
    store.stop();
  });
});

describe("the memory note", () => {
  type Asked = { requests: { method: string; path: string; body: any }[] };
  const sentRuns = (ai: Asked) => ai.requests.filter((r) => r.method === "POST" && r.path === "/ai/runs").map((r) => r.body);
  const sentMemory = (ai: Asked) => sentRuns(ai).map((body) => body.context.memory);

  const longNote = `I run a nursery 🌱.\n${Array.from({ length: 60 }, (_, n) => `\n## Bed ${n}\n- Rows ${n} and their plain wooden labels, planted in the spring\n`).join("")}\n## Dentist\nDr Okafor on Mill Street\n\n## Later\n- Never book anything on a Sunday\n`;

  it("goes whole with each request when it is encrypted and short", async () => {
    const { server, store, ai, seal } = await workspace();
    onTestFinished(() => store.stop());
    const id = crypto.randomUUID();
    const body = `Likes tea 🍵${"é".repeat(1_980)}`;
    // In the "System" folder, whose title the server can't read either.
    const folder = crypto.randomUUID();
    server.state.pages.push({ id: folder, kind: "folder", title: null, ciphertext: await seal(folder, { title: "System", body: "" }), key_version: 1, tags: [], links: [], updated_at: "2026-11-02T10:00:00Z" });
    server.state.pages.push({ id, parent_id: folder, title: null, ciphertext: await seal(id, { title: " Memory ", body }), key_version: 1, tags: [], links: [], updated_at: "2026-11-02T10:00:00Z" });
    await store.refresh();

    expect(await store.ai.ask("Hi", {})).toBe(true);
    expect(sentMemory(ai)).toEqual([body]);
    expect(sentRuns(ai)[0].context).not.toHaveProperty("memory_picked");
  });

  it("sends of a long encrypted note only its opening, rules, matching sections and headings", async () => {
    const { server, store, ai, seal, id: diary } = await workspace();
    onTestFinished(() => store.stop());
    const id = crypto.randomUUID();
    server.state.pages.push({ id, title: null, ciphertext: await seal(id, { title: "Memory", body: longNote }), key_version: 1, tags: [], links: [], updated_at: "2026-11-02T10:00:00Z" });
    await store.refresh();

    expect(await store.ai.ask("When do I see the dentist?", {})).toBe(true);
    const [{ context }] = sentRuns(ai);
    expect(context.memory).toBe("I run a nursery 🌱.\n\nRules and safety facts from the rest of the note:\n- Later: Never book anything on a Sunday");
    expect(context.memory_picked.sections).toEqual(["## Dentist\nDr Okafor on Mill Street"]);
    expect(context.memory_picked.left_out).toHaveLength(30);
    expect(context.memory_picked).toMatchObject({ more: 30, unnamed: false });
    expect(JSON.stringify(sentRuns(ai))).not.toContain("wooden labels");

    // The title of the note on screen counts as the member's words do.
    await store.updatePage(diary, { title: "Bed 7" });
    await store.aiRun("What is next?", { page_id: diary });
    expect(sentRuns(ai)[1].context.memory_picked.sections[0]).toMatch(/^## Bed 7\n/);
    // A workflow's run on this device gets the start of the note.
    expect(await store.sealedMemory()).toBe([...longNote].slice(0, 2_000).join(""));
  });

  it("is not sent from a shared workspace, where the server would not use it", async () => {
    const { server, store, ai, seal } = await workspace();
    onTestFinished(() => store.stop());
    server.state.members.push({ id: "m2", role: "member", user_id: "u2", name: "Ben", email_address: "ben@example.com", you: false, created_at: "2026-11-01T10:00:00Z" });
    const id = crypto.randomUUID();
    server.state.pages.push({ id, title: null, ciphertext: await seal(id, { title: "memory", body: "Likes tea" }), key_version: 1, tags: [], links: [], updated_at: "2026-11-02T10:00:00Z" });
    await store.refresh();

    expect(await store.ai.ask("Hi", {})).toBe(true);
    expect(sentMemory(ai)).toEqual([undefined]);
  });

  it("stays on the server when it is not encrypted", async () => {
    const server = fakeServer({ pages: [{ id: "m", title: "memory", body: "Likes tea", kind: "page", tags: [], links: [], updated_at: "2026-11-01T10:00:00Z" }] });
    const ai = fakeAi(server, []);
    const store = new Store(memoryStorage(signedIn), { fetch: ai.fetch });
    onTestFinished(() => store.stop());
    await store.refresh();

    expect(await store.ai.ask("Hi", {})).toBe(true);
    expect(sentMemory(ai)).toEqual([undefined]);
  });
});

describe("a rename of an encrypted note", () => {
  it("keeps text appended to the note after the rename read it and before the rename was saved", async () => {
    const server = fakeServer();
    // What another device does just before this one's next save of a note arrives.
    let before: (() => Promise<unknown>) | null = null;
    const fetch = async (input: unknown, init: { method?: string } = {}) => {
      const play = init.method === "PATCH" && new URL(String(input)).pathname.includes("/pages/") ? before : null;
      if (play) { before = null; await play(); }
      return server.fetch(input, init);
    };
    const store = new Store(memoryStorage(signedIn), { fetch });
    onTestFinished(() => store.stop());
    await store.refresh();
    const { id, pagesKey } = await encryptPages(server, store, "Lunch with Anna");
    await store.loadPage(id);
    const aad = cc.recordAad("a1", CORE, "pages", id, 1);
    const saved = () => server.state.pages.find((p: { id: string }) => p.id === id);
    before = async () => Object.assign(saved(), { ciphertext: await cc.encrypt(pagesKey, JSON.stringify({ title: "Diary", body: `Lunch with Anna\n\n${TEXT}\n` }), aad), updated_at: server.stamp() });

    await store.updatePage(id, { title: "Journal" });
    await vi.waitFor(() => expect(store.pending).toBe(0));
    expect(JSON.parse(await cc.decrypt(pagesKey, saved().ciphertext, aad))).toEqual({ title: "Journal", body: `Lunch with Anna\n\n${TEXT}\n` });
    expect(store.pages.get(id)).toMatchObject({ title: "Journal", body: `Lunch with Anna\n\n${TEXT}\n` });
  });
});

describe("Ask about this in an encrypted workspace", () => {
  it("saves the answer sealed, then asks the server to forget the run's plain reply", async () => {
    const { server, store, ai, id, opened } = await workspace();
    expect(await askAbout(store, id, "Anna", "Who is Anna?")).toBe(true);
    await vi.waitFor(() => expect(ai.requests.filter((r: { path: string }) => r.path.endsWith("/forget_reply")).map((r: { method: string; path: string }) => `${r.method} ${r.path}`)).toEqual(["POST /ai/runs/r1/forget_reply"]));
    const [comment] = server.state.comments;
    expect(comment.data).toBeNull();
    expect(await opened(comment)).toEqual({ data: { quote: "Anna", question: "Who is Anna?", answer: "No answer came back.", run_id: "r1", failed: false } });
  });
});

import { describe, it, expect } from "vitest";
import { Store } from "../src/store.js";
import { fakeServer, memoryStorage } from "./fake_server.js";

const tick = () => new Promise((r) => setTimeout(r, 0));

function make(options = {}, initial = {}) {
  const server = fakeServer(options);
  const store = new Store(memoryStorage(initial), { fetch: server.fetch });
  return { server, store };
}

describe("connection", () => {
  it("records the server and its sign-in methods", async () => {
    const { store } = make({ signIn: { github: true, email: false } });
    await store.setServer("https://notes.example/");
    expect(store.server).toBe("https://notes.example");
    expect(store.githubSignIn).toBe(true);
    expect(store.emailSignIn).toBe(false);
    expect(store.signInKnown).toBe(true);
  });

  it("rejects a server that is not Aquamarine", async () => {
    const store = new Store(memoryStorage(), { fetch: async () => new Response(JSON.stringify({ name: "Other" }), { status: 200 }) });
    await expect(store.setServer("https://x.example")).rejects.toThrow("not an Aquamarine server");
    expect(store.connected).toBe(false);
  });
});

describe("sign-in", () => {
  it("signs in with an email code and picks the only workspace", async () => {
    const { store } = make({}, { server: "https://s" });
    await store.requestCode("ada@example.com");
    await store.redeemCode("123456");
    expect(store.signedIn).toBe(true);
    expect(store.needsProfile).toBe(false);
    expect(store.accountId).toBe("a1");
    await tick();
    expect(store.me.user.name).toBe("Ada");
    expect(store.inbox.map((t) => t.title)).toEqual(["Buy milk"]);
    store.stop();
  });

  it("reports the GitHub device flow's pending and slow_down states", async () => {
    const { store, server } = make({ githubSlowDown: true, githubReady: 2 }, { server: "https://s" });
    const device = await store.githubDeviceCode();
    expect(device.user_code).toBe("ABCD-1234");
    expect(await store.githubPoll(device.device_code)).toBe("slow_down");
    expect(await store.githubPoll(device.device_code)).toBe("pending");
    expect(await store.githubPoll(device.device_code)).toBe("done");
    expect(server.state.githubPolls).toBe(3);
    expect(store.signedIn).toBe(true);
    store.stop();
  });

  it("asks for a profile when GitHub sign-in made a new identity", async () => {
    const { store } = make({ newUser: true }, { server: "https://s" });
    const device = await store.githubDeviceCode();
    await store.githubPoll(device.device_code);
    await store.githubPoll(device.device_code);
    expect(store.signedIn).toBe(true);
    expect(store.needsProfile).toBe(true);
    expect(store.hasWorkspace).toBe(false);
    await store.createProfile("Ada");
    expect(store.needsProfile).toBe(false);
    expect(store.accountId).toBe("a1");
    store.stop();
  });

  it("drops the token on 401", async () => {
    const { store, server } = make({}, { server: "https://s", token: "old", account: "a1" });
    server.state.unauthorized = true;
    await store.refresh();
    expect(store.signedIn).toBe(false);
    expect(store.hasWorkspace).toBe(false);
    expect(store.error).toBe("Sign in again");
  });

  it("a 401 on a write signs out and forgets the workspace data", async () => {
    const { store, server } = make({}, { server: "https://s", token: "old", account: "a1" });
    await store.refresh();
    expect(store.tasks.size).toBe(1);
    server.state.unauthorized = true;
    await expect(store.capture("x")).rejects.toThrow("Sign in again");
    expect(store.signedIn).toBe(false);
    expect(store.tasks.size).toBe(0);
    expect(store.read("snapshot")).toBeNull();
    store.stop();
  });

  it("a refresh started before a workspace switch does not land in the new one", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    let release;
    server.state.hold = new Promise((r) => { release = r; });
    const pending = store.refresh();
    store.switchWorkspace("a2");
    expect(store.accountId).toBe("a2");
    server.state.hold = null;
    release();
    await pending;
    await tick();
    const accounts = server.state.requests.filter((r) => r.path === "/me").map((r) => r.headers["X-Aquamarine-Account"]);
    expect(accounts).toEqual(["a1", "a2"]);
    expect(store.read("cursor")).toBe("3");
    expect(store.syncing).toBe(false);
    expect(store.tasks.size).toBe(1);
    store.stop();
  });

  it("sign out clears local state even when the server call fails", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1", snapshot: "{}" });
    server.state.unauthorized = true;
    await store.signOut();
    expect(store.signedIn).toBe(false);
    expect(store.read("snapshot")).toBeNull();
    expect(store.server).toBe("https://s");
  });
});

describe("sync", () => {
  it("applies the change feed and refetches today when records change", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    const todayCalls = () => server.state.requests.filter((r) => r.path === "/today").length;
    expect(todayCalls()).toBe(1);
    server.change("Task", { id: "t9", title: "New", status: "inbox", position: 0, tags: [] });
    server.change("Task", { id: "t1" }, "destroy");
    await store.sync();
    expect(store.inbox.map((t) => t.id)).toEqual(["t9"]);
    expect(store.cursor).toBe(server.state.cursor);
    expect(todayCalls()).toBe(2);
    await store.sync();
    expect(todayCalls()).toBe(2);
  });

  it("keeps a page body across list refreshes and feed updates", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.loadPage("p1");
    expect(store.pages.get("p1").body).toContain("[[Other]]");
    await store.refresh();
    expect(store.pages.get("p1").body).toContain("[[Other]]");
    server.change("Page", { id: "p1", title: "Renamed", updated_at: "2026-11-03T11:00:00Z" });
    await store.sync();
    expect(store.pages.get("p1").title).toBe("Renamed");
    expect(store.pages.get("p1").body).toContain("[[Other]]");
  });

  it("restores the snapshot before the first sync", async () => {
    const { store } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    const again = new Store(store.storage, { fetch: async () => { throw new TypeError("offline"); } });
    again.restore();
    expect(again.inbox.map((t) => t.title)).toEqual(["Buy milk"]);
    expect(again.workspaceName).toBe("Personal");
  });

  it("capture adds the task and updates preferences", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    await store.capture("Call mum");
    expect(store.inbox.map((t) => t.title)).toEqual(["Buy milk", "Call mum"]);
    await store.updatePreferences({ theme: "dark" });
    expect(store.pref("theme")).toBe("dark");
    expect(server.state.requests.at(-1).headers["X-Aquamarine-Account"]).toBe("a1");
  });

  it("creates, edits and deletes tasks, keeping subtasks out of the list", async () => {
    const { store, server } = make({}, { server: "https://s", token: "tok", account: "a1" });
    await store.refresh();
    const made = await store.createTask({ title: "Pack", due_on: "2026-11-04" });
    const sub = await store.createTask({ title: "Socks", parent_id: made.id });
    expect(store.openTasks.map((t) => t.title)).toEqual(["Buy milk", "Pack"]);
    expect(sub.parent_id).toBe(made.id);
    await store.updateTask(made.id, { title: "Pack bags" });
    expect(store.tasks.get(made.id).title).toBe("Pack bags");
    await store.deleteTask(made.id);
    expect(store.tasks.has(made.id)).toBe(false);
    expect(server.state.requests.at(-1)).toMatchObject({ method: "DELETE", path: `/tasks/${made.id}` });
  });
});

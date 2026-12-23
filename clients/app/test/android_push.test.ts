// @vitest-environment jsdom
// Push on Android (src/android_push.ts): what the page asks of the activity
// (DevicePush.kt) and what it sends the server.
import { afterEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { watchDevicePush } from "../src/android_push";
import { watchReminders } from "../src/reminder_alerts";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";

const PIXEL = "Mozilla/5.0 (Linux; Android 16; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36";
type Sent = { do: string; [key: string]: unknown };

// The app's page never ends, so its listeners are never removed.
let listening: MockInstance<typeof document.addEventListener> | undefined;

afterEach(() => {
  for (const [type, listener] of listening?.mock.calls ?? []) document.removeEventListener(type, listener);
  vi.restoreAllMocks();
  delete window.aquamarinePush;
  clearMocks();
  delete window.__TAURI_INTERNALS__;
  vi.unstubAllGlobals();
});

// `permission`: Android's answer, null while it can still ask. `service`:
// whether the phone has a push service.
async function phone({ permission = null as boolean | null, service = true, signedOut = false } = {}) {
  vi.resetModules();
  const state = { permission, service, endpoint: "https://push.test/1" };
  const asked = vi.fn(async () => { state.permission = true; return "granted"; });
  vi.stubGlobal("Notification", { permission: "default", requestPermission: asked });
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(PIXEL);
  listening = vi.spyOn(document, "addEventListener");
  mockIPC((cmd) => (cmd === "plugin:notification|is_permission_granted" ? state.permission : undefined));

  const sent: Sent[] = [];
  const reply = (data: object) => window.aquamarinePush!.onmessage!({ data: JSON.stringify(data) });
  const answer = () => reply(state.service ? { endpoint: state.endpoint, keys: { p256dh: "p", auth: "a" } } : {});
  window.aquamarinePush = {
    onmessage: null,
    postMessage(json) {
      const message = JSON.parse(json) as Sent;
      sent.push(message);
      if (message.do === "register") setTimeout(answer, 0);
    }
  };

  const requests: { call: string; body: any }[] = [];
  const server = fakeServer({});
  const fetch = (async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace(/^\/api\/v1/, "");
    const call = `${init.method ?? "GET"} ${path}`;
    if (path.startsWith("/push/") || call === "DELETE /session") requests.push({ call, body: init.body ? JSON.parse(String(init.body)) : null });
    if (path === "/push/key") return new Response(JSON.stringify({ public_key: "key" }), { headers: { "Content-Type": "application/json" } });
    if (path === "/push/subscription") return new Response(null, { status: 204 });
    return server.fetch(url, init);
  }) as typeof globalThis.fetch;
  const store = new Store(memoryStorage({ server: "https://s", ...(signedOut ? {} : { account: "a1", token: "tok" }) }), { fetch });
  if (!signedOut) await store.refresh();
  // The modules that push.ts loads for itself, so all share one state.
  const [push, state_] = [await import("../src/android_push"), await import("../src/push_state")];
  push.watchDevicePush(store);
  state_.watchPush(store);
  const did = (what: string) => sent.filter((m) => m.do === what);
  const saved = () => requests.filter((r) => r.call === "PUT /push/subscription").map((r) => r.body.endpoint);
  return { state, asked, sent, did, reply, requests, saved, store, ...state_ };
}

const remind = (store: Store, id: string, over: object = {}) => {
  store.notifications.set(id, { id, kind: "task_reminder", title: "Call", body: null, path: "/a1/tasks/t1", read_at: null, created_at: new Date().toISOString(), ...over } as never);
  store.changed();
};
const settle = () => new Promise((r) => setTimeout(r, 30));

describe("push on Android", () => {
  it("never asks for the permission at the start, and leaves the alerts to the push once it is given", async () => {
    const { store, asked, did, saved, askForAlerts, deviceAlerts } = await phone();
    watchReminders(store);
    await settle();
    expect(asked).not.toHaveBeenCalled();
    expect(did("register")).toEqual([]);

    expect(await askForAlerts(store)).toBe(true);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(deviceAlerts(store)).toBe("on");
    expect(did("register")).toEqual([{ do: "register", key: "key", account: "a1", ask: true }]);
    expect(saved()).toEqual(["https://push.test/1"]);
    remind(store, "n1");
    expect(did("show")).toEqual([]);
  });

  it("registers again at the start without a choice of push apps", async () => {
    const { asked, did, saved } = await phone({ permission: true });
    await vi.waitFor(() => expect(saved()).toEqual(["https://push.test/1"]));
    expect(did("register")).toEqual([{ do: "register", key: "key", account: "a1", ask: false }]);
    expect(asked).not.toHaveBeenCalled();
  });

  it("alerts from a sync on a phone with no push service", async () => {
    const { store, did, saved } = await phone({ permission: true, service: false });
    watchReminders(store);
    await vi.waitFor(() => expect(did("register")).toHaveLength(1));
    await settle();
    expect(saved()).toEqual([]);
    remind(store, "n1");
    expect(did("show")).toEqual([{ do: "show", id: "n1", title: "Call", path: "/a1/tasks/t1" }]);
  });

  it("sends the server an endpoint that the push service replaced, and alerts from a sync once it ends", async () => {
    const { store, state, did, reply, saved } = await phone({ permission: true });
    watchReminders(store);
    await vi.waitFor(() => expect(saved()).toHaveLength(1));
    await settle();
    state.endpoint = "https://push.test/2";
    reply({ endpoint: state.endpoint, keys: { p256dh: "p", auth: "a" } });
    await vi.waitFor(() => expect(saved()).toEqual(["https://push.test/1", "https://push.test/2"]));
    await settle();
    expect(saved()).toHaveLength(2);

    reply({});
    remind(store, "n1");
    expect(did("show")).toHaveLength(1);
  });

  it("sends the server an endpoint that comes after the phone first had none", async () => {
    const { state, did, reply, saved } = await phone({ permission: true, service: false });
    await vi.waitFor(() => expect(did("register")).toHaveLength(1));
    await settle();
    state.service = true;
    reply({ endpoint: state.endpoint, keys: { p256dh: "p", auth: "a" } });
    await vi.waitFor(() => expect(saved()).toEqual(["https://push.test/1"]));
    await settle();
    expect(did("register")).toHaveLength(2);
  });

  it("clears the phone on a workspace switch and registers for the new one", async () => {
    const { store, sent, did, saved } = await phone({ permission: true });
    await vi.waitFor(() => expect(saved()).toHaveLength(1));
    await settle();
    await store.switchWorkspace("a2");
    await vi.waitFor(() => expect(saved()).toHaveLength(2));
    expect(did("unregister")).toEqual([]);
    const kinds = sent.map((m) => m.do);
    expect(kinds.indexOf("clear")).toBeGreaterThan(kinds.indexOf("register"));
    expect(kinds.lastIndexOf("register")).toBeGreaterThan(kinds.indexOf("clear"));
    expect(did("register").at(-1)).toMatchObject({ account: "a2" });
  });

  it("unregisters at sign-out while the session still works", async () => {
    const { store, sent, saved, requests } = await phone({ permission: true });
    await vi.waitFor(() => expect(saved()).toHaveLength(1));
    await settle();
    requests.length = 0;
    await store.signOut();
    expect(sent.map((m) => m.do)).toContain("unregister");
    expect(requests.map((r) => r.call)).toEqual(["DELETE /push/subscription", "DELETE /session"]);
  });

  it("unregisters when the app starts signed out", async () => {
    const { did } = await phone({ signedOut: true });
    await settle();
    expect(did("unregister")).toHaveLength(1);
    expect(did("register")).toEqual([]);
  });

  it("takes a read or deleted notification off the phone", async () => {
    const { store, did } = await phone();
    await settle();
    remind(store, "n1", { read_at: new Date().toISOString() });
    remind(store, "n2");
    remind(store, "n3");
    await vi.waitFor(() => expect(did("read").at(-1)).toEqual({ do: "read", ids: ["n1"] }));
    store.apply({ id: 1, type: "Notification", record_id: "n3", action: "deleted", record: null });
    store.changed();
    await vi.waitFor(() => expect(did("read").at(-1)).toEqual({ do: "read", ids: ["n1", "n3"] }));
  });

  it("follows a permission changed in Android's settings", async () => {
    const { store, state, did, requests, saved, deviceAlerts } = await phone({ permission: true });
    await vi.waitFor(() => expect(saved()).toHaveLength(1));
    await settle();
    state.permission = false;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(requests.at(-1)!.call).toBe("DELETE /push/subscription"));
    expect(deviceAlerts(store)).toBe("blocked");
    expect(did("unregister")).toHaveLength(1);
    state.permission = true;
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(saved()).toHaveLength(2));
  });
});

it("does nothing without the activity's side", () => {
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fakeServer().fetch as typeof globalThis.fetch });
  expect(() => watchDevicePush(store)).not.toThrow();
});

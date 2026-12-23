// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { askForAlerts, setAlerts, watchPush } from "../src/push_state";
import { watchReminders } from "../src/reminder_alerts";
import { DeviceNotifications } from "../src/screens/settings/device_notifications";
import { fakeServer, memoryStorage } from "./fake_server.js";

const KEY = btoa(String.fromCharCode(4, 1, 2, 3)).replace(/=+$/, "");
const OTHER_KEY = btoa(String.fromCharCode(4, 9, 9, 9)).replace(/=+$/, "");
const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const stops: (() => void)[] = [];

// The browser's side: its permission, one push subscription and the
// notifications showing.
function fakeBrowser({ permission = "default", answer = "granted", agent = FIREFOX }: { permission?: string; answer?: string; agent?: string } = {}) {
  const shown: { tag: string; close: () => void }[] = [];
  const state = { subscription: null as null | { options: { applicationServerKey: ArrayBuffer }; toJSON: () => object; unsubscribe: () => Promise<boolean> }, made: 0, refuse: false, shown };
  const asked = vi.fn(async () => (FakeNotification.permission = answer));
  class FakeNotification {
    static permission = permission;
    static requestPermission = asked;
  }
  const pushManager = {
    getSubscription: async () => state.subscription,
    subscribe: async ({ applicationServerKey }: { applicationServerKey: Uint8Array<ArrayBuffer> }) => {
      if (state.refuse) throw new DOMException("push service error", "AbortError");
      const endpoint = `https://push.test/${++state.made}`;
      return state.subscription = {
        options: { applicationServerKey: applicationServerKey.slice().buffer },
        toJSON: () => ({ endpoint, keys: { p256dh: "p", auth: "a" } }),
        unsubscribe: async () => { state.subscription = null; return true; }
      };
    }
  };
  const registration = { pushManager, getNotifications: async () => [...shown] };
  const serviceWorker = Object.assign(new EventTarget(), { getRegistration: async () => registration, ready: Promise.resolve(registration) });
  // The push service ends the subscription, and the worker (sw/sw.ts) tells the page.
  const drop = () => {
    state.subscription = null;
    serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "push-changed" } }));
  };
  vi.stubGlobal("Notification", FakeNotification);
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { serviceWorker }));
  Object.defineProperty(navigator, "userAgent", { value: agent, configurable: true });
  return { state, asked, drop, Notification: FakeNotification };
}

async function open(key: string | null = KEY, storage: Record<string, string> = {}) {
  const server = fakeServer({});
  const push = { key, down: false };
  const sent: { method: string; path: string; body: any; token: string }[] = [];
  const fetch = (async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace(/^\/api\/v1/, "");
    const method = init.method ?? "GET";
    if (path.startsWith("/push/") || (path === "/session" && method === "DELETE")) {
      sent.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : null, token: new Headers(init.headers).get("Authorization") ?? "" });
    }
    if (push.down) throw new TypeError("Failed to fetch");
    if (path === "/push/key") return new Response(JSON.stringify({ public_key: push.key }), { headers: { "Content-Type": "application/json" } });
    if (path === "/push/subscription") return new Response(null, { status: 204 });
    return server.fetch(url, init);
  }) as typeof globalThis.fetch;
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", ...storage }), { fetch });
  await store.refresh();
  const requests = () => sent.map((r) => `${r.method} ${r.path}`);
  return { store, push, sent, requests };
}

const remind = (store: Store, id: string) => {
  store.notifications.set(id, { id, kind: "task_reminder", title: "Call", body: null, path: null, read_at: null, created_at: new Date().toISOString() } as never);
  store.changed();
};

beforeEach(() => { document.body.replaceChildren(); });
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.unstubAllGlobals();
});

describe("web push in the browser", () => {
  it("subscribes once leave is given, and leaves the alerts to the server's push from then on", async () => {
    const browser = fakeBrowser();
    const { store, sent } = await open();
    const notify = vi.fn(async () => {});
    watchReminders(store, notify);
    remind(store, "n1");
    expect(notify).toHaveBeenCalledTimes(1);

    expect(await askForAlerts(store)).toBe(true);
    expect(browser.asked).toHaveBeenCalledTimes(1);
    expect(sent.at(-1)).toMatchObject({ method: "PUT", path: "/push/subscription", body: { endpoint: "https://push.test/1", keys: { p256dh: "p", auth: "a" } } });
    remind(store, "n2");
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("alerts from a sync, as before, while the server has no push key", async () => {
    const browser = fakeBrowser();
    const { store, requests } = await open(null);
    const notify = vi.fn(async () => {});
    watchReminders(store, notify);
    expect(await askForAlerts(store)).toBe(true);
    expect(browser.state.made).toBe(0);
    expect(requests()).toEqual(["GET /push/key"]);
    remind(store, "n1");
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("never asks at the start, and renews the subscription only where leave was given", async () => {
    const undecided = fakeBrowser();
    const first = await open();
    watchPush(first.store);
    await new Promise((r) => setTimeout(r, 20));
    expect(undecided.asked).not.toHaveBeenCalled();
    expect(first.requests()).toEqual([]);

    const allowed = fakeBrowser({ permission: "granted" });
    const second = await open();
    watchPush(second.store);
    await vi.waitFor(() => expect(second.requests()).toEqual(["GET /push/key", "PUT /push/subscription"]));
    expect(allowed.asked).not.toHaveBeenCalled();
  });

  it("subscribes again at the start when the server's key changed, and keeps the subscription otherwise", async () => {
    const browser = fakeBrowser({ permission: "granted" });
    const { store, push } = await open();
    await askForAlerts(store);
    await askForAlerts(store);
    expect(browser.state.made).toBe(1);
    push.key = OTHER_KEY;
    await askForAlerts(store);
    expect(browser.state.made).toBe(2);
    expect([...new Uint8Array(browser.state.subscription!.options.applicationServerKey)]).toEqual([4, 9, 9, 9]);
  });

  it("subscribes once the server answers again when it couldn't be reached at the start", async () => {
    fakeBrowser({ permission: "granted" });
    const { store, push, requests } = await open();
    push.down = true;
    watchPush(store);
    await vi.waitFor(() => expect(requests()).toEqual(["GET /push/key"]));
    await store.sync();
    expect(store.offline).toBe(true);
    expect(requests()).toEqual(["GET /push/key"]);
    push.down = false;
    await store.sync();
    await vi.waitFor(() => expect(requests()).toEqual(["GET /push/key", "GET /push/key", "PUT /push/subscription"]));
  });

  it("subscribes again when the browser drops the subscription, only in the workspace it was for", async () => {
    const browser = fakeBrowser({ permission: "granted" });
    const { store, sent } = await open();
    await askForAlerts(store);
    sent.length = 0;
    browser.drop();
    await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ method: "PUT", body: { endpoint: "https://push.test/2" } }));

    store.write("push_account", "a2");
    browser.drop();
    await new Promise((r) => setTimeout(r, 20));
    expect(browser.state.made).toBe(2);
  });

  it("alerts from a sync when the browser drops the subscription and can't make another", async () => {
    const browser = fakeBrowser({ permission: "granted" });
    const { store } = await open();
    const notify = vi.fn(async () => {});
    watchReminders(store, notify);
    await askForAlerts(store);
    browser.state.refuse = true;
    browser.drop();
    remind(store, "n1");
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("switched off, removes the subscription, shows nothing from a sync, and stays off when a reminder is picked", async () => {
    const browser = fakeBrowser({ permission: "granted" });
    const { store, requests } = await open();
    await askForAlerts(store);
    const notify = vi.fn(async () => {});
    watchReminders(store, notify);
    await setAlerts(store, false);
    expect(browser.state.subscription).toBeNull();
    expect(requests().at(-1)).toBe("DELETE /push/subscription");
    remind(store, "n1");
    expect(notify).not.toHaveBeenCalled();
    expect(await askForAlerts(store)).toBe(false);
    expect(browser.state.made).toBe(1);

    await setAlerts(store, true);
    expect(browser.state.made).toBe(2);
  });

  it("removes the subscription at sign-out before the session ends", async () => {
    const browser = fakeBrowser({ permission: "granted" });
    const { store, sent } = await open();
    await askForAlerts(store);
    sent.length = 0;
    await store.signOut();
    expect(browser.state.subscription).toBeNull();
    expect(sent.map((r) => [r.method, r.path, r.token])).toEqual([
      ["DELETE", "/push/subscription", "Bearer tok"],
      ["DELETE", "/session", "Bearer tok"]
    ]);
  });

  it("closes a shown notification once its record is read", async () => {
    const browser = fakeBrowser({ permission: "granted" });
    const { store } = await open();
    const [read, unread] = ["n1", "n2"].map((tag) => ({ tag, close: vi.fn() }));
    browser.state.shown.push(read, unread);
    remind(store, "n1");
    remind(store, "n2");
    await askForAlerts(store);
    expect(read.close).not.toHaveBeenCalled();
    store.notifications.set("n1", { ...store.notifications.get("n1")!, read_at: new Date().toISOString() });
    store.changed();
    await vi.waitFor(() => expect(read.close).toHaveBeenCalled());
    expect(unread.close).not.toHaveBeenCalled();
  });

  it("closes a shown notification once a sync deletes its record, and leaves one it doesn't know", async () => {
    const browser = fakeBrowser({ permission: "granted" });
    const { store } = await open();
    const [deleted, elsewhere] = ["n1", "n2"].map((tag) => ({ tag, close: vi.fn() }));
    browser.state.shown.push(deleted, elsewhere);
    remind(store, "n1");
    await askForAlerts(store);
    store.apply({ id: 1, type: "Notification", record_id: "n1", action: "deleted", record: null });
    store.changed();
    await vi.waitFor(() => expect(deleted.close).toHaveBeenCalled());
    expect(elsewhere.close).not.toHaveBeenCalled();
  });
});

describe("the row in Settings", () => {
  async function row(options: Parameters<typeof fakeBrowser>[0], supported = true) {
    const browser = fakeBrowser(options);
    if (!supported) vi.stubGlobal("Notification", undefined);
    const { store } = await open();
    stops.push(render(() => <DeviceNotifications store={store} />, document.body));
    const control = () => document.querySelector<HTMLInputElement>("input");
    return { browser, control, text: () => document.body.textContent };
  }

  it("asks from the switch, which stays off when the person refuses", async () => {
    const { browser, control, text } = await row({ answer: "denied" });
    expect(text()).toContain("Firefox on Linux");
    expect(control()!.checked).toBe(false);
    control()!.click();
    await vi.waitFor(() => expect(text()).toContain("Blocked in Firefox's site permissions"));
    expect(browser.asked).toHaveBeenCalledTimes(1);
    expect(control()!.checked).toBe(false);
    expect(control()!.disabled).toBe(true);
  });

  it("turns on once allowed and off again", async () => {
    const { control } = await row({});
    control()!.click();
    await vi.waitFor(() => expect(control()!.checked).toBe(true));
    control()!.click();
    await vi.waitFor(() => expect(control()!.checked).toBe(false));
  });

  it("shows the Home Screen steps in place of the switch on an iPhone, and nothing in another browser without notifications", async () => {
    const phone = await row({ agent: IPHONE }, false);
    expect(phone.control()).toBeNull();
    expect(phone.text()).toContain("On this iPhone");
    expect([...document.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["Tap Share in Safari", "Tap Add to Home Screen", "Open Aquamarine from there"]);
    for (const stop of stops.splice(0)) stop();
    expect((await row({}, false)).text()).toBe("");
  });
});

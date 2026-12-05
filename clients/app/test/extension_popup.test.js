// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The browser extension's popup and background worker, run against stubbed
// extension APIs and a stubbed server.
const stored = { server: "https://s", token: "tok", account: "a1" };
const badge = { text: "", title: "" };
const listeners = {};
const on = (name) => ({ addListener: (fn) => { listeners[name] = fn; } });
let inbox = 1;
let status = 200;
let popup = [];
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async (keys) => Object.fromEntries(keys.filter((k) => k in stored).map((k) => [k, structuredClone(stored[k])])),
        set: async (values) => { Object.assign(stored, structuredClone(values)); }
      }
    },
    action: {
      setBadgeBackgroundColor: async () => {},
      setBadgeText: async ({ text }) => { badge.text = text; },
      setTitle: async ({ title }) => { badge.title = title; }
    },
    runtime: { sendMessage: async () => ({ ok: true }), openOptionsPage: () => {}, onInstalled: on("installed"), onStartup: on("startup"), onMessage: on("message") },
    tabs: { query: async () => [{ title: "An article", url: "https://example.com/a" }] },
    contextMenus: { create: () => {}, onClicked: on("menu") },
    commands: { onCommand: on("command") },
    alarms: { onAlarm: on("alarm"), clear: async () => {}, create: () => {} }
  });
  vi.stubGlobal("fetch", async (url, init) => {
    if (status !== 200) return new Response("{}", { status });
    const path = new URL(url).pathname;
    if (path === "/api/v1/me") return Response.json({ account: { id: "a1", preferences: {} } });
    if (path === "/api/v1/today") return Response.json({ overdue: [], scheduled: [], due: [], inbox_count: inbox });
    if (init?.method === "POST") {
      inbox += 1;
      return Response.json({ id: "t2", tasks: [{ id: "t2" }] }, { status: 201 });
    }
    return new Response("{}", { status: 404 });
  });
  const html = readFileSync(join(process.cwd(), "../extension/popup.html"), "utf8");
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("<script"));
  await import("../../extension/api.js");
  await import("../../extension/popup.js");
  await import("../../extension/background.js");
  await wait();
  popup = [...document.body.childNodes];
});

// The shared setup empties the body after each test; the popup's listeners
// stay on these nodes.
beforeEach(() => document.body.replaceChildren(...popup));

describe("browser extension badge", () => {
  it("shows the new unscheduled count after Add in the popup", async () => {
    expect(badge.text).toBe("1");
    document.getElementById("text").value = "Buy milk";
    document.getElementById("capture").dispatchEvent(new Event("submit", { cancelable: true }));
    await wait();
    expect(badge.text).toBe("2");
  });

  it("signs out on a rejected token, keeps captures, links to sign in again and sends them after sign-in", async () => {
    status = 401;
    await listeners.menu({ menuItemId: "aquamarine-capture" }, { title: "An article", url: "https://example.com/a" });
    expect(stored.token).toBe("");
    expect(badge.text).toBe("+1");

    document.getElementById("text").value = "Call the bank";
    document.getElementById("capture").dispatchEvent(new Event("submit", { cancelable: true }));
    await wait();
    expect(document.getElementById("status").textContent).toBe("Signed out. 2 captures wait to be sent.");
    expect(document.getElementById("sign-in").hidden).toBe(false);
    expect(stored.outbox).toHaveLength(2);

    status = 200;
    const before = inbox;
    await globalThis.AquamarineApi.save({ token: "tok2" });
    await new Promise((done) => listeners.message({ type: "sync" }, {}, done));
    expect(inbox).toBe(before + 2);
    expect(stored.outbox).toHaveLength(0);
    expect(badge.text).toBe(String(inbox));
  });
});

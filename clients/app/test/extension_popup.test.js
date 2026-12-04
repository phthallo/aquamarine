// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll } from "vitest";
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
});

describe("browser extension badge", () => {
  it("shows the new unscheduled count after Add in the popup", async () => {
    expect(badge.text).toBe("1");
    document.getElementById("text").value = "Buy milk";
    document.getElementById("capture").dispatchEvent(new Event("submit", { cancelable: true }));
    await wait();
    expect(badge.text).toBe("2");
  });

  it("names the reason for a failed menu capture when the pointer rests on the button", async () => {
    status = 401;
    await listeners.menu({ menuItemId: "aquamarine-capture" }, { title: "An article", url: "https://example.com/a" });
    expect(badge.text).toBe("!");
    expect(badge.title).toBe("Aquamarine: The server rejected the token. Make a new one under Settings, Account.");
    status = 200;
  });
});

// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The browser extension's popup and background worker, run against stubbed
// extension APIs and a stubbed server.
const stored = { server: "https://s", token: "tok", account: "a1" };
const badge = { text: "", title: "", icon: "" };
const listeners = {};
const on = (name) => ({ addListener: (fn) => { listeners[name] = fn; } });
let inbox = 1;
let status = 200;
let popup = [];
let clipStatus = 201;
const clips = [];
const moved = [];
const POPUP = { id: "ext", url: "chrome-extension://ext/popup.html" };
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
      setTitle: async ({ title }) => { badge.title = title; },
      setIcon: async ({ path }) => { badge.icon = path[16]; }
    },
    runtime: { id: "ext", getURL: (path) => `chrome-extension://ext/${path}`, sendMessage: async () => ({ ok: true }), openOptionsPage: () => {}, onInstalled: on("installed"), onStartup: on("startup"), onMessage: on("message") },
    tabs: { query: async () => [{ title: "An article", url: "https://example.com/a" }], update: async (id, { url }) => { moved.push([id, url]); }, onUpdated: on("tab") },
    contextMenus: { create: () => {}, onClicked: on("menu") },
    commands: { onCommand: on("command") },
    alarms: { onAlarm: on("alarm"), clear: async () => {}, create: () => {} }
  });
  vi.stubGlobal("fetch", async (url, init) => {
    if (status !== 200) return new Response("{}", { status });
    const path = new URL(url).pathname;
    if (path === "/api/v1/me") return Response.json({ account: { id: "a1", preferences: {} } });
    if (path === "/api/v1/today") return Response.json({ overdue: [], scheduled: [], due: [], inbox_count: inbox });
    if (path === "/api/v1/web/clip") {
      clips.push(JSON.parse(init.body));
      if (clipStatus === 403) return Response.json({ error: "This token lacks write:notes" }, { status: 403 });
      return Response.json({ id: "p1", title: "An article", untrusted: true }, { status: clipStatus });
    }
    if (path === "/api/v1/browser/tasks/old-sign-in") return Response.json({ error: "scope browser:tasks required", code: "scope_required" }, { status: 403 });
    if (path.startsWith("/api/v1/browser/tasks/t")) return Response.json({ kind: "browser_task", id: "t1", state: path.endsWith("t1") ? "ready" : "ended" });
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
  await import("../../extension/connection.js");
  await import("../../extension/background.js");
  await wait();
  popup = [...document.body.childNodes];
});

// The shared setup empties the body after each test; the popup's listeners
// stay on these nodes.
beforeEach(() => document.body.replaceChildren(...popup));

describe("browser extension badge", () => {
  it("marks the icon with a dot and puts the new unscheduled count in its title after Add in the popup", async () => {
    expect(badge).toEqual({ text: "", title: "Aquamarine: 1 waiting", icon: "icons/icon-dot-16.png" });
    document.getElementById("text").value = "Buy milk";
    document.getElementById("capture").dispatchEvent(new Event("submit", { cancelable: true }));
    await wait();
    expect(badge.title).toBe("Aquamarine: 2 waiting");
  });

  it("clips the active tab, and asks for a new sign-in when the token cannot write notes", async () => {
    const status = document.getElementById("status");
    document.getElementById("clip-page").click();
    await wait();
    expect(clips.at(-1)).toMatchObject({ url: "https://example.com/a" });
    expect(clips.at(-1).id).toEqual(expect.any(String));
    expect(status.textContent).toBe("Saved to Clippings");
    expect(document.getElementById("sign-in").hidden).toBe(true);

    clipStatus = 403;
    document.getElementById("clip-page").click();
    await wait();
    expect(status.textContent).toBe("This sign-in can't clip pages.");
    expect(document.getElementById("sign-in").hidden).toBe(false);
    expect(stored.outbox ?? []).toHaveLength(0);
    clipStatus = 201;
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
    await new Promise((done) => listeners.message({ type: "sync" }, POPUP, done));
    expect(inbox).toBe(before + 2);
    expect(stored.outbox).toHaveLength(0);
    expect(badge).toEqual({ text: "", title: `Aquamarine: ${inbox} waiting`, icon: "icons/icon-dot-16.png" });

    inbox = 0;
    await new Promise((done) => listeners.message({ type: "sync" }, POPUP, done));
    expect(badge).toEqual({ text: "", title: "Aquamarine", icon: "icons/icon-16.png" });
  });

  it("opens the Task tab only for a running task on the member's own server", async () => {
    for (const url of ["https://s/browser/start/none", "https://s/browser/start/t2", "https://s/browser/start/t1/x", "https://s.example.com/browser/start/t1", "https://example.com/?https://s/browser/start/t1"]) await listeners.tab(4, { url });
    expect(moved).toEqual([]);
    await listeners.tab(5, { url: "https://s/browser/start/t1" });
    expect(moved).toEqual([[5, "chrome-extension://ext/task.html#t1"]]);
  });

  it("opens the Task tab when the sign-in can't run tasks", async () => {
    await listeners.tab(6, { url: "https://s/browser/start/old-sign-in" });
    expect(moved.at(-1)).toEqual([6, "chrome-extension://ext/task.html#old-sign-in"]);
  });

  it("takes no message from a script in a web page's tab", () => {
    expect(listeners.message({ type: "sync" }, { id: "ext", url: "https://example.com/" }, () => {})).toBe(false);
  });
});

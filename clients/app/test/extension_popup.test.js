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
const journal = [];
const tasks = [];
// What the server answers when asked whether notes are encrypted.
let check = () => Response.json({ encrypted: false });
// The page in the active tab, and what an open Aquamarine tab answers.
let shown = "<main>Read me</main>";
const handed = [];
let appTabs = [];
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
    permissions: { request: async () => true },
    scripting: {
      executeScript: async ({ target, args }) => {
        if (args) { handed.push([target.tabId, args[0]]); return [{ result: true }]; }
        if (shown == null) throw new Error("Cannot access contents of the page");
        return [{ result: { url: "https://example.com/a", title: "An article", html: shown } }];
      }
    },
    runtime: { id: "ext", getURL: (path) => `chrome-extension://ext/${path}`, sendMessage: (message) => new Promise((done) => { listeners.message(message, POPUP, done); }), openOptionsPage: () => {}, onInstalled: on("installed"), onStartup: on("startup"), onMessage: on("message") },
    tabs: { query: async ({ url }) => (url ? appTabs : [{ id: 7, title: "An article", url: "https://example.com/a" }]), update: async (id, { url }) => { moved.push([id, url]); }, onUpdated: on("tab") },
    contextMenus: { create: () => {}, onClicked: on("menu") },
    commands: { onCommand: on("command") },
    alarms: { onAlarm: on("alarm"), clear: async () => {}, create: () => {} }
  });
  vi.stubGlobal("fetch", async (url, init) => {
    if (status !== 200) return new Response("{}", { status });
    const path = new URL(url).pathname;
    if (path === "/api/v1/me") return Response.json({ account: { id: "a1", preferences: {} } });
    if (path === "/api/v1/today") return Response.json({ overdue: [], scheduled: [], due: [], inbox_count: inbox });
    if (path === "/api/v1/web/clip/check") return check();
    if (path === "/api/v1/journal") {
      journal.push(JSON.parse(init.body));
      return Response.json({ written: true }, { status: 201 });
    }
    if (path === "/api/v1/web/clip") {
      clips.push(JSON.parse(init.body));
      return Response.json({ id: "p1", title: "An article", untrusted: true }, { status: clipStatus });
    }
    if (path === "/api/v1/browser/tasks/old-sign-in") return Response.json({ error: "scope browser:tasks required", code: "scope_required" }, { status: 403 });
    if (path.startsWith("/api/v1/browser/tasks/t")) return Response.json({ kind: "browser_task", id: "t1", state: path.endsWith("t1") ? "ready" : "ended" });
    if (init?.method === "POST") {
      tasks.push(JSON.parse(init.body));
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

  it("saves the page of the active tab as the member sees it, and asks for a new sign-in when the token cannot", async () => {
    const status = document.getElementById("status");
    const save = async () => { document.getElementById("save-page").click(); await wait(); };
    await save();
    expect(clips.at(-1)).toMatchObject({ url: "https://example.com/a", title: "An article", html: "<main>Read me</main>", id: expect.any(String) });
    expect(status.textContent).toBe("Saved");
    expect(document.getElementById("sign-in").hidden).toBe(true);

    // More than 1 MB, cut inside a letter of two bytes.
    shown = `a${"é".repeat(600_000)}`;
    await save();
    expect(new TextEncoder().encode(clips.at(-1).html).length).toBeLessThan(1_000_004);
    // The browser lets no extension read the page: the server reads it.
    shown = null;
    await save();
    expect(clips.at(-1)).toEqual({ url: "https://example.com/a", title: "An article", id: expect.any(String) });
    shown = "<main>Read me</main>";

    check = () => Response.json({ error: "scope write:extensions required" }, { status: 403 });
    const sent = clips.length;
    await save();
    expect(status.textContent).toBe("This sign-in can't save pages.");
    expect(document.getElementById("sign-in").hidden).toBe(false);
    expect([clips.length, stored.outbox ?? []]).toEqual([sent, []]);
    check = () => Response.json({ encrypted: false });
  });

  it("puts a selection and a picture in today's note, where a page's words format nothing", async () => {
    const tab = { id: 7, title: "An [odd] article", url: "https://example.com/a_(b)" };
    const menu = (info) => listeners.menu({ menuItemId: "aquamarine-capture", ...info }, tab);
    await menu({ selectionText: "First #tag\n\n# a ==b== \\#c\n---\n[[Secrets]] ", linkUrl: "https://example.com/other" });
    expect(journal.at(-1)).toMatchObject({ text: "[An \\[odd\\] article](https://example.com/a_%28b%29)\nFirst &#35;tag\n\\# a &#61;=b&#61;= \\\\&#35;c\n\\---\n\\[\\[Secrets\\]\\]", id: expect.any(String), written_at: expect.any(String) });
    await menu({ srcUrl: "https://cdn.example/x.png", mediaType: "image" });
    expect(journal.at(-1).text).toBe("[An \\[odd\\] article](https://example.com/a_%28b%29)\n![](https://cdn.example/x.png)");
    await menu({ linkUrl: "https://example.com/other" });
    expect(clips.at(-1)).toEqual({ url: "https://example.com/other", id: expect.any(String) });
  });

  it("sends the server nothing of a page while notes are encrypted, and hands it to an open Aquamarine tab", async () => {
    const status = document.getElementById("status");
    const before = [clips.length, journal.length, tasks.length];
    check = () => Response.json({ encrypted: true });
    document.getElementById("save-page").click();
    await wait();
    expect(status.textContent).toBe("Notes are encrypted. Open Aquamarine in a tab, then try again.");
    appTabs = [{ id: 1, url: "https://s/a2/app#/today" }, { id: 2, url: "https://s/a1/app#/notes" }];
    document.getElementById("save-page").click();
    await wait();
    expect(status.textContent).toBe("Saved");
    expect(handed).toEqual([[2, { id: expect.any(String), account: "a1", until: expect.any(Number), url: "https://example.com/a", text: null }]]);
    // The server is away: the last answer still counts, and no page is kept.
    check = () => { throw new TypeError("Failed to fetch"); };
    await listeners.menu({ menuItemId: "aquamarine-capture", selectionText: "Private words" }, { id: 7, title: "An article", url: "https://example.com/a" });
    expect(handed.at(-1)[1].text).toContain("Private words");
    expect([[clips.length, journal.length, tasks.length], stored.outbox ?? []]).toEqual([before, []]);
    // Another workspace's answer doesn't make this one forgotten.
    check = () => Response.json({ encrypted: false });
    stored.account = "a2";
    document.getElementById("save-page").click();
    await wait();
    before[0] += 1;
    stored.account = "a1";
    appTabs = [];
    for (const answer of [() => { throw new TypeError("Failed to fetch"); }, () => Response.json({}, { status: 404 }), () => new Response("<html>")]) {
      check = answer;
      document.getElementById("save-page").click();
      await wait();
      expect(status.textContent).toBe("Notes are encrypted. Open Aquamarine in a tab, then try again.");
    }
    // Encrypted while the page waited: its text goes, its address stays.
    stored.outbox = [{ server: "https://s", account: "a1", path: "/web/clip", body: { id: "w1", url: "https://example.com/w", html: "Private" }, task: { title: "W" } }];
    check = () => Response.json({ encrypted: true });
    await globalThis.AquamarineApi.flush();
    expect(stored.outbox).toMatchObject([{ body: { id: "w1", url: "https://example.com/w" } }]);
    expect(JSON.stringify(stored.outbox)).not.toContain("Private");
    stored.outbox = [];
    expect([clips.length, journal.length, tasks.length]).toEqual(before);
    check = () => Response.json({ encrypted: false });
    await globalThis.AquamarineApi.addEntry("x", { title: "x" });
  });

  it("clips the address, or makes a task, on a server from before Saved pages", async () => {
    check = () => Response.json({ error: "not found" }, { status: 404 });
    document.getElementById("save-page").click();
    await wait();
    expect(clips.at(-1)).toEqual({ url: "https://example.com/a", id: expect.any(String) });
    clipStatus = 404;
    document.getElementById("save-page").click();
    await wait();
    expect(tasks.at(-1)).toEqual({ title: "An article", notes: "https://example.com/a", id: expect.any(String) });
    expect(document.getElementById("status").textContent).toBe("Saved");
    clipStatus = 201;
    check = () => Response.json({ encrypted: false });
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
    expect(inbox).toBe(before + 1);
    expect(clips.at(-1)).toMatchObject({ url: "https://example.com/a", html: "<main>Read me</main>" });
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

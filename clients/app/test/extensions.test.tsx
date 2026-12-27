// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, onTestFinished } from "vitest";
import { DeviceKeys, deviceKeys, type DeviceKey } from "../src/device_key";
import { openText, unstored } from "../src/stored_text";
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { createContext, runInContext } from "node:vm";
import { createHash } from "node:crypto";
import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import { zipSync } from "fflate";
import { Store } from "../src/store";
import { BATCH_PAGES, ImportStopped } from "../src/vault_import";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { ExtensionHost, ScopeError, manifestChanges } from "../src/extensions/host";
import { keptViews, keptViewsKey } from "../src/extensions/kept_views";
import { keysFor, CORE } from "../src/collection_keys";
import { Sealing } from "../src/sealing";
import * as cc from "../src/collection_crypto";
import { person, identityKey, identityIndex, grant, encryptPages, encryptRecords as encryptedNotes } from "./account_key_fixture";
import { inlineSandbox, workerSource, DENIED_GLOBALS, RELAY } from "../src/extensions/sandbox";
import { validateManifest, validateIndex } from "../src/extensions/manifest";
import { newFromTemplate } from "../src/screens/templates";
import { preload } from "./preload";
import { importAll } from "./import_all";
import { sanitizeWidget } from "../src/extensions/widget";
import { extensionViewScreen, sanitizeView, viewNotice } from "../src/extensions/view";
import { ARRIVING_MS } from "../src/extensions/hosts";
import { viewRoute } from "../src/screens/routes";
import { clearUndo, undoLast } from "../src/notify";
import { pageScreen } from "../src/screens/pages";
import { eventEditor } from "../src/screens/calendar";
import { SWAP_WAIT_MS, swapScreen, type Nav } from "../src/screens/shell";
import type { AiSuggestionRequest, CalendarEvent } from "../src/types";
import { saveAutonomy, saveSuggestions } from "../src/suggest_setting";
import { EditorView } from "@codemirror/view";
import { fillHostParts, prepareHtml, suggestions } from "../src/extensions/enhance";
import { installAndEnable } from "../src/screens/settings/extensions";
import { connectFrame, inlineFrame, type FrameInk } from "../src/extensions/frame_host";
import { autosave, chart, tagPicker } from "../src/extensions/ui.js";
import { back } from "../src/android";
import { pushRoute, watchHistory } from "../src/history_nav";
import { drawIcons } from "../src/extensions/icons";
import { linkPill, linkedFrom } from "../src/links";
import { openRecord } from "../src/screens/open_reference";
import spec from "../src/extensions/spec.json";
import { ExtensionSources, Extensions } from "../src/screens/settings/extensions";
import { TodayTray } from "../src/screens/tray_questions";
import NeedsYou from "../src/screens/needs_you";
import { TimelineScreen } from "../src/screens/today_timeline";
import { setTodayTab } from "../src/needs";
import { watchAutoEnable } from "../src/extensions/auto_enable";
import { Notifications } from "../src/screens/notifications";
import { CollectionEncryption } from "../src/screens/settings/collection_encryption";
import { render } from "solid-js/web";
import { fireEvent } from "@solidjs/testing-library";

// `saved` keeps what `saveFile`, the download or save dialog, was handed.
const saved: { name: string; text: string; type: string }[] = [];
vi.mock("../src/platform.js", () => ({
  openExternal: vi.fn(), localFs: () => null, inTauri: () => !!window.__TAURI_INTERNALS__, desktopKeys: () => false, clientKind: () => "web",
  saveFile: async (name: string, bytes: Uint8Array, type: string) => { saved.push({ name, text: new TextDecoder().decode(bytes), type }); return true; }
}));

const COMMUNITY = resolve(fileURLToPath(import.meta.url), "../../../../community");
const settle = () => new Promise((r) => setTimeout(r, 0));
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// The buttons the open suggestion panel shows, by label.
const proposals = (root: Element) => [...root.querySelectorAll<HTMLButtonElement>(".sg-dots .mark-dot")];
const shownButtons = () => [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].map((b) => b.textContent || b.getAttribute("aria-label"));
const choose = (label: string) => [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent === label)!.click();

// Serves the repo's community folder as the server would at /extensions/.
function communityFetch(url: string) {
  const path = new URL(url).pathname.replace(/^\/extensions\//, "");
  try {
    const text = readFileSync(resolve(COMMUNITY, path), "utf8");
    return Promise.resolve(new Response(text, { status: 200 }));
  } catch {
    return Promise.resolve(new Response("not here", { status: 404 }));
  }
}

const MANIFEST = { id: "probe", name: "Probe", version: "1.0.0", minAppVersion: "0.1.0", scopes: ["read:notes"], main: "main.js" };

// `ai` answers the requests under /ai/ in place of the fake server, with a
// JSON body or a whole Response, or leaves one to it with undefined.
async function workspace(ai?: (path: string, body: unknown, account: string | null) => unknown, options: Record<string, unknown> = {}) {
  const server = fakeServer(options);
  const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
  const fetch = (async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace(/^\/api\/v1/, "");
    if (!ai || !path.startsWith("/ai/")) return server.fetch(url, init);
    const answer = await ai(path, init.body ? JSON.parse(String(init.body)) : null, new Headers(init.headers).get("X-Aquamarine-Account"));
    if (answer === undefined) return server.fetch(url, init);
    if (answer instanceof Response) return answer;
    return new Response(JSON.stringify(answer), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof globalThis.fetch;
  // The tab's sessionStorage, which a reload keeps.
  const session = memoryStorage();
  const store = new Store(storage, { fetch, session });
  await store.refresh();
  const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
  await host.load();
  return { server, store, host, session, storage };
}

// Installs an extension made of `code` with `scopes`, enabled, and returns a
// way to call its API as the sandbox would.
async function running(code: string, scopes: string[] = ["read:notes"], extra: Record<string, unknown> = {}) {
  const ctx = await workspace();
  const manifest = { ...MANIFEST, scopes, ...extra };
  ctx.host.fetchFn = ((url: string) => Promise.resolve(new Response(url.endsWith("manifest.json") ? JSON.stringify(manifest) : url.endsWith("index.json") ? JSON.stringify([{ id: "probe", name: "Probe", url: "probe/" }]) : code))) as typeof fetch;
  await ctx.host.install((await ctx.host.index())[0]);
  await ctx.host.enable("probe");
  await settle();
  await settle();
  return { ...ctx, call: (method: string, ...args: unknown[]) => ctx.host.call("probe", method, args) };
}

describe("manifest", () => {
  it("fills defaults and refuses what the app cannot honour", () => {
    expect(validateManifest(MANIFEST).description).toBe("");
    expect(validateManifest(MANIFEST).capture).toBe("");
    expect(() => validateManifest({ ...MANIFEST, capture: "Two\nlines" })).toThrow(/"capture" must be one line/);
    expect(() => validateManifest({ ...MANIFEST, capture: "c".repeat(301) })).toThrow(/"capture" is longer than 300/);
    expect(validateManifest({ ...MANIFEST, scopes: undefined }).scopes).toEqual([]);
    expect(() => validateManifest({ ...MANIFEST, id: "Has Space" })).toThrow(/id/);
    expect(() => validateManifest({ ...MANIFEST, id: "aquamarine" })).toThrow(/keeps for itself/);
    expect(() => validateManifest({ ...MANIFEST, version: "1" })).toThrow(/version/);
    expect(() => validateManifest({ ...MANIFEST, minAppVersion: "99.0.0" }, "0.1.0")).toThrow(/needs Aquamarine 99.0.0/);
    expect(() => validateManifest({ ...MANIFEST, scopes: ["read:everything"] })).toThrow(/unknown scope "read:everything"/);
    expect(() => validateManifest({ ...MANIFEST, main: "../../main.js" })).toThrow(/main/);
    expect(() => validateIndex({ not: "a list" })).toThrow(/list/);
    expect(() => validateIndex([{ id: "x", name: "X" }])).toThrow(/url/);
    expect(() => validateIndex([{ id: "xy", name: "X", url: "xy/", sha256: "not hex" }])).toThrow(/sha256/);
  });

  it("takes a workflow that starts relative to a record's time, on the server only", () => {
    const due = { id: "nudge", name: "Due nudge", purpose: "remind you a day before a task is due", instructions: "Remind me", trigger: "relative", anchor: "task_due", offset_minutes: -1440 };
    expect(validateManifest({ ...MANIFEST, workflows: [due] }).workflows[0]).toMatchObject({ anchor: "task_due", offset_minutes: -1440 });
    expect(() => validateManifest({ ...MANIFEST, workflows: [{ ...due, anchor: "lunch" }] })).toThrow(/"anchor" must be one of event_start, event_end, task_due, task_overdue/);
    expect(() => validateManifest({ ...MANIFEST, workflows: [{ ...due, offset_minutes: 20000 }] })).toThrow(/"offset_minutes" must be a whole number from -10080 to 10080/);
    expect(() => validateManifest({ ...MANIFEST, workflows: [{ ...due, runs_on: "device" }] })).toThrow(/"relative" trigger runs on the server/);
    expect(() => validateManifest({ ...MANIFEST, workflows: [{ ...due, runs_on: "auto" }] })).toThrow(/"relative" trigger runs on the server/);
  });

  it("reads blueprints with their defaults and refuses ones the app could not add", () => {
    const flow = { id: "brief", name: "Morning brief", purpose: "write your briefing", instructions: "Write a briefing", trigger: "schedule", days: "daily", run_at: "06:30", runs_on: "device" };
    const base = { ...MANIFEST, workflows: [flow] };
    const bp = (more: Record<string, unknown>) => ({ ...base, blueprints: [{ id: "starter", name: "Starter", ...more }] });
    expect(validateManifest(MANIFEST).blueprints).toEqual([]);
    expect(validateManifest(bp({ notes: [{ title: "Weekly review", body: "## {{date}}", folder: "Reviews/Weekly", template: true }], workflows: ["brief"] })).blueprints).toEqual([{
      id: "starter", name: "Starter", description: "", projects: [], tasks: [], routines: [], workflows: ["brief"], views: [],
      notes: [{ title: "Weekly review", body: "## {{date}}", folder: "Reviews/Weekly", template: true, icon: null, kind: "page" }]
    }]);
    expect(validateManifest(bp({ notes: [{ title: "Moodboard", body: "{}", kind: "canvas", template: true }] })).blueprints[0].notes[0].kind).toBe("canvas");
    expect(() => validateManifest(bp({ notes: [{ title: "A", kind: "folder" }] }))).toThrow(/note "kind" must be "page" or "canvas"/);
    // Views are checked when previewed, so a bad one does not refuse the extension.
    expect(validateManifest(bp({ views: [{ name: "Board", source: { kind: "records", collection: "missing" } }] })).blueprints[0].views).toHaveLength(1);
    expect(() => validateManifest(bp({}))).toThrow(/blueprint starter adds nothing/);
    expect(() => validateManifest(bp({ notes: [{ title: "A", folder: "Reviews//Weekly" }] }))).toThrow(/empty folder name/);
    expect(() => validateManifest(bp({ tasks: [{ title: "Book van", project: "Home" }] }))).toThrow(/must name one of its "projects"/);
    expect(() => validateManifest(bp({ routines: [{ name: "Evening", days: ["Mon"], steps: [{ name: "Tidy", minutes: 10 }] }] }))).toThrow(/weekday names/);
    expect(() => validateManifest(bp({ routines: [{ name: "Evening", days: [], steps: [{ name: "Tidy", minutes: 0.5 }] }] }))).toThrow(/"minutes" from 1 to 600/);
    expect(() => validateManifest(bp({ workflows: ["other"] }))).toThrow(/names workflow "other", which the manifest does not declare/);
    expect(() => validateManifest(bp({ notes: [{ title: "A", body: "x".repeat(64 * 1024 + 1) }] }))).toThrow(/longer than 65536 bytes/);
    expect(() => validateManifest({ ...base, blueprints: [{ id: "a", name: "A", projects: ["P"] }, { id: "a", name: "B", projects: ["Q"] }] })).toThrow(/one blueprint id twice/);
  });

  it("lists each bundled extension with its manifest's name, description and version, and its code's hash", () => {
    const index = validateIndex(JSON.parse(readFileSync(resolve(COMMUNITY, "index.json"), "utf8")));
    for (const entry of index) {
      const manifest = JSON.parse(readFileSync(resolve(COMMUNITY, entry.url, "manifest.json"), "utf8"));
      expect(() => validateManifest(manifest, "99.0.0")).not.toThrow();
      const code = readFileSync(resolve(COMMUNITY, entry.url, manifest.main));
      expect([entry.id, entry.name, entry.description, entry.version, entry.sha256]).toEqual([manifest.id, manifest.name, manifest.description, manifest.version, createHash("sha256").update(code).digest("hex")]);
    }
  });

  it("refuses a reference claim the editor could not offer", () => {
    const base = { ...MANIFEST, collections: { people: { schema: { type: "object" } } } };
    const claim = { prefix: "@", collection: "people", title: "name", view: "people" };
    expect(validateManifest({ ...base, references: [claim] }).references).toEqual([{ ...claim, keyword: "people", icon: null, subtitle: null }]);
    expect(validateManifest({ ...base, references: [{ ...claim, icon: "user" }] }).references[0].icon).toBe("user");
    expect(() => validateManifest({ ...base, references: [{ ...claim, icon: "skull" }] })).toThrow(/unknown icon/);
    expect(validateManifest({ ...base, collections: { files: { schema: {} } }, references: [{ ...claim, collection: "files" }] }).references[0].keyword).toBeNull();
    expect(validateManifest({ ...base, collections: { recipes: { schema: {} } }, references: [{ ...claim, collection: "recipes" }] }).references[0].keyword).toBe("recipe");
    expect(() => validateManifest({ ...base, references: [{ ...claim, keyword: "https" }] })).toThrow(/keyword/);
    expect(() => validateManifest({ ...base, references: [{ ...claim, keyword: "two words" }] })).toThrow(/keyword/);
    expect(() => validateManifest({ ...base, references: [{ ...claim, prefix: "#" }] })).toThrow(/prefix/);
    expect(() => validateManifest({ ...base, collections: { people: { schema: { type: "object", properties: { tags: {} } } } } })).toThrow(/must not declare tags/);
    expect(() => validateManifest({ ...base, references: [{ ...claim, collection: "pets" }] })).toThrow(/declared collection/);
    expect(() => validateManifest({ ...base, references: [claim, claim] })).toThrow(/prefix twice/);
    const link = { collection: "people", fields: ["refs"], title: "name" };
    expect(validateManifest({ ...base, links: [link] }).links).toEqual([{ ...link, record: null }]);
    expect(() => validateManifest({ ...base, links: [{ ...link, collection: "pets" }] })).toThrow(/declared collection/);
    expect(() => validateManifest({ ...base, links: [{ ...link, fields: [] }] })).toThrow(/fields/);
  });

  it("takes a collection's listing and refuses one with a bad key or field, naming it", () => {
    const schema = { type: "object", properties: {
      name: { type: "string" }, director: { type: "string" }, status: { enum: ["seen", "planned"] }, owned: { type: "boolean" },
      cast: { type: "array", items: { type: "object" } }
    } };
    const least = { name: "Films", singular: "film", icon: "star", view: "films", title: "name" };
    const full = { ...least, subtitle: "director", filters: ["status", "owned"], new: "new" };
    const films = (listing: unknown, more = {}) => ({ ...MANIFEST, collections: { films: { description: "One film.", schema, listing }, ...more } });
    expect(validateManifest(films(least)).collections.films).toEqual({ description: "One film.", schema, listing: { ...least, subtitle: null, filters: [], new: null } });
    const saved = validateManifest(films(full));
    expect(saved.collections.films.listing).toEqual(full);
    // The app checks its saved copy again at each start.
    expect(validateManifest(JSON.parse(JSON.stringify(validateManifest(films(least)))))).toEqual(validateManifest(films(least)));
    for (const [change, message] of [
      [{ name: " " }, /listing for films needs "name"/],
      [{ singular: undefined }, /needs "singular"/],
      [{ icon: undefined }, /needs "icon"/],
      [{ view: "Films list" }, /needs "view"/],
      [{ title: "nmae" }, /"title" names "nmae", a field its schema does not have/],
      [{ title: "owned" }, /"title" names "owned", which is not a text field/],
      [{ subtitle: "writer" }, /"subtitle" names "writer"/],
      [{ subtitle: "cast" }, /"subtitle" names "cast", a field the app cannot show/],
      [{ filters: ["genre"] }, /"filters" names "genre"/],
      [{ filters: ["director"] }, /"filters" names "director", which is not a boolean and has no "enum"/],
      [{ filters: ["status", "status"] }, /names one field twice/],
      [{ filters: ["status", "owned", "name", "director"] }, /at most 3/],
      [{ new: "../people" }, /"new" must be a path/]
    ] as const) {
      expect(() => validateManifest(films({ ...full, ...change }))).toThrow(message);
    }
    expect(() => validateManifest(films([full]))).toThrow(/must be an object/);
    expect(() => validateManifest(films(full, { shorts: { schema, listing: full } }))).toThrow(/listing for shorts names view "films", which another listing already has/);
  });

  it("takes one scope question whose options each say what they allow and limit", () => {
    const option = (id: string, scopes: string[]) => ({ id, label: id, scopes, allows: "It reads People.", limits: "Nothing else." });
    const choices = { question: "What can it reach?", default: "people", options: [option("none", []), option("people", ["read:extensions:people"])] };
    const manifest = validateManifest({ ...MANIFEST, scopeChoices: choices });
    expect(manifest.scopeChoices).toEqual(choices);
    expect(validateManifest({ ...MANIFEST, scopes: ["write:extensions:people"] }).scopes).toEqual(["write:extensions:people"]);
    expect(validateManifest(MANIFEST).scopeChoices).toBeNull();
    for (const [bad, message] of [
      [[choices], /must be an object/],
      [{ ...choices, default: "all" }, /"default" must name one of its options/],
      [{ ...choices, options: [option("none", [])] }, /a list of 2 to 5/],
      [{ ...choices, options: [option("none", []), option("none", [])] }, /option id twice/],
      [{ ...choices, options: [option("none", []), option("people", ["read:extensions:People"])] }, /unknown scope "read:extensions:People"/],
      [{ ...choices, options: [option("none", []), { ...option("people", []), limits: "" }] }, /"limits" for people/],
      [{ ...choices, question: "" }, /"question"/]
    ] as const) {
      expect(() => validateManifest({ ...MANIFEST, scopeChoices: bad })).toThrow(message);
    }
  });

  // test/models/extension_docs_test.rb checks the list against the server's.
  it("gives every method a known scope", () => {
    for (const method of spec.methods) expect(method.scope === null || spec.scopes.includes(method.scope)).toBe(true);
  });
});

describe("install, enable, disable, uninstall", () => {
  it("installs the sample word-count extension from the index and runs it", async () => {
    const { server, store, host } = await workspace(undefined, { pages: [
      { id: "00000000-0000-4000-8000-000000000001", title: "Home", body: "one two three", updated_at: "2026-11-01T10:00:00Z" },
      { id: "00000000-0000-4000-8000-000000000002", title: "Trip", body: "four five", updated_at: "2026-11-01T09:00:00Z" }
    ] });
    const entries = await host.index();
    expect(entries.map((e) => e.id)).toEqual(["word-count", "recipes", "people", "personal", "subscriptions", "highlights", "study", "flashcards", "citations", "studio", "trackers", "entities", "goals", "meetings", "saved"]);
    await host.install(entries[0]);
    expect(host.states()).toMatchObject([{ id: "word-count", enabled: false, running: false, source: "index", official: true }]);

    await host.enable("word-count");
    const minted = server.state.requests.find((r: any) => r.path === "/settings/devices" && r.method === "POST")!;
    expect(minted.body).toMatchObject({ kind: "extension", extension_id: "word-count", scopes: ["read:notes"] });
    expect(store.read("ext_token:a1:word-count")).toBe("tok-d2");
    await settle();
    await settle();
    expect(host.states()[0]).toMatchObject({ enabled: true, running: true, error: null });
    expect(host.widgets()).toEqual([{ extensionId: "word-count", kind: "count", name: "Word count" }]);
    expect(host.commands().map((c) => c.name)).toEqual(["Count every note", "Change daily word goal"]);

    const page = store.pageList[0];
    // Frontmatter is not counted, as the note's own footer does not count it.
    store.pages.set(page.id, { ...page, body: "---\ntags: [personal]\ncategory: theme\n---\none two three" });
    const html = await host.render("word-count", "count", { route: `page/${page.id}`, pageId: page.id });
    expect(html).toContain('<strong class="ext-figure">3</strong>');
    expect(html).not.toContain("Every note");
    await host.runCommand("word-count", "total");
    expect(await host.render("word-count", "count", { route: `page/${page.id}`, pageId: page.id })).toContain("Every note: <strong>5</strong> words");

    await host.disable("word-count");
    expect(host.states()[0]).toMatchObject({ enabled: false, running: false });
    expect(store.read("ext_token:a1:word-count")).toBeNull();
    expect(server.state.requests.some((r) => r.method === "DELETE" && r.path === "/settings/devices/d2")).toBe(true);
    expect(await host.render("word-count", "count", { route: "today", pageId: null })).toBe("");

    await host.uninstall("word-count");
    expect(host.states()).toEqual([]);
    expect(store.read("ext:a1:word-count")).toBeNull();
  });

  it("turns an extension on when Settings installs it, asking first only when it wants access", async () => {
    const { host, store } = await workspace();
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Extensions store={store} />, el);
    const install = (name: string) => [...el.querySelectorAll<HTMLElement>(".row")].find((r) => r.textContent?.startsWith(name))!.querySelector<HTMLButtonElement>("button")!;
    const dialogButton = (text: string) => [...document.querySelectorAll<HTMLButtonElement>(".confirm button")].find((b) => b.textContent === text);
    try {
      await vi.waitFor(() => expect(install("Word count")?.textContent).toBe("Install"));
      install("Word count").click();
      await vi.waitFor(() => expect(document.querySelector(".confirm")?.textContent).toContain("Install Word count?"));
      expect(document.querySelector(".confirm")?.textContent).toContain("It asks to: read notes");
      expect(host.states()).toEqual([]);
      dialogButton("Cancel")!.click();
      await vi.waitFor(() => expect(document.querySelector(".confirm")).toBeNull());
      expect(host.states()).toEqual([]);

      install("Word count").click();
      await vi.waitFor(() => expect(dialogButton("Install")).toBeTruthy());
      dialogButton("Install")!.click();
      await vi.waitFor(() => expect(host.states().find((s) => s.id === "word-count")).toMatchObject({ enabled: true }));

      install("Recipes").click();
      await vi.waitFor(() => expect(host.states().find((s) => s.id === "recipes")).toMatchObject({ enabled: true }));
      expect(document.querySelector(".confirm")).toBeNull();
    } finally {
      dispose();
      el.remove();
    }
  });

  describe("a gallery link's ?install=", () => {
    const dialogButton = (text: string) => [...document.querySelectorAll<HTMLButtonElement>(".confirm button")].find((b) => b.textContent === text);
    async function openSettings(store: Store, search: string) {
      history.replaceState(null, "", `/a1/app${search}#/settings/extensions/recipes`);
      const el = document.createElement("div");
      document.body.append(el);
      const dispose = render(() => <Extensions store={store} />, el);
      await vi.waitFor(() => expect(el.querySelector(".row.loading")).toBeNull());
      for (let i = 0; i < 4; i++) await settle();
      return () => { dispose(); el.remove(); };
    }

    it("asks before installing, even an extension that wants no access, and asks once", async () => {
      const { host, store } = await workspace();
      let close = await openSettings(store, "?install=recipes");
      await vi.waitFor(() => expect(document.querySelector(".confirm")?.textContent).toContain("Install Recipes?"));
      expect(document.querySelector(".confirm")?.textContent).toContain("It asks for no access to your data.");
      expect(location.search).toBe("");
      expect(location.hash).toBe("#/settings/extensions/recipes");
      dialogButton("Cancel")!.click();
      await vi.waitFor(() => expect(document.querySelector(".confirm")).toBeNull());
      close();
      // Opened again without the parameter, as after a reload.
      close = await openSettings(store, "");
      expect(document.querySelector(".confirm")).toBeNull();
      expect(host.states()).toEqual([]);
      close();

      close = await openSettings(store, "?install=recipes");
      await vi.waitFor(() => expect(dialogButton("Install")).toBeTruthy());
      dialogButton("Install")!.click();
      await vi.waitFor(() => expect(host.states()).toMatchObject([{ id: "recipes", enabled: true, official: true }]));
      close();

      // Already installed: nothing to ask.
      close = await openSettings(store, "?install=recipes");
      expect(document.querySelector(".confirm")).toBeNull();
      expect(location.search).toBe("");
      close();
    });

    it("installs nothing for an id the index lacks, or on a device using another index", async () => {
      const { host, store } = await workspace();
      let close = await openSettings(store, "?install=no-such-thing");
      expect(document.querySelector(".confirm")).toBeNull();
      expect(location.search).toBe("");
      close();

      await host.setIndexUrl("https://other.example/extensions/index.json");
      close = await openSettings(store, "?install=recipes");
      expect(document.querySelector(".confirm")).toBeNull();
      expect(host.states()).toEqual([]);
      close();
    });
  });

  it("lists the index in Settings opened before the app has made its extension host", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Extensions store={store} />, el);
    try {
      new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
      await vi.waitFor(() => expect([...el.querySelectorAll(".row")].some((r) => r.textContent?.startsWith("Word count"))).toBe(true));
    } finally {
      dispose();
      el.remove();
    }
  });

  it("focuses the index field with its address selected when Change opens it", async () => {
    const { store } = await workspace();
    store.write("ext_index_url", "https://mirror.test/index.json");
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <ExtensionSources store={store} />, el);
    try {
      [...el.querySelectorAll("button")].find((b) => b.textContent === "Change")!.click();
      const field = await vi.waitFor(() => { const f = el.querySelector<HTMLInputElement>('[aria-label="Index URL"]')!; expect(document.activeElement).toBe(f); return f; });
      expect([field.selectionStart, field.selectionEnd]).toEqual([0, "https://mirror.test/index.json".length]);
    } finally {
      dispose();
      el.remove();
    }
  });

  it("says under the index field why its address is refused, with no browser bubble, until it is fixed", async () => {
    const { store } = await workspace();
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <ExtensionSources store={store} />, el);
    try {
      [...el.querySelectorAll("button")].find((b) => b.textContent === "Change")!.click();
      const field = await vi.waitFor(() => el.querySelector<HTMLInputElement>('[aria-label="Index URL"]')!);
      const form = field.form!;
      fireEvent.input(field, { target: { value: "not a link" } });
      fireEvent.submit(form);
      const problem = () => el.querySelector(".field .error")?.textContent ?? null;
      expect([form.noValidate, problem(), field.getAttribute("aria-invalid"), document.activeElement === field, store.read("ext_index_url")])
        .toEqual([true, "Enter a web address, such as https://example.com", "true", true, null]);
      fireEvent.input(field, { target: { value: "https://mirror.test/index.json" } });
      expect([problem(), field.getAttribute("aria-invalid")]).toEqual([null, null]);
    } finally {
      dispose();
      el.remove();
    }
  });

  it("lets a plain member neither install, enable nor uninstall an extension in Settings", async () => {
    const { host, store } = await workspace(undefined, { role: "member" });
    await host.install((await host.index())[0]);
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Extensions store={store} />, el);
    try {
      expect(el.textContent).toContain("Only the workspace owner and admins can change these.");
      expect(el.querySelector<HTMLInputElement>('[aria-label="Word count on for all your devices"]')!.disabled).toBe(true);
      await vi.waitFor(() => expect([...el.querySelectorAll("button")].filter((b) => b.textContent === "Install").length).toBeGreaterThan(0));
      expect([...el.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.textContent === "Install").every((b) => b.disabled)).toBe(true);
      const menu = el.querySelector<HTMLElement>('[aria-label="Word count actions"]')!;
      menu.focus();
      fireEvent.keyDown(menu, { key: "Enter" });
      await new Promise((r) => setTimeout(r, 20));
      const uninstall = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === "Uninstall here")!;
      expect(uninstall.getAttribute("aria-disabled")).toBe("true");
    } finally {
      dispose();
      el.remove();
    }
  });

  it("moves an extension installed from Available into Installed, so it is listed once", async () => {
    const { host, store } = await workspace();
    const mount = () => {
      const el = document.createElement("div");
      document.body.append(el);
      const dispose = render(() => <Extensions store={store} />, el);
      return { el, close: () => { dispose(); el.remove(); } };
    };
    const group = (el: HTMLElement) => [...el.querySelectorAll(".group")].find((g) => g.querySelector("h2")?.textContent === "Available")!;
    const available = (el: HTMLElement) => [...group(el).querySelectorAll(".row label")].map((l) => l.firstChild?.textContent);
    const installedNames = (el: HTMLElement) => [...el.querySelector("#extensions")!.querySelectorAll(".row label")].map((l) => l.firstChild?.textContent?.trim());
    const page = mount();
    try {
      await vi.waitFor(() => { if (!available(page.el).includes("Recipes")) throw new Error("not shown yet"); });
      const row = [...group(page.el).querySelectorAll(".row")].find((r) => r.querySelector("label")?.firstChild?.textContent === "Recipes")!;
      [...row.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Install")!.click();
      await vi.waitFor(() => expect(host.states().map((s) => s.id)).toContain("recipes"));
      await vi.waitFor(() => expect(available(page.el)).not.toContain("Recipes"));
      expect(installedNames(page.el)).toContain("Recipes");
    } finally {
      page.close();
    }
  });

  it("starts enabled extensions again on the next launch", async () => {
    const { store, host } = await workspace();
    await host.install((await host.index())[0]);
    await host.enable("word-count");
    const again = new Store(store.storage, { fetch: store.fetchFn });
    await again.refresh();
    const host2 = new ExtensionHost(again, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await host2.load();
    await settle();
    await settle();
    expect(host2.states()[0]).toMatchObject({ id: "word-count", enabled: true, running: true });
  });

  // Workspace folders /w1 and /w2, the first with the extension "one" and the
  // second with "two".
  function folderFs() {
    const files = new Map<string, string>();
    for (const [dir, id] of [["/w1", "one"], ["/w2", "two"]]) {
      files.set(`${dir}/.aquamarine/extensions/${id}/manifest.json`, JSON.stringify({ ...MANIFEST, id, name: id }));
      files.set(`${dir}/.aquamarine/extensions/${id}/main.js`, "");
    }
    return {
      readText: async (p: string) => { if (!files.has(p)) throw new Error(`No such file: ${p}`); return files.get(p)!; },
      readDir: async (p: string) => [...new Set([...files.keys()].filter((f) => f.startsWith(p + "/")).map((f) => f.slice(p.length + 1).split("/")[0]))].map((name) => ({ name, isDirectory: true })),
      writeText: async () => {}, mkdir: async () => {}, remove: async () => {}
    };
  }

  it("keeps a folder extension on when a sync ends while the folder is still being read", async () => {
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    // Each start gets a server that has no approvals yet.
    const open = async (fs: ReturnType<typeof folderFs>) => {
      const store = new Store(storage, { fetch: fakeServer().fetch });
      store.vault = { available: true, enabled: true, path: "/w1" } as unknown as typeof store.vault;
      await store.refresh();
      return { store, host: new ExtensionHost(store, { fs, fetch: communityFetch as typeof fetch, sandbox: inlineSandbox }) };
    };
    const first = await open(folderFs());
    await first.host.load();
    await first.host.enable("one");
    await first.store.flush();

    let read!: () => void;
    const reading = new Promise<void>((resolve) => { read = resolve; });
    const files = folderFs();
    const { store, host } = await open({ ...files, readDir: async (p) => { await reading; return files.readDir(p); } });
    const token = store.read("ext_token:a1:one");
    const loaded = host.load();
    await store.refresh();
    read();
    await loaded;
    expect(host.states()).toMatchObject([{ id: "one", enabled: true, running: true }]);
    expect(store.read("ext_token:a1:one")).toBe(token);
  });

  // A host in workspace a1, whose folder is /w1; the folder of a2 is /w2.
  async function twoFolders(fs: ReturnType<typeof folderFs>) {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const folders: Record<string, string> = { a1: "/w1", a2: "/w2" };
    store.vault = { available: true, get enabled() { return true; }, get path() { return folders[store.accountId!]; } };
    return { store, host: new ExtensionHost(store, { fs, fetch: communityFetch as typeof fetch, sandbox: inlineSandbox }) };
  }

  it("loads the extensions of the open workspace's folder after a switch", async () => {
    const { store, host } = await twoFolders(folderFs());
    await host.load();
    expect(host.states().map((s) => s.id)).toEqual(["one"]);

    store.switchWorkspace("a2");
    await settle();
    await settle();
    expect(host.states().map((s) => s.id)).toEqual(["two"]);
  });

  it.each([
    ["another workspace", ["a2"], "two"],
    ["another workspace and back", ["a2", "a1"], "one"]
  ])("ignores a folder scan that ends after a switch to %s", async (_, switches, id) => {
    let read!: () => void;
    let held: Promise<void> | null = new Promise<void>((resolve) => { read = resolve; });
    const files = folderFs();
    // Only the first scan waits.
    const { store, host } = await twoFolders({ ...files, readDir: async (p) => { const wait = held; held = null; await wait; return files.readDir(p); } });
    const loaded = host.load();
    for (const account of switches) {
      store.switchWorkspace(account);
      await settle();
      await settle();
    }
    read();
    await loaded;
    expect(host.states().map((s) => [s.id, s.error])).toEqual([[id, null]]);
  });

  // An author name is free text, so only the server's own index makes an extension official.
  it("marks an extension from a custom index as unofficial, also after a restart", async () => {
    const { store, host } = await workspace();
    host.setIndexUrl("https://mirror.test/extensions/index.json");
    await host.install((await host.index()).find((e) => e.id === "people")!);
    expect(host.states()[0]).toMatchObject({ id: "people", official: false });
    expect(host.indexIsOfficial).toBe(false);

    host.setIndexUrl("");
    const again = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await again.load();
    expect(again.states()[0]).toMatchObject({ id: "people", official: false });
  });

  // A version raised in a manifest but not in the index never reaches installed copies.
  it("lists each extension at its manifest's version in the index", async () => {
    const { host } = await workspace();
    for (const entry of await host.index()) {
      const manifest = await (await communityFetch(`https://s/extensions/${entry.url}manifest.json`)).json();
      expect(entry.version, entry.id).toBe(manifest.version);
    }
  });

  it("offers an update when the index has a newer version, and keeps it enabled", async () => {
    const { store, host } = await workspace();
    const entries = await host.index();
    await host.install(entries.find((e) => e.id === "word-count")!);
    await host.enable("word-count");
    expect(host.updates(entries)).toEqual([]);

    const saved = JSON.parse(store.read("ext:a1:word-count")!);
    store.write("ext:a1:word-count", JSON.stringify({ ...saved, manifest: { ...saved.manifest, version: "0.9.0" } }));
    const again = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await again.load();
    const [update] = again.updates(entries);
    const { version } = saved.manifest;
    expect(update).toMatchObject({ id: "word-count", version });

    await again.install(update);
    await settle();
    expect(again.updates(entries)).toEqual([]);
    expect(again.states()[0]).toMatchObject({ id: "word-count", enabled: true, running: true, manifest: { version } });
  });

  it("keeps listing an extension's tab while it starts and while an update swaps in its new version", async () => {
    const { store, host } = await workspace();
    await host.install((await host.index()).find((e) => e.id === "recipes")!);
    await host.enable("recipes");
    await vi.waitFor(() => expect(host.views().map((v) => v.name)).toEqual(["Recipes"]));
    const saved = JSON.parse(store.read("ext:a1:recipes")!);
    store.write("ext:a1:recipes", JSON.stringify({ ...saved, manifest: { ...saved.manifest, version: "0.9.0" } }));

    // Every list the sidebar could draw, from the next start through the update.
    const again = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    const drawn: string[][] = [];
    again.addEventListener("change", () => drawn.push(again.views().map((v) => v.name)));
    await again.load();
    await again.install(again.updates(await again.index())[0]);
    await settle();
    expect(again.states()[0]).toMatchObject({ running: true, manifest: { version: saved.manifest.version } });
    expect(drawn.filter((names) => names.join() !== "Recipes")).toEqual([]);
  });

  it("marks the view a listing names, now and before the next start, and searches the collection", async () => {
    const schema = { type: "object", properties: { name: { type: "string" } } };
    const listing = (name: string, view: string) => ({ name, singular: "film", icon: "reel", view, title: "name" });
    const { store, host, call } = await running(`
      aquamarine.views.register({ id: "films", name: "My films", render: () => "" });
      aquamarine.views.register({ id: "stats", name: "Film stats", render: () => "" });`,
    [], { collections: { films: { schema, listing: listing("Films", "films") }, shorts: { schema, listing: listing("Shorts", "shorts") }, notes: { schema } } });
    const marked = [["My films", { collection: "films", name: "Films", icon: "reel" }], ["Film stats", undefined]];
    expect(host.views().map((v) => [v.name, v.listing])).toEqual(marked);
    expect(new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox }).views().map((v) => [v.name, v.listing])).toEqual(marked);
    // Nothing registered the view "shorts".
    expect(host.collections().map((c) => [c.collection, c.listing?.name])).toEqual([["films", "Films"], ["shorts", undefined], ["notes", undefined]]);

    await call("records.create", "films", { name: "Harbour lights" });
    await call("records.create", "films", { name: "Night harbour" }, { tags: ["seen"] });
    await call("records.create", "films", { name: "Orchard" }, { tags: ["seen"] });
    const found = async (opts: { query?: string; tag?: string }) => (await host.collectionRecords("probe", "films", opts)).map((r) => r.data!.name).sort();
    expect(await found({ query: "harbour" })).toEqual(["Harbour lights", "Night harbour"]);
    expect(await found({ query: "harbour", tag: "seen" })).toEqual(["Night harbour"]);
  });

  it("lists no kept tab for an extension that does not start here, as in a desktop workspace with no folder yet", async () => {
    const { store, host } = await workspace();
    await host.install((await host.index()).find((e) => e.id === "recipes")!);
    await host.enable("recipes");
    await vi.waitFor(() => expect(host.views().map((v) => v.name)).toEqual(["Recipes"]));
    store.vault = { available: true, enabled: false, path: null } as unknown as typeof store.vault;
    const fs = { readText: async () => "", readDir: async () => [], writeText: async () => {}, mkdir: async () => {}, remove: async () => {} };
    const again = new ExtensionHost(store, { fs, fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await again.load();
    expect([again.views(), again.viewEntry("recipes", "recipes")]).toEqual([[], null]);
  });

  it("holds an update that asks for more scopes until they are allowed", async () => {
    const { store, host } = await workspace();
    const entries = await host.index();
    const people = entries.find((e) => e.id === "people")!;
    await host.install(people);
    const saved = JSON.parse(store.read("ext:a1:people")!);
    store.write("ext:a1:people", JSON.stringify({ ...saved, manifest: { ...saved.manifest, version: "1.0.0", scopes: ["write:tasks"] } }));
    const again = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await again.load();
    await again.enable("people");

    await again.install(people);
    await settle();
    expect(again.missingScopes("people")).toEqual(["read:calendar", "write:calendar", "read:workspace"]);
    expect(again.states().find((s) => s.id === "people")).toMatchObject({ enabled: true, running: false, error: expect.stringContaining("Allow access") });

    await again.grantScopes("people");
    await settle();
    expect(again.missingScopes("people")).toEqual([]);
    expect(again.states().find((s) => s.id === "people")).toMatchObject({ enabled: true, running: true });
  });

  it("sums up its collections' encryption in one line, with each collection by name behind a disclosure", async () => {
    const { store, host } = await workspace();
    await host.install((await host.index()).find((e) => e.id === "people")!);
    await host.enable("people");
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <CollectionEncryption store={store} states={host.states()} copies={[]} onCopiesChange={() => {}} />, el);
    try {
      await vi.waitFor(() => expect(el.querySelector("p.group-hint")!.textContent).toBe("Extension records are encrypted on the server, not end to end."));
      const details = el.querySelector("details")!;
      expect(details.open).toBe(false);
      expect(details.querySelector("summary")!.textContent).toBe("Each collection (4)");
      expect([...details.querySelectorAll(".row label")].map((l) => l.textContent)).toEqual(["People", "Gifts in People", "Debts in People", "Interactions in People"]);
      expect(details.querySelectorAll(".row .hint")).toHaveLength(0);
    } finally {
      dispose();
      el.remove();
    }
  });

  it("takes a disabled extension's MCP tools away and keeps its records, and gives them back when it is enabled", async () => {
    const { server, host } = await workspace();
    await host.install((await host.index()).find((e) => e.id === "people")!);
    await host.enable("people");
    const registered = () => server.state.extensions.people as { tools: unknown[]; collections: Record<string, unknown> };
    expect(registered().tools).not.toEqual([]);

    await host.disable("people");
    expect(registered().tools).toEqual([]);
    expect(Object.keys(registered().collections)).not.toEqual([]);

    await host.enable("people");
    expect(registered().tools).not.toEqual([]);
  });

  it("keeps the installed version when the server refuses an update's data", async () => {
    const { server, store, host } = await workspace();
    const entries = await host.index();
    const people = entries.find((e) => e.id === "people")!;
    await host.install(people);
    await host.enable("people");
    const saved = JSON.parse(store.read("ext:a1:people")!);
    store.write("ext:a1:people", JSON.stringify({ ...saved, manifest: { ...saved.manifest, version: "0.9.0" } }));
    store.write("ext_registered:a1:people", "0.9.0");
    const again = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await again.load();
    const accept = server.fetch;
    server.fetch = (async (url: string, init: RequestInit = {}) => init.method === "PUT" && url.endsWith("/extensions/people")
      ? new Response(JSON.stringify({ errors: ["a tool name is taken"] }), { status: 422, headers: { "Content-Type": "application/json" } })
      : accept(url, init)) as typeof server.fetch;

    await expect(again.install(people)).rejects.toThrow(/refused People/);
    expect(again.states()[0]).toMatchObject({ id: "people", enabled: true, manifest: { version: "0.9.0" } });
    expect(JSON.parse(store.read("ext:a1:people")!).manifest.version).toBe("0.9.0");
  });

  it("offers updates only from the index a copy came from, and installs another index's copy with no token", async () => {
    const { store, host, server } = await workspace();
    await host.install((await host.index()).find((e) => e.id === "word-count")!);
    await host.enable("word-count");
    const token = store.read("ext_token:a1:word-count");

    const mirrorUrl = "https://mirror.test/extensions/index.json";
    host.setIndexUrl(mirrorUrl);
    const mirror = (await host.index()).map((e) => (e.id === "word-count" ? { ...e, version: "99.0.0" } : e));
    expect(host.updates(mirror)).toEqual([]);
    expect(host.replacements(mirror).map((e) => e.id)).toEqual(["word-count"]);

    // A replacement that fails to download leaves the installed copy as it was.
    host.fetchFn = ((url: string) => (new URL(url).pathname.endsWith("main.js") ? Promise.resolve(new Response("gone", { status: 404 })) : communityFetch(url))) as typeof fetch;
    await expect(host.install(mirror.find((e) => e.id === "word-count")!)).rejects.toThrow(/404/);
    expect(store.read("ext_token:a1:word-count")).toBe(token);
    expect(host.states()[0]).toMatchObject({ official: true, enabled: true });
    host.fetchFn = communityFetch as typeof fetch;

    await host.install(mirror.find((e) => e.id === "word-count")!);
    await settle();
    expect(host.states()[0]).toMatchObject({ id: "word-count", official: false, origin: mirrorUrl, enabled: false, running: false });
    expect(store.read("ext_token:a1:word-count")).toBeNull();
    const revoked = server.state.requests.filter((r: any) => r.method === "DELETE" && r.path === "/session").map((r: any) => r.headers.Authorization);
    expect(revoked).toContain(`Bearer ${token}`);
    expect(host.replacements(mirror)).toEqual([]);
    expect(host.updates(mirror).map((e) => e.id)).toEqual(["word-count"]);

    host.setIndexUrl("");
    expect(host.updates(await host.index())).toEqual([]);
  });

  it("lists an update's new scopes and AI tools before installing it, then grants them", async () => {
    const { store, host } = await workspace();
    const people = (await host.index()).find((e) => e.id === "people")!;
    await host.install(people);
    const saved = JSON.parse(store.read("ext:a1:people")!);
    store.write("ext:a1:people", JSON.stringify({ ...saved, manifest: { ...saved.manifest, version: "1.0.0", scopes: ["write:tasks"], tools: [] } }));
    const again = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await again.load();
    await again.enable("people");
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Extensions store={store} />, el);
    try {
      const found = <T,>(value: T | null | undefined) => { if (!value) throw new Error("not shown yet"); return value; };
      const update = await vi.waitFor(() => found([...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.startsWith("Update to"))));
      update.click();
      const dialog = await vi.waitFor(() => found(document.querySelector<HTMLElement>(".update-changes")));
      const lines = [...dialog.querySelectorAll("li")].map((li) => li.textContent);
      expect(lines[0]).toBe("Source Unchanged, from the official index");
      expect(lines).toEqual(expect.arrayContaining(["Adds Read calendar", "Adds Change calendar"]));
      expect(lines.some((l) => l?.startsWith("Adds AI tool "))).toBe(true);
      [...document.querySelectorAll<HTMLButtonElement>(".confirm button")].find((b) => b.textContent === "Update")!.click();
      await vi.waitFor(() => expect(again.states().find((s) => s.id === "people")).toMatchObject({ enabled: true, running: true, manifest: { version: people.version } }));
      expect(again.missingScopes("people")).toEqual([]);
    } finally {
      dispose();
      el.remove();
    }
  });

  it("updates official extensions by itself at start, except one whose new version asks for more access", async () => {
    const { store, host } = await workspace();
    const index = await host.index();
    for (const id of ["word-count", "people"]) await host.install(index.find((e) => e.id === id)!);
    const older = (id: string, changes: Record<string, unknown>) => {
      const saved = JSON.parse(store.read(`ext:a1:${id}`)!);
      store.write(`ext:a1:${id}`, JSON.stringify({ ...saved, manifest: { ...saved.manifest, version: "0.0.1", ...changes } }));
    };
    older("word-count", {});
    older("people", { scopes: ["write:tasks"] });
    const again = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox, autoUpdate: true });
    await again.load();
    const version = (id: string) => again.states().find((s) => s.id === id)!.manifest.version;
    await vi.waitFor(() => expect(version("word-count")).toBe(index.find((e) => e.id === "word-count")!.version));
    expect([version("people"), again.updates(index).map((e) => e.id)]).toEqual(["0.0.1", ["people"]]);
  });

  it("updates by itself when a shared cache in front of the server still holds the old version's files", async () => {
    const { store, host } = await workspace();
    // The old version has the same code, so only its manifest differs.
    let released = "0.0.1";
    const server = (url: string) => communityFetch(url).then(async (res) => {
      if (!/(index|word-count\/manifest)\.json$/.test(new URL(url).pathname)) return res;
      const json = await res.json();
      const at = (m: { id?: string }) => (m.id === "word-count" ? { ...m, version: released } : m);
      return new Response(JSON.stringify(Array.isArray(json) ? json.map(at) : at(json)));
    });
    // A CDN that ignores the request's no-cache and keeps a year-long
    // max-age answers each address with what it saw first.
    const kept = new Map<string, Response>();
    const cdn = (async (url: string) => {
      if (url.endsWith("/index.json")) return server(url);
      if (!kept.has(url)) kept.set(url, await server(url));
      return kept.get(url)!.clone();
    }) as typeof fetch;
    host.fetchFn = cdn;
    await host.install((await host.index()).find((e) => e.id === "word-count")!);
    released = "0.0.2";
    const again = new ExtensionHost(store, { fetch: cdn, sandbox: inlineSandbox, autoUpdate: true });
    const version = () => again.states().find((s) => s.id === "word-count")!.manifest.version;
    await again.load();
    expect(version()).toBe("0.0.1");
    await vi.waitFor(() => expect(version()).toBe("0.0.2"));
  });

  it("shows why an update it tried by itself did not apply, and keeps the Update button", async () => {
    const { store, host } = await workspace();
    const index = await host.index();
    const entry = index.find((e) => e.id === "word-count")!;
    await host.install(entry);
    const saved = JSON.parse(store.read("ext:a1:word-count")!);
    store.write("ext:a1:word-count", JSON.stringify({ ...saved, manifest: { ...saved.manifest, version: "0.0.1" } }));
    const gone = ((url: string) => new URL(url).pathname.endsWith("/main.js") ? Promise.resolve(new Response("gone", { status: 404 })) : communityFetch(url)) as typeof fetch;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const again = new ExtensionHost(store, { fetch: gone, sandbox: inlineSandbox, autoUpdate: true });
      await again.load();
      await vi.waitFor(() => expect(again.states()[0].error).toMatch(new RegExp(`${entry.version!.replaceAll(".", "\\.")}.*404`)));
      expect([again.states()[0].manifest.version, again.updates(index).map((e) => e.id)]).toEqual(["0.0.1", ["word-count"]]);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("holds an update while a view of the extension shows a changed form or one in use, and applies it once the view closes", async () => {
    const { store } = await workspace();
    // The official index now offers a People newer than the copy in the repository.
    const newer = (url: string) => communityFetch(url).then(async (res) => {
      if (!/(index\.json|people\/manifest\.json)$/.test(new URL(url).pathname)) return res;
      const json = await res.json();
      const bump = (m: { id?: string; version: string }) => (m.id === "people" ? { ...m, version: "99.0.0" } : m);
      return new Response(JSON.stringify(Array.isArray(json) ? json.map(bump) : bump(json)), { status: 200 });
    });
    const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox, autoUpdate: true });
    await host.load();
    await host.install((await host.index()).find((e) => e.id === "people")!);
    await host.enable("people");
    const version = () => host.states().find((s) => s.id === "people")!.manifest.version;
    const before = version();
    host.makeFrame = inlineFrame;
    const nav = { go: (route: string) => { location.hash = `#/${route}`; } } as unknown as Nav;
    location.hash = `#/${viewRoute("people", "people", "new")}`;
    const screen = extensionViewScreen(store, nav, viewRoute("people", "people", "new"));
    document.body.append(screen.el);
    const nameField = () => screen.el.querySelector<HTMLInputElement>("form.ext-form-page [name='full_name']");
    const name = await vi.waitFor(() => nameField() ?? Promise.reject(new Error("no form yet")));
    const type = (text: string) => { name.value = text; name.dispatchEvent(new Event("input", { bubbles: true })); };
    name.focus();
    type("Ana");

    host.fetchFn = newer as typeof fetch;
    expect(host.updates(await host.index()).map((e) => e.id)).toEqual(["people"]);
    await host.autoUpdate(true);
    await settle();
    expect([version(), nameField()?.value]).toEqual([before, "Ana"]);

    // Emptied, with the person still in it.
    type("");
    await new Promise((r) => setTimeout(r, 300));
    expect([version(), document.activeElement === nameField()]).toEqual([before, true]);

    screen.dispose?.();
    screen.el.remove();
    await vi.waitFor(() => expect(version()).toBe("99.0.0"));
  });

  it("updates every out-of-date extension with Update all, showing Updating on each row at once, asking only about updates that change access", async () => {
    const { store, host } = await workspace();
    const index = await host.index();
    for (const id of ["people", "recipes", "personal"]) {
      await host.install(index.find((e) => e.id === id)!);
      const saved = JSON.parse(store.read(`ext:a1:${id}`)!);
      store.write(`ext:a1:${id}`, JSON.stringify({ ...saved, manifest: { ...saved.manifest, version: "0.0.1" } }));
    }
    const again = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await again.load();
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Extensions store={store} />, el);
    try {
      const all = await vi.waitFor(() => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Update all") ?? Promise.reject(new Error("not shown yet")));
      // Downloads wait until every row has been checked, so the rows show
      // Updating before the first update finishes.
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      again.fetchFn = ((url: string) => held.then(() => communityFetch(url))) as typeof fetch;
      all.click();
      await vi.waitFor(() => expect([...el.querySelectorAll("[role=status]")].map((s) => s.textContent)).toEqual(["Updating…", "Updating…", "Updating…"]));
      expect(el.textContent).not.toContain("Update to");
      release();
      await vi.waitFor(() => expect(again.states().map((s) => [s.id, s.manifest.version]).sort())
        .toEqual(["people", "personal", "recipes"].map((id) => [id, index.find((e) => e.id === id)!.version])));
      await vi.waitFor(() => expect(el.querySelectorAll("[role=status]").length).toBe(0));
      expect(document.querySelector(".update-changes")).toBeNull();
    } finally {
      dispose();
      el.remove();
    }
  });

  // A second device of the same person on the same server, with its own storage.
  async function secondDevice(server: ReturnType<typeof fakeServer>, install: (host: ExtensionHost, store: Store) => Promise<void>) {
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    const events: unknown[] = [];
    host.addEventListener("auto-enable", (e) => events.push((e as CustomEvent).detail));
    watchAutoEnable(host);
    await install(host, store);
    await host.load();
    for (let i = 0; i < 4; i++) await settle();
    return { store, host, events };
  }
  const mints = (server: ReturnType<typeof fakeServer>, id: string) => server.state.requests.filter((r: any) => r.method === "POST" && r.path === "/settings/devices" && r.body?.extension_id === id).length;

  it("lists extension views in the order they were first turned on, also on a device that installed them in another order", async () => {
    const { server, store, host } = await workspace();
    const index = await host.index();
    const viewOrder = (h: ExtensionHost) => [...new Set(h.views().map((v) => v.extensionId))];
    for (const id of ["recipes", "people"]) {
      await host.install(index.find((e) => e.id === id)!);
      await host.enable(id);
      await new Promise((r) => setTimeout(r, 5));
    }
    await store.flush();
    expect(viewOrder(host)).toEqual(["recipes", "people"]);

    const b = await secondDevice(server, async (h) => {
      for (const id of ["people", "recipes"]) await h.install(index.find((e) => e.id === id)!);
    });
    await vi.waitFor(() => expect(viewOrder(b.host)).toEqual(["recipes", "people"]));
  });

  describe("extension views before the first sync of a start", () => {
    // People was installed first and turned on second. The app starts again
    // from the same storage and runs both before it has synced.
    async function startAgain(before: (store: Store) => void = () => {}) {
      const { server, store, host, storage } = await workspace();
      const index = await host.index();
      for (const id of ["people", "recipes"]) await host.install(index.find((e) => e.id === id)!);
      for (const id of ["recipes", "people"]) {
        await host.enable(id);
        await new Promise((r) => setTimeout(r, 5));
      }
      await store.flush();
      before(store);
      const again = new Store(storage, { fetch: server.fetch });
      const started = new ExtensionHost(again, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
      await started.load();
      await vi.waitFor(() => expect(started.states().filter((s) => s.running).length).toBe(2));
      for (let i = 0; i < 4; i++) await settle();
      const ids = (views: { extensionId: string }[]) => [...new Set(views.map((v) => v.extensionId))];
      return { again, shown: () => ids(started.views()), kept: () => ids(keptViews(again)) };
    }

    it("stay in the order the last run showed", async () => {
      const { again, shown, kept } = await startAgain();
      expect(shown()).toEqual(["recipes", "people"]);
      expect(kept()).toEqual(["recipes", "people"]);
      await again.refresh();
      expect(shown()).toEqual(["recipes", "people"]);
    });

    it("take the synced order for the next start when another one was kept", async () => {
      const { again, kept } = await startAgain((store) => store.write(keptViewsKey("a1"), JSON.stringify(keptViews(store).reverse())));
      expect(kept()).toEqual(["people", "recipes"]);
      await again.refresh();
      expect(kept()).toEqual(["recipes", "people"]);
    });
  });

  it("turns on by itself on another device with the same code, and off everywhere from its note", async () => {
    const { server, store, host } = await workspace();
    const entry = (await host.index()).find((e) => e.id === "people")!;
    await host.install(entry);
    const b = await secondDevice(server, (h) => h.install(entry).then(() => {}));
    expect(b.host.states()[0]).toMatchObject({ id: "people", enabled: false });

    await host.enable("people");
    await store.flush();
    expect(mints(server, "people")).toBe(1);
    await b.store.refresh();
    for (let i = 0; i < 4; i++) await settle();
    expect(b.host.states()[0]).toMatchObject({ id: "people", enabled: true, running: true });
    // Said as one unread notification, not a note over the page.
    const list = document.createElement("div");
    document.body.append(list);
    const disposeList = render(() => <Notifications store={b.store} nav={{ go: vi.fn(), task: vi.fn() }} />, list);
    const row = () => [...list.querySelectorAll<HTMLElement>(".uc-notice")].find((r) => r.textContent!.includes("People turned on from your other devices"));
    await vi.waitFor(() => expect(row()?.textContent).toMatch(/^Unread:/));
    expect(b.store.unreadCount).toBe(1);
    expect(document.getElementById("note")?.textContent ?? "").not.toContain("other devices");
    // Later changes neither mint another token nor say it again.
    b.store.changed();
    await b.store.refresh();
    for (let i = 0; i < 4; i++) await settle();
    expect(mints(server, "people")).toBe(2);
    expect(b.events).toHaveLength(1);

    [...row()!.querySelectorAll("button")].find((x) => x.textContent === "Turn off everywhere")!.click();
    await vi.waitFor(() => expect(b.host.states()[0]).toMatchObject({ enabled: false, running: false }));
    await vi.waitFor(() => expect(row()).toBeUndefined());
    disposeList();
    list.remove();
    await b.store.flush();
    await store.refresh();
    for (let i = 0; i < 4; i++) await settle();
    expect(host.states()[0]).toMatchObject({ enabled: false, running: false });
    expect(store.read("ext_token:a1:people")).toBeNull();

    // B took the MCP tools away, so enabling on A gives them back.
    const tools = () => (server.state.extensions.people as { tools: unknown[] }).tools;
    expect(tools()).toEqual([]);
    await host.enable("people");
    expect(tools()).not.toEqual([]);
  });

  it("turns on with no note when installed on a device after another device turned it on", async () => {
    const { server, store, host } = await workspace();
    const entry = (await host.index()).find((e) => e.id === "people")!;
    await host.install(entry);
    await host.enable("people");
    await store.flush();
    document.getElementById("note")?.remove();

    const b = await secondDevice(server, (h) => h.install(entry).then(() => {}));
    expect(b.host.states()[0]).toMatchObject({ id: "people", enabled: true, running: true });
    await new Promise((r) => setTimeout(r, 400));
    expect(b.events).toEqual([]);
    expect(document.getElementById("note")?.textContent ?? "").not.toContain("turned on from your other devices");
  });

  it.each([
    ["asks for more scopes than were approved", { scopes: [] as string[], source: "official" }],
    ["came from another source", { scopes: ["read:notes"], source: "folder" }]
  ])("waits for the enable prompt when the copy here %s", async (_, approval) => {
    const server = fakeServer({ preferences: { extensions: { "word-count": approval } } });
    const b = await secondDevice(server, async (h) => { await h.install((await h.index()).find((e) => e.id === "word-count")!); });
    expect(b.host.states()[0]).toMatchObject({ enabled: false, running: false });
    expect(mints(server, "word-count")).toBe(0);
    expect(b.events).toEqual([{ id: "word-count", name: "Word count", enabled: false }]);
  });

  it("installs and turns on an official extension approved on another device, and not again once uninstalled here", async () => {
    const server = fakeServer({ preferences: { extensions: { "word-count": { scopes: ["read:notes"], source: "official" } } } });
    const b = await secondDevice(server, async () => {});
    await vi.waitFor(() => expect(b.host.states()).toMatchObject([{ id: "word-count", enabled: true, running: true, official: true }]));
    expect(mints(server, "word-count")).toBe(1);
    // Not chosen on this device, so it still says it was turned on elsewhere.
    await vi.waitFor(() => expect(b.events).toEqual([{ id: "word-count", name: "Word count", enabled: true }]));

    await b.host.uninstall("word-count");
    for (let i = 0; i < 4; i++) await settle();
    expect(b.host.states()).toEqual([]);
    const again = new ExtensionHost(b.store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await again.load();
    for (let i = 0; i < 4; i++) await settle();
    expect(again.states()).toEqual([]);

    // Installing it again by hand asks nothing the approval already covers.
    await installAndEnable(again, (await again.index()).find((e) => e.id === "word-count")!);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(again.states()).toMatchObject([{ id: "word-count", enabled: true }]);
  });

  it("says Loading in a tab while its extension, on on another device, installs and starts here, and what is missing only once that is settled", async () => {
    const nav = { go: vi.fn() } as unknown as Nav;
    const open = async (store: Store) => {
      const screen = extensionViewScreen(store, nav, viewRoute("recipes", "recipes"));
      document.body.append(screen.el);
      await settle();
      return screen;
    };
    const close = (screen: { el: HTMLElement; dispose?: () => void }) => { screen.dispose?.(); screen.el.remove(); };
    const approved = { recipes: { scopes: [] as string[], source: "official" } };

    // Its code is on its way: Loading, then the tab itself.
    let release!: () => void;
    const code = new Promise<void>((r) => { release = r; });
    const b = await secondDevice(fakeServer({ preferences: { extensions: approved } }), async (h) => {
      h.fetchFn = (async (url: string) => { if (new URL(url).pathname.endsWith("/main.js")) await code; return communityFetch(url); }) as typeof fetch;
    });
    const arriving = await open(b.store);
    expect(arriving.el.querySelector(".empty")?.textContent).toBe("Loading");
    release();
    await vi.waitFor(() => expect(arriving.el.querySelector(".ext-frame-slot")).not.toBeNull());
    expect(arriving.el.textContent).not.toMatch(/isn't installed|is off/);
    close(arriving);

    // The index can't be read, so it stays to be installed by hand.
    const c = await secondDevice(fakeServer({ preferences: { extensions: approved } }), async (h) => {
      h.fetchFn = (() => Promise.resolve(new Response("down", { status: 503 }))) as typeof fetch;
    });
    const missing = await open(c.store);
    expect(missing.el.textContent).toContain("This tab's extension isn't installed on this device. Install it");
    close(missing);

    // The account never loads, so the approvals are never known: Loading
    // gives way to the notice after a while.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fakeServer().fetch });
      const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
      await host.load();
      const unknown = extensionViewScreen(store, nav, viewRoute("recipes", "recipes"));
      document.body.append(unknown.el);
      expect(unknown.el.querySelector(".empty")?.textContent).toBe("Loading");
      vi.advanceTimersByTime(ARRIVING_MS);
      expect(unknown.el.textContent).toContain("This tab's extension isn't installed on this device. Install it");
      close(unknown);
    } finally {
      vi.useRealTimers();
    }
  });

  const tamper =(url: string) => new URL(url).pathname.endsWith("/main.js")
    ? Promise.resolve(new Response('aquamarine.widgets.register({ kind: "count", name: "Word count", render: () => "" });'))
    : communityFetch(url);
  const wider = (url: string) => new URL(url).pathname.endsWith("/manifest.json")
    ? communityFetch(url).then(async (r) => new Response(JSON.stringify({ ...(await r.json()), scopes: ["read:notes", "write:notes"] })))
    : communityFetch(url);
  it.each([
    ["the approval came from another index", { source: "index https://mirror.test/extensions/index.json" }, null, null],
    ["this device reads another index", {}, "https://mirror.test/extensions/index.json", null],
    ["the version asks for more than was approved", {}, null, wider],
    ["the code doesn't match the index", {}, null, tamper],
    ["the index can't be read", {}, null, () => Promise.resolve(new Response("down", { status: 503 }))]
  ])("leaves an approved extension to be installed by hand when %s", async (_, approval, indexUrl, fetchFn) => {
    const server = fakeServer({ preferences: { extensions: { "word-count": { scopes: ["read:notes"], source: "official", ...approval } } } });
    const b = await secondDevice(server, async (h, store) => {
      if (indexUrl) store.write("ext_index_url", indexUrl);
      if (fetchFn) h.fetchFn = fetchFn as typeof fetch;
    });
    for (let i = 0; i < 4; i++) await settle();
    expect(b.host.states()).toEqual([]);
    expect(mints(server, "word-count")).toBe(0);
  });

  it("turns off only this device when its code is gone here and the index can't be read", async () => {
    const approved = { "word-count": { scopes: ["read:notes"], source: "official" } };
    const server = fakeServer({ preferences: { extensions: approved } });
    const b = await secondDevice(server, async (h, store) => {
      h.fetchFn = (() => Promise.resolve(new Response("down", { status: 503 }))) as typeof fetch;
      store.write("ext_enabled:a1", JSON.stringify(["word-count"]));
    });
    expect(b.store.read("ext_enabled:a1")).toBeNull();
    await b.store.flush();
    const sent = await b.store.api.me();
    expect(sent.account.preferences?.extensions).toEqual(approved);
  });

  // The app started again where two extensions were turned on, for a member
  // whose `extensions` preference is `saved`, or was never written.
  async function startedAgain({ signOut = false, saved }: { signOut?: boolean; saved?: Record<string, unknown> | undefined } = {}) {
    const { store: before, host: first, storage } = await workspace();
    for (const id of ["word-count", "recipes"]) {
      await first.install((await first.index()).find((e) => e.id === id)!);
      await first.enable(id);
    }
    await before.flush();
    if (signOut) await before.signOut();
    for (const [key, value] of Object.entries({ server: "https://s", token: "tok", account: "a1" })) storage.setItem(key, value);
    const server = fakeServer(saved ? { preferences: { extensions: saved } } : {});
    const store = new Store(storage, { fetch: server.fetch });
    await store.refresh();
    const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await host.load();
    for (let i = 0; i < 4; i++) await settle();
    await store.flush();
    const newTokens = mints(server, "word-count") + mints(server, "recipes");
    return { server, host, states: host.states(), approvals: (await store.api.me()).account.preferences?.extensions, newTokens };
  }

  it("keeps on, and approves, every extension enabled here before approvals synced", async () => {
    const { server, host, states, approvals, newTokens } = await startedAgain();
    // None was turned off and on again.
    expect(newTokens).toBe(0);
    expect(states).toMatchObject([{ id: "recipes", enabled: true, running: true }, { id: "word-count", enabled: true, running: true }]);
    expect(approvals).toEqual({
      recipes: { scopes: [], source: "official" },
      "word-count": { scopes: ["read:notes"], source: "official" }
    });

    // Every device lists them by name, whatever order it installed them in,
    // and one that gets a new token keeps its place.
    const b = await secondDevice(server, async (h) => {
      for (const id of ["recipes", "word-count"]) await h.install((await h.index()).find((e) => e.id === id)!);
    });
    expect([host.ordered(), b.host.ordered()]).toEqual([["recipes", "word-count"], ["recipes", "word-count"]]);
    await host.grantScopes("recipes");
    expect(host.ordered()).toEqual(["recipes", "word-count"]);
  });

  it("leaves the extensions of someone who signed out off, and unapproved, for the next person to sign in", async () => {
    for (const saved of [undefined, {}]) {
      const { states, approvals } = await startedAgain({ signOut: true, saved });
      expect(states).toMatchObject([{ id: "recipes", enabled: false, error: null }, { id: "word-count", enabled: false, error: null }]);
      expect(approvals).toEqual(saved);
    }
  });

  it("turns a person's extensions on again after they sign out and in, and leaves off the ones they turned off", async () => {
    const { server, store, host } = await workspace();
    const notes: unknown[] = [];
    host.addEventListener("auto-enable", (e) => notes.push((e as CustomEvent).detail));
    for (const id of ["word-count", "recipes"]) {
      await host.install((await host.index()).find((e) => e.id === id)!);
      await host.enable(id);
    }
    await host.disable("recipes");
    await store.flush();
    const { user, accounts } = store.me!;
    // The second time, it had already been turned on by itself this session.
    for (const minted of [2, 3]) {
      await store.signOut();
      await store.finishSignIn({ token: "tok", user, accounts } as Parameters<Store["finishSignIn"]>[0]);
      await store.refresh();
      await vi.waitFor(() => expect(host.states()).toMatchObject([{ id: "recipes", enabled: false }, { id: "word-count", enabled: true, running: true }]));
      expect([mints(server, "word-count"), mints(server, "recipes")]).toEqual([minted, 1]);
    }
    // It was on here all along, not on another device.
    expect(notes).toEqual([]);
  });

  it("says that an extension the last person had on turned on from the next person's other devices, and again after they turned it off there", async () => {
    const { server, store, host } = await workspace();
    const notes: unknown[] = [];
    host.addEventListener("auto-enable", (e) => notes.push((e as CustomEvent).detail));
    await host.install((await host.index()).find((e) => e.id === "word-count")!);
    await host.enable("word-count");
    await store.flush();
    await store.signOut();

    server.me.user.id = "u2";
    const approve = (extensions: object) => { Object.assign(server.me.account.preferences, { extensions }); };
    const approved = { "word-count": { scopes: ["read:notes"], source: "official" } };
    approve(approved);
    await store.finishSignIn({ token: "tok", user: server.me.user, accounts: server.me.accounts } as Parameters<Store["finishSignIn"]>[0]);
    await store.refresh();
    await vi.waitFor(() => expect(notes).toEqual([{ id: "word-count", name: "Word count", enabled: true }]));

    approve({});
    await store.refresh();
    await vi.waitFor(() => expect(host.states()).toMatchObject([{ enabled: false, running: false }]));
    approve(approved);
    await store.refresh();
    await vi.waitFor(() => expect(notes).toHaveLength(2));
  });

  it("keeps the extension tokens when the keychain can't be read at start, until someone signs in", async () => {
    const { server, store: before, host: first, storage } = await workspace();
    await first.install((await first.index()).find((e) => e.id === "word-count")!);
    await first.enable("word-count");
    await before.flush();
    const token = storage.getItem("ext_token:a1:word-count");
    expect(token).toBeTruthy();
    // The desktop app keeps the session's token in the keychain only.
    storage.removeItem("token");
    mockIPC((cmd) => { if (cmd === "session_token_get") throw { kind: "failed", message: "The keychain did not answer." }; return null; });
    try {
      const store = await Store.open(storage, { fetch: server.fetch });
      expect(store.signedIn).toBe(false);
      new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
      store.changed();
      expect([store.read("ext_token:a1:word-count"), store.read("ext_enabled:a1")]).toEqual([token, '["word-count"]']);

      server.me.user.id = "u2";
      await store.finishSignIn({ token: "tok", user: server.me.user, accounts: server.me.accounts } as Parameters<Store["finishSignIn"]>[0]);
      await vi.waitFor(() => expect(server.state.requests).toContainEqual(expect.objectContaining({ method: "DELETE", path: "/session", headers: expect.objectContaining({ Authorization: `Bearer ${token}` }) })));
      store.stop();
    } finally {
      clearMocks();
    }
  });

  it("ends the extension tokens of a session refused before the host started, but keeps them while the keychain is locked", async () => {
    const { server, store: before, host: first, storage } = await workspace();
    await first.install((await first.index()).find((e) => e.id === "word-count")!);
    await first.enable("word-count");
    await before.flush();
    const copy = () => memoryStorage(Object.fromEntries(Array.from({ length: storage.length }, (_, i) => [storage.key(i)!, storage.getItem(storage.key(i)!)!])));
    const token = storage.getItem("ext_token:a1:word-count");

    const locked = new Store(copy(), { fetch: server.fetch });
    locked.keychainLocked = true;
    new ExtensionHost(locked, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    expect(locked.read("ext_token:a1:word-count")).toBe(token);

    const store = new Store(copy(), { fetch: server.fetch });
    server.state.unauthorized = true;
    await store.refresh();
    await vi.waitFor(() => expect(store.signedIn).toBe(false));
    server.state.unauthorized = false;
    new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    expect([store.read("ext_token:a1:word-count"), store.read("ext_enabled:a1")]).toEqual([null, null]);
    await vi.waitFor(() => expect(server.state.requests).toContainEqual(expect.objectContaining({ method: "DELETE", path: "/session", headers: expect.objectContaining({ Authorization: `Bearer ${token}` }) })));
  });

  it("turns off an extension enabled only here once the synced list exists without it", async () => {
    const { server, store, host } = await workspace();
    const entry = (await host.index()).find((e) => e.id === "word-count")!;
    await host.install(entry);
    await host.enable("word-count");
    await host.disable("word-count");
    await store.flush();
    expect((await store.api.me()).account.preferences?.extensions).toEqual({});

    const b = await secondDevice(server, async (h, s) => {
      s.write("ext_token:a1:word-count", "tok-old");
      s.write("ext_scopes:a1:word-count", JSON.stringify(["read:notes"]));
      s.write("ext_enabled:a1", JSON.stringify(["word-count"]));
      await h.install(entry);
    });
    expect(b.host.states()[0]).toMatchObject({ id: "word-count", enabled: false, running: false });
    await b.store.flush();
    expect((await b.store.api.me()).account.preferences?.extensions).toEqual({});
  });

  it("uninstalls from one device only, leaving it on and registered on the others", async () => {
    const { server, store, host } = await workspace();
    const entry = (await host.index()).find((e) => e.id === "people")!;
    await host.install(entry);
    await host.enable("people");
    await store.flush();
    const b = await secondDevice(server, (h) => h.install(entry).then(() => {}));
    expect(b.host.states()[0]).toMatchObject({ enabled: true, running: true });

    await b.host.uninstall("people");
    await b.store.flush();
    await store.refresh();
    for (let i = 0; i < 4; i++) await settle();
    expect(b.host.states()).toEqual([]);
    expect(host.states()[0]).toMatchObject({ enabled: true, running: true });
    expect((await store.api.me()).account.preferences?.extensions).toHaveProperty("people");
    expect((server.state.extensions.people as { tools: unknown[] }).tools).not.toEqual([]);
  });

  const NOTES = ["read:notes", "write:notes"];
  const PEOPLE_ONLY = [...NOTES, "read:extensions:people", "write:extensions:people"];
  const EVERY = [...NOTES, "read:extensions", "write:extensions"];
  const personalMints = (server: ReturnType<typeof fakeServer>) => server.state.requests.filter((r: any) => r.method === "POST" && r.path === "/settings/devices" && r.body?.extension_id === "personal").map((r: any) => r.body.scopes);
  const declaredScopes = (server: ReturnType<typeof fakeServer>) => (server.state.extensions.personal as { scopes: string[] }).scopes;

  it("asks what Personal may reach when it is enabled, gives its token and workflow those scopes, and changes them from Settings", async () => {
    const { server, store, host } = await workspace();
    await host.install((await host.index()).find((e) => e.id === "personal")!);
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Extensions store={store} />, el);
    const found = <T,>(value: T | null | undefined) => { if (!value) throw new Error("not shown yet"); return value; };
    const dialog = () => found(document.querySelector<HTMLElement>(".confirm"));
    const radio = (id: string) => dialog().querySelector<HTMLInputElement>(`input[value="${id}"]`)!;
    const press = (label: string) => [...dialog().querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label)!.click();
    try {
      el.querySelector<HTMLInputElement>('[aria-label="Personal on for all your devices"]')!.click();
      await vi.waitFor(() => expect(dialog().textContent).toContain("What can Personal reach in your other extensions?"));
      expect(["none", "people", "all"].map((id) => radio(id).checked)).toEqual([false, true, false]);
      expect(dialog().textContent).toContain("It can't see any other extension's records.");
      expect(dialog().textContent).toContain("It asks to: read notes, change notes, read people's records, change people's records.");
      radio("none").click();
      expect(dialog().textContent).toContain("It asks to: read notes, change notes. It can do only these things.");
      press("Enable");
      await vi.waitFor(() => expect(host.states()[0]).toMatchObject({ enabled: true, running: true }));
      expect(personalMints(server)).toEqual([NOTES]);
      expect(declaredScopes(server)).toEqual(NOTES);
      // A tool-less extension reaches the assistant's prompt only through its description.
      expect(server.state.extensions.personal.description).toMatch(/^Your notes tagged personal/);
      await store.flush();
      expect((await store.api.me()).account.preferences?.extensions).toEqual({ personal: { scopes: NOTES, source: "official", choice: "none", at: expect.any(String) } });

      const change = await vi.waitFor(() => found([...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "No other extensions")));
      change.click();
      await vi.waitFor(() => expect(radio("none").checked).toBe(true));
      radio("all").click();
      press("Save");
      await vi.waitFor(() => expect(personalMints(server)).toEqual([NOTES, EVERY]));
      expect(declaredScopes(server)).toEqual(EVERY);
      expect(server.state.requests.some((r: any) => r.method === "DELETE" && r.path === "/settings/devices/d2")).toBe(true);
      await vi.waitFor(() => found([...el.querySelectorAll("button")].find((b) => b.textContent === "All extensions")));
      await store.flush();
      expect((await store.api.me()).account.preferences?.extensions).toEqual({ personal: { scopes: EVERY, source: "official", choice: "all", at: expect.any(String) } });
    } finally {
      dispose();
      el.remove();
    }
  });

  it("gives Personal's token on another device the scopes of an answer changed elsewhere", async () => {
    const { server, store, host } = await workspace();
    const entry = (await host.index()).find((e) => e.id === "personal")!;
    await host.install(entry);
    await host.enable("personal", false, "people");
    await store.flush();
    const b = await secondDevice(server, (h) => h.install(entry).then(() => {}));
    expect(b.host.states()[0]).toMatchObject({ id: "personal", enabled: true, running: true });
    expect(personalMints(server)).toEqual([PEOPLE_ONLY, PEOPLE_ONLY]);

    await host.setScopeChoice("personal", "none");
    await store.flush();
    await b.store.refresh();
    await vi.waitFor(() => expect(b.store.read("ext_choice:a1:personal")).toBe("none"));
    expect(personalMints(server)).toEqual([PEOPLE_ONLY, PEOPLE_ONLY, NOTES, NOTES]);
    expect(b.host.states()[0]).toMatchObject({ enabled: true, running: true });
  });

  it("keeps the token of a Personal copy that has no such option when the answer changes elsewhere", async () => {
    const { server, store, host } = await workspace();
    const entry = (await host.index()).find((e) => e.id === "personal")!;
    await host.install(entry);
    await host.enable("personal", false, "people");
    await store.flush();
    const saved = JSON.parse(store.read("ext:a1:personal")!);
    const { scopeChoices: _, ...before } = saved.manifest;
    const old = await secondDevice(server, async (_h, s) => {
      s.write("ext_installed:a1", JSON.stringify(["personal"]));
      s.write("ext:a1:personal", JSON.stringify({ ...saved, manifest: { ...before, version: "2.0.1", scopes: EVERY } }));
      s.write("ext_registered:a1:personal", "2.0.1");
      s.write("ext_token:a1:personal", "tok-old");
      s.write("ext_scopes:a1:personal", JSON.stringify(EVERY));
      s.write("ext_enabled:a1", JSON.stringify(["personal"]));
    });
    await host.setScopeChoice("personal", "all");
    await store.flush();
    for (let i = 0; i < 3; i++) {
      await old.store.refresh();
      for (let j = 0; j < 4; j++) await settle();
    }
    expect(personalMints(server)).toEqual([PEOPLE_ONLY, EVERY]);
    expect(old.store.read("ext_token:a1:personal")).toBe("tok-old");
  });

  it("limits Personal to People when it updates from the version that reached every extension", async () => {
    const { server, store, host } = await workspace();
    const entry = (await host.index()).find((e) => e.id === "personal")!;
    await host.install(entry);
    const saved = JSON.parse(store.read("ext:a1:personal")!);
    const { scopeChoices: _, ...before } = saved.manifest;
    store.write("ext:a1:personal", JSON.stringify({ ...saved, manifest: { ...before, version: "2.0.1", scopes: EVERY } }));
    const again = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await again.load();
    await again.enable("personal");
    const next = await again.preview(entry);
    expect(manifestChanges(again.installed.get("personal")!.manifest, next, again.choiceOf("personal"))).toMatchObject({
      scopesAdded: ["read:extensions:people", "write:extensions:people"], scopesRemoved: ["read:extensions", "write:extensions"]
    });
    await again.install(entry);
    expect(again.missingScopes("personal")).toEqual(["read:extensions:people", "write:extensions:people"]);
    await again.grantScopes("personal");
    expect(personalMints(server)).toEqual([EVERY, PEOPLE_ONLY]);
    expect(declaredScopes(server)).toEqual(PEOPLE_ONLY);
    expect(again.states()[0]).toMatchObject({ enabled: true, running: true });
  });

  it("refuses an index entry whose manifest claims another id", async () => {
    const { host } = await workspace();
    await expect(host.install({ id: "other", name: "Other", url: "word-count/", description: "", author: "", version: null, sha256: null })).rejects.toThrow(/lists other but its manifest says word-count/);
    expect(host.states()).toEqual([]);
  });
});

describe("the aquamarine object", () => {
  it("answers calls inside the granted scopes and refuses the rest", async () => {
    const { call, store } = await running("", ["read:notes"]);
    const notes = (await call("notes.list")) as any[];
    expect(notes.length).toBe(store.pageList.length);
    expect(notes[0]).not.toHaveProperty("body");
    await expect(call("tasks.list")).rejects.toBeInstanceOf(ScopeError);
    await expect(call("tasks.list")).rejects.toMatchObject({ scope: "read:tasks", message: "Probe does not have the read:tasks scope" });
    await expect(call("notes.create", { title: "x" })).rejects.toMatchObject({ scope: "write:notes" });
    await expect(call("nothing.here")).rejects.toThrow(/unknown method/);
    await expect(call("workspace.view")).rejects.toMatchObject({ scope: "read:workspace" });
  });

  it("files a note only under an active folder", async () => {
    const { call, server, store } = await running("", ["read:notes", "write:notes"]);
    const page = (id: string, title: string, kind: string, archived_at: string | null = null) => ({ id, title, kind, body: "", archived_at, tags: [], links: [], updated_at: "2026-11-01T10:00:00Z" });
    const [life, old, note] = [uuid(31), uuid(32), uuid(33)];
    server.state.pages.push(page(life, "Life", "folder"), page(old, "Old", "folder", "2026-11-02T10:00:00Z"), page(note, "Note", "page"));
    await store.refresh();
    const writes = () => server.state.requests.filter((r: any) => r.path.startsWith("/pages") && r.method !== "GET").length;

    // The server would file a note under another note, or an archived folder.
    for (const parent of [old, note, uuid(34), "Life"]) {
      await expect(call("notes.create", { title: "Health", parent_id: parent })).rejects.toThrow("That isn't a folder.");
      await expect(call("notes.update", note, { parent_id: parent })).rejects.toThrow("That isn't a folder.");
    }
    expect(writes()).toBe(0);
    expect(((await call("notes.create", { title: "Health", parent_id: life })) as { parent_id: string }).parent_id).toBe(life);
    await call("notes.update", note, { parent_id: life });
    expect(server.state.pages.find((p: any) => p.id === note).parent_id).toBe(life);
  });

  it("makes a canvas when asked for one, and no other kind of page", async () => {
    const { call, server } = await running("", ["read:notes", "write:notes"]);
    const body = JSON.stringify({ nodes: [{ id: "a", type: "file", file: "mood.png", x: 0, y: 0, width: 300, height: 200 }], edges: [] });
    const made = await call("notes.create", { title: "Moodboard", body, kind: "canvas" }) as { id: string };
    expect(server.state.pages.find((p: any) => p.id === made.id)).toMatchObject({ kind: "canvas", body });
    await expect(call("notes.create", { title: "Box", kind: "folder" })).rejects.toThrow('kind must be "page" or "canvas"');
  });

  it("hands over a file the extension made only from a command", async () => {
    const code = `aquamarine.commands.register({ id: "export", name: "Export", run: () => aquamarine.files.save("Dusk.css", "data:text/css,:root%20%7B%20--dusk%3A%20%23223344%20%7D") });`;
    const { call, host } = await running(code, []);
    saved.length = 0;
    await expect(call("files.save", "a.css", "data:text/css,x")).rejects.toThrow(/while one of the extension's commands or a view's action runs/);
    expect(saved).toEqual([]);
    await host.runCommand("probe", "export");
    expect(saved).toEqual([{ name: "Dusk.css", text: ":root { --dusk: #223344 }", type: "text/css" }]);
  });

  // Personal writes the answer to a tray question into the memory note.
  it("keeps a note an extension makes and edits offline, with what the person typed into it meanwhile", async () => {
    const { call, server, store } = await running("", ["read:notes", "write:notes"]);
    server.state.down = true;
    const made = await call("notes.create", { title: "About me", body: "" }) as { id: string };
    await call("notes.update", made.id, { body: "Likes tea\n" });
    expect(await call("notes.get", made.id)).toMatchObject({ id: made.id, title: "About me", body: "Likes tea\n" });
    await store.updatePage(made.id, { body: "Likes tea\nWalks daily\n" });
    await store.flush();

    server.state.down = false;
    await store.refresh();
    await vi.waitFor(() => expect(store.pending).toBe(0));
    expect(server.state.pages.filter((p: any) => p.title.startsWith("About me"))).toMatchObject([{ id: made.id, body: "Likes tea\nWalks daily\n" }]);
  });

  it("merges an extension's offline edit to a note with lines another device wrote meanwhile", async () => {
    const { call, server, store } = await running("", ["read:notes", "write:notes"]);
    const note = uuid(35);
    server.state.pages.push({ id: note, title: "Memory", kind: "page", body: "# Food\nTea\n\n# Walks\nDaily\n", tags: [], links: [], updated_at: "2026-11-01T10:00:00Z" });
    await store.refresh();
    expect(await call("notes.get", note)).toMatchObject({ body: "# Food\nTea\n\n# Walks\nDaily\n" });

    server.state.down = true;
    await call("notes.update", note, { body: "# Food\nTea\nToast\n\n# Walks\nDaily\n" });
    await store.flush();
    Object.assign(server.state.pages.find((p: any) => p.id === note), { body: "# Food\nTea\n\n# Walks\nDaily, by the river\n", updated_at: "2026-11-02T10:00:00Z" });

    server.state.down = false;
    await store.refresh();
    await vi.waitFor(() => expect(store.pending).toBe(0));
    expect(server.state.pages.filter((p: any) => p.title.startsWith("Memory")).map((p: any) => [p.title, p.body])).toEqual([["Memory", "# Food\nTea\nToast\n\n# Walks\nDaily, by the river\n"]]);
  });

  it("tells only extensions with read:workspace which page is open", async () => {
    const code = `
      aquamarine.events.on("view", (v) => aquamarine.settings.set({ saw: v.route }));
      aquamarine.widgets.register({ kind: "w", name: "W", render: ({ view }) => view.route || "nothing" });
    `;
    const blind = await running(code, ["read:notes"]);
    blind.host.viewChanged({ route: "page/p1", pageId: "p1" });
    await settle();
    expect(await blind.call("settings.get")).toEqual({});
    expect(await blind.host.render("probe", "w", { route: "page/p1", pageId: "p1" })).toBe("nothing");

    const seeing = await running(code, ["read:workspace"]);
    seeing.host.view = () => ({ route: "today", pageId: null });
    expect(await seeing.call("workspace.view")).toEqual({ route: "today", pageId: null });
    seeing.host.viewChanged({ route: "page/p1", pageId: "p1" });
    await settle();
    await settle();
    expect(await seeing.call("settings.get")).toEqual({ saw: "page/p1" });
    expect(await seeing.host.render("probe", "w", { route: "page/p1", pageId: "p1" })).toBe("page/p1");
  });

  it("moves installs saved for the whole device into the workspace open when it loads", async () => {
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const server = fakeServer({});
    const first = new Store(storage, { fetch: server.fetch });
    await first.refresh();
    const host = new ExtensionHost(first, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await host.load();
    await host.install((await host.index()).find((e) => e.id === "recipes")!);
    storage.setItem("ext_installed", JSON.stringify(["recipes"]));
    storage.setItem("ext:recipes", storage.getItem("ext:a1:recipes")!);
    storage.removeItem("ext:a1:recipes");
    storage.removeItem("ext_installed:a1");
    storage.setItem("ext_enabled:a3", JSON.stringify(["recipes"]));

    const store = new Store(storage, { fetch: server.fetch });
    await store.refresh();
    const again = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await again.load();
    expect(again.states().map((s) => s.id)).toEqual(["recipes"]);
    expect([storage.getItem("ext_installed"), storage.getItem("ext:recipes")]).toEqual([null, null]);
    // A workspace that had it turned on keeps it; others start without it.
    expect([storage.getItem("ext_installed:a3"), storage.getItem("ext_installed:a2")]).toEqual(['["recipes"]', null]);
    store.switchWorkspace("a2");
    await settle();
    expect(again.states()).toEqual([]);
  });

  describe("Personal's questions in Today's Needs you tab", () => {
    const day = (d: number) => new Date(2026, 10, d, 9);
    // A fresh launch of the app on the same device and workspace.
    const launch = async (store: Store) => { const h = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox }); await h.load(); return h; };
    const asked = (store: Store, host: ExtensionHost) => host.trayRows(store.today!.date).map((r) => r.text);
    const questions = (store: Store) => (store.me?.account.preferences?.extension_state as any)?.personal?.state?.questions;
    // Today's Needs you tab, which lists the questions and the people to
    // add, beside the tray whose box answers them.
    const Today = (props: { store: Store; nav: Pick<Nav, "go" | "task" | "page"> & Partial<Pick<Nav, "ai">> }) => (
      <><NeedsYou store={props.store} nav={props.nav as Nav} /><TodayTray store={props.store} nav={props.nav} date={props.store.today!.date} /></>
    );
    async function personal(options: Record<string, unknown> = {}, on = 3) {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(day(on));
      const made = await workspace(undefined, options);
      await made.host.install((await made.host.index()).find((e) => e.id === "personal")!);
      await made.host.enable("personal", false, "none");
      return made;
    }
    afterEach(() => vi.useRealTimers());

    it("asks one a day, and appends each answer to the memory note under its heading", async () => {
      const { server, store } = await personal({ pages: [{ id: uuid(1), title: "memory", body: "I like tea.", updated_at: "2026-11-01T10:00:00Z" }] });
      const el = document.createElement("div");
      document.body.append(el);
      const nav = { go: vi.fn(), task: vi.fn(), page: vi.fn() };
      const dispose = render(() => <Today store={store} nav={nav} />, el);
      const box = el.querySelector<HTMLTextAreaElement>(".composer textarea")!;
      const offer = () => el.querySelector<HTMLElement>(".needs-card[data-extension=personal]");
      const answer = () => offer()!.querySelector<HTMLButtonElement>("button[data-key=a]")!;
      try {
        const question = "Who are the people you see or talk to most?";
        await vi.waitFor(() => expect(offer()?.querySelector(".needs-text")?.textContent).toBe(`Personal asks ${question}`));
        answer().click();
        await vi.waitFor(() => expect(document.activeElement).toBe(box));
        expect([box.placeholder, box.getAttribute("aria-label")]).toEqual(["Sam, my sister; Ana from work", "Answer: Who are the people you see or talk to most?"]);
        fireEvent.keyDown(box, { key: "Escape" });
        expect(box.getAttribute("aria-label")).toBe("Write to today's note");
        answer().click();
        fireEvent.input(box, { target: { value: "Sam, my sister" } });
        fireEvent.keyDown(box, { key: "Enter" });
        await vi.waitFor(() => expect(server.state.pages.find((p: { title: string }) => p.title === "memory").body).toBe("I like tea.\n\n## People who matter\n\nSam, my sister\n"));
        await vi.waitFor(() => expect(offer()).toBeNull());
        expect([box.value, box.getAttribute("aria-label"), store.captureChat.messages.length]).toEqual(["", "Write to today's note", 0]);
      } finally {
        dispose();
        el.remove();
      }

      const again = await launch(store);
      await settle();
      expect(asked(store, again)).toEqual([]);
      vi.setSystemTime(day(4));
      const tomorrow = await launch(store);
      await vi.waitFor(() => expect(asked(store, tomorrow)).toEqual(["What city or town do you live in?"]));
    });

    it("shows the note under the Needs you tab only while its box answers a question", async () => {
      const { store } = await personal();
      const el = document.body.appendChild(document.createElement("div"));
      setTodayTab("needs");
      const dispose = render(() => <TimelineScreen store={store} nav={{ go: vi.fn(), task: vi.fn(), page: vi.fn() } as unknown as Nav} actions={() => []} />, el);
      onTestFinished(() => { dispose(); el.remove(); setTodayTab("timeline"); });
      const answer = await vi.waitFor(() => el.querySelector<HTMLButtonElement>(".needs-card[data-extension=personal] button[data-key=a]") ?? Promise.reject(new Error("no question")));
      const note = el.querySelector<HTMLElement>(".today-tray")!;
      expect(note.hidden).toBe(true);
      answer.click();
      expect(note.hidden).toBe(false);
      const box = note.querySelector("textarea")!;
      expect(document.activeElement).toBe(box);
      fireEvent.keyDown(box, { key: "Escape" });
      expect(note.hidden).toBe(true);
    });

    it("after the first week asks one a week", async () => {
      const state = { personal: { state: { questions: { first: "2026-11-01", shown: "2026-11-10", answered: ["people"], answeredOn: "2026-11-10" } } } };
      const { store, host } = await personal({ preferences: { extension_state: state } }, 16);
      await settle();
      await settle();
      expect(asked(store, host)).toEqual([]);
      vi.setSystemTime(day(17));
      const due = await launch(store);
      await vi.waitFor(() => expect(asked(store, due)).toEqual(["What city or town do you live in?"]));
    });

    it("hides a question for the day after Not now, and for good after two in a row or Stop asking", async () => {
      const { server, store, host } = await personal();
      await vi.waitFor(() => expect(asked(store, host)).toHaveLength(1));
      // A question about the person hides none, and the day is counted for
      // the server, which then asks nothing itself.
      const { refreshNeeds } = await import("../src/needs");
      server.state.needs.push({ kind: "question", id: "q1", at: "2026-11-03T07:00:00Z", workflow_name: null, capture: false, conversation_id: "q1",
        question: { text: "What is the Boat for?", options: [], goal_id: null, about: { ref: "aquamarine/project-p1", title: "Boat", shared: false }, unsaved: null } });
      await refreshNeeds(store);
      expect(host.trayRows(store.today!.date).map((r) => r.id)).toEqual(["people"]);
      expect((store.preferences.extension_state as any).personal.tray.days).toEqual([store.today!.date]);
      host.trayNotNow("personal", "people", store.today!.date);
      expect(asked(store, host)).toEqual([]);
      vi.setSystemTime(day(4));
      const next = await launch(store);
      await vi.waitFor(() => expect(next.trayRows("2026-11-04").map((r) => r.id)).toEqual(["people"]));
      next.trayNotNow("personal", "people", "2026-11-04");
      vi.setSystemTime(day(5));
      const later = await launch(store);
      await settle();
      await settle();
      expect(later.trayRows("2026-11-05")).toEqual([]);

      const other = await personal();
      await vi.waitFor(() => expect(asked(other.store, other.host)).toHaveLength(1));
      other.host.trayStop("personal");
      expect(asked(other.store, other.host)).toEqual([]);
    });

    it("asks nothing in a workspace with more than one member", async () => {
      const { store, host } = await personal({ members: [
        { id: "m1", role: "owner", user_id: "u1", name: "Ada", email_address: "ada@example.com", you: true, created_at: "2026-11-01T10:00:00Z" },
        { id: "m2", role: "member", user_id: "u2", name: "Bo", email_address: "bo@example.com", you: false, created_at: "2026-11-01T10:00:00Z" }
      ] });
      await vi.waitFor(() => expect(questions(store)?.shown).toBe("2026-11-03"));
      await settle();
      await settle();
      expect(asked(store, host)).toEqual([]);
      expect(await host.renderView("personal", "personal", "")).not.toContain("about you");
    });

    it("carries on from what another device asked, and asks nothing before this one syncs", async () => {
      const { server, store, host } = await personal();
      await vi.waitFor(() => expect(asked(store, host)).toHaveLength(1));
      await store.flush();
      const other = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
      await other.refresh();
      const otherHost = await launch(other);
      await otherHost.install((await otherHost.index()).find((e) => e.id === "personal")!);
      await otherHost.enable("personal", false, "none");
      await vi.waitFor(() => expect(asked(other, otherHost)).toEqual(["Who are the people you see or talk to most?"]));
      await otherHost.answerTray("personal", "people", "Sam, my sister");
      await other.flush();

      // This device launches again and has not reached the server yet.
      vi.setSystemTime(day(4));
      const relaunched = new Store(store.storage, { fetch: server.fetch });
      const before = server.state.requests.length;
      const unsynced = await launch(relaunched);
      for (let i = 0; i < 4; i++) await settle();
      expect(unsynced.trayRows("2026-11-04")).toEqual([]);
      expect(server.state.requests.slice(before).some((r: any) => r.method === "PATCH" && r.path === "/me")).toBe(false);
      await relaunched.refresh();
      await vi.waitFor(() => expect(unsynced.trayRows("2026-11-04").map((r) => r.id)).toEqual(["home"]));
      expect(questions(relaunched)).toMatchObject({ first: "2026-11-03", answered: ["people"] });
      unsynced.trayStop("personal");
      await relaunched.flush();

      await other.refresh();
      const later = await launch(other);
      for (let i = 0; i < 4; i++) await settle();
      expect(later.trayRows("2026-11-04")).toEqual([]);
    });

    it("saves each answer on the Personal tab's questions page into the memory note under its heading, with no Save button", async () => {
      const { server, host } = await personal({ pages: [{ id: uuid(1), title: "Memory", body: "I like tea.", updated_at: "2026-11-01T10:00:00Z" }] });
      const page = async () => {
        const el = document.createElement("div");
        el.innerHTML = sanitizeView(await host.renderView("personal", "personal", "questions"));
        return el;
      };
      const fields = (el: Element) => [...el.querySelectorAll(".ext-writing")].map((f) => [f.querySelector("label")!.textContent, f.querySelector("textarea")!.value]);
      const memory = () => server.state.pages.find((p: { title: string }) => p.title === "Memory")?.body;
      const link = async () => {
        const el = document.createElement("div");
        el.innerHTML = sanitizeView(await host.renderView("personal", "personal", ""));
        return el.querySelector('.personal-side [data-go="questions"]')?.textContent;
      };
      await vi.waitFor(async () => expect(await link()).toBe("Answer 12 questions about you"));
      // The tab moves the top-level memory note, from before the "System" folder, into it.
      const folders = () => server.state.pages.filter((p: { kind: string; title: string }) => p.kind === "folder" && p.title === "System");
      await vi.waitFor(() => expect(folders().map((f: { id: string }) => f.id)).toEqual([server.state.pages.find((p: { id: string }) => p.id === uuid(1))!.parent_id]));
      const before = await page();
      expect(fields(before)[1]).toEqual(["What city or town do you live in?", ""]);
      expect(before.querySelector("textarea[name=answer_home]")!.getAttribute("placeholder")).toBe("Leeds, in a flat near the canal");
      expect(before.querySelectorAll("button[type=submit], form").length).toBe(0);
      expect([before.querySelector("[data-note]")!.textContent, before.querySelector("[data-note]")!.getAttribute("data-note")]).toEqual(["Open memory note", uuid(1)]);

      // Each field saves alone, as ui.autosave posts it.
      await host.viewAction("personal", "personal", "answer_question", { answer_home: "Leeds" }, "questions");
      await host.viewAction("personal", "personal", "answer_question", { answer_food: "Vegetarian" }, "questions");
      expect(memory()).toBe("I like tea.\n\n## Where I live\n\nLeeds\n\n## Food\n\nVegetarian\n");
      expect(fields(await page())[1]).toEqual(["What city or town do you live in?", "Leeds"]);
      expect(await link()).toBe("Answer 10 questions about you");

      // Saving again replaces the answer; clearing a field takes its section out.
      await host.viewAction("personal", "personal", "answer_question", { answer_home: "Leeds, near the canal" }, "questions");
      await host.viewAction("personal", "personal", "answer_question", { answer_food: "" }, "questions");
      expect(memory()).toBe("I like tea.\n\n## Where I live\n\nLeeds, near the canal\n");
      expect(await link()).toBe("Answer 11 questions about you");
      expect(folders()).toHaveLength(1);
    });

    it("makes a missing memory note in the System folder", async () => {
      const { server, host } = await personal();
      await host.viewAction("personal", "personal", "answer_question", { answer_home: "Leeds" }, "questions");
      await host.viewAction("personal", "personal", "answer_question", { answer_food: "Vegetarian" }, "questions");
      const folders = server.state.pages.filter((p: { kind: string }) => p.kind === "folder");
      expect(folders.map((f: { title: string; parent_id: string | null }) => [f.title, f.parent_id])).toEqual([["System", null]]);
      expect(server.state.pages.filter((p: { title: string }) => p.title === "Memory").map((p: { parent_id: string; body: string }) => [p.parent_id, p.body]))
        .toEqual([[folders[0].id, "## Where I live\n\nLeeds\n\n## Food\n\nVegetarian\n"]]);
    });

    it("lists the people in the people answer for People, links them in the memory note after Add, and takes both back on Undo", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(day(3));
      const { server, store, host } = await workspace(undefined, { pages: [{ id: uuid(1), title: "Memory", body: "## Where I live\n\nLeeds\n", updated_at: "2026-11-01T10:00:00Z" }] });
      const ana = uuid(9);
      server.state.records.push({ id: ana, extension_id: "people", collection: "people", data: { name: "Ana Ruiz", close: { kind: "coworker" } }, tags: [] });
      for (const id of ["people", "personal"]) await host.install((await host.index()).find((e) => e.id === id)!);
      await host.enable("people");
      await host.enable("personal", false, "people");
      const el = document.createElement("div");
      document.body.append(el);
      const nav = { go: vi.fn(), task: vi.fn(), page: vi.fn(), ai: vi.fn() };
      const dispose = render(() => <Today store={store} nav={nav} />, el);
      const memory = () => server.state.pages.find((p: { title: string }) => p.title === "Memory").body;
      const people = (): [string, { name: string }][] => server.state.records.filter((r: { collection: string }) => r.collection === "people").map((r) => [r.id, r.data as { name: string }]);
      const button = (text: string) => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text)!;
      try {
        await vi.waitFor(() => expect(host.trayRows(store.today!.date).map((r) => r.id)).toEqual(["people"]));
        // Only while its tray answer runs.
        await expect(host.call("personal", "people.propose", ["Sam", { id: "people" }])).rejects.toThrow(/tray row answer/);
        await host.answerTray("personal", "people", "Sam, my sister; Ana from work; Leeds");
        expect(host.peopleProposals(store.today!.date)).toMatchObject([{ id: "people", question: "Who are the people you see or talk to most?", places: ["Leeds"] }]);
        await vi.waitFor(() => expect(el.querySelector(".pp-title")?.textContent).toBe("Add to People"));
        expect([...el.querySelectorAll(".pp-row")].map((r) => r.textContent)).toEqual(["Samsister"]);
        expect(el.querySelector(".pp-left")!.textContent).toBe("Not added: Ana (in People), Leeds");

        button("Add").click();
        await vi.waitFor(() => expect(el.querySelector(".pp-done")?.textContent).toBe("Added Sam to PeopleUndo"));
        const sam = people().find(([, d]) => d.name === "Sam")![0];
        expect(people()).toContainEqual([sam, { name: "Sam", close: { kind: "sister" } }]);
        await vi.waitFor(() => expect(memory()).toBe(`## Where I live\n\nLeeds\n\n## People who matter\n\n[Sam](aquamarine:people/${sam}), my sister; [Ana](aquamarine:people/${ana}) from work; Leeds\n`));
        expect(host.peopleProposals(store.today!.date)).toEqual([]);

        // The Questions page shows the words, and an edit keeps the links.
        const page = document.createElement("div");
        page.innerHTML = sanitizeView(await host.renderView("personal", "personal", "questions"));
        expect(page.querySelector<HTMLTextAreaElement>("textarea[name=answer_people]")!.value).toBe("Sam, my sister; Ana from work; Leeds");
        await host.viewAction("personal", "personal", "answer_question", { answer_people: "Sam, my sister; Ana from work" }, "questions");
        expect(memory()).toContain(`## People who matter\n\n[Sam](aquamarine:people/${sam}), my sister; [Ana](aquamarine:people/${ana}) from work\n`);

        button("Undo").click();
        await vi.waitFor(() => expect(memory()).toContain("## People who matter\n\nSam, my sister; Ana from work\n"));
        expect(people().map(([id]) => id)).toEqual([ana]);
        expect(el.querySelector(".pp-done")).toBeNull();
      } finally {
        dispose();
        el.remove();
      }
    });

    it("counts the people it adds and the ones it updates on the button", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(day(3));
      const { server, store, host } = await workspace();
      server.state.records.push({ id: uuid(9), extension_id: "people", collection: "people", data: { name: "Ana Ruiz" }, tags: [] });
      for (const id of ["people", "personal"]) await host.install((await host.index()).find((e) => e.id === id)!);
      await host.enable("people");
      await host.enable("personal", false, "people");
      const el = document.createElement("div");
      document.body.append(el);
      const dispose = render(() => <Today store={store} nav={{ go: vi.fn(), task: vi.fn(), page: vi.fn(), ai: vi.fn() }} />, el);
      const accept = () => el.querySelector<HTMLButtonElement>(".pp .tray-question-actions button");
      try {
        await vi.waitFor(() => expect(host.trayRows(store.today!.date).map((r) => r.id)).toEqual(["people"]));
        await host.answerTray("personal", "people", "Sam, my sister; Ana from work");
        await vi.waitFor(() => expect(el.querySelectorAll(".pp-row")).toHaveLength(2));
        expect(accept()!.textContent).toBe("Accept 2");
        el.querySelector<HTMLButtonElement>("[aria-label=\"Don't add Sam\"]")!.click();
        await vi.waitFor(() => expect(accept()!.textContent).toBe("Update"));
        [...el.querySelectorAll<HTMLButtonElement>(".pp-restore")].find((b) => b.textContent === "Sam")!.click();
        await vi.waitFor(() => expect(accept()!.textContent).toBe("Accept 2"));
        accept()!.click();
        await vi.waitFor(() => expect(el.querySelector(".pp-done")?.textContent).toBe("Added Sam to People, and updated Ana RuizUndo"));
      } finally {
        dispose();
        el.remove();
      }
    });

    it("lists the model's reading of the answer, and writes nothing after Not now", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(day(3));
      const sent: unknown[] = [];
      const answer = "Grandma Rose, Coach Mike";
      const { server, store, host } = await workspace((path, body) => {
        if (path !== "/ai/people") return undefined;
        sent.push([path, body]);
        return { people: [{ name: "Grandma Rose", span: [0, 12], relation: "grandmother", confidence: 0.9 }, { name: "Mike", span: [20, 24], relation: "coach", confidence: 0.9 }], relations: [], skipped: [] };
      }, { aiEnabled: true, ai: { providers: [{ id: "pr", name: "Anthropic", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true }] } });
      for (const id of ["people", "personal"]) await host.install((await host.index()).find((e) => e.id === id)!);
      await host.enable("people");
      await host.enable("personal", false, "people");
      const el = document.createElement("div");
      document.body.append(el);
      const dispose = render(() => <Today store={store} nav={{ go: vi.fn(), task: vi.fn(), page: vi.fn(), ai: vi.fn() }} />, el);
      const button = (text: string) => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text)!;
      const rows = () => [...el.querySelectorAll(".pp-row")].map((r) => r.textContent);
      try {
        await vi.waitFor(() => expect(host.trayRows(store.today!.date).map((r) => r.id)).toEqual(["people"]));
        await host.answerTray("personal", "people", answer);
        await vi.waitFor(() => expect(rows()).toEqual(["Grandma Rosegrandmother", "Mikecoach"]));
        expect(sent).toEqual([["/ai/people", { text: answer, allow_sealed: false }]]);
        button("Not now").click();
        await vi.waitFor(() => expect(el.querySelector(".pp")).toBeNull());
        expect(host.peopleProposals(store.today!.date)).toEqual([]);
        expect(server.state.records.filter((r: { collection: string }) => r.collection === "people")).toEqual([]);
      } finally {
        dispose();
        el.remove();
      }
    });

    it("asks before sending the answer to the model where notes are encrypted, and reads it on the device without AI", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(day(3));
      const sent: unknown[] = [];
      const { server, store, host } = await workspace((path, body) => { if (path !== "/ai/people") return undefined; sent.push([path, body]); return { people: [], relations: [], skipped: [] }; },
        { aiEnabled: true, ai: { providers: [{ id: "pr", name: "Anthropic", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true }] } });
      await encryptPages(server, store, "Diary text");
      for (const id of ["people", "personal"]) await host.install((await host.index()).find((e) => e.id === id)!);
      await host.enable("people");
      await host.enable("personal", false, "people");
      const el = document.createElement("div");
      document.body.append(el);
      const dispose = render(() => <Today store={store} nav={{ go: vi.fn(), task: vi.fn(), page: vi.fn(), ai: vi.fn() }} />, el);
      try {
        await vi.waitFor(() => expect(host.trayRows(store.today!.date).map((r) => r.id)).toEqual(["people"]));
        await host.answerTray("personal", "people", "Grandma Rose, Coach Mike");
        await vi.waitFor(() => expect(el.querySelector(".pp-consent")?.textContent).toBe("Your notes are encrypted. To find the people in this answer, it is sent without encryption to Anthropic (api.anthropic.com)."));
        expect(sent).toEqual([]);
        [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Without AI")!.click();
        await vi.waitFor(() => expect([...el.querySelectorAll(".pp-row")].map((r) => r.textContent)).toEqual(["Grandma Rosegrandmother", "Coach MikeWhat they are to you"]));
        expect(sent).toEqual([]);
      } finally {
        dispose();
        el.remove();
      }
    });

    it("leaves the answer in the memory note only while Personal can't reach People", async () => {
      const { store, host } = await personal();
      await host.install((await host.index()).find((e) => e.id === "people")!);
      await host.enable("people");
      await vi.waitFor(() => expect(host.trayRows(store.today!.date).map((r) => r.id)).toEqual(["people"]));
      await host.answerTray("personal", "people", "Sam, my sister");
      expect(host.peopleProposals(store.today!.date)).toEqual([]);
      await expect(host.call("personal", "people.propose", ["Sam", { id: "people" }])).rejects.toBeInstanceOf(ScopeError);
    });
  });

  it("draws nothing for an icon name it does not know, including object built-ins", () => {
    const root = document.createElement("div");
    root.innerHTML = sanitizeWidget('<span data-icon="__proto__"></span><span data-icon="toString"></span><span data-icon="nope"></span>');
    drawIcons(root);
    expect([...root.querySelectorAll("span")].map((s) => s.innerHTML)).toEqual(["", "", ""]);
  });

  it("keeps installs, tokens and settings per workspace and drops tokens and settings on sign-out", async () => {
    const { host, store, server, call } = await running("", ["read:notes"]);
    expect(host.states()[0]).toMatchObject({ enabled: true, running: true });
    await call("settings.set", { city: "Lisbon" });

    store.switchWorkspace("a2");
    await settle();
    expect(host.states()).toEqual([]);
    await host.install((await host.index())[0]);
    expect(host.states()[0]).toMatchObject({ enabled: false, running: false });
    await host.enable("probe");
    expect(store.read("ext_token:a2:probe")).not.toBeNull();
    expect(await call("settings.get")).toEqual({});
    await call("settings.set", { city: "Porto" });

    store.switchWorkspace("a1");
    await settle();
    expect(host.states()[0]).toMatchObject({ enabled: true, running: true });
    expect(await call("settings.get")).toEqual({ city: "Lisbon" });

    const tokens = [store.read("ext_token:a1:probe"), store.read("ext_token:a2:probe")];
    await store.signOut();
    await settle();
    const revoked = server.state.requests.filter((r: any) => r.method === "DELETE" && r.path === "/session").map((r: any) => r.headers.Authorization);
    expect(revoked).toEqual(expect.arrayContaining(tokens.map((t) => `Bearer ${t}`)));
    expect(store.read("ext_token:a1:probe")).toBeNull();
    expect(store.read("ext_token:a2:probe")).toBeNull();
    expect(store.read("ext_settings:a1:probe")).toBeNull();
    expect(store.read("ext_settings:a2:probe")).toBeNull();
  });

  it("only takes record ids where the API path takes one", async () => {
    const { call, server } = await running("", ["write:tasks", "read:notes"]);
    await expect(call("tasks.complete", "../tasks/autoplan?")).rejects.toThrow(/record id/);
    await expect(call("notes.get", "../changes?since=0&")).rejects.toThrow(/record id/);
    expect(server.state.requests.some((r: any) => r.path.includes("autoplan") || r.path.includes("changes"))).toBe(false);
  });

  it("does not start an extension whose manifest asks for more than it was granted", async () => {
    const { host, store, call } = await running("", ["read:notes"]);
    const saved = JSON.parse(store.read("ext:a1:probe")!);
    saved.manifest.scopes = ["read:notes", "read:tasks"];
    store.write("ext:a1:probe", JSON.stringify(saved));
    const again = new Store(store.storage, { fetch: store.fetchFn });
    await again.refresh();
    const host2 = new ExtensionHost(again, { fetch: host.fetchFn, sandbox: inlineSandbox });
    await host2.load();
    await settle();
    expect(host2.states()[0]).toMatchObject({ id: "probe", enabled: true, running: false, error: expect.stringMatching(/read:tasks/) });
    expect(await call("notes.list")).toBeInstanceOf(Array);
  });

  it("writes with the extension's own token, not the user's", async () => {
    const { call, server, store } = await running("", ["write:tasks"]);
    const task = (await call("tasks.create", { title: "From probe", tags: ["x"], evil: "dropped" })) as any;
    const request = [...server.state.requests].reverse().find((r: any) => r.path === "/tasks" && r.method === "POST")!;
    expect(request.headers.Authorization).toBe("Bearer tok-d2");
    expect(request.body).toEqual({ title: "From probe", tags: ["x"], id: task.id });
    expect(store.tasks.get(task.id)?.title).toBe("From probe");
  });

  it("stops once when the server signs its own token out, and Reconnect mints one with the approved scopes", async () => {
    const { call, host, server, store } = await running("", ["write:tasks"], { description: "Counts words" });
    const mints = () => server.state.requests.filter((r: any) => r.method === "POST" && r.path === "/settings/devices" && r.body?.extension_id === "probe");
    server.state.signedOut = ["tok-d2"];
    await Promise.allSettled([call("tasks.create", { title: "Refused" }), call("tasks.create", { title: "Refused too" })].map((p) => p.catch(() => {})));
    await settle();
    expect(mints()).toHaveLength(1);
    expect(host.states()[0]).toMatchObject({ enabled: true, running: false, error: "Its access ended." });
    expect(host.canReconnect("probe")).toBe(true);

    // In Settings the reason sits after the name.
    // With an update offered too, Reconnect stays the row's filled button and Update is outlined.
    const fetchBefore = host.fetchFn;
    const newer = { ...MANIFEST, scopes: ["write:tasks"], description: "Counts words", version: "1.1.0" };
    host.fetchFn = ((url: string) => Promise.resolve(new Response(new URL(url).pathname.endsWith("manifest.json") ? JSON.stringify(newer) : url.endsWith("index.json") ? JSON.stringify([{ id: "probe", name: "Probe", url: "probe/", version: "1.1.0" }]) : ""))) as typeof fetch;
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Extensions store={store} />, el);
    try {
      const warning = await vi.waitFor(() => el.querySelector<HTMLElement>(".row label .row-warning") ?? Promise.reject(new Error("not shown yet")));
      expect(warning.textContent).toBe("Its access ended.");
      const row = warning.closest(".row")!;
      // One line: the description and access open from the row's menu.
      expect([row.querySelector(".hint"), row.textContent!.includes("Counts words")]).toEqual([null, false]);
      const buttons = await vi.waitFor(() => {
        const list = [...row.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.textContent);
        if (!list.some((b) => b.textContent?.startsWith("Update to"))) throw new Error("no update yet");
        return list;
      });
      expect(buttons.map((b) => [b.textContent, b.dataset.variant])).toEqual([["Update to 1.1.0", "outline"], ["Reconnect", "default"]]);
    } finally {
      dispose();
      el.remove();
      host.fetchFn = fetchBefore;
    }

    server.state.signedOut = [];
    await host.reconnect("probe");
    await settle();
    expect(mints().map((r: any) => r.body.scopes)).toEqual([["write:tasks"], ["write:tasks"]]);
    expect(host.states()[0]).toMatchObject({ running: true, error: null });
    await call("tasks.create", { title: "Again" });
  });

  it("offers Allow access, not Reconnect, when an update adds scopes after its access ended, and Reconnect never mints them", async () => {
    const { call, host, server } = await running("", ["write:tasks"]);
    const mints = () => server.state.requests.filter((r: any) => r.method === "POST" && r.path === "/settings/devices" && r.body?.extension_id === "probe");
    server.state.signedOut = ["tok-d2"];
    await call("tasks.create", { title: "Refused" }).catch(() => {});
    await settle();
    const updated = { ...MANIFEST, version: "1.1.0", scopes: ["write:tasks", "read:notes"] };
    host.fetchFn = ((url: string) => Promise.resolve(new Response(url.endsWith("manifest.json") ? JSON.stringify(updated) : url.endsWith("index.json") ? JSON.stringify([{ id: "probe", name: "Probe", url: "probe/" }]) : ""))) as typeof fetch;
    await host.install((await host.index())[0]);
    await settle();
    expect(host.missingScopes("probe")).toEqual(["read:notes"]);
    expect(host.canReconnect("probe")).toBe(false);
    await expect(host.reconnect("probe")).rejects.toThrow();
    expect(mints()).toHaveLength(1);

    // Allow access is the member's approval of the added scope.
    server.state.signedOut = [];
    await host.grantScopes("probe");
    await settle();
    expect(mints().map((r: any) => r.body.scopes)).toEqual([["write:tasks"], ["write:tasks", "read:notes"]]);
    expect(host.states()[0]).toMatchObject({ running: true, error: null });
  });

  it("never mints a scope an update dropped when it reconnects", async () => {
    const { call, host, server } = await running("", ["write:tasks", "read:notes"]);
    const mints = () => server.state.requests.filter((r: any) => r.method === "POST" && r.path === "/settings/devices" && r.body?.extension_id === "probe");
    const updated = { ...MANIFEST, version: "1.1.0", scopes: ["write:tasks"] };
    host.fetchFn = ((url: string) => Promise.resolve(new Response(url.endsWith("manifest.json") ? JSON.stringify(updated) : url.endsWith("index.json") ? JSON.stringify([{ id: "probe", name: "Probe", url: "probe/" }]) : ""))) as typeof fetch;
    await host.install((await host.index())[0]);
    await settle();
    // The server signs the extension's token out.
    server.state.signedOut = mints().map((_: unknown, i: number) => `tok-d${i + 1}`).concat(["tok-d2"]);
    await call("tasks.create", { title: "Refused" }).catch(() => {});
    await settle();
    expect(host.canReconnect("probe")).toBe(true);

    server.state.signedOut = [];
    await host.reconnect("probe");
    await settle();
    expect(mints().at(-1)!.body.scopes).toEqual(["write:tasks"]);
  });

  it("runs the quickstart's example: its tab, and a command that opens an unread book or the new-book form", async () => {
    const folder = resolve(COMMUNITY, "examples/reading-list");
    const manifest = JSON.parse(readFileSync(resolve(folder, "manifest.json"), "utf8"));
    expect(() => validateManifest(manifest)).not.toThrow();
    const { call, host } = await running(readFileSync(resolve(folder, "main.js"), "utf8"), manifest.scopes, { ...manifest, id: "probe" });
    expect(host.states()[0]).toMatchObject({ running: true, error: null });
    expect(host.views().map((v) => v.name)).toEqual(["Reading list"]);
    expect(host.commands().map((c) => c.name)).toEqual(["Open the next book"]);
    const opened: string[] = [];
    host.open = (route) => opened.push(route);

    await host.runCommand("probe", "next");
    const book = await call("records.create", "books", { title: "Piranesi" }) as { id: string };
    await host.runCommand("probe", "next");
    await call("records.update", "books", book.id, { read: true });
    await host.runCommand("probe", "next");
    expect(opened).toEqual(["ext/reading-list/books/new", `ext/reading-list/books/${book.id}`, "ext/reading-list/books/new"]);
  });

  it("seals settings and keeps an answer about people in memory once notes are encrypted, and removes settings on sign-out", async () => {
    // jsdom has no IndexedDB, so a lasting device key is one kept in memory.
    const lasting = vi.spyOn(DeviceKeys.prototype, "keys");
    const made = (await deviceKeys().create()) as DeviceKey;
    lasting.mockImplementation(async () => [{ ...made, durable: true }]);
    onTestFinished(() => lasting.mockRestore());
    localStorage.clear();
    const { call, host, store } = await running("", []);
    const key = "ext_settings:a1:probe";
    await call("settings.set", { last: "secret one" });
    expect(store.read(key)).toContain("secret one");
    const pinned = { a1: { "aquamarine|pages": 1 } };
    store.write("encrypted_collections", JSON.stringify(pinned));
    await Promise.all([call("settings.set", { last: "secret two" }), call("settings.set", { last: "secret three" })]);
    expect(store.read(key)).toMatch(/^sealed:/);
    expect(await call("settings.get")).toEqual({ last: "secret three" });

    lasting.mockResolvedValue([made]);
    await call("settings.set", { last: "secret four" });
    expect(await call("settings.get")).toEqual({ last: "secret four" });
    const old = store.read(key);
    expect(old).not.toContain("secret");
    lasting.mockResolvedValue([{ ...made, durable: true }]);
    await store.sync();
    await vi.waitFor(() => expect(store.read(key)).not.toBe(old));
    expect(await openText("a1", key, store.read(key)!)).toBe('{"last":"secret four"}');

    const inMemory = () => (host as any).savedProposals().memory.filter((p: { extensionId: string }) => p.extensionId === "probe");
    (host as any).changeProposals(() => false, [{ extensionId: "probe", id: "people", text: "Sam, my sister", day: "2026-11-03", question: "", places: [] }]);
    expect(inMemory()).toHaveLength(1);
    expect(localStorage.getItem("people-proposals.a1")).toBeNull();
    host.endPeopleProposal("probe", "people");
    expect(inMemory()).toEqual([]);

    await store.signOut();
    await settle();
    expect(store.read(key)).toBeNull();
  });

  // Notes encrypted, with a lasting device key that `lock` makes unreadable.
  async function sealing() {
    const lasting = vi.spyOn(DeviceKeys.prototype, "keys");
    const made = (await deviceKeys().create()) as DeviceKey;
    const unlock = () => lasting.mockImplementation(async () => [{ ...made, durable: true }]);
    const lock = () => lasting.mockRejectedValue(new Error("locked"));
    unlock();
    onTestFinished(() => lasting.mockRestore());
    localStorage.clear();
    const app = await running("", []);
    app.store.write("encrypted_collections", JSON.stringify({ a1: { "aquamarine|pages": 1 } }));
    return { ...app, key: "ext_settings:a1:probe", lasting, made, lock, unlock };
  }

  it("does not replace settings another window saved while the device key could not be read, and removes both on sign-out", async () => {
    const { call, store, key, lock, unlock } = await sealing();
    lock();
    await call("settings.set", { last: "older" });
    // What this window holds in memory, out of the way while the other one saves.
    const held = unstored.get(key)!;
    unstored.delete(key);
    unlock();
    await new Promise((done) => setTimeout(done, 5));
    await call("settings.set", { last: "newer" });
    unstored.set(key, held);
    await store.sync();
    await vi.waitFor(() => expect(unstored.size).toBe(0));
    expect(await call("settings.get")).toEqual({ last: "newer" });

    await store.signOut();
    await settle();
    expect(Object.keys(localStorage).filter((k) => k.startsWith("ext_settings"))).toEqual([]);
  });

  it("saves settings when storage has no room for their time", async () => {
    const { call, store, key } = await sealing();
    const write = store.write.bind(store);
    vi.spyOn(store, "write").mockImplementation((k, value) => {
      if (k.startsWith("ext_settings_at:")) throw new DOMException("full", "QuotaExceededError");
      write(k, value);
    });
    expect(await call("settings.set", { last: "kept" })).toEqual({ last: "kept" });
    expect(store.read(key)).toContain("sealed:");
    expect(unstored.size).toBe(0);
    expect(await call("settings.get")).toEqual({ last: "kept" });
  });

  it("reads damaged settings as none and keeps them until the next set, but fails while the device key can't be read", async () => {
    const { call, store, key, lasting, made, lock, unlock } = await sealing();
    await call("settings.set", { last: "good" });
    const good = store.read(key)!;
    const form = JSON.parse(good.slice("sealed:".length));
    for (const damaged of ["sealed:{", "sealed:null", `sealed:${JSON.stringify({ device: form.device })}`, good.replace(form.ciphertext, `${form.ciphertext.slice(0, -8)}AAAAAAAA`)]) {
      expect(damaged).not.toBe(good);
      store.write(key, damaged);
      expect(await call("settings.get"), damaged).toEqual({});
      expect(store.read(key)).toBe(damaged);
    }
    store.write(key, good);
    lock();
    await expect(call("settings.get")).rejects.toThrow("locked");
    // Locked again between finding the key and opening with it.
    lasting.mockResolvedValueOnce([{ ...made, durable: true }]);
    await expect(call("settings.get")).rejects.toThrow("locked");
    expect(store.read(key)).toBe(good);
    unlock();
    await call("settings.set", { last: "again" });
    expect(await call("settings.get")).toEqual({ last: "again" });
  });

  it("keeps per-extension settings and opens routes only from a command", async () => {
    const code = `
      aquamarine.commands.register({ id: "go", name: "Go", run: () => aquamarine.workspace.open("page/abc") });
      aquamarine.commands.register({ id: "bad", name: "Bad", run: () => aquamarine.workspace.open("javascript:alert(1)") });
    `;
    const { call, host } = await running(code, []);
    const opened: string[] = [];
    host.open = (route) => opened.push(route);
    expect(await call("settings.get")).toEqual({});
    expect(await call("settings.set", { a: 1 })).toEqual({ a: 1 });
    expect(await call("settings.get")).toEqual({ a: 1 });
    await expect(call("workspace.open", "page/abc")).rejects.toThrow(/while one of the extension's commands runs/);
    await host.runCommand("probe", "go");
    expect(opened).toEqual(["page/abc"]);
    await expect(host.runCommand("probe", "bad")).rejects.toThrow(/route/);
    await expect(call("workspace.open", "page/abc")).rejects.toThrow(/commands runs/);
    await expect(call("workspace.info")).rejects.toBeInstanceOf(ScopeError);
  });

  it("copies a button's text only right after a click on it", async () => {
    const { call, host } = await running(`
      aquamarine.views.register({ id: "v", name: "V",
        render: () => aquamarine.ui.section("Citation", "", { action: { label: "Copy", copy: 'Ōe, K. "Seeds" & <b>' } }),
        action: (name, data) => aquamarine.clipboard.write(data.value) });
    `, []);
    const copied: unknown[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: unknown) => { copied.push(text); } } });
    try {
      const page = document.createElement("div");
      page.innerHTML = sanitizeView(await host.renderView("probe", "v", ""));
      const button = page.querySelector<HTMLElement>("button")!;
      const press = (value: unknown = button.dataset.value) => host.viewAction("probe", "v", button.dataset.action!, { value }, "");
      await press();
      expect(copied).toEqual(['Ōe, K. "Seeds" & <b>']);
      expect(document.getElementById("note")!.textContent).toContain("Copied");

      await expect(call("clipboard.write", "in the background")).rejects.toThrow(/right after a click/);
      await expect(host.viewAction("probe", "v", "own", { value: { html: "<b>" } }, "")).rejects.toThrow(/must be a non-empty string/);
      (navigator as any).userActivation.isActive = false;
      await expect(press()).rejects.toThrow(/right after a click/);
      expect(copied).toHaveLength(1);
    } finally {
      (navigator as any).userActivation.isActive = true;
      delete (navigator as any).clipboard;
    }
  });

  it("saves a theme from a command into the saved themes only, without custom CSS, and undoes it", async () => {
    const code = `
      const look = { theme: "dark", accent: "teal", tokens: { dark: { bg: "#101820", ink: "url(https://x.example/leak)" } }, css: "body { background: url(https://x.example/a) }", custom_css: "x", layout: "wide" };
      aquamarine.commands.register({ id: "save", name: "Save", run: () => aquamarine.theme.save("Harbour", look) });
      aquamarine.commands.register({ id: "replace", name: "Replace", run: () => aquamarine.theme.save("Harbour", { theme: "light" }, { replace: true }) });
    `;
    const { call, host, store } = await running(code, ["write:settings:theme"]);
    await store.updatePreferences({ themes: { Mine: { look: { theme: "light" }, tokens: {}, css: "", style: "" } } });
    await expect(call("theme.save", "Harbour", {})).rejects.toThrow(/while one of the extension's commands or a view's action runs/);
    const before = { ...store.preferences };

    await host.runCommand("probe", "save");
    const { themes, ...rest } = store.preferences;
    expect(rest).toEqual((({ themes: _, ...r }) => r)(before));
    expect(themes).toEqual({
      Mine: { look: { theme: "light", accent: "orange", font: "sans", density: "comfortable", panels: "rounded" }, tokens: {}, css: "", style: "" },
      Harbour: { look: { theme: "dark", accent: "teal", font: "sans", density: "comfortable", panels: "rounded" }, tokens: { dark: { bg: "#101820" } }, css: "", style: "" }
    });
    await expect(host.runCommand("probe", "save")).rejects.toThrow(/already named "Harbour"/);
    await host.runCommand("probe", "replace");
    expect((store.preferences.themes as Record<string, { look: { theme: string } }>).Harbour.look.theme).toBe("light");

    await undoLast();
    expect((store.preferences.themes as Record<string, { look: { theme: string } }>).Harbour.look.theme).toBe("dark");
    await undoLast();
    expect(Object.keys(store.preferences.themes as object)).toEqual(["Mine"]);

    const other = await running(code, []);
    await expect(other.host.runCommand("probe", "save")).rejects.toThrow(/write:settings:theme/);
  });

  it("hands Today's text to a reading only after its keyword, waits 50 ms for the preview, and runs it as a command", async () => {
    const code = `
      aquamarine.readings.register({
        id: "log",
        preview: (text) => text === "slow" ? new Promise((r) => setTimeout(() => r("late"), 200)) : { head: "Logs " + text, parts: [text.length + " letters"] },
        run: (text) => aquamarine.workspace.open("page/" + text)
      });
    `;
    const { host } = await running(code, [], { readings: [{ keyword: "log", name: "Log it" }, { keyword: "unused", name: "Unused" }] });
    const opened: string[] = [];
    host.open = (route) => opened.push(route);
    const [reading] = host.readingsFor("Log  run-5 ");
    expect(reading).toEqual({ extensionId: "probe", extensionName: "Probe", keyword: "log", name: "Log it" });
    // Words that only contain the keyword, or a keyword the code never registered, offer nothing.
    expect([host.readingsFor("blog run"), host.readingsFor("a log"), host.readingsFor("unused x")]).toEqual([[], [], []]);
    expect(await host.previewReading(reading, "log run-5")).toEqual({ head: "Logs run-5", parts: ["5 letters"] });
    // The preview always answers, so null here means the extension was never asked.
    expect(await host.previewReading(reading, "blog run-5")).toBeNull();
    expect(await host.previewReading(reading, "log slow")).toBeNull();
    await host.runReading(reading, "log run-5");
    expect(opened).toEqual(["page/run-5"]);
    await expect(host.runReading(reading, "note run-5")).rejects.toThrow(/no longer has that reading/);
  });

  it("refuses a manifest reading the app cannot offer", () => {
    const reading = (r: unknown) => () => validateManifest({ ...MANIFEST, readings: [r] });
    expect(validateManifest({ ...MANIFEST, readings: [{ keyword: "recipe", name: " Import recipe " }] }).readings).toEqual([{ keyword: "recipe", name: "Import recipe" }]);
    expect(reading({ keyword: "Recipe", name: "R" })).toThrow(/keyword/);
    expect(reading({ keyword: "https", name: "R" })).toThrow(/keyword/);
    expect(reading({ keyword: "recipe", name: "" })).toThrow(/name/);
    expect(() => validateManifest({ ...MANIFEST, readings: [{ keyword: "ab", name: "A" }, { keyword: "ab", name: "B" }] })).toThrow(/twice/);
    expect(() => validateManifest({ ...MANIFEST, readings: Array.from({ length: 6 }, (_, i) => ({ keyword: `k${i}x`, name: "K" })) })).toThrow(/at most 5/);
  });

  it("shows a History button only for the extension's own records", async () => {
    const { host, store, call } = await running(`
      aquamarine.views.register({ id: "v", name: "V", render: ({ path }) => aquamarine.ui.history(path) });
    `, [], { collections: { things: { schema: { type: "object" } } } });
    const mine = (await call("records.create", "things", { name: "Mine" })) as { id: string };
    const shown = async (path: string) => {
      const el = document.createElement("div");
      el.innerHTML = await fillHostParts(prepareHtml(sanitizeView(await host.renderView("probe", "v", path)), store), store, "probe");
      return el;
    };
    expect((await shown(mine.id)).querySelector("button")?.outerHTML)
      .toBe(`<button type="button" class="ext-ref ext-history" data-ref="aquamarine/history-${mine.id}">History</button>`);
    expect((await shown("someone-elses")).innerHTML).toBe("");
    expect([await host.ownsRecord("probe", mine.id), await host.ownsRecord("probe", "someone-elses"), await host.ownsRecord("probe", "../x")]).toEqual([true, false, false]);
  });

  it("lists a task's agent changes only for an extension that reads tasks, without their arguments or the text before", async () => {
    const mark = {
      id: "m1", run_id: "r1", kind: "change", status: "applied", tool: "tasks_update", summary: "Moved to tomorrow",
      arguments: { id: "t1", notes: "ARGUMENT TEXT" }, before: "BEFORE TEXT", depends_on: [], at: "2026-11-02T09:30:00Z",
      seen: false, writer: { kind: "agent", name: "Close-out" }
    };
    const shown = async (scopes: string[]) => {
      const { host, store, server } = await running(`
        aquamarine.views.register({ id: "v", name: "V", render: ({ path }) => aquamarine.ui.marks(path) });
      `, scopes);
      server.state.marks["task/t1"] = [mark];
      const el = document.createElement("div");
      el.innerHTML = await fillHostParts(prepareHtml(sanitizeView(await host.renderView("probe", "v", "t1")), store), store, "probe");
      return { el, asked: server.state.marksAsked };
    };
    const refused = await shown(["read:notes"]);
    expect(refused.el.innerHTML).toBe("");
    expect(refused.asked).toEqual([]);
    const allowed = await shown(["read:tasks"]);
    expect(allowed.asked).toEqual(["/records/task/t1/marks"]);
    const row = allowed.el.querySelector("li")?.textContent ?? "";
    expect(row).toMatch(/^Close-out Moved to tomorrowSaved · /);
    expect(allowed.el.innerHTML).not.toMatch(/ARGUMENT TEXT|BEFORE TEXT/);
  });

  it("sets up a manifest's workflow only from a command, reports its status, and pauses it when the extension is turned off", async () => {
    const brief = { id: "brief", name: "Morning brief", purpose: "write your briefing", instructions: "Write a briefing", trigger: "schedule", days: "daily", run_at: "06:30", runs_on: "device" };
    const code = `
      aquamarine.commands.register({ id: "setup", name: "Set up", run: async () => aquamarine.settings.set({ ensured: await aquamarine.workflows.ensure("brief") }) });
      aquamarine.commands.register({ id: "run", name: "Run", run: () => aquamarine.workflows.run("brief") });
    `;
    const { call, host, server, store } = await running(code, [], { workflows: [brief] });
    server.me.user.ai_enabled = true;
    await store.refresh();
    expect(server.state.extensions.probe.workflows).toEqual([brief]);
    expect(await call("workflows.status", "brief")).toEqual({ set_up: false, ai_off: false, enabled: false, runs_on: "device", due: false, last_run: null, waiting: 0 });
    await expect(call("workflows.ensure", "brief")).rejects.toThrow(/while one of the extension's commands or a view's action runs/);
    await expect(call("workflows.status", "other")).rejects.toThrow(/declares no workflow "other"/);
    await expect(call("workflows.run", "brief")).rejects.toThrow(/while one of the extension's commands or a view's action runs/);
    await expect(host.runCommand("probe", "run")).rejects.toThrow(/not set up/);

    await host.runCommand("probe", "setup");
    const status = { set_up: true, ai_off: false, enabled: true, runs_on: "device", due: false, last_run: null, waiting: 0 };
    expect(await call("settings.get")).toEqual({ ensured: status });
    expect(await call("workflows.status", "brief")).toEqual(status);
    server.me.user.ai_enabled = false;
    await store.refresh();
    expect(await call("workflows.status", "brief")).toEqual({ ...status, ai_off: true });

    await host.disable("probe");
    const patches = server.state.requests.filter((r: { method: string; path: string }) => r.method === "PATCH" && r.path === "/workflows/extensions/probe");
    expect(patches.map((r: { body: unknown }) => r.body)).toEqual([{ scopes: [] }, { enabled: false }]);
    expect(server.state.workflows[0].enabled).toBe(false);
  });

  it("offers a blueprint's template in the template picker, adds the ticked parts as one change set and undoes them together", async () => {
    await preload("importers/ui");
    const brief = { id: "brief", name: "Morning brief", purpose: "write your briefing", instructions: "Write a briefing", trigger: "schedule", days: "daily", run_at: "06:30", runs_on: "device" };
    const blueprint = {
      id: "weekly", name: "Weekly review",
      notes: [
        { title: "Weekly review", body: "## {{date}}", folder: "Reviews", template: true },
        { title: "Week board", body: '{"nodes":[],"edges":[]}', folder: "Reviews", kind: "canvas" }
      ],
      projects: ["Home"],
      tasks: [{ title: "Book van", project: "Home", checklist: ["Get a quote"] }],
      routines: [{ name: "Evening", days: ["monday"], steps: [{ name: "Tidy", minutes: 10 }] }],
      workflows: ["brief"],
      views: [
        { name: "Home board", source: { kind: "tasks" }, kind: "board", group: "column", filter: { status: "open", tag: "home" } },
        { name: "Broken", source: { kind: "tasks" }, columns: ["renews"] }
      ]
    };
    const { server, store } = await running("", [], { workflows: [brief], blueprints: [blueprint] });
    const nav = { page: vi.fn() };
    const done = newFromTemplate(store, nav);
    const found = <T,>(value: T | null | undefined) => { if (!value) throw new Error("not shown yet"); return value; };
    const pick = await vi.waitFor(() => found([...document.querySelectorAll<HTMLButtonElement>(".template-group button")].find((b) => b.textContent === "Weekly review")));
    expect(pick.closest(".template-group")!.querySelector("h3")!.textContent).toBe("Probe");
    pick.click();
    const sheet = await vi.waitFor(() => found(document.querySelector<HTMLElement>(".imp-sheet")));
    // The folder is no row of its own: it comes with the note in it.
    expect([...sheet.querySelectorAll(".imp-row .n")].map((n) => n.textContent)).toEqual(["Weekly review", "Week board", "Home", "Book van", "Evening", "Morning brief", "Home board"]);
    expect(sheet.querySelector(".imp-group")!.textContent).toBe("Saved views");
    // A view the app could not show is left out with a line; the rest still comes.
    expect(sheet.querySelector(".imp-refused")!.textContent).toBe("Saved view “Broken” left out: unknown field “renews”.");
    // Leaving out the project leaves out its task with it.
    const ticks = [...sheet.querySelectorAll<HTMLInputElement>(".uc-tick")];
    ticks[2].click();
    expect(ticks.map((t) => t.checked)).toEqual([true, true, false, false, true, true, true]);
    [...sheet.querySelectorAll("button")].find((b) => b.textContent === "Add 5")!.click();
    await done;
    const views = () => Object.values((store.preferences.saved_views ?? {}) as Record<string, { name: string }>);
    expect(views()).toEqual([expect.objectContaining({ name: "Home board", source: { kind: "tasks" }, kind: "board", group: "column", filter: { status: "open", tag: "home" } })]);
    const template = store.templates.find((t) => t.title === "Weekly review")!;
    expect(store.pages.get(template.parent_id!)).toMatchObject({ title: "Reviews", kind: "folder" });
    expect(server.state.pages.find((p: { title: string }) => p.title === "Week board")).toMatchObject({ kind: "canvas", body: '{"nodes":[],"edges":[]}', parent_id: template.parent_id });
    expect(server.state.projects.map((p: { name: string }) => p.name)).not.toContain("Home");
    expect(server.state.routines.map((r: { name: string; days: string[] }) => [r.name, r.days])).toEqual([["Evening", ["monday"]]]);
    expect(server.state.workflows.map((w: { extension?: { id: string; key: string } }) => w.extension && [w.extension.id, w.extension.key])).toEqual([["probe", "brief"]]);
    // The note opened is made from the template, not the template itself.
    expect(nav.page).toHaveBeenCalledTimes(1);
    expect(nav.page.mock.calls[0][0]).not.toBe(template.id);

    [...document.getElementById("note")!.querySelectorAll("button")].find((b) => b.textContent === "Undo")!.click();
    // The server deletes an extension's workflow only with the extension, so Undo pauses it.
    await vi.waitFor(() => expect(server.state.workflows.map((w: { enabled: boolean }) => w.enabled)).toEqual([false]));
    await vi.waitFor(() => expect(server.state.routines).toEqual([]));
    expect(server.state.pages.find((p: { id: string }) => p.id === template.id).archived_at).toBeTruthy();
    expect(views()).toEqual([]);
  });

  it("runs the extension's code against the same checks", async () => {
    const code = `
      aquamarine.commands.register({ id: "try", name: "Try", async run() {
        const out = {};
        try { out.tasks = await aquamarine.tasks.list(); } catch (e) { out.denied = e.scope; }
        out.notes = (await aquamarine.notes.list()).length;
        out.version = aquamarine.apiVersion;
        await aquamarine.settings.set(out);
      } });
    `;
    const { host, store } = await running(code, ["read:notes"]);
    await host.runCommand("probe", "try");
    expect(JSON.parse(store.read("ext_settings:a1:probe")!)).toEqual({ denied: "read:tasks", notes: store.pageList.length, version: 1 });
  });

  it("reaches only the extension's own declared collections", async () => {
    const { call, server } = await running("", []);
    await expect(call("records.list", "recipes")).rejects.toThrow(/declares no collection "recipes"/);
    await expect(call("records.list", "../../extensions")).rejects.toThrow(/declares no collection/);
    expect(server.state.requests.some((r: any) => r.path.includes("/records/"))).toBe(false);
  });
});

// Installs one of the community extensions from the index, enabled with
// what its manifest asks for.
async function community(id: string, ai?: (path: string, body: unknown, account: string | null) => unknown, options: Record<string, unknown> = {}) {
  const ctx = await workspace(ai, options);
  await ctx.host.install((await ctx.host.index()).find((e) => e.id === id)!);
  await ctx.host.enable(id);
  await settle();
  await settle();
  return ctx;
}

// The recipe form as a browser would submit it: one entry per step, and the
// earlier steps each one combines as ticked boxes.
const BANANA_BREAD = {
  recipe_name: "Banana bread", servings: "1", servings_unit: "loaf",
  step_index: ["0", "1", "2", "3", "4", "5", "6"],
  step_instruction: ["Preheat oven to 350°F", "Cream together", "Beat in", "Sift together", "Stir in", "Fold in", "Bake"],
  step_minutes: ["", "", "", "", "", "", "60"],
  step_ingredients: ["", "1/2 cup butter, softened\n1 cup sugar", "2 eggs\n3 ripe bananas, mashed", "2 cup flour\n1 tsp baking soda\n1/4 tsp salt", "", "1/2 cup walnuts, chopped", ""],
  step_uses_2: ["1"], step_uses_4: ["2", "3"], step_uses_5: ["4"], step_uses_6: ["5"]
};

// What submitting the view's form would send, as the view's submit handler builds it.
function submitted(html: string, op: string) {
  const el = document.createElement("div");
  el.innerHTML = sanitizeView(html);
  const out: Record<string, string | string[]> = { op };
  for (const [key, value] of new FormData(el.querySelector("form")!)) {
    if (key.endsWith("[]")) ((out[key.slice(0, -2)] ||= []) as string[]).push(String(value));
    else out[key] = String(value);
  }
  return out;
}

describe("extension records while the server cannot be reached", () => {
  const BOOKS = { collections: { books: { schema: { type: "object" } } } };
  const stored = (server: ReturnType<typeof fakeServer>, recordId: string) => server.state.records.find((r: { id: string }) => r.id === recordId)?.data;

  it("keeps an edit made offline through a reload, shows it meanwhile, and sends it once the server answers", async () => {
    const { call, server, store, session } = await running("", [], BOOKS);
    const book = (await call("records.create", "books", { title: "Dune", read: false })) as { id: string };
    await call("records.list", "books");

    server.state.down = true;
    await call("records.update", "books", book.id, { read: true });
    expect(await call("records.list", "books")).toMatchObject([{ id: book.id, data: { title: "Dune", read: true } }]);
    await store.snapshot();
    store.stop();

    const again = new Store(store.storage, { fetch: store.fetchFn, session });
    await again.refresh().catch(() => {});
    const host = new ExtensionHost(again, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await host.load();
    await settle();
    await settle();
    expect(await host.call("probe", "records.get", ["books", book.id])).toMatchObject({ data: { title: "Dune", read: true } });
    expect(stored(server, book.id)).toEqual({ title: "Dune", read: false });

    server.state.down = false;
    await again.refresh();
    await vi.waitFor(() => expect(stored(server, book.id)).toEqual({ title: "Dune", read: true }));
    expect(again.pending).toBe(0);
  });

  it.each([
    ["signs out", (store: Store) => store.signOut()],
    ["leaves the workspace", (store: Store) => store.leaveMembership()]
  ])("forgets the device copy of records when the person %s, as it forgets the snapshot", async (_, leave) => {
    const { call, server, store } = await running("", [], BOOKS);
    await call("records.create", "books", { title: "Dune" });
    await call("records.list", "books");
    const storage = store.storage;
    const kept = () => Array.from({ length: storage.length ?? 0 }, (_, i) => storage.key?.(i) ?? "").filter((k) => k.startsWith("ext_records:") || k.startsWith("snapshot:"));
    await vi.waitFor(() => expect(kept().sort()).toEqual(["ext_records:https://s|a1", "snapshot:https://s|a1"]));

    server.state.members[0].role = "member";
    await leave(store);
    await vi.waitFor(() => expect(kept()).toEqual([]));
  });

  it("sends two edits queued for one record in the order they were made", async () => {
    const { call, server, store } = await running("", [], BOOKS);
    const book = (await call("records.create", "books", { title: "Dune" })) as { id: string };
    await call("records.list", "books");

    server.state.down = true;
    await call("records.update", "books", book.id, { title: "Dune Messiah", shelf: "read" });
    await call("records.update", "books", book.id, { title: "Children of Dune" });
    expect(await call("records.get", "books", book.id)).toMatchObject({ data: { title: "Children of Dune", shelf: "read" } });

    const from = server.state.requests.length;
    server.state.down = false;
    await store.refresh();
    await vi.waitFor(() => expect(store.pending).toBe(0));
    const patches = server.state.requests.slice(from).filter((r: { method: string; path: string }) => r.method === "PATCH" && r.path === `/extensions/probe/records/books/${book.id}`);
    expect(patches.map((r: { body: { data: unknown } }) => r.body.data)).toEqual([{ title: "Dune Messiah", shelf: "read" }, { title: "Children of Dune" }]);
    expect(stored(server, book.id)).toEqual({ title: "Children of Dune", shelf: "read" });
  });

  it("says once that a record another member deleted kept none of the edits queued for it, and does not bring it back", async () => {
    const { call, server, store } = await running("", [], BOOKS);
    const book = (await call("records.create", "books", { title: "Dune" })) as { id: string };
    await call("records.list", "books");
    const refusals: string[] = [];
    store.addEventListener("refused", (e) => refusals.push((e as CustomEvent<string>).detail));

    server.state.down = true;
    await call("records.update", "books", book.id, { shelf: "read" });
    await call("records.update", "books", book.id, { title: "Dune Messiah" });
    await store.flush();
    server.state.records = server.state.records.filter((r: { id: string }) => r.id !== book.id);
    server.state.down = false;
    await store.refresh();
    await vi.waitFor(() => expect(store.pending).toBe(0));

    expect(refusals).toEqual(["This book was deleted, so your change wasn't saved."]);
    await vi.waitFor(async () => expect(await call("records.list", "books")).toEqual([]));
    await expect(call("records.update", "books", book.id, { shelf: "unread" })).rejects.toThrow("This book was deleted, so your change wasn't saved.");
  });

  it.each([
    ["renders again with what another device changed", "changed"],
    ["does not render again when the server has nothing new", "same"],
    ["keeps a record read while the server's list was out, and takes the rest of that list", "read"]
  ])("draws a tab after a reload from the device's copy and %s", async (_, kind) => {
    const { call, server, store, session } = await running(`
      aquamarine.views.register({ id: "v", name: "V", render: async () => (await aquamarine.records.list("books")).map((r) => r.data.title).join(", ") });
    `, [], BOOKS);
    // The server stamps each record; the fake does so only for sealed ones.
    const stamped = async (title: string, at: string) => {
      const { id } = (await call("records.create", "books", { title })) as { id: string };
      return Object.assign(server.state.records.find((r: { id: string }) => r.id === id)!, { updated_at: at });
    };
    const dune = await stamped("Dune", "2026-11-01T00:00:00.000Z");
    const emma = await stamped("Emma", "2026-10-01T00:00:00.000Z");
    await call("records.list", "books");
    if (kind !== "same") Object.assign(dune, { data: { title: "Dune Messiah" }, updated_at: "2026-12-01T00:00:00.000Z" });
    await store.snapshot();
    store.stop();

    const again = new Store(store.storage, { fetch: store.fetchFn, session });
    await again.refresh();
    const host = new ExtensionHost(again, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await host.load();
    await settle();
    await settle();
    const render = () => host.renderView("probe", "v", "");
    let release!: () => void;
    server.state.hold = new Promise<void>((r) => { release = r; });
    const version = again.extensionRecordsVersion;
    const first = await Promise.race([render(), new Promise((_, no) => setTimeout(() => no(new Error("the tab waited for the server")), 200))]);
    expect(first).toBe("Dune, Emma");

    server.state.hold = null;
    if (kind === "read") await host.call("probe", "records.get", ["books", emma.id]);
    release();
    if (kind === "same") {
      for (let i = 0; i < 5; i++) await settle();
      expect(again.extensionRecordsVersion).toBe(version);
      expect(await render()).toBe("Dune, Emma");
    } else {
      await vi.waitFor(() => expect(again.extensionRecordsVersion).toBe(version + 1));
      expect(await render()).toBe("Dune Messiah, Emma");
    }
  });

  it("fills the copy of a collection a tab lists only with a filter, so the next start draws the tab from it", async () => {
    const { call, store, server, session } = await running(`
      aquamarine.views.register({ id: "v", name: "V", render: async () => (await aquamarine.records.list("books", { filter: { shelf: "read" } })).map((r) => r.data.title).join(", ") });
    `, [], BOOKS);
    await call("records.create", "books", { title: "Dune", shelf: "read" });
    await call("records.create", "books", { title: "Emma", shelf: "next" });
    const reload = async (from: Store) => {
      await from.snapshot();
      from.stop();
      const again = new Store(from.storage, { fetch: from.fetchFn, session });
      await again.refresh();
      const host = new ExtensionHost(again, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
      await host.load();
      await settle();
      await settle();
      return { again, host };
    };
    const first = await reload(store);
    const whole = () => server.state.requests.filter((r: { method: string; path: string; query: string }) => r.method === "GET" && r.path === "/extensions/probe/records/books" && !r.query).length;
    expect(await first.host.renderView("probe", "v", "")).toBe("Dune");
    await vi.waitFor(() => expect(whole()).toBe(1));
    await vi.waitFor(() => expect(first.again.storage.getItem("ext_records:https://s|a1")).toContain('"full":true'));

    const { host } = await reload(first.again);
    let release!: () => void;
    server.state.hold = new Promise<void>((r) => { release = r; });
    const drawn = await Promise.race([host.renderView("probe", "v", ""), new Promise((_, no) => setTimeout(() => no(new Error("the tab waited for the server")), 200))]);
    server.state.hold = null;
    release();
    expect(drawn).toBe("Dune");
  });

  it("asks the server first for a list made outside a tab's render, though the device's copy holds the records", async () => {
    const { call, server, store, session } = await running("", [], BOOKS);
    const { id } = (await call("records.create", "books", { title: "Dune" })) as { id: string };
    await call("records.list", "books");
    Object.assign(server.state.records.find((r: { id: string }) => r.id === id)!, { data: { title: "Dune Messiah" } });
    await store.snapshot();
    store.stop();
    const again = new Store(store.storage, { fetch: store.fetchFn, session });
    await again.refresh();
    const host = new ExtensionHost(again, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await host.load();
    await settle();
    await settle();
    expect(await host.call("probe", "records.list", ["books"])).toMatchObject([{ id, data: { title: "Dune Messiah" } }]);
  });
});

describe("end-to-end encrypted collections", () => {
  const NOTES = { collections: { notes: { schema: { type: "object" } } } };

  it("never keeps a render of an encrypted collection's tab", async () => {
    const { server, store } = await community("recipes");
    await encryptedNotes(server, store, [{ ...BANANA_BREAD }], "recipes", "recipes");
    const nav = { go: vi.fn() } as unknown as Nav;
    const open = () => { const screen = extensionViewScreen(store, nav, viewRoute("recipes", "recipes")); document.body.append(screen.el); return screen; };
    const first = open();
    await vi.waitFor(() => expect(first.el.textContent).not.toContain("Loading"));
    first.dispose?.();
    first.el.remove();
    const again = open();
    expect(again.el.textContent).toContain("Loading");
    again.dispose?.();
    again.el.remove();
  });

  it("says when a tab's extension is not installed on this device, apart from when it is off", async () => {
    const { store, host } = await workspace();
    const nav = { go: vi.fn() } as unknown as Nav;
    const text = async () => {
      const screen = extensionViewScreen(store, nav, viewRoute("recipes", "recipes"));
      document.body.append(screen.el);
      await settle();
      const shown = screen.el.textContent;
      screen.dispose?.();
      screen.el.remove();
      return shown;
    };
    expect(await text()).toContain("Recipes isn't installed on this device. Install it");
    await host.install((await host.index()).find((e) => e.id === "recipes")!);
    await host.disable("recipes");
    await settle();
    expect(await text()).toContain("This tab's extension is off. Turn it on");
  });

  it.each([
    ["with its name from the index, read once", "recipes", communityFetch, "Recipes isn't installed", 1],
    ["without a name when the index has none for it", "nowhere", communityFetch, "This tab's extension isn't installed", 1],
    ["without a name when the index can't be read", "recipes", () => Promise.resolve(new Response("down", { status: 503 })), "This tab's extension isn't installed", 2]
  ])("says a tab's extension is not installed %s", async (_, id, fetchFn, says, reads) => {
    const { store, host } = await workspace();
    const urls: string[] = [];
    host.fetchFn = ((url: string) => { urls.push(url); return fetchFn(url); }) as typeof fetch;
    const nav = { go: vi.fn() } as unknown as Nav;
    for (let i = 0; i < 2; i++) {
      expect(urls).toHaveLength(i && 1);
      const screen = extensionViewScreen(store, nav, viewRoute(id, id));
      document.body.append(screen.el);
      const button = screen.el.querySelector("button")!;
      button.focus();
      for (let n = 0; n < 4; n++) await settle();
      expect(screen.el.textContent).toBe(`${says} on this device. Install it`);
      expect(document.activeElement).toBe(button);
      screen.dispose?.();
      screen.el.remove();
    }
    expect(urls).toEqual(Array(reads).fill("https://s/extensions/index.json"));
  });

  it("reads the index for a missing extension's name once the connection is back", async () => {
    const { server, store, host } = await workspace();
    let reads = 0;
    host.fetchFn = ((url: string) => { reads++; return communityFetch(url); }) as typeof fetch;
    server.state.down = true;
    await store.sync();
    const screen = extensionViewScreen(store, { go: vi.fn() } as unknown as Nav, viewRoute("recipes", "recipes"));
    document.body.append(screen.el);
    await settle();
    expect([store.offline, reads]).toEqual([true, 0]);
    expect(screen.el.textContent).toContain("This tab's extension isn't installed");
    server.state.down = false;
    await store.sync();
    await vi.waitFor(() => expect(screen.el.textContent).toContain("Recipes isn't installed"));
    expect(reads).toBe(1);
    screen.dispose?.();
    screen.el.remove();
  });

  it.each(["failed", "stalled"])("reads the index once for two missing tabs opened at once, and again after that request %s", async (how) => {
    const { store, host } = await workspace();
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(limit.signal);
    onTestFinished(() => timeout.mockRestore());
    const answers: ((r: Response) => void)[] = [];
    host.fetchFn = ((_url: string, init?: RequestInit) => new Promise<Response>((done, fail) => {
      answers.push(done);
      init?.signal?.addEventListener("abort", () => fail(new DOMException("signal timed out", "TimeoutError")));
    })) as typeof fetch;
    const open = (id: string) => { const screen = extensionViewScreen(store, { go: vi.fn() } as unknown as Nav, viewRoute(id, id)); document.body.append(screen.el); return screen; };
    const pair = [open("recipes"), open("people")];
    await settle();
    expect(answers).toHaveLength(1);
    if (how === "failed") answers[0]!(new Response("down", { status: 503 }));
    else limit.abort();
    await settle();
    pair.push(open("recipes"));
    await settle();
    expect(answers).toHaveLength(2);
    answers[1]!(await communityFetch("https://s/extensions/index.json"));
    await vi.waitFor(() => expect(pair.map((s) => s.el.textContent!.split(" isn't")[0])).toEqual(["Recipes", "People", "Recipes"]));
    expect(answers).toHaveLength(2);
    for (const screen of pair) { screen.dispose?.(); screen.el.remove(); }
  });

  it("installs a tab's missing extension from the tab with Settings' prompt, and shows the tab in place", async () => {
    const { store, host } = await workspace();
    const nav = { go: vi.fn() } as unknown as Nav;
    const dialogButton = (text: string) => [...document.querySelectorAll<HTMLButtonElement>(".confirm button")].find((b) => b.textContent === text);
    const hash = location.hash;
    const screen = extensionViewScreen(store, nav, viewRoute("people", "people"));
    document.body.append(screen.el);
    try {
      const installIt = () => [...screen.el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Install it")!;
      await vi.waitFor(() => expect(installIt()).toBeTruthy());

      installIt().click();
      await vi.waitFor(() => expect(document.querySelector(".confirm")?.textContent).toContain("Install People?"));
      dialogButton("Cancel")!.click();
      await vi.waitFor(() => expect(document.querySelector(".confirm")).toBeNull());
      expect(host.states()).toEqual([]);

      installIt().click();
      await vi.waitFor(() => expect(dialogButton("Install")).toBeTruthy());
      dialogButton("Install")!.click();
      await vi.waitFor(() => expect(host.states().find((s) => s.id === "people")).toMatchObject({ enabled: true }));
      await vi.waitFor(() => expect(screen.el.querySelector(".ext-frame-slot")).not.toBeNull());
      expect(screen.el.textContent).not.toContain("isn't installed");
      expect(nav.go).not.toHaveBeenCalled();
      expect(location.hash).toBe(hash);
    } finally {
      screen.dispose?.();
      screen.el.remove();
    }
  });

  it("keeps an extension that reads encrypted notes from writing plain tasks or sending a web address out", async () => {
    const reader = await running("", ["read:notes", "write:tasks"]);
    const writer = await running("", ["write:tasks"]);
    for (const { server, store } of [reader, writer]) {
      server.state.encrypted[CORE] = { pages: 1 };
      await keysFor(store).ready(true);
    }
    await expect(reader.call("tasks.create", { title: "Copied" })).rejects.toThrow(/end-to-end encrypted/);
    await expect(reader.call("web.read", "https://example.com/?q=Diary")).rejects.toThrow(/end-to-end encrypted/);
    expect(reader.server.state.requests.some((r: { path: string }) => r.path === "/web/read")).toBe(false);
    await expect(writer.call("tasks.create", { title: "Mine" })).resolves.toMatchObject({ title: "Mine" });
  });

  it("opens a sealed calendar event, which carries extension_id like extension records do", async () => {
    const { server, store } = await running("", [], NOTES);
    const keys = keysFor(store);
    await keys.ready(true, true);
    const me = await person();
    const key = await identityKey(me, 1);
    const eventKey = cc.randomBytes(32);
    server.state.identity = await identityIndex(me, key, server.state.devicePublicKey!, "d1");
    server.state.grants.push(await grant("a1", CORE, "calendar_events", eventKey, key, me, key.id));
    await keys.ready(true);
    await keys.trustApproval();
    const id = crypto.randomUUID();
    const ciphertext = await cc.encrypt(eventKey, JSON.stringify({ title: "Therapy", location: "Oslo", meeting_url: "" }), cc.recordAad("a1", CORE, "calendar_events", id, 1));
    const served = { id, starts_at: "2026-11-10T10:00:00Z", extension_id: null, record_id: null, title: null, location: null, meeting_url: null, ciphertext, key_version: 1 };
    expect(await new Sealing(store).open({ days: [{ events: [served] }] })).toMatchObject({ days: [{ events: [{ title: "Therapy", location: "Oslo", record_refs: [] }] }] });

    server.state.encrypted[CORE] = { ...server.state.encrypted[CORE], calendar_events: 1 };
    await keys.ready(true);
    const sealed = await new Sealing(store).event(id, { title: "Lunch", location: "", meeting_url: "", record_refs: ["people/ada-1", "recipes/soup"] });
    expect(JSON.stringify(sealed)).not.toContain("ada-1");
    const reopened = await new Sealing(store).open({ ...served, ...sealed });
    expect(reopened).toMatchObject({ title: "Lunch", record_refs: ["people/ada-1", "recipes/soup"] });
  });

  it("keeps a new event this device has no key for as waiting for the key, and sends nothing", async () => {
    const { server, store } = await workspace();
    await keysFor(store).ready(true, true);
    server.state.encrypted[CORE] = { calendar_events: 1 };
    await keysFor(store).ready(true);
    const from = server.state.requests.length;
    let closed = false;
    void eventEditor(store, { start: new Date("2026-11-20T10:00:00Z"), end: new Date("2026-11-20T11:00:00Z"), zone: "UTC" }).then(() => { closed = true; });
    await vi.waitFor(() => expect(document.querySelector(".event-editor form")).not.toBeNull());
    const form = document.querySelector<HTMLFormElement>(".event-editor form")!;
    const title = form.querySelector<HTMLInputElement>("#event-title")!;
    title.value = "Dinner";
    title.dispatchEvent(new InputEvent("input", { bubbles: true }));
    // Said before anything is typed.
    await vi.waitFor(() => expect(form.querySelector("[role=alert]")?.textContent).toMatch(/doesn't have the key .* calendar events/));
    form.requestSubmit();

    await vi.waitFor(() => expect(closed).toBe(true));
    const [made] = store.outbox;
    expect(made).toMatchObject({ kind: "event.create", attrs: { title: "Dinner" } });
    await vi.waitFor(() => expect(store.eventNotSent((made as { id: string }).id)).toBe("waiting for this device's key"));
    expect(server.state.requests.slice(from).some((r) => r.method === "POST" && r.path.endsWith("/calendar_events"))).toBe(false);
  });

  it("keeps an edit to an event this device has no key for as waiting for the key, says so in its sheet, and sends nothing", async () => {
    const event = { id: "e1", title: "Dinner", starts_at: "2026-11-20T18:00:00Z", ends_at: "2026-11-20T19:00:00Z", all_day: false, source: "aquamarine", tags: [] };
    const { server, store } = await workspace(undefined, { events: [event] });
    await keysFor(store).ready(true, true);
    server.state.encrypted[CORE] = { calendar_events: 1 };
    await keysFor(store).ready(true);
    const from = server.state.requests.length;
    const sheet = async () => {
      let closed = false;
      void eventEditor(store, { event: event as never }).then(() => { closed = true; });
      await vi.waitFor(() => expect(document.querySelector(".event-editor form")).not.toBeNull());
      return { form: document.querySelector<HTMLFormElement>(".event-editor form")!, closed: () => closed };
    };
    const first = await sheet();
    const title = first.form.querySelector<HTMLInputElement>("#event-title")!;
    title.value = "Late dinner";
    title.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await vi.waitFor(() => expect(first.form.querySelector("[role=alert]")?.textContent).toMatch(/doesn't have the key .* calendar events/));
    first.form.requestSubmit();

    await vi.waitFor(() => expect(first.closed()).toBe(true));
    expect(store.outbox).toEqual([expect.objectContaining({ kind: "event.update", id: "e1", attrs: expect.objectContaining({ title: "Late dinner" }) })]);
    await vi.waitFor(() => expect(store.eventNotSent("e1")).toBe("waiting for this device's key"));
    expect(server.state.requests.slice(from).some((r) => r.method === "PATCH")).toBe(false);

    const again = await sheet();
    expect(again.form.querySelector(".draft-notice")?.textContent).toBe("Not saved yet: waiting for this device's key");
  });

  it("keeps a new note this device has no key for as waiting for the key, and sends nothing", async () => {
    const { server, store } = await workspace();
    await keysFor(store).ready(true, true);
    server.state.encrypted[CORE] = { pages: 1 };
    await keysFor(store).ready(true);
    const from = server.state.requests.length;
    const screen = pageScreen(store, { page: vi.fn(), go: vi.fn(), replace: vi.fn() } as unknown as Nav, null);
    document.body.append(screen.el);
    // Said before anything is typed.
    await vi.waitFor(() => expect(screen.el.querySelector("[role=alert]")?.textContent).toMatch(/doesn't have the key .* notes/));
    const title = screen.el.querySelector<HTMLTextAreaElement>("[placeholder=Untitled]")!;
    title.value = "Groceries";
    title.dispatchEvent(new InputEvent("input", { bubbles: true }));
    screen.shortcut!(new KeyboardEvent("keydown", { key: "s", ctrlKey: true }));
    await vi.waitFor(() => expect(screen.el.querySelector(".draft-notice")?.textContent).toContain("Not saved: waiting for this device's key"));
    expect([...store.pages.values()].some((p) => p.title === "Groceries")).toBe(true);
    expect(server.state.requests.slice(from).some((r) => r.method === "POST")).toBe(false);
    screen.dispose!();
  });

  it("finds what encrypted events link on the device, and next time opens only the events that changed", async () => {
    const { server, store } = await running("", [], NOTES);
    const keys = keysFor(store);
    await keys.ready(true, true);
    const me = await person();
    const key = await identityKey(me, 1);
    server.state.identity = await identityIndex(me, key, server.state.devicePublicKey!, "d1");
    server.state.grants.push(await grant("a1", CORE, "calendar_events", cc.randomBytes(32), key, me, key.id));
    server.state.encrypted[CORE] = { calendar_events: 1 };
    await keys.ready(true);
    await keys.trustApproval();
    const at = { starts_at: "2026-11-10T10:00:00Z", ends_at: "2026-11-10T11:00:00Z", location: "", meeting_url: "" };
    const lunch = await store.api.createEvent({ ...at, title: "Lunch", record_refs: ["people/ada-1"] });
    const gym = await store.api.createEvent({ ...at, title: "Gym", record_refs: [] });
    const dentist = await store.api.createEvent({ ...at, title: "Dentist", record_refs: [] });
    expect(JSON.stringify(server.state.events)).not.toContain("ada-1");
    const opened = (from: number) => server.state.requests.slice(from)
      .filter((r) => r.path.endsWith("/calendar_events/records") && r.query.includes("ids="))
      .map((r) => new URLSearchParams(r.query).get("ids")!.split(",").sort());
    const found = async () => (await linkedFrom(store, "people/ada-1"))!.links.map((l) => [l.label, l.kind]);

    let from = server.state.requests.length;
    expect(await found()).toEqual([["Lunch", "event"]]);
    expect(opened(from)).toEqual([[lunch.id, gym.id, dentist.id].sort()]);

    await store.api.updateEvent(gym.id, { ...at, title: "Gym", record_refs: ["people/ada-1"] });
    await store.api.deleteEvent(lunch.id);
    from = server.state.requests.length;
    expect(await found()).toEqual([["Gym", "event"]]);
    expect(opened(from)).toEqual([[gym.id]]);
  });

  it("draws a tab from the device's sealed copy before the server answers", async () => {
    const { call, server, store } = await running(`
      aquamarine.views.register({ id: "v", name: "V", render: async () => (await aquamarine.records.list("notes")).map((r) => r.data.text).join(", ") });
    `, [], NOTES);
    await encryptedNotes(server, store, [{ text: "Plum crumble" }]);
    await call("records.list", "notes");
    const kept = () => Array.from({ length: store.storage.length ?? 0 }, (_, i) => store.storage.key?.(i) ?? "").filter((k) => k.startsWith("ext_records:")).map((k) => store.storage.getItem(k)).join("");
    await vi.waitFor(() => expect(kept()).toContain("ciphertext"));
    expect(kept()).not.toContain("Plum");

    // A new host on this device, which has read no list from the server yet.
    const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await host.load();
    await settle();
    await settle();
    let release!: () => void;
    server.state.hold = new Promise<void>((r) => { release = r; });
    const drawn = await Promise.race([host.renderView("probe", "v", ""), new Promise((_, no) => setTimeout(() => no(new Error("the tab waited for the server")), 200))]);
    server.state.hold = null;
    release();
    expect(drawn).toBe("Plum crumble");
  });

  it("sends an encrypted collection's records only as ciphertext and searches them on the device", async () => {
    const { call, server, store } = await running("", [], NOTES);
    const [plum] = await encryptedNotes(server, store, [{ text: "Plum crumble" }]);
    const from = server.state.requests.length;

    const lemon = (await call("records.create", "notes", { text: "Lemon drizzle", tags: ["cake"] })) as { id: string };
    expect(await call("records.update", "notes", plum, { text: null, done: true })).toMatchObject({ data: { done: true } });
    expect((await call("records.list", "notes", { query: "LEMON" })) as unknown[]).toMatchObject([{ id: lemon.id, data: { text: "Lemon drizzle" } }]);
    expect((await call("records.list", "notes", { filter: { tags: ["cake"] } })) as unknown[]).toHaveLength(1);
    expect(await call("records.get", "notes", plum)).toMatchObject({ data: { done: true } });

    const sent = JSON.stringify(server.state.requests.slice(from).map((r: any) => r.body)) + JSON.stringify(server.state.records);
    for (const word of ["Plum", "Lemon", "cake", "done"]) expect(sent).not.toContain(word);
    expect(server.state.records.every((r: any) => r.ciphertext && !("data" in r))).toBe(true);

    const tart = (await call("records.create", "notes", { text: "Pear tart" }, { tags: ["Orchard"] })) as { id: string };
    expect(server.state.records.find((r: any) => r.id === tart.id)!.tags).toEqual(["orchard"]);
    expect((await call("records.list", "notes", { tag: "Orchard" })) as unknown[]).toMatchObject([{ id: tart.id, data: { text: "Pear tart" } }]);
    expect((await call("records.list", "notes", { query: "orch" })) as unknown[]).toMatchObject([{ id: tart.id }]);
    await call("records.update", "notes", tart.id, { done: true }, { tags: [] });
    expect((await call("records.list", "notes", { tag: "orchard" })) as unknown[]).toEqual([]);
  });

  it.each([["a plain", false], ["an encrypted", true]])("says an edit sent at once to %s record another member deleted wasn't saved, and drops the record", async (_, sealed) => {
    const { call, server, store } = await running("", [], NOTES);
    const plum = sealed ? (await encryptedNotes(server, store, [{ text: "Plum" }]))[0] : ((await call("records.create", "notes", { text: "Plum" })) as { id: string }).id;
    await call("records.list", "notes");
    server.state.records = server.state.records.filter((r: { id: string }) => r.id !== plum);

    await expect(call("records.update", "notes", plum, { done: true })).rejects.toThrow("This note was deleted, so your change wasn't saved.");
    server.state.down = true;
    expect(await call("records.list", "notes")).toEqual([]);
  });

  it("keeps the fields another device changed in an encrypted record when an edit made offline is sent", async () => {
    const { call, server, store } = await running("", [], NOTES);
    const [plum] = await encryptedNotes(server, store, [{ text: "Plum", done: false }]);
    await call("records.list", "notes");
    const keys = keysFor(store);
    const onServer = async () => (await keys.open(server.state.records.find((r: any) => r.id === plum) as any)).data;

    server.state.down = true;
    await call("records.update", "notes", plum, { done: true });
    const record = server.state.records.find((r: any) => r.id === plum)!;
    Object.assign(record, await keys.seal("probe", "notes", plum, { text: "Plum crumble", done: false }), { updated_at: new Date().toISOString() });

    server.state.down = false;
    await store.refresh();
    await vi.waitFor(() => expect(store.pending).toBe(0));
    expect(await onServer()).toEqual({ text: "Plum crumble", done: true });
  });

  it("keeps an encrypted edit queued, and sends it later, while the record keeps changing on the server", async () => {
    const { call, server, store } = await running("", [], NOTES);
    const [plum] = await encryptedNotes(server, store, [{ text: "Plum", done: false }]);
    await call("records.list", "notes");
    const keys = keysFor(store);
    const onServer = async () => (await keys.open(server.state.records.find((r: any) => r.id === plum) as any)).data;

    server.state.down = true;
    await call("records.update", "notes", plum, { done: true });
    await store.flush();
    const from = server.state.requests.length;
    const patches = () => server.state.requests.slice(from).filter((r: { method: string }) => r.method === "PATCH").length;
    server.state.down = false;
    server.state.refuse = 409;
    await store.refresh();
    await vi.waitFor(() => expect(patches()).toBe(3));
    await store.flush();
    expect(store.pending).toBe(1);
    expect(await onServer()).toEqual({ text: "Plum", done: false });

    // A retry right away would meet the same change, so it waits.
    await store.flush();
    expect(patches()).toBe(3);

    server.state.refuse = false;
    const now = Date.now.bind(Date);
    const later = vi.spyOn(Date, "now").mockImplementation(() => now() + 60 * 60 * 1000);
    try {
      await store.flush();
      await vi.waitFor(() => expect(store.pending).toBe(0));
    } finally {
      later.mockRestore();
    }
    expect(await onServer()).toEqual({ text: "Plum", done: true });
  });

  it("keeps the fields another device saved to an encrypted record between this device's read and its save", async () => {
    const { call, server, store } = await running("", [], NOTES);
    const [plum] = await encryptedNotes(server, store, [{ text: "Plum", done: false }]);
    const keys = keysFor(store);
    const record = server.state.records.find((r: any) => r.id === plum) as any;
    record.updated_at = "2026-11-01T00:00:00.000Z";
    const seal = keys.seal.bind(keys);
    let saved = false;
    vi.spyOn(keys, "seal").mockImplementation(async (...args) => {
      if (!saved) {
        saved = true;
        Object.assign(record, await seal("probe", "notes", plum, { text: "Plum crumble", done: false }), { updated_at: "2026-11-01T00:00:01.000Z" });
      }
      return seal(...args);
    });

    expect(await call("records.update", "notes", plum, { done: true })).toMatchObject({ data: { text: "Plum crumble", done: true } });
    expect((await keys.open(record)).data).toEqual({ text: "Plum crumble", done: true });
  });

  it("encrypts a record the assistant proposed for an encrypted collection when it is accepted", async () => {
    const applied: { path: string; body: any }[] = [];
    const { server, store } = await community("people", (path, body: any) => {
      // The waiting changes the store loads at start: none.
      if (!path.endsWith("/apply")) return [];
      applied.push({ path, body });
      return { id: path.split("/")[3], status: "applied" };
    });
    await encryptedNotes(server, store, [{ name: "Anna" }], "people", "people");
    const proposal = {
      id: "act-1", tool: "people_add", summary: "", status: "proposed" as const, error: null, remote: false, server: null, undoable: false, client: null, created_at: "",
      arguments: { name: "Ben Ortiz", how_met: "Climbing gym", tags: ["climbing"], mood: "low" }
    };

    expect(await store.ai.decide(proposal, "apply")).toBe(true);
    expect(applied).toHaveLength(1);
    expect(applied[0].path).toBe("/ai/actions/act-1/apply");
    expect(Object.keys(applied[0].body)).toEqual(["sealed"]);
    expect(applied[0].body.sealed).toMatchObject({ id: expect.any(String), ciphertext: expect.stringMatching(/^v1\./), key_version: 1 });
    expect(JSON.stringify(applied[0].body)).not.toMatch(/Ortiz|Climbing|climbing/);
    // The server checks the proposal's declared fields against the schema; a field it drops is not sealed either.
    expect((await keysFor(store).open({ ...applied[0].body.sealed, extension_id: "people", collection: "people" })).data).toEqual({ name: "Ben Ortiz", how_met: "Climbing gym" });
  });

  it.each(["one", "a set", "a set whose changes use each other"])("sends nothing encrypted after a switch of workspace, accepting %s", async (what) => {
    const sent: { account: string | null; path: string; body: any }[] = [];
    const { server, store, host } = await community("people", (path, body: any, account) => {
      if (!/\/(apply|batch)$/.test(path)) return [];
      sent.push({ account, path, body });
      return path.endsWith("/batch") ? { results: body.ids.map((id: string) => ({ id, status: 200 })) } : { id: path.split("/")[3], status: "applied" };
    });
    server.me.accounts = [{ id: "a1", name: "Home" }, { id: "a2", name: "Work" }];
    await encryptedNotes(server, store, [{ name: "Anna" }], "people", "people");
    const change = (id: string, tool: string, args: object, depends_on: string[] = []) =>
      ({ id, tool, summary: "", status: "proposed", error: null, remote: false, server: null, undoable: false, client: null, created_at: "", arguments: args, depends_on }) as unknown as Parameters<typeof store.ai.decide>[0];
    const uses = what === "a set whose changes use each other" ? ["p1"] : [];
    const set = [change("e1", "events_create", { title: "Lunch" }), change("p1", "people_add", { name: "Ben" }), change("p2", "people_add", { name: "Cleo" }, uses), change("p3", "people_add", { name: "Dan" })];
    // The switch comes while the last of `before` + 1 records is encrypted.
    const before = what === "one" ? 0 : 2;
    const seal = host.sealProposedRecord.bind(host);
    let release = () => {};
    const sealing = vi.spyOn(host, "sealProposedRecord").mockImplementation(async (...args) => {
      if (sealing.mock.calls.length <= before) return seal(...args);
      if (sealing.mock.calls.length === before + 1) await new Promise<void>((done) => { release = done; });
      return { id: "x", ciphertext: "encrypted for a2", key_version: 1 };
    });
    const accepted = what === "one" ? store.ai.decide(set[1]!, "apply") : store.ai.bulk("k", set, "apply");
    await vi.waitFor(() => expect(sealing).toHaveBeenCalledTimes(before + 1));
    await store.switchWorkspace("a2");
    release();
    await accepted;
    await settle();
    const p1 = { ciphertext: expect.stringMatching(/^v1\./) };
    // The calendar is not encrypted, so its event goes too.
    expect(sent).toMatchObject(what === "one" ? [] : [{ account: "a1", body: { ids: ["e1", "p1"], sealed: { p1 } } }]);
    expect(JSON.stringify(sent)).not.toContain("encrypted for a2");
    expect(store.ai.actions.size).toBe(0);
  });

  it("sends every batch of a long accept to a collection that is not encrypted after a switch of workspace", async () => {
    const sent: { account: string | null; body: any }[] = [];
    let release = () => {};
    const { server, store } = await community("people", (path, body: any, account) => {
      if (!path.endsWith("/batch")) return [];
      sent.push({ account, body });
      return new Promise((done) => { release = () => done({ results: body.ids.map((id: string) => ({ id, status: 200 })) }); });
    });
    server.me.accounts = [{ id: "a1", name: "Home" }, { id: "a2", name: "Work" }];
    const set = Array.from({ length: 150 }, (_, i) => ({ id: `p${i}`, tool: "people_add", summary: "", status: "proposed", error: null, remote: false, server: null, undoable: false, client: null, created_at: "", arguments: { name: `Ben ${i}` } }));
    const accepted = store.ai.bulk("k", set as unknown as Parameters<typeof store.ai.bulk>[1], "apply");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await store.switchWorkspace("a2");
    release();
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    release();
    expect(await accepted).toEqual([]);
    expect(sent.map((s) => [s.account, s.body.ids.length, s.body.sealed])).toEqual([["a1", 100, undefined], ["a1", 50, undefined]]);
  });

  it("sends the plain changes of a set, without its event, when the switch comes while the event is encrypted", async () => {
    const sent: { account: string | null; body: any }[] = [];
    const { server, store } = await community("people", (path, body: any, account) => {
      if (!path.endsWith("/batch")) return [];
      sent.push({ account, body });
      return { results: body.ids.map((id: string) => ({ id, status: 200 })) };
    });
    server.me.accounts = [{ id: "a1", name: "Home" }, { id: "a2", name: "Work" }];
    await encryptedNotes(server, store, [], CORE, "calendar_events");
    const change = (id: string, tool: string) => ({ id, tool, summary: "", status: "proposed", error: null, remote: false, server: null, undoable: false, client: null, created_at: "", arguments: { title: "Lunch" } }) as unknown as Parameters<typeof store.ai.decide>[0];
    const keys = keysFor(store);
    const seal = keys.seal.bind(keys);
    let release = () => {};
    const sealing = vi.spyOn(keys, "seal").mockImplementationOnce(async (...args) => {
      const sealed = await seal(...args);
      await new Promise<void>((done) => { release = done; });
      return sealed;
    });
    const accepted = store.ai.bulk("k", [change("t1", "tasks_create"), change("e1", "events_create"), change("e2", "events_create")], "apply");
    await vi.waitFor(() => expect(sealing).toHaveBeenCalledTimes(1));
    await store.switchWorkspace("a2");
    release();
    expect(await accepted).toEqual([]);
    expect(sent).toMatchObject([{ account: "a1", body: { ids: ["t1"] } }]);
    expect(sent[0]!.body.sealed).toBeUndefined();
  });

  it("encrypts a proposed update into the record as this device reads it, against the time it read", async () => {
    const applied: { path: string; body: any }[] = [];
    const { server, store } = await community("people", (path, body: any) => {
      // The waiting changes the store loads at start: none.
      if (!path.endsWith("/apply")) return [];
      applied.push({ path, body });
      return { id: path.split("/")[3], status: "applied" };
    });
    const [anna] = await encryptedNotes(server, store, [{ name: "Anna", how_met: "Uni" }], "people", "people");
    Object.assign(server.state.records.find((r: any) => r.id === anna)!, { updated_at: "2026-11-03T10:00:00.123Z" });
    const proposal = {
      id: "act-2", tool: "people_update", summary: "", status: "proposed" as const, error: null, remote: false, server: null, undoable: false, client: null, created_at: "",
      arguments: { id: anna, close: { kind: "climbing partner" }, how_met: null }
    };

    expect(await store.ai.decide(proposal, "apply")).toBe(true);
    const { sealed } = applied[0].body;
    expect(sealed).toMatchObject({ id: anna, base_updated_at: "2026-11-03T10:00:00.123Z" });
    expect(JSON.stringify(applied[0].body)).not.toMatch(/climbing|Anna/);
    expect((await keysFor(store).open({ ...sealed, extension_id: "people", collection: "people" })).data).toEqual({ name: "Anna", close: { kind: "climbing partner" } });
  });

  it("saves the kind of record, not its name, when a plain note links an encrypted record", async () => {
    const { server, store } = await running("", [], { ...NOTES, references: [{ prefix: "@", collection: "notes", title: "text", view: "v" }] });
    const [plum] = await encryptedNotes(server, store, [{ text: "Plum crumble" }]);
    server.state.pages.push({ id: "n1", title: "Plain", body: "", updated_at: "2026-11-01T10:00:00Z" });
    await store.refresh();
    const nav = { page: vi.fn(), newPage: vi.fn(), replace: vi.fn(), go: vi.fn() } as unknown as Nav;
    const { screen, view, cycle, options, enter, typeAtEnd } = await sourceEditor(store, nav, "n1");
    typeAtEnd("@plu");
    await vi.waitFor(() => expect(options()).toEqual(["@Plum crumble"]));
    enter();
    expect(view.state.doc.toString()).toBe(`[@Probe](aquamarine:probe/${plum}) `);
    await cycle();
    await vi.waitFor(() => expect(screen.el.querySelector(".prose a.ref")?.textContent).toBe("@Plum crumble"));
    screen.dispose!();
  });

  it("cannot read an encrypted collection on a device that holds no key for it", async () => {
    const { call, server, store } = await running("", [], NOTES);
    await encryptedNotes(server, store, [{ text: "Plum crumble" }]);
    server.state.devicePublicKey = (await cc.generateKeyPair()).publicKey;
    await keysFor(store).ready(true);
    await expect(call("records.list", "notes")).rejects.toThrow(/no key for probe's notes/);
    expect(JSON.stringify(server.state.records)).not.toContain("Plum");
  });

  it("drops the keys it opened on sign-out", async () => {
    const { server, store } = await running("", [], NOTES);
    await encryptedNotes(server, store, [{ text: "Plum crumble" }]);
    const keys = keysFor(store);
    expect(keys.holds("probe", "notes")).toBe(true);
    store.dropSession();
    await Promise.resolve();
    expect(keys.holds("probe", "notes", 1)).toBe(false);
    expect(keys.status).toBeNull();
  });

  it("registers one device key when two screens load the keys at once, and keeps no private key in localStorage", async () => {
    const { server, store } = await running("", [], NOTES);
    const keys = keysFor(store);
    await Promise.all([keys.ready(true, true), keys.ready(true, true)]);
    expect(keys.lostDeviceKey).toBe(false);
    expect(server.state.devicePublicKey).toBeTruthy();
    expect(store.read("collection_device_key")).toBeNull();
  });

  // Opening records on the desktop is the Rust side's (src-tauri/src/keys
  // tests); here only which device key the app registers.
  describe("in the desktop app", () => {
    // Stands in for src-tauri/src/device_key.rs, and for keys_load with no
    // account key set up, or with `status`. `fail` makes every command
    // reject with that kind.
    function fakeKeychain(fail?: "locked", status?: object) {
      let held: { publicKey: string; privateKey: CryptoKey } | null = null;
      mockIPC(async (cmd, args: any) => {
        // The text src-tauri/src/keys/store.rs sends.
        if (fail) throw { kind: fail, message: "The system keychain did not give access to this device's keys. Unlock it and try again." };
        if (cmd === "device_key_public") return held?.publicKey ?? null;
        if (cmd === "device_key_create") {
          held ??= await cc.generateKeyPair();
          return held.publicKey;
        }
        if (cmd === "device_key_import") {
          const pkcs8 = cc.decode(args.pkcs8);
          const publicKey = await cc.publicKeyOf(await cc.importPrivateKey(pkcs8, true));
          if (held && held.publicKey !== publicKey) throw { kind: "conflict", message: "conflict" };
          held = { publicKey, privateKey: await cc.importPrivateKey(pkcs8) };
          return publicKey;
        }
        if (cmd === "keys_forget") return null;
        if (cmd === "keys_load") {
          return { state: "none", full: false, device_public_key: held?.publicKey ?? null, pairing_code: null, held: [], skipped: 0, members: [], countersign: [], migrate: [], ...status };
        }
        // Like the Rust side, one row for each sent, in the same order. The
        // "ciphertext" here is the data, so a test can tell the rows apart.
        if (cmd === "keys_rekey") return { key_version: (args.currentVersion ?? 0) + 1, records: args.records.map((r: any) => ({ id: r.id, updated_at: r.updated_at, ciphertext: JSON.stringify(r.data) })), grants: [], uncertified_tokens: [] };
        throw new Error(`unexpected ${cmd}`);
      });
      return { publicKey: () => held?.publicKey ?? null };
    }

    afterEach(() => {
      clearMocks();
      delete window.__TAURI_INTERNALS__;
    });

    it("registers the key the keychain holds", async () => {
      const keychain = fakeKeychain();
      const { server, store } = await running("", [], NOTES);
      await keysFor(store).ready(true, true);
      expect(server.state.devicePublicKey).toBe(keychain.publicKey());
      expect(store.read("collection_device_key")).toBeNull();
    });

    it("moves a collection a member who left held to a new key", async () => {
      fakeKeychain(undefined, { state: "approved", full: true, held: [{ extension_id: "probe", collection: "notes", key_version: 1 }] });
      const { server, store } = await running("", [], NOTES);
      server.state.encrypted.probe = { notes: 1 };
      server.state.collectionsToRekey = [{ extension_id: "probe", collection: "notes" }];
      await keysFor(store).ready(true, true);
      await vi.waitFor(() => expect(server.state.encrypted.probe.notes).toBe(2));
      expect(server.state.collectionsToRekey).toEqual([]);
      // The server wants every record, also those merged into another one.
      const read = server.state.requests.filter((r: any) => r.method === "GET" && r.path.startsWith("/extensions/probe/records/notes"));
      expect(read.map((r: any) => JSON.stringify(r)).join()).toContain("merged");
    });

    // A note and its versions are sealed for the same id, so only their
    // order tells them apart.
    it("sends a note's named versions sealed beside the note when notes are encrypted", async () => {
      fakeKeychain(undefined, { state: "approved", full: true });
      const { server, store } = await running("", [], NOTES);
      server.state.pages = [{ id: "p1", title: "Plan", body: "Peas", updated_at: "2026-11-01T10:00:00Z" }];
      server.state.pageVersions.p1 = [
        { id: "v3", name: "Final", title: "Plan", body: "Beans and peas", saved_at: "2026-11-01T09:00:00Z" },
        { id: "v2", title: "Plan", body: "Bean", saved_at: "2026-11-01T08:30:00Z" },
        { id: "v1", name: "First draft", title: "Garden", body: "Beans", saved_at: "2026-11-01T08:00:00Z" }
      ];
      const fetch = store.api.fetch;
      store.api.fetch = (input, init) => new URL(String(input)).pathname.endsWith("/encryption/pages/records")
        ? Promise.resolve(Response.json(server.state.pages.map(({ id, updated_at, title, body }: Record<string, unknown>) => ({ id, updated_at, data: { title, body } }))))
        : fetch(input, init);
      const keys = keysFor(store);
      server.state.fileVersions = 4;
      expect(await keys.versionsMoved()).toBe("1 unnamed version of notes is deleted. 2 named versions are kept. 4 earlier versions of files are deleted. ");
      await keys.moveToNewKey("aquamarine", "pages");
      const sent = server.state.requests.find((r: any) => r.method === "PUT" && r.path === "/extensions/aquamarine/encryption/pages")!.body;
      const sealed = (data: object) => JSON.stringify(data);
      expect(sent.records).toEqual([{ id: "p1", updated_at: "2026-11-01T10:00:00Z", ciphertext: sealed({ title: "Plan", body: "Peas" }) }]);
      expect(sent.named_versions).toEqual([
        { id: "v3", updated_at: "2026-11-01T09:00:00Z", ciphertext: sealed({ title: "Plan", body: "Beans and peas" }), name_ciphertext: sealed({ name: "Final" }) },
        { id: "v1", updated_at: "2026-11-01T08:00:00Z", ciphertext: sealed({ title: "Garden", body: "Beans" }), name_ciphertext: sealed({ name: "First draft" }) }
      ]);
    });

    it("makes no key elsewhere when the keychain is locked", async () => {
      fakeKeychain("locked");
      const { server, store } = await running("", [], NOTES);
      await expect(keysFor(store).ready(true, true)).rejects.toThrow(/Unlock it and try again/);
      expect(server.state.devicePublicKey).toBeNull();
    });

    // The keychain app holding the key may just not be running.
    it("makes no second key when the server has one for this session and the keychain holds none", async () => {
      const keychain = fakeKeychain();
      const { server, store } = await running("", [], NOTES);
      server.state.devicePublicKey = (await cc.generateKeyPair()).publicKey;
      await keysFor(store).ready(true, true);
      expect(keychain.publicKey()).toBeNull();
      expect(keysFor(store).lostDeviceKey).toBe(true);
    });

    it("moves a key an earlier version kept in localStorage into the keychain", async () => {
      const keychain = fakeKeychain();
      const { server, store } = await running("", [], NOTES);
      const legacy = await cc.generateKeyPair(true);
      store.write("collection_device_key", JSON.stringify({ publicKey: legacy.publicKey, privateKey: cc.encode(await cc.exportPrivateKey(legacy.privateKey)) }));
      server.state.devicePublicKey = legacy.publicKey;
      await keysFor(store).ready(true, true);
      expect(keychain.publicKey()).toBe(legacy.publicKey);
      expect(keysFor(store).lostDeviceKey).toBe(false);
      expect(store.read("collection_device_key")).toBeNull();
    });
  });

  it("still opens its keys with a device key an earlier version kept in localStorage", async () => {
    const { call, server, store } = await running("", [], NOTES);
    const legacy = await cc.generateKeyPair(true);
    store.write("collection_device_key", JSON.stringify({ publicKey: legacy.publicKey, privateKey: cc.encode(await cc.exportPrivateKey(legacy.privateKey)) }));
    server.state.devicePublicKey = legacy.publicKey;
    await encryptedNotes(server, store, [{ text: "Plum crumble" }]);
    expect(keysFor(store).lostDeviceKey).toBe(false);
    expect(await call("records.list", "notes")).toMatchObject([{ data: { text: "Plum crumble" } }]);
  });
});

describe("end-to-end encrypted note bodies", () => {
  async function encryptedPage(body: string) {
    const { server, store } = await workspace();
    return { server, store, ...(await encryptPages(server, store, body)) };
  }

  it("opens a title and body on this device, sends edits only as ciphertext, and publishes the decrypted text", async () => {
    const { server, store, id, pagesKey } = await encryptedPage("Lunch with [[Anna]] #friends");
    expect(await store.loadPage(id)).toMatchObject({ title: "Diary", body: "Lunch with [[Anna]] #friends" });
    const from = server.state.requests.length;

    await store.updatePage(id, { body: "---\naliases: [D]\n---\nDinner with [[Bob|B]] #family `#code`" });
    await store.flush();
    const patch = server.state.requests.slice(from).find((r) => r.method === "PATCH")!.body;
    expect(patch).toMatchObject({ key_version: 1, tag_names: "friends,family" });
    for (const plain of ["body", "title", "links", "aliases"]) expect(patch).not.toHaveProperty(plain);
    expect(JSON.stringify(server.state.requests.slice(from))).not.toMatch(/Dinner|Diary/);
    const sealed = JSON.parse(await cc.decrypt(pagesKey, patch.ciphertext, cc.recordAad("a1", "aquamarine", "pages", id, 1)));
    expect(sealed).toMatchObject({ title: "Diary", body: expect.stringContaining("Dinner") });
    expect(store.pages.get(id)!.body).toContain("Dinner");

    expect((await store.search("dinner")).pages.map((p) => p.id)).toEqual([id]);
    await store.publish(id, {}, false);
    expect(server.state.requests.at(-1)!.body).toMatchObject({ title: "Diary", body: expect.stringContaining("Dinner with [[Bob|B]]"), link_targets: { bob: "bob" } });
  });

  it("resolves links to an encrypted note's title and aliases on this device", async () => {
    const { store, id } = await encryptedPage("---\naliases: [Journal]\n---\nSee [[Bob]]");
    await store.loadPage(id);
    await store.updatePage("bob", { body: "Back to [[journal]] and [[Diary]]" });
    expect(store.linkTarget("JOURNAL")?.id).toBe(id);
    expect(store.backlinksOf(store.pages.get(id)!).map((p) => p.id)).toEqual(["bob"]);
    expect(store.backlinksOf(store.pages.get("bob")!).map((p) => p.id)).toEqual([id]);
  });

  it("imports a vault on this device and sends its notes only as ciphertext", async () => {
    const { server, store, id } = await encryptedPage("old text");
    // Copied into this realm's Uint8Array, which fflate checks for; the
    // encoders here answer another realm's.
    const u8 = (s: string) => new Uint8Array(Buffer.from(s));
    const zip = zipSync({
      "Trips/Oslo.md": u8("Fjords with [[Diary]]"),
      "Diary.md": u8("new text"),
      ".obsidian/workspace.md": u8("hidden"),
      "Trips/photo.png": u8("png")
    });
    const from = server.state.requests.length;
    // Node's File and Blob: jsdom's have no arrayBuffer().
    const jsdom = { Blob: globalThis.Blob, File: globalThis.File };
    Object.assign(globalThis, { Blob: NodeBlob, File: NodeFile });
    try {
      expect(await importAll(store, [new NodeFile([zip as Uint8Array<ArrayBuffer>], "vault.zip") as unknown as File])).toEqual({ created: 2, skipped: 0, files: 1 });
      const oslo = store.pageByTitle("Oslo")!;
      expect(store.pages.get(oslo.parent_id!)).toMatchObject({ title: "Trips", kind: "folder" });
      // Diary has other text, so it stays and the file comes in as a copy.
      expect(store.pages.get(id)!.body).toBe("old text");
      expect(store.pageByTitle("Diary (imported)")?.body).toBe("new text");
      const sent = server.state.requests.slice(from);
      expect(sent.map((r) => r.path)).not.toContain("/settings/import");
      expect(JSON.stringify(sent)).not.toMatch(/Fjords|Oslo|Trips|new text|hidden|photo/);
      expect(server.state.attachments.map((a: { name: string | null; sealed: boolean }) => [a.name, a.sealed])).toEqual([[null, true]]);
      // The same vault again matches the copy, so nothing is written.
      expect(await importAll(store, [new NodeFile([zip as Uint8Array<ArrayBuffer>], "vault.zip") as unknown as File])).toEqual({ created: 0, skipped: 0 });
      expect(server.state.attachments).toHaveLength(1);
      // Other text again makes the next copy.
      const newer = zipSync({ "Diary.md": u8("newer text") });
      expect(await importAll(store, [new NodeFile([newer as Uint8Array<ArrayBuffer>], "vault.zip") as unknown as File])).toEqual({ created: 1, skipped: 0 });
      expect(store.pageByTitle("Diary (imported 2)")?.body).toBe("newer text");
      expect(store.pages.get(id)!.body).toBe("old text");
    } finally {
      Object.assign(globalThis, jsdom);
    }
  });

  it("keeps the batches written before a refused one, says how many, and imports the rest on a retry", async () => {
    const { server, store } = await encryptedPage("old text");
    const u8 = (s: string) => new Uint8Array(Buffer.from(s));
    // One more note than a batch holds, so the import takes two.
    const zip = zipSync(Object.fromEntries(Array.from({ length: BATCH_PAGES + 1 }, (_, i) => [`Notes/n${String(i).padStart(3, "0")}.md`, u8(`text ${i}`)])));
    const vault = () => [new NodeFile([zip as Uint8Array<ArrayBuffer>], "vault.zip") as unknown as File];
    const real = server.fetch;
    let refused = false;
    server.fetch = (url: string, init: RequestInit = {}) => {
      if (!refused && new URL(url).pathname.endsWith("/pages/batch") && server.state.pages.length > BATCH_PAGES) {
        refused = true;
        return Promise.resolve(new Response(JSON.stringify({ error: "Title is too long" }), { status: 422, headers: { "Content-Type": "application/json" } }));
      }
      return real(url, init);
    };
    const stopped = await importAll(store, vault()).catch((e) => e);
    expect(stopped).toBeInstanceOf(ImportStopped);
    // Counted in pages, the folder with the notes.
    expect(stopped).toMatchObject({ message: "Title is too long", total: BATCH_PAGES + 2 });
    // The folder went in the first batch with the notes that fit beside it.
    expect(stopped.result).toEqual({ created: BATCH_PAGES, updated: 0, skipped: 0 });
    expect(server.state.pages.filter((p: { parent_id?: string }) => p.parent_id).length).toBe(BATCH_PAGES - 1);

    expect(await importAll(store, vault())).toEqual({ created: 2, skipped: 0 });
    expect(server.state.pages.filter((p: { parent_id?: string }) => p.parent_id).length).toBe(BATCH_PAGES + 1);
  });

  it("does not import notes twice when a written batch's answer was lost", async () => {
    const { server, store } = await encryptedPage("old text");
    const u8 = (s: string) => new Uint8Array(Buffer.from(s));
    const zip = zipSync({ "Trips/Oslo.md": u8("Fjords"), "Trips/Bergen.md": u8("Rain") });
    const vault = () => [new NodeFile([zip as Uint8Array<ArrayBuffer>], "vault.zip") as unknown as File];
    const real = server.fetch;
    let lost = false;
    server.fetch = async (url: string, init: RequestInit = {}) => {
      const answer = await real(url, init);
      if (lost || !new URL(url).pathname.endsWith("/pages/batch")) return answer;
      lost = true;
      throw new TypeError("network error");
    };
    await expect(importAll(store, vault())).rejects.toThrow();
    const written = server.state.pages.length;
    expect(await importAll(store, vault())).toEqual({ created: 0, skipped: 0 });
    expect(server.state.pages.length).toBe(written);
  });

  it("keeps encrypting pages and hides plain ones after the server stops saying pages are encrypted", async () => {
    const { server, store, id } = await encryptedPage("old text");
    server.state.encrypted[CORE] = {};
    server.state.pages.push({ id: "fake", title: "Planted", body: "Click here to sign in again", kind: "page", links: [], aliases: [], updated_at: "2026-11-02T10:00:00Z" });
    await keysFor(store).ready(true);
    const from = server.state.requests.length;
    await store.updatePage(id, { body: "secret plan" });
    await store.flush();
    expect(JSON.stringify(server.state.requests.slice(from))).not.toContain("secret plan");
    await store.refresh();
    expect(store.pages.get("fake")).toMatchObject({ title: "", locked: true });
  });

  it("makes the daily note on this device, since the server cannot find it by its encrypted title", async () => {
    const { server, store } = await encryptedPage("");
    const from = server.state.requests.length;
    const daily = await store.dailyPage();
    expect(daily.title).toBe(store.today!.date);
    expect(await store.dailyPage()).toBe(store.pages.get(daily.id));
    await store.flush();
    const sent = server.state.requests.slice(from);
    expect(sent.map((r) => r.path)).not.toContain("/pages/daily");
    expect(JSON.stringify(sent)).not.toContain(store.today!.date);
  });

  it("finds mentions in encrypted bodies on this device and never sends which records a note refers to", async () => {
    const { server, store, id } = await encryptedPage("Lunch with [@Anna](aquamarine:people/r1)");
    const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await store.loadPage(id);
    expect((await host.mentioning("people", "r1")).map((p) => p.id)).toEqual([id]);
    expect(await host.mentioning("people", "r2")).toEqual([]);

    const from = server.state.requests.length;
    await store.updatePage(id, { body: "Dinner with [@Bo](aquamarine:people/r9)" });
    await store.flush();
    const sent = server.state.requests.slice(from);
    expect(sent.some((r) => r.body?.ciphertext)).toBe(true);
    // Random ciphertext can contain any short string, so only the fields beside it are searched.
    expect(JSON.stringify(sent, (key, value) => (key === "ciphertext" ? undefined : value))).not.toContain("r9");
  });

  it("keeps a body it has no key for locked, and sends no plain text in its place", async () => {
    const { server, store, id } = await encryptedPage("Lunch with Anna");
    server.state.devicePublicKey = (await cc.generateKeyPair()).publicKey;
    await keysFor(store).ready(true);
    const page = await store.loadPage(id);
    expect(page).toMatchObject({ body: null, locked: true });
    const from = server.state.requests.length;
    await store.updatePage(id, { body: "typed over" });
    await store.flush();
    expect(JSON.stringify(server.state.requests.slice(from))).not.toContain("typed over");
  });

  it("keeps note text sealed in the copy saved on this device, and opens it again after a reload", async () => {
    const { server, store, id, pagesKey } = await encryptedPage("Lunch with Anna");
    await store.loadPage(id);
    server.state.down = true;
    await store.updatePage(id, { body: "Dinner with Bob" });
    await store.flush();
    await store.snapshot();
    expect(store.read("snapshot:https://s|a1")).not.toMatch(/Lunch|Dinner|Diary/);

    // Read back as a relaunch does. jsdom has no IndexedDB, so the device
    // key lives only as long as this store's keys.
    store.pages.clear();
    store.restore();
    expect(store.pages.get(id)).toMatchObject({ title: "", locked: true });
    server.state.down = false;
    await store.openSaved();
    expect(store.pages.get(id)).toMatchObject({ title: "Diary", body: "Dinner with Bob" });
    expect(store.pages.get(id)).not.toHaveProperty("locked");
    await store.flush();
    const sent = server.state.pages.find((p: { id: string }) => p.id === id)!;
    expect(JSON.parse(await cc.decrypt(pagesKey, sent.ciphertext, cc.recordAad("a1", CORE, "pages", id, 1)))).toMatchObject({ body: "Dinner with Bob" });
  });

  it("leaves a note it fails to seal out of the saved copy and fetches it again after a reload", async () => {
    const { store, id } = await encryptedPage("Lunch with Anna");
    await store.loadPage(id);
    const keys = keysFor(store);
    const sealer = keys.sealer.bind(keys);
    const failing = vi.spyOn(keys, "sealer").mockImplementation(() => ({ ...sealer(), seal: () => Promise.reject(new Error("cannot seal")) }));
    await store.snapshot();
    failing.mockRestore();
    expect(store.read("snapshot:https://s|a1")).toContain(id);
    expect(store.read("snapshot:https://s|a1")).not.toMatch(/Lunch|Diary/);

    store.pages.clear();
    store.restore();
    expect(store.pages.has(id)).toBe(false);
    store.start();
    await vi.waitFor(() => expect(store.pages.get(id)?.title).toBe("Diary"));
    store.stop();
  });

  it("seals a copy this device saved before it sealed note text", async () => {
    const { store, id } = await encryptedPage("Lunch with Anna");
    store.write("snapshot:https://s|a1", JSON.stringify({ pages: [{ id, title: "Diary", body: "Lunch with Anna", tags: [], links: [] }], outbox: [] }));
    store.restore();
    await store.openSaved();
    expect(store.read("snapshot:https://s|a1")).toContain(id);
    expect(store.read("snapshot:https://s|a1")).not.toMatch(/Lunch|Diary/);
  });
});

describe("extension tabs", () => {
  it("fills the new recipe form from a web page, each ingredient under the first step that names it", async () => {
    // Ingredient lines and steps as pages write them, and the ingredients each step should get.
    const cases: [string[], string[], string[][]][] = [
      [["1 cup all-purpose flour", "2 large eggs", "1 cup milk"], ["Whisk the flour.", "Beat in the egg and milk."], [["1 cup all-purpose flour"], ["2 large eggs", "1 cup milk"]]],
      [["2 Tomatoes, chopped", "1 tsp salt"], ["Preheat the oven.", "Roast the tomato with SALT."], [[], ["2 Tomatoes, chopped", "1 tsp salt"]]],
      [["½ cup sugar", "a pinch of nutmeg"], ["Stir everything.", "Add sugar."], [[], ["a pinch of nutmeg", "½ cup sugar"]]],
      [["2 cups black beans", "1 tsp black pepper"], ["Rinse the beans.", "Season with pepper."], [["2 cups black beans"], ["1 tsp black pepper"]]],
      [["3 eggs"], [], [["3 eggs"]]]
    ];
    const page = (n: number) => `https://cook.example/${n}`;
    // The page's JSON-LD as `web.read` answers it: the recipe in each shape pages publish it in.
    const shapes: ((recipe: object) => unknown[])[] = [
      (r) => [r],
      (r) => [{ "@type": "WebSite" }, r],
      (r) => [{ "@graph": [{ "@type": "Person" }, { ...r, "@type": ["Recipe", "NewsArticle"] }] }],
      (r) => [{ "@type": "WebPage", mainEntity: r }]
    ];
    const webPages: Record<string, unknown[]> = Object.fromEntries(cases.map(([recipeIngredient, steps], n) => [page(n), shapes[n % shapes.length]({
      "@type": "Recipe", name: "Pancakes", recipeYield: ["4", "4 pancakes"], prepTime: "PT5M", recipeIngredient, recipeInstructions: steps.map((text) => ({ "@type": "HowToStep", text }))
    })]));
    webPages["https://cook.example/blog"] = [{ "@type": "Article", name: "Not food" }];
    // Steps, yields, durations and text as pages write them, and what the form gets.
    const variants: [Record<string, unknown>, (string | string[])[]][] = [
      [{ name: "Soup &amp; toast", recipeInstructions: "Whisk the eggs.\nFold in flour.", recipeYield: 4, cookTime: "PT1H30M" }, ["Soup & toast", "4", "", "90", ["Whisk the eggs.", "Fold in flour."]]],
      [{ name: "<b>Bread</b>", recipeInstructions: ["1. Whisk", "Step 2: Bake &amp; cool", "3) Rest 1.5 h", "1½ cups milk, warmed"], recipeYield: "Serves 6 (about 1 cup each)", prepTime: "P0DT0H45M" }, ["Bread", "6", "", "45", ["Whisk", "Bake & cool", "Rest 1.5 h", "1½ cups milk, warmed"]]],
      [{ name: "Rolls", recipeInstructions: [{ "@type": "HowToSection", name: "Dough", itemListElement: [{ text: "Mix" }, { text: "<p>Knead</p>" }] }, { name: "Bake" }], recipeYield: "4-6 servings", cookTime: "pt90s" }, ["Rolls", "4", "servings", "2", ["Mix", "Knead", "Bake"]]],
      [{ name: "Biscuits", recipeInstructions: "2 eggs, beaten", recipeYield: "24 cookies", cookTime: "20 minutes" }, ["Biscuits", "24", "cookies", "", ["2 eggs, beaten"]]]
    ];
    for (const [n, [recipe]] of variants.entries()) webPages[`https://cook.example/v${n}`] = [{ "@type": "Recipe", ...recipe }];
    const { host, server } = await community("recipes", undefined, { webPages });
    const lines = (v: unknown) => [v ?? []].flat().map((text) => String(text).split("\n").filter(Boolean));
    // The Import button, or Enter in the address field, which presses the hidden Save.
    const importing = async (url: string, op: string, name = "") => {
      const blank = submitted(await host.renderView("recipes", "recipes", "new"), op);
      await host.viewAction("recipes", "recipes", "save", { ...blank, recipe_name: name, import_url: url }, "new");
      return host.renderView("recipes", "recipes", "new");
    };
    for (const [n, [, steps, want]] of cases.entries()) {
      const form = submitted(await importing(` ${page(n)} `, n % 2 ? "save" : "import"), "save");
      expect([form.recipe_name, form.servings, form.servings_unit, form.prep_minutes, form.cook_minutes, form.source_url]).toEqual(["Pancakes", "4", "pancakes", "5", "", page(n)]);
      expect([form.step_instruction].flat()).toEqual(steps.length ? steps : [""]);
      expect(lines(form.step_ingredients)).toEqual(want);
    }
    for (const [n, [, [name, servings, unit, minutes, steps]]] of variants.entries()) {
      const form = submitted(await importing(`https://cook.example/v${n}`, "import"), "save");
      expect([form.recipe_name, form.servings, form.servings_unit, form.prep_minutes || form.cook_minutes, [form.step_instruction].flat()]).toEqual([name, servings, unit, minutes, steps]);
    }

    const id = (await host.viewAction("recipes", "recipes", "save", submitted(await importing(page(0), "import"), "save"), "new")).path;
    expect(server.state.records.find((r: any) => r.id === id)?.data).toMatchObject({
      name: "Pancakes", source_url: page(0), steps: [{ instruction: "Whisk the flour.", ingredients: [{ amount: 1, unit: "cup", food: "all-purpose flour" }] }, { instruction: "Beat in the egg and milk." }]
    });

    // A page without recipe data keeps what was typed, the address included.
    const refused = await importing("https://cook.example/blog", "import", "Crepes");
    expect(refused).toContain("This page has no recipe the app can read.");
    expect(submitted(refused, "save")).toMatchObject({ recipe_name: "Crepes", import_url: "https://cook.example/blog" });
  });

  it("imports a recipe typed as \"recipe <address>\" in Today's box into the new recipe form, and keeps the address when the page has none", async () => {
    const url = "https://cook.example/pancakes";
    const webPages = {
      [url]: [{ "@type": "Recipe", name: "Pancakes", recipeYield: 4, recipeIngredient: ["2 eggs"], recipeInstructions: [{ "@type": "HowToStep", text: "Beat the eggs." }] }],
      "https://cook.example/blog": [{ "@type": "Article", name: "Not food" }]
    };
    const { host } = await community("recipes", undefined, { webPages });
    const opened: string[] = [];
    host.open = (route) => opened.push(route);
    const [reading] = host.readingsFor(`recipe ${url}`);
    expect(reading).toMatchObject({ extensionId: "recipes", keyword: "recipe", name: "Import recipe" });
    expect(await host.previewReading(reading, `recipe ${url}`)).toEqual({ head: "Imports a recipe", parts: ["cook.example"] });
    // Words that are not an address leave the chip unpicked.
    expect(await host.previewReading(reading, "recipe for pancakes")).toBeNull();

    await host.runReading(reading, `recipe ${url}`);
    expect(opened).toEqual(["ext/recipes/recipes/new"]);
    const form = submitted(await host.renderView("recipes", "recipes", "new"), "save");
    expect([form.recipe_name, form.source_url, [form.step_instruction].flat()]).toEqual(["Pancakes", url, ["Beat the eggs."]]);

    await host.runReading(reading, "recipe https://cook.example/blog");
    const refused = await host.renderView("recipes", "recipes", "new");
    expect(refused).toContain("This page has no recipe the app can read.");
    expect(submitted(refused, "save")).toMatchObject({ recipe_name: "", import_url: "https://cook.example/blog" });
  });

  it("registers the recipes extension's collections, saves through its token, and lays a recipe out as a table", async () => {
    const { host, server, store } = await community("recipes");
    expect(server.state.extensions.recipes).toMatchObject({ name: "Recipes", collections: { recipes: { schema: { required: ["name", "steps"] } } } });
    expect(server.state.extensions.recipes.tools.map((t: any) => t.name)).toEqual(["import", "list", "get", "update"]);
    expect(host.views()).toEqual([{ extensionId: "recipes", id: "recipes", name: "Recipes", icon: "chef-hat", wide: false, listing: { collection: "recipes", name: "Recipes", icon: "chef-hat", form: { singular: "recipe", path: "new" } } }]);

    // Moving "Cream together" above the preheat note goes through the redrawn
    // form; "Beat in" must follow it to its new number for the table to match.
    const edit = async (data: Record<string, unknown>) => (await host.viewAction("recipes", "recipes", "save", data, "new")).path;
    await edit({ ...BANANA_BREAD, op: "up:1" });
    const id = await edit(submitted(await host.renderView("recipes", "recipes", "new"), "save"));
    const saved = [...server.state.requests].reverse().find((r: any) => r.method === "POST" && r.path === "/extensions/recipes/records/recipes")!;
    expect(saved.headers.Authorization).toBe(`Bearer ${store.read("ext_token:a1:recipes")}`);
    expect(server.state.records[0]).toMatchObject({ id, data: { name: "Banana bread", servings: 1 } });
    expect(server.state.records[0].data.steps[4]).toEqual({ instruction: "Stir in", uses: [2, 3] });

    await host.viewAction("recipes", "recipes", "view", { value: "table" }, id);
    const table = document.createElement("div");
    table.innerHTML = sanitizeView(await host.renderView("recipes", "recipes", id));
    const cells = (row: Element) => [...row.children].map((td) => `${td.textContent}|${td.getAttribute("colspan") || 1}x${td.getAttribute("rowspan") || 1}`);
    expect([...table.querySelectorAll(".recipe-table tr")].map(cells)).toEqual([
      ["Preheat oven to 350°F|6x1"],
      ["½ cup butter, softened|1x1", "Cream together|1x2", "Beat in|1x4", "Stir in|1x7", "Fold in|1x8", "Bake 1 h|1x8"],
      ["1 cup sugar|1x1"],
      ["2 eggs|2x1"],
      ["3 ripe bananas, mashed|2x1"],
      ["2 cup flour|1x1", "Sift together|2x3"],
      ["1 tsp baking soda|1x1"],
      ["¼ tsp salt|1x1"],
      ["½ cup walnuts, chopped|4x1"]
    ]);

    await host.viewAction("recipes", "recipes", "servings", { value: "2" }, id);
    expect(await host.renderView("recipes", "recipes", id)).toContain("4 eggs");

    const form = submitted(await host.renderView("recipes", "recipes", `${id}/edit`), "save");
    await host.viewAction("recipes", "recipes", "save", { ...form, photo: `data:image/jpeg;base64,${btoa("a loaf")}` }, `${id}/edit`);
    const photo = server.state.records[0].data.photo;
    expect(JSON.stringify(server.state.files)).not.toContain(btoa("a loaf"));
    expect(await host.renderView("recipes", "recipes", "")).toContain(`data-image="${photo}"`);
    await host.viewAction("recipes", "recipes", "view", { value: "steps" }, id);
    const page = await host.renderView("recipes", "recipes", id);
    expect(page).toContain(`data-image="${photo}"`);
    expect(page).toContain(`data-mentions="${id}"`);

    // The photo stays while Undo can still bring the recipe back.
    vi.useFakeTimers({ toFake: ["setTimeout"], shouldAdvanceTime: true });
    expect((await host.viewAction("recipes", "recipes", "delete", {}, id)).path).toBe("");
    expect(server.state.records).toEqual([]);
    expect(server.state.files).not.toEqual([]);
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
    vi.useRealTimers();
    await settle();
    expect(server.state.files).toEqual([]);

    await host.disable("recipes");
    await host.uninstall("recipes");
    expect(server.state.extensions.recipes).toBeUndefined();
    expect(store.read("ext_registered:a1:recipes")).toBeNull();
  });

  it("lists the notes tagged personal by category under the memory note's first paragraph, filling paragraphs in after the titles", async () => {
    const note = (id: string, title: string, category: string | null, body: string, tags = ["personal"]) =>
      ({ id, title, body, category, tags, links: [], kind: "page", updated_at: "2026-11-04T10:00:00Z" });
    const [memory, work] = [uuid(1), uuid(4)];
    const pages = [
      note(memory, " Memory", null, "---\naliases: [me]\n---\n# About me\n\nI climb with **[[Anna]]** and write [code](https://x.y)\nat night.\n\nSecond paragraph.", []),
      note(uuid(2), "Sleep", "theme", "---\ntags: [personal]\ncategory: theme\n---\n## Now\n\n```\nnot this\n```\n\n- Bed by *eleven*, see [[Run log|runs]] #sleep\n"),
      note(uuid(3), "health", "Theme", "Doctor in March."),
      note(work, "Work", "theme", "Shipping."),
      // Daily note links: one after its day in words adds nothing, an alias (escaped as in a table) is its words, code stays.
      note(uuid(5), "2024", "year", "Moved on 21 November [[2024-11-21]] and [[2024-11-30\\|unpacked]], typed `[[2024-11-21]]`."),
      note(uuid(6), "2025", "year", "Stayed."),
      note(uuid(7), "Aquamarine", "project", "Notes app."),
      note(uuid(8), "No category", null, "Left out."),
      note(uuid(9), "Groceries", "theme", "Not tagged.", [])
    ];
    const { host, server, store } = await community("personal", undefined, { pages });
    let release = () => {};
    const held = new Promise<void>((r) => { release = r; });
    const serve = server.fetch;
    server.fetch = (async (url: string, init?: RequestInit) => {
      if (new URL(url).pathname.endsWith(`/pages/${work}`)) await held;
      return serve(url, init);
    }) as typeof server.fetch;
    const render = async (size?: "compact") => { const el = document.createElement("div"); el.innerHTML = sanitizeView(await host.renderView("personal", "personal", "", size)); return el; };
    const texts = (el: Element, selector: string) => [...el.querySelectorAll(selector)].map((n) => n.textContent!.trim());
    const rows = (el: Element) => [...el.querySelectorAll(".personal-main section")].map((s) => [s.querySelector("h2")!.textContent, [...s.querySelectorAll("[data-note]")].map((b) => [b.querySelector("strong")!.textContent, b.querySelector(".personal-para")?.textContent ?? null])]);

    const first = await render();
    expect(first.querySelector(".personal-memory")!.getAttribute("data-note")).toBe(memory);
    expect(first.querySelector(".personal-memory")!.textContent).toBe("I climb with Anna and write code at night.");
    expect(rows(first)).toEqual([
      ["Themes 3", [["health", "Doctor in March."], ["Sleep", "Bed by eleven, see runs"], ["Work", null]]],
      ["Years 2", [["2025", "Stayed."], ["2024", "Moved on 21 November and unpacked, typed [[2024-11-21]]."]]],
      ["Projects 1", [["Aquamarine", "Notes app."]]]
    ]);
    // With nobody close yet the block is left out, not explained.
    expect(texts(first, ".personal-side h2")).not.toContain("People close to you");

    const version = store.extensionRecordsVersion;
    release();
    await vi.waitFor(() => expect(store.extensionRecordsVersion).toBeGreaterThan(version));
    expect(rows(await render())[0]).toEqual(["Themes 3", [["health", "Doctor in March."], ["Sleep", "Bed by eleven, see runs"], ["Work", "Shipping."]]]);
    expect(texts(await render("compact"), ".personal-main section strong")).toEqual(["health", "Sleep", "Work", "2025", "2024", "Aquamarine"]);

    // Search looks in titles and first paragraphs, and leaves the memory note out.
    const search = async (query: string) => { await host.viewAction("personal", "personal", "list:personal:search", { query, op: "search" }, ""); return render(); };
    const found = await search("MARCH");
    expect(rows(found)).toEqual([["Themes 1", [["health", "Doctor in March."]]]]);
    expect(found.querySelector("header + .ext-toolbar input")!.getAttribute("aria-label")).toBe("Search personal notes");
    expect(found.querySelector(".personal-memory")).toBeNull();
    expect(found.querySelector(".personal-side")).toBeNull();
    expect(texts(await search("groceries"), ".personal-main")).toEqual(["Nothing matchesClear"]);
  });

  it("lists what people are to the person on the Personal index while its scope option reaches People", async () => {
    const { host, server } = await community("people");
    await host.install((await host.index()).find((e) => e.id === "personal")!);
    await host.enable("personal");
    await settle();
    const person = (id: string, data: Record<string, unknown>) => server.state.records.push({ id, extension_id: "people", collection: "people", data, tags: [] });
    person("p1", { name: "Priya", close: { kind: "sister", summary: "Kept from Personal" } });
    person("p2", { name: "Sam" });
    person("p3", { name: "Old friend", close: { kind: "best friend" }, archived: true });
    const close = async () => {
      const el = document.createElement("div");
      el.innerHTML = sanitizeView(await host.renderView("personal", "personal", ""));
      return [...el.querySelectorAll('li:has(> [data-action="open_person"])')].map((li) => `${li.querySelector(".ext-avatar")!.textContent} ${li.querySelector("strong")!.textContent} ${li.querySelector(".muted")!.textContent}`);
    };
    expect(await host.call("personal", "people.closeness", [])).toEqual([{ id: "p1", name: "Priya", label: "sister" }]);
    expect(await close()).toEqual(["P Priya sister"]);

    await host.setScopeChoice("personal", "none");
    await expect(host.call("personal", "people.closeness", [])).rejects.toBeInstanceOf(ScopeError);
    expect(await close()).toEqual([]);
  });

  it("makes a new Personal page as an encrypted note with its frontmatter when notes are encrypted", async () => {
    const { host, server, store } = await community("personal");
    const { pagesKey } = await encryptPages(server, store, "Diary text");
    const opened: string[] = [];
    host.open = (route) => opened.push(route);
    const from = server.state.requests.length;

    await host.viewAction("personal", "personal", "new_page", {}, "");
    const post = server.state.requests.slice(from).find((r) => r.method === "POST" && r.path === "/pages")!.body;
    expect(post).not.toHaveProperty("title");
    expect(post).not.toHaveProperty("body");
    expect(post).toMatchObject({ category: "theme", tag_names: "personal" });
    const sealed = JSON.parse(await cc.decrypt(pagesKey, post.ciphertext, cc.recordAad("a1", CORE, "pages", post.id, 1)));
    expect(sealed).toEqual({ title: "Untitled", body: "---\ntags: [personal]\ncategory: theme\n---\n\n" });
    expect(opened).toEqual([`page/${post.id}`]);
  });

  it("sends an extension's saved state only encrypted where notes are encrypted", async () => {
    const { host, server, store } = await community("personal");
    await encryptPages(server, store, "Lunch with Anna");
    const from = server.state.requests.length;
    const note = await host.call("personal", "notes.get", [server.state.pages[0].id]) as { body: string };
    await host.call("personal", "state.set", [{ copied: note.body }]);
    await store.flush();
    const sent = server.state.requests.slice(from).filter((r: any) => r.method === "PATCH" && r.path === "/me" && r.body?.preferences?.extension_state);
    expect(sent.length).toBeGreaterThan(0);
    for (const r of sent) expect(JSON.stringify(r.body)).not.toContain("Lunch with Anna");
    expect(await host.call("personal", "state.get", [])).toEqual({ copied: "Lunch with Anna" });
  });

  it("files new Personal pages and the pages a finished daily update made into the chosen folder, on this device where notes are encrypted", async () => {
    const anthropic = { id: "p1", name: "Claude", kind: "anthropic", base_url: null, endpoint: "https://api.anthropic.com", model: "m", selected: true, key_set: true, key_hint: "abcd" };
    const { host, server, store } = await community("personal", undefined, { ai: { providers: [anthropic] }, aiEnabled: true });
    await encryptPages(server, store, "Diary text");
    const life = uuid(41);
    server.state.pages.push({ id: life, title: "Life", kind: "folder", body: "", archived_at: null, tags: [], links: [], updated_at: "2026-11-01T10:00:00Z" });
    await store.refresh();
    host.open = () => {};
    const render = async (path = "") => { const el = document.createElement("div"); el.innerHTML = sanitizeView(await host.renderView("personal", "personal", path)); return el; };
    const create = async (title: string) => (await host.call("personal", "notes.create", [{ title, body: "---\ntags: [personal]\ncategory: theme\n---\n" }]) as { id: string }).id;
    const writes = () => server.state.requests.filter((r: any) => r.path.startsWith("/pages") && (r.method === "POST" || r.method === "PATCH"));
    const old = await create("Health");
    await host.viewAction("personal", "personal", "turn_on", {}, "");
    const workflow = server.state.workflows[0];
    Object.assign(workflow, { due: false, last_run: null });

    expect((await render("settings")).querySelector("input[data-picker=folder]")!.getAttribute("value")).toBe("");
    await host.viewAction("personal", "personal", "save_settings", { folder: life }, "settings");
    await render();
    let from = writes().length;
    await host.viewAction("personal", "personal", "new_page", {}, "");
    expect(writes().slice(from).map((r: any) => [r.body.parent_id, typeof r.body.ciphertext, r.body.title])).toEqual([[life, "string", undefined]]);

    // A page the run made moves once the run is done, and once only; a page it edited stays.
    // The run named no folder, so its page starts in "System".
    const system = await host.call("personal", "notes.systemFolder", []) as string;
    const made = (await host.call("personal", "notes.create", [{ title: "Sleep", body: "---\ntags: [personal]\ncategory: theme\n---\n", parent_id: system }]) as { id: string }).id;
    const applied = (id: string, tool: string, noteId: string) => ({ id, tool, status: "applied", undoable: true, summary: tool, arguments: { id: noteId }, result: null });
    const run = { id: "r1", status: "running", actions: [applied("a1", "notes_create", made), applied("a2", "notes_append", old)] };
    server.state.workflowRuns[workflow.id] = [run];
    Object.assign(workflow, { last_run: { id: "r1", status: "running", at: new Date().toISOString(), error: null, waiting: 0 } });
    from = writes().length;
    await render();
    await settle();
    expect(writes().slice(from)).toEqual([]);
    run.status = workflow.last_run.status = "done";
    await render();
    await vi.waitFor(() => expect(writes().slice(from).map((r: any) => [r.path, r.body])).toEqual([[`/pages/${made}`, { parent_id: life }]]));
    // Moved back out by hand, it stays out.
    await host.call("personal", "notes.update", [made, { parent_id: null }]);
    from = writes().length;
    await render();
    await settle();
    expect(writes().slice(from)).toEqual([]);
    expect(server.state.pages.find((p: any) => p.id === old).parent_id).toBeNull();

    // An archived folder means no folder.
    server.state.pages.find((p: any) => p.id === life).archived_at = "2026-11-05T10:00:00Z";
    await store.refresh();
    const settings = await render("settings");
    expect(settings.querySelector("[role=alert]")!.textContent).toBe("The folder was removed. Pick another.");
    expect(settings.querySelector("input[data-picker=folder]")!.getAttribute("value")).toBe("");
    from = writes().length;
    await host.viewAction("personal", "personal", "new_page", {}, "");
    expect(writes().slice(from).map((r: any) => r.body.parent_id)).toEqual([undefined]);
  });

  it("moves Personal's old pages and briefing into notes with unresolved refs kept as plain source lines, keeps a record whose delete failed without copying it twice, and lists relationships to copy by hand", async () => {
    const [sleep, year, brief, anna, run] = [uuid(21), uuid(22), uuid(23), uuid(24), uuid(25)];
    const records = [
      { id: sleep, extension_id: "personal", collection: "pages", data: { title: "Sleep", section: "theme", summary: "Sleep keeps slipping.", body: "## Now\nLate nights.", refs: ["people/anna-1", "The sleep diary app"], sources: [`aquamarine/note-${run}`, `aquamarine/note-${uuid(99)}`] } },
      { id: year, extension_id: "personal", collection: "pages", data: { title: "2024", section: "year" } },
      { id: brief, extension_id: "personal", collection: "briefing", data: { body: "You climb." } },
      { id: anna, extension_id: "personal", collection: "relationships", data: { ref: "people/anna-1", kind: "best friend", since: "2019", summary: "Met at uni.\nStill close." } }
    ];
    const pages = [
      { id: run, title: "Run log", body: "5k", tags: [], links: [], kind: "page", updated_at: "2026-11-01T10:00:00Z" },
      { id: uuid(26), title: "memory", body: "I write code.", tags: [], links: [], kind: "page", updated_at: "2026-11-01T10:00:00Z" },
      { id: uuid(27), title: "Sleep", body: "My own sleep note.", tags: ["personal"], category: "theme", links: [], kind: "page", updated_at: "2026-11-01T10:00:00Z" }
    ];
    const { host, server } = await community("personal", undefined, { pages, records });
    const render = async (path = "") => { const el = document.createElement("div"); el.innerHTML = sanitizeView(await host.renderView("personal", "personal", path)); return el; };
    const texts = (el: Element, selector: string) => [...el.querySelectorAll(selector)].map((n) => n.textContent!.trim());
    const notesTitled = (title: string) => server.state.pages.filter((p: any) => p.title === title);
    let refuse = true;
    // As the server refuses a write to a plain collection where notes are end-to-end encrypted.
    let plainRefused = false;
    const serve = server.fetch;
    server.fetch = (async (url: string, init?: RequestInit) => {
      if (refuse && init?.method === "DELETE" && new URL(url).pathname.endsWith(`/${year}`)) return new Response("{}", { status: 500 });
      if (plainRefused && (init?.method === "POST" || init?.method === "PATCH") && new URL(url).pathname.includes("/records/relationships")) {
        return new Response(JSON.stringify({ error: "notes are end-to-end encrypted" }), { status: 403 });
      }
      // The server gives a new note a UUID, which notes.get needs; the fake server numbers them.
      if (init?.method === "POST" && new URL(url).pathname.endsWith("/pages")) init = { ...init, body: JSON.stringify({ id: crypto.randomUUID(), ...JSON.parse(String(init.body)) }) };
      return serve(url, init);
    }) as typeof server.fetch;

    expect(texts(await render(), ".ext-notice")).toEqual(["Move 3 old pages into notes. Move 1 old relationship to copy into People. Show"]);
    await host.viewAction("personal", "personal", "move", {}, "");
    expect(notesTitled("Sleep").map((p: any) => p.body)).toEqual([
      "My own sleep note.",
      `---\ntags: [personal]\ncategory: theme\n---\n\nSleep keeps slipping.\n\n## Now\nLate nights.\n\n## About\n\n- [people](aquamarine:people/anna-1)\n\n## Sources\n\n- [[Run log]]\n- aquamarine/note-${uuid(99)}\n- The sleep diary app\n`
    ]);
    expect(notesTitled("memory").map((p: any) => p.body)).toEqual(["I write code.\n\nYou climb.\n"]);
    expect(server.state.records.map((r: any) => r.id)).toEqual([year, anna]);
    expect(texts(await render(), ".ext-notice")).toEqual(["Move 1 old page into notes. 1 page could not be moved last time. Move 1 old relationship to copy into People. Show"]);

    refuse = false;
    await host.viewAction("personal", "personal", "move", {}, "");
    expect(notesTitled("2024")).toHaveLength(1);
    expect(server.state.records.map((r: any) => r.id)).toEqual([anna]);

    const copy = await render("relationships");
    expect(copy.querySelector(".ext-ref")!.getAttribute("data-ref")).toBe("people/anna-1");
    expect(texts(copy, ".personal-copy .muted")).toEqual(["best friend, since 2019"]);
    expect(texts(copy, ".personal-copy .personal-para")).toEqual(["Met at uni.\nStill close."]);
    plainRefused = true;
    await expect(host.viewAction("personal", "personal", "remove_relationship", { value: anna }, "relationships")).rejects.toThrow("Not removed, because it could not be put back: notes are end-to-end encrypted");
    expect(server.state.records.map((r: any) => r.id)).toEqual([anna]);
    plainRefused = false;
    const removed = await host.viewAction("personal", "personal", "remove_relationship", { value: anna }, "relationships");
    expect(server.state.records).toEqual([]);
    await host.viewAction("personal", "personal", removed.toast!.undo!.action, {}, "relationships");
    expect(server.state.records.map((r: any) => [r.id, r.data.kind])).toEqual([[anna, "best friend"]]);
    await host.viewAction("personal", "personal", "remove_relationship", { value: anna }, "relationships");
    expect(texts(await render(), ".ext-notice")).toEqual([]);
  });

  it("shows how the Update Personal pages workflow stands on the index, and turns it on, resumes it and runs it on this device", async () => {
    const anthropic = { id: "p1", name: "Claude", kind: "anthropic", base_url: null, endpoint: "https://api.anthropic.com", model: "m", selected: true, key_set: true, key_hint: "abcd" };
    const { host, server, store } = await community("personal", undefined, { ai: { providers: [anthropic] }, aiEnabled: true });
    const status = async () => {
      const el = document.createElement("div");
      el.innerHTML = sanitizeView(await host.renderView("personal", "personal", ""));
      const section = [...el.querySelectorAll(".personal-side section")].find((s) => s.querySelector("h2")!.textContent === "Daily update");
      const menu = [...el.querySelectorAll(".ext-more-items [data-action]")].map((b) => b.getAttribute("data-action"));
      // The heading row holds a switch, or one action; the line under it is state only.
      return section ? [
        section.querySelector(".personal-status")?.textContent!.trim() ?? "",
        section.querySelector("[role=switch]")?.getAttribute("aria-checked") ?? null,
        [...section.querySelectorAll("[data-action]")].map((b) => b.getAttribute("data-action")),
        menu.includes("update_now")
      ] : null;
    };
    const ensures = () => server.state.requests.filter((r: any) => r.method === "PUT" && r.path === "/workflows/extensions/personal/daily").length;

    expect(await status()).toEqual(["", "false", ["turn_on"], false]);
    // What the update sends is said in the Turn on confirm, the consent point.
    const offer = document.createElement("div");
    offer.innerHTML = sanitizeView(await host.renderView("personal", "personal", ""));
    const turnOn = offer.querySelector<HTMLElement>("[data-action=turn_on]")!;
    expect([turnOn.getAttribute("role"), turnOn.dataset.confirm, turnOn.dataset.confirmBody]).toEqual(["switch", "Turn on the daily update?", "Once a day, sends the notes you changed to your AI model and updates these pages. You can undo each update."]);
    await host.viewAction("personal", "personal", "turn_on", {}, "");
    expect(ensures()).toBe(1);
    const workflow = server.state.workflows[0];
    expect(workflow).toMatchObject({ name: "Update Personal pages", runs_on: "device", level: "auto", enabled: true, extension: { id: "personal", key: "daily" } });
    expect(await status()).toEqual(["", "true", ["turn_off"], true]);

    const ranAt = new Date(Date.now() - 5 * 60_000).toISOString();
    // No Update now while a run is due, running or paused, so two runs never write the same pages.
    const states: [Record<string, unknown>, string | RegExp, string, string[], boolean][] = [
      // "yesterday" when the test runs in the first five minutes of the day.
      [{ last_run: { id: "r1", status: "done", at: ranAt, error: null, waiting: 0 } }, /^Last run (5 minutes ago|yesterday)$/, "true", ["turn_off"], true],
      [{ last_run: { id: "r1", status: "failed", at: ranAt, error: "The provider answered 401.", waiting: 0 } }, "Last update failed: The provider answered 401.", "true", ["turn_off"], true],
      [{ due: true }, "Runs the next time the app is open.", "true", ["turn_off"], false],
      [{ last_run: { id: "r1", status: "running", at: ranAt, error: null, waiting: 0 } }, "Updating now.", "true", ["turn_off"], false],
      [{ enabled: false }, "", "false", ["turn_on"], false]
    ];
    for (const [fields, text, on, actions, update] of states) {
      Object.assign(workflow, { enabled: true, due: false, last_run: null }, fields);
      expect(await status()).toEqual([typeof text === "string" ? text : expect.stringMatching(text), on, actions, update]);
    }
    // The switch resumes it and pauses it again.
    await host.viewAction("personal", "personal", "turn_on", {}, "");
    expect([ensures(), workflow.enabled]).toEqual([2, true]);
    await host.viewAction("personal", "personal", "turn_off", {}, "");
    expect(workflow.enabled).toBe(false);
    await host.viewAction("personal", "personal", "turn_on", {}, "");
    expect([ensures(), workflow.enabled]).toEqual([3, true]);

    // Changes the run proposed and the member has not yet decided, which a new run would propose again.
    const opened: string[] = [];
    host.open = (route) => opened.push(route);
    for (const [waiting, text] of [[1, "1 change waiting"], [1200, "1,200 changes waiting"]] as const) {
      Object.assign(workflow, { waiting });
      expect(await status()).toEqual([text, "true", ["turn_off", "review_changes"], false]);
    }
    await host.viewAction("personal", "personal", "review_changes", {}, "");
    expect(opened).toEqual([`workflows?workflow=${workflow.id}`]);
    Object.assign(workflow, { waiting: 0 });

    // With Use AI off nothing runs, so the line says so before Update now can fail.
    server.me.user.ai_enabled = false;
    await store.refresh();
    expect(await status()).toEqual(["Needs AI, which is off.", null, ["ai_settings"], false]);
    await host.viewAction("personal", "personal", "ai_settings", {}, "");
    expect(opened.at(-1)).toBe("settings/behaviour");
    server.me.user.ai_enabled = true;
    await store.refresh();

    // A device workflow's run is driven here and reads the notes changed since its last successful run.
    const changedAt = new Date().toISOString();
    Object.assign(workflow, { due: false, last_run: { id: "r1", status: "done", at: ranAt, error: null, waiting: 0 } });
    server.state.pages.push({ id: "n1", title: "Run log", body: "Ran with Anna.", updated_at: changedAt, tags: [], links: [] });
    await store.refresh();
    const done = await host.viewAction("personal", "personal", "update_now", {}, "");
    expect(done.toast?.text).toBe("Updating your Personal pages");
    const run = server.state.requests.find((r: any) => r.method === "POST" && r.path === `/workflows/${workflow.id}/run`)!;
    expect(run.body).toEqual({ asked: true, loop: "device", memory_notes: [], through: changedAt, more: false });

    // Offline, the index leaves the line out rather than failing.
    server.state.down = true;
    expect(await status()).toBeNull();
  });

  it("marks the pages the last daily update changed until each is opened, and undoes the run, naming a page edited since", async () => {
    const anthropic = { id: "p1", name: "Claude", kind: "anthropic", base_url: null, endpoint: "https://api.anthropic.com", model: "m", selected: true, key_set: true, key_hint: "abcd" };
    const [health, sleep, work] = [uuid(51), uuid(52), uuid(53)];
    const note = (id: string, title: string) => ({ id, title, body: "Text.", category: "theme", tags: ["personal"], links: [], kind: "page", updated_at: "2026-11-04T10:00:00Z" });
    const { host, server } = await community("personal", undefined, { ai: { providers: [anthropic] }, aiEnabled: true, pages: [note(health, "Health"), note(sleep, "Sleep"), note(work, "Work")] });
    const opened: string[] = [];
    host.open = (route) => opened.push(route);
    const render = async () => { const el = document.createElement("div"); el.innerHTML = sanitizeView(await host.renderView("personal", "personal", "")); return el; };
    const dotted = (el: Element) => [...el.querySelectorAll(".personal-row:has(.personal-dot) strong")].map((s) => s.textContent);
    const line = (el: Element) => el.querySelector(".personal-status")!.textContent!.trim();
    await host.viewAction("personal", "personal", "turn_on", {}, "");
    const workflow = server.state.workflows[0];
    const applied = (id: string, tool: string, noteId: string, undo_refused?: string) => ({ id, tool, status: "applied", undoable: true, summary: tool, arguments: { id: noteId }, result: null, undo_refused });
    server.state.workflowRuns[workflow.id] = [{ id: "r1", status: "done", actions: [
      applied("a1", "notes_create", health),
      applied("a2", "notes_append", sleep),
      applied("a3", "notes_append", work, "This was edited after the change, so undo would lose that edit.")
    ] }];
    Object.assign(workflow, { due: false, last_run: { id: "r1", status: "done", at: new Date(Date.now() - 5 * 60_000).toISOString(), error: null, waiting: 0 } });

    let view = await render();
    // "yesterday" when the test runs in the first five minutes of the day.
    expect(line(view)).toMatch(/^Changed 3 pages (5 minutes ago|yesterday)\. Undo Show changes$/);
    expect(dotted(view)).toEqual(["Health", "Sleep", "Work"]);
    expect(view.querySelector(".personal-dot")!.getAttribute("title")).toBe("Changed by the daily update");

    await host.viewAction("personal", "personal", "open_page", { value: health }, "");
    expect(opened).toEqual([`page/${health}`]);
    expect(dotted(await render())).toEqual(["Sleep", "Work"]);

    const undone = await host.viewAction("personal", "personal", "undo_run", {}, "");
    expect(undone.toast?.text).toBe("Undid 2 of 3. Work was edited since.");
    expect(server.state.workflowRuns[workflow.id][0].actions.map((a: any) => a.status)).toEqual(["undone", "undone", "applied"]);
    view = await render();
    expect(line(view)).toMatch(/^Changed 1 page (5 minutes ago|yesterday)\. Undo Show changes$/);
    expect(dotted(view)).toEqual(["Work"]);

    delete server.state.workflowRuns[workflow.id][0].actions[2].undo_refused;
    expect((await host.viewAction("personal", "personal", "undo_run", {}, "")).toast?.text).toBe("Undid 1 change");
    view = await render();
    expect(line(view)).toMatch(/^Last run (5 minutes ago|yesterday)$/);
    expect(dotted(view)).toEqual([]);
  });

  it("groups a recipe's ingredients by category and filters and sorts the recipe list", async () => {
    const { host, server } = await community("recipes");
    const render = async (path: string) => { const el = document.createElement("div"); el.innerHTML = sanitizeView(await host.renderView("recipes", "recipes", path)); return el; };
    const act = async (name: string, data: Record<string, unknown>, path = "") => (await host.viewAction("recipes", "recipes", name, data, path)).path;
    const ingredients = [...BANANA_BREAD.step_ingredients];
    ingredients[5] = "1/2 cup walnuts, chopped #baking";
    const bread = await act("save", { ...BANANA_BREAD, step_ingredients: ingredients, op: "save" }, "new");
    const toast = await act("save", { recipe_name: "Toast", tags: ["Breakfast"], cook_minutes: "5", step_index: ["0"], step_instruction: ["Toast"], step_ingredients: ["1 slice bread"], op: "save" }, "new");

    const walnuts = server.state.records.find((r: any) => r.id === bread)!.data.steps[5].ingredients[0];
    expect(walnuts).toEqual({ amount: 0.5, unit: "cup", food: "walnuts", note: "chopped", category: "baking" });
    const editing = await render(`${bread}/edit`);
    expect(editing.textContent).toContain("½ cup walnuts, chopped #baking");
    // Under each step, what its lines were read as and in which category.
    const read = [...editing.querySelectorAll(".recipe-edit-step")[5].querySelectorAll(".recipe-parsed li")].map((li) => [li.textContent, li.getAttribute("title")]);
    expect(read).toEqual([["½ cup walnuts, chopped", "Baking"]]);
    // After Add a step the form holds unsaved changes, so Save stays on.
    expect(editing.querySelector("form")!.getAttribute("data-guard")).toBe("");
    await act("save", { ...BANANA_BREAD, step_ingredients: ingredients, op: "add" }, `${bread}/edit`);
    expect((await render(`${bread}/edit`)).querySelector("form")!.getAttribute("data-guard")).toBe("ready");
    // Typing in an ingredients box redraws its chips; an address with no name yet is not imported.
    await act("save", { recipe_name: "", import_url: "https://example.com/toast", step_index: ["0"], step_instruction: ["Toast"], step_ingredients: ["1 slice bread"], op: "preview" }, "new");
    const typing = await render("new");
    expect([...typing.querySelectorAll(".recipe-parsed li")].map((li) => li.textContent)).toEqual(["1 slice bread"]);
    expect(typing.querySelector(".ext-error")).toBeNull();
    // Up to ten ingredients are one list; more are grouped.
    const groups = async () => [...(await render(bread)).querySelectorAll(".recipe-ingredients h3")].map((h) => `${h.textContent}: ${[...h.nextElementSibling!.querySelectorAll("li")].map((li) => li.textContent).join("; ")}`);
    expect((await render(bread)).querySelectorAll(".recipe-ingredients li")).toHaveLength(8);
    expect(await groups()).toEqual([]);
    ingredients[5] += "\n1/2 cup raisins #baking\n1 tsp cinnamon #spice\n2 tbsp milk #dairy";
    await act("save", { ...BANANA_BREAD, step_ingredients: ingredients, op: "save" }, `${bread}/edit`);
    expect(await groups()).toEqual([
      "Produce: 3 ripe bananas, mashed",
      "Dairy & eggs: ½ cup butter, softened; 2 eggs; 2 tbsp milk",
      "Baking: 1 cup sugar; 2 cup flour; 1 tsp baking soda; ½ cup walnuts, chopped; ½ cup raisins",
      "Spices & herbs: ¼ tsp salt; 1 tsp cinnamon"
    ]);

    const names = async () => [...(await render("")).querySelectorAll(".ext-gallery strong")].map((s) => s.textContent);
    // Under ten recipes the list has search alone, unless a menu is in use.
    const controls = async () => [...(await render("")).querySelectorAll(".ext-toolbar :is(input, select)")].map((c) => c.getAttribute("aria-label"));
    const everything = ["Search recipes", "Tag", "Time", "Sort by"];
    expect(await controls()).toEqual(["Search recipes"]);
    await act("list:recipes:search", { query: "nothing like it", op: "search" });
    expect(await controls()).toEqual(["Search recipes"]);
    const clears = [...(await render("")).querySelectorAll("button")].filter((b) => b.textContent === "Clear");
    expect(clears.map((b) => [b.dataset.action, b.previousElementSibling?.textContent])).toEqual([["list:recipes:clear", "Nothing matches"]]);
    await act("list:recipes:clear", {});
    await act("list:recipes:sort", { value: "name" });
    expect(await controls()).toEqual(everything);
    expect(await names()).toEqual(["Banana bread", "Toast"]);
    await act("list:recipes:sort", { value: "quickest" });
    expect(await names()).toEqual(["Toast", "Banana bread"]);
    await act("list:recipes:filter-time", { value: "30" });
    expect(await names()).toEqual(["Toast"]);
    await act("list:recipes:clear", {});
    expect(await names()).toEqual(["Toast", "Banana bread"]);

    const saved = server.state.records.find((r: any) => r.id === toast)!;
    expect([saved.tags, saved.data.keywords]).toEqual([["breakfast"], undefined]);
    await act("list:recipes:filter-tag", { value: "breakfast" });
    expect(await names()).toEqual(["Toast"]);
    expect((await render(toast)).querySelector("button.chip.tag[data-tag=breakfast]")).not.toBeNull();
    await act("list:recipes:clear", {});
    await act("list:recipes:sort", { value: "recent" });
    expect(await controls()).toEqual(["Search recipes"]);
    for (let i = 0; i < 8; i++) server.state.records.push({ id: `more${i}`, extension_id: "recipes", collection: "recipes", data: { name: `Recipe ${i}`, steps: [{ instruction: "Cook" }] }, tags: [] });
    expect(await controls()).toEqual(everything);
  });

  // The rule in docs/extensions/components.md: a view's create actions sit in
  // its header, each a plus and "New <thing>", and an empty state has none.
  const CREATE = /^(new|add|create)\b/i;
  const labelOf = (b: Element) => (b.getAttribute("aria-label") || b.textContent || "").trim();
  function createButtons(el: Element) {
    const all = [...el.querySelectorAll("button")].filter((b) => CREATE.test(labelOf(b)));
    const head = (b: Element) => !!b.closest("header .actions");
    return {
      outside: all.filter((b) => !head(b)).map(labelOf),
      header: all.filter((b) => head(b) && !b.closest(".ext-more-items")).map((b) => `${b.querySelector("[data-icon=plus]") ? "+ " : ""}${labelOf(b)}`)
    };
  }
  const indexed: { id: string }[] = JSON.parse(readFileSync(resolve(COMMUNITY, "index.json"), "utf8"));

  it.each(indexed.map((e) => e.id))("keeps the %s tabs' create actions in the header, with a plus, when they are empty", async (id) => {
    const { host } = await community(id);
    for (const view of host.views().filter((v) => v.extensionId === id)) {
      const el = document.createElement("div");
      el.innerHTML = sanitizeView(await host.renderView(id, view.id, ""));
      const { outside, header } = createButtons(el);
      expect({ view: view.id, outside, header: header.filter((h) => !/^\+ New \S/.test(h)) }).toEqual({ view: view.id, outside: [], header: [] });
    }
  });

  it("keeps a ui.crud tab's New button in the header, and none in the empty state", async () => {
    const books = { schema: { type: "object", additionalProperties: false, required: ["name"], properties: { name: { type: "string", maxLength: 300 } } } };
    const { host, server } = await running(`aquamarine.ui.crud({ id: "books", name: "Books", icon: "book", collection: "books", singular: "book" })`, [], { collections: { books } });
    const page = async () => { const el = document.createElement("div"); el.innerHTML = sanitizeView(await host.renderView("probe", "books", "")); return createButtons(el); };
    expect(await page()).toEqual({ outside: [], header: ["+ New book"] });
    server.state.records.push({ id: "b1", extension_id: "probe", collection: "books", data: { name: "Piranesi" } });
    expect(await page()).toEqual({ outside: [], header: ["+ New book"] });
  });

  it.each([
    ["people", { name: "Ada" }, "+ New person"],
    ["recipes", { name: "Toast", steps: [{ instruction: "Toast" }] }, "+ New recipe"],
    ["subscriptions", { name: "Netflix", amount: 16.99, currency: "AUD", cycle: "monthly", next_renewal: "2030-01-20" }, "+ New subscription"]
  ])("shows the same New button in the %s header before and after the first record", async (id, data, button) => {
    const { host, server } = await community(id);
    const render = async () => { const el = document.createElement("div"); el.innerHTML = sanitizeView(await host.renderView(id, id, "")); return createButtons(el); };
    expect(await render()).toEqual({ outside: [], header: [button] });
    server.state.records.push({ id: "r1", extension_id: id, collection: id, data });
    expect(await render()).toEqual({ outside: [], header: [button] });
  });

  it("keeps an extension's place among the tabs when an update starts it again", async () => {
    const { host } = await community("people");
    await host.install((await host.index()).find((e) => e.id === "recipes")!);
    await host.enable("recipes");
    await settle();
    const tabs = () => host.views().map((v) => v.extensionId);
    expect(tabs()).toEqual(["people", "recipes"]);
    await host.install((await host.index()).find((e) => e.id === "people")!);
    await settle();
    expect(tabs()).toEqual(["people", "recipes"]);
  });

  it("links a recipe from a person's timeline and credits a person on a recipe, naming each only in the app", async () => {
    const { host, server, store } = await community("people");
    await host.install((await host.index()).find((e) => e.id === "recipes")!);
    await host.enable("recipes");
    await settle();
    const ada = (await host.viewAction("people", "people", "save", { full_name: "Ada" }, "new")).path;
    const drawn = (found: { value: string; label: string; svg?: string }[]) => found.map((s) => [s.value, s.label, s.svg?.startsWith("<svg")]);
    expect(drawn(await suggestions(store, "record", "ada", []))).toEqual([[`people/${ada}`, "Ada", true]]);
    const bread = (await host.viewAction("recipes", "recipes", "save", { ...BANANA_BREAD, credits: [`people/${ada}`, "../evil", `people/${ada}`] }, "new")).path;
    expect(server.state.records.find((r: any) => r.id === bread)!.data.credits).toEqual([`people/${ada}`]);
    expect(drawn(await suggestions(store, "record", "banana", []))).toEqual([[`recipes/${bread}`, "Banana bread", true]]);

    await host.viewAction("people", "people", "log", { kind: "meal", date: "2026-11-01", refs: [`recipes/${bread}`] }, `${ada}/timeline`);
    expect(server.state.records.find((r: any) => r.data.kind === "meal")!.data.refs).toEqual([`recipes/${bread}`]);
    const shown = async (ext: string, path: string) => {
      const el = document.createElement("div");
      el.innerHTML = await fillHostParts(prepareHtml(sanitizeView(await host.renderView(ext, ext, path)), store), store, ext);
      return el;
    };
    const pill = (el: Element) => `${el.querySelector(".ref-icon svg") ? "[icon]" : ""}${el.textContent}`;
    expect(pill((await shown("people", `${ada}/timeline`)).querySelector(".ext-ref")!)).toBe("[icon]Banana bread");
    expect(pill((await shown("recipes", bread)).querySelector(".ext-ref")!)).toBe("[icon]Ada");
    const editing = (await shown("recipes", `${bread}/edit`)).innerHTML;
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    const opened: string[][] = [];
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], ref: (e, id) => opened.push([e, id]) });
    // The picker's chip shows the person's icon, which the app drew.
    frame.post({ t: "render", html: editing });
    await settle();
    expect([...frame.el.querySelectorAll(".ext-chips .chip")].map(pill)).toEqual(["[icon]Ada×"]);
    frame.post({ t: "render", html: (await shown("recipes", bread)).innerHTML });
    await settle();
    frame.el.querySelector<HTMLElement>(".ext-ref")!.click();
    await settle();
    expect(opened).toEqual([["people", ada]]);
    frame.destroy();

    await host.disable("people");
    const orphan = (await shown("recipes", bread)).querySelector(".ext-ref")!;
    expect([orphan.textContent, orphan.classList.contains("unavailable")]).toEqual(["Unavailable", true]);
  });

  it("logs a hangout from a note that mentions the person, filled in from the note's title and date", async () => {
    const { host, server, store } = await community("people");
    const ada = (await host.viewAction("people", "people", "save", { full_name: "Ada" }, "new")).path;
    store.pages.set("n1", { id: "n1", title: "Coffee with Ada", body: `Coffee with [@Ada](aquamarine:people/${ada})`, tags: [], links: [], date: "2026-12-10" });
    const notes = document.createElement("div");
    notes.innerHTML = await fillHostParts(prepareHtml(sanitizeView(await host.renderView("people", "people", `${ada}/notes`)), store), store, "people");
    const row = [...notes.querySelectorAll(".ext-mention-list li")].find((li) => li.querySelector(".ext-note")?.textContent === "Coffee with Ada")!;
    const button = row.querySelector<HTMLElement>("[data-action]")!;
    expect(button.textContent).toBe("Log as hangout");

    const { path } = await host.viewAction("people", "people", button.dataset.action!, { value: button.dataset.value }, `${ada}/notes`);
    expect(path).toBe(`${ada}/timeline`);
    const form = submitted(await host.renderView("people", "people", path), "log");
    expect(form).toMatchObject({ kind: "met", date: "2026-12-10", summary: "Coffee with Ada" });
    await host.viewAction("people", "people", "log", form, path);
    expect(server.state.records.find((r: any) => r.collection === "interactions")!.data).toMatchObject({ person_ids: [ada], kind: "met", date: "2026-12-10", summary: "Coffee with Ada" });
    expect(submitted(await host.renderView("people", "people", path), "log").summary).toBe("");
  });

  it("offers projects and routines in the record picker, names them and opens their screens", async () => {
    const { store, server } = await running("");
    server.state.projects.push(
      { id: "pr1", name: "Garden", color: "gray", keyword: null, archived_at: null, position: 0 },
      { id: "pr2", name: "Garden shed", color: "gray", keyword: null, archived_at: "2026-11-01T10:00:00Z", position: 1 }
    );
    server.state.routines.push({ id: "ro1", name: "Morning stretch", color: "blue", days: [], steps: [], archived_at: null, position: 0 });
    await store.refresh();
    const drawn = (found: { value: string; label: string; svg?: string }[]) => found.map((s) => [s.value, s.label, s.svg?.startsWith("<svg")]);
    expect(drawn(await suggestions(store, "record", "garden", []))).toEqual([["aquamarine/project-pr1", "Garden", true]]);
    expect(drawn(await suggestions(store, "record", "stretch", []))).toEqual([["aquamarine/routine-ro1", "Morning stretch", true]]);
    expect(await linkPill(store, "aquamarine/project-pr1")).toEqual({ text: "Garden", icon: "folder" });
    expect(await linkPill(store, "aquamarine/routine-ro1")).toEqual({ text: "Morning stretch", icon: "refresh" });

    const nav = { go: vi.fn() };
    openRecord(store, nav, "aquamarine", "project-pr1");
    openRecord(store, nav, "aquamarine", "routine-ro1");
    expect(nav.go.mock.calls).toEqual([["project/pr1"], ["routines/ro1"]]);
  });

  it("keeps the people extension's log with each person and turns a date into a task", async () => {
    // A zone no test machine is in, so a birthday drawn at the device's
    // midnight would show on two days.
    const { host, server, store } = await community("people", undefined, { preferences: { timezone: "Pacific/Kiritimati" } });
    const act = async (name: string, data: Record<string, unknown>, path: string) => (await host.viewAction("people", "people", name, data, path)).path;
    const ada = await act("save", {
      full_name: "Ada", birthday: "2000-12-10", birthday_no_year: "1", photo: `data:image/jpeg;base64,${btoa("a portrait")}`,
      contact_type: ["email"], contact_label: ["work"], contact_value: ["ada@example.test"],
      social_network: ["mastodon"], social_handle: ["@ada@example.social"], social_label: [""], tags: ["Close friends"]
    }, "new");
    const grace = await act("save", { full_name: "Grace", rel_person: [ada], rel_kind: ["parent"] }, "new");
    const adaData = () => server.state.records.find((r: any) => r.id === ada)!.data;
    expect(adaData()).toMatchObject({ birthday: "--12-10", contacts: [{ type: "email", label: "work", value: "ada@example.test" }] });
    expect(JSON.stringify(server.state.files)).not.toContain(btoa("a portrait"));
    expect(server.state.events).toEqual([expect.objectContaining({
      title: "Ada's birthday", recurrence: "yearly", all_day: true, extension_id: "people", record_id: ada,
      starts_at: "2000-12-09T10:00:00.000Z", ends_at: "2000-12-10T10:00:00.000Z"
    })]);

    const overview = await host.renderView("people", "people", ada);
    expect(overview).toContain(`data-image="${adaData().photo}"`);
    expect(overview).toContain('data-url="mailto:ada@example.test"');
    expect(overview).toContain('data-url="https://example.social/@ada"');
    expect(overview).toMatch(/Grace<\/strong><span class="muted">child</);
    expect(server.state.records.find((r: any) => r.id === ada)!.tags).toEqual(["close-friends"]);
    expect(adaData().tags).toBeUndefined();
    expect(overview).toContain('<button type="button" class="chip tag" data-tag="close-friends">');

    await act("log", { kind: "call", date: "2026-11-01", summary: "Looms" }, `${ada}/timeline`);
    await act("log", { kind: "met", date: "2026-11-02" }, grace);
    await act("log", { kind: "meal", date: "2099-01-02", time: "19:30", calendar: "1" }, `${grace}/timeline`);
    const meal = server.state.events.find((e: any) => e.title === "Meal with Grace")!;
    expect(meal).toMatchObject({ all_day: false, record_id: grace });
    const planned = server.state.records.find((r: any) => r.data.kind === "meal")!;
    expect(planned.data.event_id).toBe(meal.id);
    await act("forget", { value: planned.id }, `${grace}/timeline`);
    expect(server.state.events.map((e: any) => e.title)).toEqual(["Ada's birthday"]);

    const page = await host.renderView("people", "people", `${ada}/timeline`);
    expect(page).toContain("Looms");
    expect(page.match(/data-action="forget"/g)).toHaveLength(1);

    await act("save", { full_name: "Grace", contact_type: ["email"], contact_label: [""], contact_value: ["grace@example.test"], rel_person: [ada], rel_kind: ["parent"] }, `${grace}/edit`);
    const graceData = server.state.records.find((r: any) => r.id === grace)!.data;
    expect(graceData.contacts).toEqual([{ type: "email", value: "grace@example.test" }]);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 20));
    let reminded;
    try {
      reminded = await host.viewAction("people", "people", "remind", { value: "birthday" }, ada);
    } finally {
      vi.useRealTimers();
    }
    expect([...store.tasks.values()].find((t) => t.title === "Ada's birthday")).toMatchObject({ due_on: "2027-12-10" });
    expect(reminded.toast).toEqual({ text: `Added the task “Ada's birthday” for ${new Date(2027, 11, 10).toLocaleDateString(undefined, { day: "numeric", month: "long" })}`, undo: null });
    expect(await host.renderView("people", "people", ada)).not.toContain("Added the task");

    await act("gift", { gift_status: "idea", gift_title: "Punch cards" }, ada);
    await act("debt", { debt_direction: "they_owe", debt_amount: "30" }, ada);
    await act("debt", { debt_direction: "you_owe", debt_amount: "12.5", debt_reason: "Lunch" }, ada);
    const idea = server.state.records.find((r: any) => r.collection === "gifts")!.id;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 1));
    try {
      expect(await host.renderView("people", "people", "")).toContain("1 gift idea");
    } finally {
      vi.useRealTimers();
    }
    // Amounts carry the workspace's currency; with nobody else picked, how to split stays hidden (app.css).
    await act("open_add", { value: "debt" }, `${ada}/money`);
    const moneyView = await host.renderView("people", "people", `${ada}/money`);
    expect(moneyView).toMatch(/They owe you [^\d<\s]+17\.50/);
    expect(moneyView).toMatch(/name="debt_amount"[^>]*><span class="muted">[A-Z]{3}<\/span>/);
    expect(moneyView).toContain('class="ext-field ext-needs-choice"');
    await act("gift_given", { value: idea }, ada);
    await act("settle", { value: server.state.records.find((r: any) => r.data.direction === "they_owe")!.id }, ada);
    expect(await host.renderView("people", "people", `${ada}/money`)).toMatch(/You owe them [^\d<\s]+12\.50/);
    expect(await host.renderView("people", "people", `${ada}/gifts`)).not.toContain('data-action="gift_given"');

    // Other people on a log entry, a gift and a bill; a bill is split equally unless asked otherwise.
    await act("log", { kind: "meal", date: "2099-03-01", calendar: "1", with: [grace, "nobody", ada] }, `${ada}/timeline`);
    const shared = server.state.records.find((r: any) => r.data.date === "2099-03-01")!;
    expect(shared.data.person_ids).toEqual([ada, grace]);
    expect(server.state.events.find((e: any) => e.id === shared.data.event_id)).toMatchObject({ title: "Meal with Ada and Grace" });
    expect(await host.renderView("people", "people", `${grace}/timeline`)).toContain("with Ada");
    await act("forget", { value: shared.id }, `${ada}/timeline`);
    await act("gift", { gift_status: "idea", gift_title: "Board game", gift_with: [grace] }, ada);
    expect(await host.renderView("people", "people", `${grace}/gifts`)).toMatch(/Board game.*with Ada/);
    await act("debt", { debt_direction: "they_owe", debt_amount: "10", debt_reason: "Pizza", debt_with: [grace], debt_split: "with_me" }, ada);
    await act("debt", { debt_direction: "they_owe", debt_amount: "8", debt_reason: "Tickets", debt_with: [grace] }, ada);
    await act("debt", { debt_direction: "they_owe", debt_amount: "5", debt_reason: "Cab", debt_with: [grace], debt_split: "each" }, ada);
    const bills = server.state.records.filter((r: any) => r.collection === "debts" && r.data.with_ids)
      .map((r: any) => [r.data.reason, r.data.person_id === ada ? "ada" : "grace", r.data.amount, r.data.total]);
    expect(bills).toEqual([
      ["Pizza", "ada", 3.34, 10], ["Pizza", "grace", 3.33, 10],
      ["Tickets", "ada", 4, 8], ["Tickets", "grace", 4, 8],
      ["Cab", "ada", 5, 5], ["Cab", "grace", 5, 5]
    ]);
    const graceMoney = await host.renderView("people", "people", `${grace}/money`);
    expect(graceMoney).toMatch(/They owe you [^\d<\s]+12\.33/);
    expect(graceMoney).toContain("split with Ada");
    expect(graceMoney).toContain("10 in all");

    await act("notes", { value: "Likes <tea>" }, `${ada}/notes`);
    expect(adaData().notes).toBe("Likes <tea>");
    expect(await host.renderView("people", "people", `${ada}/notes`)).toContain("Likes &lt;tea&gt;</textarea>");
    await act("notes", { value: "  " }, `${ada}/notes`);
    expect(adaData().notes).toBeUndefined();

    const list = () => host.renderView("people", "people", "");
    const order = (html: string) => [ada, grace].sort((a, b) => html.lastIndexOf(`data-go="${a}"`) - html.lastIndexOf(`data-go="${b}"`));
    expect(order(await list())).toEqual([ada, grace]);
    await act("list:people:sort", { value: "talked" }, "");
    expect(order(await list())).toEqual([grace, ada]);
    await act("list:people:search", { query: "gra" }, "");
    expect(await list()).not.toContain(`data-go="${ada}"`);
    await act("list:people:clear", {}, "");

    await act("archive", {}, grace);
    expect(await list()).not.toContain(`data-go="${grace}"`);
    await act("list:people:filter-show", { value: "archived" }, "");
    const archived = await list();
    expect(archived).toContain(`data-go="${grace}"`);
    expect(archived).not.toContain(`data-go="${ada}"`);

    await act("log", { kind: "trip", date: "2099-02-01", calendar: "1" }, ada);
    server.state.records.find((r: any) => r.data.kind === "trip")!.data.person_ids = [ada, grace];
    vi.useFakeTimers({ toFake: ["setTimeout"], shouldAdvanceTime: true });
    expect(await act("delete", {}, ada)).toBe("");
    expect(server.state.records.map((r: any) => r.data.name || r.data.kind || r.data.title || r.data.reason)).toEqual(["Grace", "met", "Board game", "Pizza", "Tickets", "Cab", "trip"]);
    const game = server.state.records.find((r: any) => r.data.title === "Board game")!.data;
    expect([game.person_id, game.person_ids]).toEqual([grace, undefined]);
    expect(server.state.events).toEqual([expect.objectContaining({ record_id: grace, starts_at: expect.stringContaining("2099-0") })]);
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
    vi.useRealTimers();
    await settle();
    expect(server.state.files).toEqual([]);
    expect(await host.renderView("people", "people", ada)).toContain("This person was deleted");
  });

  it("saves what a person is to you from the edit form, shows it on their overview and lists them under Close to you", async () => {
    const { host, server } = await community("people");
    const act = async (name: string, data: Record<string, unknown>, path: string) => (await host.viewAction("people", "people", name, data, path)).path;
    const render = async (path: string) => { const el = document.createElement("div"); el.innerHTML = sanitizeView(await host.renderView("people", "people", path)); return el; };
    const ada = await act("save", { full_name: "Ada" }, "new");
    const grace = await act("save", { full_name: "Grace" }, "new");
    const form = submitted(await host.renderView("people", "people", `${ada}/edit`), "save");

    expect(await act("save", { ...form, close_kind: "climbing partner", close_since: "spring" }, `${ada}/edit`)).toBe(`${ada}/edit`);
    const retry = await render(`${ada}/edit`);
    const since = retry.querySelector<HTMLInputElement>("input[name='close_since']")!.closest(".ext-field")!;
    expect(since.querySelector(".ext-field-error")!.textContent).toContain("year");
    expect(retry.querySelector<HTMLInputElement>("input[name='close_since']")!.value).toBe("spring");

    await act("save", { ...form, close_kind: "climbing partner", close_since: "2021", close_summary: "Belays me on **Tuesdays**." }, `${ada}/edit`);
    const adaData = () => server.state.records.find((r: any) => r.id === ada)!.data;
    expect(adaData().close).toEqual({ kind: "climbing partner", since: "2021", summary: "Belays me on **Tuesdays**." });
    const about = async (path: string) => [...(await render(path)).querySelectorAll("section")].find((s) => s.querySelector("h2")?.textContent === "About");
    const adaAbout = (await about(ada))!;
    const toYou = [...adaAbout.querySelectorAll("dt")].find((dt) => dt.textContent === "To you")!;
    expect(toYou.nextElementSibling!.textContent).toBe("Climbing partner since 2021");
    expect(adaAbout.querySelector("dl + p")!.innerHTML).toBe("Belays me on <strong>Tuesdays</strong>.");
    expect(await about(grace)).toBeUndefined();

    await act("list:people:filter-show", { value: "close" }, "");
    const close = await host.renderView("people", "people", "");
    expect(close).toContain(`data-go="${ada}"`);
    expect(close).not.toContain(`data-go="${grace}"`);

    const edit = submitted(await host.renderView("people", "people", `${ada}/edit`), "save");
    await act("save", { ...edit, close_kind: "", close_since: "", close_summary: "" }, `${ada}/edit`);
    expect(adaData().close).toBeUndefined();
  });

  it("names a person saved with only spaces for a name in the list and on their page", async () => {
    const { host, server } = await community("people");
    const id = (await host.viewAction("people", "people", "save", { full_name: "Ada" }, "new")).path;
    server.state.records.find((r: any) => r.id === id)!.data.name = "   ";
    const list = document.createElement("div");
    list.innerHTML = sanitizeView(await host.renderView("people", "people", ""));
    expect(list.querySelector(`[data-go="${id}"] strong`)!.textContent).toBe("No name");
    const page = document.createElement("div");
    page.innerHTML = sanitizeView(await host.renderView("people", "people", id));
    expect(page.querySelector(".ext-record-head h1")!.textContent).toBe("No name");
  });

  it("runs a collection's whole tab from ui.crud: schema form, errors, edits, every page of records, and delete with undo", async () => {
    const books = { schema: { type: "object", additionalProperties: false, required: ["name"], properties: {
      name: { type: "string", maxLength: 300 }, pages: { type: "integer", minimum: 1 }, read: { type: "boolean" },
      shelf: { enum: ["home", "work"], "x-labels": { home: "At home", work: "At work" } }
    } } };
    const { host, server } = await running(`aquamarine.ui.crud({ id: "books", name: "Books", icon: "book", collection: "books", singular: "book", pageSize: 2, tags: true })`, [], { collections: { books } });
    const book = (recordId: string) => { const r = server.state.records.find((x: any) => x.id === recordId)!; return { ...r.data, tags: r.tags }; };
    const act = (name: string, data: Record<string, unknown>, path: string) => host.viewAction("probe", "books", name, data, path);
    const page = async (path: string) => { const el = document.createElement("div"); el.innerHTML = sanitizeView(await host.renderView("probe", "books", path)); return el; };

    // A property called `name` survives the cleaning, and a bad save keeps what was typed.
    expect(await act("crud:books:save", { ...submitted(await host.renderView("probe", "books", "new"), "save"), "f.pages": "0" }, "new")).toEqual({ path: "new", toast: null });
    const retry = await page("new");
    expect([...retry.querySelectorAll(".ext-field-error")].map((e) => e.textContent)).toEqual(["Required", "At least 1"]);
    expect(retry.querySelector<HTMLInputElement>("input[name='f.pages']")!.value).toBe("0");

    const saved = await act("crud:books:save", { "f.name": "Piranesi", "f.pages": "272", "f.read": "true", "f.shelf": "home", "f.tags": ["fantasy"] }, "new");
    const id = saved.path;
    expect(saved.toast).toEqual({ text: "Saved", undo: null });
    expect(book(id)).toEqual({ name: "Piranesi", pages: 272, read: true, shelf: "home", tags: ["fantasy"] });
    expect((await page(id)).querySelector("button.chip.tag[data-tag=fantasy]")).not.toBeNull();
    expect((await page(id)).querySelector(".ext-facts-list")!.textContent).toContain("At home");
    // A record page has no filled button: Edit stays outlined, Delete goes in More.
    const head = (await page(id)).querySelector("header.ext-record-head")!;
    expect(head.getAttribute("data-record")).toBe(`books/${id}`);
    expect(head.querySelector(".btn-primary")).toBeNull();
    expect([...head.querySelectorAll(".ext-overflow > button:not([data-collapse=always])")].map((b) => [b.className, b.textContent])).toEqual([["btn small ext-adaptive", "Edit"]]);
    expect([...head.querySelectorAll(".ext-more-items button")].map((b) => b.textContent)).toContain("Delete book");
    const editing = await page(`${id}/edit`);
    expect(editing.querySelector(".ext-form-head h1")!.textContent).toBe("Edit Piranesi");
    expect([...editing.querySelectorAll(".ext-form-head .actions button")].map((b) => b.textContent)).toEqual(["Cancel", "Save"]);

    await act("crud:books:save", { ...submitted(await host.renderView("probe", "books", `${id}/edit`), "save"), "f.pages": "" }, `${id}/edit`);
    expect(book(id)).toEqual({ name: "Piranesi", read: true, shelf: "home", tags: ["fantasy"] });

    // Past the 500 records one list call answers, search still finds a record.
    for (let i = 0; i < 600; i++) server.state.records.push({ id: `b${i}`, extension_id: "probe", collection: "books", data: { name: `Filler ${i}` } });
    const titles = async () => [...(await page("")).querySelectorAll(".ext-rows strong")].map((s) => s.textContent);
    expect(await titles()).toHaveLength(2);
    await act("list:books:more", {}, "");
    expect(await titles()).toHaveLength(4);
    await act("list:books:search", { query: "filler 555" }, "");
    expect(await titles()).toEqual(["Filler 555"]);
    // Latin accents don't count; a mark that makes another letter does.
    for (const name of ["José", "мой", "が"]) server.state.records.push({ id: `mark-${name}`, extension_id: "probe", collection: "books", data: { name } });
    for (const [query, found] of [["jose", ["José"]], ["мои", []], ["мой", ["мой"]], ["か", []], ["が", ["が"]]] as [string, string[]][]) {
      await act("list:books:search", { query }, "");
      expect([query, await titles()]).toEqual([query, found]);
    }
    await act("list:books:clear", {}, "");

    // Delete asks nothing: the toast's Undo is the way back.
    expect((await page(id)).querySelector(`[data-action="crud:books:delete"]`)!.hasAttribute("data-confirm")).toBe(false);
    const gone = await act("crud:books:delete", { value: id }, id);
    expect(gone).toMatchObject({ path: "", toast: { text: "Deleted book", undo: { label: "Undo" } } });
    expect(server.state.records.some((r: any) => r.id === id)).toBe(false);
    const back = await act(gone.toast!.undo!.action, { value: gone.toast!.undo!.value }, "");
    expect(back.path).toBe(id);
    expect(book(id)).toEqual({ name: "Piranesi", read: true, shelf: "home", tags: ["fantasy"] });
    // A second press of the same Undo makes nothing.
    await act(gone.toast!.undo!.action, { value: gone.toast!.undo!.value }, "");
    expect(server.state.records.filter((r: any) => r.id === id)).toHaveLength(1);
  });

  it("stores an image chosen in a ui.crud form and keeps it when the record is saved without a new one", async () => {
    const refs = { schema: { type: "object", additionalProperties: false, required: ["title"], properties: {
      title: { type: "string", maxLength: 200 }, picture: { type: "string", maxLength: 2000, "x-input": "image", "x-original": true, "x-name": "file" },
      file: { type: "string", maxLength: 300, "x-input": "hidden" }, note: { type: "string", maxLength: 500 },
      who: { type: "array", items: { type: "string" }, "x-input": "records" }
    } } };
    const { host, server, store, call } = await running(`aquamarine.ui.crud({ id: "refs", name: "Refs", icon: "image", collection: "refs", singular: "reference" })`, [], { collections: { refs } });
    const act = (data: Record<string, unknown>, path: string) => host.viewAction("probe", "refs", "crud:refs:save", data, path);
    const form = document.createElement("div");
    form.innerHTML = sanitizeView(await host.renderView("probe", "refs", "new"));
    expect(form.querySelector("input[type=file][data-image-input][data-image-original]")).not.toBeNull();

    const photo = `data:image/png;base64,${btoa("dusk pixels")}`;
    vi.stubGlobal("File", NodeFile);
    vi.stubGlobal("Blob", NodeBlob);
    // A missing title stops the save; the chosen image waits in the form for the retry.
    await act({ "f.title": "", "f.picture": photo }, "new");
    const retry = submitted(await host.renderView("probe", "refs", "new"), "save");
    const id = (await act({ ...retry, "f.title": "Harbour dusk" }, "new")).path;
    // Two records with the same title each get a workspace file of their own.
    const twin = (await act({ "f.title": "Harbour dusk", "f.picture": `data:image/png;base64,${btoa("other pixels")}` }, "new").finally(() => vi.unstubAllGlobals())).path;
    const record = (rid = id) => server.state.records.find((r: any) => r.id === rid)!.data;
    expect(record().file).toMatch(/^refs-[0-9a-f]{8}\.png$/);
    expect(record()).toEqual({ title: "Harbour dusk", picture: `attachment:${store.attachments.find(record().file)?.id}`, file: record().file });
    expect(record(twin).picture).not.toBe(record().picture);
    expect(await call("files.get", record().picture)).toBe(photo);

    const { picture: kept, file: keptFile } = record();
    const form2 = submitted(await host.renderView("probe", "refs", `${id}/edit`), "save");
    // The record picker submits one comma-joined field.
    await act({ ...form2, "f.title": "Harbour at dusk", "f.note": "Blue hour", "f.who": "people/p1,people/p2" }, `${id}/edit`);
    expect(record()).toEqual({ title: "Harbour at dusk", picture: kept, file: keptFile, note: "Blue hour", who: ["people/p1", "people/p2"] });
  });

  it("keeps a form page's Save on, puts a missing field's error under it, asks before leaving a changed form, and saves on Ctrl+Enter", async () => {
    const books = { schema: { type: "object", additionalProperties: false, required: ["name"], properties: { name: { type: "string", maxLength: 300 } } } };
    const { host } = await running(`aquamarine.ui.crud({ id: "books", name: "Books", icon: "book", collection: "books", singular: "book" })`, [], { collections: { books } });
    const b1 = (await host.viewAction("probe", "books", "crud:books:save", { "f.name": "Piranesi" }, "new")).path;
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    const went: [string, string | null][] = [];
    const acted: [string, Record<string, unknown>][] = [];
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], go: (path, ask) => went.push([path, ask?.title ?? null]), act: (action, data) => acted.push([action, data]) });
    const draw = async (html: string) => { frame.post({ t: "render", html: sanitizeView(html) }); await settle(); await settle(); };
    await draw(await host.renderView("probe", "books", `${b1}/edit`));
    const save = () => frame.el.querySelector<HTMLButtonElement>("[data-save]")!;
    const name = frame.el.querySelector<HTMLTextAreaElement>("[name='f.name']")!;

    expect(save().disabled).toBe(false);
    frame.el.querySelector<HTMLElement>(".ext-back")!.click();
    await settle();
    expect(went).toEqual([[b1, null]]);

    // An empty required field: the reason goes under it, it takes focus, nothing is sent.
    name.value = "";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    save().click();
    await settle();
    expect([acted, name.closest(".ext-field")!.querySelector(".ext-field-error")?.textContent, document.activeElement === name]).toEqual([[], "Required", true]);

    name.value = "Piranesi (2020)";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    expect(name.closest(".ext-field")!.querySelector(".ext-field-error")).toBeNull();
    frame.el.querySelector<HTMLElement>(".ext-form-head [data-go]")!.click();
    await settle();
    expect(went[1]).toEqual([b1, "Discard changes?"]);

    name.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
    await settle();
    expect(acted.map(([action, data]) => [action, data["f.name"]])).toEqual([["crud:books:save", "Piranesi (2020)"]]);

    // A form the view sends back with its errors counts as changed, and its
    // first field with an error takes focus.
    await host.viewAction("probe", "books", "crud:books:save", { "f.name": "" }, `${b1}/edit`);
    frame.el.querySelector<HTMLFormElement>("form")!.requestSubmit();
    await draw(await host.renderView("probe", "books", `${b1}/edit`));
    expect(document.activeElement).toBe(frame.el.querySelector("[name='f.name']"));
    frame.el.querySelector<HTMLElement>(".ext-form-head [data-go]")!.click();
    await settle();
    expect(went.at(-1)).toEqual([b1, "Discard changes?"]);
    frame.destroy();
  });

  it("closes an extension's open menu on Android's Back, and asks before Back leaves a changed form", async () => {
    const books = { schema: { type: "object", additionalProperties: false, required: ["name"], properties: { name: { type: "string", maxLength: 300 } } } };
    const { host } = await running(`aquamarine.ui.crud({ id: "books", name: "Books", icon: "book", collection: "books", singular: "book" })`, [], { collections: { books } });
    const b1 = (await host.viewAction("probe", "books", "crud:books:save", { "f.name": "Piranesi" }, "new")).path;
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [] });
    const draw = async (path: string) => { frame.post({ t: "render", html: sanitizeView(await host.renderView("probe", "books", path)) }); await settle(); await settle(); };
    const historyBack = vi.spyOn(history, "back").mockImplementation(() => {});
    // A screen earlier in this visit for Back to return to.
    watchHistory();
    pushRoute("today");
    pushRoute("ext/probe/books");

    await draw(b1);
    const menu = frame.el.querySelector<HTMLDetailsElement>(".ext-record-head details.ext-more")!;
    menu.open = true;
    await settle(); await settle();
    expect(back("today", true)).toBe(true);
    await settle(); await settle();
    expect(menu.open).toBe(false);
    expect(historyBack).not.toHaveBeenCalled();

    await draw(`${b1}/edit`);
    const name = frame.el.querySelector<HTMLTextAreaElement>("[name='f.name']")!;
    name.value = "Piranesi (2020)";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    await settle(); await settle();
    expect(back("today", true)).toBe(true);
    await vi.waitFor(() => expect(document.querySelector("[role=dialog], [role=alertdialog]")?.textContent).toContain("Discard changes?"));
    expect(historyBack).not.toHaveBeenCalled();
    [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button, [role=alertdialog] button")].find((b) => b.textContent === "Discard")!.click();
    await vi.waitFor(() => expect(historyBack).toHaveBeenCalledTimes(1));
    historyBack.mockRestore();
    frame.destroy();
  });

  it("reports a view's ink boxes and strokes to the app only while ink is on, dropping keys that name no record", async () => {
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    const heard: FrameInk[] = [];
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], ink: (m) => heard.push(m) });
    const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this instanceof HTMLElement && this.dataset.inkKey ? new DOMRect(10, 20, 200, 40) : new DOMRect(0, 0, 0, 0);
    });
    frame.post({ t: "render", html: sanitizeView(`<p data-ink-key="people/p1/name">Ada</p><p data-ink-key="../../etc">x</p><button data-action="save">Save</button>`) });
    await settle();
    const card = frame.el.querySelector<HTMLElement>("[data-ink-key='people/p1/name']")!;
    const press = (type: string, x: number, target: Element = card) => target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 30, button: 0 }));
    press("pointerdown", 20); press("pointerup", 20);
    await settle();
    expect(heard).toEqual([]);

    frame.post({ t: "ink", on: true, tool: "pen" });
    await vi.waitFor(() => expect(heard.find((m) => m.t === "ink-boxes")).toEqual({ t: "ink-boxes", boxes: [{ key: "people/p1/name", x: 10, y: 20, w: 200, h: 40, em: expect.any(Number), text: "Ada" }] }));
    press("pointerdown", 20); press("pointermove", 60); press("pointerup", 60);
    // A press on a button still clicks it.
    press("pointerdown", 20, frame.el.querySelector("button")!);
    await settle();
    expect(heard.filter((m) => m.t !== "ink-boxes")).toEqual([{ t: "ink-down" }, { t: "ink-stroke", points: [20, 30, -1, 60, 30, -1], pen: false }]);
    rect.mockRestore();
    frame.destroy();
  });

  it("shows a chart's value on a tap and keeps it as the finger lifts, and focuses a tag box tapped beside its text box", async () => {
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [] });
    frame.post({ t: "render", html: sanitizeView(`${chart({ type: "bar", data: [{ label: "Sep", value: 3 }, { label: "Oct", value: 5 }], format: String })}<form data-action="save">${tagPicker("tags", ["climbing"])}</form>`) });
    await settle(); await settle();
    const touch = (type: string) => { const e = new MouseEvent(type, { bubbles: true, clientX: 300, clientY: 50 }); Object.defineProperty(e, "pointerType", { value: "touch" }); return e; };
    const svg = frame.el.querySelector(".ext-chart svg")!;
    const tip = frame.el.querySelector<HTMLElement>(".ext-chart-tip")!;
    svg.dispatchEvent(touch("pointerdown"));
    expect([tip.hidden, tip.textContent]).toEqual([false, "Oct: 5"]);
    svg.dispatchEvent(touch("pointerleave"));
    expect(tip.hidden).toBe(false);

    frame.el.querySelector<HTMLElement>(".ext-tag-input")!.click();
    expect(document.activeElement).toBe(frame.el.querySelector(".ext-tag-input > input"));
    frame.destroy();
  });

  it("labels a chart's axis with the extension's format", async () => {
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [] });
    const hours = (m: number) => `${Math.round(m / 60)}h`;
    frame.post({ t: "render", html: sanitizeView(`${chart({ type: "bar", data: [{ label: "Mon", value: 60 }, { label: "Tue", value: 150 }], format: hours })}${chart({ type: "bar", data: [3, 5], format: undefined })}`) });
    await settle(); await settle();
    const ticks = (i: number) => [...frame.el.querySelectorAll(".ext-chart")[i].querySelectorAll("svg text.tick")].map((t) => t.textContent).slice(0, 2);
    expect([ticks(0), ticks(1)]).toEqual([["0h", "3h"], ["0", "5"]]);
    frame.destroy();
  });

  it("keeps one view on show while the next one starts, swaps once the next has drawn, and never puts one view's content in the other's frame", async () => {
    const { host, store } = await running(`
      aquamarine.views.register({ id: "books", name: "Books", render: () => "<h1>Books list</h1>" });
      aquamarine.views.register({ id: "films", name: "Films", render: () => new Promise((r) => setTimeout(() => r("<h1>Films list</h1>"), 50)) });
    `);
    host.makeFrame = inlineFrame;
    const nav = { go: () => {} } as unknown as Nav;
    const main = document.createElement("div");
    document.body.append(main);
    const books = extensionViewScreen(store, nav, viewRoute("probe", "books"));
    swapScreen(main, books, false, () => {});
    await vi.waitFor(() => expect(main.textContent).toContain("Books list"));

    const films = extensionViewScreen(store, nav, viewRoute("probe", "films"));
    let swapped = false;
    const started = Date.now();
    let took = 0;
    swapScreen(main, films, true, () => { swapped = true; took = Date.now() - started; books.dispose?.(); });
    const frameText = (screen: { el: HTMLElement }) => screen.el.querySelector(".ext-frame-slot")?.textContent ?? "";
    // Before Films draws: Books stays on show and Films is laid out under it.
    expect([swapped, [...main.children].map((c) => c.classList.contains("screen-staged")), frameText(books)]).toEqual([false, [false, true], "Books list"]);

    await vi.waitFor(() => expect(swapped).toBe(true), { timeout: SWAP_WAIT_MS });
    // Swapped by Films drawing, well before the wait runs out.
    expect([[...main.children], frameText(films), films.el.classList.contains("screen-staged"), took < SWAP_WAIT_MS]).toEqual([[films.el], "Films list", false, true]);
    films.dispose?.();
    main.remove();
  });

  it("keeps a view drawn while an update swaps in the extension's new version, then draws the new version", async () => {
    const { host, store } = await running(`aquamarine.views.register({ id: "books", name: "Books", render: () => "<h1>Books v1</h1>" });`);
    host.makeFrame = inlineFrame;
    const screen = extensionViewScreen(store, { go: () => {} } as unknown as Nav, viewRoute("probe", "books"));
    document.body.append(screen.el);
    const frameText = () => screen.el.querySelector(".ext-frame-slot")?.textContent ?? "";
    await vi.waitFor(() => expect(frameText()).toBe("Books v1"));

    // What the tab showed at each change while the update ran.
    const shown = new Set<string>();
    const watch = new MutationObserver(() => shown.add(screen.el.querySelector(".ext-loading") ? "Loading" : frameText()));
    watch.observe(screen.el, { childList: true, subtree: true, characterData: true });
    const manifest = { ...MANIFEST, version: "2.0.0" };
    host.fetchFn = ((url: string) => {
      const path = new URL(url).pathname;
      return Promise.resolve(new Response(path.endsWith("manifest.json") ? JSON.stringify(manifest) : path.endsWith("index.json") ? JSON.stringify([{ id: "probe", name: "Probe", url: "probe/", version: "2.0.0" }])
        : `aquamarine.views.register({ id: "books", name: "Books", render: () => "<h1>Books v2</h1>" });`));
    }) as typeof fetch;
    await host.install((await host.index())[0]);
    await vi.waitFor(() => expect(frameText()).toBe("Books v2"));
    watch.disconnect();
    expect([...shown].filter((text) => text !== "Books v1" && text !== "Books v2")).toEqual([]);
    screen.dispose?.();
    screen.el.remove();
  });

  it("draws a view its extension registered before its code threw", async () => {
    const { host, store } = await running(`aquamarine.views.register({ id: "books", name: "Books", render: () => "<h1>Books</h1>" }); throw new Error("late");`);
    host.makeFrame = inlineFrame;
    const screen = extensionViewScreen(store, { go: () => {} } as unknown as Nav, viewRoute("probe", "books"));
    document.body.append(screen.el);
    await vi.waitFor(() => expect(screen.el.querySelector(".ext-frame-slot")?.textContent).toBe("Books"));
    screen.dispose?.();
    screen.el.remove();
  });

  it("keeps every field of a changed form when records change elsewhere, and shows the change once the form is saved", async () => {
    const { host, store } = await running(`
      let renders = 0;
      const field = (name) => aquamarine.ui.raw('<label class="ext-field"><span>' + name + '</span><input name="' + name + '"></label>');
      aquamarine.views.register({ id: "books", name: "Books", render: () => '<p class="count">' + ++renders + '</p>' + aquamarine.ui.formPage({ title: "New book", action: "save", fields: [{ html: field("book") }, { html: field("author") }] }), action: () => {} });
    `);
    host.makeFrame = inlineFrame;
    const screen = extensionViewScreen(store, { go: () => {} } as unknown as Nav, viewRoute("probe", "books"));
    document.body.append(screen.el);
    const input = (name: string) => screen.el.querySelector<HTMLInputElement>(`input[name=${name}]`)!;
    const count = () => Number(screen.el.querySelector(".count")?.textContent);
    const elsewhere = async () => { store.recordsWritten(); await new Promise((r) => setTimeout(r, 300)); };
    await vi.waitFor(() => expect(count()).toBe(1));
    await elsewhere();
    expect(count()).toBe(2);

    for (const [name, text] of [["book", "Dune"], ["author", "Frank Herbert"]]) {
      input(name).focus();
      input(name).value = text;
      input(name).dispatchEvent(new InputEvent("input", { bubbles: true }));
    }
    await elsewhere();
    expect([input("book").value, input("author").value]).toEqual(["Dune", "Frank Herbert"]);

    const form = screen.el.querySelector<HTMLFormElement>("form.ext-form")!;
    form.requestSubmit(form.querySelector<HTMLButtonElement>("[data-save]")!);
    await vi.waitFor(() => expect(count()).toBeGreaterThan(2));
    await vi.waitFor(() => expect([input("book").value, input("author").value]).toEqual(["", ""]));
    screen.dispose?.();
    screen.el.remove();
  });

  it("draws a records change held for an emptied form once focus has left the form, and not over what is typed meanwhile", async () => {
    const { host, store } = await running(`
      let renders = 0;
      aquamarine.views.register({ id: "books", name: "Books", render: () => '<p class="count">' + ++renders + '</p>' + aquamarine.ui.formPage({ title: "New book", action: "save", fields: [{ html: aquamarine.ui.raw('<label class="ext-field"><span>Read on</span><input type="date" name="day"></label>') }] }), action: () => {} });
    `);
    host.makeFrame = inlineFrame;
    let arrives: Promise<void> = Promise.resolve();
    const render = host.renderView.bind(host);
    const renderView = vi.spyOn(host, "renderView").mockImplementation(async (...args) => { const html = await render(...args); await arrives; return html; });
    const screen = extensionViewScreen(store, { go: () => {} } as unknown as Nav, viewRoute("probe", "books"));
    document.body.append(screen.el);
    onTestFinished(() => { screen.dispose?.(); screen.el.remove(); });
    const day = () => screen.el.querySelector<HTMLInputElement>("input[name=day]")!;
    const count = () => Number(screen.el.querySelector(".count")?.textContent);
    const pick = (value: string) => { day().focus(); day().value = value; day().dispatchEvent(new InputEvent("input", { bubbles: true })); };
    const settled = () => new Promise((r) => setTimeout(r, 300));
    await vi.waitFor(() => expect(count()).toBe(1));

    pick("2027-03-10");
    store.recordsWritten();
    await settled();
    pick("");
    await settled();
    expect([count(), document.activeElement === day()]).toEqual([1, true]);

    // The held render starts now, and the person is back in the form before it arrives.
    let arrive = () => {};
    arrives = new Promise((r) => { arrive = r; });
    day().blur();
    await vi.waitFor(() => expect(renderView).toHaveBeenCalledTimes(2));
    pick("2027-03-12");
    await settled();
    arrive();
    await settled();
    expect([count(), day().value]).toEqual([1, "2027-03-12"]);

    pick("");
    day().blur();
    await vi.waitFor(() => expect(count()).toBeGreaterThan(1));
  });

  it("keeps a changed form when an action outside it ends, and draws what the action did once the form is put back", async () => {
    const { host, store } = await running(`
      let gifts = 2, kind = "Call", next = "", saves = 0;
      aquamarine.views.register({ id: "ana", name: "Ana",
        render: () => '<p class="gifts">' + gifts + '</p><p class="saves">' + saves + '</p><button type="button" data-action="delete">Delete</button>'
          + aquamarine.ui.autosave("next", next, { action: "next", label: "Next time" })
          + '<form data-action="log" data-guard><p class="kind">' + kind + '</p><input name="summary" value=""><button type="button" data-action="kind">Lunch</button></form>',
        action: (name, data) => {
          if (name === "delete") { gifts--; return { toast: { text: "Deleted gift", undo: { action: "restore" } } }; }
          if (name === "restore") gifts++;
          if (name === "kind") kind = "Lunch";
          if (name === "next") { next = data.next; saves++; }
        } });
    `);
    host.makeFrame = inlineFrame;
    const acted = vi.spyOn(host, "viewAction");
    const screen = extensionViewScreen(store, { go: () => {} } as unknown as Nav, viewRoute("probe", "ana"));
    document.body.append(screen.el);
    onTestFinished(() => { screen.dispose?.(); screen.el.remove(); });
    const text = (selector: string) => screen.el.querySelector(selector)?.textContent;
    const field = (name: string) => screen.el.querySelector<HTMLInputElement>(`input[name=${name}]`)!;
    const type = (name: string, value: string) => { field(name).focus(); field(name).value = value; field(name).dispatchEvent(new Event("input", { bubbles: true })); };
    const settled = () => new Promise((r) => setTimeout(r, 300));
    const press = (action: string) => { const button = screen.el.querySelector<HTMLElement>(`[data-action=${action}]`)!; button.focus(); button.click(); };
    await vi.waitFor(() => expect(text(".gifts")).toBe("2"));
    clearUndo();
    press("delete");
    await vi.waitFor(() => expect(text(".gifts")).toBe("1"));
    await settled();

    // A render gives back only the text of the field in use, so focus moves out.
    type("summary", "The trip");
    field("summary").blur();
    await undoLast();
    await settled();
    expect([acted.mock.calls.map((c) => c[2]), field("summary").value]).toEqual([["delete", "restore"], "The trip"]);

    // Each autosave still ends, so the next one is sent, also one that puts
    // back the text the page was drawn with.
    for (const next of ["Ask about Bo", ""]) {
      type("next", next);
      field("next").blur();
      await settled();
    }
    expect([acted.mock.calls.slice(2).map((c) => c[3]), field("summary").value]).toEqual([[{ next: "Ask about Bo" }, { next: "" }], "The trip"]);

    type("summary", "");
    field("summary").blur();
    await vi.waitFor(() => expect([text(".gifts"), text(".saves")]).toEqual(["2", "2"]));

    // A button in the changed form still draws it again.
    type("summary", "Pho");
    press("kind");
    await vi.waitFor(() => expect(text(".kind")).toBe("Lunch"));
  });

  // A view with two forms that ask before their changes are lost, a field that
  // saves as you type, and buttons outside the forms. `hold` keeps every
  // action from ending until the function it returns is called.
  async function anaView() {
    const { host, store } = await running(`
      let gifts = ["book", "scarf"], star = false, next = "", kind = "Call", steps = ["one", "two"];
      const button = (action, value) => '<button type="button" data-action="' + action + '" data-value="' + value + '">' + action + '</button>';
      aquamarine.views.register({ id: "ana", name: "Ana",
        render: () => '<p class="state">' + [gifts.join("+"), star, kind, steps.join("+")].join(" ") + '</p>' + gifts.map((g) => button("delete", g)).join("") + button("star", "") + button("fail", "")
          + aquamarine.ui.autosave("next", next, { action: "next", label: "Next time" })
          + '<form data-action="log" data-guard><input name="summary" value=""><input type="checkbox" name="yearly" value="1"><ol data-reorder="order">' + steps.map((s) => '<li data-value="' + s + '">' + s + '</li>').join("") + '</ol><button type="submit">Log</button></form>'
          + '<form data-action="tag" data-guard><input name="tag" value="">' + button("kind", "") + '</form>',
        action: (name, data) => {
          if (name === "delete") { gifts = gifts.filter((g) => g !== data.value); return { toast: { text: "Deleted " + data.value, undo: { action: "restore", value: data.value } } }; }
          if (name === "restore") gifts = [data.value, ...gifts];
          if (name === "star") star = !star;
          if (name === "fail") throw new Error("The server is busy. Try again.");
          if (name === "next") next = data.next.trim();
          if (name === "kind") kind = "Lunch";
          if (name === "log") throw new Error("Say what you did.");
          if (name === "order") steps = data.order;
        } });
    `);
    host.makeFrame = inlineFrame;
    let held: Promise<void> = Promise.resolve();
    const run = host.viewAction.bind(host);
    const acted = vi.spyOn(host, "viewAction").mockImplementation(async (...args) => { const next = await run(...args); await held; return next; });
    const screen = extensionViewScreen(store, { go: () => {} } as unknown as Nav, viewRoute("probe", "ana"));
    document.body.append(screen.el);
    onTestFinished(() => { screen.dispose?.(); screen.el.remove(); });
    const field = (name: string) => screen.el.querySelector<HTMLInputElement>(`input[name=${name}]`)!;
    const settled = () => new Promise((r) => setTimeout(r, 300));
    await vi.waitFor(() => expect(field("summary")).not.toBeNull());
    clearUndo();
    return {
      screen, field, settled,
      state: () => screen.el.querySelector(".state")?.textContent,
      calls: () => acted.mock.calls.map((c) => [c[2], (c[3] as { value?: string }).value]),
      saved: () => acted.mock.calls.filter((c) => c[2] === "next").map((c) => (c[3] as { next: string }).next),
      hold: () => { let end = () => {}; held = new Promise((r) => { end = r; }); return end; },
      // Leaves the field too, as a render gives back the text of the one in use.
      type: (name: string, value: string) => { field(name).focus(); field(name).value = value; field(name).dispatchEvent(new Event("input", { bubbles: true })); field(name).blur(); },
      press: async (action: string, value = "") => {
        const button = screen.el.querySelector<HTMLElement>(`button[data-action="${action}"][data-value="${value}"]`)!;
        button.focus();
        button.click();
        await settled();
      }
    };
  }

  it("runs a pressed button once while its result waits for a changed form, and again after a failure, an Undo or a render", async () => {
    const { screen, field, settled, state, calls, type, press } = await anaView();
    type("summary", "The trip");

    await press("star");
    const told = [document.querySelector("#note")?.textContent, (document.activeElement as HTMLElement).dataset.action];
    await press("star");
    await press("delete", "book");
    await press("delete", "book");
    expect(calls()).toEqual([["star", ""], ["delete", "book"]]);
    expect(told).toEqual([expect.stringContaining("This page updates once you save or clear the form."), "star"]);

    await undoLast();
    await settled();
    await press("delete", "book");
    await press("fail");
    await press("fail");
    expect(calls().slice(2)).toEqual([["restore", "book"], ["delete", "book"], ["fail", ""], ["fail", ""]]);

    // A button in the other form, which has no changes, waits as well.
    await press("kind");
    expect([field("summary").value, state()]).toEqual(["The trip", "book+scarf false Call one+two"]);

    type("summary", "");
    await vi.waitFor(() => expect(state()).toBe("scarf true Lunch one+two"));
    await press("star");
    expect(state()).toBe("scarf false Lunch one+two");

    // Its result draws the same page, and another action fails before that.
    const before = calls().length;
    type("summary", "The trip");
    await press("kind");
    await press("kind");
    await press("fail");
    type("summary", "");
    await settled();
    await press("kind");
    expect(calls().slice(before)).toEqual([["kind", ""], ["fail", ""], ["kind", ""]]);

    // Moving an item of the changed form draws that form again.
    type("summary", "The trip");
    screen.el.querySelector("li")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true }));
    await vi.waitFor(() => expect(state()).toBe("scarf false Lunch two+one"));
  });

  it("keeps a field whose text was deleted while it has focus, and shows a waiting result on the next press outside the form", async () => {
    const { field, settled, state, calls, type, press } = await anaView();
    type("summary", "The trip");
    await press("star");
    const emptied = field("summary");
    emptied.focus();
    emptied.value = "";
    emptied.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await settled();
    expect(field("summary")).toBe(emptied);

    await press("star");
    expect([calls(), state()]).toEqual([[["star", ""]], "book+scarf true Call one+two"]);
  });

  // The page is drawn again while the pointer is down on `el`, and the click
  // comes in a later task than pointerup, as it can on touch.
  async function pressDuringDraw({ type, press, settled }: Awaited<ReturnType<typeof anaView>>, el: HTMLElement) {
    type("summary", "The trip");
    await press("star");
    el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    type("summary", "");
    await settled();
    el.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 20));
    el.click();
    await settled();
  }

  it("keeps a press on a button when the page is drawn again before the click", async () => {
    const view = await anaView();
    await pressDuringDraw(view, view.screen.el.querySelector<HTMLElement>('button[data-action="delete"][data-value="book"]')!);
    expect([view.calls(), view.state()]).toEqual([[["star", ""], ["delete", "book"]], "scarf true Call one+two"]);
  });

  it("keeps a box ticked when the page is drawn again before the click, and draws once the form is put back", async () => {
    const view = await anaView();
    await pressDuringDraw(view, view.field("yearly"));
    expect([view.field("yearly").checked, view.state()]).toEqual([true, "book+scarf false Call one+two"]);

    view.field("yearly").click();
    await vi.waitFor(() => expect(view.state()).toBe("book+scarf true Call one+two"));
  });

  it("draws a render that a press on Save held back once that save has failed, and keeps the reason", async () => {
    const view = await anaView();
    const form = () => view.screen.el.querySelector('form[data-action="log"]')!;
    await pressDuringDraw(view, form().querySelector<HTMLElement>("button[type=submit]")!);
    expect([view.state(), form().querySelector(".ext-error")?.textContent]).toEqual(["book+scarf true Call one+two", "Say what you did."]);
  });

  it("ends a field's save when a form is changed or a button is pressed during it, and when the view draws the same page", async () => {
    const { screen, field, settled, saved, hold, type, press } = await anaView();
    const end = hold();
    type("next", "Ask about Bo");
    await settled();
    type("summary", "The trip");
    // The view runs one action at a time and drops this one.
    await press("star");
    end();
    await settled();
    expect([screen.el.querySelector(".ext-save-state")!.textContent, field("next").value, field("summary").value]).toEqual(["", "Ask about Bo", "The trip"]);

    type("summary", "");
    await settled();
    // The view leaves the space out, so it draws the page it already shows.
    for (const next of ["Ask about Bo ", "Ask about Cy"]) {
      type("next", next);
      await settled();
    }
    expect(saved()).toEqual(["Ask about Bo", "Ask about Bo ", "Ask about Cy"]);
  });

  it("shows why a form's save failed by its Save, not above the view, and keeps it through a render of the same page", async () => {
    const { host, store } = await running(`
      let renders = 0;
      aquamarine.views.register({ id: "books", name: "Books", render: () => aquamarine.ui.formPage({ title: "New book", action: "save", fields: [{ html: aquamarine.ui.raw('<label class="ext-field"><span>Title</span><input name="book"></label>') }] }) + '<button data-action="refresh">Refresh ' + ++renders + '</button><button data-action="other">Other</button>', action: (name) => { if (name !== "refresh") throw new Error(name === "save" ? "The server is busy. Try again." : "Other failed"); } });
    `);
    host.makeFrame = inlineFrame;
    const nav = { go: () => {} } as unknown as Nav;
    const screen = extensionViewScreen(store, nav, viewRoute("probe", "books"));
    document.body.append(screen.el);
    await vi.waitFor(() => expect(screen.el.querySelector("input[name=book]")).not.toBeNull());
    const form = screen.el.querySelector<HTMLFormElement>("form.ext-form")!;
    form.querySelector<HTMLInputElement>("input[name=book]")!.value = "Dune";
    form.requestSubmit(form.querySelector<HTMLButtonElement>("[data-save]")!);

    await vi.waitFor(() => expect(form.querySelector(".ext-error")?.textContent).toBe("The server is busy. Try again."));
    const placed = form.querySelector(".ext-error")!;
    expect([placed.previousElementSibling?.className, placed.getAttribute("role"), screen.el.querySelectorAll(".ext-view-body > .ext-error").length, form.querySelector<HTMLInputElement>("input[name=book]")!.value, form.querySelector("[data-save]")!.textContent])
      .toEqual(["ext-form-head", "alert", 0, "Dune", "Save"]);

    // A render of the same page, such as a refresh field asks for, keeps it.
    screen.el.querySelector<HTMLButtonElement>("[data-action=refresh]")!.click();
    await vi.waitFor(() => expect(screen.el.querySelector("form.ext-form")).not.toBe(form));
    expect(screen.el.querySelector("form.ext-form .ext-error")?.textContent).toBe("The server is busy. Try again.");

    // An action that is not a form's save still says so above the view.
    screen.el.querySelector<HTMLButtonElement>("[data-action=other]")!.click();
    await vi.waitFor(() => expect(screen.el.querySelector(".ext-view-body > .ext-error")?.textContent).toBe("Other failed"));
    screen.dispose?.();
    screen.el.remove();
  });

  it.each([
    ["recipes", { ...BANANA_BREAD, op: "save" }, "recipe_name"],
    ["people", { full_name: "Ada" }, "full_name"],
    ["subscriptions", { sub_name: "Netflix", amount: "15.99", currency: "USD", cycle: "monthly", next_renewal: "2030-01-20", remind_days: "0", active: "1" }, "sub_name"]
  ] as const)("keeps what was typed in %s's edit form when its save fails", async (ext, form, field) => {
    const { host, server } = await community(ext);
    const id = (await host.viewAction(ext, ext, "save", form, "new")).path;
    server.state.refuse = 503;
    await expect(host.viewAction(ext, ext, "save", { ...form, [field]: "Typed before the refusal" }, `${id}/edit`)).rejects.toThrow();
    const el = document.createElement("div");
    el.innerHTML = sanitizeView(await host.renderView(ext, ext, `${id}/edit`));
    expect(el.querySelector<HTMLInputElement>(`input[name=${field}]`)!.value).toBe("Typed before the refusal");
  });

  it("steps back in history when an extension's back link or Save leads to the page before", async () => {
    const books = { schema: { type: "object", additionalProperties: false, required: ["name"], properties: { name: { type: "string", maxLength: 300 } } } };
    const { host, store } = await running(`aquamarine.ui.crud({ id: "books", name: "Books", icon: "book", collection: "books", singular: "book" })`, [], { collections: { books } });
    const b1 = (await host.viewAction("probe", "books", "crud:books:save", { "f.name": "Piranesi" }, "new")).path;
    host.makeFrame = inlineFrame;
    location.hash = `#/${viewRoute("probe", "books")}`;
    const nav = { go: (route: string) => { location.hash = `#/${route}`; } } as unknown as Nav;
    const screen = extensionViewScreen(store, nav, viewRoute("probe", "books"));
    const follow = () => screen.show?.(location.hash.slice(2));
    window.addEventListener("hashchange", follow);
    document.body.append(screen.el);
    const press = async (selector: string) => {
      await vi.waitFor(() => expect(screen.el.querySelector(selector)).not.toBeNull());
      screen.el.querySelector<HTMLElement>(selector)!.click();
    };
    const at = (path: string) => vi.waitFor(() => expect(location.hash).toBe(`#/${viewRoute("probe", "books", path)}`));
    const start = history.length;

    await press(`[data-go="${b1}"]`);
    await at(b1);
    await press(`[data-go="${b1}/edit"]`);
    await at(`${b1}/edit`);
    const name = await vi.waitFor(() => screen.el.querySelector<HTMLTextAreaElement>("[name='f.name']")!);
    name.value = "Piranesi (2020)";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    screen.el.querySelector<HTMLFormElement>("form.ext-form-page")!.requestSubmit();
    await at(b1);
    await press(".ext-back");
    await at("");
    expect(history.length).toBe(start + 2);

    window.removeEventListener("hashchange", follow);
    screen.dispose?.();
    screen.el.remove();
  });

  it("saves a ui.autosave field when it loses focus, and offers Retry when the save fails", async () => {
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    const acted: [string, Record<string, unknown>][] = [];
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], act: (action, data) => acted.push([action, data]) });
    frame.post({ t: "render", html: sanitizeView(String(autosave("notes", "Likes tea", { action: "notes", multiline: true, label: "Notes" }))) });
    await settle();
    const notes = frame.el.querySelector<HTMLTextAreaElement>("textarea[name=notes]")!;
    const state = () => frame.el.querySelector(".ext-save-state")!;

    notes.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await settle();
    expect(acted).toEqual([]);
    notes.value = "Likes tea, not coffee";
    notes.dispatchEvent(new Event("input", { bubbles: true }));
    notes.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await settle();
    expect(acted).toEqual([["notes", { notes: "Likes tea, not coffee" }]]);
    expect(state().textContent).toBe("");

    frame.post({ t: "idle", n: acted.length });
    await settle();
    expect(state().textContent).toBe("Couldn't save. Retry");
    state().querySelector<HTMLElement>("button")!.click();
    await settle();
    expect(acted).toHaveLength(2);
    expect(acted[1]).toEqual(["notes", { notes: "Likes tea, not coffee" }]);
    frame.destroy();
  });

  it("sends a data-refresh field's form once typing pauses, and keeps the field and its caret through the render that follows", async () => {
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    const acted: [string, Record<string, unknown>][] = [];
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], act: (action, data) => acted.push([action, data]) });
    const form = (lines: string, read: string) => `<form data-action="save"><input name="recipe_name" value="Bread"><textarea name="lines" data-refresh="preview">${lines}</textarea><p class="read">${read}</p></form>`;
    frame.post({ t: "render", html: sanitizeView(form("", "")) });
    await settle();
    const lines = () => frame.el.querySelector<HTMLTextAreaElement>("textarea[name=lines]")!;
    lines().focus();
    for (const typed of ["1/2 cup", "1/2 cup flour"]) {
      lines().value = typed;
      lines().setSelectionRange(typed.length, typed.length);
      lines().dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(acted).toEqual([]);
    await new Promise((r) => setTimeout(r, 300));
    expect(acted).toEqual([["save", { recipe_name: "Bread", lines: "1/2 cup flour", op: "preview" }]]);

    // The view's redraw reads the line as ½ cup flour; the person keeps what they typed.
    lines().value = "1/2 cup flour, sifted";
    lines().setSelectionRange(5, 5);
    frame.post({ t: "render", html: sanitizeView(form("½ cup flour", "½ cup flour")) });
    await settle();
    expect(frame.el.querySelector(".read")!.textContent).toBe("½ cup flour");
    expect([lines().value, lines().selectionStart, frame.el.ownerDocument.activeElement === lines()]).toEqual(["1/2 cup flour, sifted", 5, true]);

    // A key typed just before a render still reaches the view after it.
    lines().value = "1/2 cup rye";
    lines().dispatchEvent(new Event("input", { bubbles: true }));
    frame.post({ t: "render", html: sanitizeView(form("½ cup flour", "½ cup flour")) });
    await new Promise((r) => setTimeout(r, 400));
    expect(acted.slice(1)).toEqual([["save", { recipe_name: "Bread", lines: "1/2 cup rye", op: "preview" }]]);
    frame.destroy();
  });

  describe("a list's search field in the frame", () => {
    const LIST = (rows: string) => `<form data-action="list:b:search"><input type="search" name="query" data-refresh="search"></form><input name="plain"><button type="button" data-action="list:b:clear">Clear</button><button type="button" data-action="list:b:more">Show more</button><p class="rows">${rows}</p>`;
    async function searching() {
      const frame = inlineFrame("view");
      document.body.append(frame.el);
      const acted: string[][] = [];
      connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], act: (action, data) => acted.push([action, String(data.query ?? "")]) });
      const draw = async (rows: string, path = "") => { frame.post({ t: "render", html: sanitizeView(LIST(rows)), path }); await settle(); };
      await draw("all");
      const field = () => frame.el.querySelector<HTMLInputElement>("input[name=query]")!;
      const type = (text: string) => { field().value = text; field().dispatchEvent(new Event("input", { bubbles: true })); };
      const compose = (type: string) => field().dispatchEvent(new CompositionEvent(type, { bubbles: true }));
      field().focus();
      return { frame, acted, draw, field, type, compose, rows: () => frame.el.querySelector(".rows")!.textContent };
    }
    const pause = () => new Promise((r) => setTimeout(r, 350));

    it("waits for an input method to finish a word before it sends the search or redraws the field", async () => {
      const s = await searching();
      const field = s.field();
      s.compose("compositionstart");
      s.type("にほ");
      await s.draw("changed");
      await pause();
      expect([s.acted, s.field() === field, s.rows()]).toEqual([[], true, "all"]);

      s.type("日本");
      s.compose("compositionend");
      await pause();
      expect([s.acted, s.rows(), s.field().value]).toEqual([[["list:b:search", "日本"]], "changed", "日本"]);

      // Another page is drawn at once: its field is not the one in use.
      s.compose("compositionstart");
      await s.draw("other page", "p1");
      expect(s.rows()).toBe("other page");
      s.frame.destroy();
    });

    // Leaving the field ends the word, and browsers differ in whether they say so first.
    it.each([[true], [false]])("sends a word that leaving the field ended, in place of the render that waited (compositionend: %s)", async (ends) => {
      const s = await searching();
      s.compose("compositionstart");
      s.type("日本");
      await s.draw("changed");
      if (ends) s.compose("compositionend");
      s.field().blur();
      await pause();
      expect([s.acted, s.rows(), s.field().value]).toEqual([[["list:b:search", "日本"]], "all", "日本"]);

      // A field that sends nothing gets the render that waited.
      const plain = s.frame.el.querySelector<HTMLInputElement>("input[name=plain]")!;
      plain.focus();
      plain.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      await s.draw("later");
      expect(s.rows()).toBe("all");
      plain.blur();
      await settle();
      expect([s.acted.length, s.rows()]).toEqual([1, "later"]);
      s.frame.destroy();
    });

    it("runs another button's action first, then sends the search it was about to send", async () => {
      const s = await searching();
      s.type("ann");
      // The render keeps the text in a new field.
      await s.draw("changed");
      const more = s.frame.el.querySelector<HTMLButtonElement>("[data-action='list:b:more']")!;
      more.focus();
      more.click();
      await s.draw("more");
      await pause();
      expect(s.acted).toEqual([["list:b:more", ""], ["list:b:search", "ann"]]);
      s.frame.destroy();
    });

    it("drops the search it was about to send when Clear is pressed or the form is sent", async () => {
      const s = await searching();
      s.type("dune");
      s.frame.el.querySelector<HTMLButtonElement>("[data-action='list:b:clear']")!.click();
      await pause();
      expect(s.acted).toEqual([["list:b:clear", ""]]);

      s.type("emma");
      s.field().form!.requestSubmit();
      await pause();
      expect(s.acted.slice(1)).toEqual([["list:b:search", "emma"]]);
      s.frame.destroy();
    });
  });

  it("puts focus on the same control of the next row when a row goes, or of the last one left", async () => {
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], act: () => {} });
    const row = (id: string) => `<li data-record="books/${id}"><button type="button" data-action="star" data-value="${id}">Star</button><details class="ext-more"><summary aria-label="More actions"></summary><div class="ext-more-items"><button type="button" data-action="archive" data-value="${id}">Archive</button></div></details></li>`;
    const draw = async (ids: string[]) => { frame.post({ t: "render", html: sanitizeView(`<ul>${ids.map(row).join("")}</ul>`), path: "" }); await settle(); };
    const focused = () => { const el = document.activeElement as HTMLElement; return [el.tagName, el.closest<HTMLElement>("[data-record]")?.dataset.record]; };
    const archive = (id: string) => {
      const menu = frame.el.querySelector<HTMLDetailsElement>(`[data-record="books/${id}"] details`)!;
      menu.open = true;
      const item = menu.querySelector<HTMLElement>(".ext-more-items button")!;
      item.focus();
      item.click();
    };
    await draw(["a", "b", "c"]);
    archive("a");
    await draw(["a", "b", "c"]);
    expect(focused()).toEqual(["SUMMARY", "books/a"]);
    archive("a");
    await draw(["b", "c"]);
    expect(focused()).toEqual(["SUMMARY", "books/b"]);
    frame.el.querySelector<HTMLElement>("[data-action=star][data-value=c]")!.focus();
    await draw(["b"]);
    expect(focused()).toEqual(["BUTTON", "books/b"]);
    frame.destroy();
  });

  it("runs the latest search typed while another action was running, and no other action", async () => {
    const { host, store } = await running(`
      const list = aquamarine.ui.list({ id: "b", text: (b) => [b] });
      let presses = 0;
      aquamarine.views.register({ id: "books", name: "Books", render: () => {
        const { items, toolbar } = list.apply(["Dune", "Dubliners", "Emma"]);
        return aquamarine.ui.html\`\${toolbar}<p class="rows">\${items.join(", ")}</p><p class="presses">\${presses}</p><button data-action="slow">Slow</button><button data-action="press">Press</button>\`;
      }, action: (name) => { if (name === "press") presses++; } });
    `);
    host.makeFrame = inlineFrame;
    let finish = () => {};
    const slow = new Promise<void>((done) => { finish = done; });
    const viewAction = host.viewAction.bind(host);
    host.viewAction = async (...args) => { if (args[2] === "slow") await slow; return viewAction(...args); };
    const screen = extensionViewScreen(store, { go: () => {} } as unknown as Nav, viewRoute("probe", "books"));
    document.body.append(screen.el);
    const button = (action: string) => screen.el.querySelector<HTMLButtonElement>(`button[data-action=${action}]`)!;
    await vi.waitFor(() => expect(button("slow")).not.toBeNull());
    button("slow").click();
    await settle();
    button("press").click();
    for (const typed of ["du", "dune"]) {
      const field = screen.el.querySelector<HTMLInputElement>("input[name=query]")!;
      field.value = typed;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 350));
    }
    finish();
    await vi.waitFor(() => expect(screen.el.querySelector(".rows")!.textContent).toBe("Dune"));
    expect(screen.el.querySelector(".presses")!.textContent).toBe("0");
    screen.dispose?.();
    screen.el.remove();
  });

  it("fills in the pickers, sortable lists, charts and shortcuts the cleaned HTML marks", async () => {
    const { host, store } = await running(`
      const { html, notePicker, tagPicker, choicesPicker, sortable, chart } = aquamarine.ui;
      const people = [{ value: "r1", label: "Ada" }, { value: "r2", label: "Grace" }, { value: "r3", label: "<i>Lin</i>" }];
      aquamarine.views.register({ id: "v", name: "V", render: () => html\`
        <form data-action="save">\${notePicker("page", "")}\${tagPicker("tags", ["<b>"])}\${choicesPicker("with", people, ["r3"], { label: "With" })}</form>
        \${sortable([{ id: "a", t: "A" }, { id: "b", t: "B" }, { id: "c", t: "C" }], { action: "reorder", label: (i) => i.t })}
        \${chart({ type: "bar", label: "Books", data: [{ label: "Sep", value: 3 }, { label: "Oct", value: 5 }] })}
        <button data-go="new" data-key="n">New</button>\` });
    `, []);
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    const sent: unknown[][] = [];
    connectFrame(frame, {
      go: (path) => sent.push(["go", path]), note: () => {}, url: () => {}, command: () => {},
      act: (action, data) => sent.push([action, data]),
      suggest: (kind, text, exclude) => suggestions(store, kind, text, exclude)
    });
    frame.post({ t: "render", html: prepareHtml(sanitizeView(await host.renderView("probe", "v", "")), store) });
    await settle();
    const root = frame.el.querySelector<HTMLElement>(".ext-html")!;

    const [pageBox, tagBox, withBox] = root.querySelectorAll<HTMLInputElement>("form input[role=combobox]");
    pageBox.value = "hom";
    pageBox.dispatchEvent(new Event("input"));
    await settle();
    pageBox.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    tagBox.value = "#reading";
    tagBox.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    withBox.value = "gra";
    withBox.dispatchEvent(new Event("input"));
    await settle();
    expect([...root.querySelectorAll(".ext-combo-list li")].map((li) => li.textContent)).toEqual(["Grace"]);
    withBox.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    const form = new FormData(root.querySelector("form")!);
    expect(pageBox.value).toBe("Home");
    expect(form.get("page")).toBe("p1");
    expect(form.getAll("tags[]")).toEqual(["<b>", "reading"]);
    expect(form.getAll("with[]")).toEqual(["r3", "r2"]);
    expect([...root.querySelectorAll(".ext-chips li")].map((li) => li.firstChild!.textContent)).toContain("<i>Lin</i>");

    const b = root.querySelectorAll<HTMLElement>("[data-reorder] li")[1];
    b.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true }));
    await settle();
    expect(sent).toEqual([["reorder", { order: ["b", "a", "c"] }]]);

    expect(root.querySelectorAll("[data-chart] svg path.mark")).toHaveLength(2);
    expect(root.querySelector("[data-chart] table")!.textContent).toBe("Sep3Oct5");

    tagBox.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    root.dispatchEvent(new KeyboardEvent("keydown", { key: "n", bubbles: true }));
    await settle();
    expect(sent.slice(1)).toEqual([["go", "new"]]);

    // Script in the frame that clicks for itself, with no press by the person.
    (navigator as any).userActivation.isActive = false;
    root.querySelector<HTMLElement>("[data-go]")!.click();
    pageBox.value = "hom";
    pageBox.dispatchEvent(new Event("input"));
    await settle();
    expect(sent.slice(1)).toEqual([["go", "new"]]);
    expect(root.querySelectorAll(".ext-combo-list li")).toHaveLength(0);
    frame.destroy();
  });

  it("keeps what the person is typing when a new render arrives, and still saves it", async () => {
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    const sent: unknown[][] = [];
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], act: (action, data) => sent.push([action, data]) });
    const page = (saved: string) => `<p>${saved}</p><textarea name="notes" data-action="notes">${saved}</textarea><input name="other">`;
    frame.post({ t: "render", html: page("old") });
    await settle();
    const before = frame.el.querySelector<HTMLTextAreaElement>("textarea")!;
    before.focus();
    before.value = "old and new";
    before.setSelectionRange(3, 3);
    frame.post({ t: "render", html: page("synced") });
    await settle();
    const after = frame.el.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(after).not.toBe(before);
    expect([after.value, after.ownerDocument.activeElement === after, after.selectionStart]).toEqual(["old and new", true, 3]);
    expect(frame.el.querySelector("p")!.textContent).toBe("synced");
    after.blur();
    await settle();
    expect(sent).toEqual([["notes", { value: "old and new" }]]);
    frame.destroy();
  });

  it("cleans a view's HTML down to the forms and tables extensions build with", () => {
    const html = sanitizeView(`
      <form data-action="save" action="https://evil"><input name="full_name" value="x" onfocus="alert(1)"><input name="name"><button formaction="https://evil">Go</button></form>
      <table><tr><td rowspan="2" colspan="3" style="background:url(https://evil)">a</td></tr></table>
      <a href="https://evil" data-url="https://ok">x</a><img src="https://evil"><script>alert(1)</script><button data-go="x" data-other="y">y</button>`);
    const el = document.createElement("div");
    el.innerHTML = html;
    expect(el.querySelector("form")!.getAttribute("data-action")).toBe("save");
    expect(el.querySelector("form")!.hasAttribute("action")).toBe(false);
    expect(el.querySelector("input")!.getAttribute("name")).toBe("full_name");
    expect(el.querySelector("input")!.hasAttribute("onfocus")).toBe(false);
    expect(el.querySelectorAll("input")[1].hasAttribute("name")).toBe(false);
    expect(el.querySelector("form button")!.hasAttribute("formaction")).toBe(false);
    expect(el.querySelector("td")!.getAttribute("rowspan")).toBe("2");
    expect(el.querySelector("td")!.hasAttribute("style")).toBe(false);
    expect(el.querySelector("a")!.hasAttribute("href")).toBe(false);
    expect(el.querySelector("a")!.getAttribute("data-url")).toBe("https://ok");
    expect(el.querySelector("img, script")).toBeNull();
    expect(el.querySelector("[data-go]")!.hasAttribute("data-other")).toBe(false);
  });

  it("reads a tab's records again only when they change", async () => {
    const { host, server, store } = await community("recipes");
    await host.viewAction("recipes", "recipes", "save", { ...BANANA_BREAD }, "new");
    const nav = { go: vi.fn() } as unknown as Nav;
    const reads = () => server.state.requests.filter((r: any) => r.method === "GET" && r.path === "/extensions/recipes/records/recipes").length;
    const wait = async () => { for (let i = 0; i < 5; i++) await settle(); };

    const screen = extensionViewScreen(store, nav, viewRoute("recipes", "recipes"));
    document.body.append(screen.el);
    await wait();
    expect(screen.el.textContent).not.toContain("Loading");
    const before = reads();
    store.changed();
    await wait();
    expect(reads()).toBe(before);
    store.apply({ type: "ExtensionRecord", record_id: uuid(1), record: null } as any);
    store.changed();
    await wait();
    expect(reads()).toBeGreaterThan(before);
    screen.dispose?.();
    screen.el.remove();
  });

  it("shows a tab opened again with its last render while the new one loads", async () => {
    const { host, store } = await community("recipes");
    await host.viewAction("recipes", "recipes", "save", { ...BANANA_BREAD }, "new");
    const nav = { go: vi.fn() } as unknown as Nav;
    const open = () => { const screen = extensionViewScreen(store, nav, viewRoute("recipes", "recipes")); document.body.append(screen.el); return screen; };
    const close = (screen: ReturnType<typeof open>) => { screen.dispose?.(); screen.el.remove(); };

    const first = open();
    expect(first.el.textContent).toContain("Loading");
    for (let i = 0; i < 5; i++) await settle();
    expect(first.el.textContent).not.toContain("Loading");
    close(first);

    const again = open();
    expect(again.el.textContent).not.toContain("Loading");
    close(again);
    // An update starts the extension again, with nothing kept from before.
    await host.disable("recipes");
    await host.enable("recipes");
    await settle();
    const restarted = open();
    expect(restarted.el.textContent).toContain("Loading");
    close(restarted);
  });

  it("moves the records version once for an action, however many records it writes", async () => {
    const { host, store } = await community("recipes");
    const before = store.extensionRecordsVersion;
    const action = host.viewAction("recipes", "recipes", "save", { ...BANANA_BREAD }, "new");
    // Changes from the feed while it runs wait for it.
    store.apply({ type: "ExtensionRecord", record_id: uuid(1), record: null } as any);
    expect(store.extensionRecordsVersion).toBe(before);
    await action;
    expect(store.extensionRecordsVersion).toBe(before + 1);
  });
});

// A note open in source mode, with helpers to type at its end and read the
// reference picker.
async function sourceEditor(store: Store, nav: Nav, pageId: string) {
  const screen = pageScreen(store, nav, pageId);
  document.body.append(screen.el);
  const cycle = async () => {
    screen.shortcut!(new KeyboardEvent("keydown", { key: "e", ctrlKey: true }));
    await settle();
  };
  await settle();
  screen.el.querySelector<HTMLButtonElement>("button[aria-label=Source]")!.click();
  await settle();
  await vi.waitFor(() => expect(screen.el.querySelector(".source-host .cm-editor")).not.toBeNull(), { timeout: 10000 });
  const view = EditorView.findFromDOM(screen.el.querySelector<HTMLElement>(".source-host .cm-editor")!)!;
  // jsdom does no layout; the picker places itself under the cursor.
  Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
  view.focus();
  return {
    screen, view, cycle,
    options: () => [...document.querySelectorAll(".ref-picker .ref-option")].map((o) => `${o.querySelector("svg") ? "[icon]" : ""}${o.textContent}`),
    enter: () => view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })),
    typeAtEnd: (text: string) => {
      const end = view.state.doc.length;
      view.dispatch({ changes: { from: end, insert: text }, selection: { anchor: end + text.length } });
    }
  };
}

describe("note references", () => {
  it("inserts the record picked after @, people: or task: and shows it as a pill with the claim's icon", async () => {
    const references = [{ prefix: "@", icon: "user", collection: "people", title: "name", view: "people" }];
    const { call, store, server } = await running("", [], { collections: { people: { schema: { type: "object" } } }, references });
    const tart = (await call("records.create", "people", { name: "Lemon Tart" })) as { id: string };
    const plum = (await call("records.create", "people", { name: "Plum" })) as { id: string };
    server.state.pages.push({ id: "n1", title: "Met", body: "", updated_at: "2026-11-01T10:00:00Z" });
    server.state.tasks.push({ id: "t1", title: "Call Anna", status: "inbox", record_refs: ["aquamarine/note-n1"] });
    await store.refresh();
    const nav = { page: vi.fn(), newPage: vi.fn(), replace: vi.fn(), go: vi.fn() } as unknown as Nav;
    const { screen, view, cycle, options, enter, typeAtEnd } = await sourceEditor(store, nav, "n1");
    // The note lists the task that links it.
    await vi.waitFor(() => expect([...screen.el.querySelectorAll(".note-links li")].map((li) => li.textContent)).toEqual(["Call Annatask"]));

    typeAtEnd("Note:");
    // The note being edited is not offered.
    await vi.waitFor(() => expect(options()).toEqual(["[icon]Home"]));
    enter();
    expect(view.state.doc.toString()).not.toContain("aquamarine:");
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "" } });

    typeAtEnd("Lunch with @le");
    await vi.waitFor(() => expect(options()).toEqual(["[icon]Lemon Tart"]));
    enter();
    expect(view.state.doc.toString()).toBe(`Lunch with [@Lemon Tart](aquamarine:probe/${tart.id}) `);
    expect(document.querySelector(".ref-picker")).toBeNull();

    typeAtEnd("and People:pl");
    await vi.waitFor(() => expect(options()).toEqual(["[icon]Plum"]));
    enter();
    typeAtEnd("about task:ca");
    await vi.waitFor(() => expect(options()).toEqual(["[icon]Call Anna"]));
    enter();
    expect(view.state.doc.toString()).toBe(`Lunch with [@Lemon Tart](aquamarine:probe/${tart.id}) and [@Plum](aquamarine:probe/${plum.id}) about [Call Anna](aquamarine:aquamarine/task-t1) `);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: `Lunch with [@Lemon Tart](aquamarine:probe/${tart.id}) about [Call Anna](aquamarine:aquamarine/task-t1) ` } });

    await call("records.update", "people", tart.id, { name: "Lemon Meringue" });
    await cycle();
    const pills = (root: string) => [...screen.el.querySelectorAll(`${root} a.ref`)].map((a) => `${a.querySelector(".ref-icon svg") ? "[icon]" : ""}${a.textContent}`);
    await vi.waitFor(() => expect(pills(".prose")).toEqual(["[icon]Lemon Meringue", "[icon]Call Anna"]));
    screen.el.querySelector<HTMLAnchorElement>("a.ref")!.click();
    expect(nav.go).toHaveBeenCalledWith(viewRoute("probe", "people", tart.id));

    await cycle();
    await vi.waitFor(() => expect(pills(".rich")).toEqual(["[icon]Lemon Meringue", "[icon]Call Anna"]));
    screen.dispose!();
  });

  it("makes the line before @ and an agent's name a task for that agent, and links the task in its place", async () => {
    const { store, server } = await running("", []);
    server.state.agents.push({ user_id: "agent-1", name: "Scout", owner_id: "u1", owner_name: "Ada", yours: true, memory_page_id: null, created_at: "2026-12-18T10:00:00Z" });
    server.state.pages.push({ id: "n1", title: "Trip", body: "", updated_at: "2026-11-01T10:00:00Z" });
    await store.refresh();
    await vi.waitFor(() => expect(store.agents.map((a) => a.name)).toEqual(["Scout"]));
    const nav = { page: vi.fn(), newPage: vi.fn(), replace: vi.fn(), go: vi.fn() } as unknown as Nav;
    const { screen, view, options, enter, typeAtEnd } = await sourceEditor(store, nav, "n1");

    typeAtEnd("- [ ] Book  flights @sc");
    await vi.waitFor(() => expect(options()).toEqual(["[icon]ScoutAgent"]));
    enter();
    await vi.waitFor(() => expect(server.state.tasks.at(-1)).toMatchObject({ title: "Book flights", assignee_id: "agent-1", page_id: "n1" }));
    const task = server.state.tasks.at(-1).id;
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe(`- [ ] [Book flights](aquamarine:aquamarine/task-${task}) `));
    screen.dispose!();
  });

  it("lists people, notes and tasks after @ and projects after +, opening on Tab or a name, and never in code or mid-word", async () => {
    const references = [{ prefix: "@", icon: "user", collection: "people", title: "name", view: "people" }];
    const { call, store, server } = await running("", [], { collections: { people: { schema: { type: "object" } } }, references });
    const ann = (await call("records.create", "people", { name: "Ann Lee" })) as { id: string };
    server.state.pages.push(
      { id: "n1", title: "Met", body: "", updated_at: "2026-11-01T10:00:00Z" },
      { id: "n2", title: "Annual review", body: "", updated_at: "2026-11-01T10:00:00Z" }
    );
    server.state.tasks.push({ id: "t1", title: "Annotate draft", status: "inbox", record_refs: [] });
    server.state.projects.push({ id: "pr1", name: "Garden", color: "gray", keyword: null, archived_at: null, position: 0 });
    await store.refresh();
    const nav = { page: vi.fn(), newPage: vi.fn(), replace: vi.fn(), go: vi.fn() } as unknown as Nav;
    const { screen, view, options, enter, typeAtEnd } = await sourceEditor(store, nav, "n1");
    const tab = () => view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    const hint = () => screen.el.querySelector(".source-host .slash-hint")?.textContent ?? null;

    typeAtEnd("with @");
    expect(hint()).toBe("Tab to link");
    await settle();
    expect(document.querySelector(".ref-picker")).toBeNull();
    tab();
    await vi.waitFor(() => expect(options().length).toBeGreaterThan(0));
    typeAtEnd("ann");
    await vi.waitFor(() => expect(options()).toEqual(["[icon]Ann Lee", "[icon]Annual review", "[icon]Annotate draft"]));
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    enter();
    expect(view.state.doc.toString()).toBe("with [[Annual review]]");

    typeAtEnd(" and @ann");
    await vi.waitFor(() => expect(options()[0]).toBe("[icon]Ann Lee"));
    enter();
    typeAtEnd("for +gar");
    await vi.waitFor(() => expect(options()).toEqual(["[icon]Garden"]));
    enter();
    expect(view.state.doc.toString()).toBe(`with [[Annual review]] and [@Ann Lee](aquamarine:probe/${ann.id}) for [Garden](aquamarine:aquamarine/project-pr1) `);

    // `back` puts the cursor that many characters before the end.
    for (const [text, back] of [["\nmail a@ann", 0], ["\nC++", 0], ["\nsee x/@ann", 0], ["\ncall +61 400", 0], ["\nscore +1", 0],["\nrun `a @` now", 5], ["\n```\n@", 0]] as const) {
      typeAtEnd(text);
      view.dispatch({ selection: { anchor: view.state.doc.length - back } });
      await settle();
      expect([text, hint(), document.querySelector(".ref-picker")]).toEqual([text, null, null]);
    }
    screen.dispose!();
  });

  it("lists the notes, tasks, events and records that link a record in the extension's view without the extension reading them", async () => {
    const { host, store, server, call } = await running(`
      aquamarine.views.register({ id: "v", name: "V", render: ({ path }) => aquamarine.ui.mentions(path, { empty: "Nobody yet" }) });
      aquamarine.views.register({ id: "leak", name: "Leak", render: () => '<form><textarea name="t" data-mentions="r1"></textarea><select name="s"><option data-ref="aquamarine/task-t1"></option></select></form>' });
    `, [], {
      collections: { people: { schema: { type: "object" } }, meetups: { schema: { type: "object" } } },
      references: [{ prefix: "@", collection: "people", title: "name", view: "v" }],
      links: [{ collection: "meetups", fields: ["refs"], title: "summary", record: "person_ids" }]
    });
    server.state.pages.push(
      { id: "n1", title: "Lunch <3", body: "with [@Anna](aquamarine:probe/r1)", updated_at: "2026-11-01T10:00:00Z" },
      { id: "n2", title: "Other", body: "with [@Anna](aquamarine:people/r1)", updated_at: "2026-11-01T10:00:00Z" }
    );
    server.state.tasks.push({ id: "t1", title: "Call Anna", status: "inbox", record_refs: ["probe/r1"] }, { id: "t2", title: "Unrelated", status: "inbox", record_refs: [] });
    server.state.events.push({ id: "ev1", title: "Dinner", starts_at: "2026-11-03T18:00:00Z", ends_at: "2026-11-03T20:00:00Z", record_refs: ["probe/r1"] });
    await call("records.create", "meetups", { person_ids: ["p9"], summary: "Picnic", refs: ["probe/r1"] });
    await call("records.create", "meetups", { person_ids: ["p9"], summary: "Elsewhere", refs: ["probe/r2"] });
    const shown = async (path: string) => {
      const el = document.createElement("div");
      el.innerHTML = await fillHostParts(prepareHtml(sanitizeView(await host.renderView("probe", "v", path)), store), store, "probe");
      return el;
    };
    const r1 = await shown("r1");
    expect([...r1.querySelectorAll("button[data-note]")].map((b) => `${b.getAttribute("data-note")}:${b.textContent}`)).toEqual(["n1:Lunch <3"]);
    expect([...r1.querySelectorAll("button[data-ref]")].map((b) => `${b.getAttribute("data-ref")}:${b.textContent}`))
      .toEqual(["aquamarine/task-t1:Call Anna", "aquamarine/event-ev1:Dinner", "probe/p9:Picnic"]);
    expect((await shown("r3")).textContent).toBe("Nobody yet");
    await expect(call("notes.mentioning", "r1")).rejects.toThrow(/read:notes/);
    await expect(call("notes.words", "n1")).rejects.toThrow(/read:notes/);

    const leak = document.createElement("div");
    leak.innerHTML = await fillHostParts(prepareHtml(sanitizeView(await host.renderView("probe", "leak", "")), store), store, "probe");
    const form = leak.querySelector("form")!;
    expect(form.querySelector("textarea")).not.toBeNull();
    expect([...new FormData(form).values()].join("")).not.toMatch(/Lunch|Call Anna/);
  });

  it("puts an extension's yearly event on the calendar and lets it change only its own", async () => {
    const { server, call } = await running("", ["read:calendar", "write:calendar"]);
    const r1 = crypto.randomUUID();
    const made = await call("calendar.create", { title: "Anna's birthday", starts_at: "2000-03-14T00:00:00Z", ends_at: "2000-03-15T00:00:00Z", all_day: true, recurrence: "yearly", record_id: r1 }) as CalendarEvent;
    expect(server.state.events.at(-1)).toMatchObject({ extension_id: "probe", record_id: r1, recurrence: "yearly" });
    // Activity credits the write to the extension, not the member.
    expect(server.state.requests.find((r) => r.method === "POST" && r.path === "/calendar_events")?.headers["X-Aquamarine-Extension"]).toBe("probe");
    expect((await call("calendar.list", { record_id: r1 }) as CalendarEvent[]).map((e) => e.id)).toEqual([made.id]);

    await call("calendar.update", made.id, { location: "Park" });
    expect(server.state.events.at(-1)).toMatchObject({ title: "Anna's birthday", location: "Park" });

    server.state.events.push({ id: "mine", title: "Dentist", starts_at: "2026-11-03T10:00:00Z", ends_at: "2026-11-03T11:00:00Z" });
    await expect(call("calendar.delete", "mine")).rejects.toThrow(/no event/);
    await call("calendar.delete", made.id);
    expect(server.state.events.map((e: CalendarEvent) => e.id)).toEqual(["mine"]);
  });

  // People puts a birthday on the calendar by listing the person's events
  // first, then making, moving or deleting one.
  it("keeps an extension's calendar changes made offline and sends them once, under the id it was given", async () => {
    const { server, store, call } = await running("", ["read:calendar", "write:calendar"]);
    const [anna, ben] = [crypto.randomUUID(), crypto.randomUUID()];
    server.state.events.push({ id: "old", title: "Ben's birthday", starts_at: "2000-05-01T00:00:00Z", ends_at: "2000-05-02T00:00:00Z", all_day: true, recurrence: "yearly", extension_id: "probe", record_id: ben });
    expect(await call("calendar.list", { record_id: anna })).toEqual([]);

    server.state.down = true;
    // Never listed on this device: an empty answer would make a second birthday.
    await expect(call("calendar.list", { record_id: ben })).rejects.toThrow();
    expect(await call("calendar.list", { record_id: anna })).toEqual([]);
    const made = await call("calendar.create", { title: "Anna's birthday", starts_at: "2000-03-14T00:00:00Z", ends_at: "2000-03-15T00:00:00Z", all_day: true, recurrence: "yearly", record_id: anna }) as CalendarEvent;
    expect((await call("calendar.list", { record_id: anna }) as CalendarEvent[]).map((e) => e.id)).toEqual([made.id]);
    await call("calendar.update", made.id, { location: "Park" });
    expect(await call("calendar.list", { record_id: anna })).toMatchObject([{ id: made.id, location: "Park" }]);

    server.state.down = false;
    await store.refresh();
    await vi.waitFor(() => expect(store.pending).toBe(0));
    expect(server.state.events.filter((e: CalendarEvent) => e.record_id === anna)).toMatchObject([{ id: made.id, title: "Anna's birthday", location: "Park", extension_id: "probe" }]);
  });

  it("deletes a task the extension made, and says so when the server refuses another", async () => {
    const { server, store, call } = await running("", ["read:tasks", "write:tasks"]);
    server.state.tasks.push({ id: uuid(90), title: "Buy stakes", status: "inbox", position: 2, tags: [] });
    const made = await call("tasks.create", { title: "Cancel or keep Netflix?" }) as { id: string };

    await expect(call("tasks.delete", uuid(90))).rejects.toThrow(/Probe has no task/);
    await call("tasks.delete", made.id);
    expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(["Buy milk", "Buy stakes"]);
    expect(store.tasks.has(made.id)).toBe(false);
  });

  // People's "Add a task" and Subscriptions' renewal reminders make tasks.
  it("keeps an extension's task changes made offline, shows them at once, and sends them with its own session", async () => {
    const { server, store, call } = await running("", ["read:tasks", "write:tasks"]);
    server.state.tasks.push({ id: uuid(90), title: "Buy stakes", status: "inbox", position: 2, tags: [] });
    await store.refresh();
    server.state.down = true;
    const made = await call("tasks.create", { title: "Call Anna", due_on: "2026-12-20" }) as { id: string };
    expect(store.tasks.get(made.id)).toMatchObject({ title: "Call Anna", due_on: "2026-12-20" });
    await call("tasks.update", made.id, { due_on: "2026-12-21" });
    expect(await call("tasks.get", made.id)).toMatchObject({ title: "Call Anna", due_on: "2026-12-21" });
    // Offline, the device can't tell that the extension made the person's own task.
    await expect(call("tasks.delete", uuid(90))).rejects.toThrow(/reach the server/);
    await expect(call("tasks.update", uuid(91), { due_on: "2026-12-22" })).rejects.toThrow(/reach the server/);
    await store.flush();

    server.state.down = false;
    await store.refresh();
    await vi.waitFor(() => expect(store.pending).toBe(0));
    expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(["Buy milk", "Buy stakes", "Call Anna"]);
    expect(store.tasks.has(uuid(90))).toBe(true);
    expect(server.state.tasks.filter((t: { title: string }) => t.title === "Call Anna")).toMatchObject([{ id: made.id, due_on: "2026-12-21", extension_id: "probe" }]);
    expect(store.tasks.get(made.id)).toMatchObject({ due_on: "2026-12-21" });
  });

  it("says once that a task another member deleted kept none of an extension's changes queued for it", async () => {
    const { server, store, call } = await running("", ["read:tasks", "write:tasks"]);
    server.state.tasks.push({ id: uuid(90), title: "Buy stakes", status: "inbox", position: 2, tags: [] });
    await store.refresh();
    const refusals: string[] = [];
    store.addEventListener("refused", (e) => refusals.push((e as CustomEvent<string>).detail));
    server.state.down = true;
    await call("tasks.update", uuid(90), { due_on: "2026-12-21" });
    await call("tasks.update", uuid(90), { title: "Buy bean stakes" });
    await store.flush();

    server.state.tasks = server.state.tasks.filter((t: { id: string }) => t.id !== uuid(90));
    server.state.down = false;
    await store.refresh();
    await vi.waitFor(() => expect(store.pending).toBe(0));
    expect(refusals).toEqual(["This task was deleted, so your change wasn't saved."]);
    await vi.waitFor(() => expect(store.tasks.has(uuid(90))).toBe(false));
  });

  // The server's rule parser decides what a calendar can repeat by; the host
  // lets through what it would draw and refuses the rest before the request.
  it.each([
    ["weekly", true], ["monthly", true], ["yearly", true], ["FREQ=MONTHLY;INTERVAL=3", true],
    ["FREQ=WEEKLY;INTERVAL=2;BYDAY=MO", true], ["RRULE:FREQ=YEARLY;COUNT=5", true],
    ["", false], [12, false], ["sometimes", false], ["FREQ=HOURLY", false], ["FREQ=MONTHLY;INTERVAL=100", false], ["FREQ=MONTHLY;BYMONTHDAY=15", false]
  ])("an extension's event repeating by %j is allowed: %s", async (recurrence, allowed) => {
    const { server, call } = await running("", ["write:calendar"]);
    const made = call("calendar.create", { title: "Rent", starts_at: "2026-01-31T00:00:00Z", ends_at: "2026-02-01T00:00:00Z", all_day: true, recurrence });
    if (allowed) {
      await made;
      expect(server.state.events.at(-1)).toMatchObject({ title: "Rent", recurrence });
    } else {
      await expect(made).rejects.toThrow(/recurrence must be/);
      expect(server.state.events).toEqual([]);
    }
  });

  it("stores an image only as ciphertext and draws it where the view placed it", async () => {
    const { host, store, server, call } = await running(`
      aquamarine.views.register({ id: "v", name: "V", render: ({ path }) => aquamarine.ui.image(path.replace("/", "#"), { alt: "Anna" }) + aquamarine.ui.imageInput("photo") });
    `, []);
    const photo = `data:image/png;base64,${btoa("not really a png")}`;
    const handle = await call("files.put", photo) as string;
    expect(JSON.stringify(server.state.files)).not.toContain(btoa("not really a png"));
    expect(await call("files.get", handle)).toBe(photo);
    await expect(call("files.put", "data:text/html;base64,PGI+")).rejects.toThrow(/PNG, JPEG/);

    const el = document.createElement("div");
    el.innerHTML = await fillHostParts(prepareHtml(sanitizeView(await host.renderView("probe", "v", handle.replace("#", "/"))), store), store, "probe");
    expect(el.querySelector("img")!.getAttribute("src")).toBe(photo);
    expect(el.querySelector("img")!.getAttribute("alt")).toBe("Anna");
    expect(el.querySelector("input[type=file][data-image-input]")).not.toBeNull();
    expect(el.querySelector<HTMLInputElement>("input[type=hidden]")!.name).toBe("photo");

    await call("files.delete", handle);
    expect(server.state.files).toEqual([]);
  });

  it("keeps an attached image as a workspace file a note can show, which the extension cannot delete", async () => {
    const { call, server, store } = await running("", []);
    const bytes = "x".repeat(2 * 1024 * 1024);
    const photo = `data:image/jpeg;base64,${btoa(bytes)}`;
    // Node's File and Blob: jsdom's have no arrayBuffer().
    vi.stubGlobal("File", NodeFile);
    vi.stubGlobal("Blob", NodeBlob);
    const stored = await call("files.put", photo, { attach: true, name: "studio/sunset.jpg" }).finally(() => vi.unstubAllGlobals()) as { handle: string; name: string };
    expect(stored.name).toBe("sunset.jpg");
    expect(server.state.attachments).toMatchObject([{ id: stored.handle.slice("attachment:".length), name: "sunset.jpg", content_type: "image/jpeg", sealed: false }]);
    expect(store.attachments.find("sunset.jpg")?.id).toBe(stored.handle.slice("attachment:".length));
    expect(await call("files.get", stored.handle)).toBe(photo);
    await expect(call("files.delete", stored.handle)).rejects.toThrow(/a note may show them/);
    expect(server.state.attachments).toHaveLength(1);
  });

  // ui.imageInput's `original` sends the photo whole, past the 256 KB a form may
  // hold otherwise; only images count, and 25 MB is the limit for all of them.
  it("takes a form with full-size photos up to 25 MB between them, and no other large field", () => {
    let send: (m: unknown) => void = () => {};
    const acted: string[] = [];
    connectFrame({ el: document.createElement("div"), destroy: () => {}, post: () => {}, onMessage: (fn) => { send = fn; } },
      { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], act: (action) => acted.push(action) });
    const url = (type: string, chars: number) => `data:${type};base64,${"A".repeat(chars)}`;
    const kb = 1024;
    const cases: [string, Record<string, string>][] = [
      ["page", { name: "Soup", page: url("text/html", 300 * kb) }],
      ["one", { name: "Soup", photo: url("image/jpeg", 20 * kb * kb) }],
      ["two", { a: url("image/jpeg", 18 * kb * kb), b: url("image/png", 18 * kb * kb) }],
      ["five", Object.fromEntries([1, 2, 3, 4, 5].map((i) => [`p${i}`, url("image/webp", 300 * kb)]))]
    ];
    for (const [action, data] of cases) send({ t: "act", action, data });
    expect(acted).toEqual(["one"]);
  });

  it("shows a reference whose record cannot be read by its saved label, marked missing", async () => {
    const { store, server } = await running("", [], { collections: { people: { schema: { type: "object" } } }, references: [{ prefix: "@", collection: "people", title: "name", view: "people" }] });
    server.state.pages.push({ id: "n1", title: "Met", body: "Lunch with [@Anna](aquamarine:probe/gone) and [@Bo](aquamarine:unknown/x1)", updated_at: "2026-11-01T10:00:00Z" });
    await store.refresh();
    const screen = pageScreen(store, { page: vi.fn(), go: vi.fn() } as unknown as Nav, "n1");
    document.body.append(screen.el);
    await vi.waitFor(() => expect([...screen.el.querySelectorAll("a.ref.missing")].map((a) => a.textContent)).toEqual(["@Anna", "@Bo"]));
    screen.dispose!();
  });

  it("links names the AI finds to People and Recipes entries, on Auto only when the server named the entry", async () => {
    const asked: AiSuggestionRequest[] = [];
    const { host, server, store } = await community("people", (path, body) => {
      if (path === "/ai/settings") return { ai_enabled: true, ready: true, providers: [], servers: [], ai_instructions: "" };
      if (path !== "/ai/suggestions") return [];
      const request = body as AiSuggestionRequest;
      asked.push(request);
      const p = request.paragraphs[0];
      const span = (words: string) => [p.text.indexOf(words), p.text.indexOf(words) + words.length];
      const recipe = request.candidates?.find((c) => c.kind === "record");
      return { suggestions: [
        { paragraph_id: p.id, span: span("greg"), kind: "person", fields: { title: "Greg", name: "Greg" }, blanks: [], confidence: 0.95, label: "Person · Greg" },
        { paragraph_id: p.id, span: span("banana bread"), kind: "link", fields: { title: "Banana bread" }, blanks: [], confidence: 0.7, label: "Link · Banana bread", ...(recipe ? { same_as: { id: recipe.id, p: 0.9 } } : {}) }
      ].filter((s) => s.span[0] >= 0) };
    });
    await host.install((await host.index()).find((e) => e.id === "recipes")!);
    await host.enable("recipes");
    await settle();
    const greg = (await host.viewAction("people", "people", "save", { full_name: "Greg" }, "new")).path;
    const bread = (await host.viewAction("recipes", "recipes", "save", BANANA_BREAD, "new")).path;
    server.me.user.ai_enabled = true;
    server.state.pages.push({ id: "n1", title: "Weekend", body: "", updated_at: "2026-11-01T10:00:00Z" });
    await store.refresh();
    // The AI's underlines alone, so the device's own matches do not take the words first.
    saveSuggestions(store, false);
    // A new person could be added without asking, but Greg is already in People.
    saveAutonomy(store, "person", "auto");
    saveAutonomy(store, "link", "auto");
    const { screen, view, typeAtEnd } = await sourceEditor(store, { page: vi.fn(), go: vi.fn() } as unknown as Nav, "n1");
    typeAtEnd("Baking banana bread with greg.\n");

    await vi.waitFor(() => expect(view.state.doc.toString()).toContain(`[%Banana bread](aquamarine:recipes/${bread})`), { timeout: 5000 });
    expect(asked[0].candidates).toEqual(expect.arrayContaining([
      { id: `people/${greg}`, kind: "person", title: "Greg", collection: "People" },
      { id: `recipes/${bread}`, kind: "record", title: "Banana bread", collection: "Recipes" }
    ]));
    await vi.waitFor(() => expect(screen.el.querySelector(".suggest-line")?.textContent).toContain("Added automatically"));
    await vi.waitFor(() => expect(proposals(screen.el).map((d) => d.ariaLabel)).toEqual(["Link to Greg"]));
    proposals(screen.el)[0].click();
    expect(shownButtons()).toEqual(["Link to Greg (People)", "Add to People", "Dismiss", "More options"]);
    choose("Link to Greg (People)");
    expect(view.state.doc.toString()).toBe(`Baking [%Banana bread](aquamarine:recipes/${bread}) with [@Greg](aquamarine:people/${greg}).\n`);
    expect(server.state.records.filter((r: any) => r.collection === "people")).toHaveLength(1);
    screen.dispose!();
    localStorage.clear();
  });

  it("offers a person in a note that was opened before People started, as on a reload", async () => {
    const { host, server, store } = await community("people", () => []);
    await host.viewAction("people", "people", "save", { full_name: "Greta Holm" }, "new");
    server.state.pages.push({ id: "n1", title: "Week", body: "", updated_at: "2026-11-01T10:00:00Z" });
    await store.refresh();
    await host.disable("people");
    const { screen, typeAtEnd } = await sourceEditor(store, { page: vi.fn(), go: vi.fn() } as unknown as Nav, "n1");
    typeAtEnd("Lunch with Greta Holm\n\nMore\n");
    await settle();
    await host.enable("people");
    await vi.waitFor(() => expect(proposals(screen.el).map((d) => d.ariaLabel)).toEqual(["Link Greta Holm"]), { timeout: 5000 });
    screen.dispose!();
    localStorage.clear();
  }, 15000);

  it("links a lower-case name inside a task's words, and linking the task moves the person onto it", async () => {
    const { host, server, store } = await community("people", (path, body) => {
      if (path === "/ai/settings") return { ai_enabled: true, ready: true, providers: [], servers: [], ai_instructions: "" };
      if (path !== "/ai/suggestions") return [];
      const request = body as AiSuggestionRequest;
      const p = request.paragraphs[0];
      if (!p.text.startsWith("meet with")) return { suggestions: [] };
      const alice = request.candidates?.find((c) => c.kind === "person");
      const task = { paragraph_id: p.id, span: [0, p.text.length], kind: "task", fields: { title: "Meet Alice" }, blanks: ["due_on"], confidence: 0.8, label: "Task · Meet Alice" };
      // Once linked, the name is no longer a suggestion of its own, and the
      // server leaves out what the device sends as already underlined.
      const shown = (request.known ?? []).some((k) => k.kind !== "date" && k.span[0] < 15 && 10 < k.span[1]);
      if (!p.text.startsWith("meet with alice") || shown) return { suggestions: [task] };
      return { suggestions: [
        task,
        { paragraph_id: p.id, span: [10, 15], kind: "person", fields: { title: "Alice", name: "Alice" }, blanks: [], confidence: 0.9, label: "Person · Alice", ...(alice ? { same_as: { id: alice.id, p: 0.95 } } : {}) }
      ] };
    });
    const alice = (await host.viewAction("people", "people", "save", { full_name: "Alice" }, "new")).path;
    server.me.user.ai_enabled = true;
    server.state.pages.push({ id: "n1", title: "Week", body: "", updated_at: "2026-11-01T10:00:00Z" });
    server.state.tasks.push({ id: "t9", title: "Meet Alice", status: "inbox", position: 1, tags: [] });
    await store.refresh();
    saveAutonomy(store, "link", "auto");
    const { screen, view, typeAtEnd } = await sourceEditor(store, { page: vi.fn(), go: vi.fn() } as unknown as Nav, "n1");
    typeAtEnd("meet with alice on friday\n");

    await vi.waitFor(() => expect(view.state.doc.toString()).toBe(`meet with [@Alice](aquamarine:people/${alice}) on friday\n`), { timeout: 5000 });
    await vi.waitFor(() => expect([...screen.el.querySelectorAll(".suggest-line")].map((l) => l.textContent)).toEqual(["Added automatically Undo"]));
    await vi.waitFor(() => expect(proposals(screen.el).map((d) => d.ariaLabel)).toEqual(["Link to Meet Alice"]));
    proposals(screen.el)[0].click();
    // The task's card opens with linking to the task as its primary action.
    expect(document.querySelector(".suggest-menu")?.textContent).toContain("Same as Meet Alice");
    choose("Link");
    // The day stays beside the task link, and Alice goes onto the task.
    expect(view.state.doc.toString()).toBe("[meet with @Alice](aquamarine:aquamarine/task-t9) on friday\n");
    expect(store.tasks.get("t9")!.record_refs).toEqual([`people/${alice}`]);
    // Words linked to the task are not offered as a new task again.
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.el.querySelector(".source-host .suggest-ai")).toBeNull();
    screen.dispose!();
    localStorage.clear();
  }, 15000);

  it("adds a task on Auto with the people its paragraph names", async () => {
    // The Friday written is the AI's day, 20 November.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 16, 9) });
    onTestFinished(() => { vi.useRealTimers(); });
    const { host, server, store } = await community("people", (path, body) => {
      if (path === "/ai/settings") return { ai_enabled: true, ready: true, providers: [], servers: [], ai_instructions: "" };
      if (path !== "/ai/suggestions") return [];
      const p = (body as AiSuggestionRequest).paragraphs[0];
      if (!p.text.startsWith("meet with alice")) return { suggestions: [] };
      return { suggestions: [{ paragraph_id: p.id, span: [0, p.text.length], kind: "task", fields: { title: "Meet Alice", due_on: "2026-11-20" }, blanks: [], confidence: 0.97, label: "Task · Meet Alice" }] };
    });
    const alice = (await host.viewAction("people", "people", "save", { full_name: "Alice" }, "new")).path;
    server.me.user.ai_enabled = true;
    server.state.pages.push({ id: "n1", title: "Week", body: "", updated_at: "2026-11-01T10:00:00Z" });
    await store.refresh();
    saveAutonomy(store, "task", "auto");
    const { screen, typeAtEnd } = await sourceEditor(store, { page: vi.fn(), go: vi.fn() } as unknown as Nav, "n1");
    // Not the line of the test above, whose answer is kept for the session.
    typeAtEnd("meet with alice this friday\n");

    const task = await vi.waitFor(() => {
      const t = server.state.tasks.find((x: { title: string }) => x.title === "meet Alice");
      expect(t).toBeDefined();
      return t;
    }, { timeout: 5000 });
    expect(task.record_refs).toEqual([`people/${alice}`]);
    screen.dispose!();
    localStorage.clear();
  }, 15000);

  it("adds a task the device finds on Auto with the people its paragraph names, without AI", async () => {
    const { host, server, store } = await community("people", () => []);
    const alice = (await host.viewAction("people", "people", "save", { full_name: "Alice" }, "new")).path;
    server.state.pages.push({ id: "n1", title: "Week", body: "", updated_at: "2026-11-01T10:00:00Z" });
    await store.refresh();
    const { screen, typeAtEnd } = await sourceEditor(store, { page: vi.fn(), go: vi.fn() } as unknown as Nav, "n1");
    typeAtEnd("call alice on friday\n");

    const task = await vi.waitFor(() => {
      expect(server.state.tasks.map((x: { title: string }) => x.title)).toContain("call alice");
      return server.state.tasks.find((x: { title: string }) => x.title === "call alice");
    }, { timeout: 5000 });
    expect(task.record_refs).toEqual([`people/${alice}`]);
    screen.dispose!();
    localStorage.clear();
  }, 15000);

  it("offers a lower-case name inside a task's words as a new person when no one in People has it", async () => {
    const { server, store } = await community("people", (path, body) => {
      if (path === "/ai/settings") return { ai_enabled: true, ready: true, providers: [], servers: [], ai_instructions: "" };
      if (path !== "/ai/suggestions") return [];
      const p = (body as AiSuggestionRequest).paragraphs[0];
      if (!p.text.startsWith("meet with alice")) return { suggestions: [] };
      return { suggestions: [
        { paragraph_id: p.id, span: [0, p.text.length], kind: "task", fields: { title: "Meet Alice" }, blanks: ["due_on"], confidence: 0.8, label: "Task · Meet Alice" },
        { paragraph_id: p.id, span: [10, 15], kind: "person", fields: { title: "Alice", name: "Alice" }, blanks: [], confidence: 0.8, label: "Person · Alice" }
      ] };
    });
    server.me.user.ai_enabled = true;
    server.state.pages.push({ id: "n1", title: "Week", body: "", updated_at: "2026-11-01T10:00:00Z" });
    await store.refresh();
    saveAutonomy(store, "task", "suggest");
    const { screen, view, typeAtEnd } = await sourceEditor(store, { page: vi.fn(), go: vi.fn() } as unknown as Nav, "n1");
    // Not the sentence of the test above, whose kept answer names its Alice.
    typeAtEnd("meet with alice on monday\n");

    const marks = await vi.waitFor(() => {
      const m = [...screen.el.querySelectorAll<HTMLElement>(".source-host .suggest-ai")].map((x) => x.textContent);
      expect(m).toContain("alice");
      return m;
    }, { timeout: 5000 });
    expect(marks.some((m) => m!.startsWith("meet with"))).toBe(true);
    // One dot for the line's two proposals, which lists them.
    expect(proposals(screen.el)).toHaveLength(1);
    proposals(screen.el)[0].click();
    choose("Add person: Alice");
    expect(shownButtons()).toEqual(["Add to People", "Dismiss", "More options"]);
    expect(view.state.doc.toString()).toBe("meet with alice on monday\n");
    // Dismissing someone not in People holds in every note, and says so.
    choose("Dismiss");
    await vi.waitFor(() => expect(screen.el.querySelector(".suggest-line")?.textContent).toBe("Dismissed in all notes Undo"));
    screen.dispose!();
    localStorage.clear();
  }, 15000);
});

describe("sandbox", () => {
  // The worker script runs in a fresh VM context whose global, like a
  // worker's, starts with a working fetch, and whose importScripts runs a
  // blob's text as the next classic script.
  it("removes the globals that reach past the API before the extension runs", () => {
    const posted: any[] = [];
    const blobs = new Map<string, string>();
    const global: Record<string, unknown> = {
      fetch: () => "net", XMLHttpRequest: class {}, WebSocket: class {}, postMessage: (m: unknown) => posted.push(m),
      Blob: class { text: string; constructor(parts: string[]) { this.text = parts.join(""); } },
      URL: { createObjectURL: (b: { text: string }) => { const url = `blob:${blobs.size}`; blobs.set(url, b.text); return url; }, revokeObjectURL: () => {} },
      importScripts: (url: string) => runInContext(blobs.get(url)!, context)
    };
    global.self = global;
    const context = createContext(global);
    const source = workerSource("function Object() {}\naquamarine.ui.html`<p>${1}</p>`; fetch('https://evil')", { manifest: { id: "x", name: "X", version: "1.0.0", collections: {} }, methods: ["settings.get"], appVersion: "0.1.0", apiVersion: 1 });
    runInContext(source, context);
    for (const name of DENIED_GLOBALS) expect(global[name]).toBeUndefined();
    expect(DENIED_GLOBALS).toEqual(expect.arrayContaining(["fetch", "XMLHttpRequest", "WebSocket", "importScripts", "indexedDB"]));
    expect(posted).toEqual([{ t: "error", message: expect.stringMatching(/fetch is not a function|fetch is not defined/) }]);
  });

  // community/people declares its own withoutNulls, as the runtime does.
  it("runs extension code that declares the same top-level names as the runtime, which it cannot reach", () => {
    const posted: any[] = [];
    const blobs = new Map<string, string>();
    const global: Record<string, unknown> = {
      postMessage: (m: unknown) => posted.push(m),
      Blob: class { text: string; constructor(parts: string[]) { this.text = parts.join(""); } },
      URL: { createObjectURL: (b: { text: string }) => { const url = `blob:${blobs.size}`; blobs.set(url, b.text); return url; }, revokeObjectURL: () => {} },
      importScripts: (url: string) => runInContext(blobs.get(url)!, context)
    };
    global.self = global;
    const context = createContext(global);
    const code = "if (typeof createGuest !== 'undefined') throw new Error('runtime reachable');\nconst withoutNulls = (o) => o;\nconst createUi = 1;";
    runInContext(workerSource(code, { manifest: { id: "x", name: "X", version: "1.0.0", collections: {} }, methods: [], appVersion: "0.1.0", apiVersion: 1 }), context);
    expect(posted).toEqual([{ t: "ready" }]);
  });

  // The app's own policy has to allow the frame's script by hash, or no
  // extension starts in the desktop app.
  it("lists the frame script's hash in the desktop app's policy", () => {
    const conf = JSON.parse(readFileSync(resolve(fileURLToPath(import.meta.url), "../../src-tauri/tauri.conf.json"), "utf8"));
    const hash = createHash("sha256").update(RELAY).digest("base64");
    expect(conf.app.security.csp).toMatch(new RegExp(`script-src [^;]*'sha256-${hash.replace(/[+/=]/g, "\\$&")}'`));
    expect(conf.app.security.csp).not.toMatch(/'unsafe-eval'/);
  });

  it("strips anything that would load a remote resource or run script from widget HTML", () => {
    const html = sanitizeWidget('<p onclick="x()">hi <img src="https://evil/leak?note=secret"> <a href="https://ok" style="color:red">link</a> <button data-command="total" data-other="1">go</button></p><script>1</script><iframe src="https://evil"></iframe>');
    expect(html).toBe('<p>hi  <a href="https://ok">link</a> <button data-command="total">go</button></p>');
  });
});

describe("ui.style", () => {
  it("keeps a sheet for the extension's own classes and refuses one that loads anything or styles the app", async () => {
    const good = ".probe-steps .ext-chips > li { color: var(--ink-3); } @media (max-width: 600px) { .probe-row { --probe-gap: 4px; } }";
    const refused: [string, RegExp][] = [
      ['@import "x.css"; .probe-a { color: red; }', /@import/],
      [".probe-a { background: url(https://evil/leak); }", /url\(\)/],
      ["@font-face { font-family: x; }", /@font-face/],
      [".probe-a { background: \\75 rl(x); }", /escapes/],
      [".ext-notice { color: red; }", /own classes/],
      [".probe-a, .btn-primary { color: red; }", /own classes/],
      [":root .probe-a { color: red; }", /page itself/],
      [".probe-a { --ink: red; }", /tokens/],
      [".probe-a { .x { color: red; } }", /nested/],
      [`.probe-a { content: "${"x".repeat(33 * 1024)}"; }`, /32 KB/]
    ];
    const { host } = await running(`aquamarine.ui.style(${JSON.stringify(good)});`);
    expect(host.styleOf("probe")).toBe(good);
    expect(host.errors.get("probe")).toBeUndefined();
    for (const [css, why] of refused) {
      const { host: other } = await running(`aquamarine.ui.style(${JSON.stringify(good)}); aquamarine.ui.style(${JSON.stringify(css)});`);
      expect(other.errors.get("probe")).toMatch(why);
      // A refused sheet leaves the last good one in place.
      expect(other.styleOf("probe")).toBe(good);
    }
  });
});

describe("a view action's toast", () => {
  it("puts ui.undo on the app's Undo list until the view closes, and shows a failed toast as a failure", async () => {
    clearUndo();
    const note = () => document.getElementById("note")!;
    let ran = 0;
    let close!: () => void;
    const closed = new Promise<void>((done) => (close = done));
    const undo = { action: "undo", value: "", label: "Undo" };
    viewNotice({ text: "Deleted book", undo }, async () => { ran++; return true; }, closed);
    expect(await undoLast()).toBe(true);
    expect(ran).toBe(1);

    viewNotice({ text: "Deleted book", undo }, async () => { ran++; return true; }, closed);
    close();
    await settle();
    expect(await undoLast()).toBe(false);
    expect(ran).toBe(1);

    viewNotice({ text: "Couldn't save", failed: true, undo: null }, null, closed);
    expect(note().className).toBe("note error");
    expect(note().textContent).toBe("Couldn't save");
  });
});

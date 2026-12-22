// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { settingsScreen } from "../src/screens/settings";
import { workflowsScreen } from "../src/screens/workflows_screen";
import type { Nav } from "../src/screens/shell";
import { CORE, keysFor } from "../src/collection_keys";
import { KeyError, type KeyBackend, type WorkflowKeyGrant, type WorkflowKeyRequest } from "../src/account_keys";
import { askForCopies, setFallback } from "../src/workflow_fallback";
import { preload } from "./preload";

beforeAll(() => preload("screens/settings/workflows"));

vi.mock("../src/platform.js", async (original) => ({ ...(await original<object>()), openExternal: vi.fn(), localFs: () => null, inTauri: () => false }));

const saved = { instructions: "Summarise yesterday's notes", fetches: false, remote_server_ids: [], enabled: true, failures: 0, last_run: null, next_run_at: null, starts: [], conditions: null, tool: null, tool_arguments: null };
const notesKey = (expires_at: string, expired = false) => ({
  collections: [{ extension_id: CORE, collection: "pages", key_version: 1, label: "Notes" }], expires_at, expired, web_search: false, search_after_read: false, save_after_read: false, provider_host: "api.anthropic.com", search_host: null
});
const brave = { kind: "brave", base_url: null, endpoint: "https://api.search.brave.com/res/v1/web/search", key_set: true, key_hint: "abcd" };

const rowOf = (el: ParentNode, text: string) => [...el.querySelectorAll<HTMLElement>(".row")].find((r) => r.querySelector("label")?.textContent === text)!;
// The whole of what a workflow's "Starts" cell says in short.
const startsOf = (el: ParentNode, name: string) => [...el.querySelectorAll<HTMLElement>(".workflows-row")].find((r) => button(r, name))!.querySelector<HTMLElement>(".workflows-starts")!.title;
const button = (el: ParentNode, text: string) => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text)!;
const wait = (ms = 20) => vi.advanceTimersByTimeAsync(ms);

// The grant the desktop's command answers, valid for the fake server.
function wrapped(request: WorkflowKeyRequest): WorkflowKeyGrant {
  const expires_at = new Date(Date.now() + request.days * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  return {
    collections: request.collections.map(([extension_id, collection, key_version]) => ({ extension_id, collection, key_version, ephemeral_public_key: "eph", wrapped_key: "v1.a.b" })),
    expires_at, provider_host: request.provider_host, web_search: request.web_search, saves: request.saves,
    search_after_read: request.search_after_read, save_after_read: request.save_after_read,
    ...(request.web_search ? { search_host: request.search_host! } : {})
  };
}

// Settings with Notes end-to-end encrypted in workspace a1. `desktop`: the
// app runs on a desktop that holds the whole account key and the Notes key,
// and its native dialog answers with `dialog`.
// `calendar`: Calendar is end-to-end encrypted too; `held`: the collections
// the desktop holds keys for, every one when left out.
async function open(options: Record<string, unknown> & { desktop?: boolean; dialog?: (r: WorkflowKeyRequest) => Promise<WorkflowKeyGrant>; section?: string; calendar?: boolean; held?: string[] } = {}) {
  const { desktop, dialog, section = "workflows", calendar, held, ...rest } = options;
  const server = fakeServer({ ai: {}, ...rest });
  server.state.encrypted[CORE] = calendar ? { pages: 1, calendar_events: 1 } : { pages: 1 };
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const keys = keysFor(store);
  const backend = (keys as unknown as { backend: KeyBackend }).backend;
  const command = vi.fn(dialog ?? (async (r: WorkflowKeyRequest) => wrapped(r)));
  // The dialog for several workflows at once.
  const batch = vi.fn(async (rs: WorkflowKeyRequest[]) => rs.map(wrapped));
  if (desktop) {
    vi.spyOn(keys, "holds").mockImplementation((_e: string, c: string) => !held || held.includes(c));
    vi.spyOn(keys, "grantsWorkflowKeys", "get").mockReturnValue(true);
    backend.workflowKey = command;
    backend.workflowKeys = batch;
  }
  const el = (section === "workflows" ? workflowsScreen(store, {} as Nav, "") : settingsScreen(store, section)).el;
  document.body.append(el);
  await wait();
  // The form offers encrypted collections once the keys are read; on a slow
  // machine that takes longer than one timer step.
  await keys.ready(true).catch(() => {});
  await wait();
  const form = () => el.querySelector<HTMLFormElement>("form:has(#workflow-name)")!;
  const box = (label: string) => [...form().querySelectorAll("label")].find((l) => l.textContent === label)?.querySelector("input") ?? null;
  const sent = (method: string, path: string) => server.state.requests.filter((r) => r.method === method && r.path === path).map((r) => r.body);
  const section_ = () => form().querySelector<HTMLElement>("[aria-labelledby=workflow-encrypted]");
  const type = (name: string, value: string) => {
    const field = form().querySelector<HTMLInputElement | HTMLTextAreaElement>(name)!;
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const submit = async () => { form().dispatchEvent(new Event("submit", { cancelable: true })); await wait(); };
  const pick = async (name: string, action: string) => {
    const trigger = el.querySelector<HTMLElement>(`[aria-label="${name} actions"]`)!;
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await wait();
    const entry = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].filter((i) => i.textContent === action).at(-1)!;
    entry.focus();
    entry.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await wait(450);
  };
  const edit = (name: string) => pick(name, "Edit");
  const answer = async (action: string) => {
    const ask = document.querySelector<HTMLElement>(".confirm")!;
    button(ask, action).click();
    await wait();
  };
  return { server, store, el, form, box, sent, section: section_, type, submit, edit, pick, answer, command, batch };
}

describe("a workflow's key to encrypted data", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); });
  afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ""; });

  it("makes a workflow, asks in the desktop's dialog and sends what the dialog stated as the grant", async () => {
    const { el, box, form, sent, type, submit, command } = await open({ desktop: true, ai: { web_search: brave } });
    button(el, "New workflow").click();
    await wait();
    type("#workflow-name", "Morning news");
    type("textarea", "Summarise yesterday's notes");
    box("Fetch web pages")!.click();
    // A workflow that fetches pages can't be given a key, and one being given a key can't fetch.
    expect(box("Notes")!.disabled).toBe(true);
    box("Fetch web pages")!.click();
    box("Notes")!.click();
    expect(box("Fetch web pages")!.disabled).toBe(true);
    const days = form().querySelector<HTMLSelectElement>("[aria-labelledby=workflow-encrypted] select")!;
    days.value = "7";
    days.dispatchEvent(new Event("change", { bubbles: true }));
    box("Allow web search")!.click();
    await submit();

    expect(command.mock.calls.map(([r]) => r)).toEqual([{
      server: "https://s", account_id: "a1", workflow_id: "w1", workflow_name: "Morning news", collections: [[CORE, "pages", 1]], days: 7,
      provider_host: "api.anthropic.com", holder_public_key: "holder-public-key", web_search: true, search_host: "api.search.brave.com", saves: false, shared: false,
      search_after_read: false, save_after_read: false
    }]);
    expect(sent("POST", "/workflows")[0]).toMatchObject({ name: "Morning news", fetches: false, remote_server_ids: [] });
    expect(sent("PUT", "/workflows/w1/key")).toEqual([await command.mock.results[0].value]);
    expect(startsOf(el, "Morning news")).toMatch(/ · reads encrypted Notes until \d+ \w{3} \d{4}$/);
  });

  it("offers search and save after reading under their parents, off at first, and sends both with the grant", async () => {
    const { el, box, form, sent, type, submit, command, server } = await open({ desktop: true, ai: { web_search: brave } });
    const searchAfter = () => box("Search after reading encrypted data");
    const saveAfter = () => box("Save after reading encrypted data");
    button(el, "New workflow").click();
    await wait();
    type("#workflow-name", "Morning news");
    type("textarea", "Summarise yesterday's notes");
    box("Notes")!.click();
    button(form(), "Auto").click();
    expect([searchAfter(), saveAfter()!.checked]).toEqual([null, false]);
    box("Allow web search")!.click();
    expect(searchAfter()!.checked).toBe(false);

    // A permission whose parent is turned off is not kept for when it comes back.
    searchAfter()!.click();
    saveAfter()!.click();
    box("Allow web search")!.click();
    button(form(), "Ask").click();
    expect([searchAfter(), saveAfter()]).toEqual([null, null]);
    box("Allow web search")!.click();
    button(form(), "Auto").click();
    expect([searchAfter()!.checked, saveAfter()!.checked]).toEqual([false, false]);

    searchAfter()!.click();
    saveAfter()!.click();
    await submit();
    expect(command.mock.calls[0][0]).toMatchObject({ web_search: true, saves: true, search_after_read: true, save_after_read: true });
    expect(sent("PUT", "/workflows/w1/key")[0]).toMatchObject({ search_after_read: true, save_after_read: true });
    expect(server.state.workflows[0].key).toMatchObject({ search_after_read: true, save_after_read: true });
  });

  it("on Renew starts both permissions from the copy and sends them again with the edit", async () => {
    const key = { ...notesKey("2027-01-06T11:00:00.000+11:00"), web_search: true, search_after_read: true, save_after_read: true, search_host: "api.search.brave.com" };
    const { box, section, edit, submit, sent, command } = await open({ desktop: true, ai: { web_search: brave }, workflows: [{ ...saved, level: "auto", id: "w1", name: "Morning news", key }] });
    await edit("Morning news");
    expect(box("Search after reading encrypted data")).toBeNull();
    button(section()!, "Renew").click();
    await wait();
    expect(["Allow web search", "Search after reading encrypted data", "Save after reading encrypted data"].map((l) => box(l)!.checked)).toEqual([true, true, true]);
    await submit();
    expect(command.mock.calls[0][0]).toMatchObject({ search_after_read: true, save_after_read: true });
    expect(sent("PATCH", "/workflows/w1")[0].key).toMatchObject({ search_after_read: true, save_after_read: true });
  });

  it("saves nothing of the grant when the dialog is cancelled, and says so", async () => {
    const cancel = async () => { throw new KeyError("declined", "cancelled"); };
    const { el, box, sent, type, submit, edit, server } = await open({ desktop: true, dialog: cancel, workflows: [{ ...saved, id: "w1", name: "Digest" }] });
    await edit("Digest");
    type("textarea", "Summarise this week's notes");
    box("Notes")!.click();
    await submit();
    expect(sent("PATCH", "/workflows/w1")).toEqual([]);
    expect(document.body.textContent).toContain("Nothing was saved: you cancelled giving the server the key.");

    button(el, "Cancel").click();
    await wait();
    button(document.querySelector<HTMLElement>(".confirm")!, "Discard").click();
    await wait();
    button(el, "New workflow").click();
    await wait();
    type("#workflow-name", "Morning news");
    type("textarea", "Summarise yesterday's notes");
    box("Notes")!.click();
    await submit();
    expect(server.state.workflows.map((w: { name: string; key?: unknown }) => [w.name, w.key ?? null])).toEqual([["Digest", null], ["Morning news", null]]);
    expect(sent("PUT", "/workflows/w2/key")).toEqual([]);
    expect(document.body.textContent).toContain("Created Morning news. It can't read encrypted data: you cancelled giving the server the key.");
  });

  it("shows an active copy on the row, in the form, on the collection's row in Encryption and on each keyed run", async () => {
    const key = notesKey("2027-01-06T11:00:00.000+11:00");
    const run = { id: "r1", conversation_id: "r1", prompt: "", reply: "Done.", status: "done", error: null, question: null, actions: [], created_at: "2026-12-07T07:00:00Z", keyed: true };
    const { el, box, section, edit } = await open({ desktop: true, workflows: [{ ...saved, id: "w1", name: "Morning news", key }], workflowRuns: { w1: [run, { ...run, id: "r2", keyed: false }] } });
    expect(startsOf(el, "Morning news")).toBe("Only when you run it · reads encrypted Notes until 6 Jan 2027");

    await edit("Morning news");
    expect([...el.querySelectorAll(".ai-history-thread .ai-run-when")].map((p) => p.textContent!.replace(/^.* at \d\d:\d\d/, ""))).toEqual([" · read encrypted Notes", ""]);
    expect(section()!.textContent).toContain("Reads encrypted Notes until 6 Jan 2027");
    // Until Renew, the choices stay closed; fetching and remote servers stay off.
    expect(box("Notes")).toBeNull();
    expect(box("Fetch web pages")!.disabled).toBe(true);
    expect(document.body.textContent).not.toContain("A workflow can't read them");
  });

  it("lists every workflow's copy on the collection's row in Encryption, with Remove where this member may", async () => {
    const { el, server, answer } = await open({
      section: "encryption",
      workflows: [{ ...saved, id: "w1", name: "Morning news", key: notesKey("2027-01-06T11:00:00.000+11:00") }],
      otherWorkflowKeys: [{ workflow_id: "w9", workflow_name: "Team digest", owner_name: "Bob", ...notesKey("2026-12-01T11:00:00.000+11:00", true), removable: false }]
    });
    const lines = () => [...el.querySelectorAll<HTMLElement>(".row")].filter((r) => r.querySelector(":scope > .hint")?.textContent?.includes("this key"));
    expect(lines().map((r) => [r.textContent!.replace("Remove", ""), !!button(r, "Remove")])).toEqual([
      ["The server holds a copy of this key for the workflow \"Morning news\" until 6 Jan 2027.", true],
      ["The server's copy of this key for Bob's workflow \"Team digest\" ended on 1 Dec 2026.", false]
    ]);
    const hint = (label: string) => rowOf(el, label).querySelector(".hint")!.textContent;
    expect([hint("Notes"), hint("Calendar event text")]).toEqual(["End-to-end encrypted, key 1. The server can read it for workflows. This device has no key", "Not end-to-end encrypted"]);
    button(lines()[0], "Remove").click();
    await wait();
    await answer("Remove");
    await wait();
    expect(server.state.requests.filter((r) => r.method === "DELETE").map((r) => r.path)).toEqual(["/workflows/w1/key"]);
    expect(lines()).toHaveLength(1);
    // The expired copy left does not count.
    expect(hint("Notes")).toBe("End-to-end encrypted, key 1. This device has no key");
  });

  it("in the browser says the desktop app is needed, shows the copy and still offers Turn off", async () => {
    const { el, box, section, edit, answer, sent } = await open({ workflows: [{ ...saved, id: "w1", name: "Morning news", key: notesKey("2027-01-06T11:00:00.000+11:00") }] });
    await edit("Morning news");
    expect(section()!.textContent).toContain("Needs a desktop app holding the key.");
    expect(box("Notes")).toBeNull();
    expect(button(section()!, "Renew")).toBeUndefined();
    button(section()!, "Turn off").click();
    await wait();
    await answer("Turn off");
    expect(sent("DELETE", "/workflows/w1/key")).toHaveLength(1);
    expect(section()!.textContent).not.toContain("Reads encrypted Notes");
    expect(startsOf(el, "Morning news")).toBe("Only when you run it");
  });

  it("renews an expired copy with the same dialog and sends the grant with the edit", async () => {
    const { el, box, section, edit, submit, sent, command } = await open({ desktop: true, workflows: [{ ...saved, id: "w1", name: "Morning news", key: notesKey("2026-12-01T11:00:00.000+11:00", true) }] });
    expect(startsOf(el, "Morning news")).toBe("Only when you run it · access to encrypted Notes ended 1 Dec 2026");
    await edit("Morning news");
    expect(section()!.textContent).toContain("Access to encrypted Notes ended 1 Dec 2026");
    button(section()!, "Renew").click();
    await wait();
    expect(box("Notes")!.checked).toBe(true);
    await submit();
    expect(command).toHaveBeenCalledTimes(1);
    expect(sent("PATCH", "/workflows/w1")).toEqual([expect.objectContaining({ instructions: saved.instructions, key: await command.mock.results[0].value })]);
    expect(startsOf(el, "Morning news")).toMatch(/reads encrypted Notes until/);
  });

  it("says before saving that an edit of the instructions removes the copy, and the server then drops it", async () => {
    const { el, form, type, edit, submit, sent } = await open({ desktop: true, workflows: [{ ...saved, id: "w1", name: "Morning news", key: notesKey("2027-01-06T11:00:00.000+11:00") }] });
    await edit("Morning news");
    expect(form().textContent).not.toContain("Saving removes");
    type("textarea", "Summarise this week's notes");
    expect(form().textContent).toContain("Saving removes the server's copy of the key, because the instructions or Changes setting changed. Renew to keep it.");
    await submit();
    expect(sent("PATCH", "/workflows/w1")[0].key).toBeUndefined();
    expect(startsOf(el, "Morning news")).toBe("Only when you run it");
  });

  it("on Renew of a key this desktop does not hold, warns that saving removes the copy and asks nothing", async () => {
    const calendarKey = { ...notesKey("2027-01-06T11:00:00.000+11:00"), collections: [{ extension_id: CORE, collection: "calendar_events", key_version: 1, label: "Calendar" }] };
    const { form, box, type, edit, submit, section, sent, command } = await open({ desktop: true, calendar: true, held: ["pages"], workflows: [{ ...saved, id: "w1", name: "Morning news", key: calendarKey }] });
    await edit("Morning news");
    button(section()!, "Renew").click();
    await wait();
    expect(box("Notes")!.checked).toBe(false);
    type("textarea", "Summarise this week's notes");
    expect(form().textContent).toContain("Saving removes the server's copy of the key");
    await submit();
    expect(command).not.toHaveBeenCalled();
    expect(sent("PATCH", "/workflows/w1")[0].key).toBeUndefined();
  });

  it("says a new workflow was made without a key when the server refuses the grant", async () => {
    const { el, box, type, submit, server } = await open({ desktop: true, dialog: async (r) => ({ ...wrapped(r), saves: !r.saves }) });
    button(el, "New workflow").click();
    await wait();
    type("#workflow-name", "Morning news");
    type("textarea", "Summarise yesterday's notes");
    box("Notes")!.click();
    await submit();
    expect(server.state.workflows.map((w: { name: string; key?: unknown }) => [w.name, w.key ?? null])).toEqual([["Morning news", null]]);
    expect(document.body.textContent).toContain("Created Morning news. It can't read encrypted data: This workflow's Changes setting changed since you confirmed. Confirm again.");
  });

  it("on saving a device workflow, opens the dialog for 90 days with the held collections whose switch is on, and not once every switch is off", async () => {
    const { el, store, box, type, submit, edit, sent, command } = await open({ desktop: true, calendar: true });
    setFallback(store, CORE, "calendar_events", false);
    button(el, "New workflow").click();
    await wait();
    type("#workflow-name", "Diary");
    type("textarea", "Summarise yesterday's notes");
    box("Run on this device when the app is open")!.click();
    await wait();
    // Calendar, switched off, is not offered at all.
    expect([box("Notes")!.checked, box("Calendar")]).toEqual([true, null]);
    await submit();
    expect(command.mock.calls.map(([r]) => r)).toEqual([expect.objectContaining({
      workflow_name: "Diary", collections: [[CORE, "pages", 1]], days: 90, web_search: false, search_after_read: false, save_after_read: false
    })]);
    expect(sent("PUT", "/workflows/w1/key")).toHaveLength(1);
    // The server also runs it now, so the row does not say it runs only when the app is open.
    expect(startsOf(el, "Diary")).toMatch(/^Only when you run it · reads encrypted Notes until \d+ \w{3} \d{4}$/);

    // An edit that needs a new copy asks nothing once the switch is off, and the copy goes.
    setFallback(store, CORE, "pages", false);
    await edit("Diary");
    type("textarea", "Summarise this week's notes");
    await submit();
    expect(command).toHaveBeenCalledTimes(1);
    expect(sent("PATCH", "/workflows/w1")[0].key).toBeUndefined();
  });

  it("offers a device workflow on Auto to save tasks and events after reading encrypted notes, off at first, and sends the choice with the workflow and the copy", async () => {
    const { el, form, box, type, submit, sent, command } = await open({ desktop: true });
    const label = "Save tasks and events without asking after reading encrypted notes";
    button(el, "New workflow").click();
    await wait();
    type("#workflow-name", "Diary");
    type("textarea", "Summarise yesterday's notes");
    button(form(), "Auto").click();
    await wait();
    expect(box(label)).toBeNull();
    box("Run on this device when the app is open")!.click();
    await wait();
    expect(box(label)!.checked).toBe(false);
    box(label)!.click();
    await submit();
    expect(sent("POST", "/workflows")[0]).toMatchObject({ runs_on: "device", level: "auto", save_after_read: true });
    expect(command.mock.calls.map(([r]) => r.save_after_read)).toEqual([true]);
  });

  it("on a desktop that holds the whole key, asks once in one dialog for the workflows saved elsewhere and the copies that end within 14 days, once it can", async () => {
    const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
    const { server, store, sent, batch } = await open({
      desktop: true, section: "encryption",
      workflows: [
        { ...saved, id: "w1", name: "Diary", runs_on: "device" },
        { ...saved, id: "w2", name: "News", key: notesKey(inDays(5)) },
        { ...saved, id: "w3", name: "Later", key: notesKey(inDays(60)) },
        { ...saved, id: "w4", name: "Fetcher", runs_on: "device", fetches: true },
        // An extension's workflow whose tools reach People only needs no notes key.
        { ...saved, id: "w5", name: "Friends", runs_on: "device", device_context: { extension: "friends", notes: false, people: true, collections: [["people", "people"]] } }
      ]
    });
    // With AI off nothing is asked yet, and it does not count as asked.
    await askForCopies(store);
    server.me.user.ai_enabled = true;
    await store.refresh();
    await askForCopies(store);
    await askForCopies(store);
    expect(batch.mock.calls.map(([rs]) => rs.map((r) => [r.workflow_name, r.days, r.collections]))).toEqual([[
      ["Diary", 90, [[CORE, "pages", 1]]], ["News", 90, [[CORE, "pages", 1]]]
    ]]);
    expect(["w1", "w2", "w3", "w4", "w5"].map((id) => sent("PUT", `/workflows/${id}/key`).length)).toEqual([1, 1, 0, 0, 0]);
  });

  it("in the browser says a device workflow runs on the member's devices until a desktop app gives the server a key", async () => {
    const { el } = await open({ workflows: [{ ...saved, id: "w1", name: "Diary", runs_on: "device" }] });
    expect(startsOf(el, "Diary")).toBe("Only when you run it. Runs on your devices until your desktop app is next open.");
  });

  it("turns off running workflows on the server for a collection: asks, then deletes the copies this member may remove", async () => {
    const key = notesKey("2027-01-06T11:00:00.000+11:00");
    const { el, store, server, answer } = await open({
      section: "encryption",
      workflows: [{ ...saved, id: "w1", name: "Morning news", key }],
      otherWorkflowKeys: [{ workflow_id: "w9", workflow_name: "Team digest", owner_name: "Bob", ...key, removable: false }],
      runners: [
        { id: "r1", name: "Home server", registered: true, approved: true, created_at: "2026-12-01T10:00:00Z", last_used_at: null, runs_workflows: true },
        { id: "r2", name: "Old box", registered: true, approved: false, created_at: "2026-12-01T10:00:00Z", last_used_at: null, runs_workflows: false }
      ]
    });
    const toggle = () => el.querySelector<HTMLInputElement>('input[role="switch"][aria-label="Run workflows while my devices are off"]')!;
    expect(toggle().checked).toBe(true);
    expect(toggle().closest(".row")!.parentElement!.textContent).toContain("Your runner Home server runs workflows when your other devices are off.");

    el.querySelector<HTMLButtonElement>('[aria-label="About running workflows while your devices are off"]')!.click();
    await wait();
    expect(document.querySelector(".fallback-info")!.textContent).toContain("are decrypted in the server's memory and sent to your AI model at api.anthropic.com. They are not stored.");
    document.querySelector(".fallback-info")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await wait();

    toggle().click();
    await wait();
    expect(document.querySelector(".confirm")!.textContent).toContain("The server's key copy for \"Morning news\" is deleted");
    await answer("Turn off");
    await wait();
    expect(server.state.requests.filter((r) => r.method === "DELETE").map((r) => r.path)).toEqual(["/workflows/w1/key"]);
    expect(toggle().checked).toBe(false);
    // The switch is a member preference, so the member's other devices see it off.
    await store.flush();
    expect(server.me.account.preferences.workflow_fallback).toEqual({ [`${CORE}|pages`]: false });
  });

  it("says on delete that changes waiting for a device are discarded", async () => {
    const { pick } = await open({ workflows: [{ ...saved, id: "w1", name: "Diary", level: "auto", waiting_for_device: 2 }, { ...saved, id: "w2", name: "Digest" }] });
    await pick("Diary", "Delete");
    expect(document.body.textContent).toContain("Deleted Diary. Its run history goes with it. Its 2 changes waiting for one of your devices are discarded.");
    await pick("Digest", "Delete");
    expect(document.body.textContent).toContain("Deleted Digest. Its run history goes with it.");
    expect(document.body.textContent).not.toContain("Digest. Its run history goes with it. Its");
  });

  it("says under Auto that a workflow run on this device holds changes outside encrypted notes", async () => {
    const helper = "Off: saves outside encrypted notes wait for you.";
    const { el, box, form } = await open({ desktop: true });
    button(el, "New workflow").click();
    await wait();
    button(form(), "Auto").click();
    box("Run on this device when the app is open")!.click();
    await wait();
    expect(form().textContent).toContain(helper);
    button(form(), "Ask").click();
    await wait();
    expect(form().textContent).not.toContain(helper);
  });
});

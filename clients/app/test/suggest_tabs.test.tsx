// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { Store } from "../src/store";
import { AiSuggester, MAX_PARAGRAPHS, type AiDeps } from "../src/ai_suggest";
import { pageScreen } from "../src/screens/pages";
import { settingsScreen } from "../src/screens/settings";
import { journalSweep } from "../src/sweep";
import type { Nav } from "../src/screens/shell";
import type { AiSuggestionRequest } from "../src/types";
import { fakeServer, memoryStorage } from "./fake_server.js";

const PROVIDER = { id: "p1", name: "Anthropic", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true };
const nav = { page: vi.fn(), newPage: vi.fn(), replace: vi.fn() } as unknown as Nav;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => { document.body.innerHTML = ""; localStorage.clear(); });

// What another tab of the same browser saves: this tab gets only the event.
function savedElsewhere(key: string, value: unknown) {
  localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
  window.dispatchEvent(new StorageEvent("storage", { key }));
}

async function signIn(body: string, asking: () => void = () => {}) {
  const server = fakeServer({ today: "2026-11-03", aiEnabled: true, ai: { providers: [PROVIDER] }, pages: [{ id: "p1", title: "2026-11-03", body, updated_at: "2026-11-01T10:00:00Z" }] });
  server.me.user.id = "ada";
  server.me.user.ai_enabled = true;
  const asked: string[][] = [];
  const checked: boolean[] = [];
  const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
    if (!String(url).endsWith("/ai/suggestions")) return server.fetch(url, init);
    const sent = JSON.parse(String(init.body)) as AiSuggestionRequest;
    asked.push(sent.paragraphs.map((p) => p.text));
    checked.push(!!sent.checks);
    asking();
    return new Response(JSON.stringify({ suggestions: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
  await store.refresh();
  return { store, asked, checked };
}

async function openNote() {
  // jsdom has no layout, and the editor measures its text.
  Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
  const { store, asked, checked } = await signIn("Written before today.\n");
  const screen = pageScreen(store, nav, "p1");
  document.body.append(screen.el);
  (await vi.waitFor(() => screen.el.querySelector<HTMLButtonElement>(".mode button[aria-label=Source]") ?? Promise.reject(new Error("no mode buttons")))).click();
  const editor = await vi.waitFor(() => screen.el.querySelector<HTMLElement>(".source-host .cm-editor") ?? Promise.reject(new Error("no editor")), { timeout: 10000 });
  const view = EditorView.findFromDOM(editor)!;
  const add = (line: string) => view.dispatch({ changes: { from: view.state.doc.length, insert: `${line}\n` } });
  await wait(20);
  return { asked, checked, add, dispose: screen.dispose! };
}

// Every line below is a different one: a line answered before isn't sent
// again. Each is a statement: a line that reads as a task can become a link
// before it is sent.
it.each([
  ["\"Check with AI\"", "aquamarine.ai-note-suggestions.ada.a1", { value: "off", hosts: [] }],
  ["the note's suggestions", "aquamarine.suggest-notes.a1", { p1: "off" }]
])("sends nothing more from an open note once %s is turned off in another tab", async (name, key, value) => {
  const { asked, add, dispose } = await openNote();
  const line = `The weekly review covered ${name}.`;
  add(line);
  await vi.waitFor(() => expect(asked).toEqual([[line]]));

  savedElsewhere(key, value);
  // A new line is sent at once when it is allowed.
  add(`The landlord wrote about ${name}.`);
  await wait(100);
  expect(asked).toHaveLength(1);
  dispose();
});

it("asks for no more mistake checks from an open note once \"Point out mistakes\" is turned off in another tab", async () => {
  const { checked, add, dispose } = await openNote();
  add("The Magna Carta was sealed in 1066.");
  await vi.waitFor(() => expect(checked).toEqual([true]));

  savedElsewhere("aquamarine.mistake-checks.ada.a1", "off");
  add("The first moon landing was in 1972.");
  await vi.waitFor(() => expect(checked).toEqual([true, false]));
  dispose();
});

it("sends no paragraph whose kept answers were still being read when suggestions were turned off", async () => {
  const request = vi.fn(async () => ({ suggestions: [] }));
  let allowed = true;
  let read!: () => void;
  const answers = { get: () => new Promise((done) => { read = () => done(new Map()); }), put: () => {} } as unknown as ReturnType<NonNullable<AiDeps["answers"]>>;
  const ai = new AiSuggester({ request, allowed: () => (allowed ? { allowSealed: false } : null), pageId: () => "p1", changed: () => {}, answers: () => answers });
  const typed = { from: 0, text: "Call Ada tomorrow about the plan." };
  const write = () => {
    ai.observe({ blocks: [], caret: null, changed: false }, [], false);
    ai.observe({ blocks: [typed], caret: typed.text.length, changed: true }, [], false);
  };
  write();
  allowed = false;
  read();
  await wait(0);
  expect(request).not.toHaveBeenCalled();

  allowed = true;
  write();
  read();
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  ai.dispose();
});

it("stops looking for tasks in the journal once \"Check with AI\" is turned off in another tab", async () => {
  const entries = Array.from({ length: MAX_PARAGRAPHS + 1 }, (_, i) => `**09:1${i}** Need to email the plumber about leak ${i}.`);
  const { store, asked } = await signIn(`## Journal\n\n${entries.join("\n\n")}\n`, () => savedElsewhere("aquamarine.ai-note-suggestions.ada.a1", { value: "off", hosts: [] }));
  // Null: another device can still look.
  expect(await journalSweep(store, "2026-11-03", null)).toBeNull();
  expect(asked.map((texts) => texts.length)).toEqual([MAX_PARAGRAPHS]);
});

it.each([
  ["Suggest names and dates", "aquamarine.note-suggestions.a1", "off"],
  ["Check with AI", "aquamarine.ai-note-suggestions.ada.a1", { value: "off", hosts: [] }],
  ["Point out mistakes", "aquamarine.mistake-checks.ada.a1", "off"]
])("shows \"%s\" off in Settings once it is turned off in another tab", async (label, key, value) => {
  const { store } = await signIn("");
  const { el } = settingsScreen(store, "behaviour");
  document.body.append(el);
  const toggle = () => [...el.querySelectorAll(".row")].find((r) => r.querySelector("label")?.textContent === label)?.querySelector<HTMLInputElement>('input[role="switch"]');
  await vi.waitFor(() => expect(toggle()?.checked).toBe(true));
  savedElsewhere(key, value);
  await vi.waitFor(() => expect(toggle()?.checked).toBe(false));
});

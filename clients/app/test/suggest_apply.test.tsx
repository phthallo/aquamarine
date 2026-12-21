// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { pageScreen } from "../src/screens/pages";
import type { Nav } from "../src/screens/shell";
import type { AiSuggestionRequest } from "../src/types";

// Accepting a suggestion changes only the matched words: the line keeps its
// kind and the marks around the words, and Undo puts the note back exactly.
// The open note is never offered as a link target.
const nav = { page: vi.fn(), newPage: vi.fn(), replace: vi.fn() } as unknown as Nav;

beforeAll(() => {
  // jsdom lays nothing out; Link scrolls the editor to its selection.
  Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
  window.scrollBy ??= () => {};
});
afterEach(() => { document.body.innerHTML = ""; });

// The AI's link suggestions for the first paragraph it is asked about: the
// words, and the note title it names.
type AiLinks = [words: string, title: string][];

async function edit(title: string, body: string, mode: "Edit" | "Source", ai: AiLinks | null = null) {
  const server = fakeServer({ pages: [
    { id: "p1", title, body, updated_at: "2026-11-01T10:00:00Z" },
    { id: "p2", title: "Health", body: "", updated_at: "2026-11-01T10:00:00Z" },
    { id: "p3", title: "Hobbies", body: "", updated_at: "2026-11-01T10:00:00Z" }
  ] });
  if (ai) server.me.user.ai_enabled = true;
  const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
    if (!ai || !String(url).endsWith("/ai/suggestions")) return server.fetch(url, init);
    const p = (JSON.parse(String(init.body)) as AiSuggestionRequest).paragraphs[0];
    const suggestions = ai.map(([words, name]) => {
      const at = p.text.indexOf(words);
      return { paragraph_id: p.id, span: [at, at + words.length], kind: "link", fields: { title: name }, blanks: [], confidence: 0.8, label: `Link · ${name}` };
    }).filter((s) => s.span[0] >= 0);
    return new Response(JSON.stringify({ suggestions }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
  await store.refresh();
  const screen = pageScreen(store, nav, "p1");
  document.body.append(screen.el);
  const button = await vi.waitFor(() => screen.el.querySelector<HTMLButtonElement>(`.mode button[aria-label=${mode}]`) ?? Promise.reject(new Error("no mode buttons")));
  button.click();
  const host = mode === "Edit" ? ".rich-host .ProseMirror" : ".source-host .cm-editor";
  await vi.waitFor(() => expect(screen.el.querySelector(host)).not.toBeNull(), { timeout: 10000 });
  const marks = (kind = ".suggest") => [...screen.el.querySelectorAll(kind)].map((s) => s.textContent);
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].map((b) => b.textContent);
  return { screen, marks, buttons, body: () => store.pages.get("p1")!.body };
}

describe("accepting a link suggestion in the rich editor", () => {
  it.each([
    ["an H1", "# Health and exercise\n\nlong walks", "# [[Health]] and exercise\n\nlong walks"],
    ["an H2", "## Health and exercise\n\nlong walks", "## [[Health]] and exercise\n\nlong walks"],
    ["an H3", "intro\n\n### More Health\n\nlong walks", "intro\n\n### More [[Health]]\n\nlong walks"],
    ["a list item", "- Health and walks\n- swims", "- [[Health]] and walks\n- swims"],
    ["a task item", "- [ ] Health check\n- [ ] swims", "- [ ] [[Health]] check\n- [ ] swims"],
    ["a quote", "> Health matters\n> a lot", "> [[Health]] matters\n> a lot"],
    ["bold and italic words beside it", "**Fit** Health *daily*", "**Fit** [[Health]] *daily*"],
    ["bold words around it", "**my Health first**", "**my [[Health]] first**"],
    ["a heading after the same link", "See [[Health]] first\n\n## Health and exercise", "See [[Health]] first\n\n## [[Health]] and exercise"]
  ])("in %s keeps the line as it was, and Undo restores it", async (_, start, linked) => {
    const t = await edit("memory", start, "Edit");
    await vi.waitFor(() => expect(t.marks()).toEqual(["Health"]), { timeout: 5000 });
    t.screen.el.querySelector<HTMLElement>(".rich-host .suggest")!.click();
    [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent === "Link")!.click();
    await vi.waitFor(() => expect(t.body()).toBe(linked));
    const undo = await vi.waitFor(() => t.screen.el.querySelector<HTMLButtonElement>(".suggest-line-action") ?? Promise.reject(new Error("no Undo")));
    undo.click();
    await vi.waitFor(() => expect(t.body()).toBe(start));
    t.screen.dispose!();
  });
});

describe("the open note as a link target", () => {
  it("is never underlined by its own title", async () => {
    const t = await edit("Health", "## Health and Hobbies\n\nHealth walks", "Edit");
    await vi.waitFor(() => expect(t.marks()).toEqual(["Hobbies"]), { timeout: 5000 });
    t.screen.dispose!();
  });

  it("is never offered when the AI names it, while another note still is", async () => {
    const t = await edit("Health", "", "Source", [["my routine", "Health"], ["long swims", "Swimming"]]);
    const view = EditorView.findFromDOM(t.screen.el.querySelector<HTMLElement>(".source-host .cm-editor")!)!;
    view.dispatch({ changes: { from: 0, insert: "Notes on my routine and long swims.\n" } });
    await vi.waitFor(() => expect(t.marks(".source-host .suggest-ai")).toEqual(["my routine", "long swims"]), { timeout: 5000 });
    const mark = (words: string) => [...t.screen.el.querySelectorAll<HTMLElement>(".source-host .suggest-ai")].find((m) => m.textContent === words)!;
    mark("long swims").click();
    expect(t.buttons()).toContain("Create note");
    mark("my routine").click();
    expect(t.buttons()).not.toContain("Link to Health");
    expect(t.buttons()).not.toContain("Create note");
    t.screen.dispose!();
  });
});

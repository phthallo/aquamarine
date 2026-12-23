// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { render } from "solid-js/web";
import { pageScreen } from "../src/screens/pages";
import { suggestSource } from "../src/screens/note_suggestions";
import { SourceEditor } from "../src/screens/source_editor";
import type { Known } from "../src/suggestions";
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

// The AI's link suggestions: the words, and the note title it names.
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
    const suggestions = (JSON.parse(String(init.body)) as AiSuggestionRequest).paragraphs.flatMap((p) => ai.map(([words, name]) => {
      const at = p.text.indexOf(words);
      return { paragraph_id: p.id, span: [at, at + words.length], kind: "link", fields: { title: name }, blanks: [], confidence: 0.8, label: `Link · ${name}` };
    })).filter((s) => s.span[0] >= 0);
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
    write(t.screen.el, "Notes on my routine and long swims.\n");
    await vi.waitFor(() => expect(dots(t.screen.el).map((d) => d.ariaLabel)).toEqual(["Create note: Swimming"]), { timeout: 5000 });
    t.screen.dispose!();
  });
});

describe("the people on a new task's card", () => {
  const person = (recordId: string, name: string) => ({ extensionId: "people", recordId, name, prefix: "@", collection: "People", person: true, aliases: [] });
  const known: Known = { notes: [{ id: "p2", title: "Dana Whitfield", aliases: [] }], tags: [], records: [person("n", "Priya Nair"), person("r", "Priya Raman"), person("d", "Dana Whitfield")] };

  it.each([
    ["Call Dana Whitfield on friday.", ["Dana Whitfield"]],
    ["Call the landlord on friday. Dana Whitfield got the promotion.", []],
    ["Priya Raman is back. Call Priya Raman on friday.", ["Priya Raman"]],
    ["Call Priya on friday.", []],
    ["Call Priya Raman on friday.", ["Priya Raman"]]
  ])("%s", async (line, people) => {
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fakeServer().fetch });
    await store.refresh();
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = render(() => {
      const suggest = { ...suggestSource(store, nav, { pageId: () => null, self: () => [], open: () => {} }), known: () => known };
      return <SourceEditor body={line} onBody={() => {}} suggest={suggest} />;
    }, host);
    const day = await vi.waitFor(() => [...host.querySelectorAll<HTMLElement>(".suggest")].find((s) => s.textContent === "on friday") ?? Promise.reject(new Error("no underline")));
    day.click();
    const card = () => document.querySelector(".suggest-menu [role=dialog]");
    if (!card()) [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent === "Create task…")!.click();
    const names = known.records.map((r) => r.name);
    expect([...card()!.querySelectorAll(".sg-chip")].map((c) => c.textContent!.trim()).filter((t) => names.includes(t))).toEqual(people);
    dispose();
  });
});

const source = (el: Element) => EditorView.findFromDOM(el.querySelector<HTMLElement>(".source-host .cm-editor")!)!;
const write = (el: Element, insert: string) => source(el).dispatch({ changes: { from: 0, insert } });
const dots = (el: Element) => [...el.querySelectorAll<HTMLButtonElement>(".sg-dots .mark-dot")];
const names = (el: Element) => dots(el).map((d) => d.ariaLabel);
// Gives each line of the source editor its own height, which jsdom doesn't;
// lines from `undrawn` on have none, as far below the window.
function layOut(el: Element, undrawn = Infinity) {
  const view = source(el);
  view.coordsAtPos = (pos) => {
    const line = view.state.doc.lineAt(pos).number;
    return line >= undrawn ? null : { left: 10, right: 11, top: line * 40, bottom: line * 40 + 16 };
  };
}
// A key press as a browser makes it: Enter clicks the button unless a
// handler prevented it.
function press(el: HTMLElement, key: string) {
  el.focus();
  if (el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })) && key === "Enter") el.click();
}

describe("the dot of the AI's proposals", () => {
  it.each(["Edit", "Source"] as const)("opens the card in %s; a press on the words opens nothing", async (mode) => {
    const t = await edit("Trip", "", "Source", [["long swims", "Swimming"]]);
    write(t.screen.el, "Notes on long swims.\n");
    const shown = () => vi.waitFor(() => { expect(dots(t.screen.el)).toHaveLength(1); return dots(t.screen.el); }, { timeout: 8000 });
    await shown();
    // The answer stays with the note's text in the other editor.
    if (mode === "Edit") {
      t.screen.el.querySelector<HTMLButtonElement>(".mode button[aria-label=Edit]")!.click();
      await vi.waitFor(() => expect(t.marks(".rich-host .suggest-ai")).toEqual(["long swims"]), { timeout: 10000 });
    }
    const [dot] = await shown();
    const words = [...t.screen.el.querySelectorAll<HTMLElement>("[data-suggest-extra]")].find((w) => w.textContent === "long swims")!;
    words.click();
    expect(document.querySelector(".suggest-menu")).toBeNull();
    dot.click();
    expect(t.buttons()).toContain("Create note");
    expect(dot.ariaExpanded).toBe("true");
    dot.click();
    expect(document.querySelector(".suggest-menu")).toBeNull();
    t.screen.dispose!();
  });

  it("stands once for a line with two proposals and opens either", async () => {
    const t = await edit("Trip", "", "Source", [["morning stretches", "Stretching"], ["long swims", "Swimming"]]);
    write(t.screen.el, "Notes on morning stretches and long swims.\n");
    await vi.waitFor(() => expect(dots(t.screen.el).map((d) => d.ariaLabel)).toEqual(["2 suggestions: Create note: Stretching, Create note: Swimming"]), { timeout: 5000 });
    // Reading, with the focus out of the editor. `detail` tells a press from
    // Enter on the dot.
    source(t.screen.el).contentDOM.blur();
    dots(t.screen.el)[0].dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(t.buttons()).toEqual(expect.arrayContaining(["Create note: Stretching", "Create note: Swimming", "Dismiss all"]));
    [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent === "Create note: Swimming")!.click();
    expect(t.buttons()).toContain("Create note");
    expect(document.querySelector(".suggest-menu")!.textContent).toContain("Swimming");
    // On a phone, the focus in the editor would open its keyboard.
    expect(source(t.screen.el).hasFocus).toBe(false);
    t.screen.dispose!();
  });

  it("tells a screen reader the row the arrow keys are on", async () => {
    const t = await edit("Trip", "", "Source", [["morning stretches", "Stretching"], ["long swims", "Swimming"]]);
    write(t.screen.el, "Notes on morning stretches and long swims.\n");
    await vi.waitFor(() => expect(dots(t.screen.el)).toHaveLength(1), { timeout: 5000 });
    const said = () => t.screen.el.querySelector(".sg-dots ~ [role=status]")!.textContent;
    const [dot] = dots(t.screen.el);
    expect(said()).toBe("");
    press(dot, "Enter");
    expect(said()).toBe("Create note: Stretching");
    press(dot, "ArrowDown");
    expect(said()).toBe("Create note: Swimming");
    press(dot, "Escape");
    expect(said()).toBe("");
    t.screen.dispose!();
  });

  it("opens its own card on Enter while another dot's is open", async () => {
    const t = await edit("Trip", "", "Source", [["morning stretches", "Stretching"], ["long swims", "Swimming"]]);
    layOut(t.screen.el);
    const text = "Notes on morning stretches.\n\nNotes on long swims.\n";
    write(t.screen.el, text);
    await vi.waitFor(() => expect(names(t.screen.el)).toEqual(["Create note: Stretching", "Create note: Swimming"]), { timeout: 8000 });
    const [first, second] = dots(t.screen.el);
    press(first, "Enter");
    expect(first.ariaExpanded).toBe("true");
    press(second, "Enter");
    expect(source(t.screen.el).state.doc.toString()).toBe(text);
    expect([first.ariaExpanded, second.ariaExpanded]).toEqual(["false", "true"]);
    press(first, "Escape");
    expect(document.querySelector(".suggest-menu")).toBeNull();
    t.screen.dispose!();
  });

  it("leaves out the lines the editor hasn't drawn", async () => {
    const t = await edit("Trip", "", "Source", [["morning stretches", "Stretching"], ["long swims", "Swimming"], ["evening rides", "Riding"]]);
    layOut(t.screen.el, 3);
    write(t.screen.el, "Notes on morning stretches.\n\nNotes on long swims.\n\nNotes on evening rides.\n");
    await vi.waitFor(() => expect(t.marks(".suggest-ai")).toEqual(["morning stretches", "long swims", "evening rides"]), { timeout: 8000 });
    await vi.waitFor(() => expect(names(t.screen.el)).toEqual(["Create note: Stretching"]));
    t.screen.dispose!();
  });

  it("keeps the dots nearest the last caret when the editor loses the focus", async () => {
    const hobbies = ["Archery", "Baking", "Climbing", "Drawing", "Embroidery", "Fencing", "Gardening"];
    const t = await edit("Trip", "", "Source", hobbies.map((name) => [`weekly ${name.toLowerCase()}`, name]));
    layOut(t.screen.el);
    const view = source(t.screen.el);
    view.focus();
    const text = hobbies.map((name) => `Notes on weekly ${name.toLowerCase()}.\n`).join("\n");
    view.dispatch({ changes: { from: 0, insert: text }, selection: { anchor: text.length } });
    const last = hobbies.slice(-5).map((name) => `Create note: ${name}`);
    await vi.waitFor(() => expect(names(t.screen.el)).toEqual(last), { timeout: 8000 });
    dots(t.screen.el)[0].focus();
    // The editor reads its suggestions again just after the blur, and the dots in the next frame.
    await new Promise((done) => setTimeout(done, 100));
    expect(names(t.screen.el)).toEqual(last);
    t.screen.dispose!();
  });
});

// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { searchScreen } from "../src/screens/search";
import type { Nav } from "../src/screens/shell";
import type { AskSettings, SearchResults } from "../src/types";
import { noteOpened } from "../src/recent";

const none: SearchResults = { query: "", pages: [], tasks: [], projects: [], routines: [], events: [], records: [] };

const MODEL = { id: "m1", name: "Anthropic", model: "claude-sonnet-4-5" };

async function open(results: Partial<SearchResults>, ask_settings: AskSettings = { ai_enabled: true, answering: MODEL }) {
  const server = fakeServer({});
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const search = vi.spyOn(store, "search").mockImplementation(async (query) => ({ ...none, query, ...results }));
  vi.spyOn(store.api, "askSettings").mockResolvedValue(ask_settings);
  const ask = vi.spyOn(store.api, "ask").mockResolvedValue({ answer: "Thursday.", sources: [] });
  const nav = { page: vi.fn(), task: vi.fn(), go: vi.fn(), open: vi.fn() };
  const screen = searchScreen(store, nav as unknown as Nav);
  document.body.append(screen.el);
  const box = screen.el.querySelector<HTMLInputElement>(".search-box")!;
  const type = (text: string) => { box.value = text; box.dispatchEvent(new InputEvent("input", { bubbles: true })); };
  const enter = () => box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  return { screen, store, nav, ask, search, type, enter };
}

// The row titles under the section headed `heading`.
function section(root: HTMLElement, heading: string) {
  const h2 = [...root.querySelectorAll("h2")].find((h) => h.textContent === heading);
  return h2 ? [...h2.parentElement!.querySelectorAll(".title")].map((t) => t.textContent) : null;
}

describe("search", () => {
  it("opens the first result on Enter, also when Enter comes before the results", async () => {
    const page = { id: "p1", title: "Pricing", updated_at: "2026-11-01T10:00:00Z" };
    const { screen, nav, ask, type, enter } = await open({ pages: [page] as SearchResults["pages"] });
    type("pricing");
    enter();
    await vi.waitFor(() => expect(nav.page).toHaveBeenCalledWith("p1"));
    enter();
    expect(nav.page).toHaveBeenCalledTimes(2);
    expect(ask).not.toHaveBeenCalled();
    screen.dispose!();
  });

  it("shows the filter chips, then recent notes, tasks and searches, while nothing is typed", async () => {
    localStorage.clear();
    const page = { id: "p1", title: "Pricing", updated_at: "2026-11-01T10:00:00Z" };
    const { screen, store, search, type, enter } = await open({ pages: [page] as SearchResults["pages"] });
    const chips = () => [...screen.el.querySelectorAll(".search-filters .chip")].map((c) => c.textContent);
    // Nothing recent yet: the chips alone.
    expect(chips()).toEqual(["Only notes", "Open tasks", "Changed this week", "Archived"]);
    expect(section(screen.el, "Recent")).toBeNull();

    type("pricing");
    enter();
    await vi.waitFor(() => expect(section(screen.el, "Notes 1")).toEqual(["Pricing"]));
    noteOpened(store, "task", "t1");
    noteOpened(store, "page", "p1");
    type("");
    await vi.waitFor(() => expect(section(screen.el, "Recent")).toEqual(["Home", "Buy milk"]));
    expect(section(screen.el, "Searches")).toEqual(["pricing"]);

    // A recent search runs again, and a chip applies its filter.
    search.mockClear();
    [...screen.el.querySelectorAll<HTMLElement>(".section .title")].find((t) => t.textContent === "pricing")!.click();
    await vi.waitFor(() => expect(search).toHaveBeenCalledWith("pricing", {}));
    type("");
    [...screen.el.querySelectorAll<HTMLButtonElement>(".search-filters .chip button, .search-filters button.chip")].find((b) => b.textContent === "Open tasks")!.click();
    await vi.waitFor(() => expect(search).toHaveBeenCalledWith("", { status: "open" }));
    expect(section(screen.el, "Recent")).toBeNull();
    screen.dispose!();
  });

  it("lists a canvas opened lately under Recent", async () => {
    localStorage.clear();
    const { screen, store, type } = await open({});
    noteOpened(store, "page", store.createPage("Board", "", null, "canvas").id);
    type("b");
    type("");
    await vi.waitFor(() => expect(section(screen.el, "Recent")).toEqual(["Board"]));
    screen.dispose!();
  });

  it.each([
    ["Markdown", "flats", `Working on my thesis **draft** and moving [[flats]] in January ${"b".repeat(90)}`, `…draft and moving flats in January ${"b".repeat(68)}…`],
    ["little text after the match", "flats", "Working on my thesis **draft** and moving [[flats]] in January", "Working on my thesis draft and moving flats in January"],
    ["letters that grow in lower case", "flats", `İİİİİİ İİİİİİ we agreed on a draft and moving flats ${"b".repeat(90)}`, `…a draft and moving flats ${"b".repeat(79)}…`],
    ["tags, links and checkboxes", "#flats", "- [ ] See [two](https://a.example/b_(c)) for [[Homes|home]]\n#flats soon", "See two for home #flats soon"]
  ])("starts a note's line at a whole word before the match: %s", async (_, query, body, line) => {
    const page = { id: "p1", title: "Memory", updated_at: "2026-11-01T10:00:00Z", body };
    const { screen, type } = await open({ pages: [page] as SearchResults["pages"] });
    type(query);
    await vi.waitFor(() => expect(screen.el.querySelector(".snippet")?.textContent).toBe(line));
    screen.dispose!();
  });

  const TWO_PLACES = "Friday drinks with the whole team, then a long list of other plans. Friday: dentist at three";

  // The same notes and lines as views.rs's snippets of separate words.
  it.each([
    ["the place with the most of them", "dentist friday", "Week", `Friday drinks. ${"x ".repeat(60)}Friday: ring the dentist`, /^…(x )+Friday: ring the dentist$/, ["Friday", "dentist"]],
    ["the shortest of two with as many", "dentist, friday", "Week", `${TWO_PLACES} ${"x ".repeat(60)}`, /^…of other plans\. Friday: dentist at three( x)+…$/, ["Friday", "dentist"]],
    ["one in the title, one in the text", "dentist friday", "Dentist", "On friday at 3", /^On friday at 3$/, ["friday"]],
    ["the whole query, bold only there", "dentist friday", "Friday: dentist", "A dentist Friday, not a dentist", /^A dentist Friday, not a dentist$/, ["dentist Friday"]],
    ["one letter, bold only where a word starts", "a dentist", "Week", "The dentist near a café", /^The dentist near a café$/, ["dentist", "a"]],
    ["a letter with two lower cases", "ΟΔΟΣ friday", "Week", "On friday at ΟΔΟΣ", /^On friday at ΟΔΟΣ$/, ["friday", "ΟΔΟΣ"]]
  ])("shows a line for separate words, with each in bold: %s", async (_, query, title, body, line, bold) => {
    const page = { id: "p1", title, updated_at: "2026-11-01T10:00:00Z", body };
    const { screen, type } = await open({ pages: [page] as SearchResults["pages"] });
    type(query);
    await vi.waitFor(() => expect(screen.el.querySelector(".snippet")?.textContent).toMatch(line));
    expect([...screen.el.querySelectorAll(".snippet b")].map((b) => b.textContent)).toEqual(bold);
    screen.dispose!();
  });

  it("leaves out the first of two places in a narrow row, when the words are closer in the second", async () => {
    const page = { id: "p1", title: "Week", updated_at: "2026-11-01T10:00:00Z", body: TWO_PLACES };
    const { screen, type } = await open({ pages: [page] as SearchResults["pages"] });
    type("dentist friday");
    await vi.waitFor(() => expect(screen.el.querySelector(".snippet .found")?.textContent).toBe(" plans. Friday: dentist at three"));
    expect([...screen.el.querySelectorAll(".snippet b")].map((b) => b.textContent)).toEqual(["Friday", "Friday", "dentist"]);
    screen.dispose!();
  });

  it.each([["Friday: dentist", "At 3 on friday", "dentist friday"], ["2026-12-14", "Paid 14 invoices", "14 dec"]])("shows no line when the title %j has every word, or the text lacks one", async (title, body, query) => {
    const page = { id: "p1", title, updated_at: "2026-11-01T10:00:00Z", body };
    const { screen, type } = await open({ pages: [page] as SearchResults["pages"] });
    type(query);
    await vi.waitFor(() => expect(screen.el.querySelector(".page-row")).not.toBeNull());
    expect(screen.el.querySelector(".snippet")).toBeNull();
    screen.dispose!();
  });

  it("does nothing on Enter when nothing matches", async () => {
    const empty = await open({});
    empty.type("when is the review?");
    await vi.waitFor(() => expect(empty.screen.el.querySelector("button[type=submit]")).not.toBeNull());
    empty.enter();
    await new Promise((r) => setTimeout(r, 300));
    expect(empty.ask).not.toHaveBeenCalled();
    expect(empty.nav.page).not.toHaveBeenCalled();
    empty.screen.dispose!();
  });

  it("offers Ask only on a model of the member's own, and says where to add one while Use AI is on", async () => {
    const shown = async (settings: AskSettings) => {
      const s = await open({}, settings);
      s.type("when is the review?");
      await new Promise((r) => setTimeout(r, 20));
      const seen = { ask: !!s.screen.el.querySelector("button[type=submit]"), hint: s.screen.el.querySelector(".hint a")?.getAttribute("href") ?? null };
      s.screen.dispose!();
      return seen;
    };
    expect(await shown({ ai_enabled: true, answering: MODEL })).toEqual({ ask: true, hint: null });
    expect(await shown({ ai_enabled: true, answering: null })).toEqual({ ask: false, hint: "#/settings/models-and-tools/models" });
    expect(await shown({ ai_enabled: false, answering: MODEL })).toEqual({ ask: false, hint: null });
  });

  it("keeps the results under an answer from the Ask button", async () => {

    const page = { id: "p1", title: "Review notes", updated_at: "2026-11-01T10:00:00Z" };
    const { screen, type } = await open({ pages: [page] as SearchResults["pages"] });
    type("review");
    await vi.waitFor(() => expect(screen.el.querySelector(".page-row .title")?.textContent).toBe("Review notes"));
    screen.el.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    await vi.waitFor(() => expect(screen.el.querySelector(".ask-answer")?.textContent).toContain("Thursday."));
    expect(screen.el.querySelector(".page-row .title")?.textContent).toBe("Review notes");
    screen.dispose!();
  });
});

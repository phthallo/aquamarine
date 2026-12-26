// @vitest-environment jsdom
import { describe, it, expect, onTestFinished, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { searchScreen } from "../src/screens/search";
import type { Nav } from "../src/screens/shell";
import * as calendar from "../src/screens/calendar";
import * as taskEditor from "../src/screens/task_editor";
import type { Answer, AskSettings, CalendarEvent, Page, SearchResults } from "../src/types";
import type { ExtensionHost } from "../src/extensions/host";
import { ApiError } from "../src/api";
import { registerHost } from "../src/extensions/hosts";
import { watchFocus } from "../src/focus_return";
import { noteOpened } from "../src/recent";
import { noteUnanswered, unansweredQuestions } from "../src/searches";
import snippetCases from "../../../crates/aquamarine-server/src/routes/snippet_cases.json";

const none: SearchResults = { query: "", pages: [], tasks: [], projects: [], routines: [], events: [], records: [] };

const MODEL = { id: "m1", name: "Anthropic", model: "claude-sonnet-4-5" };

async function open(results: Partial<SearchResults>, ask_settings: AskSettings = { ai_enabled: true, answering: MODEL }) {
  const server = fakeServer({});
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const search = vi.spyOn(store, "search").mockImplementation(async (query) => ({ ...none, query, ...results }));
  vi.spyOn(store.api, "askSettings").mockResolvedValue(ask_settings);
  const ask = vi.spyOn(store.api, "ask").mockResolvedValue({ answer: "Thursday.", sources: [], unanswered: false });
  const nav = { page: vi.fn(), task: vi.fn(), go: vi.fn(), open: vi.fn() };
  const screen = searchScreen(store, nav as unknown as Nav);
  document.body.append(screen.el);
  const box = screen.el.querySelector<HTMLInputElement>(".search-box")!;
  const type = (text: string) => { box.value = text; box.dispatchEvent(new InputEvent("input", { bubbles: true })); };
  const press = (more: KeyboardEventInit) => box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...more }));
  const enter = (repeat = false) => press({ repeat });
  return { screen, store, nav, ask, search, type, enter, press };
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

  // The table that the server's `snippet` in views.rs is tested with too.
  it.each(snippetCases)("shows the server's line: $name", async ({ query, title, body, line, bold }) => {
    const page = { id: "p1", title, updated_at: "2026-11-01T10:00:00Z", body };
    const { screen, type } = await open({ pages: [page] as SearchResults["pages"] });
    type(query);
    await vi.waitFor(() => expect(screen.el.querySelector(".page-row")).not.toBeNull());
    expect(screen.el.querySelector(".snippet")?.textContent ?? null).toBe(line);
    expect([...screen.el.querySelectorAll(".snippet b")].map((b) => b.textContent)).toEqual(bold ?? []);
    screen.dispose!();
  });

  it.each([
    ["the place with the most of them", "dentist friday", "Week", `Friday drinks. ${"x ".repeat(60)}Friday: ring the dentist`, /^…(x )+Friday: ring the dentist$/, ["Friday", "dentist"]],
    ["the shortest of two with as many", "dentist, friday", "Week", `${TWO_PLACES} ${"x ".repeat(60)}`, /^…of other plans\. Friday: dentist at three( x)+…$/, ["Friday", "dentist"]],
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

  it.each([["once the search is done", false], ["before the results", true]])("asks once on Enter when nothing matches: %s", async (_, early) => {
    const { screen, search, ask, nav, type, enter } = await open({});
    onTestFinished(() => screen.dispose!());
    let found!: (r: SearchResults) => void;
    search.mockReturnValue(new Promise((done) => (found = done)));
    let answer!: (a: Answer) => void;
    ask.mockReturnValue(new Promise((done) => (answer = done)));
    type("when is the review?");
    await vi.waitFor(() => expect(search).toHaveBeenCalled());
    if (early) { enter(); enter(true); }
    await new Promise((r) => setTimeout(r, 20));
    expect(ask).not.toHaveBeenCalled();
    found({ ...none, query: "when is the review?" });
    await vi.waitFor(() => expect(screen.el.querySelector(".search-results")).not.toBeNull());
    if (!early) enter();
    await vi.waitFor(() => expect(ask).toHaveBeenCalledWith("when is the review?"));
    enter(true);
    enter();
    answer({ answer: "Thursday.", sources: [], unanswered: false });
    await vi.waitFor(() => expect(screen.el.querySelector(".ask-answer")?.textContent).toContain("Thursday."));
    enter();
    enter(true);
    expect(screen.el.querySelector(".ask-answer")?.textContent).toContain("Thursday.");
    expect(ask).toHaveBeenCalledTimes(1);
    expect(nav.page).not.toHaveBeenCalled();
  });

  it.each<[string, AskSettings, (s: Awaited<ReturnType<typeof open>>) => void, boolean]>([
    ["Use AI is off", { ai_enabled: false, answering: MODEL }, () => {}, false],
    ["there is no model", { ai_enabled: true, answering: null }, () => {}, false],
    ["the device is offline", { ai_enabled: true, answering: MODEL }, ({ store }) => { store.offline = true; store.changed(); }, false],
    ["the search failed", { ai_enabled: true, answering: MODEL }, ({ search }) => { search.mockRejectedValue(new ApiError(500, "The server had a problem.")); }, false],
    ["the key was held since before the box had focus", { ai_enabled: true, answering: MODEL }, () => {}, true],
    ["it commits text being composed", { ai_enabled: true, answering: MODEL }, (s) => { s.enter = () => s.press({ keyCode: 229 }); }, false]
  ])("doesn't ask on Enter when nothing matches and %s", async (_, settings, set, held) => {
    const s = await open({}, settings);
    onTestFinished(() => s.screen.dispose!());
    await new Promise((r) => setTimeout(r, 20));
    set(s);
    s.type("when is the review?");
    s.enter(held);
    await vi.waitFor(() => expect(s.screen.el.querySelector(".search-results")).not.toBeNull());
    s.enter(held);
    expect(s.ask).not.toHaveBeenCalled();
    expect(s.nav.page).not.toHaveBeenCalled();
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

  it("lists the events and tasks an answer used, and opens each on a press", async () => {
    const { screen, store, ask, type } = await open({});
    const event = { id: "e1", title: "Lantern fair", starts_at: "2027-01-03T01:30:00Z", ends_at: "2027-01-03T03:00:00Z", all_day: false, tags: [], record_refs: [] } as unknown as CalendarEvent;
    vi.spyOn(store.api, "event").mockResolvedValue(event);
    const editEvent = vi.spyOn(calendar, "eventEditor").mockResolvedValue(false as never);
    const editTask = vi.spyOn(taskEditor, "taskEditor").mockResolvedValue(undefined as never);
    onTestFinished(() => { editEvent.mockRestore(); editTask.mockRestore(); screen.dispose!(); });
    ask.mockResolvedValue({ answer: "On Sunday [Lantern fair], once [Hang the lanterns] is done.", unanswered: false, sources: [
      { id: "e1", type: "event", title: "Lantern fair", icon: null }, { id: "t1", type: "task", title: "Hang the lanterns", icon: null }
    ] });
    type("When is the fair?");
    await vi.waitFor(() => expect(screen.el.querySelector("button[type=submit]")).not.toBeNull());
    screen.el.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    await vi.waitFor(() => expect(section(screen.el, "Sources")).toEqual(["Lantern fair", "Hang the lanterns"]));
    expect(screen.el.querySelector(".ask-answer")?.textContent?.trim()).toBe("On Sunday Lantern fair, once Hang the lanterns is done.");
    for (const row of screen.el.querySelectorAll<HTMLElement>(".section button.page-row")) row.click();
    await vi.waitFor(() => expect(editEvent).toHaveBeenCalledWith(store, { event }));
    await vi.waitFor(() => expect(editTask).toHaveBeenCalledWith(store, { id: "t1" }));
  });

  it("opens an answer's event that an extension owns in its record, and a subtask in its task", async () => {
    const { screen, store, nav, ask, type } = await open({});
    const event = { id: "e1", title: "Lab report", starts_at: "2027-01-03T01:30:00Z", ends_at: "2027-01-03T03:00:00Z", extension_id: "uni", record_id: "r1" } as unknown as CalendarEvent;
    vi.spyOn(store.api, "event").mockResolvedValue(event);
    registerHost(store, { referenceFor: () => ({ view: "work" }), views: () => [] } as unknown as ExtensionHost);
    const editEvent = vi.spyOn(calendar, "eventEditor").mockResolvedValue(false as never);
    const parent = [...store.tasks.values()][0]!;
    vi.spyOn(store.api, "task").mockResolvedValue({ id: "s1", title: "Oat milk", parent_id: parent.id, subtasks: [] } as never);
    onTestFinished(() => { editEvent.mockRestore(); screen.dispose!(); document.querySelector(".task-editor")?.remove(); });
    ask.mockResolvedValue({ answer: "Soon.", unanswered: false, sources: [
      { id: "e1", type: "event", title: "Lab report", icon: null }, { id: "s1", type: "task", title: "Oat milk", icon: null }
    ] });
    type("What is left?");
    await vi.waitFor(() => expect(screen.el.querySelector("button[type=submit]")).not.toBeNull());
    screen.el.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    await vi.waitFor(() => expect(section(screen.el, "Sources")).toHaveLength(2));
    for (const row of screen.el.querySelectorAll<HTMLElement>(".section button.page-row")) row.click();
    await vi.waitFor(() => expect(nav.go).toHaveBeenCalledWith("ext/uni/work/r1"));
    expect(editEvent).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>(".task-editor #task-title")?.value).toBe(parent.title));
  });

  it("shows a source's name without brackets as the server sends it to the model", async () => {
    const { screen, ask, type } = await open({});
    onTestFinished(() => screen.dispose!());
    ask.mockResolvedValue({ answer: "See [A ‹b› 'c']. Not [x].", unanswered: false, sources: [{ id: "n1", type: "note", title: "A <b> \"c\"", icon: null }] });
    type("What is left?");
    await vi.waitFor(() => expect(screen.el.querySelector("button[type=submit]")).not.toBeNull());
    screen.el.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    await vi.waitFor(() => expect(screen.el.querySelector(".ask-answer")?.textContent?.trim()).toBe("See A ‹b› 'c'. Not [x]."));
  });

  it("says nothing matches when there is no answer, and not under one", async () => {
    const { screen, ask, type } = await open({});
    const says = () => screen.el.querySelector(".search-results")!.textContent;
    const submit = () => screen.el.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    type("review");
    await vi.waitFor(() => expect(says()).toContain("Nothing matches"));
    submit();
    await vi.waitFor(() => expect(screen.el.querySelector(".ask-answer")).not.toBeNull());
    expect(says()).toBe("");
    ask.mockRejectedValue(new ApiError(422, "Local rejected the key."));
    submit();
    await vi.waitFor(() => expect(says()).toContain("Nothing matches"));
    screen.dispose!();
  });
});

describe("questions Ask can't answer", () => {
  const PEOPLE: [string, Record<string, unknown>][] = [
    ["maya", { name: "Maya Chen" }], ["omar", { name: "Omar Haddad", nickname: "Oz", other_names: ["The Fixer"] }], ["lena", { name: "Lena Fischer" }], ["ravi", { name: "Ravi Nair" }], ["old", { name: "Edith Old", archived: true }]
  ];
  // More people than the server lists at once, the ones above last.
  const LISTED = [...Array.from({ length: 500 }, (_, i): [string, Record<string, unknown>] => [`p${i}`, { name: `Person ${i}` }]), ...PEOPLE];
  const link = (id: string) => `[@Someone](aquamarine:people/${id})`;
  const unanswered = (bodies: string[] = []): Answer => ({ answer: "The notes do not say.", sources: bodies.map((_, i) => ({ id: `n${i}`, type: "note", title: `Note ${i}`, icon: null })), unanswered: true });
  const noMatch = new ApiError(422, "Nothing matched.", { error: "Nothing matched.", sources: [], unanswered: true });

  async function begin(kept: string[] = []) {
    localStorage.clear();
    const s = await open({});
    onTestFinished(() => { s.screen.dispose!(); s.screen.el.remove(); });
    registerHost(s.store, { collectionRecords: async (_: string, __: string, { limit, offset }: { limit: number; offset: number }) => LISTED.slice(offset, offset + limit).map(([id, data]) => ({ id, data })), views: () => [] } as unknown as ExtensionHost);
    for (const q of [...kept].reverse()) noteUnanswered(s.store, q);
    const button = () => s.screen.el.querySelector<HTMLButtonElement>("button[type=submit]");
    await vi.waitFor(() => expect(button()).not.toBeNull());
    const submit = () => s.screen.el.querySelector("form")!.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
    const rows = () => section(s.screen.el, "Unanswered");
    const press = (label: string) => s.screen.el.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
    return { ...s, button, submit, rows, press };
  }
  // A reply that comes when the test says.
  function later() {
    let answer!: (a: Answer) => void;
    const reply = new Promise<Answer>((done) => (answer = done));
    return { reply, answer };
  }

  it.each<[string, Answer | Error, string[]]>([
    ["the notes don't cover it", unanswered(["x"]), ["When is the fair?", "other"]],
    ["no note matched", noMatch, ["When is the fair?", "other"]],
    ["it is answered", { answer: "Friday.", sources: [], unanswered: false }, ["other"]],
    ["the model fails", new ApiError(422, "Local rejected the key.", { sources: [{ id: "n0" }] }), ["other", "WHEN is the fair?"]],
    ["Use AI is off", new ApiError(403, "Turn on Use AI"), ["other", "WHEN is the fair?"]],
    ["there were too many questions", new ApiError(429, "Too many questions."), ["other", "WHEN is the fair?"]],
    ["the server can't be reached", new ApiError(0, "Can't reach the server."), ["other", "WHEN is the fair?"]]
  ])("keeps, moves or drops the question when %s", async (_, reply, kept) => {
    const { store, ask, type, submit, button } = await begin(["other", "WHEN is the fair?"]);
    if (reply instanceof Error) ask.mockRejectedValue(reply);
    else ask.mockResolvedValue(reply);
    type(" When is the fair? ");
    submit();
    await vi.waitFor(() => expect(button()?.textContent).not.toBe("Asking"));
    expect(ask).toHaveBeenCalledWith("When is the fair?");
    expect(unansweredQuestions(store)).toEqual(kept);
  });

  it.each<[string, string, string[] | ApiError, string[] | null, string[] | null]>([
    ["those the question names, then those the notes link, 3 at most", "What did oz say?", [`${link("lena")} and ${link("omar")}`, `${link("ravi")} ${link("maya")}`], ["Note 0", "Note 1"], ["Omar Haddad", "Lena Fischer", "Ravi Nair"]],
    ["those the question names by a whole other name", "What did the fixer say to the others?", noMatch, null, ["Omar Haddad"]],
    ["nobody by part of another name", "What did the others say?", noMatch, null, null],
    ["none who is archived, deleted or only named in a note", "When is it?", [`Maya Chen ${link("old")} ${link("gone")}`], ["Note 0"], null],
    ["those the question names when no note matched", "Where does Maya live?", noMatch, null, ["Maya Chen"]],
    ["no heading when there is nobody", "When is it?", noMatch, null, null]
  ])("heads what is near a question with no answer, linked people: %s", async (_, question, notes, closest, people) => {
    const { screen, store, ask, type, submit } = await begin();
    if (notes instanceof ApiError) ask.mockRejectedValue(notes);
    else {
      ask.mockResolvedValue(unanswered(notes));
      vi.spyOn(store, "loadPage").mockImplementation(async (id) => ({ id, title: id, body: notes[Number(id.slice(1))], tags: [], links: [] }) as Page);
    }
    type(question);
    submit();
    await vi.waitFor(() => expect(screen.el.querySelector(".ask-answer")).not.toBeNull());
    await vi.waitFor(() => expect(section(screen.el, "Linked people")).toEqual(people));
    await new Promise((r) => setTimeout(r, 20));
    expect(section(screen.el, "Linked people")).toEqual(people);
    expect(section(screen.el, "Closest matches")).toEqual(closest);
    expect(section(screen.el, "Sources")).toBeNull();
  });

  it("keeps and shows nothing of a reply that comes after a workspace switch", async () => {
    const { screen, store, ask, type, submit } = await begin();
    const { reply, answer } = later();
    ask.mockReturnValue(reply);
    type("When is the fair?");
    submit();
    await store.switchWorkspace("a2");
    answer(unanswered(["x"]));
    await new Promise((r) => setTimeout(r, 20));
    expect(unansweredQuestions(store)).toEqual([]);
    expect(screen.el.querySelector(".ask-answer")).toBeNull();
    expect(JSON.stringify({ ...localStorage })).not.toContain("fair");
  });

  it("asks once for two quick presses, and shows the newest of two questions while it keeps both", async () => {
    const { screen, store, ask, type, submit } = await begin(["second?"]);
    const [first, second] = [later(), later()];
    ask.mockReturnValueOnce(first.reply).mockReturnValueOnce(second.reply);
    type("first?");
    submit();
    submit();
    expect(ask).toHaveBeenCalledTimes(1);
    type("");
    [...screen.el.querySelectorAll<HTMLElement>(".question-row .title")][0].click();
    expect(ask.mock.calls).toEqual([["first?"], ["second?"]]);
    second.answer({ ...unanswered(), answer: "Nothing on the second." });
    await vi.waitFor(() => expect(screen.el.querySelector(".ask-answer")?.textContent).toContain("Nothing on the second."));
    first.answer({ ...unanswered(), answer: "Nothing on the first." });
    await vi.waitFor(() => expect(unansweredQuestions(store)).toEqual(["first?", "second?"]));
    expect(screen.el.querySelector(".ask-answer")?.textContent).toContain("Nothing on the second.");
  });

  it("ignores a reply that comes after the reply to the same question asked later", async () => {
    const { screen, store, ask, type } = await begin(["When is the fair?"]);
    const [older, newer] = [later(), later()];
    ask.mockReturnValueOnce(older.reply).mockReturnValueOnce(newer.reply);
    for (let i = 0; i < 2; i++) {
      type("");
      screen.el.querySelector<HTMLElement>(".question-row .page-row")!.click();
    }
    expect(ask).toHaveBeenCalledTimes(2);
    newer.answer({ answer: "Friday.", sources: [], unanswered: false });
    await vi.waitFor(() => expect(unansweredQuestions(store)).toEqual([]));
    older.answer(unanswered(["x"]));
    await new Promise((r) => setTimeout(r, 20));
    expect(unansweredQuestions(store)).toEqual([]);
  });

  it("lists them before anything is typed, without the asking while offline or with no model", async () => {
    const { screen, store, type, rows } = await begin(["متى المعرض؟", "When is the fair?"]);
    expect(rows()).toEqual(["متى المعرض؟", "When is the fair?"]);
    expect(screen.el.querySelectorAll("button.page-row")).toHaveLength(2);
    expect(screen.el.querySelector(".question-row .name")!.getAttribute("dir")).toBe("auto");
    type("x");
    expect(rows()).toBeNull();
    type("");
    store.offline = true;
    store.changed();
    await vi.waitFor(() => expect(screen.el.querySelectorAll("button.page-row")).toHaveLength(0));
    expect(rows()).toHaveLength(2);
    expect(screen.el.querySelectorAll(".question-row .icon-btn")).toHaveLength(4);
  });

  it.each<[string, string[], string, string]>([
    ["Remove in the row after it", ["one?", "two?", "three?"], "Remove: two?", "Remove: three?"],
    ["Remove in the row before the last", ["one?", "two?"], "Remove: two?", "Remove: one?"],
    ["the search box from the only row", ["one?"], "Remove: one?", "Search"]
  ])("removes one with Undo, back in its place, and moves focus to %s", async (_, kept, pressed, focused) => {
    const { press, rows } = await begin(kept);
    onTestFinished(watchFocus());
    press(pressed).focus();
    press(pressed).click();
    expect(rows() ?? []).toEqual(kept.filter((q) => pressed !== `Remove: ${q}`));
    await vi.waitFor(() => expect(document.activeElement).toBe(press(focused)));
    [...document.querySelectorAll<HTMLButtonElement>("#note button")].find((b) => b.textContent === "Undo")!.click();
    await vi.waitFor(() => expect(rows()).toEqual(kept));
  });

  it("moves focus to the search box when a question is pressed with the keyboard, where Enter opens nothing until the text changes", async () => {
    const { screen, search, nav, press, type, enter } = await begin(["one?"]);
    const page = { id: "p1", title: "One", updated_at: "2026-11-01T10:00:00Z" };
    search.mockImplementation(async (query) => ({ ...none, query, pages: [page] as SearchResults["pages"] }));
    onTestFinished(watchFocus());
    const row = screen.el.querySelector<HTMLElement>(".question-row .page-row")!;
    row.focus();
    row.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(document.activeElement).toBe(press("Search"));
    // Before the results, with them, and with the answer.
    enter();
    await vi.waitFor(() => expect(section(screen.el, "Notes 1")).toEqual(["One"]));
    enter();
    expect(screen.el.querySelector(".ask-answer")?.textContent).toContain("Thursday.");
    expect(nav.page).not.toHaveBeenCalled();
    type("one");
    enter();
    await vi.waitFor(() => expect(nav.page).toHaveBeenCalledWith("p1"));
  });

  it.each(["Unanswered", "the Ask button"])("asks again on Enter after a failure, once for a held Enter: %s", async (from) => {
    const { screen, search, ask, nav, type, submit, enter } = await begin(["one?"]);
    const page = { id: "p1", title: "One", updated_at: "2026-11-01T10:00:00Z" };
    search.mockImplementation(async (query) => ({ ...none, query, pages: [page] as SearchResults["pages"] }));
    ask.mockRejectedValueOnce(new ApiError(0, "Can't reach the server."));
    if (from === "Unanswered") screen.el.querySelector<HTMLElement>(".question-row .page-row")!.click();
    else { type("one?"); submit(); }
    await vi.waitFor(() => expect(section(screen.el, "Notes 1")).toEqual(["One"]));
    screen.el.querySelector(".search-box")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, repeat: true }));
    expect(ask).toHaveBeenCalledTimes(1);
    enter();
    enter();
    expect(ask.mock.calls).toEqual([["one?"], ["one?"]]);
    await vi.waitFor(() => expect(screen.el.querySelector(".ask-answer")).not.toBeNull());
    enter();
    expect(nav.page).not.toHaveBeenCalled();
  });

  it.each<[string, Answer, string[], string[]]>([
    ["leaves out a question answered since", { answer: "Friday.", sources: [], unanswered: false }, [], ["two?"]],
    ["keeps one place for a question with no answer again", unanswered(), ["ONE?"], ["ONE?", "two?"]]
  ])("on Undo of a removal, %s", async (_, reply, listed, kept) => {
    // Asked before the removal, and answered after it.
    const { store, ask, type, submit, rows, press } = await begin(["one?", "two?"]);
    const { reply: coming, answer } = later();
    ask.mockReturnValue(coming);
    type("ONE?");
    submit();
    type("");
    press("Remove: one?").click();
    const undo = [...document.querySelectorAll<HTMLButtonElement>("#note button")].find((b) => b.textContent === "Undo")!;
    answer(reply);
    await vi.waitFor(() => expect(unansweredQuestions(store)).toEqual([...listed, "two?"]));
    await new Promise((r) => setTimeout(r, 20));
    undo.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(rows() ?? unansweredQuestions(store)).toEqual(kept);
  });

  it("shows the names of the notes read without brackets, in an answer and where there is none", async () => {
    const { screen, ask, type, submit } = await begin();
    const sources = ["Craft fair notes", "Craft", 'The "big" [2026] plan (v1.0)', "2025-11-21", "The *big* `x` plan", "0", null].map((title, i) => ({ id: `n${i}`, type: "note", title, icon: null })) as Answer["sources"];
    const text = "No: **[Craft fair notes]**, [Craft], [The 'big' [2026] plan (v1.0)], [2025-11-21] and [Untitled]. [Craft][Craft fair notes] [Craft]. [Craft\nfair notes], [The *big* `x` plan]. Kept: arr[0], [sic], [craft], [Craft, sic], `[Craft]`, [Craft](https://a.example).";
    for (const unanswered of [true, false]) {
      ask.mockResolvedValue({ answer: text, sources, unanswered });
      type(`fair ${unanswered}`);
      submit();
      await vi.waitFor(() => expect(screen.el.querySelector(".ask-answer")?.textContent?.trim()).toBe(
        "No: Craft fair notes, Craft, The 'big' [2026] plan (v1.0), 21 Nov 2025 and Untitled. Craft, Craft fair notes, Craft. Craft\nfair notes, The big x plan. Kept: arr[0], [sic], [craft], [Craft, sic], [Craft], Craft."
      ));
    }
  });

  it.each([
    ["a short question", "When is the fair?", "When is the fair?", ""],
    ["one of 1,000 characters, whole in the note", "é".repeat(1000), "é".repeat(200), `${"é".repeat(1000)}\n`]
  ])("starts a note titled with %s", async (_, question, title, body) => {
    const { store, nav, press } = await begin([question]);
    press(`Start a note: ${question}`).click();
    const note = store.pages.get(nav.page.mock.calls[0][0])!;
    expect([note.title, note.body]).toEqual([title, body]);
    expect(unansweredQuestions(store)).toEqual([question]);
  });
});

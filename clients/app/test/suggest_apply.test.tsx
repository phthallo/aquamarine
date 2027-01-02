// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { EditorView as RichView } from "prosemirror-view";
import { Selection } from "prosemirror-state";
import { fromMarkdown, schema } from "../src/editor/markdown_doc";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { render } from "solid-js/web";
import { pageScreen } from "../src/screens/pages";
import { suggestSource } from "../src/screens/note_suggestions";
import { SourceEditor } from "../src/screens/source_editor";
import type { Known } from "../src/suggestions";
import type { Nav } from "../src/screens/shell";
import type { AiSuggestionRequest, CalendarEvent, JournalCapture, Task } from "../src/types";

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
// What a test took or undid would change what Auto does in the next one.
afterEach(() => { document.body.innerHTML = ""; localStorage.clear(); });

// The AI's suggestions: the words, and the title of the note it names or of
// the task or event it proposes, with its other `fields`. With `same`, it says
// that open task is the same one. `owner` is how likely the plan is the
// writer's own.
type AiLinks = [words: string, title: string, kind?: "link" | "task" | "event", same?: string | null, fields?: Record<string, string>, owner?: number][];

async function edit(title: string, body: string, mode: "Edit" | "Source", ai: AiLinks | null = null, task: string | Partial<Task & CalendarEvent> | Partial<Task & CalendarEvent>[] | null = null, tiers: Record<string, string> = {}, due: string | null = "2026-12-18", mistakes: { quote: string; message: string; fix: string }[] = [], captures: JournalCapture[] = []) {
  const records = (task ? [task].flat() : []).map((t, i) => ({ id: `t${i + 1}`, ...(typeof t === "string" ? { title: t } : t) }));
  const server = fakeServer({ pages: [
    { id: "p1", title, body, updated_at: "2026-11-01T10:00:00Z" },
    { id: "p2", title: "Home gym", body: "", updated_at: "2026-11-01T10:00:00Z" },
    { id: "p3", title: "Hobbies", body: "", updated_at: "2026-11-01T10:00:00Z" }
  ], tasks: records.filter((t) => !("starts_at" in t)).map((t, i) => ({ due_on: due, status: "inbox", position: i + 1, tags: [], ...t })), events: records.filter((t) => "starts_at" in t), preferences: { suggest_tiers: tiers } });
  if (ai) server.me.user.ai_enabled = true;
  server.state.captures = captures;
  let answered = 0;
  const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
    if (!ai || !String(url).endsWith("/ai/suggestions")) return server.fetch(url, init);
    const { paragraphs } = JSON.parse(String(init.body)) as AiSuggestionRequest;
    const checks = paragraphs.flatMap((p) => mistakes.flatMap((m) => {
      const at = p.text.indexOf(m.quote);
      return at < 0 ? [] : [{ paragraph_id: p.id, span: [at, at + m.quote.length], ...m }];
    }));
    const suggestions = paragraphs.flatMap((p) => ai.map(([words, name, kind = "link", same, fields, owner]) => {
      const at = p.text.indexOf(words);
      return { paragraph_id: p.id, span: [at, at + words.length], kind, fields: { title: name, ...fields }, blanks: [], confidence: 0.8, label: name, ...(owner != null ? { owner } : {}), ...(same ? { same_as: { id: same, p: 0.9 } } : {}) };
    })).filter((s) => s.span[0] >= 0);
    answered++;
    return new Response(JSON.stringify({ suggestions, checks }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
  await store.refresh();
  const screen = pageScreen(store, nav, "p1");
  document.body.append(screen.el);
  const button = await vi.waitFor(() => screen.el.querySelector<HTMLButtonElement>(`.mode button[aria-label=${mode}]`) ?? Promise.reject(new Error("no mode buttons")));
  button.click();
  const host = mode === "Edit" ? ".rich-host .ProseMirror" : ".source-host .cm-editor";
  await vi.waitFor(() => expect(screen.el.querySelector(host)).not.toBeNull(), { timeout: 10000 });
  const marks = (kind = "[data-suggest]") => [...screen.el.querySelectorAll(kind)].map((s) => s.textContent);
  const buttons = () => [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].map((b) => b.textContent);
  return { screen, marks, buttons, answered: () => answered, events: () => server.state.events, tasks: () => server.state.tasks as { title: string }[], body: () => store.pages.get("p1")!.body };
}

describe("accepting a link suggestion in the rich editor", () => {
  it.each([
    ["an H2", "## Home gym and exercise\n\nlong walks", "## [[Home gym]] and exercise\n\nlong walks"],
    ["a list item", "- Home gym and walks\n- swims", "- [[Home gym]] and walks\n- swims"],
    ["a task item", "- [ ] Home gym check\n- [ ] swims", "- [ ] [[Home gym]] check\n- [ ] swims"],
    ["a quote", "> Home gym matters\n> a lot", "> [[Home gym]] matters\n> a lot"],
    ["bold and italic words beside it", "**Fit** Home gym *daily*", "**Fit** [[Home gym]] *daily*"],
    ["bold words around it", "**my Home gym first**", "**my [[Home gym]] first**"],
    ["a journal entry", "## Journal\n\n**10:26** Home gym done", "## Journal\n\n**10:26** [[Home gym]] done"],
    ["a heading before the same link", "## Home gym and exercise\n\nSee [[Home gym]] later", "## [[Home gym]] and exercise\n\nSee [[Home gym]] later"]
  ])("in %s keeps the line as it was, and Undo restores it", async (_, start, linked) => {
    const t = await edit("memory", start, "Edit");
    const dot = await vi.waitFor(() => { expect(names(t.screen.el)).toEqual(["Link Home gym"]); return dots(t.screen.el)[0]; }, { timeout: 5000 });
    dot.click();
    [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent === "Link")!.click();
    await vi.waitFor(() => expect(t.body()).toBe(linked));
    const undo = await vi.waitFor(() => t.screen.el.querySelector<HTMLButtonElement>(".suggest-line-action") ?? Promise.reject(new Error("no Undo")));
    undo.click();
    await vi.waitFor(() => expect(t.body()).toBe(start));
    t.screen.dispose!();
  });

  // With an AI that finds nothing in the changed paragraph.
  it.each([[[] as AiLinks]])("offers only Undo for 30 seconds, then leaves nothing beside the paragraph (AI %j)", async (ai) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    onTestFinished(() => { vi.useRealTimers(); });
    const t = await edit("memory", "Home gym and long walks by the river.", "Edit", ai);
    const dot = await vi.waitFor(() => dots(t.screen.el)[0] ?? Promise.reject(new Error("no dot")), { timeout: 5000 });
    dot.click();
    [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent === "Link")!.click();
    await vi.waitFor(() => expect(t.screen.el.querySelector(".suggest-line")).not.toBeNull());
    vi.advanceTimersByTime(25000);
    await vi.waitFor(() => expect(t.answered()).toBe(1));
    await new Promise((r) => setTimeout(r, 200));
    expect([...t.screen.el.querySelectorAll(".suggest-line")].map((l) => l.textContent)).toEqual(["Linked Undo"]);
    vi.advanceTimersByTime(5000);
    await vi.waitFor(() => expect(t.screen.el.querySelector(".suggest-line, .sg-dots .mark-dot")).toBeNull());
    t.screen.dispose!();
  });
});

it("shows a mistake's whole correction in its card, and Apply writes it", async () => {
  const fix = "sealed by King John at Runnymede on 15 June 1215, after the barons had taken London and refused to pay for another war in France";
  const t = await edit("Trip", "", "Source", [], null, {}, null, [{ quote: "sealed in 1066", message: "The Magna Carta is from 1215.", fix }]);
  layOut(t.screen.el);
  const text = "The Magna Carta was sealed in 1066.\n";
  // A line is checked once the caret has left it.
  source(t.screen.el).dispatch({ changes: { from: 0, insert: text }, selection: { anchor: text.length } });
  const row = await vi.waitFor(() => t.screen.el.querySelector<HTMLButtonElement>(".sg-row") ?? Promise.reject(new Error("no row")), { timeout: 8000 });
  row.click();
  // The button's label is cut at three lines, so the words can't be only there.
  expect(document.querySelector(".suggest-menu .sg-body")!.textContent).toContain(fix);
  const change = [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent === "Apply")!;
  expect(described(change)).toBe(`“sealed in 1066” “${fix}”`);
  change.click();
  expect(source(t.screen.el).state.doc.toString()).toBe(`The Magna Carta was ${fix}.\n`);
  t.screen.dispose!();
});

describe("the name of a dot over a day", () => {
  it.each([
    ["Dentist 21 December at 9", "Add event: Dentist, Mon 21 Dec, 09:00"],
    ["Dentist tomorrow at 9", "Add event: Dentist, tomorrow, 09:00"],
    ["Call the landlord by 4 January", "Add task: Call the landlord, due Mon 4 Jan 2027"],
    ["Dentist 21 December at 9, then lunch on Friday at 1pm", "2 suggestions: Add event: Dentist, Mon 21 Dec, 09:00; Add event: lunch, Fri 18 Dec, 13:00"],
    ["lunch with Theo tuesday next week 1pm", "Add event: lunch with Theo, Tue 22 Dec, 13:00"],
    // "need to" is about its own clause, not a plan named after it.
    ["I need to book the lighting crew by friday, and dinner with Theo saturday 7pm.", "2 suggestions: Add task: book the lighting crew, due Fri 18 Dec; Add event: dinner with Theo, Sat 19 Dec, 19:00"],
    ["need to pay rent friday and gym 6pm", "2 suggestions: Add task: pay rent, due Fri 18 Dec; Add event: gym, 18:00"],
    ["must email sam, lunch w ada sat 1pm", "Add event: lunch w ada, Sat 19 Dec, 13:00"],
    ["call sam about the lease, dinner w ada sat 7pm", "Add event: dinner w ada, Sat 19 Dec, 19:00"],
    ["i need to call the bank at 3pm friday", "Add task: call the bank, due Fri 18 Dec, 15:00"],
    ["need to pay rent friday and call the bank saturday at 3pm", "2 suggestions: Add task: pay rent, due Fri 18 Dec; Add task: call the bank, due Sat 19 Dec, 15:00"],
    ["need to pick up ada, sam and max at 3pm friday", "Add task: pick up ada, sam and max, due Fri 18 Dec, 15:00"],
    ["need to cancel gym, yoga and dinner on friday", "Add task: cancel gym, yoga and dinner, due Fri 18 Dec"],
    // One verb and what it takes, up to a deadline.
    ["buy milk, coffee by friday", "Add task: buy milk, coffee, due Fri 18 Dec"],
    ["need to buy milk, coffee by 5pm friday", "Add task: buy milk, coffee, due Fri 18 Dec, 17:00"],
    ["- [ ] book hotel, flight by friday", "Add task: book hotel, flight, due Fri 18 Dec"],
    ["buy milk friday, coffee by saturday", "2 suggestions: Add task: buy milk, due Fri 18 Dec; Add task: coffee, due Sat 19 Dec"],
    // Capture wrote the time before a journal entry's words.
    ["## Journal\n\n**10:26** ![[photo.png]]\n\n**10:31** dentist friday 3pm", "Add event: dentist, Fri 18 Dec, 15:00"],
    ["## Journal\n\n**10:26** dentist friday", "Add event: dentist, Fri 18 Dec, no time"],
    ["## Journal\n\n**10:26** gym friday called off\n\n**10:31** dentist friday 3pm", "Add event: dentist, Fri 18 Dec, 15:00"],
    ["## Journal\n\n**10:26** tired\ngym friday called off\n\n**10:31** dentist friday 3pm", "Add event: dentist, Fri 18 Dec, 15:00"],
    // Inline code is part of the title.
    ["call `mum` on friday", "Add task: call mum, due Fri 18 Dec"],
    ["`gym` with Theo saturday 7pm", "Add event: gym with Theo, Sat 19 Dec, 19:00"],
    ["lunch with `Theo` friday 1pm is cancelled\n\ndentist friday 3pm", "Add event: dentist, Fri 18 Dec, 15:00"],
    ["on friday call **`mum`**", "Add task: call mum, due Fri 18 Dec"],
    ["call **my `mum`** on friday", "Add task: call my mum, due Fri 18 Dec"],
    ["- [ ] call `mum`, fix `a, b` by friday", "Add task: call mum, fix a, b, due Fri 18 Dec"],
    ["read `v1. notes` on friday", "Add task: read v1. notes, due Fri 18 Dec"],
    ["fix ``a`b`` and `__init__.py` on friday", "Add task: fix a`b and __init__.py, due Fri 18 Dec"]
  ])("%s", async (body, name) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 14, 9) });
    onTestFinished(() => { vi.useRealTimers(); });
    const t = await edit("Trip", body, "Edit");
    await vi.waitFor(() => expect(names(t.screen.el)).toEqual([name]), { timeout: 5000 });
    t.screen.dispose!();
  });
});

describe("a to-do in a journal entry", () => {
  const LANDLORD = "Add task: call the landlord";
  const milk = "buy milk, eggs and bread";
  const lunch: AiLinks = [["lunch with Ada", "Lunch with Ada", "event"]];
  const made = { title: "Buy groceries", page_id: "p1", source_anchor: "10:26" };
  const box = { ...made, title: "buy milk" };
  const dentist = "Add event: dentist, Fri 18 Dec, 15:00";
  const visit = { title: "Dentist appointment", starts_at: "2026-12-18T15:00:00Z", ends_at: "2026-12-18T16:00:00Z" };
  const two = "[ ] buy milk friday 3pm\n[ ] water the plants friday 4pm";
  // The second entry, which has no task, is offered in every row.
  type Row = [string, "Edit" | "Source", string, AiLinks | null, Partial<Task & CalendarEvent> | Partial<Task & CalendarEvent>[] | null, string[], JournalCapture[]?];
  const capture = (ai_read: boolean) => (tasks: number): JournalCapture[] => [{ anchor: "10:26", ai_read, tasks }];
  const [read, unread] = [capture(true), capture(false)];
  it.each<Row>([
    ["is offered in an entry kept as a note", "Edit", milk, [], null, [`Add task: ${milk}`]],
    ["is offered in an entry kept as a note", "Source", milk, [], null, [`Add task: ${milk}`]],
    ["is not offered once Capture made a task with another title", "Edit", milk, [], made, []],
    ["is not offered once Capture made a task with another title", "Source", milk, [], made, []],
    ["is not offered once the task is done", "Edit", milk, [], { ...made, title: milk, status: "done" }, []],
    ["is not offered on a later line of the entry", "Source", `- [ ] buy milk\n- [ ] ${milk}`, [], { ...made, status: "done" }, []],
    ["is offered next to a task from another entry", "Edit", milk, [], { ...made, source_anchor: "09:00" }, [`Add task: ${milk}`]],
    ["is offered next to a task from another note", "Edit", milk, [], { ...made, page_id: "p2" }, [`Add task: ${milk}`]],
    ["with a day is not offered once Capture made a task", "Edit", "dentist friday 3pm", [], made, []],
    ["from the AI is not offered once Capture made a task", "Edit", "lunch with Ada", lunch, made, []],
    // Capture puts a space before the "#". A blank line ends the entry.
    ["is not offered below a line of the entry that starts with #", "Edit", "shopping\n # list\ndentist friday 3pm", [], made, []],
    ["is not offered below a line of the entry that starts with #", "Source", "shopping\n # list\ndentist friday 3pm", [], made, []],
    ["is offered under a heading below the entry", "Edit", "shopping\n\n # Plan\ndentist friday 3pm", [], made, [dentist]],
    ["is offered under a heading below the entry", "Source", "shopping\n\n # Plan\ndentist friday 3pm", [], made, [dentist]],
    ["is offered after a blank line below a line that starts with #", "Edit", "shopping\n # list\n\ndentist friday 3pm", [], made, [dentist]],
    // Without the AI, Capture reads only the checkbox lines.
    ["is offered beside a checkbox line's task when the AI didn't read the entry", "Edit", "[ ] buy milk\ndentist friday 3pm", null, box, [dentist], unread(1)],
    ["is offered beside a checkbox line's task when the AI didn't read the entry", "Source", "[ ] buy milk\ndentist friday 3pm", null, box, [dentist], unread(1)],
    ["is offered when the AI, on by now, didn't read the entry", "Edit", "[ ] buy milk\ndentist friday 3pm", [], box, [dentist], unread(1)],
    ["is not offered beside a checkbox line's task when nobody knows whether the AI read the entry", "Edit", "[ ] buy milk\ndentist friday 3pm", null, box, []],
    ["is not offered when the AI, off by now, read the entry", "Edit", "[ ] buy milk\ndentist friday 3pm", null, box, [], read(1)],
    ["is not offered when the AI read the entry and its task is deleted", "Source", "dentist friday 3pm", null, null, [], read(0)],
    ["is not offered on a checkbox line with a task", "Edit", "[ ] buy milk friday 3pm\ntired", null, box, [], unread(1)],
    ["is not offered once an entry has more tasks than checkbox lines", "Edit", "[ ] buy milk\ndentist friday 3pm", null, [box, { ...made, title: "Dentist" }], [], unread(1)],
    ["is not offered once an entry has more tasks than checkbox lines", "Source", "[ ] buy milk\ndentist friday 3pm", null, [box, { ...made, title: "Dentist" }], [], unread(1)],
    // One task for each line, one of them deleted.
    ...(["Edit", "Source"] as const).flatMap((mode) => [
      ["is not offered on a checkbox line whose task is deleted", mode, two, null, box, [], unread(2)],
      ["is offered beside a checkbox line whose only task is deleted", mode, "[ ] buy milk friday 5pm\ndentist friday 3pm", null, null, [dentist], unread(1)],
      ["is offered in a list typed below the entry, not in the entry's own", mode, "[ ] buy milk friday 5pm\n\n- [ ] water the plants friday 4pm", null, null, ["Add task: water the plants, due Fri 18 Dec, 16:00"], unread(1)],
      ["is not offered below a blank line of the entry when its task is deleted", mode, "[ ] buy milk\n\n- [ ] water the plants friday 4pm", null, box, [], unread(2)],
      ["is not offered in an entry that was moved here", mode, "buy milk friday 3pm", null, { ...box, page_id: "p2" }, []],
      ["is not offered once its task is renamed and moved", mode, "[ ] buy milk\ndentist friday 3pm", null, [box, { ...made, title: "Teeth", due_on: "2026-12-21" }], [], unread(1)],
      ["is not offered on a ticked line whose task is done", mode, "[x] buy milk friday 3pm\ntired", null, { ...box, status: "done" }, [], unread(1)],
      ["is offered in the other entry of the same minute", mode, "buy milk\n\n**10:26** dentist friday 3pm", [], box, [dentist]],
      ["is not offered beside its event under another title", mode, "dentist friday 3pm", [], visit, []],
      ["is not offered beside its event under another title, with the AI off", mode, "dentist friday 3pm", null, visit, []],
      ["is offered beside another event at the same time", mode, "dentist friday 3pm", [], { ...visit, title: "Team lunch" }, [dentist]],
      ["is not offered on a line that lists people", mode, "call w nora, piet h, ines b", [["call w nora, piet h, ines b", "Call Nora, Piet and Ines", "task"]], null, []],
      ["is offered on a line with one person and a thing to do", mode, "call nora about the keys", [], null, ["Add task: call nora about the keys"]]
    ] as Row[])
  ])("%s, in %s: %s", async (_, mode, words, ai, task, offered, captures = []) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 14, 9) });
    const dispatched = vi.spyOn(RichView.prototype, "dispatch");
    onTestFinished(() => { vi.useRealTimers(); dispatched.mockRestore(); });
    const t = await edit("2026-12-14", "", mode, ai, task, { task: "suggest" }, null, [], captures);
    // Only lines written since the note opened are read as to-dos.
    const body = `## Journal\n\n**10:26** ${words}\n\n**10:31** call the landlord\n\nlast line`;
    if (mode === "Source") {
      layOut(t.screen.el);
      write(t.screen.el, body);
    } else {
      t.screen.el.querySelector<HTMLElement>(".rich-host .ProseMirror")!.focus();
      const view = await vi.waitFor(() => (dispatched.mock.contexts.at(-1) as RichView | undefined) ?? Promise.reject(new Error("no editor")));
      view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, fromMarkdown(body).doc.content));
      view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    }
    // Without a layout, the rich editor puts every line under one dot.
    const each = () => names(t.screen.el).flatMap((name) => name!.replace(/^\d+ suggestions: /, "").split("; "));
    await vi.waitFor(() => expect(each()).toEqual([...offered, LANDLORD]), { timeout: 8000 });
    t.screen.dispose!();
  });
});

describe("a note named several times", () => {
  it.each(["Edit", "Source"] as const)("is offered at its first mention only,and nowhere after a link to it, in %s", async (mode) => {
    const t = await edit("Trip", "Home gym today\n\nHome gym and Hobbies\n\n[[Hobbies]] then Home gym\n\nHobbies again", mode);
    await vi.waitFor(() => expect(names(t.screen.el)).toEqual(["2 suggestions: Link Home gym; Link Hobbies"]), { timeout: 5000 });
    // Linking the first does not offer the next.
    dots(t.screen.el)[0].click();
    [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent === "Link Home gym")!.click();
    [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent === "Link")!.click();
    await vi.waitFor(() => expect(names(t.screen.el)).toEqual(["Link Hobbies"]));
    t.screen.dispose!();
  });
});

describe("the day of a task made from the note", () => {
  // `inEdit` is the linked line in Edit, where the link has no marks of its
  // own, and what Undo leaves there.
  type Row = [line: string, linked: string, left: RegExp, title?: string | undefined, inEdit?: [linked: string, undone: string]];
  const rows: Row[] = [
    ["call `mum` on friday", "<call `mum`> on friday", /^$/, undefined, ["<call mum> on friday", "call `mum` on friday"]],
    ["read `v1. notes` on friday", "<read `v1. notes`> on friday", /^$/, undefined, ["<read v1. notes> on friday", "read `v1. notes` on friday"]],
    ["call **mum** on friday", "<call **mum**> on friday", /^$/, undefined, ["<call mum> on friday", "call **mum** on friday"]],
    ["**call *mum* and** ==dad== on friday", "<**call *mum* and** ==dad==> on friday", /^$/, undefined, ["**<call mum and dad>** on friday", "**call *mum* and** ==dad== on friday"]],
    // Edit writes a "\" twice only where Markdown needs it.
    ["clean temp\\\\old on friday", "<clean temp\\\\old> on friday", /^$/, undefined, ["<clean temp\\\\old> on friday", "clean temp\\old on friday"]],
    ["call the landlord on friday", "<call the landlord> on friday", /^$/],
    ["Tomorrow, email the venue.", "Tomorrow, <email the venue>.", /^$/],
    ["call sam on friday about the lease and the keys", "<call sam on friday about the lease and the keys>", /^$/],
    ["call mum on friday (urgent)", "<call mum on friday (urgent)>", /^$/],
    ["call mum on friday #family", "<call mum on friday #family>", /^$/],
    ["finish the report by the end of friday", "<finish the report> by the end of friday", /^$/],
    ["dentist friday", "<dentist friday>", /^$/, "Dentist friday"],
    // The other day of the range has no words left for a title.
    ["from friday to monday call mum", "from friday to monday <call mum>", /^Add task, due [^;:]*$/],
    // The other plan of the line is still offered.
    ["dentist friday, then lunch on monday", "<dentist> friday, then lunch on monday", /^Add (task|event): lunch, [^;]*$/],
    ["call mum on friday and email dad on monday", "<call mum> on friday and email dad on monday", /^Add task: email dad, [^;]*$/]
  ];
  it.each((["Edit", "Source"] as const).flatMap((mode) => rows.map((row): ["Edit" | "Source", ...Row] => [mode, ...row])))("is not offered again once its words are linked, the line reads the same, and Undo restores it: %s, %s", async (mode, line, written, left, title, inEdit) => {
    const [linked, undone] = mode === "Edit" && inEdit ? inEdit : [written, line];
    const t = await edit("Trip", line, mode);
    const plans = () => names(t.screen.el).filter((n) => /Add (task|event)|Link |suggestions/.test(n!)).join();
    const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent === label);
    const dot = await vi.waitFor(() => dots(t.screen.el)[0] ?? Promise.reject(new Error("no dot")), { timeout: 5000 });
    // The card takes the focus from the editor, which then reads the line again.
    if (mode === "Edit") t.screen.el.querySelector<HTMLElement>(".rich-host .ProseMirror")!.focus();
    dot.click();
    if (inEdit) await new Promise((r) => setTimeout(r, 100));
    if (/suggestions/.test(dot.ariaLabel!)) [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")][0].click();
    const add = () => button("Add") ?? button("Add");
    if (!add()) (button("Create task…") ?? button("Create event…"))!.click();
    if (title) {
      const field = document.querySelector<HTMLInputElement>(".suggest-menu input[aria-label=Title]")!;
      field.value = title;
      field.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }
    add()!.click();
    await vi.waitFor(() => expect(t.body()?.replace(/\[([^\]]*)\]\(aquamarine:aquamarine\/(?:task|event)-[^)]*\)/, "<$1>")).toBe(linked), { timeout: 5000 });
    // The link has its record's name, and the dots are read again, by now.
    await new Promise((r) => setTimeout(r, 600));
    expect(plans()).toMatch(left);
    if (plans()) {
      dots(t.screen.el)[0].click();
      expect(document.querySelector(".suggest-menu")!.textContent).not.toContain("Same as");
      dots(t.screen.el)[0].click();
    }
    if (mode === "Edit") expect(t.screen.el.querySelector(".rich-host .ProseMirror")!.textContent!.toLowerCase()).toBe(undone.replace(/\\(\W)/g, "$1").replace(/[*=`]/g, "").toLowerCase());
    const undo = await vi.waitFor(() => t.screen.el.querySelector<HTMLButtonElement>(".suggest-line-action") ?? Promise.reject(new Error("no Undo")));
    undo.click();
    await vi.waitFor(() => expect(t.body()).toBe(undone));
    t.screen.dispose!();
  });

  it.each(["Edit", "Source"] as const)("is made again when Ctrl+Z after Undo brings its link back, and the next Ctrl+Z restores the line, in %s", async (mode) => {
    const line = "call **mum** on friday";
    const t = await edit("Trip", line, mode);
    (await vi.waitFor(() => dots(t.screen.el)[0] ?? Promise.reject(new Error("no dot")), { timeout: 5000 })).click();
    [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent === "Add")!.click();
    (await vi.waitFor(() => { expect(t.body()).toContain("(aquamarine:"); return t.screen.el.querySelector<HTMLButtonElement>(".suggest-line-action") ?? Promise.reject(new Error("no Undo")); }, { timeout: 5000 })).click();
    await vi.waitFor(() => { expect(t.body()).toBe(line); expect(t.tasks()).toEqual([]); });
    const text = t.screen.el.querySelector<HTMLElement>(mode === "Edit" ? ".rich-host .ProseMirror" : ".source-host .cm-content")!;
    const ctrlZ = () => text.dispatchEvent(new KeyboardEvent("keydown", { key: "z", keyCode: 90, ctrlKey: true, bubbles: true, cancelable: true }));
    ctrlZ();
    await vi.waitFor(() => expect(t.body()).toContain(`(aquamarine:aquamarine/task-${(t.tasks()[0] as unknown as Task).id}) on friday`), { timeout: 5000 });
    ctrlZ();
    await vi.waitFor(() => expect(t.body()).toBe(line));
    t.screen.dispose!();
  });

  // Edit has no backticks in the words, so a plain line may read the same.
  it.each<["Edit" | "Source", body: string, saved: string]>([
    ["Edit", "call the landlord on friday", "<call the landlord> on friday"],
    ["Edit", "call `mum` on friday\n\ncall mum on friday", "call `mum` on friday\n\ncall mum on friday"],
    ["Source", "call `mum` on friday\n\ncall mum on friday", "<call `mum`> on friday\n\ncall mum on friday"]
  ])("is linked to no other line when the note closes before the task is saved: %s, %s", async (mode, body, saved) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 14, 9) });
    onTestFinished(() => { vi.useRealTimers(); });
    const t = await edit("Trip", body, mode);
    const dot = await vi.waitFor(() => dots(t.screen.el)[0] ?? Promise.reject(new Error("no dot")), { timeout: 5000 });
    dot.click();
    // Both lines are offered: the first is the one with code.
    if (!t.buttons().includes("Add")) document.querySelector<HTMLButtonElement>(".suggest-menu button")!.click();
    [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent === "Add")!.click();
    t.screen.dispose!();
    await vi.waitFor(() => expect(t.tasks()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 300));
    expect(t.body()?.replace(/\[([^\]]*)\]\(aquamarine:aquamarine\/task-[^)]*\)/, "<$1>")).toBe(saved);
  });

  it.each<[by: string, rest: string, ai: AiLinks | null, linked: string]>([
    ["the device", " on friday", null, "<call mum> on friday"],
    ["the AI", " about the rent", [["call mum about the rent", "Call mum about rent", "task"]], "<call mum about the rent>"]
  ])("is linked to the words with inline code in Edit when Auto makes it: %s", async (_, rest, ai, linked) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 14, 9) });
    const made = vi.spyOn(RichView.prototype, "dispatch");
    onTestFinished(() => { vi.useRealTimers(); made.mockRestore(); });
    const t = await edit("Trip", "- [ ] call\n\nlast line", "Edit", ai, null, { task: "auto" });
    t.screen.el.querySelector<HTMLElement>(".rich-host .ProseMirror")!.focus();
    const view = await vi.waitFor(() => (made.mock.contexts.at(-1) as RichView | undefined) ?? Promise.reject(new Error("no editor")));
    let end = 0;
    view.state.doc.descendants((node, pos) => { if (node.text === "call") end = pos + node.nodeSize; });
    view.dispatch(view.state.tr.insert(end, [schema.text(" "), schema.text("mum", [schema.marks.code.create()]), schema.text(rest)]));
    // Auto leaves the caret's own line alone.
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    await vi.waitFor(() => expect(t.body()?.replace(/\[([^\]]*)\]\(aquamarine:aquamarine\/task-[^)]*\)/, "<$1>")).toBe(`- [ ] ${linked}\n\nlast line`), { timeout: 8000 });
    t.screen.dispose!();
  });

  it("comes without an AI note named after inline code in Edit", async () => {
    const dispatched = vi.spyOn(RichView.prototype, "dispatch");
    onTestFinished(() => { dispatched.mockRestore(); });
    const t = await edit("Trip", "", "Edit", [["cargo test", "Cargo test"], ["long swims", "Swimming"]]);
    t.screen.el.querySelector<HTMLElement>(".rich-host .ProseMirror")!.focus();
    const view = await vi.waitFor(() => (dispatched.mock.contexts.at(-1) as RichView | undefined) ?? Promise.reject(new Error("no editor")));
    view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, fromMarkdown("`cargo test` and notes on long swims\n\nlast line").doc.content));
    view.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
    await vi.waitFor(() => expect(names(t.screen.el)).toEqual(["Create note: Swimming"]), { timeout: 8000 });
    t.screen.dispose!();
  });

  it("is not made into a task or event when it repeats, by the device or the AI", async () => {
    const lines = ["pay rent every friday", "gym each other monday", "stretch every day at 7am", "standup daily at 9:30", "yoga every monday and friday", "piano evry 2nd friday", "feed the snake every 2 weeks from friday"];
    const t = await edit("Trip", "", "Source", [...lines.map((line): AiLinks[number] => [line, line, "task"]), ["long swims", "Swimming"]]);
    const text = [...lines, "Notes on long swims."].join("\n\n") + "\n";
    write(t.screen.el, text);
    await vi.waitFor(() => expect(names(t.screen.el).join()).toContain("Swimming"), { timeout: 8000 });
    await new Promise((r) => setTimeout(r, 600));
    expect(names(t.screen.el)).toEqual(["Create note: Swimming"]);
    // Auto, the default for tasks, links what it makes.
    expect(source(t.screen.el).state.doc.toString()).toBe(text);
    t.screen.dispose!();
  });

  it("stays inside one cell of a table in Source, and is not offered when the day has a cell of its own", async () => {
    const table = (cell: string) => `| Plan | Day |\n| --- | --- |\n| call mum | friday |\nemail dad | monday\n| ${cell} | soon |`;
    const t = await edit("Trip", table("call the landlord on friday"), "Source");
    const dot = await vi.waitFor(() => dots(t.screen.el)[0] ?? Promise.reject(new Error("no dot")), { timeout: 5000 });
    expect(names(t.screen.el)).toEqual([expect.stringMatching(/^Add task: call the landlord, /)]);
    dot.click();
    [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent === "Add")!.click();
    await vi.waitFor(() => expect(t.body()?.replace(/\[([^\]]*)\]\(aquamarine:aquamarine\/task-[^)]*\)/, "<$1>")).toBe(table("<call the landlord> on friday")), { timeout: 5000 });
    t.screen.dispose!();
  });
});

describe("a link to a task in Read", () => {
  it.each([
    ["call sam on friday about the lease", "call sam on friday about the lease"],
    ["call sam", "Call Sam about the lease"]
  ])("shows its own words when they hold a day, else the task's title: %s", async (words, seen) => {
    const server = fakeServer({ tasks: [{ id: "t1", title: "Call Sam about the lease", status: "open" }], pages: [{ id: "p1", title: "Trip", body: `[${words}](aquamarine:aquamarine/task-t1)`, updated_at: "2026-11-01T10:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = pageScreen(store, nav, "p1");
    document.body.append(screen.el);
    const read = await vi.waitFor(() => screen.el.querySelector<HTMLButtonElement>(".mode button[aria-label=Read]") ?? Promise.reject(new Error("no mode buttons")));
    read.click();
    await vi.waitFor(() => expect(screen.el.querySelector(".prose a.ref")).not.toBeNull());
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.el.querySelector(".prose a.ref")!.textContent).toBe(seen);
    screen.dispose!();
  });
});

describe("a line like an open task's title", () => {
  const TASK = "call sam about the lease and the keys";
  const rows: [line: string, main: string][] = [
    ["call sam on friday about the lease and the keys", "Link"],
    ["call tim on friday about the lease and the keys", "Add"],
    ["call [[Tim]] on friday about the lease and the keys", "Add"]
  ];
  it.each((["Edit", "Source"] as const).flatMap((mode) => rows.map((row) => [mode, ...row] as const)))("is offered as that task only when it names nobody else: %s, %s", async (mode, line, main) => {
    // The task is due on the friday that the line names.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 14, 9) });
    onTestFinished(() => { vi.useRealTimers(); });
    const t = await edit("Trip", line, mode, null, TASK);
    const dot = await vi.waitFor(() => dots(t.screen.el)[0] ?? Promise.reject(new Error("no dot")), { timeout: 5000 });
    dot.click();
    const card = document.querySelector(".suggest-menu")!;
    expect(card.querySelector(".sg-actions button")?.textContent).toBe(main);
    expect(card.textContent!.includes(`Same as ${TASK}`)).toBe(main === "Link");
    t.screen.dispose!();
  });

  // The server's answer is linked without asking, so a wrong one matters most.
  it.each([
    ["call sam", "[call sam about the lease and the keys](aquamarine:aquamarine/task-t1)"],
    ["call tim", "call tim about the lease and the keys"]
  ])("is linked by Auto, on the AI's word, only when it names nobody else: %s", async (who, body) => {
    const line = `${who} about the lease and the keys`;
    const t = await edit("Trip", "", "Source", [[line, line, "task", "t1"]], TASK, { link: "auto", task: "suggest" });
    // Auto leaves the caret's own line alone.
    write(t.screen.el, `${line}\n`);
    source(t.screen.el).dispatch({ selection: { anchor: line.length + 1 } });
    await vi.waitFor(() => expect(t.answered()).toBeGreaterThan(0), { timeout: 8000 });
    const shown = () => source(t.screen.el).state.doc.toString();
    if (body !== line) await vi.waitFor(() => expect(shown()).not.toBe(`${line}\n`), { timeout: 5000 });
    await new Promise((r) => setTimeout(r, 600));
    expect(shown()).toBe(`${body}\n`);
    t.screen.dispose!();
  });
});

describe("an AI task or event whose words name a day or time", () => {
  const FRI = "2026-12-18";
  const SAT = "2026-12-19";
  // `<…>` is a link to what Auto made; `offered` is the dot's name and the day
  // on its card. The note is a daily one in the rows that name a `title`.
  it.each<[line: string, ai: AiLinks, body: string, offered: [name: string, when?: string] | null, title?: string]>([
    ["I need to book the lighting crew by friday, and dinner with Theo saturday 7pm.",
      [["book the lighting crew by friday", "Book the lighting crew", "task", null, { due_on: FRI }], ["dinner with Theo saturday 7pm", "Dinner with Theo", "task", null, { due_on: SAT }]],
      "I need to <book the lighting crew> by friday, and dinner with Theo saturday 7pm.", ["Add event: dinner with Theo, Sat 19 Dec, 19:00", "Sat 19 19:00"]],
    ["need to pay rent friday and gym 6pm", [["pay rent friday", "Pay rent", "task", null, { due_on: FRI }], ["gym", "Gym", "task", null, { due_on: FRI }]],
      "need to <pay rent> friday and gym 6pm", ["Add event: gym, Fri 18 Dec, 18:00", "Fri 18 18:00"]],
    ["must email sam, lunch w ada sat 1pm", [["lunch w ada sat 1pm", "Lunch with Ada", "task", null, { due_on: SAT }]],
      "must email sam, lunch w ada sat 1pm", ["Add event: lunch with Ada, Sat 19 Dec, 13:00", "Sat 19 13:00"]],
    ["dinner with theo saturday 7pm", [["dinner with theo saturday 7pm", "Dinner with Theo", "event", null, { starts_at: SAT }]],
      "dinner with theo saturday 7pm", ["Add event: Dinner with Theo, Sat 19 Dec, 19:00", "Sat 19 19:00"]],
    ["meet sam friday", [["meet sam friday", "Meet Sam", "task"]],
      "meet sam friday", ["Add task: meet sam, due Fri 18 Dec", "Fri 18"]],
    // The day or time stands outside the words the AI quotes.
    ["meet ada friday", [["meet ada", "Meet Ada", "task"]],
      "meet ada friday", ["Add task: meet ada, due Fri 18 Dec", "Fri 18"]],
    ["dinner friday with Theo, 7pm", [["dinner friday with Theo", "Dinner with Theo", "event", null, { starts_at: FRI }]],
      "dinner friday with Theo, 7pm", ["Add event: Dinner with Theo, Fri 18 Dec, 19:00", "Fri 18 19:00"]],
    ["dentist thursday, gym friday", [["dentist thursday", "Dentist", "event", null, { starts_at: "2026-12-17" }]],
      "<dentist> thursday, gym friday", ["Add event: gym, Fri 18 Dec, no time"]],
    // The day of a time alone.
    ["friday:\ngym 6pm", [["gym", "Gym", "event"]],
      "friday:\ngym 6pm", ["Add event: Gym, Fri 18 Dec, 18:00", "Fri 18 18:00"]],
    ["yoga with Ada 6pm", [["yoga with Ada", "Yoga with Ada", "event"]],
      "yoga with Ada 6pm", ["Add event: Yoga with Ada, Wed 16 Dec, 18:00", "Wed 16 18:00"], "2026-12-16"],
    ["gym with Ada 6pm", [["gym with Ada", "Gym with Ada", "event"]],
      "gym with Ada 6pm", ["Add event: Gym with Ada, 18:00, no day", "18:00, add day"]],
    // No am or pm.
    ["dinner with Theo sat at 8", [["dinner with Theo sat at 8", "Dinner with Theo", "event", null, { starts_at: `${SAT}T20:00` }]],
      "<dinner with Theo> sat at 8", null],
    ["dinner with Ada sat at 8", [["dinner with Ada sat at 8", "Dinner with Ada", "event", null, { starts_at: SAT }]],
      "dinner with Ada sat at 8", ["Add event: Dinner with Ada, Sat 19 Dec, 20:00", "Sat 19 20:00"]],
    ["book concert tickets sat at 9", [["book concert tickets sat at 9", "Book concert tickets", "event", null, { starts_at: SAT }]],
      "book concert tickets sat at 9", ["Add event: Book concert tickets, Sat 19 Dec, 09:00", "Sat 19 09:00"]],
    ["book a table for dinner sat at 8", [["book a table for dinner sat at 8", "Book a table for dinner", "event", null, { starts_at: SAT }]],
      "book a table for dinner sat at 8", ["Add event: Book a table for dinner, Sat 19 Dec, 20:00", "Sat 19 20:00"]],
    ["breakfast with Theo sat at 8am", [["breakfast with Theo sat at 8am", "Breakfast with Theo", "event", null, { starts_at: `${SAT}T20:00` }]],
      "breakfast with Theo sat at 8am", ["Add event: Breakfast with Theo, Sat 19 Dec, 20:00", "Sat 19 20:00"]],
    ["i need to call the bank at 3pm friday", [["call the bank at 3pm friday", "Call the bank", "task", null, { due_on: FRI, scheduled_at: `${FRI}T15:00` }]],
      "i need to <call the bank> at 3pm friday", null],
    ["meeting fri 2-3:30", [["meeting fri 2-3:30", "Meeting", "event", null, { starts_at: FRI }]],
      "meeting fri 2-3:30", ["Add event: Meeting, Fri 18 Dec, 14:00", "Fri 18 14:00"]],
    ["workshop fri 10-2:30", [["workshop fri 10-2:30", "Workshop", "event", null, { starts_at: `${FRI}T10:00`, ends_at: `${FRI}T14:30` }]],
      "<workshop> fri 10-2:30", null],
    // A day gone by, another clause's day, and one day in two phrases.
    ["pay sam back for dinner last friday", [["pay sam back for dinner last friday", "Pay Sam back", "task"]],
      "<pay sam back for dinner> last friday", null],
    ["passport photos, mum is coming friday", [["passport photos", "Passport photos", "task"]],
      "<passport photos>, mum is coming friday", ["Add task: mum is coming, due Fri 18 Dec"]],
    ["passport forms, by friday 3pm", [["passport forms", "Passport forms", "event"]],
      "passport forms, by friday 3pm", ["Add event: Passport forms, Fri 18 Dec, 15:00", "Fri 18 15:00"]],
    ["meet ada tuesday next week", [["meet ada tuesday next week", "Meet Ada", "task", null, { due_on: "2026-12-22" }]],
      "<meet ada> tuesday next week", null]
  ])("is made on Auto only when it holds them all, and else offered with them: %s, %j", async (line, ai, body, offered, title = "Trip") => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 14, 9) });
    onTestFinished(() => { vi.useRealTimers(); });
    const t = await edit(title, "","Source", ai, null, { task: "auto", event: "auto" });
    // Auto leaves the caret's own line alone.
    write(t.screen.el, `${line}\n`);
    source(t.screen.el).dispatch({ selection: { anchor: line.length + 1 } });
    await vi.waitFor(() => expect(t.answered()).toBeGreaterThan(0), { timeout: 8000 });
    await new Promise((r) => setTimeout(r, 800));
    expect(source(t.screen.el).state.doc.toString().replace(/\[([^\]]*)\]\(aquamarine:aquamarine\/(?:task|event)-[^)]*\)/g, "<$1>")).toBe(`${body}\n`);
    expect(names(t.screen.el)).toEqual(offered ? [offered[0]] : []);
    if (offered?.[1]) {
      dots(t.screen.el)[0].click();
      expect([...document.querySelectorAll(".suggest-menu .sg-chip")].map((c) => c.textContent!.trim())).toContain(offered[1]);
    }
    t.screen.dispose!();
  });

  it.each([
    ["dinner sat 7-9pm", "19:00", "21:00"],
    ["dinner sat 8-9:30", "20:00", "21:30"]
  ])("is added with the end written that the AI left out: %s", async (line, starts, ends) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 14, 9) });
    onTestFinished(() => { vi.useRealTimers(); });
    const t = await edit("Trip", "", "Source", [[line, "Dinner", "event", null, { starts_at: `${SAT}T${starts}` }]]);
    write(t.screen.el, `${line}\n`);
    const dot = await vi.waitFor(() => { expect(t.answered()).toBeGreaterThan(0); return dots(t.screen.el)[0] ?? Promise.reject(new Error("no dot")); }, { timeout: 8000 });
    dot.click();
    const add = await vi.waitFor(() => [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent === "Add") ?? Promise.reject(new Error("no Add event")));
    add.click();
    await vi.waitFor(() => expect(t.events()).toEqual([expect.objectContaining({ starts_at: new Date(`${SAT}T${starts}`).toISOString(), ends_at: new Date(`${SAT}T${ends}`).toISOString() })]));
    t.screen.dispose!();
  });

  it("keeps a time without a day when the day is picked on its card", async () => {
    const t = await edit("Trip", "", "Source", [["swim with Ada", "Swim with Ada", "event"]]);
    write(t.screen.el, "swim with Ada 6pm\n");
    const dot = await vi.waitFor(() => { expect(t.answered()).toBeGreaterThan(0); return dots(t.screen.el)[0] ?? Promise.reject(new Error("no dot")); }, { timeout: 8000 });
    dot.click();
    const press = (label: string) => vi.waitFor(() => ([...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent!.trim() === label) ?? Promise.reject(new Error(`no ${label}`))) as HTMLButtonElement).then((b) => b.click());
    await press("18:00, add day");
    const day = document.querySelector<HTMLInputElement>(".suggest-menu input[type=date]")!;
    day.value = SAT;
    day.dispatchEvent(new Event("change", { bubbles: true }));
    await press("Add");
    await vi.waitFor(() => expect(t.events()).toEqual([expect.objectContaining({ starts_at: new Date(`${SAT}T18:00`).toISOString() })]));
    t.screen.dispose!();
  });
});

describe("a line that both the device and the AI read as a task", () => {
  it.each<[line: string, ai: AiLinks[number], body: string, made: string[], offered: string[], open?: string]>([
    ["Alice:\nsend slides friday", ["send slides friday", "Send slides", "task", null, {}, 0.2], "Alice:\nsend slides friday", [], ["Add task: send slides, due Fri 18 Dec"]],
    ["pay tuition friday", ["pay tuition friday", "Pay uni tuition", "task"], "pay tuition friday", [], ["Add task: pay tuition, due Fri 18 Dec"], "Pay uni tuition"],
    ["sorry im late, must call bob friday", ["must call bob friday", "Call Bob", "task"], "sorry im late, must call bob friday", [], ["Add task: call bob, due Fri 18 Dec"]],
    ["pay rent friday", ["pay rent", "Pay rent", "task", null, { due_on: "2026-12-18" }], "<pay rent> friday", ["pay rent"], []],
    ["pay fees friday", ["pay fees", "Pay fees", "task"], "<pay fees> friday", ["pay fees"], []],
    ["remember to pay tax friday", ["remember to pay tax friday", "Pay tax", "task"], "remember to <pay tax> friday", ["pay tax"], []],
    ["pay water friday", ["pay water friday", "Pay water", "task", null, { due_on: "2026-12-17" }], "pay water friday", [], ["Add task: pay water, due Thu 17 Dec"]],
    ["call bob, then pay gas friday", ["call bob, then pay gas friday", "Call Bob, then pay gas", "task"], "call bob, then pay gas friday", [], ["Add task: call bob, then pay gas, due Fri 18 Dec"]],
    ["buy milk, mum is coming friday", ["buy milk", "Buy milk", "task"], "<buy milk>, mum is coming friday", ["buy milk"], ["Add task: mum is coming, due Fri 18 Dec"]]
  ])("is made or offered once when the caret leaves it after the answer: %s", async (line, ai, body, made, offered, open) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 14, 9) });
    onTestFinished(() => { vi.useRealTimers(); });
    const t = await edit("Trip", "", "Source", [ai], open, { task: "auto" }, null);
    source(t.screen.el).dispatch({ changes: { from: 0, insert: `${line}\n` }, selection: { anchor: line.length } });
    await vi.waitFor(() => expect(t.answered()).toBeGreaterThan(0), { timeout: 8000 });
    await new Promise((r) => setTimeout(r, 200));
    source(t.screen.el).dispatch({ selection: { anchor: line.length + 1 } });
    await new Promise((r) => setTimeout(r, 800));
    expect(t.tasks().map((x) => x.title).filter((title) => title !== open)).toEqual(made);
    expect(source(t.screen.el).state.doc.toString().replace(/\[([^\]]*)\]\(aquamarine:aquamarine\/task-[^)]*\)/g, "<$1>")).toBe(`${body}\n`);
    expect(names(t.screen.el)).toEqual(offered);
    t.screen.dispose!();
  });
});

describe("the open note as a link target", () => {
  it("is never offered for its own title", async () => {
    const t = await edit("Home gym", "## Home gym and Hobbies\n\nHome gym walks", "Edit");
    await vi.waitFor(() => expect(t.marks()).toEqual(["Hobbies"]), { timeout: 5000 });
    t.screen.dispose!();
  });

  it("is never offered when the AI names it, while another note still is", async () => {
    const t = await edit("Home gym", "", "Source", [["my routine", "Home gym"], ["long swims", "Swimming"]]);
    write(t.screen.el, "Notes on my routine and long swims.\n");
    await vi.waitFor(() => expect(names(t.screen.el)).toEqual(["Create note: Swimming"]), { timeout: 5000 });
    t.screen.dispose!();
  });
});

describe("the card for a name in the note, or for a task that names people", () => {
  const person = (recordId: string, name: string) => ({ extensionId: "people", recordId, name, prefix: "@", collection: "People", person: true, aliases: [] });
  const people: Known = { notes: [{ id: "p2", title: "Dana Whitfield", aliases: [] }], tags: [], records: [person("n", "Priya Nair"), person("r", "Priya Raman"), person("d", "Dana Whitfield")] };

  it.each([
    ["Call Dana Whitfield on friday.", ["Dana Whitfield"]],
    ["Call the landlord on friday. Dana Whitfield got the promotion.", []],
    ["Priya Raman is back. Call Priya Raman on friday.", ["Priya Raman"]],
    ["Call Priya on friday.", []],
    ["Call Priya Raman on friday.", ["Priya Raman"]]
  ])("%s", async (line, chips) => {
    const { host, dispose } = await open(line);
    const day = /Add (task|event)/;
    const dot = await vi.waitFor(() => dots(host).find((d) => day.test(d.ariaLabel!)) ?? Promise.reject(new Error("no dot")));
    dot.click();
    const card = () => document.querySelector(".suggest-menu [role=dialog]");
    if (!card()) [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => day.test(b.textContent!))?.click();
    if (!card()) [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent === "Create task…")!.click();
    const names = people.records.map((r) => r.name);
    expect([...card()!.querySelectorAll(".sg-chip")].map((c) => c.textContent!.trim()).filter((t) => names.includes(t))).toEqual(chips);
    dispose();
  });

  it("offers a person after a first name that several people share", async () => {
    const { host, dispose } = await open("Call Priya about it.\n\nLunch with Priya Nair and Priya.\n\nPriya called, and Priya Nair.");
    await vi.waitFor(() => expect(names(host)).toEqual(["2 suggestions: Link Priya; Link Priya Nair"]));
    dispose();
  });

  // The button's label is cut at three lines, so a name can't be only there.
  // Each row of a list shows its name whole.
  it.each([
    ["another name", "Appointment at RMH.", ["RMH"], "RMH", "Royal Melbourne Hospital (Places)", ["Link"]],
    ["its own name", "Appointment at royal melbourne hospital.", ["RMH"], "royal melbourne hospital", "Places", ["Link"]],
    ["the name of two", "Appointment at RMH.", ["RMH", "RMH"], "RMH", null, ["Link to Royal Melbourne Hospital (Places)", "Link to Royal Mint House (Places)"]]
  ])("names what a link goes to, for words that are %s", async (_, body, aliases, head, text, links) => {
    const places = ["Royal Melbourne Hospital", "Royal Mint House"].slice(0, aliases.length);
    const { host, dispose } = await open(body, { notes: [], tags: [], records: places.map((name, i) => ({ ...person(`h${i}`, name), extensionId: "places", collection: "Places", person: false, aliases: [aliases[i]] })) });
    (await vi.waitFor(() => dots(host)[0] ?? Promise.reject(new Error("no dot")))).click();
    const card = document.querySelector(".suggest-menu")!;
    const buttons = [...card.querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.textContent!.startsWith("Link"));
    expect(card.querySelector(".sg-text")!.textContent).toBe(head);
    expect(buttons.map((b) => b.textContent)).toEqual(links);
    if (text) {
      expect(card.querySelector(".sg-body")?.textContent).toBe(text);
      expect(described(buttons[0])).toBe(`${head} ${text}`);
    }
    dispose();
  });

  async function open(body: string, known: Known = people) {
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fakeServer().fetch });
    await store.refresh();
    const host = document.createElement("div");
    // The dots stand beside a note's column.
    host.className = "doc";
    document.body.append(host);
    const dispose = render(() => {
      const suggest = { ...suggestSource(store, nav, { pageId: () => null, self: () => [], open: () => {} }), known: () => known };
      return <SourceEditor body={body} onBody={() => {}} suggest={suggest} />;
    }, host);
    return { host, dispose };
  }
});

const source = (el: Element) => EditorView.findFromDOM(el.querySelector<HTMLElement>(".source-host .cm-editor")!)!;
const write = (el: Element, insert: string) => source(el).dispatch({ changes: { from: 0, insert } });
const dots = (el: Element) => [...el.querySelectorAll<HTMLButtonElement>(".sg-dots .mark-dot")];
const names = (el: Element) => dots(el).map((d) => d.ariaLabel);
// What a screen reader adds to an element's name.
const described = (el: Element) => (el.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent).join(" ");
// Gives each line of the source editor its own height, which jsdom doesn't.
function layOut(el: Element) {
  const view = source(el);
  view.coordsAtPos = (pos) => {
    const line = view.state.doc.lineAt(pos).number;
    return { left: 10, right: 11, top: line * 40, bottom: line * 40 + 16 };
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
    await vi.waitFor(() => expect(names(t.screen.el)).toEqual(["2 suggestions: Create note: Stretching; Create note: Swimming"]), { timeout: 5000 });
    // Reading, with the focus out of the editor. `detail` tells a press from
    // Enter on the dot.
    source(t.screen.el).contentDOM.blur();
    dots(t.screen.el)[0].dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(t.buttons()).toEqual(expect.arrayContaining(["Create note: Stretching", "Create note: Swimming", "Dismiss"]));
    [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent === "Create note: Swimming")!.click();
    expect(t.buttons()).toContain("Create note");
    expect(document.querySelector(".suggest-menu")!.textContent).toContain("Swimming");
    // On a phone, the focus in the editor would open its keyboard.
    expect(source(t.screen.el).hasFocus).toBe(false);
    // Dismiss all goes back with one Undo.
    dots(t.screen.el)[0].click();
    dots(t.screen.el)[0].click();
    [...document.querySelectorAll<HTMLButtonElement>(".suggest-menu button")].find((b) => b.textContent === "Dismiss")!.click();
    await vi.waitFor(() => expect(dots(t.screen.el)).toEqual([]));
    const line = t.screen.el.querySelector<HTMLElement>(".suggest-line")!;
    expect(line.textContent).toBe("Dismissed 2 suggestions Undo");
    expect([...document.querySelectorAll(".sr-only[role=status]")].map((s) => s.textContent)).toContain("Dismissed 2 suggestions: morning stretches, long swims");
    line.querySelector("button")!.click();
    await vi.waitFor(() => expect(names(t.screen.el)).toEqual(["2 suggestions: Create note: Stretching; Create note: Swimming"]));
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

  it("stands beside every paragraph with a proposal, wherever the caret is", async () => {
    const hobbies = ["Archery", "Baking", "Climbing", "Drawing", "Embroidery", "Fencing", "Gardening"];
    const t = await edit("Trip", "", "Source", hobbies.map((name) => [`weekly ${name.toLowerCase()}`, name]));
    layOut(t.screen.el);
    const view = source(t.screen.el);
    view.focus();
    const text = hobbies.map((name) => `Notes on weekly ${name.toLowerCase()}.\n`).join("\n");
    view.dispatch({ changes: { from: 0, insert: text }, selection: { anchor: text.length } });
    const all = hobbies.map((name) => `Create note: ${name}`);
    await vi.waitFor(() => expect(names(t.screen.el)).toEqual(all), { timeout: 8000 });
    view.dispatch({ selection: { anchor: 0 } });
    dots(t.screen.el)[0].focus();
    // The editor reads its suggestions again just after the blur, and the dots in the next frame.
    await new Promise((done) => setTimeout(done, 100));
    expect(names(t.screen.el)).toEqual(all);
    t.screen.dispose!();
  });
});

// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from "vitest";
import { narrowWindow } from "./screen_media";
import { render, cleanup, fireEvent, screen, within } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { App } from "../src/app";
import { contextAt } from "../src/point_context";
import { collectContext } from "../src/ai_refs";
import { setAskMode } from "../src/ask_mode";
import { taskSheet } from "../src/screens/tasks";
import { keysFor } from "../src/collection_keys";
import { ExtensionHost } from "../src/extensions/host";
import { inlineSandbox } from "../src/extensions/sandbox";
import { preload } from "./preload";
// The app loads its screens with a dynamic import.
beforeAll(() => preload("screens/today", "screens/views", "screens/calendar", "screens/pages", "point_text"));
// The answer card is the AI on a narrow window; ai_anchored.test.tsx covers a wide one.
beforeEach(narrowWindow);

vi.mock("../src/platform.js", async (original) => ({ ...(await original<object>()), openExternal: vi.fn(), localFs: () => null }));
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
// jsdom has no PointerEvent; without it the events lose their button and position.
globalThis.PointerEvent ??= class extends MouseEvent {
  pointerId: number;
  constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; }
} as unknown as typeof PointerEvent;

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const button = (root: ParentNode, text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text || b.getAttribute("aria-label") === text)!;
const content = () => document.querySelector<HTMLElement>(".content")!;
const addTask = { id: "a1", tool: "tasks_create", summary: "Add task “Call the dentist”", arguments: { title: "Call the dentist" } };

// Ctrl+J docks the composer in ask mode; the answer shows in a card above it.
const box = () => document.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
const card = () => document.querySelector<HTMLElement>(".ai-answer");
const head = () => card()?.querySelector(".ai-answer-head p")?.textContent;
const ctrlJ = () => fireEvent.keyDown(document.activeElement || document, { key: "j", ctrlKey: true });

async function open(route = "inbox", data: Record<string, unknown> = {}, aiProviders: unknown[] = [], answer: { actions?: unknown[]; reply?: string; blocks?: unknown[]; hold?: ((url: string) => Promise<void> | undefined) | undefined } = {}) {
  location.hash = `#/${route}`;
  const server = fakeServer(data);
  const ai = fakeAi(server, answer.actions ?? [addTask], { aiProviders, reply: answer.reply, blocks: answer.blocks });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: (async (input, init) => { await answer.hold?.(String(input)); return ai.fetch(input, init); }) as typeof fetch });
  render(() => <App store={store} />);
  server.me.user.ai_enabled = true;
  await store.refresh();
  // The shell mounts once /me has answered, and its screen loads after that.
  await vi.waitFor(() => expect(document.querySelector(".app")).not.toBeNull());
  await wait();
  return { store, ai, runs: () => ai.requests.filter((r) => r.path === "/ai/runs" && r.method === "POST") };
}

function type(input: HTMLTextAreaElement, text: string) {
  fireEvent.input(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Enter" });
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  // Ask mode is the page's, so it outlives one test's app.
  setAskMode(false);
  localStorage.removeItem("aquamarine.capture-ai.u1.a1");
  document.body.replaceChildren();
  location.hash = "";
});

describe("what a new thread is about", () => {
  const place = (html: string) => {
    document.body.innerHTML = html;
    return (selector: string) => contextAt(document.querySelector(selector), "today");
  };

  it("reads a record, a day, a paragraph or the pane, and never an AI surface", () => {
    const at = place(`
      <section class="leaf" data-route="calendar">
        <div data-date="2026-11-18"><span id="slot"></span></div>
        <div data-ref="event:e1" aria-label="Dentist"><b id="ev">Dentist</b></div>
      </section>
      <main class="content"><p id="para">Plan   the launch</p><div id="blank"></div></main>
      <section data-ai-ui><p id="inside">An answer</p></section>`);

    const day = at("#slot")!;
    expect(day.context).toEqual({ screen: "calendar", selection: "The day 2026-11-18 (Wednesday)" });
    expect(day.anchor).toBe('[data-date="2026-11-18"]');
    expect(day.route).toBe("calendar");

    const event = at("#ev")!;
    expect(event.context).toEqual({ screen: "calendar", event_ids: ["e1"] });
    expect(event.label).toBe("Dentist");
    expect(event.anchor).toBe('[data-ref="event:e1"]');

    const para = at("#para")!;
    expect(para.context).toEqual({ screen: "today", selection: "Plan the launch" });
    expect(para.label).toBe("Plan the launch");

    expect(at("#blank")!.context).toEqual({ screen: "today" });
    expect(at("#inside")).toBeNull();
  });

  it("reads projects, days and extension records by their refs, and leaves a note's record link to its text", () => {
    const at = place(`
      <main class="content">
        <button data-ref="project:pr1" id="project"><span class="name">Garden</span><span class="count">3</span></button>
        <div data-ref="day:2026-11-18" id="day">Wed<small>18</small></div>
        <iframe data-ref="record:people/people/x1" data-ref-label="Ana" data-ref-kind="People" id="person"></iframe>
        <p><a class="ref" data-ref="people/x1" id="link">Ana</a></p>
        <li data-ref="task:t2" id="now"><time>11:35 am</time><button class="tl-now-title">Review the tutor</button></li>
        <button data-ref="task:t3" class="tl-pick" id="gap"><span>Email the printer</span><small>30 min</small></button>
        <div data-ref="task:t4" id="plain"><b>Call mum</b><small>30 min</small></div>
      </main>`);
    const cases: [string, object, string | undefined, string][] = [
      ["#project", { project_ids: ["pr1"] }, "Project", "Garden"],
      ["#day", { days: ["2026-11-18"], selection: "The day 2026-11-18 (Wednesday)" }, "Day", new Date("2026-11-18T12:00:00").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })],
      ["#person", { records: ["people/people/x1"], labels: { "people/people/x1": "Ana" } }, "People", "Ana"],
      ["#link", { selection: "Ana" }, undefined, "Ana"],
      ["#now", { task_ids: ["t2"] }, "Task", "Review the tutor"],
      ["#gap", { task_ids: ["t3"] }, "Task", "Email the printer"],
      ["#plain", { task_ids: ["t4"] }, "Task", "Call mum 30 min"]
    ];
    for (const [selector, context, kind, label] of cases) {
      const pointed = at(selector)!;
      expect(pointed.context, selector).toEqual({ screen: "today", ...context });
      expect([pointed.kind, pointed.label], selector).toEqual([kind, label]);
    }

    (document.querySelector("#project") as HTMLElement).focus();
    expect(collectContext("tasks", true)).toMatchObject({ project_ids: ["pr1"] });
  });
});

describe("the answer card", () => {
  it("asks about the calendar block under the pointer, else the focused one, and not while the box holds a draft", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T10:00:00Z") });
    const start = new Date(2026, 10, 3, 10);
    const events = [{ id: "e1", title: "Launch review", starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 3600000).toISOString(), all_day: false, source: "aquamarine" }];
    const { store, runs } = await open("calendar", { events });
    const block = () => content().querySelector<HTMLElement>('[data-ref="event:e1"]')!;
    const original = document.elementsFromPoint;
    let under: Element[] = [block()];
    document.elementsFromPoint = vi.fn(() => under) as unknown as typeof document.elementsFromPoint;

    fireEvent.pointerMove(document, { clientX: 300, clientY: 200 });
    ctrlJ();
    await vi.waitFor(() => expect(head()).toBe("Ask AI · Calendar · Launch review"));
    expect(document.activeElement).toBe(box());
    expect(box().placeholder).toBe("Ask about Launch review");
    type(box(), "what is this for");
    await wait(400);
    expect(runs()[0].body.context).toMatchObject({ screen: "calendar", event_ids: ["e1"] });
    fireEvent.click(button(card()!, "Close"));
    await wait();
    expect(card()).toBeNull();

    // Over empty space the question is about the screen, in a new conversation.
    under = [content()];
    ctrlJ();
    await wait();
    expect(box().placeholder).toBe("Ask AI");
    fireEvent.keyDown(box(), { key: "Escape" });

    // With a draft in the box the pointer doesn't count; with an empty box it does.
    under = [block()];
    box().focus();
    fireEvent.input(box(), { target: { value: "half" } });
    ctrlJ();
    await wait();
    expect(box().placeholder).toBe("Ask AI");
    fireEvent.input(box(), { target: { value: "" } });
    ctrlJ();
    await wait();
    expect(box().placeholder).toBe("Ask about Launch review");
    fireEvent.keyDown(box(), { key: "Escape" });

    // With the pointer gone from the window, the focused block is what Ctrl+J is about.
    fireEvent.mouseOut(document.body, { relatedTarget: null });
    under = [];
    block().focus();
    ctrlJ();
    await wait();
    expect(box().placeholder).toBe("Ask about Launch review");
    document.elementsFromPoint = original;
    store.stop();
  });

  it("asks about the note a link in a note's text names, from under the pointer", async () => {
    const at = "2026-11-01T10:00:00Z";
    const { store, runs } = await open("page/n1", { pages: [
      { id: "n1", title: "Call with Theo", body: "Back to [[Driftwood Hack brief]]. #meeting", tags: [], links: [], updated_at: at },
      { id: "n2", title: "Driftwood Hack brief", body: "", tags: [], links: [], updated_at: at }
    ] });
    const original = document.elementsFromPoint;
    try {
      const link = await vi.waitFor(() => content().querySelector<HTMLElement>(".prose [data-wiki]") ?? Promise.reject(new Error("no link yet")));
      document.elementsFromPoint = vi.fn(() => [link]) as unknown as typeof document.elementsFromPoint;
      fireEvent.pointerMove(document, { clientX: 300, clientY: 200 });
      fireEvent.keyDown(document.body, { key: "j", ctrlKey: true });
      await vi.waitFor(() => expect(head()).toBe("Ask AI · Note · Driftwood Hack brief"));
      type(box(), "what's left?");
      await vi.waitFor(() => expect(runs()).toHaveLength(1));
      expect(runs()[0].body.context).toMatchObject({ page_id: "n1", page_ids: ["n2"] });
    } finally {
      document.elementsFromPoint = original;
      store.stop();
    }
  });

  describe("on a link to a person whose words were changed, in an encrypted workspace", () => {
    const ID = "5b0e7c1a-2f64-4d38-9a51-c07d3e8b6f12";
    const WORDS = "Anna who I'm leaving";
    const at = "2026-11-01T10:00:00Z";
    const link = `[@${WORDS}](aquamarine:people/${ID})`;
    const people = (async (url: string) => new Response(url.endsWith("index.json") ? JSON.stringify([{ id: "people", name: "People", url: "people/" }])
      : url.endsWith("manifest.json") ? JSON.stringify({
        id: "people", name: "People", version: "1.0.0", minAppVersion: "0.1.0", scopes: [], main: "main.js",
        collections: { people: { schema: { type: "object", properties: { name: { type: "string" } } } } }, references: [{ prefix: "@", collection: "people", title: "name", view: "people" }]
      }) : "")) as unknown as typeof fetch;
    const proto = HTMLElement.prototype as unknown as { getBoundingClientRect?: () => DOMRect };
    const elementsFromPoint = document.elementsFromPoint;
    afterEach(() => {
      document.elementsFromPoint = elementsFromPoint;
      delete proto.getBoundingClientRect;
    });

    // Opens a page with the link on it, encrypted, with People on and the pointer over `selector`.
    async function pointAt(page: Record<string, unknown>, selector: string, hold?: (url: string) => Promise<void> | undefined) {
      const app = await open("page/n1", {
        pages: [{ id: "n1", title: "Plans", tags: [], links: [], updated_at: at, ...page }],
        records: [{ id: ID, extension_id: "people", collection: "people", data: { name: "Anna Sorensen" }, created_at: at }]
      }, [], { hold });
      const keys = keysFor(app.store);
      keys.ready = async () => {};
      keys.encrypted = (extension) => extension === "aquamarine";
      const host = new ExtensionHost(app.store, { fetch: people, sandbox: inlineSandbox });
      await host.load();
      await host.install((await host.index())[0]!);
      await host.enable("people");
      // The editor draws its links again once the extension runs.
      const target = () => content().querySelector<HTMLElement>(selector)!;
      await vi.waitFor(() => expect(target()).toBeTruthy(), { timeout: 3000 });
      document.elementsFromPoint = vi.fn(() => [target()]) as unknown as typeof document.elementsFromPoint;
      fireEvent.pointerMove(target(), { clientX: 400, clientY: 300 });
      return { ...app, host };
    }

    it("opens no card once the person has gone to another screen", async () => {
      const { store } = await pointAt({ body: `Call ${link}.` }, ".prose a.ref");
      try {
        ctrlJ();
        location.hash = "#/inbox";
        fireEvent(window, new HashChangeEvent("hashchange"));
        await vi.waitFor(() => expect(content().querySelector(".prose")).toBeNull());
        await wait(300);
        expect(head()).toBeUndefined();
      } finally {
        store.stop();
      }
    });

    it.each([["has a copy of the person", true],["has none", false]])("opens the card without waiting for the network when the device %s", async (_, copied) => {
      let holding = !copied;
      let answerAll = () => {};
      const answered = new Promise<void>((done) => { answerAll = done; });
      const { store, host } = await pointAt({ body: `Call ${link}.` }, ".prose a.ref", (url) => (holding && url.includes(`/records/people/${ID}`) ? answered : undefined));
      try {
        if (copied) expect(await host.currentReferenceLabel("people", ID, `@${WORDS}`)).toBe("@Anna Sorensen");
        holding = true;
        ctrlJ();
        await vi.waitFor(() => expect(head()).toContain(copied ? "Ask AI · People · Anna Sorensen" : WORDS));
        answerAll();
        await vi.waitFor(() => expect(store.ai.thread.context?.labels).toEqual({ [`people/people/${ID}`]: "Anna Sorensen" }));
      } finally {
        store.stop();
      }
    });

    it.each([
      ["a note", { body: `Call ${link}.` },".prose a.ref", { [`people/people/${ID}`]: "Anna Sorensen" }],
      ["a canvas", { kind: "canvas", body: JSON.stringify({ nodes: [{ id: "a", type: "text", text: link, x: 0, y: 0, width: 200, height: 100 }], edges: [] }) }, ".canvas-surface [data-node=a]", undefined]
    ] as const)("keeps those words from the model in %s", async (_, page, selector, labels) => {
      // jsdom lays nothing out, and a canvas draws the cards in view only.
      if ("kind" in page) proto.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
      const { store, runs } = await pointAt(page, selector);
      try {
        ctrlJ();
        await vi.waitFor(() => expect(head()).toMatch(/^Ask AI · /));
        type(box(), "when did we last talk?");
        await vi.waitFor(() => expect(runs()).toHaveLength(1));
        expect(runs()[0].body.context.records).toEqual([`people/people/${ID}`]);
        expect(runs()[0].body.context.labels).toEqual(labels);
        expect(JSON.stringify(runs()[0].body)).not.toContain("leaving");
      } finally {
        store.stop();
      }
    });
  });

  it("picks calendar blocks on Shift+click without opening them, asks about all of them in one card, and Escape, a plain click or Shift+Space change the set", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T10:00:00Z") });
    const day = new Date(2026, 10, 3);
    const at = (h: number) => { const d = new Date(day); d.setHours(h, 0, 0, 0); return d.toISOString(); };
    const events = ["Standup", "Launch review", "Retro"].map((title, i) => ({ id: `e${i + 1}`, title, starts_at: at(9 + i * 2), ends_at: at(10 + i * 2), all_day: false, source: "aquamarine" }));
    const { store, runs } = await open("calendar", { events });
    const block = (id: string) => content().querySelector<HTMLElement>(`[data-ref="event:${id}"]`)!;
    const shiftClick = (el: Element) => {
      fireEvent.pointerDown(el, { button: 0, shiftKey: true, pointerId: 1 });
      fireEvent.click(el, { button: 0, shiftKey: true });
    };
    const picked = () => [...document.querySelectorAll<HTMLElement>(".ai-picked")].map((el) => el.dataset.ref);

    for (const id of ["e2", "e1", "e3"]) shiftClick(block(id));
    await wait();
    expect(picked().sort()).toEqual(["event:e1", "event:e2", "event:e3"]);
    expect(document.querySelector(".event-editor")).toBeNull();
    shiftClick(block("e3"));
    expect(picked().sort()).toEqual(["event:e1", "event:e2"]);

    // Shift on an empty slot starts no new event.
    const column = content().querySelector<HTMLElement>(".col[data-date]")!;
    fireEvent.pointerDown(column, { button: 0, shiftKey: true, pointerId: 1, clientY: 40 });
    fireEvent.pointerUp(window, { button: 0, pointerId: 1, clientY: 80 });
    await wait();
    expect(document.querySelector(".event-editor")).toBeNull();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(picked()).toEqual([]);
    shiftClick(block("e1"));
    fireEvent.click(content());
    expect(picked()).toEqual([]);

    // A browser clicks a button on Space; that click neither unpicks nor opens it.
    block("e3").focus();
    fireEvent.keyDown(block("e3"), { key: " ", shiftKey: true });
    fireEvent.click(block("e3"), { detail: 0, shiftKey: true });
    fireEvent.keyUp(block("e3"), { key: " ", shiftKey: true });
    await wait();
    expect(document.querySelector(".event-editor")).toBeNull();
    shiftClick(block("e2"));
    shiftClick(block("e1"));
    expect(picked().sort()).toEqual(["event:e1", "event:e2", "event:e3"]);

    ctrlJ();
    await vi.waitFor(() => expect(head()).toBe("Ask AI · Calendar · Retro and 2 more"));
    expect(picked()).toEqual([]);
    type(box(), "which of these can move");
    await wait(400);
    expect(runs()[0].body.context.event_ids).toEqual(["e3", "e2", "e1"]);
    store.stop();
  });

  // In a list, Shift+click selects rows (views/selection.tsx) instead of picking them.
  it("asks about at most 20 of the rows a list selected", async () => {
    const tasks = Array.from({ length: 21 }, (_, i) => ({ id: `t${i + 1}`, title: `Task ${i + 1}`, status: "inbox", position: i, tags: [] }));
    const { store, runs } = await open("inbox", { tasks });
    fireEvent.click([...content().querySelectorAll("button")].find((b) => /^Show \d+ more$/.test(b.textContent ?? ""))!);
    await wait();
    const rows = [...content().querySelectorAll<HTMLElement>('[data-ref^="task:"]')].filter((el) => !el.parentElement?.closest("[data-ref]"));
    expect(rows).toHaveLength(21);
    fireEvent.click(rows[0]!, { button: 0, ctrlKey: true });
    fireEvent.click(rows[20]!, { button: 0, shiftKey: true });
    await wait();
    expect(content().querySelectorAll("[data-selected]")).toHaveLength(21);
    expect(document.querySelectorAll(".ai-picked")).toHaveLength(0);
    ctrlJ();
    await vi.waitFor(() => expect(head()).toMatch(/and 19 more$/));
    type(box(), "group these");
    await wait(400);
    expect(runs()[0].body.context.task_ids).toHaveLength(20);
    store.stop();
  });

  it.each([
    ["notes are encrypted too", () => true],
    ["notes are not", (ext: string) => ext === "people"]
  ])("sends an encrypted record's name with its id only once the workspace's AI opt-in is given from the card, when %s", async (_, encrypted) => {
    const provider = { id: "p1", name: "Claude", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true };
    const { store, runs } = await open("inbox", {}, [provider]);
    const keys = keysFor(store);
    keys.ready = async () => {};
    keys.encrypted = encrypted;
    store.ai.askAbout("record:people/people/x1", "Ana Lima", "People");
    await vi.waitFor(() => expect(card()?.querySelector(".ai-sealed")?.textContent).toBe("Encrypted. Only its id is sent.Send name too"));

    type(box(), "when did we last talk");
    await wait(400);
    expect(runs()[0].body.context.records).toEqual(["people/people/x1"]);
    expect(runs()[0].body.context).not.toHaveProperty("labels");

    fireEvent.click(button(card()!, "Send name too"));
    await wait();
    fireEvent.click(button(card()!, "Allow"));
    await wait();
    expect(card()!.querySelector(".ai-sealed")).toBeNull();
    expect(card()!.querySelector(".capture-consent")).toBeNull();
    type(box(), "and before that");
    await vi.waitFor(() => expect(runs()).toHaveLength(2));
    expect(runs()[1].body.context.labels).toEqual({ "people/people/x1": "Ana Lima" });
    store.stop();
  });

  it("asks about a task from Ask about this in its menu, and forgets the task when left without a message", async () => {
    const { store, runs } = await open();
    const askFromMenu = async () => {
      void taskSheet(store, "t1");
      const sheet = await vi.waitFor(() => document.querySelector<HTMLElement>(".task-editor") ?? Promise.reject(new Error("no task sheet")));
      const more = sheet.querySelector<HTMLButtonElement>("[aria-label='More actions']")!;
      more.focus();
      more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      const item = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent?.trim() === "Ask about this") ?? Promise.reject(new Error("no item")));
      item.focus();
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      return vi.waitFor(() => (box()?.placeholder === "Ask about Buy milk" ? box() : Promise.reject(new Error("not asking about the task"))));
    };
    fireEvent.keyDown(await askFromMenu(), { key: "Escape" });
    await wait();
    expect(store.ai.threads.some((t) => t.label)).toBe(false);

    const input = await askFromMenu();
    expect(document.querySelector(".task-editor")).toBeNull();
    type(input, "how long will this take");
    await wait(400);
    expect(runs()[0].body.context.task_ids).toEqual(["t1"]);
    store.stop();
  });

  it("asks with the line of a saved task open, and the answer takes the line's place", async () => {
    const { store, runs } = await open("today");
    const input = await vi.waitFor(() => box() ?? Promise.reject(new Error("no composer")));
    type(input, "call the caterer tomorrow 3pm");
    await vi.waitFor(() => expect(document.querySelector(".landed")).not.toBeNull());
    ctrlJ();
    await wait();
    expect(box().placeholder).toBe("Ask AI");
    type(box(), "what else is tomorrow?");
    await vi.waitFor(() => expect(runs()).toHaveLength(1));
    await vi.waitFor(() => expect(card()).not.toBeNull(), { timeout: 3000 });
    expect(document.querySelector(".landed")).toBeNull();
    store.stop();
  });

  it("asks from Today's box notes first and says in one line where the answer came from", async () => {
    const page = { id: "n1", title: "Lisbon trip", body: "Flights leave May 4.", tags: [], links: [], updated_at: "2026-11-01T10:00:00Z" };
    const lines: [unknown, string][] = [
      [{ type: "sources", notes: [{ id: "n1", title: "Lisbon trip" }], web: false, urls: [] }, "From your notesLisbon trip"],
      [{ type: "sources", notes: [], web: true, urls: ["https://www.metrolisboa.pt/horarios"] }, "From the webmetrolisboa.pt"],
      [{ type: "sources", notes: [], web: false, urls: [] }, "Not from your notes"]
    ];
    for (const [sources, line] of lines) {
      const { store, runs } = await open("today", { pages: [page] }, [], { actions: [], blocks: [{ type: "text", text: "Tuesday at 07:10." }, sources] });
      ctrlJ();
      await wait();
      type(box(), "when do we fly to lisbon");
      await vi.waitFor(() => expect(runs()).toHaveLength(1));
      expect(runs()[0].body.context.search_first).toBe(true);
      // The server reads plain notes itself.
      expect(runs()[0].body.context).not.toHaveProperty("found_notes");
      await vi.waitFor(() => expect(card()?.querySelector(".ai-sources")?.textContent).toBe(line), { timeout: 3000 });
      if (line.startsWith("From your notes")) {
        fireEvent.click(button(card()!, "Lisbon trip"));
        await vi.waitFor(() => expect(location.hash).toBe("#/page/n1"));
      }
      store.stop();
      cleanup();
      setAskMode(false);
    }
  });

  it("sends the notes this device found where notes are encrypted, only under the AI opt-in", async () => {
    const provider = { id: "p1", name: "Claude", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true };
    const pages = [
      { id: "n1", title: "Lisbon trip", body: "Flights leave May 4.", tags: [], links: [], updated_at: "2026-11-01T10:00:00Z" },
      { id: "n2", title: "Garden", body: "Water the tomatoes.", tags: [], links: [], updated_at: "2026-11-01T10:00:00Z" }
    ];
    const { store, runs } = await open("today", { pages }, [provider], { actions: [] });
    const keys = keysFor(store);
    keys.ready = async () => {};
    keys.encrypted = () => true;
    ctrlJ();
    await wait();
    type(box(), "when do the lisbn flights leave");
    await vi.waitFor(() => expect(runs()).toHaveLength(1));
    expect(runs()[0].body.context.search_first).toBe(true);
    expect(runs()[0].body.context).not.toHaveProperty("found_notes");

    localStorage.setItem("aquamarine.capture-ai.u1.a1", JSON.stringify({ terms: 3, hosts: ["api.anthropic.com"] }));
    await vi.waitFor(() => expect(store.ai.thread.busy).toBe(false));
    // The bodies as this device decrypts them (`loadEncryptedBodies`).
    for (const page of pages) store.pages.set(page.id, { ...store.pages.get(page.id)!, body: page.body });
    type(box(), "when do the lisbn flights leave");
    await vi.waitFor(() => expect(runs()).toHaveLength(2));
    expect(runs()[1].body.context.found_notes).toEqual([{ id: "n1", title: "Lisbon trip", text: "Flights leave May 4." }]);
    store.stop();
  });

  it("lists a change Today doesn't show with its buttons, not as a link to its own rows", async () => {
    const note = { id: "a1", tool: "notes_create", summary: "Add note “Lisbon trip”", arguments: { title: "Lisbon trip" } };
    const { store } = await open("today", {}, [], { actions: [note] });
    ctrlJ();
    await wait();
    type(box(), "plan the trip");
    await vi.waitFor(() => expect(card()?.querySelector(".ai-group")).toBeTruthy(), { timeout: 3000 });
    await wait(100);
    expect(card()!.querySelector(".ai-to-rows")).toBeNull();
    expect(button(card()!, "Add note")).toBeTruthy();
    store.stop();
  });

  it("asks about a note made on this device by its server id", async () => {
    const { store, runs } = await open();
    const local = store.createPage("Board", "Plan the trip");
    location.hash = `#/page/${local.id}`;
    await store.sync();
    await wait(50);
    const id = store.serverId(local.id);
    expect(id).not.toBe(local.id);
    ctrlJ();
    await wait();
    type(box(), "what is here?");
    await wait(400);
    expect(runs()[0].body.context.page_id).toBe(id);
    store.stop();
  });

  // The first run times out; the one after proposes adding a task.
  async function failingOnce() {
    location.hash = "#/inbox";
    const server = fakeServer();
    const ai = fakeAi(server, [addTask]);
    let failed = false;
    const fetch = async (url: string, init?: RequestInit) => {
      const res = await ai.fetch(url, init);
      if (failed || !/\/ai\/runs\/r1$/.test(url)) return res;
      failed = true;
      return new Response(JSON.stringify({ ...(await res.json()), status: "failed", error: "The model timed out", actions: [] }), { headers: { "Content-Type": "application/json" } });
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: fetch as typeof globalThis.fetch });
    render(() => <App store={store} />);
    server.me.user.ai_enabled = true;
    await store.refresh();
    await wait();
    ctrlJ();
    await wait();
    const posts = () => ai.requests.filter((r) => r.path === "/ai/runs" && r.method === "POST");
    return { store, prompts: () => posts().map((r) => r.body.prompt), contexts: () => posts().map((r) => r.body.context) };
  }

  it("sends a failed message again on Try again, about the screen it was asked on, and reads out only the answer that finished", async () => {
    const { store, prompts, contexts } = await failingOnce();
    type(box(), "remind me");
    await wait(400);
    const live = () => card()!.querySelector('[aria-live="polite"]')!.textContent;
    expect(card()!.querySelector(".ai-error")!.textContent).toContain("The model timed out");
    expect(live()).toBe("");
    location.hash = "#/calendar";
    await wait(100);
    fireEvent.click(button(card()!, "Try again"));
    await wait(400);
    expect(prompts()).toEqual(["remind me", "remind me"]);
    expect(contexts()[0].screen).toBe("tasks");
    expect(contexts()[1]).toEqual(contexts()[0]);
    expect(live()).toBe("1 change proposed");
    expect(button(card()!, "Try again")).toBeUndefined();
    store.stop();
  });

  const badges = (id: string) => ({ id, tool: "tasks_create", summary: "Create task “Print badges”", arguments: { title: "Print badges" } });
  it.each([
    ["1 change proposed, Notification sent", [{ id: "a1", tool: "notify_me", summary: "Notify you: “Badges are printed”", arguments: { title: "Badges are printed" }, undoable: false }, badges("a2")]],
    ["1 change proposed, 1 change saved", [badges("a1"), badges("a2")]]
  ])("reads out %s for a run without a reply whose first change is applied", async (words, actions) => {
    const { store, ai } = await open("inbox", {}, [], { actions });
    await ai.fetch("https://s/api/v1/ai/actions/a1/apply", { method: "POST" });
    ctrlJ();
    await wait();
    type(box(), "print the badges");
    await vi.waitFor(() => expect(card()?.querySelector('[aria-live="polite"]')?.textContent).toBe(words));
    store.stop();
  });

  it("shows the conversation in the AI chat pane from Open in AI, where Ctrl+J starts a new one and Escape leaves the pane open", async () => {
    const { store } = await open();
    ctrlJ();
    await wait();
    type(box(), "plan my week");
    await vi.waitFor(() => expect(button(card()!, "Open in AI")).toBeTruthy());
    fireEvent.click(button(card()!, "Open in AI"));
    const chat = await vi.waitFor(() => document.querySelector<HTMLElement>(".ai-chat") ?? Promise.reject(new Error("no conversation")));
    expect(chat.closest(".leaf")!.classList.contains("pane-on")).toBe(true);
    expect(chat.textContent).toContain("plan my week");
    expect(document.querySelector(".today-tray")).toBeNull();
    const input = chat.querySelector<HTMLTextAreaElement>(".composer textarea")!;
    await vi.waitFor(() => expect(document.activeElement).toBe(input));
    // From its own box the key stays in the conversation.
    ctrlJ();
    await wait();
    expect(chat.textContent).toContain("plan my week");
    input.blur();
    ctrlJ();
    const fresh = () => document.querySelector<HTMLElement>(".ai-chat")!;
    await vi.waitFor(() => expect(document.activeElement).toBe(fresh().querySelector(".composer textarea")));
    expect(fresh().textContent).not.toContain("plan my week");
    expect(document.querySelector(".today-tray")).toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await wait();
    expect(fresh()).not.toBeNull();
    store.stop();
  });

  // Focus left on the page would run its shortcuts with the next keys typed.
  it.each(["the answer card", "the whole conversation"])("keeps the cursor in the field of %s once a change in it is added", async (where) => {
    // On Settings the change shows only in the answer, not also on the page.
    const { store } = await open("settings");
    ctrlJ();
    await wait();
    type(box(), "call the dentist");
    await vi.waitFor(() => expect(button(card()!, "Add task")).toBeTruthy());
    let shown = card()!;
    // The proposed task has a field of its own, for its title.
    let field = screen.getByLabelText("Write to today's note", { selector: "textarea" });
    if (where === "the whole conversation") {
      fireEvent.click(button(shown, "Open in AI"));
      shown = await vi.waitFor(() => document.querySelector<HTMLElement>(".ai-chat") ?? Promise.reject(new Error("no conversation")));
      field = within(shown).getByLabelText("Ask AI", { selector: "textarea" });
      await vi.waitFor(() => expect(button(shown, "Add task")).toBeTruthy());
    }
    const add = button(shown, "Add task");
    add.focus();
    fireEvent.click(add, { detail: 1 });
    await vi.waitFor(() => expect(button(shown, "Undo")).toBeTruthy());
    expect(shown.isConnected).toBe(true);
    await vi.waitFor(() => expect(document.activeElement).toBe(field));
    store.stop();
  });

  // Focus in the write box would make Ctrl+Z undo what is typed there.
  it.each([
    { titles: ["Call the dentist"], accept: "Add task", undo: "Undo" },
    { titles: ["Call the dentist", "Book a flight"], accept: "Add 2", undo: "Undo all" }
  ])("moves the focus from $accept to $undo when pressed with the keyboard, where Ctrl+Z takes the change back", async ({ titles, accept, undo }) => {
    const actions = titles.map((title, i) => ({ ...addTask, id: `a${i}`, summary: `Add task “${title}”`, arguments: { title } }));
    const { store } = await open("settings", {}, [], { actions });
    ctrlJ();
    await wait();
    type(box(), "plan the trip");
    const shown = await vi.waitFor(() => (button(card()!, accept) ? card()! : Promise.reject(new Error("no changes"))));
    button(shown, accept).focus();
    // Enter and Space on a button make a click with no detail.
    button(shown, accept).click();
    expect(shown.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(box());
    await vi.waitFor(() => expect(document.activeElement).toBe(button(shown, undo)));

    fireEvent.keyDown(document.activeElement!, { key: "z", ctrlKey: true });
    await vi.waitFor(() => expect(actions.map((a) => store.ai.latest(a as never).status)).toEqual(titles.map(() => "undone")));
    store.stop();
  });

  it.each([{ presses: ["Add 2", "Undo all"] }, { presses: ["Dismiss all"] }])("keeps the cursor in Today's composer after $presses", async ({ presses }) => {
    const actions = ["Call the dentist", "Book a flight"].map((title, i) => ({ ...addTask, id: `a${i}`, summary: `Add task “${title}”`, arguments: { title } }));
    const { store } = await open("today", {}, [], { actions });
    ctrlJ();
    await wait();
    type(box(), "plan the trip");
    const shown = await vi.waitFor(() => (button(card()!, presses[0]) ? card()! : Promise.reject(new Error("no changes"))));
    for (const press of presses) {
      const pressed = await vi.waitFor(() => button(shown, press) ?? Promise.reject(new Error(`no ${press}`)));
      pressed.focus();
      fireEvent.click(pressed, { detail: 1 });
      await vi.waitFor(() => expect(button(shown, press)).toBeUndefined());
      await wait();
      expect(document.activeElement).toBe(box());
    }
    store.stop();
  });
});

describe("AI on a canvas", () => {
  const proto = HTMLElement.prototype as unknown as { getBoundingClientRect?: () => DOMRect };
  const elementsFromPoint = document.elementsFromPoint;
  afterEach(() => {
    document.elementsFromPoint = elementsFromPoint;
    delete proto.getBoundingClientRect;
  });
  // The canvas "Launch board" with one text card. jsdom lays nothing out:
  // every element is 800×600 at the top left, so the card is fitted in the
  // middle. `under` is what the pointer is over.
  async function openCanvas(providers: unknown[] = []) {
    proto.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    const body = JSON.stringify({ nodes: [{ id: "a", type: "text", text: "Ship the beta", x: 0, y: 0, width: 200, height: 100 }], edges: [] });
    const opened = await open("page/c1", { pages: [{ id: "c1", title: "Launch board", kind: "canvas", body, tags: [], links: [], updated_at: "2026-11-01T10:00:00Z" }] }, providers, {
      actions: [], blocks: [{ type: "text", text: "Book the venue first." }]
    });
    const surface = await vi.waitFor(() => {
      const el = content().querySelector<HTMLElement>(".canvas-surface");
      if (!el?.querySelector(".canvas-card")) throw new Error("The canvas has not drawn yet");
      return el;
    }, { timeout: 3000 });
    const under = (el: Element) => { document.elementsFromPoint = vi.fn(() => [el]) as unknown as typeof document.elementsFromPoint; };
    return { ...opened, surface, under };
  }

  it("sends a text card on an encrypted canvas only once the workspace's AI opt-in is given from the answer", async () => {
    const provider = { id: "p1", name: "Claude", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true };
    const { store, runs, surface, under } = await openCanvas([provider]);
    try {
      const keys = keysFor(store);
      keys.ready = async () => {};
      keys.encrypted = () => true;
      const textCard = surface.querySelector<HTMLElement>("[data-node=a]")!;
      under(textCard);
      fireEvent.pointerMove(textCard, { clientX: 400, clientY: 300 });
      fireEvent.keyDown(document, { key: "j", ctrlKey: true });
      await vi.waitFor(() => expect(card()?.querySelector(".ai-sealed")?.textContent).toBe("Encrypted. The text isn't sent.Send text too"));

      type(box(), "is this realistic?");
      await vi.waitFor(() => expect(runs()).toHaveLength(1));
      expect(runs()[0].body.context).toMatchObject({ page_id: "c1" });
      expect(runs()[0].body.context).not.toHaveProperty("selection");

      fireEvent.click(button(card()!, "Send text too"));
      await wait();
      fireEvent.click(button(card()!, "Allow"));
      await wait();
      expect(card()!.querySelector(".ai-sealed")).toBeNull();
      type(box(), "and the date?");
      await vi.waitFor(() => expect(runs()).toHaveLength(2));
      expect(runs()[1].body.context.selection).toBe("Ship the beta");
    } finally {
      store.stop();
    }
  });

  it("keeps an encrypted canvas's text card from the model after New conversation", async () => {
    const provider = { id: "p1", name: "Claude", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true };
    const { store, runs, surface, under } = await openCanvas([provider]);
    try {
      const keys = keysFor(store);
      keys.ready = async () => {};
      keys.encrypted = () => true;
      const textCard = surface.querySelector<HTMLElement>("[data-node=a]")!;
      under(textCard);
      fireEvent.pointerMove(textCard, { clientX: 400, clientY: 300 });
      fireEvent.keyDown(document, { key: "j", ctrlKey: true });
      await vi.waitFor(() => expect(card()?.querySelector(".ai-sealed")).toBeTruthy());
      type(box(), "is this realistic?");
      await vi.waitFor(() => expect(card()!.querySelector<HTMLElement>(".ai-answer-foot")!.hidden).toBe(false));
      fireEvent.click(button(card()!, "Open in AI"));
      const chat = () => document.querySelector<HTMLElement>(".ai-chat")!;
      await vi.waitFor(() => expect(chat()?.querySelector(".ai-sealed")?.textContent).toBe("Encrypted. The text isn't sent.Send text too"));
      const parts = () => [...within(chat()).getByRole("group", { name: "Sent with the message" }).children].map((c) => c.textContent);
      expect(parts()).toEqual(["Note: Launch board"]);

      await vi.waitFor(() => expect(chat().textContent).toContain("Book the venue first."), { timeout: 3000 });
      fireEvent.keyDown(await screen.findByLabelText("Conversation"), { key: "Enter" });
      const item = await screen.findByRole("menuitem", { name: "New conversation" });
      item.focus();
      fireEvent.keyDown(item, { key: "Enter" });
      await vi.waitFor(() => expect(chat().querySelector(".ai-prompt")).toBeNull());
      type(within(chat()).getByLabelText<HTMLTextAreaElement>("Ask AI", { selector: "textarea" }), "and the date?");
      await vi.waitFor(() => expect(runs()).toHaveLength(2));
      expect(runs()[1].body.context).toMatchObject({ page_id: "c1" });
      expect(runs()[1].body.context).not.toHaveProperty("selection");

      fireEvent.click(button(chat(), "Send text too"));
      fireEvent.click(await vi.waitFor(() => button(chat(), "Allow") ?? Promise.reject(new Error("no question"))));
      await vi.waitFor(() => expect(parts()).toEqual(["Selection: “Ship the beta”", "Note: Launch board"]));
      expect(chat().querySelector(".ai-sealed")).toBeNull();
    } finally {
      store.stop();
    }
  });

  it("asks about the whole canvas from an empty spot, and Place on canvas puts the answer there as a text card", async () => {
    const { store, runs, surface, under } = await openCanvas();
    under(surface);
    try {
      // The pointer rests 350 px right of the card's middle, on empty space.
      fireEvent.pointerMove(surface, { clientX: 750, clientY: 300 });
      fireEvent.keyDown(document, { key: "j", ctrlKey: true });
      await vi.waitFor(() => expect(head()).toContain("Launch board"));
      type(box(), "what comes first?");
      await vi.waitFor(() => expect(card()!.querySelector(".ai-to-canvas")).not.toBeNull(), { timeout: 2000 });
      expect(runs()[0].body.context).toMatchObject({ screen: "page", page_id: "c1" });

      button(card()!, "Place on canvas").click();
      await wait();
      const placed = [...surface.querySelectorAll<HTMLElement>(".canvas-card")].find((c) => c.dataset.node !== "a")!;
      expect(placed.textContent).toContain("Book the venue first.");
      // Saved with the page, as any canvas change is.
      const node = await vi.waitFor(() => {
        const found = JSON.parse(store.pages.get("c1")!.body!).nodes.find((n: { id: string }) => n.id === placed.dataset.node);
        if (!found) throw new Error("Not saved yet");
        return found;
      }, { timeout: 4000 });
      expect(node).toMatchObject({ type: "text", text: "**what comes first?**\n\nBook the venue first.", width: 360 });
      expect(node.x + node.width / 2).toBe(450);
      expect(node.y + node.height / 2).toBe(50);
    } finally {
      store.stop();
    }
  });

  // Last: the canvas keeps the view it is left at for the next one opened.
  it("pans an answer placed for a spot since panned off screen back into view", async () => {
    const { store, surface, under } = await openCanvas();
    under(surface);
    try {
      fireEvent.pointerMove(surface, { clientX: 500, clientY: 300 });
      fireEvent.keyDown(document, { key: "j", ctrlKey: true });
      await wait();
      type(box(), "what comes first?");
      await vi.waitFor(() => expect(card()?.querySelector(".ai-to-canvas")).not.toBeNull(), { timeout: 2000 });
      fireEvent.wheel(surface, { deltaX: 3000, deltaY: 0 });
      await wait();

      button(card()!, "Place on canvas").click();
      await wait();
      const placed = [...surface.querySelectorAll<HTMLElement>(".canvas-card")].find((c) => c.dataset.node !== "a")!;
      const [, x, , zoom] = /translate\(([-\d.e]+)px, ([-\d.e]+)px\) scale\(([\d.e-]+)\)/.exec(surface.querySelector<HTMLElement>(".canvas-world")!.style.transform)!.map(Number);
      const left = Number.parseFloat(placed.style.left) * zoom + x;
      expect(left).toBeGreaterThanOrEqual(0);
      expect(left + Number.parseFloat(placed.style.width) * zoom).toBeLessThanOrEqual(800);
    } finally {
      store.stop();
    }
  });
});

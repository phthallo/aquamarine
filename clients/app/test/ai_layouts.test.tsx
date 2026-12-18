// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { App } from "../src/app";
import { contextAt } from "../src/point_context";
import { collectContext } from "../src/ai_refs";
import { saveAiLayout } from "../src/ai_layout";
import { taskSheet } from "../src/screens/tasks";
import { keysFor } from "../src/collection_keys";
import { preload } from "./preload";
// The app loads its screens with a dynamic import.
beforeAll(() => preload("screens/today", "screens/views", "screens/calendar", "screens/pages"));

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

async function open(layout: string, route = "inbox", data: Record<string, unknown> = {}, aiProviders: unknown[] = [], answer: { actions?: unknown[]; reply?: string; blocks?: unknown[] } = {}) {
  localStorage.setItem("aquamarine.ai_layout", layout);
  location.hash = `#/${route}`;
  const server = fakeServer(data);
  const ai = fakeAi(server, answer.actions ?? [addTask], { aiProviders, reply: answer.reply, blocks: answer.blocks });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: ai.fetch });
  render(() => <App store={store} />);
  server.me.user.ai_enabled = true;
  await store.refresh();
  // The shell mounts once /me has answered, and its screen loads after that.
  await vi.waitFor(() => expect(document.querySelector(".app")).not.toBeNull());
  // The AI surfaces load after the shell.
  const surface = ({ anchored: ".ai-pill-ask", inplace: ".ai-status-ask" } as Record<string, string>)[layout];
  if (surface) await vi.waitFor(() => expect(document.querySelector(surface)).not.toBeNull());
  await wait();
  return { store, ai, runs: () => ai.requests.filter((r) => r.path === "/ai/runs" && r.method === "POST") };
}

function type(input: HTMLTextAreaElement, text: string) {
  fireEvent.input(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Enter" });
}

afterEach(() => {
  cleanup();
  localStorage.removeItem("aquamarine.ai_layout");
  localStorage.removeItem("aquamarine.capture-ai.a1");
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

describe("AI layouts", () => {
  it("beside changes: + on a focused task starts a thread about it, earlier messages stack behind the card and open in the chat on that thread, Escape leaves a draft before closing, and the change stays pending on the screen", async () => {
    const { store, runs } = await open("anchored");
    expect(document.querySelector(".ai-bar")).toBeNull();

    fireEvent.focusIn(content().querySelector('[data-ref="task:t1"]')!);
    fireEvent.keyDown(document.querySelector(".ai-pill-ask .ai-knob")!, { key: "Enter" });
    await wait();
    const card = document.querySelector<HTMLElement>(".ai-card")!;
    expect(card.querySelector(".ctx")!.textContent).toContain("Buy milk");
    const reply = card.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(document.activeElement).toBe(reply);

    type(reply, "split it up");
    await wait(400);
    expect(runs()[0].body.context.task_ids).toEqual(["t1"]);
    expect(content().querySelector(".task.ai-pending")!.textContent).toContain("Call the dentist");
    // The list shows the change, so the card links to it; the status bar lists no changes.
    expect(card.querySelector(".ai-to-rows")!.textContent).toBe("1 task below ↓");
    expect(card.querySelector(".ai-items")).toBeNull();
    expect(document.querySelector(".status .ai-proposal-bar")).toBeNull();

    type(reply, "make it friday");
    await wait(400);
    expect(runs()[1].body.conversation_id).toBe("r1");
    const layer = card.querySelector<HTMLElement>(".ai-card-stack .layer")!;
    expect(layer.textContent).toBe("split it up");
    expect(card.querySelector(".ai-earlier")).toBeNull();
    fireEvent.click(layer);
    expect(card.querySelector(".ai-history")!.textContent).toContain("split it up");
    expect(card.querySelector(".ai-earlier")!.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(button(card, "Open in the chat"));
    await wait();
    const prompts = () => [...document.querySelectorAll(".ai-bar .ai-prompt")].map((p) => p.textContent);
    expect(prompts()).toEqual(["split it up", "make it friday"]);
    expect(document.querySelector(".ai-pill-ask")).toBeNull();
    store.ai.branch({ label: "Something else" });
    await wait();
    expect(prompts()).toEqual(["split it up", "make it friday"]);

    fireEvent.input(reply, { target: { value: "half-typed" } });
    fireEvent.keyDown(reply, { key: "Escape" });
    expect(document.querySelector(".ai-card")).toBe(card);
    expect(document.activeElement).toBe(card);
    fireEvent.keyDown(card, { key: "Escape" });
    await wait();
    expect(document.querySelector(".ai-card[aria-label='AI: Buy milk']")).toBeNull();
    expect(document.querySelector(".ai-bar")).toBeNull();
    // The change waits on its row and in Today's Needs you, not in the status bar.
    expect(content().querySelector(".task.ai-pending")).not.toBeNull();
    expect(document.querySelector(".status .ai-proposal-bar")).toBeNull();
    store.stop();
  });

  it("beside changes: a card that doesn't fit right of its task goes below it, never over the sidebar", async () => {
    const rects: Record<string, Partial<DOMRect>> = {
      side: { left: 0, right: 240, width: 240, top: 0, bottom: 768, height: 768 },
      task: { left: 420, right: 1010, width: 590, top: 200, bottom: 230, height: 30 }
    };
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const r = this.matches(".side") ? rects.side : this.matches('[data-ref="task:t1"]') ? rects.task : {};
      return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, ...r } as DOMRect;
    });
    const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) { return this.matches(".ai-card") ? 360 : 0; });
    try {
      const { store } = await open("anchored");
      fireEvent.focusIn(content().querySelector('[data-ref="task:t1"]')!);
      fireEvent.keyDown(document.querySelector(".ai-pill-ask .ai-knob")!, { key: "Enter" });
      await wait();
      window.dispatchEvent(new Event("resize"));
      await wait();
      const [x, y] = document.querySelector<HTMLElement>(".ai-card")!.style.transform.match(/-?\d+/g)!.map(Number);
      expect(x).toBe(420);
      expect(y).toBeGreaterThanOrEqual(230);
      store.stop();
    } finally {
      rect.mockRestore();
      width.mockRestore();
    }
  });

  it("beside changes: Enter held or pressed twice in the pill sends once, and each pill message starts its own conversation", async () => {
    const { store, runs } = await open("anchored");
    const pill = document.querySelector<HTMLTextAreaElement>(".ai-pill-ask textarea")!;
    fireEvent.input(pill, { target: { value: "remind me" } });
    fireEvent.keyDown(pill, { key: "Enter" });
    fireEvent.keyDown(pill, { key: "Enter" });
    fireEvent.keyDown(pill, { key: "Enter", repeat: true });
    await wait(400);
    expect(runs()).toHaveLength(1);
    expect(pill.value).toBe("");

    type(pill, "and another");
    await wait(400);
    expect(runs()).toHaveLength(2);
    expect(runs()[1].body.conversation_id).toBeUndefined();
    expect(document.querySelectorAll(".ai-card")).toHaveLength(2);
    store.stop();
  });

  it("beside changes: a card folds to its head on another screen, so it covers nothing there, and opens again back on its own screen or on Show", async () => {
    const { store } = await open("anchored", "inbox", { pages: [{ id: "p1", title: "Plans", body: "Hello", updated_at: "2026-11-01T10:00:00Z" }] });
    type(document.querySelector<HTMLTextAreaElement>(".ai-pill-ask textarea")!, "what's on this week?");
    await wait(400);
    const card = () => document.querySelector<HTMLElement>(".ai-card")!;
    expect(card().hasAttribute("data-folded")).toBe(false);

    location.hash = "#/page/p1";
    await wait(50);
    expect(card().hasAttribute("data-folded")).toBe(true);
    expect(card().querySelector(".ai-card-head .ctx")!.textContent).toBe("what's on this week?");

    location.hash = "#/inbox";
    await wait(50);
    expect(card().hasAttribute("data-folded")).toBe(false);

    location.hash = "#/page/p1";
    await wait(50);
    button(card(), "Show the conversation").click();
    await wait();
    expect(card().hasAttribute("data-folded")).toBe(false);
    store.stop();
  });

  it("beside changes: a note made on this device is asked about by its server id, and a thread about it stays open after its first sync", async () => {
    const { store, runs } = await open("anchored", "inbox");
    const local = store.createPage("Board", "Plan the trip");
    location.hash = `#/page/${local.id}`;
    await store.sync();
    await wait(50);
    const id = store.serverId(local.id);
    expect(id).not.toBe(local.id);

    type(document.querySelector<HTMLTextAreaElement>(".ai-pill-ask textarea")!, "what is here?");
    await wait(400);
    expect(runs()[0].body.context.page_id).toBe(id);

    // The canvas names its own route by the page's id, which is the server's
    // once synced, while the address keeps the local one.
    const thread = store.ai.branch({ route: `page/${id}` });
    await store.ai.ask("and this?", { screen: "page", page_id: id }, thread.id);
    await wait(400);
    expect(document.querySelectorAll(".ai-card")).toHaveLength(2);
    expect(document.querySelectorAll(".ai-card[data-folded]")).toHaveLength(0);
    store.stop();
  });

  it("beside changes: dragging + onto a calendar day starts a thread about that day, a click or a wobble does not, an untouched card survives the next one, and a card's + branches from it", async () => {
    const { store, runs } = await open("anchored", "calendar");
    const day = content().querySelector<HTMLElement>("[data-date]")!;
    const date = day.dataset.date!;
    const original = document.elementsFromPoint;
    document.elementsFromPoint = vi.fn(() => [day]) as unknown as typeof document.elementsFromPoint;
    const drag = async (knob: Element, to = { x: 300, y: 200 }) => {
      fireEvent.pointerDown(knob, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(knob, { pointerId: 1, clientX: to.x, clientY: to.y });
      fireEvent.pointerUp(knob, { pointerId: 1, clientX: to.x, clientY: to.y });
      await wait();
    };
    const pillKnob = () => document.querySelector(".ai-pill-ask .ai-knob")!;

    await drag(pillKnob(), { x: 10, y: 10 });
    await drag(pillKnob(), { x: 12, y: 11 });
    expect(document.querySelector(".ai-card")).toBeNull();

    await drag(pillKnob());
    await drag(pillKnob());
    expect(document.querySelectorAll(".ai-card")).toHaveLength(2);
    const card = document.querySelector<HTMLElement>(".ai-card")!;
    expect(day.classList.contains("ai-drop")).toBe(false);
    type(card.querySelector("textarea")!, "what's free");
    await wait(400);
    expect(runs()[0].body.context).toMatchObject({ screen: "calendar", selection: expect.stringContaining(`The day ${date}`) });

    await drag(card.querySelector(".ai-knob")!);
    const [first, , third] = store.ai.threads;
    expect(document.querySelectorAll(".ai-card")).toHaveLength(3);
    expect(third.parent).toBe(first.id);
    document.elementsFromPoint = original;
    store.stop();
  });

  it("beside changes: Ctrl+J asks about the calendar block under the pointer, else the focused one, and over empty space focuses the pill", async () => {
    // The fake server's today, which the calendar opens on.
    const start = new Date(2026, 10, 3, 10);
    const events = [{ id: "e1", title: "Launch review", starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 3600000).toISOString(), all_day: false, source: "aquamarine" }];
    const { store, runs } = await open("anchored", "calendar", { events });
    const block = content().querySelector<HTMLElement>('[data-ref="event:e1"]')!;
    const original = document.elementsFromPoint;
    let under: Element[] = [block];
    document.elementsFromPoint = vi.fn(() => under) as unknown as typeof document.elementsFromPoint;
    const ctrlJ = () => fireEvent.keyDown(document.activeElement || document, { key: "j", ctrlKey: true });

    fireEvent.pointerMove(document, { clientX: 300, clientY: 200 });
    ctrlJ();
    await wait();
    const card = document.querySelector<HTMLElement>(".ai-card")!;
    expect(card.querySelector(".ctx")!.textContent).toBe("Calendar · Launch review");
    expect(block.classList.contains("ai-drop")).toBe(true);
    expect(document.activeElement).toBe(card.querySelector("textarea"));
    type(card.querySelector("textarea")!, "what is this for");
    await wait(400);
    expect(runs()[0].body.context).toMatchObject({ screen: "calendar", event_ids: ["e1"] });
    expect(block.classList.contains("ai-drop")).toBe(false);

    under = [content()];
    fireEvent.pointerMove(document, { clientX: 5, clientY: 5 });
    ctrlJ();
    await wait();
    expect(document.querySelectorAll(".ai-card")).toHaveLength(1);
    expect(document.activeElement).toBe(document.querySelector(".ai-pill-ask textarea"));

    // From the empty pill the pointer still counts; with a draft in it, it doesn't.
    const shown = () => content().querySelector<HTMLElement>('[data-ref="event:e1"]')!;
    under = [shown()];
    const pill = document.querySelector<HTMLTextAreaElement>(".ai-pill-ask textarea")!;
    fireEvent.input(pill, { target: { value: "half" } });
    ctrlJ();
    await wait();
    expect(document.querySelectorAll(".ai-card")).toHaveLength(1);
    fireEvent.input(pill, { target: { value: "" } });
    ctrlJ();
    await wait();
    expect(document.querySelectorAll(".ai-card")).toHaveLength(2);

    // Pressed again over the record the empty card is about, the key closes it.
    under = [shown()];
    ctrlJ();
    await wait();
    expect(document.querySelectorAll(".ai-card")).toHaveLength(1);

    // With the pointer gone from the window, the focused block is what Ctrl+J is about.
    fireEvent.mouseOut(document.body, { relatedTarget: null });
    shown().focus();
    ctrlJ();
    await wait();
    expect(document.querySelectorAll(".ai-card")).toHaveLength(2);
    document.elementsFromPoint = original;
    store.stop();
  });

  it("beside changes: Shift+click picks calendar blocks without opening them, Ctrl+J asks about all of them in one card, and Escape, a plain click or Shift+Space change the set", async () => {
    const day = new Date(2026, 10, 3);
    const at = (h: number) => { const d = new Date(day); d.setHours(h, 0, 0, 0); return d.toISOString(); };
    const events = ["Standup", "Launch review", "Retro"].map((title, i) => ({ id: `e${i + 1}`, title, starts_at: at(9 + i * 2), ends_at: at(10 + i * 2), all_day: false, source: "aquamarine" }));
    const { store, runs } = await open("anchored", "calendar", { events });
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

    fireEvent.keyDown(document, { key: "j", ctrlKey: true });
    await wait();
    expect(document.querySelectorAll(".ai-card")).toHaveLength(1);
    expect(document.querySelector(".ai-card .ctx")!.textContent).toBe("Calendar · Retro");
    const more = document.querySelector<HTMLElement>(".ai-card .ai-others")!;
    expect(more.textContent).toBe("+2 more");
    expect(more.getAttribute("aria-label")).toBe("2 more: Launch review, Standup");
    expect(more.tabIndex).toBe(0);
    expect(store.ai.thread.also).toEqual(['[data-ref="event:e2"]', '[data-ref="event:e1"]']);
    expect(picked()).toEqual([]);
    type(document.querySelector<HTMLTextAreaElement>(".ai-card textarea")!, "which of these can move");
    await wait(400);
    expect(runs()[0].body.context.event_ids).toEqual(["e3", "e2", "e1"]);
    store.stop();
  });

  // In a list, Shift+click selects rows (views/selection.tsx) instead of picking them.
  it("beside changes: Ctrl+J asks about at most 20 of the rows a list selected", async () => {
    const tasks = Array.from({ length: 21 }, (_, i) => ({ id: `t${i + 1}`, title: `Task ${i + 1}`, status: "inbox", position: i, tags: [] }));
    const { store } = await open("anchored", "inbox", { tasks });
    const rows = [...content().querySelectorAll<HTMLElement>('[data-ref^="task:"]')].filter((el) => !el.parentElement?.closest("[data-ref]"));
    expect(rows).toHaveLength(21);
    fireEvent.click(rows[0]!, { button: 0, ctrlKey: true });
    fireEvent.click(rows[20]!, { button: 0, shiftKey: true });
    await wait();
    expect(content().querySelectorAll("[data-selected]")).toHaveLength(21);
    expect(document.querySelectorAll(".ai-picked")).toHaveLength(0);
    fireEvent.keyDown(document, { key: "j", ctrlKey: true });
    await wait();
    expect(document.querySelectorAll(".ai-card")).toHaveLength(1);
    expect(store.ai.thread.also).toHaveLength(19);
    store.stop();
  });

  it.each([
    ["notes are encrypted too", () => true],
    ["notes are not", (ext: string) => ext === "people"]
  ])("beside changes: an encrypted record's name goes with its id only once the workspace's AI opt-in is given from the card, when %s", async (_, encrypted) => {
    const provider = { id: "p1", name: "Claude", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true };
    const { store, runs } = await open("anchored", "inbox", {}, [provider]);
    const keys = keysFor(store);
    keys.ready = async () => {};
    keys.encrypted = encrypted;
    store.ai.askAbout("record:people/people/x1", "Ana Lima", "People");
    await wait();
    const card = document.querySelector<HTMLElement>(".ai-card")!;
    expect(card.querySelector(".ai-sealed")!.textContent).toBe("Encrypted. Only its id is sent.Send name too");

    type(card.querySelector("textarea")!, "when did we last talk");
    await wait(400);
    expect(runs()[0].body.context.records).toEqual(["people/people/x1"]);
    expect(runs()[0].body.context).not.toHaveProperty("labels");

    fireEvent.click(button(card, "Send name too"));
    await wait();
    fireEvent.click(button(card, "Allow"));
    await wait();
    expect(card.querySelector(".ai-sealed")).toBeNull();
    expect(card.querySelector(".capture-consent")).toBeNull();
    type(card.querySelector("textarea")!, "and before that");
    await vi.waitFor(() => expect(runs()).toHaveLength(2));
    expect(runs()[1].body.context.labels).toEqual({ "people/people/x1": "Ana Lima" });
    store.stop();
  });

  it("command box: Ask about this in a task's menu opens the box about that task", async () => {
    const { store, runs } = await open("command");
    const askFromMenu = async () => {
      void taskSheet(store, "t1");
      const sheet = await vi.waitFor(() => document.querySelector<HTMLElement>(".task-editor") ?? Promise.reject(new Error("no task sheet")));
      const more = sheet.querySelector<HTMLButtonElement>("[aria-label='More actions']")!;
      more.focus();
      more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      const item = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent?.trim() === "Ask about this") ?? Promise.reject(new Error("no item")));
      item.focus();
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      return vi.waitFor(() => document.querySelector<HTMLTextAreaElement>(".ai-command textarea") ?? Promise.reject(new Error("no box")));
    };
    // Closed without a message, the box forgets the task.
    fireEvent.keyDown(await askFromMenu(), { key: "Escape" });
    await wait();
    expect(store.ai.threads.some((t) => t.label)).toBe(false);

    const input = await askFromMenu();
    expect(document.querySelector(".task-editor")).toBeNull();
    expect(input.placeholder).toBe("Ask about Buy milk");
    type(input, "how long will this take");
    await wait(400);
    expect(runs()[0].body.context.task_ids).toEqual(["t1"]);
    store.stop();
  });

  // The first run times out; the one after proposes adding a task.
  async function failingOnce(layout: string) {
    localStorage.setItem("aquamarine.ai_layout", layout);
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
    fireEvent.keyDown(document, { key: "j", ctrlKey: true });
    await wait();
    const prompts = () => ai.requests.filter((r) => r.path === "/ai/runs" && r.method === "POST").map((r) => r.body.prompt);
    const contexts = () => ai.requests.filter((r) => r.path === "/ai/runs" && r.method === "POST").map((r) => r.body.context);
    return { store, prompts, contexts };
  }

  it("command box: a failed run's notice sends the same message again on Try again, about the screen it was asked on", async () => {
    const { store, prompts, contexts } = await failingOnce("command");
    const input = document.querySelector<HTMLTextAreaElement>(".ai-command textarea")!;
    type(input, "remind me");
    // A failed run keeps the box open, so the notice shows only once it is closed.
    fireEvent.keyDown(input, { key: "Escape" });
    await wait(400);

    const receipt = document.querySelector<HTMLElement>(".ai-receipt")!;
    expect(receipt.textContent).toContain("The model timed out");
    location.hash = "#/calendar";
    await wait(100);
    fireEvent.click(button(receipt, "Try again"));
    await wait(400);
    expect(prompts()).toEqual(["remind me", "remind me"]);
    expect(contexts()[0].screen).toBe("tasks");
    expect(contexts()[1]).toEqual(contexts()[0]);
    location.hash = "#/inbox";
    await wait(100);
    expect(content().querySelector(".task.ai-pending")).not.toBeNull();
    store.stop();
  });

  it.each([
    ["command box", "command", ".ai-command"],
    ["docked panel", "docked", ".ai-bar"]
  ])("%s: a failed answer sends the same message again on Try again, about the screen it was asked on", async (_name, layout, root) => {
    const { store, prompts, contexts } = await failingOnce(layout);
    const box = document.querySelector<HTMLElement>(root)!;
    type(box.querySelector("textarea")!, "remind me");
    await wait(400);
    const error = box.querySelector<HTMLElement>(".ai-error")!;
    expect(error.textContent).toContain("The model timed out");
    (document.activeElement as HTMLElement).blur();
    location.hash = "#/calendar";
    await wait(100);
    fireEvent.click(button(box, "Try again"));
    await wait(400);
    expect(prompts()).toEqual(["remind me", "remind me"]);
    expect(contexts()[0].screen).toBe("tasks");
    expect(contexts()[1]).toEqual(contexts()[0]);
    store.stop();
  });

  it("docked panel: after Hide, a labelled Ask AI in the status bar brings it back", async () => {
    const { store } = await open("docked");
    const status = () => document.querySelector(".status")!;
    if (!document.querySelector(".ai-bar")) fireEvent.click(button(status(), "Ask AI"));
    await wait();
    fireEvent.click(button(document.querySelector(".ai-bar")!, "Hide"));
    await wait();
    expect(document.querySelector(".ai-bar")).toBeNull();
    const ask = button(status(), "Ask AI");
    expect(ask.title).toMatch(/^Show the AI \(/);
    fireEvent.click(ask);
    await wait();
    expect(document.querySelector(".ai-bar")).not.toBeNull();
    expect(button(status(), "Ask AI")).toBeUndefined();
    store.stop();
  });

  it("docked panel: reads out each finished answer once, not the error before it", async () => {
    const { store } = await failingOnce("docked");
    const bar = document.querySelector<HTMLElement>(".ai-bar")!;
    const live = () => bar.querySelector('[aria-live="polite"]')!.textContent;
    type(bar.querySelector("textarea")!, "remind me");
    await wait(400);
    expect(live()).toBe("");
    fireEvent.click(button(bar.querySelector(".ai-error")!, "Try again"));
    await wait(400);
    expect(live()).toBe("1 change proposed");
    expect(button(bar, "Try again")).toBeUndefined();
    store.stop();
  });

  it("in place: Ctrl+J focuses the status bar line, changes wait on the screen with Add all beside it until the answer opens, and the layout switches live", async () => {
    const { store } = await open("inplace");
    fireEvent.keyDown(document, { key: "j", ctrlKey: true });
    const input = document.querySelector<HTMLTextAreaElement>(".status .ai-status-ask textarea")!;
    expect(document.activeElement).toBe(input);

    type(input, "remind me");
    await wait(400);
    expect(document.querySelector(".ai-pop")).toBeNull();
    expect(content().querySelector(".task.ai-pending")).not.toBeNull();
    expect(button(document.querySelector(".ai-status-ask")!, "Add all")).toBeTruthy();

    fireEvent.click(button(document.querySelector(".ai-status-ask")!, "Answer"));
    await wait();
    expect(document.querySelector(".ai-pop")).not.toBeNull();
    // The open answer shows its run's changes, so the status bar leaves them out.
    expect(document.querySelector(".ai-status-ask > .ai-proposal-bar")).toBeNull();

    // A new conversation started while a reply is still coming stays empty.
    type(input, "and again");
    store.ai.restart();
    await wait(400);
    expect(store.ai.runs).toHaveLength(0);

    saveAiLayout("docked");
    await wait();
    expect(document.querySelector(".ai-status-ask")).toBeNull();
    expect(button(document, "Ask AI")).toBeTruthy();
    store.stop();
  });

  it("in place: Escape gives focus back to the control Ctrl+J was pressed on", async () => {
    const { store } = await open("inplace");
    const from = document.querySelector<HTMLElement>(".side button.workspace")!;
    from.focus();
    fireEvent.keyDown(from, { key: "j", ctrlKey: true });
    const input = document.querySelector<HTMLTextAreaElement>(".status .ai-status-ask textarea")!;
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(document.activeElement).toBe(from);
    store.stop();
  });

  it("in place: Ask about this in a task's menu keeps its thread until focus leaves the empty line", async () => {
    const { store, runs } = await open("inplace");
    void taskSheet(store, "t1");
    const sheet = await vi.waitFor(() => document.querySelector<HTMLElement>(".task-editor") ?? Promise.reject(new Error("no task sheet")));
    const more = sheet.querySelector<HTMLButtonElement>("[aria-label='More actions']")!;
    more.focus();
    more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const item = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent?.trim() === "Ask about this") ?? Promise.reject(new Error("no item")));
    item.focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const input = document.querySelector<HTMLTextAreaElement>(".status .ai-status-ask textarea")!;
    await vi.waitFor(() => expect(document.activeElement).toBe(input));
    await wait();
    expect(store.ai.thread.label).toBe("Buy milk");

    // A draft keeps it when focus leaves.
    fireEvent.input(input, { target: { value: "how long" } });
    input.blur();
    expect(store.ai.thread.label).toBe("Buy milk");
    input.focus();
    fireEvent.input(input, { target: { value: "" } });
    input.blur();
    expect(store.ai.threads.some((t) => t.label)).toBe(false);

    type(input, "anything due today");
    await wait(400);
    expect(runs()[0].body.context).not.toHaveProperty("task_ids");
    store.stop();
  });

  it("names the workflow whose run proposed the changes that wait in the status bar", async () => {
    localStorage.setItem("aquamarine.ai_layout", "inplace");
    location.hash = "#/inbox";
    const server = fakeServer();
    server.me.user.ai_enabled = true;
    const task = (id: string, title: string, workflow_name?: string) => ({ id, tool: "tasks_create", summary: `Add task “${title}”`, arguments: { title }, ...(workflow_name ? { workflow_name } : {}) });
    const ai = fakeAi(server, [task("a1", "Call the bank", "Inbox"), task("a2", "Pay rent", "Inbox"), task("a3", "Water the plants")], { saved: true });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: ai.fetch });
    render(() => <App store={store} />);
    await store.refresh();
    await wait(60);

    const label = () => document.querySelector<HTMLElement>(".status .ai-proposal-bar .label")!;
    expect(label().textContent).toBe("Add 3 tasks");
    expect(label().title.split("\n")).toEqual(["Inbox: Add task “Call the bank”", "Inbox: Add task “Pay rent”", "Add task “Water the plants”"]);

    await store.ai.decide(store.ai.proposals.find((a) => a.id === "a3")!, "reject");
    await wait();
    expect(label().textContent).toBe("Inbox: Add 2 tasks");
    expect(label().title.split("\n")).toEqual(["Add task “Call the bank”", "Add task “Pay rent”"]);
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
  async function openCanvas(providers: unknown[] = [], layout = "anchored") {
    proto.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
    const body = JSON.stringify({ nodes: [{ id: "a", type: "text", text: "Ship the beta", x: 0, y: 0, width: 200, height: 100 }], edges: [] });
    const opened = await open(layout, "page/c1", { pages: [{ id: "c1", title: "Launch board", kind: "canvas", body, tags: [], links: [], updated_at: "2026-11-01T10:00:00Z" }] }, providers, {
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

  it("beside changes: a text card on an encrypted canvas goes only once the workspace's AI opt-in is given from the card", async () => {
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
      await wait();
      const card = document.querySelector<HTMLElement>(".ai-card")!;
      expect(card.querySelector(".ai-sealed")!.textContent).toBe("Encrypted. The text isn't sent.Send text too");

      type(card.querySelector("textarea")!, "is this realistic?");
      await vi.waitFor(() => expect(runs()).toHaveLength(1));
      expect(runs()[0].body.context).toMatchObject({ page_id: "c1" });
      expect(runs()[0].body.context).not.toHaveProperty("selection");

      fireEvent.click(button(card, "Send text too"));
      await wait();
      fireEvent.click(button(card, "Allow"));
      await wait();
      expect(card.querySelector(".ai-sealed")).toBeNull();
      type(card.querySelector("textarea")!, "and the date?");
      await vi.waitFor(() => expect(runs()).toHaveLength(2));
      expect(runs()[1].body.context.selection).toBe("Ship the beta");
    } finally {
      store.stop();
    }
  });

  it("beside changes: Ctrl+J on an empty spot asks about the whole canvas, and Place on canvas puts the answer there as a text card", async () => {
    const { store, runs, surface, under } = await openCanvas();
    under(surface);
    try {
      // The pointer rests 100 px right of the card's middle, on empty space.
      fireEvent.pointerMove(surface, { clientX: 500, clientY: 300 });
      fireEvent.keyDown(document, { key: "j", ctrlKey: true });
      await wait();
      const card = document.querySelector<HTMLElement>(".ai-card")!;
      expect(card.textContent).toContain("Launch board");
      type(card.querySelector("textarea")!, "what comes first?");
      await vi.waitFor(() => expect(card.querySelector(".ai-to-canvas")).not.toBeNull(), { timeout: 2000 });
      expect(runs()[0].body.context).toMatchObject({ screen: "page", page_id: "c1" });

      button(card, "Place on canvas").click();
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
      expect(node.x + node.width / 2).toBe(200);
      expect(node.y + node.height / 2).toBe(50);
    } finally {
      store.stop();
    }
  });

  it("command box: Place on canvas closes the box, so the placed answer is seen, selected", async () => {
    const { store, surface } = await openCanvas([], "command");
    try {
      fireEvent.keyDown(document, { key: "j", ctrlKey: true });
      await wait();
      const box = document.querySelector<HTMLElement>(".ai-command")!;
      type(box.querySelector("textarea")!, "what comes first?");
      await vi.waitFor(() => expect(box.querySelector(".ai-to-canvas")).not.toBeNull(), { timeout: 2000 });

      button(box, "Place on canvas").click();
      await wait();
      expect(document.querySelector(".ai-command")).toBeNull();
      const placed = [...surface.querySelectorAll<HTMLElement>(".canvas-card")].find((c) => c.dataset.node !== "a")!;
      expect(placed.textContent).toContain("Book the venue first.");
      expect(placed.classList.contains("selected")).toBe(true);
    } finally {
      store.stop();
    }
  });

  // Last: the canvas keeps the view it is left at for the next one opened.
  it("beside changes: Place on canvas pans an answer for a spot since panned off screen back into view", async () => {
    const { store, surface, under } = await openCanvas();
    under(surface);
    try {
      fireEvent.pointerMove(surface, { clientX: 500, clientY: 300 });
      fireEvent.keyDown(document, { key: "j", ctrlKey: true });
      await wait();
      const card = document.querySelector<HTMLElement>(".ai-card")!;
      type(card.querySelector("textarea")!, "what comes first?");
      await vi.waitFor(() => expect(card.querySelector(".ai-to-canvas")).not.toBeNull(), { timeout: 2000 });
      fireEvent.wheel(surface, { deltaX: 3000, deltaY: 0 });
      await wait();

      button(card, "Place on canvas").click();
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

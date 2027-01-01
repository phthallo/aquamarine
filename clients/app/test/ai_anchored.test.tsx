// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { App } from "../src/app";
import { keysFor } from "../src/collection_keys";
import { preload } from "./preload";
import { setAskMode } from "../src/ask_mode";
import { begin, dragging } from "../src/dnd";
// The app loads its screens with a dynamic import.
beforeAll(() => preload("screens/today", "screens/views", "screens/calendar", "screens/pages"));

vi.mock("../src/platform.js", async (original) => ({ ...(await original<object>()), openExternal: vi.fn(), localFs: () => null }));
// Holds back the cards' code, which loads after the shell, until the first test lets it load.
const chunk = vi.hoisted(() => {
  let load!: () => void;
  const loaded = new Promise<void>((resolve) => (load = resolve));
  return { loaded, load };
});
vi.mock("../src/screens/ai_anchored", async (original) => {
  await chunk.loaded;
  return original();
});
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

// jsdom has no matchMedia, so the shell lays out a wide window, which asks
// beside what a question is about.
async function open(route = "inbox", data: Record<string, unknown> = {}, aiProviders: unknown[] = [], answer: { actions?: unknown[]; reply?: string; blocks?: unknown[] } = {}) {
  location.hash = `#/${route}`;
  const server = fakeServer(data);
  const ai = fakeAi(server, answer.actions ?? [addTask], { aiProviders, reply: answer.reply, blocks: answer.blocks });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: ai.fetch });
  render(() => <App store={store} />);
  server.me.user.ai_enabled = true;
  await store.refresh();
  // The shell mounts once /me has answered, and its screen loads after that.
  await vi.waitFor(() => expect(document.querySelector(".app")).not.toBeNull());
  // The pill loads after the shell.
  await vi.waitFor(() => expect(document.querySelector(".ai-pill-ask")).not.toBeNull());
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
  setAskMode(false);
  localStorage.removeItem("aquamarine.capture-ai.u1.a1");
  document.body.replaceChildren();
  location.hash = "";
});

describe("before the cards' code has loaded", () => {
  it("opens the card Ctrl+J asked for once the code arrives", async () => {
    location.hash = "#/inbox";
    const server = fakeServer({});
    const ai = fakeAi(server, [addTask]);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: ai.fetch });
    render(() => <App store={store} />);
    server.me.user.ai_enabled = true;
    await store.refresh();
    const row = await vi.waitFor(() => content()?.querySelector<HTMLElement>('[data-ref="task:t1"]') ?? Promise.reject(new Error("no task row")));
    const original = document.elementsFromPoint;
    document.elementsFromPoint = vi.fn(() => [row]) as unknown as typeof document.elementsFromPoint;
    try {
      fireEvent.pointerMove(document, { clientX: 300, clientY: 200 });
      fireEvent.keyDown(document, { key: "j", ctrlKey: true });
      await wait();
      expect(document.querySelector(".ai-pill-ask, .ai-card")).toBeNull();

      chunk.load();
      const card = await vi.waitFor(() => document.querySelector<HTMLElement>(".ai-card") ?? Promise.reject(new Error("no card")));
      expect(card.querySelector(".ctx")!.textContent).toContain("Buy milk");
    } finally {
      document.elementsFromPoint = original;
      store.stop();
    }
  });
});

describe("the AI beside what it is about, on a wide window", () => {
  beforeAll(() => chunk.load());

  it("asks the words in the header's search field on Ctrl+J, in a card hung under the field, and empties the field", async () => {
    const { store, runs } = await open("today");
    const field = document.querySelector<HTMLInputElement>(".app-head .head-search input")!;
    field.focus();
    fireEvent.input(field, { target: { value: "who is judging" } });
    fireEvent.keyDown(field, { key: "j", ctrlKey: true });
    const card = await vi.waitFor(() => document.querySelector<HTMLElement>(".ai-card") ?? Promise.reject(new Error("no card")));
    await vi.waitFor(() => expect(card.querySelector(".ai-prompt")?.textContent).toBe("who is judging"));
    expect(runs()[0].body.prompt).toBe("who is judging");
    expect(field.value).toBe("");
    store.stop();
  });

  it("+ on a focused task starts a thread about it, earlier messages stack behind the card, Escape leaves a draft before closing, and the change stays pending on the screen", async () => {
    const { store, runs } = await open();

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
    expect(content().querySelector(".ai-pending")!.textContent).toContain("Call the dentist");
    // The list shows the change, so the card links to it; the header lists no changes.
    expect(card.querySelector(".ai-to-rows")!.textContent).toBe("1 task below");
    expect(card.querySelector(".ai-item")).toBeNull();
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

    fireEvent.input(reply, { target: { value: "half-typed" } });
    fireEvent.keyDown(reply, { key: "Escape" });
    expect(document.querySelector(".ai-card")).toBe(card);
    expect(document.activeElement).toBe(card);
    fireEvent.keyDown(card, { key: "Escape" });
    await wait();
    expect(document.querySelector(".ai-card[aria-label='AI: Buy milk']")).toBeNull();
    // The change waits on its row and in Today's Needs you, not in the header row.
    expect(content().querySelector(".ai-pending")).not.toBeNull();
    expect(document.querySelector(".app-head .ai-proposal-bar")).toBeNull();
    store.stop();
  });

  it("Open in AI moves the conversation from its card to the one AI chat widget, and a card for another conversation leaves it there", async () => {
    const { store, runs } = await open();
    const pill = document.querySelector<HTMLTextAreaElement>(".ai-pill-ask textarea")!;
    const cards = () => [...document.querySelectorAll<HTMLElement>(".ai-card")];
    const chats = () => [...document.querySelectorAll<HTMLElement>(".ai-chat")];
    const prompts = () => [...document.querySelectorAll(".ai-chat .ai-prompt")].map((p) => p.textContent);
    type(pill, "split it up");
    await vi.waitFor(() => expect(cards()[0]?.querySelector(".ai-stop")).toBeNull());
    fireEvent.click(button(cards()[0]!, "Open in AI"));
    await vi.waitFor(() => expect(prompts()).toEqual(["split it up"]));
    expect(cards()).toEqual([]);
    await vi.waitFor(() => expect(document.activeElement).toBe(chats()[0]!.querySelector("textarea")));

    type(pill, "book the flight");
    await vi.waitFor(() => expect(runs()).toHaveLength(2));
    expect(runs()[1].body.conversation_id).toBeUndefined();
    expect(cards()).toHaveLength(1);
    expect(prompts()).toEqual(["split it up"]);

    fireEvent.click(await vi.waitFor(() => button(cards()[0]!, "Open in AI") ?? Promise.reject(new Error("no Open in AI"))));
    await vi.waitFor(() => expect(prompts()).toEqual(["book the flight"]));
    expect(chats()).toHaveLength(1);
    expect(cards()).toEqual([]);

    // Unsent text keeps the conversation that leaves the widget in a card.
    fireEvent.input(chats()[0]!.querySelector("textarea")!, { target: { value: "half-typed" } });
    type(pill, "pack a bag");
    await vi.waitFor(() => expect(runs()).toHaveLength(3));
    fireEvent.click(await vi.waitFor(() => button(cards()[0]!, "Open in AI") ?? Promise.reject(new Error("no Open in AI"))));
    await vi.waitFor(() => expect(prompts()).toEqual(["pack a bag"]));
    expect(cards().map((c) => [c.querySelector(".ai-prompt")!.textContent, c.querySelector("textarea")!.value])).toEqual([["book the flight", "half-typed"]]);
    expect(chats()[0]!.querySelector("textarea")!.value).toBe("");
    store.stop();
  });

  it("the keys for panes and the app work from the AI chat widget's box, and Ctrl+J leaves the full screen of another pane for it", async () => {
    const { store } = await open();
    type(document.querySelector<HTMLTextAreaElement>(".ai-pill-ask textarea")!, "split it up");
    const card = await vi.waitFor(() => document.querySelector<HTMLElement>(".ai-card") ?? Promise.reject(new Error("no card")));
    fireEvent.click(await vi.waitFor(() => button(card, "Open in AI") ?? Promise.reject(new Error("no Open in AI"))));
    const box = await vi.waitFor(() => document.querySelector<HTMLTextAreaElement>(".ai-chat textarea") ?? Promise.reject(new Error("no chat")));
    await vi.waitFor(() => expect(document.activeElement).toBe(box));

    fireEvent.keyDown(box, { key: "?" });
    await wait();
    expect(document.querySelector("[role=dialog]")).toBeNull();
    fireEvent.keyDown(box, { key: "F6" });
    expect(document.activeElement!.closest(".main-leaf")).not.toBeNull();

    fireEvent.click(button(document.querySelector(".main-leaf")!, "Full screen"));
    expect(document.querySelector(".main-leaf.full")).not.toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: "j", ctrlKey: true });
    await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector(".ai-chat textarea")));
    expect(document.querySelector(".leaf.full")).toBeNull();
    expect(document.querySelector(".ai-chat")!.textContent).not.toContain("split it up");
    store.stop();
  });

  it("after a card's change is added with the pointer the cursor is in the card's field, and Escape closes the card, also with nothing focused or tasks proposed, whose changed title it keeps", async () => {
    const { store } = await open("settings");
    const pill = document.querySelector<HTMLTextAreaElement>(".ai-pill-ask textarea")!;
    const titleField = () => vi.waitFor(() => document.querySelector<HTMLTextAreaElement>(".ai-card .ai-title textarea") ?? Promise.reject(new Error("no title")));
    type(pill, "call the dentist");
    const title = await titleField();
    // As a browser does; jsdom fires no change event as a field is left.
    title.addEventListener("blur", () => fireEvent.change(title));
    title.focus();
    fireEvent.input(title, { target: { value: "Call the new dentist" } });
    fireEvent.keyDown(title, { key: "Escape" });
    await vi.waitFor(() => expect(document.querySelector(".ai-card")).toBeNull());
    await vi.waitFor(() => expect(store.ai.actions.get("a1")!.arguments.title).toBe("Call the new dentist"));

    type(pill, "call the dentist");
    await titleField();
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: "Escape" });
    await vi.waitFor(() => expect(document.querySelector(".ai-card")).toBeNull());

    type(pill, "call the dentist");
    const card = await vi.waitFor(() => document.querySelector<HTMLElement>(".ai-card") ?? Promise.reject(new Error("no card")));
    const add = await vi.waitFor(() => button(card, "Add") ?? Promise.reject(new Error("no button")));
    add.focus();
    fireEvent.click(add, { detail: 1 });
    await vi.waitFor(() => expect(button(card, "Undo")).toBeTruthy());
    await vi.waitFor(() => expect(document.activeElement).toBe(card.querySelector("textarea")));

    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: "Escape" });
    await vi.waitFor(() => expect(document.querySelector(".ai-card")).toBeNull());
    store.stop();
  });

  it.each([["today's", 0], ["yesterday's", 1]])("Escape in %s write box leaves ask mode, then closes the open cards one by one and keeps the draft", async (_, back) => {
    const { store } = await open("today");
    if (back) fireEvent.click(button(content(), "Previous day"));
    const box = await vi.waitFor(() => document.querySelector<HTMLTextAreaElement>(`.today-tray${back ? ":not([data-today])" : "[data-today]"} textarea`) ?? Promise.reject(new Error("no box")));
    const cards = () => [...document.querySelectorAll<HTMLElement>(".ai-card")];
    const escape = (init = {}) => fireEvent.keyDown(document.activeElement!, { key: "Escape", ...init });
    for (const question of ["what is first", "and after that"]) {
      const thread = store.ai.branch({ anchor: ".today-tray .composer", route: "today" });
      await store.ai.ask(question, { screen: "today" }, thread.id);
    }
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    await wait(50);
    const [first] = cards();
    box.focus();
    fireEvent.click(button(box.closest(".today-tray")!, "Ask AI"));
    fireEvent.input(box, { target: { value: "ring the venue" } });
    expect(box.placeholder).toMatch(/^Ask/);
    escape();
    expect(box.placeholder).not.toMatch(/^Ask/);
    expect(cards()).toHaveLength(2);

    escape({ isComposing: true });
    expect(cards()).toHaveLength(2);
    escape();
    await vi.waitFor(() => expect(cards()).toEqual([first]));

    // A reply not sent yet is kept: its card takes the focus.
    fireEvent.input(first!.querySelector("textarea")!, { target: { value: "and then" } });
    escape();
    expect(cards()).toEqual([first]);
    expect(document.activeElement).toBe(first);
    fireEvent.input(first!.querySelector("textarea")!, { target: { value: "" } });
    box.focus();
    escape();
    await vi.waitFor(() => expect(cards()).toEqual([]));
    expect(document.activeElement).toBe(box);
    expect(box.value).toBe("ring the venue");
    store.stop();
  });

  it("sends a reply from Today's write box in its conversation when Escape is pressed right after Enter", async () => {
    const { store, runs } = await open("today", {}, [], { actions: [] });
    const box = await vi.waitFor(() => document.querySelector<HTMLTextAreaElement>(".today-tray textarea") ?? Promise.reject(new Error("no box")));
    fireEvent.click(button(box.closest(".today-tray")!, "Ask AI"));
    type(box, "when do the flights leave");
    await vi.waitFor(() => expect(store.ai.find(store.ai.boxId)?.runs[0]?.status).toBe("done"));
    await vi.waitFor(() => expect(document.querySelector(".ai-answer")).not.toBeNull());
    const conversation = store.ai.find(store.ai.boxId)!.runs[0].conversation_id;
    await vi.waitFor(() => expect(store.ai.working).toBe(false));
    type(box, "and when do they land");
    fireEvent.keyDown(box, { key: "Escape" });
    await vi.waitFor(() => expect(runs()).toHaveLength(2));
    expect(runs()[1].body.conversation_id).toBe(conversation);
    await wait();
    expect(document.querySelector(".ai-answer")).toBeNull();
    store.stop();
  });

  // Today in the main pane, shown full screen, with one answered card open.
  async function overFullPane() {
    const opened = await open("today");
    fireEvent.click(button(document.querySelector(".main-leaf")!, "Full screen"));
    const thread = opened.store.ai.branch({ anchor: ".today-tray .composer", route: "today" });
    await opened.store.ai.ask("what is first", { screen: "today" }, thread.id);
    const card = await vi.waitFor(() => document.querySelector<HTMLElement>(".ai-card") ?? Promise.reject(new Error("no card")));
    await wait(50);
    (document.activeElement as HTMLElement | null)?.blur();
    return { ...opened, card };
  }
  const isFull = () => !!document.querySelector(".leaf.full");
  const pressEscape = () => fireEvent.keyDown(document.activeElement!, { key: "Escape" });

  it.each([
    ["nowhere", () => null],
    ["in Today's write box", () => document.querySelector<HTMLElement>(".today-tray textarea")],
    ["on a pane tab", () => document.querySelector<HTMLElement>(".main-leaf [role=tab]")],
    ["on the pill's crosshair", () => document.querySelector<HTMLElement>(".ai-pill-ask .ai-knob")]
  ])("over a full screen pane, Escape with the focus %s closes the open card and the next one leaves full screen", async (_, focused) => {
    const { store } = await overFullPane();
    const at = focused();
    at?.focus();
    expect(document.activeElement).toBe(at ?? document.body);
    pressEscape();
    await vi.waitFor(() => expect(document.querySelector(".ai-card")).toBeNull());
    expect(isFull()).toBe(true);
    pressEscape();
    expect(isFull()).toBe(false);
    store.stop();
  });

  it("over a full screen pane without a write box, Escape in the card closes it and the next one leaves full screen", async () => {
    const { store } = await open("inbox");
    fireEvent.click(button(document.querySelector(".main-leaf")!, "Full screen"));
    fireEvent.focusIn(content().querySelector('[data-ref="task:t1"]')!);
    fireEvent.keyDown(document.querySelector(".ai-pill-ask .ai-knob")!, { key: "Enter" });
    await wait();
    expect(document.activeElement).toBe(document.querySelector(".ai-card textarea"));
    pressEscape();
    await vi.waitFor(() => expect(document.querySelector(".ai-card")).toBeNull());
    expect(isFull()).toBe(true);
    pressEscape();
    expect(isFull()).toBe(false);
    store.stop();
  });

  it("over a full screen pane, Escape with the focus on a row closes the open cards one by one, and a held one stops after the first", async () => {
    const { store } = await open("inbox");
    fireEvent.click(button(document.querySelector(".main-leaf")!, "Full screen"));
    const row = content().querySelector<HTMLElement>('[data-ref="task:t1"]')!;
    for (const text of ["what is first", "what is next"]) {
      const thread = store.ai.branch({ anchor: '[data-ref="task:t1"]' });
      await store.ai.ask(text, { screen: "inbox" }, thread.id);
    }
    const cards = () => document.querySelectorAll(".ai-card").length;
    await vi.waitFor(() => expect(cards()).toBe(2));
    await wait(50);
    row.focus();
    expect(document.activeElement).toBe(row);
    for (const left of [1, 0]) {
      pressEscape();
      await vi.waitFor(() => expect(cards()).toBe(left));
      fireEvent.keyDown(document.activeElement!, { key: "Escape", repeat: true });
      await wait();
      expect([cards(), isFull()]).toEqual([left, true]);
    }
    pressEscape();
    expect(isFull()).toBe(false);
    store.stop();
  });

  it("over a full screen pane, Escape during a drag only ends the drag", async () => {
    const { store, card } = await overFullPane();
    begin({ type: "task", task_id: "t1" }, "Task");
    pressEscape();
    expect(dragging()).toBeNull();
    expect([document.querySelector(".ai-card"), isFull()]).toEqual([card, true]);
    store.stop();
  });

  it.each([
    ["nowhere", () => null],
    ["on a pane tab", () => document.querySelector<HTMLElement>(".main-leaf [role=tab]")]
  ])("over a full screen pane, Escape with the focus %s focuses a card with unsent text instead of closing it", async (_, focused) => {
    const { store, card } = await overFullPane();
    fireEvent.input(card.querySelector("textarea")!, { target: { value: "and then" } });
    focused()?.focus();
    pressEscape();
    expect(document.activeElement).toBe(card);
    expect([document.querySelector(".ai-card"), isFull()]).toEqual([card, true]);
    store.stop();
  });

  it("Escape leaves full screen at once when the only card is folded, from another screen", async () => {
    const { store, card } = await overFullPane();
    location.hash = "#/inbox";
    await vi.waitFor(() => expect(card.hasAttribute("data-folded")).toBe(true));
    (document.activeElement as HTMLElement | null)?.blur();
    expect(isFull()).toBe(true);
    pressEscape();
    expect(isFull()).toBe(false);
    expect(document.querySelector(".ai-card[data-folded]")).toBe(card);
    store.stop();
  });

  it("Escape in the AI chat widget's box leaves its full screen", async () => {
    const layout = { tabs: [{ route: "inbox" }], active: 0, root: { type: "split", dir: "row", sizes: [2, 1], children: [{ type: "main" }, { type: "leaf", widgets: [{ kind: "ai-chat" }], active: 0 }] } };
    const { store } = await open("inbox", { preferences: { layout } });
    const box = await vi.waitFor(() => document.querySelector<HTMLTextAreaElement>(".ai-chat textarea") ?? Promise.reject(new Error("no chat")));
    fireEvent.click(button(box.closest(".leaf")!, "Full screen"));
    expect(box.closest(".leaf.full")).not.toBeNull();
    box.focus();
    pressEscape();
    expect(isFull()).toBe(false);
    store.stop();
  });

  it("Ctrl+J opens the pill when a full screen pane covers Today's write box", async () => {
    const layout = { tabs: [{ route: "today" }], active: 0, root: { type: "split", dir: "row", sizes: [2, 1], children: [{ type: "main" }, { type: "leaf", widgets: [{ kind: "week" }], active: 0 }] } };
    const { store } = await open("today", { preferences: { layout } });
    fireEvent.click(button(document.querySelector(".leaf:not(.main-leaf)")!, "Full screen"));
    fireEvent.keyDown(document, { key: "j", ctrlKey: true });
    await wait();
    expect(document.activeElement).toBe(document.querySelector(".ai-pill-ask textarea"));
    store.stop();
  });

  it("Ctrl+J again leaves ask mode in an empty write box, and keeps it while the box has words", async () => {
    const { store } = await open("today");
    const box = document.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
    const ctrlJ = async () => { fireEvent.keyDown(document.activeElement!, { key: "j", ctrlKey: true }); await wait(); };
    await ctrlJ();
    expect(box.placeholder).toMatch(/^Ask/);
    await ctrlJ();
    expect(box.placeholder).not.toMatch(/^Ask/);
    expect(document.activeElement).toBe(box);
    await ctrlJ();
    fireEvent.input(box, { target: { value: "what is first" } });
    await ctrlJ();
    expect([box.value, /^Ask/.test(box.placeholder)]).toEqual(["what is first", true]);
    store.stop();
  });

  it("Escape in the card that the pill opened closes it, and in the pill gives the focus back to where it was", async () => {
    const { store } = await open("inbox");
    const from = button(document.querySelector(".app")!, "Full screen");
    from.focus();
    const pill = document.querySelector<HTMLTextAreaElement>(".ai-pill-ask textarea")!;
    pill.focus();
    fireEvent.focus(pill, { relatedTarget: from });
    type(pill, "what's overdue?");
    await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector(".ai-card textarea")));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await vi.waitFor(() => expect(document.querySelector(".ai-card")).toBeNull());
    expect(document.activeElement).toBe(pill);
    fireEvent.keyDown(pill, { key: "Escape" });
    expect(document.activeElement).toBe(from);
    store.stop();
  });

  it("Enter held or pressed twice in the pill sends once, the next message typed goes on with that conversation, and one in the pill starts another", async () => {
    const { store, runs } = await open();
    const pill = document.querySelector<HTMLTextAreaElement>(".ai-pill-ask textarea")!;
    pill.focus();
    fireEvent.input(pill, { target: { value: "remind me" } });
    fireEvent.keyDown(pill, { key: "Enter" });
    fireEvent.keyDown(pill, { key: "Enter" });
    fireEvent.keyDown(pill, { key: "Enter", repeat: true });
    await wait(400);
    expect(runs()).toHaveLength(1);
    expect(pill.value).toBe("");

    type(document.activeElement as HTMLTextAreaElement, "on Friday");
    await wait(400);
    expect(runs()).toHaveLength(2);
    expect(runs()[1].body.conversation_id).toBeTruthy();
    expect(document.querySelectorAll(".ai-card")).toHaveLength(1);

    // Ctrl+J goes to the open conversation, and from there to the pill.
    const ctrlJ = () => fireEvent.keyDown(document.activeElement!, { key: "j", ctrlKey: true });
    (document.activeElement as HTMLElement).blur();
    ctrlJ();
    expect(document.activeElement).toBe(document.querySelector(".ai-card textarea"));
    ctrlJ();
    expect(document.activeElement).toBe(pill);
    type(pill, "and another");
    await wait(400);
    expect(runs()).toHaveLength(3);
    expect(runs()[2].body.conversation_id).toBeUndefined();
    expect(document.querySelectorAll(".ai-card")).toHaveLength(2);
    store.stop();
  });

  it("on another screen only the newest card shows, folded to its head, and all open again back on their own screen or one on Show", async () => {
    const { store } = await open("inbox", { pages: [{ id: "p1", title: "Plans", body: "Hello", updated_at: "2026-11-01T10:00:00Z" }] });
    for (const question of ["what's overdue?", "what's on this week?"]) {
      type(document.querySelector<HTMLTextAreaElement>(".ai-pill-ask textarea")!, question);
      await wait(400);
    }
    const shown = () => [...document.querySelectorAll<HTMLElement>(".ai-card")].filter((c) => !c.hidden);
    const card = () => shown()[0]!;
    expect(shown().map((c) => c.hasAttribute("data-folded"))).toEqual([false, false]);
    const places = () => shown().map((c) => c.style.transform);
    const home = places();

    location.hash = "#/page/p1";
    await wait(50);
    expect(shown().map((c) => c.hasAttribute("data-folded"))).toEqual([true]);
    expect(card().querySelector(".ai-card-head .ctx")!.textContent).toBe("what's on this week?");

    location.hash = "#/inbox";
    await wait(50);
    expect(shown().map((c) => c.hasAttribute("data-folded"))).toEqual([false, false]);

    location.hash = "#/page/p1";
    await vi.waitFor(() => button(card(), "Show the conversation").click());
    await wait();
    expect(card().hasAttribute("data-folded")).toBe(false);

    // Opened there, it can be moved and folded again.
    const head = card().querySelector(".ai-card-head")!;
    fireEvent.pointerDown(head, { button: 0, pointerId: 1, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(head, { pointerId: 1, clientX: 140, clientY: 90 });
    fireEvent.pointerUp(head, { pointerId: 1 });
    await wait(50);
    expect(card().style.transform).toBe("translate(140px, 90px)");
    button(card(), "Fold").click();
    await wait(50);
    expect(card().hasAttribute("data-folded")).toBe(true);
    expect(document.activeElement).toBe(button(card(), "Show the conversation"));

    // The title opens it too, and the link names the screen it goes to.
    fireEvent.click(card().querySelector(".ctx")!);
    await wait(50);
    expect(card().hasAttribute("data-folded")).toBe(false);
    button(card(), "Open Lists").click();
    await wait(50);
    expect(shown().map((c) => c.hasAttribute("data-folded"))).toEqual([false, false]);
    expect(places()).toEqual(home);
    store.stop();
  });

  it("a note made on this device is asked about by its server id, and a thread about it stays open after its first sync", async () => {
    const { store, runs } = await open("inbox");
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

  it("dragging + onto a calendar day starts a thread about that day, a click or a wobble does not, an untouched card survives the next one, and a card's + branches from it", async () => {
    const { store, runs } = await open("calendar");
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

  it("Ctrl+J asks about the calendar block under the pointer, else the focused one, and over empty space focuses the pill", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T10:00:00Z") });
    const start = new Date(2026, 10, 3, 10);
    const events = [{ id: "e1", title: "Launch review", starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 3600000).toISOString(), all_day: false, source: "aquamarine" }];
    const { store, runs } = await open("calendar", { events });
    const block = content().querySelector<HTMLElement>('[data-ref="event:e1"]')!;
    const original = document.elementsFromPoint;
    let under: Element[] = [block];
    document.elementsFromPoint = vi.fn(() => under) as unknown as typeof document.elementsFromPoint;
    const ctrlJ = () => fireEvent.keyDown(document.activeElement || document, { key: "j", ctrlKey: true });

    fireEvent.pointerMove(document, { clientX: 300, clientY: 200 });
    ctrlJ();
    await wait();
    const card = document.querySelector<HTMLElement>(".ai-card")!;
    expect(card.querySelector(".ctx")!.textContent).toBe("Calendar Launch review");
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

  it("Shift+click picks calendar blocks without opening them, Ctrl+J asks about all of them in one card, and Escape, a plain click or Shift+Space change the set", async () => {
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

    fireEvent.keyDown(document, { key: "j", ctrlKey: true });
    await wait();
    expect(document.querySelectorAll(".ai-card")).toHaveLength(1);
    expect(document.querySelector(".ai-card .ctx")!.textContent).toBe("Calendar Retro");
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

  it("shows the note drafts a run made in its card, with Keep and Discard", async () => {
    const { store } = await open("inbox", { pages: [{ id: "p1", title: "Trip plan", body: "Pack the tent", draft: true, updated_at: "2026-11-01T10:00:00Z" }] }, [], { actions: [] });
    type(document.querySelector<HTMLTextAreaElement>(".ai-pill-ask textarea")!, "write me a trip plan");
    await wait(400);
    store.ai.addDeviceDraft(store.ai.thread.runs[0]!.id, "p1");
    const draft = await vi.waitFor(() => document.querySelector<HTMLElement>(".ai-card .uc-draft") ?? Promise.reject(new Error("no draft")));
    expect(draft.getAttribute("aria-label")).toBe("Draft: Trip plan");
    expect(button(draft, "Keep")).toBeTruthy();
    expect(button(draft, "Discard")).toBeTruthy();
    store.stop();
  });
});

describe("AI on a canvas, on a wide window", () => {
  beforeAll(() => chunk.load());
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

  it("sends a text card on an encrypted canvas only once the workspace's AI opt-in is given from the card", async () => {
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
      const card = await vi.waitFor(() => document.querySelector<HTMLElement>(".ai-card") ?? Promise.reject(new Error("no card")));
      await vi.waitFor(() => expect(card.querySelector(".ai-sealed")?.textContent).toBe("Encrypted. The text isn't sent.Send text too"));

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

  it("keeps an encrypted canvas's text card from the model when Enter on the crosshair asks about it", async () => {
    const { store, runs, surface } = await openCanvas();
    try {
      const keys = keysFor(store);
      keys.ready = async () => {};
      keys.encrypted = () => true;
      fireEvent.focusIn(surface.querySelector("[data-node=a]")!);
      fireEvent.keyDown(document.querySelector(".ai-pill-ask .ai-knob")!, { key: "Enter" });
      const card = await vi.waitFor(() => document.querySelector<HTMLElement>(".ai-card") ?? Promise.reject(new Error("no card")));
      type(card.querySelector("textarea")!, "is this realistic?");
      await vi.waitFor(() => expect(runs()).toHaveLength(1));
      expect(runs()[0].body.context).toMatchObject({ page_id: "c1" });
      expect(runs()[0].body.context).not.toHaveProperty("selection");
      expect(card.querySelector(".ai-sealed")?.textContent).toBe("Encrypted. The text isn't sent.");
    } finally {
      store.stop();
    }
  });

  it("asks about the whole canvas from an empty spot, and Place on canvas puts the answer there as a text card, or beside one already there", async () => {
    const { store, runs, surface, under } = await openCanvas();
    under(surface);
    try {
      // The pointer rests 350 px right of the card's middle, on empty space.
      fireEvent.pointerMove(surface, { clientX: 750, clientY: 300 });
      fireEvent.keyDown(document, { key: "j", ctrlKey: true });
      const card = await vi.waitFor(() => document.querySelector<HTMLElement>(".ai-card") ?? Promise.reject(new Error("no card")));
      expect(card.textContent).toContain("Launch board");
      type(card.querySelector("textarea")!, "what comes first?");
      await vi.waitFor(() => expect(card.querySelector(".ai-to-canvas")).not.toBeNull(), { timeout: 2000 });
      expect(runs()[0].body.context).toMatchObject({ screen: "page", page_id: "c1" });

      button(card, "Place on canvas").click();
      await wait();
      const placed = [...surface.querySelectorAll<HTMLElement>(".canvas-card")].find((c) => c.dataset.node !== "a")!;
      expect(placed.textContent).toContain("Book the venue first.");
      const node = await vi.waitFor(() => {
        const found = JSON.parse(store.pages.get("c1")!.body!).nodes.find((n: { id: string }) => n.id === placed.dataset.node);
        if (!found) throw new Error("Not saved yet");
        return found;
      }, { timeout: 4000 });
      expect(node).toMatchObject({ type: "text", text: "**what comes first?**\n\nBook the venue first.", width: 360 });
      expect(node.x + node.width / 2).toBe(450);
      expect(node.y + node.height / 2).toBe(50);

      button(card, "Place on canvas").click();
      const nodes = await vi.waitFor(() => {
        const found = JSON.parse(store.pages.get("c1")!.body!).nodes as { id: string; x: number; y: number; width: number; height: number }[];
        if (found.length < 3) throw new Error("Not saved yet");
        return found;
      }, { timeout: 4000 });
      const second = nodes.find((n) => n.id !== "a" && n.id !== node.id)!;
      const over = nodes.filter((n) => n !== second && second.x < n.x + n.width && n.x < second.x + second.width && second.y < n.y + n.height && n.y < second.y + second.height);
      expect(over).toEqual([]);
    } finally {
      store.stop();
    }
  });
});

describe("Ctrl+J over a note's words, on a wide window", () => {
  beforeAll(() => chunk.load());
  const elementsFromPoint = document.elementsFromPoint;
  afterEach(() => { document.elementsFromPoint = elementsFromPoint; });

  it("asks about the note a link under the pointer names, and with the caret in a date, about that day", async () => {
    const at = "2026-11-01T10:00:00Z";
    const { store, runs } = await open("page/n1", { pages: [
      { id: "n1", title: "Call with Theo", body: "Back to [[Driftwood Hack brief]] by 15 dec.", tags: [], links: [], updated_at: at },
      { id: "n2", title: "Driftwood Hack brief", body: "", tags: [], links: [], updated_at: at }
    ] });
    try {
      const link = await vi.waitFor(() => content().querySelector<HTMLElement>(".prose [data-wiki]") ?? Promise.reject(new Error("no link yet")));
      document.elementsFromPoint = vi.fn(() => [link]) as unknown as typeof document.elementsFromPoint;
      fireEvent.pointerMove(document, { clientX: 300, clientY: 200 });
      fireEvent.keyDown(document.body, { key: "j", ctrlKey: true });
      const card = await vi.waitFor(() => document.querySelector<HTMLElement>(".ai-card") ?? Promise.reject(new Error("no card")));
      expect(card.querySelector(".ctx")!.textContent).toBe("Note Driftwood Hack brief");
      type(card.querySelector("textarea")!, "what's left to do?");
      await vi.waitFor(() => expect(runs()).toHaveLength(1));
      expect(runs()[0].body.context).toMatchObject({ page_id: "n1", page_ids: ["n2"] });

      // The caret in "15 dec" in the editor, the pointer over nothing.
      document.elementsFromPoint = vi.fn(() => []) as unknown as typeof document.elementsFromPoint;
      const editor = content().querySelector<HTMLElement>(".prose[contenteditable=true]")!;
      const walk = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      let text = walk.nextNode();
      while (text && !text.nodeValue!.includes("dec")) text = walk.nextNode();
      // jsdom does not count contenteditable as focusable.
      editor.tabIndex = -1;
      editor.focus();
      document.getSelection()!.collapse(text!, text!.nodeValue!.indexOf("dec"));
      fireEvent.keyDown(editor, { key: "j", ctrlKey: true });
      await vi.waitFor(() => expect(document.querySelectorAll(".ai-card")).toHaveLength(2));
      const day = [...document.querySelectorAll<HTMLElement>(".ai-card")].find((c) => c.querySelector(".ctx")!.textContent!.startsWith("Day "))!;
      expect(day.querySelector(".ctx")!.textContent).toMatch(/^Day .*\b15\b/);
      type(day.querySelector("textarea")!, "what else is that day?");
      await vi.waitFor(() => expect(runs()).toHaveLength(2));
      expect(runs()[1].body.context.days[0]).toMatch(/^\d{4}-12-15$/);
    } finally {
      store.stop();
    }
  });

  it("keeps an encrypted note's paragraph from the model when the crosshair is dragged onto it", async () => {
    const at = "2026-11-01T10:00:00Z";
    const { store, runs } = await open("page/n1", { pages: [{ id: "n1", title: "Call", body: "Theo wants the posters by Friday.", tags: [], links: [], updated_at: at }] });
    try {
      const keys = keysFor(store);
      keys.ready = async () => {};
      keys.encrypted = () => true;
      const paragraph = await vi.waitFor(() => content().querySelector<HTMLElement>(".prose p") ?? Promise.reject(new Error("no paragraph yet")));
      document.elementsFromPoint = vi.fn(() => [paragraph]) as unknown as typeof document.elementsFromPoint;
      const knob = document.querySelector(".ai-pill-ask .ai-knob")!;
      fireEvent.pointerDown(knob, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(knob, { pointerId: 1, clientX: 300, clientY: 200 });
      fireEvent.pointerUp(knob, { pointerId: 1, clientX: 300, clientY: 200 });
      const card = await vi.waitFor(() => document.querySelector<HTMLElement>(".ai-card") ?? Promise.reject(new Error("no card")));
      type(card.querySelector("textarea")!, "is that doable?");
      await vi.waitFor(() => expect(runs()).toHaveLength(1));
      expect(runs()[0].body.context).toMatchObject({ page_id: "n1" });
      expect(runs()[0].body.context).not.toHaveProperty("selection");
      expect(card.querySelector(".ai-sealed")?.textContent).toBe("Encrypted. The text isn't sent.");
    } finally {
      store.stop();
    }
  });

  it("sends a day read from an encrypted note only once the workspace's AI opt-in is given from the card", async () => {
    const provider = { id: "p1", name: "Claude", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true };
    const at = "2026-11-01T10:00:00Z";
    const { store, runs } = await open("page/n1", { pages: [{ id: "n1", title: "Call", body: "Posters by [[2026-12-15]].", tags: [], links: [], updated_at: at }] }, [provider]);
    try {
      const keys = keysFor(store);
      keys.ready = async () => {};
      keys.encrypted = () => true;
      const link = await vi.waitFor(() => content().querySelector<HTMLElement>(".prose [data-wiki]") ?? Promise.reject(new Error("no link yet")));
      document.elementsFromPoint = vi.fn(() => [link]) as unknown as typeof document.elementsFromPoint;
      fireEvent.pointerMove(document, { clientX: 300, clientY: 200 });
      fireEvent.keyDown(document.body, { key: "j", ctrlKey: true });
      const card = await vi.waitFor(() => document.querySelector<HTMLElement>(".ai-card") ?? Promise.reject(new Error("no card")));
      await vi.waitFor(() => expect(card.querySelector(".ai-sealed")?.textContent).toBe("Encrypted. The text isn't sent.Send text too"));
      type(card.querySelector("textarea")!, "what else is that day?");
      await vi.waitFor(() => expect(runs()).toHaveLength(1));
      expect(runs()[0].body.context).not.toHaveProperty("days");
      expect(runs()[0].body.context).not.toHaveProperty("selection");

      fireEvent.click(button(card, "Send text too"));
      await wait();
      fireEvent.click(button(card, "Allow"));
      await wait();
      type(card.querySelector("textarea")!, "and the week?");
      await vi.waitFor(() => expect(runs()).toHaveLength(2));
      expect(runs()[1].body.context.days).toEqual(["2026-12-15"]);
    } finally {
      store.stop();
    }
  });
});

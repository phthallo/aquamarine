// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, onTestFinished, vi } from "vitest";
import { render, cleanup, fireEvent, within } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { App } from "../src/app";
import { keysFor } from "../src/collection_keys";
import { setAskMode } from "../src/ask_mode";
import { narrowWindow, screen } from "./screen_media";
import { startVoice } from "../src/voice_on";
import { preload } from "./preload";
beforeAll(() => preload("screens/today", "screens/ai_anchored"));

vi.mock("../src/platform.js", async (original) => ({ ...(await original<object>()), openExternal: vi.fn(), localFs: () => null }));
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
globalThis.PointerEvent ??= class extends MouseEvent {
  pointerId: number;
  constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; }
} as unknown as typeof PointerEvent;

const LINE = "The selected text will be sent to your AI model.";
const WORDS = "Theo wants the posters by Friday.";
const CONSENT = "aquamarine.capture-ai.u1.a1";
const QUESTION = [{ type: "text", text: "Yes." }, { type: "question", text: "Which day?", options: ["Monday"] }];
const agree = (host = "api.anthropic.com") => localStorage.setItem(CONSENT, JSON.stringify({ terms: 4, hosts: [host] }));

const wait = (ms = 50) => new Promise((r) => setTimeout(r, ms));
const found = <T extends Element>(selector: string) => vi.waitFor(() => document.querySelector<T>(selector) ?? Promise.reject(new Error(`no ${selector}`)));
const button = (root: ParentNode, text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text || b.getAttribute("aria-label") === text)!;
const type = (field: HTMLElement, text: string) => fireEvent.input(field, { target: { value: text } });
const send = (field: HTMLElement, text: string) => {
  type(field, text);
  fireEvent.keyDown(field, { key: "Enter" });
};
const lines = (root: HTMLElement) => within(root).queryAllByText(LINE);
const paragraph = () => document.getElementById("words")!;
const select = async (of: Node = paragraph()) => {
  const range = document.createRange();
  range.selectNodeContents(of);
  getSelection()!.removeAllRanges();
  getSelection()!.addRange(range);
  await wait();
};
// Text selected while an AI field has focus doesn't count, nor before the
// first click after a pane opened (screen_context.ts).
const highlight = (of?: Node) => {
  fireEvent.pointerDown(paragraph());
  (document.activeElement as HTMLElement | null)?.blur();
  return select(of);
};

type Via = (path: string, go: () => Promise<Response>) => Promise<Response>;

// `via` stands between the app and the AI's part of the server.
async function open(encrypted: boolean, { via = (_, go) => go(), blocks }: { via?: Via; blocks?: unknown[] | undefined } = {}) {
  location.hash = "#/today";
  const server = fakeServer({});
  const provider = { id: "p1", name: "Claude", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true };
  const ai = fakeAi(server, [], { aiProviders: [provider], reply: "Yes.", blocks });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), {
    fetch: (url: string, init?: RequestInit) => via(new URL(url).pathname.replace("/api/v1", ""), () => ai.fetch(url, init))
  } as ConstructorParameters<typeof Store>[1]);
  running = store;
  const keys = keysFor(store);
  keys.ready = async () => {};
  keys.encrypted = () => encrypted;
  render(() => <App store={store} />);
  server.me.user.ai_enabled = true;
  await store.refresh();
  const content = await found<HTMLElement>(".content");
  content.insertAdjacentHTML("beforeend", `<div class="prose"><p id="words">${WORDS}</p></div>`);
  await wait();
  const asked = () => ai.requests.filter((r) => r.path === "/ai/runs" && r.method === "POST").map((r) => r.body);
  return { store, provider, asked, sent: () => asked().map((body) => body.context) };
}

const pillField = () => found<HTMLTextAreaElement>(".ai-pill-ask textarea");

// Opens a card with an answer in it, from the pill.
async function answered() {
  send(await pillField(), "what is on today?");
  const card = await found<HTMLElement>(".ai-card");
  await vi.waitFor(() => expect(card.textContent).toContain("Yes."));
  await vi.waitFor(() => expect(button(card, "Open in AI")).toBeTruthy());
  return card;
}

// Shows a card's whole conversation in the AI chat widget, whose field gets
// focus as it opens.
async function openedInFull(card: HTMLElement) {
  await vi.waitFor(() => expect(button(card, "Open in AI")).toBeTruthy());
  fireEvent.click(button(card, "Open in AI"));
  const chat = await found<HTMLElement>(".ai-chat");
  await vi.waitFor(() => expect(document.activeElement).toBe(chat.querySelector("textarea")));
  return chat;
}

// Types in the header's search field with the page's text still selected, as
// Firefox keeps it; jsdom doesn't.
async function searched(field: HTMLInputElement, words: string) {
  field.focus();
  await select();
  type(field, words);
  return field.closest<HTMLElement>(".head-search")!;
}

// Each gets a question ready with text highlighted, and returns the surface
// the line shows on and how to send. The first ones have a text field that
// the line describes.
const fields = {
  pill: async () => {
    await highlight();
    const field = await pillField();
    field.focus();
    return { at: field.closest<HTMLElement>(".ai-pill-ask")!, ask: () => send(field, "is this doable?") };
  },
  "pill with a draft and no focus": async () => {
    const field = await pillField();
    type(field, "is this doable?");
    await highlight();
    const at = field.closest<HTMLElement>(".ai-pill-ask")!;
    return { at, ask: () => fireEvent.click(button(at, "Send")) };
  },
  card: async () => {
    const card = await answered();
    await highlight();
    const field = card.querySelector("textarea")!;
    field.focus();
    return { at: card, ask: () => send(field, "is this doable?") };
  },
  "card with a draft and no focus": async () => {
    const card = await answered();
    type(card.querySelector("textarea")!, "is this doable?");
    await highlight();
    return { at: card, ask: () => fireEvent.click(button(card, "Send")) };
  },
  "options of a card without focus": async () => {
    const card = await answered();
    await vi.waitFor(() => expect(button(card, "Monday")).toBeTruthy());
    await highlight();
    return { at: card, ask: () => fireEvent.click(button(card, "Monday")) };
  },
  "whole conversation": async () => {
    const chat = await openedInFull(await answered());
    await highlight();
    return { at: chat, ask: () => send(chat.querySelector("textarea")!, "is this doable?") };
  },
  "options in the whole conversation": async () => {
    const chat = await openedInFull(await answered());
    await vi.waitFor(() => expect(button(chat, "Monday")).toBeTruthy());
    await highlight();
    return { at: chat, ask: () => fireEvent.click(button(chat, "Monday")) };
  },
  "Today's composer in ask mode": async () => {
    await highlight();
    const tray = await found<HTMLElement>(".today-tray");
    fireEvent.click(button(tray, "Ask AI"));
    return { at: tray, ask: () => send(tray.querySelector("textarea")!, "is this doable?") };
  },
  "Today's composer with a question typed": async () => {
    await highlight();
    const tray = await found<HTMLElement>(".today-tray");
    const field = tray.querySelector("textarea")!;
    type(field, "is this doable?");
    return { at: tray, ask: () => fireEvent.keyDown(field, { key: "Enter" }) };
  },
  "Today's composer with the Ask AI reading picked": async () => {
    await highlight();
    const tray = await found<HTMLElement>(".today-tray");
    type(tray.querySelector("textarea")!, "tell me more about the posters");
    const chip = await vi.waitFor(() => tray.querySelector<HTMLElement>('[data-reading="ask"]') ?? Promise.reject(new Error("no Ask AI reading")));
    fireEvent.click(chip);
    return { at: tray, ask: () => fireEvent.click(button(tray, "Send")) };
  },
  "composer on a narrow window": async () => {
    await highlight();
    fireEvent.keyDown(document.body, { key: "j", ctrlKey: true });
    const tray = await found<HTMLElement>(".today-tray");
    return { at: tray, ask: () => send(tray.querySelector("textarea")!, "is this doable?") };
  }
};
const surfaces = {
  ...fields,
  "options of an answer on a narrow window": async (option = "Monday") => {
    fireEvent.keyDown(document.body, { key: "j", ctrlKey: true });
    const tray = await found<HTMLElement>(".today-tray");
    send(tray.querySelector("textarea")!, "what is on today?");
    await vi.waitFor(() => expect(button(tray, option)).toBeTruthy());
    await highlight();
    // The box replies to the answer, so it says the line for both.
    return { at: tray, ask: () => fireEvent.click(button(tray, option)) };
  },
  "search field": async () => {
    const field = await found<HTMLInputElement>(".app-head .head-search input");
    return { at: await searched(field, "is this doable?"), ask: () => fireEvent.keyDown(field, { key: "j", ctrlKey: true }) };
  },
  "search field on a narrow window": async () => {
    fireEvent.click((await found<HTMLElement>(".mobile-bar .search-open")));
    const at = await searched(await found<HTMLInputElement>(".head-search.phone input"), "is this doable?");
    return { at, ask: () => fireEvent.click(within(at).getByRole("option", { name: /^Ask AI about/ })) };
  }
};

let running: Store | undefined;
afterEach(() => {
  running?.stop();
  cleanup();
  vi.unstubAllGlobals();
  setAskMode(false);
  localStorage.removeItem(CONSENT);
  getSelection()!.removeAllRanges();
  document.body.replaceChildren();
  location.hash = "";
});

const names = (of: object) => Object.keys(of) as (keyof typeof surfaces)[];
const openFor = (name: string, encrypted: boolean) => {
  if (name.includes("narrow window")) narrowWindow();
  return open(encrypted, { blocks: name.startsWith("options") ? QUESTION : undefined });
};

describe.each(names(surfaces))("highlighted text asked about from the %s", (name) => {
  it.each([
    ["encrypted notes and no opt-in", true, false, true],
    ["encrypted notes and the opt-in", true, true, false],
    ["notes that aren't encrypted", false, false, false]
  ])("with %s", async (_, encrypted, agreed, said) => {
    if (agreed) agree();
    const { sent } = await openFor(name, encrypted);
    const { at, ask } = await surfaces[name]();
    await wait();
    await vi.waitFor(() => expect(lines(at)).toHaveLength(said ? 1 : 0));
    const before = sent().length;
    ask();
    await vi.waitFor(() => expect(sent()).toHaveLength(before + 1));
    expect(sent().at(-1).selection).toBe(WORDS);
  });

  it("holds the question and shows the line when the AI host changed since the opt-in, and sends it the next time", async () => {
    agree();
    const { sent, provider } = await openFor(name, true);
    const { at, ask } = await surfaces[name]();
    await wait();
    await vi.waitFor(() => expect(lines(at)).toHaveLength(0));
    provider.endpoint = "https://api.openai.com";
    const before = sent().length;
    ask();
    await vi.waitFor(() => expect(lines(at)).toHaveLength(1));
    await wait();
    expect(sent()).toHaveLength(before);
    if (!name.startsWith("options")) expect(at.querySelector<HTMLInputElement>("textarea, input[type=search]")!.value).toBe(name.includes("reading picked") ? "tell me more about the posters" : "is this doable?");
    ask();
    await vi.waitFor(() => expect(sent()).toHaveLength(before + 1));
    expect(sent().at(-1).selection).toBe(WORDS);
  });
});

it("shows the line while the AI host is checked again, whatever it was before", async () => {
  agree();
  let answer = () => {};
  let held: Promise<void> | undefined;
  await open(true, { via: async (path, go) => { if (path === "/ai/settings") await held; return go(); } });
  const { at } = await surfaces.pill();
  await vi.waitFor(() => expect(lines(at)).toHaveLength(0));
  await highlight();
  held = new Promise((r) => { answer = r; });
  at.querySelector("textarea")!.focus();
  expect(lines(at)).toHaveLength(1);
  answer();
  await vi.waitFor(() => expect(lines(at)).toHaveLength(0));
});

it("shows the line of an answer's buttons in the answer, not on a box whose words go to the note", async () => {
  await openFor("options of an answer on a narrow window", true);
  const { at: tray } = await surfaces["options of an answer on a narrow window"]();
  const at = tray.querySelector<HTMLElement>(".ai-answer")!;
  const field = tray.querySelector("textarea")!;
  const pick = async (id: string) => fireEvent.click(await vi.waitFor(() => tray.querySelector<HTMLElement>(`[data-reading="${id}"]`) ?? Promise.reject(new Error(`no ${id}`))));
  const described = () => document.getElementById(field.getAttribute("aria-describedby") ?? "")?.textContent;
  type(field, "buy milk");
  await pick("journal");
  await vi.waitFor(() => expect(lines(at)).toHaveLength(1));
  expect(described()).toBe("");
  await pick("ask");
  await vi.waitFor(() => expect(described()).toBe(LINE));
  expect(lines(tray)).toHaveLength(1);
});

it("leaves the line out for an answer whose only button opens a screen", async () => {
  narrowWindow();
  await open(true, { blocks: [{ type: "text", text: "Yes." }, { type: "actions", items: [{ label: "Open Workflows", prompt: "Open Workflows", open: "workflows" }] }] });
  const { at: tray } = await surfaces["options of an answer on a narrow window"]("Open Workflows");
  const field = tray.querySelector("textarea")!;
  type(field, "is this doable?");
  await vi.waitFor(() => expect(lines(tray)).toHaveLength(1));
  fireEvent.click(await vi.waitFor(() => tray.querySelector<HTMLElement>('[data-reading="journal"]') ?? Promise.reject(new Error("no journal"))));
  await vi.waitFor(() => expect(lines(tray)).toHaveLength(0));
});

it("puts the line into a status that was there before, so a screen reader reads it while the field has focus", async () => {
  await open(true);
  await highlight();
  const tray = await found<HTMLElement>(".today-tray");
  const field = tray.querySelector("textarea")!;
  const status = document.getElementById(field.getAttribute("aria-describedby")!)!;
  expect(status.getAttribute("role")).toBe("status");
  expect(status.textContent).toBe("");
  type(field, "is this doable?");
  await vi.waitFor(() => expect(status.textContent).toBe(LINE));
  expect(status.isConnected).toBe(true);
});

it("holds dictated words that turn into a question as they end, and sends them the next time", async () => {
  screen(1440, 900, "fine");
  let session!: { onstart(): void; onresult(e: unknown): void; onend(): void };
  vi.stubGlobal("webkitSpeechRecognition", class { constructor() { session = this as never; } start() {} stop() {} abort() {} });
  vi.spyOn(navigator, "vendor", "get").mockReturnValue("Apple Computer, Inc.");
  localStorage.setItem("aquamarine.voice.apple.u1.a1", "agreed");
  startVoice();
  onTestFinished(() => { vi.restoreAllMocks(); localStorage.removeItem("aquamarine.voice.apple.u1.a1"); vi.unstubAllGlobals(); startVoice(); });
  const { sent } = await open(true);
  await highlight();
  const tray = await found<HTMLElement>(".today-tray");
  const say = (transcript: string, isFinal: boolean) => session.onresult({ results: [{ isFinal, 0: { transcript } }] });
  fireEvent.click(await vi.waitFor(() => button(tray, "Speak") ?? Promise.reject(new Error("no microphone"))));
  session.onstart();
  say("the posters", false);
  expect(lines(tray)).toHaveLength(0);
  fireEvent.click(button(tray, "Send"));
  say("are the posters ready?", true);
  session.onend();
  await vi.waitFor(() => expect(lines(tray)).toHaveLength(1));
  await wait();
  expect(sent()).toEqual([]);
  expect(tray.querySelector("textarea")!.value).toBe("are the posters ready?");
  fireEvent.click(button(tray, "Send"));
  await vi.waitFor(() => expect(sent()).toHaveLength(1));
  expect(sent()[0].selection).toBe(WORDS);
});

// Each opens the search field and returns it.
const searchFields = {
  "the header's field": () => found<HTMLInputElement>(".app-head .head-search input"),
  "the field on a narrow window": async () => {
    fireEvent.click(await found<HTMLElement>(".mobile-bar .search-open"));
    return found<HTMLInputElement>(".head-search.phone input");
  }
};
describe.each(Object.keys(searchFields) as (keyof typeof searchFields)[])("Ctrl+J in %s with results above the row that asks the AI", (name) => {
  const press = (field: HTMLElement, key: string) => fireEvent.keyDown(field, key === "Enter" ? { key } : { key: "j", ctrlKey: true });
  async function typed(encrypted: boolean) {
    if (name.includes("narrow window")) narrowWindow();
    const { sent } = await open(encrypted);
    const field = await searchFields[name]();
    return { sent, field };
  }

  it.each(["Enter", "Ctrl+J"])("goes to that row first, and %s then sends the highlighted text", async (key) => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = function () { scrolled(this); };
    onTestFinished(() => { delete (Element.prototype as Partial<Element>).scrollIntoView; });
    const { sent, field } = await typed(true);
    const at = await searched(field, "settings");
    await vi.waitFor(() => expect(lines(at)).toHaveLength(1));
    const chosen = () => within(at).getByRole("option", { selected: true });
    expect(chosen().textContent).not.toContain("Ask AI");
    press(field, "Ctrl+J");
    expect(chosen().textContent).toContain("Ask AI about “settings”");
    expect(scrolled).toHaveBeenLastCalledWith(chosen());
    await wait();
    expect(sent()).toEqual([]);
    press(field, key);
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].selection).toBe(WORDS);
  });

  it("sends at once with nothing highlighted", async () => {
    const { sent, field } = await typed(true);
    field.focus();
    type(field, "settings");
    await wait();
    press(field, "Ctrl+J");
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).not.toHaveProperty("selection");
  });
});

it.each(["pill", "card", "whole conversation", "Today's composer in ask mode"] as const)("describes the field with the line: %s", async (name) => {
  await openFor(name, true);
  const { at } = await surfaces[name]();
  await vi.waitFor(() => expect(lines(at)).toHaveLength(1));
  const field = at.querySelector("textarea")!;
  expect(document.getElementById(field.getAttribute("aria-describedby") ?? "")?.textContent).toBe(LINE);
});

it("shows the line in search only on the row that asks the AI, and Enter on another row sends nothing", async () => {
  const { sent } = await open(true);
  const field = await found<HTMLInputElement>(".app-head .head-search input");
  const at = await searched(field, "settings");
  await vi.waitFor(() => expect(lines(at)).toHaveLength(1));
  expect(within(at).getAllByRole("option").filter((row) => lines(row).length).map((row) => row.querySelector(".label")!.textContent)).toEqual(["Ask AI about “settings”"]);
  expect(within(at).getByRole("option", { selected: true }).textContent).not.toContain("Ask AI");
  fireEvent.keyDown(field, { key: "Enter" });
  await vi.waitFor(() => expect(location.hash).toContain("settings"));
  expect(sent()).toEqual([]);
});

it("shows the line before the AI settings have come, and a question sent then takes the text", async () => {
  // The opt-in is for another host, so only the settings tell that it doesn't count.
  agree("api.openai.com");
  let answer = () => {};
  let held: Promise<void> | undefined;
  const { sent } = await open(true, { via: async (path, go) => { if (path === "/ai/settings") await held; return go(); } });
  held = new Promise((r) => { answer = r; });
  const { at, ask } = await surfaces.pill();
  expect(lines(at)).toHaveLength(1);
  ask();
  await vi.waitFor(() => expect(sent()).toHaveLength(1));
  expect(sent()[0].selection).toBe(WORDS);
  answer();
});

// The line was missing because of the opt-in, so the text may go only while
// that opt-in lasts.
describe.each([
  ["the opt-in ended since", true, undefined],
  ["the line had been shown", false, WORDS]
])("asks later without asking the person again when %s", (_, agreed, selection) => {
  it("from the queue", async () => {
    if (agreed) agree();
    let answer = () => {};
    const held = new Promise<void>((r) => { answer = r; });
    const { sent } = await open(true, { via: async (path, go) => { if (path === "/ai/runs/r1") await held; return go(); } });
    send(await pillField(), "what is on today?");
    const card = await found<HTMLElement>(".ai-card");
    await highlight();
    const field = card.querySelector("textarea")!;
    type(field, "is this doable?");
    await vi.waitFor(() => expect(lines(card)).toHaveLength(agreed ? 0 : 1));
    fireEvent.keyDown(field, { key: "Enter" });
    await vi.waitFor(() => expect(card.textContent).toContain("Queued"));
    await wait();
    localStorage.removeItem(CONSENT);
    answer();
    await vi.waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1].selection).toBe(selection);
  });

  it("from Try again", async () => {
    if (agreed) agree();
    const { sent } = await open(true, { via: async (path, go) => {
      const answer = await go();
      return path === "/ai/runs/r1" ? new Response(JSON.stringify({ ...(await answer.json()), status: "failed", error: "Too busy." })) : answer;
    } });
    await highlight();
    const field = await pillField();
    type(field, "is this doable?");
    await vi.waitFor(() => expect(lines(field.closest<HTMLElement>(".ai-pill-ask")!)).toHaveLength(agreed ? 0 : 1));
    fireEvent.keyDown(field, { key: "Enter" });
    const card = await found<HTMLElement>(".ai-card");
    await vi.waitFor(() => expect(button(card, "Try again")).toBeTruthy());
    expect(sent()[0].selection).toBe(WORDS);
    await wait();
    localStorage.removeItem(CONSENT);
    fireEvent.click(button(card, "Try again"));
    await vi.waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1].selection).toBe(selection);
  });
});

it("holds Try again on a run from history for its highlighted text, and sends it the next time as a retry of that run", async () => {
  agree();
  const failed = { id: "old1", conversation_id: "old1", prompt: "is this doable?", reply: "", status: "failed", error: "Too busy.", question: null, created_at: "2026-11-01T00:00:00Z", actions: [] };
  const { store, asked, provider } = await open(true, {
    via: async (path, go) => (path === "/ai/runs/old1/conversation" ? new Response(JSON.stringify([failed])) : go())
  });
  await openedInFull(await answered());
  await store.ai.resumeChat("old1");
  await vi.waitFor(() => expect(button(document, "Try again")).toBeTruthy());
  const chat = await found<HTMLElement>(".ai-chat");
  await highlight();
  await wait();
  expect(lines(chat)).toHaveLength(0);
  provider.endpoint = "https://api.openai.com";
  fireEvent.click(button(chat, "Try again"));
  await vi.waitFor(() => expect(lines(chat)).toHaveLength(1));
  await wait();
  expect(asked()).toHaveLength(1);
  fireEvent.click(button(chat, "Try again"));
  await vi.waitFor(() => expect(asked()).toHaveLength(2));
  expect(asked()[1]).toMatchObject({ prompt: "is this doable?", retries: "old1", context: { selection: WORDS } });
});

it("sends a question that waited behind one held for its highlighted text", async () => {
  agree("api.openai.com");
  let answer = () => {};
  let held: Promise<void> | undefined;
  const { sent, store } = await open(true, { via: async (path, go) => { if (path === "/ai/settings") await held; return go(); } });
  held = new Promise((r) => { answer = r; });
  const first = store.ai.ask("is this doable?", { selection: WORDS });
  const second = store.ai.ask("what is on today?", {});
  await wait();
  answer();
  expect(await Promise.all([first, second])).toEqual([false, true]);
  await vi.waitFor(() => expect(sent()).toHaveLength(1));
  expect(sent()[0]).not.toHaveProperty("selection");
});

// Drops the crosshair on the paragraph, which opens a card about its text.
async function picked() {
  document.elementsFromPoint = vi.fn(() => [paragraph()]) as unknown as typeof document.elementsFromPoint;
  const knob = await found(".ai-pill-ask .ai-knob");
  fireEvent.pointerDown(knob, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
  fireEvent.pointerMove(knob, { pointerId: 1, clientX: 300, clientY: 200 });
  fireEvent.pointerUp(knob, { pointerId: 1, clientX: 300, clientY: 200 });
  return found<HTMLElement>(".ai-card");
}

// Asks from the card, then shows its whole conversation.
async function askedInFull(card: HTMLElement) {
  send(card.querySelector("textarea")!, "is this doable?");
  return openedInFull(card);
}

describe("a conversation about encrypted text picked with the crosshair", () => {
  it("sends only the text the person highlighted, and says so", async () => {
    const { sent } = await open(true);
    const card = await picked();
    await vi.waitFor(() => expect(card.textContent).toContain("Encrypted. The text isn't sent."));
    expect(card.textContent).not.toContain(LINE);
    paragraph().insertAdjacentHTML("afterend", `<p id="other">The printer is booked.</p>`);
    await highlight(document.getElementById("other")!);
    card.querySelector("textarea")!.focus();
    await vi.waitFor(() => expect(card.textContent).toContain(LINE));
    send(card.querySelector("textarea")!, "is this doable?");
    await vi.waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].selection).toBe("The printer is booked.");
    const chat = await openedInFull(card);
    await vi.waitFor(() => expect(chat.textContent).toContain(LINE));
    expect(chat.textContent).toContain("Selection:");
  });

  it("keeps focus on Send text too while the store changes", async () => {
    const { store } = await open(true);
    const chat = await askedInFull(await picked());
    const allow = await vi.waitFor(() => button(chat,"Send text too") ?? Promise.reject(new Error("no button")));
    allow.focus();
    store.changed();
    await wait();
    expect(document.activeElement).toBe(allow);
  });

  it("lists the text as sent only once the AI settings can be read", async () => {
    agree();
    let down = true;
    await open(true, { via: (path, go) => (down && path === "/ai/settings" ? Promise.reject(new TypeError("offline")) : go()) });
    const card = await picked();
    await vi.waitFor(() => expect(card.textContent).toContain("Encrypted. The text isn't sent."));
    const chat = await askedInFull(card);
    await vi.waitFor(() => expect(chat.textContent).toContain("Encrypted. The text isn't sent."));
    expect(chat.textContent).not.toContain("Selection:");
    down = false;
    await vi.waitFor(() => {
      expect(chat.textContent).toContain("Selection:");
      expect(chat.textContent).not.toContain("Encrypted.");
    }, { timeout: 8000 });
  });
});

it("says nothing once the selection's chip is switched off", async () => {
  const { sent } = await open(true);
  const { at, ask } = await surfaces["whole conversation"]();
  await vi.waitFor(() => expect(at.textContent).toContain(LINE));
  fireEvent.click([...at.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Selection:"))!);
  expect(at.textContent).not.toContain(LINE);
  ask();
  await vi.waitFor(() => expect(sent()).toHaveLength(2));
  expect(sent()[1]).not.toHaveProperty("selection");
});

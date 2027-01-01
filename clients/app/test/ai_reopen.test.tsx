// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, onTestFinished, vi } from "vitest";
import { render, cleanup, fireEvent, within } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { App } from "../src/app";
import { setAskMode } from "../src/ask_mode";
import { refreshNeeds, remoteQuestions } from "../src/needs";
import { replyInTray } from "../src/unsent_replies";
import { keysFor } from "../src/collection_keys";
import { preload } from "./preload";
import { narrowWindow } from "./screen_media";
// The app loads its screens with a dynamic import.
beforeAll(() => preload("screens/today", "screens/views", "screens/calendar", "screens/pages", "screens/ai_anchored", "device_loop", "screens/needs_you"));

vi.mock("../src/platform.js", async (original) => ({ ...(await original<object>()), openExternal: vi.fn(), localFs: () => null }));
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
globalThis.PointerEvent ??= class extends MouseEvent {
  pointerId: number;
  constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 0; }
} as unknown as typeof PointerEvent;

const { elementsFromPoint } = document;
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const found = (selector: string) => vi.waitFor(() => document.querySelector<HTMLElement>(selector) ?? Promise.reject(new Error(`no ${selector}`)));
const card = () => document.querySelector<HTMLElement>(".ai-card");
const row = (id = "t1") => document.querySelector<HTMLElement>(`.content [data-ref="task:${id}"]`)!;

interface Run { id: string; conversation_id: string; answers?: string; sent_id?: string; prompt: string; reply: string | null; status: string; error: string | null; question: null | { text: string; options: string[] }; actions: unknown[]; created_at: string; device_loop?: unknown }

// A server whose runs the test ends itself. It outlives a reload, as do the
// browser's localStorage and the tab's sessionStorage.
function world({ data = {}, device = false }: { data?: Record<string, unknown>; device?: boolean } = {}) {
  const server = fakeServer({ aiEnabled: true, ...data });
  const ai = fakeAi(server, []);
  const runs: Run[] = [];
  const asked: Record<string, any>[] = [];
  // `lose`: what becomes of the answer to a message that the server took.
  const it = { server, runs, asked, offline: false, refuse: null as null | (() => Response | Promise<Response>), lose: null as null | (() => Promise<Response>), other: null as null | typeof fetch, persisted: memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), session: memoryStorage(), store: null as unknown as Store };
  const fetch = async (url: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    if (it.other && new Headers(init.headers).get("X-Aquamarine-Account") === "a2") return it.other(url, init);
    const path = new URL(String(url)).pathname.replace(/^\/api\/v1/, "");
    const body = init.body && typeof init.body === "string" ? JSON.parse(init.body) : null;
    if (path === "/ai/runs" && init.method === "POST") {
      const refused = await it.refuse?.();
      if (refused) return refused;
      // As `already_sent` in routes/ai/runs.rs.
      const twin = body.context?.sent_id && runs.find((r) => r.conversation_id === body.conversation_id && r.sent_id === body.context.sent_id);
      if (twin) return json(twin);
      asked.push(body);
      const id = `r${runs.length + 1}`;
      const run: Run = { id, conversation_id: body.conversation_id ?? id, prompt: body.prompt, reply: null, status: "running", error: null, question: null, actions: [], created_at: "2026-12-25T00:00:00Z", answers: body.context?.answers, sent_id: body.context?.sent_id };
      runs.push(run);
      if (it.lose) return it.lose();
      return json(device ? { ...run, device_loop: { run_id: id, instructions: body.prompt, system_prompt: "", provider_id: "p1", tools: [] } } : run, 202);
    }
    const [, id, rest] = path.match(/^\/ai\/runs\/(r\d+)(?:\/(\w+))?$/) ?? [];
    if (id) {
      if (it.offline) throw new TypeError("Failed to fetch");
      const run = runs.find((r) => r.id === id);
      if (rest === "conversation") {
        const all = runs.filter((r) => r.conversation_id === id);
        // Pages of 30, as routes/ai/runs.rs answers them.
        const before = new URL(String(url)).searchParams.get("before");
        const until = before ? all.findIndex((r) => r.id === before) : all.length;
        const from = Math.max(0, until - 30);
        const page = all.slice(from, until).map((r, i) => (i === 0 && from ? { ...r, earlier: from } : r));
        return all.length ? json(page) : json({ error: "not found" }, 404);
      }
      if (rest === "finish" && run) Object.assign(run, { reply: body.reply, status: body.failed ? "failed" : "done", error: body.error });
      return run ? json(run) : json({ error: "not found" }, 404);
    }
    // The model on this device never answers.
    if (String(url).startsWith("http://localhost:11434/")) return new Promise<Response>(() => {});
    return ai.fetch(url, init);
  };
  const load = async (route = "inbox") => {
    location.hash = `#/${route}`;
    it.store = new Store(it.persisted, { fetch, session: it.session });
    render(() => <App store={it.store} />);
    await it.store.refresh();
    await found(".app");
    await wait();
  };
  // The page goes away without running any clean-up, so what the tab kept is
  // read first.
  const reload = async (route = "inbox") => {
    const kept = it.session.getItem("ai_cards");
    leave();
    it.session = memoryStorage(kept == null ? {} : { ai_cards: kept });
    await load(route);
  };
  const leave = () => {
    it.store.stop();
    cleanup();
    setAskMode(false);
    document.body.replaceChildren();
  };
  const finish = (id: string, reply: string, question: Run["question"] = null) => Object.assign(runs.find((r) => r.id === id)!, { status: "done", reply, question });
  return Object.assign(it, { load, reload, finish });
}

function type(input: HTMLTextAreaElement, text: string) {
  fireEvent.input(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Enter" });
}

async function askAbout(task: HTMLElement, text: string) {
  await found(".ai-pill-ask");
  fireEvent.focusIn(task);
  fireEvent.keyDown(document.querySelector(".ai-pill-ask .ai-knob")!, { key: "Enter" });
  type((await found(".ai-card")).querySelector("textarea")!, text);
  await vi.waitFor(() => expect(card()!.querySelector(".ai-prompt")?.textContent).toBe(text));
}

const WILL_BE_SENT = "The selected text will be sent to your AI model.";
function encrypt(store: Store) {
  const keys = keysFor(store);
  keys.ready = async () => {};
  keys.encrypted = () => true;
}
// Text selected while an AI field has focus, or before the first press in a
// pane, doesn't count (screen_context.ts).
async function highlight(el: Element) {
  fireEvent.pointerDown(el);
  (document.activeElement as HTMLElement | null)?.blur();
  document.getSelection()!.selectAllChildren(el);
  document.dispatchEvent(new Event("selectionchange"));
  await wait();
}

const note = [{ id: "n1", title: "Call", body: "Notes from today.\n\nTheo wants posters", tags: [], links: [], updated_at: "2026-11-01T10:00:00Z" }];

// Drags the crosshair onto a paragraph of the note.
async function askAboutParagraph(text: string) {
  const knob = await found(".ai-pill-ask .ai-knob");
  const paragraph = await vi.waitFor(() => [...document.querySelectorAll(".prose p")].find((p) => p.textContent === text) ?? Promise.reject(new Error("no paragraph")));
  document.elementsFromPoint = () => [paragraph];
  fireEvent.pointerDown(knob, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
  fireEvent.pointerMove(knob, { pointerId: 1, clientX: 300, clientY: 200 });
  fireEvent.pointerUp(knob, { pointerId: 1, clientX: 300, clientY: 200 });
  type((await found(".ai-card")).querySelector("textarea")!, "is that doable?");
  await vi.waitFor(() => expect(card()!.querySelector(".ai-prompt")?.textContent).toBe("is that doable?"));
}

let open: ReturnType<typeof world> | null = null;
const start = (options?: Parameters<typeof world>[0]) => (open = world(options));

afterEach(() => {
  open?.store.stop();
  open = null;
  cleanup();
  setAskMode(false);
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "locks");
  document.elementsFromPoint = elementsFromPoint;
  document.body.replaceChildren();
  location.hash = "";
});

describe("open answers after a reload, on a wide window", () => {
  it("shows the card about the same task again and goes on with its reply", async () => {
    const w = start();
    await w.load();
    await askAbout(row(), "split it up");
    w.runs[0].reply = "First,";
    await w.reload();

    const again = await found(".ai-card");
    expect(again.querySelector(".ctx")!.textContent).toContain("Buy milk");
    expect(again.querySelector(".ai-prompt")!.textContent).toBe("split it up");
    await vi.waitFor(() => expect(again.textContent).toContain("First,"));
    expect(again.querySelector(".ai-busy")).not.toBeNull();
    expect(again.contains(document.activeElement)).toBe(false);

    w.finish("r1", "First, buy a carton.");
    await vi.waitFor(() => expect(again.textContent).toContain("First, buy a carton."));
    expect(again.querySelector(".ai-busy")).toBeNull();

    type(again.querySelector("textarea")!, "and then");
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    expect(w.asked[1]).toMatchObject({ conversation_id: "r1", context: { task_ids: ["t1"] } });
  });

  it("keeps a closed card closed, and drops one whose conversation was deleted", async () => {
    const w = start({ data: { tasks: [{ id: "t1", title: "Buy milk", status: "inbox", position: 1, tags: [] }, { id: "t2", title: "Call Sam", status: "inbox", position: 2, tags: [] }] } });
    await w.load();
    await askAbout(row(), "split it up");
    w.finish("r1", "Buy a carton.");
    await vi.waitFor(() => expect(card()!.textContent).toContain("Buy a carton."));
    fireEvent.keyDown(card()!.querySelector("textarea")!, { key: "Escape" });
    await vi.waitFor(() => expect(card()).toBeNull());
    await askAbout(row("t2"), "when");
    w.finish("r2", "Today.");
    await w.reload();
    await vi.waitFor(() => expect(card()?.textContent).toContain("Today."));
    expect(document.querySelectorAll(".ai-card")).toHaveLength(1);

    w.runs.length = 0;
    await w.reload();
    await wait(100);
    expect(card()).toBeNull();
    expect(w.session.getItem("ai_cards")).toBeNull();
  });

  it("shows the card without its task when the task is gone", async () => {
    const w = start();
    await w.load();
    await askAbout(row(), "split it up");
    w.finish("r1", "Buy a carton.");
    w.server.state.tasks.length = 0;
    await w.reload();
    await vi.waitFor(() => expect(card()?.textContent).toContain("Buy a carton."));
  });

  it("keeps a card that couldn't be fetched, and shows it at the next sync that can", async () => {
    const w = start();
    await w.load();
    await askAbout(row(), "split it up");
    w.finish("r1", "Buy a carton.");
    w.offline = true;
    await w.reload();
    await wait(100);
    expect(card()).toBeNull();
    w.offline = false;
    await w.store.refresh();
    await vi.waitFor(() => expect(card()?.textContent).toContain("Buy a carton."));
  });

  it("keeps ids and no words, and its next message about an encrypted note goes without the selected text", async () => {
    const w = start();
    await w.load();
    const thread = w.store.ai.branch({ context: { screen: "notes", page_ids: ["p1"], days: ["2026-12-24"], selection: "secret plan" }, label: "secret plan", anchor: '[data-ref="page:p1"]', route: "search/secret plan", noteText: true });
    // The person took the selected text off this message.
    await w.store.ai.ask("what about the secret plan", {}, thread.id, new Set(["selection"]));
    const kept = w.session.getItem("ai_cards")!;
    expect(kept).toContain("p1");
    expect(kept).not.toMatch(/secret|2026-12-24/);
    w.finish("r1", "Start on Monday.");
    await w.reload();
    const again = await found(".ai-card");
    encrypt(w.store);
    const input = again.querySelector("textarea")!;
    type(input, "and then");
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    expect(w.asked[1].context).toMatchObject({ page_ids: ["p1"] });
    expect(w.asked[1].context).not.toHaveProperty("selection");
    w.finish("r2", "Ask Theo.");
    await vi.waitFor(() => expect(again.textContent).toContain("Ask Theo."));

    // Text highlighted now goes, and the card says so first.
    await highlight(row());
    expect(within(again).queryByText(WILL_BE_SENT)).toBeNull();
    fireEvent.input(input, { target: { value: "and this" } });
    await within(again).findByText(WILL_BE_SENT);
    fireEvent.keyDown(input, { key: "Enter" });
    await vi.waitFor(() => expect(w.asked).toHaveLength(3));
    expect(w.asked[2].context.selection).toContain("Buy milk");
  });

  it("shows nothing after a sign-out, or to another person", async () => {
    const w = start();
    await w.load();
    await askAbout(row(), "split it up");
    const kept = w.session.getItem("ai_cards");
    expect(kept).not.toBeNull();
    w.server.me.user.id = "u2";
    await w.reload();
    await wait(100);
    expect(card()).toBeNull();

    w.session.setItem("ai_cards", kept!);
    await w.store.signOut();
    expect(w.session.getItem("ai_cards")).toBeNull();
  });
});

describe("a reply this device's model was writing", () => {
  const device = { device: true, data: { providerKey: { kind: "openai", base_url: "http://localhost:11434/v1", model: "llama3.1", api_key: null } } };

  it("says that it stopped, and Try again asks once more", async () => {
    const w = start(device);
    await w.load();
    await askAbout(row(), "split it up");
    await w.reload();
    await vi.waitFor(() => expect(card()?.querySelector(".ai-error")?.textContent).toContain("The answer stopped because the app was reloaded."));
    expect(w.asked).toHaveLength(1);
    // It asks with what the first message went with, not with text highlighted now.
    encrypt(w.store);
    await highlight(row());
    await wait(100);
    expect(within(card()!).queryByText(WILL_BE_SENT)).toBeNull();
    fireEvent.click([...card()!.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Try again")!);
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    expect(w.asked[1]).toMatchObject({ prompt: "split it up", context: { task_ids: ["t1"] } });
    expect(w.asked[1].context).not.toHaveProperty("selection");
  });

  it("offers no Try again for a question about a paragraph, whose text the tab didn't keep", async () => {
    const w = start({ ...device, data: { ...device.data, pages: note } });
    await w.load("page/n1");
    await askAboutParagraph("Theo wants posters");
    expect(w.asked[0].context.selection).toBe("Theo wants posters");
    await w.reload("page/n1");
    await vi.waitFor(() => expect(card()?.querySelector(".ai-error")?.textContent).toContain("The answer stopped because the app was reloaded."));
    expect([...card()!.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("Try again");
  });

  it("leaves a reply that another tab is writing", async () => {
    const w = start(device);
    await w.load();
    await askAbout(row(), "split it up");
    // Another tab holds the run's lock. jsdom has no Web Locks.
    const locks = {
      request: async (name: string, options: { ifAvailable?: boolean }, run: (lock: unknown) => unknown) => run(options.ifAvailable && name.includes("run:r1") ? null : {}),
      query: async () => ({ held: [] })
    };
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    await w.reload();
    await found(".ai-card .ai-busy");
    await wait(100);
    expect(w.runs[0].status).toBe("running");
  });
});

describe("an open answer after a reload, on a narrow window", () => {
  const box = () => document.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
  const ask = async (text: string) => {
    fireEvent.focusIn(row());
    fireEvent.keyDown(document.activeElement || document, { key: "j", ctrlKey: true });
    await found(".today-tray textarea");
    type(box(), text);
    await vi.waitFor(() => expect(document.querySelector(".ai-answer .ai-prompt")?.textContent).toBe(text));
  };

  it("shows above the write box again without opening the keyboard, and stays away once closed", async () => {
    narrowWindow();
    const w = start();
    await w.load();
    await ask("split it up");
    w.finish("r1", "Buy a carton.");
    await w.reload();
    await vi.waitFor(() => expect(document.querySelector(".ai-answer")?.textContent).toContain("Buy a carton."));
    expect(document.activeElement).not.toBe(box());

    fireEvent.keyDown(document.querySelector(".ai-answer")!, { key: "Escape" });
    await vi.waitFor(() => expect(document.querySelector(".ai-answer")).toBeNull());
    await w.reload();
    await wait(100);
    expect(document.querySelector(".ai-answer")).toBeNull();
  });
});

describe("Today's write box", () => {
  const box = () => document.querySelector<HTMLTextAreaElement>(".today-tray .composer textarea")!;
  const answer = () => document.querySelector<HTMLElement>(".today-tray > .ai-answer");
  const labelled = (name: string, root: ParentNode = document.querySelector(".today-tray")!) =>
    [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name);
  const press = async (name: string, root?: () => ParentNode) => fireEvent.click(await vi.waitFor(() => labelled(name, root?.()) ?? Promise.reject(new Error(`no ${name}`))));
  const day = () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 3, 10) });
    return { today: "2026-11-03", preferences: { timezone: "UTC" } };
  };
  const said = (w: ReturnType<typeof world>) => w.asked.map((a) => [a.prompt, a.conversation_id]);

  it.each([["wide", false], ["narrow", true]])("keeps one conversation above it on a %s window, also after a reload, until it is closed", async (_, narrow) => {
    if (narrow) narrowWindow();
    const w = start();
    await w.load("today");
    if (!narrow) await found(".ai-pill-ask");
    await press("Ask AI");
    type(box(), "plan my day");
    await vi.waitFor(() => expect(answer()?.querySelector(".ai-prompt")?.textContent).toBe("plan my day"));
    expect(card()).toBeNull();
    w.finish("r1", "Which part?");
    await vi.waitFor(() => expect(answer()!.textContent).toContain("Which part?"));
    expect(box().placeholder).toBe("Reply");
    type(box(), "Morning, I think");
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    w.finish("r2", "Noted.");

    await w.reload("today");
    await vi.waitFor(() => expect(answer()?.textContent).toContain("Noted."));
    expect(card()).toBeNull();
    type(box(), "and lunch?");
    await vi.waitFor(() => expect(said(w)).toEqual([["plan my day", undefined], ["Morning, I think", "r1"], ["and lunch?", "r1"]]));
    w.finish("r3", "At noon.");
    await vi.waitFor(() => expect(answer()!.textContent).toContain("At noon."));

    // Closing it gives the box back to the note.
    await press("Close", () => answer()!);
    await vi.waitFor(() => expect(answer()).toBeNull());
    expect(card()).toBeNull();
    expect(box().placeholder).toBe("Add to today's note");
    expect(document.activeElement).toBe(box());
    await press("Ask AI");
    type(box(), "plan tomorrow");
    await vi.waitFor(() => expect(said(w)[3]).toEqual(["plan tomorrow", undefined]));

    w.finish("r4", "Sure.");
    await vi.waitFor(() => expect(answer()!.textContent).toContain("Sure."));
    await press("New conversation", () => answer()!);
    await vi.waitFor(() => expect(box().placeholder).toBe("Ask AI"));
    type(box(), "plan the week");
    await vi.waitFor(() => expect(said(w)[4]).toEqual(["plan the week", undefined]));
    vi.unstubAllGlobals();
  });

  it("goes on with an open question of an entry, sends nothing for Other, and takes the conversation up after a reload", async () => {
    const w = start({ data: day() });
    await w.load("today");
    await found(".ai-pill-ask");
    type(box(), "had tea with Sam.");
    await vi.waitFor(() => expect(w.asked).toHaveLength(1));
    w.finish("r1", "Which tea?", { text: "Which tea?", options: ["Sencha", "Assam"] });
    const entry = () => document.querySelector<HTMLElement>(".tray-log > .tray-entry")!;
    // Nothing else shows the question, so the entry has its answers.
    await vi.waitFor(() => expect(labelled("Sencha", entry())).toBeDefined());
    fireEvent.click(labelled("Other", entry())!);
    await vi.waitFor(() => expect(box().placeholder).toBe("Reply to AI"));
    expect(document.activeElement).toBe(box());
    expect(w.asked).toHaveLength(1);
    type(box(), "Oolong, I think");
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    expect(w.asked[1]).toMatchObject({ prompt: "Oolong, I think", conversation_id: "r1", context: { capture: true } });
    w.finish("r2", "Nice.");
    // The answer belongs to its entry, not to the end of the note.
    await vi.waitFor(() => expect(entry().querySelector(".tray-reply")?.textContent).toContain("Oolong, I thinkNice."));
    expect(document.querySelectorAll(".tray-reply")).toHaveLength(1);
    expect(box().placeholder).toBe("Add to today's note");
    await w.store.flush();
    expect(w.server.state.pages.map((p: { body: string }) => p.body).join()).not.toContain("Oolong");

    await w.reload("today");
    await vi.waitFor(() => expect(entry()?.querySelector(".tray-ai-toggle")).not.toBeNull());
    fireEvent.click(entry().querySelector(".tray-ai-toggle")!);
    await vi.waitFor(() => expect(entry().querySelector(".tray-reply")?.textContent).toContain("Oolong, I thinkNice."));
    fireEvent.click(labelled("Reply", entry())!);
    type(box(), "and Assam");
    await vi.waitFor(() => expect(w.asked).toHaveLength(3));
    expect(w.asked[2]).toMatchObject({ prompt: "and Assam", conversation_id: "r1" });
  });

  const entry = (n = 0) => document.querySelectorAll<HTMLElement>(".tray-log > .tray-entry")[n];
  // What the box replies to, and why words weren't sent.
  const strip = () => {
    const parts = document.querySelectorAll(".today-tray :is(.composer-context, .tray-to)");
    return parts.length ? { textContent: [...parts].map((el) => el.textContent).join(" ") } : null;
  };
  // An entry the AI answered with a question.
  const teaAsked = async (w: ReturnType<typeof world>) => {
    await w.load("today");
    await found(".ai-pill-ask");
    type(box(), "had tea with Sam.");
    await vi.waitFor(() => expect(w.asked).toHaveLength(1));
    w.finish("r1", "Which tea?", { text: "Which tea?", options: ["Sencha", "Assam"] });
    await vi.waitFor(() => expect(labelled("Sencha", entry())).toBeDefined());
    await w.store.flush();
  };
  const reply = async (n: number, text: string) => {
    if (!labelled("Reply", entry(n)) && !labelled("Other", entry(n))) fireEvent.click(entry(n).querySelector(".tray-ai-toggle")!);
    fireEvent.click(await vi.waitFor(() => labelled("Other", entry(n)) ?? labelled("Reply", entry(n)) ?? Promise.reject(new Error("no Reply"))));
    await vi.waitFor(() => expect(strip()).not.toBeNull());
    type(box(), text);
  };
  const refusing = (status: number, error: string) => () => json({ error }, status);

  it.each<[string, (w: ReturnType<typeof world>) => void, string, (w: ReturnType<typeof world>) => void]>([
    ["offline", (w) => { w.store.offline = true; }, "You're offline.", () => {}],
    ["with no answer from the server", (w) => { w.refuse = () => { throw new TypeError("Failed to fetch"); }; }, "Not sent:", (w) => { w.refuse = null; }],
    ["after AI was turned off on another device", (w) => { w.refuse = refusing(403, "AI features are off."); }, "AI features are off.", (w) => { w.refuse = null; }],
    ["after AI was turned off here", (w) => { w.store.me!.user.ai_enabled = false; w.server.me.user.ai_enabled = false; }, "Use AI is off", (w) => { w.server.me.user.ai_enabled = true; }],
    ["while the last answer is being written", (w) => { w.refuse = refusing(409, "The last answer is still being written."); }, "still being written", (w) => { w.refuse = null; }],
    ["before the consent for encrypted notes", (w) => { encrypt(w.store); vi.spyOn(w.store.api, "aiSettings").mockResolvedValue({ ai_enabled: true, servers: [], providers: [{ id: "p1", name: "Claude", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true }] } as never); vi.spyOn(keysFor(w.store), "seal").mockImplementation(async (_e, _c, _id, data) => ({ ciphertext: btoa(JSON.stringify(data)), key_version: 1 }) as never); }, "Choose Allow in Today", () => {}]
  ])("keeps a reply sent %s in the box, also after a reload, and leaves its question open", async (name, before, why, after) => {
    const w = start({ data: day() });
    await teaAsked(w);
    before(w);
    const question = { text: "Which tea?", options: ["Sencha", "Assam"] };
    w.server.state.needs.push({ kind: "question", id: "r1", at: new Date().toISOString(), workflow_name: null, capture: true, question, conversation_id: "r1" });
    await refreshNeeds(w.store);
    replyInTray(w.store, w.runs[0], "Which tea?");
    await vi.waitFor(() => expect(strip()).not.toBeNull());
    type(box(), "Oolong, I think");
    await vi.waitFor(() => expect(strip()?.textContent).toContain(why));
    expect(box().value).toBe("Oolong, I think");
    expect(entry().textContent).not.toContain("Oolong");
    expect(remoteQuestions(w.store).map((q) => q.id)).toEqual(["r1"]);
    expect(w.asked).toHaveLength(1);
    // A reply never goes to the note.
    expect(w.server.state.pages.map((p: { body: string }) => p.body).join()).not.toContain("Oolong");
    // Edited since.
    fireEvent.input(box(), { target: { value: "Oolong, I think so" } });
    await wait(50);
    // The words are sealed, and only a device with the key reads them.
    if (name.includes("encrypted")) return expect([...Array(w.persisted.length).keys()].map((i) => w.persisted.getItem(w.persisted.key(i)!)).join()).not.toContain("Oolong");

    after(w);
    await w.reload("today");
    await vi.waitFor(() => expect(box()?.value).toBe("Oolong, I think so"));
    expect(strip()?.textContent).toContain("Which tea?");
    expect(strip()?.textContent).toContain(why);
    fireEvent.keyDown(box(), { key: "Enter" });
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    expect(w.asked[1]).toMatchObject({ prompt: "Oolong, I think so", conversation_id: "r1", context: { answers: "r1" } });
    await vi.waitFor(() => expect(strip()).toBeNull());
    expect(remoteQuestions(w.store)).toEqual([]);
    w.finish("r2", "Nice.");
    await vi.waitFor(() => expect(entry().querySelector(".tray-reply")?.textContent).toContain("Oolong, I think soNice."));
    await wait(50);
    await w.reload("today");
    await wait(100);
    expect(box().value).toBe("");
    expect(strip()).toBeNull();
  });

  it("keeps the words of a reply the AI could not read, for Reply, also when the app was reloaded meanwhile", async () => {
    const w = start({ data: day() });
    await teaAsked(w);
    await reply(0, "Oolong, I think");
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    await vi.waitFor(() => expect(strip()).toBeNull());
    Object.assign(w.runs[1], { status: "failed", error: "Could not reach Claude." });
    await vi.waitFor(() => expect(entry().querySelector(".tray-reply")?.textContent).toContain("Could not reach Claude."));
    // The question is open again, and the box is the note's.
    fireEvent.click(labelled("Other", entry())!);
    await vi.waitFor(() => expect(box().value).toBe("Oolong, I think"));

    fireEvent.keyDown(box(), { key: "Enter" });
    await vi.waitFor(() => expect(w.asked).toHaveLength(3));
    await vi.waitFor(() => expect(strip()).toBeNull());
    await wait(50);
    Object.assign(w.runs[2], { status: "failed", error: "Could not reach Claude.", prompt: "" });
    await w.reload("today");
    await vi.waitFor(() => expect(labelled("Other", entry())).toBeDefined());
    fireEvent.click(labelled("Other", entry())!);
    await vi.waitFor(() => expect(box().value).toBe("Oolong, I think"));
  });

  const never = () => new Promise<Response>(() => {});
  const lost = async (): Promise<Response> => { throw new TypeError("Failed to fetch"); };
  const underTea = () => entry()?.querySelector(".tray-reply")?.textContent ?? "";
  const unfold = async () => {
    await vi.waitFor(() => expect(entry()?.querySelector(".tray-ai-toggle")).not.toBeNull());
    if (!entry().querySelector(".tray-reply")) fireEvent.click(entry().querySelector(".tray-ai-toggle")!);
  };

  it.each([["running", ""], ["done", ""], ["done", " and its words were cleared"]])("takes a reply whose run is %s as sent when the app was reloaded before the answer came%s", async (status, cleared) => {
    const w = start({ data: day() });
    await teaAsked(w);
    w.lose = never;
    await reply(0, "Oolong, I think");
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    await wait(50);
    if (status === "done") w.finish("r2", "Nice.");
    if (cleared) w.runs[1].prompt = "";
    w.lose = null;
    await w.reload("today");
    await unfold();
    await wait(100);
    if (status === "running") w.finish("r2", "Nice.");
    await vi.waitFor(() => expect(underTea()).toContain(cleared ? "Nice." : "Oolong, I thinkNice."), { timeout: 3000 });
    expect(strip()).toBeNull();
    expect(box().value).toBe("");
    expect(document.querySelector(".today-tray")!.textContent).not.toContain("Not sent");
    fireEvent.click(labelled("Reply", entry())!);
    await vi.waitFor(() => expect(strip()).not.toBeNull());
    expect(box().value).toBe("");
    expect(w.asked).toHaveLength(2);
    // Nothing of it comes back later either.
    await wait(50);
    await w.reload("today");
    await wait(100);
    expect(box().value).toBe("");
  });

  it("gives back the words of a reply whose run failed while the app was closed, and sends them as a new one", async () => {
    const w = start({ data: day() });
    await teaAsked(w);
    w.lose = never;
    await reply(0, "Oolong");
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    await wait(50);
    Object.assign(w.runs[1], { status: "failed", error: "Could not reach Claude." });
    w.lose = null;
    await w.reload("today");
    await vi.waitFor(() => expect(box().value).toBe("Oolong"));
    expect(strip()?.textContent).toContain("Could not reach Claude.");
    expect(strip()?.textContent).not.toContain("Not sent");
    fireEvent.keyDown(box(), { key: "Enter" });
    await vi.waitFor(() => expect(w.asked).toHaveLength(3));
    expect(w.asked[2].context.sent_id).not.toBe(w.asked[1].context.sent_id);
  });

  it("gives back a reply that never reached the server, and sends it with the id it had", async () => {
    const w = start({ data: day() });
    await teaAsked(w);
    const ids: string[] = [];
    const { aiRun } = w.store.api;
    w.store.api.aiRun = function (...sent) { ids.push(sent[1].sent_id!); return aiRun.apply(this, sent); };
    w.refuse = never;
    await reply(0, "Oolong");
    await vi.waitFor(() => expect(ids).toHaveLength(1));
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
    await wait(50);
    w.refuse = null;
    await w.reload("today");
    await vi.waitFor(() => expect(box().value).toBe("Oolong"));
    expect(strip()?.textContent).toContain("Not sent: the app closed before it went out.");
    // Reloaded again: they are still its words.
    await wait(50);
    await w.reload("today");
    await vi.waitFor(() => expect(box().value).toBe("Oolong"));
    fireEvent.keyDown(box(), { key: "Enter" });
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    expect(w.asked[1].context.sent_id).toBe(ids[0]);
    w.finish("r2", "Nice.");
    await vi.waitFor(() => expect(underTea()).toContain("OolongNice."));
  });

  it("gives back a line to a sheet that never reached the server, as a line of the note once the app was reloaded", async () => {
    const w = start({ data: day() });
    await w.load("today");
    await found(".ai-pill-ask");
    type(box(), "plan the plant fair");
    await vi.waitFor(() => expect(w.asked).toHaveLength(1));
    const sheet = { type: "sheet", v: 1, title: "Plant fair", list: { title: "Bring", items: [{ id: "p1", text: "Signs", task: "0b6f3a52-7c1d-4e8a-9f20-000000000001" }] } };
    Object.assign(w.runs[0]!, { blocks: [sheet] });
    w.finish("r1", "");
    await vi.waitFor(() => expect(strip()?.textContent).toBe("Plant fair"), 5000);
    w.refuse = never;
    type(box(), "buy two tables");
    await wait(50);
    w.refuse = null;
    await w.reload("today");
    await vi.waitFor(() => expect(box().value).toBe("buy two tables"), 5000);
    await vi.waitFor(() => expect(document.querySelector(".answer-sheet")).not.toBeNull(), 5000);
    expect(strip()).toBeNull();
    fireEvent.click(labelled("Journal")!);
    fireEvent.keyDown(box(), { key: "Enter" });
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    expect(w.asked[1].context.answers).toBeUndefined();
    await w.store.flush();
    expect(w.server.state.pages.map((p: { body: string }) => p.body).join().match(/buy two tables/g)).toHaveLength(1);
    w.finish("r2", "");
    await w.reload("today");
    await wait(100);
    expect(box().value).toBe("");
  });

  it("goes on with a reply that the server took as the connection was lost", async () => {
    const w = start({ data: day() });
    await teaAsked(w);
    w.lose = lost;
    await reply(0, "Oolong");
    await vi.waitFor(() => expect(strip()).toBeNull());
    expect(box().value).toBe("");
    w.finish("r2", "Nice.");
    await vi.waitFor(() => expect(underTea()).toContain("OolongNice."), { timeout: 3000 });
    expect(document.querySelector("#note")?.textContent ?? "").not.toContain("Not sent");
    expect(w.asked).toHaveLength(2);
  });

  it("picks an answer again after a lost connection without making a second run", async () => {
    const w = start({ data: day() });
    await teaAsked(w);
    w.lose = lost;
    w.offline = true;
    fireEvent.click(labelled("Sencha", entry())!);
    await vi.waitFor(() => expect(document.querySelector("#note")?.textContent).toMatch(/reach/));
    w.lose = null;
    w.offline = false;
    fireEvent.click(await vi.waitFor(() => labelled("Sencha", entry()) ?? Promise.reject(new Error("no Sencha"))));
    w.finish("r2", "Nice.");
    await vi.waitFor(() => expect(underTea()).toContain("SenchaNice."));
    expect(w.runs).toHaveLength(2);
  });

  describe("while the server can't be asked about a reply it took", () => {
    const cut = async (reloaded: boolean) => {
      const w = start({ data: day() });
      await teaAsked(w);
      w.lose = reloaded ? never : lost;
      w.offline = true;
      await reply(0, "Oolong");
      await vi.waitFor(() => expect(w.asked).toHaveLength(2));
      await wait(50);
      if (reloaded) await w.reload("today");
      await vi.waitFor(() => expect(box().value).toBe("Oolong"));
      await vi.waitFor(() => expect(strip()?.textContent).toContain("Not sent:"));
      w.lose = null;
      return w;
    };

    it.each([["sent", false], ["sent before a reload", true]])("shows the words of one %s with the reason, and takes them back once it can be", async (_, reloaded) => {
      const w = await cut(reloaded);
      await w.store.sync();
      expect(box().value).toBe("Oolong");
      w.offline = false;
      w.finish("r2", "Nice.");
      await w.store.sync();
      await vi.waitFor(() => expect(strip()).toBeNull());
      expect(box().value).toBe("");
      await unfold();
      await vi.waitFor(() => expect(underTea()).toContain("OolongNice."));
      expect(w.asked).toHaveLength(2);
    });

    it("makes no second run when they are sent again", async () => {
      const w = await cut(true);
      w.offline = false;
      fireEvent.keyDown(box(), { key: "Enter" });
      await vi.waitFor(() => expect(strip()).toBeNull());
      w.finish("r2", "Nice.");
      await w.store.sync();
      await unfold();
      await vi.waitFor(() => expect(underTea()).toContain("OolongNice."), { timeout: 3000 });
      expect(w.runs).toHaveLength(2);
    });

    it("sends only what was typed after them", async () => {
      const w = await cut(true);
      w.offline = false;
      w.finish("r2", "Nice.");
      type(box(), "Oolong\nand a scone");
      await vi.waitFor(() => expect(w.asked).toHaveLength(3));
      expect(w.asked[2].prompt).toBe("and a scone");
      w.finish("r3", "Yum.");
      await w.store.sync();
      await unfold();
      await vi.waitFor(() => expect(underTea()).toContain("and a sconeYum."), { timeout: 3000 });
      expect(underTea()).toContain("OolongNice.");
      expect(box().value).toBe("");
    });

    it("leaves words that the person changed", async () => {
      const w = await cut(true);
      fireEvent.input(box(), { target: { value: "Oolong or Assam" } });
      w.offline = false;
      await w.store.sync();
      await wait(100);
      expect(box().value).toBe("Oolong or Assam");
      fireEvent.keyDown(box(), { key: "Enter" });
      await vi.waitFor(() => expect(w.asked).toHaveLength(3));
      expect(w.asked[2].context.sent_id).not.toBe(w.asked[1].context.sent_id);
    });
  });

  it("brings back today's unsent words and the AI's answers after another workspace, which shows none of them", async () => {
    const w = start({ data: day() });
    const other = fakeServer({ aiEnabled: true, accountId: "a2", ...day() });
    w.other = other.fetch as typeof fetch;
    for (const s of [w.server, other]) s.me.accounts = [{ id: "a1", name: "Home" }, { id: "a2", name: "Work" }];
    await teaAsked(w);
    fireEvent.click(labelled("Other", entry())!);
    await vi.waitFor(() => expect(strip()).not.toBeNull());
    // Left at once, before the words are on the device.
    fireEvent.input(box(), { target: { value: "words for Kim" } });
    await w.store.switchWorkspace("a2");
    await wait(100);
    const tray = () => document.querySelector(".today-tray")!.textContent;
    expect(box().value).toBe("");
    expect(strip()).toBeNull();
    expect(tray()).not.toMatch(/tea|Sencha|Kim/);
    await w.store.switchWorkspace("a1");
    await vi.waitFor(() => expect(box().value).toBe("words for Kim"));
    expect(strip()?.textContent).toContain("Which tea?");
    await vi.waitFor(() => expect(labelled("Sencha", entry())).toBeDefined());
    // And again, so that it isn't once for each workspace.
    await w.store.switchWorkspace("a2");
    await wait(100);
    expect(tray()).not.toMatch(/tea|Sencha|Kim/);
    await w.store.switchWorkspace("a1");
    await vi.waitFor(() => expect(box().value).toBe("words for Kim"));
    await vi.waitFor(() => expect(labelled("Sencha", entry())).toBeDefined());
  });

  it("shows the AI's answers and Reply on entries of an app opened offline once it is online", async () => {
    const w = start({ data: day() });
    await teaAsked(w);
    w.finish("r1", "Nice.");
    await wait(50);
    w.offline = true;
    await w.reload("today");
    await wait(50);
    expect(entry().querySelector(".tray-ai-toggle")).toBeNull();
    w.offline = false;
    await w.store.sync();
    await unfold();
    expect(underTea()).toContain("Nice.");
    expect(labelled("Reply", entry())).toBeDefined();
  });

  it("sends a reply again to the message it was for, not to the run that failed", async () => {
    const w = start({ data: day() });
    await teaAsked(w);
    type(box(), "met Theo.");
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    w.finish("r2", "Noted.");
    await reply(0, "Oolong");
    await vi.waitFor(() => expect(w.asked).toHaveLength(3));
    Object.assign(w.runs[2], { status: "failed", error: "Could not reach Claude." });
    await vi.waitFor(() => expect(entry().textContent).toContain("Could not reach Claude."));
    fireEvent.click(labelled("Reply", entry())!);
    await vi.waitFor(() => expect(box().value).toBe("Oolong"));
    // The strip names the question, though an entry has passed it.
    expect(strip()?.textContent).toContain("Which tea?");
    fireEvent.keyDown(box(), { key: "Enter" });
    await vi.waitFor(() => expect(w.asked[3]).toMatchObject({ prompt: "Oolong", context: { answers: "r1" } }));
    expect(entry().querySelectorAll(".tray-replied")).toHaveLength(1);
  });

  it("keeps words typed while a reply is being sent, and the draft of each question and of the note apart", async () => {
    const w = start({ data: day() });
    await teaAsked(w);
    let go = () => {};
    const gate = new Promise<void>((resolve) => { go = resolve; });
    w.refuse = () => gate.then(() => json({ error: "The server is busy." }, 503));
    await reply(0, "Oolong");
    await vi.waitFor(() => expect(entry().textContent).toContain("Oolong"));
    fireEvent.input(box(), { target: { value: "with milk" } });
    go();
    await vi.waitFor(() => expect(box().value).toBe("Oolong\nwith milk"));
    w.refuse = null;

    // Escape gives the box back to the note, and the words wait for the question.
    fireEvent.keyDown(box(), { key: "Escape" });
    await vi.waitFor(() => expect(strip()).toBeNull());
    expect(box().value).toBe("");
    fireEvent.input(box(), { target: { value: "lunch" } });
    replyInTray(w.store, { id: "r9", conversation_id: "r9" }, "Which Sam?");
    await vi.waitFor(() => expect(strip()?.textContent).toContain("Which Sam?"));
    expect(box().value).toBe("");
    fireEvent.click(labelled("Other", entry())!);
    await vi.waitFor(() => expect(box().value).toBe("Oolong\nwith milk"));
    fireEvent.input(box(), { target: { value: "Oolong" } });
    let start_ = () => {};
    const slow = new Promise<void>((resolve) => { start_ = resolve; });
    w.refuse = () => slow.then(() => null as never);
    fireEvent.keyDown(box(), { key: "Enter" });
    fireEvent.input(box(), { target: { value: "and a scone" } });
    start_();
    // The box stays with the question while it holds a second reply.
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    w.finish("r2", "Nice.");
    await vi.waitFor(() => expect(entry().textContent).toContain("Nice."));
    expect(box().value).toBe("and a scone");
    fireEvent.keyDown(box(), { key: "Enter" });
    await vi.waitFor(() => expect(w.asked[2]).toMatchObject({ prompt: "and a scone", context: { answers: "r1" } }));
    await vi.waitFor(() => expect(box().value).toBe("lunch"));
  });

  it("says why an answer picked under an entry could not be sent, and keeps the answers", async () => {
    const w = start({ data: day() });
    await teaAsked(w);
    w.refuse = refusing(403, "AI features are off.");
    fireEvent.click(labelled("Sencha", entry())!);
    await vi.waitFor(() => expect(document.querySelector("#note")?.textContent).toContain("AI features are off."));
    expect(labelled("Sencha", entry())).toBeDefined();
    expect(entry().querySelector(".tray-replied")).toBeNull();
  });

  it("keeps a reply under the entry it answered, however many messages follow, and names the question", async () => {
    const w = start({ data: day() });
    await teaAsked(w);
    type(box(), "met Theo.");
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    w.finish("r2", "Which Theo?", { text: "Which Theo?", options: ["Theo Lind", "Theo Park"] });
    await vi.waitFor(() => expect(labelled("Theo Park", entry(1))).toBeDefined());
    await reply(0, "Oolong");
    await vi.waitFor(() => expect(w.asked[2]).toMatchObject({ conversation_id: "r1", context: { answers: "r1" } }));
    w.finish("r3", "Nice.");
    const under = (n: number) => entry(n)?.querySelector(".tray-reply")?.textContent ?? "";
    await vi.waitFor(() => expect(under(0)).toContain("OolongNice."));
    // It is no answer to the question of the other entry.
    expect(labelled("Theo Park", entry(1))).toBeDefined();
    await w.store.flush();

    for (let n = 4; n <= 70; n++) w.runs.push({ ...w.runs[0], id: `r${n}`, prompt: `more ${n}`, reply: "Yes.", question: null, answers: n % 2 ? "r3" : `r${n - 1}` });
    await w.reload("today");
    await vi.waitFor(() => expect(entry(1)?.querySelector(".tray-ai-toggle")).not.toBeNull());
    await vi.waitFor(() => expect(labelled("Theo Park", entry(1))).toBeDefined());
    expect(under(1)).not.toContain("Oolong");
    if (!under(0)) fireEvent.click(entry(0).querySelector(".tray-ai-toggle")!);
    await vi.waitFor(() => expect(under(0)).toContain("OolongNice."));
    expect(under(0)).toContain("more 70");
  });

  it("shows an answer given on another device once Needs you drops the question", async () => {
    const w = start({ data: day() });
    await teaAsked(w);
    const item = { kind: "question", id: "r1", at: new Date().toISOString(), workflow_name: null, capture: true, question: w.runs[0].question, conversation_id: "r1" };
    w.server.state.needs.push(item);
    await refreshNeeds(w.store);
    w.runs.push({ ...w.runs[0], id: "r2", prompt: "Assam", reply: "Strong.", question: null, answers: "r1" });
    w.server.state.needs.length = 0;
    await refreshNeeds(w.store);
    await vi.waitFor(() => expect(labelled("Assam", entry())).toBeUndefined());
    if (!entry().querySelector(".tray-reply")) fireEvent.click(entry().querySelector(".tray-ai-toggle")!);
    await vi.waitFor(() => expect(entry().querySelector(".tray-reply")?.textContent).toContain("AssamStrong."));

    // One dismissed there keeps no answers here.
    type(box(), "met Theo.");
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    w.finish("r3", "Which Theo?", { text: "Which Theo?", options: ["Theo Lind"] });
    await vi.waitFor(() => expect(entry(1).textContent).toContain("Which Theo?"));
    w.runs[2].question = { ...w.runs[2].question!, dismissed: true } as never;
    await refreshNeeds(w.store);
    await vi.waitFor(() => expect(entry(1).textContent).not.toContain("Which Theo?"));
  });

  it("goes on with the day's conversation after a reload, once the answer in it is written", async () => {
    const w = start({ data: day() });
    await teaAsked(w);
    type(box(), "met Theo.");
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    await wait(50);
    await w.store.flush();
    await w.reload("today");
    // As routes/ai/runs.rs answers while a run of the conversation goes on.
    w.refuse = () => (w.runs.some((r) => r.status === "running") ? json({ error: "The last answer is still being written." }, 409) : null as never);
    type(box(), "then a walk.");
    await wait(100);
    expect(w.asked).toHaveLength(2);
    w.finish("r2", "Noted.");
    await vi.waitFor(() => expect(said(w)[2]).toEqual(["then a walk.", "r1"]), { timeout: 3000 });
    w.finish("r3", "Noted.");
    await wait(50);

    // Deleted in History: the entries go on in a new one.
    w.runs.length = 0;
    await w.reload("today");
    w.refuse = () => (w.asked.length === 3 && !gone ? (gone = true, json({ error: "Not found" }, 404)) : null as never);
    let gone = false;
    type(box(), "and dinner.");
    await vi.waitFor(() => expect(said(w)[3]).toEqual(["and dinner.", undefined]));
  });

  it("leaves an entry's question to its card while Needs you shows it", async () => {
    const style = document.createElement("style");
    style.textContent = ".today-timeline { display: grid; }";
    document.head.append(style);
    onTestFinished(() => style.remove());
    const w = start({ data: day() });
    await w.load("today");
    await found(".ai-pill-ask");
    type(box(), "had tea with Sam.");
    await vi.waitFor(() => expect(w.asked).toHaveLength(1));
    const question = { text: "Which tea?", options: ["Sencha", "Assam"] };
    w.finish("r1", "Which tea?", question);
    w.server.state.needs.push({ kind: "question", id: "r1", at: new Date().toISOString(), workflow_name: null, capture: true, question, conversation_id: "r1" });
    await refreshNeeds(w.store);
    const asked = await found("[data-question=r1]");
    const lead = () => document.querySelector<HTMLElement>(".tray-entry .tray-ai-toggle")!;
    await vi.waitFor(() => expect(lead()?.textContent).toContain("Question in Needs you"));
    expect([...document.querySelectorAll("button")].filter((b) => b.textContent === "Sencha")).toHaveLength(1);
    expect(document.querySelector(".tray-reply")).toBeNull();
    fireEvent.click(lead());
    await vi.waitFor(() => expect(document.activeElement).toBe(asked));

    // Past the moment in which a card that just came takes no click.
    vi.setSystemTime(Date.now() + 2000);
    fireEvent.click(labelled("Reply", asked)!);
    await vi.waitFor(() => expect(document.activeElement).toBe(box()));
    expect(w.asked).toHaveLength(1);
    fireEvent.keyDown(box(), { key: "Escape" });
    await vi.waitFor(() => expect(box().placeholder).toBe("Add to today's note"));
    w.server.state.needs.length = 0;
    fireEvent.click(labelled("Assam", asked)!);
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    expect(w.asked[1]).toMatchObject({ prompt: "Assam", conversation_id: "r1" });
    w.finish("r2", "Nice.");
    await vi.waitFor(() => expect(document.querySelector(".tray-entry .tray-reply")?.textContent).toContain("AssamNice."));
  });

  it("shows a question in the box's conversation with its answers and not in Needs you, until the conversation is closed", async () => {
    const style = document.createElement("style");
    style.textContent = "[hidden] { display: none; } .today-timeline { display: grid; }";
    document.head.append(style);
    onTestFinished(() => style.remove());
    const w = start();
    // A workflow's question, which no conversation here has.
    w.server.state.needs.push({ kind: "question", id: "q1", at: new Date().toISOString(), workflow_name: "Garden", question: { text: "Which bed?", options: ["Front"] }, conversation_id: "q1" });
    await w.load("today");
    await found("[data-question=q1]");
    await press("Ask AI");
    type(box(), "ask me something");
    await vi.waitFor(() => expect(w.asked).toHaveLength(1));
    const question = { text: "Tea or coffee?", options: ["Tea", "Coffee"] };
    w.finish("r1", "Tea or coffee?", question);
    w.server.state.needs.unshift({ kind: "question", id: "r1", at: new Date().toISOString(), workflow_name: null, question, conversation_id: "r1" });
    await vi.waitFor(() => expect(labelled("Tea", answer()!)).toBeDefined());
    const count = () => document.querySelector("#today-needs-title .count")?.textContent;
    const held = () => [...document.querySelectorAll<HTMLElement>("[data-question]")].map((c) => c.dataset.question);
    await vi.waitFor(() => expect(count()).toBe("1"));
    expect(held()).toEqual(["q1"]);
    expect(document.querySelector(".ai-answer .ai-to-rows")).toBeNull();
    expect(document.activeElement).toBe(box());

    await press("Close", () => answer()!);
    await vi.waitFor(() => expect(held()).toEqual(["q1", "r1"]));
    expect(count()).toBe("2");

    // Its Reply turns the box to it, and the answer goes to its conversation.
    vi.setSystemTime(Date.now() + 2000);
    fireEvent.click(labelled("Reply", document.querySelector<HTMLElement>("[data-question=r1]")!)!);
    expect([document.activeElement, box().placeholder]).toEqual([box(), "Reply to AI"]);
    type(box(), "Neither");
    await vi.waitFor(() => expect(said(w)[1]).toEqual(["Neither", "r1"]));
    await vi.waitFor(() => expect(held()).toEqual(["q1"]));
  });

  it("keeps words typed for a question that went or was answered by a button out of the note, until they are discarded", async () => {
    const style = document.createElement("style");
    style.textContent = "[hidden] { display: none; } .today-timeline { display: grid; }";
    document.head.append(style);
    onTestFinished(() => style.remove());
    const w = start();
    const ask = (id: string) => w.server.state.needs.push({ kind: "question", id, at: new Date().toISOString(), workflow_name: "Garden", question: { text: `Which bed for ${id}?`, options: ["Front"] }, conversation_id: id });
    const card = (id: string) => document.querySelector<HTMLElement>(`[data-question=${id}]`)!;
    ask("bed1");
    ask("bed2");
    await w.load("today");
    await found("[data-question=bed2]");
    vi.setSystemTime(Date.now() + 2000);
    fireEvent.click(labelled("Reply", card("bed1"))!);
    w.server.state.needs.shift();
    await refreshNeeds(w.store);
    expect(card("bed1")).toBeNull();
    type(box(), "the one by the shed");
    await wait();
    expect([box().placeholder, box().value]).toEqual(["Reply to Garden", "the one by the shed"]);
    vi.setSystemTime(Date.now() + 2000);
    fireEvent.click(await vi.waitFor(() => labelled("Discard", card("bed1")) ?? Promise.reject(new Error("no Discard"))));
    await vi.waitFor(() => expect(box().placeholder).not.toBe("Reply to Garden"));
    expect(box().value).toBe("");

    vi.setSystemTime(Date.now() + 2000);
    fireEvent.click(labelled("Reply", card("bed2"))!);
    fireEvent.input(box(), { target: { value: "not the front" } });
    fireEvent.click(labelled("Front", card("bed2"))!);
    await vi.waitFor(() => expect(said(w)).toEqual([["Front", "bed2"]]));
    await wait();
    expect([box().placeholder, box().value]).toEqual(["Reply to Garden", "not the front"]);
    await press("Stop answering");
    expect(w.server.state.pages.map((p: { body: string }) => p.body).join()).not.toMatch(/shed|front/);
  });

  it("shows a long conversation by its latest messages, with the earlier ones a click away", async () => {
    const w = start();
    await w.load("today");
    await found(".ai-pill-ask");
    await press("Ask AI");
    type(box(), "message 1");
    await vi.waitFor(() => expect(answer()).not.toBeNull());
    w.finish("r1", "Answer 1");
    for (let n = 2; n <= 40; n++) w.runs.push({ ...w.runs[0], id: `r${n}`, prompt: `message ${n}`, reply: `Answer ${n}` });
    await w.reload("today");
    await vi.waitFor(() => expect(answer()?.textContent).toContain("Answer 40"));
    await press("39 earlier", () => answer()!);
    const prompts = () => [...answer()!.querySelectorAll(".ai-prompt")].map((p) => p.textContent);
    await vi.waitFor(() => expect(prompts()).toHaveLength(30));
    await press("10 earlier", () => answer()!);
    await vi.waitFor(() => expect(prompts()).toEqual(Array.from({ length: 40 }, (_, i) => `message ${i + 1}`)));
    expect(labelled("10 earlier", answer()!)).toBeUndefined();
  });
});

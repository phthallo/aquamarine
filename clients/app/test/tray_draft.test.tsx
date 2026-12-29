// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createRoot, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { askMode, setAskMode } from "../src/ask_mode";
import { Shell } from "../src/screens/shell";
import { DayTray, type TrayAnswer } from "../src/screens/today_tray";
import { newTrayDraft, todayDraft } from "../src/tray_draft";
import type { AiRun } from "../src/types";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { preload } from "./preload";
import { screen } from "./screen_media";

beforeAll(() => preload("screens/today", "screens/views", "screens/landed", "screens/ai_answer", "screens/ai_bar", "screens/ai_anchored"));
let dispose = () => {};
afterEach(() => { dispose(); dispose = () => {}; setAskMode(false); vi.unstubAllGlobals(); document.body.replaceChildren(); });

const TODAY_IN_A_TILE = { root: { type: "split", dir: "row", sizes: [0.4, 0.6], children: [{ type: "leaf", active: 0, widgets: [{ kind: "screen", route: "today" }] }, { type: "main" }] }, tabs: [{ route: "tasks" }], active: 0 };
type Box = HTMLTextAreaElement;
const docked = () => document.querySelector<HTMLElement>(".app > .today-tray.docked");
const dockedBox = () => docked()?.querySelector("textarea") ?? null;
const todayBox = () => document.querySelector<Box>(".workspace .today-tray[data-today] textarea");
const type = (box: Box, text: string) => { box.value = text; box.dispatchEvent(new InputEvent("input", { bubbles: true })); };
const press = (at: Element, init: KeyboardEventInit) => at.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
const picked = (box: Box | null) => box?.closest(".today-tray")!.querySelector(".composer-chips [aria-checked=true], .composer-chips [aria-pressed=true]")?.textContent;

async function open(at: string, options = {}, wide = false) {
  if (wide) screen(1280, 800, "fine"); else screen(390, 844, "coarse");
  const server = fakeServer(options);
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  location.hash = `#/${at}`;
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <Shell store={store} />, root);
  return { store, root };
}
const capture = (root: HTMLElement) => root.querySelector<HTMLElement>(".bottom-nav button[aria-label='Capture']")!.click();
async function toToday() {
  location.hash = "#/today";
  await vi.waitFor(() => { expect(todayBox()).not.toBeNull(); expect(docked()).toBeNull(); });
  return todayBox()!;
}
async function toLists() {
  location.hash = "#/tasks";
  await vi.waitFor(() => expect(todayBox()).toBeNull());
}

describe("what is typed in Today's box and not sent", () => {
  it("is there again after leaving Today, in the docked box too, and is gone once sent", async () => {
    const { root } = await open("today");
    await vi.waitFor(() => expect(todayBox()).not.toBeNull());
    type(todayBox()!, "ring the venue");
    await toLists();
    expect((await toToday()).value).toBe("ring the venue");

    await toLists();
    capture(root);
    expect(dockedBox()!.value).toBe("ring the venue");
    press(dockedBox()!, { key: "Enter" });
    expect((await toToday()).value).toBe("");
  });

  it("stays with its day", async () => {
    await open("today", {}, true);
    await vi.waitFor(() => expect(todayBox()).not.toBeNull());
    const box = () => document.querySelector<Box>(".workspace .today-tray textarea");
    const step = async (to: string, today: boolean) => {
      document.querySelector<HTMLElement>(`[aria-label="${to} day"]`)!.click();
      await vi.waitFor(() => expect([!!box(), !!todayBox()]).toEqual([true, today]));
    };
    type(todayBox()!, "ring the venue");
    await step("Previous", false);
    expect(box()!.value).toBe("");
    type(box()!, "we met Sam");
    await step("Next", true);
    expect(todayBox()!.value).toBe("ring the venue");
    await step("Previous", false);
    expect(box()!.value).toBe("we met Sam");
  });

  it("keeps the reading picked for it, and takes focus only when the docked box had it", async () => {
    const { root } = await open("tasks");
    capture(root);
    type(dockedBox()!, "buy milk tomorrow");
    const first = picked(dockedBox());
    press(dockedBox()!, { key: "Tab" });
    const chosen = picked(dockedBox());
    expect(chosen).toBeTruthy();
    expect(chosen).not.toBe(first);
    dockedBox()!.blur();

    const box = await toToday();
    expect([box.value, picked(box)]).toEqual(["buy milk tomorrow", chosen]);
    expect(document.activeElement).not.toBe(box);
  });

  it("is typed in a Today open in another tile, with no second box", async () => {
    await open("tasks", { preferences: { layout: TODAY_IN_A_TILE } }, true);
    await vi.waitFor(() => expect(todayBox()).not.toBeNull());
    press(document.body, { key: "n", code: "KeyN", altKey: true });
    expect(docked()).toBeNull();
    expect(document.activeElement).toBe(todayBox());
  });

  it("gets back a question that couldn't be sent after its box closed", async () => {
    const { store, root } = await open("tasks", { aiEnabled: true });
    let fail!: (e: Error) => void;
    const sent = vi.spyOn(store, "aiRun").mockImplementation(() => new Promise((_, no) => { fail = no; }));
    capture(root);
    setAskMode(true);
    type(dockedBox()!, "when is the venue open");
    press(dockedBox()!, { key: "Enter" });
    await vi.waitFor(() => expect(sent).toHaveBeenCalled());
    const box = await toToday();
    expect(box.value).toBe("");
    type(box, "and the parking");
    fail(new Error("offline"));
    await vi.waitFor(() => expect(box.value).toBe("when is the venue open\nand the parking"));
  });

  it.each(["opens on", "turns to"])("stays out of a box that %s a question, which keeps its unsent answer to itself", (how) => {
    const store = new Store(memoryStorage({}), { fetch: fakeServer({}).fetch });
    const draft = newTrayDraft();
    draft.text[1]("ring the venue");
    draft.picked[1]("task");
    const question: TrayAnswer = { question: "Where do you live?", label: "Answer", placeholder: "Answer", text: createSignal(""), send: async () => true, cancel: () => setAnswer(null) };
    const [answer, setAnswer] = createSignal(how === "opens on" ? question : null);
    dispose = render(() => <DayTray store={store} nav={{ go: vi.fn(), task: vi.fn(), page: vi.fn(), ai: vi.fn() }} date="2026-11-03" offset={0} draft={draft} answer={answer()} />, document.body);
    const box = () => document.querySelector("textarea")!;
    setAnswer(question);
    expect(box().value).toBe("");
    type(box(), "Lisbon");
    setAnswer(null);
    expect([box().value, draft.picked[0](), question.text[0]()]).toEqual(["ring the venue", "task", "Lisbon"]);
  });

  it("joins the kept text when it was typed before the person was known, and no other workspace gets it", () => createRoot((end) => {
    const store = new Store(memoryStorage({}), { fetch: fakeServer({}).fetch });
    let key: string | null = null;
    vi.spyOn(store, "keptKey").mockImplementation(() => key);
    const at = (next: string) => { key = next; store.changed(); };
    const kept = newTrayDraft();
    kept.text[1]("buy milk");
    store.trayDrafts.set("first", kept);
    const draft = todayDraft(store);
    draft().text[1]("ring the venue");
    at("first");
    expect(draft().text[0]()).toBe("buy milk\nring the venue");
    at("second");
    expect(draft().text[0]()).toBe("");
    end();
  }));

  it("doesn't take a question for the AI from another tile", async () => {
    await open("tasks", { preferences: { layout: TODAY_IN_A_TILE }, aiEnabled: true }, true);
    await vi.waitFor(() => expect(todayBox()).not.toBeNull());
    press(document.body, { key: "j", ctrlKey: true });
    await vi.waitFor(() => expect(document.activeElement?.closest(".ai-pill-ask")).toBeTruthy());
    expect(askMode()).toBe(false);
  });

  it("is dropped at sign-out", async () => {
    const { store, root } = await open("tasks");
    capture(root);
    type(dockedBox()!, "ring the venue");
    expect(store.trayDrafts.size).toBe(1);
    await store.signOut();
    expect(store.trayDrafts.size).toBe(0);
  });
});

describe("what the docked box shows when Today takes over", () => {
  it("is the open answer", async () => {
    const { store, root } = await open("tasks", { aiEnabled: true });
    vi.spyOn(store, "aiRun").mockResolvedValue({ id: "r1", conversation_id: "c1", prompt: "when is the venue open", status: "done", reply: "At nine.", actions: [], blocks: [] } as unknown as AiRun);
    capture(root);
    setAskMode(true);
    type(dockedBox()!, "when is the venue open");
    press(dockedBox()!, { key: "Enter" });
    await vi.waitFor(() => expect(docked()!.querySelector(".ai-answer")?.textContent).toContain("At nine."));
    const box = await toToday();
    await vi.waitFor(() => expect(box.closest(".today-tray")!.querySelector(".ai-answer")?.textContent).toContain("At nine."));
  });

  it("is the task just added, whose Undo still takes it back, and leaving Today then closes it", async () => {
    const { store, root } = await open("tasks");
    const add = async () => {
      type(dockedBox()!, "buy milk tomorrow");
      press(dockedBox()!, { key: "Enter" });
      await vi.waitFor(() => expect(document.querySelector(".landed")).not.toBeNull());
    };
    const milk = () => [...store.tasks.values()].filter((t) => t.title === "buy milk").length;
    capture(root);
    await add();
    await toToday();
    await vi.waitFor(() => expect(document.querySelectorAll(".landed")).toHaveLength(1));
    [...document.querySelectorAll<HTMLElement>(".landed button")].find((b) => b.textContent === "Undo")!.click();
    await vi.waitFor(() => expect([milk(), document.querySelector(".landed")]).toEqual([0, null]));

    await toLists();
    capture(root);
    await add();
    await toToday();
    await vi.waitFor(() => expect(document.querySelectorAll(".landed")).toHaveLength(1));
    await toLists();
    expect(document.querySelector(".landed")).toBeNull();
  });
});

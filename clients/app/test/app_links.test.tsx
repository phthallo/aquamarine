// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeAll, beforeEach } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { Dynamic } from "solid-js/web";
import { createSignal, type JSX } from "solid-js";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { App } from "../src/app";
import { AiRunView } from "../src/screens/ai_bar";
import { widgetByKind } from "../src/screens/widgets";
import { CanvasCard, cardSlot } from "../src/canvas/cards";
import { PAGE_FIELD, type CanvasNode } from "../src/canvas/model";
import type { AiRun } from "../src/types";
import type { Nav } from "../src/screens/shell";
import { setAskMode } from "../src/ask_mode";
import { glideTo } from "~/lib/glide";
import { narrowWindow, screen as wideWindow } from "./screen_media";
import { preload } from "./preload";

// jsdom has no layout, so a scroll shows only as the element asked for.
vi.mock("~/lib/glide", () => ({ glideTo: vi.fn() }));
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const TEXT = "See [[Plan]] and [the list](aquamarine:aquamarine/note-p2)[^1], not [[Nowhere]].\n\n[^1]: Source";
const NOTES = [
  { id: "p1", title: "Plan", body: "", tags: [], links: [] },
  { id: "p2", title: "List", body: "", tags: [], links: [] },
  { id: "p3", title: "Linking", body: TEXT, tags: [], links: [] }
];
const base = document.createElement("base");
base.href = "/client/";

beforeAll(() => preload("screens/today", "screens/pages", "screens/search", "screens/record_widgets"));
beforeEach(() => {
  narrowWindow();
  history.replaceState(null, "", "/a1/app?theme=dark#/tasks/list");
  document.head.append(base);
});
afterEach(() => {
  cleanup();
  setAskMode(false);
  document.body.replaceChildren();
  base.remove();
  vi.mocked(glideTo).mockClear();
  history.replaceState(null, "", "/");
});

async function app() {
  const server = fakeServer({ pages: NOTES, tasks: [{ id: "t1", title: "Email Sam", status: "planned", tags: [], notes: TEXT }] });
  const ai = fakeAi(server, [], { reply: TEXT });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
  render(() => <App store={store} />);
  server.me.user.ai_enabled = true;
  await store.refresh();
  await vi.waitFor(() => expect(document.querySelector(".app .content")).not.toBeNull());
  return { store, server };
}

const nav = {} as Nav;
const mount = (part: () => JSX.Element) => render(() => <section>{part()}</section>).container;
const card = (store: Store, first: CanvasNode) => {
  const [node, change] = createSignal(first);
  return mount(() => <CanvasCard store={store} nav={nav} slot={cardSlot({ node, editing: () => false, change, stopEditing() {} })} />);
};
const box = { x: 0, y: 0, width: 400, height: 400 };

// Each place outside the note reader that shows rendered Markdown.
const PLACES: [string, (store: Store) => Promise<ParentNode> | ParentNode][] = [
  ["a search answer", async (store) => {
    vi.spyOn(store.api, "askSettings").mockResolvedValue({ ai_enabled: true, answering: { provider: "p", model: "m" } } as never);
    vi.spyOn(store.api, "ask").mockResolvedValue({ unanswered: false, answer: TEXT, sources: [] });
    location.hash = "#/search";
    const input = await vi.waitFor(() => document.querySelector<HTMLInputElement>(".search-box") ?? Promise.reject(new Error("no search")));
    fireEvent.input(input, { target: { value: "plan" } });
    fireEvent.click(await vi.waitFor(() => input.closest(".page")!.querySelector("button[type=submit]") ?? Promise.reject(new Error("no Ask"))));
    return document;
  }],
  ["a reply in the AI card", () => {
    fireEvent.keyDown(document, { key: "j", ctrlKey: true });
    const input = document.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
    fireEvent.input(input, { target: { value: "what is planned?" } });
    fireEvent.keyDown(input, { key: "Enter" });
    return document;
  }],
  ["a finished run's reply", () => mount(() => <AiRunView run={{ id: "r1", prompt: "plan", reply: TEXT, status: "completed", actions: [] } as unknown as AiRun} />)],
  ["a task widget's notes", (store) => mount(() => (
    <Dynamic component={widgetByKind("task")!.component} store={store} nav={nav} config={{ kind: "task", task_id: "t1" }}
      view={() => ({ route: "today", pageId: null })} tools={{ save() {} }} size={() => "full" as const} head={() => document.createElement("header")} />
  ))],
  ["a canvas text card", (store) => card(store, { id: "t", type: "text", text: TEXT, ...box })],
  ["a canvas note card", (store) => card(store, { id: "n", type: "file", file: "Linking.md", [PAGE_FIELD]: "p3", ...box })]
];

const find = (root: ParentNode, selector: string) => vi.waitFor(() => root.querySelector<HTMLAnchorElement>(`.prose ${selector}`) ?? Promise.reject(new Error(`no ${selector}`)));

// Where the browser would take the link once every handler has run, or null
// when the app took the click itself.
function leavesFor(link: Element, type = "click", init: MouseEventInit = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, detail: 1, ...init });
  let to: string | null = null;
  const last = () => { to = event.defaultPrevented ? null : (link as HTMLAnchorElement).href; event.preventDefault(); };
  window.addEventListener(type, last, { once: true });
  link.dispatchEvent(event);
  return to;
}

describe("a link inside rendered text", () => {
  it.each(PLACES)("opens its note, record or footnote in the app from %s", async (_name, show) => {
    const { store } = await app();
    const root = await show(store);

    expect(leavesFor(await find(root, "a[href^='#fn-']"))).toBeNull();
    await vi.waitFor(() => expect(glideTo).toHaveBeenCalledTimes(1));
    expect(vi.mocked(glideTo).mock.calls[0][0].textContent).toContain("Source");

    expect(leavesFor(await find(root, "a.ref"))).toBeNull();
    await vi.waitFor(() => expect(location.hash).toBe("#/page/p2"));

    const again = await show(store);
    expect(leavesFor(await find(again, "a[data-wiki=Plan]"))).toBeNull();
    await vi.waitFor(() => expect(location.hash).toBe("#/page/p1"));
    store.stop();
  });

  it.each([["note", "Nowhere"], ["note", "2026-12-20"], ["file", "report.pdf"]])("makes no note when no %s is named %s, and says so in the link's words", async (kind, name) => {
    const { store, server } = await app();
    const root = mount(() => <AiRunView run={{ id: "r1", prompt: "plan", reply: `See [[${name}]].`, status: "completed", actions: [] } as unknown as AiRun} />);
    const link = await find(root, "a[data-wiki]");
    expect(leavesFor(link)).toBeNull();
    await vi.waitFor(() => expect(document.body.textContent).toContain(`No ${kind} is named “${link.textContent}”`));
    expect(location.hash).toBe("#/tasks/list");
    expect(server.state.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/pages")).toEqual([]);
    store.stop();
  });
});

describe("a link the browser opens itself", () => {
  it.each([
    ["Ctrl+click", "click", { ctrlKey: true }],
    ["Cmd+click", "click", { metaKey: true }],
    ["Shift+click", "click", { shiftKey: true }],
    ["a middle click", "auxclick", { button: 1 }],
    ["Copy link address", "contextmenu", { button: 2 }]
  ])("has the screen's full address for %s", async (_name, type, init) => {
    const { store } = await app();
    const at = (route: string) => `${location.origin}/a1/app?theme=dark#/${route}`;
    const root = mount(() => <><a href="#/tasks/board">Board</a><a href="#" data-wiki="Plan">Plan</a></>);
    const [board, plan] = root.querySelectorAll("a");
    // A right-click on a link to a screen opens the app's own menu.
    if (type !== "contextmenu") expect(leavesFor(board, type, init)).toBe(at("tasks/board"));
    expect(leavesFor(plan, type, init)).toBe(at("page/p1"));
    expect(location.hash).toBe("#/tasks/list");
    // The app's own handlers and styles look for the short address.
    await vi.waitFor(() => expect([board, plan].map((a) => a.getAttribute("href"))).toEqual(["#/tasks/board", "#"]));
    store.stop();
  });

  it.each([["Ctrl", { ctrlKey: true }], ["Cmd", { metaKey: true }], ["Shift", { shiftKey: true }]])("has it for %s+click on a note link in read mode", async (_name, init) => {
    wideWindow(1200, 900, "fine");
    const { store } = await app();
    location.hash = "#/page/p3";
    fireEvent.click(await vi.waitFor(() => document.querySelector(".mode button[aria-label=Read]") ?? Promise.reject(new Error("no Read button"))));
    expect(leavesFor(await find(document, "a[data-wiki=Plan]"), "click", init)).toBe(`${location.origin}/a1/app?theme=dark#/page/p1`);
    expect(location.hash).toBe("#/page/p3");
    store.stop();
  });
});

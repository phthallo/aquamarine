// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { ApiError } from "../src/api";
import type { AiAction, AiContext, AiRun } from "../src/types";
import type { Widget } from "../src/layout";
import type { Nav } from "../src/screens/shell";
import { AiChatWidget } from "../src/screens/ai_chat_widget";
import { AiHistory } from "../src/screens/settings/ai_history";
import NeedsYou from "../src/screens/needs_you";
import { needsCount, setQuestionToShow } from "../src/needs";
import { talkCards } from "../src/one_place";
import { TaskChanges } from "../src/screens/ai_inline";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { preload } from "./preload";

vi.mock("../src/screens/confirm", async (original) => ({ ...(await original<object>()), confirm: async () => true }));

beforeAll(() => preload("markdown_render"));
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const run = (id: string, over: Partial<AiRun> = {}) => ({ id, conversation_id: "c1", prompt: `question ${id}`, reply: `answer ${id}`, status: "done", error: null, question: null, actions: [], ...over }) as AiRun;

async function setup({ aiEnabled = true, conversation }: { aiEnabled?: boolean; conversation?: (id: string) => Promise<AiRun[]> } = {}) {
  const ai = fakeAi(fakeServer({ aiEnabled }), []);
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
  await store.refresh();
  store.setAiEnabled(aiEnabled);
  const read = vi.spyOn(store.api, "aiConversation").mockImplementation(conversation ?? (async () => [run("r1"), run("r2")]));
  const save = vi.fn();
  const nav = { go: vi.fn(), task: vi.fn(), page: vi.fn() } as unknown as Nav;
  const mount = (config: Widget, route = "today") => {
    const head = document.body.appendChild(document.createElement("header"));
    return render(() => <AiChatWidget store={store} nav={nav} config={config} view={() => ({ route, pageId: null })} tools={{ save }} size={() => "medium"} head={() => head} />);
  };
  return { store, ai, read, save, nav, mount };
}

const field = () => screen.getByLabelText<HTMLTextAreaElement>("Ask AI", { selector: "textarea" });
const prompts = () => [...document.querySelectorAll(".ai-prompt")].map((p) => p.textContent);

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("the AI chat widget", () => {
  it("opens its saved conversation with every message shown in full", async () => {
    const long = Array.from({ length: 60 }, (_, i) => `Line ${i}.`).join("\n\n");
    const { store, read, save, mount } = await setup({ conversation: async () => [run("r1", { reply: long }), run("r2", { status: "cancelled" }), run("r3", { reply: long })] });
    const config: Widget = { kind: "ai-chat", conversation: "c1" };
    mount(config);
    await vi.waitFor(() => expect(prompts()).toEqual(["question r1", "question r2", "question r3"]));
    expect(read).toHaveBeenCalledWith("c1");
    await vi.waitFor(() => expect(document.querySelectorAll(".ai-reply")[0]!.textContent).toContain("Line 59."));
    expect(document.querySelector(".ai-reply.brief")).toBeNull();
    expect(screen.queryByText("More")).toBeNull();
    expect(screen.getByText("Stopped")).toBeTruthy();
    expect(config.conversation).toBe("c1");
    expect(save).not.toHaveBeenCalled();
    store.stop();
  });

  it("starts a new conversation when the saved one no longer exists, and remembers the new one", async () => {
    const { store, ai, mount } = await setup({ conversation: async () => { throw new ApiError(404, "not found"); } });
    const config: Widget = { kind: "ai-chat", conversation: "gone" };
    mount(config);
    await vi.waitFor(() => expect(field().placeholder).toBe("Ask, or describe a change"));
    expect(config.conversation).toBeUndefined();
    fireEvent.input(field(), { target: { value: "plan my week" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    await vi.waitFor(() => expect(config.conversation).toBe("r1"));
    expect(ai.requests.find((r) => r.method === "POST")!.body.conversation_id).toBeUndefined();
    store.stop();
  });

  it("keeps a conversation opened while the saved one was loading, when that one turns out to be gone", async () => {
    let gone!: () => void;
    const { store, mount } = await setup({ conversation: () => new Promise((_, no) => { gone = () => no(new ApiError(404, "not found")); }) });
    mount({ kind: "ai-chat", conversation: "gone" });
    await vi.waitFor(() => expect(gone).toBeTypeOf("function"));
    const opened = store.ai.openInChat();
    gone();
    await new Promise((r) => setTimeout(r, 20));
    expect(store.ai.chatId).toBe(opened.id);
    store.stop();
  });

  it("goes on in a new conversation after the one it shows is deleted in History", async () => {
    const { store, ai, mount } = await setup();
    vi.spyOn(store.api, "aiConversations").mockResolvedValue([{ ...run("r1"), runs: 2 }]);
    const remove = vi.spyOn(store.api, "deleteAiConversation").mockResolvedValue(undefined as never);
    const config: Widget = { kind: "ai-chat", conversation: "c1" };
    mount(config);
    await vi.waitFor(() => expect(prompts()).toHaveLength(2));
    fireEvent.input(field(), { target: { value: "and tomorrow" } });

    render(() => <AiHistory store={store} />);
    fireEvent.keyDown(await screen.findByLabelText("Conversation actions"), { key: "Enter" });
    const item = await screen.findByRole("menuitem", { name: "Delete" });
    item.focus();
    fireEvent.keyDown(item, { key: "Enter" });
    await vi.waitFor(() => expect(remove).toHaveBeenCalledWith("r1"));
    await vi.waitFor(() => expect(config.conversation).toBeUndefined());
    expect(document.querySelector(".ai-chat .ai-prompt")).toBeNull();
    expect(field().value).toBe("and tomorrow");
    fireEvent.keyDown(field(), { key: "Enter" });
    await vi.waitFor(() => expect(ai.requests.find((r) => r.method === "POST")!.body.conversation_id).toBeUndefined());
    store.stop();
  });

  it("keeps the saved conversation when it can't be loaded, and loads it on Try again", async () => {
    let down = true;
    const { store, mount } = await setup({ conversation: async () => { if (down) throw new TypeError("Failed to fetch"); return [run("r1")]; } });
    const config: Widget = { kind: "ai-chat", conversation: "c1" };
    mount(config);
    const again = await screen.findByText("Try again");
    expect(config.conversation).toBe("c1");
    down = false;
    fireEvent.click(again);
    await vi.waitFor(() => expect(prompts()).toEqual(["question r1"]));
    store.stop();
  });

  it("shows why each failed run failed, and tries only the last one again", async () => {
    const failed = (id: string, error: string) => run(id, { reply: null, status: "failed", error, created_at: "2026-12-07T01:00:00Z", failure: { at: "2026-12-07T01:02:00Z", cause: "balance" } });
    const { store, ai, mount } = await setup({ conversation: async () => [failed("r1", "The balance is empty."), failed("r2", "The balance is still empty.")] });
    mount({ kind: "ai-chat", conversation: "c1" });
    const causes = () => [...document.querySelectorAll(".ai-error")].map((el) => el.textContent);
    await vi.waitFor(() => expect(causes()).toEqual(["The balance is empty. Models", "The balance is still empty. Models Try again"]));
    fireEvent.click(screen.getByText("Try again"));
    await vi.waitFor(() => expect(ai.requests.find((r) => r.method === "POST")?.body).toMatchObject({ prompt: "question r2", conversation_id: "c1" }));
    expect(screen.queryByText("Try again")).toBeNull();
    store.stop();
  });

  it("keeps what is typed when the widget is closed and added again", async () => {
    const { store, mount } = await setup();
    const { unmount } = mount({ kind: "ai-chat", conversation: "c1" });
    await vi.waitFor(() => expect(prompts()).toHaveLength(2));
    fireEvent.input(field(), { target: { value: "half-typed" } });
    unmount();
    mount({ kind: "ai-chat" });
    await vi.waitFor(() => expect(field().value).toBe("half-typed"));
    expect(prompts()).toHaveLength(2);
    store.stop();
  });

  it("asks elsewhere in a conversation of their own while the widget is open and after it is closed", async () => {
    const { store, ai, mount } = await setup();
    const { unmount } = mount({ kind: "ai-chat", conversation: "c1" });
    await vi.waitFor(() => expect(prompts()).toHaveLength(2));
    unmount();
    await store.ai.ask("what is due", { screen: "tasks" });
    expect(ai.requests.find((r) => r.method === "POST")!.body.conversation_id).toBeUndefined();
    expect(store.ai.thread.id).not.toBe(store.ai.chatId);
    store.stop();
  });

  const waiting = () => {
    const change = (id: string, tool: string, args: object) => ({ id, tool, summary: `Change ${id}`, arguments: args, status: "proposed", remote: false, run_id: "r2", created_at: "2026-11-03T09:00:00Z" }) as unknown as AiAction;
    return run("r2", {
      question: { text: "Which project?", options: ["Fair", "Shop"] }, blocks: [{ type: "proposals" }, { type: "question", text: "Which project?", options: ["Fair", "Shop"] }],
      actions: [change("a1", "tasks_update", { id: "t1", title: "Oat milk" }), change("a2", "events_create", { title: "Glaze test", starts_at: "2026-12-01T10:00:00Z", ends_at: "2026-12-01T11:00:00Z" })]
    } as Partial<AiRun>);
  };
  // The places that have a button to answer, accept or dismiss with.
  const deciding = () => [...new Set([...document.querySelectorAll<HTMLElement>(":is(.ai-decide, .uc-decide, .needs-actions, .ai-question) button:not(.ai-to-rows)")]
    .map((b) => (b.closest(".needs-card") ? "card" : b.closest(".ai-chat") ? "widget" : "row")))].sort();
  const links = (of: string) => [...document.querySelectorAll(`${of} .ai-to-rows`)].map((b) => b.textContent);

  it("has the buttons of its question and changes, but for a change with its own row, and Needs you has them once it closes", async () => {
    const { store, nav, mount } = await setup({ conversation: async () => [waiting()] });
    const chat = mount({ kind: "ai-chat", conversation: "c1" });
    await vi.waitFor(() => expect([...document.querySelectorAll(".ai-question button")].map((b) => b.textContent)).toEqual(["Fair", "Shop"]));
    expect(deciding()).toEqual(["widget"]);
    for (const action of waiting().actions) store.ai.set(action);

    const needs = render(() => <NeedsYou store={store} nav={nav} />);
    await vi.waitFor(() => expect(needs.container.textContent).toContain("Nothing needs you"));
    expect(links(".ai-chat")).toEqual([]);
    expect(deciding()).toEqual(["widget"]);
    // Everywhere else they still count.
    expect([needsCount(store), talkCards()(store).length]).toEqual([2, 2]);

    const row = render(() => <TaskChanges store={store} task={store.tasks.get("t1")!} />);
    await vi.waitFor(() => expect(links(".ai-chat")).toEqual(["1 task below"]));
    expect(document.querySelector(".needs-card")).toBeNull();
    expect(deciding()).toEqual(["row", "widget"]);
    expect(row.container.querySelectorAll(".ai-decide button")).toHaveLength(2);

    // A link to the question goes to the conversation.
    setQuestionToShow("r2");
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Fair"));

    chat.unmount();
    await vi.waitFor(() => expect(links(".needs-card")).toEqual(["1 task below"]));
    // One change is left to decide in the card, so nothing is ticked there.
    expect(document.querySelector(".needs-card .uc-tick")).toBeNull();
    expect(deciding()).toEqual(["card", "row"]);
    expect(document.querySelector("[data-question=r2]")).not.toBeNull();
    expect(talkCards()(store).length).toBe(0);

    needs.unmount();
    row.unmount();
    store.stop();
  });

  it("has one chip for the open note, also in a conversation about it, and one for a day", async () => {
    const { store, ai, mount } = await setup();
    store.pages.set("p1", { id: "p1", kind: "page", title: "Craft fair", body: "", tags: [], links: [] } as never);
    const about = (context: AiContext) => store.ai.openInChat(store.ai.branch({ context, label: "About" }).id);
    about({ page_ids: ["p1"] });
    mount({ kind: "ai-chat" }, "page/p1");
    const chips = () => [...document.querySelectorAll<HTMLElement>(".ai-chips button")].map((b) => b.textContent);
    await vi.waitFor(() => expect(chips()).toEqual(["Note: Craft fair"]));
    fireEvent.click(document.querySelector(".ai-chips button")!);
    await store.ai.ask("sum up", { screen: "page", page_id: "p1" }, store.ai.chatId, new Set(["page_id"]));
    expect(ai.requests.find((r) => r.method === "POST")!.body.context).toEqual({ screen: "page" });

    about({ days: ["2026-11-03"], selection: "The day 2026-11-03 (Tuesday)" });
    await vi.waitFor(() => expect(chips()).toEqual(["Note: Craft fair", "1 day"]));
    store.stop();
  });

  it("reads no conversation while AI is off", async () => {
    const { store, read, nav, mount } = await setup({ aiEnabled: false });
    mount({ kind: "ai-chat", conversation: "c1" });
    fireEvent.click(await screen.findByText("Settings"));
    expect(nav.go).toHaveBeenCalledWith("settings/behaviour");
    expect(read).not.toHaveBeenCalled();
    store.stop();
  });
});

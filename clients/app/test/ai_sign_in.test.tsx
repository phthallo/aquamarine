// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { App } from "../src/app";
import { setAskMode } from "../src/ask_mode";
import { openExternal } from "../src/platform.js";
import type { AiBlock, AiRun } from "../src/types";
import { preload } from "./preload";
import { narrowWindow } from "./screen_media";
// The app loads its screens with a dynamic import.
beforeAll(() => preload("screens/today", "screens/views", "screens/calendar", "screens/pages", "screens/ai_anchored", "screens/ai_sign_in"));

vi.mock("../src/platform.js", async (original) => ({ ...(await original<object>()), openExternal: vi.fn(), localFs: () => null }));
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const wait = (ms = 50) => new Promise((r) => setTimeout(r, ms));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const found = (selector: string) => vi.waitFor(() => document.querySelector<HTMLElement>(selector) ?? Promise.reject(new Error(`no ${selector}`)));
const QUESTION = "find the invoice in Gmail";

// A server where Gmail is signed out until the test signs in. It outlives a
// reload, as does the tab's sessionStorage.
function world(offer: Partial<Extract<AiBlock, { type: "sign_in" }>> = {}) {
  const ai = fakeAi(fakeServer({ aiEnabled: true }), []);
  const runs: AiRun[] = [];
  const asked: Record<string, any>[] = [];
  const it = { runs, asked, checks: 0, signedIn: false, refuse: null as string | null, session: memoryStorage(), store: null as unknown as Store };
  const persisted = memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" });
  const add = (body: Record<string, any>) => {
    const id = `r${runs.length + 1}`;
    const run = { id, conversation_id: body.conversation_id ?? id, prompt: body.prompt, reply: null, status: "running", error: null, question: null, actions: [], created_at: "2026-12-25T00:00:00Z" } as unknown as AiRun;
    runs.push(run);
    return run;
  };
  const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(url)).pathname.replace(/^\/api\/v1/, "");
    if (path === "/ai/settings") {
      it.checks += 1;
      const gmail = { id: "s1", name: "Gmail", enabled: true, status: it.signedIn ? "ready" : "needs_sign_in", last_error: null, tools: it.signedIn ? [{ name: "search" }] : [] };
      return json({ ai_enabled: true, ready: true, providers: [], servers: [gmail], ai_instructions: "" });
    }
    if (path === "/ai/servers/s1/sign_in") return json({ url: "https://accounts.example/sign-in" });
    if (path === "/ai/runs" && init.method === "POST") {
      const body = JSON.parse(String(init.body));
      asked.push(body);
      return it.refuse ? json({ error: it.refuse }, 409) : json(add(body), 202);
    }
    const [, id, conversation] = path.match(/^\/ai\/runs\/(r\d+)(\/conversation)?$/) ?? [];
    if (id) return json(conversation ? runs.filter((r) => r.conversation_id === id) : runs.find((r) => r.id === id));
    return ai.fetch(url, init);
  };
  const load = async () => {
    location.hash = "#/inbox";
    it.store = new Store(persisted, { fetch, session: it.session });
    render(() => <App store={it.store} />);
    await it.store.refresh();
    await found(".app");
    await wait();
  };
  // The page goes away without running any clean-up, so what the tab kept is
  // read first.
  const reload = async () => {
    const kept = Object.fromEntries(["ai_cards", "sign_in_presses"].flatMap((key) => {
      const value = it.session.getItem(key);
      return value == null ? [] : [[key, value]];
    }));
    it.store.stop();
    cleanup();
    setAskMode(false);
    document.body.replaceChildren();
    it.session = memoryStorage(kept);
    await load();
  };
  const finish = (id: string, blocks: AiBlock[]) => Object.assign(runs.find((r) => r.id === id)!, { status: "done", reply: "Done.", blocks });
  const offerSignIn = () => finish("r1", [{ type: "text", text: "I can't look in Gmail." }, { type: "sign_in", id: "s1", name: "Gmail", ...offer }]);
  return Object.assign(it, { add, load, reload, finish, offerSignIn });
}

const answer = () => document.querySelector<HTMLElement>(".ai-card, .ai-answer");
const line = () => answer()?.querySelector(".uc-notice-line")?.textContent;
const button = (label: string) => [...(answer()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === label);
const back = () => window.dispatchEvent(new Event("focus"));
const says = (text: string) => vi.waitFor(() => expect(line()).toContain(text));

function send(input: HTMLTextAreaElement, text: string) {
  fireEvent.input(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Enter" });
}

// Asks about a task, and gets the answer that offers the sign-in.
async function ask(w: ReturnType<typeof world>, box = ".ai-card textarea") {
  await w.load();
  fireEvent.focusIn(document.querySelector('.content [data-ref="task:t1"]')!);
  if (box.startsWith(".ai-card")) fireEvent.keyDown(await found(".ai-pill-ask .ai-knob"), { key: "Enter" });
  else fireEvent.keyDown(document.activeElement || document, { key: "j", ctrlKey: true });
  send(await found(box) as HTMLTextAreaElement, QUESTION);
  await vi.waitFor(() => expect(w.asked).toHaveLength(1));
  w.offerSignIn();
  await says("Gmail Signed out");
}

async function pressSignIn() {
  const signIn = button("Sign in")!;
  expect(signIn.getAttribute("aria-label")).toBe("Sign in to Gmail");
  fireEvent.click(signIn);
  await vi.waitFor(() => expect(openExternal).toHaveBeenCalledWith("https://accounts.example/sign-in"));
  await wait();
}

let open: ReturnType<typeof world> | null = null;
const start = (offer?: Parameters<typeof world>[0]) => (open = world(offer));

beforeEach(() => { vi.mocked(openExternal).mockReset(); });
afterEach(() => {
  open?.store.stop();
  open = null;
  cleanup();
  setAskMode(false);
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  location.hash = "";
});

describe("a sign-in offered in an answer", () => {
  it("runs the question again once after the member signed in", async () => {
    const w = start();
    await ask(w);
    await pressSignIn();
    back();
    await says("Sign-in not finished");
    expect(w.asked).toHaveLength(1);

    w.signedIn = true;
    back();
    back();
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    expect(w.asked[1]).toMatchObject({ prompt: QUESTION, conversation_id: "r1", after_sign_in: "r1", context: { task_ids: ["t1"] } });
    await vi.waitFor(() => expect(answer()!.querySelector(".ai-busy")).not.toBeNull());
    expect(line()).toContain("Gmail Signed in");

    w.finish("r2", [{ type: "text", text: "Here it is." }]);
    await vi.waitFor(() => expect(answer()!.textContent).toContain("Here it is."));
    back();
    await wait();
    expect(w.asked).toHaveLength(2);
  });

  it("checks every 5 seconds during the sign-in, and stops once the member is back without it", async () => {
    const w = start();
    await ask(w);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      await pressSignIn();
      const before = w.checks;
      vi.advanceTimersByTime(5000);
      await vi.waitFor(() => expect(w.checks).toBe(before + 1));
      await wait();

      back();
      await says("Sign-in not finished");
      await wait();
      const after = w.checks;
      vi.advanceTimersByTime(5000);
      await wait();
      expect(w.checks).toBe(after);
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes on after the sign-in replaced the page", async () => {
    const w = start();
    await ask(w);
    await pressSignIn();
    w.signedIn = true;
    await w.reload();
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    expect(w.asked[1]).toMatchObject({ after_sign_in: "r1", context: { task_ids: ["t1"] } });
  });

  it("waits for Try again when the member signed in somewhere else", async () => {
    const w = start();
    await ask(w);
    await w.reload();
    await says("Gmail Signed out");
    back();
    await wait();
    expect(line()).toContain("Signed out");

    w.signedIn = true;
    back();
    await says("Gmail Signed in");
    await wait();
    expect(w.asked).toHaveLength(1);
    fireEvent.click(button("Try again")!);
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    expect(w.asked[1]).toMatchObject({ after_sign_in: "r1" });
  });

  it("doesn't repeat a run that changed something, and Try again sends its question as a new message", async () => {
    const w = start({ acted: true });
    await ask(w);
    await pressSignIn();
    w.signedIn = true;
    back();
    await says("Gmail Signed in");
    await wait();
    expect(w.asked).toHaveLength(1);
    fireEvent.click(button("Try again")!);
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    expect(w.asked[1]).toMatchObject({ prompt: QUESTION, conversation_id: "r1" });
    expect(w.asked[1]).not.toHaveProperty("after_sign_in");
  });

  it.each([["a card", ".ai-card textarea"], ["the write box of a narrow window", ".today-tray textarea"]])("leaves the question alone when the member typed another message in %s", async (_, box) => {
    const w = start();
    if (box.startsWith(".today")) narrowWindow();
    await ask(w, box);
    await pressSignIn();
    fireEvent.input(document.querySelector(box)!, { target: { value: "never mind" } });
    w.signedIn = true;
    back();
    await vi.waitFor(() => expect(button("Try again")).toBeDefined());
    await wait();
    expect(w.asked).toHaveLength(1);
  });

  it("shows the second run that another window started", async () => {
    const w = start();
    await ask(w);
    await pressSignIn();
    w.add({ conversation_id: "r1", prompt: QUESTION });
    w.refuse = "This question already ran again.";
    w.signedIn = true;
    back();
    await vi.waitFor(() => expect(w.asked).toHaveLength(2));
    w.finish("r2", [{ type: "text", text: "Here it is." }]);
    await vi.waitFor(() => expect(answer()!.textContent).toContain("Here it is."));
    expect(answer()!.querySelector(".ai-error")).toBeNull();
    expect(w.runs).toHaveLength(2);
  });
});

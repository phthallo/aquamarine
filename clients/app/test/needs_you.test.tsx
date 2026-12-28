// @vitest-environment jsdom
import { describe, it, expect, vi, onTestFinished, beforeAll, beforeEach, afterEach } from "vitest";
import { render } from "solid-js/web";
import { fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import NeedsYou, * as screen from "../src/screens/needs_you";
import { TimelineScreen } from "../src/screens/today_timeline";
import { NoteProposal } from "../src/screens/ai_inline";
import { undoReceipt } from "../src/screens/receipts";
import { RunsTab } from "../src/screens/workflows/runs_tab";
import { bulkWithUndo, decideWithUndo } from "../src/ui/proposal-row";
import { watchFocus } from "../src/focus_return";
import { dismissQuestion, needsCount, putOff, refreshNeeds, setQuestionToShow, setTitle, takeBack, waitingCards } from "../src/needs";
import * as needs from "../src/needs";
import { needsWords } from "../src/needs_words";
import { askDetail, askLater, askTitle, dismissAskLater, keepAskLater, openAskLater, type AskItem } from "../src/ask_later";
import { PERSON_RULES } from "../src/ai_answers";
import { CORE, keysFor } from "../src/collection_keys";
import { loadAccepted, saveAccepted, type Accepted } from "../src/screens/suggest_records";
import { clearNote } from "../src/notify";
import { fmtTime, setDateFormat, setWorkspaceClock } from "../src/format";
import { timePassed } from "../src/event_times";
import { wasmReady } from "../src/wasm";
import { shiftDay } from "../src/recurrence";
import titles from "./change_titles.json";
import type { Nav } from "../src/screens/shell";
import type { Receipt } from "../src/activity";
import type { AiAction, AiRun, CalendarEvent, LeftOffItem } from "../src/types";
import { encryptPages } from "./account_key_fixture";

const task = (id: string, title: string, run_id?: string) => ({ id, run_id, tool: "tasks_create", summary: `Add task “${title}”`, arguments: { title } });
const question = { kind: "question", id: "r9", at: "2026-11-03T07:00:00Z", workflow_name: "Inbox", question: { text: "Which project?", options: ["Home", "Work"] }, conversation_id: "c9" };

type Fetch = typeof fetch;

// The store and Today import these modules late, and would get second copies once a test
// has reset the modules.
vi.doMock("../src/needs", () => needs);
vi.doMock("../src/screens/needs_you", () => screen);

// `changes`: in place of the three that wait by default.
async function open(more: object[] = [], { fail, changes = [task("a1", "Call the bank", "r1"), task("a2", "Pay rent", "r1"), task("a3", "Water the plants")], ...options }: Record<string, unknown> & { changes?: object[]; fail?: Record<string, string> } = { needs: [question] }, wrap: (fetch: Fetch) => Fetch = (f) => f) {
  const server = fakeServer(options);
  server.me.user.ai_enabled = true;
  // Two changes from one run, and one an MCP client proposed alone.
  const ai = fakeAi(server, [...changes, ...more], { saved: true, ...(fail && { fail }) });
  const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
  const store = new Store(storage, { fetch: wrap(ai.fetch) });
  await store.refresh();
  await store.ai.loadProposals();
  // Today's page, with the tab that was clicked to show the list.
  const el = document.createElement("div");
  el.className = "page";
  const tab = el.appendChild(document.createElement("button"));
  document.body.append(el);
  const slot = el.appendChild(document.createElement("div"));
  const nav = { go: vi.fn(), task: vi.fn(), ai: vi.fn() };
  // Which groups are open is this device's, kept in localStorage.
  localStorage.clear();
  let dispose = render(() => <NeedsYou store={store} nav={nav as unknown as Nav} />, slot);
  // Leaves the tab and comes back, as switching tabs does.
  const remount = () => {
    dispose();
    dispose = render(() => <NeedsYou store={store} nav={nav as unknown as Nav} />, slot);
  };
  onTestFinished(() => { dispose(); el.remove(); store.stop(); });
  const cards = () => [...el.querySelectorAll<HTMLElement>("[data-need]")];
  return { server, ai, store, storage, el, tab, cards, nav, remount, leave: () => dispose() };
}

// The words a node shows, a space between each element's.
const text = (node: Element | null | undefined) => {
  if (!node) return undefined;
  const walk = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  while (walk.nextNode()) parts.push(walk.currentNode.textContent ?? "");
  return parts.join(" ").replace(/\s+/g, " ").replace(/ ,/g, ",").trim();
};
const asks = (tool: string, summary: string, args: object, more = {}) => ({ id: "s1", client: "Claude", tool, summary, arguments: args, ...more });
const buttonIn = (node: Element, label: string) => [...node.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label)!;
// The page's filled buttons.
const filled = (el: Element) => [...el.querySelectorAll<HTMLButtonElement>("button[data-variant='default']")];

describe("Needs you", () => {
  // A task agent's pass needs no model, so its Ask changes wait with AI off.
  it("loads the waiting changes with AI off", async () => {
    const server = fakeServer({ needs: [question] });
    server.me.user.ai_enabled = false;
    const ai = fakeAi(server, [task("a1", "Focus", "r1")], { saved: true });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    onTestFinished(() => store.stop());
    await store.refresh();
    // The change and the question: the next test starts with no answer due.
    await vi.waitFor(() => expect(needsCount(store)).toBe(2));
  });

  it("dismisses a question with Undo, and tells the server as the tab is left", async () => {
    const sent: string[] = [];
    const { el, store, cards, remount } = await open([], undefined, (fetch) => async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (!path.endsWith("/dismiss_question")) return fetch(url, init);
      sent.push(`${init?.method} ${path.replace("/api/v1", "")}`);
      return new Response(null, { status: 204 });
    });
    const asked = () => cards().find((c) => c.textContent!.includes("Which project?"));
    await vi.waitFor(() => expect(cards()).toHaveLength(3));
    buttonIn(asked()!, "Dismiss").click();
    await vi.waitFor(() => expect(text(el.querySelector(".needs-done"))).toBe("Dismissed “Which project?” Undo"));
    expect(needsCount(store)).toBe(2);
    buttonIn(el.querySelector(".needs-done")!, "Undo").click();
    await vi.waitFor(() => expect(asked()).toBeTruthy());
    expect(needsCount(store)).toBe(3);
    expect(sent).toEqual([]);
    asked()!.focus();
    fireEvent.keyDown(asked()!, { key: "d" });
    await vi.waitFor(() => expect(asked()).toBeUndefined());
    remount();
    await vi.waitFor(() => expect(sent).toEqual(["POST /ai/runs/r9/dismiss_question"]));
    // A later test would lose the question to this answer.
    await vi.waitFor(() => expect(needs.remoteQuestions(store)).toEqual([]));
  });

  it.each([
    ["brings a question back when its dismiss fails", 500, 3],
    ["drops a question whose chat was deleted", 404, 2]
  ])("%s", async (_, status, count) => {
    let sent = 0;
    const { server, store, cards, remount } = await open([], undefined, (fetch) => async (url, init) => {
      if (!String(url).endsWith("/dismiss_question")) return fetch(url, init);
      sent++;
      if (status === 404) server.state.needs = [];
      return new Response(JSON.stringify({ error: "No" }), { status, headers: { "Content-Type": "application/json" } });
    });
    const asked = () => cards().find((c) => c.textContent!.includes("Which project?"));
    await vi.waitFor(() => expect(asked()).toBeTruthy());
    buttonIn(asked()!, "Dismiss").click();
    await vi.waitFor(() => expect(asked()).toBeUndefined());
    clearNote();
    remount();
    await vi.waitFor(() => expect(sent).toBe(1));
    await vi.waitFor(() => expect(needsCount(store)).toBe(count));
    const failed = status !== 404;
    await vi.waitFor(() => expect(!!asked()).toBe(failed));
    expect(document.getElementById("note")?.hidden === false).toBe(failed);
  });

  it("opens at the question that was clicked, also one that this device has yet to load", async () => {
    const { server, cards, remount } = await open([], { needs: [{ ...question, id: "r8", question: { text: "Which room?", options: ["Main hall"] } }, question] });
    await vi.waitFor(() => expect(cards()).toHaveLength(4));
    setQuestionToShow("r9");
    await vi.waitFor(() => expect(document.activeElement?.textContent).toContain("Which project?"));
    (document.activeElement as HTMLElement).blur();
    server.state.needs.push({ ...question, id: "r7", question: { text: "Which day?", options: ["Friday"] } });
    setQuestionToShow("r7");
    remount();
    await vi.waitFor(() => expect(document.activeElement?.textContent).toContain("Which day?"));
    // Once only: the next visit starts at the top.
    (document.activeElement as HTMLElement).blur();
    remount();
    await vi.waitFor(() => expect(cards()).toHaveLength(5));
    expect(document.activeElement).toBe(document.body);
    // Dismissed a moment ago, its line's Undo stands in for the card.
    buttonIn(cards().find((c) => c.textContent!.includes("Which day?"))!, "Dismiss").click();
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Undo"));
    (document.activeElement as HTMLElement).blur();
    setQuestionToShow("r7");
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Undo"));
  });

  // As lazyScreen does, which mounts a screen before it is in the page.
  it("opens at a question it holds when mounted outside the page, without waiting for the server", async () => {
    let offline = false;
    const { store, cards, leave } = await open([], undefined, (fetch) => (url, init) => (offline ? new Promise<Response>(() => {}) : fetch(url, init)));
    await vi.waitFor(() => expect(cards()).toHaveLength(3));
    leave();
    offline = true;
    const page = document.createElement("div");
    setQuestionToShow("r9");
    const dispose = render(() => <NeedsYou store={store} nav={{ go: vi.fn() } as unknown as Nav} />, page);
    onTestFinished(() => { dispose(); page.remove(); });
    await Promise.resolve();
    document.body.append(page);
    await vi.waitFor(() => expect(document.activeElement).toBe(page.querySelector("[data-question=r9]")));
  });

  it("sends an answer to the capture box's question as that box, in the question's conversation", async () => {
    let run: { conversation_id?: string; context?: { capture?: boolean } } | undefined;
    const { cards } = await open([], { needs: [{ ...question, id: "r10", capture: true, question: { text: "Which review?", options: ["Home", "Work"] } }] }, (fetch) => async (url, init) => {
      if (String(url).endsWith("/ai/runs") && init?.method === "POST") run = JSON.parse(String(init.body));
      return fetch(url, init);
    });
    const asked = () => cards().find((c) => c.textContent!.includes("Which review?"));
    await vi.waitFor(() => expect(asked()).toBeTruthy());
    buttonIn(asked()!, "Home").click();
    await vi.waitFor(() => expect(asked()).toBeUndefined());
    expect(run).toMatchObject({ prompt: "Home", conversation_id: "c9", context: { capture: true } });
  });

  it("keeps a typed reply to a goal's question with the goal, and starts no run", async () => {
    const posts: [string, unknown][] = [];
    const goal = { ...question, id: "r11", workflow_name: "Goal keeper", question: { text: "What comes next?", options: ["Book a lesson"], goal_id: "g1" } };
    const { server, cards } = await open([], { needs: [goal] }, (fetch) => async (url, init) => {
      if (init?.method === "POST") posts.push([new URL(String(url)).pathname.replace("/api/v1", ""), JSON.parse(String(init.body || "null"))]);
      return fetch(url, init);
    });
    const asked = () => cards().find((c) => c.textContent!.includes("What comes next?"));
    await vi.waitFor(() => expect(text(asked()?.querySelector(".needs-from"))).toBe("Goal keeper asks"));
    buttonIn(asked()!, "Reply").click();
    const field = asked()!.querySelector<HTMLInputElement>("input")!;
    fireEvent.keyDown(field, { key: "Escape" });
    expect(document.activeElement).toBe(buttonIn(asked()!, "Reply"));
    buttonIn(asked()!, "Reply").click();
    fireEvent.input(asked()!.querySelector("input")!, { target: { value: " Scales first " } });
    fireEvent.submit(asked()!.querySelector("form")!);
    await vi.waitFor(() => expect(asked()).toBeUndefined());
    expect(posts).toEqual([["/goals/g1/keeper/answers", { run_id: "r11", text: "Scales first" }]]);
    expect(server.state.keepers.g1.earlier[0].text).toBe("Scales first");
  });

  // A question about the member, as `GET /needs` answers it.
  const aboutMe = (id: string, text: string, options: string[], about: object, unsaved: object | null = null) => ({
    kind: "question", id, at: "2026-11-03T07:00:00Z", workflow_name: null, capture: false, conversation_id: id,
    question: { text, options, goal_id: null, about: { ref: "aquamarine/project-p1", title: "Kitchen redo", shared: false, ...about }, unsaved }
  });

  it("keeps an answer there was no room for in the card", async () => {
    const { server, cards } = await open([], { needs: [aboutMe("q3", "What do you like about it?", [], { ref: "aquamarine/task-t1", title: "Evening run" })], memoryFull: true });
    const asked = () => cards().find((c) => c.dataset.question === "q3");
    await vi.waitFor(() => expect(asked()).toBeTruthy());
    buttonIn(asked()!, "Reply").click();
    fireEvent.input(asked()!.querySelector("input")!, { target: { value: "The quiet" } });
    fireEvent.submit(asked()!.querySelector("form")!);
    await vi.waitFor(() => expect(asked()!.querySelector("[role='alert']")).toBeTruthy());
    expect(asked()!.querySelector("input")!.value).toBe("The quiet");
    server.state.memoryFull = false;
    fireEvent.submit(asked()!.querySelector("form")!);
    await vi.waitFor(() => expect(asked()).toBeUndefined());
    expect(server.state.memberAnswers).toEqual({ q3: "The quiet" });
  });

  it("shows an answer that another visit could not save", async () => {
    const kept = { text: "The quiet", why: "“About me” is full.", page: null };
    const { cards } = await open([], { needs: [aboutMe("q4", "What do you like about it?", ["The quiet"], { ref: "aquamarine/task-t1", title: "Evening run" }, kept)] });
    const asked = () => cards().find((c) => c.dataset.question === "q4");
    await vi.waitFor(() => expect(asked()?.querySelector("input")?.value).toBe("The quiet"));
  });

  it("moves between cards with J and K from the tab just clicked, and accepts the card in focus with A", async () => {
    const { server, store, tab, cards } = await open();
    await vi.waitFor(() => expect(cards()).toHaveLength(3));
    tab.focus();
    for (const key of ["j", "j", "j", "k"]) fireEvent.keyDown(document.activeElement!, { key });
    expect(document.activeElement).toBe(cards()[1]);
    fireEvent.keyDown(cards()[1], { key: "a" });
    await vi.waitFor(() => expect(server.state.tasks.map((t: { title: string }) => t.title)).toContain("Water the plants"));
    await vi.waitFor(() => expect(needsCount(store)).toBe(2));
    expect(server.state.tasks.map((t: { title: string }) => t.title)).not.toContain("Call the bank");
    // Keys typed in a field are the field's, and keys from outside Today's page are not these.
    const field = document.createElement("input");
    cards()[0].append(field);
    fireEvent.keyDown(field, { key: "a" });
    const elsewhere = document.body.appendChild(document.createElement("button"));
    fireEvent.keyDown(elsewhere, { key: "a" });
    elsewhere.remove();
    await new Promise((r) => setTimeout(r, 20));
    expect(server.state.tasks.map((t: { title: string }) => t.title)).not.toContain("Call the bank");
  });

  // Two merged changes to one task read "…: due on" twice, with no values.
  it("shows the new values on a set's change lines, in the member's date format", async () => {
    const due = (id: string, day: string, more: object = {}) => ({ id, run_id: "rv", workflow_name: "Contradiction check", tool: "tasks_update", summary: `Change task “Venue walkthrough”: ${["due on", ...Object.keys(more).map((k) => k.replace(/_/g, " "))].sort().join(", ")}`, arguments: { id: "t1", due_on: day, ...more } });
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 20) });
    onTestFinished(() => { vi.useRealTimers(); });
    const { cards } = await open([due("v1", "2026-12-21"), due("v2", "2026-12-23", { priority: "high" })], { needs: [], preferences: { date_format: "month_day" } });
    const set = () => cards().find((c) => c.textContent!.includes("Venue walkthrough"));
    await vi.waitFor(() => expect(set()).toBeDefined());
    expect([...set()!.querySelectorAll(".needs-change-text")].map(text)).toEqual([
      "Move “Venue walkthrough” to Mon Dec 21",
      "Change task “Venue walkthrough”: due Wed Dec 23, priority"
    ]);
  });

  it("shows the card of a new event whose arguments are gone", async () => {
    const { cards } = await open([{ id: "n1", run_id: "rn", tool: "events_create", summary: "Create event “Fair” at Mon 21 Dec 10:00", arguments: null }], { needs: [], changes: [] });
    await vi.waitFor(() => expect(cards().map((c) => c.querySelector(".uc-label")!.textContent)).toEqual(["Create event “Fair” at Mon 21 Dec 10:00"]));
  });

  it("shows a plain workflow paused after 3 failed runs as a status line, whose Resume turns it back on and Runs opens", async () => {
    const paused = { kind: "paused", id: "w1", at: "2026-11-03T07:00:00Z", workflow_name: "Morning summary", error: "Gmail needs you to sign in again.", failure: { cause: "sign_in", service: "gmail" } };
    const workflow = { id: "w1", name: "Morning summary", instructions: "Sum up my day.", enabled: false, failures: 3, starts: [], conditions: null, last_run: null, next_run_at: null };
    const { server, store, el, nav } = await open([], { needs: [paused], workflows: [workflow] });
    const line = () => [...el.querySelectorAll<HTMLElement>(".needs-status .needs-status-line")].find((l) => l.textContent!.includes("Morning summary"));
    await vi.waitFor(() => expect(line()).toBeDefined());
    const why = buttonIn(line()!, "Why?");
    expect(why.getAttribute("aria-expanded")).toBe("false");
    why.click();
    await vi.waitFor(() => expect(text(line())).toContain("Gmail needs you to sign in again."));
    buttonIn(line()!, "Reconnect").click();
    expect(nav.go).toHaveBeenCalledWith("settings/integrations/gmail");
    why.click();
    await vi.waitFor(() => expect(text(line())).not.toContain("sign in"));
    const count = needsCount(store);

    buttonIn(line()!, "Runs").click();
    expect(nav.go).toHaveBeenCalledWith("workflows?workflow=w1");
    buttonIn(line()!, "Resume").click();
    await vi.waitFor(() => expect(line()).toBeUndefined());
    expect(server.state.requests.filter((r: { method: string; path: string }) => r.method === "PATCH" && r.path === "/workflows/w1").map((r: { body: unknown }) => r.body)).toEqual([{ enabled: true }]);
    expect(needsCount(store)).toBe(count - 1);
  });

  it("loads a run only on Why?, which tells what the member wrote when there is no reply, and loads it again after a failure", async () => {
    const loads: string[] = [];
    const wrote = (fetch: Fetch): Fetch => async (input, init) => {
      const id = /\/ai\/runs\/(r\d)$/.exec(String(input))?.[1];
      if (!id) return fetch(input, init);
      loads.push(id);
      if (loads.length === 1) return Response.json({ error: "Down" }, { status: 500 });
      // r2's message was cleared.
      return Response.json({ ...(await (await fetch(input, init)).json()), prompt: id === "r1" ? "sort out the bank and rent" : "" });
    };
    const { store, cards } = await open([task("a4", "Book the hall", "r2")], { needs: [] }, wrote);
    await vi.waitFor(() => expect(cards()).toHaveLength(3));
    store.changed();
    const card = (title: string) => cards().find((c) => c.textContent!.includes(title))!;
    const says = (title: string) => card(title).querySelector(".needs-why")?.textContent;
    // The change without a run came from an MCP client.
    expect(buttonIn(card("Water the plants"), "Why?")).toBeUndefined();
    await new Promise((r) => setTimeout(r, 50));
    expect(loads).toEqual([]);
    buttonIn(card("Pay rent"), "Why?").click();
    await vi.waitFor(() => expect(says("Pay rent")).toBe("Couldn't load this. Try again."));
    buttonIn(card("Pay rent"), "Why?").click();
    await vi.waitFor(() => expect(says("Pay rent")).toBe("You wrote: “sort out the bank and rent”"));
    buttonIn(card("Book the hall"), "Why?").click();
    await vi.waitFor(() => expect(says("Book the hall")).toBe("The message for this change isn't kept."));
    expect(loads).toEqual(["r1", "r1", "r2"]);
  });

  it("names a booking page's request by who sent it, with the visitor's message as outside text, no Why? and no conversation to open", async () => {
    const description = "Requested on [https://s/p/intro](https://s/p/intro) by Sam Lee (sam@example.com).\n\n> About the venue\n> [click](https://x) **now**\n";
    const booking = { id: "b1", run_id: "rb", booking: "Booking request from Sam Lee", tool: "events_create", summary: "Create event “Intro call with Sam Lee” at Mon 21 Dec 11:00", arguments: { title: "Intro call with Sam Lee", description } };
    const { cards, nav } = await open([booking]);
    await vi.waitFor(() => expect(cards()).toHaveLength(4));
    const card = cards().find((c) => c.textContent!.includes("Intro call"))!;
    expect(card.querySelector(".needs-from")!.textContent).toBe("Booking request from Sam Lee");
    const message = card.querySelector<HTMLElement>("[data-untrusted] .needs-message-text")!;
    expect(message.textContent).toBe("About the venue\n[click](https://x) **now**");
    expect(message.querySelector("a, strong")).toBeNull();
    expect([...card.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("Why?");
    card.focus();
    fireEvent.keyDown(card, { key: "e" });
    expect(nav.ai).not.toHaveBeenCalled();
  });

  it("says when a request's time went by while it waited, and fills Dismiss without moving it", async () => {
    const day = 86_400_000, at = (days: number) => new Date(Date.now() + days * day).toISOString();
    const booking = (id: string, name: string, starts: number) => ({
      id, run_id: `run-${id}`, created_at: at(-3), booking: `Booking request from ${name}`, tool: "events_create", summary: `Create event “Call with ${name}”`,
      arguments: { title: `Call with ${name}`, starts_at: at(starts), ends_at: at(starts + 0.02) }
    });
    const { cards, el, store } = await open([booking("b1", "Sam Lee", -1), booking("b2", "Ana Ruiz", 1)]);
    await vi.waitFor(() => expect(cards()).toHaveLength(5));
    const card = (name: string) => cards().find((c) => c.textContent!.includes(name))!;
    const buttons = (name: string) => [...card(name).querySelectorAll(".uc-decide button")].map((b) => b.textContent);
    expect(buttons("Sam Lee")).toEqual(["Add", "Dismiss"]);
    expect(text(card("Sam Lee"))).toContain("This time has passed.");
    expect(buttons("Ana Ruiz")).toEqual(["Add", "Dismiss"]);
    expect(card("Ana Ruiz").textContent).not.toContain("This time has passed.");
    card("Sam Lee").focus();
    await vi.waitFor(() => expect(filled(el)).toEqual([buttonIn(card("Sam Lee"), "Dismiss")]));
    fireEvent.keyDown(card("Sam Lee"), { key: "d" });
    await vi.waitFor(() => expect(store.ai.proposals.some((a) => a.id === "b1")).toBe(false));
    expect(text(el)).toContain("Dismissed “Create event ‘Call with Sam Lee’”");
  });

  it("counts a proposed event's time as passed only once it is over and was still to come when proposed", () => {
    const store = { timezone: "UTC", cachedEvents: () => [{ id: "e1", starts_at: "2026-12-24T10:00:00Z", ends_at: "2026-12-24T11:00:00Z" }] } as unknown as Store;
    const passed = (args: Record<string, unknown>, more: object = {}) =>
      timePassed(store, { id: "e", tool: "events_create", status: "proposed", created_at: "2026-12-20T00:00:00Z", arguments: args, ...more } as unknown as AiAction, Date.parse("2026-12-22T12:00:00Z"));
    const over = { starts_at: "2026-12-22T10:00:00Z", ends_at: "2026-12-22T11:00:00Z" };
    const table: [string, boolean, boolean][] = [
      ["over", true, passed(over)],
      ["under way", false, passed({ ...over, ends_at: "2026-12-22T13:00:00Z" })],
      ["a change with no time", false, passed({ id: "e1", title: "Call" }, { tool: "events_update" })],
      ["over before it was proposed", false, passed(over, { created_at: "2026-12-22T11:30:00Z" })],
      ["repeating", false, passed({ ...over, recurrence: "FREQ=WEEKLY" })],
      ["repeating, with a time to come", false, passed({ ...over, recurrence: "FREQ=DAILY;COUNT=2" })],
      ["repeating, over by its count", true, passed({ starts_at: "2026-12-21T10:00:00Z", ends_at: "2026-12-21T11:00:00Z", recurrence: "FREQ=DAILY;COUNT=2" })],
      ["repeating, over by its last day", true, passed({ starts_at: "2026-12-08T10:00:00Z", ends_at: "2026-12-08T11:00:00Z", recurrence: "FREQ=WEEKLY;UNTIL=20261224" })],
      ["repeating, with only a skipped day to come", true, passed({ ...over, recurrence: "FREQ=DAILY;COUNT=2", excluded_dates: ["2026-12-23"] })],
      ["repeating, with skipped days that aren't a list", false, passed({ ...over, recurrence: "FREQ=DAILY;COUNT=2", excluded_dates: {} })],
      ["repeating, with the next time years away", false, passed({ ...over, recurrence: "FREQ=YEARLY;INTERVAL=3;UNTIL=20400101" })],
      ["repeating, up to the last year there is", false, passed({ starts_at: "9999-03-05T10:00:00Z", ends_at: "9999-03-05T11:00:00Z", recurrence: "FREQ=YEARLY;COUNT=3" })],
      ["a rule sent as a list", true, passed({ ...over, recurrence: ["FREQ=DAILY;COUNT=2"] })],
      ["repeating, over before it was proposed", false, passed({ starts_at: "2026-12-14T10:00:00Z", ends_at: "2026-12-14T11:00:00Z", recurrence: "FREQ=DAILY;COUNT=3" })],
      ["an all-day event that names its one day twice", false, passed({ starts_at: "2026-12-22T00:00:00Z", ends_at: "2026-12-22T00:00:00Z", all_day: true })],
      ["already added", false, passed(over, { status: "applied" })],
      ["a task", false, passed({ starts_at: over.starts_at }, { tool: "tasks_create" })]
    ];
    for (const [name, expected, got] of table) expect(got, name).toBe(expected);
  });

  // The server reads a time without an offset in the event's zone, else the
  // workspace's, and a move keeps the times it leaves out.
  it("reads a proposed event's times as the server does", () => {
    const store = (events: object[] = []) => ({ timezone: "Asia/Tokyo", cachedEvents: () => events as CalendarEvent[] }) as unknown as Store;
    const long = { id: "e1", starts_at: "2026-12-22T14:00:00Z", ends_at: "2026-12-22T18:00:00Z" };
    const passed = (args: object, events?: object[]) =>
      timePassed(store(events), { id: "a", tool: events ? "events_update" : "events_create", status: "proposed", created_at: "2026-12-20T00:00:00Z", arguments: args } as unknown as AiAction, Date.parse("2026-12-22T12:00:00Z"));
    const table: [string, boolean, boolean][] = [
      // 20:30 in Tokyo is 11:30 UTC.
      ["a time in the workspace's zone", true, passed({ starts_at: "2026-12-22T20:00:00", ends_at: "2026-12-22T20:30:00" })],
      ["the same time in the event's own zone", false, passed({ starts_at: "2026-12-22T20:00:00", ends_at: "2026-12-22T20:30:00", timezone: "UTC" })],
      // Midnight in Tokyo is 15:00 UTC the day before.
      ["a day alone that is still to come in the workspace's zone", false, passed({ starts_at: "2026-12-22", ends_at: "2026-12-23", all_day: true })],
      ["a day alone that is over there", true, passed({ starts_at: "2026-12-21", ends_at: "2026-12-22", all_day: true })],
      ["a move to an earlier start that keeps a later end", false, passed({ id: "e1", starts_at: "2026-12-22T10:00:00Z" }, [long])],
      ["a move of both times", true, passed({ id: "e1", starts_at: "2026-12-22T10:00:00Z", ends_at: "2026-12-22T11:00:00Z" }, [long])],
      ["a move of a repeating event", false, passed({ id: "e1", starts_at: "2026-12-22T10:00:00Z", ends_at: "2026-12-22T11:00:00Z" }, [{ ...long, recurrence: "FREQ=WEEKLY" }])],
      ["a move of an event this device doesn't have", false, passed({ id: "e1", starts_at: "2026-12-22T10:00:00Z", ends_at: "2026-12-22T11:00:00Z" }, [])]
    ];
    for (const [name, expected, got] of table) expect(got, name).toBe(expected);
  });

  it("shows a quiet line for each watched page that can't be read, whose Stop watching stops it", async () => {
    const watch = (id: string, site: string, failing: boolean) => ({ id, url: `https://${site}/news`, site, page_id: null, every_hours: 24, checked_at: null, changed_at: null, failures: failing ? 3 : 0, failing });
    const { server, el } = await open([], { needs: [], webWatches: [watch("w1", "gone.example", true), watch("w2", "fine.example", false)] });
    const line = () => el.querySelector<HTMLElement>("[data-watch]");
    await vi.waitFor(() => expect(line()?.textContent).toBe("Can't read gone.example to check it for changesStop watching"));
    expect(el.querySelectorAll("[data-watch]")).toHaveLength(1);
    [...line()!.querySelectorAll("button")].find((b) => b.textContent === "Stop watching")!.click();
    await vi.waitFor(() => expect(server.state.webWatches.map((w: { id: string }) => w.id)).toEqual(["w2"]));
    await vi.waitFor(() => expect(line()).toBeNull());
  });
});

describe("Needs you with agents and the Reviewer", () => {
  const stuck = { id: "ag1", name: "Stuck detector" };
  const agentTask = (id: string, title: string, run_id: string, agent: object, review?: object) => ({ ...task(id, title, run_id), agent, ...(review && { review }) });
  const night = [
    ...["s1", "s2", "s3", "s4"].map((run, i) => agentTask(`x${i}`, `Follow up ${i + 1}`, run, stuck)),
    agentTask("h1", "Walk the venue", "h", stuck, { kind: "duplicate", reason: "Already waiting from Merge finder.", held: true, merged_into: null, receipt_id: "rc1" }),
    agentTask("m1", "Book the caterer", "m", { id: "ag3", name: "Inbox sorter" }, { kind: "merged", reason: "Both move the venue's due date.", held: true, merged_into: "s1", receipt_id: "rc2" }),
    { ...agentTask("g1", "Link Budget", "g", { id: "ag2", name: "Link gardener" }), suggest_only: true }
  ];

  it("groups agents' sets under their name, three and Show N more, keeps what the Reviewer held behind a status link, and leaves a Suggest workflow's out", async () => {
    const undone: string[] = [];
    const { el, store } = await open(night, { needs: [question] }, (fetch) => async (url, init) => {
      const put = /\/ai\/actions\/([^/]+)\/undo$/.exec(String(url));
      if (put && init?.method === "POST") {
        undone.push(put[1]);
        return new Response(JSON.stringify({ id: put[1], status: "undone" }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return fetch(url, init);
    });
    const group = () => el.querySelector<HTMLElement>("section.needs-group[aria-label='Stuck detector']")!;
    const button = (label: string) => buttonIn(group(), label);
    await vi.waitFor(() => expect(group()).not.toBeNull());
    // The run's set, the MCP change, the question and Stuck detector's 4 sets.
    expect(needsCount(store)).toBe(7);
    expect(el.textContent).not.toContain("Link Budget");
    expect(group().querySelectorAll("[data-need]")).toHaveLength(3);
    expect(button("Show 1 more").dataset.tone).toBe("quiet");
    expect(text(group().querySelector(".needs-agent-status"))).toBe("1 held back Show");
    // The merged set shows inside the older one, which names whose it was;
    // in a group the card has no source line, as the heading names the agent.
    const first = group().querySelector("[data-need]")!;
    expect(first.textContent).toContain("Book the caterer");
    expect(first.querySelector(".needs-from")).toBeNull();
    expect(text(first.querySelector(".needs-review"))).toBe("Includes Inbox sorter's change. Restore");

    button("Show").click();
    await vi.waitFor(() => expect(group().querySelector(".needs-held")).not.toBeNull());
    const held = group().querySelector<HTMLElement>(".needs-held")!;
    expect(held.querySelector(".needs-held-title")!.textContent).toBe("Add task “Walk the venue”");
    expect(held.querySelector(".needs-review")!.textContent).toBe("Held back: Already waiting from Merge finder. Restore");
    buttonIn(held, "Restore").click();
    await vi.waitFor(() => expect(needsCount(store)).toBe(8));
    expect(undone).toEqual(["rc1"]);
    expect(group().querySelector(".needs-agent-status")!.textContent).toBe("");
    expect(button("Show 2 more")).toBeDefined();

    // Restore on the merged card shows the merged set on its own again.
    buttonIn(group().querySelector("[data-need]")!, "Restore").click();
    await vi.waitFor(() => expect(needsCount(store)).toBe(9));
    expect(undone).toEqual(["rc1", "rc2"]);
  });

  describe("keeps the groups as they first showed while the tab is open", () => {
    const from = (id: string, title: string, workflow_name: string, more: object = {}) => ({ ...task(id, title, `run-${id}`), workflow_name, ...more });
    // Weekly review's older card came first, its newer one after Follow up's.
    const two = [from("w1", "Plan next week", "Weekly review"), from("f1", "Call Maya", "Follow up"), from("w2", "Clear the inbox", "Weekly review")];
    async function begin(changes: object[] = two) {
      // What the server holds later, newest first.
      let later: object[] = [];
      const at = await open([], { needs: [], changes }, (fetch) => async (url, init) => {
        const { pathname, searchParams } = new URL(String(url));
        const asked = pathname.endsWith("/ai/actions") && searchParams.get("status") === "proposed";
        if (asked && later.length) return Response.json(later.map((a) => ({ ...a, status: "proposed" })));
        return fetch(url, init);
      });
      onTestFinished(watchFocus());
      const { el, store } = at;
      const group = (name: string) => el.querySelector<HTMLElement>(`section.needs-group[aria-label='${name}']`)!;
      // Each group's name, with "open" when it is.
      const groups = () => [...el.querySelectorAll<HTMLElement>("section.needs-group")].map((g) => g.getAttribute("aria-label") + (g.hasAttribute("data-open") ? " open" : ""));
      const press = (name: string, label: string) => {
        const button = buttonIn(group(name), label);
        button.focus();
        button.click();
      };
      const arrive = async (...actions: object[]) => {
        later = actions;
        await store.ai.loadProposals(true);
      };
      const line = (name: string) => text(group(name)?.querySelector(".needs-done"));
      const saved = () => localStorage.getItem("aquamarine.needs-open");
      await vi.waitFor(() => expect(groups().length).toBeGreaterThan(0));
      return { ...at, group, groups, press, arrive, line, saved };
    }

    it("when the older card of the first one is dismissed, with its Undo in place, and puts one that arrives last", async () => {
      const { group, groups, press, arrive, line, saved } = await begin();
      expect(groups()).toEqual(["Weekly review open", "Follow up"]);
      const first = group("Weekly review");
      press("Weekly review", "Dismiss");
      await vi.waitFor(() => expect(line("Weekly review")).toBe("Dismissed “Add task ‘Plan next week’” Undo"));
      expect(groups()).toEqual(["Weekly review open", "Follow up"]);
      expect(group("Weekly review")).toBe(first);
      await vi.waitFor(() => expect(document.activeElement).toBe(buttonIn(first, "Undo")));

      await arrive(from("s1", "Agenda for Monday", "Stand-up"));
      await vi.waitFor(() => expect(groups()).toEqual(["Weekly review open", "Follow up", "Stand-up"]));
      expect(document.activeElement).toBe(buttonIn(first, "Undo"));

      press("Weekly review", "Undo");
      await vi.waitFor(() => expect(first.querySelectorAll("[data-need]")).toHaveLength(2));
      expect(groups()).toEqual(["Weekly review open", "Follow up", "Stand-up"]);
      expect(saved()).toBeNull();
    });

    // The first group's one card is decided, and two folded groups are left.
    async function finished() {
      const rest = [from("f1", "Call Maya", "Follow up"), from("f2", "Book the caterer", "Follow up"), from("s1", "Agenda for Monday", "Stand-up")];
      const at = await begin([two[0], ...rest]);
      at.press("Weekly review", "Dismiss");
      await vi.waitFor(() => expect(at.line("Weekly review")).toContain("Undo"));
      expect(at.groups()).toEqual(["Weekly review open", "Follow up", "Stand-up"]);
      await vi.waitFor(() => expect(document.activeElement).toBe(buttonIn(at.group("Weekly review"), "Undo")));
      const key = (name: string, more: object = {}) => fireEvent.keyDown(document.activeElement!, { key: name, ...more });
      const settled = () => new Promise((done) => setTimeout(done, 550));
      const focused = () => document.activeElement?.closest("[data-need]")?.querySelector(".uc-label")?.textContent;
      return { ...at, rest, key, settled, focused };
    }

    it.each(["a", "d"])("until %s opens the next folded one, which decides nothing until it is pressed again", async (name) => {
      const { store, el, groups, arrive, line, saved, rest, key, settled, focused } = await finished();
      key(name);
      expect(groups()).toEqual(["Weekly review open", "Follow up open", "Stand-up"]);
      expect(focused()).toBe("Add task “Call Maya”");
      expect(JSON.parse(saved()!)).toEqual({ "workflow:Follow up": true });
      // One that comes first on the page takes neither the focus nor the press.
      await arrive(task("n1", "Order paper"), ...rest);
      await vi.waitFor(() => expect(el.textContent).toContain("Order paper"));
      key(name);
      await settled();
      key(name, { repeat: true });
      await new Promise((done) => setTimeout(done, 50));
      expect([needsCount(store), focused()]).toEqual([4, "Add task “Call Maya”"]);

      key(name);
      await vi.waitFor(() => expect(needsCount(store)).toBe(3));
      expect(line("Follow up")).toBe(name === "a" ? "Added task “Call Maya” Undo" : "Dismissed “Add task ‘Call Maya’” Undo");
      expect(groups()).toEqual(["Weekly review open", "Follow up open", "Stand-up"]);
    });

    it("until A opens one whose first card is a message, which gets the focus once it has loaded", async () => {
      const message = from("m1", "", "Follow up", { tool: "u1__slack_send_message", summary: "Send a message in Slack", server: "Slack", remote: true, arguments: { message: "Friday works." }, reply: { service: "Slack", draft: false, field: "message", limit: 5000, direct: false, text: "Friday works.", state: "waiting", started_at: null } });
      const { store, group, groups, arrive, rest, key, settled } = await finished();
      await arrive(...rest, message);
      await vi.waitFor(() => expect(needsCount(store)).toBe(4));
      key("a");
      expect(groups()).toEqual(["Weekly review open", "Follow up open", "Stand-up"]);
      key("a");
      await vi.waitFor(() => expect(document.activeElement).toBe(group("Follow up").querySelector("[data-reply]")));
      key("a");
      await settled();
      expect([needsCount(store), group("Follow up").textContent!.includes("Sending…")]).toEqual([4, false]);
    });

    it("also on A and D while typing, in a dialog, in another pane and in the ten-minute run, and on E", async () => {
      const { el, store, groups, key, settled } = await finished();
      const outside = document.body.appendChild(document.createElement("div"));
      onTestFinished(() => outside.remove());
      const field = el.appendChild(document.createElement("input"));
      const dialog = outside.appendChild(document.createElement("div"));
      dialog.setAttribute("role", "dialog");
      const pane = outside.appendChild(document.createElement("div"));
      pane.className = "page";
      for (const at of [field, dialog, pane]) for (const name of ["a", "d"]) fireEvent.keyDown(at, { key: name });
      key("e");
      expect(groups()).toEqual(["Weekly review open", "Follow up", "Stand-up"]);
      outside.remove();

      buttonIn(el, "10 minutes").click();
      key("a");
      key("d");
      await settled();
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      // Too soon after the run to be meant for the list.
      key("a");
      expect(groups()).toEqual(["Weekly review open", "Follow up", "Stand-up"]);
      expect(needsCount(store)).toBe(3);
      await settled();
      key("a");
      expect(groups()).toEqual(["Weekly review open", "Follow up open", "Stand-up"]);
    });
  });

  it("leaves a Dismissed line with Undo for a dismissed set, which puts its changes back", async () => {
    const decided: string[] = [];
    const { el, store } = await open([agentTask("x1", "Follow up", "s1", stuck)], { needs: [] }, (fetch) => async (url, init) => {
      if (String(url).includes("/ai/actions/batch")) {
        const body = JSON.parse(String(init!.body));
        decided.push(`${body.decision} ${body.ids}`);
      }
      return fetch(url, init);
    });
    const group = () => el.querySelector<HTMLElement>("section.needs-group[aria-label='Stuck detector']")!;
    await vi.waitFor(() => expect(group()?.querySelector("[data-need]")).toBeTruthy());
    const count = needsCount(store);
    group().querySelector<HTMLElement>("[data-need]")!.focus();
    fireEvent.keyDown(document.activeElement!, { key: "d" });
    await vi.waitFor(() => expect(text(group().querySelector(".needs-done"))).toBe("Dismissed “Add task ‘Follow up’” Undo"));
    expect(group().querySelector("[data-need]")).toBeNull();
    expect(needsCount(store)).toBe(count - 1);
    // Focus left with the card, so Undo has it.
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Undo"));
    (document.activeElement as HTMLButtonElement).click();
    await vi.waitFor(() => expect(group().querySelector("[data-need]")).not.toBeNull());
    expect(group().querySelector(".needs-done")).toBeNull();
    expect(needsCount(store)).toBe(count);
    expect(decided).toEqual(["skip x1", "reopen x1"]);
  });

  it("shows the offer of Auto in its agent's group with Turn on Auto, and a dismissed one points to its workflow", async () => {
    const decided: string[] = [];
    const closer = { id: "ag5", name: "Close-out" };
    const offer = { id: "o1", run_id: "t1", tool: "workflows_set_level", agent: closer, arguments: { workflow: "w5", level: "auto", before: "ask" },
      summary: "You accepted all of Close-out's changes 6 times in 2 weeks. Let it save without asking?" };
    const { el, nav } = await open([offer], { needs: [] }, (fetch) => async (url, init) => {
      if (String(url).includes("/ai/actions/batch")) {
        const body = JSON.parse(String(init!.body));
        decided.push(`${body.decision} ${body.ids}`);
      }
      return fetch(url, init);
    });
    const group = () => el.querySelector<HTMLElement>("section.needs-group[aria-label='Close-out']")!;
    const card = () => group().querySelector<HTMLElement>("[data-need]");
    await vi.waitFor(() => expect(card()).toBeTruthy());
    expect(text(card())).toBe("You accepted all of Close-out's changes 6 times in 2 weeks. Let it save without asking? Turn on Auto Dismiss");
    buttonIn(card()!, "Dismiss").click();
    await vi.waitFor(() => expect(text(group().querySelector(".needs-done"))).toBe("You can turn on Auto in Workflows Undo"));
    buttonIn(group().querySelector(".needs-done")!, "Workflows").click();
    expect(nav.go).toHaveBeenCalledWith("workflows?workflow=w5");
    buttonIn(group().querySelector(".needs-done")!, "Undo").click();
    await vi.waitFor(() => expect(card()).toBeTruthy());
    buttonIn(card()!, "Turn on Auto").click();
    await vi.waitFor(() => expect(decided).toEqual(["skip o1", "reopen o1", "accept o1"]));
  });

  // The server strips a device run's dismissed change and can't reopen it.
  it("holds the dismiss of a device run's change until its line goes, so Undo needs no server", async () => {
    const decided: string[] = [];
    const read = { ...agentTask("x1", "Follow up", "s1", stuck), read_updated_at: "2026-12-19T06:00:00Z" };
    const { el, store, remount } = await open([read], { needs: [] }, (fetch) => async (url, init) => {
      if (String(url).includes("/ai/actions/batch")) decided.push(JSON.parse(String(init!.body)).decision);
      return fetch(url, init);
    });
    const group = () => el.querySelector<HTMLElement>("section.needs-group[aria-label='Stuck detector']");
    await vi.waitFor(() => expect(group()?.querySelector("[data-need]")).toBeTruthy());
    const count = needsCount(store);
    buttonIn(group()!, "Dismiss").click();
    await vi.waitFor(() => expect(group()?.querySelector(".needs-done")).toBeTruthy());
    expect(needsCount(store)).toBe(count - 1);
    buttonIn(group()!.querySelector(".needs-done")!, "Undo").click();
    await vi.waitFor(() => expect(group()?.querySelector("[data-need]")).toBeTruthy());
    expect(needsCount(store)).toBe(count);

    buttonIn(group()!, "Dismiss").click();
    await vi.waitFor(() => expect(group()?.querySelector(".needs-done")).toBeTruthy());
    expect(decided).toEqual([]);
    // Leaving the tab sends it.
    remount();
    await vi.waitFor(() => expect(decided).toEqual(["skip"]));
  });

  it("puts the tasks Stuck detector flagged first in its group, where Split asks the model, Keep clears one, and Split goes with AI off", async () => {
    const flagged = (task_id: string, title: string) => ({ task_id, title, parent_id: null, reason: "moved", moves: 4, due_on: "2026-12-12", flagged_at: "2026-12-19T06:00:00Z", agent: { id: stuck.id, name: stuck.name } });
    const { el, store, server } = await open([agentTask("x1", "Follow up", "s1", stuck)], { needs: [], stuck: [flagged("t1", "Venue walkthrough"), flagged("t2", "Renew passport"), flagged("t3", "Plan offsite"), { ...flagged("s1", "Book the bus"), parent_id: "t3" }] });
    const group = () => el.querySelector<HTMLElement>("section.needs-group[aria-label='Stuck detector']")!;
    const card = (id: string) => group().querySelector<HTMLElement>(`[data-stuck='${id}']`);
    const buttons = (id: string) => [...card(id)!.querySelectorAll("button")].map((b) => b.textContent);
    await vi.waitFor(() => expect(card("t1")).not.toBeNull());
    expect(group().querySelector("[data-need]")).toBe(card("t1"));
    expect(card("t1")!.querySelector(".needs-why")!.textContent).toMatch(/^Moved 4 times · due /);
    expect(buttons("t1")).toEqual(["Venue walkthrough", "Split", "Give to agent", "Drop", "Keep"]);
    // Two runs' sets, the MCP change, and the four stuck tasks.
    expect(needsCount(store)).toBe(7);

    [...card("t1")!.querySelectorAll("button")].find((b) => b.textContent === "Keep")!.click();
    await vi.waitFor(() => expect(card("t1")).toBeNull());
    expect(server.state.stuckKept).toEqual(["t1"]);

    [...card("t2")!.querySelectorAll("button")].find((b) => b.textContent === "Split")!.click();
    await vi.waitFor(() => expect(card("t2")).toBeNull());
    expect(server.state.stuckSplit).toEqual(["t2"]);

    // A subtask can't have subtasks.
    expect(buttons("s1")).toEqual(["Book the bus", "Give to agent", "Drop", "Keep"]);

    server.me.user.ai_enabled = false;
    await store.refresh();
    await vi.waitFor(() => expect(buttons("t3")).toEqual(["Plan offsite", "Give to agent", "Drop", "Keep"]));
  });

  it("shows Waiting-on's drafted follow-up in its group, where Copy copies the words and Mark sent clears it", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const waiting = { id: "ag4", name: "Waiting-on" };
    const draft = { id: "f1", task_id: "t9", title: "Contract back from Maya", person_ref: "people/p1", person: "Maya Okafor", text: "Hi Maya, checking in on the contract. Any news?", created_at: "2026-12-19T09:00:00Z", agent: waiting };
    const { el, store, server } = await open([], { needs: [], followUps: [draft] });
    const card = () => el.querySelector<HTMLElement>("section.needs-group[aria-label='Waiting-on'] [data-follow-up='f1']");
    await vi.waitFor(() => expect(card()).not.toBeNull());
    expect(card()!.querySelector(".needs-why")!.textContent).toBe("Waiting on Maya Okafor");
    expect(card()!.querySelector(".follow-up-text")!.textContent).toBe(draft.text);
    expect(needsCount(store)).toBe(3);
    const button = (label: string) => [...card()!.querySelectorAll("button")].find((b) => b.textContent === label)!;
    button("Copy").click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(draft.text));
    expect(server.state.followUpsSent).toEqual([]);
    button("Mark sent").click();
    await vi.waitFor(() => expect(card()).toBeNull());
    expect(server.state.followUpsSent).toEqual(["f1"]);
  });

  it("shows each talk People pages found as its own row, where Add logs it and ✕ dismisses it with its own Undo", async () => {
    const decided: string[] = [];
    const { el } = await open([talk("p1", "Maya Chen", "budget"), talk("p2", "Sam Ito", "venue"), talk("p3", "Jo Park", "catering")], { needs: [] }, (fetch) => async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path.includes("/ai/actions/") && init?.method === "POST") {
        const body = init.body ? JSON.parse(String(init.body)) : {};
        decided.push(body.ids ? `${body.decision} ${body.ids}` : path.replace(/.*\/ai\/actions\//, ""));
      }
      return fetch(url, init);
    });
    const group = () => el.querySelector<HTMLElement>("section.needs-group[aria-label='People pages']")!;
    const row = (name: string) => [...group().querySelectorAll<HTMLElement>(".needs-small")].find((r) => r.textContent!.startsWith(name));
    await vi.waitFor(() => expect(row("Maya Chen")).toBeDefined());
    expect(group().querySelector(".uc-set")).toBeNull();
    expect(row("Maya Chen")!.querySelector(".needs-text")!.textContent).toBe("Maya Chen · last talked about: budget, 18 Dec");
    [...row("Maya Chen")!.querySelectorAll("button")].find((b) => b.textContent === "Add")!.click();
    await vi.waitFor(() => expect(row("Maya Chen")).toBeUndefined());
    // Two rows of one run, dismissed one after the other, keep a line each.
    row("Sam Ito")!.querySelector<HTMLButtonElement>("button[aria-label^='Dismiss']")!.click();
    await vi.waitFor(() => expect(row("Sam Ito")).toBeUndefined());
    row("Jo Park")!.querySelector<HTMLButtonElement>("button[aria-label^='Dismiss']")!.click();
    const lines = () => [...group().querySelectorAll(".needs-done")].map(text);
    await vi.waitFor(() => expect(lines()).toEqual(["Accepted “Maya Chen · last talked about: budget, 18 Dec” Undo", "Dismissed “Sam Ito · last talked about: venue, 18 Dec” Undo", "Dismissed “Jo Park · last talked about: catering, 18 Dec” Undo"]));
    buttonIn(group().querySelectorAll(".needs-done")[1]!, "Undo").click();
    await vi.waitFor(() => expect(row("Sam Ito")).toBeDefined());
    expect(lines()).toEqual(["Accepted “Maya Chen · last talked about: budget, 18 Dec” Undo", "Dismissed “Jo Park · last talked about: catering, 18 Dec” Undo"]);
    expect(decided).toEqual(["accept p1", "skip p2", "skip p3", "reopen p2"]);
  });
});

describe("Suggestions to answer", () => {
  const LONG = "Ask the hall about the projector, the spare chairs, the parking and who locks up after the meetup on friday";
  const device = (kind: AskItem["kind"], text: string, about: NonNullable<AskItem["about"]>): AskItem => ({ key: `local|date|${text}`, kind, text, about });
  const ai = (kind: AskItem["kind"], text: string, about: NonNullable<AskItem["about"]>, as?: AskItem["kind"]): AskItem => ({ key: `ai|${kind}|${text}`, kind, text, about, ...(as ? { as } : {}) });
  // Last, for one of each kind: what else can be proposed over the same words.
  const kinds: [string, AskItem, string | null, string, AskItem["about"]?][] = [
    ["a task from a day", device("task", "on friday", { title: "Call the landlord", day: "2027-01-15" }), "Add task “Call the landlord” from Week", "on friday", { title: "Call the landlord", day: "2027-01-22" }],
    ["a task over its whole sentence", ai("task", "Call the landlord", { title: "Call the landlord" }), "Add task “Call the landlord” from Week", ""],
    ["an event with a time", ai("event", "Dentist tuesday 2pm", { title: "Dentist", day: "2027-01-12", time: "14:00" }), "Add event “Dentist” from Week", "Dentist tuesday 2pm", { title: "Dentist", day: "2027-01-12", time: "02:00" }],
    ["a new person", ai("person", "Sam", { names: ["Sam"], record: null }), "Add person “Sam” from Week", "", { names: ["Sam Ito"], record: null }],
    ["a person named as a month", ai("person", "April", { names: ["April"], record: null }), "Add person “April” from Week", ""],
    ["a person already in People", ai("person", "Sam", { names: ["Sam"], record: "people/s1" }, "link"), "Link “Sam” in Week", ""],
    ["a new note", ai("note", "Trip budget", { names: ["Trip budget"], record: null }), "Add note “Trip budget” from Week", ""],
    ["a link", device("link", "Trip", { names: ["Trip", "Trip budget"], record: "n7" }), "Link “Trip” in Week", "", { names: ["Trip", "Trip budget"], record: "n8" }],
    ["a tag", device("link", "budget", { names: ["budget"], record: "#budget" }), "Tag “budget” in Week", ""],
    ["a link to a note named by a number", device("link", "42", { names: ["42"], record: "n8" }), "Link “42” in Week", ""],
    ["a task that is a link to an open one", ai("task", "Pay rent", { title: "Pay rent" }, "link"), "Link “Pay rent” in Week", ""],
    ["only a date", device("task", "Sun 17 Jan 2027", { title: "" }), null, ""],
    ["only the number of a day", device("task", "17", { title: "17" }), null, ""],
    ["a link on a date", device("link", "17 January", { names: ["17 January", "2027-01-17"], record: "n9" }), null, ""]
  ];
  const later = (sealed: boolean, ...items: AskItem[]) => {
    const store = { accountId: sealed ? "sealed" : "plain", read: () => JSON.stringify({ plain: {} }), changed: () => {} } as unknown as Store;
    onTestFinished(() => { keepAskLater(store, "n1", [], sealed); localStorage.clear(); });
    keepAskLater(store, "n1", items, sealed);
    return askLater(store);
  };

  it.each(kinds)("names %s", (_, item, title, detail) => {
    for (const sealed of [false, true]) {
      const list = later(sealed, item);
      expect(list.map((a) => [askTitle(a, "Week"), askDetail(a)])).toEqual(title ? [[title, detail]] : []);
      expect(localStorage.getItem(`aquamarine.ask-later.${sealed ? "sealed" : "plain"}`)?.includes(item.text) ?? false).toBe(!sealed && !!title);
    }
  });

  // Each is kept twice, as an older version could, in storage or in memory.
  it.each(kinds.flatMap(([name, item, , , other]) => (other ? [false, true].map((sealed) => [name, sealed ? "memory" : "storage", item, other] as const) : [])))("answers two suggestions over the same words apart: %s, in %s", async (_, where, item, other) => {
    const { store, el } = await open([], { needs: [], changes: [], pages: [{ id: "n1", title: "Week", body: "" }] });
    await vi.waitFor(() => expect(keysFor(store).loaded).toBe(true));
    onTestFinished(() => { keepAskLater(store, "n1", [], false); localStorage.clear(); });
    const items = [item, { ...item, about: other }];
    keepAskLater(store, "n1", items, where === "memory");
    expect(askLater(store).map((a) => a.about)).toEqual([item.about, other]);
    // A rename changes a record's names only.
    const copies = items.map((i) => ({ ...i, pageId: "n1", ...(item.kind === "person" ? { rules: PERSON_RULES } : {}), ...(i.about!.record ? { about: { ...i.about, names: ["Renamed"] } } : {}) }));
    localStorage.setItem("aquamarine.ask-later.a1", JSON.stringify([...copies, ...copies]));
    store.changed();
    const rows = () => el.querySelectorAll("[aria-label='Suggestions to answer'] .needs-small");
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    expect(needsCount(store)).toBe(2);
    const [first, second] = waitingCards(store);
    await putOff(store, first);
    expect(waitingCards(store)).toEqual([second]);
    await takeBack(store, first);
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const dismiss = () => rows()[0].querySelector<HTMLButtonElement>("[aria-label^='Dismiss']")!.click();
    dismiss();
    await vi.waitFor(() => expect(waitingCards(store)).toEqual([second]));
    buttonIn(el.querySelector(".needs-done")!, "Undo").click();
    await vi.waitFor(() => expect(waitingCards(store)).toEqual([first, second]));
    dismissAskLater(store, askLater(store)[0]);
    expect(waitingCards(store)).toEqual([second]);
  });

  const friday = { title: "Standup", day: "2027-01-15" };
  const call = (day?: string, time?: string) => ai("task", "Call Sam", { title: "Call Sam", ...(day ? { day } : {}), ...(time ? { time } : {}) });
  const [first, dayless, second, timed] = [call("2027-01-15"), call(), call("2027-01-22"), call("2027-01-15", "14:00")];
  it.each<[string, AskItem[], AskItem[]]>([
    ["a task and an event with one title and day", [device("task", "friday", friday), device("event", "friday", friday)], [device("task", "friday", friday), device("event", "friday", friday)]],
    ["one without a day between two days", [first, dayless, second], [first, second]],
    ["one without a day before two days", [dayless, first, second], [first, second]],
    ["one without a time before one with it", [first, timed], [timed]]
  ])("keeps each different suggestion over the same words when the note closes: %s", async (_, items, kept) => {
    const { store } = await open([], { needs: [], changes: [], pages: [{ id: "n1", title: "Week", body: "" }] });
    onTestFinished(() => { keepAskLater(store, "n1", [], false); localStorage.clear(); });
    keepAskLater(store, "n1", items, false);
    expect(askLater(store)).toMatchObject(kept);
    expect(askLater(store)).toHaveLength(kept.length);
    dismissAskLater(store, askLater(store)[0]);
    expect(askLater(store)).toHaveLength(kept.length - 1);
  });

  it("dismisses one of two tasks on the same day, and keeps the other after a restart", async () => {
    const { store, el } = await open([], { needs: [], pages: [{ id: "n1", title: "Week", body: "" }] });
    await vi.waitFor(() => expect(keysFor(store).loaded).toBe(true));
    onTestFinished(() => localStorage.clear());
    const long = LONG.slice(0, 85);
    keepAskLater(store, "n1", ["Call the landlord", "Email Dana", `${long} hall`, `${long} park`].map((title) => device("task", "on friday", { title, day: "2027-01-15" })), false);
    const left = () => askLater(store).map((a) => a.about!.title);
    expect(left()).toHaveLength(4);
    const count = needsCount(store);
    const group = () => el.querySelector("[aria-label='Suggestions to answer']")!;
    await vi.waitFor(() => expect(group()).not.toBeNull());
    group().querySelector<HTMLButtonElement>("[aria-label='Dismiss Add task “Call the landlord” from Week']")!.click();
    await vi.waitFor(() => expect(needsCount(store)).toBe(count - 1));
    expect(group().textContent).toContain("Add task “Email Dana” from Week");
    dismissAskLater(store, askLater(store)[0]);
    expect(left()).toEqual(["Email Dana", `${long} hall`, `${long} park`]);
  });

  it("shows one row and one card for a suggestion that is stored twice, and dismisses every copy", async () => {
    const { store, el } = await open([], { needs: [], changes: [task("a1", "Call the bank")], pages: [{ id: "n1", title: "Week", body: "" }] });
    await vi.waitFor(() => expect(keysFor(store).loaded).toBe(true));
    onTestFinished(() => localStorage.clear());
    const rent = { ...device("task", "on friday", { title: "Pay rent" }), pageId: "n1" };
    const KEY = "aquamarine.ask-later.a1";
    // An older version's rows have no `about`.
    const old = { key: "local|link|trip", kind: "link", text: "Trip", pageId: "n2" };
    localStorage.setItem(KEY, JSON.stringify([old, { ...old, text: "trip" }]));
    expect(askLater(store).map((a) => a.label)).toEqual(["Link “Trip”"]);
    localStorage.setItem(KEY, JSON.stringify([rent, { ...rent, text: "On Friday" }, { ...rent, about: { title: "Email Dana" } }]));
    store.changed();
    const group = () => el.querySelector("[aria-label='Suggestions to answer']");
    const rows = () => [...group()?.querySelectorAll(".needs-text") ?? []].map(text);
    await vi.waitFor(() => expect(rows()).toEqual(["Add task “Pay rent” from Week on friday", "Add task “Email Dana” from Week on friday"]));
    expect(needsCount(store)).toBe(3);
    buttonIn(el, "10 minutes").click();
    expect(text(el.querySelector(".needs-bar"))).toBe("1 of 3 10 min left");
    fireEvent.keyDown(document.body, { key: "Escape" });
    dismissAskLater(store, askLater(store)[0]);
    expect(JSON.parse(localStorage.getItem(KEY)!).map((a: AskItem) => a.about!.title)).toEqual(["Email Dana"]);
    await vi.waitFor(() => expect(rows()).toEqual(["Add task “Email Dana” from Week on friday"]));
  });

  describe("once notes are encrypted", () => {
    const KEY = "aquamarine.ask-later.a1";
    const OTHER = "aquamarine.ask-later.a2";
    const ACCEPTED = "aquamarine.suggest-accepted.a1";
    const PINNED = "encrypted_collections";
    const sealedPin = JSON.stringify({ a1: { [`${CORE}|pages`]: 1 } });
    const row = (pageId: string, title: string) => ({ ...device("task", "on friday", { title }), pageId });
    const both = JSON.stringify([row("n1", "Call the landlord"), row("n2", "Email Dana")]);
    const quote = (words: string): Accepted => ({ quote: words, made: { type: "task", id: "t1" }, written: { title: words } });
    const accepted = JSON.stringify({ n1: [quote("Call the landlord on friday")], n2: [quote("Email Dana on friday")] });
    const quotes = (store: Store, id: string) => loadAccepted(store, id).map((a) => a.quote);
    const titles = (store: Store) => askLater(store).map((a) => a.about!.title);
    // The app's store, on the storage that the windows of a browser share.
    const start = (pinned: string | null, encrypted = false) => {
      localStorage.clear();
      for (const [k, v] of Object.entries({ server: "https://s", token: "tok", account: "a1", [KEY]: both, [OTHER]: both, [ACCEPTED]: accepted })) localStorage.setItem(k, v);
      if (pinned) localStorage.setItem(PINNED, pinned);
      const server = fakeServer({ pages: [{ id: "n1", title: "Week", body: "" }, { id: "n2", title: "Plan", body: "" }] });
      if (encrypted) server.state.encrypted[CORE] = { pages: 1 };
      const store = new Store(localStorage, { fetch: server.fetch });
      onTestFinished(() => {
        store.stop();
        // A plain save takes the workspace's rows out of memory again.
        const plain = { accountId: "a1", read: () => JSON.stringify({ a1: {} }), changed: () => {} } as unknown as Store;
        localStorage.clear();
        keepAskLater(plain, "end", [device("task", "on friday", { title: "End" })], false);
        saveAccepted(plain, "end", false, []);
        localStorage.clear();
      });
      return { server, store };
    };
    const otherWindow = (key: string, newValue: string | null) => {
      const oldValue = localStorage.getItem(key);
      if (newValue == null) localStorage.removeItem(key);
      else localStorage.setItem(key, newValue);
      return () => window.dispatchEvent(new StorageEvent("storage", { key, oldValue, newValue }));
    };

    it("takes the words of every workspace recorded as encrypted out of storage as the app loads, signed out too", async () => {
      onTestFinished(() => localStorage.clear());
      localStorage.setItem(PINNED, JSON.stringify({ a1: { [`${CORE}|pages`]: 1 }, a2: { [`${CORE}|pages`]: 2 }, a3: { [`${CORE}|calendar_events`]: 1 } }));
      for (const account of ["a1", "a2", "a3"]) {
        localStorage.setItem(`aquamarine.ask-later.${account}`, both);
        localStorage.setItem(`aquamarine.suggest-accepted.${account}`, accepted);
      }
      vi.resetModules();
      const fresh = await import("../src/ask_later");
      for (const name of ["ask-later", "suggest-accepted"]) {
        expect(["a1", "a2", "a3"].map((account) => localStorage.getItem(`aquamarine.${name}.${account}`) != null)).toEqual([false, false, true]);
      }
      const later = await import("../src/screens/suggest_records");
      const store = { accountId: "a2", read: (key: string) => localStorage.getItem(key), changed: () => {} } as unknown as Store;
      expect(fresh.askLater(store).map((a) => a.about!.title)).toEqual(["Call the landlord", "Email Dana"]);
      expect(later.loadAccepted(store, "n2").map((a) => a.quote)).toEqual(["Email Dana on friday"]);
    });

    it("keeps accepted suggestions for this visit once another device turned it on, and stores none again", async () => {
      const { server, store } = start(null);
      await store.refresh();
      await keysFor(store).ready();
      saveAccepted(store, "n1", false, [...loadAccepted(store, "n1"), quote("Pay rent")]);
      expect(localStorage.getItem(ACCEPTED)).toContain("Pay rent");
      server.state.encrypted[CORE] = { pages: 1 };
      await keysFor(store).ready(true);
      expect(localStorage.getItem(ACCEPTED)).toBeNull();
      // A save from before the encryption was known.
      saveAccepted(store, "n2", false, [...loadAccepted(store, "n2"), quote("Ring Sam")]);
      expect(quotes(store, "n1")).toEqual(["Call the landlord on friday", "Pay rent"]);
      expect(quotes(store, "n2")).toEqual(["Email Dana on friday", "Ring Sam"]);
      expect(localStorage.getItem(ACCEPTED)).toBeNull();
    });

    it.each([
      ["the keys fail to load", () => Promise.resolve(new Response("{}", { status: 500 }))],
      ["the keys have not loaded yet", () => new Promise<Response>(() => {})]
    ])("keeps a dismissed row off the list after a restart when %s", async (_, extensions) => {
      const { server } = start(null);
      const store = new Store(localStorage, { fetch: ((url: string, init?: RequestInit) => (String(url).includes("/extensions") ? extensions() : server.fetch(url, init))) as typeof fetch });
      onTestFinished(() => store.stop());
      const loaded = store.refresh().then(() => keysFor(store).ready()).catch(() => {});
      await Promise.race([loaded, new Promise((done) => setTimeout(done, 50))]);
      dismissAskLater(store, askLater(store)[0]);
      await new Promise((done) => setTimeout(done, 20));
      vi.resetModules();
      const fresh = await import("../src/ask_later");
      expect(fresh.askLater(store).map((a) => a.about!.title)).toEqual(["Email Dana"]);
    });

    it("keeps the other window's rows when this one writes before their storage event arrives", async () => {
      const { store } = start(null);
      await store.refresh();
      await keysFor(store).ready();
      const found = otherWindow(PINNED, sealedPin);
      keepAskLater(store, "n3", [device("task", "on friday", { title: "Pay rent" })], false);
      found();
      expect(titles(store)).toEqual(["Call the landlord", "Email Dana", "Pay rent"]);
      expect(localStorage.getItem(KEY)).toBeNull();
      const removed = otherWindow(KEY, JSON.stringify([row("n4", "Book a van")]));
      const gone = otherWindow(KEY, null);
      keepAskLater(store, "n5", [device("task", "on friday", { title: "Buy milk" })], false);
      removed();
      gone();
      expect(titles(store).sort()).toEqual(["Book a van", "Buy milk", "Call the landlord", "Email Dana", "Pay rent"]);
      expect(localStorage.getItem(KEY)).toBeNull();
    });

    it("adds to the rows another window stored while this one kept its own in memory", async () => {
      const { store } = start(null);
      keepAskLater(store, "n3", [device("task", "on friday", { title: "Pay rent" })], true);
      otherWindow(KEY, JSON.stringify([...JSON.parse(both), row("n4", "Book a van")]));
      await store.refresh();
      await keysFor(store).ready();
      keepAskLater(store, "n5", [device("task", "on friday", { title: "Buy milk" })], false);
      expect(JSON.parse(localStorage.getItem(KEY)!).map((a: AskItem) => a.about!.title)).toEqual(["Call the landlord", "Email Dana", "Book a van", "Pay rent", "Buy milk"]);
    });

    it("keeps them listed when their note is opened, still out of storage", async () => {
      const { store } = start(sealedPin, true);
      await store.refresh();
      await keysFor(store).ready();
      expect(localStorage.getItem(KEY)).toBeNull();
      expect(localStorage.getItem(OTHER)).toBe(both);
      expect(titles(store)).toEqual(["Call the landlord", "Email Dana"]);
      openAskLater(store, "n1");
      expect(titles(store)).toEqual(["Email Dana"]);
      expect(localStorage.getItem(KEY)).toBeNull();
    });

    it("takes them out when another device turned it on, and a write from before stays in memory", async () => {
      const { server, store } = start(null);
      await store.refresh();
      await keysFor(store).ready();
      openAskLater(store, "n1");
      expect(localStorage.getItem(KEY)).toContain("Email Dana");
      expect(localStorage.getItem(KEY)).not.toContain("Call the landlord");
      server.state.encrypted[CORE] = { pages: 1 };
      await keysFor(store).ready(true);
      expect(localStorage.getItem(KEY)).toBeNull();
      keepAskLater(store, "n1", [device("task", "on friday", { title: "Pay rent" })], false);
      expect(titles(store)).toEqual(["Email Dana", "Pay rent"]);
      expect(localStorage.getItem(KEY)).toBeNull();
      expect(localStorage.getItem(OTHER)).toBe(both);
    });

    it("keeps them listed when another window turned it on, and writes none back", async () => {
      const { store } = start(null);
      await store.refresh();
      await keysFor(store).ready();
      const found = otherWindow(PINNED, sealedPin);
      const removed = otherWindow(KEY, null);
      found();
      removed();
      expect(titles(store)).toEqual(["Call the landlord", "Email Dana"]);
      keepAskLater(store, "n3", [device("task", "on friday", { title: "Pay rent" })], false);
      expect(titles(store)).toEqual(["Call the landlord", "Email Dana", "Pay rent"]);
      expect(localStorage.getItem(KEY)).toBeNull();
      otherWindow(KEY, both)();
      expect(localStorage.getItem(KEY)).toBeNull();
      expect(localStorage.getItem(OTHER)).toBe(both);
    });

    it("takes them out when the other window only recorded the encryption", async () => {
      const { store } = start(null);
      await store.refresh();
      await keysFor(store).ready();
      otherWindow(PINNED, sealedPin)();
      expect(localStorage.getItem(KEY)).toBeNull();
      expect(titles(store)).toEqual(["Call the landlord", "Email Dana"]);
    });

    it.each([["", false], [", also when they turn out encrypted", true]])("adds nothing to storage before the keys answer%s", async (_, encrypted) => {
      const { store } = start(encrypted ? null : JSON.stringify({ a1: {} }), encrypted);
      const writes = vi.spyOn(Storage.prototype, "setItem");
      onTestFinished(() => writes.mockRestore());
      openAskLater(store, "n1");
      keepAskLater(store, "n3", [device("task", "on friday", { title: "Pay rent" })], true);
      expect(titles(store)).toEqual(["Email Dana", "Pay rent"]);
      expect(JSON.parse(localStorage.getItem(KEY)!).map((a: AskItem) => a.about!.title)).toEqual(["Email Dana"]);
      await store.refresh();
      await keysFor(store).ready();
      expect(titles(store)).toEqual(["Email Dana", "Pay rent"]);
      expect(localStorage.getItem(KEY)?.includes("Email Dana") ?? false).toBe(!encrypted);
      expect(writes.mock.calls.some(([key, value]) => key === KEY && value.includes("Pay rent"))).toBe(false);
    });

    it("starts when the rows' storage is unavailable", async () => {
      const { server } = start(null, true);
      const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", [PINNED]: sealedPin }), { fetch: server.fetch });
      onTestFinished(() => store.stop());
      const broken = vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("denied"); });
      onTestFinished(() => broken.mockRestore());
      await store.refresh();
      await keysFor(store).ready();
      expect(store.error).toBeFalsy();
      expect(askLater(store)).toEqual([]);
      broken.mockRestore();
    });
  });

  it("shows the rest when a stored row is not one", () => {
    const store = { accountId: "plain", changed: () => {} } as unknown as Store;
    onTestFinished(() => localStorage.clear());
    const good = { ...device("task", "on friday", { title: "Call the landlord" }), pageId: "n1" };
    localStorage.setItem("aquamarine.ask-later.plain", JSON.stringify([null, 4, {}, { ...good, text: 4, about: null }, { ...good, text: null }, { ...good, kind: undefined },{ ...good, about: { title: 4 } }, { ...good, pageId: null }, good]));
    expect(askLater(store).map((a) => a.label)).toEqual(["Add task “Call the landlord”"]);
  });

  it("shows those an older version stored under the new titles, tells two of one sentence apart, and counts only those it shows", async () => {
    const { store, el } = await open([], { needs: [], pages: [{ id: "n1", title: "Week", body: "" }, { id: "n2", title: "", body: "" }] });
    await vi.waitFor(() => expect(keysFor(store).loaded).toBe(true));
    const old = (pageId: string, kind: string, label: string, text: string, about?: object) => ({ key: `${kind}|${label}|${text}`, pageId, kind, label, text, about });
    onTestFinished(() => localStorage.clear());
    localStorage.setItem("aquamarine.ask-later.a1", JSON.stringify([
      old("n1", "event", "Event “Tue”", "Tue", { title: "dentist" }),
      old("n1", "event", "Event “Fri”", "Fri", { title: "dentist" }),
      old("n2", "task", "task · due ___", "Call Sam about the lease", { title: "Call Sam about the lease" }),
      old("n2", "task", "task · due ___", "Water the plants"),
      old("n1", "task", "Task “Sun 17 Jan 2027”", "Sun 17 Jan 2027", { title: "" }),
      old("n1", "task", "Task “on friday”", "on friday")
    ]));
    keepAskLater(store, "n3", [ai("link", "Trip", { names: ["Trip"] })], false);
    const group = () => el.querySelector("[aria-label='Suggestions to answer']")!;
    await vi.waitFor(() => expect(group()).not.toBeNull());
    buttonIn(group(), "Show 2 more").click();
    expect([...group().querySelectorAll(".needs-text")].map(text)).toEqual([
      "Add event “dentist” from Week Tue",
      "Add event “dentist” from Week Fri",
      "Add task “Call Sam about the lease” from Untitled",
      "Add task “Water the plants” from Untitled",
      "Link “Trip” in a note"
    ]);
    // With the two sets that `open` proposes.
    await vi.waitFor(() => expect(needsCount(store)).toBe(7));
  });
});

const talk = (id: string, name: string, topic: string) => ({
  id, run_id: "rp", workflow_name: "People pages", agent: { id: "ag5", name: "People pages" }, tool: "people_log_interaction",
  summary: `${name} · last talked about: ${topic}, 18 Dec`,
  arguments: { person_ids: [id], date: "2026-12-18", kind: "talked", summary: topic, refs: ["aquamarine/note-n1"] }
});

describe("The ten-minute run", () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
  afterEach(() => { vi.useRealTimers(); });

  const MINUTE = 60_000;
  const agent = { id: "ag1", name: "Stuck detector" };
  const other = { id: "ag2", name: "Linker" };
  const by = (from: object, id: string, title: string) => ({ ...task(id, title, `run-${id}`), agent: from });
  // Two of the assistant's own, four of one agent's, and a folded agent's.
  const six = { needs: [], changes: [
    task("a1", "Call the bank", "r1"), task("a2", "Pay rent"),
    by(agent, "s1", "One"), by(agent, "s2", "Two"), by(agent, "s3", "Three"), by(other, "l1", "Four")
  ] };
  async function begin(options: Record<string, unknown> & { changes?: object[] } = six, wrap?: (fetch: Fetch) => Fetch) {
    const at = await open([], options, wrap);
    // The app's own watcher moves the focus of a card that goes.
    onTestFinished(watchFocus());
    const { el } = at;
    const bar = () => text(el.querySelector(".needs-bar"));
    const place = () => el.querySelector("[role='status']")?.textContent;
    const title = () => el.querySelector(".needs-run-card :is(.uc-label, .needs-question, .stuck-title, .needs-text)")?.textContent;
    const line = () => text(el.querySelector(".needs-done"));
    // Past the moment in which a press is taken for one on the last card.
    const settle = () => vi.advanceTimersByTimeAsync(600);
    const press = async (label: string, node: Element = el) => {
      await settle();
      const button = buttonIn(node, label);
      button.focus();
      button.click();
      await vi.advanceTimersByTimeAsync(20);
    };
    const key = async (name: string, more: object = {}) => {
      await settle();
      fireEvent.keyDown(document.activeElement!, { key: name, ...more });
      await vi.advanceTimersByTimeAsync(20);
    };
    const start = () => press("10 minutes");
    await vi.waitFor(() => expect(buttonIn(el, "10 minutes")).toBeTruthy());
    return { ...at, bar, place, title, line, settle, press, key, start };
  }

  it("goes on to the next card's title after a decision, whose Undo works in the run and in the list after it", async () => {
    const { el, store, server, line, place, title, start, press, key } = await begin();
    await start();
    expect(document.activeElement?.textContent).toBe("Add task “Call the bank”");
    await key("a");
    await vi.waitFor(() => expect(line()).toBe("Added task “Call the bank” Undo"));
    expect(place()).toBe("2 of 6");
    expect(document.activeElement?.textContent).toBe("Add task “Pay rent”");
    await press("Undo");
    await vi.waitFor(() => expect(server.state.tasks.some((t: { title: string }) => t.title === "Call the bank")).toBe(false));
    expect(line()).toBeUndefined();
    expect(document.activeElement?.textContent).toBe("Add task “Pay rent”");

    await press("Dismiss");
    await vi.waitFor(() => expect(line()).toBe("Dismissed “Add task ‘Pay rent’” Undo"));
    expect(title()).toBe("Add task “One”");
    await press("Undo");
    await vi.waitFor(() => expect(title()).toBe("Add task “Pay rent”"));
    expect(place()).toBe("2 of 6");
    expect(document.activeElement?.textContent).toBe("Add task “Pay rent”");

    await press("Dismiss");
    await vi.waitFor(() => expect(title()).toBe("Add task “One”"));
    await key("Escape");
    expect(el.querySelector(".needs-run")).toBeNull();
    expect(document.activeElement?.textContent).toBe("10 minutes");
    expect(el.querySelectorAll(".needs-done")).toHaveLength(1);
    await press("Undo");
    await vi.waitFor(() => expect(store.ai.proposals.map((a) => a.id)).toContain("a2"));
    expect(text(el)).toContain("Add task “Pay rent”");
  });

  it("skips a card and comes back to it with Undo", async () => {
    const { store, line, title, place, start, press } = await begin();
    await start();
    await press("Skip");
    expect(line()).toBe("Skipped “Add task ‘Call the bank’” Undo");
    expect(title()).toBe("Add task “Pay rent”");
    await press("Undo");
    expect(title()).toBe("Add task “Call the bank”");
    expect(place()).toBe("1 of 6");
    expect(document.activeElement?.textContent).toBe("Add task “Call the bank”");
    expect(needsCount(store)).toBe(6);
  });

  it("puts a card off until the next day on every device, out of every count, and Undo takes it back", async () => {
    const { server, store, storage, line, title, start, press, key, remount, bar } = await begin();
    await start();
    await press("Tomorrow");
    expect(line()).toBe("Back tomorrow: “Add task ‘Call the bank’” Undo");
    expect(title()).toBe("Add task “Pay rent”");
    expect(needsCount(store)).toBe(5);
    expect(needsWords(store)).toBe("5 waiting");
    await vi.waitFor(() => expect(server.state.snoozed).toEqual({ "changes:r1": "2026-11-04" }));
    await press("Undo");
    await vi.waitFor(() => expect(server.state.snoozed).toEqual({}));
    expect(title()).toBe("Add task “Call the bank”");
    await key("t");
    await vi.waitFor(() => expect(server.state.snoozed).toEqual({ "changes:r1": "2026-11-04" }));

    // Another start of this device, before GET /needs, and another device.
    for (const from of [storage, memoryStorage({ server: "https://s", token: "tok", account: "a1" })]) {
      const ai = fakeAi(server, six.changes, { saved: true });
      const again = new Store(from, { fetch: ai.fetch });
      onTestFinished(() => again.stop());
      await again.refresh();
      await vi.waitFor(() => expect(again.ai.proposals).toHaveLength(6));
      if (from === storage) expect(needsCount(again)).toBe(5);
      else await vi.waitFor(() => expect(needsCount(again)).toBe(5));
    }

    // An open tab, once the day starts.
    remount();
    expect(bar()).toBe("5 waiting 10 minutes");
    server.state.today = "2026-11-04";
    await store.refresh();
    await vi.waitFor(() => expect(bar()).toBe("6 waiting 10 minutes"));
  });

  it("asks what waits again as the member's day starts in an open tab, on the day the clocks change too", async () => {
    vi.setSystemTime(new Date("2026-11-01T12:00:00Z"));
    const { server, store, start, press } = await begin({ today: "2026-11-01", preferences: { timezone: "America/New_York" }, changes: [task("a1", "Call the bank"), task("a2", "Pay rent")], needs: [question] });
    await start();
    await press("Skip");
    await press("Skip");
    await press("Tomorrow");
    await vi.waitFor(() => expect(server.state.snoozed).toEqual({ "question:r9": "2026-11-02" }));
    await refreshNeeds(store);
    await store.sync();
    // Half past eleven at night, an hour later than the day before.
    vi.setSystemTime(new Date("2026-11-02T04:30:00Z"));
    await store.sync();
    expect(needsCount(store)).toBe(2);
    vi.setSystemTime(new Date("2026-11-02T05:00:01Z"));
    server.state.today = "2026-11-02";
    await store.sync();
    await vi.waitFor(() => expect(needsCount(store)).toBe(3));
  });

  it("sends Tomorrow later when the server can't be reached, and brings back a card whose Tomorrow is refused", async () => {
    let answer: number | null = null;
    const { server, store, title, start, press, line } = await begin(six, (fetch) => async (url, init) => {
      if (!String(url).includes("/needs/snoozes/") || answer === 200) return fetch(url, init);
      if (answer === null) throw new TypeError("Failed to fetch");
      return new Response(JSON.stringify({ error: "No card here" }), { status: answer, headers: { "Content-Type": "application/json" } });
    });
    await start();
    await press("Tomorrow");
    expect(title()).toBe("Add task “Pay rent”");
    expect(store.pending).toBe(1);
    expect(needsCount(store)).toBe(5);
    // What the server answers meanwhile doesn't bring it back.
    await refreshNeeds(store);
    expect(needsCount(store)).toBe(5);
    answer = 200;
    await store.sync();
    expect(server.state.snoozed).toEqual({ "changes:r1": "2026-11-04" });

    answer = 422;
    const refused = vi.fn();
    store.addEventListener("refused", (e) => refused((e as CustomEvent).detail));
    await press("Tomorrow");
    await vi.waitFor(() => expect(refused).toHaveBeenCalledWith("No card here"));
    await vi.waitFor(() => expect(title()).toBe("Add task “Pay rent”"));
    expect(line()).toBeUndefined();
  });

  it("leaves out a card another device decides, and keeps one that arrives for the list", async () => {
    const { server, store, el, place, title, bar, start, press, key } = await begin({ changes: [task("a1", "Call the bank"), task("a2", "Pay rent")], needs: [question, { ...question, id: "r8", question: { text: "Which room?", options: [] } }] });
    await start();
    await press("Skip");
    expect(place()).toBe("2 of 4");
    server.state.needs = [question, { ...question, id: "r7", question: { text: "Which day?", options: [] } }];
    await refreshNeeds(store);
    expect(place()).toBe("2 of 3");
    expect(title()).toBe("Add task “Pay rent”");
    await press("Skip");
    expect(title()).toBe("Which project?");
    // The one on show, too.
    server.state.needs = server.state.needs.slice(1);
    await refreshNeeds(store);
    await key("Escape");
    expect(bar()).toBe("3 waiting 10 minutes");
    expect(text(el)).toContain("Which day?");
  });

  it("keeps the card when the ten minutes end, and offers ten more once it is decided", async () => {
    const { el, bar, title, start, press } = await begin();
    await start();
    await press("Skip");
    await vi.advanceTimersByTimeAsync(11 * MINUTE);
    expect(bar()).toBe("2 of 6 0 min left");
    expect(title()).toBe("Add task “Pay rent”");
    await press("Add");
    await vi.waitFor(() => expect(bar()).toBe("5 waiting Keep going"));
    expect(document.activeElement?.textContent).toBe("Keep going");
    expect(text(el.querySelector(".needs-done"))).toBe("Added task “Pay rent” Undo");
    await press("Keep going");
    expect(bar()).toBe("1 of 5 10 min left");
    expect(title()).toBe("Add task “Call the bank”");
  });

  it("decides one card however often it is pressed, also when the answer comes after the next card shows", async () => {
    const sent: string[] = [];
    let release = () => {};
    const { el, place, title, line, start, settle } = await begin(six, (fetch) => async (url, init) => {
      if (String(url).endsWith("/ai/actions/batch")) {
        sent.push(JSON.parse(String(init!.body)).ids.join());
        await new Promise<void>((resolve) => { release = resolve; });
      }
      return fetch(url, init);
    });
    await start();
    await settle();
    const add = buttonIn(el, "Add");
    add.click();
    add.click();
    buttonIn(el, "Skip").click();
    buttonIn(el, "Skip").click();
    expect(place()).toBe("2 of 6");
    fireEvent.keyDown(document.activeElement!, { key: "a" });
    fireEvent.keyDown(document.activeElement!, { key: "t" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    release();
    await vi.waitFor(() => expect(line()).toBe("Added task “Call the bank” Undo"));
    expect(sent).toEqual(["a1"]);
    expect(place()).toBe("2 of 6");
    expect(title()).toBe("Add task “Pay rent”");
    await settle();
    fireEvent.keyDown(document.activeElement!, { key: "s", repeat: true });
    expect(place()).toBe("2 of 6");
  });

  it("presses no button that took the focus while Enter was held down, and does once it is pressed again", async () => {
    const { el, bar, line, start, press, settle } = await begin({ needs: [], changes: [task("a1", "Call the bank"), task("a2", "Pay rent")] });
    // As a browser does: each repeat of Enter clicks the button in focus.
    const enter = async (repeat: boolean) => {
      await settle();
      const at = document.activeElement as HTMLElement;
      if (fireEvent.keyDown(at, { key: "Enter", repeat })) fireEvent.click(at, { detail: 0 });
      await vi.advanceTimersByTimeAsync(20);
    };
    await start();
    await press("Skip");
    buttonIn(el, "Skip").focus();
    await enter(false);
    expect(document.activeElement?.textContent).toBe("10 minutes");
    await enter(true);
    expect(bar()).toBe("2 waiting 10 minutes");
    await enter(false);
    expect(bar()).toBe("1 of 2 10 min left");
    // In the list, Undo takes the focus.
    await press("Skip");
    await press("Skip");
    buttonIn(el, "Dismiss").focus();
    await enter(false);
    await vi.waitFor(() => expect(document.activeElement?.textContent).toBe("Undo"));
    await enter(true);
    expect(line()).toBe("Dismissed “Add task ‘Call the bank’” Undo");
    await enter(false);
    await vi.waitFor(() => expect(bar()).toBe("2 waiting 10 minutes"));
  });

  it("decides nothing in the list with a press meant for the run's last card", async () => {
    const { el, bar, line, start, press, key, settle } = await begin({ needs: [], changes: [task("a1", "Call the bank"), task("a2", "Pay rent")] });
    await start();
    await press("Skip");
    await key("a");
    await vi.waitFor(() => expect(bar()).toBe("1 waiting"));
    fireEvent.keyDown(document.activeElement!, { key: "a" });
    fireEvent.keyDown(document.activeElement!, { key: "d" });
    buttonIn(el, "Add").click();
    await settle();
    fireEvent.keyDown(document.activeElement!, { key: "d", repeat: true });
    await vi.advanceTimersByTimeAsync(100);
    expect(bar()).toBe("1 waiting");
    expect(line()).toBe("Added task “Pay rent” Undo");
    await key("d");
    await vi.waitFor(() => expect(line()).toBe("Dismissed “Add task ‘Call the bank’” Undo"));
  });

  it("takes a press each for the talks of one card, and names them together", async () => {
    const { el, store, line, place, start, key, press } = await begin({ needs: [], changes: [
      task("a1", "Call the bank"), talk("p1", "Maya Chen", "budget"), talk("p2", "Sam Ito", "venue"), talk("p3", "Jo Park", "catering")
    ] });
    const waiting = () => store.ai.proposals.map((a) => a.id);
    await start();
    await press("Skip");
    expect(place()).toBe("2 of 2");
    await key("a");
    fireEvent.keyDown(document.activeElement!, { key: "a" });
    await vi.waitFor(() => expect(line()).toBe("Accepted “Maya Chen · last talked about: budget, 18 Dec” Undo"));
    fireEvent.keyDown(document.activeElement!, { key: "a" });
    // Enter clicks what has the focus, which is Undo by now.
    fireEvent.click(buttonIn(el, "Undo"), { detail: 0 });
    fireEvent.click(buttonIn(el, "Undo"), { detail: 2 });
    await vi.advanceTimersByTimeAsync(100);
    expect(waiting()).toEqual(["a1", "p2", "p3"]);
    expect(place()).toBe("2 of 2");
    fireEvent.click(buttonIn(el, "Undo"), { detail: 1 });
    await vi.waitFor(() => expect(store.ai.actions.get("p1")?.status).toBe("undone"));
    await key("t");
    expect(line()).toBe("Back tomorrow: 2 talks Undo");
  });

  it("says that a talk pressed twice was accepted only once it was", async () => {
    let fail = () => {};
    const { el, store, line, start, press, settle } = await begin({ needs: [question], changes: [talk("p1", "Maya Chen", "budget"), talk("p2", "Sam Ito", "venue")] }, (fetch) => async (url, init) => {
      if (!String(url).endsWith("/ai/actions/batch")) return fetch(url, init);
      await new Promise<void>((resolve) => { fail = resolve; });
      return Response.json({ error: "The People pages are locked" }, { status: 422 });
    });
    await start();
    await press("Skip");
    await settle();
    const add = buttonIn(el, "Add");
    add.click();
    add.click();
    await vi.advanceTimersByTimeAsync(50);
    expect(line()).toContain("Skipped");
    fail();
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toContain("The People pages are locked"));
    expect(line()).toContain("Skipped");
    expect(store.ai.proposals.map((a) => a.id)).toEqual(["p1", "p2"]);
    clearNote();
  });

  it("keeps a card whose decision fails, and says why", async () => {
    const { place, title, line, start, press } = await begin(six, (fetch) => async (url, init) => (
      String(url).endsWith("/ai/actions/batch") ? Response.json({ error: "The task list is locked" }, { status: 422 }) : fetch(url, init)
    ));
    await start();
    await press("Add");
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toContain("The task list is locked"));
    expect(place()).toBe("1 of 6");
    expect(title()).toBe("Add task “Call the bank”");
    expect(line()).toBeUndefined();
    clearNote();
  });

  it("takes S, T and Escape in a run only, and none while typing or with a modifier", async () => {
    const { el, place, start, key } = await begin();
    await key("s");
    await key("t");
    expect(place()).toBe("6 waiting");
    await start();
    const field = el.appendChild(document.createElement("input"));
    field.focus();
    for (const name of ["s", "t", "Escape"]) await key(name);
    field.blur();
    for (const name of ["s", "t", "Escape"]) for (const held of ["ctrlKey", "metaKey", "altKey", "shiftKey"]) await key(name, { [held]: true });
    expect(place()).toBe("1 of 6");
    await key("s");
    expect(place()).toBe("2 of 6");
    await key("t");
    expect(place()).toBe("3 of 6");
    await key("Escape");
    expect(place()).toBe("5 waiting");
  });

  it("has no Tomorrow on a card that can't wait that long", async () => {
    const booking = (id: string, day: string) => ({
      id, run_id: `run-${id}`, created_at: "2026-11-02T00:00:00Z", booking: "Booking request from Sam Lee", tool: "events_create", summary: `Create event “Call on ${day}”`,
      arguments: { title: `Call on ${day}`, starts_at: `2026-11-${day}T10:00:00Z`, ends_at: `2026-11-${day}T10:30:00Z` }
    });
    const { el, title, start, press } = await begin({ changes: [booking("b1", "03"), booking("b2", "04")], needs: [{ ...question, at: "2026-10-27T09:00:00Z" }, { ...question, id: "r8", question: { text: "Which room?", options: [] } }] });
    const offered: Record<string, boolean> = {};
    await start();
    for (let i = 0; i < 4; i++) {
      offered[title()!] = !!buttonIn(el, "Tomorrow");
      await press("Skip");
    }
    expect(offered).toEqual({ "Create event “Call on 03”": false, "Create event “Call on 04”": true, "Which project?": false, "Which room?": true });
  });

  it("has no Tomorrow on this device's own question once its 7 days are nearly over", async () => {
    const { store, el, title, start, press } = await begin();
    const run = (id: string, day: string) => ({ id, status: "done", created_at: `${day}T09:00:00Z`, question: { text: `Which ${id}?`, options: [] } });
    for (const [id, day] of [["room", "2026-11-02"], ["project", "2026-10-27"]]) store.ai.threads.push({ id: `t-${id}`, busy: false, runs: [run(id, day)] } as never);
    store.changed();
    await start();
    for (let i = 0; i < 6 && title() !== "Which room?"; i++) await press("Skip");
    expect(title()).toBe("Which room?");
    expect(buttonIn(el, "Tomorrow")).toBeTruthy();
    await press("Skip");
    expect(title()).toBe("Which project?");
    expect(buttonIn(el, "Tomorrow")).toBeUndefined();
  });

  it("stores a suggestion's Tomorrow without its words, and none where notes are encrypted", async () => {
    const { server, store, el, title, start, press } = await begin({ changes: [], needs: [question, { ...question, id: "r8" }] });
    const ask = (name: string): AskItem => ({ key: `local|date|${name}`, kind: "task", text: "on friday", about: { title: name, day: "2027-01-15" } });
    keepAskLater(store, "n1", [ask("Call the landlord")], false);
    await start();
    await press("Skip");
    await press("Skip");
    expect(title()).toContain("Call the landlord");
    await press("Tomorrow");
    await vi.waitFor(() => expect(Object.keys(server.state.snoozed)).toEqual([expect.stringMatching(/^ask:[0-9a-f]{8}$/)]));
    expect(needsCount(store)).toBe(2);

    keepAskLater(store, "n1", [ask("Email Dana")], true);
    onTestFinished(() => keepAskLater(store, "n1", [], false));
    await start();
    await press("Skip");
    await press("Skip");
    expect(title()).toContain("Email Dana");
    expect(buttonIn(el, "Tomorrow")).toBeUndefined();
  });

  it("keeps a stuck task that was put off out of its list until Undo on another device", async () => {
    const stuck = (id: string) => ({ task_id: id, title: `Task ${id}`, reason: "moved", moves: 3, due_on: null, flagged_at: "2026-11-01T00:00:00Z", agent });
    const { server, store } = await begin({ changes: [], needs: [], stuck: [stuck("t1"), stuck("t2")] });
    await vi.waitFor(() => expect(waitingCards(store)).toEqual(["stuck:t1", "stuck:t2"]));
    putOff(store, "stuck:t1");
    expect(needsCount(store)).toBe(1);
    await vi.waitFor(() => expect(server.state.snoozed).toEqual({ "stuck:t1": "2026-11-04" }));
    await store.idle();
    await vi.waitFor(() => expect(store.pending).toBe(0));
    server.state.snoozed = {};
    store.live["dispatch"]("needs", "{}");
    await vi.waitFor(() => expect(needsCount(store)).toBe(2));
  });
});

describe("What AI runs left off", () => {
  let n = 0;
  const left = (title: string, reason: LeftOffItem["reason"] = "unsure", more: object = {}) => {
    n++;
    return { id: `i${n}`, run_id: "r1", workflow_name: null, reason, data: { title, name: null }, source: null, service: null, record: null, outside: false, added_at: null, at: `2026-11-02T08:00:${String(60 - n).padStart(2, "0")}.000Z`, ...more };
  };
  beforeEach(() => { n = 0; });
  type Opened = Awaited<ReturnType<typeof open>>;
  const section = (at: Opened) => at.el.querySelector<HTMLElement>("[data-left-off]");
  const heading = (at: Opened) => section(at)!.querySelector<HTMLButtonElement>("[aria-expanded]")!;
  const rows = (at: Opened) => [...section(at)!.querySelectorAll(".needs-card, .needs-done")].map(text);
  const button = (at: Opened, name: string) => section(at)!.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  const undo = (at: Opened) => buttonIn(section(at)!, "Undo");
  const titles = (at: Opened) => [...at.store.tasks.values()].map((t) => t.title).filter((t) => t !== "Buy milk");
  const noted = () => { const el = document.getElementById("note"); return el && !el.hidden ? el.textContent : null; };
  const start = async (leftOff: object[], options: Record<string, unknown> = {}, wrap?: (fetch: Fetch) => Fetch) => {
    clearNote();
    const at = await open([], { needs: [], changes: [], leftOff, ...options }, wrap);
    await refreshNeeds(at.store);
    heading(at).click();
    return at;
  };
  // Counts the adds, and holds or answers each as `answer` says.
  const adds = (answer: (send: () => Promise<Response>) => Promise<Response>) => {
    const sent: unknown[] = [];
    const wrap = (fetch: Fetch): Fetch => async (url, init) => {
      if (!/\/ai\/left_off\/[^/]+\/add$/.test(String(url))) return fetch(url, init);
      sent.push(JSON.parse(String(init!.body)));
      return answer(() => fetch(url, init));
    };
    return { sent, wrap };
  };

  it("makes one task of two presses, says so in the row alone, and Undo takes it back, with the focus on what took the button's place", async () => {
    // The shell watches focus for every screen.
    onTestFinished(watchFocus());
    const { sent, wrap } = adds((send) => send());
    // The stream names the item an undo put back before the undo has answered.
    const at: Opened = await start([left("Call the venue"), left("Print the maps")], {}, (fetch) => async (url, init) => {
      const answer = await wrap(fetch)(url, init);
      if (String(url).endsWith("/undo")) await refreshNeeds(at.store);
      return answer;
    });
    button(at, "Add Call the venue").focus();
    button(at, "Add Call the venue").click();
    button(at, "Add Call the venue").click();
    await vi.waitFor(() => expect(rows(at)).toEqual(["Added “Call the venue” Undo", "Print the maps Might not be for you Add"]));
    expect(sent).toHaveLength(1);
    await vi.waitFor(() => expect(document.activeElement).toBe(undo(at)));
    expect(document.getElementById(undo(at).getAttribute("aria-describedby")!)!.textContent).toBe("Added “Call the venue”");
    await vi.waitFor(() => expect(titles(at)).toEqual(["Call the venue"]));
    expect(rows(at)[0]).toBe("Added “Call the venue” Undo");
    expect(needsCount(at.store)).toBe(0);
    expect(noted()).toBeNull();
    const took: unknown[] = [];
    const note = (e: FocusEvent) => took.push(e.target);
    document.addEventListener("focusin", note);
    onTestFinished(() => document.removeEventListener("focusin", note));
    undo(at).click();
    await vi.waitFor(() => expect(rows(at)).toEqual(["Call the venue Might not be for you Add", "Print the maps Might not be for you Add"]));
    await vi.waitFor(() => expect(document.activeElement).toBe(button(at, "Add Call the venue")));
    await new Promise((done) => setTimeout(done, 20));
    expect(took).toEqual([button(at, "Add Call the venue")]);
    expect(titles(at)).toEqual([]);
    // An added one goes once the tab is left.
    button(at, "Add Call the venue").click();
    await vi.waitFor(() => expect(undo(at)).toBeTruthy());
    at.remount();
    await vi.waitFor(() => expect(text(section(at))).toBe("1 left off"));
  });

  it("keeps the row and says why when the request fails, queues nothing, and makes one task when the answer was lost", async () => {
    let network: "down" | "loses the answer" | "up" = "down";
    const { sent, wrap } = adds(async (send) => {
      const answer = network === "down" ? null : await send();
      if (network !== "up") throw new TypeError("Failed to fetch");
      return answer!;
    });
    const at = await start([left("Call the venue")], {}, wrap);
    button(at, "Add Call the venue").click();
    await vi.waitFor(() => expect(noted()).toContain("Can't reach the server."));
    expect(rows(at)).toEqual(["Call the venue Might not be for you Add"]);
    expect(at.store.outbox).toEqual([]);
    for (const next of ["loses the answer", "up"] as const) {
      network = next;
      await new Promise((done) => setTimeout(done, 20));
      button(at, "Add Call the venue").click();
      await vi.waitFor(() => expect(sent).toHaveLength(next === "up" ? 3 : 2));
    }
    await vi.waitFor(() => expect(rows(at)).toEqual(["Added “Call the venue” Undo"]));
    await vi.waitFor(() => expect(titles(at)).toEqual(["Call the venue"]));
  });

  it("says that an open task has the title, or that the item is gone, and drops the row", async () => {
    const at = await start([left("Call the venue"), left("Print the maps"), left("Order the badges")]);
    at.server.state.tasks.push({ id: "t9", title: "call the venue", status: "inbox", position: 1, tags: [] });
    button(at, "Add Call the venue").click();
    await vi.waitFor(() => expect(noted()).toContain("You already have an open task with this title."));
    at.server.state.leftOff = at.server.state.leftOff.filter((i: LeftOffItem) => i.data!.title !== "Print the maps");
    button(at, "Add Print the maps").click();
    await vi.waitFor(() => expect(noted()).toContain("This is no longer in the list."));
    await vi.waitFor(() => expect(rows(at)).not.toContain("Print the maps Might not be for you Add"));
    // One whose title a task took is left out as soon as this device has the task.
    await at.store.refresh();
    await vi.waitFor(() => expect(rows(at)).toEqual(["Order the badges Might not be for you Add"]));
  });

  it("follows a change that comes with a tag's", async () => {
    const at = await start([left("Call the venue"), left("Print the maps")]);
    at.server.state.leftOff = [at.server.state.leftOff[1]];
    at.server.change("LeftOffItem", { id: "i1" });
    at.server.change("Tag", { id: "home" });
    await at.store.sync();
    await vi.waitFor(() => expect(rows(at)).toEqual(["Print the maps Might not be for you Add"]));
  });

  it("follows a change that a refresh passes over", async () => {
    const at = await start([left("Call the venue"), left("Print the maps")]);
    at.server.state.leftOff = [at.server.state.leftOff[1]];
    at.server.change("LeftOffItem", { id: "i1" });
    await at.store.refresh();
    await vi.waitFor(() => expect(rows(at)).toEqual(["Print the maps Might not be for you Add"]));
  });

  it("follows what another device adds and undoes", async () => {
    const at = await start([left("Call the venue"), left("Print the maps")]);
    const all = at.server.state.leftOff;
    at.server.state.leftOff = [all[1]];
    await refreshNeeds(at.store);
    expect(rows(at)).toEqual(["Print the maps Might not be for you Add"]);
    button(at, "Add Print the maps").click();
    await vi.waitFor(() => expect(rows(at)).toEqual(["Added “Print the maps” Undo"]));
    await vi.waitFor(() => expect(titles(at)).toEqual(["Print the maps"]));
    await at.store.api.undoAiAction("left-i2");
    // Undone there already, which this device has yet to hear.
    undo(at).click();
    await vi.waitFor(() => expect(rows(at)).toEqual(["Print the maps Might not be for you Add"]));
    expect(noted()).toBeNull();
    button(at, "Add Print the maps").click();
    await vi.waitFor(() => expect(undo(at)).toBeTruthy());
    await at.store.api.undoAiAction("left-i2");
    await at.store.refresh();
    await refreshNeeds(at.store);
    await vi.waitFor(() => expect(rows(at)).toEqual(["Print the maps Might not be for you Add"]));
  });

  it("lets go of one added here that another device undid and added again", async () => {
    const at = await start([left("Call the venue"), left("Print the maps")]);
    button(at, "Add Call the venue").click();
    await vi.waitFor(() => expect(titles(at)).toEqual(["Call the venue"]));
    await at.store.api.undoAiAction("left-i1");
    await at.store.refresh();
    await refreshNeeds(at.store);
    await vi.waitFor(() => expect(rows(at)).toEqual(["Call the venue Might not be for you Add", "Print the maps Might not be for you Add"]));
    await at.store.api.addLeftOff("i1", "Call the venue");
    await at.store.refresh();
    await refreshNeeds(at.store);
    expect(rows(at)).toEqual(["Print the maps Might not be for you Add"]);
    expect(titles(at)).toEqual(["Call the venue"]);
  });

  // Answers each GET /needs with what the server had when it was asked, once
  // its number is let go; `lost` fails it instead.
  const slowNeeds = () => {
    const asked: ((lost?: boolean) => Promise<void>)[] = [];
    let slow = false;
    const wrap = (fetch: Fetch): Fetch => async (url, init) => {
      const answer = await fetch(url, init);
      if (!slow || !/\/needs(\?|$)/.test(String(url))) return answer;
      const lost = await new Promise<boolean>((go) => asked.push(async (fails = false) => {
        go(fails);
        await new Promise((done) => setTimeout(done, 20));
      }));
      if (lost) throw new TypeError("Failed to fetch");
      return answer;
    };
    const ask = async (at: Opened) => {
      slow = true;
      const n = asked.length;
      void refreshNeeds(at.store);
      await vi.waitFor(() => expect(asked).toHaveLength(n + 1));
      return asked[n];
    };
    return { asked, wrap, ask };
  };

  it("keeps an Add and an Undo when GET /needs answers what it was asked before them", async () => {
    const { wrap, ask, asked } = slowNeeds();
    const at = await start([left("Call the venue"), left("Print the maps")], {}, wrap);
    const beforeAdd = await ask(at);
    button(at, "Add Call the venue").click();
    await vi.waitFor(() => expect(titles(at)).toEqual(["Call the venue"]));
    await beforeAdd();
    expect(rows(at)).toEqual(["Added “Call the venue” Undo", "Print the maps Might not be for you Add"]);
    const beforeUndo = await ask(at);
    undo(at).click();
    const both = ["Call the venue Might not be for you Add", "Print the maps Might not be for you Add"];
    await vi.waitFor(() => expect(rows(at)).toEqual(both));
    // The request the Undo makes fails, so the older answer is the only one.
    await vi.waitFor(() => expect(asked).toHaveLength(3));
    await asked[2](true);
    await beforeUndo();
    expect(rows(at)).toEqual(both);
  });

  it("drops a GET /needs answer older than the one shown, and uses the only one when a newer request fails", async () => {
    const { wrap, ask } = slowNeeds();
    const at = await start([left("Call the venue")], { needs: [question] }, wrap);
    const asks = () => at.cards().filter((c) => c.dataset.question).length;
    await vi.waitFor(() => expect(asks()).toBe(1));
    const older = await ask(at);
    at.server.state.needs = [];
    at.server.state.leftOff = [];
    const newer = await ask(at);
    await newer();
    await older();
    expect(asks()).toBe(0);
    expect(section(at)).toBeNull();

    at.server.state.needs = [question, { ...question, id: "r8" }];
    const only = await ask(at);
    const failed = await ask(at);
    await failed(true);
    await only();
    expect(asks()).toBe(2);
    // A question dismissed since is not asked again.
    const beforeDismiss = await ask(at);
    await dismissQuestion(at.store, "r8");
    await beforeDismiss();
    expect(asks()).toBe(1);
  });

  it("says that an open task has the title when Undo finds it added again on another device", async () => {
    const at = await start([left("Call the venue"), left("Print the maps")]);
    button(at, "Add Call the venue").click();
    await vi.waitFor(() => expect(titles(at)).toEqual(["Call the venue"]));
    await at.store.idle();
    // Its new change has an id of its own, which this device never heard of.
    await at.store.api.undoAiAction("left-i1");
    at.server.state.leftOff = at.server.state.leftOff.filter((i: LeftOffItem) => i.id !== "i1");
    at.server.state.tasks.push({ id: "t9", title: "Call the venue", status: "inbox", position: 1, tags: [] });
    undo(at).click();
    await vi.waitFor(() => expect(noted()).toContain("You already have an open task with this title."));
    expect(rows(at)).toEqual(["Print the maps Might not be for you Add"]);
    expect(titles(at)).toEqual(["Call the venue"]);
  });

  it("brings the row back when the connection drops right after Undo", async () => {
    let down = false;
    const at: Opened = await start([left("Call the venue")], {}, (fetch) => async (url, init) => {
      if (down) throw new TypeError("Failed to fetch");
      const answer = await fetch(url, init);
      if (String(url).endsWith("/undo")) down = true;
      return answer;
    });
    button(at, "Add Call the venue").click();
    await vi.waitFor(() => expect(titles(at)).toEqual(["Call the venue"]));
    await at.store.idle();
    undo(at).click();
    await vi.waitFor(() => expect(undo(at)).toBeUndefined());
    expect(rows(at)).toEqual(["Call the venue Might not be for you Add"]);
    expect(titles(at)).toEqual([]);
  });

  it("greys Add while its request runs, also after the tab was left, and sends one request", async () => {
    let answer!: () => void;
    const { sent, wrap } = adds(async (send) => {
      await new Promise<void>((done) => { answer = done; });
      return send();
    });
    const at = await start([left("Call the venue"), left("Print the maps")], {}, wrap);
    button(at, "Add Call the venue").click();
    at.remount();
    heading(at).click();
    expect(["Add Call the venue", "Add Print the maps"].map((name) => button(at, name).getAttribute("aria-disabled"))).toEqual(["true", null]);
    button(at, "Add Call the venue").click();
    await new Promise((done) => setTimeout(done, 20));
    expect(sent).toHaveLength(1);
    answer();
    await vi.waitFor(() => expect(rows(at)).toEqual(["Print the maps Might not be for you Add"]));
    await vi.waitFor(() => expect(titles(at)).toEqual(["Call the venue"]));
  });

  it("goes by the code of a refusal, and shows the server's words for one without that code", async () => {
    const refusals = [
      { error: "Other words", code: "title_open" },
      { error: "The task's list was deleted." },
      { error: "Not now.", code: "other" }
    ];
    const at = await start([left("Call the venue")], {}, adds(async () => (
      new Response(JSON.stringify(refusals.shift()), { status: 409, headers: { "Content-Type": "application/json" } })
    )).wrap);
    for (const words of ["You already have an open task with this title.", "The task's list was deleted.", "Not now."]) {
      clearNote();
      button(at, "Add Call the venue").click();
      await vi.waitFor(() => expect(noted()).toContain(words));
      await vi.waitFor(() => expect(button(at, "Add Call the venue").getAttribute("aria-disabled")).toBeNull());
    }
  });

  it("counts only what can still be added, and hides an added one too while AI is off", async () => {
    const at = await start([left("Call the venue"), left("Print the maps")]);
    button(at, "Add Call the venue").click();
    await vi.waitFor(() => expect(undo(at)).toBeTruthy());
    expect(text(heading(at))).toBe("1 left off");
    at.store.setAiEnabled(false);
    await vi.waitFor(() => expect(section(at)).toBeNull());
    at.store.setAiEnabled(true);
    await vi.waitFor(() => expect(rows(at)).toEqual(["Added “Call the venue” Undo", "Print the maps Might not be for you Add"]));
  });

  it("keeps the focus in the row when an open task has the title, also of the last one, so A decides no card", async () => {
    onTestFinished(watchFocus());
    const at = await start([left("Call the venue"), left("Print the maps")], { changes: [task("a1", "Water the plants")] });
    for (const [id, title, next] of [["t8", "Call the venue", "Add Print the maps"], ["t9", "Print the maps", null]] as const) {
      at.server.state.tasks.push({ id, title, status: "inbox", position: 1, tags: [] });
      button(at, `Add ${title}`).focus();
      button(at, `Add ${title}`).click();
      await at.store.refresh();
      await vi.waitFor(() => expect(button(at, `Add ${title}`)).toBeNull());
      await vi.waitFor(() => expect(document.activeElement).toBe(next ? button(at, next) : heading(at)));
    }
    fireEvent.keyDown(document.activeElement!, { key: "a" });
    await new Promise((done) => setTimeout(done, 20));
    expect(needsCount(at.store)).toBe(1);
    expect(text(section(at))).toBe("Left off");
    at.tab.focus();
    await vi.waitFor(() => expect(section(at)).toBeNull());
  });

  it("keeps the empty heading through a press elsewhere, so the page moves after the click", async () => {
    const at = await start([left("Call the venue")]);
    at.server.state.tasks.push({ id: "t9", title: "Call the venue", status: "inbox", position: 1, tags: [] });
    button(at, "Add Call the venue").focus();
    button(at, "Add Call the venue").click();
    await at.store.refresh();
    await vi.waitFor(() => expect(document.activeElement).toBe(heading(at)));
    const settled = () => new Promise((done) => setTimeout(done, 20));
    fireEvent.mouseDown(at.tab);
    at.tab.focus();
    await settled();
    expect(text(section(at))).toBe("Left off");
    fireEvent.mouseUp(at.tab);
    expect(section(at)).toBeTruthy();
    fireEvent.click(at.tab);
    await vi.waitFor(() => expect(section(at)).toBeNull());
    expect(document.activeElement).toBe(at.tab);
  });

  it("lists an item whose title only a subtask has, also after Undo", async () => {
    const at = await start([left("Call the venue"), left("Print the maps")]);
    button(at, "Add Call the venue").click();
    await vi.waitFor(() => expect(titles(at)).toEqual(["Call the venue"]));
    at.server.state.tasks.push({ id: "t9", parent_id: "t1", title: "Call the venue", status: "inbox", position: 1, tags: [] });
    await at.store.refresh();
    undo(at).click();
    await vi.waitFor(() => expect(at.server.state.tasks.map((t: { id: string }) => t.id)).not.toContain("t-left-i1"));
    await vi.waitFor(() => expect(rows(at)).toEqual(["Call the venue Might not be for you Add", "Print the maps Might not be for you Add"]));
    expect(noted()).toBeNull();
  });

  it("keeps the task when it was edited after the add, and says why", async () => {
    const why = "This was edited after the change, so undo would lose that edit.";
    const at = await start([left("Call the venue")], {}, (fetch) => async (url, init) => (String(url).endsWith("/undo")
      ? new Response(JSON.stringify({ error: why, action: { id: "left-i1", status: "applied" } }), { status: 409, headers: { "Content-Type": "application/json" } })
      : fetch(url, init)));
    button(at, "Add Call the venue").click();
    await vi.waitFor(() => expect(undo(at)).toBeTruthy());
    undo(at).click();
    await vi.waitFor(() => expect(noted()).toContain(why));
    expect(rows(at)).toEqual(["Added “Call the venue” Undo"]);
    await vi.waitFor(() => expect(titles(at)).toEqual(["Call the venue"]));
  });

  it("shows nothing of it in the workspace switched to while the request ran", async () => {
    let answer!: () => void;
    const { sent, wrap } = adds(async (send) => {
      await new Promise<void>((done) => { answer = done; });
      return send();
    });
    const at = await start([left("Call the venue")], { accounts: [{ id: "a1", name: "Home" }, { id: "a2", name: "Work" }] }, wrap);
    button(at, "Add Call the venue").click();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    at.server.state.leftOff = undefined;
    const switched = at.store.switchWorkspace("a2");
    await vi.waitFor(() => expect(section(at)).toBeNull());
    answer();
    await switched;
    await new Promise((done) => setTimeout(done, 20));
    expect(section(at)).toBeNull();
    expect(noted()).toBeNull();
  });

  it("opens a sealed title here, sends it with the add, and keeps none of it on the device before that", async () => {
    const { sent, wrap } = adds(async () => { throw new TypeError("Failed to fetch"); });
    const at = await open([], { needs: [], changes: [] }, wrap);
    await encryptPages(at.server, at.store, "Lunch");
    const call = await at.store.api.sealedLeftOff({ id: "c1", name: "left_off", arguments: { items: [{ title: "Call the venue", name: "Mina", reason: "other_person" }] } }, []);
    const [{ id, ciphertext, key_version }] = (call.arguments as { items: { id: string; ciphertext: string; key_version: number }[] }).items;
    at.server.state.leftOff = [left("", "other_person", { id, data: null, ciphertext, key_version })];
    await refreshNeeds(at.store);
    heading(at).click();
    expect(rows(at)).toEqual(["Call the venue Mina was asked Add"]);
    button(at, "Add Call the venue").click();
    await vi.waitFor(() => expect(noted()).toContain("Can't reach the server."));
    expect(sent).toEqual([{ title: "Call the venue" }]);
    await at.store.saveNow();
    for (const kept of [at.storage, localStorage]) {
      const values = Array.from({ length: kept.length }, (_, i) => kept.getItem(kept.key(i)!));
      expect(values.join()).not.toMatch(/venue|Mina/);
    }
  });
});

describe("Needs you after a switch of workspace", () => {
  const accounts = [{ id: "a1", name: "Home" }, { id: "a2", name: "Work" }];
  // The second workspace has two changes of its own. `hold`: the first one's
  // decisions wait for `release`, which answers what it is given.
  async function begin(options: Record<string, unknown> & { changes?: object[] } = {}, hold = true) {
    const sent: string[] = [];
    let release: (answer?: Response) => void = () => {};
    const at = await open([], { needs: [], changes: [task("a1", "Call the bank"), task("a2", "Pay rent")], ...options }, (fetch) => async (url, init) => {
      const { pathname, searchParams } = new URL(String(url));
      const account = new Headers(init?.headers).get("X-Aquamarine-Account");
      if (account === "a2" && pathname.endsWith("/ai/actions")) {
        const own = [task("b1", "Order paper"), task("b2", "Book a room")].map((a) => ({ ...a, status: "proposed" }));
        return Response.json(searchParams.get("status") === "proposed" ? own : []);
      }
      if (account === "a2" && pathname.endsWith("/needs")) return Response.json({ items: [] });
      if (!/\/actions\/batch$|\/dismiss_question$|\/(run|reject|apply|undo|cancel)$/.test(pathname) && init?.method !== "PATCH") return fetch(url, init);
      sent.push(`${account} ${init?.body ? JSON.parse(String(init.body)).ids ?? "" : pathname.split("/").at(-2)}`);
      const answer = hold ? await new Promise<Response | undefined>((done) => { release = done; }) : undefined;
      return answer ?? fetch(url, init);
    });
    at.server.me.accounts = accounts;
    await at.store.refresh();
    const bar = () => text(at.el.querySelector(".needs-bar"));
    const switched = async () => {
      await at.store.switchWorkspace("a2");
      await vi.waitFor(() => expect(bar()).toBe("2 waiting 10 minutes"));
    };
    const answered = async (answer?: Response) => {
      release(answer);
      await new Promise((done) => setTimeout(done, 30));
    };
    const shown = () => text(at.el);
    onTestFinished(clearNote);
    return { ...at, sent, bar, switched, answered, shown };
  }
  const OWN = "2 waiting 10 minutes AI Add task “Book a room” Add Dismiss AI Add task “Order paper” Add Dismiss";

  it.each(["run", "list"])("shows nothing of a card whose dismiss was still on its way, in the %s", async (where) => {
    const { el, sent, shown, switched, answered } = await begin();
    if (where === "run") {
      buttonIn(el, "10 minutes").click();
      await new Promise((done) => setTimeout(done, 550));
    }
    buttonIn(el, "Dismiss").click();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await switched();
    await answered();
    expect(shown()).toBe(OWN);
  });

  it("shows no card whose change the server refused to make after the switch", async () => {
    const { el, sent, shown, switched, answered } = await begin();
    buttonIn(el, "Add").click();
    await vi.waitFor(() => expect(sent).toEqual(["a1 a1"]));
    await switched();
    await answered(Response.json({ results: [{ id: "a1", status: 409, error: "The task list is locked", action: { ...task("a1", "Call the bank"), status: "proposed" } }] }));
    expect(shown()).toBe(OWN);
    expect(document.getElementById("note")?.textContent ?? "").toBe("");
  });

  it("keeps a single change that was refused late out of the workspace switched to", async () => {
    const { store, sent, shown, switched, answered } = await begin();
    const decided = store.ai.decide(store.ai.actions.get("a1")!, "reject");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await switched();
    await answered(Response.json({ error: "The task list is locked", action: { ...task("a1", "Call the bank"), status: "proposed" } }, { status: 409 }));
    expect(await decided).toBe(false);
    expect(shown()).toBe(OWN);
  });

  it.each(["one by one", "as a set"])("shows a decision made %s once its own workspace is open again", async (how) => {
    const { store, sent, bar, switched, answered } = await begin();
    const change = store.ai.actions.get("a1")!;
    const decided = how === "as a set" ? store.ai.bulk("k", [change], "reject") : store.ai.decide(change, "reject");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await switched();
    await store.switchWorkspace("a1");
    await vi.waitFor(() => expect([...store.ai.actions.keys()].sort()).toEqual(["a1", "a2"]));
    await answered();
    await decided;
    expect(store.ai.latest(change).status).toBe("rejected");
    expect(store.ai.actions.get("a2")!.status).toBe("proposed");
    expect(bar()).toMatch(/^1 waiting/);
  });

  it.each(["alone", "in a set"])("keeps an edit, and the accept that waits for it, out of the workspace switched to, %s", async (how) => {
    const { store, sent, shown, switched, answered } = await begin();
    const change = store.ai.actions.get("a1")!;
    const before = () => store.ai.edit(change, { title: "Call the new bank" });
    const accepted = how === "alone" ? decideWithUndo(store, change, "apply", before) : bulkWithUndo(store, "k", [change], "apply", false, before);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await switched();
    await answered();
    // One the fix doesn't stop is held too.
    await answered();
    await accepted;
    expect(sent).toHaveLength(1);
    expect(shown()).toBe(OWN);
  });

  it.each(["done", "refused"])("answers no to an edit that is %s in another workspace", async (how) => {
    const { store, sent, shown, switched, answered } = await begin();
    const edited = store.ai.edit(store.ai.actions.get("a1")!, { title: "Call the new bank" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await switched();
    await answered(how === "refused" ? Response.json({ error: "Already decided", action: { ...task("a1", "Call the bank"), status: "proposed" } }, { status: 409 }) : undefined);
    expect(await edited).toBe(false);
    expect(shown()).toBe(OWN);
  });

  it("dismisses no older edit of a note in the workspace switched to while the newest was accepted", async () => {
    const edit = (id: string, body: string) => ({ id, tool: "notes_update", summary: "Edit “Plan”", arguments: { id: "p1", body } });
    const { store, sent, switched, answered } = await begin({ changes: [edit("n1", "Old"), edit("n2", "New")] });
    const slot = document.body.appendChild(document.createElement("div"));
    const dispose = render(() => <NoteProposal store={store} pageId="p1" body="Text" title="Plan" />, slot);
    onTestFinished(() => { dispose(); slot.remove(); });
    (await vi.waitFor(() => buttonIn(slot, "Accept all") ?? Promise.reject(new Error("no Accept all")))).click();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await switched();
    await answered();
    expect(sent.map((s) => s.slice(0, 2))).toEqual(["a1"]);
  });

  it.each(["done", "refused"])("shows nothing of an Undo that is %s after the switch", async (how) => {
    const { store, sent, shown, switched, answered } = await begin();
    const change = store.ai.actions.get("a1")!;
    const accepted = decideWithUndo(store, change, "apply");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await answered();
    expect(await accepted).toBe(true);
    const undone = decideWithUndo(store, store.ai.latest(change), "undo");
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    await switched();
    await answered(how === "refused" ? Response.json({ error: "Edited since", action: { ...task("a1", "Call the bank"), status: "proposed" } }, { status: 409 }) : undefined);
    await undone;
    expect(shown()).toBe(OWN);
    expect([...store.ai.actions.keys()].sort()).toEqual(["b1", "b2"]);
    if (how === "done") expect(document.getElementById("note")?.textContent ?? "").toBe("");
  });

  it("keeps the changes of a run stopped late out of the workspace switched to", async () => {
    const { store, sent, shown, switched, answered } = await begin();
    const run = { id: "r5", conversation_id: "r5", prompt: "Plan", reply: "", status: "running", error: null, question: null, created_at: "2026-11-01T00:00:00Z", actions: [] };
    store.ai.thread.runs = [run as unknown as AiRun];
    const stopped = store.ai.cancel();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await switched();
    await answered(Response.json({ ...run, status: "cancelled", actions: [{ ...task("a1", "Call the bank"), status: "proposed" }] }));
    await stopped;
    expect(shown()).toBe(OWN);
  });

  it("sends every batch of a long dismiss to the workspace it was made in", async () => {
    const { el, sent, shown, switched, answered } = await begin({ changes: Array.from({ length: 150 }, (_, i) => task(`c${i}`, `Task ${i}`, "r1")) });
    buttonIn(el, "Dismiss").click();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await switched();
    await answered();
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    await answered();
    expect(sent.map((s) => [s.slice(0, 2), s.split(",").length])).toEqual([["a1", 100], ["a1", 50]]);
    expect(shown()).toBe(OWN);
  });

  it.each([
    ["tasks_create", "away"], ["tasks_create", "away and back"], ["events_create", "away"], ["notes_create", "away"]
  ])("sends every batch of a long accept of plain changes, %s, after a switch %s", async (tool, where) => {
    const { store, sent, shown, switched, answered } = await begin({ changes: Array.from({ length: 150 }, (_, i) => ({ ...task(`c${i}`, `Item ${i}`, "r1"), tool })) });
    const accepted = store.ai.bulk("k", store.ai.proposals, "apply");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await switched();
    if (where === "away and back") await store.switchWorkspace("a1");
    await answered();
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    await answered();
    expect(await accepted).toEqual([]);
    expect(sent.map((s) => [s.slice(0, 2), s.split(",").length])).toEqual([["a1", 100], ["a1", 50]]);
    if (where === "away") expect(shown()).toBe(OWN);
  });

  const busy = () => Response.json({ error: "The server is busy" }, { status: 503 });
  const refusal = () => Response.json({ results: [{ id: "a1", status: 409, error: "Edited since", action: { ...task("a1", "Call the bank"), status: "applied", undoable: true } }] });
  const said = () => document.getElementById("note")?.textContent ?? "";
  // Accepts a1, then holds what `undo` sends.
  async function undoing(undo: (at: Awaited<ReturnType<typeof begin>>, applied: AiAction) => unknown, options = {}) {
    const at = await begin(options);
    const change = at.store.ai.actions.get("a1")!;
    const accepted = bulkWithUndo(at.store, "k", [change], "apply");
    await vi.waitFor(() => expect(at.sent).toHaveLength(1));
    await at.answered();
    await accepted;
    const undone = undo(at, at.store.ai.latest(change));
    await vi.waitFor(() => expect(at.sent).toHaveLength(2));
    await at.switched();
    return { ...at, undone };
  }
  const receipt = (a: AiAction) => ({ id: "a:1", at: "2026-11-02T00:00:00Z", writer: { kind: "ai", name: null, extension_id: null }, count: 1, items: [], actions: [a] }) as Receipt;

  it.each([
    ["answers 503", "away and back", busy, "The server is busy"], ["answers 409", "away and back", refusal, "Edited since"],
    ["answers 503", "away", busy, "The server is busy"], ["answers 409", "away", refusal, "Edited since"]
  ])("says why the Undo of a set did nothing when the server %s after a switch %s", async (_, where, answer, why) => {
    const { store, undone, answered } = await undoing(({ store }, a) => bulkWithUndo(store, "k", [a], "undo"));
    if (where === "away and back") await store.switchWorkspace("a1");
    await answered(answer());
    await undone;
    expect(said()).toContain(why);
    expect(said()).not.toContain("Undone");
  });

  it.each([["done", undefined, ""], ["refused", busy, "The server is busy"]])("says of a receipt's Undo that is %s after the switch only why it failed", async (_, answer, why) => {
    const { undone, answered } = await undoing(({ store }, a) => undoReceipt(store, receipt(a)));
    await answered(answer?.());
    await undone;
    expect(said()).toBe(why);
  });

  it.each([["done", undefined, ""], ["refused", busy, "The server is busy"]])("says of a run's Undo that is %s after the switch only why it failed", async (_, answer, why) => {
    const run = { id: "r1", conversation_id: "r1", prompt: "", reply: null, status: "done", error: null, question: null, created_at: "2026-11-01T00:00:00Z", actions: [{ ...task("a1", "Call the bank"), status: "applied", undoable: true }] };
    const slot = document.body.appendChild(document.createElement("div"));
    const { answered } = await undoing(async ({ store }) => {
      const dispose = render(() => <RunsTab store={store} workflows={[]} onOpen={() => {}} onChanged={() => {}} />, slot);
      onTestFinished(() => { dispose(); slot.remove(); });
      await vi.waitFor(() => expect(buttonIn(slot, "Undo")).toBeTruthy());
      buttonIn(slot, "Undo").click();
    }, { workflows: [{ id: "w1", name: "Sort" }], workflowRuns: { w1: [run] } });
    await answered(answer?.());
    expect(said()).toBe(why);
  });

  it("shows how a set that failed ended once its own workspace is open again", async () => {
    const { store, sent, switched, answered } = await begin();
    const accepted = store.ai.bulk("k", [store.ai.actions.get("a1")!], "apply");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await switched();
    expect(store.ai.bulks.size).toBe(0);
    await store.switchWorkspace("a1");
    await answered(busy());
    await accepted;
    expect(store.ai.bulks.get("k")).toMatchObject({ running: false, failed: [{ error: "The server is busy" }] });
  });

  it("keeps a new session when a long dismiss of the one before is refused its old token", async () => {
    const { store, sent, answered } = await begin({ changes: Array.from({ length: 150 }, (_, i) => task(`c${i}`, `Task ${i}`, "r1")) });
    const dismissed = store.ai.bulk("k", store.ai.proposals, "reject");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await store.signOut();
    const fetch = store.fetchFn!;
    store.fetchFn = store.api.fetch = async (url, init) => (String(url).endsWith("/session") && init?.method === "POST"
      ? Response.json({ token: "tok2", user: { id: "u1", name: "Ana" }, accounts }, { status: 201 }) : fetch(url, init));
    await store.redeemCode("a@example.com", "CODE", "p");
    expect(store.token).toBe("tok2");
    await answered();
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    await answered(Response.json({ error: "Sign in again" }, { status: 401 }));
    await dismissed;
    expect([store.signedIn, store.token]).toEqual([true, "tok2"]);
  });

  it.each([
    ["question", "before the switch ends"], ["question", "after the switch"],
    ["change", "before the switch ends"], ["change", "after the switch"]
  ])("says that the waiting dismiss of a %s failed %s, and brings its card back", async (kind, when) => {
    const change = { ...task("x1", "Follow up"), read_updated_at: "2026-11-02T06:00:00Z" };
    const { el, store, sent, shown, switched, answered } = await begin(kind === "question" ? { needs: [question], changes: [] } : { changes: [change] });
    await vi.waitFor(() => expect(buttonIn(el, "Dismiss")).toBeTruthy());
    buttonIn(el, "Dismiss").click();
    await vi.waitFor(() => expect(shown()).toContain("Dismissed “"));
    const offline = when === "before the switch ends";
    if (offline) {
      store.api.fetch = () => Promise.reject(new TypeError("offline"));
      // The switch waits for a delete that is still being sent.
      vi.spyOn(store as unknown as { commitHolds(): Promise<unknown> }, "commitHolds").mockReturnValueOnce(new Promise((done) => setTimeout(done, 50)));
    }
    await switched();
    if (!offline) {
      expect(sent).toHaveLength(1);
      await answered(Response.json({ error: "The server is busy" }, { status: 503 }));
    }
    await vi.waitFor(() => expect(document.querySelector("#note.error:not([hidden])")?.textContent).toContain(offline ? "Can't reach the server" : "The server is busy"));
    expect(needs.laterDismissed().size).toBe(0);
    expect(shown()).toBe(OWN);
  });

  it("shows no line of what was decided there, nor its run", async () => {
    const { el, bar, shown, switched } = await begin({ changes: ["Call the bank", "Pay rent", "Water the plants"].map((title, i) => task(`a${i}`, title)) }, false);
    buttonIn(el, "Dismiss").click();
    await vi.waitFor(() => expect(shown()).toContain("Dismissed “"));
    buttonIn(el, "10 minutes").click();
    expect(bar()).toBe("1 of 2 10 min left");
    await switched();
    expect(shown()).toBe(OWN);
  });

  it("sends a dismiss that waited behind its Undo to the workspace it was made in", async () => {
    const { el, sent, shown, switched } = await begin({ needs: [question], changes: [{ ...task("x1", "Follow up"), read_updated_at: "2026-11-02T06:00:00Z" }] }, false);
    await vi.waitFor(() => expect(shown()).toContain("Which project?"));
    for (const _ of [1, 2]) [...el.querySelectorAll("button")].filter((b) => b.textContent === "Dismiss").at(-1)!.click();
    await vi.waitFor(() => expect(el.querySelectorAll(".needs-done")).toHaveLength(2));
    expect(sent).toEqual([]);
    await switched();
    expect(sent.sort()).toEqual(["a1 r9", "a1 x1"]);
    expect(shown()).toBe(OWN);
  });
});

// The server's test reads the same table (crates/aquamarine-server/src/routes/ai/change_titles.rs).
describe("the title of one change", () => {
  beforeAll(() => wasmReady);
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date"] }));
  afterEach(() => {
    vi.useRealTimers();
    setDateFormat("day_month");
    setWorkspaceClock(undefined, "24h");
  });
  type Case = { tool: string; summary: string; arguments: object; title: string; event?: keyof typeof titles.events; server?: string; now?: string; date_format?: string; time_format?: string };
  // `days_skipped`: how many days in a row are skipped from each date.
  const cases = (titles.cases as Case[]).map((c) => [c.title, c] as const);
  const read = ({ title: _, event, server, now, date_format, time_format, ...change }: Case) => {
    vi.setSystemTime(now ?? titles.now);
    setDateFormat(date_format ?? "day_month");
    setWorkspaceClock(titles.timezone, time_format ?? "24h");
    const of: Partial<CalendarEvent> & { times_skipped?: number; days_skipped?: number } = event ? titles.events[event] : {};
    const skipped = (of.excluded_dates ?? []).flatMap((day) => Array.from({ length: of.days_skipped ?? 1 }, (_, i) => shiftDay(day, i)));
    const held = event ? [{ id: "e1", ...of, excluded_dates: Array(of.times_skipped ?? 1).fill(skipped).flat() }] : [];
    const store = { timezone: titles.timezone, cachedEvents: () => held, clock: (at: string) => fmtTime(at, time_format ?? "24h", titles.timezone) } as unknown as Store;
    return setTitle(store, [{ id: "c1", status: "proposed", remote: !!server, server, ...change } as unknown as AiAction]);
  };
  it.each(cases)("reads %s", (title, change) => {
    expect(read(change)).toBe(title);
  });
  it.each(cases.filter(([, c]) => /without|skipped/.test(c.event ?? "")))("reads the clock a few times for %s", (_, change) => {
    const clock = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    onTestFinished(() => clock.mockRestore());
    read(change);
    expect(clock.mock.calls.length).toBeLessThan(200);
  });
});

describe("Needs you beside the timeline", () => {
  let css: HTMLStyleElement;
  // CSS decides on the two columns, from the pane's size.
  const columns = (on: boolean) => {
    css.textContent = `[hidden] { display: none !important; } ${on ? ".today-timeline { display: grid; }" : ""}`;
    document.dispatchEvent(new Event("tilechange"));
  };
  beforeEach(() => { css = document.head.appendChild(document.createElement("style")); columns(true); });
  afterEach(() => { css.remove(); needs.setTodayTab("timeline"); });

  const triage = { workflow_name: "Morning triage" };
  const waiting = [task("b1", "Renew the card", "r2"), { ...task("a1", "Call the bank", "r1"), ...triage }, { ...task("a2", "Pay rent", "r1"), ...triage }, { ...task("c1", "Water the plants", "r3"), workflow_name: "Garden" }];
  async function today(changes: object[] = waiting, options: Record<string, unknown> = {}) {
    const server = fakeServer({ needs: [], tasks: [], ...options });
    server.me.user.ai_enabled = true;
    const ai = fakeAi(server, changes, { saved: true });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    await store.refresh();
    await store.ai.loadProposals();
    localStorage.clear();
    const el = document.body.appendChild(document.createElement("div"));
    el.className = "page";
    const nav = { go: vi.fn(), task: vi.fn(), ai: vi.fn(), page: vi.fn() };
    const dispose = render(() => <TimelineScreen store={store} nav={nav as unknown as Nav} actions={() => []} />, el);
    onTestFinished(() => { dispose(); el.remove(); store.stop(); });
    document.dispatchEvent(new Event("tilechange"));
    const seen = (node: Element) => !node.closest("[hidden]");
    const cards = () => [...el.querySelectorAll<HTMLElement>("[data-need]")].filter(seen);
    const titles = () => cards().map((c) => c.querySelector(".uc-label, .needs-question")!.textContent);
    const button = (name: string) => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => seen(b) && b.getAttribute("aria-label") === name);
    const lines = () => [...el.querySelectorAll(".needs-done")].filter(seen).map(text);
    const section = () => el.querySelector<HTMLElement>(".tl-needs")!;
    const note = () => el.querySelector<HTMLElement>(".today-tray")!;
    return { server, store, ai, el, nav, cards, titles, button, lines, section, note };
  }
  // A press this soon after the cards changed does nothing.
  const settle = () => new Promise((r) => setTimeout(r, 520));

  it("opens the full list from the arrow, and Back and Escape return the focus to it, but not from a field or an open menu", async () => {
    const { el, cards, button, note } = await today();
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    button("Open Needs you")!.click();
    expect(document.activeElement).toBe(button("Back to the timeline"));
    expect([el.querySelector<HTMLElement>(".tl-main")!.hidden, note().hidden]).toEqual([true, true]);
    expect(el.querySelector(".needs-bar")!.textContent).toContain("3 waiting");
    const field = el.appendChild(document.createElement("textarea"));
    fireEvent.keyDown(field, { key: "Escape" });
    expect(needs.todayTab()).toBe("needs");
    field.remove();
    const menu = document.body.appendChild(document.createElement("div"));
    menu.setAttribute("role", "menu");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(needs.todayTab()).toBe("needs");
    menu.remove();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(needs.todayTab()).toBe("timeline");
    expect(document.activeElement).toBe(button("Open Needs you"));
    button("Open Needs you")!.click();
    button("Back to the timeline")!.click();
    expect(document.activeElement).toBe(button("Open Needs you"));
  });

  it("keeps the Undo line and the cards as they are through the arrow and a pane made narrow and wide again", async () => {
    const { el, cards, titles, lines, button } = await today();
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    await settle();
    buttonIn(cards()[0], "Dismiss").click();
    await vi.waitFor(() => expect(lines()).toEqual(["Dismissed “Add task ‘Renew the card’” Undo"]));
    expect(titles()).toEqual(["Add 2 tasks", "Add task “Water the plants”"]);
    await settle();
    const tick = cards()[0].querySelector<HTMLInputElement>(".uc-tick")!;
    tick.click();
    const same = () => [tick.isConnected, tick.checked, lines()];
    const kept = [true, false, ["Dismissed “Add task ‘Renew the card’” Undo"]];
    button("Open Needs you")!.click();
    expect(same()).toEqual(kept);
    columns(false);
    expect(same()).toEqual(kept);
    expect(el.querySelector("[role=tabpanel]:not([hidden])")!.getAttribute("aria-labelledby")).toBe("today-tab-needs");
    needs.setTodayTab("timeline");
    expect(cards()).toEqual([]);
    columns(true);
    expect(same()).toEqual(kept);
    await settle();
    buttonIn(el.querySelector(".needs-done")!, "Undo").click();
    await vi.waitFor(() => expect(titles()).toEqual(["Add task “Renew the card”", "Add 2 tasks"]));
    expect(lines()).toEqual([]);
  });

  it("shows only the note once nothing waits, but keeps the last card's Undo", async () => {
    const { section, cards, lines, note, store } = await today([waiting[0]]);
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    await settle();
    buttonIn(cards()[0], "Add").click();
    await vi.waitFor(() => expect(lines()).toEqual(["Added task “Renew the card” Undo"]));
    expect(cards()).toEqual([]);
    expect(section().hidden).toBe(false);
    await settle();
    buttonIn(section().querySelector(".needs-done")!, "Undo").click();
    await vi.waitFor(() => expect([...store.tasks.values()].some((t) => t.title === "Renew the card")).toBe(false));
    await vi.waitFor(() => expect(section().hidden).toBe(true));
    expect(note().hidden).toBe(false);
  });

  it("decides one card for a double press, and nothing for A pressed outside the cards", async () => {
    const { server, el, cards, titles } = await today();
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    await settle();
    fireEvent.keyDown(document.body, { key: "a" });
    expect(cards()[0].querySelector(".accept")).not.toBeNull();
    buttonIn(cards()[0], "Add").click();
    await vi.waitFor(() => expect(titles()[0]).toBe("Add 2 tasks"));
    buttonIn(cards()[0], "Add 2").click();
    await new Promise((r) => setTimeout(r, 50));
    expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(["Renew the card"]);
    expect(el.querySelectorAll(".needs-done")).toHaveLength(1);
  });

  it("opens the full list at the question a link asks for, from another day", async () => {
    const { cards, button } = await today(waiting, { needs: [question] });
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    button("Previous day")!.click();
    needs.setTodayTab("needs");
    setQuestionToShow("r9");
    await vi.waitFor(() => expect((document.activeElement as HTMLElement).dataset.question).toBe("r9"));
  });

  it("goes on with the ten-minute run in a narrow pane, and ends it on the way back to the timeline", async () => {
    const { el, cards, button } = await today();
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    button("Open Needs you")!.click();
    await settle();
    el.querySelector<HTMLElement>("[data-start-run]")!.click();
    const bar = () => el.querySelector(".needs-bar p")!.textContent;
    expect(bar()).toBe("1 of 3");
    columns(false);
    expect([bar(), cards().length]).toEqual(["1 of 3", 1]);
    columns(true);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect([bar(), needs.todayTab()]).toEqual(["3 waiting", "needs"]);
    el.querySelector<HTMLElement>("[data-start-run]")!.click();
    button("Back to the timeline")!.click();
    expect(cards()).toHaveLength(2);
    expect(document.activeElement).toBe(button("Open Needs you"));
  });

  it("keeps a reply being edited, and the focus in it, in its place as new cards come before it", async () => {
    const reply = { id: "m1", run_id: "r8", tool: "u1__slack_send_message", summary: "Send a message in Slack", server: "Slack", remote: true, workflow_name: "Garden", arguments: { message: "Friday works." }, reply: { service: "Slack", draft: false, field: "message", limit: 5000, direct: false, text: "Friday works.", state: "waiting", started_at: null } };
    const { store, ai, el, cards } = await today([reply, waiting[3]]);
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    await settle();
    buttonIn(cards()[0], "Edit").click();
    const field = await vi.waitFor(() => { const at = el.querySelector<HTMLElement>(".reply-field"); expect(at).toBeTruthy(); return at!; });
    field.focus();
    ai.propose(task("n1", "New one", "r11"));
    ai.propose(task("n2", "New two", "r12"));
    await store.ai.loadProposals(true);
    await vi.waitFor(() => expect(needsCount(store)).toBe(4));
    expect([field.isConnected, document.activeElement === field, cards()[0].contains(field), cards().length]).toEqual([true, true, true, 2]);
  });

  it("moves the focus from a decided card to the next one, from Undo to the card that came back, and from the last to Undo", async () => {
    onTestFinished(watchFocus());
    const { el, titles, cards, lines } = await today([waiting[0], waiting[3]]);
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    await settle();
    cards()[0].focus();
    fireEvent.keyDown(cards()[0], { key: "d" });
    await vi.waitFor(() => expect(lines()).toEqual(["Dismissed “Add task ‘Renew the card’” Undo"]));
    await settle();
    const back = buttonIn(el.querySelector(".needs-done")!, "Undo");
    back.focus();
    fireEvent.click(back, { detail: 0 });
    await vi.waitFor(() => expect(titles()).toEqual(["Add task “Renew the card”", "Add task “Water the plants”"]));
    await vi.waitFor(() => expect(document.activeElement).toBe(cards()[0]));
    await settle();
    fireEvent.keyDown(cards()[0], { key: "a" });
    await vi.waitFor(() => expect(lines()).toEqual(["Added task “Renew the card” Undo"]));
    await vi.waitFor(() => expect(document.activeElement).toBe(cards()[0]));
    expect(titles()).toEqual(["Add task “Water the plants”"]);
    await settle();
    fireEvent.keyDown(document.activeElement!, { key: "d" });
    await vi.waitFor(() => expect(lines()).toEqual(["Dismissed “Add task ‘Water the plants’” Undo"]));
    await vi.waitFor(() => expect(document.activeElement).toBe(buttonIn(el.querySelector(".needs-done")!, "Undo")));
  });

  it("keeps the ticks of a card that doesn't show beside the timeline", async () => {
    const { el, cards, button } = await today([waiting[0], task("b2", "Book the van", "r4"), waiting[1], waiting[2]]);
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    const tick = () => el.querySelector<HTMLInputElement>(".uc-tick");
    expect(tick()).toBeNull();
    button("Open Needs you")!.click();
    await settle();
    tick()!.click();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(tick()).toBeNull();
    button("Open Needs you")!.click();
    expect(tick()!.checked).toBe(false);
    expect(el.querySelector(".needs-set:has(.uc-tick) .accept")!.textContent).toBe("Add 1");
  });

  it("does nothing for A and D from outside the cards, or while another day hides them", async () => {
    const { server, store, cards, button, note } = await today();
    await vi.waitFor(() => expect(cards()).toHaveLength(2));
    await settle();
    const press = (at: Element) => { for (const key of ["a", "d"]) fireEvent.keyDown(at, { key }); };
    press(document.body);
    press(note());
    button("Previous day")!.click();
    press(document.body);
    await new Promise((r) => setTimeout(r, 50));
    expect([needsCount(store), server.state.tasks.length]).toEqual([3, 0]);
  });

  it("opens the day's note from the arrow at its heading, on another day too", async () => {
    const { nav, button } = await today([], { pages: [{ id: "y", title: "2026-11-02", body: "", updated_at: "2026-11-02T10:00:00Z" }] });
    button("Previous day")!.click();
    button("Open yesterday's note")!.click();
    await vi.waitFor(() => expect(nav.page).toHaveBeenCalledWith("y"));
    button("Next day")!.click();
    expect(button("Open today's note")).toBeTruthy();
  });
});

describe("a suggestion of an outside agent", () => {
  it.each([
    [asks("notes_create", "Create note “Plan”", { title: "Plan", body: "Send Ana the <b>keys</b>" }), "Send Ana the <b>keys</b>"],
    [asks("tasks_create", "Add task “Call”", { title: "Call", priority: 1, notes: "Ask for the code" }), "Ask for the code"],
    [asks("people_add", "People: add “Lee”", { name: "Lee", email: "lee@example.com" }), "lee@example.com"],
    [asks("notes_publish", "Publish “Plan” on the web", { id: "p1", confirm: true, slug: "plan" }, { wait_reason: "Some links will not work for visitors: Secret plan." }), "Some links will not work for visitors: Secret plan."]
  ])("shows what it would write, not only its title: %o", async (change, shown) => {
    const { cards } = await open([], { changes: [change] });
    await vi.waitFor(() => expect(text(cards()[0]) ?? "").toContain(shown));
    expect(text(cards()[0])).not.toContain("confirm");
    expect(cards()[0].querySelectorAll("b").length).toBe(0);
  });
});

describe("the changes of a client over its limit", () => {
  // As GET /ai/actions lists them.
  const over = (n: number, tool = "tasks_complete", more = {}) => ({
    id: `b${n}`, client: "Claude", burst_id: "card", run_id: null, tool, arguments: { id: `t${n}` },
    summary: `${tool === "tasks_complete" ? "Complete" : "Reopen"} task “Chore ${n}”`, created_at: `2026-11-02T00:00:${String(n).padStart(2, "0")}Z`, ...more
  });
  const many = (n: number) => Array.from({ length: n }, (_, i) => over(i + 1));
  const begin = async (changes: object[], more = {}) => {
    const at = await open([], { changes, ...more });
    await vi.waitFor(() => expect(at.cards()).toHaveLength(1));
    const card = () => at.cards()[0];
    const boxes = () => [...card().querySelectorAll<HTMLInputElement>(".uc-tick")];
    return {
      ...at, card, boxes,
      title: () => card().querySelector(".uc-label")!.textContent,
      accept: () => card().querySelector<HTMLButtonElement>(".accept")!,
      sent: () => at.ai.requests.filter((r: { path: string }) => r.path === "/ai/actions/batch").map((r: { body: { decision: string; ids: string[] } }) => [r.body.decision, r.body.ids.length]),
      arrive: async (...actions: object[]) => { actions.forEach((a) => at.ai.propose(a)); await at.store.ai.loadProposals(true); }
    };
  };

  it("wait as one card, all ticked, with the first three shown", async () => {
    const { store, card, boxes, title, accept, sent, cards } = await begin(many(26));
    expect(needsCount(store)).toBe(1);
    expect([title(), accept().textContent, accept().dataset.variant]).toEqual(["Claude wants to complete 26 more tasks", "Complete 26", "default"]);
    expect(boxes().map((b) => [b.checked, b.getAttribute("aria-label")])).toEqual([1, 2, 3].map((n) => [true, `Include Complete task “Chore ${n}”`]));
    const more = buttonIn(card(), "Show 23 more");
    more.focus();
    more.click();
    expect(boxes()).toHaveLength(26);
    expect(document.activeElement).toBe(boxes()[3]);
    boxes()[1].click();
    expect(accept().textContent).toBe("Complete 25");
    accept().focus();
    accept().click();
    // The one without a tick still waits, with its own button.
    await vi.waitFor(() => expect(title()).toBe("Claude wants to complete 1 more task"));
    expect(text(card().querySelector(".needs-change"))).toBe("Complete task “Chore 2”");
    await vi.waitFor(() => expect(document.activeElement).toBe(accept()));
    expect(sent()).toEqual([["accept", 25]]);
    expect(cards()).toHaveLength(1);
  });

  it("always lists what removes or publishes something", async () => {
    const { title, boxes, card } = await begin([
      ...many(4),
      over(5, "notes_publish", { summary: "Publish note “Plan”" }),
      over(6),
      over(7, "events_delete", { summary: "Delete event “Swap”" }),
      over(8, "books_forget", { summary: "Books: forget “Dune”" })
    ]);
    expect(title()).toBe("Claude wants to make 8 more changes: complete 5 tasks, publish a note, delete an event and forget a book");
    expect(boxes().map((b) => b.getAttribute("aria-label")).slice(3)).toEqual(["Include Publish note “Plan”", "Include Delete event “Swap”", "Include Forget book “Dune”"]);
    buttonIn(card(), "Show 2 more").click();
    expect(boxes()).toHaveLength(8);
  });

  it("can't accept with no tick", async () => {
    const { boxes, accept } = await begin(many(2));
    for (const box of boxes()) box.click();
    expect([accept().textContent, accept().disabled]).toEqual(["Complete", true]);
  });

  it("accepts none that came while the card was open until it is ticked", async () => {
    const { boxes, title, accept, arrive, card, sent } = await begin(many(3));
    boxes()[2].focus();
    await arrive(over(4), over(5));
    expect([title(), accept().textContent]).toEqual(["Claude wants to complete 5 more tasks", "Complete 3"]);
    // The rows that were there keep the focus.
    expect(document.activeElement).toBe(boxes()[2]);
    buttonIn(card(), "Tick 2 new").click();
    expect([boxes().length, accept().textContent, document.activeElement === boxes()[3]]).toEqual([5, "Complete 5", true]);
    await arrive(over(6));
    accept().click();
    await vi.waitFor(() => expect(title()).toBe("Claude wants to complete 1 more task"));
    expect(sent()).toEqual([["accept", 5]]);
  });

  it("says why one was refused beside it, and makes the others", async () => {
    const why = "This record changed since the change was suggested. Check the change again.";
    const { card, title, accept, store } = await begin(many(6), { fail: { b5: why } });
    accept().click();
    await vi.waitFor(() => expect(title()).toBe("Claude wants to complete 1 more task"));
    expect(text(card().querySelector(".needs-change"))).toBe(`Complete task “Chore 5” ${why}`);
    expect([...store.ai.actions.values()].filter((a) => a.status === "applied")).toHaveLength(5);
  });

  it("sends more than the server takes at once in parts, and dismisses the whole card with Undo", async () => {
    const { card, accept, cards, sent, el } = await begin(many(130));
    expect(accept().textContent).toBe("Complete 130");
    buttonIn(card(), "Dismiss").click();
    await vi.waitFor(() => expect(text(el.querySelector(".needs-done"))).toBe("Dismissed “Complete 130 tasks” Undo"));
    expect(cards()).toHaveLength(0);
    buttonIn(el.querySelector(".needs-done")!, "Undo").click();
    await vi.waitFor(() => expect(cards()).toHaveLength(1));
    accept().click();
    await vi.waitFor(() => expect(cards()).toHaveLength(0));
    expect(sent()).toEqual([["skip", 100], ["skip", 30], ["reopen", 100], ["reopen", 30], ["accept", 100], ["accept", 30]]);
  });
});

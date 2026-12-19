// @vitest-environment jsdom
import { describe, it, expect, vi, onTestFinished } from "vitest";
import { render } from "solid-js/web";
import { fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import NeedsYou from "../src/screens/needs_you";
import { countLabel, needsCount } from "../src/needs";
import type { Nav } from "../src/screens/shell";

const task = (id: string, title: string, run_id?: string) => ({ id, run_id, tool: "tasks_create", summary: `Add task “${title}”`, arguments: { title } });
const question = { kind: "question", id: "r9", at: "2026-11-03T07:00:00Z", workflow_name: "Inbox", question: { text: "Which project?", options: ["Home", "Work"] }, conversation_id: "c9" };

type Fetch = typeof fetch;

async function open(more: object[] = [], options: Record<string, unknown> = { needs: [question] }, wrap: (fetch: Fetch) => Fetch = (f) => f) {
  const server = fakeServer(options);
  server.me.user.ai_enabled = true;
  // Two changes from one run, and one an MCP client proposed alone.
  const ai = fakeAi(server, [task("a1", "Call the bank", "r1"), task("a2", "Pay rent", "r1"), task("a3", "Water the plants"), ...more], { saved: true });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: wrap(ai.fetch) });
  await store.refresh();
  await store.ai.loadProposals();
  // Today's page, with the tab that was clicked to show the list.
  const el = document.createElement("div");
  el.className = "page";
  const tab = el.appendChild(document.createElement("button"));
  document.body.append(el);
  const slot = el.appendChild(document.createElement("div"));
  const nav = { go: vi.fn(), task: vi.fn(), ai: vi.fn() };
  const dispose = render(() => <NeedsYou store={store} nav={nav as unknown as Nav} />, slot);
  onTestFinished(() => { dispose(); el.remove(); store.stop(); });
  const cards = () => [...el.querySelectorAll<HTMLElement>("[data-need]")];
  return { server, store, el, tab, cards, nav };
}

describe("Needs you", () => {
  // A task agent's pass needs no model, so its Ask changes wait with AI off.
  it("loads the waiting changes with AI off", async () => {
    const server = fakeServer({ needs: [] });
    server.me.user.ai_enabled = false;
    const ai = fakeAi(server, [task("a1", "Focus", "r1")], { saved: true });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    onTestFinished(() => store.stop());
    await store.refresh();
    await vi.waitFor(() => expect(needsCount(store)).toBe(1));
  });

  it("shows one card per run's changes and per question, as many as the count says", async () => {
    const { store, cards } = await open();
    await vi.waitFor(() => expect(cards()).toHaveLength(3));
    expect(needsCount(store)).toBe(3);
    expect(cards().map((c) => c.querySelector(".uc-decide .accept, .needs-question")!.textContent)).toEqual(["Add all", "Add", "Which project?"]);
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

  it("names merges and line edits by their verb, not by the words their summaries quote", async () => {
    const merges = [
      { id: "m1", run_id: "rm", workflow_name: "Merge finder", tool: "notes_merge", summary: "Merge “Hall booking” into “Hackathon plan”: 1 line moves, 1 link changes", arguments: { id: "p1", from: "p2" } },
      { id: "m2", run_id: "rm", workflow_name: "Merge finder", tool: "tasks_merge", summary: "Merge task “book venue.” into “Book venue”", arguments: { id: "t1", from: "t2" } },
      { id: "m3", run_id: "rt", workflow_name: "Homes and tags", tool: "tags_merge", summary: "Merge tag “#meeting” into “#meetings”: 1 record", arguments: { from: "meeting", into: "meetings" } },
      { id: "l1", run_id: "rl", workflow_name: "Contradiction check", tool: "notes_replace_line", summary: "Edit “Spring hackathon”: “Venue: Northside Hall.”", arguments: { id: "p1", line: "Venue TBD.", text: "Venue: Northside Hall." } },
      { id: "l2", run_id: "rl", workflow_name: "Contradiction check", tool: "notes_insert_after", summary: "Add to “Spring hackathon”: “Both halls have lifts.”", arguments: { id: "p1", after: "Venue TBD.", text: "Both halls have lifts." } }
    ];
    const { cards } = await open(merges);
    await vi.waitFor(() => expect(cards()).toHaveLength(6));
    const card = (text: string) => cards().find((c) => c.textContent!.includes(text))!;
    expect(card("Hall booking").querySelector(".uc-decide .accept")!.textContent).toBe("Merge all");
    expect(card("Hall booking").textContent).toContain("Merge 1 note · merge 1 task");
    expect(card("Northside Hall").textContent).toContain("Edit 1 line · add 1 line");
    expect(card("#meeting").querySelector(".uc-decide .accept")!.textContent).toBe("Merge");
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

  it("shows a workflow paused after 3 failed runs, which Resume turns back on and Runs opens", async () => {
    const paused = { kind: "paused", id: "w1", at: "2026-11-03T07:00:00Z", workflow_name: "Morning summary", error: "The model could not be reached." };
    const workflow = { id: "w1", name: "Morning summary", instructions: "Sum up my day.", enabled: false, failures: 3, starts: [], conditions: null, last_run: null, next_run_at: null };
    const { server, store, cards, nav } = await open([], { needs: [paused], workflows: [workflow] });
    const card = () => cards().find((c) => c.textContent!.includes("Morning summary"));
    await vi.waitFor(() => expect(card()).toBeDefined());
    expect(card()!.querySelector(".needs-from")!.textContent).toBe("Morning summary paused after 3 failed runs");
    expect(card()!.querySelector(".needs-why")!.textContent).toBe("The model could not be reached.");
    const count = needsCount(store);
    const button = (text: string) => [...card()!.querySelectorAll("button")].find((b) => b.textContent === text)!;

    button("Runs").click();
    expect(nav.go).toHaveBeenCalledWith("workflows?workflow=w1");

    button("Resume").click();
    await vi.waitFor(() => expect(card()).toBeUndefined());
    expect(server.state.requests.filter((r: { method: string; path: string }) => r.method === "PATCH" && r.path === "/workflows/w1").map((r: { body: unknown }) => r.body)).toEqual([{ enabled: true }]);
    expect(needsCount(store)).toBe(count - 1);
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
  const stuck = { id: "ag1", name: "Stuck detector", tier: "ask" };
  const agentTask = (id: string, title: string, run_id: string, agent: object, review?: object) => ({ ...task(id, title, run_id), agent, ...(review && { review }) });
  const night = [
    ...["s1", "s2", "s3", "s4"].map((run, i) => agentTask(`x${i}`, `Follow up ${i + 1}`, run, stuck)),
    agentTask("h1", "Walk the venue", "h", stuck, { kind: "duplicate", reason: "Already waiting from Merge finder.", held: true, merged_into: null, receipt_id: "rc1" }),
    agentTask("m1", "Book the caterer", "m", { id: "ag3", name: "Inbox sorter", tier: "ask" }, { kind: "merged", reason: "Both move the venue's due date.", held: true, merged_into: "s1", receipt_id: "rc2" }),
    agentTask("g1", "Link Budget", "g", { id: "ag2", name: "Link gardener", tier: "suggest" })
  ];

  it("groups agents' sets under their name, three and +N more, holds back what the Reviewer held, and leaves a Suggest agent's out", async () => {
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
    const text = (node: Element | null) => node?.textContent?.replace(/\s+/g, " ").trim();
    // Each button and line of the group's foot, in order.
    const foot = () => [...group().querySelector(".needs-foot")!.querySelectorAll(".needs-foot > button, .needs-held")]
      .flatMap((n) => {
        if (n.matches("button")) return [n.textContent];
        const show = n.querySelector("button")!.textContent!;
        return [n.textContent!.slice(0, -show.length).trim(), show];
      });
    await vi.waitFor(() => expect(group()).not.toBeNull());
    // The run's set, the MCP change, the question and Stuck detector's 4 sets.
    expect(needsCount(store)).toBe(7);
    expect(el.textContent).not.toContain("Link Budget");
    expect(group().querySelectorAll("[data-need]")).toHaveLength(3);
    expect(foot()).toEqual(["+1 more", "Reviewer held back 1", "Show"]);
    // The merged set shows inside the older one, with why.
    const first = group().querySelector("[data-need]")!;
    expect(first.textContent).toContain("Book the caterer");
    expect(first.querySelector(".needs-review > span")!.textContent).toBe("With Inbox sorter's changes: Both move the venue's due date.");

    const button = (label: string) => [...group().querySelectorAll("button")].find((b) => b.textContent === label)!;
    button("Show").click();
    await vi.waitFor(() => expect(group().textContent).toContain("Walk the venue"));
    const held = [...group().querySelectorAll<HTMLElement>("[data-need]")].find((c) => c.textContent!.includes("Walk the venue"))!;
    expect(held.querySelector(".needs-review > span")!.textContent).toBe("Already waiting from Merge finder.");

    [...held.querySelectorAll("button")].find((b) => b.textContent === "Restore")!.click();
    await vi.waitFor(() => expect(needsCount(store)).toBe(8));
    expect(undone).toEqual(["rc1"]);
    expect(foot()).toEqual(["+2 more"]);

    // Restore on the merged card shows the merged set on its own again.
    [...group().querySelector("[data-need]")!.querySelectorAll("button")].find((b) => b.textContent === "Restore")!.click();
    await vi.waitFor(() => expect(needsCount(store)).toBe(9));
    expect(undone).toEqual(["rc1", "rc2"]);
  });

  it("puts the tasks Stuck detector flagged first in its group, where Split asks the model, Keep clears one, and Split goes with AI off", async () => {
    const flagged = (task_id: string, title: string) => ({ task_id, title, reason: "moved", moves: 4, due_on: "2026-12-12", flagged_at: "2026-12-19T06:00:00Z", agent: { id: stuck.id, name: stuck.name } });
    const { el, store, server } = await open([agentTask("x1", "Follow up", "s1", stuck)], { needs: [], stuck: [flagged("t1", "Venue walkthrough"), flagged("t2", "Renew passport"), flagged("t3", "Plan offsite")] });
    const group = () => el.querySelector<HTMLElement>("section.needs-group[aria-label='Stuck detector']")!;
    const card = (id: string) => group().querySelector<HTMLElement>(`[data-stuck='${id}']`);
    const buttons = (id: string) => [...card(id)!.querySelectorAll("button")].map((b) => b.textContent);
    await vi.waitFor(() => expect(card("t1")).not.toBeNull());
    expect(group().querySelector("[data-need]")).toBe(card("t1"));
    expect(card("t1")!.querySelector(".needs-why")!.textContent).toMatch(/^Moved 4 times · due /);
    expect(buttons("t1")).toEqual(["Venue walkthrough", "Split", "Give to agent", "Drop", "Keep"]);
    // Two runs' sets, the MCP change, and the three stuck tasks.
    expect(needsCount(store)).toBe(6);

    [...card("t1")!.querySelectorAll("button")].find((b) => b.textContent === "Keep")!.click();
    await vi.waitFor(() => expect(card("t1")).toBeNull());
    expect(server.state.stuckKept).toEqual(["t1"]);

    [...card("t2")!.querySelectorAll("button")].find((b) => b.textContent === "Split")!.click();
    await vi.waitFor(() => expect(card("t2")).toBeNull());
    expect(server.state.stuckSplit).toEqual(["t2"]);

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

  it("shows each talk People pages found as its own row, where Add logs it and ✕ dismisses it", async () => {
    const pages = { id: "ag5", name: "People pages", tier: "ask" };
    const talk = (id: string, name: string, topic: string) => ({
      id, run_id: "rp", workflow_name: "People pages", agent: pages, tool: "people_log_interaction",
      summary: `${name} · last talked about: ${topic}, 18 Dec`,
      arguments: { person_ids: [id], date: "2026-12-18", kind: "talked", summary: topic, refs: ["aquamarine/note-n1"] }
    });
    const decided: string[] = [];
    const { el } = await open([talk("p1", "Maya Chen", "budget"), talk("p2", "Sam Ito", "venue")], { needs: [] }, (fetch) => async (url, init) => {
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
    row("Sam Ito")!.querySelector<HTMLButtonElement>("button[aria-label^='Dismiss']")!.click();
    await vi.waitFor(() => expect(group()).toBeNull());
    expect(decided).toEqual(["accept p1", "skip p2"]);
  });
});

describe("countLabel", () => {
  it.each([[0, ""], [7, "7"], [99, "99"], [100, "99+"]])("shows %i as %j", (n, label) => {
    expect(countLabel(n)).toBe(label);
  });
});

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

async function open(more: object[] = [], options: Record<string, unknown> = { needs: [question] }) {
  const server = fakeServer(options);
  server.me.user.ai_enabled = true;
  // Two changes from one run, and one an MCP client proposed alone.
  const ai = fakeAi(server, [task("a1", "Call the bank", "r1"), task("a2", "Pay rent", "r1"), task("a3", "Water the plants"), ...more], { saved: true });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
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
});

describe("countLabel", () => {
  it.each([[0, ""], [7, "7"], [99, "99"], [100, "99+"]])("shows %i as %j", (n, label) => {
    expect(countLabel(n)).toBe(label);
  });
});

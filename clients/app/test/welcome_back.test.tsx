// @vitest-environment jsdom
import { describe, it, expect, vi, onTestFinished } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { WelcomeBack } from "../src/screens/welcome_back";
import type { Nav } from "../src/screens/shell";

const hoursAgo = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();
const item = (id: string, title: string, action = "updated") => ({ record_type: "Page", record_id: id, action, fields: ["body"], title, present: true });
const receipt = (id: string, writer: { kind: string; name: string | null }, items: object[]) => ({
  id, at: hoursAgo(1), writer: { extension_id: null, ...writer }, count: items.length, items, actions: []
});

async function open(options: { away?: object; activity?: object[]; storage?: Record<string, string>; tasks?: object[] } = {}) {
  const server = fakeServer({ away: options.away, activity: options.activity ?? [], ...(options.tasks && { tasks: options.tasks }) });
  const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
  for (const [k, v] of Object.entries(options.storage ?? {})) storage.setItem(k, v);
  const store = new Store(storage, { fetch: server.fetch });
  await store.refresh();
  const el = document.body.appendChild(document.createElement("div"));
  const nav = { go: vi.fn(), task: vi.fn(), page: vi.fn() };
  const dispose = render(() => <WelcomeBack store={store} nav={nav as unknown as Nav} />, el);
  onTestFinished(() => { dispose(); el.remove(); store.stop(); });
  const lines = () => [...el.querySelectorAll<HTMLElement>(".wb-line")].map((l) => l.textContent);
  return { server, el, lines, nav, storage };
}

const since = hoursAgo(9);

describe("Welcome back", () => {
  it("shows nothing before the member was first away", async () => {
    const { el, server } = await open({ activity: [receipt("c:1", { kind: "workflow", name: "Close-out" }, [item("p1", "Plan")])] });
    await vi.waitFor(() => expect(server.state.requests.some((r: { path: string }) => r.path === "/presence/away")).toBe(true));
    expect(server.state.requests.some((r: { path: string }) => r.path === "/activity")).toBe(false);
    expect(el.textContent).toBe("");
  });

  it("gives each writer one line with one action, then held notices and changes waiting for a device", async () => {
    const { lines, el, nav } = await open({
      away: { away_since: since, held: [{ reason: "quiet", count: 3 }, { reason: "focus", count: 1 }], waiting_for_device: 2 },
      activity: [
        receipt("c:3", { kind: "agent", name: "Link gardener" }, [item("p1", "Venue"), item("p2", "Budget")]),
        receipt("c:2", { kind: "workflow", name: "Lecture recap" }, [item("p3", "COMP2310")]),
        receipt("c:1", { kind: "agent", name: "Link gardener" }, [item("p4", "Sponsors")])
      ]
    });
    await vi.waitFor(() => expect(lines()).toHaveLength(5));
    expect(lines()).toEqual([
      "Link gardener updated 3 notesActivity",
      "Lecture recap updated note COMP2310Open",
      "Quiet hours held 3 notifications",
      "Focus held 1 notification",
      "Waiting for a device: 2 changes to encrypted notes"
    ]);
    expect(el.querySelector(".wb-since")!.textContent).toMatch(/^Since (yesterday )?\d\d:\d\d$/);
    [...el.querySelectorAll("button")].find((b) => b.textContent === "Open")!.click();
    expect(nav.go).toHaveBeenCalledWith("page/p3");
    [...el.querySelectorAll("button")].find((b) => b.textContent === "Activity")!.click();
    expect(nav.go).toHaveBeenCalledWith("activity/away");
  });

  it("says what the Reviewer did with other agents' sets, not their summaries", async () => {
    const hold = (id: string, summary: string) => ({ id, run_id: "rr", tool: "needs_hold", status: "applied", summary, arguments: {} });
    const { lines } = await open({
      away: { away_since: since, held: [], waiting_for_device: 0 },
      activity: [{
        ...receipt("c:1", { kind: "agent", name: "Reviewer" }, []),
        actions: [
          hold("h1", "Held back Merge finder's changes: Already waiting from Stuck detector."),
          hold("h2", "Showed Inbox sorter's changes with Stuck detector's: Both move the due date of Venue walkthrough."),
          hold("h3", "Held back Deadline watcher's changes: “Sponsor packets” changed after Deadline watcher proposed this.")
        ]
      }]
    });
    await vi.waitFor(() => expect(lines()).toHaveLength(1));
    expect(lines()[0]).toBe("Reviewer held back 2 change sets · showed 1 change setActivity");
  });

  it("names the note a one-line edit was made in, not the line", async () => {
    const edit = (id: string, tool: string, summary: string) => ({ id, run_id: "rd", tool, status: "applied", summary, arguments: {} });
    const { lines } = await open({
      away: { away_since: since, held: [], waiting_for_device: 0 },
      activity: [
        { ...receipt("c:2", { kind: "agent", name: "Distiller" }, []), actions: [edit("e1", "notes_replace_line", "Edit “Spring hackathon”: “Venue: Northside Hall”")] },
        { ...receipt("c:1", { kind: "agent", name: "Question queue" }, []), actions: [edit("e2", "notes_insert_after", "Add to “Spring hackathon”: “Which hall?”")] }
      ]
    });
    await vi.waitFor(() => expect(lines()).toHaveLength(2));
    expect(lines()[0]).toMatch(/^Distiller edited a line in Spring hackathon/);
    expect(lines()[1]).toMatch(/^Question queue added a line to Spring hackathon/);
  });

  it("puts the Daily brief line above the writers' lines, and shows the card for it alone", async () => {
    const { el } = await open({ away: { away_since: since, held: [], waiting_for_device: 0, brief: "Venue call at 10:00; 2 changes wait for you." } });
    await vi.waitFor(() => expect(el.querySelector(".wb-brief")?.textContent).toBe("Venue call at 10:00; 2 changes wait for you."));
    expect(el.querySelectorAll(".wb-line")).toHaveLength(0);
  });

  it("shows the card for slipped tasks alone, with Replan", async () => {
    const late = (id: string, due_on: string) => ({ id, title: id, status: "inbox", position: 1, tags: [], due_on });
    const { lines, el } = await open({
      away: { away_since: since, held: [], waiting_for_device: 0 },
      tasks: [late("a", "2020-01-01"), late("b", "2020-01-02"), late("c", "2999-01-01")]
    });
    await vi.waitFor(() => expect(lines()).toEqual(["2 tasks slippedReplan"]));
    expect([...el.querySelectorAll("button")].some((b) => b.textContent === "Replan")).toBe(true);
  });

  it("starts collapsed to its header line on a phone, with the totals in it", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(max-width: 599.98px)" }));
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const { el, lines } = await open({
      away: { away_since: since, held: [{ reason: "quiet", count: 3 }], waiting_for_device: 1 },
      activity: [
        receipt("c:2", { kind: "agent", name: "Link gardener" }, [item("p1", "Venue"), item("p2", "Budget")]),
        receipt("c:1", { kind: "workflow", name: "Lecture recap" }, [item("p3", "COMP2310")])
      ]
    });
    await vi.waitFor(() => expect(el.querySelector(".wb-tally")?.textContent).toBe(" · 4 changes · 3 held"));
    expect(lines()).toHaveLength(0);
    el.querySelector<HTMLButtonElement>(".wb-head button")!.click();
    expect(lines()).toHaveLength(4);
    expect(el.querySelector(".wb-tally")).toBeNull();
  });

  it("stays collapsed for this time away, and opens again for the next", async () => {
    const away = { away_since: since, held: [{ reason: "digest", count: 2 }], waiting_for_device: 0 };
    const first = await open({ away });
    await vi.waitFor(() => expect(first.lines()).toHaveLength(1));
    first.el.querySelector<HTMLButtonElement>(".wb-head button")!.click();
    expect(first.lines()).toHaveLength(0);
    expect(first.el.querySelector(".wb-head button")!.getAttribute("aria-expanded")).toBe("false");
    const saved = { "welcome_back:a1": first.storage.getItem("welcome_back:a1")! };

    const again = await open({ away, storage: saved });
    await vi.waitFor(() => expect(again.el.querySelector(".wb-since")).not.toBeNull());
    expect(again.lines()).toHaveLength(0);

    const later = await open({ away: { ...away, away_since: hoursAgo(2) }, storage: saved });
    await vi.waitFor(() => expect(later.lines()).toEqual(["Digest held 2 notifications"]));
  });

  it("stays dismissed for this time away, and shows again for the next", async () => {
    const away = { away_since: since, held: [{ reason: "digest", count: 2 }], waiting_for_device: 0 };
    const first = await open({ away });
    await vi.waitFor(() => expect(first.lines()).toHaveLength(1));
    first.el.querySelector<HTMLButtonElement>("[aria-label=Dismiss]")!.click();
    expect(first.el.textContent).toBe("");
    const saved = { "welcome_back:a1": first.storage.getItem("welcome_back:a1")! };

    const again = await open({ away, storage: saved });
    await vi.waitFor(() => expect(again.server.state.requests.some((r: { path: string }) => r.path === "/presence/away")).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(again.el.textContent).toBe("");

    const later = await open({ away: { ...away, away_since: hoursAgo(2) }, storage: saved });
    await vi.waitFor(() => expect(later.lines()).toEqual(["Digest held 2 notifications"]));
  });
});

// @vitest-environment jsdom
import { describe, it, expect, afterEach, onTestFinished, vi } from "vitest";
import { render, cleanup, fireEvent, screen, within } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { ApiError } from "../src/api";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { DayTray } from "../src/screens/today_tray";
import NeedsYou from "../src/screens/needs_you";
import type { Nav } from "../src/screens/shell";
import { notice } from "../src/notify";
import { sweepDay } from "../src/sweep";
import { journalEntries } from "../src/journal";
import { saveAiSuggestions, saveAutonomy } from "../src/suggest_setting";
import type { AiSuggestionRequest } from "../src/types";

// Stands in for an encrypted workspace whose owner agreed to send notes.
const gate = vi.hoisted(() => ({ sealedOptIn: false }));
vi.mock("../src/suggest_setting", async (original) => {
  const real = await original<typeof import("../src/suggest_setting")>();
  return { ...real, aiSuggestionsOn: (store: Store) => (gate.sealedOptIn ? Promise.resolve({ on: true, sealed: true }) : real.aiSuggestionsOn(store)) };
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  gate.sealedOptIn = false;
});

describe("sweepDay", () => {
  const at = (time: string) => new Date(`2026-11-03T${time}:00`);
  it.each([
    ["after the hour, not swept", at("18:30"), "18:00", "", undefined, { day: "2026-11-03", after: null }],
    ["at the hour exactly", at("18:00"), "18:00", "2026-11-01 20:00", undefined, { day: "2026-11-03", after: null }],
    ["after the hour, swept today up to an entry", at("19:00"), "18:00", "2026-11-03 17:10", undefined, { day: "2026-11-03", after: "17:10" }],
    ["before the hour, yesterday missed", at("08:00"), "18:00", "2026-11-01 21:00", undefined, { day: "2026-11-02", after: null }],
    ["before the hour, never swept", at("08:00"), "18:00", "", undefined, { day: "2026-11-02", after: null }],
    ["before the hour, yesterday swept up to an entry", at("08:00"), "18:00", "2026-11-02 22:15:04", undefined, { day: "2026-11-02", after: "22:15:04" }],
    ["before the hour, today swept already", at("08:00"), "18:00", "2026-11-03 07:00", undefined, null],
    ["the hour read in the workspace's zone", new Date("2026-11-03T18:30:00Z"), "18:00", "", "America/New_York", { day: "2026-11-02", after: null }],
    ["turned off", at("23:00"), "off", "", undefined, null]
  ])("%s", (_name, now, hour, swept, tz, want) => {
    expect(sweepDay(now, "2026-11-03", hour, swept, tz)).toEqual(want);
  });
});

describe("journalEntries", () => {
  it.each([
    ["one entry", "## Journal\n\n**09:05** Email the plumber\n", [["09:05", "Email the plumber"]]],
    ["lines of one entry", "## Journal\n\n**09:05** Email the plumber\nabout the leak\n", [["09:05", "Email the plumber\nabout the leak"]]],
    ["the AI's note left out", "## Journal\n\n**09:05** Email the plumber\n\n> AI: added a task\n\n**10:30** Call Sam\n", [["09:05", "Email the plumber"], ["10:30", "Call Sam"]]],
    ["other sections left out", "## Plan\n\n**08:00** not journal\n\n## Journal\n\n**09:05** Email the plumber\n\n## Notes\n\n**11:00** also not\n", [["09:05", "Email the plumber"]]],
    ["no Journal section", "Just notes\n", []],
    ["an empty stamp", "## Journal\n\n**09:05**\n", []],
    ["two in one minute", "## Journal\n\n**09:05** Email the plumber\n\n**09:05:40** Call Sam\n", [["09:05", "Email the plumber"], ["09:05:40", "Call Sam"]]]
  ])("%s", (_name, body, want) => {
    expect(journalEntries(body).map((e) => [e.anchor, e.text])).toEqual(want);
  });
});

const BODY = "## Journal\n\n**09:05** Need to email the plumber about the leak.\n\n**12:30** Have to book the vet.\n\n**17:10** Should renew my passport before March.\n";

// A daily note with three entries: one a task already links to, one with a
// dismissed suggestion, and one the model finds a task in, which it says is
// the open task `same`.
function sweepServer(same?: string) {
  const server = fakeServer({
    today: "2026-11-03",
    preferences: { journal_sweep: "00:00", journal_swept_on: "" },
    pages: [{ id: "p1", title: "2026-11-03", body: BODY, updated_at: "2026-11-03T10:00:00Z" }],
    tasks: [{ id: "t1", title: "Book the vet", status: "inbox", position: 1, tags: [], page_id: "p1", source_anchor: "12:30" }]
  });
  server.me.user.ai_enabled = true;
  server.state.decisions.push({ id: "d1", page_id: "p1", kind: "task", decision: "dismissed", data: { key: "ai|task|renew my passport", text: "renew my passport" }, created_at: "2026-11-03T18:00:00Z" });
  const asked: AiSuggestionRequest[] = [];
  const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
    if (!String(url).endsWith("/ai/suggestions")) return server.fetch(url, init);
    const body = JSON.parse(String(init.body)) as AiSuggestionRequest;
    asked.push(body);
    // The server's limits on candidates, as the contract suite checks them.
    const refused = (error: string) => new Response(JSON.stringify({ error }), { status: 422, headers: { "Content-Type": "application/json" } });
    if ((body.candidates?.length ?? 0) > 20) return refused("Candidates are too many (maximum is 20)");
    if (body.candidates?.some((c) => [...c.title].length > 200)) return refused("Candidate title is too long (maximum is 200 characters)");
    const suggestions = body.paragraphs.flatMap((p) => {
      const found = [["email the plumber", "Email the plumber"], ["order the skylight", "[ ] Order the skylight"], ["email Tim", "Email Tim"], ["renew my passport", "Renew passport"]].find(([quote]) => p.text.includes(quote));
      if (!found) return [];
      const at = p.text.indexOf(found[0]);
      return [{ paragraph_id: p.id, span: [at, at + found[0].length], kind: "task", fields: { title: found[1] }, blanks: [], confidence: 0.8, label: "Task", ...(same ? { same_as: { id: same, p: 0.9 } } : {}) }];
    });
    return new Response(JSON.stringify({ suggestions }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  return { server, asked, fetch };
}

const nav = { go: vi.fn(), task: vi.fn(), page: vi.fn() };

// Today's Needs you tab lists what the sweep found; the tray beside it sweeps.
async function openChat(store: Store) {
  render(() => <><NeedsYou store={store} nav={nav as unknown as Nav} /><DayTray store={store} nav={nav} date={store.today!.date} offset={0} docked onClose={() => {}} /></>);
}

describe("journal sweep in today's tray", () => {
  it("lists tasks the journal mentions until each is added or dismissed, then only later entries", async () => {
    const { server, asked, fetch } = sweepServer();
    const signedIn = () => memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const first = new Store(signedIn(), { fetch });
    await first.refresh();
    await openChat(first);
    const found = () => document.querySelector<HTMLElement>(".needs-group[aria-label=\"Tasks from your journal\"]");
    const chips = () => [...document.querySelectorAll<HTMLElement>(".needs-group .needs-text")];
    const title = (chip: HTMLElement) => chip.firstChild!.textContent;
    // Words that only repeat the title are not shown again under it.
    await vi.waitFor(() => expect(chips().map((c) => [title(c), c.querySelector(".needs-detail")?.textContent])).toEqual([["Email the plumber", undefined]]));
    // The linked entry is not sent.
    expect(asked.map((r) => r.paragraphs.map((p) => p.text))).toEqual([["Need to email the plumber about the leak.", "Should renew my passport before March."]]);
    expect(asked[0].anchor_date).toBe("2026-11-03");

    // Nothing is saved as swept while a task waits, so a reload offers it again.
    expect(server.me.account.preferences.journal_swept_on).toBe("");
    cleanup();
    first.stop();
    const store = new Store(signedIn(), { fetch });
    await store.refresh();
    await openChat(store);
    const chip = await vi.waitFor(() => {
      expect(chips().map(title)).toEqual(["Email the plumber"]);
      return chips()[0].parentElement!.querySelector<HTMLButtonElement>("button")!;
    });

    // A double click adds it once; with nothing left to decide, the day is
    // saved as swept up to its last entry, for every device.
    fireEvent.click(chip);
    fireEvent.click(chip);
    await vi.waitFor(() => expect(server.me.account.preferences.journal_swept_on).toBe("2026-11-03 17:10"));
    await store.flush();
    expect(server.state.tasks.filter((t: any) => t.title === "Email the plumber")).toMatchObject([{ page_id: "p1", source_anchor: "09:05" }]);
    expect(found()!.querySelector(".needs-done span")!.textContent).toBe("Added “Email the plumber”");
    fireEvent.click(within(found()!).getByRole("button", { name: "Undo" }));
    await vi.waitFor(() => expect(server.state.tasks.map((t: any) => t.title)).toEqual(["Book the vet"]));
    await vi.waitFor(() => expect(server.state.decisions.map((d: any) => d.data?.key)).toContain("ai|task|email the plumber"));
    expect(document.querySelector(".needs-group")).toBeNull();

    // Opening the tray again sends nothing until an entry is written later.
    cleanup();
    await openChat(store);
    await new Promise((r) => setTimeout(r, 30));
    expect(asked).toHaveLength(2);
    await store.updatePage("p1", { body: `${store.pages.get("p1")!.body}\n**19:00** Must ring the dentist.\n` });
    cleanup();
    await openChat(store);
    await vi.waitFor(() => expect(asked).toHaveLength(3));
    expect(asked[2].paragraphs.map((p) => p.text)).toEqual(["Must ring the dentist."]);
    await vi.waitFor(() => expect(server.me.account.preferences.journal_swept_on).toBe("2026-11-03 19:00"));
    store.stop();
  });

  describe("Undo of an added task that has a subtask", () => {
    const EDITED = "This was edited after the change, so undo would lose that edit.";
    async function added(body = BODY, open = async () => {}) {
      document.getElementById("note")?.replaceChildren();
      const { server, fetch } = sweepServer();
      server.state.pages[0].body = body;
      const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
      store.addEventListener("refused", (e) => notice({ kind: "failed", text: (e as CustomEvent<string>).detail }));
      onTestFinished(() => store.stop());
      await store.refresh();
      await openChat(store);
      const add = "Add Email the plumber";
      await screen.findByRole("button", { name: add });
      await open();
      fireEvent.click(await screen.findByRole("button", { name: add }));
      await screen.findByText("Added “Email the plumber”");
      await store.flush();
      const id = server.state.tasks.find((t: any) => t.title === "Email the plumber").id as string;
      return {
        store, server, id,
        line: () => [...document.querySelectorAll(".needs-done")].map((l) => l.textContent),
        // `detail: 0` is a key press, which the run ignores for half a second.
        undo: () => fireEvent.click(screen.getByRole("button", { name: "Undo" }), { detail: 1 }),
        elsewhere: () => { server.state.tasks.push({ id: "s1", title: "Mine", status: "inbox", parent_id: id }); },
        left: () => server.state.tasks.filter((t: any) => t.id === id || t.parent_id === id).map((t: any) => t.title),
        dismissed: () => server.state.decisions.filter((d: any) => d.data?.key === "ai|task|email the plumber").length,
        note: () => document.getElementById("note")?.textContent ?? ""
      };
    }
    const DONE = ["Added “Email the plumber”Undo"];

    it("keeps both tasks and its line, in the list", async () => {
      const f = await added();
      await f.store.createTask({ title: "Mine", parent_id: f.id });
      f.undo();
      await vi.waitFor(() => expect(f.note()).toContain(EDITED));
      await f.store.flush();
      expect(f.left()).toEqual(["Email the plumber", "Mine"]);
      expect(f.line()).toEqual(DONE);
      expect(f.dismissed()).toBe(0);
    });

    it("keeps its line in the ten-minute run", async () => {
      const f = await added(BODY.replace("book the vet", "email Tim").replace("12:30", "12:31"), async () => {
        fireEvent.click(screen.getByRole("button", { name: "10 minutes" }));
        // The run takes no press in its first half second.
        await new Promise((r) => setTimeout(r, 600));
      });
      expect(document.querySelector(".needs-run")).toBeTruthy();
      f.elsewhere();
      f.undo();
      await vi.waitFor(() => expect(f.note()).toContain(EDITED));
      await vi.waitFor(() => expect(f.line()).toEqual(DONE));
      expect(document.querySelector(".needs-run")).toBeTruthy();
      expect(f.left()).toEqual(["Email the plumber", "Mine"]);
    });

    it("brings the task and its line back when the server refuses an Undo made offline", async () => {
      const f = await added();
      const unreachable = vi.spyOn(f.store.api, "deleteTask").mockRejectedValue(new ApiError(0, "Offline"));
      f.undo();
      await vi.waitFor(() => expect(f.line()).toEqual([]));
      await vi.waitFor(() => expect(f.dismissed()).toBe(1));
      f.elsewhere();
      // The try made offline may still be ending.
      await f.store.flush();
      unreachable.mockRestore();
      await f.store.flush();
      expect(f.note()).toContain(EDITED);
      expect(f.line()).toEqual(DONE);
      expect(f.store.tasks.has(f.id)).toBe(true);
      expect(f.left()).toEqual(["Email the plumber", "Mine"]);
      await vi.waitFor(() => expect(f.dismissed()).toBe(0));
    });
  });

  it("sends nothing when AI suggestions are off for notes, and leaves the day for other devices", async () => {
    const { server, asked, fetch } = sweepServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    saveAiSuggestions(store, false);
    await openChat(store);
    await new Promise((r) => setTimeout(r, 30));
    expect(asked).toEqual([]);
    expect(server.me.account.preferences.journal_swept_on).toBe("");
    expect(document.querySelector(".needs-group")).toBeNull();
    store.stop();
  });

  it("lists no task whose title is already open, and saves the day as swept", async () => {
    const { server, asked, fetch } = sweepServer();
    server.state.tasks.push({ id: "t2", title: " email the PLUMBER", status: "inbox", position: 2, tags: [] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await openChat(store);
    await vi.waitFor(() => expect(server.me.account.preferences.journal_swept_on).toBe("2026-11-03 17:10"));
    expect(asked).toHaveLength(1);
    expect(document.querySelector(".needs-group")).toBeNull();
    store.stop();
  });

  it.each([
    ["Contact Tim re the leak", []],
    ["Email Sam about the leak", ["Email Tim"]]
  ])("lists a task the AI says is already open only when that one names someone else: %s", async (open, listed) => {
    const { server, fetch } = sweepServer("t2");
    server.state.pages[0].body = BODY.replace("the plumber about the leak", "Tim about the leak, then call Sam back");
    server.state.tasks.push({ id: "t2", title: open, status: "inbox", position: 2, tags: [] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await openChat(store);
    if (!listed.length) await vi.waitFor(() => expect(server.me.account.preferences.journal_swept_on).toBe("2026-11-03 17:10"));
    await vi.waitFor(() => expect([...document.querySelectorAll(".needs-group .needs-text")].map((c) => c.firstChild!.textContent)).toEqual(listed));
    store.stop();
  });

  it("lists a task without the checkbox the model copied into its title", async () => {
    const { server, fetch } = sweepServer();
    server.state.pages[0].body = "## Journal\n\n**09:05** Need to order the skylight.\n";
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await openChat(store);
    await vi.waitFor(() => expect([...document.querySelectorAll(".needs-group .needs-text")].map((c) => c.firstChild!.textContent)).toEqual(["Order the skylight"]));
    store.stop();
  });

  it("sends a long day in batches the server accepts", async () => {
    const { server, asked, fetch } = sweepServer();
    const page = server.state.pages.find((p: any) => p.id === "p1");
    page.body = "## Journal\n\n" + Array.from({ length: 10 }, (_, i) => `**${String(8 + i).padStart(2, "0")}:00** Entry number ${i + 1} about the day.`).join("\n\n") + "\n";
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await openChat(store);
    await vi.waitFor(() => expect(server.me.account.preferences.journal_swept_on).toBe("2026-11-03 17:00"));
    expect(asked.map((r) => r.paragraphs.length)).toEqual([8, 2]);
    store.stop();
  });

  it("finds tasks in a workspace with many open tasks, sending those the entries may be about", async () => {
    const { server, asked, fetch } = sweepServer();
    const open = (id: string, title: string, due_on: string | null = null) => ({ id, title, status: "inbox", position: 3, tags: [], due_on });
    server.state.tasks.push(
      ...Array.from({ length: 23 }, (_, i) => open(`far${i}`, `Chapter ${i + 1} draft`, "2027-06-01")),
      open("long", `Leak ${"🚰 drip ".repeat(35)}`.trim()),
      open("near", "Water the garden", "2026-11-04")
    );
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await openChat(store);
    await vi.waitFor(() => expect([...document.querySelectorAll(".needs-group .needs-text")].map((c) => c.firstChild!.textContent)).toEqual(["Email the plumber"]));
    expect(asked[0].candidates?.map((c) => c.id)).toEqual(["long", "near"]);
    store.stop();
  });

  it("sends no file names and only the words of a link, as the entry itself did", async () => {
    const { server, asked, fetch } = sweepServer();
    const page = server.state.pages.find((p: any) => p.id === "p1");
    page.body = "## Journal\n\n**08:00** ![[scan-of-passport.png]] renew this before March\n\n**09:00** [[tax-return.pdf]]\n\n**10:00** test the [[Release 0.2|release]] with [sam](aquamarine:people/r1)\n\n**11:00** [Pay the ferry fine today](aquamarine:saved/r2)\nbook the ferry\n";
    server.state.pages.push({ id: "rel", kind: "page", title: "Release 0.2", body: "", updated_at: "2026-11-01T10:00:00Z" });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await openChat(store);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0].paragraphs.map((p: any) => p.text)).toEqual(["renew this before March", "test the release with sam", "book the ferry"]);
    store.stop();
  });

  it("keeps task titles on the device for an encrypted workspace, sending its opt-in", async () => {
    gate.sealedOptIn = true;
    const { asked, fetch } = sweepServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await openChat(store);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toMatchObject({ allow_sealed: true });
    expect(asked[0].candidates).toBeUndefined();
    store.stop();
  });
});

describe("entries held unfiled while filing is set to Suggest", () => {
  async function held() {
    const at = "2026-11-03T10:00:00Z";
    const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "", updated_at: at }, { id: "f1", kind: "folder", title: "Novel", body: "", updated_at: at }] });
    server.me.user.ai_enabled = true;
    const ai = fakeAi(server, [], { blocks: [{ type: "filing", anchor: null, kind: "note", destination_id: "f1", title: "Dragon heist", confidence: 0.9, reason: "" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    await store.refresh();
    saveAutonomy(store, "file", "suggest");
    await store.captureChat.send("the dragon steals the crown");
    await openChat(store);
    const section = await screen.findByRole("region", { name: "Entries to file" });
    const made = () => server.state.pages.find((p: any) => p.title === "Dragon heist");
    return { store, server, section, made };
  }

  it("files an entry from its chip, and Undo takes it back", async () => {
    const { store, section, made } = await held();
    expect(within(section).getByText("Dragon heist in Novel")).toBeTruthy();
    // The entry shows under its chip, not only in a tooltip, so touch can read it.
    expect(within(section).getByText("the dragon steals the crown").className).toBe("needs-detail");
    fireEvent.click(within(section).getByRole("button", { name: "Add Dragon heist in Novel" }));
    await within(section).findByText("Filed “Dragon heist” in Novel");
    await store.flush();
    expect(made().parent_id).toBe("f1");
    expect(made().archived_at).toBeFalsy();
    fireEvent.click(within(section).getByRole("button", { name: "Undo" }));
    await vi.waitFor(() => expect(screen.queryByRole("region", { name: "Entries to file" })).toBeNull());
    await store.flush();
    expect(made().archived_at).toBeTruthy();
    store.stop();
  });

  it("records a file decision once the Dismissed line goes, and stops offering it", async () => {
    const { store, server, section, made } = await held();
    fireEvent.click(within(section).getByRole("button", { name: "Dismiss Dragon heist in Novel" }));
    // The dismiss waits behind its Undo until the tab is left.
    await within(section).findByText("Dismissed “Dragon heist in Novel”");
    expect(server.state.decisions).toEqual([]);
    cleanup();
    await vi.waitFor(() => expect(server.state.decisions).toContainEqual(expect.objectContaining({ page_id: "p1", kind: "file", decision: "dismissed" })));
    expect(made()).toBeUndefined();
    store.stop();
  });
});

describe("tasks typed in the capture chat without the AI", () => {
  it("links a task typed offline to the daily note made on this device", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    vi.setSystemTime(new Date(2026, 10, 3, 10, 0));
    const server = fakeServer({ today: "2026-11-03" });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    server.state.down = true;
    await store.captureChat.send("- [ ] call the plumber");
    await store.flush();
    server.state.down = false;
    await store.flush();
    const note = server.state.pages.find((p: any) => p.title === "2026-11-03");
    const stamp = note.body.match(/\*\*(\d{2}:\d{2})\*\* - \[ \] call the plumber/)?.[1];
    expect(stamp).toBeTruthy();
    expect(server.state.tasks.find((t: any) => t.title === "call the plumber")).toMatchObject({ page_id: note.id, source_anchor: stamp });
    store.stop();
  });

  it("unlinks the tasks made from an entry when the entry is undone", async () => {
    const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "", updated_at: "2026-11-03T10:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    await store.captureChat.send("- [ ] call the plumber");
    await store.flush();
    const made = () => server.state.tasks.find((t: any) => t.title === "call the plumber");
    expect(made()).toMatchObject({ page_id: "p1", source_anchor: expect.stringMatching(/^\d{2}:\d{2}$/) });
    await store.captureChat.unjournal(store.captureChat.messages[0].id);
    await store.flush();
    expect(made()).toMatchObject({ page_id: null, source_anchor: null });
    store.stop();
  });
});

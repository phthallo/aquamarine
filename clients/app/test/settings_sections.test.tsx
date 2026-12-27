// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Store } from "../src/store";
import { notice } from "../src/notify";
import { declarations, repoRoot } from "./css_rules";
import { fakeServer, memoryStorage, WORKFLOW_BLOCKS } from "./fake_server.js";
import { settingsScreen } from "../src/screens/settings";
import { workflowsScreen } from "../src/screens/workflows_screen";
import type { Nav } from "../src/screens/shell";
import { preload } from "./preload";

beforeAll(() => preload("screens/settings/workflows", "screens/settings/extensions", "screens/settings/import", "importers/ui"));

vi.mock("../src/platform.js", async (original) => ({ ...(await original<object>()), openExternal: vi.fn(), localFs: () => null, inTauri: () => false }));

const tick = () => new Promise((r) => setTimeout(r, 0));

async function open() {
  const server = fakeServer();
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const el = settingsScreen(store).el;
  // Solid delivers input events through the document.
  document.body.append(el);
  await tick();
  const show = async (tab: string) => {
    [...el.querySelectorAll<HTMLElement>("[role=tab]")].find((t) => t.textContent === tab)!.click();
    await tick();
  };
  return { server, el, show };
}

const rowOf = (el: HTMLElement, text: string) => [...el.querySelectorAll<HTMLElement>(".row, .workflows-row")].find((r) => r.querySelector("label, .gview-open")?.textContent === text)!;
const button = (el: HTMLElement, text: string) => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text)!;
const submit = (form: HTMLFormElement) => form.dispatchEvent(new Event("submit", { cancelable: true }));
const type = (input: HTMLInputElement, value: string) => { input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); };

describe("settings sections", () => {
  it("draws a section that loads apart from Settings in the same frame as the click, once Settings is open", async () => {
    const { el } = await open();
    [...el.querySelectorAll<HTMLElement>("[role=tab]")].find((t) => t.textContent === "Data")!.click();
    expect(el.textContent).toContain("Obsidian, Notion, Logseq, Google Keep or Things.");
  });

  it("shows a new device token once and offers no sign out for the current device", async () => {
    const { el, show } = await open();
    await show("Sign-in and devices");
    expect(rowOf(el, "This desktop").querySelector("button")).toBeNull();

    const field = el.querySelector<HTMLInputElement>('[aria-label="Add a device token"]')!;
    type(field, "Phone");
    submit(field.form!);
    await tick();
    expect(el.querySelector(".token")!.textContent).toBe("tok-d2");
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    el.querySelector<HTMLButtonElement>(".secret button")!.click();
    expect(writeText).toHaveBeenCalledWith("tok-d2");
    vi.unstubAllGlobals();
    const agent = [...el.querySelectorAll<HTMLElement>(".agent")].find((a) => a.querySelector(".agent-label")!.textContent === "Phone")!;
    expect(button(agent, "Sign out")).toBeTruthy();
  });

  it("adds a token on Suggest, or with the level and the exceptions picked", async () => {
    const { el, server, show } = await open();
    await show("Sign-in and devices");
    const field = () => el.querySelector<HTMLInputElement>('[aria-label="Add a device token"]')!;
    const form = () => field().form!;
    const posted = () => server.state.requests.filter((r) => r.path === "/settings/devices" && r.method === "POST").map((r) => r.body);
    const pick = (group: string, level: string) => button(form().querySelector<HTMLElement>(`[role="group"][aria-label="${group}"]`)!, level).click();
    type(field(), "Claude");
    expect(form().querySelector('[aria-label="Access"] [aria-pressed="true"]')!.textContent).toBe("Suggest");
    submit(form());
    await tick();
    expect(posted()[0]).toEqual({ name: "Claude", access: { level: "suggest", areas: {} } });

    type(field(), "Phone");
    pick("Access", "Full access");
    submit(form());
    await tick();
    expect(posted()[1]).toEqual({ name: "Phone" });

    type(field(), "Nothing");
    pick("Access", "None");
    submit(form());
    await tick();
    expect(posted()).toHaveLength(2);
    expect(form().querySelector("[role=alert]")!.textContent).toBe("Choose at least one kind of access.");
  });

  // The Workflows group of Models and tools, under fake timers.
  async function workflows(options: Record<string, unknown> = {}, query = "") {
    const wait = (ms = 20) => vi.advanceTimersByTimeAsync(ms);
    const server = fakeServer({ ai: {}, ...options });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { replace: vi.fn() };
    const screen = workflowsScreen(store, nav as unknown as Nav, query);
    const el = screen.el;
    document.body.append(el);
    await wait();
    const form = () => el.querySelector<HTMLFormElement>("form:has(#workflow-name)")!;
    // By its visible label, or by its name where it has no visible label.
    const field = <T extends HTMLElement = HTMLInputElement>(label: string) =>
      form().querySelector<T>(`:is(input, select, textarea)[aria-label="${label}"]`)
      ?? [...form().querySelectorAll(".field")].find((f) => f.querySelector(".label")?.textContent === label)?.querySelector<T>("input, select, textarea") as T;
    // The menu's item runs once the menu has closed, which jsdom never
    // reports, so after the 400 ms fallback in ui/menu-defer. An earlier
    // menu stays in the document for the same reason; the open one is last.
    const pickFrom = async (trigger: HTMLElement, role: string, item: string) => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await wait();
      // A level says what it does on a second line.
      const entry = [...document.querySelectorAll<HTMLElement>(`[role=${role}]`)].filter((i) => (role === "menuitemradio" ? i.textContent!.startsWith(item) : i.textContent === item)).at(-1)!;
      entry.focus();
      entry.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await wait(450);
    };
    const pick = (name: string, item: string) => pickFrom(el.querySelector<HTMLElement>(`[aria-label="${name} actions"]`)!, "menuitem", item);
    const setLevel = (name: string, level: string) => pickFrom(el.querySelector<HTMLElement>(`[aria-label^="Changes for ${name}:"]`)!, "menuitemradio", level);
    const cell = (name: string, column: string) => rowOf(el, name)?.querySelector(`.workflows-${column}`)?.textContent;
    // The whole of what the "Starts" cell says in short.
    const hint = (name: string) => rowOf(el, name)?.querySelector<HTMLElement>(".workflows-starts")?.title;
    // A start or condition card by its name ("Start 2", "Condition 1", "Group 1, any of").
    const card = (name: string) => form().querySelector<HTMLElement>(`[role=group][aria-label="${name}"]`)!;
    const inCard = <T extends HTMLElement = HTMLSelectElement>(name: string, label: string) =>
      [...card(name).querySelectorAll(".field")].find((f) => f.querySelector(".label")?.textContent === label)?.querySelector<T>("input, select") as T;
    const choose = (select: HTMLSelectElement, value: string) => {
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    };
    const formButton = (text: string) => [...form().querySelectorAll<HTMLButtonElement>("button")].filter((b) => b.textContent === text);
    const starts = () => [...inCard("Start 1", "Start").options].map((o) => o.textContent);
    const hints = () => [...form().querySelectorAll(".hint")].map((h) => h.textContent);
    return { server, screen, el, nav, wait, form, field, pick, setLevel, cell, hint, card, inCard, choose, formButton, starts, hints };
  }
  const plainStart = { days: null, run_at: null, every_hours: null, on_record: null, on_action: null };
  const start = (kind: string, more: Record<string, unknown> = {}) => ({ ...plainStart, kind, ...more });

  it("adds a workflow for each kind of start, runs it now, pauses it and deletes it with undo", async () => {
    // The Undo window of a delete is 10 seconds.
    vi.useFakeTimers();
    try {
      const { server, screen, el, wait, form, field, pick, setLevel, hint, inCard, choose, formButton, starts } = await workflows({
        ai: { servers: [{ id: "s1", name: "Notion", url: "https://mcp.notion.com/mcp", enabled: true, auth_kind: "none", status: "ready", last_error: null, tools: [] }] }
      });
      const tick = (label: string) => [...form().querySelectorAll("label")].find((l) => l.textContent === label)!.querySelector("input")!.click();
      const add = async (name: string, fill: () => Promise<void> | void) => {
        button(el, "New workflow").click();
        type(field("Name"), name);
        await fill();
        type(field("Instructions"), `Do ${name}`);
        submit(form());
        await wait();
      };
      const addStart = async (value: string) => {
        formButton("Add start")[0].click();
        await wait();
        choose(inCard("Start 1", "Start"), value);
      };
      const sent = (method: string, path: string) => server.state.requests.filter((r) => r.method === method && r.path === path).map((r) => r.body);

      await add("By hand", () => {
        expect(form().textContent).toContain("Only when you run it");
        // "Only if" stays closed until a condition is added.
        expect(form().textContent).not.toContain("Only if");
      });
      await add("Mornings", async () => {
        await addStart("schedule");
        expect(starts()).toEqual(["A task", "A calendar event", "A note", "On days at a time", "Every few hours", "An outside client asks"]);
        choose(inCard("Start 1", "Days"), "chosen");
        tick("Mon");
        tick("Wed");
        type(inCard("Start 1", "Time"), "06:30");
        tick("Fetch web pages");
        tick("Notion");
        button(form(), "Auto").click();
      });
      await add("Often", async () => {
        await addStart("interval");
        type(inCard("Start 1", "Hours"), "12");
        tick("Run on this device when the app is open");
      });
      await add("On change", async () => {
        await addStart("change:CalendarEvent");
        choose(inCard("Start 1", "Change"), "deleted");
      });
      const plain = { level: "ask", fetches: false, remote_server_ids: [], tool: null, tool_arguments: null, starts: [], conditions: null, runs_on: "server", save_after_read: false };
      expect(sent("POST", "/workflows")).toEqual([
        { ...plain, name: "By hand", instructions: "Do By hand" },
        { ...plain, name: "Mornings", instructions: "Do Mornings", starts: [start("schedule", { days: "MO,WE", run_at: "06:30" })], level: "auto", fetches: true, remote_server_ids: ["s1"] },
        { ...plain, name: "Often", instructions: "Do Often", starts: [start("interval", { every_hours: 12 })], runs_on: "device" },
        { ...plain, name: "On change", instructions: "Do On change", starts: [start("change", { on_record: "CalendarEvent", on_action: "deleted" })] }
      ]);
      expect(form()).toBeNull();
      expect(["By hand", "Mornings", "Often", "On change"].map(hint)).toEqual(["Only when you run it", "Mon, Wed at 06:30", "Every 12 hours. Runs when the app is open.", "When a calendar event is deleted"]);

      await pick("By hand", "Run now");
      expect(sent("POST", "/workflows/w1/run")).toHaveLength(1);
      expect(hint("By hand")).toMatch(/^Only when you run it · ran today at \d\d:\d\d$/);

      await setLevel("By hand", "Off");
      expect(sent("PATCH", "/workflows/w1")).toEqual([{ level: "off" }]);
      expect(hint("By hand")).toBe("Paused · only when you run it");

      await pick("By hand", "Delete");
      expect(rowOf(el, "By hand")).toBeUndefined();
      document.querySelector<HTMLButtonElement>("#note button")!.click();
      await wait(5000);
      expect(rowOf(el, "By hand")).toBeDefined();

      // The second delete has its own Undo window; the first one's has 5 seconds left.
      await pick("By hand", "Delete");
      // The list is read again while the delete waits.
      await pick("Often", "Run now");
      expect(rowOf(el, "By hand")).toBeUndefined();
      await wait(6000);
      expect(sent("DELETE", "/workflows/w1")).toEqual([]);
      await wait(4000);
      expect(sent("DELETE", "/workflows/w1")).toHaveLength(1);

      // Leaving Settings ends the Undo window.
      await pick("Often", "Delete");
      screen.dispose?.();
      await wait();
      expect(server.state.workflows.map((w: { name: string }) => w.name)).toEqual(["Mornings", "On change"]);
    } finally {
      vi.useRealTimers();
    }
  });

  const saved = { instructions: "Do it", fetches: false, remote_server_ids: [], enabled: true, failures: 0, last_run: null, next_run_at: null, starts: [], conditions: null };
  const taskAdded = { id: "st1", ...start("change", { on_record: "Task", on_action: "created" }) };
  const daily = (at = "07:00") => ({ id: `st-${at}`, ...start("schedule", { days: "daily", run_at: at }) });

  it("offers only running by hand on a server that names no kinds of start, and keeps the start of the workflow being edited", async () => {
    vi.useFakeTimers();
    try {
      const { server, el, wait, form, pick, starts, formButton, inCard } = await workflows({
        ai: { workflow_triggers: undefined, workflow_blocks: undefined },
        workflows: [{ ...saved, id: "c1", name: "On change", starts: [taskAdded] }]
      });
      button(el, "New workflow").click();
      expect(form().textContent).toContain("Only when you run it");
      expect(formButton("Add start")).toEqual([]);
      // A server that lists no conditions offers none.
      expect(formButton("Add condition")).toEqual([]);
      button(el, "Cancel").click();

      await pick("On change", "Edit");
      expect(starts()).toEqual(["A task"]);
      expect(inCard("Start 1", "Change").value).toBe("created");
      expect(formButton("Add start")).toEqual([]);
      submit(form());
      await wait();
      expect(server.state.requests.filter((r) => r.method === "PATCH").map((r) => r.body.starts)).toEqual([[start("change", { on_record: "Task", on_action: "created" })]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("warns under the trigger fields when MCP clients can write the kind of record a workflow watches, and says nothing when none can or the request fails", async () => {
    vi.useFakeTimers();
    try {
      const { server, el, wait, form, field, inCard, formButton, choose: pickValue } = await workflows({ workflowWriters: { Task: ["Claude"], CalendarEvent: ["Claude", "Cursor", "Zed"], Page: "fails" } });
      const choose = async (card: string, label: string, value: string) => {
        pickValue(inCard(card, label), value);
        await wait();
      };
      const addStart = async () => {
        formButton("Add start")[0].click();
        await wait();
      };
      const warning = () => [...form().querySelectorAll(".hint")].map((h) => h.textContent!).filter((text) => text.includes("may loop"));
      const asked = () => server.state.requests.filter((r) => r.path === "/workflows/writers").map((r) => r.query);

      button(el, "New workflow").click();
      expect(warning()).toEqual([]);
      // A new start is the first one offered: a task is added.
      await addStart();
      expect(warning()).toEqual(["Claude can also add tasks, so it may loop with this workflow."]);
      // The warning follows the starts, before Instructions.
      const hintEl = [...form().querySelectorAll(".hint")].find((h) => h.textContent!.includes("may loop"))!;
      expect(hintEl.compareDocumentPosition(inCard("Start 1", "Start")) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
      expect(hintEl.compareDocumentPosition(field("Instructions")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      // A second start on tasks names both actions in one warning, and asks again for nothing.
      await addStart();
      await choose("Start 2", "Change", "completed");
      expect(warning()).toEqual(["Claude can also add or complete tasks, so it may loop with this workflow."]);
      expect(asked()).toEqual(["?record=Task"]);

      // Once per kind of record.
      await choose("Start 1", "Start", "change:CalendarEvent");
      await choose("Start 1", "Change", "deleted");
      expect(warning()).toEqual([
        "Claude, Cursor and Zed can also delete calendar events, so one of them may loop with this workflow.",
        "Claude can also complete tasks, so it may loop with this workflow."
      ]);

      await choose("Start 1", "Start", "change:Page");
      expect(warning()).toEqual(["Claude can also complete tasks, so it may loop with this workflow."]);
      expect(document.getElementById("note")?.textContent || "").toBe("");
      type(field("Name"), "Notes");
      type(field("Instructions"), "Do it");
      submit(form());
      await wait();
      expect(server.state.workflows.map((w: { name: string }) => w.name)).toEqual(["Notes"]);

      server.state.workflowWriters.Task = [];
      button(el, "New workflow").click();
      await addStart();
      expect(warning()).toEqual([]);
      await choose("Start 1", "Start", "schedule");
      expect(warning()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([["Mon to Fri", ["Mon", "Tue", "Wed", "Thu", "Fri"]], ["Sat and Sun", ["Sat", "Sun"]]])("keeps Chosen days and its boxes when %s are ticked one by one", async (_case, ticks) => {
    vi.useFakeTimers();
    try {
      const { el, wait, card, inCard, choose, formButton } = await workflows();
      button(el, "New workflow").click();
      await wait();
      formButton("Add start")[0].click();
      await wait();
      formButton("Add condition")[0].click();
      await wait();
      choose(inCard("Condition 1", "Field"), "day_in");
      await wait();
      choose(inCard("Clock condition 1", "Days"), "chosen");
      await wait();
      const box = (day: string) => [...card("Clock condition 1").querySelectorAll("label")].find((l) => l.textContent === day)!.querySelector("input")!;
      for (const day of ticks) {
        box(day).focus();
        box(day).click();
        await wait();
      }
      expect(inCard("Clock condition 1", "Days").value).toBe("chosen");
      expect(ticks.map((day) => box(day)?.checked)).toEqual(ticks.map(() => true));
      expect(document.activeElement).toBe(box(ticks.at(-1)!));
    } finally {
      vi.useRealTimers();
    }
  });

  it("builds starts and conditions as cards, sends them, names them in the row, and keeps focus in the list", async () => {
    vi.useFakeTimers();
    try {
      const { server, el, wait, form, field, card, inCard, choose, formButton, hint, hints } = await workflows({ tasks: [{ id: "t1", title: "Plan", status: "inbox", position: 1, tags: ["work", "uni"] }] });
      const click = async (text: string) => {
        formButton(text)[0].click();
        await wait();
      };
      const sent = (method: string) => server.state.requests.filter((r) => r.method === method && r.path === (method === "POST" ? "/workflows" : "/workflows/w1")).map((r) => r.body);

      button(el, "New workflow").click();
      await wait();
      type(field("Name"), "Log finished work");
      await click("Add start");
      choose(inCard("Start 1", "Start"), "change:Page");
      choose(inCard("Start 1", "Change"), "updated");
      expect(hints()).toContain("At most once every 5 minutes.");
      await click("Add start");
      expect(document.activeElement).toBe(inCard("Start 2", "Start"));
      choose(inCard("Start 2", "Start"), "change:Task");
      choose(inCard("Start 2", "Change"), "completed");

      // A clock kind moves the card to the clock conditions, with focus.
      await click("Add condition");
      choose(inCard("Condition 1", "Field"), "time_between");
      await wait();
      expect(document.activeElement).toBe(inCard("Clock condition 1", "From"));
      // Typing in a card leaves it in place.
      const to = inCard<HTMLInputElement>("Clock condition 1", "To");
      to.focus();
      type(to, "17:30");
      type(to, "17:00");
      expect(document.activeElement).toBe(to);
      await click("Add condition");
      expect(inCard("Condition 1", "Field").value).toBe("tag");
      // It starts on a prompt that can't be chosen back.
      const prompt = inCard("Condition 1", "Is").options[0];
      expect([prompt.textContent, prompt.disabled, prompt.selected]).toEqual(["Choose a tag", true, true]);
      choose(inCard("Condition 1", "Is"), "work");
      // The value is named by its field.
      expect(inCard("Condition 1", "Is").getAttribute("aria-label")).toBe("Tag is");
      type(field("Instructions"), "Log it");
      submit(form());
      await wait();

      expect(sent("POST").map((b) => [b.starts, b.conditions])).toEqual([[
        [start("change", { on_record: "Page", on_action: "updated" }), start("change", { on_record: "Task", on_action: "completed" })],
        { clock: [{ kind: "time_between", from: "09:00", to: "17:00" }], match: "all", items: [{ kind: "tag", tag: "work" }] }
      ]]);
      expect(hint("Log finished work")).toBe("When a note is changed or a task is completed · only between 09:00 and 17:00 · only if tagged work");

      // Removing a card puts focus on the next one; Cancel discards the edit.
      const edit = async () => {
        const trigger = el.querySelector<HTMLElement>('[aria-label="Log finished work actions"]')!;
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await wait();
        const entry = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].filter((i) => i.textContent === "Edit").at(-1)!;
        entry.focus();
        entry.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await wait(450);
      };
      await edit();
      card("Start 1").querySelector<HTMLButtonElement>('[aria-label="Remove start: A note is changed"]')!.click();
      await wait();
      expect(document.activeElement).toBe(inCard("Start 1", "Start"));
      expect(inCard("Start 1", "Change").value).toBe("completed");
      button(el, "Cancel").click();
      await wait();
      [...document.querySelectorAll<HTMLButtonElement>(".confirm button")].find((b) => b.textContent === "Discard")!.click();
      await wait(450);
      expect(sent("PATCH")).toEqual([]);

      await edit();
      expect(inCard("Start 2", "Change").value).toBe("completed");
      card("Clock condition 1").querySelector<HTMLButtonElement>('[aria-label="Remove condition: Only between 09:00 and 17:00"]')!.click();
      await wait();
      expect(document.activeElement).toBe(inCard("Condition 1", "Field"));
      card("Condition 1").querySelector<HTMLButtonElement>('[aria-label="Remove condition: Tagged work"]')!.click();
      await wait();
      // With no condition left, "Only if" closes and focus goes to "Add condition" beside "Add start".
      expect(form().textContent).not.toContain("Only if");
      expect(document.activeElement).toBe(formButton("Add condition")[0]);
      submit(form());
      await wait();
      expect(sent("PATCH").map((b) => [b.starts.length, b.conditions])).toEqual([[2, null]]);
      expect(hint("Log finished work")).toBe("When a note is changed or a task is completed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds the form at the limits, marks a title it can't read, and saves an untouched workflow as it was", async () => {
    vi.useFakeTimers();
    try {
      const tag = "thesis-chapter-two-drafts-and-revisions";
      const folder = "Meetings with the supervisor about chapter three";
      const conditions = {
        clock: [{ kind: "time_between", from: "09:00", to: "18:00" }, { kind: "day_in", days: ["mon", "tue", "wed", "thu", "fri"] }],
        match: "all",
        items: [
          { kind: "made_by", by: "person" },
          { kind: "tag", tag },
          { kind: "note_folder", page_id: "f1" },
          { kind: "note_title_contains", text: "draft" },
          { kind: "note_daily", is: false },
          { items: [{ kind: "task_project", project_id: "pr1" }, { kind: "task_priority", priority: 3 }, { kind: "task_due_within", days: 7 }] }
        ]
      };
      const change = (on_record: string, on_action: string) => ({ id: `st-${on_record}-${on_action}`, ...start("change", { on_record, on_action }), extension_id: null, collection: null });
      const starts = [change("Page", "created"), change("Page", "updated"), change("Task", "completed"), daily("12:30"), { id: "st-call", ...start("call") }];
      const { server, el, wait, form, pick, hint, card, formButton } = await workflows({
        ai: { workflow_blocks: { ...WORKFLOW_BLOCKS, records: WORKFLOW_BLOCKS.records.map((r) => (r.record === "Page" ? { ...r, sealed: true } : r)) } },
        tasks: [{ id: "t1", title: "Plan", status: "inbox", position: 1, tags: [tag] }],
        projects: [{ id: "pr1", name: "Thesis" }],
        pages: [{ id: "p1", title: "Home" }, { id: "f1", title: folder }, { id: "p2", title: "Week 1", parent_id: "f1" }],
        workflows: [{ ...saved, id: "t1", name: "Thesis tracker", starts, conditions }]
      });
      expect(hint("Thesis tracker")).toBe(
        "Every day at 12:30 or when a note is added or a note is changed or a task is completed or an outside client asks · only between 09:00 and 18:00 · only on weekdays · "
        + `only if made by a person or API client and tagged ${tag} and in ${folder} and title contains “draft” and not a daily note and (in Thesis or high priority or due within 7 days)`
      );

      await pick("Thesis tracker", "Edit");
      await wait();
      const disabled = (text: string) => formButton(text).map((b) => b.disabled);
      expect(disabled("Add start")).toEqual([true]);
      expect(disabled("Add condition")).toEqual([true, true]);
      expect(disabled("Add group")).toEqual([true]);
      expect(form().textContent).toContain("At most 5 starts");
      expect(form().textContent).toContain("At most 8 conditions");
      expect(form().textContent).toContain("Not checked for the 12:30 start or when an outside client asks.");
      const note = (name: string) => [...card(name).querySelectorAll(":scope > .hint")].map((h) => h.textContent);
      expect(note("Condition 3")).toEqual(["Applies to the note starts only."]);
      expect(note("Condition 4")).toEqual(["Notes are encrypted, so titles can't be read."]);
      expect(card("Condition 4").querySelector<HTMLInputElement>("input")!.disabled).toBe(true);
      expect(note("Group 1, any of")).toEqual(["Applies to the task start only."]);
      expect(note("Start 5")).toEqual(["Started by tokens allowed to run workflows."]);
      const step = (label: string) => [...form().querySelectorAll("label")].find((l) => l.textContent!.trim() === label)!.querySelector("input")!;
      step("Tool").click();
      await wait();
      expect(note("Start 5")).toEqual(["Runs one tool: callers can't send text."]);
      step("Instructions").click();
      await wait();
      // Notes are sealed, so no title condition can be chosen for one.
      expect([...card("Condition 1").querySelectorAll("option")].find((o) => o.value === "note_title_contains")!.disabled).toBe(true);

      submit(form());
      await wait();
      const patched = server.state.requests.filter((r) => r.method === "PATCH").map((r) => r.body);
      expect(patched.map((b) => [b.starts, b.conditions])).toEqual([[starts.map((s) => ({ kind: s.kind, days: s.days, run_at: s.run_at, every_hours: s.every_hours, on_record: s.on_record, on_action: s.on_action })), conditions]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("builds its menus from what the server lists, and refuses the same start twice", async () => {
    vi.useFakeTimers();
    try {
      const { server, el, wait, form, field, card, inCard, choose, formButton } = await workflows({
        ai: {
          workflow_triggers: ["manual", "schedule", "interval", "change"],
          workflow_blocks: { records: [{ record: "Task", label: "task", actions: ["created", "completed"], sealed: false }], conditions: ["task_priority", "tag"] }
        }
      });
      button(el, "New workflow").click();
      await wait();
      formButton("Add start")[0].click();
      await wait();
      expect([...inCard("Start 1", "Start").options].map((o) => o.textContent)).toEqual(["A task", "On days at a time", "Every few hours"]);
      expect([...inCard("Start 1", "Change").options].map((o) => o.textContent)).toEqual(["is added", "is completed"]);
      formButton("Add condition")[0].click();
      await wait();
      expect([...inCard("Condition 1", "Field").querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Tag", "Priority"]);

      formButton("Add start")[0].click();
      await wait();
      choose(inCard("Start 2", "Change"), "created");
      type(field("Name"), "Twice");
      type(field("Instructions"), "Do it");
      submit(form());
      await wait();
      // Said under the start at fault, on its control, with focus there.
      expect(card("Start 2").querySelector(".form-error")?.textContent).toBe("The same start can't be added twice.");
      expect(document.activeElement).toBe(inCard("Start 2", "Change"));
      expect(inCard("Start 2", "Change").getAttribute("aria-invalid")).toBe("true");
      expect(document.getElementById(inCard("Start 2", "Change").getAttribute("aria-describedby")!)?.textContent).toBe("The same start can't be added twice.");
      expect(server.state.requests.filter((r) => r.method === "POST" && r.path === "/workflows")).toEqual([]);
      // The next edit clears it.
      choose(inCard("Start 2", "Change"), "completed");
      await wait();
      expect(form().querySelector(".form-error, [aria-invalid]")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  const recipes = {
    record: "ExtensionRecord", label: "Recipe (Recipes)", actions: ["created", "updated", "deleted"], sealed: false, extension_id: "recipes", collection: "recipes",
    fields: [{ field: "title", label: "Title", type: "text" }, { field: "servings", label: "Servings", type: "number" }, { field: "cooked", label: "Cooked", type: "date" }]
  };
  const extensionBlocks = (...collections: object[]) => ({
    workflow_triggers: ["manual", "schedule", "interval", "change"],
    workflow_blocks: { records: [{ record: "Task", label: "task", actions: ["created"], sealed: false }, ...collections], conditions: ["tag", "task_priority", "record_field"] }
  });

  it("starts a workflow on an extension collection and checks one of its fields", async () => {
    vi.useFakeTimers();
    try {
      const { server, el, wait, form, field, hint, inCard, choose, formButton } = await workflows({ ai: extensionBlocks(recipes) });
      button(el, "New workflow").click();
      await wait();
      formButton("Add start")[0].click();
      await wait();
      const startMenu = inCard("Start 1", "Start");
      expect([...startMenu.querySelectorAll("optgroup")].map((g) => [g.label, [...g.querySelectorAll("option")].map((o) => o.textContent)])).toEqual([["Recipes", ["Recipe"]]]);
      choose(startMenu, "change:ExtensionRecord:recipes/recipes");
      await wait();
      formButton("Add condition")[0].click();
      await wait();
      expect([...inCard("Condition 1", "Field").querySelectorAll("optgroup")].map((g) => [g.label, [...g.querySelectorAll("option")].map((o) => o.textContent)]))
        .toEqual([["Task", ["Priority"]], ["Recipe", ["Title", "Servings", "Cooked"]]]);
      choose(inCard("Condition 1", "Field"), "record_field:servings");
      await wait();
      expect([...inCard("Condition 1", "Comparison").options].map((o) => o.textContent)).toEqual(["Is", "Less than", "More than"]);
      choose(inCard("Condition 1", "Comparison"), "gt");
      type(inCard<HTMLInputElement>("Condition 1", "Value"), "4");
      type(field("Name"), "Big batch");
      type(field("Instructions"), "Plan leftovers");
      submit(form());
      await wait();
      const sent = server.state.requests.find((r) => r.method === "POST" && r.path === "/workflows")!.body as any;
      expect(sent.starts).toEqual([{ kind: "change", on_record: "ExtensionRecord", on_action: "created", extension_id: "recipes", collection: "recipes", days: null, run_at: null, every_hours: null }]);
      expect(sent.conditions).toEqual({ clock: [], match: "all", items: [{ kind: "record_field", field: "servings", op: "gt", value: 4 }] });
      expect(server.state.workflows[0].starts[0]).toMatchObject({ extension_id: "recipes", missing: false });
      expect(hint("Big batch")).toBe("When a Recipe record is added · only if Servings is more than 4");
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers only Tag for an encrypted extension collection and says why", async () => {
    vi.useFakeTimers();
    try {
      const { el, wait, inCard, choose, formButton, hints } = await workflows({ ai: extensionBlocks({ ...recipes, sealed: true }) });
      button(el, "New workflow").click();
      await wait();
      formButton("Add start")[0].click();
      await wait();
      choose(inCard("Start 1", "Start"), "change:ExtensionRecord:recipes/recipes");
      await wait();
      expect(hints()).toContain("Encrypted: conditions see only tags and author.");
      formButton("Add condition")[0].click();
      await wait();
      // Priority is a task's field, offered as for any workflow.
      expect([...inCard("Condition 1", "Field").querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Tag", "Priority"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts when a record gets a tag: offered in Change with the tag menu beside it, named in the list and saved", async () => {
    vi.useFakeTimers();
    try {
      const { server, el, wait, form, field, card, inCard, choose, formButton, hint } = await workflows({ tasks: [{ id: "t1", title: "Pack", status: "inbox", tags: ["ready", "work"] }], workflowWriters: { Task: ["Claude"] } });
      button(el, "New workflow").click();
      await wait();
      formButton("Add start")[0].click();
      await wait();
      for (const kind of ["change:CalendarEvent", "change:Page", "change:Task"]) {
        choose(inCard("Start 1", "Start"), kind);
        await wait();
        expect([...inCard("Start 1", "Change").options].at(-1)!.textContent).toBe("gets a tag");
      }
      choose(inCard("Start 1", "Change"), "tagged");
      await wait();
      const tag = () => inCard("Start 1", "Tag");
      expect([...tag().options].map((o) => o.textContent)).toEqual(["Choose a tag", "ready", "work"]);
      expect(form().textContent).toContain("Claude can also tag tasks");
      type(field("Name"), "Pick up");
      type(field("Instructions"), "Do it");
      submit(form());
      await wait();
      expect(card("Start 1").querySelector(".form-error")?.textContent).toBe("Choose a tag.");
      // A browser checks this first and would show its own words.
      expect(tag().checkValidity()).toBe(true);
      expect(document.activeElement).toBe(tag());
      choose(tag(), "ready");
      await wait();
      // A start on another kind of record keeps the tag.
      choose(inCard("Start 1", "Start"), "change:Page");
      await wait();
      expect(card("Start 1").querySelector('[aria-label="Remove start: A note gets the tag ready"]')).not.toBeNull();
      choose(inCard("Start 1", "Start"), "change:Task");
      await wait();
      submit(form());
      await wait();
      expect(server.state.requests.find((r) => r.method === "POST" && r.path === "/workflows")!.body.starts).toEqual([start("change", { on_record: "Task", on_action: "tagged:ready" })]);
      expect(hint("Pick up")).toContain("When a task gets the tag ready");
    } finally {
      vi.useRealTimers();
    }
  });

  it("says that a start's tag was deleted, and takes another tag in its place", async () => {
    vi.useFakeTimers();
    try {
      const gone = { id: "st9", ...start("change", { on_record: "Task", on_action: "tagged:old" }), missing: true };
      const { server, wait, form, pick, hint, inCard, hints, choose } = await workflows({ tasks: [{ id: "t1", title: "Pack", status: "inbox", tags: ["ready"] }], workflows: [{ ...saved, id: "x1", name: "Leftovers", starts: [gone] }] });
      expect(hint("Leftovers")).toBe("A start's tag was deleted · when a task gets the tag old");
      await pick("Leftovers", "Edit");
      expect(hints()).toContain("This tag no longer exists.");
      const tag = inCard("Start 1", "Tag");
      expect(tag.value).toBe("old");
      choose(tag, "ready");
      await wait();
      expect(inCard("Start 1", "Tag")).toBe(tag);
      expect(hints()).not.toContain("This tag no longer exists.");
      submit(form());
      await wait();
      expect(server.state.requests.find((r) => r.method === "PATCH")!.body.starts).toEqual([start("change", { on_record: "Task", on_action: "tagged:ready" })]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("marks a start on an uninstalled extension and lets it be removed", async () => {
    vi.useFakeTimers();
    try {
      const gone = { id: "st9", ...start("change", { on_record: "ExtensionRecord", on_action: "created", extension_id: "recipes", collection: "recipes", missing: true }) };
      const { server, wait, form, pick, hint, card, hints } = await workflows({ ai: extensionBlocks(), workflows: [{ ...saved, id: "x1", name: "Leftovers", starts: [taskAdded, gone] }] });
      expect(hint("Leftovers")).toBe("A start's extension is no longer installed · when a task is added or a recipes record is added");
      await pick("Leftovers", "Edit");
      expect(hints()).toContain("Extension removed, so this never starts.");
      expect(card("Start 2").querySelector("select")!.disabled).toBe(true);
      // Another change is refused here while the start stays, as the server would.
      const changeMenu = [...card("Start 1").querySelectorAll(".field")].find((f) => f.querySelector(".label")?.textContent === "Change")!.querySelector("select")!;
      changeMenu.value = "completed";
      changeMenu.dispatchEvent(new Event("change", { bubbles: true }));
      submit(form());
      await wait();
      // The reason replaces the card's note, which says the same.
      expect([...card("Start 2").querySelectorAll(".hint, .form-error")].map((h) => h.textContent)).toEqual(["This start's collection no longer exists. Remove it to save other changes."]);
      expect(document.activeElement?.getAttribute("aria-label")).toBe("Remove start: A recipes record is added");
      expect(server.state.requests.filter((r) => r.method === "PATCH")).toEqual([]);
      changeMenu.value = "created";
      changeMenu.dispatchEvent(new Event("change", { bubbles: true }));
      card("Start 2").querySelector<HTMLButtonElement>("[aria-label='Remove start: A recipes record is added']")!.click();
      await wait();
      submit(form());
      await wait();
      const patch = server.state.requests.find((r) => r.method === "PATCH" && r.path === "/workflows/x1")!.body as any;
      expect(patch.starts).toEqual([{ kind: "change", on_record: "Task", on_action: "created", days: null, run_at: null, every_hours: null }]);
    } finally {
      vi.useRealTimers();
    }
  });

  // A function: the fake server changes the workflows it is given.
  const proposal = (more: object = {}) => ({ ...saved, id: "p1", name: "Tidy inbox", starts: [taskAdded], enabled: false, fetches: false, proposed_by: "Claude", proposed_saves: true, proposed_fetches: true, ...more });

  it.each([
    ["task:t1", "Plan the trip", "Task", { kind: "task_project", project_id: "pr1" }],
    ["note:p2", "Week 1", "Page", { kind: "note_folder", page_id: "f1" }],
    ["note:p1", "Home", "Page", null]
  ])("opened from Automate… on %s, starts a new workflow when that record or its project or folder changes", async (automate, title, record, narrowed) => {
    vi.useFakeTimers();
    try {
      const { server, el, nav, wait, form, field } = await workflows({
        tasks: [{ id: "t1", title: "Plan the trip", status: "inbox", position: 1, tags: [], project_id: "pr1" }],
        projects: [{ id: "pr1", name: "Travel" }],
        pages: [{ id: "p1", title: "Home" }, { id: "f1", title: "Weekly" }, { id: "p2", title: "Week 1", parent_id: "f1" }]
      }, `automate=${automate}`);
      await wait(100);
      expect(el.querySelector("#workflow-pane-title")?.textContent).toBe("New workflow");
      expect(field("Name").value).toBe(title);
      // So that a reload or a saved tab opens the list, not another form.
      expect(nav.replace).toHaveBeenCalledWith("workflows");
      type(field("Instructions"), "Summarise what changed");
      submit(form());
      await wait();
      const body = server.state.requests.find((r) => r.method === "POST" && r.path === "/workflows")!.body as any;
      expect(body.starts.map((s: any) => [s.kind, s.on_record, s.on_action])).toEqual([["change", record, "updated"]]);
      expect(body.conditions?.items ?? []).toEqual(narrowed ? [narrowed] : []);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [{ kind: "schedule", days: "FR", run_at: "16:00" }, ["schedule", "FR", "16:00", null]],
    [{ kind: "schedule", days: "weekdays", run_at: null }, ["schedule", "weekdays", "09:00", null]],
    [{ kind: "interval", every_hours: 6 }, ["interval", null, null, 6]],
    [undefined, null]
  ])("opened with a request and the start %j, fills the form with both", async (start, sent) => {
    vi.useFakeTimers();
    try {
      const draft = encodeURIComponent(JSON.stringify({ start, instructions: "Summarise my week" }));
      const { server, el, nav, wait, form, field } = await workflows({}, `draft=${draft}`);
      await wait(100);
      expect(el.querySelector("#workflow-pane-title")?.textContent).toBe("New workflow");
      expect([field("Name").value, field<HTMLTextAreaElement>("Instructions").value]).toEqual(["Summarise my week", "Summarise my week"]);
      expect(nav.replace).toHaveBeenCalledWith("workflows");
      submit(form());
      await wait();
      const body = server.state.requests.find((r) => r.method === "POST" && r.path === "/workflows")!.body as any;
      expect(body.starts.map((s: any) => [s.kind, s.days, s.run_at, s.every_hours])).toEqual(sent ? [sent] : []);
      expect(body.instructions).toBe("Summarise my week");
    } finally {
      vi.useRealTimers();
    }
  });

  it("tries a workflow on last week from its runs and shows what it would change, with nothing to accept", async () => {
    vi.useFakeTimers();
    try {
      const { server, el, wait } = await workflows({ workflows: [{ ...saved, id: "w1", name: "Seeds", starts: [taskAdded] }] });
      button(rowOf(el, "Seeds"), "Seeds").click();
      await wait(50);
      const trySection = () => el.querySelector<HTMLElement>(".workflow-try")!;
      button(trySection(), "Try on last week").click();
      await wait(50);
      expect(server.state.requests.filter((r) => r.method === "POST" && r.path === "/workflows/w1/try").map((r) => r.body)).toEqual([{ on: "last_week" }]);
      expect(trySection().textContent).toContain("Add task “Order compost”");
      expect(trySection().querySelector("[role=status]")!.textContent).toBe("Nothing from a try is saved.");
      expect([...trySection().querySelectorAll("button")].map((b) => b.textContent)).not.toContain("Add task");
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells records with one title apart by kind, due day, project and whether they are done", async () => {
    vi.useFakeTimers();
    try {
      const task = (id: string, title: string, more: object) => ({ id, title, status: "inbox", position: 1, tags: [], ...more });
      const long = "Ask the council about the permit for the long bed";
      const { el, wait } = await workflows({
        workflows: [{ ...saved, id: "w1", name: "Seeds" }],
        projects: [{ id: "pr1", name: "Garden" }, { id: "pr2", name: "Kitchen" }],
        pages: [{ id: "p1", title: "Buy seeds", body: "", updated_at: "2026-11-01T05:00:00Z" }],
        tasks: [
          task("t1", "Water plants", { due_on: "2031-03-04", project_id: "pr1", updated_at: "2026-11-02T05:00:00Z" }),
          task("t2", "Water plants", { due_on: "2031-03-04", project_id: "pr2", updated_at: "2026-11-02T04:00:00Z" }),
          task("t3", "Water plants", { due_on: "2031-03-05", project_id: "pr1", updated_at: "2026-11-02T03:00:00Z" }),
          task("t4", "Water plants", { project_id: "pr1", updated_at: "2026-11-02T02:00:00Z" }),
          task("t5", "Buy seeds", { due_on: "2031-03-04", project_id: "pr1", updated_at: "2026-11-02T01:00:00Z" }),
          task("t6", "Water plants", { due_on: "2031-03-05", project_id: "pr1", status: "done", updated_at: "2026-11-01T04:00:00Z" }),
          task("t7", long, { due_on: "2031-03-04", updated_at: "2026-11-01T03:00:00Z" }),
          task("t8", long, { due_on: "2031-03-05", updated_at: "2026-11-01T02:00:00Z" }),
          task("t9", `${long} by the gate`, { due_on: "2031-03-05", updated_at: "2026-11-01T01:00:00Z" }),
          task("t10", "Water plants", { project_id: "pr1", status: "scheduled", updated_at: "2026-11-01T00:30:00Z" })
        ]
      });
      button(rowOf(el, "Seeds"), "Seeds").click();
      await wait(50);
      const options = [...el.querySelector("[aria-label='Record to try on']")!.querySelectorAll("option")].map((o) => o.textContent);
      expect(options).toEqual([
        "Pick a record",
        "Water plants, due Tue 4 Mar 2031, in Garden",
        "Water plants, due Tue 4 Mar 2031, in Kitchen",
        "Water plants, due Wed 5 Mar 2031",
        "Water plants",
        "Buy seeds",
        "Buy seeds, note",
        "Water plants, done, due Wed 5 Mar 2031",
        `${long}, due Tue 4 Mar 2031`,
        `${long}, due Wed 5 Mar 2031`,
        `${long} by the gate`,
        "Water plants (2)"
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lists a proposal first, reviews it with what the client asked for left off, and turns it on with every setting", async () => {
    vi.useFakeTimers();
    try {
      const { server, el, wait, form, field, cell, hint, formButton } = await workflows({ workflows: [{ ...saved, id: "w1", name: "Mine" }, proposal({ starts: [daily()] })] });
      const names = () => [...el.querySelectorAll(".workflows-row .gview-open")].map((b) => b.textContent);
      expect(names()).toEqual(["Tidy inbox", "Mine"]);
      expect(cell("Tidy inbox", "attention")).toBe("Proposed by Claude");
      const row = rowOf(el, "Tidy inbox")!;
      expect([...row.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Tidy inbox", "Review"]);

      button(row, "Review").click();
      await wait();
      expect(el.querySelector("#workflow-pane-title")?.textContent).toBe("Review Tidy inbox");
      // Its row is hidden while the form shows it, and Discard is the quiet danger button.
      expect(names()).toEqual(["Mine"]);
      expect(formButton("Discard")[0].dataset.variant).toBe("danger-quiet");
      const check = (label: string) => [...form().querySelectorAll("label")].find((l) => l.textContent === label)!.querySelector("input")!;
      expect([...form().querySelectorAll(".segment button")].map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([["Suggest", "false"], ["Ask", "true"], ["Auto", "false"]]);
      expect(check("Fetch web pages").checked).toBe(false);
      expect([...form().querySelectorAll(".hint")].map((h) => h.textContent).filter((t) => t!.startsWith("Claude asked"))).toEqual(["Claude asked for Auto", "Claude asked for this"]);
      expect(field<HTMLTextAreaElement>("Instructions").value).toBe("Do it");
      // A proposal runs on the server, so a timed one offers no device.
      expect(form().textContent).not.toContain("Run on this device");

      formButton("Save and turn on")[0].click();
      await wait();
      expect(server.state.requests.filter((r) => r.method === "PATCH" && r.path === "/workflows/p1").map((r) => r.body)).toEqual([{
        name: "Tidy inbox", level: "ask", instructions: "Do it", tool: null, tool_arguments: null, fetches: false, remote_server_ids: [],
        starts: [{ kind: "schedule", days: "daily", run_at: "07:00", on_record: null, on_action: null, every_hours: null }], conditions: null, runs_on: "server", save_after_read: false
      }]);
      expect(cell("Tidy inbox", "attention")).toBeUndefined();
      expect(hint("Tidy inbox")).toBe("Every day at 07:00");
    } finally {
      vi.useRealTimers();
    }
  });

  it("saves a proposal that follows instructions paused while AI is off, and discards one with undo", async () => {
    vi.useFakeTimers();
    try {
      const { server, el, wait, form, formButton } = await workflows({ ai: { ai_enabled: false }, workflows: [proposal(), proposal({ id: "p2", name: "Sort mail" }), proposal({ id: "p3", name: "Tidy mail" })] });
      button(rowOf(el, "Tidy inbox")!, "Review").click();
      await wait();
      expect(formButton("Save and turn on")).toEqual([]);
      formButton("Save")[0].click();
      await wait();
      const patch = server.state.requests.find((r) => r.method === "PATCH" && r.path === "/workflows/p1")!.body as Record<string, unknown>;
      expect(patch).toMatchObject({ level: "ask", enabled: false });
      expect(server.state.workflows.find((w: { id: string }) => w.id === "p1")).toMatchObject({ proposed_by: null, enabled: false });

      const discard = async (name: string) => {
        button(rowOf(el, name)!, "Review").click();
        await wait();
        formButton("Discard")[0].click();
        await wait();
      };
      // Focus goes to the next proposal, else to New workflow.
      await discard("Sort mail");
      expect(rowOf(el, "Sort mail")).toBeUndefined();
      expect(document.activeElement).toBe(button(rowOf(el, "Tidy mail")!, "Tidy mail"));
      expect(document.getElementById("note")?.textContent).toContain("Discarded Sort mail");
      document.querySelector<HTMLButtonElement>("#note button")!.click();
      await wait();
      expect(rowOf(el, "Sort mail")).toBeDefined();

      await discard("Tidy mail");
      await discard("Sort mail");
      expect(document.activeElement).toBe(button(el, "New workflow"));
      await wait(10_000);
      expect(server.state.requests.filter((r) => r.method === "DELETE").map((r) => r.path).sort()).toEqual(["/workflows/p2", "/workflows/p3"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("turns on a proposal that runs one tool with the tool's arguments in the same save", async () => {
    vi.useFakeTimers();
    try {
      const { server, el, wait, formButton } = await workflows({
        workflowTools,
        workflows: [proposal({ instructions: null, tool: "routines_start", tool_arguments: { routine_id: "r1" } })]
      });
      button(rowOf(el, "Tidy inbox")!, "Review").click();
      await wait();
      formButton("Save and turn on")[0].click();
      await wait();
      expect(server.state.requests.filter((r) => r.method === "PATCH" && r.path === "/workflows/p1").map((r) => r.body)).toEqual([{
        name: "Tidy inbox", level: "ask", instructions: null, tool: "routines_start", tool_arguments: { routine_id: "r1" }, fetches: false, remote_server_ids: [],
        starts: [{ kind: "change", on_record: "Task", on_action: "created", days: null, run_at: null, every_hours: null }], conditions: null, runs_on: "server", save_after_read: false
      }]);
      expect(server.state.workflows[0]).toMatchObject({ proposed_by: null, enabled: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a proposal's review save that names a missing tag, and one past 40 workflows", async () => {
    vi.useFakeTimers();
    try {
      const mine = Array.from({ length: 39 }, (_, i) => ({ ...saved, id: `m${i}`, name: `Mine ${i}` }));
      const { server, el, wait, form, formButton } = await workflows({
        workflows: [...mine, proposal({ conditions: { clock: [], match: "all", items: [{ kind: "tag", tag: "nowhere" }] } }), proposal({ id: "p2", name: "Sort mail" })]
      });
      const review = async (name: string) => {
        button(rowOf(el, name)!, "Review").click();
        await wait();
        formButton("Save and turn on")[0].click();
        await wait();
      };
      await review("Tidy inbox");
      expect(document.getElementById("note")?.textContent).toContain("There is no tag named nowhere in this workspace");
      expect(form()).not.toBeNull();

      server.state.workflows.push({ ...saved, id: "m39", name: "Mine 39" });
      formButton("Cancel")[0].click();
      await wait();
      await review("Sort mail");
      expect(document.getElementById("note")?.textContent).toContain("You can have at most 40 workflows. Delete one first.");
      expect(server.state.workflows.find((w: { id: string }) => w.id === "p2")).toMatchObject({ proposed_by: "Claude" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("saves a new time for an extension's workflow whose condition names a deleted tag", async () => {
    vi.useFakeTimers();
    try {
      const extension = { id: "daily", key: "brief", name: "Daily brief", purpose: "write your morning briefing" };
      const { server, wait, pick } = await workflows({
        workflows: [{ ...saved, id: "e1", name: "Morning brief", starts: [daily("06:30")], runs_on: "device", extension, conditions: { clock: [], match: "all", items: [{ kind: "tag", tag: "old" }] } }]
      });
      await pick("Morning brief", "Edit");
      const edit = document.querySelector<HTMLFormElement>("form.ai-form")!;
      type(edit.querySelector<HTMLInputElement>("input[type=time]")!, "07:15");
      submit(edit);
      await wait();
      expect(server.state.requests.filter((r) => r.method === "PATCH" && r.path === "/workflows/e1")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says an extension's auto workflow runs on devices only while the server put it there", async () => {
    vi.useFakeTimers();
    try {
      const extension = { id: "studio", key: "post_prep", name: "Studio", purpose: "draft captions" };
      const reach = { extension: "studio", notes: false, people: false, changed_notes: false, collections: [["studio", "posts"]], records: [["studio", "posts"]] };
      const { pick } = await workflows({
        workflows: [
          { ...saved, id: "e1", name: "Get posts ready", starts: [daily("08:00")], runs_on: "device", runs_on_auto: true, device_context: reach, extension },
          { ...saved, id: "e2", name: "Plain posts", starts: [daily("08:00")], runs_on: "server", runs_on_auto: true, extension: { ...extension, key: "other" } }
        ]
      });
      await pick("Get posts ready", "Edit");
      const hints = () => [...document.querySelectorAll("form.ai-form .hint")].map((h) => h.textContent);
      expect(hints()).toContain("Runs on your devices while Posts are encrypted");
      await pick("Plain posts", "Edit");
      expect(hints().some((h) => h?.startsWith("Runs on your devices"))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("marks a condition whose tag or project was deleted, and stops a save that changes the conditions until it is removed", async () => {
    vi.useFakeTimers();
    try {
      const { server, wait, form, pick, hint, card, choose, formButton } = await workflows({
        tasks: [{ id: "t1", title: "Plan", status: "inbox", position: 1, tags: ["work"] }],
        workflows: [{ ...saved, id: "g1", name: "Sort", starts: [taskAdded], conditions: { clock: [], match: "all", items: [{ kind: "tag", tag: "work" }, { items: [{ kind: "task_project", project_id: "gone" }, { kind: "tag", tag: "old" }] }] } }]
      });
      expect(hint("Sort")).toMatch(/^A condition names something that was deleted · when a task is added/);
      await pick("Sort", "Edit");
      const notes = (name: string) => [...card(name).querySelectorAll(".hint")].map((h) => h.textContent);
      expect(notes("Group 1, any of")).toEqual(expect.arrayContaining(["This project no longer exists.", "This tag no longer exists."]));
      expect(notes("Condition 1")).not.toContain("This tag no longer exists.");

      // Left alone, the save goes through.
      submit(form());
      await wait();
      const patches = () => server.state.requests.filter((r) => r.method === "PATCH" && r.path === "/workflows/g1");
      expect(patches()).toHaveLength(1);

      await pick("Sort", "Edit");
      const match = [...form().querySelectorAll<HTMLElement>(".field")].find((f) => f.querySelector(".label")?.textContent === "Conditions that must hold")!.querySelector("select")!;
      choose(match, "any");
      await wait();
      submit(form());
      await wait();
      const errors = () => [...form().querySelectorAll(".wf-card .form-error")].map((e) => e.textContent);
      expect(errors()).toEqual(["This project no longer exists. Remove it to save other changes."]);
      expect(notes("Group 1, all of")).not.toContain("This project no longer exists.");
      expect(patches()).toHaveLength(1);

      // With "any of", the group joins its members with "and".
      card("Group 1, all of").querySelector<HTMLButtonElement>('[aria-label="Remove condition: In a deleted project"]')!.click();
      await wait();
      submit(form());
      await wait();
      expect(errors()).toEqual(["This tag no longer exists. Remove it to save other changes."]);
      card("Group 1, all of").querySelector<HTMLButtonElement>('[aria-label="Remove condition: Tagged old"]')!.click();
      await wait();
      submit(form());
      await wait();
      expect(patches()).toHaveLength(2);
      expect(hint("Sort")).not.toContain("deleted");
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends a start and a condition this app version doesn't know back as the server sent them", async () => {
    vi.useFakeTimers();
    try {
      const later = { id: "st-x", kind: "webhook", days: null, run_at: null, every_hours: null, on_record: null, on_action: null, path: "/hooks/a" };
      const unknown = { kind: "weather_is", sky: "clear" };
      const { server, wait, form, pick } = await workflows({ workflows: [{ ...saved, id: "u1", name: "Later", starts: [taskAdded, later], conditions: { clock: [], match: "all", items: [unknown] } }] });
      await pick("Later", "Edit");
      submit(form());
      await wait();
      const patch = server.state.requests.find((r) => r.method === "PATCH" && r.path === "/workflows/u1")!.body as { starts: unknown[]; conditions: { items: unknown[] } };
      expect(patch.starts[1]).toEqual({ kind: "webhook", days: null, run_at: null, every_hours: null, on_record: null, on_action: null, path: "/hooks/a" });
      expect(patch.conditions.items).toEqual([unknown]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers only Made by when every start is on a deletion, and says why a saved record condition never passes", async () => {
    vi.useFakeTimers();
    try {
      const deleted = { id: "st-d", ...start("change", { on_record: "Task", on_action: "deleted" }) };
      const { wait, pick, card, inCard, formButton } = await workflows({
        workflows: [{ ...saved, id: "d1", name: "Gone", starts: [deleted], conditions: { clock: [], match: "all", items: [{ kind: "task_priority", priority: 3 }] } }]
      });
      await pick("Gone", "Edit");
      expect([...card("Condition 1").querySelectorAll(":scope > .hint")].map((h) => h.textContent)).toEqual(["Deleted records are checked only for Made by."]);
      formButton("Add condition")[0].click();
      await wait();
      // The clock kinds still apply; of the record kinds only Made by does.
      expect([...inCard("Condition 2", "Field").querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Time of day", "Days of the week", "Made by"]);
      expect(inCard("Condition 2", "Field").value).toBe("made_by");
    } finally {
      vi.useRealTimers();
    }
  });

  it("joins a group with the other word, and sends any of with the group inside", async () => {
    vi.useFakeTimers();
    try {
      const { server, wait, form, pick, card, choose, formButton } = await workflows({
        tasks: [{ id: "t1", title: "Plan", status: "inbox", position: 1, tags: ["work", "uni"] }],
        workflows: [{ ...saved, id: "g1", name: "Sort", starts: [taskAdded], conditions: { clock: [], match: "all", items: [{ kind: "tag", tag: "work" }] } }]
      });
      await pick("Sort", "Edit");
      formButton("Add group")[0].click();
      await wait();
      choose(card("Group 1, any of").querySelector<HTMLSelectElement>("select[aria-label='Tag is']")!, "uni");
      choose([...form().querySelectorAll<HTMLElement>(".field")].find((f) => f.querySelector(".label")?.textContent === "Conditions that must hold")!.querySelector("select")!, "any");
      await wait();
      expect(card("Group 1, all of")).not.toBeNull();
      submit(form());
      await wait();
      const patch = server.state.requests.find((r) => r.method === "PATCH" && r.path === "/workflows/g1")!.body as { conditions: unknown };
      expect(patch.conditions).toEqual({ clock: [], match: "any", items: [{ kind: "tag", tag: "work" }, { items: [{ kind: "tag", tag: "uni" }] }] });
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a start's clock warning on its card and in the row until the card is edited", async () => {
    vi.useFakeTimers();
    try {
      const night = daily("23:00");
      const warning = { message: "The 23:00 start never falls within the clock conditions.", starts: [night.id] };
      const { wait, pick, hint, card, inCard, choose } = await workflows({
        workflows: [{ ...saved, id: "c1", name: "Late", starts: [night], conditions: { clock: [{ kind: "time_between", from: "09:00", to: "17:00" }], match: "all", items: [] }, warning }]
      });
      expect(hint("Late")).toBe("The 23:00 start never falls within the clock conditions · every day at 23:00 · only between 09:00 and 17:00");
      await pick("Late", "Edit");
      const notes = () => [...card("Start 1").querySelectorAll(":scope > .hint")].map((h) => h.textContent);
      expect(notes()).toEqual(["Never falls within the clock conditions."]);
      choose(inCard("Start 1", "Days"), "weekdays");
      await wait();
      expect(notes()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says the group limit in words at 4 groups, and names each group's conditions and add button by the group", async () => {
    vi.useFakeTimers();
    try {
      const groups = Array.from({ length: 4 }, (_, n) => ({ items: [{ kind: "tag", tag: `t${n}` }] }));
      const { wait, form, pick, card, formButton } = await workflows({
        workflows: [{ ...saved, id: "g4", name: "Four", starts: [taskAdded], conditions: { clock: [], match: "all", items: groups } }]
      });
      await pick("Four", "Edit");
      await wait();
      expect(formButton("Add group").map((b) => b.disabled)).toEqual([true]);
      expect(form().textContent).toContain("At most 4 groups");
      expect(form().textContent).not.toContain("At most 8 conditions");
      expect(formButton("Add condition").map((b) => b.getAttribute("aria-label"))).toEqual(["Add condition to group 1", "Add condition to group 2", "Add condition to group 3", "Add condition to group 4", null]);
      expect(card("Group 3, condition 1").querySelector("select")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says conditions wait for a start once every start is removed", async () => {
    vi.useFakeTimers();
    try {
      const { wait, form, pick, card } = await workflows({
        workflows: [{ ...saved, id: "n1", name: "Sort", starts: [taskAdded], conditions: { clock: [], match: "all", items: [{ kind: "tag", tag: "work" }] } }]
      });
      await pick("Sort", "Edit");
      const only = "Conditions need a start.";
      expect(form().textContent).not.toContain(only);
      card("Start 1").querySelector<HTMLButtonElement>(".wf-remove")!.click();
      await wait();
      expect(form().textContent).toContain(only);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears a start's clock warning once the clock conditions change", async () => {
    vi.useFakeTimers();
    try {
      const night = daily("23:00");
      const warning = { message: "The 23:00 start never falls within the clock conditions.", starts: [night.id] };
      const { wait, pick, card, inCard } = await workflows({
        workflows: [{ ...saved, id: "c1", name: "Late", starts: [night], conditions: { clock: [{ kind: "time_between", from: "09:00", to: "17:00" }], match: "all", items: [] }, warning }]
      });
      await pick("Late", "Edit");
      const notes = () => [...card("Start 1").querySelectorAll(":scope > .hint")].map((h) => h.textContent);
      expect(notes()).toEqual(["Never falls within the clock conditions."]);
      type(inCard<HTMLInputElement>("Clock condition 1", "To"), "23:30");
      await wait();
      expect(notes()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says a workflow paused as a possible loop may be in one, until it is resumed", async () => {
    vi.useFakeTimers();
    try {
      const { pick, hint } = await workflows({
        workflows: [{ ...saved, id: "l1", name: "Sort", starts: [taskAdded], enabled: false, may_loop: { client: "Claude" } }]
      });
      expect(hint("Sort")).toBe("Paused: may be in a loop with Claude. Its last 5 runs each started from a change Claude made minutes after the previous run.");

      await pick("Sort", "Resume");
      expect(hint("Sort")).toBe("When a task is added");
    } finally {
      vi.useRealTimers();
    }
  });

  it("names the extension of its workflow with no Delete, and asks before pausing one, sending nothing on Keep running", async () => {
    vi.useFakeTimers();
    try {
      const extension = { id: "daily", key: "brief", name: "Daily brief", purpose: "write your morning briefing" };
      const { server, el, wait, pick, setLevel, hint } = await workflows({
        workflows: [
          { ...saved, id: "u1", name: "Tidy" },
          { ...saved, id: "e1", name: "Morning brief", starts: [daily("06:30")], runs_on: "device", extension }
        ]
      });
      expect(rowOf(el, "Morning brief").querySelector(".workflows-name .hint")!.textContent).toBe("From Daily brief");
      expect(hint("Morning brief")).toBe("From Daily brief. Every day at 06:30. Runs when the app is open.");

      const patches = () => server.state.requests.filter((r: { method: string; path: string }) => r.method === "PATCH" && r.path === "/workflows/e1");
      // Its form offers only "Changes" and the time, and sends only those.
      await pick("Morning brief", "Edit");
      const edit = el.querySelector<HTMLFormElement>("form.ai-form")!;
      expect(edit.querySelector("#workflow-name, textarea, [aria-label=Step]")).toBeNull();
      type(edit.querySelector<HTMLInputElement>("input[type=time]")!, "07:15");
      button(edit, "Auto").click();
      submit(edit);
      await wait();
      expect(patches().map((r: { body: unknown }) => r.body)).toEqual([{ name: "Morning brief", level: "auto", starts: [start("schedule", { days: "daily", run_at: "07:15" })] }]);
      server.state.requests.length = 0;

      const answer = async (label: string) => {
        await setLevel("Morning brief", "Off");
        await wait();
        const ask = document.querySelector<HTMLElement>(".confirm")!;
        expect(ask.textContent).toContain("Pause Morning brief?");
        expect(ask.textContent).toContain("Daily brief uses it to write your morning briefing. It stops until you resume it.");
        [...ask.querySelectorAll("button")].find((b) => b.textContent === label)!.click();
        await wait();
      };
      await answer("Keep running");
      expect(patches()).toEqual([]);
      // The menu just used stays in the document under jsdom.
      expect([...document.querySelectorAll("[role=menu] [role=menuitem]")].map((i) => i.textContent)).toEqual(["Run now", "Edit"]);
      await answer("Pause");
      expect(patches().map((r: { body: unknown }) => r.body)).toEqual([{ level: "off" }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([["a person's workflow to an extension's", "Tidy", "Morning brief"], ["an extension's workflow to a person's", "Morning brief", "Tidy"]])("rebuilds the form when Edit moves from %s", async (_case, first, second) => {
    vi.useFakeTimers();
    try {
      const extension = { id: "daily", key: "brief", name: "Daily brief", purpose: "write your morning briefing" };
      const { server, el, wait, pick } = await workflows({
        workflows: [
          { ...saved, id: "u1", name: "Tidy", starts: [taskAdded] },
          { ...saved, id: "e1", name: "Morning brief", starts: [daily("06:30")], runs_on: "device", extension }
        ]
      });
      const edit = () => el.querySelector<HTMLFormElement>("form.ai-form")!;
      const menus = () => edit().querySelectorAll("[role=group][aria-label^='Start'] select").length;

      await pick(first, "Edit");
      await pick(second, "Edit");
      expect(el.querySelector("#workflow-pane-title")?.textContent).toBe(second);
      if (second === "Tidy") {
        expect(menus()).toBeGreaterThan(0);
        return;
      }
      // Only the time of its schedule: no start or condition menus, and
      // only the time is sent.
      expect(menus()).toBe(0);
      type(edit().querySelector<HTMLInputElement>("input[type=time]")!, "07:15");
      submit(edit());
      await wait();
      const body = server.state.requests.filter((r: { method: string; path: string }) => r.method === "PATCH" && r.path === "/workflows/e1").map((r: { body: unknown }) => r.body);
      expect(body).toEqual([{ name: "Morning brief", starts: [start("schedule", { days: "daily", run_at: "07:15" })] }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a timed workflow's next start after how its last run went, and not once it is due, running or paused", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 7, 12, 0));
    try {
      const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 0).toISOString();
      const timed = { ...saved, starts: [daily()] };
      const run = (status: string, more = {}) => ({ id: "r1", status, at: at(7, 7), error: null, waiting: 0, ...more });
      const overloaded = "The model stopped answering: 529 overloaded_error from https://api.anthropic.com/v1/messages after 3 attempts";
      const { setLevel, cell, hint } = await workflows({
        workflows: [
          { ...timed, id: "n1", name: "New", next_run_at: at(8, 7) },
          { ...timed, id: "n2", name: "Ran", next_run_at: at(8, 7), last_run: run("done") },
          // The error is shown in the runs list, not in the row.
          { ...saved, id: "n3", name: "Often", starts: [{ id: "st-6h", ...start("interval", { every_hours: 6 }) }], next_run_at: at(7, 18), last_run: run("failed", { error: overloaded }) },
          { ...timed, id: "n4", name: "Due", next_run_at: at(7, 7) },
          { ...timed, id: "n5", name: "Running", next_run_at: at(8, 7), last_run: run("running") },
          { ...timed, id: "n6", name: "Waiting", next_run_at: at(8, 7), last_run: run("done", { waiting: 1284 }), waiting: 1284 },
          { ...timed, id: "n7", name: "Failing", enabled: false, failures: 3, last_run: run("failed", { error: overloaded }) }
        ]
      });
      expect(["New", "Ran", "Often", "Due", "Running", "Waiting", "Failing"].map(hint)).toEqual([
        "Every day at 07:00 · next tomorrow at 07:00",
        "Every day at 07:00 · ran today at 07:00 · next tomorrow at 07:00",
        // What needs the member comes first, so the two-line clamp never hides it.
        "Failed today at 07:00 · every 6 hours · next today at 18:00",
        "Every day at 07:00",
        "Running · every day at 07:00",
        "1,284 changes to review · every day at 07:00 · next tomorrow at 07:00",
        "Paused after 3 failures"
      ]);
      // The row itself shows how the last run went, and why one needs the member.
      expect(["New", "Ran", "Often", "Running"].map((name) => cell(name, "last"))).toEqual(["", "07:00", "Failed 07:00", "Running"]);
      expect(["Ran", "Waiting", "Failing"].map((name) => cell(name, "attention"))).toEqual([undefined, undefined, "Paused after 3 failures"]);
      expect(["Ran", "Waiting", "Failing"].map((name) => cell(name, "review"))).toEqual([undefined, "1,284 changes to review", undefined]);

      await setLevel("New", "Off");
      expect(hint("New")).toBe("Paused · every day at 07:00");
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers Stop in place of Run now while a workflow runs, and Run now again once it has stopped", async () => {
    vi.useFakeTimers();
    try {
      const running = { id: "r1", status: "running", at: new Date().toISOString(), error: null, waiting: 0 };
      const { server, el, pick, hint } = await workflows({ workflows: [{ ...saved, id: "s1", name: "Long", last_run: running }] });
      const sent = (path: string) => server.state.requests.filter((r) => r.method === "POST" && r.path === path);

      expect([...rowOf(el, "Long").querySelectorAll("button")].map((b) => b.textContent)).not.toContain("Run now");
      expect(sent("/workflows/s1/run")).toEqual([]);

      await pick("Long", "Stop");
      expect(sent("/ai/runs/r1/cancel")).toHaveLength(1);
      expect(hint("Long")).toMatch(/^Stopped today at \d\d:\d\d · only when you run it$/);

      await pick("Long", "Run now");
      expect(sent("/workflows/s1/run")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers examples while there are no workflows, and fills the form from the one picked", async () => {
    vi.useFakeTimers();
    try {
      const { el, wait, form, field, inCard } = await workflows({ workflows: [] });
      const examples = () => [...el.querySelectorAll<HTMLButtonElement>(".workflow-examples button")];
      expect(examples().map((b) => b.textContent)).toEqual(["Morning list", "Friday review", "Sort new tasks"]);
      examples()[0].click();
      await wait();
      expect(field("Name").value).toBe("Morning list");
      expect(field<HTMLTextAreaElement>("Instructions").value).toBe("List today's tasks and events in today's daily note.");
      expect(inCard("Start 1", "Start").value).toBe("schedule");
      expect(form().querySelector<HTMLInputElement>("input[type=time]")!.value).toBe("07:00");
      expect(examples()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says on its row that a workflow's conditions could not be read, and why Run now is refused", async () => {
    vi.useFakeTimers();
    try {
      const unreadable = "This workflow's conditions could not be read, so it does not start. Set its conditions again.";
      const { hint, pick } = await workflows({
        workflows: [{ ...saved, id: "u1", name: "Broken", starts: [daily()], unreadable: true, warning: { message: unreadable, starts: [] } }]
      });
      expect(hint("Broken")).toContain("This workflow's conditions could not be read, so it does not start");
      await pick("Broken", "Run now");
      expect(document.querySelector("#note")!.textContent).toBe(unreadable);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a workflow's last and next start on the workspace's clock", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-07T12:00:00+14:00"));
    try {
      const { hint } = await workflows({
        preferences: { timezone: "Pacific/Kiritimati" },
        workflows: [{
          ...saved, id: "z1", name: "Far", starts: [daily()], next_run_at: "2026-12-08T07:00:00.000+14:00",
          last_run: { id: "r1", status: "done", at: "2026-12-07T07:00:00.000+14:00", error: null, waiting: 0 }
        }]
      });
      expect(hint("Far")).toBe("Every day at 07:00 · ran today at 07:00 · next tomorrow at 07:00");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a workflow's runs ten at a time, with Older runs until none are left", async () => {
    const runs = Array.from({ length: 12 }, (_, i) => ({
      id: `r${i + 1}`, conversation_id: `r${i + 1}`, prompt: "", reply: "Done.", status: "done", error: null, question: null, actions: [],
      created_at: new Date(Date.UTC(2026, 11, 12 - i, 7)).toISOString()
    }));
    vi.useFakeTimers();
    try {
      const { el, wait } = await workflows({ workflows: [{ ...saved, id: "e1", name: "News" }], workflowRuns: { e1: runs } });
      button(rowOf(el, "News"), "News").click();
      await wait();
      const shown = () => el.querySelectorAll(".ai-history-thread .run-row").length;
      expect(shown()).toBe(10);
      button(el.querySelector(".ai-history-thread")!, "Older runs").click();
      await wait();
      expect(shown()).toBe(12);
      expect(el.querySelector(".ai-history-thread .run-older")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("says in a run whether a write to an encrypted note still waits for a device or was added, and why a held change waits", async () => {
    vi.useFakeTimers();
    try {
      const write = (id: string, status: string) => ({ id, tool: "notes_append", summary: "Add to a note", arguments: { id: "n1" }, status, auto_apply: true, error: null, remote: false, server: null, undoable: false, client: null, created_at: "2026-12-07T07:00:00Z" });
      const reason = "Waits for you because this run read encrypted notes and tasks are not encrypted.";
      const held = { ...write("x3", "proposed"), tool: "tasks_create", summary: "Add task", auto_apply: false, wait_reason: reason };
      const run = { id: "r1", conversation_id: "r1", prompt: "Add the news", reply: "", status: "done", error: null, question: null, actions: [write("x1", "proposed"), write("x2", "applied"), held], created_at: "2026-12-07T07:00:00Z" };
      const bare = { ...run, reply: null, actions: [] };
      const { el, wait } = await workflows({ workflows: [{ ...saved, id: "e1", name: "News" }], workflowRuns: { e1: [run, { ...bare, id: "r2", status: "running" }, { ...bare, id: "r3", asked_by: "Claude" }] } });
      button(rowOf(el, "News"), "News").click();
      await wait();
      expect([...el.querySelectorAll(".ai-history-thread li")].map((li) => li.querySelector(".muted")?.textContent)).toEqual(["Waiting for one of your devices", "Added when you opened the app", reason]);
      // Each run's row says how it stands beside its start time, and a run an
      // outside client asked for names it. Only the run with a change to
      // review starts open.
      const rows = [...el.querySelectorAll<HTMLDetailsElement>(".ai-history-thread .run-row")];
      expect(rows.map((r) => [r.querySelector(".ai-run-when")!.textContent!.replace(/^.* at \d\d:\d\d/, ""), r.querySelector(".run-state")!.textContent, r.open])).toEqual([
        ["", "1 to review", true], ["", "Running", false], [". Asked by Claude", "No changes", false]
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("the clients that start a workflow with full access", () => {
    const device = (id: string, name: string, scopes: string[] | null) => ({ id, kind: "device", name, user_agent: null, ip_address: null, last_used_at: null, created_at: "2026-11-01T10:00:00Z", current: false, scopes });
    const devices = [device("d2", "Claude", ["read:tasks", "write:tasks"]), device("d3", "Cursor", ["read:notes", "write:notes", "read:tasks", "write:tasks", "run:workflows"])];
    // As `clients` in routes/workflows.rs sums up scopes: three, then "and <n> more".
    const writers = [
      { id: "d2", name: "Claude", scopes: "read:tasks, write:tasks", full_access: false },
      { id: "d3", name: "Cursor", scopes: "read:notes, write:notes, read:tasks and 2 more", full_access: true },
      { id: "d4", name: "Zed", scopes: "read:tasks, write:tasks", full_access: false },
      { id: "d5", name: "Helix", scopes: "read:notes, write:notes, write:tasks and 1 more", full_access: false }
    ];
    const onTask = { id: "st-1", ...start("change", { on_record: "Task", on_action: "created" }), extension_id: null, collection: null };
    const tidy = { ...saved, id: "w1", name: "Tidy tasks", fetches: true, starts: [onTask], writers, full_access_clients: ["d3"] };

    afterEach(() => { vi.useRealTimers(); });

    it.each([
      ["a saved workflow", "is saved", tidy], ["a saved workflow", "fails", tidy],
      ["a new workflow", "is saved", null], ["a new workflow", "fails", null],
    ])("can't edit %s opened again until its save answers, when it %s", async (_which, end, existing) => {
      vi.useFakeTimers();
      const { server, el, wait, form, pick, field } = await workflows({ devices, workflows: existing ? [{ ...existing }] : [] });
      const open = async () => {
        if (existing) await pick(existing.name, "Edit");
        else button(el, "New workflow").click();
        await wait();
      };
      await open();
      type(field("Name"), "Water the plants");
      type(field("Instructions"), "Say which are dry");
      let answer!: () => void;
      server.state.hold = new Promise<void>((done) => { answer = done; });
      submit(form());
      await wait();
      server.state.hold = null;
      el.querySelector<HTMLElement>("[aria-label=Back]")!.click();
      await wait();
      await open();
      expect([form().inert, form().querySelector("[type=submit]")!.textContent, field("Name").value]).toEqual([true, "Saving…", "Water the plants"]);
      server.state.down = end === "fails";
      answer();
      await wait(100);
      if (end === "fails") {
        expect([form().inert, field("Name").value, field("Instructions").value]).toEqual([false, "Water the plants", "Say which are dry"]);
        expect(form().textContent).toContain("Unsaved edits");
      } else {
        expect(form()).toBeNull();
        expect(server.state.workflows.map((w: { name: string }) => w.name)).toEqual(["Water the plants"]);
      }
      el.remove();
    });

    it("leaves the next new workflow editable after the one being made is discarded", async () => {
      vi.useFakeTimers();
      const { server, el, wait, form, field } = await workflows({ devices, workflows: [] });
      const add = async () => { button(el, "New workflow").click(); await wait(); };
      await add();
      type(field("Name"), "Water the plants");
      type(field("Instructions"), "Say which are dry");
      let answer!: () => void;
      server.state.hold = new Promise<void>((done) => { answer = done; });
      submit(form());
      await wait();
      server.state.hold = null;
      button(form(), "Cancel").click();
      await wait();
      button(document.querySelector<HTMLElement>(".confirm")!, "Discard").click();
      await wait();
      await add();
      expect([form().inert, field("Name").value]).toEqual([false, ""]);
      type(field("Name"), "Feed the cat");
      answer();
      await wait(100);
      expect(field("Name").value).toBe("Feed the cat");
      el.remove();
    });

    it("lists each writer by name with its reach under it, asks before ticking one, and sends the list only when a tick changed", async () => {
      vi.useFakeTimers();
      try {
        const { server, el, wait, form, pick } = await workflows({ devices, workflows: [tidy] });
        const patches = () => server.state.requests.filter((r) => r.method === "PATCH" && r.path === "/workflows/w1").map((r) => r.body.full_access_clients);
        const group = () => form().querySelector<HTMLElement>("#workflow-full-access-group")!;
        const box = (name: string) => [...group().querySelectorAll("label")].find((l) => l.textContent!.startsWith(name))!.querySelector("input")!;
        const submit = async () => { form().dispatchEvent(new Event("submit", { cancelable: true })); await wait(); };
        const confirmButton = (text: string) => [...document.querySelectorAll<HTMLButtonElement>(".confirm button")].find((b) => b.textContent === text)!;

        await pick("Tidy tasks", "Edit");
        await wait();
        expect([...group().querySelectorAll("label")].map((l) => [l.querySelector(".sub")?.textContent ?? null, l.querySelector("input")!.checked, l.querySelector("input")!.disabled])).toEqual([
          [null, true, true],
          ["can write tasks", false, false],
          ["can write notes and tasks and start workflows", true, false],
          ["can write tasks", false, false],
          [null, false, false]
        ]);

        box("Claude").click();
        await wait();
        expect(document.querySelector(".confirm")!.textContent).toContain("Text Claude writes could steer the run.");
        expect(document.activeElement).toBe(confirmButton("Cancel"));
        expect(box("Claude").checked).toBe(false);
        confirmButton("Cancel").click();
        await wait();
        expect(box("Claude").checked).toBe(false);
        await submit();
        expect(patches()).toEqual([undefined]);

        await pick("Tidy tasks", "Edit");
        await wait();
        box("Claude").click();
        await wait();
        confirmButton("Allow").click();
        await wait();
        expect(box("Claude").checked).toBe(true);
        box("Cursor").click();
        await wait();
        expect(document.querySelector(".confirm")).toBeNull();
        await submit();
        expect(patches()).toEqual([undefined, ["d2"]]);
        expect(server.state.workflows[0].writers.map((w: { full_access: boolean }) => w.full_access)).toEqual([true, false, false, false]);
        el.remove();
      } finally {
        vi.useRealTimers();
      }
    });

    it("lists the connected accounts that sync what a change start watches, asks with their own warning, and saves each through its route", async () => {
      vi.useFakeTimers();
      try {
        const provider = (key: string, name: string, connected: boolean) => ({ provider: key, name, summary: "", configured: true, settings: [], connection: connected ? { status: "ok" } : null });
        const connections = [provider("todoist", "Todoist", true), provider("slack", "Slack", false), provider("google_calendar", "Google Calendar", true)];
        const { server, el, wait, form, pick } = await workflows({ devices, connections, workflows: [{ ...tidy, writers: [], full_access_clients: [] }] });
        const group = () => form().querySelector<HTMLElement>("#workflow-full-access-group")!;
        const puts = () => server.state.requests.filter((r) => r.method === "PUT").map((r) => [r.path, r.body.access]);
        const confirmButton = (text: string) => [...document.querySelectorAll<HTMLButtonElement>(".confirm button")].find((b) => b.textContent === text)!;

        await pick("Tidy tasks", "Edit");
        await wait();
        expect([...group().querySelectorAll("label")].map((l) => l.querySelector(".sub")?.textContent ?? l.textContent)).toEqual(["You, in the app", "can write tasks"]);
        expect(group().querySelector(".hint")!.textContent).toBe("Connected accounts bring in others' text.");
        group().querySelectorAll("input")[1].click();
        await wait();
        expect(document.querySelector(".confirm")!.textContent).toContain("Text in Todoist could steer the run.");
        confirmButton("Allow").click();
        await wait();
        form().dispatchEvent(new Event("submit", { cancelable: true }));
        await wait();
        expect(puts()).toEqual([["/workflows/w1/integrations/todoist", "full"]]);
        expect(server.state.workflows[0].full_access_integrations).toEqual(["todoist"]);
        el.remove();
      } finally {
        vi.useRealTimers();
      }
    });

    it("is not offered for a workflow no change starts", async () => {
      vi.useFakeTimers();
      try {
        const { el, wait, form, pick } = await workflows({ devices, workflows: [{ ...tidy, starts: [] }] });
        await pick("Tidy tasks", "Edit");
        await wait();
        expect(form().querySelector("#workflow-full-access-group")).toBeNull();
        el.remove();
      } finally {
        vi.useRealTimers();
      }
    });

    it("says after a limited run's reply whose access it ran with, and gives its client or connected account full access from there", async () => {
      vi.useFakeTimers();
      try {
        const limited = ["read:tasks", "write:tasks"];
        const run = (id: string, more: Record<string, unknown>) => ({ id, conversation_id: id, prompt: "Tidy", reply: "Done.", status: "done", error: null, question: null, actions: [], created_at: "2026-12-07T07:00:00Z", limited_to: null, started_by: null, asked_by: null, ...more });
        const connections = [{ provider: "todoist", name: "Todoist", summary: "", configured: true, settings: [], connection: { status: "ok" } }];
        const { server, el, wait } = await workflows({
          // A copy: an earlier test's save changed the shared one.
          devices, connections, workflows: [{ ...tidy, writers: writers.map((w) => ({ ...w })), full_access_clients: ["d3"] }],
          workflowRuns: { w1: [run("r1", { started_by: { id: "d2", name: "Claude" }, limited_to: limited }), run("r2", { asked_by: "Claude", limited_to: limited }), run("r3", { started_by: { id: "d3", name: "Cursor" } }), run("r4", { started_by: { name: "Todoist" }, limited_to: limited }), run("r5", { asked_by: "Zed", started_by: { id: "d4", name: "Zed" }, limited_to: limited })] }
        });
        const puts = () => server.state.requests.filter((r) => r.method === "PUT").map((r) => [r.path, r.body.access]);
        const confirmButton = (text: string) => [...document.querySelectorAll<HTMLButtonElement>(".confirm button")].find((b) => b.textContent === text)!;
        button(rowOf(el, "Tidy tasks"), "Tidy tasks").click();
        await wait();
        const runs = () => [...el.querySelectorAll<HTMLElement>(".ai-history-thread .run-row")];
        expect(runs().map((r) => r.querySelector(".ai-run-when")!.textContent!.replace(/^.* at \d\d:\d\d/, ""))).toEqual([". Started by Claude", ". Asked by Claude", ". Started by Cursor", ". Started by Todoist", ". Asked by Zed"]);
        expect(runs().map((r) => r.querySelector(".ai-run-limits")?.textContent)).toEqual([
          "Ran with Claude's access (tasks only) Give full access",
          "Ran with limited access (tasks only)",
          undefined,
          "Ran with Todoist's access (tasks only) Give full access",
          "Ran with Zed's access (tasks only) Give full access"
        ]);
        expect(runs()[0].querySelector(".ai-reply")!.nextElementSibling!.classList.contains("ai-run-limits")).toBe(true);

        button(runs()[0], "Give full access").click();
        await wait();
        expect(document.querySelector(".confirm")!.textContent).toContain("Its runs can then also reach notes, projects, calendar events, routines, extension records and web pages.");
        confirmButton("Allow").click();
        await wait();
        expect(puts()).toEqual([["/workflows/w1/clients/d2", "full"]]);
        expect(document.getElementById("note")?.textContent).toBe("Claude has full access to Tidy tasks");

        button(runs()[3], "Give full access").click();
        await wait();
        confirmButton("Allow").click();
        await wait();
        expect(puts()).toEqual([["/workflows/w1/clients/d2", "full"], ["/workflows/w1/integrations/todoist", "full"]]);

        button(runs()[4], "Give full access").click();
        await wait();
        confirmButton("Allow").click();
        await wait();
        expect(puts().at(-1)).toEqual(["/workflows/w1/clients/d4", "full"]);
        expect(document.getElementById("note")?.textContent).toBe("Zed has full access to Tidy tasks");
        el.remove();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("says in each run's hint where it ran, and that a due device workflow with no key copy waits for a device", async () => {
    vi.useFakeTimers();
    try {
      const run = (id: string, ran_on: unknown) => ({ id, conversation_id: id, prompt: "Do it", reply: "Done.", status: "done", error: null, question: null, actions: [], created_at: "2026-12-07T07:00:00Z", ran_on });
      const runs = [
        run("r1", { kind: "device", session_id: "d1", device_name: "This desktop" }),
        run("r2", { kind: "device", session_id: "d9", device_name: "Work laptop" }),
        run("r3", { kind: "device", session_id: "d8", device_name: null }),
        run("r6", { kind: "device", session_id: "d7", device_name: "Home server", platform: "runner" }),
        run("r4", { kind: "server" }),
        run("r5", null)
      ];
      const { el, wait } = await workflows({ workflows: [{ ...saved, id: "e1", name: "Brief", starts: [], runs_on: "device", due: true }], workflowRuns: { e1: runs } });
      button(rowOf(el, "Brief"), "Brief").click();
      await wait();
      expect(el.querySelector(".ai-history-thread > .hint")!.textContent).toBe("Waiting for one of your devices");
      expect([...el.querySelectorAll(".ai-history-thread .ai-run-when")].map((r) => r.textContent!.replace(/^.* at \d\d:\d\d/, ""))).toEqual([
        ". On this device", ". On Work laptop", ". On a device", ". On your runner Home server", ". On the server", ""
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a run's error once when it is the error of one of its changes", async () => {
    vi.useFakeTimers();
    try {
      const failed = { id: "x1", tool: "events_create", summary: "Create event", arguments: {}, status: "failed", auto_apply: false, error: "Starts at is not a time", remote: false, server: null, undoable: false, client: null, created_at: "2026-12-07T07:00:00Z" };
      const run = { id: "r1", conversation_id: "r1", prompt: "Create an event", reply: null, status: "failed", error: "Starts at is not a time", question: null, actions: [failed], created_at: "2026-12-07T07:00:00Z" };
      const other = { ...run, id: "r2", error: "Local returned an error (500).", actions: [] };
      const { el, wait } = await workflows({ workflows: [{ ...saved, id: "e1", name: "Event" }], workflowRuns: { e1: [run, other] } });
      button(rowOf(el, "Event"), "Event").click();
      await wait();
      expect(el.querySelector(".ai-history-thread")!.textContent!.split("Starts at is not a time")).toHaveLength(2);
      expect([...el.querySelectorAll(".ai-history-thread .run-failure > p")].map((p) => [p.textContent, p.getAttribute("role")])).toEqual([["Try again", null], ["Local returned an error (500). Try again", "alert"]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves out a fixed step's reply that only restates its change, and keeps one with a reason", async () => {
    vi.useFakeTimers();
    try {
      const change = (id: string, status: string, auto_apply = false) => ({ id, tool: "tasks_create", summary: "Create task “Water”", arguments: { title: "Water" }, status, auto_apply, error: null, remote: false, server: null, undoable: false, client: null, created_at: "2026-12-07T07:00:00Z" });
      const step = (id: string, reply: string, action: ReturnType<typeof change>) => ({ id, conversation_id: id, prompt: "Create a task", reply, status: "done", error: null, question: null, actions: [action], created_at: "2026-12-07T07:00:00Z" });
      const runs = [
        step("r1", "Done: Create task “Water”.", change("x1", "applied")),
        step("r2", "Waiting for you: Create task “Water”.", change("x2", "proposed")),
        step("r3", "Waiting for one of your devices: Create task “Water”.", change("x3", "proposed", true)),
        step("r4", "Waiting for you: Create task “Water”. Your calendar is end-to-end encrypted.", change("x4", "proposed")),
        step("r5", "Not saved (Title is too long). It waits for you: Create task “Water”.", change("x5", "proposed")),
        // Applied by a device, an append named by its day is renamed "Add to a note".
        step("r6", "Waiting for one of your devices: Add to “2026-12-08”.", { ...change("x6", "applied", true), tool: "notes_append", summary: "Add to a note" })
      ];
      const { el, wait } = await workflows({ workflows: [{ ...saved, id: "e1", name: "Water" }], workflowRuns: { e1: runs } });
      button(rowOf(el, "Water"), "Water").click();
      await wait();
      expect([...el.querySelectorAll(".ai-history-thread .ai-run")].map((r) => r.querySelector(".ai-reply")?.textContent!.trim() ?? null)).toEqual([
        null, null, null,
        "Waiting for you: Create task “Water”. Your calendar is end-to-end encrypted.",
        "Not saved (Title is too long). It waits for you: Create task “Water”.",
        null
      ]);
      expect(el.querySelector(".ai-history-thread")!.textContent!.split("Waiting for one of your devices")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  const notion = { id: "s1", name: "Notion", url: "https://mcp.notion.com/mcp", enabled: true, auth_kind: "none", status: "ready", last_error: null, tools: [] };
  // The server lists properties alphabetically, so the required one is last.
  const workflowTools = [
    {
      name: "routines_start", label: "Start a routine", description: "Starts a routine now.", server: null, server_id: null,
      input_schema: {
        type: "object",
        properties: {
          count: { type: "integer" },
          mode: { type: "string", enum: ["quick", "full"] },
          note: { type: "string", maxLength: 2000 },
          notify: { type: "boolean" },
          options: { type: "object" },
          ratio: { type: "number" },
          routine_id: { type: "string", title: "Routine", description: "The routine's id." },
          tags: { type: "array", items: { type: "string" } }
        },
        required: ["routine_id"]
      }
    },
    { name: "notion__search", label: "Search", description: "Searches Notion.", server: "Notion", server_id: "s1", input_schema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } }
  ];
  const stepForm = (form: () => HTMLFormElement, field: <T extends HTMLElement = HTMLInputElement>(label: string) => T) => ({
    choose: (label: string, value: string) => {
      const select = field<HTMLSelectElement>(label);
      select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    },
    box: (label: string) => [...form().querySelectorAll("label")].find((l) => l.textContent === label)?.querySelector("input"),
    hints: () => [...form().querySelectorAll(".hint")].map((h) => h.textContent)
  });
  const noteText = () => document.getElementById("note")?.textContent || "";

  it("saves a workflow that runs one tool with its arguments typed as the tool's schema says, and sends only the chosen step", async () => {
    vi.useFakeTimers();
    try {
      const { server, el, wait, form, field, pick } = await workflows({ ai: { servers: [notion] }, workflowTools });
      const { choose, box, hints } = stepForm(form, field);
      const posted = () => server.state.requests.filter((r) => r.method === "POST" && r.path === "/workflows").map((r) => r.body);
      const plain = { level: "ask", fetches: false, remote_server_ids: [], starts: [], conditions: null, runs_on: "server", save_after_read: false };

      button(el, "New workflow").click();
      type(field("Name"), "Morning");
      type(field("Instructions"), "Left behind");
      box("Tool")!.click();
      await wait();
      expect(field("Instructions")).toBeUndefined();
      expect(box("Fetch web pages")).toBeUndefined();
      expect(button(form(), "Auto")).toBeDefined();
      expect([...field<HTMLSelectElement>("Tool").querySelectorAll("optgroup")].map((g) => [g.label, ...[...g.children].map((o) => o.textContent)])).toEqual([["Notion", "Search"]]);

      choose("Tool", "routines_start");
      expect(hints()).toContain("Starts a routine now.");
      // A description is tied to its input and stays out of the input's name.
      const described = (input: HTMLElement) => [(input as HTMLInputElement).labels![0].textContent, document.getElementById(input.getAttribute("aria-describedby")!)!.textContent];
      expect(described(field("Tool"))).toEqual(["Tool", "Starts a routine now."]);
      expect(described(field("Routine"))).toEqual(["Routine", "The routine's id."]);
      expect(field("Routine").required).toBe(true);
      // The required argument comes first, whatever the schema's order.
      expect([...field("Routine").closest(".ai-fields")!.querySelectorAll(".field > .label, .field > label.check")].map((l) => l.textContent))
        .toEqual(["Routine", "Count", "Mode", "Note", "Notify", "Options", "Ratio", "Tags"]);
      expect(field("Note").tagName).toBe("TEXTAREA");
      type(field("Count"), "3");
      type(field("Ratio"), "0.5");
      type(field("Tags"), " morning, ,gym ");
      box("Notify")!.click();
      type(field("Options"), "{bad");
      submit(form());
      await wait();
      expect(noteText()).toContain("Routine is required.");
      type(field("Routine"), "r1");
      submit(form());
      await wait();
      expect(noteText()).toContain("Options must be valid JSON.");
      expect(posted()).toEqual([]);
      type(field("Options"), '{"a":[1]}');
      submit(form());
      await wait();

      // A remote tool brings its server, and nothing else of "Tools".
      button(el, "New workflow").click();
      type(field("Name"), "Search");
      box("Fetch web pages")!.click();
      box("Tool")!.click();
      await wait();
      choose("Tool", "notion__search");
      type(field("Query"), "plans");
      submit(form());
      await wait();

      // Back on "Instructions" the server stays checked and the tool is not sent.
      button(el, "New workflow").click();
      type(field("Name"), "Ask");
      box("Tool")!.click();
      await wait();
      choose("Tool", "notion__search");
      type(field("Query"), "plans");
      box("Instructions")!.click();
      expect(box("Notion")!.checked).toBe(true);
      type(field("Instructions"), "Do it");
      submit(form());
      await wait();

      expect(posted()).toEqual([
        { ...plain, name: "Morning", instructions: null, tool: "routines_start", tool_arguments: { routine_id: "r1", count: 3, notify: true, options: { a: [1] }, ratio: 0.5, tags: ["morning", "gym"] } },
        { ...plain, name: "Search", instructions: null, tool: "notion__search", tool_arguments: { query: "plans" }, remote_server_ids: ["s1"] },
        { ...plain, name: "Ask", instructions: "Do it", tool: null, tool_arguments: null, remote_server_ids: ["s1"] }
      ]);

      // Its run is headed by when it started, and has the one change.
      await pick("Morning", "Run now");
      button(rowOf(el, "Morning"), "Morning").click();
      await wait();
      const run = el.querySelector(".ai-history-thread .run-row")!;
      expect(run.querySelector(".ai-run-when")!.textContent).toMatch(/^Today at \d\d:\d\d$/);
      expect([...run.querySelectorAll(".ai-actions .summary")].map((s) => s.textContent)).toEqual(["Start a routine"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fills the form from a saved tool and its arguments, and asks for another tool when the saved one is gone", async () => {
    vi.useFakeTimers();
    try {
      const step = { ...saved, instructions: null };
      const { server, el, wait, form, field, pick } = await workflows({
        workflowTools,
        workflows: [
          { ...step, id: "f1", name: "Morning", tool: "routines_start", tool_arguments: { routine_id: "r1", count: 2, notify: true, mode: "full", options: { a: 1 }, tags: ["a", "b"] } },
          { ...step, id: "f2", name: "Old", tool: "gone_tool", tool_arguments: { x: 1 } }
        ]
      });
      const { choose, box, hints } = stepForm(form, field);
      const patched = (id: string) => server.state.requests.filter((r) => r.method === "PATCH" && r.path === `/workflows/${id}`).map((r) => r.body);

      await pick("Morning", "Edit");
      expect(box("Tool")!.checked).toBe(true);
      expect(field<HTMLSelectElement>("Tool").value).toBe("routines_start");
      expect(["Routine", "Count", "Ratio", "Mode", "Note", "Tags"].map((label) => field(label).value)).toEqual(["r1", "2", "", "full", "", "a, b"]);
      expect(box("Notify")!.checked).toBe(true);
      expect(JSON.parse(field("Options").value)).toEqual({ a: 1 });
      expect(hints()).not.toContain("This tool is no longer available.");
      type(field("Count"), "");
      choose("Mode", "");
      submit(form());
      await wait();
      expect(patched("f1").map((b) => [b.tool, b.tool_arguments])).toEqual([["routines_start", { routine_id: "r1", notify: true, options: { a: 1 }, tags: ["a", "b"] }]]);

      await pick("Old", "Edit");
      expect(field<HTMLSelectElement>("Tool").value).toBe("gone_tool");
      expect(hints()).toContain("This tool is no longer available.");
      submit(form());
      await wait();
      expect(noteText()).toContain("Choose another tool.");
      expect(patched("f2")).toEqual([]);
      choose("Tool", "routines_start");
      expect(hints()).not.toContain("This tool is no longer available.");
      type(field("Routine"), "r2");
      submit(form());
      await wait();
      expect(patched("f2").map((b) => [b.tool, b.tool_arguments])).toEqual([["routines_start", { routine_id: "r2" }]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("with AI off, still adds, runs and resumes a workflow that runs one tool, and offers no instructions", async () => {
    vi.useFakeTimers();
    try {
      const timed = { starts: [daily()], next_run_at: "2999-01-01T07:00:00Z" };
      const { server, el, wait, form, field, pick, hint } = await workflows({
        ai: { ai_enabled: false },
        workflowTools,
        workflows: [
          { ...saved, id: "f1", name: "Fixed", instructions: null, tool: "routines_start", tool_arguments: { routine_id: "r1" }, enabled: false },
          { ...saved, id: "a1", name: "Asks", tool: null, tool_arguments: null, enabled: false },
          { ...saved, ...timed, id: "a2", name: "Asks daily", tool: null, tool_arguments: null },
          { ...saved, ...timed, id: "f2", name: "Fixed daily", instructions: null, tool: "routines_start", tool_arguments: { routine_id: "r1" } }
        ]
      });
      const { box } = stepForm(form, field);
      const sent = (method: string, path: string) => server.state.requests.filter((r) => r.method === method && r.path === path).map((r) => r.body);

      // A workflow that needs AI would fail at its next start, so its row says why in place of that start.
      expect(hint("Asks daily")).toBe("Use AI is off · every day at 07:00");
      expect(hint("Fixed daily")).toMatch(/^Every day at 07:00 · next /);

      button(el, "New workflow").click();
      await wait();
      expect(box("Instructions")!.disabled).toBe(true);
      expect(box("Instructions")!.closest("label")!.title).toBe("Turn on Use AI first.");
      expect(box("Tool")!.checked).toBe(true);
      expect(field("Tool")).toBeDefined();
      button(el, "Cancel").click();

      await pick("Fixed", "Resume");
      expect(sent("PATCH", "/workflows/f1")).toEqual([{ enabled: true }]);
      await pick("Fixed", "Run now");
      expect(sent("POST", "/workflows/f1/run")).toHaveLength(1);

      await pick("Asks", "Resume");
      expect(sent("PATCH", "/workflows/a1")).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("a first step What's new", () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });
    const connected = (preset: string, name: string, tools: string[], over: Record<string, unknown> = {}) => ({
      ...notion, id: `s-${preset}`, preset, name, auth_kind: "oauth", tools_refreshed_at: "2026-12-01T07:00:00Z", tools: tools.map((t) => ({ name: t, read_only: true, allowed: true })), ...over
    });
    const gmail = (over = {}) => connected("gmail", "Gmail", ["gmail_search_threads"], over);
    const github = (over = {}) => connected("github", "GitHub", ["github_search_issues", "github_search_pull_requests"], over);
    const ai = (instructions: string) => ({ kind: "ai", instructions });
    const reads = (...sources: Record<string, unknown>[]) => ({ kind: "tool", tool: "whats_new", arguments: { sources } });
    const reading = (steps: unknown[], over: Record<string, unknown> = {}) => ({ ...saved, id: "n1", name: "News", instructions: null, tool: null, tool_arguments: null, steps, ...over });
    const watches = { name: "notes_check_watches", label: "Check watched pages", description: "Checks them.", server: null, server_id: null, input_schema: {} };

    async function opened(options: Record<string, unknown> = {}) {
      const page = await workflows({ ai: { servers: [gmail(), github()] }, workflowTools: [...workflowTools, watches], ...options });
      const { form, el, wait, server } = page;
      const box = (label: string, n = 0) => [...form().querySelectorAll("label")].filter((l) => l.textContent === label)[n]?.querySelector("input");
      const press = async (label: string) => { form().querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click(); await wait(); };
      const save = async () => { submit(form()); await wait(); };
      const open = async (name: string) => { button(rowOf(el, name), name).click(); await wait(); };
      const sent = (method: string) => server.state.requests.filter((r) => r.method === method && r.path.startsWith("/workflows")).map((r) => r.body);
      const errors = () => [...form().querySelectorAll(".form-error")].map((e) => e.textContent);
      return { ...page, box, press, save, open, sent, errors };
    }

    it("is offered to every member, moves the typed instructions to step 2 and back, and saves its sources", async () => {
      const { el, wait, form, field, inCard, choose, formButton, box, press, save, sent, errors } = await opened();
      button(el, "New workflow").click();
      type(field("Name"), "News");
      type(field("Instructions"), "Tell me what needs me");
      box("What's new")!.click();
      await wait();
      expect(field("Step 2 instructions").value).toBe("Tell me what needs me");
      expect(form().querySelector<HTMLButtonElement>("[aria-label='Remove step 2']")!.disabled).toBe(true);
      box("Instructions")!.click();
      await wait();
      expect(field("Instructions").value).toBe("Tell me what needs me");
      expect(field("Step 2 instructions")).toBeUndefined();
      box("What's new")!.click();
      await wait();
      // Only the first step has it, and the lists of tools don't.
      expect(box("What's new", 1)).toBeUndefined();

      expect(inCard("Source 1", "Service").value).toBe("gmail");
      choose(inCard("Source 1", "What"), "labels");
      await wait();
      await save();
      expect(errors()).toEqual(["Name at least one label."]);
      expect(document.activeElement).toBe(inCard("Source 1", "Labels"));
      type(inCard<HTMLInputElement>("Source 1", "Labels"), " work, ,Post/In ");
      formButton("Add source")[0].click();
      await wait();
      // Each service once: with none left, there is nothing to add.
      expect([...inCard("Source 2", "Service").options].map((o) => o.textContent)).toEqual(["GitHub"]);
      expect(formButton("Add source")).toEqual([]);
      for (const label of ["Assigned to me", "Waiting for my review", "Mentions me"]) box(label)!.click();
      await save();
      expect(errors()).toEqual(["Choose at least one."]);
      box("Mentions me")!.click();
      formButton("Choose repositories")[0].click();
      await wait();
      type(inCard<HTMLInputElement>("Source 2", "Repositories"), "notes");
      await save();
      expect(errors()).toEqual(["Write “notes” like mona/notes."]);
      type(inCard<HTMLInputElement>("Source 2", "Repositories"), "a/1, a/2, a/3, a/4, a/5, a/6");
      await save();
      expect(errors()).toEqual(["At most 5 repositories."]);
      type(inCard<HTMLInputElement>("Source 2", "Repositories"), "mona/notes");

      await press("Remove source: Gmail");
      expect(document.activeElement).toBe(inCard("Source 1", "Service"));
      expect(inCard("Source 1", "Service").value).toBe("github");
      await press("Remove source: GitHub");
      expect(document.activeElement).toBe(formButton("Add source")[0]);
      await save();
      expect(errors()).toEqual(["Add a source."]);
      expect(sent("POST")).toEqual([]);
      formButton("Add source")[0].click();
      await wait();
      // A double press on Create makes one.
      submit(form());
      await save();
      expect(sent("POST").map((b) => [b.steps, b.fetches, b.runs_on])).toEqual([[[reads({ service: "gmail" }), ai("Tell me what needs me")], false, "server"]]);
    });

    it("saves one made elsewhere as it was, and changes only what the member edits", async () => {
      const steps = [reads({ service: "github", reviews: true, mentions: false, repositories: ["mona/notes"], drafts: 1 }, { service: "pigeon", loft: 2 }, { service: "gmail", labels: [] }), ai("Go")];
      const { inCard, card, formButton, save, open, sent, box, pick } = await opened({ workflows: [reading(steps)] });
      await open("News");
      expect(["Source 1", "Source 2", "Source 3"].map((c) => [inCard(c, "Service").selectedOptions[0].textContent, card(c).textContent!.includes("Has a choice this app can't show.")]))
        .toEqual([["GitHub", true], ["pigeon", true], ["Gmail", false]]);
      expect(formButton("Add source")).toEqual([]);
      await save();
      await open("News");
      box("Assigned to me")!.click();
      await save();
      const [first, second] = sent("PATCH").map((b) => b.steps);
      expect(first).toEqual(steps);
      expect(second[0].arguments.sources[0]).toEqual({ service: "github", reviews: true, mentions: false, repositories: ["mona/notes"], drafts: 1, assigned: true });
      await pick("News", "Duplicate");
      await save();
      expect(sent("POST").map((b) => [b.name, b.steps])).toEqual([["News copy", second]]);
    });

    it.each([
      ["not connected", [], "Gmail isn't connected."],
      ["never signed in to", [gmail({ status: "needs_sign_in", tools: [], tools_refreshed_at: null })], "Gmail isn't connected."],
      ["signed out", [gmail({ status: "needs_sign_in" })], "Gmail is signed out."],
      ["turned off", [gmail({ status: "disabled", enabled: false })], "Gmail is turned off."],
      ["not allowed to be read", [gmail({ tools: [{ name: "gmail_search_threads", read_only: true, allowed: false }] })], "“Search mail” is off."],
      ["ready", [gmail()], null]
    ])("says at the card that a service is %s, with a way to its settings", async (_state, servers, text) => {
      const { open, card, server } = await opened({ ai: { servers }, workflows: [reading([reads({ service: "gmail" }), ai("Go")])] });
      await open("News");
      expect([...card("Source 1").querySelectorAll(".hint")].map((h) => h.textContent)).toEqual(text ? [`${text} Open Gmail settings`] : []);
      if (text) expect(card("Source 1").querySelector("a")!.getAttribute("href")).toBe("#/settings/integrations/gmail");
      expect(server.state.requests.filter((r) => r.path.startsWith("/ai/servers"))).toEqual([]);
    });

    it("turns off what the server refuses beside it, and keeps the choice for another first step", async () => {
      const { el, wait, form, field, choose, box, save, sent, errors, hints } = await opened();
      button(el, "New workflow").click();
      type(field("Name"), "News");
      box("Fetch web pages")!.click();
      box("Run on this device when the app is open")!.click();
      await wait();
      box("What's new")!.click();
      await wait();
      expect(["Fetch web pages", "Run on this device when the app is open"].map((l) => [box(l)!.checked, box(l)!.disabled])).toEqual([[false, true], [false, true]]);
      expect(hints().filter((h) => h === "Off with What's new.")).toHaveLength(2);
      await save();
      expect(errors()).toEqual(["Write the instructions."]);
      expect(document.activeElement).toBe(field("Step 2 instructions"));
      box("Tool", 1)!.click();
      await wait();
      const tools = field<HTMLSelectElement>("Step 2 tool");
      expect([...tools.options].filter((o) => o.disabled).map((o) => o.textContent)).toEqual(["Check watched pages"]);
      choose(tools, "notes_check_watches");
      await wait();
      expect(errors()).toEqual(["Can't be used with What's new."]);
      await save();
      expect(sent("POST")).toEqual([]);
      box("Instructions")!.click();
      await wait();
      expect(errors()).toEqual([]);
      expect(box("Run on this device when the app is open")!.checked).toBe(true);
      expect(form().textContent).not.toContain("Off with What's new.");
    });

    it.each([
      ["Step 1: Gmail: “a}” can't be one of labels", 0],
      ["“What's new” can't be in a workflow that reads web pages", 0],
      ["Step 2's instructions are too long (maximum is 4000 characters)", 1]
    ])("shows the server's refusal at the step it is about: %s", async (stepRefusal, at) => {
      const { open, save, form, wait, field } = await opened({ stepRefusal, workflows: [reading([reads({ service: "gmail" }), ai("Go")])] });
      await open("News");
      await save();
      expect([...form().querySelectorAll(".workflow-step")].map((s) => s.querySelector(".form-error")?.textContent)).toEqual(at ? [undefined, stepRefusal] : [stepRefusal, undefined]);
      expect(noteText()).not.toContain(stepRefusal);
      type(field("Step 2 instructions"), "Go on");
      await wait();
      expect(form().querySelector(".form-error")).toBeNull();
    });

    // What the step fields show, and whether the form counts as edited.
    const shown = (form: HTMLFormElement) => [
      [...form.querySelectorAll<HTMLInputElement>("input[name^=workflow-step]")].filter((i) => i.checked).map((i) => i.closest("label")!.textContent),
      [...form.querySelectorAll<HTMLInputElement>(".workflow-step :is(textarea, select, input:not([type=radio]))")].map((i) => (i.type === "checkbox" ? i.checked : i.value)),
      form.textContent!.includes("Unsaved edits")
    ];
    const TYPES = ["Instructions", "Tool", "What's new"];
    const other = (from: string) => TYPES.filter((t) => t !== from);
    // Every order of the types that starts and ends at `from`, up to 4 switches long.
    const trips = (from: string) => {
      const [a, b] = other(from);
      return [[a], [b], [a, b], [b, a], [a, b, a], [b, a, b], [a, from, b]].map((trip) => [...trip, from]);
    };
    const tool = { kind: "tool", tool: "routines_start", arguments: { routine: "r1", note: "Slowly" } };
    const one = (over: Record<string, unknown>) => ({ ...saved, id: "n1", name: "News", ...over });

    it.each([
      ["saved instructions", one({ instructions: "AAA" }), {}],
      ["saved instructions, Use AI off", one({ instructions: "AAA" }), { ai_enabled: false }],
      ["saved instructions and a step", reading([ai("AAA"), ai("BBB")]), {}],
      ["saved instructions and a step, Use AI off", reading([ai("AAA"), ai("BBB")]), { ai_enabled: false }],
      ["saved instructions and two steps", reading([ai("AAA"), ai("BBB"), tool]), {}],
      ["a saved tool", one({ instructions: null, tool: "routines_start", tool_arguments: tool.arguments }), {}],
      ["a saved tool, Use AI off", one({ instructions: null, tool: "routines_start", tool_arguments: tool.arguments }), { ai_enabled: false }],
      ["a saved tool and a step", reading([tool, ai("BBB")]), {}],
      ["a saved tool and two steps", reading([tool, tool, ai("CCC")]), {}],
      ["a saved What's new and a step", reading([reads({ service: "github", reviews: true }), ai("BBB")]), {}],
      ["a saved What's new and a tool, Use AI off", reading([reads({ service: "gmail" }), tool]), { ai_enabled: false }],
      ["a saved What's new and two steps", reading([reads({ service: "gmail", labels: ["work"] }), ai("BBB"), ai("CCC")]), {}]
    ])("leaves %s as it was after a look at the other types", async (_what, workflow, aiSettings) => {
      const { wait, form, box, open } = await opened({ ai: { servers: [gmail(), github()], ...aiSettings }, workflows: [workflow] });
      await open("News");
      const before = shown(form());
      expect(before[2]).toBe(false);
      const from = (before[0] as string[])[0];
      for (const trip of trips(from)) {
        // Instructions are off where the workflow has none and Use AI is off.
        if (from !== "Instructions" && box("Instructions")!.disabled && trip.includes("Instructions")) continue;
        for (const type of trip) { box(type)!.click(); await wait(); }
        expect([trip, ...shown(form())]).toEqual([trip, ...before]);
      }
    });

    it.each([
      [["AAA"]], [["AAA", ""]], [["AAA", "BBB"]], [["AAA", "BBB", "CCC"]], [["AAA", "", ""]], [["", "BBB"]], [["", ""]], [[""]]
    ])("leaves the typed steps %j of a new workflow as they were after a look at the other types", async (texts) => {
      const { el, wait, form, field, formButton, box } = await opened();
      button(el, "New workflow").click();
      type(field("Name"), "News");
      for (const [i, text] of texts.entries()) {
        if (i) { formButton("Add step")[0].click(); await wait(); }
        type(field(i ? `Step ${i + 1} instructions` : "Instructions"), text);
      }
      const before = shown(form());
      for (const trip of trips("Instructions")) {
        for (const next of trip) { box(next)!.click(); await wait(); }
        expect([trip, ...shown(form())]).toEqual([trip, ...before]);
      }
    });

    it("has a link to a service's settings that is 44px high on touch", () => {
      expect(declarations(readFileSync(join(repoRoot, "clients/app/src/styles/workflows_screen.css"), "utf8"))).toContainEqual({ selector: "@media (pointer: coarse) .wf-card > .hint > a", declaration: "min-height: 44px" });
    });

    it("keeps the text of step 1 when a later step is emptied under it", async () => {
      const { wait, field, box, open } = await opened({ workflows: [reading([ai("AAA"), ai("BBB")])] });
      await open("News");
      box("What's new")!.click();
      await wait();
      type(field("Step 2 instructions"), "");
      for (const next of ["Tool", "Instructions"]) { box(next)!.click(); await wait(); }
      expect([field("Instructions").value, field("Step 2 instructions").value]).toEqual(["AAA", ""]);
    });

    it("keeps a step written under What's new beside a tool, and takes back an empty one or the text of step 1", async () => {
      const { el, wait, field, box, open } = await opened({ ai: { servers: [gmail()] }, workflows: [reading([reads({ service: "gmail" }), ai("Go")])] });
      const go = async (next: string) => { box(next)!.click(); await wait(); };
      await open("News");
      await go("Tool");
      expect(field("Step 2 instructions").value).toBe("Go");
      await go("What's new");
      button(el, "Cancel").click();
      await wait();
      button(el, "New workflow").click();
      await wait();
      await go("Tool");
      await go("What's new");
      await go("Tool");
      expect(field("Step 2 instructions")).toBeUndefined();
      await go("What's new");
      type(field("Step 2 instructions"), "Sum it up");
      await go("Tool");
      expect(field("Step 2 instructions").value).toBe("Sum it up");
      button(el, "Cancel").click();
      await wait();
      button(document.querySelector<HTMLElement>("[role=alertdialog], [role=dialog]")!, "Discard").click();
      await wait();
      button(el, "New workflow").click();
      await wait();
      type(field("Instructions"), "AAA");
      await go("What's new");
      await go("Tool");
      expect(field("Step 2 instructions")).toBeUndefined();
      await go("Instructions");
      expect(field("Instructions").value).toBe("AAA");
    });

    it("keeps what was typed for each service, and saves only the chosen one", async () => {
      const { wait, form, inCard, choose, formButton, box, save, open, sent } = await opened({ workflows: [reading([reads({ service: "gmail" }), ai("Go")])] });
      await open("News");
      const service = async (key: string) => { choose(inCard("Source 1", "Service"), key); await wait(); };
      await service("github");
      await service("gmail");
      expect(form().textContent).not.toContain("Unsaved edits");
      choose(inCard("Source 1", "What"), "labels");
      await wait();
      type(inCard<HTMLInputElement>("Source 1", "Labels"), "work");
      await service("github");
      box("Mentions me")!.click();
      formButton("Choose repositories")[0].click();
      await wait();
      type(inCard<HTMLInputElement>("Source 1", "Repositories"), "mona/notes");
      await service("gmail");
      expect([inCard("Source 1", "What").value, inCard<HTMLInputElement>("Source 1", "Labels").value]).toEqual(["labels", "work"]);
      for (const next of ["Instructions", "What's new"]) { box(next)!.click(); await wait(); }
      await service("github");
      expect([inCard<HTMLInputElement>("Source 1", "Repositories").value, box("Mentions me")!.checked, box("Assigned to me")!.checked]).toEqual(["mona/notes", false, true]);
      await save();
      expect(sent("PATCH").map((b) => b.steps)).toEqual([[reads({ service: "github", assigned: true, reviews: true, mentions: false, repositories: ["mona/notes"] }), ai("Go")]]);
    });

    const refusal = "Step 1: Gmail: “a}” can't be one of labels";
    const two = () => [reading([reads({ service: "gmail" }), ai("Go")]), { ...saved, id: "o1", name: "Other" }];

    it("takes a refusal off when another workflow opens or one is added", async () => {
      const { el, wait, save, open, errors } = await opened({ stepRefusal: refusal, workflows: two() });
      for (const next of ["Other", "New workflow"]) {
        await open("News");
        await save();
        expect(errors()).toEqual([refusal]);
        button(el, next).click();
        await wait();
        expect(errors()).toEqual([]);
      }
    });

    // Presses Save and answers once the member has gone on with `go`.
    async function answeredAfter(page: Awaited<ReturnType<typeof opened>>, go: () => Promise<void>) {
      let answer!: () => void;
      page.server.state.hold = new Promise<void>((done) => { answer = done; });
      await page.save();
      page.server.state.hold = null;
      await go();
      answer();
      await page.wait();
    }

    it("names the workflow that a late refusal is about when its form is gone", async () => {
      const page = await opened({ stepRefusal: refusal, workflows: two() });
      const { el, wait, open, errors, form, field } = page;
      for (const next of ["Other", "New workflow", "Cancel"]) {
        await open("News");
        await answeredAfter(page, async () => {
          button(el, next).click();
          await wait(100);
          notice({ text: "Before" });
          if (next === "Other") field("Name").focus();
        });
        expect(noteText()).toBe(`News wasn't saved. ${refusal}`);
        if (next === "Cancel") { expect(form()).toBeNull(); continue; }
        expect(errors()).toEqual([]);
        expect(document.activeElement).toBe(field("Name"));
      }
      // One closed and opened again is another form.
      await open("News");
      await answeredAfter(page, async () => { button(el, "Cancel").click(); await wait(); await open("News"); });
      expect([errors(), noteText()]).toEqual([[], `News wasn't saved. ${refusal}`]);
    });

    it("leaves another open form and its edits alone when a save goes through late", async () => {
      const onTask = { id: "st1", ...start("change", { on_record: "Task", on_action: "created" }) };
      const connections = [{ provider: "todoist", name: "Todoist", summary: "", configured: true, settings: [], connection: { status: "ok" } }];
      const [news, plain] = two();
      const page = await opened({ connections, workflows: [{ ...news, starts: [onTask] }, { ...plain, starts: [onTask], full_access_integrations: ["todoist"] }] });
      const { el, wait, open, field, form, server } = page;
      await open("News");
      type(field("Step 2 instructions"), "Go on");
      await answeredAfter(page, async () => {
        el.querySelector<HTMLElement>("[aria-label=Back]")!.click();
        await wait();
        expect(rowOf(el, "News")!.textContent).toContain("Unsaved edits");
        await open("Other");
        type(field("Instructions"), "Half written");
      });
      expect(field("Instructions").value).toBe("Half written");
      expect(form().textContent).toContain("Unsaved edits");
      expect(rowOf(el, "News")!.textContent).not.toContain("Unsaved edits");
      expect(server.state.workflows[0].steps[1].instructions).toBe("Go on");
      // The full access ticked in the other form isn't given to this one.
      expect(server.state.requests.filter((r) => r.method === "PUT")).toEqual([]);
    });

    it("says when it last found nothing new in place of a row for that run", async () => {
      const ran = (id: string, reply: string, nothing_new: boolean) => ({ id, conversation_id: id, prompt: "", reply, status: "done", error: null, question: null, actions: [], created_at: new Date().toISOString(), nothing_new });
      const list = { n1: [ran("r2", "Nothing new in GitHub. Gmail could not be read: Gmail is turned off.", false), ran("r1", "Nothing new", true)], n2: [ran("r3", "Nothing new", true)], n3: [ran("r4", "Nothing new", false)] };
      const next = { starts: [daily()], next_run_at: "2999-01-01T07:00:00Z" };
      const steps = [reads({ service: "gmail" }), ai("Go")];
      const { el, open } = await opened({ workflows: [reading(steps, next), reading(steps, { id: "n2", name: "Quiet" }), reading(steps, { id: "n3", name: "Partly" })], workflowRuns: list });
      const shown = () => [el.querySelector(".workflow-runs > .hint")?.textContent ?? "", el.querySelectorAll(".run-row").length, el.querySelector(".workflow-runs")!.textContent!.includes("No runs yet")];
      await open("News");
      expect(shown()).toEqual([expect.stringMatching(/^Last checked today at \d\d:\d\d\. Next /), 1, false]);
      await open("Quiet");
      expect(shown()).toEqual([expect.stringMatching(/^Last checked today at \d\d:\d\d$/), 0, false]);
      await open("Partly");
      expect(shown()).toEqual(["", 1, false]);
    });
  });

  it("puts focus on a new workflow's name field or an opened one's heading, and back where the form was opened from when it closes", async () => {
    vi.useFakeTimers();
    try {
      const { el, wait, form, field, pick } = await workflows({ workflows: [{ ...saved, id: "w1", name: "News" }] });
      button(el, "New workflow").click();
      await wait();
      expect(document.activeElement).toBe(field("Name"));
      button(el, "Cancel").click();
      await wait();
      expect(document.activeElement).toBe(button(el, "New workflow"));

      await pick("News", "Edit");
      await wait();
      expect(document.activeElement).toBe(el.querySelector("#workflow-pane-title"));
      submit(form());
      await wait();
      expect(document.activeElement).toBe(button(rowOf(el, "News"), "News"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers no new workflow while the list failed to load", async () => {
    const server = fakeServer({ ai: {} });
    let failing = true;
    const fetch: typeof server.fetch = (input: unknown, init?: object) =>
      failing && new URL(String(input)).pathname.endsWith("/workflows") ? Promise.resolve(new Response("{}", { status: 500 })) : server.fetch(input, init);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const el = workflowsScreen(store, {} as Nav, "").el;
    document.body.append(el);
    await vi.waitFor(() => expect(button(el, "Try again")).toBeDefined());
    expect(button(el, "New workflow").disabled).toBe(true);
    failing = false;
    button(el, "Try again").click();
    await vi.waitFor(() => expect(button(el, "New workflow").disabled).toBe(false));
  });

  it("shows a new webhook's secret once", async () => {
    const { el, server, show } = await open();
    await show("Integrations");
    button(el, "Webhooks").click();
    await tick();
    const field = el.querySelector<HTMLInputElement>('[aria-label="Add a webhook URL"]')!;
    const form = field.form!;
    type(field, "https://hooks.example.com/a");
    await tick();
    // Every event starts ticked; untick notes being deleted.
    const notes = form.querySelector<HTMLElement>("[role=group][aria-label=Notes]")!;
    [...notes.querySelectorAll("label")].find((l) => l.textContent === "Deleted")!.querySelector("input")!.click();
    submit(form);
    await tick();
    expect(el.querySelector(".token")!.textContent).toBe("secret-w1");
    expect(server.state.requests.find((r) => r.path === "/settings/webhooks" && r.method === "POST")!.body.events).toEqual([
      "task.created", "task.updated", "task.completed", "task.deleted", "page.created", "page.updated",
      "calendar_event.created", "calendar_event.updated", "calendar_event.deleted", "routine_run.finished", "focus_session.finished"
    ]);
  });

  it.each([
    { waits: "in the newest run", status: "proposed", waiting: 1, unread: ["other", "review"] },
    { waits: "only in a run older than the ones loaded", status: "dismissed", waiting: 1, unread: ["other", "review"] },
    { waits: "nowhere", status: "dismissed", waiting: 0, unread: ["other"] }
  ])("opens a workflow's runs from its own Workflows tab, which marks its pause read, and its review only when no change waits: one waits $waits", async ({ status, waiting, unread }) => {
    const action = { id: "x1", tool: "tasks_create", summary: "Add task “Call the bank”", arguments: { title: "Call the bank" }, status, error: null, remote: false, server: null, undoable: false, client: null };
    const failed = { id: "r1", conversation_id: "r1", prompt: "Do it", reply: "", status: "failed", error: "The model stopped answering", question: null, actions: [action], created_at: "2026-11-03T07:00:00Z" };
    const notice = (id: string, kind: string, workflow: string) => ({ id, kind, title: id, body: "", path: `/a1/settings/ai?workflow=${workflow}`, read_at: null, created_at: "2026-11-03T07:05:00Z" });
    const paused = { ...saved, enabled: false, failures: 3 };
    const server = fakeServer({
      ai: {},
      workflows: [{ ...paused, id: "w1", name: "Sort", waiting }, { ...paused, id: "w2", name: "Other" }],
      workflowRuns: { w1: [failed] },
      notifications: [notice("pause", "workflow_paused", "w1"), notice("review", "workflow_review", "w1"), notice("other", "workflow_paused", "w2")]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = workflowsScreen(store, {} as Nav, "workflow=w1");
    document.body.append(screen.el);
    try {
      await vi.waitFor(() => expect(server.state.requests.some((r) => r.method === "GET" && r.path === "/workflows/w1/runs")).toBe(true));
      await vi.waitFor(() => expect(screen.el.textContent).toContain("Call the bank"));
      await vi.waitFor(() => expect(store.notificationList.filter((n) => !n.read_at).map((n) => n.id).sort()).toEqual(unread));
    } finally {
      screen.dispose!();
    }
  });

  it("shows an import as one change set, writes only the ticked notes and undoes them together", async () => {
    const { el, server, show } = await open();
    await show("Data");
    const input = rowOf(el, "Import").querySelector<HTMLInputElement>("input[type=file]")!;
    // jsdom's File has no arrayBuffer().
    const file = (part: string | Uint8Array<ArrayBuffer>, name: string) => Object.assign(new File([part], name), {
      arrayBuffer: () => Promise.resolve(typeof part === "string" ? new TextEncoder().encode(part).buffer : part.buffer)
    });
    // ideas.md has the name of the note Ideas.md makes, with other text.
    const files = [file("# Hello\n\nSee [[Other]]", "Home.md"), file("new", "Ideas.md"), file("other", "ideas.md"), file(new Uint8Array([0xff]), "Bad.md")];
    Object.defineProperty(input, "files", { value: files, configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector(".imp-sheet")).not.toBeNull());
    const dialog = document.querySelector<HTMLElement>(".imp-sheet")!;
    expect(dialog.querySelector("h2")?.textContent).toBe("Import from Markdown");
    expect([...dialog.querySelectorAll(".imp-row .n")].map((n) => n.textContent)).toEqual(["Ideas", "ideas (imported)"]);
    expect(dialog.querySelector(".imp-meta")?.textContent).toContain("1 already here · 1 skipped");
    expect(server.state.requests.some((r) => r.path === "/pages/batch")).toBe(false);

    dialog.querySelectorAll<HTMLInputElement>(".uc-tick")[1].click();
    [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Add 1")!.click();
    await vi.waitFor(() => expect(document.querySelector(".imp-sheet")).toBeNull());
    const sent = server.state.requests.find((r) => r.path === "/pages/batch")!.body as { pages: { id: string; title: string; body: string }[] };
    expect(sent.pages.map((p) => [p.title, p.body])).toEqual([["Ideas", "new"]]);
    expect(document.getElementById("note")?.textContent).toContain("Added a note");

    [...document.getElementById("note")!.querySelectorAll("button")].find((b) => b.textContent === "Undo")!.click();
    await vi.waitFor(() => expect(server.state.requests.some((r) => r.path === `/pages/${sent.pages[0].id}/archive`)).toBe(true));
  });
});

describe("MCP clients", () => {
  it("shows the server address, pages the changes clients made and undoes one", async () => {
    const server = fakeServer();
    let changes = Array.from({ length: 10 }, (_, i) => ({
      id: `c${i}`, summary: `Created note ${i}`, client: "Claude Desktop", created_at: new Date(Date.now() - i * 60_000).toISOString(), undoable: true, status: "applied"
    }));
    const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/ai/actions")) return new Response(JSON.stringify(changes), { headers: { "content-type": "application/json" } });
      const undo = path.match(/\/ai\/actions\/(c\d+)\/undo$/);
      if (undo) {
        changes = changes.map((c) => c.id === undo[1] ? { ...c, undoable: false, status: "undone" } : c);
        return new Response(JSON.stringify(changes.find((c) => c.id === undo[1])), { headers: { "content-type": "application/json" } });
      }
      return server.fetch(input, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const el = settingsScreen(store, "sign-in-and-devices/mcp-clients").el;
    document.body.append(el);
    await vi.waitFor(() => expect(el.textContent).toContain("Created note 0"));
    expect([...el.querySelectorAll("a")].find((a) => a.textContent === "MCP servers")?.getAttribute("href")).toBe("#/settings/models-and-tools/mcp-servers");
    expect(el.textContent).toContain("https://s/mcp");
    const labels = () => [...el.querySelectorAll(".row label")].map((l) => l.textContent).filter((t) => t?.startsWith("Created note"));
    expect(labels()).toHaveLength(8);
    expect(el.querySelector(".pager-range")!.textContent).toBe("1–8 of 10");
    el.querySelector<HTMLButtonElement>('[aria-label="Next page"]')!.click();
    expect(labels()).toEqual(["Created note 8", "Created note 9"]);

    button(rowOf(el, "Created note 9"), "Undo").click();
    await vi.waitFor(() => expect(rowOf(el, "Created note 9").textContent).toContain("Undone"));
    el.remove();
  });
});

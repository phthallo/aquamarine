// @vitest-environment jsdom
import { describe, it, expect, vi, beforeAll, afterEach } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { workflowsScreen } from "../src/screens/workflows_screen";
import { offsetMinutes, offsetParts } from "../src/screens/settings/workflow_blocks";
import type { Nav } from "../src/screens/shell";
import { preload } from "./preload";

beforeAll(() => preload("screens/settings/workflows"));
afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

vi.mock("../src/platform.js", async (original) => ({ ...(await original<object>()), openExternal: vi.fn(), localFs: () => null, inTauri: () => false }));

const TRIGGERS = ["manual", "schedule", "interval", "change", "call", "relative", "presence"];
const saved = { fetches: false, remote_server_ids: [], enabled: true, failures: 0, last_run: null, next_run_at: null, conditions: null, tool: null, tool_arguments: null };
const relative = (offset_minutes: number) => ({ id: "st1", kind: "relative", anchor: "task_due", offset_minutes, days: null, run_at: null, every_hours: null, on_record: null, on_action: null });

async function open(workflows: object[] = []) {
  vi.useFakeTimers();
  const wait = (ms = 20) => vi.advanceTimersByTimeAsync(ms);
  const server = fakeServer({ ai: { workflow_triggers: TRIGGERS }, workflows });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const el = workflowsScreen(store, { replace: vi.fn() } as unknown as Nav, "").el;
  document.body.append(el);
  await wait();
  const form = () => el.querySelector<HTMLFormElement>("form:has(#workflow-name)")!;
  const button = (text: string) => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text || b.getAttribute("aria-label") === text);
  const labelled = <T extends HTMLElement>(label: string) => form().querySelector<T>(`[aria-label="${label}"]`)!;
  const type = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => { input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); };
  const choose = (select: HTMLSelectElement, value: string) => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); };
  const inCard = <T extends HTMLElement = HTMLSelectElement>(label: string) =>
    [...form().querySelectorAll('[role=group][aria-label="Start 1"] .field')].find((f) => f.querySelector(".label")?.textContent === label)?.querySelector<T>("input, select") as T;
  const save = async () => { form().dispatchEvent(new Event("submit", { cancelable: true })); await wait(); };
  const sent = (method: string) => server.state.requests.filter((r: { method: string; path: string }) => r.method === method && r.path.startsWith("/workflows")).map((r: { body: Record<string, unknown> }) => r.body);
  const stepNames = () => [...form().querySelectorAll(".workflow-step-head .label")].map((l) => l.textContent).slice(1);
  return { el, wait, form, button, labelled, type, choose, inCard, save, sent, stepNames };
}

describe("workflow steps", () => {
  it("adds, moves and removes steps after the first, and sends them as steps alone", async () => {
    const { button, labelled, type, wait, save, sent, stepNames, form } = await open();
    button("New workflow")!.click();
    await wait();
    type(form().querySelector<HTMLInputElement>("#workflow-name")!, "Garden");
    type(labelled<HTMLTextAreaElement>("Instructions"), "List the plants.");
    expect(form().textContent).not.toContain("{{step 1}}");

    button("Add step")!.click();
    await wait();
    type(labelled<HTMLTextAreaElement>("Step 2 instructions"), "Say which need water: {{step 1}}");
    button("Add step")!.click();
    await wait();
    type(labelled<HTMLTextAreaElement>("Step 3 instructions"), "Add a task for each.");
    expect(stepNames()).toEqual(["Step 2", "Step 3"]);
    expect(form().textContent).toContain("Write {{step 1}} to use what step 1 gave.");
    expect(button("Move step 2 up")!.disabled).toBe(true);
    expect(button("Move step 3 down")!.disabled).toBe(true);

    button("Move step 3 up")!.click();
    await wait();
    expect(labelled<HTMLTextAreaElement>("Step 2 instructions").value).toBe("Add a task for each.");
    button("Move step 2 down")!.click();
    await wait();
    button("Remove step 3")!.click();
    await wait();
    expect(stepNames()).toEqual(["Step 2"]);

    await save();
    const [body] = sent("POST");
    expect(body.steps).toEqual([
      { kind: "ai", instructions: "List the plants." },
      { kind: "ai", instructions: "Say which need water: {{step 1}}" }
    ]);
    expect(body).not.toHaveProperty("instructions");
    expect(body).not.toHaveProperty("tool");
  });

  it("stops offering Add step at 8 steps", async () => {
    const { button, wait, stepNames } = await open();
    button("New workflow")!.click();
    await wait();
    for (let i = 0; i < 6; i++) { button("Add step")!.click(); await wait(); }
    expect(button("Add step")).toBeDefined();
    button("Add step")!.click();
    await wait();
    expect(stepNames()).toHaveLength(7);
    expect(button("Add step")).toBeUndefined();
    button("Remove step 8")!.click();
    await wait();
    expect(button("Add step")).toBeDefined();
  });
});

describe("relative start time", () => {
  it.each([
    [-15, { amount: 15, unit: "minutes", before: true }],
    [90, { amount: 90, unit: "minutes", before: false }],
    [-120, { amount: 2, unit: "hours", before: true }],
    [4320, { amount: 3, unit: "days", before: false }],
    [0, { amount: 0, unit: "minutes", before: true }]
  ])("shows %i minutes in the largest whole unit", (minutes, parts) => {
    expect(offsetParts(minutes)).toEqual(parts);
    expect(offsetMinutes(parts.amount, parts.unit as "minutes", parts.before)).toBe(minutes);
  });

  it("keeps a time typed in hours or days as minutes, and shows a saved one in its unit", async () => {
    const { button, wait, form, type, choose, inCard, save, sent } = await open([{ ...saved, id: "w1", name: "Before due", instructions: "Remind me.", starts: [relative(4320)] }]);
    button("New workflow")!.click();
    await wait();
    type(form().querySelector<HTMLInputElement>("#workflow-name")!, "Before meetings");
    type(form().querySelector<HTMLTextAreaElement>('[aria-label="Instructions"]')!, "List what I need.");
    button("Add start")!.click();
    await wait();
    choose(inCard("Start"), "relative");
    await wait();
    expect(inCard<HTMLInputElement>("How long").value).toBe("15");
    expect(inCard("When").value).toBe("minutes before");

    choose(inCard("When"), "hours before");
    await wait();
    type(inCard<HTMLInputElement>("How long"), "1.5");
    await wait();
    expect(inCard<HTMLInputElement>("How long").value).toBe("1.5");
    choose(inCard("When"), "days after");
    await wait();
    type(inCard<HTMLInputElement>("How long"), "2");
    await save();
    expect((sent("POST")[0].starts as { offset_minutes: number }[])[0].offset_minutes).toBe(2880);
  });

  it("opens a saved start of 3 days in days", async () => {
    const { el, wait, inCard } = await open([{ ...saved, id: "w1", name: "Before due", instructions: "Remind me.", starts: [relative(-4320)] }]);
    const trigger = el.querySelector<HTMLElement>('[aria-label="Before due actions"]')!;
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await wait();
    const edit = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].filter((i) => i.textContent === "Edit").at(-1)!;
    edit.focus();
    edit.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await wait(450);
    expect(inCard<HTMLInputElement>("How long").value).toBe("3");
    expect(inCard("When").value).toBe("days before");
  });
});

describe("presence and before-event starts", () => {
  async function newWithStart(value: string) {
    const opened = await open();
    const { button, wait, form, type, choose, inCard } = opened;
    button("New workflow")!.click();
    await wait();
    type(form().querySelector<HTMLInputElement>("#workflow-name")!, "Prep");
    type(form().querySelector<HTMLTextAreaElement>('[aria-label="Instructions"]')!, "List what I need.");
    button("Add start")!.click();
    await wait();
    choose(inCard("Start"), value);
    await wait();
    return opened;
  }

  it("saves Before each event as a plain relative start, and keeps its one field while the minutes change", async () => {
    const { wait, type, inCard, save, sent } = await newWithStart("before_event");
    expect(inCard<HTMLInputElement>("Minutes before").value).toBe("10");
    type(inCard<HTMLInputElement>("Minutes before"), "0");
    await wait();
    expect(inCard<HTMLInputElement>("How long")).toBeUndefined();
    type(inCard<HTMLInputElement>("Minutes before"), "30");
    await save();
    expect((sent("POST")[0].starts as object[])[0]).toEqual({
      kind: "relative", anchor: "event_start", offset_minutes: -30, days: null, run_at: null, every_hours: null, on_record: null, on_action: null
    });
  });

  it("sends the change of presence a presence start waits for", async () => {
    const { wait, choose, inCard, save, sent } = await newWithStart("presence");
    choose(inCard("When"), "focus_end");
    await wait();
    await save();
    expect((sent("POST")[0].starts as { kind: string; on_presence: string }[])[0]).toMatchObject({ kind: "presence", on_presence: "focus_end" });
  });
});

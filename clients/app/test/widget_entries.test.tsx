// @vitest-environment jsdom
// What an Android widget's intent opens (src/android_entry.ts) in the shell.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { runEntry } from "../src/android_entry";
import { compose } from "../src/ui/composer";
import { askMode, setAskMode } from "../src/ask_mode";
import { Shell } from "../src/screens/shell";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { screen } from "./screen_media";
import { preload } from "./preload";

beforeAll(() => preload("screens/today", "screens/views", "screens/pages", "screens/calendar", "screens/ai_anchored"));

const TASK = "0f8fad5b-d9cb-469f-a165-70867728950e";
const EVENT = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  setAskMode(false);
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function start(options: object = {}, accounts = ["a1"]) {
  const server = fakeServer({
    tasks: [{ id: TASK, title: "Call the dentist", status: "planned" }],
    events: [{ id: EVENT, title: "Standup", starts_at: "2026-11-05T09:00:00", ends_at: "2026-11-05T09:15:00" }],
    ...options
  });
  server.me.accounts = accounts.map((id) => ({ id, name: `Workspace ${id}`, onboarded: true }));
  const ai = fakeAi(server, []);
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: accounts[0]! }), { fetch: ai.fetch });
  await store.refresh();
  location.hash = "#/today";
  const root = document.createElement("div");
  document.body.append(root);
  const mount = () => { dispose = render(() => <Shell store={store} />, root); };
  return { store, mount, runs: () => ai.requests.filter((r) => r.path === "/ai/runs" && r.method === "POST") };
}
const phone = () => screen(360, 780, "coarse");
const wide = () => screen(1280, 800, "fine");
const tray = () => document.querySelector<HTMLTextAreaElement>(".today-tray textarea");
const pill = () => document.querySelector<HTMLTextAreaElement>("textarea.ai-pill-ask, .ai-pill-ask textarea");
const ask = (text: string) => JSON.stringify({ ask: text });
const open = (route: string) => JSON.stringify({ open: route });

describe("a widget's question", () => {
  it.each([
    ["a phone", phone, "today", tray, pill],
    ["a wide window showing Today", wide, "today", tray, pill],
    ["a wide window showing another screen", wide, "calendar", pill, tray]
  ] as const)("waits for the shell and lands unsent in the AI's box on %s", async (_, size, route, box, other) => {
    size();
    const { store, mount, runs } = await start({ aiEnabled: true });
    location.hash = `#/${route}`;
    runEntry(store, ask("Plan my day"));
    mount();
    await vi.waitFor(() => expect(box()?.value).toBe("Plan my day"));
    expect(document.activeElement).toBe(box());
    // A second tap does not repeat it.
    runEntry(store, ask("Plan my day"));
    await new Promise((r) => setTimeout(r, 60));
    expect(box()!.value).toBe("Plan my day");
    expect(other()?.value ?? "").toBe("");
    expect(askMode()).toBe(box === tray);
    expect(runs()).toEqual([]);
  });

  it("is not repeated under a draft", async () => {
    phone();
    const { store, mount } = await start({ aiEnabled: true });
    mount();
    const box = await vi.waitFor(() => { expect(tray()).not.toBeNull(); return tray()!; });
    box.value = "Buy milk";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    for (let tap = 0; tap < 2; tap++) {
      runEntry(store, ask("Plan my day"));
      await vi.waitFor(() => expect(box.value).toContain("Plan my day"));
      await new Promise((r) => setTimeout(r, 60));
    }
    expect(box.value).toBe("Buy milk\nPlan my day");
  });

  it("stays in the box that has it when Today's own box appears between two taps", async () => {
    wide();
    const { store, mount } = await start({ aiEnabled: true });
    // As between a workspace switch and the first answer from the server.
    store.today = null;
    runEntry(store, ask("Plan my day"));
    mount();
    await vi.waitFor(() => expect(pill()?.value).toBe("Plan my day"));
    await store.refresh();
    await vi.waitFor(() => expect(tray()).not.toBeNull());
    runEntry(store, ask("Plan my day"));
    await new Promise((r) => setTimeout(r, 60));
    expect(pill()!.value).toBe("Plan my day");
    expect(tray()!.value).toBe("");
    expect(document.activeElement).toBe(pill());
  });

  it("opens the plain composer without the question when the AI is off", async () => {
    phone();
    const { store, mount } = await start();
    mount();
    runEntry(store, ask("Plan my day"));
    await vi.waitFor(() => expect(tray()).not.toBeNull());
    await new Promise((r) => setTimeout(r, 60));
    expect(tray()!.value).toBe("");
  });

  it("leaves the composer writing to the note when the write button comes after it", async () => {
    phone();
    const { store, mount } = await start({ aiEnabled: true });
    mount();
    runEntry(store, ask(""));
    const asking = await vi.waitFor(() => tray()!.placeholder);
    compose("");
    await vi.waitFor(() => expect(tray()!.placeholder).not.toBe(asking));
  });
});

describe("a widget's route", () => {
  it("opens a day, a task and an event", async () => {
    phone();
    const { store, mount } = await start();
    runEntry(store, open("calendar/2026-11-05"));
    mount();
    await vi.waitFor(() => expect(location.hash).toMatch(/^#\/calendar/));
    await vi.waitFor(() => expect(document.querySelector(".content")!.textContent).toContain("Standup"));
    runEntry(store, open(`task/${TASK}`));
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>(".task-editor #task-title")?.value).toBe("Call the dentist"));
    document.querySelectorAll('[role="dialog"]').forEach((d) => d.remove());
    runEntry(store, open(`event/${EVENT}/2026-11-05`));
    await vi.waitFor(() => expect([...document.querySelectorAll<HTMLInputElement>('[role="dialog"] input')].map((i) => i.value)).toContain("Standup"));
  });

  it("opens a notification's task in the workspace it is for, and nothing for a workspace the person isn't in", async () => {
    phone();
    const id = (n: number) => `${String(n).repeat(8)}-7425-40de-944b-e07fc1f90ae7`;
    const [here, there, elsewhere] = [id(1), id(2), id(3)];
    const { store, mount } = await start({ accountId: here }, [here, there]);
    mount();
    runEntry(store, open(`/${elsewhere}/tasks/${TASK}`));
    await new Promise((r) => setTimeout(r, 40));
    expect(store.accountId).toBe(here);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    runEntry(store, open(`/${there}/tasks/${TASK}`));
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>(".task-editor #task-title")?.value).toBe("Call the dentist"));
    expect(store.accountId).toBe(there);
  });

  it("opens Activity for what a workflow told the member", async () => {
    phone();
    const { store, mount } = await start({ accountId: EVENT }, [EVENT]);
    mount();
    runEntry(store, open(`/${EVENT}/activity`));
    await vi.waitFor(() => expect(location.hash).toBe("#/activity"));
  });

  it.each(["settings", `/${EVENT}/settings`, `/${EVENT}/tasks/../settings`, "calendar/2026-02-30", "calendar/2026-11-05/../../settings", `task/${TASK}?x=1`, "task/../settings", "https://example.com", "javascript:alert(1)", "//example.com", ""])("ignores %j", async (route) => {
    phone();
    const { store, mount } = await start();
    mount();
    await vi.waitFor(() => expect(document.querySelector(".content")).not.toBeNull());
    runEntry(store, open(route));
    await new Promise((r) => setTimeout(r, 40));
    expect(location.hash).toBe("#/today");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});

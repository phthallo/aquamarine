// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { doneLater } from "../src/background_notices";
import { clearNote } from "../src/notify";
import type { Store } from "../src/store";

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const shown = () => document.getElementById("note")?.textContent ?? "";

// What the notices read of the store: the running focus session, today's
// events and change subscriptions.
function member(state: { focus?: object | null; events?: object[] }) {
  const listeners: (() => void)[] = [];
  const store = { runningFocus: state.focus ?? null, today: { events: state.events ?? [] }, subscribe: (f: () => void) => listeners.push(f) };
  return { store: store as unknown as Store, end: () => { store.runningFocus = null; store.today.events = []; listeners.forEach((f) => f()); } };
}

afterEach(() => clearNote());

describe("background done notices", () => {
  it.each([
    ["a focus session", { focus: { started_at: minutesAgo(5), planned_minutes: 25, ended_at: null } }],
    ["a meeting", { events: [{ starts_at: minutesAgo(10), ends_at: minutesAgo(-20), all_day: false, task_id: null }] }]
  ])("wait out %s and come out as one notice", (_, state) => {
    const { store, end } = member(state);
    doneLater(store, { text: "Close-out finished", receipt: "a:r1" });
    doneLater(store, { text: "Lecture recap finished", receipt: "a:r2" });
    expect(shown()).toBe("");
    end();
    expect(shown()).toContain("2 runs finished");
  });

  it.each([
    ["nothing on", {}],
    ["a focus session past its planned end", { focus: { started_at: minutesAgo(40), planned_minutes: 25, ended_at: null } }],
    ["a task's block", { events: [{ starts_at: minutesAgo(10), ends_at: minutesAgo(-20), all_day: false, task_id: "t1" }] }]
  ])("show at once with %s", (_, state) => {
    doneLater(member(state).store, { text: "Close-out finished", receipt: "a:r1" });
    expect(shown()).toContain("Close-out finished");
  });
});

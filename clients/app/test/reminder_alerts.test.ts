import { describe, it, expect } from "vitest";
import { dueAlerts } from "../src/reminder_alerts";

const now = Date.parse("2026-12-11T09:00:00Z");
const reminder = (over: Record<string, unknown> = {}) => ({
  id: "n1", kind: "task_reminder", title: "Call", body: "Starts at 20:00", path: null, read_at: null,
  created_at: "2026-12-11T08:59:00Z", ...over
});

describe("dueAlerts", () => {
  it.each([
    ["a fresh unread reminder", reminder(), [], ["n1"]],
    ["an event reminder", reminder({ kind: "event_reminder" }), [], ["n1"]],
    ["a digest", reminder({ kind: "digest" }), [], ["n1"]],
    ["a workflow run's changes to review", reminder({ kind: "workflow_review" }), [], ["n1"]],
    ["a workflow's Notify me", reminder({ kind: "workflow_notice" }), [], ["n1"]],
    ["a workflow paused after failures", reminder({ kind: "workflow_paused" }), [], ["n1"]],
    ["one failed run of a workflow", reminder({ kind: "workflow_failed" }), [], []],
    ["a review over the member's interruption budget", reminder({ kind: "workflow_review", data: { quiet: true } }), [], []],
    ["a workflow someone proposed", reminder({ kind: "workflow_proposed" }), [], []],
    ["one already shown on this device", reminder(), ["n1"], []],
    ["a notice that got more titles since it was shown", reminder({ kind: "workflow_notice", data: { more: 2 } }), ["n1", "n1:1"], ["n1"]],
    ["a notice shown with all its titles", reminder({ kind: "workflow_notice", data: { more: 2 } }), ["n1:2"], []],
    ["one already read", reminder({ read_at: "2026-12-11T08:59:30Z" }), [], []],
    ["one from before the device came back online", reminder({ created_at: "2026-12-11T08:40:00Z" }), [], []],
    ["another kind of notification", reminder({ kind: "sync_error" }), [], []]
  ])("%s", (_, n, shown, expected) => {
    expect(dueAlerts([n], new Set(shown as string[]), now).map((a) => a.id)).toEqual(expected);
  });
});

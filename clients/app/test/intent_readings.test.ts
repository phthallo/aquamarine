import { afterEach, describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseLine, readingsOf } from "../src/quick_parse";
import type { Store } from "../src/store";
import { wasmReady } from "../src/wasm";
import { dateOrder } from "../src/date_phrases";

// The rules are tested in crates/aquamarine-core/src/dates/intent.rs, and
// the server's /parse in routes/captures.rs, with these cases. This checks
// that the WebAssembly build the device reads lines with gives the same
// readings.
const table = JSON.parse(readFileSync(resolve(__dirname, "../../../crates/aquamarine-core/src/dates/intent_cases.json"), "utf8"));

type Case = { text: string; today?: string; order?: string; readings: unknown[] };

describe("intent readings on the device", () => {
  it.each(table.cases as Case[])("$text $order", async (c) => {
    await wasmReady;
    const got = readingsOf(c.text, { today: c.today ?? table.today, order: dateOrder(c.order), projects: table.projects });
    expect(got).toEqual(c.readings);
  });
});

// The server's test of the same line: a_parse_answers_in_the_workspace_zone_with_project_ids.
describe("parseLine", () => {
  afterEach(() => vi.useRealTimers());

  it("answers as /parse does: in the workspace's zone, its date order and project ids", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T01:00:00Z"));
    const prefs: Record<string, string> = { timezone: "Australia/Sydney", date_format: "dmy" };
    const store = {
      timezone: prefs.timezone,
      pref: (key: string) => prefs[key],
      projects: new Map([["p-1", { id: "p-1", name: "Work", keyword: "work" }], ["p-2", { id: "p-2", name: "Old", keyword: "old", archived_at: "2026-01-01" }]]),
      assignable: [{ user_id: "u-1", name: "Ann Lee" }, { user_id: "u-2", name: "Sam Ng" }]
    } as unknown as Store;
    const task = await parseLine(store, "Call Bob 4/12 at 5pm @work @ann");
    // 5pm in Sydney in December is 6am UTC.
    expect(task).toMatchObject({ title: "Call Bob", due_on: "2026-12-04", scheduled_at: "2026-12-04T06:00:00.000Z", project_id: "p-1", assignee_id: "u-1" });
    expect((await parseLine(store, "Fix it #old")).project_id).toBeNull();
    const event = await parseLine(store, "CS101 every mon and wed 10-11:30am", "event");
    expect(event).toMatchObject({ title: "CS101", duration_minutes: 90, repeat: "FREQ=WEEKLY;BYDAY=MO,WE", recurrence: null });
    expect(event).not.toHaveProperty("assignee_id");
  });
});

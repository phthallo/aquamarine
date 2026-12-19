import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { deviceRunText } from "../src/device_workflows";

// The fixture `agent::device_run_text` is checked against too, so that a run
// this device drives and one the runner drives start with the same message.
const fixture = JSON.parse(readFileSync(resolve(__dirname, "../../../crates/aquamarine-core/tests/fixtures/device_run_text.json"), "utf8"));

describe("device run text", () => {
  it("writes the first message byte for byte as the runner does", () => {
    const { context } = fixture;
    const text = deviceRunText(
      fixture.instructions,
      { notes: fixture.notes, since: fixture.since, through: null, more: fixture.more },
      {
        notes: context.notes,
        people: context.people.map((p: { id: string; person: string; updated_at: string }) => ({ id: p.id, ...JSON.parse(p.person), updated_at: p.updated_at })),
        records: context.records.map((r: { extension: string; collection: string; id: string; record: string; updated_at: string }) => ({ ...r, data: JSON.parse(r.record) }))
      },
      fixture.memory,
      fixture.time_zone,
      new Date(fixture.now)
    );
    expect(text).toBe(fixture.expected);
  });
});

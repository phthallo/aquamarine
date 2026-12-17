import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { noteAppend, noteUpsert, tidiedNow, type LogContext } from "../src/note_log";
import { wasmReady } from "../src/wasm";

// The rules are tested in crates/aquamarine-core/tests/note_write.rs with
// these cases. This checks that the WebAssembly build the device applies
// sealed note writes with gives the same answers.
const cases = JSON.parse(readFileSync(resolve(__dirname, "../../../crates/aquamarine-core/tests/note_write/log_cases.json"), "utf8"));

type Case = Record<string, unknown> & { name: string; body: string; out: string };

const context = (c: Case): LogContext => ({ today: "2026-12-17", order: c.month_first ? "mdy" : "dmy", title: (c.title as string) ?? "" });

describe("note sections on the device", () => {
  it.each(cases.upsert as Case[])("upsert: $name", async (c) => {
    const got = await noteUpsert(c.body, c.section as string, c.entries as string[], context(c));
    expect(got).toEqual({ body: c.out, results: c.results, repeated_section: !!c.repeated_section });
  });

  it.each(cases.append as Case[])("append: $name", async (c) => {
    const got = await noteAppend(c.body, c.text as string, context(c));
    expect({ body: got.body, results: got.results }).toEqual({ body: c.out, results: c.results });
  });

  it.each(cases.tidy as Case[])("tidy: $name", async (c) => {
    await wasmReady;
    expect(tidiedNow(c.body, context(c))).toEqual({ body: c.out, merged: c.merged, kept_both: c.kept_both, left: c.left });
  });
});

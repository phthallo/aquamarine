import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import spec from "../src/extensions/spec.json";
import { createUi } from "../src/extensions/ui.js";
import { repoRoot } from "./css_rules";

// The rows of the SDK reference: `name(args)` or `aquamarine.name` with
// the arguments in the next cell.
function apiRows() {
  const rows = new Map<string, string>();
  for (const line of readFileSync(join(repoRoot, "docs/extensions/api.md"), "utf8").split("\n")) {
    const m = /^\| `(?:aquamarine\.)?([a-zA-Z]+\.[a-zA-Z]+)(?:\(([^)]*)\))?` \| ([^|]*)\|/.exec(line);
    if (m) rows.set(m[1], m[2] ?? m[3].trim().replace(/^`|`$/g, ""));
  }
  return rows;
}

// The argument names at the top level: "{ back: { label, go }, title }"
// and "{ back, title }" both read "{back,title}".
function topLevel(args: string) {
  let out = args.replace(/\s/g, "");
  for (let before = ""; before !== out;) {
    before = out;
    out = out.replace(/\[\{[^{}[\]]*\}\]/g, "[]").replace(/:(\{[^{}[\]]*\}|\[[^{}[\]]*\])/g, "");
  }
  return out;
}

describe("the extension SDK reference", () => {
  const rows = apiRows();
  const entries = [...spec.methods, ...spec.registrations];

  it("has a row for every method and registration in spec.json, with the same arguments, and no other", () => {
    const differ = entries
      .filter((m) => !rows.has(m.name) || topLevel(rows.get(m.name)!) !== topLevel(m.args))
      .map((m) => `${m.name}: spec ${m.args} / api.md ${rows.get(m.name) ?? "missing"}`);
    expect(differ).toEqual([]);
    expect([...rows.keys()].filter((name) => !entries.some((m) => m.name === name))).toEqual([]);
  });

  it("lists every builder of the UI kit, and no builder the kit lacks", () => {
    const { api } = createUi({ call: async () => null, registerView: () => {} });
    const documented = spec.registrations.filter((r) => r.name.startsWith("ui.")).map((r) => r.name.slice(3)).sort();
    expect(documented).toEqual(Object.keys(api).sort());
  });
});

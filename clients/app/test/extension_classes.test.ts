import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import spec from "../src/extensions/spec.json";
import { cssFiles, declarations, repoRoot } from "./css_rules";

const community = join(repoRoot, "community");
const styled = new Set(
  cssFiles(join(repoRoot, "clients/app/src/styles"))
    .flatMap((file) => declarations(readFileSync(file, "utf8")))
    .flatMap(({ selector }) => [...selector.matchAll(/\.([a-z][a-z0-9-]*)/g)].map((m) => m[1]))
);

// The literal classes in an extension's markup; the parts written as
// ${...} are left out.
function classesIn(source: string): Set<string> {
  const found = new Set<string>();
  for (const m of source.matchAll(/class="([^"]*)"/g)) {
    for (const c of m[1].replace(/\$\{[^}]*\}/g, " ").split(/\s+/)) if (/^[a-z][a-z0-9-]*$/.test(c)) found.add(c);
  }
  return found;
}

// Classes the community extensions still take from the app's stylesheet
// outside the toolkit. The list only shrinks: move a class onto the
// toolkit, or add it to spec.json and docs/extensions/components.md.
const KNOWN: Record<string, string[]> = {
  people: [
    "ext-add-menu", "ext-amount", "ext-avatar", "ext-date-input", "ext-inline-field", "ext-log-head", "ext-log-list", "ext-more",
    "ext-more-items", "ext-next", "ext-next-add", "ext-person", "ext-person-text", "ext-quicklog", "ext-quicklog-extra",
    "ext-quicklog-last", "ext-quicklog-more", "ext-quicklog-row", "ext-remove", "ext-repeat-remove", "ext-settled"
  ],
  personal: [
    "personal-close", "personal-copy", "personal-copy-head", "personal-dot", "personal-grid", "personal-main", "personal-memory",
    "personal-page", "personal-para", "personal-person", "personal-questions", "personal-row", "personal-row-head", "personal-rows",
    "personal-side", "personal-status"
  ],
  recipes: [
    "recipe-bar", "recipe-body", "recipe-checks", "recipe-edit-head", "recipe-edit-step", "recipe-edit-steps", "recipe-edit-tools",
    "recipe-fact", "recipe-import-go", "recipe-ingredient", "recipe-ingredients", "recipe-instruction", "recipe-legend",
    "recipe-method", "recipe-minutes", "recipe-name-row", "recipe-note", "recipe-parsed", "recipe-photo", "recipe-scaler",
    "recipe-source", "recipe-step", "recipe-step-text", "recipe-step-tool", "recipe-steps", "recipe-table", "recipe-table-wrap",
    "recipe-thumb", "recipe-use", "recipe-uses", "vfilter"
  ]
};

describe("extension classes", () => {
  it("are all styled by the app", () => {
    expect(spec.classes.filter((c) => !styled.has(c))).toEqual([]);
  });

  it("in the community extensions are the toolkit's, apart from the known list", () => {
    const listed = new Set(spec.classes);
    const extra: Record<string, string[]> = {};
    for (const id of readdirSync(community, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
      let source = "";
      try { source = readFileSync(join(community, id, "main.js"), "utf8"); } catch { continue; }
      const own = [...classesIn(source)].filter((c) => !listed.has(c)).sort();
      if (own.length) extra[id] = own;
    }
    expect(extra).toEqual(KNOWN);
  });
});

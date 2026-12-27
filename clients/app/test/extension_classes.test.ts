import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import spec from "../src/extensions/spec.json";
import { extensionStyle } from "../src/extensions/style_check";
import { cssFiles, declarations, repoRoot } from "./css_rules";

const community = join(repoRoot, "community");
const styled = new Set(
  cssFiles(join(repoRoot, "clients/app/src/styles"))
    .flatMap((file) => declarations(readFileSync(file, "utf8")))
    .flatMap(({ selector }) => [...selector.matchAll(/\.([a-z][a-z0-9-]*)/g)].map((m) => m[1]))
);

// The ui.style sheets in an extension's source. A `${...}` part is replaced
// by the text of the constant it names, so a sheet that adds rules for older
// apps is checked whole.
function sheets(source: string): string[] {
  const consts = new Map([...source.matchAll(/const (\w+) = `([\s\S]*?)`;/g)].map((m) => [m[1], m[2]]));
  return [...source.matchAll(/aquamarine\.ui\.style\(`([\s\S]*?)`\)/g)].map((m) => m[1].replace(/\$\{[^}]*?(\w+)\s*\}/g, (_, name) => consts.get(name) ?? ""));
}

// community/ also holds agent packs, which are not extensions.
const extensions = readdirSync(community, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(community, d.name, "manifest.json")))
  .map((d) => d.name);

describe("extension classes", () => {
  it("are all styled by the app", () => {
    expect(spec.classes.filter((c) => !styled.has(c))).toEqual([]);
  });

  it("in the community extensions' ui.style sheets pass the host's check", () => {
    for (const id of extensions) {
      let source = "";
      try { source = readFileSync(join(community, id, "main.js"), "utf8"); } catch { continue; }
      for (const css of sheets(source)) expect(() => extensionStyle(id, css), id).not.toThrow();
    }
  });
});

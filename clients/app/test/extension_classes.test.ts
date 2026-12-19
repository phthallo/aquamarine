import { describe, it, expect } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import spec from "../src/extensions/spec.json";
import { extensionStyle, stylePrefixes } from "../src/extensions/style_check";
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

// The ui.style sheets in an extension's source. A `${...}` part is replaced
// by the text of the constant it names, so a sheet that adds rules for older
// apps is checked whole.
function sheets(source: string): string[] {
  const consts = new Map([...source.matchAll(/const (\w+) = `([\s\S]*?)`;/g)].map((m) => [m[1], m[2]]));
  return [...source.matchAll(/aquamarine\.ui\.style\(`([\s\S]*?)`\)/g)].map((m) => m[1].replace(/\$\{[^}]*?(\w+)\s*\}/g, (_, name) => consts.get(name) ?? ""));
}

// Classes the community extensions still take from the app's stylesheet
// outside the toolkit. The list only shrinks: move a class onto the
// toolkit (spec.json and docs/extensions/components.md), or rename it with
// the extension's prefix and style it in its ui.style sheet.
const KNOWN: Record<string, string[]> = {};

// community/ also holds agent packs, which are not extensions.
const extensions = readdirSync(community, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(community, d.name, "manifest.json")))
  .map((d) => d.name);

describe("extension classes", () => {
  it("are all styled by the app", () => {
    expect(spec.classes.filter((c) => !styled.has(c))).toEqual([]);
  });

  it("in the community extensions are the toolkit's or their own, apart from the known list", () => {
    const listed = new Set(spec.classes);
    const extra: Record<string, string[]> = {};
    for (const id of extensions) {
      let source = "";
      try { source = readFileSync(join(community, id, "main.js"), "utf8"); } catch { continue; }
      const prefixes = stylePrefixes(id);
      const other = [...classesIn(source)].filter((c) => !listed.has(c) && !prefixes.some((p) => c.startsWith(p))).sort();
      if (other.length) extra[id] = other;
    }
    expect(extra).toEqual(KNOWN);
  });

  it("in the community extensions' ui.style sheets pass the host's check", () => {
    for (const id of extensions) {
      let source = "";
      try { source = readFileSync(join(community, id, "main.js"), "utf8"); } catch { continue; }
      for (const css of sheets(source)) expect(() => extensionStyle(id, css), id).not.toThrow();
    }
  });

  // Colours, type sizes and corner radii come from the app's tokens, so an
  // extension follows the theme and the app's scale.
  it("in the community extensions' ui.style sheets use the app's tokens for colour, type size and radius", () => {
    const found: string[] = [];
    for (const id of extensions) {
      let source = "";
      try { source = readFileSync(join(community, id, "main.js"), "utf8"); } catch { continue; }
      for (const css of sheets(source)) {
        for (const d of css.matchAll(/([a-z-]+)\s*:\s*([^;{}]+)/g)) {
          const [, prop, value] = d;
          const colour = /#[0-9a-f]{3,8}\b|\b(rgb|hsl|oklch)a?\(|\b(white|black)\b/i.test(value) && !/^--/.test(prop);
          const size = (prop === "font-size" || prop === "font") && /\d(px|rem|em)\b/.test(value);
          const radius = prop.startsWith("border") && prop.includes("radius") && /\d(px|rem|em)\b/.test(value);
          if (colour || size || radius) found.push(`${id}: ${prop}: ${value.trim()}`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  // An extension's own classes are styled by its ui.style sheet, which only
  // its frames get, not by the app's stylesheet.
  it("that an extension owns are not styled by the app", () => {
    const prefixes = extensions.flatMap(stylePrefixes);
    expect([...styled].filter((c) => prefixes.some((p) => c.startsWith(p))).sort()).toEqual([]);
  });
});

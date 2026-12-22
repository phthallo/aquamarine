import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cssFiles, declarations, repoRoot as root } from "./css_rules";

// The owner ruled out frames and bottom lines on fields: rest, focus and an
// invalid value differ by fill alone.

// Cards that hold a field are not fields. The line under the search input of
// the palette and the launcher divides it from the results.
const NOT_FIELDS = [/\.ai-card/, /\.canvas-list-item/, /^\.palette input$/, /^\.launcher\b/];

// Fields that no selector marks with a tag or :focus-within.
const FIELD_CLASSES = ["onb-answer", "ext-select-button", "tz-trigger", "subtask-title", "home-head-field"];

// Splits on `sep` outside parentheses.
function split(text: string, sep: RegExp): string[] {
  const parts: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0 && sep.test(c)) { parts.push(text.slice(start, i)); start = i + 1; }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

// The element a selector part styles, without what it only tests for.
const target = (part: string) => (split(part, /[\s>+~]/).at(-1) ?? "").replace(/:(not|has)\((?:[^()]|\([^()]*\))*\)/g, "");
const classes = (compound: string) => [...compound.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
const parts = (selector: string) => split(selector, /,/).filter((part) => !NOT_FIELDS.some((n) => n.test(part)));

// Selector parts that style a field: a text input, textarea or select, or
// a wrapper that stands for one.
function fieldParts(selector: string, wrappers: Set<string>): string[] {
  return parts(selector).filter((part) => {
    const t = target(part);
    if (t.includes("::")) return false;
    if (/:focus-within\)?$/.test(t) || classes(t).some((c) => wrappers.has(c))) return true;
    return /(^|[^\w.-])(input|textarea|select)\b/.test(t) && !/^input\[type=(checkbox|radio|range|color|file)\]/.test(t);
  });
}

// A border, outline or unblurred shadow that shows on any side.
function drawsEdge(declaration: string): boolean {
  const m = /^([\w-]+)\s*:(.*)$/s.exec(declaration);
  if (!m) return false;
  const [, property, raw] = m;
  const value = raw.replace(/!important/, "").trim();
  if (/^border(-bottom|-block|-block-end)?-color$/.test(property)) return split(value, /\s/).some((v) => v !== "transparent");
  if (/^border(-bottom|-block|-block-end)?$/.test(property)) return !/^(none|0(px)?)$|\btransparent$/.test(value);
  if (property === "outline") return !/^(none|0(px)?)(\s|$)/.test(value);
  if (property !== "box-shadow") return false;
  return split(value, /,/).some((layer) => {
    const [x = 0, y = 0, blur = 0, spread = 0] = split(layer, /\s/).filter((v) => /^-?[\d.]+(px)?$/.test(v)).map(parseFloat);
    return blur === 0 && (x !== 0 || y !== 0 || spread !== 0);
  });
}

// declarations() blanks quoted strings, and an input's type has to survive.
const read = (file: string) => declarations(readFileSync(file, "utf8").replace(/\[type="([\w-]+)"\]/g, "[type=$1]"));

describe("fields", () => {
  it("draw no frame or line in any stylesheet", () => {
    const files = ["clients/app/src/styles", "community", "crates/aquamarine-server/assets", "clients/extension"]
      .flatMap((dir) => cssFiles(join(root, dir)).filter((f) => !f.includes("node_modules")));
    expect(files.length).toBeGreaterThan(0);
    const rules = files.flatMap((file) => read(file).map((rule) => ({ file: file.slice(root.length), ...rule })));
    // A wrapper that reacts to focus inside it is a field at rest too.
    const wrappers = new Set(FIELD_CLASSES);
    for (const { selector } of rules)
      for (const t of parts(selector).map(target)) if (/:focus-within\)?$/.test(t)) classes(t).forEach((c) => wrappers.add(c));
    const edges = rules
      .filter(({ selector, declaration }) => drawsEdge(declaration) && fieldParts(selector, wrappers).length > 0)
      .map(({ file, selector, declaration }) => `${file}: ${selector} { ${declaration} }`);
    expect(edges).toEqual([]);
  });

  it.each([
    ["border: 1px solid var(--line)", true],
    ["border: 1px solid transparent", false],
    ["border: 0", false],
    ["border-color: var(--accent)", true],
    ["border-color: transparent transparent var(--line)", true],
    ["border-color: transparent", false],
    ["border-bottom: 1px solid var(--line)", true],
    ["border-bottom: 0", false],
    ["border-bottom-color: var(--accent)", true],
    ["border-bottom-color: transparent", false],
    ["outline: 2px solid var(--focus)", true],
    ["outline: none", false],
    ["box-shadow: inset 0 0 0 1px var(--accent)", true],
    ["box-shadow: var(--shadow), 0 0 0 2px var(--accent)", true],
    ["box-shadow: inset 0 -1px 0 var(--accent)", true],
    ["box-shadow: var(--shadow), inset 0 -1px 0 var(--accent)", true],
    ["box-shadow: 0 1px 0 var(--accent)", true],
    ["box-shadow: 0 1px 3px var(--line)", false],
    ["box-shadow: var(--shadow)", false],
    ["box-shadow: none", false]
  ])("%s → %s", (declaration, edge) => {
    expect(drawsEdge(declaration)).toBe(edge);
  });

  it.each([
    [".composer-box:focus-within", true],
    [".head-search .head-field", true],
    [":is(input:not([type=checkbox]), textarea, select):focus-visible", true],
    ["@layer fields input:user-invalid", true],
    [".ext-field.invalid select", true],
    [".task-editor .notes textarea:focus", true],
    [".ai-title > textarea:focus", true],
    [".choices label:has(input:focus-visible)", false],
    ["input[type=checkbox]:focus-visible", false],
    [".tab-item:focus-within .close", false],
    [".palette input", false],
    [".launcher > input", false],
    [".btn:focus-visible", false]
  ])("%s is a field → %s", (selector, field) => {
    expect(fieldParts(selector, new Set(["head-field"])).length > 0).toBe(field);
  });
});

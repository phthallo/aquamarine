import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cssFiles, declarations, repoRoot as root } from "./css_rules";

// The owner ruled out frames on fields: a focused field, or its wrapper, may
// turn its bottom hairline accent, and draw nothing round its other sides.
// Cards that hold a field are not fields.
const CARDS = [/\.ai-card/, /\.canvas-list-item/];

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

// Selector parts that style a focused field: a wrapper with focus inside
// it, or a text input, textarea or select with focus.
function focusedFields(selector: string): string[] {
  return split(selector, /,/).filter((part) => {
    if (/:focus-within\)?$/.test(part)) return true;
    if (!/:focus(-visible)?\)?$/.test(part)) return false;
    // A label that holds a focused checkbox is not a field.
    const target = split(part, /[\s>+~]/).at(-1)!.replace(/:has\((?:[^()]|\([^()]*\))*\)/g, "");
    return /(^|[^\w-])(input|textarea|select)\b/.test(target) && !/^input\[type=""\]/.test(target);
  });
}

function drawsFrame(declaration: string): boolean {
  const m = /^([\w-]+)\s*:(.*)$/s.exec(declaration);
  if (!m) return false;
  const [, property, raw] = m;
  const value = raw.replace(/!important/, "").trim();
  if (property === "border-color" || property === "border") return !/^(transparent|none|0)$/.test(value);
  if (property === "outline") return !/^(none|0(px)?)(\s|$)/.test(value);
  if (property === "box-shadow") return /(^|,)\s*(inset\s+)?0(px)?\s+0(px)?\s+0(px)?\s+(?!0(px)?\b)\d*\.?\d+px/.test(value);
  return false;
}

describe("focused fields", () => {
  it("draw no frame in any stylesheet", () => {
    const files = ["clients/app/src/styles", "community", "crates/aquamarine-server/assets", "clients/extension"]
      .flatMap((dir) => cssFiles(join(root, dir)).filter((f) => !f.includes("node_modules")));
    expect(files.length).toBeGreaterThan(0);
    const frames = files.flatMap((file) =>
      declarations(readFileSync(file, "utf8"))
        .filter(({ selector, declaration }) => focusedFields(selector).some((p) => !CARDS.some((c) => c.test(p))) && drawsFrame(declaration))
        .map(({ selector, declaration }) => `${file.slice(root.length)}: ${selector} { ${declaration} }`));
    expect(frames).toEqual([]);
  });

  it.each([
    ["border-color: var(--accent)", true],
    ["outline: 2px solid var(--focus)", true],
    ["box-shadow: inset 0 0 0 1px var(--accent)", true],
    ["box-shadow: var(--shadow), 0 0 0 2px var(--accent)", true],
    ["border-bottom-color: var(--accent)", false],
    ["border-color: transparent", false],
    ["outline: none", false],
    ["box-shadow: inset 0 -1px 0 var(--accent)", false],
    ["box-shadow: var(--shadow), inset 0 -1px 0 var(--accent)", false],
    ["box-shadow: none", false]
  ])("%s → %s", (declaration, frame) => {
    expect(drawsFrame(declaration)).toBe(frame);
  });

  it.each([
    [".composer-box:focus-within", true],
    [":is(input:not([type=\"\"]), textarea, select):focus-visible", true],
    [".task-editor .notes textarea:focus", true],
    [".ai-title > textarea:focus", true],
    [".choices label:has(input:focus-visible)", false],
    ["input[type=\"\"]:focus-visible", false],
    [".tab-item:focus-within .close", false],
    [".btn:focus-visible", false]
  ])("%s is a focused field → %s", (selector, field) => {
    expect(focusedFields(selector).length > 0).toBe(field);
  });
});

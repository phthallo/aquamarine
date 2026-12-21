import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cssFiles, declarations, repoRoot as root } from "./css_rules";

// The owner ruled out frames on fields: a focused field wrapper may turn its
// bottom hairline accent, and draw nothing round its other sides. Cards that
// hold a field are not fields.
const CARDS = [/\.ai-card/, /\.canvas-list-item/];

// Selector parts that style the wrapper itself, not something inside it.
function wrapperParts(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) { parts.push(selector.slice(start, i)); start = i + 1; }
  }
  parts.push(selector.slice(start));
  return parts.map((p) => p.trim()).filter((p) => /:focus-within\)?\s*$/.test(p));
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

describe("focused field wrappers", () => {
  it("draw no frame in any stylesheet", () => {
    const files = [...cssFiles(join(root, "clients/app/src/styles")), ...cssFiles(join(root, "community"))];
    expect(files.length).toBeGreaterThan(0);
    const frames = files.flatMap((file) =>
      declarations(readFileSync(file, "utf8"))
        .filter(({ selector, declaration }) => wrapperParts(selector).some((p) => !CARDS.some((c) => c.test(p))) && drawsFrame(declaration))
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
});

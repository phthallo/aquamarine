import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// The owner ruled out decorative left accent bars. Quotes in Markdown and the
// tab drop marker are the only rules that may draw one.
const ALLOWED = [/\.prose\s+blockquote/, /\.drop-before/];
const root = resolve(__dirname, "../../..") + "/";

function cssFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".css")).map((f) => join(dir, f));
}

// Each declaration with the selectors of the rules it sits in.
function declarations(css: string): { selector: string; declaration: string }[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
  const stack: string[] = [];
  const found: { selector: string; declaration: string }[] = [];
  let chunk = "";
  for (const c of text) {
    if (c === "{") { stack.push(chunk.trim()); chunk = ""; }
    else if (c === ";" || c === "}") {
      if (chunk.trim()) found.push({ selector: stack.join(" "), declaration: chunk.trim() });
      chunk = "";
      if (c === "}") stack.pop();
    } else chunk += c;
  }
  return found;
}

function isLeftBar(declaration: string): boolean {
  const side = /^border-(?:left|inline-start)(?:-width)?\s*:(.*)$/is.exec(declaration);
  if (side) return [...side[1].matchAll(/(\d*\.?\d+)px/g)].some((m) => Number(m[1]) >= 2);
  const shadow = /^box-shadow\s*:(.*)$/is.exec(declaration);
  if (!shadow) return false;
  return [...shadow[1].matchAll(/inset\s+(\d*\.?\d+)px\s+0(?:px)?\s+0(?:px)?\s+(?:0(?:px)?\s+)?(?!0)\S/g)].some((m) => Number(m[1]) >= 2);
}

describe("left accent bars", () => {
  it("are not drawn by any stylesheet", () => {
    const files = [...cssFiles(join(root, "clients/app/src/styles")), ...cssFiles(join(root, "community"))];
    expect(files.length).toBeGreaterThan(0);
    const bars = files.flatMap((file) =>
      declarations(readFileSync(file, "utf8"))
        .filter(({ selector, declaration }) => isLeftBar(declaration) && !ALLOWED.some((a) => a.test(selector)))
        .map(({ selector, declaration }) => `${file.slice(root.length)}: ${selector} { ${declaration} }`));
    expect(bars).toEqual([]);
  });

  it.each([
    ["border-left: 2px solid var(--line)", true],
    ["border-inline-start: 3px solid red", true],
    ["box-shadow: inset 3px 0 0 var(--c)", true],
    ["box-shadow: 0 1px 2px #0002, inset 4px 0 0 0 blue", true],
    ["border-left: 1px solid var(--line)", false],
    ["border-left: 0", false],
    ["box-shadow: inset 1px 0 0 var(--line)", false],
    ["box-shadow: inset 0 0 0 1px var(--c)", false]
  ])("%s → %s", (declaration, bar) => {
    expect(isLeftBar(declaration)).toBe(bar);
  });
});

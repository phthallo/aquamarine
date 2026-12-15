import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";

export const repoRoot = resolve(__dirname, "../../..") + "/";

export function cssFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".css")).map((f) => join(dir, f));
}

// Each declaration with the selectors of the rules it sits in.
export function declarations(css: string): { selector: string; declaration: string }[] {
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

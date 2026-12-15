// @vitest-environment node
// esbuild refuses to run under the jsdom environment, so each case gets a
// jsdom window of its own.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
// @ts-expect-error jsdom has no type declarations here (no @types/jsdom).
import { JSDOM, ResourceLoader } from "jsdom";
import { transformWithEsbuild } from "vite";
import { describe, expect, it } from "vitest";

const source = readFileSync(resolve(__dirname, "../public/browser_check.js"), "utf8");

type Features = { colorMix: boolean; has: boolean; registerProperty: boolean };
const ALL: Features = { colorMix: true, has: true, registerProperty: true };

function run(ua: string, features: Features | null) {
  const dom = new JSDOM('<!doctype html><body><div id="app"><p>app</p></div></body>', { resources: new ResourceLoader({ userAgent: ua }), runScripts: "outside-only" });
  const win = dom.window as unknown as { CSS?: unknown; stop: () => void; eval: (code: string) => void; document: Document };
  win.CSS = features ? {
    supports: (a: string, b?: string) =>
      (a === "color" && !!b?.startsWith("color-mix(") && features.colorMix) || (a === "selector(:has(a))" && features.has),
    ...(features.registerProperty && { registerProperty: () => {} })
  } : undefined;
  let stopped = false;
  win.stop = () => { stopped = true; };
  win.eval(source);
  return { text: win.document.getElementById("app")!.textContent ?? "", stopped };
}

describe("browser_check.js", () => {
  it.each([
    ["Chrome 111", "Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/111.0.5563.116 Mobile Safari/537.36"],
    ["current Chrome", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"],
    ["current Firefox", "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0"],
    ["current Safari", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15"]
  ])("leaves the app alone on %s", (_name, ua) => {
    expect(run(ua, ALL)).toEqual({ text: "app", stopped: false });
  });

  it.each([
    ["an Android 11 WebView", "Mozilla/5.0 (Linux; Android 11; SN100 Build/RQ3A.211001.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/90.0.4430.210 Mobile Safari/537.36", { colorMix: false, has: false, registerProperty: true }, "Chrome 90", ["color-mix(): no", "selector(:has(a)): no", "CSS.registerProperty: yes"]],
    ["Chrome 110", "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110.0.0.0 Safari/537.36", { colorMix: false, has: true, registerProperty: true }, "Chrome 110", ["color-mix(): no"]],
    ["Firefox 115", "Mozilla/5.0 (X11; Linux x86_64; rv:115.0) Gecko/20100101 Firefox/115.0", { colorMix: true, has: false, registerProperty: false }, "Firefox 115", ["CSS.registerProperty: no"]],
    ["Safari 16.3", "Mozilla/5.0 (iPhone; CPU iPhone OS 16_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.3 Mobile/15E148 Safari/604.1", { colorMix: true, has: true, registerProperty: false }, "Safari 16.3", ["CSS.registerProperty: no"]]
  ] as const)("replaces the app on %s and stops loading", (_name, ua, features, current, lines) => {
    const { text, stopped } = run(ua, features);
    expect(text).toMatch(/^This browser is too old for Aquamarine\./);
    expect(text).toContain(`It needs Chrome 111, Safari 16.4 or Firefox 128, or newer; this one is ${current}.`);
    expect(text).toContain(ua);
    for (const line of lines) expect(text).toContain(line);
    expect(stopped).toBe(true);
  });

  it("names no browser it can't tell, and copes with no CSS object", () => {
    const { text, stopped } = run("SomeReader/1.0", null);
    expect(text).toContain("It needs Chrome 111, Safari 16.4 or Firefox 128, or newer.");
    expect(text).toContain("color-mix(): no");
    expect(stopped).toBe(true);
  });

  // The browsers it is for can't parse newer syntax. A file that is already
  // ES5 comes out of an ES5 build unchanged; newer syntax is either lowered
  // (so the output differs) or refused.
  it("is plain ES5", async () => {
    const es5 = await transformWithEsbuild(source, "browser_check.js", { target: "es5" });
    const next = await transformWithEsbuild(source, "browser_check.js", { target: "esnext" });
    expect(es5.code).toBe(next.code);
  });
});

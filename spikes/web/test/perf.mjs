// First-paint timing: N fresh headless Firefox launches (empty profile, no
// cache), each loading /app/ once. Prints per-run marks and the median.
// Usage: node perf.mjs <puppeteer-core dir> [runs]
import { createRequire } from "node:module";
const [pptrDir, runs = "5"] = process.argv.slice(2);
const puppeteer = createRequire(pptrDir + "/")("puppeteer-core");

const rows = [];
for (let i = 0; i < Number(runs); i++) {
  const browser = await puppeteer.launch({ browser: "firefox", executablePath: "/usr/bin/firefox", headless: true });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 480, height: 640 });
    await page.goto("http://127.0.0.1:8765/app/");
    await page.waitForFunction(() => performance.getEntriesByName("slint-first-frame").length > 0, { timeout: 30000 });
    const r = await page.evaluate(() => {
      const m = (n) => Math.round(performance.getEntriesByName(n)[0]?.startTime);
      const wasm = performance.getEntriesByType("resource").find((e) => e.name.endsWith(".wasm"));
      const nav = performance.getEntriesByType("navigation")[0];
      return {
        htmlDone: Math.round(nav.responseEnd), boot: m("boot"),
        wasmFetched: Math.round(wasm.responseEnd), wasmStart: m("wasm-start"),
        uiCreated: m("ui-created"), run: m("run"), firstFrame: m("slint-first-frame"),
      };
    });
    rows.push(r);
    console.log(JSON.stringify(r));
  } finally {
    await browser.close();
  }
}
const med = (k) => rows.map((r) => r[k]).sort((a, b) => a - b)[Math.floor(rows.length / 2)];
console.log("median", JSON.stringify(Object.fromEntries(Object.keys(rows[0]).map((k) => [k, med(k)]))));

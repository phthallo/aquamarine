// Measures how much Settings moves while it loads and while someone adds
// something. Runs against script/drive-server, with the session
// `drive.mjs seed` made.
//
//   node script/settings-shift.mjs [--size 1440x900]
//
// For each section and subpage it reports:
//   load   the layout-shift score (CLS) from opening it until it settles;
//   open   rows that moved when its first "Add …" button or field was used;
//   error  rows that moved when that add was sent empty or wrong;
// A row counts as moved when its top changed by more than a pixel. Rows
// below the add row may move as the form under it grows; rows above it and
// the add row itself must not. Exits 1 when any of those moved.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
const state = join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "aquamarine-drive");
const sessionFile = join(state, "session.json");
if (!existsSync(sessionFile)) {
  console.error("settings-shift: no session: run `node script/drive.mjs seed` with script/drive-server running");
  process.exit(1);
}
const session = JSON.parse(readFileSync(sessionFile, "utf8"));
const args = process.argv.slice(2);
const [width, height] = (args.includes("--size") ? args[args.indexOf("--size") + 1] : "1440x900").split("x").map(Number);

const ROUTES = [
  "general", "appearance", "appearance/saved-themes", "workday", "behaviour",
  "models-and-tools/models", "models-and-tools/web-search", "models-and-tools/mcp-servers", "models-and-tools/search-answers",
  "workflows", "history", "workspace", "tags", "integrations", "integrations/webhooks", "integrations/slack", "integrations/linear", "extensions", "data",
  "sign-in-and-devices", "sign-in-and-devices/mcp-clients", "encryption", "about", "about/diagnostics"
];

// In the page: the top of every visible row in the section, keyed by its
// position in the document, plus the top of `mark`.
function tops(markSelector) {
  const panel = document.querySelector(".settings-panel");
  const rows = [...(panel?.querySelectorAll(".row, li, tr") ?? [])].filter((r) => r.getBoundingClientRect().height > 0);
  const mark = markSelector ? document.querySelector(markSelector) : null;
  return {
    rows: rows.map((r, i) => ({ i, key: `${r.tagName}.${r.className}|${(r.textContent || "").trim().slice(0, 30)}`, top: Math.round(r.getBoundingClientRect().top) })),
    mark: mark ? Math.round(mark.getBoundingClientRect().top) : null
  };
}

function moved(before, after, markTop) {
  const now = new Map(after.rows.map((r) => [r.key, r.top]));
  const out = [];
  for (const r of before.rows) {
    if (!now.has(r.key)) continue;
    if (markTop != null && r.top > markTop + 1) continue;
    if (Math.abs(now.get(r.key) - r.top) > 1) out.push(`${r.key.split("|")[1] || r.key} ${r.top}→${now.get(r.key)}`);
  }
  return out;
}

const { createServer } = await import("vite");
const vite = await createServer({ root: app, logLevel: "error", server: { port: Number(process.env.AQUAMARINE_DRIVE_VITE_PORT) || 0, host: "127.0.0.1" } });
await vite.listen();
const url = vite.resolvedUrls.local[0];
const { chromium } = await import("playwright-core");
const browser = await chromium.launch({ headless: true });
let bad = 0;
try {
  const context = await browser.newContext({ viewport: { width, height } });
  // The live stream would keep networkidle from ever arriving.
  await context.route("**/api/v1/live", (route) => route.abort());
  await context.addInitScript((s) => {
    try {
      localStorage.setItem("server", s.server);
      localStorage.setItem("token", s.token);
      localStorage.setItem("account", s.account);
    } catch { /* a sandboxed frame */ }
    // Layout shifts from the moment the page starts, without recent input.
    window.__shift = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (!e.hadRecentInput) window.__shift += e.value;
    }).observe({ type: "layout-shift", buffered: true });
  }, session);
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log(`page error: ${e.message}`));
  for (const route of ROUTES) {
    await page.goto(`${url}#/today`);
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => { window.__shift = 0; });
    await page.evaluate((r) => { location.hash = `#/settings/${r}`; }, route);
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(800);
    const load = await page.evaluate(() => window.__shift);
    const line = [`${route.padEnd(36)}`, `load ${load.toFixed(3)}`];

    // The add: an inline add row, or the first "Add …" button that opens a form.
    const addRow = page.locator(".settings-panel form.add-row").first();
    const addButton = page.locator(".settings-panel .row.add button").filter({ hasText: /^Add\b/ }).first();
    let mark = null;
    if (await addRow.count()) mark = ".settings-panel form.add-row";
    else if (await addButton.count()) mark = ".settings-panel .row.add";
    if (mark) {
      const before = await page.evaluate(tops, mark);
      if (!(await addRow.count())) await addButton.click();
      await page.waitForTimeout(300);
      const opened = await page.evaluate(tops, null);
      const openMoves = moved(before, opened, before.mark);
      // Sent with a value the server or the form refuses.
      const field = page.locator(".settings-panel form input:not([type=hidden]):not([type=checkbox]):not([type=radio])").last();
      if (await field.count()) {
        await field.fill("x");
        await field.press("Enter");
        await page.waitForTimeout(600);
      }
      const errored = await page.evaluate(tops, null);
      const errorMoves = moved(opened, errored, before.mark);
      line.push(`open ${openMoves.length}`, `error ${errorMoves.length}`);
      if (openMoves.length || errorMoves.length) line.push(`moved: ${[...openMoves, ...errorMoves].slice(0, 4).join("; ")}`);
      bad += openMoves.length + errorMoves.length;
    }
    console.log(line.join(" | "));
  }
  await context.close();
} finally {
  await browser.close();
  await vite.close();
}
console.log(bad ? `${bad} rows moved` : "no rows moved");
process.exit(bad ? 1 : 0);

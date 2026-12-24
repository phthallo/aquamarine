// Puts each pane widget in tiles of several sizes, in each theme that brings
// its own CSS, and reports how much of the tile is left empty and whether
// anything runs past its right edge. Runs against script/drive-server.
//
//   node script/widget-sweep.mjs seed
//   node script/widget-sweep.mjs fill [--worst]
//   node script/widget-sweep.mjs screens [--only <route regex>] [--eink]
//   node script/widget-sweep.mjs insets
//   node script/widget-sweep.mjs [--themes a,b] [--kinds a,b] [--sizes a,b] [--shots dir] [--eink]
//
// seed makes a workspace of its own through `drive.mjs seed`, kept apart
// from drive.mjs's session because the sweep rewrites the member's `layout`,
// `theme` and `theme_style` preferences. fill adds tasks, events, notes and
// a project, with a busy day, so the widgets are measured with something in
// them; without it they are measured empty.
//
// Each row: theme, size, widget, tile class, the share of the tile empty
// under the content ("below"), the largest gap between two lines of content
// ("gap"), "scrolls", and "CLIPPED" with what overflows sideways. A widget
// whose rows sit at the top of a tall tile shows a large "below"; one whose
// rows drift apart shows a large "gap".
//
// Both modes also fail on any box that scrolls sideways (overflow-x auto or
// scroll, scrollWidth past clientWidth), outside SIDE_SCROLL_ALLOWED.
// screens visits every screen, Settings section and subpage and extension
// tab, at 1440 wide and at 390 wide with touch; with --eink, in the e-ink
// look (eink.ts) at the Nomad's 749 × 998 (script/eink/nomad.mjs) and the
// Manta's 960 × 1280 with touch and at 1396 × 468
// without. It also fails when the line under the sidebar's header row and
// the tab strip's bottom line are at different heights. The tile sweep
// takes --eink too.
//
// --kinds also takes `screen:<route>` for any screen in a tile, such as
// `screen:ext/recipes`, and an extension widget's `ext:<id>:<kind>`.
// Extensions are installed per device, so these need a workspace where
// they are turned on, which installs them in each new browser.
// insets compares each extension tab's content inset with a built-in
// page's (see insets()).
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NOMAD } from "./eink/nomad.mjs";

const app = fileURLToPath(new URL("..", import.meta.url));
// drive.mjs keeps its session under $XDG_STATE_HOME/aquamarine-drive; the
// sweep points it at a folder of its own, so it is told drive-server's
// database, which drive-server names in its own state folder.
const driveState = join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "aquamarine-drive");
const stateHome = join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "aquamarine-widget-sweep");
const sessionFile = join(stateHome, "aquamarine-drive", "session.json");
const databaseFile = join(driveState, "database");
if (!process.env.AQUAMARINE_DRIVE_DATABASE && !existsSync(databaseFile)) {
  console.error(`widget-sweep: ${databaseFile} is missing: start script/drive-server with the same XDG_STATE_HOME`);
  process.exit(1);
}
const database = process.env.AQUAMARINE_DRIVE_DATABASE || readFileSync(databaseFile, "utf8").trim();
const args = process.argv.slice(2);
if (args[0] === "seed") {
  execFileSync(process.execPath, [join(app, "script/drive.mjs"), "seed"], { stdio: "inherit", env: { ...process.env, XDG_STATE_HOME: stateHome, AQUAMARINE_DRIVE_DATABASE: database } });
  process.exit(0);
}
if (!existsSync(sessionFile)) {
  console.error("widget-sweep: no session: run `node script/widget-sweep.mjs seed` with script/drive-server running");
  process.exit(1);
}
const session = JSON.parse(readFileSync(sessionFile, "utf8"));

// Under Keys only TUI and Retro bring CSS of their own (theme_styles.ts).
const THEMES = ["default", "tui", "retro"];
// "today" and "calendar-screen" are those screens in a tile, as screen widgets.
const KINDS = ["week", "calendar", "counts", "week-report", "tasks", "recent", "projects", "tags", "toc", "links", "note", "task", "routine", "today", "calendar-screen", "ai-chat"];
// Tiles side by side beside a main view: `per` of them take what `main` leaves.
const SIZES = {
  tall: { viewport: { width: 1500, height: 900 }, per: 3, main: 0.25 },
  short: { viewport: { width: 1500, height: 560 }, per: 3, main: 0.25 },
  medium: { viewport: { width: 1600, height: 900 }, per: 2, main: 0.3 },
  full: { viewport: { width: 1600, height: 900 }, per: 1, main: 0.15 },
  narrow: { viewport: { width: 1500, height: 400 }, per: 5, main: 0.2 },
  tiny: { viewport: { width: 1500, height: 330 }, per: 7, main: 0.2 }
};

async function post(path, body) {
  const r = await fetch(`${session.server}/api/v1${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${session.token}`, "X-Aquamarine-Account": session.account },
    body: JSON.stringify(body)
  });
  if (!r.ok) throw new Error(`POST ${path}: ${r.status} ${await r.text()}`);
  return r.json();
}

async function fill() {
  const day = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const project = await post("/projects", { name: "Kitchen renovation" });
  const tasks = [
    [0, "Call the plumber back about the quote"], [0, "Pick up tiles"], [0, "Pay electricity bill"],
    [0, "Email Sam the floor plan with the corrected measurements for the island bench"],
    [2, "Dentist"], [4, "Groceries"], [4, "Laundry"], [4, "Water the plants"], [4, "Book flights"], [4, "Return library books"],
    [6, "Bake bread"], [-2, "Overdue invoice"]
  ];
  for (const [n, title] of tasks) await post("/tasks", { title, due_on: day(n), ...(title === "Pick up tiles" ? { project_id: project.id } : {}) });
  await post("/tasks", { title: "Sort the garage", project_id: project.id });
  await post("/calendar_events", { title: "Standup", starts_at: `${day(0)}T09:00:00Z`, ends_at: `${day(0)}T09:15:00Z` });
  for (const title of ["Conference", "Holiday", "Birthday"]) await post("/calendar_events", { title, all_day: true, starts_at: `${day(1)}T00:00:00Z`, ends_at: `${day(2)}T00:00:00Z` });
  for (const [title, body] of [
    ["Renovation plan", "# Renovation plan\n\n## Budget\n\nAbout 20k. #home\n\n## Trades\n\nSee [[Plumber notes]].\n\n## Timeline\n\nStart in March. #planning"],
    ["Plumber notes", "Quote came in high. #home #money"],
    ["Reading list", "- Piranesi #books\n- The Dispossessed #books"]
  ]) await post("/pages", { title, body, kind: "page" });
  await post("/routines", {
    name: "Morning", icon: "☀️",
    steps_attributes: [["Make the bed", 120], ["Stretch and do the physio exercises for the left knee", 600], ["Coffee", 300], ["Review today's plan", 300]]
      .map(([name, estimated_seconds], position) => ({ name, estimated_seconds, position }))
  });
  console.log("filled the workspace");
}

// Records at the limits the server allows: titles with no spaces, one letter,
// Arabic, Hebrew, Japanese, Chinese and emoji, 40 tasks and 15 overlapping
// events today, a 40-character tag (the longest a tag can be) and a 3,000-word
// note. People is not installed here, so its blank name is tested in vitest.
const LONG = "Supercalifragilisticexpialidocious".repeat(6).slice(0, 200);
const RTL_NOTE = "ملاحظات السباك";
async function fillWorst() {
  const today = new Date().toISOString().slice(0, 10);
  const tag = "a-very-long-tag-name-that-keeps-going-an";
  const project = await post("/projects", { name: LONG.slice(0, 80) });
  const titles = [LONG, "x", "اتصل بالسباك بخصوص عرض السعر قبل يوم الخميس", "להתקשר לאינסטלטור לגבי הצעת המחיר לפני יום חמישי", "水道屋さんに見積もりの件で木曜日までに電話する", "给水管工打电话询问周四之前的报价", "🔧🚰📞💸🗓️✅🎉🔥🙃👩‍👩‍👧‍👦"];
  for (let i = 0; i < 40; i++) await post("/tasks", { title: titles[i] ?? `Due today ${i + 1}`, due_on: today, ...(i === 0 ? { project_id: project.id } : {}), ...(i % 7 === 0 ? { tags: [tag] } : {}) });
  const events = [LONG, "اجتماع الفريق الأسبوعي", "ישיבת צוות שבועית", "週次チームミーティング", "🎉"];
  for (let i = 0; i < 15; i++) {
    const at = (h, m) => `${today}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`;
    await post("/calendar_events", { title: events[i] ?? `Overlap ${i + 1}`, starts_at: at(9 + Math.floor(i / 3), (i % 3) * 20), ends_at: at(11 + Math.floor(i / 3), 0) });
  }
  const words = Array.from({ length: 3000 }, (_, i) => ["plumber", "quote", "tiles", "kitchen", "bench", "island", "measurement", "budget", "timeline", "electrician"][i % 10]);
  const paragraphs = Array.from({ length: 25 }, (_, i) => `${words.slice(i * 120, i * 120 + 120).join(" ")}.`);
  for (const [title, body] of [[LONG, `Body #${tag}`], ["z", "One letter."], [RTL_NOTE, "جاء عرض السعر مرتفعًا."], ["הערות על השיפוץ", "הצעת המחיר הגיעה גבוהה."], ["📝🏠🔨", "Emoji title."], ["Three thousand words", paragraphs.join("\n\n")]]) {
    await post("/pages", { title, body, kind: "page" });
  }
  console.log("filled the workspace with worst-case records");
}

// Runs in the page: text that runs out of its box, controls cut off, a page
// that scrolls sideways, Arabic or Hebrew text cut at its start, and a note
// paragraph in Arabic or Hebrew that isn't on the right.
function screenFaults() {
  const RTL = /^[^\p{L}]*[֐-ࣿ]/u;
  const out = new Set();
  const where = (el) => { const p = []; for (let e = el; e && e !== document.body && p.length < 3; e = e.parentElement) p.unshift(e.tagName.toLowerCase() + (typeof e.className === "string" && e.className ? "." + e.className.trim().split(/\s+/)[0] : "")); return p.join(" > "); };
  const clipper = (el) => { for (let e = el.parentElement; e; e = e.parentElement) if (/(hidden|clip|auto|scroll)/.test(getComputedStyle(e).overflowX)) return e; return null; };
  if (document.documentElement.scrollWidth > innerWidth + 1) out.add(`page scrolls sideways by ${document.documentElement.scrollWidth - innerWidth}px`);
  for (const el of document.querySelectorAll("body *")) {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    // A heading kept only for screen readers sits in a 1px box.
    if (!r.width || !r.height || s.visibility === "hidden" || el.closest("[aria-hidden='true'], .sr-only") || (el.parentElement?.getBoundingClientRect().width ?? 2) <= 1) continue;
    const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim();
    const box = clipper(el);
    const scrolls = box && /(auto|scroll)/.test(getComputedStyle(box).overflowX);
    // Inside a box that ends in an ellipsis, running on past it is the point.
    if (text && box && !scrolls && s.overflowX === "visible" && getComputedStyle(box).textOverflow !== "ellipsis") {
      const b = box.getBoundingClientRect();
      if (r.right > b.right + 2 || r.left < b.left - 2) out.add(`text runs out of its box: ${where(el)} "${text.slice(0, 24)}"`);
    }
    // A word too long to wrap spills over whatever sits beside its box. The
    // text itself is measured too: scrollWidth also counts a positioned
    // ::before, such as a touch screen's 44px hit area.
    const textWidth = () => { const range = document.createRange(); range.selectNodeContents(el); return range.getBoundingClientRect().width + parseFloat(s.paddingLeft) + parseFloat(s.paddingRight); };
    if (text && s.overflowX === "visible" && el.scrollWidth > el.clientWidth + 2 && el.clientWidth && textWidth() > el.clientWidth + 2) out.add(`text wider than its box: ${where(el)} "${text.slice(0, 24)}"`);
    if (el.matches("button, a[href], input") && box && !scrolls) {
      const b = box.getBoundingClientRect();
      if (r.right > Math.min(b.right, innerWidth) + 1) out.add(`control cut off: ${where(el)} "${(el.getAttribute("aria-label") || el.textContent).trim().slice(0, 24)}"`);
    }
    if (RTL.test(text) && el.scrollWidth > el.clientWidth + 1 && s.unicodeBidi !== "plaintext" && s.direction !== "rtl") out.add(`Arabic or Hebrew cut at its start: ${where(el)} "${text.slice(0, 24)}"`);
  }
  // Overlapping events share a week column; past 3 the rest go in a "+N" chip.
  for (const b of document.querySelectorAll(".week .col .block")) {
    const w = b.getBoundingClientRect().width;
    if (w && w < 47) out.add(`week block ${Math.round(w)}px wide: "${b.textContent.trim().slice(0, 24)}"`);
  }
  // The line under the Notes panel's action row meets the tab strip's bottom line.
  const strip = document.querySelector("main .workspace .tabs");
  const actions = document.querySelector(".side-panel .note-actions");
  if (strip?.offsetHeight && actions) {
    const y = actions.getBoundingClientRect().bottom;
    const bottom = strip.getBoundingClientRect().bottom;
    if (Math.abs(y - bottom) > 0.5) out.add(`Notes panel action line at ${y.toFixed(1)}px, tab strip line at ${bottom.toFixed(1)}px`);
  }
  for (const p of document.querySelectorAll(".ProseMirror > p")) {
    if (!RTL.test(p.textContent)) continue;
    const range = document.createRange();
    range.selectNodeContents(p);
    if (p.getBoundingClientRect().right - range.getBoundingClientRect().right > 2) out.add(`Arabic or Hebrew paragraph not on the right: "${p.textContent.slice(0, 24)}"`);
  }
  return [...out];
}

// Kept in step with SETTINGS_GROUPS and SUBPAGES in src/screens, like
// divider-check.mjs's list.
const SETTINGS_SECTIONS = {
  general: [], appearance: ["colours", "saved-themes", "custom-css"], workday: [],
  behaviour: [], "models-and-tools": ["models", "decision-model", "web-search", "mcp-servers", "search-answers"], history: [],
  workspace: [], tags: [], integrations: ["webhooks", "slack", "google_calendar", "todoist", "linear", "notion", "atlassian"], extensions: [], data: [],
  "sign-in-and-devices": ["mcp-clients"], encryption: [], about: ["diagnostics"]
};

// Runs in the page: boxes that scroll sideways. Content should wrap or
// shrink to its box; only these may scroll:
const SIDE_SCROLL_ALLOWED = [
  // Code keeps its lines as written.
  ".prose pre", ".cm-scroller",
  // A table wider than the note or record, in its own scroll box.
  ".prose table", ".table-scroll", ".ext-table",
  // Tab strips: open tabs past the width scroll, like a browser's.
  ".workspace .tabs .tab-list", ".leaf-head .wtabs",
  // Tiles past two lines on a touch phone take one that scrolls.
  '.tab-row[data-one-line] > [role="tablist"]'
];
function sideScrolls(allowed) {
  const out = new Set();
  const where = (el) => { const p = []; for (let e = el; e && e !== document.body && p.length < 3; e = e.parentElement) p.unshift(e.tagName.toLowerCase() + (typeof e.className === "string" && e.className ? "." + e.className.trim().split(/\s+/)[0] : "")); return p.join(" > "); };
  for (const el of document.querySelectorAll("body *")) {
    if (el.scrollWidth <= el.clientWidth + 1 || !el.clientWidth) continue;
    if (!/(auto|scroll)/.test(getComputedStyle(el).overflowX)) continue;
    if (allowed.some((a) => el.matches(a))) continue;
    out.add(`scrolls sideways by ${el.scrollWidth - el.clientWidth}px: ${where(el)}`);
  }
  return [...out];
}

// Extension tabs, from the sidebar's links and the tabs of Collections.
async function sidebarExtensionTabs(browser, url) {
  const probe = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await probe.addInitScript((s) => { localStorage.setItem("server", s.server); localStorage.setItem("token", s.token); localStorage.setItem("account", s.account); }, session);
  await probe.goto(`${url}#/collections`, { timeout: 120000 });
  await probe.locator("div.side").first().waitFor({ timeout: 60000 }).catch(() => {});
  await probe.waitForTimeout(3000);
  const tabs = await probe.locator("nav[aria-labelledby='side-extensions'] a[href*='#/ext/'], [role=tab][data-tab^='ext/']").evaluateAll((els) => [...new Set(els.map((el) => el.dataset.tab ?? el.getAttribute("href").replace(/^.*#\//, "")))]);
  await probe.close();
  return tabs;
}

// Each extension tab's content against a built-in page's, at a desktop, a
// narrower and a phone size: the same left and top inset from the pane edge
// and the same width as Calendar (a .page.wide screen): every tab fills the
// pane. Exits 1 on a difference, or when the workspace has no extension tab
// to check.
async function insets() {
  // The tile sweep leaves its last layout: the main view needs the window.
  setPrefs({ layout: null });
  const { createServer } = await import("vite");
  const vite = await createServer({ root: app, logLevel: "error", server: { port: Number(process.env.SWEEP_VITE_PORT) || 0, strictPort: false, host: "127.0.0.1" } });
  await vite.listen();
  const url = vite.resolvedUrls.local[0];
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true });
  let faults = 0;
  try {
    const tabs = await sidebarExtensionTabs(browser, url);
    if (!tabs.length) {
      console.log("insets: the workspace has no extension tabs; install one in this browser's workspace first");
      faults++;
    }
    for (const viewport of [{ width: 1440, height: 900 }, { width: 1080, height: 800 }, { width: 390, height: 844 }]) {
      const phone = viewport.width < 768;
      const context = await browser.newContext({ viewport, ...(phone && { hasTouch: true, isMobile: true }) });
      // The live stream would keep networkidle from ever arriving.
      await context.route("**/api/v1/live", (route) => route.abort());
      await context.addInitScript((s) => { try { localStorage.setItem("server", s.server); localStorage.setItem("token", s.token); localStorage.setItem("account", s.account); } catch { /* a sandboxed frame */ } }, session);
      const page = await context.newPage();
      const open = async (route) => {
        await page.goto(`${url}#/${route}`, { timeout: 120000 });
        await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
        await page.waitForTimeout(1500);
      };
      const builtIn = async (route) => {
        await open(route);
        return page.evaluate(() => {
          const pane = document.querySelector(".main").getBoundingClientRect();
          const p = document.querySelector(".main > .page");
          const h = p.querySelector(":scope > header").getBoundingClientRect();
          return { left: h.left - pane.left, top: h.top - pane.top, width: h.width, wide: p.classList.contains("wide") };
        });
      };
      const want = await builtIn("calendar");
      if (!want.wide) { console.log(`${viewport.width}: Calendar changed width class; pick another reference page`); faults++; }
      for (const tab of tabs) {
        await open(tab);
        const pane = await page.evaluate(() => document.querySelector(".main").getBoundingClientRect().toJSON());
        const handle = await page.$(".main .page iframe");
        const frame = await handle?.contentFrame();
        const at = await handle?.boundingBox();
        const box = frame && await frame.evaluate(() => document.querySelector(".ext-html")?.getBoundingClientRect().toJSON()).catch(() => null);
        if (!box || !at) { console.log(`${viewport.width} ${tab}: no extension frame`); faults++; continue; }
        const got = { left: box.left + at.x - pane.left, top: box.top + at.y - pane.top, width: box.width };
        const off = ["left", "top", "width"].filter((k) => Math.abs(got[k] - want[k]) > 1);
        const show = (b) => `left ${Math.round(b.left)} top ${Math.round(b.top)} width ${Math.round(b.width)}`;
        if (off.length) faults++;
        console.log(`${viewport.width} ${tab}: ${off.length ? `${show(got)}, Calendar has ${show(want)}` : `ok, ${show(got)}`}`);
      }
      await context.close();
    }
  } finally {
    await browser.close();
    await vite.close();
  }
  if (faults) process.exit(1);
}

// Each screen at a desktop and a phone size, after `fill --worst`. Prints
// every fault, and exits 1 when there is one.
async function screens() {
  const { createServer } = await import("vite");
  const vite = await createServer({ root: app, logLevel: "error", server: { port: Number(process.env.SWEEP_VITE_PORT) || 0, strictPort: false, host: "127.0.0.1" } });
  await vite.listen();
  const url = vite.resolvedUrls.local[0];
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true });
  const pages = await get("/pages");
  const note = (title) => pages.find((p) => p.title === title)?.id;
  const only = args.includes("--only") ? new RegExp(args[args.indexOf("--only") + 1]) : null;
  const extensionTabs = await sidebarExtensionTabs(browser, url);
  const routes = [
    "today", "tasks", "calendar", "pages", "routines", `search/${encodeURIComponent("e")}`,
    `page/${note(RTL_NOTE)}`, `page/${note("Three thousand words")}`, `page/${note(LONG)}`,
    ...Object.entries(SETTINGS_SECTIONS).flatMap(([section, subs]) => [`settings/${section}`, ...subs.map((sub) => `settings/${section}/${sub}`)]),
    ...extensionTabs
  ];
  let faults = 0;
  try {
    // The phone has touch, so the 44px touch sizes are measured too.
    // --eink: the e-ink look at the Supernote Nomad's and Manta's sizes, both
    // touch, and in a short desktop window with a mouse.
    const eink = args.includes("--eink");
    const viewports = eink
      ? [{ width: NOMAD.width, height: NOMAD.height, dpr: NOMAD.deviceScaleFactor }, { width: 960, height: 1280 }, { width: 1396, height: 468, desktop: true }]
      : [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
    for (const { desktop, dpr, ...viewport } of viewports) {
      const phone = (eink && !desktop) || viewport.width < 768;
      const context = await browser.newContext({ viewport, ...(dpr && { deviceScaleFactor: dpr }), ...(phone && { hasTouch: true, isMobile: true }) });
      await context.route("**/api/v1/live", (route) => route.abort());
      if (eink) await context.addInitScript(() => { try { localStorage.setItem("aquamarine.eink-look", "eink"); localStorage.setItem("aquamarine.motion", "off"); } catch { /* a sandboxed frame */ } });
      for (const route of routes.filter((r) => !only || only.test(r))) {
        const page = await context.newPage();
        await page.addInitScript((s) => { localStorage.setItem("server", s.server); localStorage.setItem("token", s.token); localStorage.setItem("account", s.account); }, session);
        const loaded = await page.goto(`${url}#/${route}`, { timeout: 120000 }).then(() => true, () => false);
        if (!loaded) {
          faults++;
          console.log(`${viewport.width}x${viewport.height} ${route.slice(0, 40)}: did not load`);
          await page.close();
          continue;
        }
        // Some screens keep a request open, so the wait gives up quietly.
        await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
        await page.waitForTimeout(1500);
        const found = await page.evaluate(screenFaults);
        // Extension views draw in frames of their own.
        for (const frame of page.frames()) found.push(...await frame.evaluate(sideScrolls, SIDE_SCROLL_ALLOWED).catch(() => []));
        faults += found.length;
        console.log(`${viewport.width}x${viewport.height} ${route.slice(0, 40)}: ${found.length ? found.join("\n  ") : "ok"}`);
        await page.close();
      }
      await context.close();
    }
  } finally {
    await browser.close();
    await vite.close();
  }
  if (faults) process.exit(1);
}

function setPrefs(prefs) {
  const json = JSON.stringify(prefs).replaceAll("'", "''");
  execFileSync("podman", ["exec", "-i", "aquamarine-pg", "psql", "-U", "aquamarine", "-d", database, "-v", "ON_ERROR_STOP=1", "-tA"], {
    input: `UPDATE memberships SET preferences = COALESCE(preferences, '{}'::jsonb) || '${json}'::jsonb WHERE account_id = '${session.account}';`,
    encoding: "utf8"
  });
}

async function get(path) {
  const r = await fetch(`${session.server}/api/v1${path}`, { headers: { Accept: "application/json", Authorization: `Bearer ${session.token}`, "X-Aquamarine-Account": session.account } });
  if (!r.ok) throw new Error(`GET ${path}: ${r.status}`);
  return r.json();
}

// The note, task and routine widgets each show one record: the one with the
// longest title, so long text is in the sweep. The main view opens that
// note, so Table of contents and Links have one. A workspace without a
// record shows the widget's "deleted" line.
async function records() {
  const longest = (list) => list.reduce((a, b) => (String(b.title || b.name || "").length > String(a?.title || a?.name || "").length ? b : a), null);
  const [pages, tasks, routines] = await Promise.all([get("/pages"), get("/tasks"), get("/routines")]);
  return {
    note: { page_id: longest(pages)?.id },
    task: { task_id: longest(tasks)?.id },
    routine: { routine_id: longest(routines)?.id },
    today: { kind: "screen", route: "today" },
    "calendar-screen": { kind: "screen", route: "calendar" }
  };
}

// Each tile keeps its share when a group has fewer widgets than `per`; the
// main view takes what is left.
function layout(kinds, size, picked) {
  // `kind@{json}` adds that config, for a widget's view settings, such as
  // tasks@{"detailed":true,"view":"kanban"}.
  const widget = (given) => {
    const [kind, json] = given.split(/@(.*)/s);
    const extra = json ? JSON.parse(json) : {};
    return kind.startsWith("screen:") ? { kind: "screen", route: kind.slice(7), ...extra } : { kind, ...picked[kind], ...extra };
  };
  const leaves = kinds.map((kind) => ({ type: "leaf", widgets: [widget(kind)], active: 0 }));
  const share = (1 - size.main) / size.per;
  const tab = picked.note.page_id ? `page/${picked.note.page_id}` : "today";
  return { tabs: [{ route: tab }], active: 0, root: { type: "split", dir: "row", children: [{ type: "main" }, ...leaves], sizes: [1 - share * leaves.length, ...leaves.map(() => share)] } };
}

// Runs in the page: one row per widget body.
function measure() {
  return [...document.querySelectorAll("[data-tile] > .widget-body")].map((body) => {
    const box = body.getBoundingClientRect();
    const spans = [];
    const clipped = [];
    for (const el of body.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (!r.height || !r.width || getComputedStyle(el).visibility === "hidden") continue;
      if (r.right > box.right + 1 && !el.closest("[aria-hidden='true']")) clipped.push(el.className || el.tagName);
      if ([...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) || !el.children.length) spans.push([r.top, r.bottom]);
    }
    spans.sort((a, b) => a[0] - b[0]);
    let gap = 0, end = box.top;
    for (const [top, bottom] of spans) { if (top > end) gap = Math.max(gap, top - end); end = Math.max(end, bottom); }
    const below = box.bottom - parseFloat(getComputedStyle(body).paddingBottom) - Math.min(end, box.bottom);
    return {
      tile: body.parentElement.dataset.tile + (body.parentElement.dataset.tileShort != null ? "/short" : ""),
      size: `${Math.round(box.width)}x${Math.round(box.height)}`,
      below: Math.round((100 * below) / box.height),
      gap: Math.round(gap),
      scrolls: body.scrollHeight > body.clientHeight + 1,
      clipped: [...new Set(clipped)].slice(0, 3)
    };
  });
}

async function sweep(args) {
  // Commas inside a kind's {json} do not split the list.
  const opt = (name, all) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1].split(/,(?![^{]*})/) : all; };
  const themes = opt("themes", THEMES), kinds = opt("kinds", KINDS), sizes = opt("sizes", Object.keys(SIZES));
  const shots = opt("shots", [null])[0];
  if (shots) mkdirSync(shots, { recursive: true });
  const eink = args.includes("--eink");

  const { createServer } = await import("vite");
  // Vite reads port 0 as its default (5173); strictPort off moves on when
  // another checkout holds it. SWEEP_VITE_PORT picks another start.
  const vite = await createServer({ root: app, logLevel: "error", server: { port: Number(process.env.SWEEP_VITE_PORT) || 0, strictPort: false, host: "127.0.0.1" } });
  await vite.listen();
  const url = vite.resolvedUrls.local[0];
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true });
  const picked = await records();
  let faults = 0;
  try {
    for (const theme of themes) {
      setPrefs({ theme: "dark", theme_style: theme === "default" ? "" : theme });
      for (const sizeName of sizes) {
        const size = SIZES[sizeName];
        for (let i = 0; i < kinds.length; i += size.per) {
          const group = kinds.slice(i, i + size.per);
          setPrefs({ layout: layout(group, size, picked) });
          // A new page each time: the client keeps the preferences it loaded.
          const page = await browser.newPage({ viewport: size.viewport });
          // The live stream would keep networkidle from ever arriving.
          await page.route("**/api/v1/live", (route) => route.abort());
          page.on("pageerror", (e) => console.log(`page error: ${e.message}`));
          if (eink) await page.addInitScript(() => { try { localStorage.setItem("aquamarine.eink-look", "eink"); localStorage.setItem("aquamarine.motion", "off"); } catch { /* a sandboxed frame */ } });
          await page.addInitScript((s) => {
            try {
              localStorage.setItem("server", s.server);
              localStorage.setItem("token", s.token);
              localStorage.setItem("account", s.account);
            } catch { /* an extension's sandboxed frame */ }
          }, session);
          // No route in the URL: the layout's tab decides what the main view shows.
          await page.goto(url, { timeout: 120000 });
          await page.waitForLoadState("networkidle");
          await page.waitForTimeout(1000);
          if (theme !== "default" && !(await page.evaluate(() => document.adoptedStyleSheets.some((s) => s.cssRules.length)))) console.log(`${theme}: no theme stylesheet applied`);
          const rows = await page.evaluate(measure);
          if (shots) await page.screenshot({ path: join(shots, `${theme}-${sizeName}-${group.join("+").replace(/[^\w:+-]+/g, "_").slice(0, 200)}.png`) });
          group.forEach((kind, j) => {
            const r = rows[j];
            console.log(r
              ? [theme, sizeName, kind.padEnd(11), r.tile.padEnd(13), r.size.padEnd(8), `below ${r.below}%`.padEnd(10), `gap ${r.gap}`.padEnd(8), r.scrolls ? "scrolls" : "", r.clipped.length ? `CLIPPED ${r.clipped.join(", ")}` : ""].join(" | ")
              : `${theme} | ${sizeName} | ${kind} | not shown`);
          });
          const sideways = await page.evaluate(sideScrolls, SIDE_SCROLL_ALLOWED);
          for (const s of sideways) console.log(`${theme} | ${sizeName} | ${group.join("+")} | ${s}`);
          faults += sideways.length;
          await page.close();
        }
      }
    }
  } finally {
    setPrefs({ theme: "dark", theme_style: "" });
    await browser.close();
    await vite.close();
  }
  if (faults) process.exit(1);
}

if (args[0] === "fill") await (args[1] === "--worst" ? fillWorst() : fill());
else if (args[0] === "screens") await screens();
else if (args[0] === "insets") await insets();
else await sweep(args);

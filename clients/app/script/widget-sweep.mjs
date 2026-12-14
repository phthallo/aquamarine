// Puts each pane widget in tiles of several sizes, in each theme that brings
// its own CSS, and reports how much of the tile is left empty and whether
// anything runs past its right edge. Runs against script/drive-server.
//
//   node script/widget-sweep.mjs seed
//   node script/widget-sweep.mjs fill
//   node script/widget-sweep.mjs [--themes a,b] [--kinds a,b] [--sizes a,b] [--shots dir]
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
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
// drive.mjs keeps its session under $XDG_STATE_HOME/aquamarine-drive; the
// sweep points it at a folder of its own.
const stateHome = join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "aquamarine-widget-sweep");
const sessionFile = join(stateHome, "aquamarine-drive", "session.json");
const args = process.argv.slice(2);
if (args[0] === "seed") {
  execFileSync(process.execPath, [join(app, "script/drive.mjs"), "seed"], { stdio: "inherit", env: { ...process.env, XDG_STATE_HOME: stateHome } });
  process.exit(0);
}
if (!existsSync(sessionFile)) {
  console.error("widget-sweep: no session: run `node script/widget-sweep.mjs seed` with script/drive-server running");
  process.exit(1);
}
const session = JSON.parse(readFileSync(sessionFile, "utf8"));

const THEMES = ["default", "spotify", "discord", "tui", "macos", "retro", "claude", "github", "slack"];
const KINDS = ["week", "calendar", "counts", "week-report", "tasks", "recent", "projects", "tags", "toc", "links", "note", "task", "routine"];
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

function setPrefs(prefs) {
  const json = JSON.stringify(prefs).replaceAll("'", "''");
  execFileSync("podman", ["exec", "-i", "aquamarine-pg", "psql", "-U", "aquamarine", "-d", "aquamarine_drive", "-v", "ON_ERROR_STOP=1", "-tA"], {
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
    routine: { routine_id: longest(routines)?.id }
  };
}

// Each tile keeps its share when a group has fewer widgets than `per`; the
// main view takes what is left.
function layout(kinds, size, picked) {
  const leaves = kinds.map((kind) => ({ type: "leaf", widgets: [{ kind, ...picked[kind] }], active: 0 }));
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
  const opt = (name, all) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1].split(",") : all; };
  const themes = opt("themes", THEMES), kinds = opt("kinds", KINDS), sizes = opt("sizes", Object.keys(SIZES));
  const shots = opt("shots", [null])[0];
  if (shots) mkdirSync(shots, { recursive: true });

  const { createServer } = await import("vite");
  // Vite reads port 0 as its default (5173); strictPort off moves on when
  // another checkout holds it. SWEEP_VITE_PORT picks another start.
  const vite = await createServer({ root: app, logLevel: "error", server: { port: Number(process.env.SWEEP_VITE_PORT) || 0, strictPort: false, host: "127.0.0.1" } });
  await vite.listen();
  const url = vite.resolvedUrls.local[0];
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true });
  const picked = await records();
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
          page.on("pageerror", (e) => console.log(`page error: ${e.message}`));
          await page.addInitScript((s) => {
            localStorage.setItem("server", s.server);
            localStorage.setItem("token", s.token);
            localStorage.setItem("account", s.account);
          }, session);
          // No route in the URL: the layout's tab decides what the main view shows.
          await page.goto(url, { timeout: 120000 });
          await page.waitForLoadState("networkidle");
          await page.waitForTimeout(1000);
          if (theme !== "default" && !(await page.evaluate(() => document.adoptedStyleSheets.some((s) => s.cssRules.length)))) console.log(`${theme}: no theme stylesheet applied`);
          const rows = await page.evaluate(measure);
          if (shots) await page.screenshot({ path: join(shots, `${theme}-${sizeName}-${group.join("+")}.png`) });
          group.forEach((kind, j) => {
            const r = rows[j];
            console.log(r
              ? [theme, sizeName, kind.padEnd(11), r.tile.padEnd(13), r.size.padEnd(8), `below ${r.below}%`.padEnd(10), `gap ${r.gap}`.padEnd(8), r.scrolls ? "scrolls" : "", r.clipped.length ? `CLIPPED ${r.clipped.join(", ")}` : ""].join(" | ")
              : `${theme} | ${sizeName} | ${kind} | not shown`);
          });
          await page.close();
        }
      }
    }
  } finally {
    setPrefs({ theme: "dark", theme_style: "" });
    await browser.close();
    await vite.close();
  }
}

if (args[0] === "fill") await fill();
else await sweep(args);

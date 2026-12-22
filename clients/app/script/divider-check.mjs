// Walks every Settings section and subpage, and every extension tab, and
// reports dividers and gaps that break the separator rule:
//
//   - a divider (an hr, or a top or bottom border on its own) that is not
//     between two list rows;
//   - a divider on the first or last child of a group;
//   - two dividers with only non-row content between them;
//   - gaps between sibling Settings groups that differ from the group gap.
//
// Runs against script/drive-server, with the session `drive.mjs seed` made.
//
//   node script/divider-check.mjs [--pages settings,extensions] [--themes light,dark]
//                                 [--sizes 1440x900,390x844] [--shots dir]
//
// Exits 1 when it finds anything, so CI or an agent can run it as a check.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
const state = join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "aquamarine-drive");
const sessionFile = join(state, "session.json");
if (!existsSync(sessionFile)) {
  console.error("divider-check: no session: run `node script/drive.mjs seed` with script/drive-server running");
  process.exit(1);
}
const session = JSON.parse(readFileSync(sessionFile, "utf8"));
const database = process.env.AQUAMARINE_DRIVE_DATABASE || readFileSync(join(state, "database"), "utf8").trim();

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? fallback : args[i + 1].split(",");
};
const pages = opt("pages", ["settings", "extensions"]);
const themes = opt("themes", ["light", "dark"]);
const sizes = opt("sizes", ["1440x900", "390x844"]).map((s) => { const [width, height] = s.split("x").map(Number); return { name: s, width, height }; });
const shotsAt = args.includes("--shots") ? args[args.indexOf("--shots") + 1] : null;
if (shotsAt) mkdirSync(shotsAt, { recursive: true });

// Kept in step with SETTINGS_GROUPS and SUBPAGES in src/screens.
const SECTIONS = {
  general: [], appearance: ["colours", "saved-themes", "custom-css"], workday: [],
  behaviour: [], "models-and-tools": ["models", "decision-model", "web-search", "mcp-servers", "search-answers"], workflows: [], history: [],
  workspace: [], tags: [], integrations: ["webhooks", "slack", "google_calendar", "todoist", "linear", "notion", "atlassian"], extensions: [], data: [],
  "sign-in-and-devices": ["mcp-clients"], encryption: [], about: ["diagnostics"]
};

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

// Runs in the page. `root` is the scrolling content of the screen.
function inspect(rootSelector) {
  const root = document.querySelector(rootSelector);
  if (!root) return { missing: true, problems: [], gaps: [] };
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden"; };
  const isRow = (el) => !!el && visible(el) && (
    /^(LI|TR)$/.test(el.tagName) || el.getAttribute("role") === "row" || el.getAttribute("role") === "listitem"
    || (el.classList.contains("row") && !el.classList.contains("add") && !el.classList.contains("empty") && !el.classList.contains("loading"))
  );
  const name = (el) => {
    const cls = [...el.classList].filter((c) => !/^(hover|focus|active|aria|data|group|peer|text-|bg-|px-|py-|h-|w-|inline|items|justify|gap|rounded|border|font|whitespace|transition|duration|ease|disabled|\[)/.test(c)).slice(0, 3).join(".");
    const text = (el.innerText || "").trim().split("\n")[0].slice(0, 40);
    return `${el.tagName.toLowerCase()}${cls ? "." + cls : ""}${text ? ` "${text}"` : ""}`;
  };
  const prevEl = (el) => { let p = el.previousElementSibling; while (p && !visible(p)) p = p.previousElementSibling; return p; };
  const nextEl = (el) => { let n = el.nextElementSibling; while (n && !visible(n)) n = n.nextElementSibling; return n; };
  const line = (cs, side) => cs[`border${side}Style`] !== "none" && parseFloat(cs[`border${side}Width`]) > 0 && cs[`border${side}Color`] !== "rgba(0, 0, 0, 0)";
  const problems = [];
  const dividers = [];
  for (const el of root.querySelectorAll("*")) {
    if (!visible(el)) continue;
    if (el.closest("table") && el.tagName !== "TABLE") continue;
    if (el.closest('[role="tablist"], nav, [role="dialog"], [role="menu"], [role="listbox"]')) continue;
    const cs = getComputedStyle(el);
    const boxed = line(cs, "Left") || line(cs, "Right");
    const top = el.tagName === "HR" || (!boxed && line(cs, "Top"));
    const bottom = !boxed && line(cs, "Bottom");
    if (!top && !bottom) continue;
    if (top) {
      dividers.push({ el, y: el.getBoundingClientRect().top });
      const before = prevEl(el);
      if (!before) problems.push(`divider above the first child of its parent: ${name(el)}`);
      else if (!(isRow(el) && isRow(before))) problems.push(`divider not between two rows: ${name(before)} | ${name(el)}`);
    }
    if (bottom) {
      dividers.push({ el, y: el.getBoundingClientRect().bottom });
      const after = nextEl(el);
      if (!after) problems.push(`divider under the last child of its parent: ${name(el)}`);
      else if (!(isRow(el) && isRow(after))) problems.push(`divider not between two rows: ${name(el)} | ${name(after)}`);
    }
  }
  // Two dividers in one parent with no row between them.
  const byParent = new Map();
  for (const d of dividers) {
    const p = d.el.parentElement;
    if (!byParent.has(p)) byParent.set(p, []);
    byParent.get(p).push(d.el);
  }
  for (const [parent, els] of byParent) {
    const kids = [...parent.children].filter(visible);
    const at = els.map((e) => kids.indexOf(e)).sort((a, b) => a - b);
    for (let i = 1; i < at.length; i++) {
      const between = kids.slice(at[i - 1] + 1, at[i]);
      if (between.length && !between.some(isRow)) problems.push(`two dividers with no row between: ${name(kids[at[i - 1]])} … ${name(kids[at[i]])}`);
    }
  }
  // The space between sibling groups, from one group's box to the next.
  const gaps = [];
  for (const g of root.querySelectorAll(".group + .group")) {
    const prev = prevEl(g);
    if (!prev || !prev.classList.contains("group") || !visible(g)) continue;
    gaps.push(Math.round(g.getBoundingClientRect().top - prev.getBoundingClientRect().bottom));
  }
  return { missing: false, problems: [...new Set(problems)], gaps };
}

const { createServer } = await import("vite");
const vite = await createServer({ root: app, logLevel: "error", server: { port: Number(process.env.AQUAMARINE_DRIVE_VITE_PORT) || 0, host: "127.0.0.1" } });
await vite.listen();
const url = vite.resolvedUrls.local[0];
const { chromium } = await import("playwright-core");
const browser = await chromium.launch({ headless: true });

let found = 0;
const report = (where, result, expectGap) => {
  if (result.missing) { console.log(`${where} | not shown`); return; }
  const odd = expectGap == null ? [] : result.gaps.filter((g) => Math.abs(g - expectGap) > 1);
  for (const p of result.problems) console.log(`${where} | ${p}`);
  if (odd.length) console.log(`${where} | group gaps ${result.gaps.join(", ")} (group gap is ${expectGap})`);
  found += result.problems.length + (odd.length ? 1 : 0);
};

try {
  const extensions = pages.includes("extensions") ? (await get("/extensions").catch(() => [])) : [];
  for (const theme of themes) {
    setPrefs({ theme, theme_style: "" });
    for (const size of sizes) {
      const context = await browser.newContext({ viewport: { width: size.width, height: size.height } });
      // The live stream would keep networkidle from ever arriving.
      await context.route("**/api/v1/live", (route) => route.abort());
      await context.addInitScript((s) => {
        try {
          localStorage.setItem("server", s.server);
          localStorage.setItem("token", s.token);
          localStorage.setItem("account", s.account);
        } catch { /* a sandboxed frame */ }
      }, session);
      const page = await context.newPage();
      // Loads run slowly while other agents build.
      page.setDefaultTimeout(120_000);
      page.on("pageerror", (e) => console.log(`page error: ${e.message}`));
      const visit = async (route, rootSelector, where) => {
        await page.goto(`${url}#/${route}`);
        await page.waitForLoadState("networkidle");
        await page.waitForTimeout(400);
        const result = await page.evaluate(inspect, rootSelector);
        // The group gap is the margin the stylesheet gives a group after another.
        const expectGap = rootSelector.includes("settings") ? await page.evaluate(() => {
          const g = document.querySelector(".settings .group + .group");
          return g ? Math.round(parseFloat(getComputedStyle(g).marginTop)) : null;
        }) : null;
        report(`${theme} ${size.name} ${where}`, result, expectGap);
        if (shotsAt) await page.screenshot({ path: join(shotsAt, `${theme}-${size.name}-${where.replaceAll("/", "-")}.png`), fullPage: false });
      };
      if (pages.includes("settings")) {
        for (const [section, subs] of Object.entries(SECTIONS)) {
          await visit(`settings/${section}`, ".page.settings .settings-panel", `settings/${section}`);
          for (const sub of subs) await visit(`settings/${section}/${sub}`, ".page.settings .settings-panel", `settings/${section}/${sub}`);
        }
      }
      for (const ext of extensions) {
        for (const view of ext.views || []) await visit(`ext/${ext.id}/${view.id}`, ".page", `ext/${ext.id}/${view.id}`);
      }
      await context.close();
    }
  }
} finally {
  await browser.close();
  await vite.close();
}
console.log(found ? `${found} problems` : "no problems");
process.exit(found ? 1 : 0);

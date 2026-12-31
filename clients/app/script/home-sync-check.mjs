// Checks that the home page's copy of the app (crates/aquamarine-server/src/
// routes/home/app_hero.html and assets/site/home.css) still matches the app.
//
//   node script/home-sync-check.mjs tokens   colours only, no server or browser
//   node script/home-sync-check.mjs          colours, then the app's controls
//
// The full check runs against script/drive-server with a session from
// `node script/drive.mjs seed`, like drive.mjs. It opens the home page that
// server answers, checks that its Today pane draws, and opens the app at the
// same content width, and compares, group
// by group, the accessible names of the app's controls with the copy's
// data-label attributes, in order: the header row (without the search
// field), the sidebar, the tab strip, the Calendar, Lists and Notes headers,
// the end of Lists' row of tabs, and the status bar (without sync, update, AI and focus, which come and
// go). Extension tabs are left out, since the seeded workspace has none. It then compares the sidebar and tab strip of
// the sign-in page's preview (src/ui/app_preview.tsx) with the app's the same
// way. Last it makes an agent on Suggest leave changes, and compares the parts
// of Needs you, a note with an edit, Activity and Apps and tokens with the
// home page's scenes (src/home_replicas/scenes.tsx): a scene may have no part
// that the app doesn't, and its buttons must read the same. It exits 1 on any
// difference.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
const site = join(app, "../../crates/aquamarine-server/assets/site");
const state = join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "aquamarine-drive");
const sessionFile = join(state, "session.json");
const failures = [];

// The site is served the app's own tokens (site_assets.rs app_tokens), so
// the check is that nothing on the site's side drifts from them: no site
// stylesheet sets a colour token of its own, the hero window draws its case
// and keys from the app's tokens, the server's buttons are the app's, and
// the link preview's fallback colours are the app's light ones.
function checkTokens() {
  const base = readFileSync(join(app, "src/styles/application.css"), "utf8");
  const root = base.slice(base.indexOf(":root {"), base.indexOf("}", base.indexOf(":root {")));
  const token = (name) => new RegExp(`--${name}:\\s*([^;]+);`).exec(root)?.[1].trim().toLowerCase();
  const server = join(site, "..");
  const colours = ["bg", "surface", "surface-2", "line", "line-strong", "ink", "ink-2", "ink-3", "accent", "accent-ink", "accent-text", "accent-soft", "link", "case", "case-ink", "case-fill", "key", "key-pressed", "field"];
  const own = new RegExp(`(?<![\\w-])--(${colours.join("|")})\\s*:`, "g");
  for (const file of ["site/site.css", "site/home.css", "site/download.css", "application.css", "published.css"]) {
    const css = readFileSync(join(server, file), "utf8");
    for (const m of css.matchAll(own)) failures.push(`${file}: sets --${m[1]}; the site uses the app's tokens`);
  }
  const home = readFileSync(join(site, "home.css"), "utf8");
  for (const name of ["case", "case-ink", "key", "key-pressed"]) {
    if (!token(name)) failures.push(`application.css :root: no --${name}`);
    if (!home.includes(`var(--${name})`)) failures.push(`home.css: the hero window never reads --${name}`);
  }
  const buttons = (/** @type {string} */ css) => css.slice(css.indexOf("/* Buttons */"), css.indexOf("\n", css.indexOf(".btn-quiet:disabled")));
  const serverCss = readFileSync(join(server, "application.css"), "utf8");
  if (!serverCss.includes("/* Buttons */") || buttons(serverCss) !== buttons(base)) {
    failures.push("assets/application.css: the Buttons block differs from the app's application.css");
  }
  const preview = readFileSync(join(server, "../src/link_preview.rs"), "utf8");
  for (const name of ["bg", "ink", "ink-2"]) {
    const got = new RegExp(`token\\("--${name}", "(#[0-9a-f]+)"\\)`, "i").exec(preview)?.[1].toLowerCase();
    if (got !== token(name)) failures.push(`link_preview.rs: --${name} fallback is ${got ?? "missing"}, application.css has ${token(name)}`);
  }
}

// The labels of the copy's controls in one data-sync group, and of the app's
// controls in the matching place, in document order.
const COPY = (group) => [...document.querySelectorAll(`[data-sync="${group}"] [data-label]`)]
  .filter((el) => !el.closest("[data-ext]"))
  .map((el) => el.dataset.label.split(":")[0].trim());

function appLabels(selector, skip) {
  // A control with a dot names what waits after a comma ("Today, 6 waiting"),
  // which depends on the seeded workspace.
  const name = (el) => (el.getAttribute("aria-label") || el.textContent || "").replace(/\s+/g, " ").trim().split(":")[0].replace(/, \d.*$/, "");
  const scope = [...document.querySelectorAll(selector)].find((el) => el.checkVisibility?.() !== false);
  if (!scope) return null;
  return [...scope.querySelectorAll('button, a[href], summary, [role="radio"], [role="tab"]')]
    .filter((el) => el.checkVisibility?.() !== false && !el.closest(skip || "x-none") && !el.parentElement.closest('button, a[href], summary, [role="radio"]'))
    .map(name)
    .filter(Boolean);
}

// A screen's own header: its h1 and the controls beside it.
const SCREEN_HEADER = ".workspace header:has(h1)";

// The classes of a part's own markup, and its buttons' names. The words of a
// change differ, so only what a button says counts, without its number.
const PARTS = /^(needs|uc|ai|activity|agent|mark-pop|segment)(-|$)/;
function partsOf(root, pattern) {
  const own = new RegExp(pattern);
  const all = root ? [root, ...root.querySelectorAll("*")].filter((el) => el.checkVisibility?.() !== false) : [];
  return {
    classes: [...new Set(all.flatMap((el) => [...el.classList]))].filter((c) => own.test(c)).sort(),
    buttons: [...new Set(all.filter((el) => el.matches("button")).map((el) => (el.getAttribute("aria-label") || el.textContent).trim().replace(/ \d+$/, "")).filter(Boolean))]
  };
}

// Each scene, the button of the home page that shows it, and its part.
const SCENES = [
  ["needs", '[data-run="tasks"]', '[data-replica="tasks"]', ".needs-card"],
  ["edit", '[data-run="edit"]', '[data-replica="edit"]', ".ai-proposal-bar"],
  ["diff", '[data-run="edit"]', '[data-replica="edit"]', ".ai-diff"],
  ["brief", "#own-t-brief", '[data-replica="brief"]', ".activity-filters"],
  ["receipt", "#own-t-brief", '[data-replica="brief"]', ".uc-receipt"],
  ["access", null, '[data-replica="access"]', "details.agent"]
];

async function sceneParts(browser, server) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${server}/`);
  const parts = {};
  for (const [name, press, slot, part] of SCENES) {
    if (press) await page.click(press);
    await page.locator(slot).scrollIntoViewIfNeeded();
    const there = await page.locator(`${slot} ${part}`).first().waitFor({ timeout: 20000 }).then(() => true, () => false);
    parts[name] = there ? await page.evaluate(([fn, s, sel, own]) => new Function(`return (${fn})`)()(document.querySelector(s).shadowRoot.querySelector(sel), own), [partsOf.toString(), slot, part, PARTS.source]) : null;
  }
  await page.close();
  return parts;
}

// Signs an agent in on Suggest and lets it suggest a task and an edit.
async function suggest(session) {
  const call = async (method, path, body, token = session.token) => {
    const r = await fetch(`${session.server}${path}`, { method, headers: { Authorization: `Bearer ${token}`, "X-Aquamarine-Account": session.account, "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, ...(body && { body: JSON.stringify(body) }) });
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
    return r.status === 204 ? null : r.json();
  };
  const device = await call("POST", "/api/v1/settings/devices", { name: `Scene check ${Date.now()}`, access: { level: "suggest", areas: { calendar: "read" } } });
  const tool = async (name, args) => {
    const { result } = await call("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, device.token);
    if (!result || result.isError) throw new Error(`${name}: ${JSON.stringify(result)}`);
    return result.structuredContent;
  };
  const note = await call("POST", "/api/v1/pages", { title: "Scene check", body: "Pricing goes after the problem slide\n" });
  const { version } = await tool("notes_get", { id: note.id });
  await tool("tasks_create", { title: `Scene check ${Date.now()}` });
  await tool("notes_update", { id: note.id, version, body: "Pricing goes at the end\n" });
  return { device, note, end: async () => {
    await call("DELETE", `/api/v1/settings/devices/${device.id}`);
    await call("POST", `/api/v1/pages/${note.id}/archive`);
    await call("DELETE", `/api/v1/pages/${note.id}`);
  } };
}

async function checkScenes(browser, page, url, session, compare) {
  const scenes = await sceneParts(browser, session.server);
  const made = await suggest(session);
  try {
    const read = async (name, part) => {
      const found = await page.locator(part).locator("visible=true").first().waitFor({ timeout: 20000 }).then(() => true, () => false);
      const app = found ? await page.evaluate(([fn, sel, own]) => new Function(`return (${fn})`)()([...document.querySelectorAll(sel)].find((el) => el.checkVisibility()), own), [partsOf.toString(), part, PARTS.source]) : null;
      const scene = scenes[name];
      if (!app || !scene) return failures.push(`scene ${name}: ${app ? "the home page" : "the app"} has no ${part}`);
      const gone = scene.classes.filter((c) => !app.classes.includes(c));
      if (gone.length) failures.push(`scene ${name}: the app has no ${gone.join(", ")}`);
      const { buttons } = scene;
      // Records are named in some buttons, and a scene can leave some out.
      if (["needs", "edit"].includes(name)) compare(`scene ${name} buttons`, app.buttons.filter((b) => b !== "Why?"), buttons);
      if (name === "brief") compare("scene brief chips", app.buttons, buttons);
    };
    // The page shows one route: a new address alone would not load it again.
    const go = async (route) => { await page.goto("about:blank"); await page.goto(`${url}#/${route}`); };
    // Wide enough for the timeline and Needs you beside it.
    await page.setViewportSize({ width: 1440, height: 900 });
    await go("today");
    await page.getByRole("button", { name: "Open Needs you" }).click({ timeout: 20000 });
    const row = page.locator(".needs-row", { hasText: "Create task" }).first();
    if (await row.waitFor({ timeout: 10000 }).then(() => true, () => false)) await row.click();
    await read("needs", ".needs-box .needs-card");
    await go(`page/${made.note.id}`);
    await read("edit", ".ai-proposal-bar");
    await read("diff", ".ai-diff");
    await go("activity");
    await read("brief", ".activity-filters");
    await read("receipt", ".uc-receipt");
    await go("settings/sign-in-and-devices");
    await page.locator("details.agent", { hasText: "Scene check" }).first().locator("summary").click({ timeout: 20000 });
    await read("access", "details.agent[open]");
  } finally {
    await made.end();
  }
}

async function checkControls() {
  if (!existsSync(sessionFile)) return failures.push("no drive session: run script/drive-server and `node script/drive.mjs seed`, or run `home-sync-check.mjs tokens`");
  if (!existsSync(join(app, "src/wasm/aquamarine_wasm.js"))) return failures.push("src/wasm is missing: run `pnpm build:wasm`");
  const session = JSON.parse(readFileSync(sessionFile, "utf8"));
  const { createServer } = await import("vite");
  const vite = await createServer({ root: app, logLevel: "error", server: { port: Number(process.env.AQUAMARINE_DRIVE_VITE_PORT) || 0, host: "127.0.0.1" } });
  await vite.listen();
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true });
  try {
    const home = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await home.goto(`${session.server}/`);
    // The Today pane is drawn by the client build's site script, which the
    // server only links when its AQUAMARINE_WEB_DIST holds a site.html.
    const today = await home.waitForFunction(() => document.querySelector("[data-app-preview]")?.shadowRoot?.textContent?.trim(), null, { timeout: 20000 }).then(() => true, () => false);
    if (!today) failures.push("home page: the Today pane is empty: the server found no site.html in its client build (AQUAMARINE_WEB_DIST, default clients/app/dist)");
    const copy = await home.evaluate(([fn]) => {
      const labels = new Function(`return (${fn})`)();
      return {
        width: Math.round(document.querySelector("[data-app] .home-main").getBoundingClientRect().width),
        sidebarWidth: Math.round(document.querySelector('[data-sync="sidebar"]').getBoundingClientRect().width),
        groups: Object.fromEntries(["head", "sidebar", "tabs", "calendar", "lists", "lists-tabs", "notes", "status"].map((g) => [g, labels(g)]))
      };
    }, [COPY.toString()]);
    await home.close();

    const page = await browser.newPage({ viewport: { width: copy.sidebarWidth + copy.width, height: 800 } });
    await page.addInitScript((s) => {
      localStorage.clear();
      localStorage.setItem("server", s.server);
      localStorage.setItem("token", s.token);
      localStorage.setItem("account", s.account);
    }, session);
    const read = async (route, selector, skip) => {
      await page.goto(`${vite.resolvedUrls.local[0]}#/${route}`);
      const found = await page.locator(selector).locator("visible=true").first().waitFor({ timeout: 20000 }).then(() => true, () => false);
      if (!found) return [`(nothing matches ${selector} on #/${route})`];
      await page.waitForTimeout(300);
      return page.evaluate(([fn, sel, sk]) => new Function(`return (${fn})`)()(sel, sk), [appLabels.toString(), selector, skip]);
    };
    const actual = {
      head: await read("today", "header.app-head", ".head-search, .head-event, .head-focus"),
      sidebar: await read("today", "div.side", '.tree, nav[aria-labelledby="side-extensions"] a:not(.nav-add), .side-resizer'),
      tabs: await read("today", ".workspace .tabs", ".tab-list"),
      calendar: await read("calendar", SCREEN_HEADER, ".title-group"),
      lists: await read("tasks", SCREEN_HEADER),
      "lists-tabs": await read("tasks", ".workspace .view-tabs", '[role="tablist"], .tab-more'),
      notes: await read("pages", SCREEN_HEADER),
      status: await read("today", "footer.status", ".sync, .update, .ai-working")
    };
    const compare = (where, want, got) => {
      if (JSON.stringify(want) !== JSON.stringify(got)) failures.push(`${where}:\n    app:  ${JSON.stringify(want)}\n    copy: ${JSON.stringify(got)}`);
    };
    for (const [group, want] of Object.entries(actual)) compare(group, want, copy.groups[group]);

    // The sign-in page, signed out, draws the preview. It has no extensions,
    // so Add extensions, which only managers see, is left out of both.
    const signedOut = await browser.newPage({ viewport: { width: copy.sidebarWidth + copy.width, height: 800 } });
    await signedOut.addInitScript((server) => { localStorage.clear(); localStorage.setItem("server", server); }, session.server);
    await signedOut.goto(vite.resolvedUrls.local[0]);
    const found = await signedOut.locator(".app-preview aside.side").first().waitFor({ state: "attached", timeout: 20000 }).then(() => true, () => false);
    if (!found) failures.push("sign-in preview: no .app-preview aside.side on the signed-out page");
    else {
      const preview = (selector, skip) => signedOut.evaluate(([fn, sel, sk]) => new Function(`return (${fn})`)()(sel, sk), [appLabels.toString(), selector, skip]);
      const noAdd = (labels) => labels.filter((l) => l !== "Add extensions");
      compare("sign-in preview sidebar", noAdd(actual.sidebar), noAdd(await preview(".app-preview aside.side", ".tree")));
      compare("sign-in preview tabs", actual.tabs, await preview(".app-preview .tabs", ".tab-list"));
    }
    await signedOut.close();
    await checkScenes(browser, page, vite.resolvedUrls.local[0], session, compare);
  } finally {
    await browser.close();
    await vite.close();
  }
}

checkTokens();
if (process.argv[2] !== "tokens") await checkControls();
if (failures.length) {
  console.error(`The home page's copy of the app differs from the app:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("The home page's copy of the app matches the app.");

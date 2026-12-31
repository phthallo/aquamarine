// Clicks through the web app as the server serves it, with real mouse
// clicks, and fails when a click leaves the app or does not change the
// route. The served page has <base href="/client/">, which Vite's dev page
// lacks, so a "#/..." link that no handler takes goes to /client/ and on to
// /accounts there and nowhere else.
//
//   node script/click-walk.mjs [--no-build]
//
// Builds the client (pnpm build) and the server (cargo build, in
// CARGO_TARGET_DIR or target), unless --no-build. Then it starts the server
// on a free port with a database of its own in the aquamarine-pg container,
// seeds a workspace with a note and a tagged task, and in one headless
// Chromium installs People from the server's copy of community/ (no
// network). Then, once with double_click_new_tab off and once on, it clicks
// every sidebar link (People's included), the note in the page tree,
// Settings, a tag chip, Today's "Open calendar" and a tab. A single click
// must not add or close a tab with either setting; only a double click,
// with the setting on, adds exactly one. Then, in a short window, it checks
// that scrollIntoView in Settings scrolls only the settings pane, never the
// shell around it. It checks the tab strip (whole titles with room to
// spare, buttons on the tabs' centre line) in the default and Graphite
// looks, and that a note beside a note widget, at 740 and 480 px, scrolls
// no pane sideways. In a 1920 px window of its own, it installs every
// community/ extension that adds a tab and checks that every screen but a
// note, and each extension's tab, fills the pane as Calendar does. Then,
// with all of them as widgets in a pane, that none repeats the widget's
// tab title in a heading of its own.
// Last, the phone pass, at 390x844 with touch, where a tap opens a link at
// once with either setting: it taps each link in the drawer (People and the
// note included), which must close the drawer, each item of the bottom bar,
// and Settings and an open tab in the More sheet.
// The database is dropped and the browser and server stopped at the end.
// Exits 1 on any failure, with a screenshot next to the server log.
//
// CI sets CLICK_WALK_PSQL=local (see below) and CLICK_WALK_OUT, the folder
// it uploads when the walk fails.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, openSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
const root = join(app, "../..");
const out = process.env.CLICK_WALK_OUT || join(tmpdir(), `aquamarine-click-walk-${process.pid}`);
// The aquamarine-pg container (127.0.0.1:54329), or with CLICK_WALK_PSQL=local
// the psql on PATH and CLICK_WALK_PG_PORT, as in CI's Postgres service.
const localPsql = process.env.CLICK_WALK_PSQL === "local";
const pgPort = process.env.CLICK_WALK_PG_PORT || (localPsql ? "5432" : "54329");
mkdirSync(out, { recursive: true });
const database = `aquamarine_click_walk_${process.pid}`;

const failures = [];
const fail = (message) => { failures.push(message); console.log(`FAIL ${message}`); };

function psql(db, sql) {
  const args = ["-U", "aquamarine", "-d", db, "-v", "ON_ERROR_STOP=1", "-tA"];
  const [command, all] = localPsql
    ? ["psql", ["-h", "127.0.0.1", "-p", pgPort, ...args]]
    : ["podman", ["exec", "-i", "aquamarine-pg", "psql", ...args]];
  return execFileSync(command, all, { input: sql, encoding: "utf8", env: { ...process.env, PGPASSWORD: "aquamarine" } }).trim();
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer().once("error", reject).listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function build() {
  console.log("building the client");
  execFileSync("pnpm", ["build"], { cwd: app, stdio: ["ignore", "ignore", "inherit"] });
  console.log("building the server");
  execFileSync("cargo", ["build", "-p", "aquamarine-server", "--bin", "aquamarine-server"], { cwd: root, stdio: ["ignore", "ignore", "inherit"] });
}

async function startServer(port) {
  psql("postgres", `CREATE DATABASE ${database};`);
  const bin = join(process.env.CARGO_TARGET_DIR || join(root, "target"), "debug/aquamarine-server");
  const log = join(out, "server.log");
  const server = spawn(bin, [], {
    cwd: root,
    stdio: ["ignore", openSync(log, "w"), openSync(log, "a")],
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      AQUAMARINE_ENV: "development",
      AQUAMARINE_BIND: `127.0.0.1:${port}`,
      AQUAMARINE_MAIL_DIR: join(out, "mail"),
      AQUAMARINE_WEB_DIST: join(app, "dist"),
      AQUAMARINE_DATABASE_HOST: "127.0.0.1",
      AQUAMARINE_DATABASE_PORT: pgPort,
      AQUAMARINE_DATABASE_USER: "aquamarine",
      AQUAMARINE_DATABASE_PASSWORD: "aquamarine",
      AQUAMARINE_DATABASE_NAME: database,
      AQUAMARINE_ENCRYPTION_PRIMARY_KEY: randomBytes(32).toString("hex"),
      AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT: randomBytes(32).toString("hex")
    }
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) {
    if (server.exitCode !== null) throw new Error(`the server stopped: see ${log}`);
    if (await fetch(`${url}/up`).then((r) => r.ok, () => false)) return { server, url, log };
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`the server did not answer /up within a minute: see ${log}`);
}

async function seed(url) {
  const token = randomBytes(18).toString("hex");
  const digest = createHash("sha256").update(token).digest("hex");
  const email = `walk-${randomBytes(6).toString("hex")}@walk.test`;
  const account = psql(database, `
    WITH identity AS (
      INSERT INTO identities (email_address, created_at, updated_at) VALUES ('${email}', now(), now()) RETURNING id
    ), person AS (
      INSERT INTO users (identity_id, name, timezone, created_at, updated_at) SELECT id, 'Kim', 'UTC', now(), now() FROM identity RETURNING id
    ), workspace AS (
      INSERT INTO accounts (name, preferences, onboarded_at, created_at, updated_at) VALUES ('Walk', '{"timezone": "UTC"}', now(), now(), now()) RETURNING id
    ), member AS (
      INSERT INTO memberships (user_id, account_id, role, created_at, updated_at) SELECT person.id, workspace.id, 2, now(), now() FROM person, workspace
    ), session AS (
      INSERT INTO sessions (identity_id, token, kind, name, interactive, created_at, updated_at) SELECT id, '${digest}', 'device', 'Click walk', true, now(), now() FROM identity
    )
    SELECT id FROM workspace;`).split("\n").pop();
  const api = async (method, path, body) => {
    const res = await fetch(`${url}/api/v1${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "X-Aquamarine-Account": account, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return res.json();
  };
  const note = await api("POST", "/pages", { title: "Walk note", body: "A note the walk opens from the tree." });
  await api("POST", "/tasks", { title: "Walk task", tag_names: "errand" });
  return { token, account, note: note.id, api };
}

// The community/ extensions that add a tab, as the server's index lists them.
// Settings doesn't list a part of another extension on its own.
const INDEX = JSON.parse(readFileSync(join(root, "community/index.json"), "utf8"));
const WITH_TABS = INDEX.filter((ext) => !ext.partOf && readFileSync(join(root, "community", ext.id, "main.js"), "utf8").includes("views.register"));

// Installs an extension from the server's own index, which serves the
// repository's community/ folder, through Settings as a person would. One
// installed from another browser of the account is installed here already.
async function installExtension(context, url, seeded, ext) {
  if ((await seeded.api("GET", "/extensions")).some((install) => install.extension_id === ext.id)) return;
  const page = await context.newPage();
  await page.goto(`${url}/${seeded.account}/app#/settings/extensions`);
  // Its switch shows in Settings once it is installed, and is on once it is
  // turned on. Only an extension that asks for permissions asks to confirm.
  const on = page.getByRole("switch", { name: `${ext.name} on for all your devices`, checked: true });
  try {
    const install = page.locator(".row").filter({ hasText: ext.description.slice(0, 40) }).getByRole("button", { name: "Install", exact: true });
    await install.waitFor({ timeout: 30000 });
    // The account's other devices install it from the approval the server keeps.
    const approval = page.waitForResponse((res) => {
      const req = res.request();
      return req.method() === "PATCH" && new URL(req.url()).pathname === "/api/v1/me" && !!req.postDataJSON()?.extension_approvals?.[ext.id];
    }, { timeout: 60000 });
    // Awaited below; an earlier step may fail first.
    approval.catch(() => {});
    await install.click();
    const confirm = page.getByRole("dialog").getByRole("button", { name: "Install", exact: true });
    await confirm.or(on).first().waitFor({ timeout: 30000 });
    if (await confirm.isVisible()) await confirm.click();
    await on.waitFor({ timeout: 30000 });
    const answer = await approval;
    if (!answer.ok()) throw new Error(`the server answered its approval with ${answer.status()}`);
  } catch (e) {
    await page.screenshot({ path: join(out, `install-${ext.id}.png`) }).catch(() => {});
    throw new Error(`installing ${ext.name}: ${e.message.split("\n")[0]}`);
  }
  console.log(`installed ${ext.name} from the local community index`);
  await page.close();
}

const installPeople = (context, url, seeded) => installExtension(context, url, seeded, INDEX.find((ext) => ext.id === "people"));

// Every screen but a note, at its short address. A note's body keeps the
// reading measure.
const SCREENS = ["today", "tasks", "calendar", "pages", "routines", "focus", "settings", "server-stats", "activity", "workflows", "workflows?tab=agents", "search", "view", "tag/errand"];

// Where the open extension view's iframe is and what it drew, or the reason
// it drew nothing within 30 s. Moving an iframe in the page detaches its
// Playwright frame, so each try looks the frame up again.
async function measureView(page) {
  const deadline = Date.now() + 30000;
  // Playwright takes a timeout of 0 as no limit.
  const left = () => Math.max(1, deadline - Date.now());
  const frames = new Set();
  while (Date.now() < deadline) {
    try {
      // The app hides the iframe until its first render, so an empty one is only attached.
      const handle = await page.waitForSelector(".main .page.ext-view iframe", { state: "attached", timeout: left() });
      const frame = await handle.contentFrame();
      if (frame) {
        frames.add(frame);
        // Under the tabs of Collections, a view's own header is hidden.
        await frame.waitForSelector(".ext-html > :not([hidden])", { timeout: left() });
        await page.waitForTimeout(500);
        const at = await handle.boundingBox();
        const got = await frame.evaluate(() => {
          const blocks = [...document.querySelectorAll(".ext-html > *")].map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0);
          return { left: blocks[0].left, right: blocks[0].right, widest: Math.max(...blocks.map((b) => b.right)) };
        });
        if (at) return { at, got };
      }
    } catch { /* timed out or detached: the loop decides */ }
    await page.waitForTimeout(100);
  }
  const replaced = frames.size - 1;
  return { reason: replaced < 0 ? "no frame found" : replaced ? `frame replaced ${replaced} times` : "frame present but empty" };
}

// Every screen in SCREENS and every bundled extension's tab fills a wide
// pane as Calendar does. In a built-in screen, each block of the page that
// is not a paragraph (the header, lists, cards, empty states) spans at least
// from where Calendar's header starts to where it ends. In an extension's tab, the first block
// and the widest one do. A max-width on the page, a screen's wrapper, the
// extension kit or an extension's own outer elements leaves a band empty on
// the right.
async function screenWidths(browser, url, seeded) {
  const appPath = `/${seeded.account}/app`;
  await seeded.api("PATCH", "/me", { preferences: { layout: { tabs: [{ route: "calendar" }], active: 0, root: { type: "main" } } } });
  const context = await browser.newContext({ viewport: { width: 1920, height: 1000 } });
  await authorize(context, url, seeded);
  for (const ext of WITH_TABS) await installExtension(context, url, seeded, ext);
  const page = await context.newPage();
  await page.goto(`${url}${appPath}#/calendar`);
  const want = await page.locator(".main > .page.wide > header").first().evaluate((h) => { const r = h.getBoundingClientRect(); return { left: r.left, right: r.right }; });
  const spans = `Calendar's header spans ${Math.round(want.left)} to ${Math.round(want.right)}`;
  for (const route of SCREENS) {
    await page.goto(`${url}${appPath}#/${route}`);
    await page.reload();
    // lazyScreen's placeholder is an empty .page until the screen loads.
    const drawn = await page.waitForSelector(".main > .page > *", { timeout: 30000 }).then(() => true, () => false);
    if (!drawn) { fail(`screen width: #/${route} drew nothing`); continue; }
    await page.waitForTimeout(500);
    const off = await page.locator(".main > .page").first().evaluate((el, want) => [...el.children].flatMap((block) => {
      const r = block.getBoundingClientRect();
      // Hidden, out of flow (a heading kept for screen readers) or running text.
      if (r.width <= 1 || r.height <= 1 || block.tagName === "P" || ["absolute", "fixed"].includes(getComputedStyle(block).position)) return [];
      // A block may reach past the inset, as one that keeps room for its rows' focus rings does.
      if (r.left <= want.left + 1 && r.right >= want.right - 1) return [];
      return [`${block.tagName.toLowerCase()}${block.classList.length ? `.${[...block.classList].join(".")}` : ""} spans ${Math.round(r.left)} to ${Math.round(r.right)}`];
    }), want);
    if (off.length) {
      fail(`screen width: #/${route}: ${off.join(", ")}; ${spans}`);
      await page.screenshot({ path: join(out, `width-${route.replace(/\W/g, "-")}.png`) }).catch(() => {});
    } else console.log(`ok   screen width: #/${route} fills the pane`);
  }
  for (const ext of WITH_TABS) {
    // A fresh load, so the frame measured is this extension's and not the last one's.
    await page.goto(`${url}${appPath}#/ext/${ext.id}`);
    await page.reload();
    const { at, got, reason } = await measureView(page);
    if (reason) {
      fail(`extension width: ${ext.name} drew nothing at #/ext/${ext.id} within 30 s: ${reason}`);
      await page.screenshot({ path: join(out, `width-${ext.id}.png`) }).catch(() => {});
      continue;
    }
    const off = [];
    if (Math.abs(got.left + at.x - want.left) > 1) off.push(`starts at ${Math.round(got.left + at.x)}`);
    if (got.right + at.x < want.right - 1) off.push(`first block ends at ${Math.round(got.right + at.x)}`);
    if (got.widest + at.x < want.right - 1) off.push(`content ends at ${Math.round(got.widest + at.x)}`);
    if (off.length) {
      fail(`extension width: ${ext.name}: ${off.join(", ")}; ${spans}`);
      await page.screenshot({ path: join(out, `width-${ext.id}.png`) }).catch(() => {});
    } else console.log(`ok   extension width: ${ext.name} fills the pane`);
  }
  await context.close();
  await seeded.api("PATCH", "/me", { preferences: { layout: null } });
}

// A screen shown as a pane widget is titled by the widget's tab, so it draws
// no heading that repeats that title (one kept for screen readers is 1px).
// Every screen in SCREENS and every extension tab, as widgets in one pane
// beside the main view. Runs after screenWidths, which installs the
// extensions for the account.
async function widgetTitles(browser, url, seeded) {
  const appPath = `/${seeded.account}/app`;
  const routes = [...SCREENS, ...WITH_TABS.map((ext) => `ext/${ext.id}`)];
  const root = { type: "split", dir: "row", sizes: [720, 720], children: [{ type: "main" }, { type: "leaf", widgets: routes.map((route) => ({ kind: "screen", route })), active: 0 }] };
  await seeded.api("PATCH", "/me", { preferences: { layout: { tabs: [{ route: "calendar" }], active: 0, root } } });
  // A fresh device, so the app loads the patched layout and not a cached one.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await authorize(context, url, seeded);
  const page = await context.newPage();
  await page.goto(`${url}${appPath}#/calendar`);
  const tabs = page.locator(".workspace .leaf .wtab");
  const applied = await page.waitForFunction((n) => document.querySelectorAll(".workspace .leaf .wtab").length === n, routes.length, { timeout: 30000 }).then(() => true, () => false);
  if (!applied) {
    fail("widget titles: the app did not open the pane of screen widgets");
    await page.screenshot({ path: join(out, "widget-titles.png") }).catch(() => {});
    await context.close();
    return;
  }
  // A heading counts when neither it nor a box around it is clipped to 1px,
  // as one kept for screen readers is.
  const headings = (body) => [...body.querySelectorAll("h1")].filter((h) => {
    for (let el = h; el && el !== body.ownerDocument.body; el = el.parentElement) { const r = el.getBoundingClientRect(); if (r.width <= 1 || r.height <= 1) return false; }
    return true;
  }).map((h) => h.textContent.trim());
  const body = page.locator(".workspace .leaf-body .widget-body.screen");
  for (const [i, route] of routes.entries()) {
    // Twenty-odd widget tabs overlap in one pane's strip, so the click is sent
    // to the tab itself.
    await tabs.nth(i).dispatchEvent("click");
    // The widget before stays a moment while this one replaces it.
    await page.waitForTimeout(500);
    const drawn = await page.waitForFunction(() => document.querySelector(".workspace .leaf-body .widget-body.screen > :not(:empty)"), null, { timeout: 30000 }).then(() => true, () => false);
    let frame = null;
    for (let tries = 0; drawn && route.startsWith("ext/") && !frame && tries < 60; tries++) {
      const candidate = await (await body.locator("iframe").elementHandle({ timeout: 1000 }).catch(() => null))?.contentFrame();
      if (candidate && await candidate.$(".ext-html > *").catch(() => null)) frame = candidate;
      else await page.waitForTimeout(500);
    }
    if (!drawn || (route.startsWith("ext/") && !frame)) {
      fail(`widget titles: #/${route} drew nothing as a widget`);
      await page.screenshot({ path: join(out, `widget-title-${route.replace(/\W/g, "-")}.png`) }).catch(() => {});
      continue;
    }
    const title = (await tabs.nth(i).textContent()).trim();
    const shown = [...await body.evaluate(headings), ...(frame ? await frame.locator("body").evaluate(headings) : [])];
    if (shown.includes(title)) {
      fail(`widget titles: #/${route} as a widget shows its heading "${title}" under the widget's tab of the same name`);
      await page.screenshot({ path: join(out, `widget-title-${route.replace(/\W/g, "-")}.png`) }).catch(() => {});
    } else console.log(`ok   widget titles: #/${route} as a widget is titled once`);
  }
  await context.close();
  await seeded.api("PATCH", "/me", { preferences: { layout: null } });
}

// In a short window, scrollIntoView on a setting below the fold scrolls the
// settings pane and nothing around it: the page, the shell, the sidebar and
// the content box keep scrollTop 0, so the tab strip stays in view.
async function shellStays(context, url, appPath) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1396, height: 468 });
  await page.goto(`${url}${appPath}#/settings/general`);
  const target = page.locator("#pref-double_click_new_tab");
  if (!(await target.waitFor({ state: "attached", timeout: 30000 }).then(() => true, () => false))) {
    await page.close();
    return fail("shell scroll: Settings › General has no #pref-double_click_new_tab");
  }
  const result = await target.evaluate((el) => {
    el.scrollIntoView();
    const tops = { page: document.scrollingElement.scrollTop };
    for (const s of [".app", ".app > .side", ".app > .content"]) tops[s] = document.querySelector(s)?.scrollTop ?? 0;
    const pane = document.querySelector(".workspace .main").getBoundingClientRect();
    const at = el.parentElement.getBoundingClientRect();
    return { tops, shown: at.top >= pane.top && at.bottom <= pane.bottom };
  });
  const moved = Object.entries(result.tops).filter(([, top]) => top !== 0);
  if (moved.length) fail(`shell scroll: scrollIntoView in Settings scrolled ${moved.map(([s, top]) => `${s} to ${top}`).join(", ")}`);
  else if (!result.shown) fail("shell scroll: scrollIntoView in Settings left the switch outside the settings pane");
  else console.log("ok   scrollIntoView in Settings scrolls only the settings pane");
  if (moved.length || !result.shown) await page.screenshot({ path: join(out, "shell-scroll.png") }).catch(() => {});
  await page.close();
}

// With room to spare, every tab shows its whole title, and the New tab and
// right-hand buttons sit on the tabs' centre line, in the default look and
// in Graphite.
async function tabStrip(context, url, seeded) {
  const appPath = `/${seeded.account}/app`;
  const tabs = ["today", "tasks", "calendar", "pages", `page/${seeded.note}`, "settings"].map((route) => ({ route }));
  for (const [theme, style] of [["light", ""], ["dark", ""], ["dark", "graphite-dark"]]) {
    await seeded.api("PATCH", "/me", { preferences: { theme, theme_style: style, layout: { tabs, active: 0, root: { type: "main" } } } });
    // A fresh device: the walk's context has its own split layout cached,
    // and the app saves that over the patched one on load.
    const device = await context.browser().newContext({ viewport: { width: 1440, height: 800 } });
    await authorize(device, url, seeded);
    const page = await device.newPage();
    await page.goto(`${url}${appPath}#/today`);
    const applied = await page.waitForFunction((n) => document.querySelectorAll(".workspace .tabs .tab").length === n && !document.querySelector(".workspace .leaf-head")
      && [...document.querySelectorAll(".workspace .tabs .tab .label")].some((l) => l.textContent === "Walk note"), tabs.length, { timeout: 30000 }).then(() => true, () => false);
    if (!applied) {
      fail(`tab strip (${style || theme}): the app did not open the six-tab layout`);
      await page.screenshot({ path: join(out, `tab-strip-${style || theme}.png`) }).catch(() => {});
      await device.close();
      continue;
    }
    const result = await page.locator(".workspace .tabs").first().evaluate((strip) => {
      const middle = (el) => { const r = el.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
      const cut = [...strip.querySelectorAll(".tab .label")].filter((l) => l.scrollWidth > l.clientWidth).map((l) => l.textContent);
      const line = middle(strip.querySelector(".tab"));
      const off = [...strip.querySelectorAll(":scope > .icon-btn")].filter((b) => Math.abs(middle(b) - line) > 1).map((b) => b.getAttribute("aria-label"));
      // The active tab is no taller, lower or shifted against the others.
      const boxes = [...strip.querySelectorAll(".tab")].map((t) => { const r = t.getBoundingClientRect(), l = t.querySelector(".label").getBoundingClientRect(); return { top: r.top, bottom: r.bottom, label: l.top, active: t.getAttribute("aria-selected") === "true" }; });
      const shifted = boxes.some((b) => Math.abs(b.top - boxes[0].top) > 0.5 || Math.abs(b.bottom - boxes[0].bottom) > 0.5 || Math.abs(b.label - boxes[0].label) > 0.5) ? "tab boxes or labels" : "";
      return { cut, off: shifted ? [...off, shifted] : off };
    });
    const look = style || theme;
    if (result.cut.length) fail(`tab strip (${look}): titles cut with room to spare: ${result.cut.join(", ")}`);
    else if (result.off.length) fail(`tab strip (${look}): ${result.off.join(", ")} off the tabs' centre line`);
    else console.log(`ok   tab strip (${look}): whole titles, tabs on one line, buttons on the tabs' centre line`);
    if (result.cut.length || result.off.length) await page.screenshot({ path: join(out, `tab-strip-${look}.png`) }).catch(() => {});
    await device.close();
  }
  await seeded.api("PATCH", "/me", { preferences: { theme: "system", theme_style: "", layout: null } });
}

// A note beside a note widget, each about 740 or 480 px wide: no pane
// scrolls sideways, even with suggestion dots in a narrow margin, and every
// tab keeps some of its title.
async function narrowPanes(context, url, seeded) {
  const appPath = `/${seeded.account}/app`;
  await seeded.api("POST", "/pages", { title: "Garden plan", body: "Beds and paths." });
  const note = (await seeded.api("POST", "/pages", { title: "Release checklist", body: "Plan the release after the Garden plan.\n\n- [ ] Tag the build" })).id;
  const tabs = ["today", "tasks", "calendar", "pages", "settings", `page/${note}`].map((route) => ({ route }));
  for (const sizes of [[740, 480], [480, 740]]) {
    const root = { type: "split", dir: "row", sizes, children: [{ type: "main" }, { type: "leaf", widgets: [{ kind: "note", page_id: note }], active: 0 }] };
    await seeded.api("PATCH", "/me", { preferences: { layout: { tabs, active: 5, root } } });
    const page = await context.newPage();
    await page.setViewportSize({ width: 1440, height: 800 });
    await page.goto(`${url}${appPath}#/page/${note}`);
    await page.locator(".workspace .main .doc").waitFor({ timeout: 30000 });
    await page.waitForTimeout(1500);
    const result = await page.evaluate(() => ({
      wide: [...document.querySelectorAll(".workspace .main, .workspace .leaf-body")].filter((p) => p.scrollWidth > p.clientWidth).map((p) => `${p.className.split(" ")[0]} ${p.scrollWidth}/${p.clientWidth}`),
      empty: [...document.querySelectorAll(".workspace .tabs .tab .label")].filter((l) => l.clientWidth < Math.min(l.scrollWidth, 40)).map((l) => l.textContent)
    }));
    const at = `main pane ${sizes[0]} px`;
    if (result.wide.length) fail(`narrow panes (${at}): scrolls sideways: ${result.wide.join(", ")}`);
    else if (result.empty.length) fail(`narrow panes (${at}): tab titles squeezed to nothing: ${result.empty.join(", ")}`);
    else console.log(`ok   narrow panes (${at}): nothing scrolls sideways, every tab shows its title`);
    if (result.wide.length || result.empty.length) await page.screenshot({ path: join(out, `narrow-panes-${sizes[0]}.png`) }).catch(() => {});
    await page.close();
  }
  await seeded.api("PATCH", "/me", { preferences: { layout: null } });
}

async function walk(context, url, seeded, doubleClick) {
  const mode = `double_click_new_tab ${doubleClick ? "on" : "off"}`;
  await seeded.api("PATCH", "/me", { preferences: { double_click_new_tab: doubleClick } });
  const appPath = `/${seeded.account}/app`;
  let page = await context.newPage();
  page.on("pageerror", (e) => console.log(`page error (${mode}): ${e.message}`));
  const open = async () => {
    await page.goto(`${url}${appPath}#/today`);
    await page.locator("div.side nav a[href^='#/']").first().waitFor({ timeout: 30000 });
    // Collections appears once People, which has a listing, has started.
    await page.locator("nav[aria-labelledby='side-extensions'] a[href='#/collections']").first().waitFor({ timeout: 30000 }).catch(() => {});
  };
  await open();

  const where = () => { const u = new URL(page.url()); return { path: u.pathname, hash: u.hash }; };
  // A mark the page keeps until it loads again. A link that leaves the app
  // can come back to it through /client/ and /accounts with its "#/..."
  // kept, so the address alone does not show the page was left.
  const TABS = ".tab-list [role=tab]";
  let clicks = 0;
  let tabsBefore = 0;
  const mark = async () => {
    tabsBefore = await page.locator(TABS).count();
    await page.evaluate((n) => { window.clickWalk = n; }, ++clicks);
  };
  // After a single click: the same page, still at the app's address, at
  // `expect` or a route under it, with no tab added or closed.
  const landed = async (name, expect) => {
    const ok = await page.waitForFunction(([path, want, n]) => {
      const hash = location.hash.split("?")[0];
      return window.clickWalk === n && location.pathname === path && (hash === want || hash.startsWith(`${want}/`));
    }, [appPath, expect, clicks], { timeout: 3000 }).then(() => true, () => false);
    if (ok) {
      // Longer than the double-click wait, so a late open shows up.
      await page.waitForTimeout(500);
      const tabsAfter = await page.locator(TABS).count();
      if (tabsAfter === tabsBefore) return console.log(`ok   ${mode}: ${name} -> ${expect}`);
      fail(`${mode}: ${name} opened ${expect} but a single click went from ${tabsBefore} tabs to ${tabsAfter}`);
      return page.screenshot({ path: join(out, `failed-${failures.length}.png`) }).catch(() => {});
    }
    const at = where();
    const reloaded = await page.evaluate((n) => window.clickWalk !== n, clicks).catch(() => true);
    fail(`${mode}: ${name} should open ${expect} in the page at ${appPath}; ${reloaded ? "the page loaded again and " : ""}is at ${at.path}${at.hash}`);
    await page.screenshot({ path: join(out, `failed-${failures.length}.png`) }).catch(() => {});
    // A fresh page, as reloading the same one runs headless Chromium out of memory.
    await page.close();
    page = await context.newPage();
    await open();
  };
  // Starts each click from another route, so a click that does nothing
  // cannot pass.
  const awayFrom = async (href) => {
    const away = href === "#/search" ? "#/today" : "#/search";
    await page.evaluate((h) => { location.hash = h; }, away);
    await page.waitForFunction((h) => location.hash === h, away);
  };
  // Locators are made on each use: a failed click replaces the page.
  const shown = (selector) => page.locator(selector).first().waitFor({ timeout: 5000 }).then(() => true, () => false);
  const clickLink = async (name, selector) => {
    const link = page.locator(selector).first();
    const href = await link.getAttribute("href");
    await awayFrom(href);
    await mark();
    await link.click();
    await landed(name, href);
  };

  const SIDEBAR = "div.side nav a[href^='#/']";
  const names = (await page.locator(SIDEBAR).allInnerTexts()).map((t) => t.trim());
  if (names.length < 3) fail(`${mode}: the sidebar has ${names.length} links`);
  for (const [i, name] of names.entries()) await clickLink(`sidebar "${name}"`, `${SIDEBAR} >> nth=${i}`);
  if (!names.includes("Collections")) fail(`${mode}: the sidebar has no Collections link (links: ${names.join(", ")})`);

  const NOTE = `div.side a[href='#/page/${seeded.note}']`;
  if (await shown(NOTE)) await clickLink("tree note \"Walk note\"", NOTE);
  else fail(`${mode}: the page tree does not show "Walk note"`);

  await clickLink("footer Settings", "footer.status a[aria-label='Settings']");

  // Controls that are not links: a task's tag chip on Lists, and Today's
  // "Open calendar" button.
  const clickControl = async (name, from, locate, expect, reveal) => {
    await page.evaluate((h) => { location.hash = h; }, from);
    const control = locate().first();
    if (!(await control.waitFor({ timeout: 5000 }).then(() => true, () => false))) return fail(`${mode}: ${name} is not on ${from}`);
    await mark();
    await reveal?.();
    await control.click();
    await landed(name, expect);
  };
  await clickControl("tag chip \"errand\"", "#/tasks", () => page.locator("[data-tag='errand']"), "#/tag/errand");
  // The "This week" widget beside Today, added from the widget tray once
  // (the layout is kept for the second walk).
  const openCalendar = () => page.getByRole("button", { name: "Open calendar", exact: true });
  await page.evaluate(() => { location.hash = "#/today"; });
  if (!(await openCalendar().first().waitFor({ timeout: 3000 }).then(() => true, () => false))) {
    await page.getByRole("button", { name: "Widgets", exact: true }).click();
    await page.locator(".tray .widget-tile", { hasText: "This week" }).click();
  }
  // The button is in the pane's title bar, which opens while the pointer
  // rests on the chevron in the middle of the pane's top edge.
  const openBar = async () => {
    const head = page.locator(".leaf[data-kind='week'] > .leaf-head");
    await head.hover({ position: { x: (await head.boundingBox()).width / 2, y: 3 } });
  };
  await clickControl("Today's \"Open calendar\"", "#/today", openCalendar, "#/calendar", openBar);

  // A new tab, then a click back on the tab that was open at #/search.
  await awayFrom("#/today");
  const tabs = await page.locator(TABS).count();
  const searchTab = await page.locator(TABS).evaluateAll((all) => all.findIndex((t) => t.getAttribute("aria-selected") === "true"));
  await page.getByRole("button", { name: "New tab", exact: true }).click();
  await page.waitForFunction(([s, n]) => document.querySelectorAll(s).length === n + 1, [TABS, tabs], { timeout: 3000 }).catch(() => {});
  if ((await page.locator(TABS).count()) !== tabs + 1 || searchTab < 0) fail(`${mode}: New tab did not add a tab`);
  else {
    await mark();
    await page.locator(TABS).nth(searchTab).click();
    await landed("the earlier tab", "#/search");
  }

  // Tabs on the note, Calendar and Search, Search active. A click on
  // Calendar and then on the note switches to their tabs and copies neither.
  const tabNames = () => page.locator(TABS).evaluateAll((all) => all.map((t) => ({ name: t.textContent.trim(), active: t.getAttribute("aria-selected") === "true" })));
  for (const hash of [`#/page/${seeded.note}`, "#/calendar", "#/search"]) {
    await page.getByRole("button", { name: "New tab", exact: true }).click();
    await page.evaluate((h) => { location.hash = h; }, hash);
    await page.waitForFunction((h) => location.hash === h, hash);
  }
  for (const [name, selector, want] of [["Calendar", `${SIDEBAR}[href='#/calendar']`, "#/calendar"], ["Walk note", NOTE, `#/page/${seeded.note}`]]) {
    await page.waitForTimeout(500);
    const before = await tabNames();
    await mark();
    await page.locator(selector).first().click();
    await page.waitForFunction((h) => location.hash === h, want, { timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(500);
    const after = await tabNames();
    const same = after.filter((t) => t.name === name);
    if (after.length !== before.length || same.length !== 1 || !same[0].active) {
      fail(`${mode}: clicking ${name} while another tab showed it gave tabs [${after.map((t) => t.name + (t.active ? "*" : "")).join(", ")}], from [${before.map((t) => t.name + (t.active ? "*" : "")).join(", ")}]`);
      await page.screenshot({ path: join(out, `failed-${failures.length}.png`) }).catch(() => {});
    } else console.log(`ok   ${mode}: clicking ${name} switches to its open tab`);
  }

  if (doubleClick) {
    // A double click opens the link in a new tab and stays in the page.
    const before = await page.locator(TABS).count();
    await mark();
    await page.locator(SIDEBAR).first().dblclick();
    const opened = await page.waitForFunction(([s, n, c]) => window.clickWalk === c && document.querySelectorAll(s).length === n + 1, [TABS, before, clicks], { timeout: 3000 }).then(() => true, () => false);
    if (!opened || where().path !== appPath) fail(`${mode}: a double click on a sidebar link did not open one new tab in the page (at ${where().path})`);
    else console.log(`ok   ${mode}: double click opens a new tab`);
  }
  await page.close();
}

// The page signs in with the seeded session's token, as a bearer token can;
// the app then uses the device token the page hands it. Once the service
// worker (src/sw) controls the page, it fetches the page for a navigation,
// so its request needs the token too.
function authorize(context, url, seeded) {
  return context.route(`${url}/**`, (route) => {
    const request = route.request();
    const page = request.isNavigationRequest() || (request.serviceWorker() && /^\/[^/]+\/app(?:\/|$)/.test(new URL(request.url()).pathname));
    if (!page) return route.continue();
    return route.continue({ headers: { ...request.headers(), authorization: `Bearer ${seeded.token}` } });
  });
}

// The phone pass. `state` is the desktop context's storage, so People is
// installed here too. Every step is a tap.
async function walkPhone(browser, url, seeded, state, doubleClick) {
  const mode = `phone, double_click_new_tab ${doubleClick ? "on" : "off"}`;
  await seeded.api("PATCH", "/me", { preferences: { double_click_new_tab: doubleClick } });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, storageState: state });
  await authorize(context, url, seeded);
  const appPath = `/${seeded.account}/app`;
  let page = await context.newPage();
  page.on("pageerror", (e) => console.log(`page error (${mode}): ${e.message}`));
  const open = async () => {
    await page.goto(`${url}${appPath}#/today`);
    await page.locator(".bottom-nav a[href^='#/']").first().waitFor({ timeout: 30000 });
  };
  await open();

  let taps = 0;
  const mark = () => page.evaluate((n) => { window.clickWalk = n; }, ++taps);
  const awayFrom = async (href) => {
    const away = href === "#/search" ? "#/today" : "#/search";
    await page.evaluate((h) => { location.hash = h; }, away);
    await page.waitForFunction((h) => location.hash === h, away);
  };
  const drawerOpen = () => page.locator(".app.drawer-open").count().then((n) => n > 0);
  const sheetOpen = () => page.locator("nav.more-list").count().then((n) => n > 0);
  // After a tap: the same page, at the app's address, at `expect` or a route
  // under it, with the drawer and the More sheet closed.
  const landed = async (name, expect) => {
    const ok = await page.waitForFunction(([path, want, n]) => {
      const hash = location.hash.split("?")[0];
      return window.clickWalk === n && location.pathname === path && (hash === want || hash.startsWith(`${want}/`));
    }, [appPath, expect, taps], { timeout: 3000 }).then(() => true, () => false);
    if (ok) {
      await page.waitForTimeout(300);
      if (!(await drawerOpen()) && !(await sheetOpen())) return console.log(`ok   ${mode}: ${name} -> ${expect}`);
      fail(`${mode}: ${name} opened ${expect} but left the ${(await drawerOpen()) ? "drawer" : "More sheet"} open`);
      return page.screenshot({ path: join(out, `failed-${failures.length}.png`) }).catch(() => {});
    }
    const u = new URL(page.url());
    const reloaded = await page.evaluate((n) => window.clickWalk !== n, taps).catch(() => true);
    fail(`${mode}: ${name} should open ${expect} in the page at ${appPath}; ${reloaded ? "the page loaded again and " : ""}is at ${u.pathname}${u.hash}`);
    await page.screenshot({ path: join(out, `failed-${failures.length}.png`) }).catch(() => {});
    await page.close();
    page = await context.newPage();
    await open();
  };
  const openDrawer = async () => {
    await page.getByRole("button", { name: "Open sidebar", exact: true }).tap();
    await page.locator(".app.drawer-open").waitFor({ timeout: 3000 });
    await page.waitForTimeout(300);
  };
  // The links are hidden while the drawer is closed, so each tap opens it.
  const tapInDrawer = async (name, href) => {
    await awayFrom(href);
    await openDrawer();
    await mark();
    await page.locator(`div.side a[href='${href}']`).first().tap();
    await landed(name, href);
  };

  // The drawer holds what the bottom bar does not: extensions and the tree.
  await openDrawer();
  const links = await page.locator("div.side nav a[href^='#/']").evaluateAll((all) =>
    all.filter((a) => a.getClientRects().length).map((a) => [a.textContent.trim(), a.getAttribute("href")]));
  await page.evaluate(() => { location.hash = "#/today"; });
  await page.locator(".app.drawer-open").waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
  if (!links.some(([name]) => name === "Collections")) fail(`${mode}: the drawer has no Collections link (links: ${links.map(([n]) => n).join(", ")})`);
  for (const [name, href] of links) await tapInDrawer(`drawer "${name}"`, href);
  const note = `#/page/${seeded.note}`;
  if (await page.locator(`div.side a[href='${note}']`).count()) await tapInDrawer("drawer note \"Walk note\"", note);
  else fail(`${mode}: the drawer's tree does not show "Walk note"`);

  const BOTTOM = ".bottom-nav a[href^='#/']";
  const bottom = await page.locator(BOTTOM).evaluateAll((all) => all.map((a) => a.textContent.trim()));
  if (bottom.length < 3) fail(`${mode}: the bottom bar has ${bottom.length} links`);
  for (const [i] of bottom.entries()) {
    const link = page.locator(BOTTOM).nth(i);
    const href = await link.getAttribute("href");
    await awayFrom(href);
    await mark();
    await link.tap();
    await landed(`bottom bar "${bottom[i]}"`, href);
  }

  const openMore = async () => {
    await page.locator("button.more[aria-haspopup='dialog']").first().tap();
    await page.locator("nav.more-list").waitFor({ timeout: 3000 });
  };
  await awayFrom("#/settings");
  await openMore();
  await mark();
  await page.locator("nav.more-list a[href='#/settings']").tap();
  await landed("More \"Settings\"", "#/settings");

  // A new tab from the sheet, then a tap back on the tab left at #/search.
  await awayFrom("#/today");
  await openMore();
  const rows = () => page.locator(".more-tabs li").count();
  const before = await rows();
  // The desktop walks leave other tabs open, so the row is found by place.
  const earlier = await page.locator(".more-tabs li button.more-row").evaluateAll((all) => all.findIndex((b) => b.getAttribute("aria-current") === "true"));
  await page.locator(".more-tabs button.more-row", { hasText: "New tab" }).tap();
  await page.waitForFunction(() => !document.querySelector("nav.more-list"), null, { timeout: 3000 }).catch(() => {});
  await openMore();
  if ((await rows()) !== before + 1 || earlier < 0) fail(`${mode}: New tab in the More sheet went from ${before} tabs to ${await rows()}`);
  else {
    await mark();
    await page.locator(".more-tabs li button.more-row").nth(earlier).tap();
    await landed("More \"Open tabs\" row", "#/search");
  }
  await context.close();
}

let server = null;
let browser = null;
try {
  if (!process.argv.includes("--no-build")) build();
  const started = await startServer(await freePort());
  server = started.server;
  const seeded = await seed(started.url);
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ headless: true });
  // One context for both walks: People stays installed on this device.
  const walks = async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await authorize(context, started.url, seeded);
    await installPeople(context, started.url, seeded);
    for (const doubleClick of [false, true]) await walk(context, started.url, seeded, doubleClick);
    await shellStays(context, started.url, `/${seeded.account}/app`);
    await tabStrip(context, started.url, seeded);
    await narrowPanes(context, started.url, seeded);
    const state = await context.storageState({ indexedDB: true });
    for (const doubleClick of [false, true]) await walkPhone(browser, started.url, seeded, state, doubleClick);
  };
  // In a workspace of its own, so its extensions and settings don't reach the walks beside it.
  const widths = async () => {
    const own = await seed(started.url);
    await screenWidths(browser, started.url, own);
    await widgetTitles(browser, started.url, own);
  };
  await Promise.all([walks(), widths()]);
  console.log(failures.length ? `${failures.length} failed; screenshots and the server log are in ${out}` : "click walk passed");
} catch (e) {
  failures.push(e.message);
  console.error(`click-walk: ${e.message} (logs in ${out})`);
} finally {
  await browser?.close().catch(() => {});
  if (server) {
    server.kill("SIGTERM");
    await new Promise((r) => (server.exitCode !== null ? r() : server.once("exit", r)));
  }
  try { psql("postgres", `DROP DATABASE IF EXISTS ${database};`); } catch { /* never made */ }
  if (!failures.length) rmSync(out, { recursive: true, force: true });
}
process.exit(failures.length ? 1 : 0);

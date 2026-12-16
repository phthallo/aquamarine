// Checks the mockup kit in headless Chromium, on demo.html and, with --app,
// on the web app as the server serves it.
//
//   node script/mockup-kit/test.mjs [--app]
//
// On each page it injects the kit twice (the second run must reuse the
// first), defines a mockup over the sidebar's .note-actions with two
// variants, switches them with the panel and its keys, adds a point note on
// a real button (the click must not reach it) and a circle note on a
// variant, checks notes(), reloads and checks that the notes and the shown
// variant come back, then calls clear() and checks that the page is as it
// was: same outerHTML, the same original node, and its buttons still work.
// Screenshots, light and dark, go to MOCKUP_KIT_SHOTS
// (~/.cache/aquamarine-shots/mockup-kit by default).
//
// --app runs the server binary in CARGO_TARGET_DIR (or target) with the
// client in dist, which it does not build, on a free port with a database
// of its own in the aquamarine-pg container, dropped at the end.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, openSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const app = join(here, "../..");
const root = join(app, "../..");
const kit = readFileSync(join(here, "mockup-kit.js"), "utf8");
const shots = process.env.MOCKUP_KIT_SHOTS || join(homedir(), ".cache/aquamarine-shots/mockup-kit");
mkdirSync(shots, { recursive: true });

const failures = [];
const check = (ok, message) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${message}`);
  if (!ok) failures.push(message);
};

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

async function serveDemo() {
  const html = readFileSync(join(here, "demo.html"));
  const server = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
  });
  const port = await listen(server);
  return { server, url: `http://127.0.0.1:${port}/` };
}

// ---- the app, started as click-walk.mjs starts it ----

const database = `aquamarine_mockup_kit_${process.pid}`;
const psql = (db, sql) => execFileSync("podman", ["exec", "-i", "aquamarine-pg", "psql", "-U", "aquamarine", "-d", db, "-v", "ON_ERROR_STOP=1", "-tA"], { input: sql, encoding: "utf8" }).trim();

async function startApp() {
  const probe = createServer();
  const port = await listen(probe);
  await new Promise((r) => probe.close(r));
  psql("postgres", `CREATE DATABASE ${database};`);
  const out = join(tmpdir(), `mockup-kit-${process.pid}`);
  mkdirSync(out, { recursive: true });
  const log = join(out, "server.log");
  const server = spawn(join(process.env.CARGO_TARGET_DIR || join(root, "target"), "debug/aquamarine-server"), [], {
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
      AQUAMARINE_DATABASE_PORT: "54329",
      AQUAMARINE_DATABASE_USER: "aquamarine",
      AQUAMARINE_DATABASE_PASSWORD: "aquamarine",
      AQUAMARINE_DATABASE_NAME: database,
      AQUAMARINE_ENCRYPTION_PRIMARY_KEY: randomBytes(32).toString("hex"),
      AQUAMARINE_ENCRYPTION_KEY_DERIVATION_SALT: randomBytes(32).toString("hex")
    }
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    if (server.exitCode !== null || i > 120) throw new Error(`the server did not start: see ${log}`);
    if (await fetch(`${url}/up`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const token = randomBytes(18).toString("hex");
  const digest = createHash("sha256").update(token).digest("hex");
  const account = psql(database, `
    WITH identity AS (
      INSERT INTO identities (email_address, created_at, updated_at) VALUES ('kit-${randomBytes(6).toString("hex")}@kit.test', now(), now()) RETURNING id
    ), person AS (
      INSERT INTO users (identity_id, name, timezone, created_at, updated_at) SELECT id, 'Kim', 'UTC', now(), now() FROM identity RETURNING id
    ), workspace AS (
      INSERT INTO accounts (name, preferences, onboarded_at, created_at, updated_at) VALUES ('Kit', '{"timezone": "UTC"}', now(), now(), now()) RETURNING id
    ), member AS (
      INSERT INTO memberships (user_id, account_id, role, created_at, updated_at) SELECT person.id, workspace.id, 2, now(), now() FROM person, workspace
    ), session AS (
      INSERT INTO sessions (identity_id, token, kind, name, interactive, created_at, updated_at) SELECT id, '${digest}', 'device', 'Mockup kit', true, now(), now() FROM identity
    )
    SELECT id FROM workspace;`).split("\n").pop();
  await fetch(`${url}/api/v1/pages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "X-Aquamarine-Account": account, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ title: "Garden plan", body: "Beds and paths." })
  });
  return { server, url: `${url}/${account}/app#/today`, origin: url, token, out };
}

// ---- the checks ----

const TARGET = ".side-panel .note-actions";
const kitButton = (page, name) => page.locator("mockup-kit-host").getByRole("button", { name, exact: true });
const notes = async (page) => JSON.parse(await page.evaluate(() => window.mockupKit.notes()));
// Markers are placed on the next animation frame.
const markerCount = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() =>
  resolve(document.querySelector("mockup-kit-host").shadowRoot.querySelectorAll(".marker").length)))));
const firstDifference = (a, b) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i === a.length && a.length === b.length ? "" : `; first difference: ${JSON.stringify(a.slice(Math.max(0, i - 60), i + 60))} became ${JSON.stringify(b.slice(Math.max(0, i - 60), i + 60))}`;
};
const shownToolbar = (page) => page.evaluate((sel) => [...document.querySelectorAll(sel)].filter((el) => getComputedStyle(el).display !== "none").map((el) => el.querySelectorAll("button").length), TARGET);

async function define(page) {
  return page.evaluate((sel) => window.mockupKit.define("sidebar-actions", {
    target: sel,
    note: "Fewer note actions in the sidebar",
    variants: [
      { id: "A", label: "Two icons", html: '<button class="icon-btn" aria-label="Write">W</button><button class="icon-btn" aria-label="More">…</button>' },
      { id: "B", label: "Reversed", apply: (el) => el.append(...[...el.children].reverse()) }
    ]
  }), TARGET);
}

// The original page, as the check compares it: the whole document on the
// demo, the sidebar in the app, whose other panes change on their own.
const snapshot = (page, whole) => page.evaluate(([sel, whole]) => ({
  html: whole ? document.documentElement.outerHTML : document.querySelector(".side-panel").outerHTML,
  target: document.querySelector(sel).outerHTML,
  bodyChildren: document.body.childElementCount,
  htmlChildren: document.documentElement.childElementCount
}), [TARGET, whole]);

async function run(browser, label, opts) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  if (opts.token) {
    await context.route(`${opts.origin}/**`, (route) => {
      // Once the service worker controls the page it fetches the page for a
      // navigation, so its request needs the token too (as in click-walk.mjs).
      const request = route.request();
      if (!request.isNavigationRequest() && !(request.serviceWorker() && /^\/[^/]+\/app(?:\/|$)/.test(new URL(request.url()).pathname))) return route.continue();
      return route.continue({ headers: { ...request.headers(), authorization: `Bearer ${opts.token}` } });
    });
  }
  const page = await context.newPage();
  page.on("pageerror", (e) => check(false, `${label}: page error: ${e.message}`));
  await page.goto(opts.url);
  await page.locator(TARGET).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(opts.settle);
  const effect = () => page.evaluate((demo) => (demo ? document.getElementById("clicks").textContent : location.hash), !opts.token);
  const effectBefore = await effect();

  check(await page.evaluate(kit) === "mockup kit loaded", `${label}: the kit loads`);
  check(await page.evaluate(kit) === "mockup kit already loaded", `${label}: a second injection reuses the kit`);
  check(await page.locator("mockup-kit-host").count() === 1, `${label}: one kit host in the page`);
  await define(page);

  // Variants from the panel and from its keys.
  await kitButton(page, "A").click();
  check(JSON.stringify(await shownToolbar(page)) === "[2]", `${label}: A shows its two buttons in place of the toolbar`);
  await kitButton(page, "B").click();
  const b = await page.evaluate((sel) => {
    const [orig, clone] = document.querySelectorAll(sel);
    return { hidden: getComputedStyle(orig).display === "none", last: orig.lastElementChild.getAttribute("aria-label"), first: clone?.firstElementChild.getAttribute("aria-label") };
  }, TARGET);
  check(b.hidden && b.first === b.last, `${label}: B hides the original and shows its reordered clone`);
  // Keys go to whatever has focus after the click, which the panel keeps.
  await page.keyboard.press("1");
  check((await notes(page)).shown["sidebar-actions"] === "A", `${label}: key 1 after a click in the panel shows A`);
  await page.keyboard.press("0");
  check((await notes(page)).shown["sidebar-actions"] === "original", `${label}: key 0 in the panel shows the original`);
  check(await page.evaluate(() => { const r = document.querySelector("mockup-kit-host").shadowRoot; return r.activeElement?.textContent === "Original"; }), `${label}: focus follows the shown variant's button`);
  check((await shownToolbar(page)).length === 1 && await page.locator(TARGET).count() === 1, `${label}: the original leaves no clone behind`);

  // Esc leaves point mode.
  await kitButton(page, "Point").click();
  await page.keyboard.press("Escape");
  check(await kitButton(page, "Point").getAttribute("aria-pressed") === "false", `${label}: Esc leaves point mode`);

  // A point note on a real button: the click must not reach it, and digits
  // typed in the comment must not switch variants.
  const real = page.locator(`${TARGET} button[aria-label="${opts.button}"]`);
  const rb = await real.boundingBox();
  await kitButton(page, "Point").click();
  await page.mouse.move(rb.x + rb.width / 2, rb.y + rb.height / 2);
  await page.mouse.click(rb.x + rb.width / 2, rb.y + rb.height / 2);
  await page.waitForTimeout(300);
  check(await effect() === effectBefore, `${label}: a click in point mode does not reach the app`);
  await page.keyboard.type("Make this 1 of 2 main actions");
  await page.keyboard.press("Control+Enter");
  check((await notes(page)).shown["sidebar-actions"] === "original", `${label}: digits typed in a comment do not switch variants`);

  // A circle note around variant A.
  await kitButton(page, "A").click();
  const clone = await page.evaluate((sel) => { const r = [...document.querySelectorAll(sel)].find((el) => getComputedStyle(el).display !== "none").getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, TARGET);
  await kitButton(page, "Circle").click();
  const cx = clone.x + clone.w / 2, cy = clone.y + clone.h / 2, rx = clone.w / 2 + 8, ry = clone.h / 2 + 8;
  await page.mouse.move(cx + rx, cy);
  await page.mouse.down();
  for (let i = 1; i <= 36; i++) await page.mouse.move(cx + rx * Math.cos((i / 36) * 2 * Math.PI), cy + ry * Math.sin((i / 36) * 2 * Math.PI));
  await page.mouse.up();
  await page.keyboard.type("Too much space between these");
  await page.screenshot({ path: join(shots, `${label}-comment.png`) });
  await kitButton(page, "Save").click();

  const got = await notes(page);
  const [point, circle] = got.notes;
  check(got.notes.length === 2, `${label}: notes() has two notes`);
  check(point?.kind === "point" && point.mockup === "sidebar-actions" && point.variant === "original" && point.element.text === opts.button && point.comment === "Make this 1 of 2 main actions",
    `${label}: the point note names the mockup, the original, the button and the comment`);
  check(await page.evaluate(([s, sel, name]) => document.querySelector(s) === document.querySelector(`${sel} button[aria-label="${name}"]`), [point?.selector, TARGET, opts.button]),
    `${label}: the point note's selector finds the pointed button (${point?.selector})`);
  check(circle?.kind === "circle" && circle.variant === "A" && circle.variantLabel === "Two icons" && circle.comment === "Too much space between these",
    `${label}: the circle note names variant A and the comment`);
  const circled = circle?.elements.map((e) => e.text) || [];
  check(["Write", "More"].every((t) => circled.includes(t)), `${label}: the circle note lists the elements inside it (${circled.join(", ")})`);
  check(Math.abs(circle?.viewport.width - (clone.w + 16)) <= 2 && Math.abs(circle?.viewport.x - (clone.x - 8)) <= 2 && circle.page.x === circle.viewport.x,
    `${label}: the circle note's box matches the drawn loop`);
  check(typeof circle?.at === "string" && !Number.isNaN(Date.parse(circle.at)), `${label}: notes have a timestamp`);
  const md = await page.evaluate(() => window.mockupKit.notesMarkdown());
  check(md.includes("1. [sidebar-actions, original]") && md.includes("2. [sidebar-actions, variant A (Two icons)]") && md.includes("comment: Too much space"), `${label}: notesMarkdown() lists both notes`);
  check(await markerCount(page) === 1, `${label}: with A shown, only the A note's marker is drawn`);

  await page.mouse.move(5, 5);
  await page.screenshot({ path: join(shots, `${label}-light.png`) });
  const theme = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  await page.waitForTimeout(200);
  await page.screenshot({ path: join(shots, `${label}-dark.png`) });
  await page.evaluate((t) => (t === null ? document.documentElement.removeAttribute("data-theme") : document.documentElement.setAttribute("data-theme", t)), theme);
  await kitButton(page, "Original").click();
  check(await markerCount(page) === 1, `${label}: with the original shown, only the original's note marker is drawn`);
  await kitButton(page, "A").click();
  await kitButton(page, "Done").click();
  check(await page.evaluate(() => window.mockupKit.done === true && !!document.querySelector("mockup-kit-host")), `${label}: Done sets mockupKit.done and leaves the kit in place`);

  // Reload: the notes and the shown variant come back once the kit is
  // injected and the mockup defined again.
  await page.reload();
  await page.locator(TARGET).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(opts.settle);
  const before = await snapshot(page, !opts.token);
  await page.evaluate(() => { window.mockupKitCheck = document.querySelector(".side-panel .note-actions"); });
  await page.evaluate(kit);
  check((await notes(page)).notes.length === 2, `${label}: after a reload the two notes come back from localStorage`);
  await define(page);
  check((await notes(page)).shown["sidebar-actions"] === "A", `${label}: after a reload define() shows A again`);
  check(await markerCount(page) === 1, `${label}: after a reload the A note's marker is drawn`);

  // clear() restores the page exactly.
  check(await page.evaluate(() => window.mockupKit.clear()) === "mockup kit removed", `${label}: clear() runs`);
  const after = await snapshot(page, !opts.token);
  check(after.target === before.target, `${label}: after clear() the toolbar's outerHTML is as before${firstDifference(before.target, after.target)}`);
  check(after.html === before.html, `${label}: after clear() the ${opts.token ? "sidebar's" : "document's"} outerHTML is as before${firstDifference(before.html, after.html)}`);
  check(after.bodyChildren === before.bodyChildren && after.htmlChildren === before.htmlChildren, `${label}: no kit nodes are left`);
  check(await page.evaluate(() => document.querySelector(".side-panel .note-actions") === window.mockupKitCheck && !window.mockupKit && !localStorage.getItem("mockup-kit")),
    `${label}: the toolbar is the same node, window.mockupKit and the stored notes are gone`);
  await page.evaluate(() => { delete window.mockupKitCheck; });
  const effectAfterReload = await effect();
  await page.locator(`${TARGET} button[aria-label="${opts.button}"]`).click();
  await page.waitForTimeout(500);
  check(await effect() !== effectAfterReload, `${label}: after clear() the real ${opts.button} button still works`);
  await context.close();
}

let browser = null;
let demo = null;
let started = null;
try {
  const { chromium } = await import("playwright-core");
  browser = await chromium.launch({ headless: true });
  demo = await serveDemo();
  await run(browser, "demo", { url: demo.url, button: "New note", settle: 0 });
  if (process.argv.includes("--app")) {
    started = await startApp();
    await run(browser, "app", { url: started.url, origin: started.origin, token: started.token, button: "Daily note", settle: 1500 });
  }
} catch (e) {
  failures.push(e.message);
  console.error(`mockup-kit test: ${e.message}`);
} finally {
  await browser?.close().catch(() => {});
  demo?.server.close();
  if (started) {
    started.server.kill("SIGTERM");
    await new Promise((r) => (started.server.exitCode !== null ? r() : started.server.once("exit", r)));
    if (failures.length) console.log(`server log: ${join(started.out, "server.log")}`);
    else rmSync(started.out, { recursive: true, force: true });
  }
  if (process.argv.includes("--app")) { try { psql("postgres", `DROP DATABASE IF EXISTS ${database};`); } catch { /* never made */ } }
}
console.log(failures.length ? `${failures.length} failed` : `mockup kit checks passed; screenshots in ${shots}`);
process.exit(failures.length ? 1 : 0);

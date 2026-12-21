// Shoots the README's screenshots (docs/images/hero.png, calendar.png,
// notes.png and lists.png) from the app against script/drive-server.
//
//   node script/readme-shots.mjs seed
//   node script/readme-shots.mjs [--out dir]
//
// seed makes a workspace of its own through `drive.mjs seed` and fills it
// with the sample week the images show, timed around the moment it runs, so
// shoot soon after seeding. Each image is the app at 2x, set in the dusk
// gradient: the hero with the logo and tagline over Today in the light
// theme, the week calendar in the dark theme, and a note and Lists cropped
// to the main pane.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
const repo = join(app, "../..");
const state = process.env.XDG_STATE_HOME || join(homedir(), ".local/state");
const stateHome = join(state, "aquamarine-readme-shots");
const sessionFile = join(stateHome, "aquamarine-drive", "session.json");
const databaseFile = join(state, "aquamarine-drive", "database");
if (!process.env.AQUAMARINE_DRIVE_DATABASE && !existsSync(databaseFile)) {
  console.error(`readme-shots: ${databaseFile} is missing: start script/drive-server with the same XDG_STATE_HOME`);
  process.exit(1);
}
const database = process.env.AQUAMARINE_DRIVE_DATABASE || readFileSync(databaseFile, "utf8").trim();
const args = process.argv.slice(2);
const out = args.includes("--out") ? args[args.indexOf("--out") + 1] : join(repo, "docs/images");

const psql = (sql) => execFileSync("podman", ["exec", "-i", "aquamarine-pg", "psql", "-U", "aquamarine", "-d", database, "-v", "ON_ERROR_STOP=1", "-tA"], { input: sql, encoding: "utf8" });

async function api(session, method, path, body) {
  const r = await fetch(`${session.server}/api/v1${path}`, {
    method,
    headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${session.token}`, "X-Aquamarine-Account": session.account },
    ...(body && { body: JSON.stringify(body) })
  });
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  return r.status === 204 ? null : r.json();
}

const pad = (n) => String(n).padStart(2, "0");
const day = (offset) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };
// Monday of this week, as an offset from today.
const monday = -((new Date().getUTCDay() + 6) % 7);
const at = (offset, h, m = 0) => `${day(offset)}T${pad(h)}:${pad(m)}:00`;

async function seed() {
  execFileSync(process.execPath, [join(app, "script/drive.mjs"), "seed"], { stdio: "inherit", env: { ...process.env, XDG_STATE_HOME: stateHome, AQUAMARINE_DRIVE_DATABASE: database } });
  const session = JSON.parse(readFileSync(sessionFile, "utf8"));
  psql(`UPDATE users SET name = 'Sam' WHERE identity_id = (SELECT id FROM identities WHERE email_address = '${session.email}');`);
  const now = new Date(), h = now.getUTCHours();
  // The Now task started half an hour ago; the day runs around it.
  const start = Math.max(1, h) - 1;
  await api(session, "POST", "/pages", { title: "Call with Priya", icon: "📞", body: "Agreed the agenda for the launch deck. Beta numbers by Thursday.\n\n- Launch moves to Friday\n- Priya sends the pricing sheet" });
  await api(session, "POST", "/pages", { title: "Launch deck", icon: "🚀", body: `Slides for the launch on Friday. Agenda and numbers agreed in [[Call with Priya]]. #launch\n\n## Outline\n\n1. The problem: plans live in four different apps\n2. What we built and who it is for\n3. Demo: today, calendar, notes\n4. Pricing and the rollout plan\n\n## To do\n\n- [x] Collect the beta numbers\n- [x] Agree the agenda with Priya\n- [ ] Record the demo video\n- [ ] Rehearse on Thursday` });
  await api(session, "POST", "/pages", { title: "Garden plan", icon: "🌱", body: "Tomatoes along the fence, herbs by the door." });
  await api(session, "POST", "/pages", { title: "Weekly review", icon: "🗓️", body: "What went well, what to drop, what is next." });
  const project = await api(session, "POST", "/projects", { name: "Launch" });
  const home = await api(session, "POST", "/projects", { name: "Home" });
  const task = (body) => api(session, "POST", "/tasks", body);
  const done = async (body) => { const t = await task(body); await api(session, "POST", `/tasks/${t.id}/complete`); };
  await done({ title: "Reply to the beta testers", due_on: day(0), scheduled_at: at(0, Math.max(0, start - 3), 0), duration_minutes: 30, project_id: project.id });
  await done({ title: "Send the invoice", due_on: day(0), scheduled_at: at(0, Math.max(0, start - 2), 0), duration_minutes: 15 });
  await task({ title: "Write the launch report", due_on: day(0), scheduled_at: at(0, start, 30), duration_minutes: 90, project_id: project.id });
  await task({ title: "Review the release notes", due_on: day(0), scheduled_at: at(0, Math.min(22, start + 3), 0), duration_minutes: 30, project_id: project.id });
  for (const [title, minutes, p] of [["Renew the car insurance", 20, home], ["Book flights to Melbourne", 15, null], ["Refill prescriptions", 15, home], ["Plan the team offsite", 60, project], ["Look at standing desks", 30, home]]) {
    await task({ title, due_on: day(0), duration_minutes: minutes, ...(p && { project_id: p.id }) });
  }
  await task({ title: "Order seedlings", due_on: day(2), project_id: home.id });
  await task({ title: "Book a physio appointment", due_on: day(3) });
  await task({ title: "Draft the Q1 plan", due_on: day(4), project_id: project.id });
  await task({ title: "Fix the leaking tap", due_on: day(5), project_id: home.id });
  const event = (title, offset, h1, h2, m1 = 0) => api(session, "POST", "/calendar_events", { title, starts_at: `${at(offset, h1, m1)}Z`, ends_at: `${at(offset, h2, 0)}Z` });
  for (let d = 0; d < 5; d++) await api(session, "POST", "/calendar_events", { title: "Standup", starts_at: `${at(monday + d, 9, 30)}Z`, ends_at: `${at(monday + d, 9, 45)}Z` });
  await event("Sprint planning", monday, 10, 11, 30);
  await event("Design review", 0, Math.min(22, start + 2), Math.min(23, start + 3));
  await event("Lunch with Jo", monday + 1, 12, 13);
  await event("Dentist", monday + 3, 11, 12);
  await event("Team retro", monday + 3, 14, 15);
  await event("Lunch with Alex", monday + 4, 12, 13);
  await event("Farmers market", monday + 5, 9, 11);
  await event("Yoga", monday + 2, 18, 19);
  await event("Dinner at Mum's", monday + 6, 18, 20);
  console.log(`seeded the README week for ${session.email}`);
}

if (args[0] === "seed") {
  await seed();
  process.exit(0);
}
if (!existsSync(sessionFile)) {
  console.error("readme-shots: no session: run `node script/readme-shots.mjs seed` with script/drive-server running");
  process.exit(1);
}
const session = JSON.parse(readFileSync(sessionFile, "utf8"));

const icon = `data:image/svg+xml;base64,${readFileSync(join(repo, "crates/aquamarine-server/assets/site/icon.svg")).toString("base64")}`;
const mono = `data:font/woff2;base64,${readFileSync(join(repo, "crates/aquamarine-server/assets/site/geist-mono-latin.woff2")).toString("base64")}`;
const DUSK = "linear-gradient(180deg, #0a1633 0%, #1e3d6e 45%, #8294a8 68%, #ebae7e 84%, #e66c27 100%)";

// The app at `viewport`, at 2x, as a PNG data URL.
async function appShot(browser, url, route, viewport, scheme, prepare) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, colorScheme: scheme, timezoneId: "UTC", reducedMotion: "reduce" });
  await context.route("**/api/v1/live", (r) => r.abort());
  await context.addInitScript((s) => { try { localStorage.setItem("server", s.server); localStorage.setItem("token", s.token); localStorage.setItem("account", s.account); } catch { /* a sandboxed frame */ } }, session);
  const page = await context.newPage();
  await page.goto(`${url}#/${route}`, { timeout: 120000 });
  await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1500);
  if (prepare) await prepare(page);
  const png = await page.screenshot();
  await context.close();
  return `data:image/png;base64,${png.toString("base64")}`;
}

// Sets `html` on a page of `width` × `height` and saves it at 2x.
async function compose(browser, file, width, height, html) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
  await page.setContent(`<!doctype html><style>@font-face { font-family: "Geist Mono"; src: url(${mono}) format("woff2"); }
    html, body { margin: 0; width: ${width}px; height: ${height}px; overflow: hidden; background: ${DUSK}; font-family: system-ui, sans-serif; }
    .win { position: absolute; overflow: hidden; border-radius: 18px; box-shadow: 0 24px 64px rgb(0 0 0 / 0.35); }
    .win img { position: absolute; display: block; }</style>${html}`);
  await page.waitForLoadState("load");
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(out, file), omitBackground: false });
  await page.close();
}

async function main() {
  const { createServer } = await import("vite");
  const vite = await createServer({ root: app, logLevel: "error", server: { port: 0, strictPort: false, host: "127.0.0.1" } });
  await vite.listen();
  const url = vite.resolvedUrls.local[0];
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true });
  const pages = await api(session, "GET", "/pages");
  const deck = pages.find((p) => p.title === "Launch deck");
  try {
    const today = await appShot(browser, url, "today", { width: 1100, height: 760 }, "light");
    await compose(browser, "hero.png", 1280, 800, `
      <div style="position:absolute;top:58px;left:0;right:0;display:flex;justify-content:center;align-items:center;gap:20px">
        <img src="${icon}" style="width:64px;height:64px;border-radius:14px">
        <span style="font:600 64px/1 'Geist Mono', monospace;color:#f4ede4;letter-spacing:-0.02em">aquamarine</span></div>
      <div style="position:absolute;top:148px;left:0;right:0;text-align:center;font-size:24px;color:#e8e2da">A second brain on your own server</div>
      <div class="win" style="left:90px;top:228px;width:1100px;height:620px"><img src="${today}" style="left:0;top:0;width:1100px"></div>`);
    const calendar = await appShot(browser, url, "calendar", { width: 1160, height: 640 }, "dark");
    await compose(browser, "calendar.png", 1280, 720, `<div class="win" style="left:60px;top:60px;width:1160px;height:700px"><img src="${calendar}" style="left:0;top:0;width:1160px"></div>`);
    // The note's text column and the Lists pane's top left, with the window's
    // right edge; the case's top bar is cropped off.
    const note = await appShot(browser, url, deck ? `page/${deck.id}` : "pages", { width: 1280, height: 800 }, "light");
    await compose(browser, "notes.png", 640, 520, `<div class="win" style="left:-40px;top:56px;width:624px;height:520px"><img src="${note}" style="left:-380px;top:-48px;width:1280px"></div>`);
    const lists = await appShot(browser, url, "tasks", { width: 1280, height: 800 }, "light");
    await compose(browser, "lists.png", 640, 520, `<div class="win" style="left:-40px;top:56px;width:624px;height:520px"><img src="${lists}" style="left:-250px;top:-48px;width:1280px"></div>`);
  } finally {
    await browser.close();
    await vite.close();
  }
  console.log(`wrote hero.png, calendar.png, notes.png and lists.png to ${out}`);
}

await main();

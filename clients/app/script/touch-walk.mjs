// Walks the touch gestures in headless Chromium with real touch input (CDP
// Input.dispatchTouchEvent) against script/drive-server, saves a screenshot
// of each scene and prints a pass or fail line per scene from DOM checks.
//
//   node script/drive.mjs seed --long        once: a workspace with 300 tasks
//   node script/touch-walk.mjs [--size phone|tablet|eink|all] [--only <scene regex>] [--shots <dir>]
//
// Sizes: phone 390 × 844 and tablet 820 × 1180 at DPR 2, and e-ink 749 × 998
// at DPR 1.875 (the Nomad, script/eink/nomad.mjs, with the e-ink look and
// motion off), each with a touch screen. Every run adds its
// own canvases, events and note to drive.mjs's workspace, so runs don't
// depend on each other. Scenes:
//
//   lists-hold       a held task row takes the pressed tint, then lifts
//   lists-drag       the lifted row follows the finger, a gap opens, the drop moves it
//   hold-menu        a still hold opens the row's menu: a sheet with its title on a
//                    narrow screen, a menu under the row on a tablet
//   notes-hold       on a phone a Notes row is at least 44 px with no ⋯ button, and a
//                    still hold opens the row's menu without opening the note
//   keyboard-bar     a focused note docks the toolbar with 44 px buttons; More opens
//                    the second row; Hide keyboard blurs the editor
//   canvas-connect   Connect, then a tap on a card connects and a tap on a spot leaves
//                    a free end; the hint and an arrow's bar stay clear of the
//                    canvas's title and actions
//   canvas-connect-link  in connect mode a tap on a link in a card connects to the
//                    card and does not open the link
//   canvas-hit-line  an arrow takes a touch 16 px either side of its line
//   canvas-controls  the canvas toolbar and the zoom pill don't overlap
//   canvas-low-zoom  at a far zoom a drag from the right handle leaves an arrow
//   canvas-auto-pan  a card held at the edge pans the canvas
//   calendar-range   a hold-drag to the bottom edge draws a range and scrolls the hours
//                    (on a screen tall enough for every hour, only the range)
//   calendar-blocks  every timed block is at least 44 px tall
//
// AQUAMARINE_DRIVE_VITE_PORT and XDG_STATE_HOME work as for drive.mjs. Exits
// 1 when a scene fails or the page throws.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NOMAD } from "./eink/nomad.mjs";

const app = fileURLToPath(new URL("..", import.meta.url));
const state = join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "aquamarine-drive");
const sessionFile = join(state, "session.json");
const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const SIZES = {
  phone: { viewport: { width: 390, height: 844 } },
  tablet: { viewport: { width: 820, height: 1180 } },
  eink: { viewport: { width: NOMAD.width, height: NOMAD.height }, dpr: NOMAD.deviceScaleFactor, eink: true }
};
const which = option("--size", "all");
const sizes = which === "all" ? Object.keys(SIZES) : which.split(",");
if (sizes.some((s) => !SIZES[s])) { console.error(`touch-walk: --size takes ${Object.keys(SIZES).join(", ")} or all`); process.exit(1); }
const only = new RegExp(option("--only", "."));
const shots = option("--shots", join(state, "touch-walk"));
if (!existsSync(sessionFile)) { console.error("touch-walk: no session: run `node script/drive.mjs seed --long` with script/drive-server running"); process.exit(1); }
const session = JSON.parse(readFileSync(sessionFile, "utf8"));
mkdirSync(shots, { recursive: true });

async function api(method, path, body) {
  const res = await fetch(`${session.server}/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${session.token}`, "X-Aquamarine-Account": session.account, "Content-Type": "application/json", Accept: "application/json" },
    body: body && JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

// Fixtures of this run.
const stamp = Date.now().toString(36);
const today = new Date();
const at = (h) => { const x = new Date(today); x.setHours(Math.floor(h), (h % 1) * 60, 0, 0); return x.toISOString(); };
for (const [t, a, b] of [["Standup", 9, 9.25], ["Dentist", 13, 14], ["Short check", 16, 16.25]])
  await api("POST", "/calendar_events", { title: `${t} ${stamp}`, starts_at: at(a), ends_at: at(b) });
const note = await api("POST", "/pages", { title: `Touch note ${stamp}`, body: "A line to put the caret in.\n\n- An item" });
const board = () => api("POST", "/pages", { title: `Touch board ${stamp}`, kind: "canvas", body: JSON.stringify({
  nodes: [
    { id: "a1", type: "text", text: "# Launch plan\nShip the touch fixes first", x: 0, y: 0, width: 260, height: 120 },
    { id: "b2", type: "text", text: "Arrow fix", x: 420, y: 20, width: 200, height: 80 },
    { id: "c3", type: "text", text: "Keyboard toolbar", x: 60, y: 260, width: 220, height: 90 },
    { id: "d4", type: "text", text: "E-ink targets", x: 460, y: 280, width: 200, height: 100 }
  ],
  edges: [{ id: "e1", fromNode: "a1", toNode: "b2", fromSide: "right", toSide: "left" }]
}) });
const wide = () => api("POST", "/pages", { title: `Wide board ${stamp}`, kind: "canvas", body: JSON.stringify({
  nodes: [
    { id: "w1", type: "text", text: "Left", x: 0, y: 0, width: 200, height: 80 },
    { id: "w2", type: "text", text: "Middle", x: 1400, y: 600, width: 200, height: 80 },
    { id: "w3", type: "text", text: "Right", x: 2800, y: 1200, width: 200, height: 80 }
  ],
  edges: []
}) });

const { createServer } = await import("vite");
const vite = await createServer({ root: app, logLevel: "error", server: { port: Number(process.env.AQUAMARINE_DRIVE_VITE_PORT) || 0, host: "127.0.0.1" } });
await vite.listen();
const url = vite.resolvedUrls.local[0];
const { chromium } = await import("playwright-core");
const browser = await chromium.launch({ headless: true });
let failed = 0;

async function open(size, { fit = true } = {}) {
  const { viewport, dpr = 2, eink } = SIZES[size];
  const context = await browser.newContext({ viewport, deviceScaleFactor: dpr, hasTouch: true, isMobile: true });
  // The live stream would keep networkidle from ever arriving.
  await context.route("**/api/v1/live", (route) => route.abort());
  const page = await context.newPage();
  page.on("pageerror", (e) => { failed++; console.log(`  page error: ${e.message}`); });
  await page.addInitScript(([s, eink, fit]) => {
    try {
      if (localStorage.getItem("token") !== s.token) {
        localStorage.clear();
        localStorage.setItem("server", s.server);
        localStorage.setItem("token", s.token);
        localStorage.setItem("account", s.account);
      }
      if (eink) { localStorage.setItem("aquamarine.eink-look", "eink"); localStorage.setItem("aquamarine.motion", "off"); }
      localStorage.setItem("calendar_fit_day", fit ? "1" : "0");
    } catch { /* a sandboxed extension frame */ }
  }, [session, !!eink, fit]);
  const cdp = await context.newCDPSession(page);
  return { context, page, cdp };
}
const go = async (page, route) => {
  await page.goto(`${url}#/${route}`);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(800);
};
const touch = (cdp, type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i, radiusX: 8, radiusY: 8, force: 1 })) });
async function slide(page, cdp, from, to, steps = 10) {
  for (let i = 1; i <= steps; i++) {
    await touch(cdp, "touchMove", [[from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps]]);
    await page.waitForTimeout(16);
  }
}
const box = (page, sel) => page.locator(sel).first().boundingBox();
const middle = (b) => [b.x + b.width / 2, b.y + b.height / 2];

// Runs a scene in a fresh context; `check` collects failures, each one line.
async function scene(size, name, run, opts) {
  if (!only.test(name)) return;
  const { context, page, cdp } = await open(size, opts);
  const problems = [];
  const check = (ok, what) => { if (!ok) problems.push(what); };
  const shot = (step) => page.screenshot({ path: join(shots, `${size}-${name}${step ? `-${step}` : ""}.png`) });
  try {
    await run({ page, cdp, check, shot });
  } catch (e) {
    problems.push(`threw: ${e.message.split("\n")[0]}`);
    await shot("error").catch(() => {});
  }
  await context.close();
  if (problems.length) failed++;
  console.log(`${problems.length ? "FAIL" : "pass"} ${size} ${name}${problems.length ? `: ${problems.join("; ")}` : ""}`);
}

for (const size of sizes) {
  const narrow = SIZES[size].viewport.width < 768;
  const rows = (page) => page.evaluate(() => [...document.querySelectorAll("[data-lift]")].filter((r) => r.getBoundingClientRect().height).map((r) => r.dataset.taskId ?? r.textContent));

  await scene(size, "lists-hold", async ({ page, cdp, check, shot }) => {
    await go(page, "tasks");
    const row = page.locator("[data-lift]:visible").nth(1);
    const p = middle(await row.boundingBox());
    await touch(cdp, "touchStart", [p]);
    await page.waitForTimeout(120);
    check(await row.evaluate((el) => el.hasAttribute("data-pressed")), "no pressed tint at once");
    await shot("pressed");
    await page.waitForTimeout(450);
    check(await row.evaluate((el) => el.hasAttribute("data-lifted")), "not lifted after the hold");
    await shot("lifted");
    await touch(cdp, "touchEnd", []);
  });

  await scene(size, "lists-drag", async ({ page, cdp, check, shot }) => {
    await go(page, "tasks");
    const before = await rows(page);
    const row = page.locator("[data-lift]:visible").nth(1);
    const id = await row.evaluate((el) => el.dataset.taskId ?? el.textContent);
    const b = await row.boundingBox();
    const from = middle(b), to = [from[0], from[1] + b.height * 3.5];
    await touch(cdp, "touchStart", [from]);
    await page.waitForTimeout(550);
    await slide(page, cdp, from, to);
    await page.waitForTimeout(200);
    const during = await page.evaluate((id) => {
      const lifted = document.querySelector("[data-lifted]");
      return { dragging: document.documentElement.classList.contains("layout-drag"), gap: !!document.querySelector(".drag-gap"), liftedId: lifted?.dataset.taskId ?? lifted?.textContent, liftedY: lifted?.getBoundingClientRect().y, id };
    }, id);
    check(during.dragging, "no drag started");
    check(during.gap, "no gap opened");
    check(during.liftedId === id && Math.abs(during.liftedY - (b.y + b.height * 3.5)) < b.height, `the lifted row is not under the finger (${Math.round(during.liftedY)} vs ${Math.round(b.y + b.height * 3.5)})`);
    await shot("gap");
    await touch(cdp, "touchEnd", []);
    await page.waitForTimeout(600);
    const after = await rows(page);
    check(!(await page.evaluate(() => document.documentElement.classList.contains("layout-drag"))), "still dragging after the drop");
    check(after.indexOf(id) > before.indexOf(id), `the row did not move down (${before.indexOf(id)} -> ${after.indexOf(id)})`);
    await shot("dropped");
  });

  await scene(size, "hold-menu", async ({ page, cdp, check, shot }) => {
    await go(page, "tasks");
    const row = page.locator("[data-lift]:visible").nth(2);
    const b = await row.boundingBox();
    await touch(cdp, "touchStart", [middle(b)]);
    await page.waitForTimeout(700);
    await touch(cdp, "touchEnd", []);
    await page.waitForTimeout(400);
    const menu = await page.evaluate(() => {
      const m = document.querySelector("[role=menu]");
      if (!m) return null;
      const r = m.getBoundingClientRect();
      return { sheet: m.getAttribute("data-menu-sheet"), top: r.top, bottom: r.bottom, rowHeight: m.querySelector("[role=menuitem]")?.getBoundingClientRect().height };
    });
    check(!!menu, "no menu");
    check(!(await page.locator("[role=dialog]").count()), "the task opened as well");
    if (menu && narrow) {
      check(!!menu.sheet && (await row.textContent()).includes(menu.sheet), `not a sheet with the task's title (${menu.sheet})`);
      check(Math.abs(menu.bottom - SIZES[size].viewport.height) < 2, "the sheet is not on the bottom edge");
      check(menu.rowHeight >= 48, `sheet rows ${menu.rowHeight} px`);
    } else if (menu) {
      check(menu.sheet === null, "a sheet on a tablet");
      check(Math.abs(menu.top - (b.y + b.height)) < 48 || Math.abs(menu.bottom - b.y) < 48, `the menu is not at the row (${Math.round(menu.top)} vs row ${Math.round(b.y)}..${Math.round(b.y + b.height)})`);
      check(menu.rowHeight >= 44, `menu rows ${menu.rowHeight} px`);
    }
    await shot();
  });

  await scene(size, "notes-hold", async ({ page, cdp, check, shot }) => {
    // The list view, not e-ink's default gallery; Notes reads it when it opens.
    await go(page, "today");
    await page.evaluate(() => localStorage.setItem("aquamarine.notes-view", "list"));
    await go(page, "pages");
    const row = page.locator(".page-tree .tree-row.note:visible").first();
    const b = await row.boundingBox();
    if (narrow) {
      check(b.height >= 44, `rows ${Math.round(b.height)} px`);
      check(!(await row.locator(".tree-menu").isVisible()), "the row still shows its ⋯ button");
    }
    await touch(cdp, "touchStart", [middle(b)]);
    await page.waitForTimeout(700);
    await touch(cdp, "touchEnd", []);
    await page.waitForTimeout(400);
    const items = await page.locator("[role=menu] [role=menuitem]").allTextContents();
    check(items.some((t) => t.includes("Rename")), `no row menu (${items.join(", ")})`);
    check(page.url().includes("#/pages"), "the note opened as well");
    await shot();
  });

  await scene(size, "keyboard-bar", async ({ page, check, shot }) => {
    await go(page, `page/${note.id}`);
    const ed = await box(page, ".ProseMirror");
    await page.touchscreen.tap(ed.x + 40, ed.y + 12);
    await page.waitForTimeout(400);
    // No on-screen keyboard in emulation: shrink the window as Android does.
    const vp = page.viewportSize();
    await page.setViewportSize({ width: vp.width, height: Math.round(vp.height * 0.6) });
    await page.waitForTimeout(600);
    const bar = () => page.evaluate(() => {
      const m = document.querySelector(".format-menu.docked");
      if (!m) return null;
      const buttons = [...m.querySelectorAll("button")].filter((b) => b.getBoundingClientRect().width);
      return { bottom: m.getBoundingClientRect().bottom, small: buttons.filter((b) => b.getBoundingClientRect().height < 44).map((b) => b.getAttribute("aria-label")), labels: buttons.map((b) => b.getAttribute("aria-label")), more: !!m.querySelector(".format-more") };
    });
    const docked = await bar();
    check(!!docked, "no docked toolbar");
    if (docked) {
      check(docked.bottom <= page.viewportSize().height + 1, "the toolbar is below the window");
      check(!docked.small.length, `buttons under 44 px: ${docked.small.join(", ")}`);
      // A phone puts the text styles under More; a wider screen shows them in the one row.
      for (const label of ["Undo", "Hide keyboard", narrow ? "More formatting" : "Bold"]) check(docked.labels.includes(label), `no ${label}`);
    }
    await shot("docked");
    if (narrow) {
      await page.getByRole("button", { name: "More formatting" }).tap();
      await page.waitForTimeout(300);
      check((await bar())?.more, "More opened nothing");
      check(await page.evaluate(() => document.activeElement?.closest(".ProseMirror") !== null), "More took the focus from the editor");
      await shot("more");
    }
    await page.getByRole("button", { name: "Hide keyboard" }).tap();
    await page.waitForTimeout(300);
    check(await page.evaluate(() => !document.activeElement?.closest(".ProseMirror")), "Hide keyboard left the editor focused");
  });

  const canvas = await board();
  // A point on the canvas near its left edge, below the cards of these boards.
  const emptySpot = async (page) => { const s = await box(page, ".canvas-surface"); return [s.x + 16, s.y + s.height * 0.7]; };
  const edges = (page) =>page.evaluate(() => document.querySelectorAll(".canvas-edges [data-edge]").length);
  // Where a bar sits against the canvas's floating title and actions.
  const clearOfHead = (page) => page.evaluate(() => {
    const bar = document.querySelector(".canvas-selection-bar")?.getBoundingClientRect();
    if (!bar) return "no bar";
    const parts = [...document.querySelectorAll(".canvas-head > *")];
    if (!parts.length) return "no canvas title and actions found";
    const hit = parts.map((el) => el.getBoundingClientRect()).find((r) => r.width && bar.x < r.right && r.x < bar.right && bar.y < r.bottom && r.y < bar.bottom);
    return hit ? `the bar (${Math.round(bar.y)}..${Math.round(bar.bottom)}) covers the head (..${Math.round(hit.bottom)})` : "";
  });

  await scene(size, "canvas-connect", async ({ page, cdp, check, shot }) => {
    await go(page, `page/${canvas.id}`);
    const tap = async (sel, dy = 0) => { const b = await box(page, sel); await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2 + dy); await page.waitForTimeout(400); };
    await tap('[data-node="c3"]');
    await page.getByRole("button", { name: "Connect" }).tap();
    await page.waitForTimeout(300);
    const hint = await page.evaluate(() => document.querySelector('[role=toolbar][aria-label="Connect"]')?.textContent);
    check(hint?.includes("Tap a card or a spot"), "no connect hint");
    check(!(await clearOfHead(page)), `hint: ${await clearOfHead(page)}`);
    await shot("hint");
    const n0 = await edges(page);
    await tap('[data-node="d4"]');
    check((await edges(page)) === n0 + 1, "a tap on a card did not connect");
    await tap('[data-node="b2"]');
    await page.getByRole("button", { name: "Connect" }).tap();
    await page.waitForTimeout(300);
    const b2 = await box(page, '[data-node="b2"]');
    await page.touchscreen.tap(b2.x + b2.width / 2, b2.y + b2.height + 140);
    await page.waitForTimeout(400);
    check((await edges(page)) === n0 + 2, "a tap on a spot left no free end");
    // A finger pans e1 up to just under the title and actions, then taps it.
    const head = await page.evaluate(() => Math.max(...[...document.querySelectorAll(".canvas-head > *")].map((el) => el.getBoundingClientRect().bottom)));
    check(head > 0, "no canvas title and actions found");
    const line = await box(page, '[data-edge="e1"] polyline.hit');
    const lift = line.y + line.height / 2 - head - 30;
    const start = await emptySpot(page);
    await touch(cdp, "touchStart", [start]);
    await slide(page, cdp, start, [start[0], start[1] - lift]);
    await touch(cdp, "touchEnd", []);
    await page.waitForTimeout(400);
    await page.touchscreen.tap(...middle(await box(page, '[data-edge="e1"] polyline.hit')));
    await page.waitForTimeout(400);
    check(await page.evaluate(() => !!document.querySelector('[role=toolbar][aria-label="Selection"]')), "a tap on the arrow selected nothing");
    check(!(await clearOfHead(page)), `arrow bar: ${await clearOfHead(page)}`);
    await shot("arrow-bar");
  });

  // Close up, so the link card draws its link.
  const linkBoard = await api("POST", "/pages", { title: `Link board ${stamp}`, kind: "canvas", body: JSON.stringify({
    nodes: [
      { id: "t1", type: "text", text: "From here", x: 0, y: 0, width: 200, height: 80 },
      { id: "l2", type: "link", url: "https://example.com/touch", x: 0, y: 160, width: 200, height: 80 }
    ],
    edges: []
  }) });
  await scene(size, "canvas-connect-link", async ({ page, check, shot }) => {
    await go(page, `page/${linkBoard.id}`);
    await page.touchscreen.tap(...middle(await box(page, '[data-node="t1"]')));
    await page.waitForTimeout(400);
    await page.getByRole("button", { name: "Connect" }).tap();
    await page.waitForTimeout(300);
    const pages = page.context().pages().length;
    const hash = await page.evaluate(() => location.hash);
    await page.touchscreen.tap(...middle(await box(page, '[data-node="l2"] a')));
    await page.waitForTimeout(600);
    check((await edges(page)) === 1, "a tap on a link in a card did not connect");
    check(page.context().pages().length === pages && (await page.evaluate(() => location.hash)) === hash, "the link opened");
    // A stylus or a mouse sends no touch events and captures no pointer. A tap
    // on empty space first, as the arrow's bar covers t1.
    await page.touchscreen.tap(...(await emptySpot(page)));
    await page.waitForTimeout(400);
    await page.touchscreen.tap(...middle(await box(page, '[data-node="t1"]')));
    await page.waitForTimeout(400);
    await page.getByRole("button", { name: "Connect" }).tap();
    await page.waitForTimeout(300);
    await page.mouse.click(...middle(await box(page, '[data-node="l2"] a')));
    await page.waitForTimeout(600);
    check((await edges(page)) === 2, "a click on a link in a card did not connect");
    check(page.context().pages().length === pages && (await page.evaluate(() => location.hash)) === hash, "the link opened on a click");
    await shot();
  });

  await scene(size, "canvas-hit-line", async ({ page, check, shot }) => {
    await go(page, `page/${canvas.id}`);
    const probe = await page.evaluate(() => {
      const line = document.querySelector('[data-edge="e1"] polyline.hit');
      const r = line.getBoundingClientRect();
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      let covered = 0;
      for (let d = -24; d <= 24; d++) if (document.elementFromPoint(x, y + d) === line) covered++;
      return covered;
    });
    check(probe >= 31, `the arrow takes a touch over ${probe} px`);
    await shot();
  });

  await scene(size, "canvas-controls", async ({ page, check, shot }) => {
    await go(page, `page/${canvas.id}`);
    // The toolbar's controls, not its box: on phones and e-ink the box is a
    // full-width strip that the zoom control sits on.
    const rects = await page.evaluate(() => [".canvas-ink-tools > :last-child", ".canvas-zoom"].map((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && { x: r.x, right: r.right, y: r.y, bottom: r.bottom }; }));
    check(rects.every(Boolean), "no toolbar or zoom pill");
    const [tools, zoom] = rects;
    if (tools && zoom) check(!(tools.x < zoom.right && zoom.x < tools.right && tools.y < zoom.bottom && zoom.y < tools.bottom), `the toolbar (..${Math.round(tools.right)}) runs under the zoom pill (${Math.round(zoom.x)}..)`);
    await shot();
  });

  const far = await wide();
  await scene(size, "canvas-low-zoom", async ({ page, cdp, check, shot }) => {
    await go(page, `page/${far.id}`);
    // A tablet opens it so far out that cards are drawn as plain rectangles.
    for (let i = 0; i < 6 && !(await page.locator('[data-node="w2"]:visible').count()); i++) {
      await page.locator(".canvas-surface").focus();
      await page.keyboard.press("=");
      await page.waitForTimeout(400);
    }
    const w2 = await box(page, '[data-node="w2"]');
    await page.touchscreen.tap(...middle(w2));
    await page.waitForTimeout(400);
    const right = await page.evaluate(() => { const r = document.querySelector('[data-node="w2"] [data-handle="right"]')?.getBoundingClientRect(); return r && [r.x + r.width / 2, r.y + r.height / 2]; });
    check(!!right, "no right handle");
    if (!right) return;
    const n0 = await edges(page);
    await touch(cdp, "touchStart", [right]);
    await slide(page, cdp, right, [right[0] - 30, right[1] + 100]);
    check(await page.evaluate(() => !!document.querySelector(".canvas-edge-draft")), "no arrow followed the finger");
    await shot();
    await touch(cdp, "touchEnd", []);
    await page.waitForTimeout(400);
    check((await edges(page)) === n0 + 1, "the drag from the right handle left no arrow");
  });

  await scene(size, "canvas-auto-pan", async ({ page, cdp, check, shot }) => {
    await go(page, `page/${canvas.id}`);
    const c3 = await box(page, '[data-node="c3"]');
    const world = () => page.evaluate(() => document.querySelector(".canvas-world").style.transform);
    const t0 = await world();
    const from = [c3.x + 20, c3.y + 20];
    await touch(cdp, "touchStart", [from]);
    await page.waitForTimeout(550);
    await slide(page, cdp, from, [SIZES[size].viewport.width - 10, from[1]]);
    await page.waitForTimeout(700);
    check((await world()) !== t0, "the canvas did not pan");
    await shot();
    await touch(cdp, "touchEnd", []);
  });

  await scene(size, "calendar-range", async ({ page, cdp, check, shot }) => {
    await go(page, "calendar");
    const scroller = await page.evaluate(() => {
      for (let el = document.querySelector(".week .col"); el; el = el.parentElement) {
        if (/auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight) { el.dataset.walkScroller = ""; el.scrollTop = 0; return { bottom: el.getBoundingClientRect().bottom }; }
      }
      return null;
    });
    const col = await page.locator(".week .col").last().boundingBox();
    // A tall screen shows every hour, so there is nothing to scroll.
    if (!scroller) console.log(`  ${size} calendar-range: the hours fit, so only the range is checked`);
    const x = col.x + col.width - 12, top = Math.max(col.y + 20, 220);
    await touch(cdp, "touchStart", [[x, top]]);
    await page.waitForTimeout(550);
    await slide(page, cdp, [x, top], [x, (scroller?.bottom ?? col.y + col.height) - 16]);
    await page.waitForTimeout(400);
    const during = await page.evaluate(() => ({ scrolled: document.querySelector("[data-walk-scroller]")?.scrollTop, range: document.querySelector(".week .block.selecting")?.getBoundingClientRect().height ?? 0 }));
    check(during.range > 100, `no range drawn (${Math.round(during.range)} px)`);
    if (scroller) check(during.scrolled > 0, "the hours did not scroll at the edge");
    await shot();
    await touch(cdp, "touchEnd", []);
    await page.waitForTimeout(300);
    await page.keyboard.press("Escape");
  }, { fit: false });

  await scene(size, "calendar-blocks", async ({ page, check, shot }) => {
    await go(page, "calendar");
    const small = await page.evaluate(() => [...document.querySelectorAll(".week .col .block.event:not(.selecting)")].map((b) => [b.textContent.trim().slice(0, 20), Math.round(b.getBoundingClientRect().height)]).filter(([, h]) => h < 44));
    check(await page.locator(".week .col .block.event").count(), "no blocks");
    check(!small.length, `blocks under 44 px: ${small.map(([t, h]) => `${t} ${h}`).join(", ")}`);
    await shot();
  });
}

await browser.close();
await vite.close();
console.log(failed ? `${failed} failed; shots in ${shots}` : `all passed; shots in ${shots}`);
process.exit(failed ? 1 : 0);

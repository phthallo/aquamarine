// Drives the web app in headless Chromium against script/drive-server, so an
// agent can check a change by using it and keep a screenshot as proof.
//
//   node script/drive.mjs seed [--ai] [--long] [--set hackathon|coursework]
//   node script/drive.mjs perf    timings for docs/performance-history.md
//   node script/drive.mjs [--size 1280x800] [--dpr 1] [--touch] [--video <dir>] <step>...
//
// AQUAMARINE_DRIVE_VITE_PORT runs Vite on that port instead of 5173, so
// agents driving at once don't collide. AQUAMARINE_DRIVE_AI_PORT moves the
// stand-in model off 3972; give the same value to seed and to every drive.
//
// seed makes a user with a workspace in drive-server's database and keeps its
// session. --ai turns AI on and adds a provider that answers from a stand-in
// model this script serves on 127.0.0.1:3972 while it drives; a prompt with
// DRIVE-SET or DRIVE-LONG gets a set of proposed changes. --long adds a
// long note and 300 tasks. --set finishes onboarding with that starter set
// (onboarding.rs STARTER_SETS). --video records the run as a WebM in <dir>.
// --dpr sets the device pixel ratio, and --touch makes the page a touch
// screen (hover: none, pointer: coarse), as on a phone or a Supernote.
// Steps run in order in one browser:
//
//   demo                    open /demo (demo.html) instead of the seeded
//                           workspace; as the first step, needs no seed or
//                           drive-server. Later go steps open its routes
//   go <route>              open #/<route>, e.g. go today, go settings/account
//   click <name>            click the button, link, tab, menu item or checkbox with this accessible name
//   fill <label> <text>     type into the field with this label or placeholder
//   press <key>             press a key, e.g. Enter, Control+k
//   type <text>             type at the focus, key by key; \n is Enter
//   wait <ms>
//   resize <w>x<h>          change the window size, as when a tablet is turned
//   snapshot               print the accessibility tree of the page
//   screenshot <path>       save a PNG
//   eink                    turn on the e-ink look and motion off (eink.ts) and
//                           reload; from then on the page is drawn in 16 greys
//                           like the Supernote's panel, and each go and
//                           screenshot fails if an animation is still running
//                           after one second
//   explore <steps> <seed>  click random controls, sometimes typing or pressing
//                           Escape; stops on a page error or a 5xx answer. The
//                           same seed replays the same run on a fresh `seed`.
//
// Page errors and failed API calls are printed as they happen, and a step
// that fails exits 1 after saving a screenshot next to the state folder.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
const state = join(process.env.XDG_STATE_HOME || join(homedir(), ".local/state"), "aquamarine-drive");
const sessionFile = join(state, "session.json");
const server = `http://${process.env.AQUAMARINE_DRIVE_BIND || "127.0.0.1:3971"}`;

function fail(message) {
  console.error(`drive: ${message}`);
  process.exit(1);
}

// script/drive-server writes the name of its database to the state folder.
function database() {
  if (process.env.AQUAMARINE_DRIVE_DATABASE) return process.env.AQUAMARINE_DRIVE_DATABASE;
  const file = join(state, "database");
  if (!existsSync(file)) fail(`${file} is missing: start script/drive-server with the same XDG_STATE_HOME`);
  return readFileSync(file, "utf8").trim();
}

function psql(sql) {
  return execFileSync("podman", ["exec", "-i", "aquamarine-pg", "psql", "-U", "aquamarine", "-d", database(), "-v", "ON_ERROR_STOP=1", "-tA"], { input: sql, encoding: "utf8" }).trim();
}

const AI_PORT = Number(process.env.AQUAMARINE_DRIVE_AI_PORT) || 3972;
// Controls explore never clicks: they end the session or lose the seeded data.
const AVOID = "sign out|log out|delete|remove|leave|revoke|disconnect|reset|erase|forget|empty trash|download|export|install|update now|restart";

async function api(session, method, path, body) {
  const res = await fetch(`${session.server}/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${session.token}`, "X-Aquamarine-Account": session.account, "Content-Type": "application/json", Accept: "application/json" },
    body: body && JSON.stringify(body)
  }).catch((e) => fail(`${session.server} is not reachable (${e.cause?.code ?? e.message}): start script/drive-server`));
  if (!res.ok) fail(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

async function seed(options) {
  const set = options.includes("--set") ? options[options.indexOf("--set") + 1] : null;
  if (set != null && !["hackathon", "coursework"].includes(set)) fail("--set needs hackathon or coursework");
  const token = randomBytes(18).toString("hex");
  const digest = createHash("sha256").update(token).digest("hex");
  const email = `drive-${randomBytes(6).toString("hex")}@drive.test`;
  const account = psql(`
    WITH identity AS (
      INSERT INTO identities (email_address, created_at, updated_at) VALUES ('${email}', now(), now()) RETURNING id
    ), person AS (
      INSERT INTO users (identity_id, name, timezone, created_at, updated_at) SELECT id, 'Kim', 'UTC', now(), now() FROM identity RETURNING id
    ), workspace AS (
      INSERT INTO accounts (name, preferences, onboarded_at, created_at, updated_at) VALUES ('Kim''s workspace', '{"timezone": "UTC"}', ${set ? "NULL" : "now()"}, now(), now()) RETURNING id
    ), member AS (
      INSERT INTO memberships (user_id, account_id, role, created_at, updated_at) SELECT person.id, workspace.id, 2, now(), now() FROM person, workspace
    ), session AS (
      INSERT INTO sessions (identity_id, token, kind, name, interactive, created_at, updated_at) SELECT id, '${digest}', 'device', 'Drive', true, now(), now() FROM identity
    )
    SELECT id FROM workspace;`).split("\n").pop();
  const session = { server, token, account, email, ai: options.includes("--ai") };
  // Finishing onboarding with a starter set (onboarding.rs STARTER_SETS)
  // makes its records, as the demo shows them.
  if (set) await api(session, "PATCH", "/onboarding", { step: "first", starter: set });
  if (session.ai) {
    psql(`UPDATE users SET ai_enabled = true WHERE identity_id = (SELECT id FROM identities WHERE email_address = '${email}');`);
    await api(session, "POST", "/ai/providers", { name: "Drive stand-in", kind: "openai", base_url: `http://127.0.0.1:${AI_PORT}/v1`, model: "drive", api_key: "sk-drive", selected: true });
  }
  if (options.includes("--long")) {
    const sections = Array.from({ length: 150 }, (_, i) => `## Section ${i + 1}\n\nA paragraph long enough to wrap across several lines in the editor, with **bold**, *italic*, \`code\` and a [link](https://example.com/${i}).\n\n- An item\n  - A nested item\n- [ ] An open checkbox\n\n> A quote that runs on long enough to wrap.\n`);
    await api(session, "POST", "/pages", { title: "Long note", body: sections.join("\n") });
    const project = await api(session, "POST", "/projects", { name: "Long list", color: "blue" });
    for (let i = 1; i <= 300; i++) await api(session, "POST", "/tasks", { title: `Task ${i} with a title of typical length`, project_id: project.id, priority: i % 4 });
  }
  mkdirSync(state, { recursive: true });
  writeFileSync(sessionFile, JSON.stringify(session, null, 2), { mode: 0o600 });
  console.log(`seeded ${email}, workspace ${account}${session.ai ? ", AI on" : ""}${options.includes("--long") ? ", long note and 300 tasks" : ""}${set ? `, ${set} starter set` : ""}`);
}

// Tool calls the stand-in model makes for a prompt with DRIVE-SET (a note,
// then a task on it) or DRIVE-LONG (12 tasks), so a change set can be driven.
function standInCalls(request) {
  const messages = Array.isArray(request.messages) ? request.messages : [];
  const asked = JSON.stringify(messages.filter((m) => m.role === "user"));
  const results = messages.filter((m) => m.role === "tool");
  const call = (name, args, i = 0) => ({ id: `call_${results.length}_${i}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
  if (!request.tools) return null;
  if (asked.includes("DRIVE-SET")) {
    if (results.length === 0) return [call("notes_create", { title: "Lisbon trip", body: "Flights on Friday." })];
    const made = /change ([0-9a-f-]{36})/.exec(String(results[0].content))?.[1];
    if (results.length === 1 && made) return [call("tasks_create", { title: "Book the train to Sintra", page_id: `new:${made}` })];
  }
  if (asked.includes("DRIVE-LONG") && results.length === 0) {
    return Array.from({ length: 12 }, (_, i) => call("tasks_create", { title: `Pack item ${i + 1}` }, i));
  }
  return null;
}

// An OpenAI-style chat completions endpoint that gives one fixed answer,
// streamed when the request asks for it.
async function standInModel() {
  const { createServer } = await import("node:http");
  const answer = "This is the stand-in model from script/drive.mjs.";
  const model = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const request = (() => { try { return JSON.parse(body); } catch { return {}; } })();
      const stream = request.stream === true;
      const calls = standInCalls(request);
      if (!stream) {
        res.writeHead(200, { "Content-Type": "application/json" });
        const message = calls ? { role: "assistant", content: null, tool_calls: calls } : { role: "assistant", content: answer };
        res.end(JSON.stringify({ choices: [{ index: 0, message, finish_reason: calls ? "tool_calls" : "stop" }] }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (calls) {
        const deltas = calls.map((c, index) => ({ index, ...c }));
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: "assistant", tool_calls: deltas } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\n`);
        res.end("data: [DONE]\n\n");
        return;
      }
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { role: "assistant", content: answer } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise((resolve, reject) => model.once("error", reject).listen(AI_PORT, "127.0.0.1", resolve));
  return model;
}

async function drive(args) {
  let size = { width: 1280, height: 800 };
  let video = null;
  let dpr = 1;
  let touch = false;
  for (;;) {
    if (args[0] === "--size") {
      const [width, height] = args[1].split("x").map(Number);
      size = { width, height };
    } else if (args[0] === "--dpr") {
      dpr = Number(args[1]);
      if (!(dpr > 0)) fail("--dpr needs a number");
    } else if (args[0] === "--touch") {
      touch = true;
      args = args.slice(1);
      continue;
    } else if (args[0] === "--video") {
      video = args[1];
      if (!video) fail("--video needs a folder");
    } else break;
    args = args.slice(2);
  }
  // Steps that start with `demo` drive /demo, which needs no session or server.
  const demo = args[0] === "demo";
  if (!demo && !existsSync(sessionFile)) fail("no session: run `node script/drive.mjs seed` with script/drive-server running");
  if (!existsSync(join(app, "src/wasm/aquamarine_wasm.js"))) fail("src/wasm is missing: run `pnpm build:wasm`");
  const session = demo ? null : JSON.parse(readFileSync(sessionFile, "utf8"));
  const model = session?.ai ? await standInModel().catch((e) => fail(`the stand-in model could not listen on ${AI_PORT}: ${e.message}`)) : null;

  const { createServer } = await import("vite");
  // Port 0 means Vite's default, 5173, which another driver may hold.
  const vite = await createServer({ root: app, logLevel: "error", server: { port: Number(process.env.AQUAMARINE_DRIVE_VITE_PORT) || 0, host: "127.0.0.1" } });
  await vite.listen();
  const url = vite.resolvedUrls.local[0];

  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: size, deviceScaleFactor: dpr, ...(touch && { hasTouch: true, isMobile: true }), ...(video && { recordVideo: { dir: video, size } }) });
  // The live stream never ends, so a networkidle wait would never return;
  // without it the app asks for changes instead.
  await context.route("**/api/v1/live", (route) => route.abort());
  const page = await context.newPage();
  // What explore stops on: a page error or a server error.
  const faults = [];
  page.on("pageerror", (e) => { console.log(`page error: ${e.message}`); faults.push(`page error: ${e.message}`); });
  page.on("console", (m) => { if (m.type() === "error") console.log(`console error: ${m.text()}`); });
  page.on("response", (r) => {
    if (!r.url().startsWith(server) || r.status() < 400) return;
    const line = `${r.status()} ${r.request().method()} ${r.url().slice(server.length)}`;
    console.log(line);
    // 502 is the server saying the AI provider failed, which the stand-in
    // model does for any request that wants structured output.
    if (r.status() >= 500 && r.status() !== 502) faults.push(line);
  });
  // Links that open a new window are closed at once.
  context.on("page", (p) => { if (p !== page) void p.close(); });
  // Init scripts also run in the sandboxed extension frames, which have no localStorage.
  if (session) await page.addInitScript((s) => {
    try {
      if (localStorage.getItem("token") !== s.token) {
        localStorage.clear();
        localStorage.setItem("server", s.server);
        localStorage.setItem("token", s.token);
        localStorage.setItem("account", s.account);
      }
    } catch { /* a sandboxed frame */ }
  }, session);
  // The page `go` opens routes in: the app, or demo.html once `demo` ran.
  let entry = url;
  if (!demo) await page.goto(url);

  const target = (name) =>
    page.getByRole("button", { name, exact: true })
      .or(page.getByRole("link", { name, exact: true }))
      .or(page.getByRole("tab", { name, exact: true }))
      .or(page.getByRole("menuitem", { name, exact: true }))
      .or(page.getByRole("menuitemradio", { name, exact: true }))
      .or(page.getByRole("checkbox", { name, exact: true }))
      .or(page.getByRole("switch", { name, exact: true }))
      .or(page.getByRole("treeitem", { name, exact: true }))
      .or(page.getByRole("option", { name, exact: true }))
      .first();

  // The Supernote's panel: grey, then 16 flat levels.
  let eink = false;
  const einkFrame = async () => {
    await page.evaluate(() => {
      if (document.getElementById("drive-eink-16")) return;
      const levels = Array.from({ length: 16 }, (_, i) => (i / 15).toFixed(4)).join(" ");
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.id = "drive-eink-16";
      svg.setAttribute("width", "0");
      svg.setAttribute("height", "0");
      svg.style.position = "absolute";
      svg.innerHTML = `<filter id="eink-16" color-interpolation-filters="sRGB"><feColorMatrix type="saturate" values="0"/><feComponentTransfer>${["R", "G", "B"].map((c) => `<feFunc${c} type="discrete" tableValues="${levels}"/>`).join("")}</feComponentTransfer></filter>`;
      document.body.append(svg);
      document.documentElement.style.filter = "grayscale(1) url(#eink-16)";
    });
    await page.waitForTimeout(1000);
    const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running").map((a) => {
      const el = /** @type {KeyframeEffect} */ (a.effect)?.target;
      const name = /** @type {any} */ (a).animationName || /** @type {any} */ (a).transitionProperty || a.constructor.name;
      const timing = a.effect?.getComputedTiming();
      const at = `${Math.round(Number(a.currentTime))}/${timing?.delay}+${timing?.duration}ms`;
      return `${name} (${at}) on ${el ? `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : ""}` : "?"}`;
    }));
    if (running.length) throw new Error(`eink: ${running.length} animation(s) still running after 1s: ${running.join("; ")}`);
  };

  const steps = {
    go: async (route) => {
      await page.goto(`${entry}#/${route}`);
      await page.waitForLoadState("networkidle");
      if (eink) await einkFrame();
    },
    demo: async () => {
      entry = `${url}demo.html`;
      await page.goto(entry);
      await page.waitForLoadState("networkidle");
      if (eink) await einkFrame();
    },
    eink: async () => {
      await page.addInitScript(() => {
        try {
          localStorage.setItem("aquamarine.eink-look", "eink");
          localStorage.setItem("aquamarine.motion", "off");
        } catch { /* a sandboxed frame */ }
      });
      eink = true;
      await page.reload();
      await page.waitForLoadState("networkidle");
      await einkFrame();
    },
    click: async (name) => target(name).click({ timeout: 5000 }),
    fill: async (label, text) => page.getByLabel(label, { exact: true }).or(page.getByPlaceholder(label, { exact: true })).first().fill(text, { timeout: 5000 }),
    press: async (key) => page.keyboard.press(key),
    type: async (text) => page.keyboard.type(text.replaceAll("\\n", "\n"), { delay: 5 }),
    wait: async (ms) => page.waitForTimeout(Number(ms)),
    resize: async (size) => {
      const [width, height] = size.split("x").map(Number);
      if (!width || !height) throw new Error(`resize: give WxH, not ${size}`);
      await page.setViewportSize({ width, height });
      // Two frames: the resize observers run, then what they changed is drawn.
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    },
    snapshot: async () => console.log(await page.locator("body").ariaSnapshot()),
    screenshot: async (path) => {
      if (eink) await einkFrame();
      await page.screenshot({ path });
      console.log(`saved ${path}`);
    },
    explore: async (count, seed) => {
      let s = Number(seed) || 1;
      const random = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
      const trail = [];
      for (let i = 0; i < Number(count); i++) {
        const controls = await page.locator("button, a[href], [role=tab], [role=menuitem], [role=checkbox], [role=switch], input[type=checkbox]").evaluateAll((all, avoid) => {
          const re = new RegExp(avoid, "i");
          // With a modal open, only its own controls can be reached.
          const modals = [...document.querySelectorAll("dialog[open], [role=dialog][aria-modal=true], [role=alertdialog]")];
          const modal = modals.at(-1);
          return all.flatMap((el, index) => {
            if (modal && !modal.contains(el)) return [];
            const box = el.getBoundingClientRect();
            const name = (el.getAttribute("aria-label") || el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 60);
            const visible = box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[inert]");
            return visible && !el.disabled && name && !re.test(name) ? [{ index, name }] : [];
          });
        }, AVOID);
        const roll = random();
        let action;
        if (!controls.length || roll < 0.08) {
          action = "press Escape";
          await page.keyboard.press("Escape");
        } else {
          const pick = controls[Math.floor(random() * controls.length)];
          action = `click "${pick.name}"`;
          const clicked = await page.locator("button, a[href], [role=tab], [role=menuitem], [role=checkbox], [role=switch], input[type=checkbox]").nth(pick.index).click({ timeout: 2000 }).then(() => true, () => false);
          if (!clicked) action += " (not clickable)";
          const typing = clicked && await page.evaluate(() => document.activeElement?.matches("input:not([type=checkbox]), textarea, [contenteditable=true]") ?? false);
          if (typing && random() < 0.5) {
            await page.keyboard.type(`explore ${i}`);
            action += `, type "explore ${i}"`;
          }
        }
        await page.waitForTimeout(150);
        trail.push(action);
        console.log(`  ${i + 1}. ${action}  (${new URL(page.url()).hash || "#/"})`);
        if (faults.length) throw new Error(`explore ${count} ${seed} stopped after step ${i + 1}: ${faults.join("; ")}\n${trail.map((t, n) => `  ${n + 1}. ${t}`).join("\n")}`);
      }
    }
  };

  let code = 0;
  try {
    for (let i = 0; i < args.length;) {
      const step = steps[args[i]];
      if (!step) throw new Error(`unknown step "${args[i]}"`);
      const params = args.slice(i + 1, i + 1 + step.length);
      if (params.length < step.length) throw new Error(`${args[i]} needs ${step.length} argument(s)`);
      console.log(`> ${args[i]} ${params.join(" ")}`);
      await step(...params);
      i += 1 + step.length;
    }
  } catch (e) {
    const path = join(state, "failed.png");
    await page.screenshot({ path }).catch(() => {});
    console.error(`drive: ${e.message.split("\n")[0]} (screenshot: ${path})`);
    code = 1;
  }
  await context.close();
  if (video) console.log(`video: ${await page.video().path()}`);
  await browser.close();
  await vite.close();
  model?.close();
  process.exit(code);
}

// Times the production build on the `seed --long` workspace, best of RUNS
// fresh browser profiles, and prints one row for docs/performance-history.md.
async function perf() {
  const RUNS = 3;
  if (!existsSync(sessionFile)) fail("no session: run `node script/drive.mjs seed --long` with script/drive-server running");
  const session = JSON.parse(readFileSync(sessionFile, "utf8"));
  const pages = await api(session, "GET", "/pages");
  const note = pages.find((p) => p.title === "Long note");
  if (!note) fail("no Long note: run `node script/drive.mjs seed --long`");

  const vite = await import("vite");
  const outDir = join(state, "perf-dist");
  await vite.build({ root: app, logLevel: "error", build: { outDir, emptyOutDir: true } });
  const preview = await vite.preview({ root: app, logLevel: "error", build: { outDir }, preview: { port: 0, host: "127.0.0.1" } });
  const url = preview.resolvedUrls.local[0];

  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true });
  const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
  const results = { load: [], heap: [], open: [], key50: [], key95: [], lists: [] };
  for (let run = 0; run < RUNS; run++) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.route("**/api/v1/live", (route) => route.abort());
    await context.addInitScript((s) => {
      localStorage.setItem("server", s.server);
      localStorage.setItem("token", s.token);
      localStorage.setItem("account", s.account);
    }, session);
    const page = await context.newPage();
    const timed = async (work) => { const start = Date.now(); await work(); return Date.now() - start; };

    results.load.push(await timed(async () => {
      await page.goto(`${url}#/today`);
      await page.getByRole("heading", { name: "Today", exact: true }).waitFor();
      await page.getByText("Task 3 with a title of typical length").first().waitFor();
    }));
    await page.waitForTimeout(5000);
    results.heap.push(await page.evaluate(() => performance.memory.usedJSHeapSize / 1048576));

    results.open.push(await timed(async () => {
      await page.goto(`${url}#/page/${note.id}`);
      await page.waitForFunction(() => document.querySelector("main [contenteditable=true]")?.textContent?.includes("Section 150"));
    }));
    const editor = page.locator("main [contenteditable=true]").first();
    await editor.click({ position: { x: 40, y: 10 } });
    await page.evaluate(() => {
      const w = /** @type {any} */ (window);
      w.__keys = [];
      document.addEventListener("keydown", () => {
        const start = performance.now();
        // The task after the next frame, once it is painted. A message is not
        // clamped as a nested timer is.
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = () => w.__keys.push(performance.now() - start);
        requestAnimationFrame(() => port2.postMessage(null));
      }, true);
    });
    await page.keyboard.type("the quick brown fox jumps over", { delay: 60 });
    await page.waitForTimeout(300);
    const keys = await page.evaluate(() => /** @type {any} */ (window).__keys);
    const sorted = [...keys].sort((a, b) => a - b);
    results.key50.push(sorted[Math.floor(sorted.length / 2)]);
    results.key95.push(sorted[Math.floor(sorted.length * 0.95)]);
    // Leaves the note as it was, for the next run.
    for (let i = 0; i < "the quick brown fox jumps over".length; i++) await page.keyboard.press("Backspace");

    results.lists.push(await timed(async () => {
      await page.goto(`${url}#/tasks`);
      await page.getByText("Task 1 with a title of typical length", { exact: true }).first().waitFor();
    }));
    await context.close();
  }
  await browser.close();
  await preview.close();

  const head = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: app, encoding: "utf8" }).trim();
  const m = (key, digits = 0) => median(results[key]).toFixed(digits);
  console.log("| Date | Commit | Load Today (ms) | JS heap (MiB) | Open long note (ms) | Key to frame p50 / p95 (ms) | Open Lists (ms) |");
  console.log(`| ${new Date().toISOString().slice(0, 10)} | ${head} | ${m("load")} | ${m("heap", 1)} | ${m("open")} | ${m("key50", 1)} / ${m("key95", 1)} | ${m("lists")} |`);
  process.exit(0);
}

const args = process.argv.slice(2);
if (args[0] === "seed") await seed(args.slice(1));
else if (args[0] === "perf") await perf();
else if (args.length) await drive(args);
else fail("usage: node script/drive.mjs seed [--ai] [--long] | node script/drive.mjs [--size WxH] [--video <dir>] <step>...");

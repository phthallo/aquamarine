// Drives the web app in headless Chromium against script/drive-server, so an
// agent can check a change by using it and keep a screenshot as proof.
//
//   node script/drive.mjs seed [--ai] [--long]
//   node script/drive.mjs [--size 1280x800] [--video <dir>] <step>...
//
// seed makes a user with a workspace in aquamarine_drive and keeps its
// session. --ai turns AI on and adds a provider that answers from a stand-in
// model this script serves on 127.0.0.1:3972 while it drives. --long adds a
// long note and 300 tasks. --video records the run as a WebM in <dir>.
// Steps run in order in one browser:
//
//   go <route>              open #/<route>, e.g. go today, go settings/account
//   click <name>            click the button, link, tab, menu item or checkbox with this accessible name
//   fill <label> <text>     type into the field with this label or placeholder
//   press <key>             press a key, e.g. Enter, Control+k
//   wait <ms>
//   snapshot                print the accessibility tree of the page
//   screenshot <path>       save a PNG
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

function psql(sql) {
  return execFileSync("podman", ["exec", "-i", "aquamarine-pg", "psql", "-U", "aquamarine", "-d", "aquamarine_drive", "-v", "ON_ERROR_STOP=1", "-tA"], { input: sql, encoding: "utf8" }).trim();
}

const AI_PORT = 3972;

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
  const token = randomBytes(18).toString("hex");
  const digest = createHash("sha256").update(token).digest("hex");
  const email = `drive-${randomBytes(6).toString("hex")}@drive.test`;
  const account = psql(`
    WITH identity AS (
      INSERT INTO identities (email_address, created_at, updated_at) VALUES ('${email}', now(), now()) RETURNING id
    ), person AS (
      INSERT INTO users (identity_id, name, timezone, created_at, updated_at) SELECT id, 'Kim', 'UTC', now(), now() FROM identity RETURNING id
    ), workspace AS (
      INSERT INTO accounts (name, preferences, onboarded_at, created_at, updated_at) VALUES ('Kim''s workspace', '{"timezone": "UTC"}', now(), now(), now()) RETURNING id
    ), member AS (
      INSERT INTO memberships (user_id, account_id, role, created_at, updated_at) SELECT person.id, workspace.id, 2, now(), now() FROM person, workspace
    ), session AS (
      INSERT INTO sessions (identity_id, token, kind, name, interactive, created_at, updated_at) SELECT id, '${digest}', 'device', 'Drive', true, now(), now() FROM identity
    )
    SELECT id FROM workspace;`).split("\n").pop();
  const session = { server, token, account, email, ai: options.includes("--ai") };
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
  console.log(`seeded ${email}, workspace ${account}${session.ai ? ", AI on" : ""}${options.includes("--long") ? ", long note and 300 tasks" : ""}`);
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
      const stream = (() => { try { return JSON.parse(body).stream === true; } catch { return false; } })();
      if (!stream) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ index: 0, message: { role: "assistant", content: answer }, finish_reason: "stop" }] }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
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
  for (;;) {
    if (args[0] === "--size") {
      const [width, height] = args[1].split("x").map(Number);
      size = { width, height };
    } else if (args[0] === "--video") {
      video = args[1];
      if (!video) fail("--video needs a folder");
    } else break;
    args = args.slice(2);
  }
  if (!existsSync(sessionFile)) fail("no session: run `node script/drive.mjs seed` with script/drive-server running");
  if (!existsSync(join(app, "src/wasm/aquamarine_wasm.js"))) fail("src/wasm is missing: run `pnpm build:wasm`");
  const session = JSON.parse(readFileSync(sessionFile, "utf8"));
  const model = session.ai ? await standInModel().catch((e) => fail(`the stand-in model could not listen on ${AI_PORT}: ${e.message}`)) : null;

  const { createServer } = await import("vite");
  const vite = await createServer({ root: app, logLevel: "error", server: { port: 0, host: "127.0.0.1" } });
  await vite.listen();
  const url = vite.resolvedUrls.local[0];

  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: size, ...(video && { recordVideo: { dir: video, size } }) });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log(`page error: ${e.message}`));
  page.on("response", (r) => { if (r.url().startsWith(server) && r.status() >= 400) console.log(`${r.status()} ${r.request().method()} ${r.url().slice(server.length)}`); });
  await page.addInitScript((s) => {
    if (localStorage.getItem("token") !== s.token) {
      localStorage.clear();
      localStorage.setItem("server", s.server);
      localStorage.setItem("token", s.token);
      localStorage.setItem("account", s.account);
    }
  }, session);
  await page.goto(url);

  const target = (name) =>
    page.getByRole("button", { name, exact: true })
      .or(page.getByRole("link", { name, exact: true }))
      .or(page.getByRole("tab", { name, exact: true }))
      .or(page.getByRole("menuitem", { name, exact: true }))
      .or(page.getByRole("checkbox", { name, exact: true }))
      .or(page.getByRole("switch", { name, exact: true }))
      .first();

  const steps = {
    go: async (route) => { await page.goto(`${url}#/${route}`); await page.waitForLoadState("networkidle"); },
    click: async (name) => target(name).click({ timeout: 5000 }),
    fill: async (label, text) => page.getByLabel(label, { exact: true }).or(page.getByPlaceholder(label, { exact: true })).first().fill(text, { timeout: 5000 }),
    press: async (key) => page.keyboard.press(key),
    wait: async (ms) => page.waitForTimeout(Number(ms)),
    snapshot: async () => console.log(await page.locator("body").ariaSnapshot()),
    screenshot: async (path) => { await page.screenshot({ path }); console.log(`saved ${path}`); }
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

const args = process.argv.slice(2);
if (args[0] === "seed") await seed(args.slice(1));
else if (args.length) await drive(args);
else fail("usage: node script/drive.mjs seed [--ai] [--long] | node script/drive.mjs [--size WxH] [--video <dir>] <step>...");

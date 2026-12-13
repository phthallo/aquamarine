// Drives the web app in headless Chromium against script/drive-server, so an
// agent can check a change by using it and keep a screenshot as proof.
//
//   node script/drive.mjs seed
//   node script/drive.mjs [--size 1280x800] <step>...
//
// seed makes a user with a workspace in aquamarine_drive and keeps its
// session. Steps run in order in one browser:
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

function seed() {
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
  mkdirSync(state, { recursive: true });
  writeFileSync(sessionFile, JSON.stringify({ server, token, account, email }, null, 2), { mode: 0o600 });
  console.log(`seeded ${email}, workspace ${account}`);
}

async function drive(args) {
  let size = { width: 1280, height: 800 };
  if (args[0] === "--size") {
    const [width, height] = args[1].split("x").map(Number);
    size = { width, height };
    args = args.slice(2);
  }
  if (!existsSync(sessionFile)) fail("no session: run `node script/drive.mjs seed` with script/drive-server running");
  if (!existsSync(join(app, "src/wasm/aquamarine_wasm.js"))) fail("src/wasm is missing: run `pnpm build:wasm`");
  const session = JSON.parse(readFileSync(sessionFile, "utf8"));

  const { createServer } = await import("vite");
  const vite = await createServer({ root: app, logLevel: "error", server: { port: 0, host: "127.0.0.1" } });
  await vite.listen();
  const url = vite.resolvedUrls.local[0];

  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: size });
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
  await browser.close();
  await vite.close();
  process.exit(code);
}

const args = process.argv.slice(2);
if (args[0] === "seed") seed();
else if (args.length) await drive(args);
else fail("usage: node script/drive.mjs seed | node script/drive.mjs [--size WxH] <step>...");

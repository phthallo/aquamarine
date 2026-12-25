#!/usr/bin/env node
// Runs the client tests that the changes since origin/main affect, with CI's
// locale and time zone. Name test files to run only those.
//
//   pnpm test:changed [--list] [test files]
//
// --list prints the files and stops. A TZ or LC_ALL that is already set wins.
//
// Where flock and systemd-run exist, each step waits for the lock that other
// checkouts on the machine use: up to LIGHT_FILES test files take the light
// lock and a 2 GB cap, and more files or a parser build take the heavy lock.
// Exit code 99 means the lock stayed taken, and 98 that memory stayed short.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
const repo = join(app, "../..");
const LIGHT_FILES = 10;
const LOCK_SECONDS = 1800;
const LIGHT = { lock: "/tmp/aq-light.lock", freeMb: 6000, scope: ["systemd-run", "--user", "--scope", "-q", "-p", "MemoryMax=2G"] };
const HEAVY = { lock: "/tmp/aq-heavy.lock", freeMb: 8000, scope: [] };

const env = { ...process.env, LANG: "en_US.UTF-8", LC_ALL: process.env.LC_ALL || "en_US.UTF-8", TZ: process.env.TZ || "UTC" };
const has = (command) => spawnSync(command, ["--version"], { stdio: "ignore" }).status === 0;
const locks = has("flock") && has("systemd-run");

// Waits up to 5 minutes for free memory once it has the lock.
const WHEN_FREE = `i=0
until [ "$(awk '/^MemAvailable/ { print int($2 / 1024) }' /proc/meminfo)" -ge "$0" ]; do
  i=$((i + 1)); [ "$i" -gt 60 ] && exit 98; sleep 5
done
exec "$@"`;

function run(command, limit, stdout = "inherit") {
  const [file, ...args] = locks
    ? ["flock", "-E", "99", "-w", String(LOCK_SECONDS), limit.lock, "sh", "-c", WHEN_FREE, String(limit.freeMb), ...limit.scope, "nice", "-n", "19", ...command]
    : command;
  const { status, stdout: out } = spawnSync(file, args, { cwd: app, env, stdio: ["ignore", stdout, "inherit"], encoding: "utf8" });
  if (status === 0) return out;
  if (locks && status === 99) console.error(`No tests ran: ${limit.lock} stayed taken for ${LOCK_SECONDS / 60} minutes.`);
  if (locks && status === 98) console.error(`No tests ran: less than ${limit.freeMb} MB of memory was free for 5 minutes.`);
  process.exit(status ?? 1);
}

function git(...args) {
  const { status, stdout, stderr } = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  if (status !== 0) {
    console.error(stderr.trim());
    process.exit(1);
  }
  return stdout.split("\n").filter(Boolean);
}

const base = git("merge-base", "origin/main", "HEAD")[0];
const changed = [...git("diff", "--name-only", base), ...git("ls-files", "--others", "--exclude-standard")];

const modified = (path) => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;
const PARSER = /^crates\/aquamarine-(core\/(src\/|Cargo\.toml)|wasm\/)/;

// Most changes to aquamarine-core don't reach the parser, so one that came
// with a checkout only prints a warning.
function checkParser() {
  const built = modified(join(app, "src/wasm/aquamarine_wasm_bg.wasm"));
  const newer = (paths) => paths.some((path) => PARSER.test(path) && modified(join(repo, path)) > built);
  if (!built || newer(changed)) {
    console.log("The date parser is missing or older than this branch's changes. Building it.");
    run(["pnpm", "build:wasm"], HEAVY);
  } else if (newer(git("ls-files", "crates"))) {
    console.log("The date parser is older than its source. If a date test fails, run pnpm build:wasm.");
  }
}

// Vitest finds tests through imports, so it misses a test that reads a
// stylesheet, a fixture or a document from disk.
function diskReaders() {
  if (changed.every((path) => /^clients\/app\/(src|test|script)\/.*\.(js|mjs|ts|tsx)$/.test(path))) return ["test/feature_map.test.ts"];
  return readdirSync(join(app, "test"), { recursive: true, encoding: "utf8" })
    .filter((path) => /\.test\.(js|ts|tsx)$/.test(path))
    .map((path) => `test/${path}`)
    .filter((path) => /readFileSync|css_rules/.test(readFileSync(join(app, path), "utf8")));
}

function affected() {
  if (!changed.length) return [];
  const listed = JSON.parse(run(["pnpm", "exec", "vitest", "list", "--filesOnly", "--json", "--changed", base], LIGHT, "pipe"));
  const related = listed.map(({ file }) => file.slice(app.length));
  return [...new Set([...related, ...diskReaders()])].sort();
}

const args = process.argv.slice(2);
const named = args.filter((arg) => arg !== "--list");
checkParser();
const files = named.length ? named : affected();
console.log(files.length ? `${files.length} test files:\n${files.join("\n")}` : "No client tests are affected.");
if (files.length && !args.includes("--list")) {
  // Many tests wait on real timers, so a second worker cuts the time under
  // the heavy lock by a third to a half. Two come close to the light memory cap.
  const [limit, workers] = files.length > LIGHT_FILES ? [HEAVY, 2] : [LIGHT, 1];
  run(["pnpm", "exec", "vitest", "run", `--maxWorkers=${workers}`, ...files], limit);
}

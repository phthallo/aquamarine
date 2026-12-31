// Measuring only: times chat runs step by step and appends them to a JSON lines file.
//   node run.mjs <sessions.json> <out.jsonl> <warm|cold|note> [runs] [label]
// Starts the server itself. warm: runs in a row after three that don't count;
// cold: one run after each start; note: warm, with a note open.
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { DB, PROVIDER, SERVER, api, headers, psql } from "./common.mjs";
const [sessionsFile, out, mode, count = "30", label = "base"] = process.argv.slice(2);
const sessions = JSON.parse(readFileSync(sessionsFile, "utf8"));
const now = () => Math.round((performance.timeOrigin + performance.now()) * 1000);
const marks = `${out}.marks`;
const BIN = process.env.BIN ?? new URL("../../target/release/aquamarine-server", import.meta.url).pathname;

async function start() {
  writeFileSync(marks, "");
  const server = spawn(BIN, [], { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, DATABASE_URL: DB, AQUAMARINE_ENV: "development", AQUAMARINE_BIND: SERVER.slice(7), AQUAMARINE_AI_ALLOW_PRIVATE_HOSTS: "true", AQUAMARINE_MEASURE: marks, AQUAMARINE_LOG: "warn" } });
  for (let i = 0; ; i++) {
    if (i > 600) throw new Error("the server did not start");
    if (await fetch(`${SERVER}/up`).then(() => true, () => false)) break;
    await sleep(25);
  }
  return { stop: () => new Promise((done) => { server.once("exit", done); server.kill("SIGINT"); }) };
}

// Reads GET /live as clients/app/src/live.ts does.
async function listen(s) {
  const controller = new AbortController();
  const response = await fetch(`${SERVER}/api/v1/live`, { headers: { ...headers(s), Accept: "text/event-stream" }, signal: controller.signal });
  if (!response.ok) throw new Error(`live: ${response.status}`);
  const live = { onRun: () => {}, close: () => controller.abort() };
  await new Promise((ready) => void (async () => {
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = "", event = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        for (let end; (end = buffer.indexOf("\n")) >= 0;) {
          const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) { if (event === "ready") ready(); else if (event === "run") live.onRun(JSON.parse(line.slice(5)), now()); }
        }
      }
    } catch { /* closed */ }
  })());
  return live;
}

async function one(s, live, note) {
  writeFileSync(marks, "");
  const t = {};
  let first, ended;
  const seen = new Promise((r) => (first = r)), over = new Promise((r) => (ended = r));
  live.onRun = (run, at) => { if (run.text) first(at); if (run.status !== "running") ended(run.status); };
  const body = { prompt: "Give me three ideas for a weekend walk.", context: { screen: note ? "notes" : "today", timezone: "UTC", ...(note && { page_id: s.page }) }, ...(s.conversation && { conversation_id: s.conversation }) };
  t.press = now();
  const run = await api(s, "POST", "/ai/runs", body);
  t.answered = now();
  t.word = await Promise.race([seen, sleep(30000).then(() => { throw new Error("no word came"); })]);
  const status = await Promise.race([over, sleep(30000).then(() => "late")]);
  if (status !== "done") throw new Error(`run ${status}`);
  await sleep(60);
  for (const line of readFileSync(marks, "utf8").split("\n")) {
    const [at, step] = line.split(" ");
    if (step && !(step in t)) t[step] = Number(at);
  }
  const { body: sent, bytes, ...provider } = await (await fetch(`${PROVIDER}/last`)).json();
  Object.assign(t, { p_headers: provider.headers, p_received: provider.received, p_first: provider.first });
  // The conversation stays as it was seeded.
  psql(`DELETE FROM ai_runs WHERE id = '${run.id}';`);
  return { t, bytes, sent };
}

for (const [name, s] of Object.entries(sessions)) {
  if (process.env.ONLY && !process.env.ONLY.split(",").includes(name)) continue;
  const runs = Number(count);
  let server, live;
  const open = async () => { server = await start(); live = await listen(s); };
  const close = async () => { live.close(); await server.stop(); };
  if (mode !== "cold") { await open(); for (let i = 0; i < 3; i++) await one(s, live, mode === "note"); }
  for (let i = 0; i < runs; i++) {
    if (mode === "cold") await open();
    // A person sends at no fixed moment of the queue's poll.
    else await sleep(300 + Math.random() * 1500);
    const { t, bytes, sent } = await one(s, live, mode === "note");
    appendFileSync(out, JSON.stringify({ label, mode, name, bytes, t }) + "\n");
    if (i === 0) writeFileSync(`${out}.${mode}.${name}.request.json`, sent);
    if (mode === "cold") await close();
  }
  if (mode !== "cold") await close();
  console.log(label, mode, name, "done");
}

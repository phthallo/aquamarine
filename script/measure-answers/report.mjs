// Measuring only: median / 95th percentile per step in ms, and the request's
// parts up to each cache mark.   node report.mjs <out.jsonl>
import { existsSync, readFileSync } from "node:fs";
const file = process.argv[2];
const rows = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const STEPS = [
  ["press -> request received", "press", "http"], ["sign-in, checks (to handler)", "http", "handler"], ["handler -> job queued", "handler", "queued"], ["commit", "queued", "committed"],
  ["queued -> picked up", "committed", "claimed"], ["picked up -> ready starts", "claimed", "ready"],
  ["ready: settings", "ready", "settings"], ["ready: provider", "settings", "provider"], ["ready: previous run", "provider", "previous"],
  ["prepare: workspace tools", "previous", "tools_sealed"], ["prepare: extension tools", "tools_sealed", "tools_own"], ["prepare: servers, search", "tools_own", "tools"],
  ["prepare: workflows, sealed reads", "tools", "sealed"], ["prepare: quotes", "sealed", "quotes"], ["prepare: outside text", "quotes", "outside"], ["prepare: rest", "outside", "prepared"],
  ["ready: connections", "prepared", "connected"], ["ready: opening", "connected", "opening"], ["ready: system", "opening", "system"],
  ["turn: before the request", "system", "turn"], ["request: body", "turn", "body"], ["request: agent, to text", "body", "send"], ["send -> provider has it", "send", "p_received"],
  ["provider's own wait", "p_received", "p_first"], ["first bytes -> first text", "p_first", "text"], ["first save", "text", "saved"], ["save -> live read", "saved", "live_read"], ["live -> client has word", "live_read", "word"],
  ["ALL press -> word", "press", "word"]
];
const q = (list, p) => { const s = [...list].sort((a, b) => a - b); const at = (s.length - 1) * p; const lo = Math.floor(at); return s[lo] + (s[Math.ceil(at)] - s[lo]) * (at - lo); };
const f = (list) => `${q(list, 0.5).toFixed(1)} / ${q(list, 0.95).toFixed(1)}`;
const groups = [...new Set(rows.map((r) => `${r.label} ${r.mode} ${r.name}`))];
const of = (g) => rows.filter((r) => `${r.label} ${r.mode} ${r.name}` === g);
console.log(["step", ...groups.map((g) => `${g} n=${of(g).length}`)].join(" | "));
for (const [name, from, to] of STEPS) console.log([name, ...groups.map((g) => f(of(g).map((r) => (r.t[to] - r.t[from]) / 1000)))].join(" | "));
console.log(["OURS (all - provider)", ...groups.map((g) => f(of(g).map((r) => (r.t.word - r.t.press - (r.t.p_first - r.t.p_received)) / 1000)))].join(" | "));
console.log(["max of queued -> picked up", ...groups.map((g) => Math.max(...of(g).map((r) => (r.t.claimed - r.t.committed) / 1000)).toFixed(1))].join(" | "));
for (const g of groups) {
  const [, mode, name] = g.split(" ");
  const saved = `${file}.${mode}.${name}.request.json`;
  if (!existsSync(saved)) continue;
  const text = readFileSync(saved, "utf8"), body = JSON.parse(text), size = (v) => Buffer.byteLength(JSON.stringify(v));
  const last = body.messages.at(-1);
  console.log(g, { all: Buffer.byteLength(text), tools: size(body.tools), toolCount: body.tools.length, system: size(body.system), messages: size(body.messages), messageCount: body.messages.length, lastMessage: size(last), marks: text.split('"cache_control"').length - 1, systemEnd: body.system[0].text.slice(-80), last: JSON.stringify(last).slice(0, 300) });
}

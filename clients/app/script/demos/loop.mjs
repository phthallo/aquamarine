// Helpers for `drive.mjs loop`: reading a loop file, the page that frames
// the app for split-screen loops, writing a demo fixture from an AI run, and
// turning Playwright's recording into the published MP4, WebM and poster.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

// A loop file is one step per line, as drive.mjs takes them on the command
// line. `#` starts a comment line; `@seed`, `@size`, `@touch`, `@dpr` and
// `@live` set up the run. A step's last argument is the rest of the line, so
// text needs no quotes; an earlier argument with spaces goes in double quotes.
export function readLoop(path) {
  const loop = { seed: null, size: "1280x800", touch: false, dpr: "1", live: false, lines: [] };
  readFileSync(path, "utf8").split("\n").forEach((raw, n) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const where = `${path}:${n + 1}`;
    if (!line.startsWith("@")) {
      loop.lines.push({ line, where });
      return;
    }
    const [key, ...rest] = [...line.slice(1).matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
    if (key === "seed") loop.seed = rest;
    else if (key === "size") loop.size = rest[0];
    else if (key === "dpr") loop.dpr = rest[0];
    else if (key === "touch") loop.touch = true;
    else if (key === "live") loop.live = true;
    else throw new Error(`${where}: unknown setting @${key}`);
  });
  return loop;
}

// The loop's steps as drive.mjs takes them on the command line. `arity`
// answers how many arguments a step takes, or undefined for no such step.
export function loopSteps(loop, arity) {
  return loop.lines.flatMap(({ line, where }) => {
    const name = line.split(/\s/, 1)[0];
    const count = arity(name);
    if (count == null) throw new Error(`${where}: unknown step "${name}"`);
    let rest = line.slice(name.length).trim();
    const args = [];
    for (let i = 0; i < count - 1; i++) {
      const m = rest.match(/^"([^"]*)"\s*|^(\S+)\s*/);
      if (!m) throw new Error(`${where}: ${name} needs ${count} argument(s)`);
      args.push(m[1] ?? m[2]);
      rest = rest.slice(m[0].length);
    }
    if (count > 0) {
      if (!rest) throw new Error(`${where}: ${name} needs ${count} argument(s)`);
      args.push(rest.replace(/^"(.*)"$/, "$1"));
    }
    return [name, ...args];
  });
}

// The page a split-screen loop records: the app in a frame named "app" at
// the left, wide enough at 1600 px for its desktop layout, or alone as a
// window on a plain backdrop, and a panel at the right that drive.mjs fills
// (a terminal, or what the server stores).
export function harness() {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Aquamarine</title>
<style>
  :root { color-scheme: light; font: 15px/1.5 system-ui, sans-serif; }
  html, body { margin: 0; height: 100%; background: #e7e9ec; overflow: hidden; }
  body { display: flex; gap: 12px; padding: 12px; box-sizing: border-box; justify-content: center; }
  iframe, #side { border: 1px solid #c9ccd1; border-radius: 10px; background: #fff; }
  iframe { flex: 0 0 auto; height: 100%; width: calc(62% - 6px); }
  body[data-kind=window] iframe { width: 100%; }
  #side { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; overflow: hidden; background: #16181d; color: #e3e5e8; border-color: #16181d; }
  #side header { padding: 10px 14px; font-size: 13px; color: #9aa0a8; border-bottom: 1px solid #2a2d33; }
  #lines { flex: 1; margin: 0; padding: 12px 14px; overflow: hidden; font: 13px/1.55 ui-monospace, "JetBrains Mono", monospace; white-space: pre-wrap; word-break: break-all; display: flex; flex-direction: column; justify-content: flex-end; }
  #lines .you { color: #fff; }
  #lines .call { color: #8ab4f8; }
  #lines .out { color: #9aa0a8; }
  #lines .cipher { color: #c3e88d; }
  body[data-kind=window] #side { display: none; }
</style></head>
<body><iframe name="app" title="Aquamarine"></iframe><section id="side" aria-live="polite"><header></header><pre id="lines"></pre></section></body></html>`;
}

// Day offsets from `today`, as the sample sets and fixtures count them.
const DAY = 86_400_000;
const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const offset = (today, date) => Math.round((midnight(date) - midnight(today)) / DAY);
const hhmm = (d) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const dateOnly = (ymd) => { const [y, m, d] = ymd.split("-").map(Number); return new Date(y, m - 1, d); };

// The fixture (format v1, clients/app/src/demo/fixtures.ts) for a finished
// AI run: its reply in paragraphs and its proposals named by title, with
// dates as day offsets from `today`. The inverse of that file's `resolve`.
// `names` maps the run's record ids to titles: { task, project, note }.
export function toFixture(run, { id, label, note, today, names }) {
  const actions = [];
  const skipped = [];
  for (const action of run.actions ?? []) {
    const a = action.arguments ?? {};
    const args = {};
    if (a.title) args.title = a.title;
    if (a.duration_minutes != null) args.minutes = a.duration_minutes;
    // In the committed fixtures' order.
    if (a.project_id && names.project(a.project_id)) args.project = names.project(a.project_id);
    if (a.due_on) args.due = offset(today, dateOnly(a.due_on));
    if (a.scheduled_at) {
      const at = new Date(a.scheduled_at);
      args.scheduled = { day: offset(today, at), time: hhmm(at) };
    }
    if (a.page_id && names.note(a.page_id)) args.note = names.note(a.page_id);
    if (action.tool === "tasks_create") actions.push({ tool: "tasks_create", arguments: args });
    else if (action.tool === "tasks_update") {
      const target = names.task(a.id);
      if (!target) { skipped.push(`${action.tool} of an unknown task`); continue; }
      delete args.title;
      actions.push({ tool: "tasks_update", target, arguments: args });
    } else if (action.tool === "events_create") {
      const starts = new Date(a.starts_at);
      const ends = new Date(a.ends_at);
      actions.push({ tool: "events_create", arguments: { title: a.title, day: offset(today, starts), start: hhmm(starts), end: hhmm(ends), ...(a.location && { location: a.location }) } });
    } else skipped.push(action.tool);
  }
  const reply = (run.reply ?? "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const fixture = { version: 1, id, label, prompt: run.prompt, ...(note && { note }), reply, actions };
  return { fixture, skipped };
}

// One line, spaced as the committed fixtures are.
function inline(value) {
  if (Array.isArray(value)) return `[${value.map(inline).join(", ")}]`;
  if (value && typeof value === "object") return `{ ${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${inline(v)}`).join(", ")} }`;
  return JSON.stringify(value);
}

// As the committed fixtures are laid out: one action per line.
export function formatFixture(fixture) {
  const { actions, ...rest } = fixture;
  const head = JSON.stringify(rest, null, 2).replace(/\n}$/, "");
  return `${head},\n  "actions": [\n${actions.map((a) => `    ${inline(a)}`).join(",\n")}\n  ]\n}\n`;
}

// The model turns that make an AI run propose what `fixture` holds: one turn
// of tool calls, then the reply. `resolved` is fixtures.ts `resolve` output.
export function turnsFor(fixture, resolved) {
  return [
    { calls: resolved.map((a) => ({ name: a.tool, arguments: a.arguments })) },
    { text: fixture.reply.join("\n\n") }
  ];
}

function encoders() {
  return execFileSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" });
}

// Cuts the recording to the marked segments (seconds from its start) and
// writes <out>.webm and <out>.mp4. H.264 comes from libx264 where ffmpeg has
// it (CI), else from OpenH264 (Fedora's ffmpeg).
export function encode(raw, segments, out, fps = 25) {
  const select = segments.map(([a, b]) => `between(t,${a.toFixed(2)},${b.toFixed(2)})`).join("+");
  const filter = `fps=${fps},select='${select}',setpts=N/${fps}/TB,scale=trunc(iw/2)*2:trunc(ih/2)*2`;
  const run = (args) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", raw, "-vf", filter, "-an", ...args], { stdio: ["ignore", "inherit", "inherit"] });
  run(["-c:v", "libvpx-vp9", "-crf", "40", "-b:v", "0", "-row-mt", "1", "-deadline", "good", "-cpu-used", "4", `${out}.webm`]);
  const h264 = encoders().includes("libx264")
    ? ["-c:v", "libx264", "-preset", "slow", "-crf", "28"]
    : ["-c:v", "libopenh264", "-b:v", "900k"];
  run([...h264, "-pix_fmt", "yuv420p", "-movflags", "+faststart", `${out}.mp4`]);
}

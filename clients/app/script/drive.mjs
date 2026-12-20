// Drives the web app in headless Chromium against script/drive-server, so an
// agent can check a change by using it and keep a screenshot as proof.
//
//   node script/drive.mjs seed [--ai] [--sealed] [--mcp <client>] [--long] [--set hackathon|coursework] [--agents-night] [--packs <folder or slug,…>]
//   node script/drive.mjs perf    timings for docs/performance-history.md
//   node script/drive.mjs [--size 1280x800] [--dpr 1] [--touch] [--video <dir>] <step>...
//   node script/drive.mjs loop <file> [--out <dir>]
//
// AQUAMARINE_DRIVE_VITE_PORT runs Vite on that port instead of 5173, so
// agents driving at once don't collide. AQUAMARINE_DRIVE_AI_PORT moves the
// stand-in model off 3972; give the same value to seed and to every drive.
// AQUAMARINE_DRIVE_PSQL=local uses the psql on PATH at 127.0.0.1 and
// AQUAMARINE_DRIVE_PG_PORT (5432) in place of the aquamarine-pg container,
// as in CI. The browser's /api/v1/live stream is cut unless
// AQUAMARINE_DRIVE_LIVE=1 (a loop's `@live`). AQUAMARINE_DRIVE_SCHEME=dark
// makes the browser prefer dark, which the default theme follows.
// AQUAMARINE_DRIVE_INIT=<file.js> runs that script in each page before the app.
//
// seed makes a user with a workspace in drive-server's database and keeps its
// session. --ai turns AI on and adds a provider that answers from a stand-in
// model this script serves on 127.0.0.1:3972 while it drives; a prompt with
// DRIVE-SET or DRIVE-LONG gets a set of proposed changes. With
// AQUAMARINE_DRIVE_MODEL_KIND (openai or anthropic), _MODEL_URL, _MODEL and
// _MODEL_KEY set, the provider is that real model instead, to record
// fixtures from. --sealed is --ai with the provider at api.openai.com, which
// a browser may call itself; the browser's requests there are answered by
// the stand-in, so a run on the device never leaves the machine. It also adds
// a workflow "Lecture follow-up" that runs on the device. The notes are
// sealed by the `seal` step, in the same run, since the keys stay in that
// browser. --mcp adds a second session named <client>, for `mcp` steps.
// --long adds a long note and 300 tasks. --set finishes onboarding with that
// starter set (onboarding.rs STARTER_SETS). --agents-night (implies --ai)
// adds four task agents, four notes agents and the Reviewer and runs a night
// of their changes against the stand-in model (seedAgentsNight); the notes
// agents leave marks on the note "Spring hackathon". --packs (implies --ai)
// installs the agent packs in those community/agents folders or with those
// slugs, gives each something to do and runs it once (seedPacks), e.g.
// --packs study,studio,dev,reviewer. --video records the run as a
// WebM in <dir>. --dpr sets the device pixel ratio, and --touch makes the
// page a touch screen (hover: none, pointer: coarse), as on a phone or a
// Supernote.
//
// loop plays a loop file from script/demos/ (format in demos/loop.mjs): it
// seeds as its @seed line says, records the steps, keeps the parts between
// `start` and `end`, and writes <name>.mp4, <name>.webm and <name>.png (the
// `poster` step's frame) to --out (the state folder's loops/ by default).
//
// Steps run in order in one browser:
//
//   demo                    open /demo (demo.html) instead of the seeded
//                           workspace; as the first step, needs no seed or
//                           drive-server. Later go steps open its routes
//   go <route>              open #/<route>, e.g. go today, go settings/account
//   click <name>            click the button, link, tab, menu item, checkbox or text field with this accessible name
//   hover <name>            rest the mouse on what click <name> would click
//   extclick <name>         click the first button, link, tab or menu item whose name contains <name>,
//                           or the menu named <name>, inside an extension view's frame
//   fill <label> <text>     type into the field with this label or placeholder
//   press <key>             press a key, e.g. Enter, Control+k
//   select <text>           select the paragraph that shows this text, as a
//                           triple click does
//   hover <text>            move the pointer to the middle of the first
//                           place this exact text shows; with a part in
//                           [brackets], to the middle of that part; with a
//                           leading =, a text node holding only the rest
//   eval <js>               run this expression in the page and print what it
//                           gives, awaited, as JSON
//   type <text>            type at the focus, key by key; \n is Enter
//   wait <ms>
//   resize <w>x<h>          change the window size, as when a tablet is turned
//   framefit                fail if an extension view or card frame on the page
//                           is shorter than its content
//   marginfit               fail if a suggestion's margin row or dot in a note
//                           sits on a change mark
//   steady <text>           click the paragraph that shows this text, press
//                           End, and fail if any text block in the note moved
//                           or changed height; prints where the plan label went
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
// Steps for recorded loops:
//
//   slowtype <text>         type at the focus at a person's pace
//   resizeto <w>x<h> <ms>   change the window size gradually over <ms>
//   pen <x,y x,y ...>       draw one pen stroke through these points
//                           (viewport pixels), with pressure
//   see <text>              wait up to 60 s until this text shows
//   frame <kind> <title>    put the app in a frame: "split" beside a panel
//                           headed <title>, or "window" alone on a backdrop;
//                           later steps act in the frame
//   term <text>             type a line into the panel, as a person in a
//                           terminal
//   mcp <tool> <json>       call this MCP tool as the --mcp client, and show
//                           the call and its answer in the panel; {{day}}
//                           in <json> is today's date, {{day+1}} tomorrow's
//   say <text>              show a line in the panel at once, as a reply
//   cipher <title>          show in the panel, each second, what the server
//                           stores for the note titled <title>
//   seal                    set up the account key in Settings > Encryption
//                           and encrypt notes end to end
//   answers <file>          the stand-in model's next answers: a JSON list of
//                           turns, each {"text"} or {"calls": [{name,
//                           arguments}]}, where {{note:<title>}} is that
//                           note's id, or a demo fixture (version 1),
//                           played as its proposals then its reply
//   fixture <path> <note> <label>
//                           write the newest AI run as a demo fixture (format
//                           v1); <note> is the note it opens first, or -. In
//                           a loop <path> is relative to --out
//   nav <route>             open #/<route> in the app without loading it
//                           again, as following a link does
//   open <title>            nav to the note with this title
//   start, end              keep the video from here, until here
//   poster                  the loop's poster frame is now
//
// Page errors and failed API calls are printed as they happen, and a step
// that fails exits 1 after saving a screenshot next to the state folder.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { encode, formatFixture, harness, loopSteps, readLoop, toFixture, turnsFor } from "./demos/loop.mjs";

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
  const args = ["-U", "aquamarine", "-d", database(), "-v", "ON_ERROR_STOP=1", "-tA"];
  const [command, all] = process.env.AQUAMARINE_DRIVE_PSQL === "local"
    ? ["psql", ["-h", "127.0.0.1", "-p", process.env.AQUAMARINE_DRIVE_PG_PORT || "5432", ...args]]
    : ["podman", ["exec", "-i", "aquamarine-pg", "psql", ...args]];
  return execFileSync(command, all, { input: sql, encoding: "utf8", env: { ...process.env, PGPASSWORD: "aquamarine" } }).trim();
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
  // A sealed loop's runs say they ran on the "Laptop".
  const sealed = options.includes("--sealed");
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
      INSERT INTO sessions (identity_id, token, kind, name, interactive, created_at, updated_at) SELECT id, '${digest}', 'device', '${sealed ? "Laptop" : "Drive"}', true, now(), now() FROM identity
    )
    SELECT id FROM workspace;`).split("\n").pop();
  const real = realModel();
  const agentsNight = options.includes("--agents-night");
  const packList = options.includes("--packs") ? (options[options.indexOf("--packs") + 1] ?? "").split(",").filter(Boolean) : null;
  if (packList && !packList.length) fail("--packs needs folders or slugs, e.g. study,studio,dev,reviewer");
  const session = { server, token, account, email, ai: options.includes("--ai") || sealed || agentsNight || !!packList, sealed, real: !!real };
  // Finishing onboarding with a starter set (onboarding.rs STARTER_SETS)
  // makes its records, as the demo shows them.
  if (set) await api(session, "PATCH", "/onboarding", { step: "first", starter: set });
  if (session.ai) {
    psql(`UPDATE users SET ai_enabled = true WHERE identity_id = (SELECT id FROM identities WHERE email_address = '${email}');`);
    const base = sealed ? "https://api.openai.com/v1" : `http://127.0.0.1:${AI_PORT}/v1`;
    const provider = real ?? { name: "Drive stand-in", kind: "openai", base_url: base, model: "drive", api_key: "sk-drive" };
    await api(session, "POST", "/ai/providers", { ...provider, selected: true });
  }
  if (sealed) {
    await api(session, "POST", "/workflows", {
      name: "Lecture follow-up", instructions: "Read the lecture notes changed since the last run and add a task for each thing to do before the next class.",
      tool: null, tool_arguments: null, saves: true, fetches: false, remote_server_ids: [], starts: [], conditions: null, runs_on: "device", save_after_read: true
    });
  }
  const mcp = options.includes("--mcp") ? options[options.indexOf("--mcp") + 1] : null;
  if (options.includes("--mcp") && !mcp) fail("--mcp needs a client name");
  if (mcp) {
    session.mcp = { name: mcp, token: randomBytes(18).toString("hex") };
    const quoted = mcp.replaceAll("'", "''");
    psql(`INSERT INTO sessions (identity_id, token, kind, name, account_id, created_at, updated_at)
      SELECT id, '${createHash("sha256").update(session.mcp.token).digest("hex")}', 'device', '${quoted}', '${account}', now(), now() FROM identities WHERE email_address = '${email}';`);
  }
  if (options.includes("--long")) {
    const sections = Array.from({ length: 150 }, (_, i) => `## Section ${i + 1}\n\nA paragraph long enough to wrap across several lines in the editor, with **bold**, *italic*, \`code\` and a [link](https://example.com/${i}).\n\n- An item\n  - A nested item\n- [ ] An open checkbox\n\n> A quote that runs on long enough to wrap.\n`);
    await api(session, "POST", "/pages", { title: "Long note", body: sections.join("\n") });
    const project = await api(session, "POST", "/projects", { name: "Long list", color: "blue" });
    for (let i = 1; i <= 300; i++) await api(session, "POST", "/tasks", { title: `Task ${i} with a title of typical length`, project_id: project.id, priority: i % 4 });
  }
  if (agentsNight) {
    if (real) fail("--agents-night needs the stand-in model: unset AQUAMARINE_DRIVE_MODEL_KIND");
    await seedAgentsNight(session);
  }
  let packCount = 0;
  if (packList) {
    // The Reviewer's overlap check asks the stand-in model.
    const model = real ? null : await standInModel().catch((e) => fail(`the stand-in model could not listen on ${AI_PORT}: ${e.message}`));
    try { packCount = await seedPacks(session, packList); } finally { model?.close(); }
  }
  mkdirSync(state, { recursive: true });
  writeFileSync(sessionFile, JSON.stringify(session, null, 2), { mode: 0o600 });
  console.log(`seeded ${email}, workspace ${account}${session.ai ? `, AI on${real ? ` (${real.model})` : ""}` : ""}${sealed ? ", device workflow" : ""}${mcp ? `, MCP client ${mcp}` : ""}${options.includes("--long") ? ", long note and 300 tasks" : ""}${set ? `, ${set} starter set` : ""}${agentsNight ? ", eight agents, the Reviewer and a night of their changes" : ""}${packCount ? `, ${packCount} agent packs run once` : ""}`);
}

// `seed --agents-night`: four task agents on Ask and the Reviewer on Auto, then
// a night of their runs against the stand-in model, so Needs you has agent
// groups, "+N more" and sets the Reviewer held back (stale, duplicate and,
// from its model, merged). Each run is waited for, in order, so the
// Reviewer sees the sets in the same order every time.
async function seedAgentsNight(session) {
  const model = await standInModel().catch((e) => fail(`the stand-in model could not listen on ${AI_PORT}: ${e.message}`));
  try {
    night.records.walkthrough = (await api(session, "POST", "/tasks", { title: "Venue walkthrough", due_on: "2026-12-12" })).id;
    night.records.packets = (await api(session, "POST", "/tasks", { title: "Sponsor packets" })).id;
    night.editDuring = () => api(session, "PATCH", `/tasks/${night.records.packets}`, { notes: "4 of 6 sent." });
    const agentOf = async (name, slug = null) => {
      const before = new Set((await api(session, "GET", "/agents")).agents.map((a) => a.id));
      await api(session, "POST", "/settings/agents", { name, ...(slug && { slug }) });
      return (await api(session, "GET", "/agents")).agents.find((a) => !before.has(a.id) && a.name === name).id;
    };
    const workflowOf = async (agent, name, instructions, starts = []) => (await api(session, "POST", "/workflows", {
      name, instructions, tool: null, tool_arguments: null, saves: false, fetches: false, remote_server_ids: [], starts, conditions: null, agent_id: agent
    })).id;
    const reviewer = await agentOf("Reviewer", "reviewer");
    await workflowOf(reviewer, "Review waiting changes", "Look at another agent's change set when its run ends.");
    await api(session, "PUT", `/agents/${reviewer}/tiers`, { tier: "auto" });
    const agents = [["A", "Stuck detector"], ["B", "Merge finder"], ["C", "Deadline watcher"], ["D", "Inbox sorter"]];
    const flows = {};
    for (const [letter, name] of agents) {
      const id = await agentOf(name);
      flows[letter] = await workflowOf(id, `${name}: tonight`, `DRIVE-NIGHT-${letter} Propose today's changes.`);
      await api(session, "PUT", `/agents/${id}/tiers`, { tier: "ask" });
    }
    // Notes agents writing to one note, for its marks: two on Auto change
    // lines, two on Ask suggest. The note's own edit is aged past the 5
    // minutes edit etiquette waits for (ai/etiquette.rs).
    for (const title of ["Pebblebed", "Hackathon budget"]) await api(session, "POST", "/pages", { title, body: "" });
    night.records.note = (await api(session, "POST", "/pages", { title: "Spring hackathon", body: NIGHT_NOTE })).id;
    psql(`UPDATE changes SET created_at = created_at - interval '10 minutes' WHERE account_id = '${session.account}';`);
    for (const [letter, name, tier] of [["E", "Link gardener", "auto"], ["F", "Distiller", "auto"], ["G", "Contradiction check", "ask"], ["H", "Question queue", "ask"]]) {
      const id = await agentOf(name);
      flows[letter] = await workflowOf(id, `${name}: tonight`, `DRIVE-NIGHT-${letter} Tend the notes.`);
      await api(session, "PUT", `/agents/${id}/tiers`, { tier });
    }
    for (const letter of ["A", "B", "C", "D", "A", "A", "A", "E", "F", "G", "H"]) {
      const { run_id } = await api(session, "POST", `/workflows/${flows[letter]}/run`);
      for (let i = 0; i < 60; i++) {
        const run = await api(session, "GET", `/ai/runs/${run_id}`);
        if (run.status !== "running") break;
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    // The Reviewer's overlap check is a queued job: give it a moment.
    await new Promise((r) => setTimeout(r, 3000));
    checkMergeReasons(session);
    const marks = await api(session, "GET", `/records/page/${night.records.note}/marks`);
    if (marks.marks.length < 4) fail(`"Spring hackathon" has ${marks.marks.length} marks, not 4: ${JSON.stringify(marks.marks.map((m) => [m.writer.name, m.status]))}`);
  } finally {
    model.close();
  }
}

// `seed --packs <group or slug,…>`: installs the agent packs in those
// folders of community/agents (study, studio, dev, …) or with those slugs,
// as the app does (agent_packs.ts installPack): the agent, its workflows,
// then its tier. Then it adds what each pack's pass needs to propose
// something (from the contract cases named in PACK_DATA), runs each
// workflow once and fails naming any pack that changed nothing. A
// workspace holds at most 10 agents (members.rs MAX_AGENTS), so the 33
// packs need several seeds.
async function seedPacks(session, wanted) {
  const index = JSON.parse(readFileSync(join(app, "../../community/agents/index.json"), "utf8"));
  const packs = index.filter((line) => wanted.includes(line.slug) || wanted.includes(line.path.split("/")[0]));
  const unknown = wanted.filter((w) => !index.some((line) => line.slug === w || line.path.startsWith(`${w}/`)));
  if (unknown.length) fail(`--packs: no pack or folder ${unknown.join(", ")} in community/agents/index.json`);
  if (packs.length > 10) fail(`--packs: ${packs.length} packs, but a workspace holds at most 10 agents`);
  const missing = packs.filter((p) => !PACK_DATA[p.slug] && !PACK_SKIPPED[p.slug]).map((p) => p.slug);
  if (missing.length) fail(`--packs: no seed data yet for ${missing.join(", ")}`);
  const workflows = [];
  for (const line of packs) {
    const pack = JSON.parse(readFileSync(join(app, "../../community/agents", line.path), "utf8"));
    await api(session, "POST", "/settings/agents", { name: pack.name, slug: pack.slug });
    const agent = (await api(session, "GET", "/agents")).agents.find((a) => a.slug === pack.slug).id;
    for (const w of pack.workflows) {
      const tool = w.tool || null;
      const made = await api(session, "POST", "/workflows", {
        name: w.name, instructions: tool ? null : w.instructions, tool, tool_arguments: tool ? (w.tool_arguments ?? {}) : null,
        saves: false, fetches: false, remote_server_ids: [], starts: w.starts ?? [], conditions: w.conditions ?? null,
        ...(w.runs_on && { runs_on: w.runs_on }), enabled: false, agent_id: agent
      });
      workflows.push({ slug: pack.slug, id: made.id });
    }
    await api(session, "PUT", `/agents/${agent}/tiers`, { tier: pack.tier });
  }
  for (const line of packs) await PACK_DATA[line.slug]?.(session);
  // Past the 5 minutes edit etiquette waits after a person's edit (ai/etiquette.rs).
  psql(`UPDATE changes SET created_at = created_at - interval '10 minutes' WHERE account_id = '${session.account}';`);
  for (const { slug, id } of workflows) {
    if (PACK_SKIPPED[slug]) continue;
    const { run_id } = await api(session, "POST", `/workflows/${id}/run`);
    for (let i = 0; i < 60 && (await api(session, "GET", `/ai/runs/${run_id}`)).status === "running"; i++) await new Promise((r) => setTimeout(r, 500));
  }
  // A tier turns the pack's starts on, so a pass may have run before the
  // one above: count every run of the workflow.
  const idle = workflows.filter(({ slug, id }) => !PACK_SKIPPED[slug] && psql(`SELECT count(*) FROM ai_actions a JOIN ai_runs r ON r.id = a.ai_run_id WHERE r.workflow_id = '${id}';`) === "0");
  if (idle.length) fail(`--packs: ${idle.map((w) => w.slug).join(", ")} changed nothing`);
  return packs.length;
}

// Packs the seed installs but doesn't run, and why.
const PACK_SKIPPED = {
  "pull-requests": "runs on a device, with a runner set up for code changes",
  reviewer: "looks at the other agents' sets as their runs end"
};

const dayFromNow = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
// A 4×4 PNG, three columns #1d3557 and one #e63946 (audience_agents.rs DUSK_PNG).
const DUSK_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAE0lEQVR42mOQNQ2HoGeWbgzEcQBR0w2B+Y/h8gAAAABJRU5ErkJggg==";

async function studioReference(session, title, tags) {
  const res = await fetch(`${session.server}/api/v1/attachments?id=${crypto.randomUUID()}&name=${encodeURIComponent(`${title}.png`)}`, {
    method: "POST", headers: { Authorization: `Bearer ${session.token}`, "X-Aquamarine-Account": session.account, "Content-Type": "image/png" }, body: Buffer.from(DUSK_PNG, "base64")
  });
  if (!res.ok) fail(`upload ${title}.png: ${res.status} ${await res.text()}`);
  const { name } = await res.json();
  await api(session, "POST", "/extensions/studio/records/references", { data: { title, file: name, kind: "photo" }, tags });
}

let studioInstalled = false;
async function installStudio(session) {
  if (studioInstalled) return;
  const m = JSON.parse(readFileSync(join(app, "../../community/studio/manifest.json"), "utf8"));
  await api(session, "PUT", "/extensions/studio", { name: m.name, version: m.version, collections: m.collections, tools: m.tools });
  studioInstalled = true;
}

// What each pack's pass needs to propose a change, from its contract case.
const PACK_DATA = {
  // audience_agents.rs lecture_flashcards: a note in Lectures with a term
  // defined, last changed more than 2 minutes ago.
  "lecture-flashcards": async (session) => {
    const folder = (await api(session, "POST", "/pages", { title: "Lectures", kind: "folder" })).id;
    const note = (await api(session, "POST", "/pages", { title: "Week 4", parent_id: folder, body: "Osmosis: water moving across a membrane\n\nDiffusion: particles spreading from high to low concentration" })).id;
    psql(`UPDATE pages SET updated_at = now() - interval '5 minutes' WHERE id = '${note}';`);
  },
  // exam_practice_quiz: an exam 1 to 3 days away.
  "exam-practice": (session) => api(session, "POST", "/calendar_events", { title: "Biology midterm", starts_at: `${dayFromNow(2)}T12:00:00Z`, ends_at: `${dayFromNow(2)}T13:00:00Z` }),
  // book_study_sessions: an open practice task with no time.
  "study-sessions": (session) => api(session, "POST", "/tasks", { title: "Practice quiz: Chemistry final", due_on: dayFromNow(5), duration_minutes: 45 }),
  // image_palettes: a new library image no saved palette matches.
  "image-palettes": async (session) => {
    await installStudio(session);
    await studioReference(session, "Dusk street", []);
  },
  // moodboard_offers: a tagged image and a board on a canvas with that tag.
  "moodboard-offers": async (session) => {
    await installStudio(session);
    await studioReference(session, "Harbour at dusk", ["coast"]);
    const canvas = (await api(session, "POST", "/pages", { title: "Coast", kind: "canvas", body: JSON.stringify({ nodes: [], edges: [] }) })).id;
    await api(session, "POST", "/extensions/studio/records/boards", { data: { title: "Coast", tag: "coast", note_id: canvas } });
  },
  // notes_agents.rs: two notes whose titles differ only in case.
  "merge-finder": async (session) => {
    await api(session, "POST", "/pages", { title: "Venue options", body: "Town hall" });
    await api(session, "POST", "/pages", { title: "venue options", body: "Library" });
  },
  // notes_agents.rs: three notes with the same headings.
  "template-spotting": async (session) => {
    for (const day of ["12 Dec", "19 Dec", "26 Dec"]) await api(session, "POST", "/pages", { title: `Standup ${day}`, body: `# Standup ${day}\n## Done\n- x\n## Next\n## Blockers` });
  },
  // dev_log: a task with a pull request, finished within 48 hours.
  "dev-log": async (session) => {
    const task = (await api(session, "POST", "/tasks", { title: "Fix the login redirect", notes: "Draft PR: https://github.com/owner/repo/pull/7" })).id;
    await api(session, "POST", `/tasks/${task}/complete`, {});
  }
};

// A real provider to record fixtures from, from the environment.
function realModel() {
  const env = process.env;
  if (!env.AQUAMARINE_DRIVE_MODEL_KIND) return null;
  for (const name of ["AQUAMARINE_DRIVE_MODEL_URL", "AQUAMARINE_DRIVE_MODEL", "AQUAMARINE_DRIVE_MODEL_KEY"]) if (!env[name]) fail(`${name} is needed with AQUAMARINE_DRIVE_MODEL_KIND`);
  return { name: "Drive recording", kind: env.AQUAMARINE_DRIVE_MODEL_KIND, base_url: env.AQUAMARINE_DRIVE_MODEL_URL, model: env.AQUAMARINE_DRIVE_MODEL, api_key: env.AQUAMARINE_DRIVE_MODEL_KEY };
}

// An OpenAI-style chat completions endpoint, streamed when the request asks
// for it. A DRIVE-SET or DRIVE-LONG prompt gets standInCalls' changes;
// otherwise each request takes the next turn an `answers` step queued, then
// one fixed answer. `answer` also serves the browser's requests to
// api.openai.com.
const FIXED_ANSWER = "This is the stand-in model from script/drive.mjs.";
const script = [];
let callCount = 0;

function answer(body) {
  const request = (() => { try { return JSON.parse(body); } catch { return {}; } })();
  const stream = request.stream === true;
  const preset = standInCalls(request);
  const turn = preset ? { text: null } : script.shift() ?? { text: FIXED_ANSWER };
  const calls = preset ?? (turn.calls ?? []).map((c) => ({ id: `call_${++callCount}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.arguments ?? {}) } }));
  const finish = calls.length ? "tool_calls" : "stop";
  if (!stream) {
    const message = { role: "assistant", content: turn.text ?? null, ...(calls.length && { tool_calls: calls }) };
    return { type: "application/json", body: JSON.stringify({ choices: [{ index: 0, message, finish_reason: finish }] }) };
  }
  const chunk = (delta, finish_reason = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  let out = chunk({ role: "assistant", content: turn.text ?? "" });
  calls.forEach((c, index) => { out += chunk({ tool_calls: [{ index, ...c }] }); });
  return { type: "text/event-stream", body: `${out}${chunk({}, finish)}data: [DONE]\n\n` };
}

// Tool calls the stand-in model makes for a prompt with DRIVE-SET (a note,
// then a task on it) or DRIVE-LONG (12 tasks), so a change set can be driven.
function standInCalls(request) {
  const messages = Array.isArray(request.messages) ? request.messages : [];
  const asked = JSON.stringify(messages.filter((m) => m.role === "user"));
  const results = messages.filter((m) => m.role === "tool");
  const call = (name, args, i = 0) => ({ id: `call_${results.length}_${i}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
  if (!request.tools) return null;
  // The Reviewer's overlap check (ai/reviewer.rs) asks for one "review" call.
  if (request.tools.some((t) => t.function?.name === "review")) {
    const prompt = messages.filter((m) => m.role === "user").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
    return [call("review", reviewAnswer(prompt))];
  }
  const nightAgent = /DRIVE-NIGHT-([A-Z])/.exec(JSON.stringify(messages.filter((m) => m.role !== "tool")))?.[1];
  if (nightAgent && results.length === 0) return nightCalls(nightAgent).map(([name, args], i) => call(name, args, i));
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

// The record each line of a change set names: its summary's first quote
// (toolbox.rs `summary`), as in `Change task “Venue walkthrough”: due on`.
const recordsOf = (lines) => lines.split("\n").map((line) => /“([^”]+)”/.exec(line)?.[1]).filter(Boolean);

// The stand-in Reviewer's answer for the two sets in its prompt ("Older set,
// from …" then "Newer set, from …"): merge when both change one record, with
// a reason that names it.
function reviewAnswer(prompt) {
  const [, older = "", newer = ""] = /Older set, from [^\n]*:\n([\s\S]*?)\n\nNewer set, from [^\n]*:\n([\s\S]*)/.exec(prompt) ?? [];
  const shared = recordsOf(older).find((name) => recordsOf(newer).includes(name));
  if (!shared) return { merge: false, reason: "They change different records." };
  const due = (lines) => lines.split("\n").some((line) => line.includes(`“${shared}”`) && /\bdue\b/.test(line));
  return { merge: true, reason: due(older) && due(newer) ? `Both move the due date of ${shared}.` : `Both change ${shared}.` };
}

// Fails when the Reviewer merged no set, or merged one with a reason that
// names no record both sets change, so a later shot can't show a reason
// that doesn't fit.
function checkMergeReasons(session) {
  const rows = psql(`SELECT h.reason || E'\\x1f' || (SELECT string_agg(summary, E'\\x1e') FROM ai_actions WHERE ai_run_id = h.ai_run_id) || E'\\x1f' || (SELECT string_agg(summary, E'\\x1e') FROM ai_actions WHERE ai_run_id = h.merged_into)
    FROM review_holds h WHERE h.account_id = '${session.account}' AND h.kind = 'merged';`);
  if (!rows) fail("the Reviewer merged no set: its overlap check did not run or answered merge false");
  for (const row of rows.split("\n").filter(Boolean)) {
    const [reason, newer, older] = row.replaceAll("\x1e", "\n").split("\x1f");
    const shared = recordsOf(older).filter((name) => recordsOf(newer).includes(name));
    if (!shared.some((name) => reason.includes(name))) fail(`the Reviewer merged a set saying "${reason}", which names none of ${JSON.stringify(shared)}`);
  }
}

// `seed --agents-night`: the records the agents' runs change, by name, and
// how many runs each agent has made, so its later runs propose new tasks.
const night = { records: {}, runs: {}, editDuring: null };

// A simulated night: A and D change the same task (overlap), B repeats one
// of A's changes (duplicate), C changes a task someone edits while its run
// is going (stale). A's later runs each add a task, to fill its group.
function nightCalls(agent) {
  const n = (night.runs[agent] = (night.runs[agent] ?? 0) + 1);
  const { walkthrough, packets } = night.records;
  if (agent === "A" && n === 1) return [["tasks_update", { id: walkthrough, due_on: "2026-12-22" }], ["tasks_create", { title: "Walk the venue with Sam" }]];
  if (agent === "A") return [["tasks_create", { title: `Confirm venue detail ${n}` }]];
  if (agent === "B") return [["tasks_create", { title: "Walk the venue with Sam" }]];
  if (agent === "C") return [["tasks_update", { id: packets, priority: 3 }]];
  if (agent === "D") return [["tasks_update", { id: walkthrough, due_on: "2026-12-23" }], ["tasks_create", { title: "Book the caterer" }]];
  const id = night.records.note;
  if (agent === "E") return [["notes_replace_line", { id, line: NIGHT_LINES.sponsors, text: NIGHT_LINES.sponsors.replace("Pebblebed", "[[Pebblebed]]").replace("Hackathon budget", "[[Hackathon budget]]"), link: "Pebblebed" }]];
  if (agent === "F") return [["notes_replace_line", { id, line: NIGHT_LINES.catering, text: `${NIGHT_LINES.catering.slice(0, -1)} ($14 a head).` }]];
  if (agent === "G") return [["notes_replace_line", { id, line: NIGHT_LINES.venue, text: "Venue: Northside Hall, walkthrough Friday.", reason: "Newer: Venue confirmed (12 Dec)" }]];
  if (agent === "H") return [["notes_insert_after", { id, after: NIGHT_LINES.question, text: "Both Northside Hall and the Innovation Hub have lifts to every floor; the Old Mill has none." }]];
  return [];
}

const NIGHT_LINES = {
  sponsors: "Sponsors: Northside Robotics confirmed, Pebblebed still deciding. Budget sits in Hackathon budget.",
  venue: "Venue TBD, walkthrough Friday.",
  catering: "Catering: 2 quotes in, cheapest is Rosa's.",
  question: "? Which venues have step-free access"
};
const NIGHT_NOTE = [NIGHT_LINES.sponsors, NIGHT_LINES.venue, "I'll send Maya the budget by Tuesday.", NIGHT_LINES.catering, "Need 4 more judges.", NIGHT_LINES.question, "Floor plan and run of show: see linked notes."].join("\n\n");

async function standInModel() {
  const { createServer } = await import("node:http");
  const model = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", async () => {
      // An edit made while C's run is going, before its change is proposed.
      if (night.editDuring && body.includes("DRIVE-NIGHT-C") && !body.includes('"role":"tool"')) {
        const edit = night.editDuring;
        night.editDuring = null;
        await edit().catch(() => {});
      }
      const out = answer(body);
      res.writeHead(200, { "Content-Type": out.type });
      res.end(out.body);
    });
  });
  await new Promise((resolve, reject) => model.once("error", reject).listen(AI_PORT, "127.0.0.1", resolve));
  return model;
}

// Runs the steps and answers the exit code. `loop` is set by `loop`: the
// folder its file is in, where `answers` files are found, and where the
// `start`, `end` and `poster` marks are collected.
async function drive(args, loop = null) {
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
  // /__drive/frame.html is the page `frame` puts the app in, served from the
  // app's origin so the frame shares its storage.
  const framePage = {
    name: "drive-frame",
    configureServer(s) {
      s.middlewares.use("/__drive/frame.html", (_req, res) => {
        res.setHeader("Content-Type", "text/html");
        res.end(harness());
      });
    }
  };
  const vite = await createServer({ root: app, logLevel: "error", plugins: [framePage], server: { port: Number(process.env.AQUAMARINE_DRIVE_VITE_PORT) || 0, host: "127.0.0.1" } });
  await vite.listen();
  const url = vite.resolvedUrls.local[0];

  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true });
  // A loop's browser is on the seeded workspace's clock (UTC), so Today shows
  // no "this device is on another time" notice.
  const scheme = process.env.AQUAMARINE_DRIVE_SCHEME;
  const context = await browser.newContext({ viewport: size, deviceScaleFactor: dpr, ...(scheme === "dark" && { colorScheme: "dark" }), ...(loop && { timezoneId: "UTC" }), ...(touch && { hasTouch: true, isMobile: true }), ...(video && { recordVideo: { dir: video, size } }) });
  // The live stream never ends, so a networkidle wait would never return;
  // without it the app asks for changes instead. AQUAMARINE_DRIVE_LIVE=1 keeps
  // it, for runs that wait only on text or selectors.
  if (process.env.AQUAMARINE_DRIVE_LIVE !== "1") await context.route("**/api/v1/live", (route) => route.abort());
  // A script run before the app, such as a stand-in for the desktop app's
  // window.__TAURI_INTERNALS__, to show desktop-only views.
  if (process.env.AQUAMARINE_DRIVE_INIT) await context.addInitScript({ path: process.env.AQUAMARINE_DRIVE_INIT });
  // The browser calls a provider itself only at these hosts (device_workflows.ts);
  // here the stand-in answers, so nothing leaves the machine.
  if (session?.ai && !session.real) {
    await context.route(/^https:\/\/api\.(openai|anthropic)\.com\//, (route) => {
      const out = answer(route.request().postData() ?? "");
      return route.fulfill({ status: 200, contentType: out.type, body: out.body, headers: { "Access-Control-Allow-Origin": "*" } });
    });
  }
  // A recording shows no pointer, so a dot follows it.
  if (video) await context.addInitScript(() => {
    addEventListener("pointermove", (e) => {
      let dot = document.getElementById("drive-pointer");
      if (!dot) {
        dot = document.createElement("div");
        dot.id = "drive-pointer";
        dot.style.cssText = "position:fixed;z-index:2147483647;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:rgba(20,20,20,.35);border:2px solid #fff;pointer-events:none;transition:transform .1s";
        document.documentElement.append(dot);
      }
      dot.style.left = `${e.clientX}px`;
      dot.style.top = `${e.clientY}px`;
      dot.style.transform = e.pointerType === "pen" ? "scale(.4)" : "";
    }, true);
  });
  const page = await context.newPage();
  // Marks are seconds from here, which is where the recording starts.
  const t0 = Date.now();
  const at = () => (Date.now() - t0) / 1000;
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

  // Where click, fill, see and snapshot look: the page, or the app's frame
  // once `frame` ran.
  let appFrame = null;
  const ui = () => appFrame ?? page;
  const target = (name) =>
    ui().getByRole("button", { name, exact: true })
      .or(ui().getByRole("link", { name, exact: true }))
      .or(ui().getByRole("tab", { name, exact: true }))
      .or(ui().getByRole("menuitem", { name, exact: true }))
      .or(ui().getByRole("menuitemradio", { name, exact: true }))
      .or(ui().getByRole("checkbox", { name, exact: true }))
      .or(ui().getByRole("switch", { name, exact: true }))
      .or(ui().getByRole("treeitem", { name, exact: true }))
      .or(ui().getByRole("option", { name, exact: true }))
      .or(ui().getByRole("textbox", { name, exact: true }))
      .first();

  // The panel beside the app in a split frame.
  const panel = {
    head: (text) => page.evaluate((t) => { document.querySelector("#side header").textContent = t; }, text),
    add: (text, kind) => page.evaluate(([t, k]) => {
      const line = document.createElement("div");
      line.className = k;
      line.textContent = t;
      document.getElementById("lines").append(line);
      return document.getElementById("lines").childElementCount - 1;
    }, [text, kind]),
    set: (index, text) => page.evaluate(([i, t]) => { document.getElementById("lines").children[i].textContent = t; }, [index, text]),
    clear: () => page.evaluate(() => { document.getElementById("lines").replaceChildren(); })
  };
  let cipherTimer = null;
  // Note ids by title, read by `seal` before the titles are encrypted.
  const titles = new Map();
  // A person's typing: 50 to 140 ms a key, longer after a word or a sentence.
  // Seeded, so a loop types the same way each time it is recorded.
  let typingSeed = 7;
  const keyDelay = (ch) => {
    typingSeed = (typingSeed * 1103515245 + 12345) % 2147483648;
    const jitter = 50 + (typingSeed / 2147483648) * 90;
    return jitter + (ch === " " ? 40 : /[.,!?]/.test(ch) ? 180 : 0);
  };
  const marks = { segments: [], open: null, poster: null };
  // Relative to the loop file, else to the working folder.
  const local = (path) => (isAbsolute(path) ? path : resolve(loop?.dir ?? process.cwd(), path));
  // With the live stream open the network is never idle, so a load waits for
  // the app to draw and its first requests to answer instead.
  const settle = async (target) => {
    if (process.env.AQUAMARINE_DRIVE_LIVE !== "1") return target.waitForLoadState("networkidle");
    await target.waitForSelector("#app *", { timeout: 30_000 });
    await target.waitForTimeout(1500);
  };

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
      await settle(page);
      if (eink) await einkFrame();
    },
    demo: async () => {
      entry = `${url}demo.html`;
      await page.goto(entry);
      await settle(page);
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
      await settle(page);
      await einkFrame();
    },
    click: async (name) => target(name).click({ timeout: 5000 }),
    hover: async (name) => target(name).hover({ timeout: 5000 }),
    extclick: async (name) => {
      const view = ui().frameLocator("iframe").first();
      await view.getByRole("button", { name }).or(view.getByRole("link", { name })).or(view.getByRole("tab", { name })).or(view.getByRole("menuitem", { name })).or(view.locator(`summary[aria-label="${name}"]`)).first().click({ timeout: 5000 });
    },
    fill: async (label, text) => ui().getByLabel(label, { exact: true }).or(ui().getByPlaceholder(label, { exact: true })).first().fill(text, { timeout: 5000 }),
    press: async (key) => page.keyboard.press(key),
    select: async (text) => ui().getByText(text).first().click({ clickCount: 3, timeout: 5000 }),
    eval: async (js) => console.log(`eval: ${JSON.stringify(await ui().locator("body").evaluate((_, code) => (0, eval)(code), js))}`),
    hover: async (text) => {
      const whole = text.startsWith("=");
      const part = /^(.*)\[(.+)\](.*)$/.exec(text);
      const at = await ui().locator("body").evaluate((body, [wanted, skip, length, exact]) => {
        // The page's own text before the sidebar's, which often repeats it.
        const main = body.querySelector(".content");
        const nodes = (root) => { const out = []; const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) out.push(n); return out; };
        for (const n of [...(main ? nodes(main) : []), ...nodes(body)]) {
          const i = exact ? (n.nodeValue === wanted ? 0 : -1) : (n.nodeValue || "").indexOf(wanted);
          if (i < 0 || n.parentElement?.closest("[data-ai-ui], script, style")) continue;
          const range = document.createRange();
          range.setStart(n, i + skip);
          range.setEnd(n, i + skip + length);
          const r = range.getClientRects()[0];
          if (r && r.width) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }
        return null;
      }, whole ? [text.slice(1), 0, text.length - 1, true] : part ? [part[1] + part[2] + part[3], part[1].length, part[2].length, false] : [text, 0, text.length, false]);
      if (at) await page.mouse.move(at.x, at.y);
      else await ui().getByText(text).first().hover({ timeout: 5000 });
    },
    type: async (text) => page.keyboard.type(text.replaceAll("\\n", "\n"), { delay: 5 }),
    wait: async (ms) => page.waitForTimeout(Number(ms)),
    resize: async (size) => {
      const [width, height] = size.split("x").map(Number);
      if (!width || !height) throw new Error(`resize: give WxH, not ${size}`);
      await page.setViewportSize({ width, height });
      // Two frames: the resize observers run, then what they changed is drawn.
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    },
    framefit: async () => {
      const frames = await ui().locator("iframe.ext-frame.view, iframe.ext-frame.card").elementHandles();
      if (!frames.length) throw new Error("framefit: no extension view or card on the page");
      for (const handle of frames) {
        const short = await (await handle.contentFrame()).evaluate(() => {
          const content = Math.max(document.documentElement.getBoundingClientRect().height,
            ...[...document.body.querySelectorAll("*")].filter((el) => el.checkVisibility()).map((el) => el.getBoundingClientRect().bottom));
          return content - innerHeight > 1 ? `${Math.round(content - innerHeight)}px of ${Math.round(content)}px cut off` : null;
        });
        if (short) throw new Error(`framefit: ${short}`);
      }
      console.log(`framefit: ${frames.length} frame(s) show all their content`);
    },
    marginfit: async () => {
      const found = await ui().locator("body").evaluate((body) => {
        const box = (el, inset = 0) => { const r = el.getBoundingClientRect(); return { l: r.left + inset, t: r.top + inset, r: r.right - inset, b: r.bottom - inset }; };
        const meet = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
        // A mark's button is 24px around its 7px dot (marks.css).
        const marks = [...body.querySelectorAll(".mark-dot")].map((el) => box(el, 8.5));
        const rows = [...body.querySelectorAll(".sg-row")].filter((el) => el.checkVisibility()).map((el) => ({ el, at: box(el) }));
        const hit = rows.find((row) => marks.some((m) => meet(row.at, m)));
        return { marks: marks.length, rows: rows.length, hit: hit ? hit.el.getAttribute("aria-label") || hit.el.textContent : null };
      });
      if (!found.marks) throw new Error("marginfit: no change marks on the page");
      if (found.hit != null) throw new Error(`marginfit: the suggestion "${found.hit}" sits on a change mark`);
      console.log(`marginfit: ${found.rows} suggestion(s) clear of ${found.marks} mark(s)`);
    },
    steady: async (text) => {
      const blocks = () => ui().locator("body").evaluate((body) => [...body.querySelectorAll(".ProseMirror :is(p, h1, h2, h3, h4, h5, h6, li), .cm-content .cm-line")]
        .map((el) => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top), height: Math.round(r.height), text: el.textContent.slice(0, 40) }; }));
      const before = await blocks();
      await ui().getByText(text).first().click({ timeout: 5000 });
      await page.keyboard.press("End");
      await page.waitForTimeout(600);
      const after = await blocks();
      const moved = before.find((b, i) => !after[i] || after[i].top !== b.top || after[i].height !== b.height);
      if (!before.length) throw new Error("steady: no text blocks on the page");
      if (moved) throw new Error(`steady: "${moved.text}" moved or changed height when the caret entered "${text}"`);
      const place = await ui().locator(".suggest-pills:has(.suggest-plan)").first().getAttribute("data-place", { timeout: 2000 }).catch(() => null);
      console.log(`steady: ${before.length} block(s) kept their place; the plan label is ${place ? `in the ${place}` : "not shown"}`);
    },
    snapshot: async () => console.log(await ui().locator("body").ariaSnapshot()),
    screenshot: async (path) => {
      if (eink) await einkFrame();
      await page.screenshot({ path });
      console.log(`saved ${path}`);
    },
    slowtype: async (text) => {
      for (const ch of text.replaceAll("\\n", "\n")) {
        await page.keyboard.type(ch);
        await page.waitForTimeout(keyDelay(ch));
      }
    },
    resizeto: async (size, ms) => {
      const [width, height] = size.split("x").map(Number);
      if (!width || !height) throw new Error(`resizeto: give WxH, not ${size}`);
      // In a frame the frame narrows on a fixed page, so the recording keeps
      // its size; else the window itself does.
      const from = appFrame
        ? await page.evaluate(() => { const r = document.querySelector("iframe").getBoundingClientRect(); return { width: r.width, height: r.height }; })
        : page.viewportSize();
      const frames = Math.max(1, Math.round(Number(ms) / 33));
      for (let i = 1; i <= frames; i++) {
        // Eased, as a window edge dragged by hand slows at the end.
        const k = 1 - (1 - i / frames) ** 3;
        const w = Math.round(from.width + (width - from.width) * k);
        const h = Math.round(from.height + (height - from.height) * k);
        if (appFrame) await page.evaluate(([fw, fh]) => { const f = document.querySelector("iframe"); f.style.width = `${fw}px`; f.style.height = `${fh}px`; }, [w, h]);
        else await page.setViewportSize({ width: w, height: h });
        await page.waitForTimeout(33);
      }
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    },
    pen: async (points) => {
      const path = points.trim().split(/\s+/).map((p) => p.split(",").map(Number));
      if (path.length < 2 || path.some((p) => p.length !== 2 || p.some((n) => !Number.isFinite(n)))) throw new Error(`pen: give two or more x,y points, not ${points}`);
      // Playwright has no pen; Chromium takes one through the DevTools protocol,
      // and hit-tests it into frames as a real pen.
      const cdp = await context.newCDPSession(page);
      const send = (type, [x, y], force) => cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, force, pointerType: "pen" });
      await send("mousePressed", path[0], 0.3);
      let step = 0;
      for (let i = 1; i < path.length; i++) {
        const [ax, ay] = path[i - 1];
        const [bx, by] = path[i];
        const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / 4));
        for (let j = 1; j <= n; j++) {
          step++;
          await send("mouseMoved", [ax + ((bx - ax) * j) / n, ay + ((by - ay) * j) / n], 0.45 + 0.25 * Math.sin(step / 9));
          await page.waitForTimeout(8);
        }
      }
      await send("mouseReleased", path.at(-1), 0);
      await cdp.detach();
    },
    see: async (text) => ui().getByText(text).first().waitFor({ state: "visible", timeout: 60_000 }),
    frame: async (kind, title) => {
      if (kind !== "split" && kind !== "window") throw new Error(`frame: give split or window, not ${kind}`);
      await page.goto(`${url}__drive/frame.html`);
      await page.evaluate(([k, t]) => { document.body.dataset.kind = k; document.querySelector("#side header").textContent = t; }, [kind, title]);
      appFrame = page.frame({ name: "app" });
      await appFrame.goto(`${entry}#/today`);
      await settle(appFrame);
    },
    // Moves within the app without loading it again, as a click on a link does.
    nav: async (route) => {
      await ui().evaluate((r) => { location.hash = `#/${r}`; }, route);
      await page.waitForTimeout(400);
    },
    open: async (title) => {
      const id = titles.get(title) ?? (await api(session, "GET", "/pages")).find((p) => p.title === title)?.id;
      if (!id) throw new Error(`open: no note titled ${title}`);
      await steps.nav(`page/${id}`);
    },
    term: async (text) => {
      const line = await panel.add("> ", "you");
      let shown = "> ";
      for (const ch of text) {
        shown += ch;
        await panel.set(line, shown);
        await page.waitForTimeout(keyDelay(ch));
      }
      await page.waitForTimeout(500);
    },
    mcp: async (tool, json) => {
      if (!session?.mcp) throw new Error("mcp: seed with --mcp <client> first");
      // {{day}} is today's date, {{day+1}} tomorrow's, so a loop keeps working.
      const dated = json.replace(/\{\{day([+-]\d+)?\}\}/g, (_, n) => {
        const d = new Date(Date.now() + Number(n ?? 0) * 86_400_000);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      });
      let args;
      try { args = JSON.parse(dated); } catch { throw new Error(`mcp: the arguments are not JSON: ${json}`); }
      const shown = Object.entries(args).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(", ");
      await panel.add(`● aquamarine - ${tool} (MCP)(${shown})`, "call");
      const text = await mcpCall(session, tool, args);
      // A record answer shows as its title, as a terminal client would summarise it.
      let line = text.split("\n")[0];
      try {
        const record = JSON.parse(text);
        if (record?.title) line = `"${record.title}"${record.id ? ` · ${String(record.id).slice(0, 8)}` : ""}`;
      } catch { /* not JSON: the first line as it is */ }
      await panel.add(`  ⎿  ${line.slice(0, 160)}`, "out");
    },
    say: async (text) => {
      await panel.add(text, "you");
      await page.waitForTimeout(400);
    },
    cipher: async (title) => {
      const id = titles.get(title) ?? (await api(session, "GET", "/pages")).find((p) => p.title === title)?.id;
      if (!id) throw new Error(`cipher: no note titled ${title}`);
      clearInterval(cipherTimer);
      // Not `api`, which ends the process on an error answer.
      const show = async () => {
        const res = await fetch(`${session.server}/api/v1/pages/${id}`, { headers: { Authorization: `Bearer ${session.token}`, "X-Aquamarine-Account": session.account, Accept: "application/json" } });
        if (!res.ok) return;
        const row = await res.json();
        const lines = row.ciphertext
          ? [`id           ${row.id}`, `key_version  ${row.key_version}`, `title        ${row.title ?? "(sealed)"}`, "ciphertext", row.ciphertext.slice(0, 900)]
          : [`id     ${row.id}`, `title  ${row.title}`, "body", (row.body ?? "").slice(0, 900)];
        await page.evaluate((all) => {
          const pre = document.getElementById("lines");
          pre.style.justifyContent = "flex-start";
          pre.replaceChildren(...all.map((t, i) => Object.assign(document.createElement("div"), { textContent: t, className: i === all.length - 1 ? "cipher" : "out" })));
        }, lines).catch(() => {});
      };
      await show();
      cipherTimer = setInterval(() => void show().catch(() => {}), 1000);
    },
    // A browser cannot make the account key or encrypt a collection, so a
    // stand-in for the desktop app does both from here (demos/desktop_keys.mjs),
    // then approves this browser, which is then clicked through as a person
    // would.
    seal: async () => {
      for (const p of await api(session, "GET", "/pages")) if (p.title) titles.set(p.title, p.id);
      const desktopToken = randomBytes(18).toString("hex");
      const digest = (t) => createHash("sha256").update(t).digest("hex");
      const [identityId, desktopId] = psql(`INSERT INTO sessions (identity_id, token, kind, name, interactive, created_at, updated_at)
        SELECT identity_id, '${digest(desktopToken)}', 'device', 'Desktop app', true, now(), now() FROM sessions WHERE token = '${digest(session.token)}' RETURNING identity_id, id;`).split("\n")[0].split("|");
      const call = async (token, method, path, body) => {
        const res = await fetch(`${session.server}/api/v1${path}`, { method, headers: { Authorization: `Bearer ${token}`, "X-Aquamarine-Account": session.account, "Content-Type": "application/json", Accept: "application/json" }, body: body && JSON.stringify(body) });
        if (!res.ok) throw new Error(`seal: ${method} ${path}: ${res.status} ${await res.text()}`);
        return res.status === 204 ? null : res.json();
      };
      const cc = await vite.ssrLoadModule("/src/collection_crypto.ts");
      const { messages } = await vite.ssrLoadModule("/src/account_keys.ts");
      const { desktop } = await import("./demos/desktop_keys.mjs");
      const stand = await desktop({ cc, messages, call, token: desktopToken, sessionId: desktopId, identityId, accountId: session.account });
      await stand.encryptNotes();
      await steps.nav("settings/encryption");
      // A browser usually makes its device key on its own, so Start shows
      // only sometimes.
      await target("Start").or(target("Check again")).first().waitFor({ timeout: 15_000 });
      if (await target("Start").isVisible()) await target("Start").click();
      let browserKey = "";
      for (let i = 0; i < 50 && !browserKey; i++) {
        browserKey = psql(`SELECT coalesce(public_key, '') FROM sessions WHERE token = '${digest(session.token)}';`);
        if (!browserKey) await page.waitForTimeout(200);
      }
      if (!browserKey) throw new Error("seal: the browser registered no device key");
      const browserId = psql(`SELECT id FROM sessions WHERE token = '${digest(session.token)}';`);
      await stand.approve(browserId, browserKey);
      await target("Check again").click({ timeout: 10_000 });
      await target("Codes match").click({ timeout: 10_000 });
      await ui().getByText("Use the recovery code").waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
    },
    answers: async (file) => {
      let text = readFileSync(local(file), "utf8");
      // {{note:<title>}} in a list of turns is that note's id.
      if (text.includes("{{note:")) {
        const pages = await api(session, "GET", "/pages");
        text = text.replace(/\{\{note:([^}]+)\}\}/g, (_, title) => pages.find((p) => p.title === title)?.id ?? "");
      }
      const data = JSON.parse(text);
      if (Array.isArray(data)) {
        script.push(...data);
        return;
      }
      if (data.version !== 1) throw new Error(`answers: ${file} is neither a list of turns nor a version 1 fixture`);
      // The demo's own `resolve`, so a fixture plays as the demo plays it.
      const { resolve: proposals } = await vite.ssrLoadModule("/src/demo/fixtures.ts");
      const [tasks, projects, pages] = await Promise.all([api(session, "GET", "/tasks"), api(session, "GET", "/projects"), api(session, "GET", "/pages")]);
      const lookup = {
        task: (t) => tasks.find((x) => x.title === t),
        project: (n) => projects.find((x) => x.name === n)?.id,
        note: (t) => pages.find((x) => x.title === t)?.id
      };
      script.push(...turnsFor(data, proposals(data, new Date(), lookup)));
    },
    fixture: async (path, note, label) => {
      const conversations = await api(session, "GET", "/ai/runs");
      const newest = conversations.sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
      if (!newest) throw new Error("fixture: no AI run yet");
      const run = (await api(session, "GET", `/ai/runs/${newest.id}/conversation`)).at(-1);
      if (run.status !== "done") throw new Error(`fixture: the newest run is ${run.status}`);
      const [projects, pages] = await Promise.all([api(session, "GET", "/projects"), api(session, "GET", "/pages")]);
      const taskTitles = new Map();
      for (const a of run.actions) {
        if (a.tool === "tasks_update" && a.arguments?.id) taskTitles.set(a.arguments.id, (await api(session, "GET", `/tasks/${a.arguments.id}`)).title);
      }
      const names = {
        task: (id) => taskTitles.get(id),
        project: (id) => projects.find((p) => p.id === id)?.name,
        note: (id) => pages.find((p) => p.id === id)?.title
      };
      // A loop writes next to its video, never into script/demos/.
      const out = isAbsolute(path) ? path : resolve(loop ? dirname(loop.out) : process.cwd(), path);
      const { fixture, skipped } = toFixture(run, { id: basename(out, ".json"), label, note: note === "-" ? null : note, today: new Date(), names });
      writeFileSync(out, formatFixture(fixture));
      console.log(`wrote ${out}: ${fixture.reply.length} paragraph(s), ${fixture.actions.length} action(s)${skipped.length ? `; left out ${skipped.join(", ")}` : ""}`);
    },
    start: async () => {
      if (marks.open != null) throw new Error("start: the last start has no end");
      marks.open = at();
    },
    end: async () => {
      if (marks.open == null) throw new Error("end: no start before it");
      marks.segments.push([marks.open, at()]);
      marks.open = null;
    },
    poster: async () => {
      if (loop) await page.screenshot({ path: `${loop.out}.png` });
      marks.poster = at();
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
    if (loop) args = [...args, ...loopSteps(loop, (name) => steps[name]?.length)];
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
  clearInterval(cipherTimer);
  if (marks.open != null) marks.segments.push([marks.open, at()]);
  await context.close();
  const recording = video ? await page.video().path() : null;
  if (recording) console.log(`video: ${recording}`);
  await browser.close();
  await vite.close();
  model?.close();
  return { code, recording, marks };
}

// Calls one tool on the workspace's MCP server as the --mcp client, and
// answers the text of its result.
async function mcpCall(session, tool, args) {
  const res = await fetch(`${session.server}/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${session.mcp.token}`, "X-Aquamarine-Account": session.account, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } })
  });
  if (!res.ok) throw new Error(`mcp ${tool}: ${res.status} ${await res.text()}`);
  const body = await res.json();
  if (body.error) throw new Error(`mcp ${tool}: ${body.error.message}`);
  const text = (body.result?.content ?? []).map((c) => c.text ?? "").join("\n");
  if (body.result?.isError) throw new Error(`mcp ${tool}: ${text}`);
  return text;
}

// `loop <file>`: seeds, records the steps, and writes the cut video and poster.
async function playLoop(options) {
  const file = options[0];
  if (!file || !existsSync(file)) fail("usage: node script/drive.mjs loop <file> [--out <dir>]");
  const out = options.includes("--out") ? options[options.indexOf("--out") + 1] : join(state, "loops");
  const loop = readLoop(file);
  // Day offsets in `answers` and `fixture` count on the browser's clock.
  process.env.TZ = "UTC";
  if (loop.live) process.env.AQUAMARINE_DRIVE_LIVE = "1";
  const name = basename(file).replace(/\.[^.]+$/, "");
  mkdirSync(out, { recursive: true });
  // Playwright names the recording itself, so the folder holds only this one.
  const raw = join(out, `${name}.raw`);
  rmSync(raw, { recursive: true, force: true });
  mkdirSync(raw, { recursive: true });
  if (loop.seed) await seed(loop.seed);
  const flags = ["--size", loop.size, "--dpr", loop.dpr, ...(loop.touch ? ["--touch"] : []), "--video", raw];
  const { code, recording, marks } = await drive(flags, { dir: dirname(resolve(file)), out: join(out, name), ...loop });
  if (code) return code;
  if (!marks.segments.length) fail(`${file} has no start step, so nothing would be kept`);
  encode(recording, marks.segments, join(out, name));
  const kept = marks.segments.reduce((sum, [a, b]) => sum + b - a, 0);
  console.log(`wrote ${join(out, name)}.mp4, .webm${marks.poster != null ? " and .png" : ""} (${kept.toFixed(1)} s)`);
  return 0;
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
else if (args[0] === "loop") process.exit(await playLoop(args.slice(1)));
else if (args.length) process.exit((await drive(args)).code);
else fail("usage: node script/drive.mjs seed [--ai] [--sealed] [--mcp <client>] [--long] [--agents-night] [--packs <folder or slug,…>] | node script/drive.mjs [--size WxH] [--video <dir>] <step>... | node script/drive.mjs loop <file> [--out <dir>]");

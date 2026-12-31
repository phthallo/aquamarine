// Measuring only: three workspaces with made-up data, written to sessions.json.
//   node seed.mjs <file>   (server up)
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync, existsSync, writeFileSync } from "node:fs";
import { PROVIDER, api, psql } from "./common.mjs";
const community = new URL("../../community/", import.meta.url).pathname;
const manifests = readdirSync(community).map((d) => `${community}${d}/manifest.json`).filter(existsSync).map((f) => JSON.parse(readFileSync(f, "utf8")));
const SIZES = {
  small: { notes: 3, tasks: 5, events: 2, extensions: 0, messages: 0 },
  medium: { notes: 500, tasks: 1000, events: 300, extensions: 10, messages: 50 },
  large: { notes: 5000, tasks: 10000, events: 3000, extensions: 100, messages: 500 }
};
const words = "plan draft review budget travel garden course lecture meeting recipe client launch paper summer invoice kitchen team design notes weekly".split(" ");
let n = 7;
const word = () => words[(n = (n * 1103515245 + 12345) & 0x7fffffff) % words.length];
const text = (count) => Array.from({ length: count }, word).join(" ");
async function each(count, make) {
  let i = 0;
  await Promise.all(Array.from({ length: 6 }, async () => { while (i < count) await make(i++); }));
}
const sessions = {};
for (const [name, size] of Object.entries(SIZES)) {
  const token = randomBytes(18).toString("hex");
  const email = `measure-${name}-${randomBytes(3).toString("hex")}@measure.test`;
  const [account, user] = psql(`
    WITH identity AS (INSERT INTO identities (email_address, created_at, updated_at) VALUES ('${email}', now(), now()) RETURNING id),
    person AS (INSERT INTO users (identity_id, name, timezone, ai_enabled, created_at, updated_at) SELECT id, 'Kim', 'UTC', true, now(), now() FROM identity RETURNING id),
    workspace AS (INSERT INTO accounts (name, preferences, onboarded_at, created_at, updated_at) VALUES ('Workspace', '{"timezone": "UTC"}', now(), now(), now()) RETURNING id),
    member AS (INSERT INTO memberships (user_id, account_id, role, created_at, updated_at) SELECT person.id, workspace.id, 2, now(), now() FROM person, workspace),
    session AS (INSERT INTO sessions (identity_id, token, kind, name, interactive, created_at, updated_at) SELECT id, '${createHash("sha256").update(token).digest("hex")}', 'device', 'Measure', true, now(), now() FROM identity)
    SELECT workspace.id || '|' || person.id FROM workspace, person;`).split("|");
  const s = { token, account, user };
  const provider = await api(s, "POST", "/ai/providers", { name: "Stand-in", kind: "anthropic", base_url: PROVIDER, model: "measure", api_key: "sk-measure", selected: true });
  const projects = [];
  for (let i = 0; i < Math.min(5 * Math.ceil(size.tasks / 1000), 50); i++) projects.push((await api(s, "POST", "/projects", { name: `${word()} ${i}`, color: "blue" })).id);
  const pages = [];
  await each(size.notes, async (i) => {
    const link = pages.length ? `\n\nSee [[${pages[i % pages.length].title}]].` : "";
    const page = await api(s, "POST", "/pages", { title: `${text(3)} ${i}`, body: `## ${text(4)}\n\n${text(120)}\n\n- [ ] ${text(5)}\n- ${text(6)}\n\n${text(100)}${link}` });
    pages.push({ id: page.id, title: page.title });
  });
  await each(size.tasks, (i) => api(s, "POST", "/tasks", { title: `${text(4)} ${i}`, project_id: projects[i % projects.length], priority: i % 4, ...(i % 3 === 0 && { due_on: new Date(Date.now() + ((i % 60) - 20) * 864e5).toISOString().slice(0, 10) }) }));
  await each(size.events, (i) => {
    const at = new Date(Date.now() + ((i % 180) - 90) * 864e5); at.setUTCHours(8 + (i % 9), 0, 0, 0);
    return api(s, "POST", "/calendar_events", { title: `${text(3)} ${i}`, starts_at: at.toISOString(), ends_at: new Date(+at + 36e5).toISOString() });
  });
  // The community extensions, and past those, copies under other ids.
  for (let i = 0; i < size.extensions; i++) {
    const m = manifests[i % manifests.length];
    const id = i < manifests.length ? m.id : `${m.id}-${i}`;
    await api(s, "PUT", `/extensions/${id}`, { name: i < manifests.length ? m.name : `${m.name} ${i}`, version: m.version, collections: m.collections, tools: m.tools });
  }
  // Earlier messages: a run is a question and its reply, and carries the
  // conversation on in its transcript until that is over 200,000 characters.
  let conversation = null, transcript = [];
  const runs = size.messages / 2, q = (v) => `'${String(v).replaceAll("'", "''")}'`;
  for (let i = 0; i < runs; i++) {
    const id = randomUUID(); conversation ??= id;
    const prompt = `${text(12)}?`, reply = text(80), at = `now() at time zone 'utc' - interval '${(runs - i) * 5} minutes'`;
    if (JSON.stringify(transcript).length > 200000) transcript = [];
    transcript.push({ role: "user", content: `${prompt}\n\n<context>\n{"screen":"today"}\n</context>\n\nNow is Wednesday 30 December 2026, 10:00.` }, { role: "assistant", content: [{ type: "text", text: reply }] });
    psql(`INSERT INTO ai_runs (id, user_id, account_id, ai_provider_id, prompt, context, transcript, reply, status, conversation_id, created_at, updated_at)
      VALUES ('${id}', '${user}', '${account}', '${provider.id}', ${q(prompt)}, '{"screen":"today","timezone":"UTC","in_app":true}', ${q(JSON.stringify(transcript))}, ${q(reply)}, 'done', '${conversation}', ${at}, ${at});`);
  }
  sessions[name] = { ...s, conversation, page: pages[0].id };
  console.log(name, "seeded; transcript carried on:", JSON.stringify(transcript).length, "characters");
}
psql("VACUUM ANALYZE;");
writeFileSync(process.argv[2], JSON.stringify(sessions), { mode: 0o600 });

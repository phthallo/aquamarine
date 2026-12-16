// Seeds the review server's database with a workspace named "Review": a
// member made by `drive.mjs seed`, given a fixed email address so a person
// can sign in with an emailed code, then notes, daily notes, a canvas,
// projects, tasks, events, a routine, and People and Recipes with records.
// review.sh runs it with drive.mjs's variables set; the session is kept
// where drive.mjs keeps it.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const tree = process.env.REVIEW_TREE;
const email = process.env.REVIEW_EMAIL;
const database = process.env.AQUAMARINE_DRIVE_DATABASE;
const sessionFile = join(process.env.XDG_STATE_HOME, "aquamarine-drive/session.json");
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

const psql = (sql) => execFileSync("podman", ["exec", "-i", "aquamarine-pg", "psql", "-U", "aquamarine", "-d", database, "-v", "ON_ERROR_STOP=1", "-tA"], { input: sql, encoding: "utf8" }).trim();
const quote = (text) => `'${text.replaceAll("'", "''")}'`;

execFileSync(process.execPath, [join(tree, "clients/app/script/drive.mjs"), "seed"], { stdio: "inherit" });
const session = JSON.parse(readFileSync(sessionFile, "utf8"));
psql(`
  UPDATE identities SET email_address = ${quote(email)} WHERE email_address = ${quote(session.email)};
  UPDATE users SET name = 'Robin', timezone = ${quote(zone)} WHERE identity_id = (SELECT id FROM identities WHERE email_address = ${quote(email)});
  UPDATE accounts SET name = 'Review', preferences = preferences || jsonb_build_object('timezone', ${quote(zone)}::text) WHERE id = ${quote(session.account)};`);
session.email = email;
writeFileSync(sessionFile, JSON.stringify(session, null, 2), { mode: 0o600 });

async function api(method, path, body) {
  const res = await fetch(`${session.server}/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${session.token}`, "X-Aquamarine-Account": session.account, "Content-Type": "application/json", Accept: "application/json" },
    body: body && JSON.stringify(body)
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}
const post = (path, body) => api("POST", path, body);

// Dates in the machine's zone, n days from today.
const dateIn = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
const day = (n) => dateIn.format(new Date(Date.now() + n * 86400000));
const offset = (() => {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName").value;
  return name === "GMT" ? "+00:00" : name.slice(3);
})();
const at = (n, time) => `${day(n)}T${time}:00${offset}`;

// Projects and tasks.
const kitchen = await post("/projects", { name: "Kitchen renovation", color: "blue" });
const japan = await post("/projects", { name: "Japan trip", color: "green" });
const site = await post("/projects", { name: "Portfolio site", color: "violet" });
const tasks = [
  ["Call the plumber back about the quote", 0, kitchen, "home"],
  ["Pick up tile samples from the showroom", 0, kitchen, "errand"],
  ["Pay the electricity bill", 0, null, "money"],
  ["Email Sam the floor plan with the corrected bench measurements", 1, kitchen, null],
  ["Book the Kyoto ryokan", 2, japan, "travel"],
  ["Renew passport", -3, japan, "travel"],
  ["Dentist check-up", 3, null, "health"],
  ["Write the about page", 5, site, "writing"],
  ["Pick a font pairing", 6, site, null],
  ["Return library books", 8, null, "errand"],
  ["Look into JR Pass prices", null, japan, "travel"],
  ["Sort the garage", null, null, "home"],
  ["Compress the project photos", null, site, null]
];
for (const [title, due, project, tag] of tasks) {
  await post("/tasks", { title, ...(due != null && { due_on: day(due) }), ...(project && { project_id: project.id }), ...(tag && { tag_names: tag }) });
}
await post("/tasks", { title: "Stretch and do the knee exercises", scheduled_at: at(0, "07:30"), duration_minutes: 20 });
await post("/tasks", { title: "Review the tiler's quote", scheduled_at: at(0, "14:00"), duration_minutes: 30, project_id: kitchen.id });

// Calendar.
for (const [title, n, from, to] of [
  ["Standup", 0, "09:00", "09:15"], ["Lunch with Sam", 0, "12:30", "13:30"], ["Climbing", 0, "18:00", "20:00"],
  ["Dentist", 3, "10:00", "10:45"], ["Plumber visit", 1, "08:00", "09:00"], ["Book club", -2, "19:00", "21:00"]
]) await post("/calendar_events", { title, starts_at: at(n, from), ends_at: at(n, to) });
await post("/calendar_events", { title: "Japan trip", all_day: true, starts_at: `${day(20)}T00:00:00Z`, ends_at: `${day(34)}T00:00:00Z` });
await post("/calendar_events", { title: "Mum's birthday", all_day: true, starts_at: `${day(4)}T00:00:00Z`, ends_at: `${day(5)}T00:00:00Z` });

// Notes, in a folder.
const folder = await post("/pages", { title: "Projects", kind: "folder" });
for (const [title, body, parent] of [
  ["Renovation plan", "## Budget\n\nAbout 20k all in, 10% held back for surprises. #home #money\n\n## Trades\n\n- Plumber: see [[Plumber notes]]\n- Tiler: quote due Friday\n- Electrician: not booked yet\n\n## Timeline\n\n- [x] Measure the room\n- [ ] Order the benchtop\n- [ ] Tiles in by March\n", folder],
  ["Plumber notes", "Quote came in at 4,200, higher than expected. Ask whether moving the sink is what pushes it up. #home", folder],
  ["Japan itinerary", "## Tokyo (5 nights)\n\n- teamLab Planets\n- Day trip to Kamakura\n\n## Kyoto (4 nights)\n\n- Fushimi Inari early, before the crowds\n- Ryokan night: see the task\n\n## Osaka (3 nights)\n\nFood. #travel", folder],
  ["Portfolio site", "Static site, three pages: work, about, contact. Keep it fast. #writing\n\n> Show the process, not only the result.", folder],
  ["Reading list", "- Piranesi #books\n- The Dispossessed #books\n- A Psalm for the Wild-Built #books\n", null],
  ["Meeting notes: tiler", "Met on site. Recommends 600x600 porcelain, matte. Wants the floor levelled first.\n\nFollow up in [[Renovation plan]].", null]
]) await post("/pages", { title, body, kind: "page", ...(parent && { parent_id: parent.id }) });

// Daily notes: today's from the server, the days before in its folder.
const today = await api("GET", "/pages/daily");
await api("PATCH", `/pages/${today.id}`, { body: "Slept badly, coffee helped.\n\n- Called about the tiles\n- [ ] Ring the plumber after lunch\n\nIdea: a small shelf above the bench for the spices." });
for (const [n, body] of [
  [-1, "Long day. Finished the floor plan and sent it off.\n\n- [x] Measure the window\n- [x] Groceries"],
  [-2, "Book club: we argued about the ending of Piranesi for an hour. #books"],
  [-3, "Passport renewal form is half done. Need a new photo."],
  [-5, "Climbing session, finally sent the orange V3."]
]) await post("/pages", { title: day(n), body, kind: "page", parent_id: today.parent_id });

// A canvas.
const canvas = {
  nodes: [
    { id: "plan", type: "text", text: "# Kitchen\nWhat has to happen, in order.", x: 0, y: 0, width: 320, height: 120 },
    { id: "floor", type: "text", text: "Level the floor", x: 0, y: 200, width: 240, height: 80, color: "4" },
    { id: "tiles", type: "text", text: "Tiles: 600x600 matte porcelain", x: 320, y: 200, width: 260, height: 80 },
    { id: "bench", type: "text", text: "Order the benchtop", x: 660, y: 200, width: 240, height: 80, color: "2" },
    { id: "group", type: "group", label: "Before March", x: -40, y: 160, width: 980, height: 160 }
  ],
  edges: [
    { id: "e1", fromNode: "plan", fromSide: "bottom", toNode: "floor", toSide: "top", toEnd: "arrow" },
    { id: "e2", fromNode: "floor", fromSide: "right", toNode: "tiles", toSide: "left", toEnd: "arrow" },
    { id: "e3", fromNode: "tiles", fromSide: "right", toNode: "bench", toSide: "left", toEnd: "arrow", label: "then" }
  ]
};
await post("/pages", { title: "Kitchen board", kind: "canvas", body: JSON.stringify(canvas), parent_id: folder.id });

// A routine.
await post("/routines", {
  name: "Morning", icon: "☀️",
  steps_attributes: [["Make the bed", 120], ["Stretch", 600], ["Coffee", 300], ["Review today's plan", 300]]
    .map(([name, estimated_seconds], position) => ({ name, estimated_seconds, position }))
});

// People and Recipes: registered here and approved for the member, so the
// app installs and turns them on from the server's own index when it opens.
const approvals = {};
for (const id of ["people", "recipes"]) {
  const m = JSON.parse(readFileSync(join(tree, "community", id, "manifest.json"), "utf8"));
  await api("PUT", `/extensions/${id}`, { name: m.name, version: m.version, description: m.description, collections: m.collections, tools: m.tools ?? [], workflows: [], scopes: m.scopes, scope_choices: [], references: m.references ?? [] });
  approvals[id] = { scopes: m.scopes, source: "official", at: new Date().toISOString() };
}
await api("PATCH", "/me", { extension_approvals: approvals });

const record = (ext, collection, data) => post(`/extensions/${ext}/records/${collection}`, { data });
const md = (n) => day(n).slice(5);
const people = {};
for (const p of [
  { name: "Sam Ortega", nickname: "Sam", birthday: `--${md(9)}`, how_met: "Uni housemates", close: { kind: "best friend" }, contacts: [{ type: "phone", value: "+61 400 000 101" }], job: "Architect" },
  { name: "Priya Nair", birthday: "1991-03-14", how_met: "Climbing gym", close: { kind: "climbing partner" }, contacts: [{ type: "email", value: "priya@example.com" }] },
  { name: "Mum", birthday: `1962-${md(4)}`, close: { kind: "mum" }, contacts: [{ type: "phone", value: "+61 400 000 102" }] },
  { name: "Tom Becker", company: "Becker Plumbing", job: "Plumber", contacts: [{ type: "phone", value: "+61 400 000 103" }] },
  { name: "Aiko Tanaka", how_met: "Book club", birthday: "--11-02" }
]) people[p.name] = await record("people", "people", p);
await record("people", "interactions", { person_ids: [people["Sam Ortega"].id], date: day(-6), kind: "meal", summary: "Dumplings in Haymarket. Sam is moving to Melbourne in the new year." });
await record("people", "interactions", { person_ids: [people["Priya Nair"].id], date: day(-5), kind: "met", summary: "Climbing." });
await record("people", "interactions", { person_ids: [people["Mum"].id], date: day(-12), kind: "call" });
await record("people", "gifts", { person_id: people["Mum"].id, title: "Ceramics class voucher", status: "idea", occasion: "Birthday" });

await record("recipes", "recipes", {
  name: "Banana bread", description: "Dense, not too sweet.", servings: 8, prep_minutes: 15, cook_minutes: 55,
  steps: [
    { instruction: "Preheat the oven to 175°C" },
    { instruction: "Mash", ingredients: [{ amount: 3, food: "banana", note: "ripe", category: "produce" }] },
    { instruction: "Whisk in", ingredients: [{ amount: 80, unit: "g", food: "butter", note: "melted", category: "dairy" }, { amount: 1, food: "egg", category: "protein" }, { amount: 120, unit: "g", food: "brown sugar", category: "baking" }] },
    { instruction: "Fold in", ingredients: [{ amount: 190, unit: "g", food: "plain flour", category: "baking" }, { amount: 1, unit: "tsp", food: "baking soda", category: "baking" }] },
    { instruction: "Bake 55 min", minutes: 55 }
  ]
});
await record("recipes", "recipes", {
  name: "Weeknight dal", servings: 4, prep_minutes: 10, cook_minutes: 30,
  steps: [
    { instruction: "Fry", ingredients: [{ amount: 1, food: "onion", note: "diced", category: "produce" }, { amount: 2, unit: "tbsp", food: "oil", category: "sauce" }] },
    { instruction: "Add", ingredients: [{ amount: 2, unit: "tsp", food: "cumin seeds", category: "spice" }, { amount: 1, unit: "tsp", food: "turmeric", category: "spice" }] },
    { instruction: "Simmer 25 min", minutes: 25, ingredients: [{ amount: 200, unit: "g", food: "red lentils", category: "protein" }, { amount: 800, unit: "ml", food: "water", category: "other" }] }
  ]
});

console.log(`seeded the Review workspace for ${email}`);

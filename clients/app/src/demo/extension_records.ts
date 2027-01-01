// The records of the demo's extensions, People, Recipes and Study, and of its
// collection Lent books: invented samples that fit the starter sets, and the server's answers about them.
// Loaded on the first request for a record.
import { search, type StoredRecord } from "../collection_keys";
import { isClosed } from "../task_status";
import type { CalendarEvent, SearchRecord, Task } from "../types";
import { OWN_RECORDS, ownManifest } from "../extensions/own";
import { otherNamesOf } from "../other_names";
import { updatedSince, type SearchFilters } from "../search_filters";
import { byMatch, byRecent, holdsWords } from "../store/shared";
import { references as people } from "../../../../community/people/manifest.json";
import { references as recipes } from "../../../../community/recipes/manifest.json";
import { references as study } from "../../../../community/study/manifest.json";
import { LENT_BOOKS } from "./collections";
import { addDays, at, ymd } from "./starter";
import { MARINE_ECOLOGY, MIDTERMS, SESSIONS } from "./study_seed";

const id = () => crypto.randomUUID();

// `tasks` and `events` are the workspace's: Study's records link to those
// the seeding made for them (study_seed.ts), so Study has nothing to add.
export function sampleRecords(day: string, tasks: Task[], events: CalendarEvent[]): StoredRecord[] {
  const [y, m, d] = day.split("-").map(Number);
  const today = new Date(y, m - 1, d);
  const on = (days: number) => ymd(addDays(today, days));
  const records: StoredRecord[] = [];
  // Each one a second older than the one before, so lists keep this order.
  const add = (extension: string, collection: string, data: Record<string, unknown>, recordId: string = id()) => {
    const stamp = new Date(new Date(at(today, "08:00")).getTime() - records.length * 1000).toISOString();
    const row: StoredRecord = { id: recordId, extension_id: extension, collection, data, tags: [], created_at: stamp, updated_at: stamp };
    records.push(row);
    return row.id;
  };

  const person = (data: Record<string, unknown>) => add("people", "people", data);
  const maren = person({
    name: "Maren Oduya", pronouns: "she/her", birthday: `--${on(16).slice(5)}`, favorite: true, company: "Driftwood Hack", job: "Co-organiser",
    contacts: [{ type: "email", value: "maren@driftwoodhack.example" }], how_met: "Mentored the same table at a hackathon two years ago.",
    food: "Vegetarian", next_time: "Who opens the hall at 07:00 on the day?", stay_in_touch_days: 7
  });
  const wren = person({
    name: "Wren Castellano", pronouns: "they/them", birthday: "--11-02", company: "BIO 214 Marine Ecology", job: "Lab partner",
    contacts: [{ type: "email", value: "wren@castellano.example" }], pets: [{ name: "Biscuit", kind: "dog" }],
    next_time: "Swap urchin counts for the lab report."
  });
  const tobias = person({
    name: "Tobias Feld", company: "Tidewater Makerspace", job: "Runs the electronics bench",
    contacts: [{ type: "email", value: "tobias@tidewatermakers.example" }], how_met: "Maren introduced us.", introduced_by: maren,
    next_time: "Does he know a second soldering mentor?"
  });
  const ines = person({ name: "Ines Carvalho", company: "Corner bakery", job: "Owner", contacts: [{ type: "email", value: "ines@cornerbakery.example" }], notes: "Needs final numbers for the food order, with the vegan and gluten-free counts." });
  const dougie = person({ name: "Dougie Pratt", company: "Harbour Print Co.", job: "Print manager", contacts: [{ type: "email", value: "dougie@harbourprint.example" }] });
  const joan = person({ name: "Joan Whitlock", company: "Town library", job: "Events coordinator", contacts: [{ type: "email", value: "joan@townlibrary.example" }], notes: "Has the keys to the event hall." });

  const talk = (person_ids: string[], days: number, kind: string, summary: string) => add("people", "interactions", { person_ids, date: on(days), kind, summary });
  talk([dougie], -1, "email", "T-shirts ship on Monday.");
  talk([joan], -1, "call", "Walkthrough moved back three days. The hall has 40 outlets, not 60.");
  talk([maren], -2, "call", "Split the last jobs: she takes sponsors, I take food and mentors.");
  talk([wren], -4, "met", "Counted urchins from the transect photos.");
  talk([ines], -6, "message", "The bakery will give part of the food for free.");
  talk([tobias], -9, "email", "Asked him to run the soldering workshop. He is in.");
  add("people", "gifts", { person_id: maren, title: "Enamel pin of a lighthouse", status: "idea", occasion: "Birthday" });
  add("people", "debts", { person_id: maren, direction: "you_owe", amount: 18, reason: "Sandwiches after the sponsor meeting", date: on(-8) });

  const lent = (title: string, who_has_it: string, lent_on: string, back_by?: string) => add(LENT_BOOKS.id, OWN_RECORDS, { title, who_has_it, lent_on, ...(back_by && { back_by }) });
  lent("The Art of Electronics", `people/${tobias}`, on(-34), on(-4));
  lent("Between Pacific Tides", `people/${wren}`, on(-12), on(9));
  lent("Salt Fat Acid Heat", `people/${ines}`, on(-20), on(23));
  lent("The Lighthouse Stevensons", `people/${maren}`, on(-6));

  type Ingredient = [amount: number | null, unit: string, food: string, category: string];
  const step = (instruction: string, minutes: number | null, ...ingredients: Ingredient[]) =>
    ({ instruction, ...(minutes && { minutes }), ingredients: ingredients.map(([amount, unit, food, category]) => ({ amount, unit, food, category })) });
  const recipe = (data: Record<string, unknown>) => add("recipes", "recipes", data);
  recipe({
    name: "Volunteer chili", description: "Vegan and gluten-free. One pot feeds a shift.", servings: 12, prep_minutes: 20, cook_minutes: 50, credits: [`people/${maren}`],
    steps: [
      step("Soften the onions and peppers", 10, [3, "tbsp", "olive oil", "sauce"], [4, "", "onions, chopped", "produce"], [3, "", "red peppers, diced", "produce"]),
      step("Stir in the garlic and spices", 2, [6, "cloves", "garlic", "produce"], [3, "tbsp", "chili powder", "spice"], [1, "tbsp", "ground cumin", "spice"]),
      step("Add the tomatoes and beans and simmer", 40, [1600, "g", "canned tomatoes", "produce"], [1200, "g", "kidney beans", "protein"], [400, "ml", "vegetable stock", "sauce"])
    ]
  });
  recipe({
    name: "Overnight oats", description: "For the 9:00 lectures.", servings: 2, prep_minutes: 5,
    steps: [
      step("Stir everything together", 5, [100, "g", "rolled oats", "grain"], [250, "ml", "oat milk", "dairy"], [2, "tbsp", "chia seeds", "grain"], [1, "tbsp", "maple syrup", "sauce"]),
      step("Leave in the fridge overnight", null),
      step("Top with the berries", null, [150, "g", "blueberries", "produce"])
    ]
  });
  recipe({
    name: "Lemon traybake", servings: 16, servings_unit: "squares", prep_minutes: 15, cook_minutes: 30,
    steps: [
      step("Beat the butter and sugar", 5, [225, "g", "soft butter", "dairy"], [225, "g", "sugar", "baking"]),
      step("Beat in the eggs, flour and zest", 5, [4, "", "eggs", "protein"], [275, "g", "self-raising flour", "baking"], [2, "", "lemons, zested", "produce"]),
      step("Bake at 180°C", 30),
      step("Pour the syrup over while warm", null, [100, "g", "icing sugar", "baking"], [4, "tbsp", "lemon juice", "produce"])
    ]
  });

  const bio = add("study", "courses", { code: "BIO 214", name: "Marine Ecology", target: 85 }, MARINE_ECOLOGY);
  const cs = add("study", "courses", { code: "CS 220", name: "Data Structures", target: 90 });
  // Linked to its task, by title, while the task is there with a due day.
  // Without one, or with a finished task and no score, it has no due day,
  // since Study would make the task again or reopen it.
  const work = (course_id: string, title: string, data: Record<string, unknown>, taskTitle = title) => {
    const task = tasks.find((t) => t.title === taskTitle);
    const linked = task?.due_on && !(isClosed(task) && data.score == null);
    // The last three as Study 0.1.4 notes them, so its first pass changes nothing.
    add("study", "assessments", { course_id, title, ...data, ...(linked && {
      due: task.due_on, task_id: task.id, task_due: task.due_on, ...(data.score != null && { task_scored: true }), ...(task.status === "done" && { done: true })
    }) });
  };
  const midterm = (course_id: string, code: keyof typeof MIDTERMS, data: Record<string, unknown>) => {
    const { record } = MIDTERMS[code];
    const event = events.find((e) => e.record_id === record);
    const starts = event && new Date(event.starts_at);
    add("study", "assessments", {
      course_id, title: "Midterm", kind: "exam", ...data,
      ...(event && starts && {
        due: ymd(starts), at: starts.toTimeString().slice(0, 5), minutes: (new Date(event.ends_at).getTime() - starts.getTime()) / 60_000,
        ...(event.location && { location: event.location }), event_id: event.id,
        // As Study notes them, so its first pass changes nothing.
        event_time: `${starts.toISOString()}/${new Date(event.ends_at).toISOString()}`, event_seen: event.updated_at
      })
    }, record);
  };
  work(bio, "Lab safety quiz", { kind: "quiz", weight: 5, score: 9, out_of: 10 }, "Lab safety quiz · BIO 214");
  work(bio, "Field notebook 1", { kind: "assignment", weight: 10, score: 43, out_of: 50 }, "Field notebook 1 · BIO 214");
  work(bio, "Kelp forest lab report", { kind: "lab", weight: 15 });
  midterm(bio, "BIO 214", { weight: 30, notes: "Lectures 1 to 6", session_ids: SESSIONS.flatMap((title) => tasks.find((t) => t.title === title)?.id ?? []) });
  work(cs, "Problem set 1", { kind: "assignment", weight: 5, score: 18, out_of: 20 }, "Problem set 1 · CS 220");
  work(cs, "Problem set 2", { kind: "assignment", weight: 5, score: 16, out_of: 20 }, "Problem set 2 · CS 220");
  work(cs, "Problem set 3", { kind: "assignment", weight: 5, score: 17, out_of: 20 });
  work(cs, "Problem set 4: BST insert and delete", { kind: "assignment", weight: 5 });
  midterm(cs, "CS 220", { weight: 25, notes: "Lists, stacks, trees" });
  return records;
}

export interface RecordRequest { method: string; extension: string; collection: string; record?: string | undefined; query: URLSearchParams; body: any }

// Changes `records` as the request asks. A null body has no content.
export function answerRecords(records: StoredRecord[], { method, extension, collection, record, query, body }: RecordRequest): { status: number; body: unknown } {
  const mine = records.filter((r) => r.extension_id === extension && r.collection === collection);
  const stamp = new Date().toISOString();
  if (!record) {
    if (method === "GET") {
      const newest = mine.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
      const number = (name: string) => (query.has(name) ? Number(query.get(name)) : undefined);
      return { status: 200, body: search(newest, { query: query.get("query") ?? undefined, filter: JSON.parse(query.get("filter") || "null"), tag: query.get("tag") ?? undefined, limit: number("limit"), offset: number("offset") }) };
    }
    const kept = mine.find((r) => r.id === body.id);
    if (kept) return { status: 200, body: kept };
    const row: StoredRecord = { id: body.id || id(), extension_id: extension, collection, data: body.data ?? {}, tags: body.tags ?? [], created_at: stamp, updated_at: stamp };
    records.push(row);
    return { status: 201, body: row };
  }
  const row = mine.find((r) => r.id === record);
  if (!row) return { status: 404, body: { error: "Not found" } };
  if (method === "DELETE") {
    records.splice(records.indexOf(row), 1);
    return { status: 204, body: null };
  }
  if (method === "PATCH") {
    // A null deletes the field, as on the server.
    if (body.data) row.data = Object.fromEntries(Object.entries({ ...row.data, ...body.data }).filter(([, v]) => v !== null));
    if (body.tags) row.tags = body.tags;
    row.updated_at = stamp;
  }
  return { status: 200, body: row };
}

// The collections that a search reads, in the server's order: by extension.
const SEARCHED = [...ownManifest(LENT_BOOKS).references.map((r) => ({ ...r, extension: LENT_BOOKS.id })),
  ...people.map((r) => ({ ...r, extension: "people" })), ...recipes.map((r) => ({ ...r, extension: "recipes" })), ...study.map((r) => ({ ...r, extension: "study" }))];

// `GET /search`'s records, as views.rs `matching_records` finds them: by title
// and other names in the 500 newest of each collection, best match first, at
// most 20. A filter other than "updated" leaves them out.
export function foundRecords(records: StoredRecord[], params: URLSearchParams): SearchRecord[] {
  const query = (params.get("q") ?? "").trim().toLowerCase();
  if (!query || ["kind", "tag", "not_tag", "status", "archived"].some((name) => params.has(name))) return [];
  const updated = params.get("updated") as SearchFilters["updated"] | null;
  const since = updated ? updatedSince(updated) : 0;
  const names = (r: StoredRecord) => otherNamesOf(r.data).join("\n");
  const others = new Map<string, string>();
  const found = SEARCHED.flatMap(({ extension, collection, title: field, view }) => records
    .filter((r) => r.extension_id === extension && r.collection === collection && Date.parse(r.updated_at) >= since)
    .sort(byRecent)
    .slice(0, 500)
    .flatMap((r) => {
      const title = r.data?.[field];
      if (typeof title !== "string" || !holdsWords(query, title, names(r))) return [];
      others.set(r.id, names(r));
      const { data: _data, ...row } = r;
      return [{ ...row, title, view } as SearchRecord];
    }));
  return byMatch(query, found, (r) => [r.title, others.get(r.id)], () => 0).slice(0, 20);
}

// Study: courses, their assessments, the grade so far and study sessions.
// Paths: "" (courses and what is coming up), "new", "<course>",
// "<course>/edit", "<course>/new" (an assessment), "<course>/outline",
// "<course>/<assessment>", "<course>/<assessment>/edit",
// "<course>/<assessment>/sessions", "deck/<deck>" (its course) and
// "term/<its dates or a course>" (its name and dates).
//
// A term is a name on each of its courses. Its dates are one record of `terms`
// with that name, so a term from before Study kept them has none.
//
// Flashcards are a part of Study with a token of its own (community/flashcards),
// since only that part may read notes. Its deck list is the Cards tab. Study
// reads the cards, and each course keeps in `decks` which decks are its own:
// the id of the note a deck is from, or of one card for a deck without a note.
//
// An assessment with a due date and a time is one calendar event; one with
// a due date and no time is one task due that day, done once it has a
// score. `reconcile` keeps both in line with the records, so an assessment
// added over MCP or by the outline workflow gets them too, and takes over a
// date or tick that the person changed in Lists. Study sessions
// are tasks linked to the assessment and due before it, with no time: the
// person's Autoplan places them.
const COURSES = "courses";
const ASSESSMENTS = "assessments";
const SYLLABI = "syllabi";
const TERMS = "terms";
const CARDS = "flashcards/cards";
const CARDS_TAB = "ext/flashcards";
const NEW_PER_DAY = 20;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const PAGE = 500;
// calendar.list without a record returns at most this many events.
const EVENTS = 200;
const DEFAULT_MINUTES = 60;
const SOON_DAYS = 14;
const MAX_SESSIONS = 10;
const KIND_LABELS = { exam: "Exam", assignment: "Assignment", quiz: "Quiz", lab: "Lab", presentation: "Presentation", other: "Other" };

const { html } = aquamarine.ui;

// Field errors of the last save of a form, by path; shown once.
const problems = new Map();
// Shown once, on the next render.
let notice = "";

// Records ------------------------------------------------------------------

async function listAll(collection) {
  const out = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await aquamarine.records.list(collection, { limit: PAGE, offset });
    out.push(...page);
    if (page.length < PAGE) return out;
  }
}

async function getOrNull(collection, id) {
  return aquamarine.records.get(collection, id).catch((e) => {
    if (e.message === "not found") return null;
    throw e;
  });
}

const withoutNulls = (data) => Object.fromEntries(Object.entries(data).filter(([, v]) => v != null));
const courseName = (c) => c.data.code ? `${c.data.code} ${c.data.name}` : c.data.name;
const shortName = (c) => c?.data.code || c?.data.name || "";

// Dates --------------------------------------------------------------------

function localDay(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function zoneParts(at, zone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric"
  }).formatToParts(at);
  return Object.fromEntries(parts.map((p) => [p.type, Number(p.value)]));
}

function dayIn(date, zone) {
  if (!zone) return localDay(date);
  const p = zoneParts(date, zone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

// The instant the clocks in `zone` read `ymd` `hhmm`.
function wallIn(ymd, hhmm, zone) {
  const [y, m, d] = ymd.split("-").map(Number);
  const [h, min] = hhmm.split(":").map(Number);
  if (!zone) return new Date(y, m - 1, d, h, min);
  const wall = Date.UTC(y, m - 1, d, h, min);
  const offset = (at) => {
    const p = zoneParts(new Date(at), zone);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - at;
  };
  return new Date(wall - offset(wall - offset(wall)));
}

async function workspaceInfo() {
  const info = await aquamarine.workspace.info().catch(() => null);
  let zone = info?.timezone || null;
  try {
    if (zone) new Intl.DateTimeFormat("en-US", { timeZone: zone });
  } catch {
    zone = null;
  }
  return { zone, aiOff: info ? info.ai_off === true : true };
}

function addDays(ymd, by) {
  const [y, m, d] = ymd.split("-").map(Number);
  return localDay(new Date(y, m - 1, d + by));
}

function daysBetween(from, to) {
  const [a, b] = [from, to].map((ymd) => {
    const [y, m, d] = ymd.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  });
  return Math.round((b - a) / 86_400_000);
}

// Grades -------------------------------------------------------------------

const marked = (d) => typeof d.score === "number";
// `done`: its task is finished, which can be before it is marked.
const open = (d) => !marked(d) && !d.done;
const fraction = (d) => d.score / (typeof d.out_of === "number" && d.out_of > 0 ? d.out_of : 100);

// The weighted grade of the marked assessments, and what the unmarked rest
// needs for the course's target. Weight not given to any assessment counts
// as still to come, so a course whose list is incomplete never reads as
// finished.
function grade(course, assessments) {
  let earned = 0;
  let markedWeight = 0;
  for (const a of assessments) {
    const w = Number(a.data.weight);
    if (!marked(a.data) || !(w > 0)) continue;
    earned += w * fraction(a.data);
    markedWeight += w;
  }
  const current = markedWeight > 0 ? (earned / markedWeight) * 100 : null;
  const rest = Math.max(0, 100 - markedWeight);
  const target = typeof course.data.target === "number" ? course.data.target : null;
  const needed = target == null || rest === 0 ? null : ((target - earned) / rest) * 100;
  return { current, earned, markedWeight, rest, target, needed };
}

const percent = (n) => `${(Math.round(n * 10) / 10).toLocaleString()}%`;

function gradeBlock(g) {
  if (g.current == null && g.target == null) return "";
  const main = g.current == null
    ? html`<p class="muted">Nothing marked yet</p>`
    : html`<p><strong class="ext-figure">${percent(g.current)}</strong> <span class="muted">of ${percent(g.markedWeight)} marked</span></p>`;
  let aim = "";
  if (g.target != null && g.current != null) {
    aim = g.earned >= g.target ? `${percent(g.target)} reached`
      : g.needed == null ? `${percent(g.target)} not reached`
        : g.needed > 100 ? `${percent(g.target)} is out of reach`
          : `Needs ${percent(Math.max(0, g.needed))} on the rest for ${percent(g.target)}`;
  }
  return html`<div class="ext-figures">${main}${aim && html`<p class="muted">${aim}</p>`}</div>`;
}

// Cards ----------------------------------------------------------------------

// The cards, or null in an app from before Flashcards was a part of Study.
// The page shows without them when they can't be read, such as without a key.
const readCards = () => listAll(CARDS).catch((e) => (/declares no collection/.test(e.message) ? null : []));

// How many of the cards a review now would show, as `queue` in
// community/flashcards/main.js counts them.
function dueCards(cards, now = Date.now()) {
  const fresh = cards.filter((r) => !r.data.state).length;
  const started = cards.filter((r) => r.data.introduced === localDay(new Date(now))).length;
  return cards.filter((r) => r.data.state && (Date.parse(r.data.due || "") || 0) <= now).length + Math.min(fresh, Math.max(0, NEW_PER_DAY - started));
}

const deckKey = (r) => r.data.note_id || r.id;
const deckName = (r) => r.data.deck || "Cards";

// The cards by deck: those of one note, or without a note those of one name.
function decksOf(cards) {
  const decks = new Map();
  for (const r of cards) {
    const key = r.data.note_id || `name ${deckName(r)}`;
    if (!decks.has(key)) decks.set(key, { name: deckName(r), note: r.data.note_id, cards: [] });
    decks.get(key).cards.push(r);
  }
  return [...decks.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const inCourse = (course, deck) => deck.cards.some((r) => (course.data.decks || []).includes(deckKey(r)));

// Terms ----------------------------------------------------------------------

// Null in an app that still has the manifest from before terms had dates. The
// page shows without them when they can't be read, such as without a key.
const readTerms = () => listAll(TERMS).catch((e) => (/declares no collection/.test(e.message) ? null : []));
const termKey = (name) => (name || "").trim().toLowerCase();

// The dates of each term name. Two devices can each have added a record for
// one name: the first in the list, which is the newest, counts.
function termDates(terms) {
  const dates = new Map();
  for (const t of terms) if (!dates.has(termKey(t.data.name))) dates.set(termKey(t.data.name), t);
  return dates;
}

// The terms of the courses, and those with dates that have not ended and have
// no course yet: the latest first, then those without dates by name.
function termsOf(courses, terms, today) {
  const dates = termDates(terms);
  const all = new Map();
  for (const c of courses) {
    const key = termKey(c.data.term);
    if (!key) continue;
    // A path can't hold a name, so a term without dates goes by a course.
    if (!all.has(key)) all.set(key, { id: dates.get(key)?.id || c.id, name: c.data.term.trim(), dates: dates.get(key)?.data, courses: [] });
    all.get(key).courses.push(c);
  }
  for (const [key, t] of dates) if (!all.has(key) && t.data.ends >= today) all.set(key, { id: t.id, name: t.data.name, dates: t.data, courses: [] });
  return [...all.values()].sort((a, b) => (b.dates?.starts || "").localeCompare(a.dates?.starts || "") || a.name.localeCompare(b.name));
}

// The name that the path `term/<id>` is of, or "" once that is gone.
async function termName(id, terms) {
  return terms.find((t) => t.id === id)?.data.name || (await getOrNull(COURSES, id))?.data.term?.trim() || "";
}

async function termPage(id, path) {
  const terms = (await readTerms()) || [];
  const name = await termName(id, terms);
  if (!name) return html`${aquamarine.ui.back({ label: "Study", go: "" })}${aquamarine.ui.empty("This term was deleted")}`;
  const saved = termDates(terms).get(termKey(name))?.data;
  const failed = problems.get(path);
  problems.delete(path);
  const values = failed?.values || { name, starts: saved?.starts, ends: saved?.ends };
  const { field, fieldRow } = aquamarine.ui;
  const date = (key) => html`<input type="date" name="${key}" value="${values[key] || ""}" required>`;
  return aquamarine.ui.formPage({
    back: { label: "Study", go: "" },
    title: name,
    action: "save_term",
    fields: [
      { html: field("Name", html`<input type="text" name="term_name" value="${values.name}" maxlength="60" required>`) },
      { html: fieldRow(field("Starts", date("starts")), field("Ends", date("ends"), { error: failed?.error })) }
    ]
  });
}

// Saves the dates, and with a new name puts the term's courses under it.
async function saveTerm(id, path, values) {
  if (!values.name || !DAY.test(values.starts) || !DAY.test(values.ends)) return;
  if (values.ends < values.starts) {
    problems.set(path, { values, error: "The end is before the start" });
    return;
  }
  const terms = await listAll(TERMS);
  const names = new Set([await termName(id, terms), values.name].map(termKey).filter(Boolean));
  const [first, ...others] = terms.filter((t) => names.has(termKey(t.data.name)));
  if (first) await aquamarine.records.update(TERMS, first.id, values);
  else await aquamarine.records.create(TERMS, values);
  for (const t of others) await aquamarine.records.delete(TERMS, t.id);
  for (const c of await listAll(COURSES)) {
    if (names.has(termKey(c.data.term)) && c.data.term !== values.name) await aquamarine.records.update(COURSES, c.id, { term: values.name });
  }
  return { go: "" };
}

// Tasks and events -------------------------------------------------------------

function taskTitle(a, course) {
  return course ? `${a.data.title} · ${shortName(course)}` : a.data.title;
}

function wantedEvent(a, course, zone) {
  const d = a.data;
  if (!DAY.test(d.due || "") || !TIME.test(d.at || "")) return null;
  const start = wallIn(d.due, d.at, zone);
  const minutes = Number.isInteger(d.minutes) ? d.minutes : DEFAULT_MINUTES;
  return {
    title: taskTitle(a, course),
    starts_at: start.toISOString(),
    ends_at: new Date(start.getTime() + minutes * 60_000).toISOString(),
    all_day: false,
    location: d.location || null,
    record_id: a.id
  };
}

function wantedTask(a, course) {
  const d = a.data;
  if (!DAY.test(d.due || "") || TIME.test(d.at || "")) return null;
  return { title: taskTitle(a, course), due_on: d.due, record_id: a.id, source: taskSource(a, course) };
}

// What the app shows under the title of a task: the course, and when the
// assessment was put in Study.
const taskSource = (a, course) => ({
  ...(course && { place: course.data.name }),
  ...(a.created_at && { date: a.created_at, date_kind: "set" })
});

const sameEvent = (e, w) => e.title === w.title && Date.parse(e.starts_at) === Date.parse(w.starts_at) &&
  Date.parse(e.ends_at) === Date.parse(w.ends_at) && !e.all_day && (e.location || null) === w.location;

// The task that a pass made for each assessment, for a deletion that read the
// record before the pass put the task's id there.
const madeTasks = new Map();

async function taskOrNull(id) {
  if (!id) return null;
  return aquamarine.tasks.get(id).catch(() => null);
}

// The fields of `next` that differ from the record's. Unset ones are null.
const changedFields = (d, next) => Object.fromEntries(Object.entries(next).filter(([k, v]) => (d[k] ?? null) !== v));

// `task_due` and `task_scored` are what the record had at the last pass, so a
// record that still has them was not changed since, and a task that differs
// was changed in Lists. The record then follows the task. A record without
// `task_due` is from before Study kept it, and follows the task too.
// `task_scored` is false while a finished assessment's task is still to be ticked.
// A closed task stays with an assessment that no longer wants one, so it is
// the same task again once the assessment does.
// `on`: what it writes with, which for `settled` writes nothing.
async function syncTask(a, wanted, undo, on) {
  const d = a.data;
  const task = await taskOrNull(d.task_id);
  const scored = marked(d);
  // The fields of a finished assessment whose task could not be ticked, for
  // the next pass. `done` is not kept with a score, so that the task is open
  // again once the score is removed.
  const unticked = { task_scored: false, done: scored ? null : true };
  const wasUnticked = d.task_scored === false && d.done === true;
  if (!wanted && !(task && (task.status === "done" || task.status === "wont_do"))) {
    if (task) await on.tasks.delete(task.id).catch(() => {});
    return changedFields(d, { task_id: null, task_due: null, ...(wasUnticked ? unticked : { task_scored: null, done: null }) });
  }
  if (!task) {
    const made = await on.tasks.create({ title: wanted.title, due_on: wanted.due_on, record_id: wanted.record_id, source: wanted.source });
    undo.push(() => aquamarine.tasks.delete(made.id));
    madeTasks.set(a.id, made.id);
    const done = scored || d.done === true;
    // Ticking fails offline. The task's id is saved anyway, because without it
    // each pass would make another task.
    const kept = { task_id: made.id, task_due: wanted.due_on };
    const ticked = !done || await on.tasks.complete(made.id).then(() => true, () => false);
    return changedFields(d, { ...kept, ...(ticked ? { task_scored: scored || null, done: done || null } : unticked) });
  }
  // The title is left alone: the person may have retitled the task. A date
  // removed in Lists stays removed there, and the assessment keeps its own.
  const dates = {};
  if (wanted) {
    const recordMoved = d.task_due != null && d.task_due !== d.due;
    dates.due = dates.task_due = recordMoved ? d.due : task.due_on || d.due;
    if (recordMoved && task.due_on !== d.due) await on.tasks.update(task.id, { due_on: d.due });
  }
  let done = task.status === "done";
  const finished = scored || wasUnticked;
  if (finished !== (d.task_scored === true) && finished !== done) {
    // Fails offline. The record then still asks for it at the next pass.
    const moved = await (finished ? on.tasks.complete(task.id) : on.tasks.reopen(task.id)).then(() => true, () => false);
    if (!moved) return changedFields(d, { ...dates, ...(finished && unticked) });
    done = finished;
  }
  return changedFields(d, { ...dates, task_scored: scored || null, done: done || null });
}

const timeOf = (e) => `${new Date(e.starts_at).toISOString()}/${new Date(e.ends_at).toISOString()}`;

// The due date, time and length that put an assessment where its event is.
function movedTo(event, d, zone) {
  const start = new Date(event.starts_at);
  const p = zoneParts(start, zone || undefined);
  const minutes = Math.round((Date.parse(event.ends_at) - start.getTime()) / 60_000);
  return {
    due: dayIn(start, zone),
    at: `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`,
    // A length the record can't hold is left as it was.
    ...(minutes >= 5 && minutes <= 600 && minutes !== (d.minutes ?? DEFAULT_MINUTES) && { minutes })
  };
}

// `event_time` is the time the event had at the last pass, and `event_seen`
// when the event was last changed then. An event that differs was moved in the
// Calendar if it was changed after that. Otherwise it is an old copy, which is
// all a device can read offline.
async function syncEvent(a, course, zone, undo, on) {
  const d = a.data;
  let wanted = wantedEvent(a, course, zone);
  const events = await on.calendar.list({ record_id: a.id }).catch(() => null);
  // Unread is not none: making one here would add another at every pass.
  if (!events) return {};
  let mine = events.find((e) => e.id === d.event_id) || events[0] || null;
  for (const extra of events) if (extra !== mine) await on.calendar.delete(extra.id).catch(() => {});
  if (!wanted) {
    if (mine) await on.calendar.delete(mine.id).catch(() => {});
    return changedFields(d, { event_id: null, event_time: null, event_seen: null });
  }
  let moved = {};
  if (!mine) {
    mine = await on.calendar.create(wanted);
    const { id } = mine;
    undo.push(() => aquamarine.calendar.delete(id));
  } else {
    if (d.event_time === timeOf(wanted) && timeOf(mine) !== d.event_time && !mine.all_day && Date.parse(mine.updated_at) > Date.parse(d.event_seen)) {
      moved = movedTo(mine, d, zone);
      wanted = wantedEvent({ ...a, data: { ...d, ...moved } }, course, zone);
    }
    if (!sameEvent(mine, wanted)) mine = await on.calendar.update(mine.id, wanted);
  }
  const time = timeOf(wanted);
  const seen = d.event_time === time && d.event_seen || mine.updated_at || null;
  return changedFields(d, { ...moved, event_id: mine.id, event_time: time, event_seen: seen });
}

let running = null;
let again = false;

// One pass at a time; a call during a pass runs one more after it.
function reconcile() {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        again = false;
        await reconcileAll();
      } while (again);
    } finally {
      running = null;
    }
  })();
  return running;
}

async function reconcileAll() {
  const [courses, assessments, { zone }] = await Promise.all([listAll(COURSES), listAll(ASSESSMENTS), workspaceInfo()]);
  if (!assessments.length) return;
  const byId = new Map(courses.map((c) => [c.id, c]));
  const events = await aquamarine.calendar.list().catch(() => null);
  const byRecord = new Map();
  for (const e of events || []) byRecord.set(e.record_id, [...(byRecord.get(e.record_id) || []), e]);
  // Null when they can't be read. A list that is cut off can lack some.
  const eventsOf = async (a) => {
    const mine = byRecord.get(a.id) || [];
    if (!events || events.length < EVENTS || mine.some((e) => e.id === a.data.event_id)) return events && mine;
    if (!a.data.event_id && !wantedEvent(a, null, zone)) return mine;
    return aquamarine.calendar.list({ record_id: a.id }).catch(() => null);
  };
  for (const listed of assessments) {
    if (await settled(listed, byId.get(listed.data.course_id), zone, await eventsOf(listed))) continue;
    // Read again: the assessment may have been changed or deleted since the list.
    const a = await getOrNull(ASSESSMENTS, listed.id);
    if (a) await syncAssessment(a, byId.get(a.data.course_id), zone);
  }
}

// What a pass changes in the record, once its task and event are in line.
const synced = async (a, course, zone, undo, on) => ({ ...(await syncTask(a, wantedTask(a, course), undo, on)), ...(await syncEvent(a, course, zone, undo, on)) });

// Whether a pass has nothing to write for an assessment, going by the lists it
// has read: the same steps, stopped at the first write. With `events` null its
// event is left out.
async function settled(a, course, zone, events) {
  let writes = false;
  const write = async () => {
    writes = true;
    throw new Error("Nothing is written here");
  };
  const on = {
    tasks: { create: write, update: write, complete: write, reopen: write, delete: write },
    calendar: { list: async () => events, create: write, update: write, delete: write }
  };
  const patch = await synced(a, course, zone, [], on).catch(() => null);
  return !writes && !!patch && !Object.keys(patch).length;
}

async function syncAssessment(a, course, zone) {
  // Deletes each task and event made here.
  const undo = [];
  try {
    const patch = await synced(a, course, zone, undo, aquamarine);
    // A date or time saved since the record was read wins. The note in
    // `task_due` or `event_time` makes the next pass move the task or event to it.
    const taken = ["due", "at", "minutes"].filter((key) => key in patch);
    if (taken.length) {
      const saved = (await getOrNull(ASSESSMENTS, a.id))?.data;
      if (taken.some((key) => saved?.[key] !== a.data[key])) for (const key of taken) delete patch[key];
    }
    if (Object.keys(patch).length) await aquamarine.records.update(ASSESSMENTS, a.id, patch);
  } catch (e) {
    if (await getOrNull(ASSESSMENTS, a.id)) throw e;
    // The assessment was deleted meanwhile.
    for (const remove of undo) await remove().catch(() => {});
  }
}

// Study sessions -------------------------------------------------------------

function suggestedSessions(d) {
  const w = Number(d.weight);
  return w > 0 ? Math.min(MAX_SESSIONS, Math.max(1, Math.round(w / 5))) : 3;
}

// Due days for `count` sessions from `today` to the day before `due`, spread
// evenly so each has its own deadline.
function sessionDays(today, due, count) {
  const span = daysBetween(today, addDays(due, -1));
  if (span < 0) return null;
  return Array.from({ length: count }, (_, i) => addDays(today, Math.floor(((i + 1) * span) / count)));
}

async function openSessions(d) {
  const tasks = await Promise.all((d.session_ids || []).map(taskOrNull));
  return tasks.filter((t) => t && t.status !== "done");
}

async function makeSessions(a, plans) {
  const ids = [];
  const course = await aquamarine.records.get(COURSES, a.data.course_id).catch(() => null);
  const source = taskSource(a, course);
  for (const p of plans) ids.push((await aquamarine.tasks.create({ title: p.title, due_on: p.due_on, duration_minutes: p.duration_minutes ?? null, record_id: a.id, source })).id);
  return ids;
}

const sessionPlan = (t) => ({ title: t.title, due_on: t.due_on, duration_minutes: t.duration_minutes ?? null });

// Replaces the open sessions with `count` new ones. Undo puts the old ones
// back.
async function planSessions(a, count, minutes, today) {
  const days = sessionDays(today, a.data.due, count);
  if (!days) return null;
  const before = await openSessions(a.data);
  for (const t of before) await aquamarine.tasks.delete(t.id).catch(() => {});
  const ids = await makeSessions(a, days.map((due_on, i) => ({ title: `Study for ${a.data.title} (${i + 1}/${count})`, due_on, duration_minutes: minutes })));
  const kept = (a.data.session_ids || []).filter((id) => !before.some((t) => t.id === id));
  await aquamarine.records.update(ASSESSMENTS, a.id, { session_ids: [...kept, ...ids].slice(-20) });
  return { ids, before, kept };
}

async function removeSessions(a) {
  const open = await openSessions(a.data);
  for (const t of open) await aquamarine.tasks.delete(t.id).catch(() => {});
  return open;
}

// Deleting -------------------------------------------------------------------

// Deletes the assessment with its event, open task and open sessions, and
// returns what Undo needs to put them back.
async function deleteAssessment(a) {
  // First, so that a pass running now doesn't make its task or event again.
  await aquamarine.records.delete(ASSESSMENTS, a.id);
  const sessions = await removeSessions(a);
  for (const e of await aquamarine.calendar.list({ record_id: a.id }).catch(() => [])) await aquamarine.calendar.delete(e.id).catch(() => {});
  for (const id of new Set([a.data.task_id, madeTasks.get(a.id)])) {
    const task = await taskOrNull(id);
    if (task && task.status !== "done") await aquamarine.tasks.delete(task.id).catch(() => {});
  }
  return { a, sessions };
}

async function restoreAssessment({ a, sessions }) {
  // reconcile makes its event again, and its task unless a finished one is still there.
  const data = withoutNulls({ ...a.data, event_id: null, session_ids: null });
  await aquamarine.records.create(ASSESSMENTS, data, { id: a.id, tags: a.tags || [] });
  if (sessions.length) {
    const ids = await makeSessions(a, sessions.map(sessionPlan));
    await aquamarine.records.update(ASSESSMENTS, a.id, { session_ids: ids });
  }
}

// Pages ----------------------------------------------------------------------

function shownNotice() {
  const out = notice ? html`<p class="ext-notice" role="status">${notice}</p>` : "";
  notice = "";
  return out;
}

// "Tue 5" or "Tue 5 14:00". The time is the workspace's own, so it goes in
// with no zone and shows as it was written, in the member's time format.
function dueText(d) {
  if (!DAY.test(d.due || "")) return "";
  return aquamarine.ui.date(TIME.test(d.at || "") ? `${d.due}T${d.at}` : d.due, { weekday: true });
}

function scoreText(d) {
  return `${d.score.toLocaleString()}/${(typeof d.out_of === "number" ? d.out_of : 100).toLocaleString()}`;
}

function assessmentRow(a, course, { withCourse = false } = {}) {
  const d = a.data;
  const parts = [d.weight > 0 ? percent(d.weight) : "", marked(d) ? scoreText(d) : DAY.test(d.due || "") ? html`due ${dueText(d)}` : ""].filter(Boolean);
  const aside = parts.length ? html`<span class="ext-aside"><span class="ext-facts">${parts.map((p, i) => html`${i ? " " : ""}<span>${p}</span>`)}</span></span>` : "";
  const second = withCourse ? shortName(course) : d.kind ? KIND_LABELS[d.kind] : "";
  return html`<li data-record="${ASSESSMENTS}/${a.id}"><button type="button" class="ext-item" data-go="${d.course_id}/${a.id}"><span class="ext-item-text"><strong>${d.title}</strong>${second && html`<span class="muted">${second}</span>`}</span>${aside}</button></li>`;
}

const byDue = (a, b) => (a.data.due || "9999").localeCompare(b.data.due || "9999") || (a.data.at || "").localeCompare(b.data.at || "") || a.data.title.localeCompare(b.data.title);

async function homePage() {
  const [courses, assessments, { zone }, cards, terms] = await Promise.all([listAll(COURSES), listAll(ASSESSMENTS), workspaceInfo(), readCards(), readTerms()]);
  const shown = termsOf(courses, terms || [], dayIn(new Date(), zone));
  const header = html`<header><h1>Study</h1><div class="actions">${aquamarine.ui.overflowMenu([{ label: "New course", icon: "plus", go: "new", key: "n", primary: true }])}</div></header>`;
  const page = courses.length || shown.length ? coursesList(courses, assessments, zone, shown, !!terms) : aquamarine.ui.empty("No courses yet");
  if (!cards) return header + shownNotice() + page;
  return header +
    aquamarine.ui.tabs([{ label: "Courses", go: "" }, { label: "Cards", go: CARDS_TAB, count: dueCards(cards) }], "", { label: "Study", panel: "study-courses" }) +
    html`<div id="study-courses">${shownNotice()}${page}</div>`;
}

// `dated`: this app can keep the dates of terms.
function coursesList(courses, assessments, zone, terms, dated) {
  const today = dayIn(new Date(), zone);
  const until = addDays(today, SOON_DAYS - 1);
  const byId = new Map(courses.map((c) => [c.id, c]));
  const soon = assessments.filter((a) => open(a.data) && byId.has(a.data.course_id) && DAY.test(a.data.due || "") && a.data.due >= today && a.data.due <= until).sort(byDue);
  const sorted = [...courses].sort((a, b) => courseName(a).localeCompare(courseName(b)));
  const courseRow = (c) => {
    const g = grade(c, assessments.filter((a) => a.data.course_id === c.id));
    return html`<li data-record="${COURSES}/${c.id}"><button type="button" class="ext-item" data-go="${c.id}"><span class="ext-item-text"><strong>${c.data.name}</strong>${c.data.code && html`<span class="muted">${c.data.code}</span>`}</span>${g.current != null && html`<span class="ext-aside">${percent(g.current)}</span>`}</button></li>`;
  };
  const list = (rows) => html`<ul class="ext-rows">${rows.map(courseRow)}</ul>`;
  const { date, section } = aquamarine.ui;
  const termSection = (t) => section(t.name, t.courses.length ? list(sorted.filter((c) => t.courses.includes(c))) : aquamarine.ui.empty("No courses yet"), {
    count: t.dates && html`${date(t.dates.starts)} to ${date(t.dates.ends)}`,
    ...(dated && { action: { label: t.dates ? "Edit" : "Add dates", go: `term/${t.id}` } })
  });
  const rest = sorted.filter((c) => !termKey(c.data.term));
  return html`${soon.length > 0 && aquamarine.ui.section("Next two weeks", html`<ul class="ext-rows">${soon.map((a) => assessmentRow(a, byId.get(a.data.course_id), { withCourse: true }))}</ul>`, { count: soon.length })}${terms.map(termSection)}${rest.length > 0 && (soon.length || terms.length ? section("Courses", list(rest)) : list(rest))}`;
}

function cardsSection(course, cards) {
  const decks = decksOf(cards).filter((d) => inCourse(course, d));
  if (!decks.length) return "";
  const due = dueCards(decks.flatMap((d) => d.cards));
  const row = (d) => {
    const n = dueCards(d.cards);
    const id = deckKey(d.cards[0]);
    const menu = aquamarine.ui.rowMenu([
      d.note && { label: "Open note", action: "open_note", value: d.note },
      { label: "Move to a course", icon: "graduation-cap", go: `deck/${id}/${course.id}` }
    ]);
    return html`<li><button type="button" class="ext-item" data-go="${CARDS_TAB}/deck/${id}"><span class="ext-item-text"><strong>${d.name}</strong></span><span class="ext-aside">${n > 0 && `${n} due, `}${d.cards.length} ${d.cards.length === 1 ? "card" : "cards"}</span></button>${menu}</li>`;
  };
  return aquamarine.ui.section("Cards", html`<ul class="ext-rows">${decks.map(row)}</ul>`, {
    count: decks.length,
    ...(due && { action: { label: `Review ${due}`, go: `${CARDS_TAB}/course/${course.id}` } })
  });
}

// `from`: the course whose page the deck was on, or "" for the Cards tab.
async function deckPage(id, from) {
  const [cards, courses] = await Promise.all([listAll(CARDS), listAll(COURSES)]);
  const deck = decksOf(cards).find((d) => d.cards.some((r) => deckKey(r) === id));
  const at = courses.find((c) => c.id === from);
  const back = at ? { label: at.data.name, go: at.id } : { label: "Study", go: CARDS_TAB };
  if (!deck || !courses.length) return html`${aquamarine.ui.back(back)}${aquamarine.ui.empty(deck ? "No courses yet" : "This deck was deleted")}`;
  const current = courses.find((c) => inCourse(c, deck));
  const options = [["", "No course"], ...[...courses].sort((a, b) => courseName(a).localeCompare(courseName(b))).map((c) => [c.id, courseName(c)])]
    .map(([value, label]) => html`<option value="${value}"${aquamarine.ui.raw(value === (current?.id ?? "") ? " selected" : "")}>${label}</option>`);
  return aquamarine.ui.formPage({
    back,
    title: deck.name,
    action: "move_deck",
    fields: [{ html: aquamarine.ui.field("Course", html`<select name="course">${options}</select>`) }]
  });
}

// Puts the deck in the course, or in none, and takes it out of any other.
async function moveDeck(id, to) {
  const [cards, courses] = await Promise.all([listAll(CARDS), listAll(COURSES)]);
  const deck = decksOf(cards).find((d) => d.cards.some((r) => deckKey(r) === id));
  if (!deck) throw new Error("This deck was deleted");
  const keys = new Set(deck.cards.map(deckKey));
  const target = courses.find((c) => c.id === to);
  if (to && !target) throw new Error("This course was deleted");
  // Its new course first, so the deck is never left in none by a failure.
  for (const c of [target, ...courses.filter((c) => c !== target)].filter(Boolean)) {
    const before = c.data.decks || [];
    const rest = before.filter((k) => !keys.has(k));
    if (c === target ? rest.length < before.length : rest.length === before.length) continue;
    const decks = c === target ? [...rest, id] : rest;
    await aquamarine.records.update(COURSES, c.id, { decks: decks.length ? decks : null });
  }
}

async function coursePage(course) {
  // Filtered here, not by the server, which refuses a filter on an
  // encrypted collection.
  const [assessments, { aiOff }, cards] = await Promise.all([listAll(ASSESSMENTS), workspaceInfo(), readCards()]);
  const mine = assessments.filter((a) => a.data.course_id === course.id).sort(byDue);
  const upcoming = mine.filter((a) => open(a.data));
  const done = mine.filter((a) => !marked(a.data) && a.data.done);
  const graded = mine.filter((a) => marked(a.data));
  const actions = [
    { label: "New assessment", icon: "plus", go: `${course.id}/new`, key: "n", primary: true },
    { label: "Edit", icon: "pencil", go: `${course.id}/edit`, key: "e" },
    ...(aiOff ? [] : [{ label: "Read an outline", go: `${course.id}/outline` }]),
    { label: "Delete course", action: "delete_course", value: course.id, danger: true }
  ];
  const list = (rows) => html`<ul class="ext-rows">${rows.map((a) => assessmentRow(a, course))}</ul>`;
  return aquamarine.ui.recordHeader({
    back: { label: "Study", go: "" },
    title: course.data.name,
    subtitle: [course.data.code, course.data.term].filter(Boolean).join(", ") || undefined,
    record: `${COURSES}/${course.id}`,
    actions
  }) +
    shownNotice() +
    gradeBlock(grade(course, mine)) +
    cardsSection(course, cards || []) +
    (mine.length ? "" : aquamarine.ui.empty("No assessments yet")) +
    (upcoming.length ? aquamarine.ui.section("Upcoming", list(upcoming), { count: upcoming.length }) : "") +
    (done.length ? aquamarine.ui.section("Done", list(done), { count: done.length }) : "") +
    (graded.length ? aquamarine.ui.section("Marked", list(graded), { count: graded.length }) : "") +
    (course.data.notes ? html`<p class="ext-lede">${course.data.notes}</p>` : "") +
    html`<section class="section"><h2>Linked from</h2>${aquamarine.ui.mentions(course.id, { empty: "Nothing links this course yet" })}</section>`;
}

async function assessmentPage(course, a) {
  const d = a.data;
  const sessions = await Promise.all((d.session_ids || []).map(taskOrNull));
  const live = sessions.filter(Boolean);
  const fact = (label, value) => (value ? html`<dt>${label}</dt><dd>${value}</dd>` : "");
  const canPlan = open(d) && DAY.test(d.due || "");
  return aquamarine.ui.recordHeader({
    back: { label: course.data.name, go: course.id },
    title: d.title,
    record: `${ASSESSMENTS}/${a.id}`,
    actions: [
      { label: "Edit", icon: "pencil", go: `${course.id}/${a.id}/edit`, key: "e", primary: true },
      ...(canPlan ? [{ label: "Plan study sessions", go: `${course.id}/${a.id}/sessions`, collapse: "never" }] : []),
      { label: "Delete assessment", action: "delete_assessment", value: a.id, danger: true }
    ]
  }) +
    shownNotice() +
    html`<dl class="ext-facts-list ext-facts-aligned">` +
    fact("Kind", d.kind ? KIND_LABELS[d.kind] : "") +
    fact("Due", dueText(d)) +
    fact("Length", TIME.test(d.at || "") ? `${Number.isInteger(d.minutes) ? d.minutes : DEFAULT_MINUTES} min` : "") +
    fact("Location", d.location) +
    fact("Weight", d.weight > 0 ? percent(d.weight) : "") +
    fact("Score", marked(d) ? html`${scoreText(d)} <span class="muted">${percent(fraction(d) * 100)}</span>` : "") +
    html`</dl>` +
    (d.notes ? html`<p class="ext-lede">${d.notes}</p>` : "") +
    (live.length ? aquamarine.ui.section("Study sessions", html`<ul class="ext-rows">${live.map((t) => html`<li><span class="ext-item-text"><span>${t.status === "done" ? html`<s>${t.title}</s>` : t.title}</span></span><span class="ext-aside">${t.scheduled_at ? aquamarine.ui.date(t.scheduled_at) : t.due_on ? html`by ${aquamarine.ui.date(t.due_on)}` : ""}</span></li>`)}</ul>`, { count: live.length }) : "");
}

function sessionsPage(course, a, today) {
  const d = a.data;
  const days = DAY.test(d.due || "") ? daysBetween(today, d.due) : -1;
  const back = { label: d.title, go: `${course.id}/${a.id}` };
  if (days < 1) return html`${aquamarine.ui.back(back)}${aquamarine.ui.empty("No days left before it is due")}`;
  const most = Math.min(MAX_SESSIONS, days);
  const count = Math.min(most, suggestedSessions(d));
  const options = Array.from({ length: most }, (_, i) => i + 1).map((n) => html`<option value="${n}"${n === count ? aquamarine.ui.raw(" selected") : ""}>${n}</option>`);
  return aquamarine.ui.formPage({
    back,
    title: "Plan study sessions",
    action: "plan_sessions",
    submit: "Plan",
    fields: [
      { html: aquamarine.ui.field("Sessions", html`<select name="count">${options}</select>`) },
      { html: aquamarine.ui.field("Minutes each", html`<input name="minutes" type="number" min="15" max="240" step="5" value="60" required>`) }
    ]
  });
}

function outlinePage(course) {
  const problem = problems.get(`${course.id}/outline`);
  problems.delete(`${course.id}/outline`);
  return aquamarine.ui.formPage({
    back: { label: course.data.name, go: course.id },
    title: "Read an outline",
    action: "outline",
    submit: "Read",
    fields: [{ html: aquamarine.ui.field("Outline", html`<textarea name="text" rows="14" maxlength="60000" required></textarea>`, { error: problem }) }]
  });
}

function formFor(collection, path, values, { title, back, cancel }) {
  const errors = problems.get(path) || {};
  problems.delete(path);
  return aquamarine.ui.form(collection, values, { action: "save", title, back, cancel, errors });
}

// The view ---------------------------------------------------------------------

aquamarine.views.register({
  id: "study",
  name: "Study",
  icon: "graduation-cap",
  async render({ path }) {
    const [cid, second = "", third = ""] = path.split("/");
    // A pass that writes redraws the page, which starts one more pass. That one
    // finds nothing to write, so it ends there.
    const visit = (page) => {
      reconcile().catch(() => {});
      return page;
    };
    if (!cid) return visit(homePage());
    if (cid === "deck") return deckPage(second, third);
    if (cid === "term") return termPage(second, path);
    if (cid === "new") return formFor(COURSES, path, null, { title: "New course", back: { label: "Study", go: "" } });
    const course = await getOrNull(COURSES, cid);
    if (!course) return html`${aquamarine.ui.back({ label: "Study", go: "" })}${aquamarine.ui.empty("This course was deleted")}`;
    if (!second) return visit(coursePage(course));
    if (second === "edit") return formFor(COURSES, path, course.data, { title: `Edit ${course.data.name}`, back: { label: course.data.name, go: cid } });
    if (second === "new") return formFor(ASSESSMENTS, path, { course_id: cid }, { title: "New assessment", back: { label: course.data.name, go: cid } });
    if (second === "outline") return outlinePage(course);
    const a = await getOrNull(ASSESSMENTS, second);
    if (!a) return html`${aquamarine.ui.back({ label: course.data.name, go: cid })}${aquamarine.ui.empty("This assessment was deleted")}`;
    if (third === "edit") return formFor(ASSESSMENTS, path, a.data, { title: `Edit ${a.data.title}`, back: { label: a.data.title, go: `${cid}/${a.id}` } });
    if (third === "sessions") return sessionsPage(course, a, dayIn(new Date(), (await workspaceInfo()).zone));
    return visit(assessmentPage(course, a));
  },
  async action(name, data, { path }) {
    const [cid, second = "", third = ""] = path.split("/");
    if (name === "save_term") {
      const text = (key) => String(data[key] ?? "").trim();
      return saveTerm(second, path, { name: text("term_name").slice(0, 60), starts: text("starts"), ends: text("ends") });
    }
    if (name === "save") {
      const collection = second === "new" || third === "edit" ? ASSESSMENTS : COURSES;
      const { data: values, errors, ok } = aquamarine.ui.readForm(collection, data);
      if (!ok) {
        problems.set(path, errors);
        return;
      }
      if (collection === COURSES) {
        if (cid === "new") return { go: (await aquamarine.records.create(COURSES, withoutNulls(values))).id };
        await aquamarine.records.update(COURSES, cid, values);
        return { go: cid };
      }
      values.course_id = cid;
      if (second === "new") {
        const made = await aquamarine.records.create(ASSESSMENTS, withoutNulls(values));
        reconcile().catch(() => {});
        return { go: `${cid}/${made.id}` };
      }
      // A record from before Study kept `task_due` gets it with its first new
      // date, so the next pass moves the task instead of taking its old date.
      const { data: before } = await aquamarine.records.get(ASSESSMENTS, second);
      if (before.task_id && before.task_due == null && before.due !== values.due) values.task_due = before.due;
      await aquamarine.records.update(ASSESSMENTS, second, values);
      reconcile().catch(() => {});
      return { go: `${cid}/${second}` };
    }
    if (name === "open_note") {
      await aquamarine.workspace.open(`page/${String(data.value)}`);
      return;
    }
    if (name === "move_deck") {
      await moveDeck(second, String(data.course ?? ""));
      return { go: third || CARDS_TAB };
    }
    if (name === "plan_sessions") {
      const a = await aquamarine.records.get(ASSESSMENTS, second);
      const count = Math.min(MAX_SESSIONS, Math.max(1, parseInt(data.count, 10) || 1));
      const minutes = Math.min(240, Math.max(15, parseInt(data.minutes, 10) || 60));
      const planned = await planSessions(a, count, minutes, dayIn(new Date(), (await workspaceInfo()).zone));
      if (!planned) return { go: `${cid}/${second}`, toast: { text: `${a.data.title} is due today or has passed`, kind: "failed" } };
      const undo = aquamarine.ui.undo(async () => {
        for (const id of planned.ids) await aquamarine.tasks.delete(id).catch(() => {});
        const back = await makeSessions(a, planned.before.map(sessionPlan));
        await aquamarine.records.update(ASSESSMENTS, a.id, { session_ids: [...planned.kept, ...back].length ? [...planned.kept, ...back] : null });
      });
      return { go: `${cid}/${second}`, toast: { text: `Added ${count} study ${count === 1 ? "session" : "sessions"} for ${a.data.title}`, undo } };
    }
    if (name === "outline") {
      const text = String(data.text ?? "").trim().slice(0, 60000);
      if (!text) {
        problems.set(path, "Paste the course outline.");
        return;
      }
      const course = await aquamarine.records.get(COURSES, cid);
      const made = await aquamarine.records.create(SYLLABI, { course_id: cid, text, status: "new" });
      try {
        await aquamarine.workflows.ensure("syllabus");
        await aquamarine.workflows.run("syllabus");
      } catch (e) {
        await aquamarine.records.delete(SYLLABI, made.id).catch(() => {});
        return { toast: { text: `Couldn't read the outline: ${e.message}`, kind: "failed" } };
      }
      return { go: cid, toast: { text: `Reading the outline of ${course.data.name}` } };
    }
    if (name === "delete_assessment") {
      const a = await aquamarine.records.get(ASSESSMENTS, String(data.value));
      const gone = await deleteAssessment(a);
      const undo = aquamarine.ui.undo(async () => {
        await restoreAssessment(gone);
        await reconcile().catch(() => {});
        return { go: `${a.data.course_id}/${a.id}` };
      });
      return { go: a.data.course_id, toast: { text: `Deleted ${a.data.title}`, undo } };
    }
    if (name === "delete_course") {
      const course = await aquamarine.records.get(COURSES, String(data.value));
      const assessments = (await listAll(ASSESSMENTS)).filter((a) => a.data.course_id === course.id);
      const gone = [];
      for (const a of assessments) gone.push(await deleteAssessment(a));
      await aquamarine.records.delete(COURSES, course.id);
      const undo = aquamarine.ui.undo(async () => {
        await aquamarine.records.create(COURSES, course.data, { id: course.id, tags: course.tags || [] });
        for (const g of gone) await restoreAssessment(g);
        await reconcile().catch(() => {});
        return { go: course.id };
      });
      return { go: "", toast: { text: `Deleted ${course.data.name}`, undo } };
    }
  }
});

// The changes in Lists that the widget last started a pass for. It draws at
// every change in the app, so one that a pass could not take over, such as
// offline, doesn't start another each time.
let followed = "[]";

// Starts a pass when a task was ticked or moved in Lists. Only a task changed
// after its record counts: this device can have the record as another one just
// saved it, and the task still as it was. A missing task is made on a visit, as
// each device that shows the widget would make one.
async function follow(assessments, zone) {
  const changed = [];
  for (const a of assessments) {
    if (await settled(a, null, zone, null)) continue;
    const task = await taskOrNull(a.data.task_id);
    if (task && !(Date.parse(task.updated_at) <= Date.parse(a.updated_at))) changed.push([a.id, a.data, task.status, task.due_on]);
  }
  const now = JSON.stringify(changed);
  if (now === followed) return;
  followed = now;
  if (changed.length) await reconcile();
}

aquamarine.widgets.register({
  kind: "coming-up",
  name: "Coming up",
  async render() {
    const [courses, assessments, { zone }] = await Promise.all([listAll(COURSES), listAll(ASSESSMENTS), workspaceInfo()]);
    follow(assessments, zone).catch(() => {});
    const today = dayIn(new Date(), zone);
    const byId = new Map(courses.map((c) => [c.id, c]));
    const soon = assessments.filter((a) => open(a.data) && byId.has(a.data.course_id) && DAY.test(a.data.due || "") && a.data.due >= today).sort(byDue).slice(0, 5);
    if (!soon.length) return aquamarine.ui.empty("Nothing due");
    return html`<ul class="ext-rows">${soon.map((a) => html`<li><span class="ext-item-text"><strong>${a.data.title}</strong><span class="muted">${shortName(byId.get(a.data.course_id))}</span></span><span class="ext-aside">due ${dueText(a.data)}</span></li>`)}</ul>`;
  }
});

// The look for moments to ask about where records are end-to-end encrypted: the
// server can't read them, so this device does, with the server's own rules
// (aquamarine-core's moments.rs, as WebAssembly). It sends the server the keys
// of what it found, which have ids, a year or a day and no words, and shows those that
// got a place, the same on each device.
import { ApiError } from "./api";
import { isLocal, type Store } from "./store";
import type { CalendarEvent, MomentCard, Task } from "./types";
import { keysFor } from "./collection_keys";
import { hostFor } from "./extensions/hosts";
import type { Change } from "./asks_here";
import { asMoment, todayOf } from "./needs_keys";
import { nextTask } from "./next_task";
import { parseRule, seriesStart, shiftDay } from "./recurrence";
import { isClosed } from "./task_status";
import { wasmReady } from "./wasm";
import { moments_find, moments_sad } from "./wasm/aquamarine_wasm.js";
import { allDayDays, dayOf, validTimezone, wallClock } from "./zone";

interface Moment { key: string; kind: string; after?: string; until: string; names?: string[]; card: Omit<MomentCard, "kind" | "until"> }
interface Found { id: string; key: string; kind: string; at: string }

// The most that `POST /asks` takes.
const SENT = 50;
const READ_AT_ONCE = 200;
const SETTLED_DAYS = 7;
const SETTLED_RECORDS = 5;

// The last look of a workspace, which is made again once something changed.
let last: { account: string | null; of: string; at: number } | null = null;
const AGAIN_MS = 10 * 60_000;

// The extensions whose records say what to ask, each with its collections.
const READ: Record<string, string[]> = { people: ["people", "interactions"], goals: ["goals"], study: ["courses", "assessments", "terms"], subscriptions: ["subscriptions"] };
// The member turned it on, which each device knows before it runs there.
const turnedOn = (store: Store, id: string) => {
  const approvals = store.preferences.extensions;
  return approvals && typeof approvals === "object" ? id in approvals : !!hostFor(store)?.running.has(id);
};
// An extension that doesn't start here is not waited for longer.
const STARTS_MS = 60_000;
const began = Date.now();

// An extension's records, opened here. Null when they can't all be read.
async function records(store: Store, extension: string, collection: string) {
  if (!turnedOn(store, extension)) return [];
  const keys = keysFor(store);
  try {
    const rows = await keys.openAll(await keys.readAll(store.api, extension, collection));
    if (rows.some((r) => !r.data)) return null;
    return rows.filter((r) => !(r as { untrusted?: boolean }).untrusted).map((r) => ({ id: r.id, data: r.data, made: r.created_at ? dayOf(new Date(r.created_at), store.timezone) : null }));
  } catch (e) {
    // An older version of the extension has no such collection.
    if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return [];
    return null;
  }
}

function eventOf(e: CalendarEvent, home: string | undefined) {
  const start = new Date(e.starts_at), end = new Date(e.ends_at);
  const rule = parseRule(e.recurrence);
  const own = validTimezone(e.timezone) ?? home;
  const days = e.all_day ? allDayDays(e.starts_at, e.ends_at, own) : { first: dayOf(start, home), last: dayOf(end, home) };
  const clock = (d: Date) => { const { hour, minute } = wallClock(d, home); return hour * 60 + minute; };
  return {
    id: e.id, title: e.title ?? "", ...days,
    from: e.all_day ? null : clock(start), to: e.all_day ? null : days.last > days.first ? 24 * 60 : clock(end), location: !!e.location,
    repeats: rule ? (rule.freq === "WEEKLY" && rule.interval === 1 ? "weekly" : rule.freq === "YEARLY" ? "yearly" : "other") : null,
    since: rule ? dayOf(new Date(seriesStart(e)), e.all_day ? own : home) : null,
    refs: [...(e.record_refs ?? []), ...(e.record_id ? [e.record_id] : [])], extension: e.extension_id ?? null, feed: e.feed?.name ?? null
  };
}

function taskOf(t: Task & { updated_at?: string | null; completed_at?: string | null }, focused: Map<string, string>, zone: string | undefined) {
  const day = (at: string | null | undefined) => (at ? dayOf(new Date(at), zone) : null);
  const touched = [day(t.updated_at), day(t.completed_at), focused.get(t.id)].filter((d) => d != null).sort().at(-1) ?? null;
  return { id: t.id, title: t.title ?? "", project_id: t.project_id ?? null, tags: t.tags ?? [], refs: t.record_refs ?? [], on: day(t.scheduled_at) ?? t.due_on ?? null, open: !isClosed(t), touched };
}

async function facts(store: Store) {
  const today = todayOf(store), zone = store.timezone;
  const rows = (extension: string, collection = extension) => records(store, extension, collection);
  const [people, interactions, goals, courses, assessments, terms, subscriptions, calendar, sessions, members] = await Promise.all([
    rows("people"), rows("people", "interactions"), rows("goals"), rows("study", "courses"), rows("study", "assessments"), rows("study", "terms"), rows("subscriptions"),
    store.calendar(shiftDay(today, -7), shiftDay(today, 31)), store.api.focusSessions(), store.api.members()
  ]);
  const events = [...new Map(calendar.days.flatMap((d) => d.events).map((e) => [`${e.id} ${e.starts_at}`, e])).values()];
  // A plan could be in what can't be read, so then nothing is asked.
  if (events.some((e) => e.locked)) return null;
  const focused = new Map<string, string>();
  for (const s of sessions) {
    const day = dayOf(new Date(s.started_at), zone);
    if (s.task_id && day > (focused.get(s.task_id) ?? "")) focused.set(s.task_id, day);
  }
  const me = members.members.find((m) => m.you) as { created_at?: string; joined_at?: string } | undefined;
  const joined = me?.joined_at ?? me?.created_at;
  const tasks = [...store.tasks.values()].filter((t) => store.mine(t) || !t.assignee_id);
  return {
    today, month_first: String(store.preferences.date_format ?? "").toLowerCase().startsWith("m"), twelve_hour: store.preferences.time_format === "12h",
    goals_on: turnedOn(store, "goals"), study_on: turnedOn(store, "study"),
    settled: (!joined || dayOf(new Date(joined), zone) <= shiftDay(today, -SETTLED_DAYS)) && store.tasks.size + store.pages.size >= SETTLED_RECORDS,
    // Without all talks or all notes there is no telling who to leave out.
    people: people && interactions && (await store.everyNoteOpen()) ? people : [], interactions: interactions ?? [],
    goals: goals ?? [], courses: courses ?? [], assessments: courses ? assessments ?? [] : [], terms: courses ? terms ?? [] : [], subscriptions: subscriptions ?? [],
    projects: store.projectList.map((p) => ({ id: p.id, name: p.name, made: (p as { created_at?: string }).created_at ? dayOf(new Date((p as { created_at?: string }).created_at!), zone) : null })),
    tasks: tasks.map((t) => taskOf(t, focused, zone)), events: events.map((e) => eventOf(e, zone))
  };
}

// Whether a note that names one of `names` touches death or conflict.
async function sad(store: Store, names: string[]) {
  const wanted = JSON.stringify(names);
  let read = 0;
  for (const page of [...store.pages.values()]) {
    // Lets the page draw between.
    if (++read % READ_AT_ONCE === 0) await new Promise<void>((done) => nextTask(done));
    const text = `${page.title ?? ""}\n${page.body ?? ""}`, low = text.toLowerCase();
    if (names.some((name) => low.includes(name)) && moments_sad(text, wanted)) return true;
  }
  return false;
}

// False while it is too early: with what is known so far a place would go to
// something of less use, or to something that is planned.
export async function lookHere(store: Store, change: Change): Promise<boolean> {
  const running = hostFor(store)?.running;
  const starting = Object.keys(READ).some((id) => turnedOn(store, id) && !running?.has(id));
  if (!store.syncedAt || (starting && Date.now() - began < STARTS_MS)) return false;
  // A device without a key can't tell what is planned either.
  const keys = keysFor(store);
  const reads = (extension: string, collection: string) => extension === "aquamarine" || (turnedOn(store, extension) && !!READ[extension]?.includes(collection));
  if (keys.encryptedCollections().some(([e, c]) => reads(e, c) && !keys.holds(e, c))) return true;
  // Queued writes have ids of this device.
  if ([...store.tasks.keys()].some(isLocal)) return false;
  const of = `${todayOf(store)} ${store.syncedAt?.getTime()} ${store.extensionRecordsVersion}`;
  if (last && last.account === store.accountId && (last.of === of || Date.now() - last.at < AGAIN_MS)) return true;
  const { generation } = store;
  await wasmReady;
  const known = await facts(store);
  if (!known || store.stale(generation)) return true;
  const found: Moment[] = [];
  for (const moment of JSON.parse(moments_find(JSON.stringify(known))) as Moment[]) {
    if (found.length < SENT && !(moment.names?.length && await sad(store, moment.names))) found.push(moment);
  }
  if (store.stale(generation)) return true;
  const { open } = await store.api.post<{ open: Found[] }>("/asks", { moments: found.map(({ key, kind, after }) => ({ key, kind, ...(after && { after }) })) });
  if (store.stale(generation)) return true;
  last = { account: store.accountId, of, at: Date.now() };
  // One that has a plan since, or can't be read here, is not found and not shown.
  const drawn = open.flatMap((o) => {
    const moment = found.find((m) => m.key === o.key);
    return moment ? [asMoment(o.id, o.at, { ...moment.card, kind: o.kind, until: moment.until })] : [];
  });
  change((all) => ({ ...all, drawn }));
  store.changed();
  return true;
}

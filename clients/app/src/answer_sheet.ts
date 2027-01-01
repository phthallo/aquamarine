// A sheet: the AI's answer to a plan as parts that the member fills with a
// press. What the model gave is data. What follows from a press, such as the
// day of the tasks or how many of a thing, is worked out here. Loaded with the
// first sheet (screens/answer_sheet.tsx). A press changes the sheet on this
// device at once and waits in the outbox; the server does the same with it
// (routes/ai/sheet.rs).
import type { AiRun, AnswerSheet, GraphPart, SheetContent, SheetItem, SheetOption, SheetPicks, SheetPress, Task } from "./types";
import type { Store } from "./store";
import { ApiError } from "./api";
import { addDays } from "./calendar";
import { readFormula, type Formula } from "./drawing/formula";
import { sayNumber } from "./drawing/lines";
import { readPart, type Readable } from "./drawing/read";
import { linkedPeople } from "./linked_people";
import { deleteMade, differsFrom, madeTask, sameValue, type MadeTask } from "./notify";
import { isClosed } from "./task_status";
import { dayOf, instant } from "./zone";

export const CHOICE = "choice", SLIDER = "x";
// What the places that draw the sheet of a run are known by (one_place.ts).
export const sheetKey = (run: string) => `sheet:${run}`;

// What a sheet says, checked once more before it is drawn. A part that a later
// version stored otherwise, or that fails, is left out.
export interface ReadSheet {
  title: string;
  choice: { question: string; label: string; options: SheetOption[] } | null;
  list: { title: string; items: SheetItem[] } | null;
  graph: Extract<Readable, { kind: "graph" }> | null;
  tasks: { days_before: number } | null;
}

const text = (v: unknown): v is string => typeof v === "string" && v.length <= 200;
const some = (v: unknown, most: number): v is unknown[] => Array.isArray(v) && v.length > 0 && v.length <= most;
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v));
const minutes = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3));
const isTime = (v: unknown): v is string => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const UUID = /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/;

const isOption = (o: SheetOption) => text(o?.id) && isDay(o.date) && ((o.from === undefined && o.to === undefined) || (isTime(o.from) && isTime(o.to) && o.from < o.to));
const isItem = (i: SheetItem, counts: boolean) => text(i?.id) && !!i.id && text(i.text) && UUID.test(i.task)
  && (i.count === undefined || (counts && text(i.count) && !!readFormula(i.count, [SLIDER])))
  && (i.names === undefined ? i.who === undefined || text(i.who) : text(i.question) && some(i.names, 8) && i.names.every((n) => text(n?.id) && text(n.name)));

export function readSheet(sheet: AnswerSheet): ReadSheet | null {
  const { title, choice, list, graph, tasks } = sheet;
  if (!text(title)) return null;
  const part = graph && readPart({ ...graph, kind: "graph", notes: [], text: "" } as GraphPart);
  const read = part?.kind === "graph" && part.part.sliders.length === 1 && part.part.sliders[0]!.name === SLIDER && part.part.curves.length === 1 && part.formulas[0] ? part : null;
  const things = list && text(list.title) && some(list.items, 40) && list.items.every((i) => isItem(i, !!read)) ? list : null;
  const days = choice && text(choice.question) && text(choice.label) && some(choice.options, 6) && choice.options.every(isOption) ? choice : null;
  if (!read && !things && !days) return null;
  return { title, choice: days, list: things, graph: read, tasks: things && Number.isInteger(tasks?.days_before) ? tasks! : null };
}

const pickOf = (sheet: SheetContent, part: string) => sheet.picks?.[part]?.value;
export const chosen = (sheet: AnswerSheet, read: ReadSheet) => read.choice?.options.find((o) => o.id === pickOf(sheet, CHOICE));
export const pickedName = (sheet: AnswerSheet, item: SheetItem) => item.names?.find((n) => n.id === pickOf(sheet, item.id));
export const whoOf = (sheet: AnswerSheet, item: SheetItem) => (item.names ? pickedName(sheet, item)?.name : item.who);
export function sliderAt(sheet: AnswerSheet, read: ReadSheet) {
  const slider = read.graph?.part.sliders[0];
  const at = pickOf(sheet, SLIDER);
  return slider ? (typeof at === "number" && at >= slider.min && at <= slider.max ? at : slider.value) : 0;
}

// Whether a day, or the end of its hours, has passed for the member.
export function passed(store: Store, option: SheetOption, now = Date.now()) {
  const today = dayOf(new Date(now), store.timezone);
  if (option.date !== today || !option.to) return option.date < today;
  const end = minutes(option.to);
  return instant(option.date, Math.floor(end / 60), end % 60, store.timezone).getTime() <= now;
}

// The questions that are still open, as the server has them in Needs you.
export function openQuestions(store: Store, sheet: AnswerSheet, read: ReadSheet) {
  if (sheet.dismissed) return [];
  const today = dayOf(new Date(), store.timezone);
  return [
    ...(read.choice && !chosen(sheet, read) && read.choice.options.some((o) => o.date >= today) ? [read.choice.question] : []),
    ...(read.list?.items ?? []).flatMap((i) => (i.names && !pickedName(sheet, i) ? [i.question!] : []))
  ];
}

const counted = (item: SheetItem, x: number): number | null => {
  const formula: Formula | null = item.count === undefined ? null : readFormula(item.count, [SLIDER]);
  const n = formula?.({ [SLIDER]: x });
  return n === undefined || !Number.isFinite(n) ? null : n;
};
export function wordsOf(item: SheetItem, x: number) {
  const n = counted(item, x);
  return n === null ? item.text : `${sayNumber(n)} ${item.text}`;
}

// Presses -------------------------------------------------------------------

const onList = (sheet: AnswerSheet, id: string) => !!sheet.list?.items.some((i) => i.id === id);
export const isAdded = (sheet: AnswerSheet, id: string) => !!sheet.added?.some((batch) => batch.includes(id));
const roundOf = (sheet: AnswerSheet, id: string) => sheet.rounds?.[id] ?? 0;
const without = (sheet: AnswerSheet, ids: string[]) => (sheet.added ?? []).map((batch) => batch.filter((id) => !ids.includes(id))).filter((batch) => batch.length);

export function fits(sheet: SheetContent, part: string, value: unknown) {
  if (part === CHOICE) return !!sheet.choice?.options.some((o) => o.id === value);
  if (part === SLIDER) { const s = sheet.graph?.sliders[0]; return !!s && typeof value === "number" && value >= s.min && value <= s.max; }
  return !!sheet.list?.items.some((i) => i.id === part && i.names?.some((n) => n.id === value));
}

// The sheet after a press, or the same one when the press does nothing.
export function pressed(sheet: AnswerSheet, press: SheetPress, at: number): AnswerSheet {
  const v = sheet.v + 1;
  if ("part" in press) {
    const { part, value, id } = press, was = sheet.picks?.[part];
    if (!fits(sheet, part, value) || was?.press === id || (was?.at ?? 0) > at) return sheet;
    return { ...sheet, v, picks: { ...sheet.picks, [part]: { value, at, press: id } }, last: { id, was: { picks: { [part]: was ?? null } } } };
  }
  if ("undo" in press) {
    const { last, ...rest } = sheet;
    if (last?.id !== press.undo) return sheet;
    const whole = "title" in last.was, { asked: answers, ...was } = last.was;
    const back: AnswerSheet = { ...rest, ...was, v, picks: whole ? { ...last.was.picks } : { ...sheet.picks, ...last.was.picks } };
    // A new thing that has a task stays.
    const kept = whole ? (sheet.list?.items ?? []).filter((i) => isAdded(sheet, i.id) && !onList(back, i.id)) : [];
    if (kept.length) {
      back.list = { ...(back.list ?? sheet.list!), items: [...back.list?.items ?? [], ...kept.map(({ count, ...i }) => (count !== undefined && back.graph ? { ...i, count } : i))] };
      back.tasks ??= sheet.tasks ?? null;
      for (const { id } of kept) back.picks![id] = sheet.picks?.[id];
    }
    back.picks = Object.fromEntries(Object.entries(back.picks ?? {}).filter(([part, pick]) => pick && fits(back, part, pick.value))) as SheetPicks;
    back.added = (back.added ?? []).map((batch) => batch.filter((id) => onList(back, id))).filter((batch) => batch.length);
    // An answer that says what it changed goes along. The server gives the one before it.
    back.asked = Object.fromEntries(Object.entries(back.asked ?? {}).filter(([id, a]) => !(answers && id in answers && a.run === last.id)));
    return back;
  }
  if ("add" in press) {
    const ids = Object.keys(press.add).filter((id) => onList(sheet, id) && !isAdded(sheet, id) && roundOf(sheet, id) === press.add[id]);
    return ids.length ? { ...sheet, v, added: [...sheet.added ?? [], ids] } : sheet;
  }
  if ("remove" in press) {
    const ids = Object.keys(press.remove).filter((id) => isAdded(sheet, id) && roundOf(sheet, id) === press.remove[id]);
    return ids.length ? { ...sheet, v, added: without(sheet, ids), rounds: { ...sheet.rounds, ...Object.fromEntries(ids.map((id) => [id, roundOf(sheet, id) + 1])) } } : sheet;
  }
  return { ...sheet, v, dismissed: press.dismissed };
}

// An agent's question in a channel has a sheet too, which is no run's: its presses
// stay on this device until they are sent (channel_sheet.ts).
export interface Held extends AiRun { sheet: () => AnswerSheet; pressed: (press: SheetPress) => void }
export const held = (run: AiRun) => ("pressed" in run ? run as Held : undefined);

export const sheetIn = (run: AiRun) => run.blocks?.find((b): b is AnswerSheet => b.type === "sheet");

// As the server last answered it.
export function sheetSent(store: Store, run: AiRun): AnswerSheet | undefined {
  const own = sheetIn(run), known = store.sheets.get(run.id);
  return known && own && known.v >= own.v ? known : own;
}

// The sheet of a run as it is now, with the presses that wait to be sent.
export function sheetNow(store: Store, run: AiRun): AnswerSheet | undefined {
  const own = held(run);
  if (own) return own.sheet();
  const sheet = sheetSent(store, run);
  // A press of this device counts as newer also when its clock is behind.
  const at = (now: AnswerSheet, press: SheetPress, at: number) => ("part" in press ? Math.max(at, (now.picks?.[press.part]?.at ?? 0) + 1) : at);
  return sheet && store.outbox.reduce((now, e) => (e.kind === "sheet" && e.run === run.id ? pressed(now, e.press, at(now, e.press, e.at ?? Date.now())) : now), sheet);
}

type Sent = SheetPress extends infer P ? (P extends { id: string } ? Omit<P, "id"> : never) : never;
export function press(store: Store, run: AiRun, sent: Sent) {
  const id = crypto.randomUUID(), one = { ...sent, id } as SheetPress, own = held(run);
  if (own) own.pressed(one);
  else store.pressSheet(run.id, one);
  return id;
}

const asked = new WeakMap<Store, Set<string>>();
// Asks for the sheet again, as another device may have pressed it: once for all
// places that show it.
export async function refetch(store: Store, run: string) {
  const { generation } = store, runs = asked.get(store) ?? new Set();
  if (runs.has(run)) return;
  asked.set(store, runs.add(run));
  await Promise.resolve();
  runs.delete(run);
  if (store.stale(generation)) return;
  const sheet = await store.api.aiRunStatus(run).then(sheetIn).catch(() => undefined);
  if (!sheet || store.stale(generation) || (store.sheets.get(run)?.v ?? -1) >= sheet.v) return;
  store.sheets.set(run, sheet);
  store.changed();
}

// Tasks ---------------------------------------------------------------------

// The things that have no task yet. None of a thing is nothing to do.
export const toAdd = (sheet: AnswerSheet, read: ReadSheet) => (read.tasks && read.list ? read.list.items : []).filter((i) => !isAdded(sheet, i.id) && counted(i, sliderAt(sheet, read)) !== 0);

// The id that the task of a thing gets. A deleted id is never used again, so
// after each Undo it is the next one.
function taskId(item: SheetItem, round: number) {
  const end = (parseInt(item.task.slice(-4), 16) + round) & 0xffff;
  return item.task.slice(0, -4) + end.toString(16).padStart(4, "0");
}

const YOU = /^(you|me)$/i;
const fold = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

export interface Named { member?: string; person?: string }
// Who a name is: a member, or one person of People. An agent's name stays text,
// as a task given to an agent starts its work.
export async function whoIs(store: Store, name: string): Promise<Named> {
  if (store.members.length > 1) {
    const only = (by: (m: { name: string }) => string) => { const found = store.members.filter((m) => fold(by(m)) === fold(name)); return found.length === 1 ? found[0]!.user_id : undefined; };
    const member = only((m) => m.name) ?? only((m) => m.name.trim().split(/\s+/)[0] ?? "");
    if (member) return { member };
  }
  const people = await linkedPeople(store, name, []).catch(() => []);
  return people.length === 1 ? { person: people[0]!.id } : {};
}

// Who does each thing of `sheets`, by the name.
async function namesIn(store: Store, sheets: AnswerSheet[]) {
  const names = new Map<string, Named>();
  for (const sheet of sheets) for (const item of readSheet(sheet)?.list?.items ?? []) {
    const who = whoOf(sheet, item);
    if (who && !YOU.test(who) && !names.has(who)) names.set(who, await whoIs(store, who));
  }
  return names;
}

const dayMade = (store: Store, task: Task) => dayOf(new Date(task.created_at ?? Date.now()), store.timezone);

// The task of a thing, as the sheet says it on the day `today`.
function taskOf(store: Store, sheet: AnswerSheet, read: ReadSheet, item: SheetItem, names: Map<string, Named>, today = dayOf(new Date(), store.timezone)) {
  const words = wordsOf(item, sliderAt(sheet, read)), day = chosen(sheet, read)?.date;
  const who = whoOf(sheet, item), named = who ? names.get(who) : undefined, mine = !!who && YOU.test(who);
  const before = day ? addDays(day, -(read.tasks?.days_before ?? 0)) : null;
  return {
    title: who && !mine && !named?.member && !named?.person ? `${words} (${who})` : words,
    due_on: day && before! < today && day >= today ? today : before,
    // Without one the server takes the member who adds it.
    ...(store.members.length > 1 && { assignee_id: mine ? store.members.find((m) => m.you)?.user_id ?? null : named?.member ?? null }),
    record_refs: named?.person ? [`people/${named.person}`] : [],
    ...(sheet.project_id && store.projects.has(sheet.project_id) && { project_id: sheet.project_id })
  } satisfies Partial<Task>;
}

// The id here of the task that a thing got, which may still wait to be sent.
function madeId(store: Store, sheet: AnswerSheet, item: SheetItem) {
  const uid = taskId(item, roundOf(sheet, item.id));
  const waits = store.outbox.find((e) => e.kind === "task.create" && e.uid === uid);
  return waits?.kind === "task.create" ? waits.id : uid;
}

// What was made this session, for an Undo that leaves edited tasks alone.
const made = new Map<string, MadeTask>();
const adding = new Set<string>();

export async function addTasks(store: Store, run: AiRun) {
  const start = sheetNow(store, run);
  if (!start || adding.has(run.id)) return;
  adding.add(run.id);
  try {
    const { generation } = store;
    const names = await namesIn(store, [start]);
    if (store.stale(generation)) return;
    // What another device or a press did meanwhile counts.
    const sheet = sheetNow(store, run)!, read = readSheet(sheet), items = read ? toAdd(sheet, read) : [];
    if (!read || !items.length) return;
    press(store, run, { add: Object.fromEntries(items.map((i) => [i.id, roundOf(sheet, i.id)])) });
    for (const item of items) {
      const uid = taskId(item, roundOf(sheet, item.id));
      const { id } = await store.createTask(taskOf(store, sheet, read, item, names), [], uid);
      made.set(uid, madeTask(store, id));
    }
  } finally { adding.delete(run.id); }
}

// Tasks that were added follow a press: the day, the number and who does it.
// What the member changed on a task since stays.
export async function follow(store: Store, run: AiRun, before: AnswerSheet) {
  const after = sheetNow(store, run), was = readSheet(before), now = after && readSheet(after);
  if (!after || !was || !now || !after.added?.length) return;
  const { generation } = store;
  const names = await namesIn(store, [before, after]);
  if (store.stale(generation)) return;
  for (const item of now.list?.items ?? []) {
    const old = was.list?.items.find((i) => i.id === item.id), id = madeId(store, after, item), task = store.knownTask(id);
    if (!old || !task || isClosed(task) || !isAdded(after, item.id)) continue;
    // A day that had passed became the day it was made, or that of a later press.
    const from = [dayMade(store, task), undefined].map((day) => taskOf(store, before, was, old, names, day)), to = taskOf(store, after, now, item, names);
    const attrs = Object.fromEntries((Object.keys(to) as (keyof typeof to)[]).filter((k) => !sameValue(store, k, task[k], to[k]) && from.some((f) => sameValue(store, k, task[k], f[k]))).map((k) => [k, to[k]]));
    if (!Object.keys(attrs).length) continue;
    const uid = taskId(item, roundOf(after, item.id)), edited = made.get(uid)?.edited();
    await store.updateTask(id, attrs);
    if (edited === false) made.set(uid, madeTask(store, id));
  }
}

const seen = new WeakMap<Store, Map<string, AnswerSheet>>();
// The same when a reply changed the sheet since it was last seen here: once for
// all places that show it, as one that is folded away shows in another.
export async function followReply(store: Store, run: AiRun) {
  const sheet = sheetSent(store, run), runs = seen.get(store) ?? new Map<string, AnswerSheet>(), before = runs.get(run.id);
  if (!sheet || (before && before.v >= sheet.v)) return;
  seen.set(store, runs.set(run.id, sheet));
  const { last } = sheet;
  if (before && last && last.id !== before.last?.id && "title" in last.was) {
    const { asked: _, ...was } = last.was;
    await follow(store, run, { ...sheet, ...was, picks: was.picks ?? {} });
  }
}

// Takes back the tasks of the last press. One that was edited since, or that
// this device doesn't have, stays, and stays added here.
export async function takeBackTasks(store: Store, run: AiRun) {
  const sheet = sheetNow(store, run), batch = sheet?.added?.at(-1);
  if (!sheet || !batch || adding.has(run.id)) return;
  adding.add(run.id);
  try {
    const { generation } = store, names = await namesIn(store, [sheet]), read = readSheet(sheet);
    if (!read || store.stale(generation)) return;
    const remove = (ids: string[]) => { if (ids.length) press(store, run, { remove: Object.fromEntries(ids.map((id) => [id, roundOf(sheet, id)])) }); };
    const tasks = batch.flatMap((id) => {
      const item = read.list?.items.find((i) => i.id === id);
      if (!item) return [];
      const known = madeId(store, sheet, item), own = made.get(taskId(item, roundOf(sheet, id)));
      const edited = () => {
        const task = store.knownTask(known);
        // After a reload, what the sheet says of it tells an edit.
        return !task || (own ? own.edited() : differsFrom(store, task, taskOf(store, sheet, read, item, names, dayMade(store, task))));
      };
      return [{ ...own, id: known, edited, item: id }];
    });
    // One that was deleted by hand is only no longer added.
    const deleted = new Set<string>();
    await Promise.all(tasks.filter((t) => !store.knownTask(t.id)).map((t) => store.api.task(t.id).catch((e) => { if (e instanceof ApiError && e.status === 404) deleted.add(t.item); })));
    if (store.stale(generation)) return;
    remove([...deleted]);
    remove((await deleteMade(store, tasks.filter((t) => !deleted.has(t.item)))).map((t) => t.item));
  } finally { adding.delete(run.id); }
}

// The time axis ---------------------------------------------------------------

export interface Axis { from: number; to: number; ticks: number[] }
// Whole hours around the options' own, in four equal steps.
export function axisOf(options: SheetOption[]): Axis | null {
  const timed = options.filter((o) => o.from);
  if (!timed.length) return { from: 480, to: 1200, ticks: [480, 660, 840, 1020, 1200] };
  const first = Math.min(...timed.map((o) => minutes(o.from!))), last = Math.max(...timed.map((o) => minutes(o.to!)));
  let from = Math.max(0, Math.floor(first / 60) - 2), to = Math.min(24, Math.ceil(last / 60) + 1);
  while ((to - from) % 4) { if (to < 24) to++; else from--; }
  return { from: from * 60, to: to * 60, ticks: [0, 1, 2, 3, 4].map((n) => (from + ((to - from) / 4) * n) * 60) };
}
export const spanOf = (o: SheetOption): [number, number] | null => (o.from ? [minutes(o.from), minutes(o.to!)] : null);

export interface Busy { title: string; from: number; to: number; allDay: boolean }
// What the calendar has on a day, in the member's time zone.
export function busyOn(store: Store, day: string, events: readonly { title: string; starts_at: string; ends_at: string; all_day?: boolean }[]): Busy[] {
  const zone = store.timezone;
  const start = instant(day, 0, 0, zone).getTime(), end = instant(addDays(day, 1), 0, 0, zone).getTime();
  const at = (iso: string) => (Math.min(end, Math.max(start, Date.parse(iso))) - start) / 60_000;
  return events.map((e) => ({ title: e.title || "Busy", from: e.all_day ? 0 : at(e.starts_at), to: e.all_day ? 1440 : at(e.ends_at), allDay: !!e.all_day }))
    .filter((e) => e.allDay || e.to > e.from).sort((a, b) => a.from - b.from);
}

// What the answers to a card that the app asks by itself do (routes/asks.rs,
// screens/moment_card.tsx). The app makes what an answer names, so that it is
// sealed and undone as anything made here. The server marks the card first: a
// second device is refused before it makes anything.
import { ApiError } from "./api";
import { hostFor } from "./extensions/hosts";
import { longDay } from "./long_day";
import { dropRemoteQuestion, GONE, change, quoteTitle, refreshNeeds, typedReplies, type RemoteQuestion, type Saved } from "./needs";
import { prefField } from "./screens/settings/prefs";
import type { Store } from "./store";
import type { MomentAnswer, MomentMake } from "./types";
import { allDayRange, instant } from "./zone";

type Undo = () => unknown;

const record = async (store: Store, extension: string, name: string, collection: string, data: Record<string, unknown>): Promise<Undo> => {
  const host = hostFor(store);
  const id = await host?.createRecord(extension, collection, data);
  if (!id) throw new Error(`Turn on ${name} in Settings, Extensions first.`);
  return () => host!.deleteRecord(extension, collection, id);
};

const at = (store: Store, day: string, time: string) => {
  const [hour, minute] = time.split(":").map(Number);
  return instant(day, hour!, minute!, store.timezone);
};

async function make(store: Store, m: MomentMake): Promise<Undo> {
  // The server keeps it, so Undo knows what was made.
  const id = crypto.randomUUID();
  switch (m.type) {
    case "task": {
      await store.createTask({
        id, title: m.title, due_on: m.due_on, project_id: m.project_id, tags: m.tag ? [m.tag] : [], record_refs: m.refs,
        ...(m.time && m.due_on && { scheduled_at: at(store, m.due_on, m.time).toISOString() })
      });
      return () => store.deleteTask(id);
    }
    case "event": {
      const start = m.time ? at(store, m.day, m.time) : null;
      const times = start ? { starts_at: start.toISOString(), ends_at: new Date(start.getTime() + m.minutes * 60_000).toISOString() } : allDayRange(m.day, m.day, store.timezone);
      store.createEvent({ title: m.title, all_day: !start, record_refs: m.refs, ...times }, id);
      return () => store.deleteEvent(id);
    }
    case "note": {
      store.createPage(m.title, "", null, "page", id);
      return () => store.archivePage(id);
    }
    case "goal": return record(store, "goals", "Goals", "goals", { title: m.title });
    case "course": return record(store, "study", "Study", "courses", { name: m.title, term: m.term });
    // A Study from before terms had dates keeps the name alone.
    case "term": return record(store, "study", "Study", "terms", { name: m.title, starts: m.starts, ends: m.ends }).catch(() => () => {});
  }
}

// Refused as another device decided on the card, or it is over.
function refused(store: Store, id: string, e: unknown): never {
  if (e instanceof ApiError && e.status === 409) {
    const typed = typedReplies.get(id);
    if (typed) typed.why = GONE;
    void refreshNeeds(store);
  }
  throw e;
}

async function answer(store: Store, q: RemoteQuestion, wanted: MomentMake[], text: string): Promise<Saved> {
  const { generation } = store;
  await store.api.post<null>(`/asks/${q.id}/answer`, {}).catch((e) => refused(store, q.id, e));
  const undos: Undo[] = [];
  const back = async () => {
    for (const undo of undos.splice(0).reverse()) await undo();
    await waitsAgain(store, q);
  };
  try {
    // The dates of a term go with each of its courses, and are one record.
    const all = new Map(wanted.map((m) => [m.type === "term" ? "term" : `${m.type}:${m.title}`, m]));
    for (const m of all.values()) {
      if (store.stale(generation)) break;
      undos.push(await make(store, m));
    }
  } catch (e) {
    await back().catch(() => {});
    throw e;
  }
  dropRemoteQuestion(q.id);
  return { text, undo: back };
}

async function waitsAgain(store: Store, q: RemoteQuestion) {
  await store.api.delete<null>(`/asks/${q.id}/decision`);
  change((all) => {
    const list = all.drawn?.some((d) => d.id === q.id) || all.items.some((i) => i.id === q.id);
    return list ? all : { ...all, items: [...all.items, q] };
  });
}

export const answerMoment = (store: Store, q: RemoteQuestion, answers: MomentAnswer[]) => answer(store, q, answers.flatMap((a) => a.make), answers[0]!.done || `Added ${names(answers.map((a) => a.label))} to Study`);

const names = (all: string[]) => (all.length > 1 ? `${all.slice(0, -1).map(quoteTitle).join(", ")} and ${quoteTitle(all.at(-1)!)}` : quoteTitle(all[0]!));

// The longest title that each takes (community/goals, community/study).
const LONGEST: Partial<Record<MomentMake["type"], number>> = { goal: 200, course: 120 };

export function replyToMoment(store: Store, q: RemoteQuestion, text: string): Promise<Saved> {
  const title = text.replace(/\s+/g, " ").trim();
  const m = { ...q.moment!.reply, title };
  if (title.length > (LONGEST[m.type] ?? 255)) throw new Error("This is too long for a title.");
  const said = m.type === "course" ? `Added ${quoteTitle(title)} to Study`
    : m.type === "goal" ? `Added the goal ${quoteTitle(title)}`
      : `Added the task ${quoteTitle(title)}${m.type === "task" && m.due_on ? ` for ${longDay(store, m.due_on)}` : ""}`;
  return answer(store, q, [m], said);
}

export async function dismissMoment(store: Store, q: RemoteQuestion): Promise<Saved> {
  const { paused } = (await store.api.post<{ paused: string | null }>(`/asks/${q.id}/dismiss`, {}).catch((e) => refused(store, q.id, e))) ?? {};
  dropRemoteQuestion(q.id);
  const pause = paused ? ` ${prefField(`asks_${q.moment!.kind}`).label} are paused until ${longDay(store, paused)}.` : "";
  return { text: `Dismissed ${quoteTitle(q.moment!.title)}${pause && `.${pause}`}`, undo: () => waitsAgain(store, q) };
}

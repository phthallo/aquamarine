// What an outside agent asks its member for beside its own access
// (docs/behaviour/ai/agent-access.md), and the app's words for it. What it asks for,
// its name and what it still can't do come from the server; only `reason` is the
// agent's, and shows as a quote.
import { createSignal } from "solid-js";
import { ApiError } from "./api";
import { fmtDayLabel, localDay } from "./format";
import { change, refreshNeeds, type AccessNeed } from "./needs";
import { todayOf } from "./needs_keys";
import type { Store } from "./store";
import { dayOf } from "./zone";

export type AccessArea = "tasks" | "notes" | "calendar";
export type AccessLevel = "read" | "suggest" | "change";
export type AccessAnswer = "no" | "hour" | "always" | "delete" | "keep";
export interface AccessEvent { id: string; title: string; starts_at: string | null; ends_at: string | null; all_day: boolean; repeats: boolean }
// `others`: the agent can change other projects already. `items`: what it asks to delete.
export interface AccessRequest { id: string; version: number; area: AccessArea; level: AccessLevel | "delete"; project: { id: string; name: string } | null; reason: string; items: AccessEvent[] | null; others: boolean }
// All that one agent asks for. `user_id`: the member who connected it.
export interface AccessCard { id: string; at: string; agent: string; session_id: string; connected_at: string; user_id: string; member: string; requests: AccessRequest[] }
// What was answered in a project's channel in the last day. `undo`: the answer's key, for who gave it.
export interface AccessAnswered { id: string; at: string; agent: string; user_id: string; member: string; area: AccessArea; level: AccessLevel; project: AccessRequest["project"]; answer: AccessAnswer; until: string | null; undo: string | null }
export interface ChannelAccess { waiting: AccessCard[]; answered: AccessAnswered[] }

// The agent whose row in Settings the card's link opens.
export const [openedAgent, setOpenedAgent] = createSignal<string | null>(null);

type What = Pick<AccessRequest, "area" | "level" | "project">;
export const placeOf = ({ area, project }: Pick<What, "area" | "project">) => (project ? `${area} in ${project.name}` : "events in your calendar");
const VERBS = { read: "read", suggest: "suggest changes to", change: "change", delete: "delete" };
export const wish = (what: What) => `${VERBS[what.level]} ${placeOf(what)}`;
export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
export const eventCount = (n: number) => `${n} ${n === 1 ? "event" : "events"}`;

export function accessTitle({ agent, requests }: Pick<AccessCard, "agent" | "requests">) {
  const [first] = requests;
  if (!first) return `${agent} asked for access`;
  if (first.items) return `${agent} wants to delete ${eventCount(first.items.length)}`;
  return requests.length > 1 ? `${agent} asks for ${requests.length} things` : `${agent} wants to ${wish(first)}`;
}

const NOUNS = { tasks: "tasks", notes: "notes", calendar: "events" };
export function couldDo({ area, level }: What) {
  const noun = NOUNS[area];
  if (level === "read") return `Read ${noun}`;
  if (level === "suggest") return `Read ${noun} and suggest changes`;
  return area === "tasks" ? "Read, add, edit and finish tasks" : `Read, add and edit ${noun}`;
}
export function stillCant({ area, level, others }: Pick<AccessRequest, "area" | "level" | "others">) {
  const noun = NOUNS[area];
  if (level === "read") return `Change or delete ${noun}`;
  if (level === "suggest") return `Change ${noun} without your yes`;
  return others || area === "calendar" ? `Delete ${noun}` : `Delete ${noun} or change other ${area === "tasks" ? "projects" : "notes"}`;
}

// "Claude Code can change tasks in Bake sale until 11:42".
export function answeredWords(store: Store, agent: string, asked: AccessRequest[], answer: AccessAnswer, until: string | null, items: AccessEvent[] = []) {
  const [first] = asked, n = asked.length;
  if (answer === "delete") return `Deleted ${eventCount(items.length)}`;
  if (answer === "keep") { const all = first!.items!.length; return all === 1 ? "Kept the event" : `Kept ${all === 2 ? "both" : `all ${all}`} events`; }
  if (n > 1) return answer === "no" ? `${agent} won’t ask for these again` : answer === "hour" ? `Allowed ${n} until ${store.clock(until!)}` : `Always allowed ${n}`;
  const what = wish(first!);
  return answer === "no" ? `${agent} can’t ${what} and won’t ask again` : answer === "hour" ? `${agent} can ${what} until ${store.clock(until!)}` : `${agent} can always ${what}`;
}
export const answerWords = (store: Store, { answer, until }: Pick<AccessAnswered, "answer" | "until">) =>
  (answer === "no" ? "Not allowed" : answer === "hour" ? `Allowed for 1 hour, until ${store.clock(until!)}` : "Always allowed");

export const dayWords = (store: Store, at: string) => fmtDayLabel(localDay(dayOf(new Date(at), store.timezone)), todayOf(store));

// Answers what the card showed. Throws with the server's words when it changed since.
export async function answerAccess(store: Store, requests: AccessRequest[], answer: AccessAnswer, items: string[] = []) {
  const rows = requests.map((r) => ({ id: r.id, version: r.version, said: r.project?.name ?? null }));
  try {
    const sent = await store.api.post<{ key: string; until: string | null }>("/agent_access/answer", { rows, answer, items, key: crypto.randomUUID() });
    const gone = new Set(requests.map((r) => r.id));
    change((all) => ({
      ...all, access: all.access.flatMap((need): AccessNeed[] => {
        const left = need.access.requests.filter((r) => !gone.has(r.id));
        return left.length ? [{ ...need, access: { ...need.access, requests: left } }] : [];
      })
    }));
    return sent;
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) void refreshNeeds(store);
    throw e;
  }
}

export async function undoAccess(store: Store, key: string) {
  await store.api.post("/agent_access/undo", { key });
  await refreshNeeds(store);
}

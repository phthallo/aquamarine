import type { ReferenceEntry, ReferenceMatch } from "./extensions/host";
import type { Api } from "./api";
import type { AskedNote } from "./device_asks";
import { fetchAgents } from "./agents";
import { blocks, plain } from "./editor/marks";
import { CORE, CORE_CLAIMS } from "./link_search";
import { isLocal, type Store } from "./store";
import { notesSealed } from "./suggest_setting";
import type { AiRun } from "./types";

// "@" followed by an agent's name in a note: the line before it becomes a
// task assigned to that agent, and the note links the task.
export const AGENT_CLAIM: ReferenceEntry = {
  prefix: "", keyword: "agent", icon: "bot", collection: "agent", title: "title", subtitle: null, view: "", extensionId: CORE, extensionName: "Agents"
};
const TASK_CLAIM = CORE_CLAIMS.find((c) => c.keyword === "task")!;

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

// The workspace's agents whose name starts with `query`, or has a word that does.
export function agentMatches(store: Pick<Store, "agents">, query: string): ReferenceMatch[] {
  const q = fold(query.trim());
  return store.agents
    .filter((a) => !q || fold(a.name).split(/\s+/).some((w) => w.startsWith(q)) || fold(a.name).startsWith(q))
    .map((a) => ({ id: a.user_id, title: a.name, subtitle: "Agent" }));
}

// The task the line before "@" asks for: its title, and how many characters
// before the "@" it takes, after any list marker or checkbox.
export function agentTask(before: string, agent: string): { title: string; taken: number } {
  const marker = /^\s*(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?/.exec(before)![0];
  const text = before.slice(marker.length);
  // The rich editor reads a link or other inline node as U+FFFC.
  const title = text.replace(/\uFFFC/g, "").replace(/\s+/g, " ").trim();
  return { title: title || `Task for ${agent}`, taken: text.length };
}

// Makes the task for `agent` and answers the reference the note keeps for it,
// once the server has the task. Offline the task stays queued and the note
// is left as typed.
export async function assignToAgent(store: Store, agent: ReferenceMatch, title: string, pageId: string | null): Promise<{ claim: ReferenceEntry; match: ReferenceMatch } | null> {
  const task = await store.createTask({ title, assignee_id: agent.id, ...(pageId && { page_id: pageId }) });
  await store.flush();
  const id = store.serverId(task.id);
  return isLocal(id) ? null : { claim: TASK_CLAIM, match: { id: `task-${id}`, title, subtitle: null } };
}

// Ask in place (G38): "@" typed over a selection asks one of the member's
// agents about it. Only agents with instructions of their own are offered.
export async function askableAgents(api: Api): Promise<ReferenceMatch[]> {
  return (await fetchAgents(api)).filter((a) => a.askable).map((a) => ({ id: a.id, title: a.name, subtitle: null }));
}

// The same for the note's menu, which every note that opens has.
const AGENTS_KEPT_MS = 60_000;
let kept: { of: string; at: number; agents: Promise<ReferenceMatch[]> } | null = null;
export function editingAgents(store: Store): Promise<ReferenceMatch[]> {
  const of = `${store.server}|${store.accountId}|${store.personId()}`;
  if (kept?.of !== of || Date.now() - kept.at > AGENTS_KEPT_MS) {
    const mine = kept = { of, at: Date.now(), agents: askableAgents(store.api) };
    mine.agents.catch(() => { if (kept === mine) kept = null; });
  }
  return kept.agents;
}

// The note's blocks the selected text spans, counted as the server and the
// change marks count them (editor/marks.ts `blocks`). The text may be shown
// text (rich editor) or Markdown (source editor).
export function selectedBlocks(body: string, text: string): { from: number; to: number } | null {
  const shown = blocks(body).map(plain);
  const lines = text.split("\n").map(plain).filter(Boolean);
  if (!lines.length) return null;
  const find = (line: string, start: number) => shown.findIndex((s, i) => i >= start && s.includes(line));
  const from = find(lines[0], 0);
  if (from < 0) return null;
  const to = find(lines[lines.length - 1], from);
  return { from, to: to < 0 ? from : to };
}

const ASK_POLL_MS = 1500;
const ASK_WAIT_MS = 180_000;

// Starts the agent on the blocks and waits for its run to end. Its changes
// then wait in the note's margin. Null when the run outlasts the wait. This
// app runs it itself where notes are end-to-end encrypted.
export async function askInPlace(store: Store, agentId: string, note: AskedNote, range: { from: number; to: number }, ask: string): Promise<AiRun | null> {
  const { api } = store;
  if (await notesSealed(store)) return (await import("./device_asks")).askOnDevice(store, agentId, note, range, ask.trim());
  const started = await api.post<{ run_id: string }>(`/agents/${agentId}/asks`, {
    page_id: note.id, block_from: range.from, block_to: range.to, ...(ask.trim() && { ask: ask.trim() })
  });
  const until = Date.now() + ASK_WAIT_MS;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, ASK_POLL_MS));
    const run = await api.aiRunStatus(started.run_id).catch(() => null);
    if (run && run.status !== "running") return run;
  }
  return null;
}

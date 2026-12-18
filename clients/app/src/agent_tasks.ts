import type { ReferenceEntry, ReferenceMatch } from "./extensions/host";
import { CORE, CORE_CLAIMS } from "./links";
import { isLocal, type Store } from "./store";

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

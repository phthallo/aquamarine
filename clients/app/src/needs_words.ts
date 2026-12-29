// Needs you's count in words, for the tooltip on its dots, their accessible
// names and the line at the top of Needs you, so all of them agree.
import type { Store } from "./store";
import { cappedWorkflows, needsCount, ownerOf, pausedWorkflows, proposalSets } from "./needs";
import { followUps, stuckTasks } from "./task_agents";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// "6 waiting from 3 agents", or "6 waiting" when something waits that no
// agent sent (a question, an offer, a workflow's change); "" for none.
export function needsWords(store: Store, total = needsCount(store)): string {
  if (!total) return "";
  const from = [
    ...proposalSets(store).map(([first]) => ownerOf(first)),
    ...[...stuckTasks(store), ...followUps(store), ...pausedWorkflows(store), ...cappedWorkflows(store)].map((item) => item.agent)
  ].flatMap((agent) => (agent && !("workflow" in agent) ? [agent.id] : []));
  const agents = new Set(from).size;
  return agents && from.length === total ? `${total} waiting from ${plural(agents, "agent", "agents")}` : `${total} waiting`;
}

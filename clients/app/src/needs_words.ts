// Needs you's count in words, for the tooltip on its dots, their accessible
// names and the line at the top of Needs you, so all of them agree.
import type { Store } from "./store";
import { agentGroups, cappedWorkflows, needsCount, pausedWorkflows, proposalSets } from "./needs";
import { followUps, stuckTasks } from "./task_agents";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// "6 waiting from 3 agents", or "6 waiting" when something waits that no
// agent sent (a question, an offer, a workflow's change); "" for none.
export function needsWords(store: Store): string {
  const total = needsCount(store);
  if (!total) return "";
  const groups = agentGroups({ sets: proposalSets(store), stuck: stuckTasks(store), followUps: followUps(store), paused: pausedWorkflows(store), capped: cappedWorkflows(store) });
  const agents = groups.filter((g) => g.agent && !g.agent.workflow);
  const fromAgents = agents.reduce((n, g) => n + g.sets.length + g.stuck.length + g.followUps.length + g.paused.length + g.capped.length, 0);
  return agents.length && fromAgents === total ? `${total} waiting from ${plural(agents.length, "agent", "agents")}` : `${total} waiting`;
}

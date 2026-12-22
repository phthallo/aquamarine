// The member's agents as `GET /agents` answers them (routes/agents.rs), and
// the words the Agents screen shows for them.
import type { Api } from "./api";
import type { Level } from "./workflow_levels";

export interface AgentWeek {
  done: number;
  undone: number;
  waiting: number;
  dismissed: number;
  // Percent of decided changes kept, or null with none decided.
  kept: number | null;
  input_tokens: number;
  output_tokens: number;
}

export interface Agent {
  id: string;
  name: string;
  model: string | null;
  memory_page_id: string | null;
  runs_on: ("server" | "device")[];
  workflows: { id: string; name: string; level: Level }[];
  // Has instructions of its own, so "@" over a selection offers it (G38).
  askable?: boolean | undefined;
  week: AgentWeek;
  // From the standing agent it was installed from, when there is one.
  slug?: string | null | undefined;
  kind?: string | null | undefined;
  description?: string | null | undefined;
}

// The one level its running workflows share: Off when none runs, null when
// they differ.
export function levelOf(agent: Agent): Level | null {
  const on = new Set(agent.workflows.map((w) => w.level).filter((l) => l !== "off"));
  return on.size > 1 ? null : [...on][0] ?? "off";
}

// Below this share kept, a row offers a lower level.
export const LOW_KEPT = 50;
// Fewer decided changes than this say too little to offer one.
const LOW_KEPT_MIN_DECIDED = 4;
// More agents than this are grouped by kind.
export const GROUP_OVER = 8;
// `MAX_AGENTS` in members.rs, compared with `workspaceCount`: every
// member's agents, where `agents` is only this member's.
export const AGENT_LIMIT = 10;

export async function fetchAgentList(api: Api): Promise<{ agents: Agent[]; workspaceCount: number }> {
  const all: Agent[] = [];
  let workspaceCount = 0;
  let after: string | null = null;
  do {
    const page: { agents: Agent[]; next: string | null; workspace_count: number } = await api.send("GET", "/agents", { query: after ? { after } : {} });
    all.push(...page.agents);
    workspaceCount = page.workspace_count;
    after = page.next;
  } while (after);
  return { agents: all, workspaceCount };
}

export async function fetchAgents(api: Api): Promise<Agent[]> {
  return (await fetchAgentList(api)).agents;
}

export function lowKept(week: AgentWeek) {
  return week.kept !== null && week.kept < LOW_KEPT && week.done + week.dismissed >= LOW_KEPT_MIN_DECIDED;
}

// "Server", "Your devices" or "Server and your devices", for where its
// enabled workflows run.
export function placeText(agent: Agent) {
  const text = agent.runs_on.map((p) => (p === "server" ? "server" : "your devices")).join(" and ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// "41 done · 3 waiting", or "Nothing yet" for a quiet week.
export function weekText(week: AgentWeek) {
  const parts = [week.done && `${week.done.toLocaleString()} done`, week.waiting && `${week.waiting.toLocaleString()} waiting`].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Nothing this week";
}

// "12.4k tokens", or "12.4k tokens, about 0.08" from the member's prices
// per million tokens (`ai_price_input`, `ai_price_output`).
export function costText(week: AgentWeek, prices: Record<string, unknown>) {
  const total = week.input_tokens + week.output_tokens;
  if (!total) return "No tokens";
  const tokens = total >= 1000 ? `${(total / 1000).toFixed(1)}k tokens` : `${total} tokens`;
  const price = (key: string) => Number.parseFloat(String(prices[key] ?? ""));
  const [pi, po] = [price("ai_price_input"), price("ai_price_output")];
  if (!Number.isFinite(pi) && !Number.isFinite(po)) return tokens;
  const cost = ((Number.isFinite(pi) ? pi * week.input_tokens : 0) + (Number.isFinite(po) ? po * week.output_tokens : 0)) / 1e6;
  return `${tokens}, about ${cost < 0.01 ? "<0.01" : cost.toFixed(2)}`;
}

// Agents grouped by kind when there are many, else one unnamed group.
export function groups(agents: Agent[]): [string | null, Agent[]][] {
  if (agents.length <= GROUP_OVER) return [[null, agents]];
  const by = new Map<string, Agent[]>();
  for (const a of agents) {
    const kind = a.kind ? a.kind.charAt(0).toUpperCase() + a.kind.slice(1) : "Other";
    by.set(kind, [...(by.get(kind) ?? []), a]);
  }
  return [...by].sort(([a], [b]) => Number(a === "Other") - Number(b === "Other") || a.localeCompare(b));
}

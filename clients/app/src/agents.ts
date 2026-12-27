// The member's agents as `GET /agents` answers them (routes/agents.rs), and
// the words "Workflows and agents" shows for them.
import type { Api } from "./api";
import type { Level } from "./workflow_levels";

export interface AgentWeek {
  done: number;
  undone: number;
  waiting: number;
  dismissed: number;
  // Percent of decided changes kept, or null with none decided.
  kept: number | null;
  // Input and output, cached input at its price.
  counted_tokens: number;
  output_tokens: number;
  // Some model call came back without token counts, so both are too low.
  unreported?: boolean;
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

// Below this share kept, a workflow's row offers a lower level.
const LOW_KEPT = 50;
// Fewer decided changes than this say too little to offer one.
const LOW_KEPT_MIN_DECIDED = 4;
// `MAX_AGENTS` in members.rs, compared with `workspaceCount`: every
// member's agents, where `agents` is only this member's.
export const AGENT_LIMIT = 10;

export interface AgentList {
  agents: Agent[];
  workspaceCount: number;
  // The note of the latest weekly report, once there is one.
  weeklyReport: string | null;
}

export async function fetchAgentList(api: Api): Promise<AgentList> {
  const list: AgentList = { agents: [], workspaceCount: 0, weeklyReport: null };
  let after: string | null = null;
  do {
    const page: { agents: Agent[]; next: string | null; workspace_count: number; weekly_report_page_id?: string | null } = await api.send("GET", "/agents", { query: after ? { after } : {} });
    list.agents.push(...page.agents);
    list.workspaceCount = page.workspace_count;
    list.weeklyReport = page.weekly_report_page_id ?? null;
    after = page.next;
  } while (after);
  return list;
}

export async function fetchAgents(api: Api): Promise<Agent[]> {
  return (await fetchAgentList(api)).agents;
}

export function lowKept(week: Pick<AgentWeek, "done" | "dismissed" | "kept">) {
  return week.kept !== null && week.kept < LOW_KEPT && week.done + week.dismissed >= LOW_KEPT_MIN_DECIDED;
}

// "41 done, 98% kept, 1 undone, 3 waiting", or "Nothing this week".
export function weekText(week: AgentWeek) {
  const parts = [
    week.done && `${week.done.toLocaleString()} done`,
    week.kept !== null && `${week.kept}% kept`,
    week.undone && `${week.undone.toLocaleString()} undone`,
    week.waiting && `${week.waiting.toLocaleString()} waiting`,
    week.dismissed && `${week.dismissed.toLocaleString()} dismissed`
  ].filter(Boolean);
  return parts.join(", ") || "Nothing this week";
}

// "12.4k tokens", or "12.4k tokens, about 0.08".
export function costText(week: Pick<AgentWeek, "counted_tokens" | "output_tokens" | "unreported">, prices: Record<string, unknown>) {
  const total = week.counted_tokens;
  if (!total) return week.unreported ? "Tokens not reported" : "No tokens";
  const tokens = total >= 1000 ? `${(total / 1000).toFixed(1)}k tokens` : `${total} tokens`;
  return tokens + (week.unreported ? NOT_ALL_REPORTED : aboutCost(total, week.output_tokens, prices));
}

// Follows a token count that is too low, in place of its cost.
export const NOT_ALL_REPORTED = ", not all reported";

// ", about 0.08" from the member's prices per million tokens
// (`ai_price_input`, `ai_price_output`), or "" with neither set. What is
// counted and is not output is input.
export function aboutCost(counted: number, output: number, prices: Record<string, unknown>) {
  const price = (key: string) => Number.parseFloat(String(prices[key] ?? ""));
  const [pi, po] = [price("ai_price_input"), price("ai_price_output")];
  if (!Number.isFinite(pi) && !Number.isFinite(po)) return "";
  const cost = ((Number.isFinite(pi) ? pi * (counted - output) : 0) + (Number.isFinite(po) ? po * output : 0)) / 1e6;
  return `, about ${cost < 0.01 ? "<0.01" : cost.toFixed(2)}`;
}

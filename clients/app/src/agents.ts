// The member's agents as `GET /agents` answers them (routes/agents.rs), and
// the words the Agents screen shows for them.
import type { Api } from "./api";
import { fmtDayMonth, localDay, parseTime } from "./format";
import { dayOf } from "./zone";

export type Tier = "off" | "suggest" | "ask" | "auto";

export const TIERS: [Tier, string][] = [["off", "Off"], ["suggest", "Suggest"], ["ask", "Ask"], ["auto", "Auto"]];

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
  // Null when its workflows disagree: some save without asking, some don't.
  tier: Tier | null;
  // When it went to Auto; null on any other tier.
  auto_since?: string | null | undefined;
  runs_on: ("server" | "device")[];
  workflows: { id: string; name: string; enabled: boolean }[];
  // Has instructions of its own, so "@" over a selection offers it (G38).
  askable?: boolean | undefined;
  week: AgentWeek;
  // From the standing agent it was installed from, when there is one.
  slug?: string | null | undefined;
  kind?: string | null | undefined;
  description?: string | null | undefined;
}

// What `PUT /agents/:id/tiers` held before, to put back on Undo.
export interface TierBefore {
  tier: Tier | null;
  workflows: { id: string; enabled: boolean; saves: boolean }[];
  auto_since?: string | null;
}

// "Auto since 21 Dec", in the workspace's date format and zone.
export function autoSinceText(agent: Agent, tz?: string) {
  const at = agent.tier === "auto" ? parseTime(agent.auto_since) : null;
  return at ? `Auto since ${fmtDayMonth(localDay(dayOf(at, tz)))}` : null;
}

// Below this share kept, a row offers a lower tier.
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

export function setTier(api: Api, id: string, tier: Tier): Promise<Agent & { before: TierBefore }> {
  return api.send("PUT", `/agents/${encodeURIComponent(id)}/tiers`, { body: { tier } });
}

export function restoreTier(api: Api, id: string, before: TierBefore): Promise<Agent & { before: TierBefore }> {
  return api.send("PUT", `/agents/${encodeURIComponent(id)}/tiers`, { body: { restore: before } });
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

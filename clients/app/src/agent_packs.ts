// Standing agents (community/agents): the packs built into the app, and
// installing one as an agent user with its workflows, on its pack's tier.
import type { Api } from "./api";
import type { Members } from "./types";
import { importFile } from "./workflow_export";
import type { Level } from "./workflow_levels";
import index from "../../../community/agents/index.json";

export interface AgentPack {
  slug: string;
  name: string;
  kind: string;
  description: string;
  // The level its workflows start on.
  tier: Level;
  workflows: Record<string, unknown>[];
}

const files = import.meta.glob<AgentPack>("../../../community/agents/*/*.json", { eager: true, import: "default" });

// Every pack the index lists, in its order.
export const PACKS: AgentPack[] = (index as { path: string }[])
  .map((line) => files[`../../../community/agents/${line.path}`])
  .filter((pack): pack is AgentPack => !!pack);

// The workflows a pack adds, read as a workflow file is (W8).
export function packWorkflows(pack: AgentPack) {
  return importFile(JSON.stringify({ workflows: pack.workflows }));
}

// Adds a pack's agent, or only its workflows to the member's agent `agent`
// that lost them. Another device may have added it a moment ago, which the
// server refuses here: that agent counts.
export async function ensurePack(api: Api, slug: string, agent: string | null) {
  const pack = PACKS.find((p) => p.slug === slug)!;
  if (agent) {
    for (const w of packWorkflows(pack)) await api.createWorkflow({ ...w, agent_id: agent, level: pack.tier });
    return;
  }
  try {
    await installPack(api, pack);
  } catch (e) {
    const { fetchAgents } = await import("./agents");
    if (!(await fetchAgents(api)).some((a) => a.slug === slug)) throw e;
  }
}

// Adds the agent, then its workflows on the pack's tier
// (community/agents/README.md). A step that fails removes the agent, and
// with it the workflows already added.
export async function installPack(api: Api, pack: AgentPack): Promise<string> {
  const workflows = packWorkflows(pack);
  const members: Members = await api.createAgent({ name: pack.name, slug: pack.slug });
  // The list is oldest first, so the last of that name is the one just added.
  const id = [...(members.agents ?? [])].reverse().find((a) => a.yours && a.name === pack.name)?.user_id;
  if (!id) throw new Error(`${pack.name} wasn't added.`);
  try {
    for (const w of workflows) await api.createWorkflow({ ...w, agent_id: id, level: pack.tier });
  } catch (e) {
    await api.deleteAgent(id).catch(() => {});
    throw e;
  }
  return id;
}

// Standing agents (community/agents): the packs built into the app, and
// installing one as an agent user with its workflows, on its pack's tier.
import type { Api } from "./api";
import type { Members } from "./types";
import { importFile } from "./workflow_export";
import { setTier, type Tier } from "./agents";
import index from "../../../community/agents/index.json";

export interface AgentPack {
  slug: string;
  name: string;
  kind: string;
  description: string;
  tier: Tier;
  workflows: Record<string, unknown>[];
}

const files = import.meta.glob<AgentPack>("../../../community/agents/*/*.json", { eager: true, import: "default" });

// Every pack the index lists, in its order.
export const PACKS: AgentPack[] = (index as { path: string }[])
  .map((line) => files[`../../../community/agents/${line.path}`])
  .filter((pack): pack is AgentPack => !!pack);

// The workflows a pack adds, read as a workflow file is (W8): paused and
// asking first until its tier is set.
export function packWorkflows(pack: AgentPack) {
  return importFile(JSON.stringify({ workflows: pack.workflows }));
}

// Adds the agent, then its workflows, then sets the pack's tier, which turns
// the workflows on (community/agents/README.md). A step that fails removes
// the agent, and with it the workflows already added.
export async function installPack(api: Api, pack: AgentPack): Promise<string> {
  const workflows = packWorkflows(pack);
  const members: Members = await api.createAgent({ name: pack.name, slug: pack.slug });
  // The list is oldest first, so the last of that name is the one just added.
  const id = [...(members.agents ?? [])].reverse().find((a) => a.yours && a.name === pack.name)?.user_id;
  if (!id) throw new Error(`${pack.name} wasn't added.`);
  try {
    for (const w of workflows) await api.createWorkflow({ ...w, agent_id: id });
    await setTier(api, id, pack.tier);
  } catch (e) {
    await api.deleteAgent(id).catch(() => {});
    throw e;
  }
  return id;
}

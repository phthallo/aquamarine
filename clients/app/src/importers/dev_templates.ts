// The Dev agents' note templates (community/agents/dev), offered in the
// template picker while the member has one of those agents. Headings only.
import index from "../../../../community/agents/index.json";
import { fetchAgents } from "../agents";
import type { Store } from "../store";

export interface DevTemplate { title: string; body: string }

const headings = (...names: string[]) => names.map((name) => `## ${name}\n`).join("\n");

const DEV_TEMPLATES: DevTemplate[] = [
  { title: "Decision record", body: headings("Context", "Options", "Decision", "Consequences") },
  { title: "Incident", body: headings("Impact", "Timeline", "Fix", "Follow-up") },
  { title: "Postmortem", body: headings("Summary", "Impact", "Timeline", "Causes", "Actions") }
];

const SLUGS = index.filter((agent) => agent.path.startsWith("dev/")).map((agent) => agent.slug);

// Those the member has no template of their own for. None offline.
export async function devTemplates(store: Store): Promise<DevTemplate[]> {
  const agents = await fetchAgents(store.api).catch(() => []);
  if (!agents.some((agent) => agent.slug && SLUGS.includes(agent.slug))) return [];
  const own = store.templates.map((t) => t.title?.toLowerCase());
  return DEV_TEMPLATES.filter((t) => !own.includes(t.title.toLowerCase()));
}

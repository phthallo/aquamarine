// The note a member chose as "Agent instructions"
// (crates/aquamarine-server/src/routes/agent_note.rs).
import type { Store } from "./store";

export const AGENT_NOTE = "agent_instructions_note";

// Whether `pageId` instructs the member's agents: the app's own AI and
// extensions leave its text to the person.
export function instructsAgents(store: Store, pageId: string | null | undefined): boolean {
  return !!pageId && store.preferences[AGENT_NOTE] === store.serverId(pageId);
}

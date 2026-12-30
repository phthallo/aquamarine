import { MemberPicker } from "~/ui/member-picker";
import type { Orchestrator, OutsideAgent } from "../channels";

// An agent is one app of one member.
export const agentKey = (user: string, client: string) => `${user}/${client}`;

export const signedOut = (agent: Orchestrator["agent"]) => (agent && !agent.signed_in ? `${agent.name} is signed out` : null);

// Picks an orchestrator among `agents`, the member's own, or none. One that shows
// but isn't among them is another member's, or signed out.
export function OrchestratorPicker(props: { id: string; label: string; agents: OutsideAgent[]; agent: Orchestrator["agent"]; me: string | undefined; onChoose: (agent: OutsideAgent | null) => void }) {
  const chosen = () => (props.agent ? agentKey(props.agent.user_id, props.agent.client) : "");
  const choices = () => {
    const own = props.agents.map((a) => ({ user_id: agentKey(a.user_id, a.client), name: a.name }));
    const now = props.agent;
    if (!now || own.some((a) => a.user_id === chosen())) return own;
    return [...own, { user_id: chosen(), name: now.user_id === props.me ? now.name : `${now.name} for ${now.member}`, disabled: true }];
  };
  return <MemberPicker id={props.id} label={props.label} none="None" members={choices()} value={chosen()}
    onChange={(to) => { if (to !== chosen()) props.onChoose(props.agents.find((a) => agentKey(a.user_id, a.client) === to) ?? null); }} />;
}

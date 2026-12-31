import { MemberPicker } from "~/ui/member-picker";
import type { Orchestrator, OutsideAgent } from "../channels";

// An agent is one app of one member, or a member's own.
export const agentKey = (user: string, client: string) => `${user}/${client}`;
// The member whose agent it is.
export const ownerOf = (agent: OutsideAgent) => agent.member_id ?? agent.user_id;

// What keeps an own agent from working in channels, as the server says it.
const HELD: Record<string, string> = {
  asks: "Asks first", off: "Off", paused: "Background work is paused", ai_off: "Use AI is off", no_model: "No AI model",
  capped: "Reached 24 runs in 24 hours", runs: "Today’s runs are used up", tokens: "This month’s tokens are used up"
};
export const heldText = (why: string | null | undefined) => (why ? HELD[why] ?? null : null);

// That the chosen agent is gone: an own one that was deleted, or an app without a sign-in.
export function goneText(agent: Orchestrator["agent"]) {
  if (!agent || agent.signed_in) return null;
  if (agent.member_id) return agent.why === "deleted" ? `${agent.name} was deleted` : null;
  return `${agent.name} is signed out`;
}

// Picks an orchestrator among `agents`, the member's own, or none. One that shows
// but isn't among them is another member's, signed out or deleted.
export function OrchestratorPicker(props: { id: string; label: string; agents: OutsideAgent[]; agent: Orchestrator["agent"]; me: string | undefined; onChoose: (agent: OutsideAgent | null) => void }) {
  const chosen = () => (props.agent ? agentKey(props.agent.user_id, props.agent.client) : "");
  const choices = () => {
    const own = props.agents.map((a) => ({ user_id: agentKey(a.user_id, a.client), name: a.name, disabled: !!a.why, note: heldText(a.why) }));
    const now = props.agent;
    if (!now || own.some((a) => a.user_id === chosen())) return own;
    return [...own, { user_id: chosen(), name: ownerOf(now) === props.me ? now.name : `${now.name} for ${now.member}`, disabled: true }];
  };
  return <MemberPicker id={props.id} label={props.label} none="None" members={choices()} value={chosen()}
    onChange={(to) => { if (to !== chosen()) props.onChoose(props.agents.find((a) => agentKey(a.user_id, a.client) === to) ?? null); }} />;
}

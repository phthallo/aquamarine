import { createEffect, createResource, createSignal, For, onCleanup, Show } from "solid-js";
import type { Store } from "../../store";
import type { KeptEdits } from "../../kept_edits";
import type { Agent, AiProvider, Members } from "../../types";
import { Button } from "~/ui/button";
import { attempt, errorText, holdDelete } from "../../notify";
import { goneText, heldText, OrchestratorPicker } from "../orchestrator_picker";
import type { OutsideAgent, OwnOrchestrators } from "../../channels";
import { useStore } from "../../solid";
import { AddForm, Field, FormActions, MoreMenu, Row } from "./row";

const NAME_LIMIT = 40;
const INSTRUCTIONS_LIMIT = 4000;

// An agent's name, model and instructions. `agent` null makes a new one.
// The form is filled once, so the caller keys it by the agent. `unsaved` gets
// the check for edits that a close would lose. With `kept`, edits outlast the
// screen, under the agent's id or "new"; the caller drops them when it closes the form.
export type AgentEdits = Record<"from" | "now", { name: string; provider: string; instructions: string }>;
export function AgentForm(props: { store: Store; agent: Agent | null; providers: Pick<AiProvider, "id" | "name">[]; unsaved?: (check: () => boolean) => void; kept?: KeptEdits<AgentEdits>; onSaved: (list: Members) => void; onCancel: () => void }) {
  const record = props.agent?.user_id ?? "new";
  const from = { name: props.agent?.name ?? "", provider: props.agent?.provider_id ?? "", instructions: props.agent?.instructions ?? "" };
  const back = props.kept?.get(record);
  // Only what the member changed goes back over an agent that changed since.
  const first = (field: keyof typeof from) => (back && back.from[field] !== back.now[field] ? back.now[field] : from[field]);
  const [name, setName] = createSignal(first("name"));
  const [provider, setProvider] = createSignal(first("provider"));
  const [instructions, setInstructions] = createSignal(first("instructions"));
  const [problem, setProblem] = createSignal<string | null>(null);
  const now = () => ({ name: name(), provider: provider(), instructions: instructions() });
  const unsaved = () => JSON.stringify(now()) !== JSON.stringify(from);
  props.unsaved?.(unsaved);
  createEffect(() => props.kept?.set(record, unsaved() ? { from, now: now() } : null));

  async function save(e: SubmitEvent) {
    e.preventDefault();
    const api = props.store.api;
    const attrs = { name: name().trim(), instructions: instructions().trim() || null, provider_id: provider() || null };
    try {
      props.onSaved(props.agent ? await api.updateAgent(props.agent.user_id, attrs) : await api.createAgent(attrs));
    } catch (err) {
      setProblem(errorText(err));
    }
  }

  return (
    <form class="row block ai-form" onSubmit={save} noValidate>
      <div class="ai-fields">
        <Field label="Name">
          <input type="text" required maxLength={NAME_LIMIT} placeholder="Scout" value={name()} onInput={(e) => setName(e.currentTarget.value)} />
        </Field>
        <Field label="Model">
          <select value={provider()} onChange={(e) => setProvider(e.currentTarget.value)}>
            <option value="">Your default model</option>
            <For each={props.providers}>{(p) => <option value={p.id} selected={p.id === provider()}>{p.name}</option>}</For>
          </select>
        </Field>
        <Field label="Instructions">
          <textarea class="instructions" rows={4} maxLength={INSTRUCTIONS_LIMIT} placeholder="Find flights under $300 and list them in the task's notes." value={instructions()} onInput={(e) => setInstructions(e.currentTarget.value)} />
        </Field>
      </div>
      <Show when={problem()}><p class="form-error" role="alert">{problem()}</p></Show>
      <FormActions submit={props.agent ? "Save" : "Add agent"} unsaved={props.kept && unsaved()} onCancel={props.onCancel} />
    </form>
  );
}

// A workspace's agents: a member makes one with a name, a model of their
// own and instructions, then assigns it tasks. Only its maker changes it;
// its maker or an admin removes it, with Undo.
export default function Agents(props: { store: Store; agents: Agent[]; manager: boolean; onList: (list: Members) => void }) {
  const api = () => props.store.api;
  const aiOn = () => !!props.store.me?.user.ai_enabled;
  const [settings] = createResource(aiOn, () => api().aiSettings().catch(() => null));
  const [hidden, setHidden] = createSignal<string[]>([]);
  const shown = () => props.agents.filter((a) => !hidden().includes(a.user_id));

  // The form adds an agent, or edits `editing` when set.
  const [open, setOpen] = createSignal(false);
  const [editing, setEditing] = createSignal<Agent | null>(null);

  function edit(a: Agent | null) {
    setEditing(a);
    setOpen(true);
  }

  // Held until the Undo window ends; leaving the screen sends it at once.
  const held = new Map<string, () => Promise<void>>();
  function remove(a: Agent) {
    const commit = holdDelete(`Deleted ${a.name}`, {
      hide: () => setHidden([...hidden(), a.user_id]),
      show: () => setHidden(hidden().filter((id) => id !== a.user_id)),
      commit: async () => {
        held.delete(a.user_id);
        if (await attempt(() => api().deleteAgent(a.user_id))) props.onList(await api().members());
        setHidden(hidden().filter((id) => id !== a.user_id));
      }
    });
    held.set(a.user_id, commit);
  }
  onCleanup(() => { for (const commit of [...held.values()]) void commit(); });

  // Null where there is none to choose: notes are encrypted, or an older server.
  const live = useStore(props.store);
  const [lead, { mutate }] = createResource(() => !live().pagesSealed, () => api().get<OwnOrchestrators>("/channels/orchestrator").catch(() => null));
  const choosable = () => {
    const now = live().pagesSealed ? null : lead();
    return now && (now.agents.length || now.agent) ? now : null;
  };
  // One after the other, so that the last choice is the one that stays.
  let saving: Promise<unknown> = Promise.resolve();
  let turn = 0;
  function choose(agent: OutsideAgent | null) {
    const mine = ++turn;
    const before = lead()!;
    mutate({ ...before, agent: agent && { ...agent, signed_in: true } });
    saving = saving.then(() => attempt(async () => {
      try {
        const now = await api().put<OwnOrchestrators>("/channels/orchestrator", { agent: agent && { user_id: agent.user_id, client: agent.client } });
        if (mine === turn) mutate(now);
      } catch (e) {
        if (mine === turn) mutate(await api().get<OwnOrchestrators>("/channels/orchestrator").catch(() => before));
        throw e;
      }
    }));
  }

  const hint = (a: Agent) => (a.yours ? a.instructions?.split("\n")[0] : `Made by ${a.owner_name}`);

  return (
    <Show when={props.agents.length || aiOn() || choosable()}>
      <div class="group agents">
        <h2>Agents</h2>
        <For each={shown()}>{(a) => (
          <Row label={a.name} hint={hint(a)} clamp>
            <div class="row">
              <Show when={a.yours} fallback={
                <Show when={props.manager}><Button size="sm" variant="outline" onClick={() => remove(a)}>Delete</Button></Show>
              }>
                <MoreMenu label={`${a.name} actions`} actions={[{ label: "Edit", run: () => edit(a) }, { label: "Delete", run: () => remove(a) }]} />
              </Show>
            </div>
          </Row>
        )}</For>
        <Show when={choosable()}>{(lead) => (
          <Row label="Default orchestrator" for="default-orchestrator" hint={goneText(lead().agent) ?? heldText(lead().agent?.why)}>
            <OrchestratorPicker id="default-orchestrator" label="Default orchestrator" agents={lead().agents} agent={lead().agent} me={live().me?.user.id} onChoose={choose} />
          </Row>
        )}</Show>
        <Show when={aiOn()}>
          <AddForm label="Add agent" open={open()} onOpen={() => edit(null)}>
            <Show when={editing()?.user_id ?? "new"} keyed>{(_edited) => (
              <AgentForm store={props.store} agent={editing()} providers={settings()?.providers ?? []}
                onSaved={(list) => { props.onList(list); setOpen(false); }} onCancel={() => setOpen(false)} />
            )}</Show>
          </AddForm>
        </Show>
      </div>
    </Show>
  );
}

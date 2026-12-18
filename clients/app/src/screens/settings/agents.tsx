import { createResource, createSignal, For, onCleanup, Show } from "solid-js";
import type { Store } from "../../store";
import type { Agent, Members } from "../../types";
import { Button } from "~/ui/button";
import { attempt, errorText, holdDelete } from "../../notify";
import { AddForm, Field, FormActions, MoreMenu, Row } from "./row";

const NAME_LIMIT = 40;
const INSTRUCTIONS_LIMIT = 4000;

// A workspace's agents: a member makes one with a name, a model of their
// own and instructions, then assigns it tasks. Only its maker changes it;
// its maker or an admin removes it, with Undo.
export default function Agents(props: { store: Store; agents: Agent[]; manager: boolean; onList: (list: Members) => void }) {
  const api = () => props.store.api;
  const aiOn = () => !!props.store.me?.user.ai_enabled;
  const [settings] = createResource(aiOn, () => api().aiSettings().catch(() => null));
  const providers = () => settings()?.providers ?? [];
  const [hidden, setHidden] = createSignal<string[]>([]);
  const shown = () => props.agents.filter((a) => !hidden().includes(a.user_id));

  // The form adds an agent, or edits `editing` when set.
  const [open, setOpen] = createSignal(false);
  const [editing, setEditing] = createSignal<Agent | null>(null);
  const [name, setName] = createSignal("");
  const [provider, setProvider] = createSignal("");
  const [instructions, setInstructions] = createSignal("");
  const [problem, setProblem] = createSignal<string | null>(null);

  function edit(a: Agent | null) {
    setEditing(a);
    setName(a?.name ?? "");
    setProvider(a?.provider_id ?? "");
    setInstructions(a?.instructions ?? "");
    setProblem(null);
    setOpen(true);
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    const attrs = { name: name().trim(), instructions: instructions().trim() || null, provider_id: provider() || null };
    try {
      const was = editing();
      props.onList(was ? await api().updateAgent(was.user_id, attrs) : await api().createAgent(attrs));
      setOpen(false);
    } catch (err) {
      setProblem(errorText(err));
    }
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

  const hint = (a: Agent) => (a.yours ? a.instructions?.split("\n")[0] : `Made by ${a.owner_name}`);

  return (
    <Show when={props.agents.length || aiOn()}>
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
        <Show when={aiOn()}>
          <AddForm label="Add agent" open={open()} onOpen={() => edit(null)}>
            <form class="row block ai-form" onSubmit={save} noValidate>
              <div class="ai-fields">
                <Field label="Name">
                  <input type="text" required maxLength={NAME_LIMIT} placeholder="Scout" value={name()} onInput={(e) => setName(e.currentTarget.value)} />
                </Field>
                <Field label="Model">
                  <select value={provider()} onChange={(e) => setProvider(e.currentTarget.value)}>
                    <option value="">Your default model</option>
                    <For each={providers()}>{(p) => <option value={p.id} selected={p.id === provider()}>{p.name}</option>}</For>
                  </select>
                </Field>
                <Field label="Instructions">
                  <textarea class="instructions" rows={4} maxLength={INSTRUCTIONS_LIMIT} placeholder="Find flights under $300 and list them in the task's notes." value={instructions()} onInput={(e) => setInstructions(e.currentTarget.value)} />
                </Field>
              </div>
              <Show when={problem()}><p class="form-error" role="alert">{problem()}</p></Show>
              <FormActions submit={editing() ? "Save" : "Add agent"} onCancel={() => setOpen(false)} />
            </form>
          </AddForm>
        </Show>
      </div>
    </Show>
  );
}

// The member's agents: a name with a model, instructions and memory that a
// workflow can run with. One opens beside the list.
import { batch, createEffect, createResource, createSignal, For, onCleanup, Show, untrack } from "solid-js";
import { ChevronRight } from "lucide-solid";
import type { Store } from "../../store";
import type { AiProvider, Members, Workflow } from "../../types";
import { useStore } from "../../solid";
import { attempt, holdDelete } from "../../notify";
import { costText, weekText, type Agent, type AgentList } from "../../agents";
import { levelName } from "../../workflow_levels";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import { LoadState } from "../load_state";
import { AgentForm, type AgentEdits } from "../settings/agents";
import { keptEdits } from "../../kept_edits";
import { MoreMenu, UNSAVED } from "../settings/row";
import { unsavedGuard } from "../confirm";
import { listed } from "../settings/workflow_blocks";
import { WorkflowSwitch } from "../settings/workflows";
import { Pane, Table, type Loaded } from "./shared";

export function AgentsTab(props: {
  store: Store; list: Loaded<AgentList>; workflows: Loaded<Workflow[]>; aiOff: boolean; providers: AiProvider[]; focus?: string | undefined; bindAdd: (add: () => void) => void;
  onWorkflow: (id: string) => void; onPage: (id: string) => void; onChanged: () => Promise<unknown>;
}) {
  const store = useStore(props.store);
  // The agents' own settings, which only the members' list has.
  const [members, { mutate: setMembers }] = createResource(() => props.store.api.members().catch(() => null));
  const [hidden, setHidden] = createSignal<ReadonlySet<string>>(new Set());
  const agents = () => (props.list.value()?.agents ?? []).filter((a) => !hidden().has(a.id));
  const [open, setOpen] = createSignal<string | null>(null);
  const [adding, setAdding] = createSignal(false);
  const chosen = () => agents().find((a) => a.id === open());
  const settingsOf = (id: string) => members()?.agents?.find((a) => a.user_id === id);
  let root!: HTMLDivElement;
  const rows = new Map<string, HTMLElement>();

  // Whether the open form holds an edit. The form gives the check.
  const [check, setCheck] = createSignal<() => boolean>(() => false);
  const unsaved = () => check()();
  const kept = keptEdits<AgentEdits>(props.store, "agent");
  const swap = (id: string | null, add: boolean, keep = false) => {
    if (!keep && (open() || adding())) kept.set(open() ?? "new", null);
    batch(() => { setCheck(() => () => false); setAdding(add); setOpen(id); });
  };
  const leave = (go: () => void) => void unsavedGuard(go, unsaved).dismiss();
  const show = (id: string) => {
    swap(id, false);
    requestAnimationFrame(() => document.getElementById("agent-pane-title")?.focus());
  };
  const openRow = (id: string) => { if (open() !== id) leave(() => show(id)); };
  const add = () => {
    if (!adding()) swap(null, true);
    requestAnimationFrame(() => root.querySelector<HTMLElement>(".workflow-pane input")?.focus());
  };
  props.bindAdd(() => (adding() ? add() : leave(add)));
  // `keep` leaves the form's edits for when it opens again.
  const close = (keep = false) => {
    const was = open();
    swap(null, false, keep);
    requestAnimationFrame(() => (rows.get(was ?? "")?.querySelector<HTMLElement>("button") ?? root.closest(".page")?.querySelector<HTMLElement>(".workflows-new"))?.focus());
  };
  let focused = false;
  createEffect(() => {
    if (focused || !props.focus || !agents().some((a) => a.id === props.focus)) return;
    focused = true;
    untrack(() => show(props.focus!));
  });
  // The form the member left with edits opens again, unless the address names an agent.
  let reopened = false;
  createEffect(() => {
    if (reopened || !props.list.value()) return;
    reopened = true;
    if (props.focus) return;
    untrack(() => {
      for (const id of kept.records()) {
        if (id === "new") return add();
        if (agents().some((a) => a.id === id)) return show(id);
        // Deleted since.
        kept.set(id, null);
      }
    });
  });

  async function saved(list: Members) {
    setMembers(list);
    await props.onChanged();
    close();
  }

  // Held until the Undo window ends; leaving the screen sends it at once.
  const held = new Map<string, () => Promise<void>>();
  function remove(a: Agent) {
    const names = a.workflows.map((w) => w.name);
    const gone = !names.length ? ""
      : names.length > 3 ? `. Its ${names.length} workflows go with it.`
      : `. ${listed(names)} ${names.length > 1 ? "go" : "goes"} with it.`;
    close();
    const without = () => new Set([...hidden()].filter((id) => id !== a.id));
    held.set(a.id, holdDelete(`Deleted ${a.name}${gone}`, {
      hide: () => setHidden(new Set([...hidden(), a.id])),
      show: () => setHidden(without()),
      commit: async () => {
        held.delete(a.id);
        if (await attempt(() => props.store.api.deleteAgent(a.id))) await props.onChanged();
        setHidden(without());
      }
    }));
  }
  onCleanup(() => { for (const commit of [...held.values()]) void commit(); });

  // An agent's workflow as the Workflows tab has it. A proposal is turned on by its review, not by a switch.
  const switched = (id: string) => props.workflows.value()?.find((w) => w.id === id && !w.proposed_by);
  const changed = (w: Workflow) => props.workflows.setValue((props.workflows.value() ?? []).map((x) => (x.id === w.id ? w : x)));

  const assigned = (id: string) => [...store().tasks.values()].filter((t) => t.assignee_id === id && t.status !== "done" && t.status !== "wont_do").length;

  return (
    <div class="workflows" ref={root}>
      <div class="workflows-list">
        <Show when={props.list.value()} fallback={<LoadState error={props.list.error()} retry={() => void props.list.load()} />}>
          <Show when={agents().length} fallback={<EmptyState size="line" title="No agents yet" />}>
            <Table label="Agents">
              <thead><tr><th scope="col">Name</th><th scope="col" class="workflows-with">Model</th><th scope="col" class="num workflows-last">Workflows</th></tr></thead>
              <tbody>
                <For each={agents().map((a) => a.id)}>{(id) => (
                  <Show when={agents().find((a) => a.id === id)}>{(a) => (
                    <tr ref={(el) => rows.set(id, el)} class="workflows-row" aria-current={open() === id ? "true" : undefined}
                      onClick={(e) => { if (!(e.target as Element).closest("button, a")) openRow(id); }}>
                      <td class="workflows-name">
                        <button type="button" class="gview-open" onClick={() => openRow(id)}>{a().name}</button>
                        <span class="hint workflows-under">{a().model ?? "Default model"}</span>
                        <Show when={open() === id ? unsaved() : kept.get(id)}><span class="hint workflows-attention">{UNSAVED}</span></Show>
                      </td>
                      <td class="workflows-with">{a().model ?? "Default model"}</td>
                      <td class="num workflows-last">{a().workflows.length}</td>
                    </tr>
                  )}</Show>
                )}</For>
              </tbody>
            </Table>
          </Show>
        </Show>
      </div>
      <Show when={adding()}>
        <Pane id="agent-pane-title" title="New agent" onBack={() => close(true)} onClose={() => leave(close)}>
          <AgentForm store={props.store} agent={null} providers={props.providers} kept={kept} unsaved={(edited) => setCheck(() => edited)} onSaved={(list) => void saved(list)} onCancel={() => leave(close)} />
        </Pane>
      </Show>
      <Show when={chosen()?.id} keyed>{(id) => (
        <Show when={chosen()}>{(a) => (
          <Pane id="agent-pane-title" title={a().name} record={id} onBack={() => close(true)} onClose={() => leave(close)} actions={<MoreMenu label={`${a().name} actions`} actions={[{ label: "Delete", run: () => remove(a()) }]} />}>
            <Show when={settingsOf(id)}>{(settings) => (
              <AgentForm store={props.store} agent={untrack(settings)} providers={props.providers} kept={kept} unsaved={(edited) => setCheck(() => edited)} onSaved={(list) => void saved(list)} onCancel={() => leave(close)} />
            )}</Show>
            <section class="workflows-facts" aria-label={`About ${a().name}`}>
              <Show when={a().workflows.length}>
                <h3>Workflows</h3>
                <For each={a().workflows}>{(w) => (
                  <div class="workflows-fact">
                    <Button variant="ghost" class="workflows-fact" onClick={() => props.onWorkflow(w.id)}><span>{w.name}</span><Show when={switched(w.id)?.level !== "off"}><span class="hint">{levelName(switched(w.id)?.level ?? w.level)}</span></Show><ChevronRight aria-hidden="true" /></Button>
                    <Show when={switched(w.id)}>{(full) => <WorkflowSwitch store={props.store} workflow={full()} aiOff={props.aiOff} saved={changed} />}</Show>
                  </div>
                )}</For>
              </Show>
              <h3>Details</h3>
              <Show when={a().memory_page_id}>{(page) => (
                <Button variant="ghost" class="workflows-fact" onClick={() => props.onPage(page())}><span>Memory note</span><ChevronRight aria-hidden="true" /></Button>
              )}</Show>
              <p class="workflows-fact"><span>Assigned tasks</span><span class="hint">{assigned(id).toLocaleString()}</span></p>
              <p class="workflows-fact"><span>This week</span><span class="hint">{weekText(a().week)}. {costText(a().week, store().preferences)}</span></p>
            </section>
          </Pane>
        )}</Show>
      )}</Show>
    </div>
  );
}

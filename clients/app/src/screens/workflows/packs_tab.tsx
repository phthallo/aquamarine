// The ready-made workflows of community/agents, by subject. Adding one makes
// its workflows and the agent they run with.
import { batch, createMemo, createSignal, For, Show } from "solid-js";
import type { Store } from "../../store";
import { attempt, errorText, notice } from "../../notify";
import { settingFirst } from "../../run_result";
import { installPack, PACKS, packWorkflows, type AgentPack } from "../../agent_packs";
import { AGENT_LIMIT, type AgentList } from "../../agents";
import { levelName } from "../../workflow_levels";
import { hostFor, inDemo } from "../../extensions/hosts";
import type { Workflow } from "../../types";
import meetings from "../../../../../community/meetings/manifest.json";
import { Button } from "~/ui/button";
import { NothingMatches } from "~/ui/empty-state";
import { choiceField, FilterRow } from "~/ui/filter-row";
import { capital, SearchBox, Table, usesModel, type Loaded } from "./shared";

// The workflow of Meetings, which is part of the app, runs with no agent.
const [ACTION_ITEMS] = meetings.workflows;
const MEETING_TASKS: AgentPack = { slug: ACTION_ITEMS!.id, name: ACTION_ITEMS!.name, kind: "tasks", description: "A task for each new action item in a meeting note", tier: "ask", workflows: [] };
const ALL = [...PACKS, MEETING_TASKS];

const KINDS = [...new Set(ALL.map((p) => p.kind))].sort();
const WITH = [["model", "Default model"], ["none", "No AI"]] as const;

export function PacksTab(props: { store: Store; list: Loaded<AgentList>; workflows: Loaded<Workflow[]>; onChanged: () => Promise<unknown> }) {
  const [q, setQ] = createSignal("");
  const [kind, setKind] = createSignal("");
  const [runsWith, setRunsWith] = createSignal("");
  const [busy, setBusy] = createSignal<string | null>(null);

  const added = (pack: AgentPack) => pack === MEETING_TASKS ? !!props.workflows.value()?.some((w) => w.extension?.id === meetings.id && w.extension.key === pack.slug) : !!props.list.value()?.agents.some((a) => a.slug === pack.slug);
  const full = () => (props.list.value()?.workspaceCount ?? 0) >= AGENT_LIMIT;
  const modelOf = createMemo(() => new Map(ALL.map((p) => [p.slug, p === MEETING_TASKS || packWorkflows(p).some(usesModel) ? "model" : "none"])));
  const shown = () => ALL.filter((p) =>
    (!q().trim() || `${p.name} ${p.description}`.toLowerCase().includes(q().trim().toLowerCase()))
    && (!kind() || p.kind === kind())
    && (!runsWith() || modelOf().get(p.slug) === runsWith()));

  async function add(pack: AgentPack) {
    setBusy(pack.slug);
    try {
      await attempt(async () => {
        try {
          if (pack === MEETING_TASKS) {
            const host = hostFor(props.store);
            await host?.ensureOfficial(meetings.id);
            await props.store.api.ensureWorkflow(meetings.id, pack.slug, host?.scopesOf(meetings.id) ?? []);
          } else await installPack(props.store.api, pack);
        } catch (e) {
          const page = settingFirst(errorText(e));
          if (!page) throw e;
          return notice({ kind: "failed", text: page.text, action: { label: page.label, run: () => { location.hash = page.href; } } });
        }
        await props.onChanged();
        notice({ text: `${pack.name} added, set to ${levelName(pack.tier)}` });
      });
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <FilterRow search={<SearchBox label="Search ready-made workflows" value={q()} onInput={setQ} />} onClear={() => batch(() => { setKind(""); setRunsWith(""); })} fields={[
        choiceField({ key: "subject", label: "Subject", any: "Any subject", options: KINDS.map((k) => [k, capital(k)] as const), value: kind(), pick: setKind }),
        choiceField({ key: "with", label: "Runs with", any: "Any", options: WITH, value: runsWith(), pick: setRunsWith })
      ]} />
      <Show when={full()}>
        <p id="packs-full" class="hint">{AGENT_LIMIT} agents is the most a workspace can have.{props.list.value()?.agents.length ? " Remove one to add another." : ""}</p>
      </Show>
      <Show when={shown().length} fallback={<NothingMatches words={q()} filters={!!(kind() || runsWith())} />}>
        <For each={KINDS.filter((k) => shown().some((p) => p.kind === k))}>{(k) => (
          <section class="workflows-group" aria-labelledby={`packs-${k}`}>
            <h2 id={`packs-${k}`}>{capital(k)}</h2>
            <Table labelledBy={`packs-${k}`}>
              <tbody>
                <For each={shown().filter((p) => p.kind === k)}>{(pack) => (
                  <tr>
                    <td class="workflows-name"><b>{pack.name}</b><span class="hint workflows-under">{pack.description}</span></td>
                    <td class="workflows-result" title={pack.description}><span>{pack.description}</span></td>
                    <Show when={!inDemo(props.store)}>
                      <td class="workflows-act">
                        <Show when={!added(pack)} fallback={<span class="hint">Added</span>}>
                          <Button variant="outline" size="sm" disabled={!props.list.value() || !props.workflows.value() || busy() !== null || (full() && pack !== MEETING_TASKS)} onClick={() => void add(pack)}
                            aria-label={`Add ${pack.name}`} aria-describedby={full() && pack !== MEETING_TASKS ? "packs-full" : undefined}>Add</Button>
                        </Show>
                      </td>
                    </Show>
                  </tr>
                )}</For>
              </tbody>
            </Table>
          </section>
        )}</For>
      </Show>
    </>
  );
}

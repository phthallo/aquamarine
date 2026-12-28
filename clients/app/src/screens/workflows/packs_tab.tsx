// The ready-made workflows of community/agents, by subject. Adding one makes
// its workflows and the agent they run with.
import { createMemo, createSignal, For, Show } from "solid-js";
import type { Store } from "../../store";
import { attempt, notice } from "../../notify";
import { installPack, PACKS, packWorkflows, type AgentPack } from "../../agent_packs";
import { AGENT_LIMIT, type AgentList } from "../../agents";
import { levelName } from "../../workflow_levels";
import { inDemo } from "../../extensions/hosts";
import { Button } from "~/ui/button";
import { NothingMatches } from "~/ui/empty-state";
import { capital, FilterMenu, SearchBox, Table, usesModel, type Loaded } from "./shared";

const KINDS = [...new Set(PACKS.map((p) => p.kind))].sort();
const WITH = [["model", "Default model"], ["none", "No AI"]] as const;

export function PacksTab(props: { store: Store; list: Loaded<AgentList>; onChanged: () => Promise<unknown> }) {
  const [q, setQ] = createSignal("");
  const [kind, setKind] = createSignal("");
  const [runsWith, setRunsWith] = createSignal("");
  const [busy, setBusy] = createSignal<string | null>(null);

  const added = (pack: AgentPack) => !!props.list.value()?.agents.some((a) => a.slug === pack.slug);
  const full = () => (props.list.value()?.workspaceCount ?? 0) >= AGENT_LIMIT;
  const modelOf = createMemo(() => new Map(PACKS.map((p) => [p.slug, packWorkflows(p).some(usesModel) ? "model" : "none"])));
  const shown = () => PACKS.filter((p) =>
    (!q().trim() || `${p.name} ${p.description}`.toLowerCase().includes(q().trim().toLowerCase()))
    && (!kind() || p.kind === kind())
    && (!runsWith() || modelOf().get(p.slug) === runsWith()));

  async function add(pack: AgentPack) {
    setBusy(pack.slug);
    try {
      await attempt(async () => {
        await installPack(props.store.api, pack);
        await props.onChanged();
        notice({ text: `${pack.name} added, set to ${levelName(pack.tier)}` });
      });
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <div class="workflows-filters">
        <SearchBox label="Search ready-made workflows" value={q()} onInput={setQ} />
        <FilterMenu label="Subject" all="Any subject" options={KINDS.map((k) => [k, capital(k)] as const)} value={kind()} onChange={setKind} />
        <FilterMenu label="Runs with" all="Any" options={WITH} value={runsWith()} onChange={setRunsWith} />
      </div>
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
                          <Button variant="outline" size="sm" disabled={!props.list.value() || busy() !== null || full()} onClick={() => void add(pack)}
                            aria-label={`Add ${pack.name}`} aria-describedby={full() ? "packs-full" : undefined}>Add</Button>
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

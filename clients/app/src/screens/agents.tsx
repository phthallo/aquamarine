// The Agents screen (G13): each of the member's agents with its tier, what
// it watches, where it runs and what it did this week, and one open in a
// sheet. The head holds the daily interruption budget and, once the server
// has it, Pause all. Loaded on first visit (routes.ts).
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import { attempt, notice, undoNote } from "../notify";
import { installPack, PACKS, type AgentPack } from "../agent_packs";
import { AGENT_LIMIT, autoSinceText, costText, fetchAgentList, groups, lowKept, placeText, restoreTier, setTier, TIERS, weekText, type Agent, type Tier } from "../agents";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import { Segmented } from "~/ui/segmented";
import { Sheet } from "~/ui/sheet";
import { Switch as Toggle, SwitchControl, SwitchThumb } from "~/ui/switch";
import { LoadState } from "./load_state";
import { FileText, Gauge, Plus } from "lucide-solid";
import { ownMenu } from "../menu_target";
import type { MenuEntry } from "../actions/action";

import "../styles/agents.css";

const BUDGET = "interruption_budget";
const PAUSED = "background_paused";
const BUDGET_MAX = 20;

export function Agents(props: { store: Store; nav: Nav }) {
  const store = useStore(props.store);
  const [agents, setAgents] = createSignal<Agent[] | null>(null);
  const [workspaceCount, setWorkspaceCount] = createSignal(0);
  const [error, setError] = createSignal<string | null>(null);
  const [open, setOpen] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal<string | null>(null);

  const load = async () => {
    setError(null);
    try {
      const listed = await fetchAgentList(props.store.api);
      setWorkspaceCount(listed.workspaceCount);
      setAgents(listed.agents);
    } catch (e) {
      setError((e as Error).message || "Agents didn't load.");
    }
  };
  // A workspace switch loads the list again; other store changes don't.
  const workspace = createMemo(() => store().generation);
  createEffect(on(workspace, () => { setOpen(null); void load(); }));

  const replace = (next: Agent) => setAgents((all) => all?.map((a) => (a.id === next.id ? { ...next, kind: a.kind, description: a.description } : a)) ?? null);
  const chosen = () => agents()?.find((a) => a.id === open()) ?? null;

  const change = async (agent: Agent, tier: Tier) => {
    setBusy(agent.id);
    try {
      await attempt(async () => {
        const { before, ...next } = await setTier(props.store.api, agent.id, tier);
        replace(next);
        undoNote(`${agent.name} set to ${TIERS.find(([t]) => t === tier)![1]}`, async () => {
          const { before: _, ...back } = await restoreTier(props.store.api, agent.id, before);
          replace(back);
        });
      });
    } finally {
      setBusy(null);
    }
  };

  // Standing agents not added yet, each added on its pack's tier.
  const uninstalled = () => PACKS.filter((p) => !agents()?.some((a) => a.slug === p.slug));
  const full = () => workspaceCount() >= AGENT_LIMIT;
  const install = async (pack: AgentPack) => {
    setBusy(pack.slug);
    try {
      await attempt(async () => {
        await installPack(props.store.api, pack);
        await load();
        notice({ text: `${pack.name} added, set to ${TIERS.find(([t]) => t === pack.tier)?.[1] ?? pack.tier}` });
      });
    } finally {
      setBusy(null);
    }
  };

  const prefs = () => store().preferences as Record<string, unknown>;
  const budget = () => Number(prefs()[BUDGET] ?? 3);
  const setBudget = (input: HTMLInputElement) => {
    const n = Math.round(Number(input.value));
    if (input.value.trim() === "" || !Number.isFinite(n)) { input.value = String(budget()); return; }
    const value = Math.min(BUDGET_MAX, Math.max(0, n));
    input.value = String(value);
    if (value !== budget()) void attempt(() => props.store.updatePreferences({ [BUDGET]: value }));
  };

  return (
    <>
      <header class="agents-head">
        <h1 class="repeats-bar">Agents</h1>
        <label class="agents-budget">
          Interruptions a day
          <input type="number" min="0" max={BUDGET_MAX} step="1" value={budget()} onChange={(e) => setBudget(e.currentTarget)} />
        </label>
        <Show when={PAUSED in prefs()}>
          <label class="agents-pause">
            <Toggle checked={prefs()[PAUSED] === true}
              onChange={(on: boolean) => void attempt(() => props.store.updatePreferences({ [PAUSED]: on }))}>
              <SwitchControl size="sm" inputId="agents-pause"><SwitchThumb /></SwitchControl>
            </Toggle>
            <span>Pause all</span>
          </label>
        </Show>
      </header>
      <Show when={agents()} fallback={<LoadState error={error()} retry={load} />}>{(list) => (
        <Show when={list().length} fallback={
          <Show when={!uninstalled().length}>
            <EmptyState title="No agents yet" action={<Button variant="link" onClick={() => props.nav.go("settings/workspace")}>Add one in Workspace settings</Button>} />
          </Show>
        }>
          <For each={groups(list())}>{([kind, members]) => (
            <section class="agents-group" aria-label={kind ?? "Agents"}>
              <Show when={kind}><h2>{kind}</h2></Show>
              <ul class="agents-list">
                <For each={members}>{(agent) => (
                  <AgentRow agent={agent} prices={prefs()} busy={busy() === agent.id} since={(store(), autoSinceText(agent, props.store.timezone))}
                    onOpen={() => setOpen(agent.id)} onTier={(tier) => change(agent, tier)} />
                )}</For>
              </ul>
            </section>
          )}</For>
        </Show>
      )}</Show>
      <Show when={agents() && uninstalled().length}>
        <section class="agents-group agents-packs" aria-labelledby="agents-packs-title">
          <h2 id="agents-packs-title">Add an agent</h2>
          <Show when={full()}>
            <p id="agents-full" class="hint agents-full">{AGENT_LIMIT} agents is the most a workspace can have.{agents()?.length ? " Remove one to add another." : ""}</p>
          </Show>
          <ul class="agents-list">
            <For each={uninstalled()}>{(pack) => (
              <li class="agents-pack" ref={(el) => ownMenu(el, () => (busy() !== null || full() ? [] : [{ label: "Add", glyph: Plus, run: () => void install(pack) }]))}>
                <div class="agents-who">
                  <span class="agents-pack-name">{pack.name}</span>
                  <span class="agents-watch" title={pack.description}>{pack.description}</span>
                </div>
                <Button variant="outline" size="sm" disabled={busy() !== null || full()} onClick={() => void install(pack)}
                  aria-label={`Add ${pack.name}`} aria-describedby={full() ? "agents-full" : undefined}>Add</Button>
              </li>
            )}</For>
          </ul>
        </section>
      </Show>
      <Details nav={props.nav} agent={chosen()} prices={prefs()} busy={busy() === open()}
        onClose={() => setOpen(null)} onTier={(tier) => { const a = chosen(); if (a) void change(a, tier); }} />
    </>
  );
}

// "Watches" is the standing agent's description; without one, its
// workflows' names.
function watches(agent: Agent) {
  return agent.description || agent.workflows.map((w) => w.name).join(", ") || "No workflows yet";
}

function TierControl(props: { agent: Agent; busy: boolean; onTier: (tier: Tier) => void }) {
  return (
    <Segmented label={`${props.agent.name}'s tier`} options={TIERS} value={props.agent.tier ?? undefined}
      disabled={props.busy} onChange={props.onTier} class="agents-tier" />
  );
}

function AgentRow(props: { agent: Agent; prices: Record<string, unknown>; busy: boolean; since: string | null; onOpen: () => void; onTier: (tier: Tier) => void }) {
  const watch = createMemo(() => [watches(props.agent), placeText(props.agent)].filter(Boolean).join(" · "));
  // A right-click offers Open and the tier control's choices.
  const menu = (): MenuEntry[] => [
    { label: "Open", glyph: FileText, run: props.onOpen },
    { label: "Tier", glyph: Gauge, items: TIERS.map(([tier, label]) => ({ label, disabled: props.busy || props.agent.tier === tier, run: () => props.onTier(tier) })) }
  ];
  return (
    <li class="agents-row" ref={(el) => ownMenu(el, menu)}>
      <div class="agents-who">
        <button type="button" class="agents-name" onClick={props.onOpen}>
          <span class="agents-dot" aria-hidden="true" />
          {props.agent.name}
        </button>
        <span class="agents-watch" title={watch()}>{watch()}</span>
        <Show when={props.since}>{(since) => <span class="agents-watch">{since()}</span>}</Show>
        <Show when={lowKept(props.agent.week) && props.agent.tier !== "off" && props.agent.tier !== "suggest"}>
          <span class="agents-low">
            <span class="agents-warn">{props.agent.week.kept}% kept</span>
            <Button variant="link" size="sm" disabled={props.busy} onClick={() => props.onTier("suggest")}>Lower to Suggest</Button>
          </span>
        </Show>
      </div>
      <TierControl agent={props.agent} busy={props.busy} onTier={props.onTier} />
      <span class="agents-week">{weekText(props.agent.week)}</span>
      <span class="agents-cost">{costText(props.agent.week, props.prices)}</span>
    </li>
  );
}

function Details(props: { nav: Nav; agent: Agent | null; prices: Record<string, unknown>; busy: boolean; onClose: () => void; onTier: (tier: Tier) => void }) {
  return (
    <Sheet open={Boolean(props.agent)} onClose={props.onClose} title={props.agent?.name ?? "Agent"} class="agents-sheet"
      actions={
        <Show when={props.agent?.memory_page_id}>{(page) => (
          <Button variant="ghost" size="sm" onClick={() => props.nav.go(`page/${page()}`)}>Open memory note</Button>
        )}</Show>
      }>
      <Show when={props.agent}>{(a) => (
        <>
          <TierControl agent={a()} busy={props.busy} onTier={props.onTier} />
          <p class="hint">{tierHint(a().tier)}</p>
          <dl class="agents-facts">
            <dt>Watches</dt><dd>{watches(a())}</dd>
            <dt>Runs on</dt><dd>{placeText(a()) || "Nowhere while off"}</dd>
            <Show when={a().model}><dt>Model</dt><dd>{a().model}</dd></Show>
            <dt>This week</dt><dd>{weekLine(a())}</dd>
            <dt>Used</dt><dd>{costText(a().week, props.prices)}</dd>
          </dl>
          <Show when={a().workflows.length}>
            <h3 class="agents-sub">Workflows</h3>
            <ul class="agents-workflows">
              <For each={a().workflows}>{(w) => (
                <li>
                  <Button variant="link" onClick={() => props.nav.go(`workflows?workflow=${w.id}`)}>{w.name}</Button>
                  <Show when={!w.enabled}><span class="hint"> · off</span></Show>
                </li>
              )}</For>
            </ul>
          </Show>
          <Button variant="link" size="sm" onClick={() => props.nav.go("activity")}>Changes in Activity</Button>
        </>
      )}</Show>
    </Sheet>
  );
}

function tierHint(tier: Tier | null) {
  switch (tier) {
    case "off": return "Doesn't run.";
    case "suggest": return "Its changes wait as suggestions where they apply.";
    case "ask": return "Its changes wait in Needs you.";
    case "auto": return "Saves its changes, each with Undo. An Undo moves it back to Ask.";
    default: return "Some of its workflows save without asking and some don't.";
  }
}

// Every count, for the sheet: "41 done, 98% kept, 1 undone, 3 waiting".
function weekLine(a: Agent) {
  const w = a.week;
  const parts = [
    `${w.done.toLocaleString()} done`,
    w.kept !== null && `${w.kept}% kept`,
    w.undone && `${w.undone.toLocaleString()} undone`,
    w.waiting && `${w.waiting.toLocaleString()} waiting`,
    w.dismissed && `${w.dismissed.toLocaleString()} dismissed`
  ].filter(Boolean);
  return parts.join(", ");
}

export function agentsScreen(store: Store, nav: Nav): Screen {
  return mountScreen(() => <Agents store={store} nav={nav} />, "page agents-screen");
}

// Workflows and agents: the member's workflows, the agents they can run
// with, every run, and the ready-made workflows to add. Loaded on first
// visit (routes.ts).
import { createEffect, createMemo, createSignal, Show, untrack } from "solid-js";
import { Bot, History, Package, Pause, Play, Plus, Workflow } from "lucide-solid";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { AiSettings } from "../types";
import { attempt } from "../notify";
import { lastKeptForm } from "../kept_edits";
import { AGENT_LIMIT, fetchAgentList } from "../agents";
import { inDemo } from "../extensions/hosts";
import { AdaptiveButton } from "~/ui/adaptive-button";
import { Button } from "~/ui/button";
import { FormActions } from "~/ui/form-actions";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { Tabs, type TabItem } from "~/ui/tabs";
import { LoadState } from "./load_state";
import { MoreMenu, NEEDS_AI, useLoad } from "./settings/row";
import { Workflows } from "./settings/workflows";
import { AgentsTab } from "./workflows/agents_tab";
import { PacksTab } from "./workflows/packs_tab";
import { RunsTab } from "./workflows/runs_tab";
import type { PageTab } from "./workflows/shared";
import "../styles/saved_views.css";
import "../styles/workflows_screen.css";

const TABS: readonly TabItem<PageTab>[] = [
  { id: "workflows", label: "Workflows", icon: Workflow },
  { id: "agents", label: "Agents", icon: Bot },
  { id: "runs", label: "Runs", icon: History },
  { id: "ready-made", label: "Ready-made", icon: Package }
];
const panelOf = (tab: PageTab) => `workflows-panel-${tab}`;
const panel = (tab: PageTab) => ({ id: panelOf(tab), class: "workflows-tab", role: "tabpanel", "aria-labelledby": `workflows-tab-${tab}` }) as const;
const BUDGET = "interruption_budget";
const BUDGET_DEFAULT = 3;
const BUDGET_MAX = 20;
const PAUSED = "background_paused";

const tabOf = (params: URLSearchParams): PageTab =>
  TABS.find(({ id }) => id === params.get("tab"))?.id ?? (params.has("agent") ? "agents" : "workflows");

interface Links { workflow?: string | undefined; run?: string | undefined; edit?: string | undefined; agent?: string | undefined; automate?: string | undefined; draft?: string | undefined }

function askBudget(budget: number): Promise<number | null> {
  return openDialog<number | null>((close) => {
    let input!: HTMLInputElement;
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(null); }}>
        <DialogContent class="confirm" closeButton={false}>
          <DialogTitle>Interruptions a day</DialogTitle>
          <form class="stack" onSubmit={(e) => { e.preventDefault(); close(Number(input.value)); }}>
            <input ref={input} type="number" aria-label="Interruptions a day" required min="0" max={BUDGET_MAX} step="1" value={budget} autofocus />
            <FormActions submit="Save" onCancel={() => close(null)} />
          </form>
        </DialogContent>
      </Dialog>
    );
  });
}

function Page(props: { store: Store; nav: Nav; tab: PageTab; setTab: (tab: PageTab, how?: { replace: boolean }) => void; links: Links; plain: boolean }) {
  const store = useStore(props.store);
  const settings = useLoad<AiSettings>(() => props.store.api.aiSettings());
  const agents = useLoad(() => fetchAgentList(props.store.api));
  const workflows = useLoad(() => props.store.api.workflows());
  // Only the first list counts: deleting the last workflow stays on this tab.
  let first = props.plain;
  createEffect(() => {
    const list = workflows.value();
    if (!list || !first) return;
    first = false;
    if (!list.length && untrack(() => props.tab) === "workflows") props.setTab("ready-made", { replace: true });
  });
  const reload = () => Promise.all([agents.load(), workflows.load()]);

  let addWorkflow: (() => void) | undefined;
  let openWorkflow: ((id: string, run?: string) => void) | undefined;
  let addAgent: (() => void) | undefined;
  const newAgent = () => { props.setTab("agents"); addAgent?.(); };
  const showWorkflow = (id: string, run?: string) => { props.setTab("workflows"); openWorkflow?.(id, run); };

  const prefs = () => store().preferences as Record<string, unknown>;
  const budget = () => Number(prefs()[BUDGET] ?? BUDGET_DEFAULT);
  const paused = () => prefs()[PAUSED] === true;
  const save = (name: string, value: unknown) => attempt(() => props.store.updatePreferences({ [name]: value }));
  async function changeBudget() {
    const next = await askBudget(budget());
    if (next !== null && next !== budget()) await save(BUDGET, next);
  }
  const report = () => agents.value()?.weeklyReport;
  const agentsOff = () => (!settings.value()?.ai_enabled ? NEEDS_AI
    : (agents.value()?.workspaceCount ?? 0) >= AGENT_LIMIT ? `${AGENT_LIMIT} agents is the most a workspace can have.` : undefined);

  return (
    <>
      <header>
        <h1 class="repeats-bar">Workflows and agents</h1>
        <div class="actions">
          <Show when={PAUSED in prefs()}>
            <AdaptiveButton label={paused() ? "Resume all" : "Pause all"} icon={paused() ? Play : Pause} variant={paused() ? "outline" : "ghost"} onClick={() => void save(PAUSED, !paused())} />
          </Show>
          <MoreMenu label="More" actions={[
            { label: `Interruptions a day: ${budget()}`, run: () => void changeBudget() },
            { label: "Weekly report", run: () => props.nav.go(`page/${report()}`), disabled: !report(), title: report() ? undefined : "No report yet" },
            !inDemo(props.store) && { label: "Import", run: () => void import("./settings/workflow_history").then((m) => m.importWorkflows(props.store, workflows.load)) }
          ]} />
          <Show when={props.tab === "agents"} fallback={
            <Show when={!inDemo(props.store)}>
              <AdaptiveButton label="New workflow" icon={Plus} variant="default" class="workflows-new" disabled={!settings.value() || !workflows.value()} onClick={() => { props.setTab("workflows"); addWorkflow?.(); }} />
            </Show>
          }>
            <AdaptiveButton label="New agent" icon={Plus} variant="default" class="workflows-new" disabled={!settings.value() || !agents.value() || !!agentsOff()} title={agentsOff()} onClick={newAgent} />
          </Show>
        </div>
      </header>
      <Tabs id="workflows-tab" label="Workflows and agents" items={TABS} value={props.tab} panel={panelOf} onChange={props.setTab} />
      <Show when={paused()}>
        <div class="workflows-paused">
          <span role="status">All paused</span>
          {/* In a narrow tile the header's button is only an icon. */}
          <Button variant="link" onClick={() => void save(PAUSED, false)}>Resume all</Button>
        </div>
      </Show>
      {/* Hidden rather than removed, so a form being filled in is kept. */}
      <div {...panel("workflows")} hidden={props.tab !== "workflows"}>
        <Show when={settings.value()} fallback={<LoadState error={settings.error()} retry={() => void settings.load()} />}>{(s) => (
          <Workflows store={props.store} workflows={workflows} agents={agents.value()?.agents ?? []}
            defaultModel={s().providers.find((p) => p.selected)?.name} enabled={s().ai_enabled} servers={s().servers} webSearch={s().web_search}
            triggers={s().workflow_triggers} blocks={s().workflow_blocks} focus={props.links.workflow} focusRun={props.links.run} focusForm={!!props.links.edit} automate={props.links.automate} draft={props.links.draft}
            bindAdd={(add) => { addWorkflow = add; }} bindOpen={(open) => { openWorkflow = open; }} onNewAgent={agentsOff() ? undefined : newAgent} />
        )}</Show>
      </div>
      <div {...panel("agents")} hidden={props.tab !== "agents"}>
        <Show when={settings.value()} fallback={<LoadState error={settings.error()} retry={() => void settings.load()} />}>{(s) => (
          <AgentsTab store={props.store} list={agents} workflows={workflows} aiOff={!s().ai_enabled} providers={s().providers} focus={props.links.agent} bindAdd={(add) => { addAgent = add; }}
            onWorkflow={showWorkflow} onPage={(id) => props.nav.go(`page/${id}`)} onChanged={reload} />
        )}</Show>
      </div>
      <Show when={props.tab === "runs"}>
        <div {...panel("runs")}><RunsTab store={props.store} workflows={workflows.value() ?? []} onOpen={showWorkflow} onChanged={() => void workflows.load()} /></div>
      </Show>
      <Show when={props.tab === "ready-made"}>
        <div {...panel("ready-made")}><PacksTab store={props.store} list={agents} workflows={workflows} onChanged={reload} /></div>
      </Show>
    </>
  );
}

// `query`: `tab=workflows`, `agents`, `runs` or `ready-made` is the tab shown;
// `workflow=<id>` and `agent=<id>` open that one, a workflow at its run
// `run=<id>` when that is given, or at its form with `edit=1`; `automate=<task|note>:<id>`
// opens a new workflow that starts when that record changes; `draft=<json>`
// opens a new one filled from the composer's Workflow reading.
export function workflowsScreen(store: Store, nav: Nav, query: string): Screen {
  const params = new URLSearchParams(query);
  const link = (name: string) => params.get(name) || undefined;
  const links: Links = { workflow: link("workflow"), run: link("run"), edit: link("edit"), agent: link("agent"), automate: link("automate"), draft: link("draft") };
  // A reload or a saved tab must not fill a new form again.
  if (links.automate || links.draft) nav.replace("workflows");
  // An address that names no tab or record opens on the tab whose form was
  // left with edits, else on Ready-made while there are no workflows.
  const plain = !params.has("tab") && !Object.values(links).some(Boolean);
  const kept = plain ? lastKeptForm(store) : null;
  const [tab, setTab] = createSignal<PageTab>(kept === "agent" ? "agents" : tabOf(params));
  const screen = mountScreen(() => {
    const live = useStore(store);
    // A workspace switch reads everything again, without the first one's links.
    const workspace = createMemo(() => `${live().generation}`);
    const first = workspace();
    return (
      <Show when={workspace()} keyed>{(generation) => (
        <Page store={store} nav={nav} tab={tab()} links={generation === first ? links : {}} plain={generation === first && plain && !kept} setTab={(next, how) => {
          if (tab() === next) return;
          setTab(next);
          // In the main view the address follows the tab, so it can be linked
          // to and gone back to; `show` below answers for it.
          if (!screen.el.closest(".main-leaf")) return;
          // The bare address opens another tab while there are no workflows.
          const path = `workflows?tab=${next}`;
          if (how?.replace) nav.replace(path);
          else location.hash = `/${path}`;
        }} />
      )}</Show>
    );
  }, "page workflows-screen");
  const show = (route: string) => {
    const [path, search = ""] = route.split("?");
    const asked = new URLSearchParams(search);
    if (path !== "workflows" || [...asked.keys()].some((k) => k !== "tab")) return false;
    setTab(tabOf(asked));
    return true;
  };
  return { ...screen, show };
}

// The jobs of a member's own connection, which the server lists, and those of
// the workspace's Google Calendar and Todoist, which are the app's ready-made
// agents: they read the events and tasks that the sync brings in.
import { createEffect, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import type { Store } from "../../store";
import type { AiService, Provider, Workflow } from "../../types";
import { ensurePack, PACKS, packWorkflows } from "../../agent_packs";
import { type Agent, fetchAgents } from "../../agents";
import { listed } from "./workflow_blocks";
import { allowsReads, ServiceJobs, type JobRuns, type JobSource, type PageJob } from "./service_jobs";

export function OwnJobs(props: { store: Store; service: AiService; load: () => Promise<void>; busy: (busy: boolean) => void }) {
  const api = () => props.store.api;
  const jobs = () => props.service.jobs ?? [];
  // The labels of these jobs' reads, in the order of the switches.
  const labels = (keys: string[]) => props.service.reads.map((r) => r.label).filter((label) => jobs().some((j) => keys.includes(j.key) && j.reads.includes(label)));
  const off = (label: string) => {
    const tools = props.service.reads.find((r) => r.label === label)?.tools ?? [];
    return (props.service.server?.tools ?? []).some((t) => tools.includes(t.name) && !t.allowed);
  };
  const hint = (key: string, isOn: boolean) => {
    const missing = labels([key]).filter(off).map((label) => `“${label}”`);
    if (!missing.length) return null;
    return isOn ? `${listed(missing)} ${missing.length > 1 ? "are" : "is"} off.` : `Allows ${listed(missing)}.`;
  };
  const source = (): JobSource => ({
    name: props.service.name,
    offers: !!props.service.offers_jobs,
    jobs: jobs().map((j) => ({ key: j.key, title: j.title, example: j.example, on: j.on, model: true, hint: hint(j.key, j.on) })),
    allows: (ticked) => allowsReads(labels(ticked.map((j) => j.key)), props.service.was_read || jobs().some((j) => j.workflow_id)),
    reading: `Reading ${props.service.name} from the last 7 days`,
    found: "Found in the last 7 days",
    nothing: "Nothing found in the last 7 days",
    turnOn: async (keys) => {
      const { runs } = await api().setServiceJobs(props.service.key, { jobs: keys, on: true });
      return { runs: runs.filter((r) => !r.error).map((r) => r.run_id), error: runs.find((r) => r.error)?.error ?? null };
    },
    turnOff: (keys) => api().setServiceJobs(props.service.key, { jobs: keys, on: false }),
    leave: () => api().setServiceJobs(props.service.key, { jobs: [], on: false }),
    takeBack: (keys) => api().setServiceJobs(props.service.key, { jobs: keys, on: false, offer: true })
  });
  return <ServiceJobs store={props.store} source={source()} load={props.load} busy={props.busy} />;
}

const PACK_JOBS: Record<string, { slug: string; title: string; example: string }[]> = {
  google_calendar: [
    { slug: "meeting-prep", title: "Prepare your meetings", example: "The note of the event Budget meeting gets what is still open, and its decisions and tasks afterwards." },
    { slug: "deadline-watcher", title: "Find time for tasks due soon", example: "A task due Friday with no time gets a free hour on Thursday." }
  ],
  todoist: [
    { slug: "inbox-sorter", title: "Sort your inbox", example: "The task Book the hall by Friday goes to its project, due Friday." },
    { slug: "stuck-detector", title: "Point out tasks that are stuck", example: "A task that you moved three times comes up in Needs you." }
  ]
};

export function WorkspaceJobs(props: { store: Store; provider: Provider; load: () => Promise<void>; busy: (busy: boolean) => void }) {
  const api = () => props.store.api;
  const [agents, setAgents] = createSignal<Agent[] | null>(null);
  const [workflows, setWorkflows] = createSignal<Workflow[]>([]);
  let gone = false;
  onCleanup(() => { gone = true; });
  // Without the list the page has no jobs, as before.
  async function read() {
    const [a, w] = await Promise.all([fetchAgents(api()), api().workflows()]).catch(() => [null, []] as const);
    if (gone || !a) return;
    setWorkflows([...w]);
    setAgents([...a]);
  }
  onMount(read);
  createEffect(on(() => props.provider.connection?.offers_jobs, () => void read(), { defer: true }));

  const list = () => PACK_JOBS[props.provider.provider] ?? [];
  const packOf = (slug: string) => PACKS.find((p) => p.slug === slug)!;
  const own = (slug: string, from = { agents: agents(), workflows: workflows() }) => {
    const agent = from.agents?.find((a) => a.slug === slug);
    return { agent, workflows: agent ? from.workflows.filter((w) => w.agent_id === agent.id) : [] };
  };
  const jobs = (): PageJob[] => list().map(({ slug, title, example }) => ({
    key: slug, title, example,
    on: own(slug).workflows.some((w) => w.enabled),
    model: packWorkflows(packOf(slug)).some((w) => !w.tool)
  }));
  const chosen = () => (props.provider.connection?.offers_jobs ? api().providerJobsChosen(props.provider.provider) : Promise.resolve());

  async function turnOn(slugs: string[]): Promise<JobRuns> {
    for (const slug of slugs) {
      const { agent, workflows: has } = own(slug);
      if (!has.length) await ensurePack(api(), slug, agent?.id ?? null);
      for (const w of has) if (!w.enabled) await api().updateWorkflow(w.id, { enabled: true });
    }
    await chosen();
    await read();
    const ran: JobRuns = { runs: [], error: null };
    for (const w of slugs.flatMap((slug) => own(slug).workflows)) {
      try {
        const { run_id } = await api().runWorkflow(w.id);
        ran.runs.push(run_id);
      } catch (e) {
        // 409: there is nothing for it to look at now.
        if ((e as { status?: number }).status !== 409) ran.error = (e as Error).message;
      }
    }
    return ran;
  }
  async function turnOff(slugs: string[]) {
    for (const w of slugs.flatMap((slug) => own(slug).workflows)) {
      if (w.enabled) await api().updateWorkflow(w.id, { enabled: false });
      if (w.last_run?.status === "running") await api().cancelAiRun(w.last_run.id);
    }
    await read();
  }
  const source = (): JobSource => ({
    name: props.provider.name,
    offers: !!props.provider.connection?.offers_jobs,
    jobs: jobs(),
    allows: (ticked) => {
      const names = ticked.map((j) => packOf(j.key).name);
      return names.length ? `Turning this on adds the ${names.length > 1 ? "agents" : "agent"} ${listed(names)}, which ${names.length > 1 ? "read" : "reads"} this workspace.` : "";
    },
    reading: "Reading this workspace",
    found: "Found in this workspace",
    nothing: "Nothing found",
    turnOn,
    turnOff,
    leave: chosen,
    takeBack: turnOff
  });
  return (
    <Show when={agents()}>
      <ServiceJobs store={props.store} source={source()} load={async () => { await Promise.all([read(), props.load()]); }} busy={props.busy} />
    </Show>
  );
}

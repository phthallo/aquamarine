import { createEffect, createSignal, For, Index, lazy, onCleanup, onMount, Show, Suspense, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { ChevronRight } from "lucide-solid";
import { openExternal } from "../../platform";
import { useStore } from "../../solid";
import type { Store } from "../../store";
import type { AiServer, AiService, Provider } from "../../types";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import { checkFields } from "~/ui/check_fields";
import { attempt } from "../../notify";
import { fmtRelative } from "../../format";
import { confirm } from "../confirm";
import { ConnectionChip, status, syncNow, useConnect } from "./connections";
import { CalendarPicker, EarlierEvents } from "./google_calendar";
import { Field, FormActions, LoadState, NEEDS_AI, Row, Secret, SwitchRow, useLoad } from "./row";
import { ManagersOnly, PrefRow } from "./prefs";

const OwnJobs = lazy(() => import("./service_connection").then((m) => ({ default: m.OwnJobs })));
const WorkspaceJobs = lazy(() => import("./service_connection").then((m) => ({ default: m.WorkspaceJobs })));

// One service. `provider` is the workspace's connection to it, `service`
// the member's own; Slack and Todoist can have both.
interface Integration {
  key: string;
  name: string;
  summary: string;
  provider?: Provider | undefined;
  service?: AiService | undefined;
}

function useIntegrations(store: Store) {
  const { value, error, load } = useLoad(async () => {
    const [providers, services] = await Promise.all([store.api.connections(), store.api.aiServices()]);
    return { providers, services };
  });
  const all = (): Integration[] | null => {
    const read = value();
    if (!read) return null;
    // A provider this server has no credentials for can't be connected.
    const providers = read.providers.filter((p) => p.configured || p.connection);
    const both = providers.map((provider) => {
      const service = read.services.find((s) => s.key === provider.provider);
      return { key: provider.provider, name: provider.name, summary: provider.summary, provider, service };
    });
    const own = read.services.filter((s) => !both.some((i) => i.key === s.key));
    return [...both, ...own.map((service) => ({ key: service.key, name: service.name, summary: service.summary, service }))];
  };
  const missing = () => {
    const read = value();
    return (read?.providers ?? []).filter((p) => !p.configured && !p.connection && !read!.services.some((s) => s.key === p.provider)).map((p) => p.name);
  };
  return { all, missing, error, load, connect: useConnect(load) };
}

// The server lists a service's tools only once someone has signed in.
const signedInOnce = (s: AiServer | null | undefined) => !!s && (s.status !== "needs_sign_in" || !!s.tools_refreshed_at);
const expired = (s: AiServer | null | undefined) => signedInOnce(s) && s!.status === "needs_sign_in";
const connected = (i: Integration) => !!i.provider?.connection || signedInOnce(i.service?.server);
// The workspace's connections whose page has jobs (service_connection.tsx).
const WITH_AGENTS = ["google_calendar", "todoist"];
const asks = (i: Integration) => !!i.service?.offers_jobs || (WITH_AGENTS.includes(i.key) && !!i.provider?.connection?.offers_jobs);

// Opens the service's sign-in page, saving the connection first if there is none.
async function signIn(store: Store, service: AiService) {
  const server = service.server ?? (await store.api.createAiServer({ preset: service.key }));
  return store.api.aiServerSignIn(server.id);
}

function OwnChip(props: { server: AiServer | null | undefined }) {
  return (
    <Show when={expired(props.server)} fallback={
      <Show when={props.server?.status === "error"}><span class="chip danger">Error</span></Show>
    }><span class="chip warn">Sign-in expired</span></Show>
  );
}

// `children` are more of the workspace's settings, which only managers change.
export function Integrations(props: { store: Store; open: (key: string, from: Element) => void; children?: JSX.Element }) {
  const store = useStore(props.store);
  const { all, missing, error, load, connect } = useIntegrations(props.store);
  const hint = (i: Integration) => {
    const c = i.provider?.connection;
    return i.service?.account || (c && (c.last_error || c.team_name || (c.last_synced_at ? `Synced ${fmtRelative(c.last_synced_at)}` : "Not synced yet"))) || i.service?.server?.last_error;
  };
  // Why this person can't connect it, if so.
  const blocked = (i: Integration) => {
    if (i.service) return store().aiEnabled || i.provider ? undefined : NEEDS_AI;
    return store().manager ? undefined : "Only the workspace owner and admins can connect it.";
  };
  // Coming back from the sign-in opens the page, which asks what it does.
  let left: { key: string; from: Element } | undefined;
  createEffect(() => {
    const now = all();
    if (!left || !now?.some((i) => i.key === left!.key && asks(i))) return;
    const { key, from } = left;
    left = undefined;
    // Its row moved to the list of connected ones.
    props.open(key, from.isConnected ? from : (document.querySelector(`[data-subpage="${key}"]`) ?? from));
  });
  // With one way to connect and nothing to fill in, Connect starts it.
  function start(i: Integration, from: Element) {
    left = { key: i.key, from };
    if (i.provider && !i.service) return connect(() => props.store.api.connect(i.key));
    if (i.service && !i.provider && !i.service.needs_app) return connect(() => signIn(props.store, i.service!)).then(load);
    props.open(i.key, from);
  }
  return (
    <>
      <Show when={all()} fallback={<div class="group"><LoadState error={error()} retry={load} /></div>}>{(all) => (
        <>
          <Show when={all().some(connected)}>
            <div class="group">
              <h2>Connected</h2>
              {/* Index: a row outlives the reload on return, so focus stays. */}
              <Index each={all().filter(connected)}>{(i) => (
                <button type="button" class="row subpage-link" data-subpage={i().key} onClick={(e) => props.open(i().key, e.currentTarget)}>
                  <span class="integration-name">
                    <span class="label">{i().name}</span>
                    <Show when={hint(i())}>{(text) => <span class="hint">{text()}</span>}</Show>
                  </span>
                  <Show when={i().provider?.connection && i().provider!.connection!.status !== "connected"} fallback={<OwnChip server={i().service?.server} />}>
                    <ConnectionChip status={i().provider!.connection!.status} />
                  </Show>
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
              )}</Index>
            </div>
          </Show>
          <Show when={all().some((i) => !connected(i))}>
            <div class="group">
              <h2>Available</h2>
              <Index each={all().filter((i) => !connected(i))}>{(i) => (
                <Row label={i().name} hint={blocked(i()) ?? i().service?.server?.last_error ?? i().summary}>
                  <Button size="sm" variant="outline" aria-label={`Connect ${i().name}`} data-subpage={i().key} disabled={!!blocked(i())} onClick={(e) => void start(i(), e.currentTarget)}>Connect</Button>
                </Row>
              )}</Index>
            </div>
          </Show>
          <Show when={missing().length}>
            <p class="hint integrations-missing" title="Set the provider credentials on the server">Not set up on this server: {missing().join(", ")}</p>
          </Show>
        </>
      )}</Show>
      <ManagersOnly store={props.store}>
        <Show when={all()?.some((i) => i.provider?.connection)}>
          <div class="group"><PrefRow store={props.store} name="sync_interval_minutes" label="Sync every" /></div>
        </Show>
        {props.children}
      </ManagersOnly>
    </>
  );
}

export function IntegrationPage(props: { store: Store; id: string }) {
  const { all, error, load, connect } = useIntegrations(props.store);
  const shown = () => all()?.find((i) => i.key === props.id);
  // While the first runs go and their results are decided, only they show.
  const [busy, setBusy] = createSignal(false);
  return (
    <Show when={all()} fallback={<div class="group"><LoadState error={error()} retry={load} /></div>}>
      <Show when={shown()} fallback={<div class="group"><EmptyState size="line" title="Not set up on this server" /></div>}>{(i) => (
        <>
          <Show when={WITH_AGENTS.includes(i().key) && i().provider?.connection ? i().provider : null}>{(provider) => (
            <Suspense><WorkspaceJobs store={props.store} provider={provider()} load={load} busy={setBusy} /></Suspense>
          )}</Show>
          <Show when={i().service}>{(service) => <OwnConnection store={props.store} service={service()} load={load} connect={connect} busy={busy()} setBusy={setBusy} />}</Show>
          <Show when={!busy() && i().provider}>{(provider) => (
            <ManagersOnly store={props.store}>
              <WorkspaceConnection store={props.store} provider={provider()} load={load} connect={connect} />
            </ManagersOnly>
          )}</Show>
        </>
      )}</Show>
    </Show>
  );
}

type Connect = ReturnType<typeof useConnect>;

// The member's own connection, which the AI uses.
function OwnConnection(props: { store: Store; service: AiService; load: () => Promise<void>; connect: Connect; busy: boolean; setBusy: (busy: boolean) => void }) {
  const store = useStore(props.store);
  const api = () => props.store.api;
  const server = () => props.service.server;
  const [settingUp, setSettingUp] = createSignal(false);
  // With no app at all there is nothing to sign in with yet.
  const noApp = () => props.service.needs_app && !server()?.oauth_client_id;
  const start = () => props.connect(() => signIn(props.store, props.service)).then(props.load);
  async function disconnect() {
    if (!(await confirm(`Disconnect ${props.service.name}?`, { body: "Changes waiting for your approval there are dropped. Notes and tasks stay.", action: "Disconnect", danger: true }))) return;
    if (await attempt(() => api().deleteAiServer(server()!.id))) await props.load();
  }
  const present = (tools: string[]) => (server()?.tools ?? []).filter((t) => tools.includes(t.name));
  const reads = () => props.service.reads.filter((r) => present(r.tools).length);
  async function allow(tools: string[], on: boolean) {
    const allowed = server()!.tools.filter((t) => (tools.includes(t.name) ? on : t.allowed)).map((t) => t.name);
    await attempt(() => api().updateAiServer(server()!.id, { allowed_tools: allowed }));
    await props.load();
  }
  const accountHint = () => {
    const s = server();
    if (!store().aiEnabled) return NEEDS_AI;
    return s?.last_error || (expired(s) ? null : signedInOnce(s) ? props.service.account || "Connected" : "Not connected");
  };
  // The connection works, so what it does comes before the account.
  const settled = () => !!props.service.jobs?.length && signedInOnce(server()) && server()!.status === "ready" && props.service.installed !== false;
  const account = () => (
    <div class="group">
      <Show when={!noApp()}>
        <Row label="Your account" hint={accountHint()}>
          <div class="row">
            <OwnChip server={server()} />
            <Show when={!signedInOnce(server()) || expired(server())}>
              <Button size="sm" variant="outline" disabled={!store().aiEnabled} title={store().aiEnabled ? undefined : NEEDS_AI} onClick={start}>{expired(server()) ? "Sign in again" : "Connect"}</Button>
            </Show>
            <Show when={server()?.status === "error"}>
              <Button size="sm" variant="outline" disabled={!store().aiEnabled} title={store().aiEnabled ? undefined : NEEDS_AI}
                onClick={() => attempt(() => api().refreshAiServer(server()!.id)).then(props.load)}>Try again</Button>
            </Show>
            <Show when={server()}><Button size="sm" variant="outline" onClick={disconnect}>Disconnect</Button></Show>
          </div>
        </Row>
      </Show>
      <Show when={signedInOnce(server()) && !expired(server()) && (props.service.install_url || props.service.installed === false)}>
        <Repositories store={props.store} service={props.service} load={props.load} />
      </Show>
      <Show when={props.service.manifest}>{(manifest) => (
        <>
          <Show when={!noApp()}>
            <Row label={`Use your own ${props.service.name} app`} hint={server()?.oauth_client_id ? `Client ID ${server()!.oauth_client_id}` : null}>
              <Button size="sm" variant="outline" aria-expanded={settingUp()} onClick={() => setSettingUp(!settingUp())}>{server()?.oauth_client_id ? "Change" : "Set up"}</Button>
            </Row>
          </Show>
          <Show when={noApp() || settingUp()}>
            <OwnApp store={props.store} service={props.service} manifest={manifest()} connect={props.connect} load={props.load}
              onDone={async () => { setSettingUp(false); await props.load(); }}
              onCancel={noApp() ? undefined : () => setSettingUp(false)} />
          </Show>
        </>
      )}</Show>
    </div>
  );
  return (
    <>
      <Show when={!props.busy && !settled()}>{account()}</Show>
      <Show when={props.service.jobs?.length && signedInOnce(server()) && !(props.service.offers_jobs && expired(server()))}>
        <Suspense><OwnJobs store={props.store} service={props.service} load={props.load} busy={props.setBusy} /></Suspense>
      </Show>
      <Show when={!props.busy && !props.service.offers_jobs && signedInOnce(server()) && (reads().length || props.service.asks.length)}>
        <div class="group">
          <h2>Allowed without asking</h2>
          {/* Index: the rows outlive the reload after a change, so focus stays. */}
          <Index each={reads()}>{(r) => (
            <SwitchRow label={r().label} checked={present(r().tools).every((t) => t.allowed)} onChange={(on) => void allow(r().tools, on)} />
          )}</Index>
          <For each={props.service.asks}>{(label) => <Row label={label}><span class="hint">Always asks</span></Row>}</For>
        </div>
      </Show>
      <Show when={!props.busy && settled()}>{account()}</Show>
    </>
  );
}

// The repositories GitHub's app is installed on, chosen at GitHub. Without
// any, it is asked again on return, as nothing tells this server.
function Repositories(props: { store: Store; service: AiService; load: () => Promise<void> }) {
  const store = useStore(props.store);
  const missing = () => props.service.installed === false;
  // The member's own app has no known install page, only GitHub's list of
  // the apps they registered.
  const install = () => (props.service.server?.oauth_client_id ? "Open on GitHub" : "Install on GitHub");
  let asking = false;
  async function check() {
    if (asking || !missing() || !store().aiEnabled) return;
    asking = true;
    // The reason of a failure is in the server's own row after the reload.
    await props.store.api.refreshAiServer(props.service.server!.id).catch(() => {});
    await props.load();
    asking = false;
  }
  onMount(() => {
    void check();
    window.addEventListener("focus", check);
  });
  onCleanup(() => window.removeEventListener("focus", check));
  return (
    <Row label={missing() ? "GitHub App" : "Repositories"}
      hint={missing() ? `Not installed on any repository.${props.service.install_url ? "" : " Ask the server's owner for its install page."}` : null}>
      <Show when={props.service.install_url}>{(url) => (
        <Button size="sm" variant="outline" onClick={() => attempt(() => openExternal(url()))}>{missing() ? install() : "Choose on GitHub"}</Button>
      )}</Show>
    </Row>
  );
}

const SlackSteps = (props: { manifest: string }) => (
  <ol class="steps">
    <li>
      Copy this manifest.
      <Secret value={props.manifest} />
    </li>
    <li>At <a href="https://api.slack.com/apps" target="_blank" rel="noreferrer">api.slack.com/apps</a>, choose Create New App, then From a manifest, and paste it. An admin may have to approve the app.</li>
    <li>In the app's Agents settings, check that Slack Model Context Protocol (MCP) Server is on.</li>
    <li>From Basic Information, copy the client ID and client secret.</li>
  </ol>
);

const GmailSteps = (props: { manifest: string }) => (
  <ol class="steps">
    <li>In the <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud console</a>, make a new project. In its API library, enable Gmail API and Gmail MCP API.</li>
    <li>Open Personal mode onboarding from <a href="https://developers.google.com/workspace/guides/configure-mcp-servers" target="_blank" rel="noreferrer">Google's guide</a>, signed in with the account whose mail you want to use, and pick that project.</li>
    <li>
      Keep Web application and Use this client for an AI-powered agent selected, and add this redirect address.
      <Secret value={props.manifest} />
    </li>
    <li>Copy the client ID and client secret.</li>
  </ol>
);

const GithubSteps = (props: { manifest: string }) => (
  <ol class="steps">
    <li>
      <a href="https://github.com/settings/apps/new" target="_blank" rel="noreferrer">Register a GitHub App</a> with any homepage address and this callback URL.
      <Secret value={props.manifest} />
    </li>
    <li>Leave Expire user authorization tokens on. Under Webhook, turn Active off.</li>
    <li>Under Repository permissions, set Contents to Read-only, and Issues and Pull requests to Read and write.</li>
    <li>On the app's page, copy the client ID and generate a client secret. From Install App, install it on your repositories.</li>
  </ol>
);

const STEPS: Record<string, (props: { manifest: string }) => JSX.Element> = { slack: SlackSteps, gmail: GmailSteps, github: GithubSteps };

// The steps for making an app at the service and connecting with it.
function OwnApp(props: { store: Store; service: AiService; manifest: string; connect: Connect; load: () => Promise<void>; onDone: () => Promise<void>; onCancel?: (() => void) | undefined }) {
  const store = useStore(props.store);
  const api = () => props.store.api;
  const server = () => props.service.server;
  const [id, setId] = createSignal(server()?.oauth_client_id ?? "");
  const [value, setValue] = createSignal("");
  // The saved secret belongs to the saved id.
  const keeps = () => !!server()?.oauth_client_secret_set && id().trim() === server()!.oauth_client_id;
  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (!checkFields(e.currentTarget as HTMLFormElement)) return;
    const app = { oauth_client_id: id().trim(), ...(value().trim() && { oauth_client_secret: value().trim() }) };
    const saved = await props.connect(async () => {
      const s = server() ? await api().updateAiServer(server()!.id, app) : await api().createAiServer({ preset: props.service.key, ...app });
      return api().aiServerSignIn(s.id);
    });
    // The app may be saved although its sign-in page didn't open.
    await (saved ? props.onDone() : props.load());
  }
  // Back to the app this server has for everyone.
  async function remove() {
    if (await attempt(() => api().updateAiServer(server()!.id, { oauth_client_id: "" }))) await props.onDone();
  }
  return (
    <form class="row block ai-form" onSubmit={save} noValidate aria-label={`Your own ${props.service.name} app`}>
      <Dynamic component={STEPS[props.service.key]} manifest={props.manifest} />
      <div class="ai-fields">
        <Field label="Client ID">
          <input type="text" required autocomplete="off" spellcheck={false} value={id()} onInput={(e) => setId(e.currentTarget.value)} />
        </Field>
        <Field label="Client secret">
          <input type="password" required={!keeps()} autocomplete="off" placeholder={keeps() ? "Blank keeps the saved value" : ""} value={value()} onInput={(e) => setValue(e.currentTarget.value)} />
        </Field>
      </div>
      <Show when={props.onCancel} fallback={
        <div class="form-actions">
          <Button size="sm" type="submit" disabled={!store().aiEnabled} title={store().aiEnabled ? undefined : NEEDS_AI}>Connect</Button>
          <Show when={!store().aiEnabled}><span class="hint">{NEEDS_AI}</span></Show>
        </div>
      }>{(cancel) => (
        <div class="app-actions">
          <FormActions submit="Connect" onCancel={cancel()} />
          <Show when={server()?.oauth_client_id && !props.service.needs_app}>
            <Button size="sm" variant="ghost" onClick={remove}>Remove app</Button>
          </Show>
        </div>
      )}</Show>
    </form>
  );
}

// The workspace's connection, shared by every member.
function WorkspaceConnection(props: { store: Store; provider: Provider; load: () => Promise<void>; connect: Connect }) {
  const store = useStore(props.store);
  const p = () => props.provider;
  const c = () => p().connection;
  async function disconnect() {
    if (!(await confirm(`Disconnect ${p().name}?`, { body: "Synced items stay.", action: "Disconnect", danger: true }))) return;
    if (await attempt(() => props.store.api.disconnect(p().provider))) await props.load();
  }
  async function set(key: string, value: string | boolean) {
    await attempt(() => props.store.api.updateConnection(p().provider, { [key]: value }));
    await props.load();
  }
  const sync = async () => { if (await syncNow(props.store, p())) await props.load(); };
  return (
    <div class="group">
      <Row label={p().provider === "slack" ? "Workspace app" : "Workspace account"} hint={c() ? status(p()) : p().summary}>
        <div class="row">
          <Show when={c()} fallback={<Button size="sm" variant="outline" onClick={() => props.connect(() => props.store.api.connect(p().provider))}>Connect</Button>}>{(c) => (
            <>
              <Show when={c().status !== "connected"}><ConnectionChip status={c().status} /></Show>
              <Show when={store().manager}><Button size="sm" variant="outline" onClick={sync}>Sync now</Button></Show>
              <Button size="sm" variant="outline" onClick={disconnect}>Disconnect</Button>
            </>
          )}</Show>
        </div>
      </Row>
      <Show when={c()}>{(c) => (
        <Index each={p().settings}>{(spec) => (
          <Show when={spec().type === "boolean"} fallback={
            <Show when={spec().key === "calendar_id" && store().manager} fallback={
              <Row label={spec().label} for={`${p().provider}-${spec().key}`}>
                <input type="text" id={`${p().provider}-${spec().key}`} value={String(c().settings[spec().key] ?? "")} onChange={(e) => void set(spec().key, e.currentTarget.value)} />
              </Row>
            }>
              <CalendarPicker store={props.store} label={spec().label} value={String(c().settings.calendar_id || spec().default)} onPick={(id) => set("calendar_id", id)} onSignedIn={props.load} />
            </Show>
          }>
            <SwitchRow label={spec().label} checked={c().settings[spec().key] === true} onChange={(on) => void set(spec().key, on)} />
            <Show when={spec().key === "push_events" && c().settings.push_events === true && store().manager}><EarlierEvents store={props.store} /></Show>
          </Show>
        )}</Index>
      )}</Show>
    </div>
  );
}

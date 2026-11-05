import { createSignal, onMount, For, Show } from "solid-js";
import type { Store } from "../../store";
import type { AiProvider, AiServer, AiSettings } from "../../types";
import { Button } from "~/ui/button";
import { attempt, note } from "../../notify";
import { openExternal } from "../../platform";
import { confirm } from "../confirm";
import { Row } from "./row";
import { AiHistory } from "./ai_history";

const SERVER_STATUS: Record<AiServer["status"], string> = {
  ready: "Ready",
  disabled: "Off",
  needs_sign_in: "Needs sign-in",
  error: "Error"
};

// The user's own AI: on/off, the model endpoints and the MCP servers it may
// use. Only this user sees them; keys and tokens are never sent back.
export function AiSettingsPanel(props: { store: Store }) {
  const api = () => props.store.api;
  const [state, setState] = createSignal<AiSettings | null>(null);
  const load = () => attempt(async () => setState(await api().aiSettings()));
  onMount(load);

  const setProviders = (providers: AiProvider[]) => setState({ ...state()!, providers });
  const setServers = (servers: AiServer[]) => setState({ ...state()!, servers });
  const replaceServer = (s: AiServer) => setServers(state()!.servers.map((x) => (x.id === s.id ? s : x)));

  async function toggle(on: boolean) {
    if (await attempt(async () => setState(await api().updateAiSettings({ ai_enabled: on })))) props.store.setAiEnabled(on);
  }

  return (
    <Show when={state()}>{(s) => (
      <>
        <div class="group">
          <Row label="Use AI" hint="Ctrl+J opens the AI bar. Ctrl+Shift+J sends the selected text and items with the question. Changes are proposed for you to accept.">
            <input type="checkbox" role="switch" aria-label="Use AI" checked={s().ai_enabled} onChange={(e) => toggle(e.currentTarget.checked)} />
          </Row>
        </div>
        <Providers store={props.store} providers={s().providers} onChange={(list) => { setProviders(list); }} reload={load} />
        <Servers store={props.store} servers={s().servers} enabled={s().ai_enabled} onChange={setServers} replace={replaceServer} reload={load} />
        <AiHistory store={props.store} />
      </>
    )}</Show>
  );
}

function Providers(props: { store: Store; providers: AiProvider[]; onChange: (list: AiProvider[]) => void; reload: () => void }) {
  const api = () => props.store.api;
  const [kind, setKind] = createSignal<AiProvider["kind"]>("anthropic");
  const [name, setName] = createSignal("");
  const [baseUrl, setBaseUrl] = createSignal("");
  const [model, setModel] = createSignal("");
  const [key, setKey] = createSignal("");

  async function add(e: SubmitEvent) {
    e.preventDefault();
    const ok = await attempt(async () => {
      await api().createAiProvider({ kind: kind(), name: name().trim(), base_url: baseUrl().trim() || null, model: model().trim(), api_key: key().trim() || undefined });
      props.reload();
    });
    if (ok) { setName(""); setBaseUrl(""); setModel(""); setKey(""); }
  }
  async function select(p: AiProvider) {
    if (await attempt(() => api().updateAiProvider(p.id, { selected: true }))) props.onChange(props.providers.map((x) => ({ ...x, selected: x.id === p.id })));
  }
  async function test(p: AiProvider) {
    if (await attempt(() => api().testAiProvider(p.id))) note(`${p.name} answered`);
  }
  async function remove(p: AiProvider) {
    if (!(await confirm(`Remove ${p.name}?`, { action: "Remove", danger: true }))) return;
    if (await attempt(() => api().deleteAiProvider(p.id))) props.reload();
  }
  const hint = (p: AiProvider) => [p.model, p.endpoint, p.key_set ? `key ending ${p.key_hint?.replace("…", "")}` : "no key"].join(" · ");

  return (
    <div class="group">
      <h2>Models</h2>
      <For each={props.providers}>{(p) => (
        <Row label={p.selected ? `${p.name} (in use)` : p.name} hint={hint(p)}>
          <div class="row">
            <Show when={!p.selected}><Button size="sm" variant="outline" onClick={() => select(p)}>Use</Button></Show>
            <Button size="sm" variant="outline" onClick={() => test(p)}>Test</Button>
            <Button size="sm" variant="destructive" onClick={() => remove(p)}>Remove</Button>
          </div>
        </Row>
      )}</For>
      <form class="row block ai-form" onSubmit={add}>
        <div>
          <label for="ai-provider-name">Add a model</label>
          <div class="hint">Anthropic, or any OpenAI-compatible server such as OpenRouter, Ollama or LM Studio. The key is stored encrypted and only you can use it.</div>
        </div>
        <select aria-label="API" value={kind()} onChange={(e) => setKind(e.currentTarget.value as AiProvider["kind"])}>
          <option value="anthropic">Anthropic</option>
          <option value="openai">OpenAI-compatible</option>
        </select>
        <input id="ai-provider-name" required placeholder="Name" value={name()} onInput={(e) => setName(e.currentTarget.value)} />
        <input required placeholder={kind() === "anthropic" ? "claude-opus-5-5" : "gpt-4o, llama3.1, ..."} aria-label="Model" value={model()} onInput={(e) => setModel(e.currentTarget.value)} />
        <input type="url" placeholder={kind() === "anthropic" ? "https://api.anthropic.com (default)" : "https://api.openai.com/v1 (default)"} aria-label="Base URL" value={baseUrl()} onInput={(e) => setBaseUrl(e.currentTarget.value)} />
        <input type="password" autocomplete="off" placeholder="API key" aria-label="API key" value={key()} onInput={(e) => setKey(e.currentTarget.value)} />
        <div class="form-actions"><Button size="sm" type="submit">Add model</Button></div>
      </form>
    </div>
  );
}

function Servers(props: { store: Store; servers: AiServer[]; enabled: boolean; onChange: (list: AiServer[]) => void; replace: (s: AiServer) => void; reload: () => void }) {
  const api = () => props.store.api;
  const [name, setName] = createSignal("");
  const [url, setUrl] = createSignal("");
  const [auth, setAuth] = createSignal<AiServer["auth_kind"]>("oauth");
  const [headerName, setHeaderName] = createSignal("Authorization");
  const [headerValue, setHeaderValue] = createSignal("");
  const [open, setOpen] = createSignal<string | null>(null);

  async function add(e: SubmitEvent) {
    e.preventDefault();
    const ok = await attempt(async () => {
      const header = auth() === "header" ? { header_name: headerName().trim(), header_value: headerValue() } : {};
      const server = await api().createAiServer({ name: name().trim(), url: url().trim(), auth_kind: auth(), ...header });
      props.onChange([...props.servers, server]);
      if (!props.enabled) return;
      if (server.auth_kind === "oauth") await signIn(server);
      else await refresh(server);
    });
    if (ok) { setName(""); setUrl(""); setHeaderValue(""); }
  }
  async function refresh(s: AiServer) {
    try {
      props.replace(await api().refreshAiServer(s.id));
    } catch (e) {
      note((e as Error).message, "error");
      props.reload();
    }
  }
  // OAuth runs in the system browser; the list is read again when the
  // window gets focus back.
  async function signIn(s: AiServer) {
    await attempt(async () => {
      const { url } = await api().aiServerSignIn(s.id);
      await openExternal(url);
      window.addEventListener("focus", props.reload, { once: true });
    });
  }
  async function allow(s: AiServer, tool: string, on: boolean) {
    const allowed = s.tools.filter((t) => (t.name === tool ? on : t.allowed)).map((t) => t.name);
    if (!(await attempt(async () => props.replace(await api().updateAiServer(s.id, { allowed_tools: allowed }))))) props.reload();
  }
  async function remove(s: AiServer) {
    if (!(await confirm(`Remove ${s.name}?`, { body: "Its saved sign-in is deleted.", action: "Remove", danger: true }))) return;
    if (await attempt(() => api().deleteAiServer(s.id))) props.onChange(props.servers.filter((x) => x.id !== s.id));
  }
  const hint = (s: AiServer) => [SERVER_STATUS[s.status], s.url, s.tools.length ? `${s.tools.length} tools` : null, s.last_error].filter(Boolean).join(" · ");

  return (
    <div class="group">
      <h2>MCP servers</h2>
      <For each={props.servers}>{(s) => (
        <>
          <Row label={s.name} hint={hint(s)}>
            <div class="row">
              <Show when={s.tools.length}>
                <Button size="sm" variant="outline" aria-expanded={open() === s.id} onClick={() => setOpen(open() === s.id ? null : s.id)}>Tools</Button>
              </Show>
              <Show when={s.auth_kind === "oauth"}>
                <Button size="sm" variant="outline" disabled={!props.enabled} onClick={() => signIn(s)}>{s.status === "needs_sign_in" ? "Sign in" : "Sign in again"}</Button>
              </Show>
              <Button size="sm" variant="outline" disabled={!props.enabled} onClick={() => refresh(s)}>Refresh</Button>
              <Button size="sm" variant="outline" onClick={() => attempt(async () => props.replace(await api().updateAiServer(s.id, { enabled: !s.enabled })))}>
                {s.enabled ? "Turn off" : "Turn on"}
              </Button>
              <Button size="sm" variant="destructive" onClick={() => remove(s)}>Remove</Button>
            </div>
          </Row>
          <Show when={open() === s.id}>
            <ul class="ai-tools">
              <For each={s.tools}>{(t) => (
                <li>
                  <label class="row">
                    <input type="checkbox" checked={t.allowed} onChange={(e) => allow(s, t.name, e.currentTarget.checked)} />
                    <code>{t.name}</code>
                    <span class="muted">{t.allowed ? "runs without asking" : "asks first"}{t.read_only ? " · the server says it only reads" : ""}</span>
                  </label>
                  <Show when={t.description}><div class="hint">{t.description}</div></Show>
                </li>
              )}</For>
            </ul>
          </Show>
        </>
      )}</For>
      <form class="row block ai-form" onSubmit={add}>
        <div>
          <label for="ai-server-name">Add an MCP server</label>
          <div class="hint">A streamable HTTP MCP server, such as Slack, Notion, Linear or GitHub. Its tools ask you before each call until you allow them under Tools.</div>
        </div>
        <input id="ai-server-name" required placeholder="Name" value={name()} onInput={(e) => setName(e.currentTarget.value)} />
        <input type="url" required placeholder="https://mcp.example.com/mcp" aria-label="Server URL" value={url()} onInput={(e) => setUrl(e.currentTarget.value)} />
        <select aria-label="Sign-in" value={auth()} onChange={(e) => setAuth(e.currentTarget.value as AiServer["auth_kind"])}>
          <option value="oauth">OAuth sign-in</option>
          <option value="header">Header or token</option>
          <option value="none">None</option>
        </select>
        <Show when={auth() === "header"}>
          <input required placeholder="Header" aria-label="Header name" value={headerName()} onInput={(e) => setHeaderName(e.currentTarget.value)} />
          <input type="password" required autocomplete="off" placeholder="Bearer ..." aria-label="Header value" value={headerValue()} onInput={(e) => setHeaderValue(e.currentTarget.value)} />
        </Show>
        <div class="form-actions"><Button size="sm" type="submit">Add server</Button></div>
      </form>
    </div>
  );
}

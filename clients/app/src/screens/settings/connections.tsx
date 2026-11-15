import { createSignal, For, onMount, Show, Switch, Match } from "solid-js";
import type { Store } from "../../store";
import type { ConnectionSetting, Provider } from "../../types";
import { Button } from "~/ui/button";
import { attempt, note } from "../../notify";
import { fmtRelative } from "../../format";
import { openExternal } from "../../platform";
import { confirm } from "../confirm";
import { Row } from "./row";

// The server's connection providers, read on mount.
function useProviders(store: Store) {
  const [providers, setProviders] = createSignal<Provider[] | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  async function load() {
    try {
      setProviders(await store.api.connections());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  onMount(load);
  const replace = (next: Provider) => setProviders((list) => (list || []).map((p) => (p.provider === next.provider ? next : p)));
  return { providers, error, load, replace };
}

async function syncNow(store: Store, p: Provider) {
  const ok = await attempt(() => store.api.syncConnection(p.provider));
  if (ok) note("Sync started");
  return ok;
}

function status(p: Provider) {
  const c = p.connection!;
  const parts = [];
  if (c.team_name) parts.push(`${c.team_name}.`);
  parts.push(c.last_synced_at ? `Synced ${fmtRelative(c.last_synced_at)}.` : "Not synced yet.");
  if (c.last_error) parts.push(c.last_error);
  return parts.join(" ");
}

// The calendar providers, each with Sync now once connected. Connecting
// and disconnecting stay in Settings, Integrations.
export function CalendarSources(props: { store: Store; onSynced?: () => void }) {
  const { providers, error, load } = useProviders(props.store);
  const calendars = () => (providers() || []).filter((p) => p.provider.endsWith("calendar"));
  async function sync(p: Provider) {
    if (!(await syncNow(props.store, p))) return;
    await load();
    props.onSynced?.();
  }
  return (
    <div class="stack">
      <Show when={!error()} fallback={<div class="error">{error()}</div>}>
        <Show when={providers()} fallback={<div class="muted">Loading</div>}>
          <Show when={calendars().length} fallback={<div class="muted">This server offers no calendars to connect.</div>}>
            <For each={calendars()}>{(p) => (
              <Row label={p.name} hint={p.connection ? status(p) : p.configured ? "Not connected" : "Not set up on this server"}>
                <Show when={p.connection}>
                  <Button size="sm" variant="outline" onClick={() => sync(p)}>Sync now</Button>
                </Show>
              </Row>
            )}</For>
          </Show>
        </Show>
      </Show>
      <div class="muted">Connect or disconnect a calendar under Settings, Integrations.</div>
    </div>
  );
}

export function Connections(props: { store: Store }) {
  const { providers, error, load, replace } = useProviders(props.store);

  // OAuth runs in the system browser; the list is re-read when the window
  // gets focus again, which is when the person comes back from it.
  async function connect(p: Provider) {
    await attempt(async () => {
      const { url } = await props.store.api.connect(p.provider);
      await openExternal(url);
      window.addEventListener("focus", load, { once: true });
    });
  }
  async function disconnect(p: Provider) {
    if (!(await confirm(`Disconnect ${p.name}?`, { body: "Synced items stay.", action: "Disconnect", danger: true }))) return;
    if (await attempt(() => props.store.api.disconnect(p.provider))) replace({ ...p, connection: null });
  }
  async function setSetting(p: Provider, key: string, value: string | boolean) {
    await attempt(async () => replace(await props.store.api.updateConnection(p.provider, { [key]: value })));
  }
  return (
    <Show when={!error()} fallback={<div class="empty error">{error()}</div>}>
      <For each={providers() || []}>{(p) => (
        <>
          <Row label={p.connection ? `${p.name} (${p.connection.status})` : p.name} hint={p.connection ? status(p) : p.summary}>
            <div class="row">
              <Switch fallback={<span class="muted" title="Set the provider credentials on the server">Not set up on this server</span>}>
                <Match when={p.connection}>
                  <Button size="sm" variant="outline" onClick={() => syncNow(props.store, p)}>Sync now</Button>
                  <Button size="sm" variant="destructive" onClick={() => disconnect(p)}>Disconnect</Button>
                </Match>
                <Match when={p.configured}>
                  <Button size="sm" onClick={() => connect(p)}>Connect</Button>
                </Match>
              </Switch>
            </div>
          </Row>
          <Show when={p.connection}>
            <For each={p.settings}>{(spec: ConnectionSetting) => (
              <Row label={spec.label}>
                <Show
                  when={spec.type === "boolean"}
                  fallback={<input type="text" value={String(p.connection!.settings[spec.key] ?? "")} onChange={(e) => setSetting(p, spec.key, e.currentTarget.value)} />}
                >
                  <input type="checkbox" checked={p.connection!.settings[spec.key] === true} onChange={(e) => setSetting(p, spec.key, e.currentTarget.checked)} />
                </Show>
              </Row>
            )}</For>
          </Show>
        </>
      )}</For>
    </Show>
  );
}

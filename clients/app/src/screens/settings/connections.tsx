import { For, Show, Switch, Match, onCleanup } from "solid-js";
import type { Store } from "../../store";
import type { ConnectionSetting, Provider } from "../../types";
import { Button } from "~/ui/button";
import { attempt, notice } from "../../notify";
import { fmtRelative } from "../../format";
import { openExternal } from "../../platform";
import { confirm } from "../confirm";
import { Row, SettingsList, useLoad } from "./row";
import { PrefRow } from "./prefs";

// The server's connection statuses.
const STATUS: Record<string, { label: string; tone: string }> = {
  connected: { label: "Connected", tone: "ok" },
  error: { label: "Sync failed", tone: "danger" },
  expired: { label: "Sign-in expired", tone: "warn" }
};

function ConnectionChip(props: { status: string }) {
  return <span class={`chip ${STATUS[props.status]?.tone ?? ""}`}>{STATUS[props.status]?.label ?? props.status}</span>;
}

function useProviders(store: Store) {
  const { value: providers, setValue: setProviders, error, load } = useLoad(() => store.api.connections());
  const replace = (next: Provider) => setProviders((list) => (list || []).map((p) => (p.provider === next.provider ? next : p)));
  return { providers, error, load, replace };
}

async function syncNow(store: Store, p: Provider) {
  const ok = await attempt(() => store.api.syncConnection(p.provider));
  if (ok) notice({ text: "Sync started" });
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
export function CalendarSources(props: { store: Store; onSynced?: () => void; onLeave?: () => void }) {
  const { providers, error, load } = useProviders(props.store);
  const calendars = () => (providers() || []).filter((p) => p.provider.endsWith("calendar"));
  async function sync(p: Provider) {
    if (!(await syncNow(props.store, p))) return;
    await load();
    props.onSynced?.();
  }
  return (
    <div class="stack">
      <SettingsList items={providers() && calendars()} error={error()} retry={load} empty="This server offers no calendars to connect." label="Calendars">{(p) => (
        <Row label={p.name} hint={p.connection ? status(p) : p.configured ? "Not connected" : "Not set up on this server"}>
          <Show when={p.connection}>
            <Button size="sm" variant="outline" onClick={() => sync(p)}>Sync now</Button>
          </Show>
        </Row>
      )}</SettingsList>
      <div class="muted">Connect or disconnect a calendar under <a href="#/settings/integrations" onClick={() => props.onLeave?.()}>Settings, Integrations</a>.</div>
    </div>
  );
}

// OAuth runs in the system browser; the list is re-read each time the
// window gets focus again after a connect, since the first return may
// come before the person has finished there.
function useConnect(store: Store, load: () => unknown) {
  let listening = false;
  onCleanup(() => window.removeEventListener("focus", load));
  return async (p: Provider) => {
    await attempt(async () => {
      const { url } = await store.api.connect(p.provider);
      await openExternal(url);
      if (!listening) window.addEventListener("focus", load);
      listening = true;
    });
  };
}

// One provider's row with Connect, or nothing when this server has no
// credentials for it. Syncing and disconnecting stay in Settings.
export function ProviderConnect(props: { store: Store; provider: string }) {
  const { providers, load } = useProviders(props.store);
  const connect = useConnect(props.store, load);
  const p = () => providers()?.find((x) => x.provider === props.provider && (x.configured || x.connection));
  return (
    <Show when={p()}>{(p) => (
      <Row label={p().name} hint={p().connection ? status(p()) : p().summary}>
        <Show when={p().connection} fallback={<Button size="sm" variant="outline" onClick={() => connect(p())}>Connect</Button>}>{(c) => <ConnectionChip status={c().status} />}</Show>
      </Row>
    )}</Show>
  );
}

export function Connections(props: { store: Store }) {
  const { providers, error, load, replace } = useProviders(props.store);
  const connect = useConnect(props.store, load);
  async function disconnect(p: Provider) {
    if (!(await confirm(`Disconnect ${p.name}?`, { body: "Synced items stay.", action: "Disconnect", danger: true }))) return;
    if (await attempt(() => props.store.api.disconnect(p.provider))) replace({ ...p, connection: null });
  }
  async function setSetting(p: Provider, key: string, value: string | boolean) {
    await attempt(async () => replace(await props.store.api.updateConnection(p.provider, { [key]: value })));
  }
  async function sync(p: Provider) {
    if (await syncNow(props.store, p)) await load();
  }
  // Integrations this server has no credentials for can't be connected, so
  // they are named once below instead of listed with nothing to press.
  const offered = () => providers()?.filter((p) => p.configured || p.connection);
  const missing = () => (providers() || []).filter((p) => !p.configured && !p.connection).map((p) => p.name);
  return (
    <>
    <SettingsList items={offered()} error={error()} retry={load} empty="No integrations to connect" label="Integrations">{(p) => (
      <>
        <Row label={p.name} hint={p.connection ? status(p) : p.summary}>
          <div class="row">
            <Switch>
              <Match when={p.connection}>{(c) => (
                <>
                  <ConnectionChip status={c().status} />
                  <Button size="sm" variant="outline" onClick={() => sync(p)}>Sync now</Button>
                  <Button size="sm" variant="outline" onClick={() => disconnect(p)}>Disconnect</Button>
                </>
              )}</Match>
              <Match when={p.configured}>
                <Button size="sm" variant="outline" onClick={() => connect(p)}>Connect</Button>
              </Match>
            </Switch>
          </div>
        </Row>
        <Show when={p.connection}>
          <For each={p.settings}>{(spec: ConnectionSetting) => (
            <Row label={spec.label} for={`${p.provider}-${spec.key}`}>
              <Show
                when={spec.type === "boolean"}
                fallback={<input type="text" id={`${p.provider}-${spec.key}`} value={String(p.connection!.settings[spec.key] ?? "")} onChange={(e) => setSetting(p, spec.key, e.currentTarget.value)} />}
              >
                <input type="checkbox" id={`${p.provider}-${spec.key}`} checked={p.connection!.settings[spec.key] === true} onChange={(e) => setSetting(p, spec.key, e.currentTarget.checked)} />
              </Show>
            </Row>
          )}</For>
        </Show>
      </>
    )}</SettingsList>
    <Show when={missing().length}>
      <p class="hint" title="Set the provider credentials on the server">Not set up on this server: {missing().join(", ")}</p>
    </Show>
    <Show when={offered()?.some((p) => p.connection)}>
      <PrefRow store={props.store} name="sync_interval_minutes" label="Sync every" />
    </Show>
    </>
  );
}

import { Show, onCleanup } from "solid-js";
import { useStore } from "../../solid";
import type { Store } from "../../store";
import type { Provider } from "../../types";
import { Button } from "~/ui/button";
import { attempt, notice } from "../../notify";
import { fmtRelative } from "../../format";
import { openExternal } from "../../platform";
import { Row, SettingsList, useLoad } from "./row";

// The server's connection statuses.
const STATUS: Record<string, { label: string; tone: string }> = {
  connected: { label: "Connected", tone: "ok" },
  error: { label: "Sync failed", tone: "danger" },
  expired: { label: "Sign-in expired", tone: "warn" }
};

export function ConnectionChip(props: { status: string }) {
  return <span class={`chip ${STATUS[props.status]?.tone ?? ""}`}>{STATUS[props.status]?.label ?? props.status}</span>;
}

function useProviders(store: Store) {
  const { value: providers, error, load } = useLoad(() => store.api.connections());
  return { providers, error, load };
}

export async function syncNow(store: Store, p: Provider) {
  const ok = await attempt(() => store.api.syncConnection(p.provider));
  if (ok) notice({ text: "Sync started" });
  return ok;
}

export function status(p: Provider) {
  const c = p.connection!;
  const parts = [];
  if (c.team_name) parts.push(`${c.team_name}.`);
  parts.push(c.last_synced_at ? `Synced ${fmtRelative(c.last_synced_at)}.` : "Not synced yet.");
  if (c.last_error) parts.push(c.last_error);
  return parts.join(" ");
}

// The calendar providers, each with Sync now once connected, for the owner
// and admins: the server refuses it from anyone else. Connecting and
// disconnecting stay in Settings, Integrations.
export function CalendarSources(props: { store: Store; onSynced?: () => void; onLeave?: () => void }) {
  const store = useStore(props.store);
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
          <Show when={p.connection && store().manager}>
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
export function useConnect(load: () => unknown) {
  let listening = false;
  onCleanup(() => window.removeEventListener("focus", load));
  return (start: () => Promise<{ url: string }>) => attempt(async () => {
    const { url } = await start();
    await openExternal(url);
    if (!listening) window.addEventListener("focus", load);
    listening = true;
  });
}

// One provider's row with Connect, or nothing when this server has no
// credentials for it. Syncing and disconnecting stay in Settings.
export function ProviderConnect(props: { store: Store; provider: string }) {
  const { providers, load } = useProviders(props.store);
  const connect = useConnect(load);
  const p = () => providers()?.find((x) => x.provider === props.provider && (x.configured || x.connection));
  return (
    <Show when={p()}>{(p) => (
      <Row label={p().name} hint={p().connection ? status(p()) : p().summary}>
        <Show when={p().connection} fallback={<Button size="sm" variant="outline" onClick={() => connect(() => props.store.api.connect(p().provider))}>Connect</Button>}>{(c) => <ConnectionChip status={c().status} />}</Show>
      </Row>
    )}</Show>
  );
}

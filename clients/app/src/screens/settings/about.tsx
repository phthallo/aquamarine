import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { useStore } from "../../solid";
import type { Store } from "../../store";
import { Button } from "~/ui/button";
import { attempt, note } from "../../notify";
import { fmtRelative } from "../../format";
import { inTauri, reloadApp } from "../../platform";
import {
  CLIENT_VERSION, clearFailures, diagnosticsReport, onFailures, recentFailures, serverNewer, short, staleClient, versionLine,
  type Failure, type ServerVersion
} from "../../diagnostics";
import { Row } from "./row";

export function reportFor(store: Store, server: ServerVersion | null) {
  return diagnosticsReport({
    platform: inTauri() ? "desktop (Tauri)" : "web",
    userAgent: navigator.userAgent,
    server,
    workspaceId: store.accountId,
    online: !store.offline,
    syncing: store.syncing,
    syncedAt: store.syncedAt,
    pending: store.pending
  });
}

const [serverVersion, setServerVersion] = createSignal<ServerVersion | null>(null);
const [serverVersionFailed, setServerVersionFailed] = createSignal(false);
let checkedAt = 0;

// Shared by About and the status bar: at most one request per five minutes
// unless forced.
export function checkServerVersion(store: Store, force = false) {
  if (!force && Date.now() - checkedAt < 5 * 60_000) return;
  checkedAt = Date.now();
  Promise.resolve().then(() => store.api.serverVersion()).then(
    (v) => { setServerVersion(v); setServerVersionFailed(false); },
    () => setServerVersionFailed(true)
  );
}

// A desktop build ships on its own schedule, so only a web tab is stale.
export const updateAvailable = () => staleClient(serverVersion()) && !inTauri();

export function versionsTitle() {
  const server = serverVersion();
  return `Client ${versionLine(CLIENT_VERSION)} · Server ${server ? versionLine(server) : "unknown"}`;
}

export async function copyDiagnostics(store: Store, server?: ServerVersion | null) {
  const version = server !== undefined ? server : await store.api.serverVersion().catch(() => null);
  await attempt(async () => {
    await navigator.clipboard.writeText(reportFor(store, version));
    note("Diagnostics copied");
  });
}

const time = (at: Date) => at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function FailureLine(props: { failure: Failure }) {
  const f = props.failure;
  return f.kind === "request" ? (
    <li>
      <span class="at">{time(f.at)}</span> {f.method} {f.path} <strong>{f.status || "no answer"}</strong> {f.ms} ms
      <Show when={f.requestId}><span class="id"> {f.requestId}</span></Show>
    </li>
  ) : (
    <li><span class="at">{time(f.at)}</span> {f.message}<Show when={f.stack[0]}><span class="id"> {f.stack[0]}</span></Show></li>
  );
}

export function About(props: { store: Store }) {
  const store = useStore(props.store);
  const server = serverVersion;
  const [failures, setFailures] = createSignal(recentFailures());
  onMount(() => checkServerVersion(props.store, true));
  onCleanup(onFailures(() => setFailures(recentFailures())));
  return (
    <>
      <div class="group about">
        <Row label="Client"><span class="version">{versionLine(CLIENT_VERSION)}</span></Row>
        <Row label="Server">
          <span class="version">{server() ? versionLine(server()!) : serverVersionFailed() ? "Unreachable" : "Loading"}</span>
        </Row>
        <Show when={updateAvailable()}>
          <Row label="The server has a different version" hint={`This tab runs ${short(CLIENT_VERSION.commit)}; the server has ${short(server()!.web_commit || server()!.commit)}.`}>
            <Button size="sm" onClick={reloadApp}>Reload</Button>
          </Row>
        </Show>
        <Show when={inTauri() && serverNewer(server())}>
          <Row label="The server is newer than this app" />
        </Show>
      </div>
      <div class="group about">
        <h2>Diagnostics</h2>
        <Row label="Connection"><span class="muted">{store().offline ? "Offline" : store().syncing ? "Online, syncing" : "Online"}</span></Row>
        <Row label="Last sync"><span class="muted">{store().syncedAt ? fmtRelative(store().syncedAt!.toISOString()) : "never"}</span></Row>
        <Row label="Waiting to send"><span class="muted">{store().pending}</span></Row>
        <Row label="Copy diagnostics" hint="Versions, workspace id, connection and recent failures. No tokens, emails or note text.">
          <Button size="sm" variant="outline" onClick={() => copyDiagnostics(props.store, server())}>Copy</Button>
        </Row>
        <Row label="Recent failures" hint={failures().length ? null : "None since this window opened"}>
          <Show when={failures().length}>
            <Button size="sm" variant="outline" onClick={clearFailures}>Clear</Button>
          </Show>
        </Row>
        <Show when={failures().length}>
          <ol class="failure-log">
            <For each={[...failures()].reverse()}>{(f) => <FailureLine failure={f} />}</For>
          </ol>
        </Show>
      </div>
    </>
  );
}

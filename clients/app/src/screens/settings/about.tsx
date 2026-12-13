import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { useStore } from "../../solid";
import type { Store } from "../../store";
import { Button } from "~/ui/button";
import { attempt, note } from "../../notify";
import { fmtRelative } from "../../format";
import { inTauri, inTauriMobile, openExternal, reloadApp } from "../../platform";
import {
  bugReportUrl, CLIENT_VERSION, clearFailures, diagnosticsReport, onFailures, recentFailures, serverNewer, staleClient, versionLine,
  type Failure, type ServerVersion
} from "../../diagnostics";
import { Row } from "./row";
import { unencrypted, UNENCRYPTED } from "../../api";

export function reportFor(store: Store, server: ServerVersion | null) {
  return diagnosticsReport({
    platform: inTauriMobile() ? "Android (Tauri)" : inTauri() ? "desktop (Tauri)" : "web",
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

// Versions, and the state of sync with the server.
export function About(props: { store: Store }) {
  const store = useStore(props.store);
  const server = serverVersion;
  onMount(() => checkServerVersion(props.store, true));
  const status = () => {
    const s = store();
    const state = s.offline ? "Offline" : s.syncing ? "Syncing" : `Synced ${s.syncedAt ? fmtRelative(s.syncedAt.toISOString()) : "never"}`;
    return s.pending ? `${state}, ${s.pending} waiting to send` : state;
  };
  const [bugHint, setBugHint] = createSignal("Copies diagnostics and opens a GitHub issue.");
  // Copy before opening: the new tab takes focus, and the clipboard refuses
  // writes from a page without it.
  async function reportBug() {
    try {
      await navigator.clipboard.writeText(reportFor(props.store, server()));
      setBugHint("Diagnostics copied. Paste them into the form.");
    } catch {
      setBugHint("Diagnostics weren't copied. Copy them from Developer → Diagnostics and paste them into the form.");
    }
    await attempt(() => openExternal(bugReportUrl(CLIENT_VERSION, inTauri() ? "desktop" : "web")));
  }
  return (
    <>
      <div class="group about">
        <Row label="Client"><span class="version">{versionLine(CLIENT_VERSION)}</span></Row>
        <Row label="Server">
          <span class="version">{server() ? versionLine(server()!) : serverVersionFailed() ? "Unreachable" : "Loading"}</span>
        </Row>
        <Row label="Bugs" hint={bugHint()}>
          <Button size="sm" variant="outline" onClick={reportBug}>Report a bug</Button>
        </Row>
        <Show when={updateAvailable()}>
          <Row label="Update available" hint="Reload to use the version the server has.">
            <Button size="sm" onClick={reloadApp}>Reload</Button>
          </Row>
        </Show>
        <Show when={inTauri() && serverNewer(server())}>
          <Row label="Update available" hint={`The server is newer than this app. Install the latest ${inTauriMobile() ? "Android" : "desktop"} app to match it.`} />
        </Show>
      </div>
      <div class="group">
        <h2>Sync</h2>
        <Row label={<>{store().server}<Show when={unencrypted(store().server)}><span class="unencrypted-note">{UNENCRYPTED}</span></Show></>} hint={store().error || status()}>
          <Button size="sm" variant="outline" onClick={() => props.store.refresh()} disabled={store().syncing}>{store().syncing ? "Syncing" : "Sync now"}</Button>
        </Row>
      </div>
    </>
  );
}

// What to send with a bug report, on the Developer tab.
export function Diagnostics(props: { store: Store }) {
  const [failures, setFailures] = createSignal(recentFailures());
  onCleanup(onFailures(() => setFailures(recentFailures())));
  return (
    <div class="group about">
      <h2>Diagnostics</h2>
      <Row label="Copy diagnostics" hint="Versions, workspace id, connection and recent failures. No tokens, emails or note text.">
        <Button size="sm" variant="outline" onClick={() => copyDiagnostics(props.store, serverVersion() ?? undefined)}>Copy</Button>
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
  );
}

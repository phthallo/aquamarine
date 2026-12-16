import { createSignal, For, lazy, onCleanup, onMount, Show } from "solid-js";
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
import { Row, SwitchRow } from "./row";
import {
  clearWaiting, CRASH_HINT, CRASH_QUESTION, crashReports, deleteWaiting, onCrashReports, type CrashReport
} from "../../crash_queue";
import { unencrypted, UNENCRYPTED } from "../../api";
import { checkOfflineShell } from "../../offline_shell";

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
    (v) => { setServerVersion(v); setServerVersionFailed(false); if (staleClient(v)) checkOfflineShell(); },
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
  // Requests for an account waiting for an operator, shown on the way to
  // Server stats.
  const [waiting, setWaiting] = createSignal(0);
  onMount(() => {
    if (!props.store.operator) return;
    props.store.api.adminSignups().then((s) => setWaiting(s.requests.filter((r) => !r.approved_at).length), () => {});
  });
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
    await attempt(() => openExternal(bugReportUrl(CLIENT_VERSION)));
  }
  return (
    <>
      <div class="group about">
        <Row label="Client"><span class="version">{versionLine(CLIENT_VERSION)}</span></Row>
        <Row label="Server">
          <span class="version">{server() ? versionLine(server()!) : serverVersionFailed() ? "Unreachable" : "Loading"}</span>
        </Row>
        <Show when={store().operator}>
          <Row label="Server stats" hint={waiting() ? `${waiting()} access request${waiting() === 1 ? "" : "s"} waiting` : null}>
            <Button size="sm" variant="outline" onClick={() => { window.location.hash = "#/server-stats"; }}>Open</Button>
          </Row>
        </Show>
        <Row label="Bugs" hint={bugHint()}>
          <Button size="sm" variant="outline" onClick={reportBug}>Report a bug</Button>
        </Row>
        <Show when={updateAvailable()}>
          <Row label="Update available" hint="Reload to get the latest version.">
            <Button size="sm" onClick={reloadApp}>Reload</Button>
          </Row>
        </Show>
        <Show when={inTauri() && serverNewer(server())}>
          <Row label="Update available" hint={`The server is newer than this app. Install the latest ${inTauriMobile() ? "Android" : "desktop"} app to match it.`}>
            <Button size="sm" variant="outline" onClick={() => void openExternal(`${store().server}/download`)}>Download</Button>
          </Row>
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

function ReportLine(props: { report: CrashReport; onDelete?: () => void }) {
  const top = () => props.report.frames[0];
  return (
    <li>
      <details>
        <summary>{props.report.error_name}<Show when={top()}><span class="id"> {top()!.file}:{top()!.line}</span></Show></summary>
        <pre>{JSON.stringify(props.report, null, 2)}</pre>
      </details>
      <Show when={props.onDelete}>
        <Button size="sm" variant="ghost" onClick={props.onDelete}>Delete</Button>
      </Show>
    </li>
  );
}

// The crash report setting, and every report kept on this device exactly
// as it will be or was sent.
function CrashReports(props: { store: Store }) {
  const store = useStore(props.store);
  const [kept, setKept] = createSignal(crashReports());
  onCleanup(onCrashReports(() => setKept(crashReports())));
  async function toggle(on: boolean) {
    if (!on) clearWaiting();
    await attempt(() => props.store.setDiagnosticsConsent(on ? "granted" : "declined"));
  }
  return (
    <>
      <SwitchRow label={CRASH_QUESTION} hint={CRASH_HINT} checked={store().diagnosticsConsent === "granted"} onChange={toggle} />
      <Show when={kept().waiting.length}>
        <Row label="Waiting to send" hint="Sent the next time the app starts." />
        <ol class="failure-log">
          <For each={kept().waiting}>{(r) => <ReportLine report={r} onDelete={() => deleteWaiting(r.id)} />}</For>
        </ol>
      </Show>
      <Show when={kept().sent.length}>
        <Row label="Sent reports" />
        <ol class="failure-log">
          <For each={[...kept().sent].reverse()}>{(r) => <ReportLine report={r} />}</For>
        </ol>
      </Show>
    </>
  );
}

// This file loads at startup; the probe only when Diagnostics opens.
const DeviceProbe = lazy(() => import("./device_probe"));

// What to send with a bug report, on the Developer tab.
export function Diagnostics(props: { store: Store }) {
  const [failures, setFailures] = createSignal(recentFailures());
  onCleanup(onFailures(() => setFailures(recentFailures())));
  return (
    <>
      <div class="group about">
        <h2>Diagnostics</h2>
        <CrashReports store={props.store} />
        <Row label="Copy diagnostics" hint="No tokens, emails or note text.">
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
      <DeviceProbe />
    </>
  );
}

// The server's version, for About and the status bar, and the diagnostics
// report. Apart from about.tsx so the shell loads it without the About screen.
import { createSignal } from "solid-js";
import type { Store } from "../../store";
import { attempt, notice } from "../../notify";
import { inTauri, inTauriMobile } from "../../platform";
import { CLIENT_VERSION, diagnosticsReport, staleClient, versionLine, type ServerVersion } from "../../diagnostics";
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
export { serverVersion, serverVersionFailed };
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
    notice({ text: "Diagnostics copied" });
  });
}

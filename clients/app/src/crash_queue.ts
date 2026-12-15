// The crash reports kept on this device: those waiting for the next start
// of the app and the last ones sent, each exactly as it is or was sent.
// crash_report.ts fills it; Settings > About shows it. No WebAssembly here,
// so the settings screen can read it without loading the scrub.

export interface CrashFrame { function: string; file: string; line: number; column: number }
export interface CrashReport {
  id: string;
  error_name: string;
  message?: string | null;
  status?: number | null;
  frames: CrashFrame[];
  screen: string;
  breadcrumbs: { method: string; path: string; status: number; ms: number }[];
  app_version: string;
  app_commit: string;
  platform: string;
  os: string;
  browser?: string | null;
  pages_sealed: boolean;
}

export interface Kept { waiting: CrashReport[]; sent: CrashReport[] }

// The question, the same in onboarding and Settings > About. Raise
// DIAGNOSTICS_CONSENT_VERSION (crates/aquamarine-core/src/api/workspace.rs)
// when it changes.
export const CRASH_QUESTION = "Send crash reports to the developers";
// What a report holds, also under the notification that asks.
export const CRASH_SCOPE = "Errors and the app version only. Never note text, titles, tags or file names.";
export const CRASH_HINT = `${CRASH_SCOPE} Each report waits until the next start, so you can read or delete it first.`;

const KEY = "aquamarine.crash-reports";
const WAITING = 10;
const SENT = 20;
const listeners = new Set<() => void>();

export function crashReports(): Kept {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) || "null");
    if (kept && Array.isArray(kept.waiting) && Array.isArray(kept.sent)) return kept;
  } catch { /* a damaged entry starts over */ }
  return { waiting: [], sent: [] };
}

function write(kept: Kept) {
  try { localStorage.setItem(KEY, JSON.stringify(kept)); } catch { /* storage full: the change is lost */ }
  for (const fn of listeners) fn();
}

// Calls `fn` after each change; returns the unsubscribe.
export function onCrashReports(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function keepWaiting(report: CrashReport) {
  const kept = crashReports();
  write({ ...kept, waiting: [...kept.waiting, report].slice(-WAITING) });
}

export function deleteWaiting(id: string) {
  const kept = crashReports();
  write({ ...kept, waiting: kept.waiting.filter((r) => r.id !== id) });
}

// For turning reports off: nothing waiting is sent later.
export function clearWaiting() {
  write({ ...crashReports(), waiting: [] });
}

export function markSent(report: CrashReport, sent: boolean) {
  const kept = crashReports();
  write({
    waiting: kept.waiting.filter((r) => r.id !== report.id),
    sent: sent ? [...kept.sent, report].slice(-SENT) : kept.sent
  });
}

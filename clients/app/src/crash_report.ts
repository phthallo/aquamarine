import { crash_scrub } from "./wasm/aquamarine_wasm.js";
import { wasmLoaded, wasmReady } from "./wasm";
import { ApiError } from "./api";
import { CLIENT_VERSION, recentFailures } from "./diagnostics";
import { clientKind, inTauri } from "./platform";
import { clearWaiting, crashReports, keepWaiting, markSent, type CrashFrame, type CrashReport } from "./crash_queue";

// Crash reports for a person who agreed to send them. Each report is
// scrubbed on the device by the server's own rules
// (crates/aquamarine-core/src/api/crash.rs, built as WebAssembly) before it
// is kept, so Settings > About shows exactly what will be sent. A report
// waits on the device until the next start of the app, where the person can
// read or delete it first, and is sent then. Nothing is kept while consent
// is not given.

export interface CrashContext {
  consent: () => "granted" | "declined" | null | undefined;
  pagesSealed: () => boolean;
}

let context: CrashContext | null = null;

export function watchCrashes(ctx: CrashContext) {
  context = ctx;
}

const granted = () => context?.consent() === "granted";

// One stack line from Chrome ("at fn (url:1:2)", "at url:1:2") or Firefox
// and Safari ("fn@url:1:2"). The file is the last part of the URL's path,
// or "blob:" for code from a blob URL (an extension), which the scrub turns
// into "extension".
export function parseFrame(line: string): CrashFrame | null {
  const text = line.trim();
  const m = text.match(/^at\s+(?:(.+?)\s+\()?(.+):(\d+):(\d+)\)?$/) || text.match(/^([^@]*)@(.+):(\d+):(\d+)$/);
  if (!m) return null;
  const location = m[2];
  const file = location.startsWith("blob:") ? "blob:" : location.split(/[?#]/)[0].split("/").pop() || "?";
  return { function: m[1] || "?", file, line: Number(m[3]), column: Number(m[4]) };
}

// "Linux", "Windows", "macOS", "Android 15", "iOS": the family, and the
// major version where the user agent gives one plainly.
export function osOf(ua: string): string {
  const android = ua.match(/Android (\d+)/);
  if (android) return `Android ${android[1]}`;
  if (/iPhone|iPad/.test(ua)) return "iOS";
  if (/Windows/.test(ua)) return "Windows";
  if (/Mac OS X|Macintosh/.test(ua)) return "macOS";
  if (/Linux|X11/.test(ua)) return "Linux";
  return "other";
}

export function browserOf(ua: string): string | null {
  for (const [name, re] of [["Firefox", /Firefox\/(\d+)/], ["Edge", /Edg\/(\d+)/], ["Chrome", /Chrome\/(\d+)/], ["Safari", /Version\/(\d+).*Safari/]] as const) {
    const m = ua.match(re);
    if (m) return `${name} ${m[1]}`;
  }
  return null;
}

// The route's first word, never anything after it (ids, names).
export function screenOf(pathname: string, hash: string): string {
  const route = hash.startsWith("#/") ? hash.slice(2) : pathname.slice(1);
  const first = route.split(/[/?#]/)[0];
  return /^[a-z][a-z_-]{0,30}$/.test(first) ? first : "other";
}

export function buildReport(error: unknown, pagesSealed: boolean): CrashReport {
  const e = error instanceof Error ? error : null;
  const api = error instanceof ApiError ? error : null;
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const kind = clientKind();
  return {
    id: crypto.randomUUID(),
    error_name: api ? "ApiError" : (e?.name || "Error").replace(/[^A-Za-z0-9]/g, "").slice(0, 40) || "Error",
    message: e?.message ?? null,
    status: api ? api.status : null,
    frames: (e?.stack || "").split("\n").map(parseFrame).filter((f): f is CrashFrame => f != null).slice(0, 8),
    screen: screenOf(location.pathname, location.hash),
    breadcrumbs: recentFailures()
      .flatMap((f) => f.kind === "request" ? [{ method: f.method, path: f.path, status: f.status, ms: f.ms }] : [])
      .slice(-10),
    app_version: CLIENT_VERSION.version,
    app_commit: CLIENT_VERSION.commit,
    platform: kind,
    os: osOf(ua),
    browser: kind === "web" ? browserOf(ua) : null,
    pages_sealed: pagesSealed
  };
}

// The report as it would be sent, or null when the rules refuse it.
export function scrub(report: CrashReport): CrashReport | null {
  const out = JSON.parse(crash_scrub(JSON.stringify(report)));
  return out && !out.error ? out : null;
}

// Keeps a scrubbed report of `error` for the next start, when the person
// has agreed. Given every recorded error (diagnostics.ts, onError).
export function capture(error: unknown) {
  if (!context || !granted()) return;
  try {
    keepScrubbed(buildReport(error, context.pagesSealed())).catch(() => {});
  } catch { /* reporting must never raise an error of its own */ }
}

// A report made before the WebAssembly has loaded is scrubbed and kept once
// it has.
async function keepScrubbed(raw: CrashReport) {
  if (!wasmLoaded()) await wasmReady;
  const report = scrub(raw);
  if (report) keepWaiting(report);
}

// Adds what the desktop app wrote for panics in its Rust side
// (src-tauri/src/crash.rs), scrubbed again here.
export function keepPanics(reports: unknown[]) {
  if (!context || !granted()) return;
  for (const raw of reports) {
    keepScrubbed({ ...(raw as CrashReport), pages_sealed: context.pagesSealed() }).catch(() => { /* not a report */ });
  }
}

// At start: sends the reports kept before this run (`earlier`); this run's
// wait for the next start. A report the server refuses for its shape is
// dropped; a 403 means reports are off, so nothing waiting is kept; one
// that could not reach the server waits for the next start.
export async function sendWaiting(send: (report: CrashReport) => Promise<void>, earlier: ReadonlySet<string>) {
  if (!granted()) return;
  for (const report of crashReports().waiting.filter((r) => earlier.has(r.id))) {
    try {
      await send(report);
      markSent(report, true);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status === 0 || e.status >= 500 || e.status === 429) continue;
      if (e.status === 403) { clearWaiting(); return; }
      markSent(report, false);
    }
  }
}

// The desktop app's panic files, read and removed once at start.
export async function pendingPanics(): Promise<unknown[]> {
  if (!inTauri()) return [];
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const files = await invoke<string[]>("crash_pending");
    return files.flatMap((f) => { try { return [JSON.parse(f)]; } catch { return []; } });
  } catch {
    return [];
  }
}

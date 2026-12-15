// The client's version and a log of recent failures, for bug reports. What
// is kept here may be copied into a report someone pastes in public, so
// paths lose their query string and anything token-like, and error text
// loses email addresses, tokens and URL queries.

import { clientKind } from "./platform";

declare const __APP_VERSION__: string;
declare const __APP_COMMIT__: string;
declare const __APP_BUILT_AT__: string;

export const CLIENT_VERSION = {
  version: typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0",
  commit: typeof __APP_COMMIT__ === "string" ? __APP_COMMIT__ : "dev",
  builtAt: typeof __APP_BUILT_AT__ === "string" ? __APP_BUILT_AT__ : null as string | null
};

// GET /version.
export interface ServerVersion {
  version: string;
  commit: string;
  built_at: string | null;
  // The web app build the server hands out, when it has one.
  web_commit: string | null;
}

export type Failure =
  | { kind: "request"; at: Date; method: string; path: string; status: number; requestId: string | null; ms: number }
  | { kind: "error"; at: Date; message: string; stack: string[] };

const KEEP = 50;
const STACK_FRAMES = 5;
const MESSAGE_CHARS = 300;

let failures: Failure[] = [];
const listeners = new Set<() => void>();

function push(failure: Failure) {
  failures = [...failures.slice(-(KEEP - 1)), failure];
  for (const fn of listeners) fn();
}

export function recentFailures(): readonly Failure[] { return failures; }

export function clearFailures() {
  failures = [];
  for (const fn of listeners) fn();
}

// Calls `fn` after each change; returns the unsubscribe.
export function onFailures(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A path segment that could be a credential: a long run without dots (file
// names have them) that is not a record id, a long dotted part (a JWT), a
// run of digits (a sign-in code), or anything with an `@`.
function secretSegment(segment: string) {
  const s = segment.replace(/(:\d+)+\)?$/, "");
  if (UUID.test(s)) return false;
  return (s.length >= 20 && !s.includes(".")) || s.split(".").some((part) => part.length >= 32) ||
    /^\d{6,}$/.test(s) || s.includes("@") || /^aqm_/i.test(s);
}

export function cleanPath(url: string): string {
  let path = url.split(/[?#]/)[0];
  path = path.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "");
  return path.split("/").map((s) => (secretSegment(safeDecode(s)) ? ":redacted" : s)).join("/") || "/";
}

function safeDecode(s: string) {
  try { return decodeURIComponent(s); } catch { return s; }
}

export function cleanText(text: string): string {
  return text
    // A URL keeps its path, cleaned, and loses its query.
    .replace(/\b(https?:\/\/[^\s/"'`)]+)(\/[^\s"'`)]*)?/gi, (_, origin: string, rest = "") => origin + (rest ? cleanPath(rest) : ""))
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, "[email]")
    .replace(/\bbearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/\b(token|key|secret|password|code|state|verifier)(["']?\s*[:=]\s*)["']?[^\s"',;&]+/gi, "$1$2[redacted]")
    .replace(/\baqm_[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/[A-Za-z0-9_\-+=]{32,}/g, "[redacted]");
}

export function recordRequestFailure(method: string, url: string, status: number, requestId: string | null, ms: number) {
  push({ kind: "request", at: new Date(), method, path: cleanPath(url), status, requestId: requestId && /^[\w.:-]{1,128}$/.test(requestId) ? requestId : null, ms: Math.round(ms) });
}

// Also given each recorded error as it was thrown: crash_report.ts keeps a
// scrubbed report of it when the person agreed to send them.
const errorListeners = new Set<(error: unknown) => void>();
export function onError(fn: (error: unknown) => void): () => void {
  errorListeners.add(fn);
  return () => errorListeners.delete(fn);
}

export function recordError(error: unknown) {
  for (const fn of errorListeners) fn(error);
  const e = error instanceof Error ? error : null;
  const message = cleanText(String(e ? e.message || e.name : error)).slice(0, MESSAGE_CHARS);
  // Frames only: Chrome starts them with "at ", Firefox and Safari write "fn@url".
  const stack = (e?.stack || "").split("\n").map((l) => l.trim()).filter((l) => /^at\s/.test(l) || /^[^\s@]*@\S+:\d+:\d+$/.test(l)).slice(0, STACK_FRAMES).map(cleanText);
  push({ kind: "error", at: new Date(), message, stack });
}

// Uncaught errors and unhandled rejections land in the log.
export function watchErrors(target: Window = window) {
  target.addEventListener("error", (e) => recordError(e.error ?? e.message));
  target.addEventListener("unhandledrejection", (e) => recordError(e.reason));
}

export const short = (commit: string) => commit.slice(0, 7);

export function versionLine(v: { version: string; commit: string }) {
  return `${v.version} (${short(v.commit)})`;
}

export const REPO = "https://github.com/phthallo/aquamarine";

// The new-issue form with the version and platform filled in. Diagnostics
// never go in the URL: the person reads them before pasting them in public.
export function bugReportUrl(client: { version: string; commit: string }) {
  return `${REPO}/issues/new?template=bug.yml&version=${encodeURIComponent(`v${versionLine(client)}`)}&platform=${clientKind()}`;
}

// True when the server hands out a different web app build than this one,
// so a reload picks up the new one. Dev builds never count.
export function staleClient(server: ServerVersion | null) {
  const served = server?.web_commit || server?.commit;
  if (!served || served === "dev" || CLIENT_VERSION.commit === "dev") return false;
  return short(served) !== short(CLIENT_VERSION.commit);
}

// For the desktop app, which cannot reload into the server's build: a
// different server commit built after this app was.
export function serverNewer(server: ServerVersion | null) {
  if (!server?.built_at || !CLIENT_VERSION.builtAt) return false;
  if (server.commit === "dev" || CLIENT_VERSION.commit === "dev") return false;
  if (short(server.commit) === short(CLIENT_VERSION.commit)) return false;
  return Date.parse(server.built_at) > Date.parse(CLIENT_VERSION.builtAt);
}

export interface ReportContext {
  platform: string;
  userAgent: string;
  server: ServerVersion | null;
  workspaceId: string | null;
  online: boolean;
  syncing: boolean;
  syncedAt: Date | null;
  pending: number;
}

// The plain-text report "Copy diagnostics" copies.
export function diagnosticsReport(ctx: ReportContext, list: readonly Failure[] = failures): string {
  const lines = [
    "Aquamarine diagnostics",
    `Client: ${versionLine(CLIENT_VERSION)}${CLIENT_VERSION.builtAt ? `, built ${CLIENT_VERSION.builtAt}` : ""}`,
    `Server: ${ctx.server ? `${versionLine(ctx.server)}${ctx.server.built_at ? `, built ${ctx.server.built_at}` : ""}` : "unknown"}`,
    ...(ctx.server?.web_commit ? [`Served web app: ${short(ctx.server.web_commit)}`] : []),
    `Platform: ${ctx.platform}`,
    `User agent: ${cleanText(ctx.userAgent)}`,
    `Workspace: ${ctx.workspaceId ?? "none"}`,
    `Connection: ${ctx.online ? "online" : "offline"}${ctx.syncing ? ", syncing" : ""}`,
    `Last sync: ${ctx.syncedAt ? ctx.syncedAt.toISOString() : "never"}`,
    `Waiting to send: ${ctx.pending}`,
    `Reported: ${new Date().toISOString()}`,
    "",
    list.length ? `Recent failures (${list.length}, oldest first):` : "No recent failures.",
    ...list.flatMap((f) => f.kind === "request"
      ? [`${f.at.toISOString()} ${f.method} ${f.path} -> ${f.status || "no answer"} in ${f.ms} ms${f.requestId ? `, request ${f.requestId}` : ""}`]
      : [`${f.at.toISOString()} error: ${f.message}`, ...f.stack.map((l) => `    ${l}`)])
  ];
  return lines.join("\n");
}

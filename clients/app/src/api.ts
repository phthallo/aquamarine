import type { AccessEdit, AgentAccess, Answer, AskSettings, Autoplan, Calendar, CalendarEvent, CalendarFeed, Change, Device, EarlierEvents, FocusSession, FocusThen, GoogleCalendars, Me, MediaPreview, Members, Notification, Page, PageKind, Parsed, Passkey, PasskeyOptions, Project, Provider, Report, Routine, RoutineAttrs, SearchResults, SignInMethodList, StoredAttachment, StoredAttachmentVersion, TagUse, Task, Today, Webhook } from "./types";
import type { PageVersion, PageVersionText, RunAgain, SheetPress } from "./types";
import type { Access, AdminSignups, AdminStats, CrashGroup, LaunchList } from "./types";
import type { Fact, FollowUp, MemberAnswers, Question, SetupState, SetupStep, SetupUpdate } from "./onboarding_plan";
import type { WebSignInProvider, WebSignInStart, Publication, PublicationCheckItem, PublicationSettings, PublishingDomain } from "./types";
import type { AgentInstructionsPanel, AiAction, AnswerSheet, AiContext, AiConversation, AiProvider, AiRun, AiServer, AiService, AiSettings, AiSuggestionAnswer, AiSuggestionRequest, LeftOffItem, AiWebSearch, JournalCapture, JournalSource, ReplyThread, NoteComment, NoteCommentData, SuggestionDecision, Workflow, WorkflowAttrs, WorkflowKeyEntry, WorkflowKeyHolder, WorkflowTool, DeviceContextIds, DeviceContextReach, DeviceFailure, DeviceLoopOffer, DeviceToolCall, DeviceToolResult, DueWorkflow, GoalKeeper, ProviderKey, RepeatedRun, Runner, WebWatch } from "./types";
import type { WorkflowKeyGrant } from "./account_keys";
import type { WorkflowVersion } from "./workflow_export";
import type { Sealing } from "./sealing";
import type { ViewChanges } from "./store/shared";
import type { ScreenReport } from "./screen_report";
import { filterParams, type SearchFilters } from "./search_filters";
import { recordRequestFailure, type ServerVersion } from "./diagnostics";
import type { UploadInit } from "./lib/upload_fetch";
import { clientKind } from "./platform";

// Plain http only to this machine or the local network: across the internet
// the token and note text would travel unencrypted.
export function secureAddress(address: string) {
  try {
    const url = new URL(address);
    return url.protocol === "https:" || (url.protocol === "http:" && localHost(url.hostname));
  } catch {
    return false;
  }
}

export const SERVER_ADDRESS_FORMAT = "Enter your server's address, starting with https:// or http://";

// A server may be reached over plain http anywhere; `unencrypted` flags it.
// Extension code still needs `secureAddress`, since a swapped download runs.
export function serverAddress(address: string) {
  try {
    const url = new URL(address);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

export const UNENCRYPTED ="Not encrypted: anyone on the network can read what's sent.";

// Plain http to a host other than this machine, a `.local` name or a
// Tailscale address, so that others on the network can read what is sent.
// Tailscale encrypts the traffic itself.
export function unencrypted(address: string | null | undefined) {
  try {
    const url = new URL(address || "");
    const host = url.hostname;
    return url.protocol === "http:" && !(host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".local") || tailscaleHost(host));
  } catch {
    return false;
  }
}

const IPV4 = /^(\d+)\.(\d+)\.\d+\.\d+$/;

// Tailscale's 100.64.0.0/10 addresses and MagicDNS names.
function tailscaleHost(host: string) {
  if (host.endsWith(".ts.net")) return true;
  const v4 = host.match(IPV4);
  return !!v4 && Number(v4[1]) === 100 && Number(v4[2]) >= 64 && Number(v4[2]) <= 127;
}

// Loopback, private IPv4 ranges, Tailscale, IPv6 unique-local and
// link-local, and home network names.
const LOCAL_SUFFIXES = [".localhost", ".local", ".lan", ".home.arpa"];
function localHost(host: string) {
  if (host === "localhost" || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix)) || tailscaleHost(host)) return true;
  const v4 = host.match(IPV4);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  // URL writes IPv6 groups without leading zeros, so fc00::/7 and fe80::/10
  // start with a full four-digit group.
  const v6 = host.startsWith("[") ? host.slice(1, -1).toLowerCase() : null;
  return v6 != null && (v6 === "::1" || /^f[cd][0-9a-f]{2}:/.test(v6) || /^fe[89ab][0-9a-f]:/.test(v6));
}

// What a failed request says to the person. The status, path and request
// id go to diagnostics (recordRequestFailure). A server's own message is
// shown as it is, since it names what to fix, except a 500's.
export const UNREACHABLE = "Can't reach the server. Check your connection and try again.";
// The server answers once another service has, sometimes after two calls.
const SERVICE_TIMEOUT = 120000;
// See `again`.
const SILENT_MS = 8000;
export const SERVER_FAULT = "The server had a problem. Try again in a minute.";

// For a failed answer without a message of its own, such as a proxy's page.
function refusalText(status: number) {
  if (status >= 500) return SERVER_FAULT;
  if (status === 413) return "This is too large to save.";
  return `The server refused this (${status}).`;
}

// `text` on one line without invisible characters, cut to `limit`.
const oneLine = (text: unknown, limit: number) => {
  const line = Array.from(typeof text === "string" ? text.replace(/[^\P{C}\s]/gu, "").replace(/\s+/g, " ").trim() : "");
  return line.length > limit ? `${line.slice(0, limit - 1).join("").trimEnd()}…` : line.join("");
};

// Work started in a workspace the person has since left: it stops and
// writes nothing, with no message.
export class Superseded extends Error {
  constructor() { super("Stopped after a workspace switch."); }
}

export class ApiError extends Error {
  status: number;
  // The parsed error body, e.g. the publications a 409 names.
  data: any;

  constructor(status: number, message: string, data: any = null) {
    super(message);
    this.status = status;
    this.data = data;
  }

  get unauthenticated(): boolean {
    return this.status === 401;
  }

  // The server did not answer: no network, or it is down.
  get unreachable(): boolean {
    return this.status === 0 || this.status >= 500;
  }

  // The server met a concurrent change twice and wrote nothing: the same
  // request can be sent again. It has no code of its own, only these words
  // (routes/pages.rs `once_more`, routes/settings_tags.rs `tag_changed`).
  get retryable(): boolean {
    return this.status === 409 && this.message.endsWith(" changed meanwhile. Try again.");
  }
}

// A timeout, a rate limit or a write that met another says nothing about the
// write itself: it stays queued.
export const staysQueued = (e: ApiError) => e.unreachable || e.unauthenticated || e.retryable || [408, 425, 429].includes(e.status);

type Query = Record<string, string>;
// `progress` is called with the part of the body sent so far, from 0 to 1, where
// the store sends through `uploadFetch`; `signal` stops the request.
export interface UploadWatch { progress?: (part: number) => void; signal?: AbortSignal }
interface RequestOptions extends UploadWatch { query?: Query | undefined; body?: unknown; contentType?: string; timeout?: number; keepalive?: boolean }
type Fetch = typeof globalThis.fetch;

// AbortSignal.any, which Chrome 109 on the e-ink tablets doesn't have.
function eitherSignal(a: AbortSignal, b: AbortSignal) {
  const stop = new AbortController();
  for (const signal of [a, b]) {
    if (signal.aborted) stop.abort();
    else signal.addEventListener("abort", () => stop.abort(), { once: true });
  }
  return stop.signal;
}

const PAGE_NOTES = 200;

export interface ApiOptions {
  server: string;
  token?: string | null;
  account?: string | null;
  fetch?: Fetch | undefined;
  onUnauthenticated?: ((e: ApiError) => void) | null;
}

export interface SignInResult {
  token?: string;
  status?: string;
  user?: Me["user"] | null;
  accounts?: Me["accounts"];
}

// Minutes from ended focus sessions, and from done tasks' durations where a
// task had none; each task counts once, under its project and each tag.
export interface TimeReport {
  from: string;
  to: string;
  minutes: number;
  by_day: { date: string; minutes: number }[];
  by_project: { project_id: string | null; name: string; keyword: string | null; archived: boolean; minutes: number; tasks: number }[];
  by_tag: { tag: string; minutes: number }[];
}

// The records connected to one. `kind` is "note" or another of the app's own,
// or "<extension>/<collection>"; `of` is the record one without a page of its
// own belongs to. `more` counts those left out, by kind.
export interface Connections {
  connections: { kind: string; id: string; title: string | null; of?: string; through?: string }[];
  more?: Record<string, number>;
}

// An encrypted page's text for publishing: `link_targets` maps each
// lowercased [[link]] to the note it goes to.
export interface PublishedText { title: string; body: string; link_targets: Record<string, string> }

// What POST /web/read answers for each `as`; `url` is the page after redirects.
export type WebReadAs = "article" | "metadata" | "jsonld" | "json" | "save";
interface WebReadBase { url: string; untrusted: true }
type PageText = string | null;
export interface WebReading {
  article: WebReadBase & { as: "article"; title: PageText; byline: PageText; site_name: PageText; published: PageText; excerpt: PageText; text: string };
  metadata: WebReadBase & { as: "metadata"; title: PageText; description: PageText; site_name: PageText; image: PageText; type: PageText; author: PageText; published: PageText; canonical: PageText };
  jsonld: WebReadBase & { as: "jsonld"; items: unknown[] };
  json: WebReadBase & { as: "json"; data: unknown };
  // `schema`: the JSON-LD item that says what the page is about, of type
  // `schema_type`. `markdown`: "" when the page has no text to read.
  save: WebReadBase & Omit<WebReading["metadata"], "as"> & { as: "save"; doi: PageText; schema_type: PageText; schema: unknown; markdown: string };
}

// What the server did with a journal entry from the phone. `left_note`: it took
// the line out of the note again, so `anchor` can be another entry's by now.
// `workflow`: whether the workflow it asked for started as the run
// `workflow_run_id`, waits to start by itself, waits for Run, or needs nothing
// more. Null when it asked for none or that wasn't saved.
export interface TakenEntry { written: boolean; page_id: string | null; anchor: string | null; left_note: boolean; ai_run_id: string | null; workflow: "started" | "queued" | "asks" | "answered" | null; workflow_run_id: string }

// JSON client for /api/v1. Device tokens come from the sign-in flow; the
// workspace goes in a header so one token serves every workspace.
export class Api {
  server: string;
  token: string | null;
  account: string | null;
  fetch: Fetch;
  onUnauthenticated: ((e: ApiError) => void) | null;
  // Opens encrypted pages and events in every response and seals what
  // page and event writes send; the store's own Api has one.
  sealing: Sealing | null = null;
  // The extension whose code asked for these writes, which Activity
  // credits; set only on a copy from `forExtension`.
  madeFor: string | null = null;

  constructor({ server, token = null, account = null, fetch: fetchFn = globalThis.fetch.bind(globalThis), onUnauthenticated = null }: ApiOptions) {
    this.server = server;
    this.token = token;
    this.account = account;
    this.fetch = fetchFn;
    this.onUnauthenticated = onUnauthenticated;
  }

  // This session, sealing included, writing for an extension's code.
  forExtension(extensionId: string): Api {
    return Object.assign(Object.create(Object.getPrototypeOf(this) as object) as Api, this, { madeFor: extensionId });
  }

  // Since when the server has not answered any request, 0 while it does.
  private static downSince = 0;
  // How long the server may be gone while a deploy replaces it. The tests
  // set it to 0.
  static gap = 10_000;

  // Whether `e` is a failure that a deploy can cause and the server has not
  // been gone for longer than one takes. The same request then goes again
  // after `pause`. `since`: when it was first sent, as others can be answered
  // while this one never is.
  inGap(e: unknown, since: number) {
    return e instanceof ApiError && !e.data && [0, 502, 503, 504].includes(e.status)
      && Date.now() - Math.min(since, Api.downSince || since) < Api.gap && globalThis.navigator?.onLine !== false;
  }
  // Whether a server answers now, for a request that got no answer: a proxy
  // can hold it for the server that a deploy replaced.
  answers() { return this.send("GET", "/server", { timeout: 3000 }).then(() => true, () => false); }
  pause() { return new Promise<void>((resolve) => setTimeout(resolve, 1000 + Math.random() * 500)); }

  // Sends a read again while a deploy replaces the server. The first try gives
  // up early when no answer starts, as a proxy can hold it for a server that
  // is gone; the next one has the whole time. A read with a `timeout` of its
  // own is slow by nature and is sent once.
  private async again<T>(method: string, { timeout, signal }: RequestOptions, run: (silent?: number) => Promise<T>): Promise<T> {
    if (method !== "GET" || timeout) return run();
    const since = Date.now();
    for (let silent = Api.downSince || !Api.gap ? undefined : SILENT_MS; ; silent = undefined) {
      try {
        return await run(silent);
      } catch (e) {
        if (!signal?.aborted && this.inGap(e, since)) await this.pause();
        else throw e;
      }
    }
  }

  // The response, with network failures and 4xx/5xx turned into ApiErrors.
  // A FormData body goes as multipart, a Blob or bytes as they are with
  // `contentType`; anything else as JSON. `keepalive`: sent even if the
  // page closes meanwhile.
  request(method: string, path: string, options: RequestOptions = {}): Promise<Response> {
    return this.again(method, options, (silent) => this.once(method, path, options, silent));
  }

  private async once(method: string, path: string, { query, body, contentType, timeout, keepalive, progress, signal }: RequestOptions, silent?: number): Promise<Response> {
    const url = new URL(`${this.server}/api/v1${path}`);
    for (const [key, value] of Object.entries(query || {})) url.searchParams.set(key, value);
    const headers: Record<string, string> = { Accept: "application/json" };
    const multipart = body instanceof FormData;
    const raw = body instanceof Blob || body instanceof Uint8Array;
    if (raw) headers["Content-Type"] = contentType || "application/octet-stream";
    else if (body !== undefined && !multipart) headers["Content-Type"] = "application/json";
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (this.account) headers["X-Aquamarine-Account"] = this.account;
    headers["X-Aquamarine-Client"] = clientKind();
    if (this.madeFor) headers["X-Aquamarine-Extension"] = this.madeFor;

    let response: Response;
    const started = performance.now();
    const sentAt = Date.now();
    const wait = timeout ?? (multipart || raw ? 120000 : 20000);
    // An upload that tells how far it is has as long as it moves.
    const still = progress && new AbortController();
    let stillTimer: ReturnType<typeof setTimeout> | undefined;
    const moved = () => { clearTimeout(stillTimer); stillTimer = setTimeout(() => still!.abort(), wait); };
    if (still) moved();
    const limit = still ? still.signal : AbortSignal.timeout(wait);
    const quiet = silent ? new AbortController() : null;
    const quietTimer = quiet && setTimeout(() => quiet.abort(), silent);
    const stop = quiet ? eitherSignal(limit, quiet.signal) : limit;
    try {
      const init: UploadInit = {
        method,
        headers,
        ...(body !== undefined && { body: multipart || raw ? (body as BodyInit) : JSON.stringify(body) }),
        signal: signal ? eitherSignal(stop, signal) : stop,
        ...(keepalive && { keepalive }),
        ...(progress && { progress: (part: number) => { moved(); progress(part); } })
      };
      response = await this.fetch(url.toString(), init);
    } catch {
      if (!signal?.aborted) {
        // An answer that is only slow doesn't mean that the server is gone.
        if (!quiet?.signal.aborted) Api.downSince ||= sentAt;
        recordRequestFailure(method, url.pathname, 0, null, performance.now() - started);
      }
      throw new ApiError(0, UNREACHABLE);
    } finally {
      if (quietTimer) clearTimeout(quietTimer);
      clearTimeout(stillTimer);
    }
    if (![502, 503, 504].includes(response.status)) Api.downSince = 0;
    else Api.downSince ||= sentAt;
    if (response.status >= 400) {
      recordRequestFailure(method, url.pathname, response.status, response.headers?.get("x-request-id") ?? null, performance.now() - started);
      let data: any = null;
      try { data = JSON.parse(await response.text()); } catch { /* an error page from a proxy */ }
      // A 500 says only "internal error"; other answers name the problem.
      const said = response.status !== 500 && data && typeof data.error === "string" ? data.error : null;
      const error = new ApiError(response.status, said ?? refusalText(response.status), data);
      if (error.unauthenticated) this.onUnauthenticated?.(error);
      throw error;
    }
    return response;
  }

  async send<T = any>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const [response, text] = await this.again(method, options, async (silent) => {
      const sentAt = Date.now();
      const answer = await this.once(method, path, options, silent);
      // The server can stop halfway through its answer.
      const cut = () => {
        Api.downSince ||= sentAt;
        throw new ApiError(0, UNREACHABLE);
      };
      return [answer, answer.status === 204 ? "" : await answer.text().catch(cut)] as const;
    });
    if (response.status === 204) return null as T;
    let json: T;
    try {
      json = (text ? JSON.parse(text) : null) as T;
    } catch {
      // A proxy or error page answered instead of the API.
      recordRequestFailure(method, `/api/v1${path}`, response.status, response.headers?.get("x-request-id") ?? null, 0);
      throw new ApiError(response.status, SERVER_FAULT);
    }
    return this.sealing ? this.sealing.open(json) : json;
  }

  get<T = any>(path: string, query?: Query) { return this.send<T>("GET", path, { query }); }
  post<T = any>(path: string, body: unknown = {}) { return this.send<T>("POST", path, { body }); }
  patch<T = any>(path: string, body: unknown) { return this.send<T>("PATCH", path, { body }); }
  put<T = any>(path: string, body: unknown) { return this.send<T>("PUT", path, { body }); }
  delete<T = any>(path: string, keepalive = false) { return this.send<T>("DELETE", path, { keepalive }); }

  // Sign-in
  // Sent once: the address may be a wrong one.
  serverInfo() { return this.send("GET", "/server", { timeout: 20000 }); }
  // Outside /api/v1 and without a token.
  async serverVersion(): Promise<ServerVersion> {
    const response = await this.fetch(`${this.server}/version`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new ApiError(response.status, SERVER_FAULT);
    return response.json();
  }
  // `pending` goes back with the code: the server takes a code only with the
  // token of the request that asked for it, or the proof in its email link.
  requestCode(email: string) { return this.post<{ pending: string }>("/session/code", { email_address: email }); }
  redeemCode(email: string, code: string, pending: string, deviceName: string) { return this.post<SignInResult>("/session", { email_address: email, code, pending, device_name: deviceName }); }
  githubDeviceCode() { return this.post("/session/github/device"); }
  // `{status: pending | slow_down}` until approved, then the session.
  async githubToken(deviceCode: string, deviceName: string): Promise<SignInResult> {
    return (await this.post<SignInResult | null>("/session/github/token", { device_code: deviceCode, device_name: deviceName })) || { status: "pending" };
  }
  // GitHub or Google in a browser: the server page to open and the code to poll
  // with. With `returnToApp` the last page closes Android's browser tab.
  webSignInStart(provider: WebSignInProvider, deviceName: string, returnToApp: boolean) { return this.post<WebSignInStart>(`/session/${provider}/web`, { device_name: deviceName, ...(returnToApp && { return_to_app: true }) }); }
  // `{status: pending}` until the browser finished, then the session.
  async webSignInToken(provider: WebSignInProvider, code: string): Promise<SignInResult> {
    return (await this.post<SignInResult | null>(`/session/${provider}/web/token`, { code })) || { status: "pending" };
  }
  signOut() { return this.delete("/session"); }
  // The server's web push key, null while it has push off.
  async pushKey() { return (await this.get<{ public_key: string | null }>("/push/key")).public_key; }
  // One subscription per session, for this workspace; it replaces the last.
  savePushSubscription(subscription: PushSubscriptionJSON) { return this.put("/push/subscription", subscription); }
  deletePushSubscription() { return this.delete("/push/subscription"); }
  createProfile(name: string, timezone: string, workspace = "") { return this.post<SignInResult>("/profile", { name, timezone, workspace }); }
  createWorkspace(name: string, timezone: string) { return this.post<Me["accounts"][number]>("/accounts", { name, timezone }); }
  // The owner or an admin renames a workspace.
  renameWorkspace(id: string, name: string) { return this.patch<Me["accounts"][number]>(`/accounts/${id}`, { name }); }
  acceptInvitation(id: string) { return this.post<Me["accounts"][number]>(`/invitations/${id}/accept`, {}); }
  declineInvitation(id: string) { return this.delete(`/invitations/${id}`); }
  // Owner only; every record in the workspace goes with it.
  // Published pages go offline with it, which the caller has confirmed.
  deleteWorkspace(id: string, confirmTakedown = false) {
    return this.send("DELETE", `/accounts/${id}`, { body: confirmTakedown ? { confirm_takedown: true } : undefined });
  }
  // A member other than the owner leaves the open workspace.
  // `confirmUnopened`: go ahead though another member's devices have not
  // opened a key this person gave them (answered 409 otherwise).
  leaveMembership(confirmUnopened = false) {
    return this.send("DELETE", "/settings/membership", { body: confirmUnopened ? { confirm_unopened_keys: true } : undefined });
  }
  // Deletes the signed-in person's account, confirmed with a fresh emailed
  // code and its request's `pending` token. Workspaces they own alone go
  // too; their published pages go offline only with `confirmTakedown`.
  deleteProfile(code: string, pending: string, confirm: { takedown?: boolean; unopenedKeys?: boolean } = {}) {
    return this.send("DELETE", "/profile", { body: { code, pending, ...(confirm.takedown ? { confirm_takedown: true } : {}), ...(confirm.unopenedKeys ? { confirm_unopened_keys: true } : {}) } });
  }

  // Onboarding
  onboarding() { return this.get<SetupState>("/onboarding"); }
  // `step` saves that step's answers; `at` records the step now shown. A
  // call with only `at` saves nothing else.
  updateOnboarding(step: SetupStep | "questions" | "sample" | null, body: SetupUpdate) {
    return this.patch<SetupState>("/onboarding", { ...(step ? { step } : {}), ...body });
  }
  onboardingFollowUp(body: { question: Question; answers: MemberAnswers; follow_ups: Partial<Record<Question, FollowUp>>; facts: Fact[] }) {
    return this.post<{ follow_up: string | null; facts: Fact[] }>("/onboarding/follow_up", body);
  }

  // Workspace
  me() { return this.get<Me>("/me"); }
  updatePreferences(preferences: Record<string, unknown>) { return this.patch<Me>("/me", { preferences }); }
  setDiagnosticsConsent(consent: "granted" | "declined") { return this.patch<Me>("/me", { diagnostics_consent: consent }); }
  // `report` is already scrubbed (crash_report.ts); the server scrubs again.
  async sendCrashReport(report: unknown) { await this.request("POST", "/diagnostics/crash_reports", { body: report }); }
  adminStats(days: number) { return this.get<AdminStats>("/admin/stats", { days: String(days) }); }
  adminCrashes() { return this.get<{ groups: CrashGroup[] }>("/admin/crashes"); }
  adminCrash(fingerprint: string) { return this.get<Record<string, unknown>>(`/admin/crashes/${encodeURIComponent(fingerprint)}`); }
  adminSignups() { return this.get<AdminSignups>("/admin/signups"); }
  setSignupsOpen(open: boolean) { return this.put<{ open: boolean }>("/admin/signups", { open }); }
  approveAccessRequest(id: string, approved: boolean) { return this.patch<void>(`/admin/access_requests/${encodeURIComponent(id)}`, { approved }); }
  dismissAccessRequest(id: string) { return this.delete<void>(`/admin/access_requests/${encodeURIComponent(id)}`); }
  launchList() { return this.get<LaunchList>("/admin/launch_signups"); }
  setLaunchListEnabled(enabled: boolean) { return this.put<{ enabled: boolean }>("/admin/launch_signups", { enabled }); }
  async launchListCsv(): Promise<{ bytes: Uint8Array; filename: string; type: string }> {
    const response = await this.request("GET", "/admin/launch_signups.csv");
    return { bytes: new Uint8Array(await response.arrayBuffer()), filename: "launch-list.csv", type: "text/csv" };
  }
  // With no address, the whole list.
  deleteLaunchSignups(email?: string) {
    return this.delete<void>(email === undefined ? "/admin/launch_signups" : `/admin/launch_signups?email=${encodeURIComponent(email)}`);
  }
  // The signed-in person's own access while sign-ups are closed.
  access() { return this.get<Access>("/access_request"); }
  requestOwnAccess(note: string) { return this.post<Access>("/access_request", { note }); }
  // From someone not signed in; every address gets the same answer.
  requestAccess(email: string, note: string) { return this.post<void>("/access_requests", { email_address: email, note }); }
  // Changes the saved views named. A server from before that reads the map.
  updateViews(changes: ViewChanges, saved_views: unknown) { return this.patch<Me>("/me", { saved_view_changes: changes, preferences: { saved_views } }); }
  // Sets each named extension's approval, or removes it where null.
  updateExtensionApprovals(approvals: Record<string, unknown>) { return this.patch<Me>("/me", { extension_approvals: approvals }); }
  today(date?: string) { return this.get<Today>("/today", date ? { date } : undefined); }
  // Days from `from` to `to` inclusive (YYYY-MM-DD), at most 31, in `zone`
  // or else the workspace's timezone.
  calendar(from: string, to: string, zone?: string) { return this.get<Calendar>("/calendar", zone ? { from, to, zone } : { from, to }); }
  taggedEvents(tag: string) { return this.get<CalendarEvent[]>("/calendar_events", { tag }); }
  event(id: string) { return this.get<CalendarEvent>(`/calendar_events/${id}`); }
  // The events that replace single occurrences of a repeating event.
  changedOccurrences(seriesId: string) { return this.get<CalendarEvent[]>("/calendar_events", { series_id: seriesId }); }
  // What links the record `ref`, of every kind. The server leaves out what is
  // encrypted: this device's link index finds that.
  linking(ref: string) { return this.get<Connections>("/about", { ref, linking: "1" }); }
  // `id`: picked by this device and sent on every attempt, so a retried
  // create answers the record the first one made. An encrypted event's id
  // is bound into its ciphertext, so one is always picked for it.
  // `madeFrom`: the tasks and events whose text it takes over, by id.
  async createEvent(attrs: Partial<CalendarEvent>, id?: string, madeFrom?: string[]) {
    const from = madeFrom && { made_from: madeFrom };
    if (!(await this.sealing?.encrypts("calendar_events"))) return this.post<CalendarEvent>("/calendar_events", { ...attrs, ...(id && { id }), ...from });
    const sealedId = id ?? crypto.randomUUID();
    return this.post<CalendarEvent>("/calendar_events", { ...(await this.sealing!.event(sealedId, attrs)), id: sealedId, ...from });
  }
  // `external`: the event came from a connected calendar, whose text stays plain.
  // `baseUpdatedAt`: its updated_at as last read. Saved since, it is refused
  // with 409 and the event as it is now.
  async updateEvent(id: string, attrs: Partial<CalendarEvent>, external = false, baseUpdatedAt?: string) {
    const body = this.sealing ? await this.sealing.event(id, attrs, external) : attrs;
    return this.patch<CalendarEvent>(`/calendar_events/${id}`, { ...body, ...(baseUpdatedAt && { base_updated_at: baseUpdatedAt }) });
  }
  deleteEvent(id: string) { return this.delete(`/calendar_events/${id}`); }
  calendarFeeds() { return this.get<CalendarFeed[]>("/calendar_feeds"); }
  // The server fetches the link at once and refuses one that isn't a calendar.
  addCalendarFeed(url: string) { return this.post<CalendarFeed>("/calendar_feeds", { url }); }
  updateCalendarFeed(id: string, attrs: Partial<Pick<CalendarFeed, "name" | "colour" | "visible">>) { return this.patch<CalendarFeed>(`/calendar_feeds/${id}`, attrs); }
  deleteCalendarFeed(id: string) { return this.delete(`/calendar_feeds/${id}`); }
  refreshCalendarFeed(id: string) { return this.post<CalendarFeed>(`/calendar_feeds/${id}/refresh`, {}); }
  extensionEvents(extensionId: string, only: { record_id?: string; id?: string } = {}) {
    const query: Record<string, string> = { extension_id: extensionId };
    if (only.record_id) query.record_id = only.record_id;
    if (only.id) query.id = only.id;
    return this.get<CalendarEvent[]>("/calendar_events", query);
  }
  // `reset`: the server no longer keeps the changes after `since`.
  // `active`: the member used this device since the last report (presence),
  // with the screen they are on.
  changes(since: number, active: ScreenReport | false = false) {
    const query: Record<string, string> = { since: String(since) };
    if (active) query.active = "1";
    if (active && active.screen) query.screen = active.screen;
    if (active && active.record) query.record = active.record;
    return this.get<{ cursor: number; changes: Change[]; more?: boolean; reset?: boolean }>("/changes", query);
  }
  // `close`: when nothing matches, what comes close.
  search(q: string, filters: SearchFilters = {}, close = false) { return this.get<SearchResults>("/search", { q, ...filterParams(filters), ...(!close && { close: "0" }) }); }

  // Files added to notes. `query` is the name, or a sealed file's
  // ciphertext and key version.
  attachments() { return this.get<{ attachments: StoredAttachment[] }>("/attachments").then((r) => r.attachments); }
  async uploadAttachment(id: string, query: Query, body: Blob | Uint8Array, contentType: string, watch: UploadWatch = {}): Promise<StoredAttachment> {
    // Files go with `progress`, so that `timeout` is the time without any.
    const response = await this.request("POST", "/attachments", { query: { id, ...query }, body, contentType, timeout: 300000, progress: () => {}, ...watch });
    return response.json();
  }
  async attachmentBytes(id: string): Promise<Blob> {
    const response = await this.request("GET", `/attachments/${encodeURIComponent(id)}`, { timeout: 300000 });
    return response.blob();
  }
  deleteAttachment(id: string) { return this.delete(`/attachments/${encodeURIComponent(id)}`); }
  // A new version of the file under the same id; `version` names the
  // version its current bytes become, so a retry makes no second one.
  async replaceAttachment(id: string, version: string, query: Query, body: Blob | Uint8Array, contentType: string): Promise<StoredAttachment> {
    const response = await this.request("PUT", `/attachments/${encodeURIComponent(id)}`, { query: { version, ...query }, body, contentType, timeout: 300000, progress: () => {} });
    return response.json();
  }
  // What a video or a sound looks like: in the body, since proxies log addresses.
  previewAttachment(id: string, body: MediaPreview & { sha256: string; ciphertext?: string; key_version?: number }) {
    return this.put<StoredAttachment>(`/attachments/${encodeURIComponent(id)}/preview`, body);
  }
  attachmentVersions(id: string) {
    return this.get<{ versions: StoredAttachmentVersion[] }>(`/attachments/${encodeURIComponent(id)}/versions`).then((r) => r.versions);
  }
  async attachmentVersionBytes(id: string, version: string): Promise<Blob> {
    const response = await this.request("GET", `/attachments/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}`, { timeout: 300000 });
    return response.blob();
  }
  restoreAttachmentVersion(id: string, version: string, kept: string) {
    return this.post<StoredAttachment>(`/attachments/${encodeURIComponent(id)}/versions/${encodeURIComponent(version)}/restore?version=${encodeURIComponent(kept)}`);
  }
  // The week holding `date` (YYYY-MM-DD); this week without one.
  report(date?: string) { return this.get<Report>("/report", date ? { date } : undefined); }
  // 403 while Use AI is off or the member has no model of their own.
  ask(question: string) { return this.post<Answer>("/ask", { question }); }

  // Records
  tasks() { return this.get<Task[]>("/tasks"); }
  tasksLinking(ref: string) { return this.get<Task[]>("/tasks", { reference: ref }); }
  // Archived projects come too, so the projects screen can restore them.
  projects() { return this.get<Project[]>("/projects", { archived: "1" }); }
  project(id: string) { return this.get<Project>(`/projects/${id}`); }
  createProject(attrs: Partial<Project>, id?: string) { return this.post<Project>("/projects", id ? { ...attrs, id } : attrs); }
  updateProject(id: string, attrs: Partial<Project>) { return this.patch<Project>(`/projects/${id}`, attrs); }
  archiveProject(id: string) { return this.post<Project>(`/projects/${id}/archive`); }
  restoreProject(id: string) { return this.post<Project>(`/projects/${id}/restore`); }
  reorderProjects(ids: string[]) { return this.post("/projects/reorder", { ids }); }
  deleteProject(id: string) { return this.delete(`/projects/${id}`); }
  // Archived pages come too, so the pages screen can restore them.
  // Notes come PAGE_NOTES at a time from `offset`; folders and sections all come on the first page.
  // `early` gets the rows so far when more requests follow.
  async pages(early?: (rows: Page[]) => void) {
    const isNote = (p: Page) => p.kind !== "folder" && p.kind !== "section";
    const rows: Page[] = [];
    const seen = new Set<string>();
    let notes = 0;
    for (;;) {
      const page = await this.get<Page[]>("/pages", notes ? { archived: "1", offset: String(notes) } : { archived: "1" });
      let newNotes = 0;
      for (const p of page) {
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        rows.push(p);
        if (isNote(p)) newNotes++;
      }
      notes += newNotes;
      // A server that does not page answers the same notes again.
      if (page.filter(isNote).length < PAGE_NOTES || newNotes === 0) return rows;
      if (notes === newNotes) early?.([...rows]);
    }
  }
  // Notes that refer to an extension's record, "<extension>/<record id>".
  pagesReferring(ref: string) { return this.get<Page[]>("/pages", { reference: ref }); }
  page(id: string) { return this.get<Page>(`/pages/${id}`); }
  // `id` as for createEvent.
  async createPage(title: string, body: string, parentId?: string | null, kind: PageKind = "page", id?: string, draft?: true) {
    const attrs = { title, body, kind, ...(parentId ? { parent_id: parentId } : {}), ...(draft && { draft }) };
    if (!this.sealing || !(await this.sealing.encrypts("pages"))) return this.post<Page>("/pages", id ? { ...attrs, id } : attrs);
    const sealedId = id ?? crypto.randomUUID();
    return this.post<Page>("/pages", { ...(await this.sealing.page(sealedId, attrs, {})), id: sealedId });
  }
  // `tags`: the page's tags before this write, kept beside those parsed from an encrypted body.
  // `baseUpdatedAt`: the updated_at the edit started from; the server
  // answers 409 with the current page when the page has changed since.
  // `restored`: the version whose text this is. The replaced text is kept as
  // a version, however recent the last one is.
  async updatePage(id: string, attrs: Partial<Page> & { tag_names?: string }, tags: string[] = [], baseUpdatedAt?: string, restored?: string | true) {
    const keep = restored && { keep_version: true, restored_version: restored };
    const base = baseUpdatedAt ? { base_updated_at: baseUpdatedAt } : {};
    if (!this.sealing || !("title" in attrs || "body" in attrs) || !(await this.sealing.encrypts("pages"))) return this.patch<Page>(`/pages/${id}`, { ...attrs, ...base, ...keep });
    // An encrypted title and body are sent together, so the one this write
    // leaves out comes from the server's copy, not from a stale local one.
    const current: Partial<Page> = "title" in attrs && "body" in attrs ? {} : await this.page(id);
    // The half read here goes back to the server, so a write with no base of
    // its own is refused when the page changed after that read.
    const read = !baseUpdatedAt && current.updated_at ? { base_updated_at: current.updated_at } : base;
    return this.patch<Page>(`/pages/${id}`, { ...(await this.sealing.page(id, attrs, current, tags)), ...read, ...keep });
  }
  // Sealed page writes the server makes in one transaction: all or none.
  // An id the workspace has replaces that page; any other makes one.
  async writeSealedPages(items: Record<string, unknown>[]) {
    return (await this.post<{ pages: Page[] }>("/pages/batch", { pages: items })).pages;
  }
  journalCaptures(pageId: string) { return this.get<JournalCapture[]>(`/pages/${pageId}/captures`); }
  suggestionDecisions(pageId: string) { return this.get<SuggestionDecision[]>(`/pages/${pageId}/suggestion_decisions`); }
  // The device picks the id, which a sealed decision's ciphertext is bound to.
  // Without a note, only one that is sealed.
  async createSuggestionDecision(pageId: string | null, row: Pick<SuggestionDecision, "id" | "kind" | "decision" | "data">) {
    const { data, ...rest } = row;
    const body = this.sealing && (await this.sealing.encrypts("pages")) ? { ...rest, ...(await this.sealing.wrapped(row.id, data)) } : row;
    return this.post<SuggestionDecision>(pageId ? `/pages/${pageId}/suggestion_decisions` : "/suggestion_decisions", body);
  }
  async updateSuggestionDecision(pageId: string, row: Pick<SuggestionDecision, "id" | "decision" | "data">) {
    const { data, decision } = row;
    const body = this.sealing && (await this.sealing.encrypts("pages")) ? { decision, ...(await this.sealing.wrapped(row.id, data)) } : { decision, data };
    return this.patch<SuggestionDecision>(`/pages/${pageId}/suggestion_decisions/${row.id}`, body);
  }
  deleteSuggestionDecision(pageId: string, id: string) { return this.delete(`/pages/${pageId}/suggestion_decisions/${id}`); }
  // The ECB's daily rates per euro, for the calculator in notes.
  rates() { return this.get<{ base: string; date: string | null; rates: Record<string, number> }>("/rates"); }
  aiComments(pageId: string) { return this.get<NoteComment[]>(`/pages/${pageId}/ai_comments`); }
  // The device picks the id, which a sealed answer's ciphertext is bound to.
  // `sealed`: the data went with the pages key.
  async saveAiComment(pageId: string, id: string, data: NoteCommentData, exists: boolean) {
    const sealed = !!this.sealing && (await this.sealing.encrypts("pages"));
    const body = sealed ? await this.sealing!.wrapped(id, data) : { data };
    const comment = await (exists ? this.patch<NoteComment>(`/pages/${pageId}/ai_comments/${id}`, body) : this.post<NoteComment>(`/pages/${pageId}/ai_comments`, { ...body, id }));
    return { comment, sealed };
  }
  deleteAiComment(pageId: string, id: string) { return this.delete(`/pages/${pageId}/ai_comments/${id}`); }
  suggestionDecisionCounts() { return this.get<Record<string, { accepted: number; skipped: number; streak: number; last: boolean[]; accepted_at: string | null; dismissed_at: string[] }>>("/suggestion_decisions/counts"); }
  // A published page needs `confirmTakedown`, or the server answers 409.
  archivePage(id: string, confirmTakedown = false) {
    return this.post<Page>(`/pages/${id}/archive`, confirmTakedown ? { confirm_takedown: true } : undefined);
  }
  // `publish`: as for the page.restore entry (store/shared.ts).
  restorePage(id: string, publish?: boolean) { return this.post<Page>(`/pages/${id}/restore`, publish == null ? undefined : { publish }); }
  publication(pageId: string) { return this.get<Publication>(`/pages/${pageId}/publication`); }
  // `text`: an end-to-end encrypted page's text, which the server cannot read.
  publicationCheck(pageId: string, text?: PublishedText) {
    const path = `/pages/${pageId}/publication/check`;
    return text == null ? this.get<{ items: PublicationCheckItem[] }>(path) : this.post<{ items: PublicationCheckItem[] }>(path, text);
  }
  // Snapshots the page as it is now. Links that will go grey need
  // `confirm`, or the server answers 409.
  publish(pageId: string, settings: PublicationSettings, confirm: boolean, text?: PublishedText) {
    return this.send<Publication>("PUT", `/pages/${pageId}/publication`, { body: { ...settings, confirm, ...text } });
  }
  // Changes settings and keeps the snapshot.
  updatePublication(pageId: string, settings: PublicationSettings) { return this.patch<Publication>(`/pages/${pageId}/publication`, settings); }
  // Published pages that link here need `confirmTakedown`, or 409.
  unpublish(pageId: string, confirmTakedown = false) {
    return this.send<Publication>("DELETE", `/pages/${pageId}/publication`, { body: confirmTakedown ? { confirm_takedown: true } : undefined });
  }
  publishingDomains() { return this.get<PublishingDomain[]>("/publishing_domains"); }
  addPublishingDomain(host: string) { return this.post<PublishingDomain>("/publishing_domains", { host }); }
  checkPublishingDomain(id: string) { return this.post<PublishingDomain>(`/publishing_domains/${id}/check`); }
  removePublishingDomain(id: string, confirm = false) {
    return this.send<{ moved: { title: string; path: string; url: string }[] }>("DELETE", `/publishing_domains/${id}`, { body: confirm ? { confirm: true } : undefined });
  }
  // Toggles the favorite flag.
  favoritePage(id: string) { return this.post<Page>(`/pages/${id}/favorite`); }
  // The tasks `meetings_tasks` makes from the note's open action items, and
  // what `undoActionItems` takes back; null when it made none.
  makeActionItems(id: string) { return this.post<{ created: Task[]; skipped: string[]; undo: string | null }>(`/pages/${id}/action_items`); }
  undoActionItems(id: string, undo: string) { return this.post<null>(`/pages/${id}/action_items/undo`, { undo }); }
  duplicatePage(id: string) { return this.post<Page>(`/pages/${id}/duplicate`); }
  pageVersions(id: string) { return this.get<PageVersion[]>(`/pages/${id}/versions`); }
  pageVersion(id: string, versionId: string) { return this.get<PageVersionText>(`/pages/${id}/versions/${versionId}`); }
  // Keeps the text the page holds on the server now, under a name. A sealed
  // name's ciphertext is bound to the version's id, so the device picks it.
  // `baseUpdatedAt`: as for `updatePage`.
  async savePageVersion(id: string, name: string, baseUpdatedAt?: string) {
    const versionId = crypto.randomUUID();
    const base = baseUpdatedAt ? { base_updated_at: baseUpdatedAt } : {};
    return this.post<PageVersion>(`/pages/${id}/versions`, { ...(await this.versionName(versionId, name)), id: versionId, ...base });
  }
  // A blank name removes the one it has.
  async namePageVersion(id: string, versionId: string, name: string) {
    return this.patch<PageVersion>(`/pages/${id}/versions/${versionId}`, name ? await this.versionName(versionId, name) : { name });
  }
  private async versionName(versionId: string, name: string) {
    return this.sealing && (await this.sealing.encrypts("pages")) ? this.sealing.named(versionId, name) : { name };
  }
  // Today's daily note; `created` is true when this call made it.
  dailyPage() { return this.get<Page & { created: boolean }>("/pages/daily"); }
  // Archived routines come too, so the routines screen can restore them.
  routines() { return this.get<Routine[]>("/routines", { archived: "1" }); }
  // The routine with `running_run_id` when a run is in progress.
  routine(id: string) { return this.get<Routine & { running_run_id?: string | null }>(`/routines/${id}`); }
  createRoutine(attrs: RoutineAttrs, id?: string) { return this.post<Routine>("/routines", id ? { ...attrs, id } : attrs); }
  updateRoutine(id: string, attrs: RoutineAttrs) { return this.patch<Routine>(`/routines/${id}`, attrs); }
  archiveRoutine(id: string) { return this.post<Routine>(`/routines/${id}/archive`); }
  restoreRoutine(id: string) { return this.post<Routine>(`/routines/${id}/restore`); }
  deleteRoutine(id: string) { return this.delete(`/routines/${id}`); }
  run(routineId: string, runId: string) { return this.get(`/routines/${routineId}/runs/${runId}`); }

  // `id` names the capture; a repeat answers the tasks the first one made.
  capture(text: string, from?: JournalSource, id?: string) {
    return this.post<{ tasks: Task[] }>("/captures", { text, source: "api", ...(from && { page_id: from.pageId, source_anchor: from.anchor, entry_read: from.entry_read }), ...(id && { id }) });
  }
  // Reads dates, times, repeats, places, durations, priorities, tags and
  // project keywords out of one line with the server's capture rules.
  // `kind` "event": the text is an event's title, which can also name a
  // repeat and a time range.
  parse(text: string, kind?: "event") { return this.post<Parsed>("/parse", kind ? { text, kind } : { text }); }
  // The task with its subtasks.
  task(id: string) { return this.get<Task & { subtasks: Task[] }>(`/tasks/${id}`); }
  createTask(attrs: Partial<Task>, id?: string, madeFrom?: string[]) { return this.post<Task>("/tasks", { ...attrs, ...(id && { id }), ...(madeFrom && { made_from: madeFrom }) }); }
  // A task blocked by an open task is refused unless `anyway`.
  completeTask(id: string, anyway = false) { return this.post<Task>(`/tasks/${id}/complete`, anyway ? { anyway } : {}); }
  wontDoTask(id: string) { return this.post<Task>(`/tasks/${id}/wont_do`); }
  reopenTask(id: string) { return this.post<Task>(`/tasks/${id}/reopen`); }
  // `baseUpdatedAt`: the updated_at of the task that a change of its notes was
  // made on; the server answers 409 with the task when it changed since.
  updateTask(id: string, attrs: Partial<Task>, baseUpdatedAt?: string) {
    return this.patch<Task>(`/tasks/${id}`, { ...attrs, ...(baseUpdatedAt && { base_updated_at: baseUpdatedAt }) });
  }
  // `only`: refused with 409 while the task has any other subtask.
  deleteTask(id: string, only?: string[]) { return this.send("DELETE", `/tasks/${id}`, { body: only && { only_subtasks: only } }); }
  pauseTask(id: string) { return this.post<Task>(`/tasks/${id}/pause`); }
  resumeTask(id: string) { return this.post<Task>(`/tasks/${id}/resume`); }
  unscheduleTask(id: string, time?: string) { return this.post<Task>(`/tasks/${id}/unschedule`, time ? { time_id: time } : undefined); }
  // Ids in their new order; with a board column the tasks move into it too.
  reorderTasks(ids: string[], boardColumn?: number) { return this.post("/tasks/reorder", boardColumn == null ? { ids } : { ids, board_column: boardColumn }); }
  // Schedules unscheduled open tasks into the free time of the days from
  // `from` to `to` (default: today only). With `preview` nothing is saved;
  // with `placements` only those tasks are, at those times while free.
  // With `replan`, `task_ids` may name open tasks whose time has passed.
  // With `realistic`, lengths the person set are scaled by how long their
  // tasks really take.
  autoplan(from?: string, to?: string, options: { preview?: boolean; task_ids?: string[]; replan?: boolean; next_work_day?: boolean; realistic?: boolean; placements?: { id: string; scheduled_at: string }[] } = {}) {
    return this.post<Autoplan>("/tasks/autoplan", { ...(from && { from }), ...(to && { to }), ...options });
  }

  startRun(routineId: string, finishBy?: string | null) { return this.post(`/routines/${routineId}/runs`, finishBy ? { finish_by: finishBy } : {}); }
  advanceRun(routineId: string, runId: string, outcome: string) { return this.post(`/routines/${routineId}/runs/${runId}/advance`, { outcome }); }
  deferRun(routineId: string, runId: string) { return this.post(`/routines/${routineId}/runs/${runId}/defer`); }
  abandonRun(routineId: string, runId: string) { return this.post(`/routines/${routineId}/runs/${runId}/abandon`); }

  // Focus sessions: the 50 most recent. Starting while one runs answers the
  // running one; without `planned_minutes` the task's duration or the
  // workspace's focus length applies.
  focusSessions() { return this.get<FocusSession[]>("/focus_sessions"); }
  focusSession(id: string) { return this.get<FocusSession>(`/focus_sessions/${id}`); }
  timeReport(from?: string, to?: string) {
    const query = new URLSearchParams(Object.entries({ from, to }).filter((e): e is [string, string] => !!e[1]));
    return this.get<TimeReport>(`/reports/time${query.size ? `?${query}` : ""}`);
  }
  // `started_at` is for a session that ran before the client could reach
  // the server; the server never takes a time in the future.
  startFocus(attrs: { task_id?: string | null; planned_minutes?: number; started_at?: string }) { return this.post<FocusSession>("/focus_sessions", attrs); }
  // With `ifPlanned`, the server adds the time only while the session still
  // plans that many minutes, and otherwise answers it unchanged. It adds the
  // time of one `stretchId` once.
  stretchFocus(id: string, deltaMinutes: number, ifPlanned?: number, stretchId?: string) {
    return this.patch<FocusSession>(`/focus_sessions/${id}`, { delta: deltaMinutes, if_planned_minutes: ifPlanned, stretch_id: stretchId });
  }
  autoExtendFocus(id: string, on: boolean) { return this.patch<FocusSession>(`/focus_sessions/${id}`, { auto_extend: on }); }
  // `then` is "done" or "pause" to also complete or pause the task;
  // "done_now" completes it and ends its calendar block at `endedAt`.
  finishFocus(id: string, outcome: "finished" | "stopped", then?: FocusThen, endedAt?: string) {
    return this.post<FocusSession>(`/focus_sessions/${id}/finish`, { outcome, ...(then ? { then } : {}), ...(endedAt ? { ended_at: endedAt } : {}) });
  }

  // Notifications: unread first, then newest first.
  notifications() { return this.get<Notification[]>("/notifications"); }
  updateNotification(id: string, read: boolean) { return this.patch<Notification>(`/notifications/${id}`, { read }); }
  readAllNotifications() { return this.post<Notification[]>("/notifications/read_all"); }

  // Settings
  // Every session of the signed-in identity; the one making the request has `current`.
  devices() { return this.get<Device[]>("/settings/devices"); }
  // The token is in this answer only. Without scopes it has full access.
  createDevice(name: string, access: AgentAccess) { return this.post<Device>("/settings/devices", { name, ...(access.level !== "full" && { access }) }); }
  // Answers the access as it then is, with what another device changed.
  changeAccess(id: string, access: AccessEdit) { return this.patch<Device>(`/settings/devices/${id}`, { access }); }
  deleteDevice(id: string) { return this.delete(`/settings/devices/${id}`); }
  setIdleDays(id: string, days: number) { return this.patch<void>(`/settings/devices/${id}`, { idle_days: days }); }
  shareContext(id: string, share: boolean) { return this.patch<void>(`/settings/devices/${id}`, { share_context: share }); }
  runners() { return this.get<Runner[]>("/settings/runners"); }
  // The token is in this answer only. Refused unless this desktop holds the whole account key.
  createRunner(name: string) { return this.post<{ runner: Runner; token: string }>("/settings/runners", { name }); }
  // An approved runner is revoked with the account key's rotation instead.
  deleteRunner(id: string) { return this.delete(`/settings/runners/${id}`); }
  webhooks() { return this.get<Webhook[]>("/settings/webhooks"); }
  // The secret is in this answer only.
  createWebhook(url: string, events: string[]) { return this.post<Webhook>("/settings/webhooks", { url, events }); }
  updateWebhook(id: string, attrs: Partial<Pick<Webhook, "url" | "events" | "enabled">>) { return this.patch<Webhook>(`/settings/webhooks/${id}`, attrs); }
  deleteWebhook(id: string) { return this.delete(`/settings/webhooks/${id}`); }
  members() { return this.get<Members>("/settings/members"); }
  createAgent(attrs: { name: string; instructions?: string | null; provider_id?: string | null; slug?: string; free_name?: boolean }) { return this.post<Members>("/settings/agents", attrs); }
  updateAgent(id: string, attrs: { name?: string; instructions?: string | null; provider_id?: string | null }) { return this.patch<Members>(`/settings/agents/${id}`, attrs); }
  deleteAgent(id: string) { return this.delete(`/settings/agents/${id}`); }
  removeMember(id: string, confirmUnopened = false) {
    return this.send("DELETE", `/settings/members/${id}`, { body: confirmUnopened ? { confirm_unopened_keys: true } : undefined });
  }
  // The owner only. Answers the members list.
  setMemberRole(id: string, role: "admin" | "member") { return this.patch<Members>(`/settings/members/${id}`, { role }); }
  // Answers the members list: an address with a profile joins at once, any
  // other gets an emailed invitation.
  invite(email: string) { return this.post<Members>("/settings/invitations", { email_address: email }); }
  deleteInvitation(id: string) { return this.delete(`/settings/invitations/${id}`); }
  passkeys() { return this.get<Passkey[]>("/settings/passkeys"); }
  // Registration: options, then the browser's attestation with the options' challenge_token.
  passkeyOptions() { return this.post<PasskeyOptions>("/settings/passkeys/options"); }
  registerPasskey(credential: unknown, challengeToken: string, name: string) {
    return this.post<Passkey>("/settings/passkeys", { credential, challenge_token: challengeToken, name });
  }
  renamePasskey(id: string, name: string) { return this.patch<Passkey>(`/settings/passkeys/${id}`, { name }); }
  deletePasskey(id: string) { return this.delete(`/settings/passkeys/${id}`); }
  signInMethods() { return this.get<SignInMethodList>("/settings/sign_in_methods"); }

  // Settings data
  // The workspace as one JSON file, or the pages as an Obsidian vault zip.
  async exportWorkspace(format: "json" | "zip"): Promise<{ bytes: Uint8Array; filename: string; type: string }> {
    const response = await this.request("GET", "/settings/export", { query: { format }, timeout: 20000 });
    const filename = response.headers.get("Content-Disposition")?.match(/filename="?([^";]+)"?/)?.[1] || `aquamarine-export.${format}`;
    const type = response.headers.get("Content-Type") || (format === "zip" ? "application/zip" : "application/json");
    return { bytes: new Uint8Array(await response.arrayBuffer()), filename, type };
  }
  askSettings() { return this.get<AskSettings>("/settings/ask"); }
  tagUses() { return this.get<TagUse[]>("/settings/tags"); }
  updateTag(id: string, attrs: { name?: string; color?: string }) { return this.patch<TagUse>(`/settings/tags/${id}`, attrs); }
  deleteTag(id: string, keepalive = false) { return this.delete(`/settings/tags/${id}`, keepalive); }
  connections() { return this.get<Provider[]>("/settings/connections"); }
  // The browser URL that starts the provider's OAuth flow.
  connect(provider: string) { return this.post<{ url: string }>("/settings/connections", { provider }); }
  updateConnection(provider: string, settings: Record<string, string | boolean>) {
    return this.patch<Provider>(`/settings/connections/${provider}`, { settings });
  }
  syncConnection(provider: string) { return this.post(`/settings/connections/${provider}/sync`); }
  disconnect(provider: string) { return this.delete(`/settings/connections/${provider}`); }
  // Its page asks this member no more what it does.
  providerJobsChosen(provider: string) { return this.post<null>(`/settings/connections/${provider}/jobs`); }
  googleCalendars() { return this.get<GoogleCalendars>("/settings/connections/google_calendar/calendars"); }
  earlierEvents() { return this.get<EarlierEvents>("/settings/connections/google_calendar/events"); }
  sendEarlierEvents() { return this.post<EarlierEvents>("/settings/connections/google_calendar/events"); }

  // A public page read by the server (POST /web/read). Its text is outside text.
  webRead<A extends WebReadAs>(url: string, as: A) { return this.post<WebReading[A]>("/web/read", { url, as }); }

  // AI, per user
  aiSettings() { return this.get<AiSettings>("/ai/settings"); }
  updateAiSettings(attrs: { ai_enabled?: boolean; ai_instructions?: string; ai_about_me?: string; decision_format?: string; decision_base_url?: string; decision_model?: string; decision_api_key?: string | undefined; clear_decision_key?: boolean }) { return this.patch<AiSettings>("/ai/settings", attrs); }
  createAiProvider(attrs: Partial<AiProvider> & { api_key?: string | undefined }) { return this.post<AiProvider>("/ai/providers", attrs); }
  // A blank `api_key` keeps the saved one; `clear_key` removes it.
  updateAiProvider(id: string, attrs: Partial<AiProvider> & { api_key?: string | undefined; clear_key?: boolean }) { return this.patch<AiProvider>(`/ai/providers/${id}`, attrs); }
  deleteAiProvider(id: string) { return this.delete(`/ai/providers/${id}`); }
  testAiProvider(id: string) { return this.post<{ ok: boolean; reply: string }>(`/ai/providers/${id}/test`); }
  saveAiWebSearch(attrs: { kind: AiWebSearch["kind"]; base_url: string | null; api_key?: string | undefined }) { return this.patch<AiWebSearch>("/ai/web_search", attrs); }
  deleteAiWebSearch() { return this.delete("/ai/web_search"); }
  testAiWebSearch() { return this.post<{ ok: boolean; count: number }>("/ai/web_search/test"); }
  testAiDecision() { return this.post<{ ok: boolean }>("/ai/decision/test"); }
  aiServices() { return this.get<AiService[]>("/ai/services"); }
  // Turns jobs of a service on, with a first run of each, or off. `offer`
  // takes back what turning them on allowed.
  setServiceJobs(service: string, set: { jobs: string[]; on: boolean; offer?: boolean }) { return this.post<{ runs: { job: string; run_id: string; error: string | null }[] }>(`/ai/services/${service}/jobs`, set); }
  createAiServer(attrs: Partial<AiServer> & { header_value?: string | undefined; oauth_client_secret?: string }) { return this.post<AiServer>("/ai/servers", attrs); }
  updateAiServer(id: string, attrs: Partial<AiServer> & { header_value?: string | undefined; oauth_client_secret?: string; allowed_tools?: string[] }) { return this.patch<AiServer>(`/ai/servers/${id}`, attrs); }
  deleteAiServer(id: string) { return this.delete(`/ai/servers/${id}`); }
  // Connects and lists the server's tools again.
  refreshAiServer(id: string) { return this.post<AiServer>(`/ai/servers/${id}/refresh`); }
  // The browser URL that starts the server's OAuth sign-in.
  aiServerSignIn(id: string) { return this.post<{ url: string }>(`/ai/servers/${id}/sign_in`); }
  // Starts the agent; the run comes back "running" and is polled with aiRunStatus.
  // A reply passes the conversation it belongs to and its own context; the
  // server keeps the conversation's kind of run and time zone.
  async aiRun(prompt: string, context: AiContext, conversationId?: string, again?: RunAgain) {
    return this.post<AiRun>("/ai/runs", { prompt, context, ...(conversationId && { conversation_id: conversationId }), ...again, opens_pictures: true, ...(await this.sealsLeftOff({ runs_browser_tasks: true })) });
  }
  aiRunStatus(id: string) { return this.get<AiRun>(`/ai/runs/${id}`); }
  // A picture the run waits for (pictures.ts), or why there is none.
  sendPicture(id: string, picture: object) { return this.post<null>(`/ai/runs/${id}/pictures`, picture); }
  // Stops the run before its next request to the model.
  cancelAiRun(id: string) { return this.post<AiRun>(`/ai/runs/${id}/cancel`); }
  // The workflow that entry `id` asked for is no longer wanted.
  dismissAskedWorkflow(id: string) { return this.delete(`/journal/${id}/workflow`, true); }
  // Says that this app writes the journal entry `id`, unless the server wrote
  // it first; the answer is the same each time.
  takeJournalEntry(id: string) { return this.put<TakenEntry>(`/journal/${id}/taken`, {}); }
  // A token that only sends journal entries. It replaces the last one made here.
  agentInstructions() { return this.get<AgentInstructionsPanel>("/settings/agent_instructions"); }
  chooseAgentInstructions(note: string | null) { return this.put<AgentInstructionsPanel>("/settings/agent_instructions", { note }); }
  // `digest`: that of the text on the screen. Answers 409 with the panel as it
  // is now when agents would get another text.
  approveAgentInstructions(digest: string) { return this.post<AgentInstructionsPanel>("/settings/agent_instructions/approval", { digest }); }
  captureToken() { return this.post<{ token: string }>("/settings/capture_token"); }
  // A task in the member's own browser: its run, which chooses the sites and
  // then waits for the member to open its tab.
  startBrowserTask(attrs: { prompt: string; sites?: string[]; canvas_id?: string }) { return this.post<AiRun>("/browser/tasks", attrs); }
  pauseBrowserTask(id: string) { return this.post<AiRun>(`/browser/tasks/${id}/pause`); }
  // Clears a finished run's plain reply once its answer is kept sealed.
  forgetAiReply(id: string) { return this.post<null>(`/ai/runs/${id}/forget_reply`); }
  // Its answers to a goal's switch are of extensions/app_parts.ts.
  goalKeeper(goal: string) { return this.get<GoalKeeper>(`/goals/${goal}/keeper`); }
  switchGoalKeeper(goal: string, on: boolean) { return this.put<GoalKeeper>(`/goals/${goal}/keeper`, { on }); }
  answerGoal(goal: string, run_id: string, text: string) { return this.post<null>(`/goals/${goal}/keeper/answers`, { run_id, text }); }
  // `age`: how long ago it was pressed, as the clocks of devices differ.
  pressSheet(run: string, press: SheetPress, age: number) { return this.post<AnswerSheet>(`/ai/runs/${run}/sheet`, { ...press, age }); }
  dismissAiQuestion(id: string) { return this.send<null>("POST", `/ai/runs/${id}/dismiss_question`, { keepalive: true }); }
  // A watch for the same url answers the one already there.
  webWatches() { return this.get<WebWatch[]>("/web/watches"); }
  watchWebPage(url: string) { return this.post<WebWatch>("/web/watches", { url }); }
  unwatchWebPage(id: string) { return this.delete<null>(`/web/watches/${id}`); }
  // A draft answer the question queue wrote into a note was discarded, so
  // the question is not answered again.
  discardAgentQuestion(pageId: string, hash: string) { return this.post<null>("/agent_questions/discard", { page_id: pageId, hash }); }
  // The member's latest filed entries, by the daily note and stamp of each.
  filings() { return this.get<{ page_id: string; anchor: string; folder_id: string }[]>("/ai/filings"); }
  aiConversations() { return this.get<AiConversation[]>("/ai/runs"); }
  // The latest messages of a conversation, or with `before`, those before that run.
  aiConversation(id: string, before?: string) { return this.get<AiRun[]>(`/ai/runs/${id}/conversation`, before ? { before } : undefined); }
  deleteAiConversation(id: string) { return this.delete(`/ai/runs/${id}`); }
  // What this device can do for workflows. The server waits for such a
  // device, seen recently, before it runs a workflow with a key copy.
  reportCapabilities(capabilities: { runs_workflows: boolean; background: boolean; platform: "desktop" | "browser" | "runner" }) {
    return this.put<null>("/session/capabilities", capabilities);
  }
  // The member's own workflows in this workspace.
  workflows() { return this.get<Workflow[]>("/workflows"); }
  createWorkflow(attrs: WorkflowAttrs) { return this.post<Workflow>("/workflows", attrs); }
  // With `key`, the edit also replaces the server's copies of collection
  // keys; without it, changing the instructions or `saves`, or setting a
  // tool, deletes them.
  // `full_access_clients` replaces the whole list, and only the member's own
  // signed-in session may send it.
  updateWorkflow(id: string, attrs: Partial<WorkflowAttrs> & { enabled?: boolean; key?: WorkflowKeyGrant; full_access_clients?: string[] }) { return this.patch<Workflow>(`/workflows/${id}`, attrs); }
  // One client's access: the answer to a `workflow_limited` notification.
  setWorkflowClient(id: string, clientId: string, access: "full" | "limited") { return this.put<Workflow>(`/workflows/${id}/clients/${clientId}`, { access }); }
  // A connected account's access, by provider ("todoist").
  setWorkflowIntegration(id: string, provider: string, access: "full" | "limited") { return this.put<Workflow>(`/workflows/${id}/integrations/${provider}`, { access }); }
  // The public key a desktop wraps a workflow's copies to, and the hosts the
  // confirmation names. 422 when the server has no encryption key of its own.
  workflowKeyHolder() { return this.get<WorkflowKeyHolder>("/workflows/key_holder"); }
  // Replaces the workflow's copies; answers the workflow.
  grantWorkflowKey(id: string, grant: WorkflowKeyGrant) { return this.put<Workflow>(`/workflows/${id}/key`, grant); }
  // The workflow's owner, or an owner or admin, deletes its copies.
  removeWorkflowKey(id: string) { return this.delete(`/workflows/${id}/key`); }
  // Every workflow in the workspace that holds copies, for any member.
  workflowKeys() { return this.get<WorkflowKeyEntry[]>("/workflows/keys"); }
  deleteWorkflow(id: string, keepalive = false) { return this.delete(`/workflows/${id}`, keepalive); }
  // The tools a workflow may run by itself, with no AI.
  workflowTools() { return this.get<WorkflowTool[]>("/workflows/tools"); }
  // Refused with 422 while a run of it has not finished, and when the run
  // could not start; that failed run is saved. `runId` names the run, so a
  // start sent again with it answers the run the first one made. `retries` as
  // in `aiRun`.
  runWorkflow(id: string, runId?: string, retries?: string) { return this.post<{ run_id: string } | RepeatedRun>(`/workflows/${id}/run`, { id: runId, retries }); }
  // A device workflow's run whose loop this device drives: with `asked` one
  // the member starts now, otherwise the one this session claimed, and 409
  // when it no longer holds the claim. No note text is sent.
  // `driver`, this window's key, gets a start sent again the same offer.
  async startDeviceLoop(id: string, attrs: { asked?: boolean | undefined; id?: string | undefined; driver?: string | undefined; retries?: string | undefined; memory_notes: string[]; through: string | null; more: boolean; context?: DeviceContextIds | undefined }) {
    return this.post<DeviceLoopOffer | RepeatedRun>(`/workflows/${id}/run`, { loop: "device", ...attrs, ...(await this.sealsLeftOff()) });
  }
  // The member's own provider settings with the key, for a run this device drives.
  aiProviderKey(id: string) { return this.get<ProviderKey>(`/ai/providers/${id}/key`); }
  // 409 once the run has ended.
  deviceToolCalls(runId: string, calls: DeviceToolCall[]) { return this.post<{ results: DeviceToolResult[] }>(`/ai/runs/${runId}/tool_calls`, { calls }); }
  // Tells the server that this device seals what a run it drives leaves off,
  // which it asks of no other run while notes are encrypted.
  private async sealsLeftOff(more = {}) {
    return (await this.sealing?.blocked("pages")) === null && (await this.sealing!.encrypts("pages")) ? { seals_left_off: true, ...more } : {};
  }
  // A `left_off` call as the server may see it. While notes are encrypted,
  // each item goes sealed, without those of `known`, which gets the new ones;
  // one this device can't seal is left out.
  async sealedLeftOff(call: DeviceToolCall, known: Pick<LeftOffItem, "data">[]): Promise<DeviceToolCall> {
    const items = (call.arguments as { items?: unknown } | null)?.items;
    if (call.name !== "left_off" || !Array.isArray(items)) return call;
    const sealed: unknown[] = [];
    try {
      if (!(await this.sealing?.encrypts("pages"))) return call;
      for (const item of items.slice(0, 10)) {
        const { reason, record, source } = item ?? {};
        const title = oneLine(item?.title, 120);
        if (!title || known.some((k) => k.data?.title.toLowerCase() === title.toLowerCase())) continue;
        const data = { title, name: oneLine(item?.name, 80) || null };
        const id = crypto.randomUUID();
        const { ciphertext, key_version } = await this.sealing!.wrapped(id, data);
        sealed.push({ id, reason, record, source, ciphertext, key_version });
        known.push({ data });
      }
    } catch (e) {
      if (e instanceof Superseded) throw e;
    }
    return { ...call, arguments: { items: sealed } };
  }
  finishDeviceRun(runId: string, end: { reply: string | null; failed: boolean; error: string | null; failure?: DeviceFailure; pictures_unseen?: boolean }) { return this.post<AiRun>(`/ai/runs/${runId}/finish`, end); }
  // Sets up the workflow an extension's manifest declares, or resumes it.
  // `scopes`: those of the scope option this member picked, which the member's runs of the extension's workflows get.
  ensureWorkflow(extensionId: string, key: string, scopes: string[]) { return this.put<Workflow>(`/workflows/extensions/${encodeURIComponent(extensionId)}/${encodeURIComponent(key)}`, { scopes }); }
  setExtensionWorkflowScopes(extensionId: string, scopes: string[]) { return this.patch<void>(`/workflows/extensions/${encodeURIComponent(extensionId)}`, { scopes }); }
  // Pauses the member's workflows of an extension they turned off.
  pauseExtensionWorkflows(extensionId: string) { return this.patch<void>(`/workflows/extensions/${encodeURIComponent(extensionId)}`, { enabled: false }); }
  // Device workflows whose time has come and that no device has claimed.
  // `had`: the runs of rule passes to leave out, where this device can run them.
  dueWorkflows(had?: string[]) { return this.get<DueWorkflow[]>(`/workflows/due${had ? `?passes=1&had=${had.join(",")}` : ""}`); }
  // 409 when another device claimed it first or it is no longer due.
  // `run_id`: that of the run the member asked for, null for a due start.
  claimWorkflow(id: string) { return this.post<{ id: string; run_id?: string | null; since: string | null; device_context?: DeviceContextReach | null }>(`/workflows/${id}/claim`); }
  // 10 runs, newest first; with `before`, the 10 older than that run.
  workflowRuns(id: string, before?: string) { return this.get<AiRun[]>(`/workflows/${id}/runs${before ? `?before=${encodeURIComponent(before)}` : ""}`); }
  // 30 runs of the member's workflows, newest first; with `before`, those older than that run.
  allWorkflowRuns(filter: { before?: string; workflow?: string; result?: string; days?: number; q?: string }) {
    const query: Record<string, string> = {};
    for (const [key, value] of Object.entries(filter)) if (value) query[key] = String(value);
    return this.send<AiRun[]>("GET", "/workflows/runs", { query });
  }
  // A try saves nothing: its changes come back as `tried`. Only the latest
  // try is kept, for a day.
  tryWorkflow(id: string, on: { on: "last_week" } | { on: "record"; record: "Task" | "Page"; id: string }) { return this.post<{ run_id: string }>(`/workflows/${id}/try`, on); }
  lastTry(id: string) { return this.get<AiRun | null>(`/workflows/${id}/try`); }
  // Earlier settings, newest first; restoring one is a save of its settings.
  workflowVersions(id: string) { return this.get<WorkflowVersion[]>(`/workflows/${id}/versions`); }
  // The member's MCP clients that can write records of this kind and were
  // used lately, by name.
  workflowWriters(record: string) { return this.get<{ mcp_writers: string[] }>(`/workflows/writers?record=${encodeURIComponent(record)}`); }
  // A proposed event on an encrypted calendar is encrypted here, under an id this device picks.
  // `record`: a proposed extension record the extension host sealed, or a
  // note write sealed with the pages key.
  async applyAiAction(action: AiAction, record: SealedRecord | SealedNote | null = null) {
    if (record) return this.post<AiAction>(`/ai/actions/${action.id}/apply`, { sealed: record });
    if (action.remote) {
      const body = action.unconfirmed_at ? { again: action.unconfirmed_at } : {};
      return this.send<AiAction>("POST", `/ai/actions/${action.id}/apply`, { body, timeout: SERVICE_TIMEOUT });
    }
    if (action.tool !== "events_create" || !(await this.sealing?.encrypts("calendar_events"))) {
      return this.post<AiAction>(`/ai/actions/${action.id}/apply`, { shown: action.collection?.parts });
    }
    const id = crypto.randomUUID();
    const { ciphertext, key_version } = await this.sealing!.event(id, { title: "", ...action.arguments });
    return this.post<AiAction>(`/ai/actions/${action.id}/apply`, { sealed: { id, ciphertext, key_version } });
  }
  // Decides each action in order on the server; one failing leaves the rest decided.
  // `records`: by action id, proposed extension records the extension host sealed.
  // `together`: one transaction, in the order the changes were made (undo
  // newest first), each change using what the earlier ones made.
  // `sealing` false: no event here needs encrypting.
  async decideAiActions(actions: AiAction[], decision: "accept" | "skip" | "undo" | "reopen", records: Record<string, SealedRecord> = {}, together = false, sealing = true) {
    const sealed: Record<string, SealedRecord> = { ...records };
    if (sealing && decision === "accept" && actions.some((a) => a.tool === "events_create") && (await this.sealing?.encrypts("calendar_events"))) {
      for (const action of actions.filter((a) => a.tool === "events_create")) {
        const id = crypto.randomUUID();
        const { ciphertext, key_version } = await this.sealing!.event(id, { title: "", ...action.arguments });
        sealed[action.id] = { id, ciphertext, key_version };
      }
    }
    // Only a change accepted by itself is sent to its service again.
    const again = decision === "accept" && actions.length === 1 && actions[0].unconfirmed_at;
    return this.send<{ results: { id: string; status: number; action?: AiAction; error?: string }[] }>("POST", "/ai/actions/batch", {
      body: {
        ids: actions.map((a) => a.id), decision, ...(Object.keys(sealed).length ? { sealed } : {}), ...(together ? { together: true } : {}),
        ...(again ? { again: { [actions[0].id]: again } } : {}),
        // What the cards said of a collection's change, which is refused once it isn't so.
        ...(actions.some((a) => a.collection) ? { shown: Object.fromEntries(actions.map((a) => [a.id, a.collection?.parts])) } : {})
      },
      ...(decision === "accept" && actions.some((a) => a.remote) ? { timeout: SERVICE_TIMEOUT } : {})
    });
  }
  editAiAction(id: string, args: Record<string, unknown>) { return this.patch<AiAction>(`/ai/actions/${id}`, { arguments: args }); }
  // The conversation a held message answers, read from its service now.
  aiReplyThread(id: string, names?: boolean) { return this.send<ReplyThread>("GET", `/ai/actions/${id}/thread${names ? "?names=true" : ""}`, { timeout: SERVICE_TIMEOUT }); }
  // Sends a held message as its card showed it: `seen` is the thread's.
  // `again`: the `started_at` of a send without an answer, to repeat it.
  sendAiReply(id: string, body: { text: string; seen: string; again?: string | undefined }) {
    return this.send<AiAction>("POST", `/ai/actions/${id}/send`, { body, timeout: SERVICE_TIMEOUT });
  }
  aiProposals() { return this.get<AiAction[]>("/ai/actions?status=proposed"); }
  // Changes applied in the last day that can still be undone.
  aiUndoable() { return this.get<AiAction[]>("/ai/actions?status=undoable"); }
  // Note writes of workflow runs on Auto that wait for a device to
  // encrypt them, oldest first.
  aiAutoApply() { return this.get<AiAction[]>("/ai/actions?auto_apply=1"); }
  rejectAiAction(id: string) { return this.post<AiAction>(`/ai/actions/${id}/reject`); }
  // Makes the task of a left-off item, once however often it is asked. The
  // server reads `title` only of an item it holds sealed.
  addLeftOff(id: string, title: string) { return this.post<{ action: AiAction }>(`/ai/left_off/${id}/add`, { title }); }
  snoozeNeed(key: string, back_on: string | null) {
    const path = `/needs/snoozes/${encodeURIComponent(key)}`;
    return back_on ? this.put(path, { back_on }) : this.delete(path);
  }
  undoAiAction(id: string) { return this.post<AiAction>(`/ai/actions/${id}/undo`); }
  mcpChanges() { return this.get<AiAction[]>("/ai/actions"); }
  aiSuggestions(request: AiSuggestionRequest) {
    return this.post<AiSuggestionAnswer>("/ai/suggestions", request);
  }
  // The people named in a short answer, as people_proposals.ts reads them.
  aiPeople(text: string, allowSealed: boolean) {
    return this.post<import("./people_proposals").Found>("/ai/people", { text, allow_sealed: allowSealed });
  }
}

// `base_updated_at`, on a sealed update: the record's updated_at as this
// device read it, and the server answers 409 when it changed since.
export interface SealedRecord { id: string; ciphertext: string; key_version: number; base_updated_at?: string }

// An agent's note write, encrypted on this device and sent with the accept.
// `created`: the note does not exist yet and the server makes it with the
// accept. Otherwise `base_updated_at` is the note's updated_at as this
// device read it, and the server answers 409 when the note changed since.
// `parent_id`: the folder a new daily note goes in.
export interface SealedNote extends SealedRecord {
  category: string | null;
  date: string | null;
  tag_names: string[];
  base_updated_at?: string;
  created?: true;
  parent_id?: string;
}

// Installs, runs and polices extensions. Each enabled extension runs in a
// sandbox and reaches the app only through messages this host answers
// after checking the extension's scopes. Reads are served from the store;
// anything that goes to the server uses a token minted for that extension
// with just its scopes, and the sandbox never sees the token.
//
// Storage: `ext_installed:<account>` (ids installed from an index),
// `ext:<account>:<id>` (that extension's manifest and code),
// `ext_origin:<account>:<id>` (the custom index it came from), `ext_index_url`.
// The server binds an extension's token to one workspace, so enabling and
// settings are per workspace: `ext_settings:<account>:<id>`,
// `ext_settings_at:<account>:<id>` (their nextOrder), `ext_enabled:<account>`, `ext_token:<account>:<id>`,
// `ext_device:<account>:<id>`, `ext_scopes:<account>:<id>` (the scopes the
// person granted), `ext_registered:<account>:<id>` (the manifest version
// whose collections and tools the server last took),
// `ext_auto_noted:<account>:<person>:<id>` (it has been on here for them,
// so turning on by itself needs no note; web_boot.js keeps it),
// `ext_choice:<account>:<id>` (the scope option its token was minted with),
// `ext_views:<account>` (the tabs extensions last registered, see kept_views.ts),
// `own_collections:<server>|<account>` (the own collections, see own.ts).
// `ext_enabled` lists what runs on this device. The member's `extensions`
// preference syncs what they enabled, with the scopes, scope option and
// source approved; a device that has the same code turns those on by itself.
import { hiddenLinks, isHidden, kept, mergedGone, mergedPairs } from "../kept";
import spec from "./spec.json";
import { validateManifest, validateIndex, compareVersions, effectiveScopes, tokenScopes, APP_VERSION, API_VERSION, KIND, VIEW_PATH, type Listing, type Manifest, type IndexEntry } from "./manifest";
import { workerSandbox, type Sandbox, type SandboxFactory } from "./sandbox";
import { activated, sandboxedFrame, restyleFrames, type FrameFactory } from "./frame_host";
import { extensionStyle } from "./style_check";
import { Api, ApiError, Superseded, UNREACHABLE, secureAddress } from "../api";
import { onDevice, startWorkflowRun } from "../device_workflows";
import { SYSTEM_FOLDER, ExtensionNotReady, RECORD_READ_STALE, sameInstant, type ExtensionRecordSender, type ExtensionRecordWrite, type Store } from "../store";
import { RecordCopy } from "./record_copy";
import type { LocalFs } from "../platform";
import type { AiAction, AiRun, CalendarEvent, ExtensionWorkflowStatus, Page, TagUse, Task, UndoLastResult, Workflow } from "../types";
import { CORE, keysFor, search, type CollectionKeys, type StoredRecord } from "../collection_keys";
import type { View } from "../screens/widgets";
import { VIEW_ICONS } from "../screens/nav";
import type { TileSize } from "../ui/responsive";
import { referenceLabel } from "../references";
import { coreLabel, parseCoreRef, type Backlink } from "../links";
import { notesLinking } from "../link_search";
import { linkIndexFor, refsIn } from "../link_index";
import { changeRows, noteWords } from "../note_words";
import { dropText, keepText, nextOrder, openText, unstored } from "../stored_text";
import * as cc from "../collection_crypto";
import { builtIn, hostFor, registerHost } from "./hosts";
import { parseExtRoute } from "../ext_routes";
import { leaves, normalizeLayout } from "../layout";
import { isOwn, keptExtensionViews, keptView, keptViews, keptViewsKey } from "./kept_views";
import { fieldsMoved, movedFields, OWN_RECORDS, ownList, ownManifest, ownView, ownViews, shownFields, type OwnCollection } from "./own";
import type { FieldOps, Loses } from "./own_sealed";
import { parseRule } from "../recurrence";
import { wasmLoaded, wasmReady } from "../wasm";
import { workspaceCurrency } from "../currency";
import { cleanSaved, LOOK_KEYS } from "../theme";
import { uploadError } from "../attachments";
import { attempt, notice, noticePartly, undoNote, undoWindow } from "../notify";
import { noteTitle } from "../format";
import { wordCount } from "../markdown";
import { isNoteOrCanvas } from "../page_kind";
import { isClosed } from "../task_status";

const CODE_LIMIT = 512 * 1024;
// How often a running app looks for new versions of official extensions.
const UPDATE_CHECK_MS = 30 * 60_000;
const RENDER_LIMIT = 200 * 1024;
const KEPT_RENDERS = 30;
const renderKey = (extensionId: string, viewId: string, path: string) => `${extensionId}\n${viewId}\n${path}`;
const SETTINGS_LIMIT = 64 * 1024;
// The server refuses an `extension_state` preference over 40,000 bytes.
const STATE_LIMIT = 4 * 1024;
const STATE_TOTAL_LIMIT = 36_000;
const SYNC_WAIT = 10_000;
const NOT_SYNCED = "Your saved answers haven't synced to this device yet. Try again once you're online.";
const CALL_TIMEOUT = 5000;
// A command may read every note; a render must not hold a pane that long.
const COMMAND_TIMEOUT = 120_000;
// A view usually reads its records from the server before it answers.
const VIEW_TIMEOUT = 20_000;
const NOT_RUNNING = "The extension is turned off or was removed";
const NO_VIEW_LEFT = "The extension was updated and no longer has this tab";
const FOLDER = ".aquamarine/extensions";
const ROUTE = /^[\w-]+(\/[\w-]+)*$/;
const REFERENCE_LIMIT = 8;

export type Source = "index" | "folder";

export interface Installed {
  manifest: Manifest;
  code: string;
  source: Source;
  // Installed from the server's own index rather than a custom index or the folder.
  official: boolean;
}

export interface WidgetEntry { extensionId: string; kind: string; name: string }
export interface CommandEntry { extensionId: string; extensionName: string; id: string; name: string }
// `ink`: the view takes handwriting on its records (frame_ink.ts).
// `listing`: the collection whose listing names this view, with the
// listing's name and icon, and its form for a new record if it has one.
// `within`: the extension it is a part of, whose link in the sidebar stands
// for this view too.
// `about`: the extension's description, in tabs kept for an app whose host
// waits for a screen that needs it, as the demo's does.
export interface ViewEntry { within?: string; about?: string; extensionId: string; id: string; name: string; icon: string; wide: boolean; ink?: boolean; listing?: { collection: string; name: string; icon: string; form?: { singular: string; path: string } } }
export type ReferenceEntry = Manifest["references"][number] & { extensionId: string; extensionName: string };
// `saved` is the name written into the note when it must not be the title.
export interface ReferenceMatch { id: string; title: string; subtitle: string | null; saved?: string }
// What a view's action may answer: a path in the same view to open, and a
// status line, optionally with a button that runs another action.
export interface ViewResult { go?: string; toast?: string | { text?: string; kind?: unknown; undo?: { action?: string; value?: unknown; label?: string } } }
export interface ViewToast { text: string; failed?: boolean; undo: { action: string; value: string; label: string } | null }
export interface ViewOutcome { path: string; toast: ViewToast | null }
const TOAST_LIMIT = 200;
// A toast of `views.toast` may name each of ten files.
const LATE_TOAST_LIMIT = 1000;
const LATE_TOASTS = 3;
const LATE_TOAST_MS = 5 * 60_000;

export interface ExtensionState {
  id: string;
  manifest: Manifest;
  source: Source;
  official: boolean;
  // The custom index it was installed from.
  origin: string | null;
  enabled: boolean;
  running: boolean;
  error: string | null;
}

// What installing `after` over `before` changes in what the extension may
// do. A tool that keeps its name but acts on another collection or action
// is changed. Scopes are compared with the scope option `choice` applied.
export function manifestChanges(before: Manifest, after: Manifest, choice: string | null = null) {
  const added = (a: string[], b: string[]) => b.filter((x) => !a.includes(x));
  const names = (m: Manifest) => m.tools.map((t) => t.name);
  const [was, now] = [effectiveScopes(before, choice), effectiveScopes(after, choice)];
  const toolsChanged = after.tools.filter((t) => before.tools.some((o) => o.name === t.name && (o.collection !== t.collection || o.action !== t.action))).map((t) => t.name);
  // A workflow's instructions run unattended as the member, so new or
  // changed ones are named too.
  const declared = (m: Manifest) => new Map((m.workflows ?? []).map((w) => [w.id, JSON.stringify(w)]));
  const wasDeclared = declared(before);
  return {
    scopesAdded: added(was, now),
    scopesRemoved: added(now, was),
    toolsAdded: added(names(before), names(after)),
    toolsRemoved: added(names(after), names(before)),
    toolsChanged,
    workflowsChanged: [...declared(after)].filter(([id, w]) => wasDeclared.get(id) !== w).map(([id]) => after.workflows.find((w) => w.id === id)!.name)
  };
}

// One entry of the synced `extensions` preference. `choice` is the option
// picked for the manifest's `scopeChoices`.
// `at`: when it was first turned on in the workspace, which orders the sidebar.
interface Approval { scopes: string[]; source: string; choice?: string; at?: string }

// The `auto-enable` event's detail: `enabled` false means the copy here
// asks for more scopes than were approved, or comes from another source,
// so it waits for the enable prompt.
export interface AutoEnable { id: string; name: string; enabled: boolean }

export class ScopeError extends Error {
  scope: string;
  constructor(name: string, scope: string) {
    super(`${name} does not have the ${scope} scope`);
    this.scope = scope;
  }
}

interface Running {
  manifest: Manifest;
  sandbox: Sandbox;
  api: Api;
  widgets: Map<string, WidgetEntry>;
  commands: Map<string, CommandEntry>;
  views: Map<string, ViewEntry>;
  // Its code has run, so `views` holds every tab it registers at start.
  ready: boolean;
  // The one row it offers Today's tray, once it may show there.
  tray: TrayOffer | null;
  // The keywords of its manifest readings it registered a reading for.
  readings: Set<string>;
  // Each task as it last read or wrote it: what its next change of the
  // notes is made on, though the task may have synced since.
  tasksRead: Map<string, Task>;
  // Its last change of each task's notes still being sent. `copy`: the task
  // with those notes, and `saved` what a change made on that copy is based on
  // once the answer is in.
  notesSending: Map<string, { copy: Task; saved: Promise<Task> }>;
  // Its checked `ui.style` sheet, for its own frames.
  style: string;
  seq: number;
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>;
  // Commands the person started that have not finished; workspace.open
  // only works while one runs.
  commandsRunning: number;
  // The calls of `views.toast` it has left: one for each command and action,
  // of the last few, and the time each ends.
  lateToasts: { until: number }[];
  // The tray row whose answer is running; people.propose only works then.
  answering: string | null;
  // For an own collection: what the server says of it.
  own?: OwnCollection;
  // Tab renders that have not finished.
  viewsRendering: number;
}

export interface TrayOffer { extensionId: string; extensionName: string; id: string; text: string; placeholder: string }
// A manifest reading the composer can offer: its keyword starts the text.
export interface ExtensionReading { extensionId: string; extensionName: string; keyword: string; name: string }
// How long a reading's preview may take before the chip shows without it.
const READING_PREVIEW_MS = 50;
const RECORD_ID = /^[\w-]{1,64}$/;

// The text after a reading's keyword, or null when the text doesn't start
// with it.
function readingText(reading: ExtensionReading, text: string): string | null {
  const m = /^\s*(\S+)(?:\s+([\s\S]*))?$/.exec(text);
  return m && m[1].toLowerCase() === reading.keyword ? (m[2] ?? "").trim().slice(0, 4000) : null;
}
// An answer whose people Today's tray lists for adding to People, from
// people.propose. Kept on this device until Add or Not now, for the day.
export interface PeopleProposal { extensionId: string; id: string; question: string; text: string; places: string[]; day: string }
// What the person said to an extension's tray rows in this workspace, kept
// by the host so the extension can't ask past it: `notNow` counts "Not now"
// in a row, and the row stays hidden for the day it was pressed.
interface TrayAnswers { notNow: number; stopped: boolean; hidden: { id: string; on: string } | null }
const TRAY_NOT_NOW_LIMIT = 2;
type StatePart = "state" | "sealed" | "tray";

const NO_VIEW: View = { route: "", pageId: null };
// The nextOrder of the settings under `key`.
const settingsAt = (key: string) => key.replace("ext_settings:", "ext_settings_at:");
const TOKEN_KEYS = ["ext_token", "ext_device", "ext_scopes", "ext_choice"];

export interface HostOptions {
  fs?: LocalFs | null;
  fetch?: typeof globalThis.fetch;
  sandbox?: SandboxFactory;
  frame?: FrameFactory;
  // Whether official extensions update by themselves (see autoUpdate).
  autoUpdate?: boolean;
}

// Handlers reach the host's private helpers, so `this` is typed loosely.
type Handler = (this: any, ext: Running, args: unknown[]) => unknown;

const METHOD_SCOPES: Record<string, string | null> = Object.fromEntries(spec.methods.map((m) => [m.name, m.scope]));
// Methods that send text to a store the server keeps in the clear, and
// `web.read`, whose address the server and the page's site see. Deletes
// carry no text; records check their own collection on the server.
const PLAIN_WRITES = new Set([...spec.methods.filter((m) => ["write:tasks", "write:calendar", "write:routines"].includes(m.scope ?? "") && !m.name.endsWith(".delete")).map((m) => m.name), "web.read"]);
// The fields of a card that Study counts and groups by (withoutText).
const DRAWN = ["note_id", "state", "due", "introduced"];
// An own collection has no code to hear it.
const SILENT: Sandbox = { post() {}, onMessage() {}, terminate() {} };
// How long until a list of own collections that the server failed to give is
// asked for again.
const OWN_RETRY_MS = 60_000;
const RECORD_WRITES = new Set(["records.create", "records.update", "records.delete"]);
// The most records the server lists at once (extension_records.rs).
const LIST_LIMIT = 500;
// `whole` of collectionRecords. A symbol, which no extension's message can carry.
const WHOLE = Symbol("whole");
// How many deleted records' hidden values wait for an Undo, as many as Undo
// reaches back (notify.ts).
const DELETED_KEPT = 100;
// Where an extension's task writes wait in the record outbox: no collection
// can have this name (manifest.ts NAME).
const TASKS = "#tasks";
// One record of `collection` in a message: "books" is a book, "gift_ideas" a
// gift idea. Unlike manifest.ts `singular`, it keeps the words apart and
// knows "people", which no keyword names.
function oneOf(collection: string) {
  if (collection === TASKS) return "task";
  const words = collection.split("_").filter(Boolean);
  const last = words.pop() ?? "record";
  const one = last === "people" ? "person" : last.endsWith("ies") ? `${last.slice(0, -3)}y` : last.endsWith("s") && !/(ss|us)$/.test(last) ? last.slice(0, -1) : last;
  return [...words, one].join(" ");
}
const deleted = (collection: string, data: unknown = null) => new ApiError(404, `This ${oneOf(collection)} was deleted, so your change wasn't saved.`, data);
// The most of an extension's calendar events the server lists at once.
const EVENT_LIST_LIMIT = 200;

const str = (value: unknown, what: string) => {
  if (typeof value !== "string" || !value) throw new Error(`${what} must be a non-empty string`);
  return value;
};
// Record ids go into request paths, so only a UUID passes.
const id = (value: unknown) => {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new Error("id must be a record id");
  return value;
};
const obj = (value: unknown, what: string) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${what} must be an object`);
  return value as Record<string, unknown>;
};
const pick = (value: unknown, keys: string[], what: string) => {
  const source = obj(value, what);
  return Object.fromEntries(keys.filter((k) => k in source).map((k) => [k, source[k]]));
};
const withoutBody = ({ body: _body, ...page }: Page) => page;
// The server files a page under any page; an extension may file only under
// an active folder.
const folderId = (store: Store, value: unknown) => {
  const folder = typeof value === "string" ? store.pages.get(value) : undefined;
  if (folder?.kind !== "folder" || folder.archived_at) throw new Error("That isn't a folder.");
  return folder.id;
};

export interface ProposedRecord { extension: string; collection: string; values: Record<string, unknown> }

export { hostFor };

export class ExtensionHost extends EventTarget {
  store: Store;
  fs: LocalFs | null;
  fetchFn: typeof globalThis.fetch;
  // The extension records this device has read, with its queued writes.
  private records: RecordCopy;
  makeSandbox: SandboxFactory;
  makeFrame: FrameFactory;
  private autoUpdates: boolean;
  installed = new Map<string, Installed>();
  running = new Map<string, Running>();
  errors = new Map<string, string>();
  // Keys of `errors` that name a folder in the workspace folder, not an extension id.
  private folderKeys = new Set<string>();
  loaded = false;
  // startEnabled has run for the open workspace (see drawsKept).
  private startedEnabled = false;
  private account: string | null = null;
  // The shell sets these: what the active tab shows, and a way to open a route.
  view: (() => View) | null = null;
  open: ((route: string) => void) | null = null;
  private changeQueued = false;
  // Ids being enabled or disabled here, which following the approvals
  // leaves alone, and `<account>:<id>` already turned on by itself or
  // offered this session, so a failure is not retried on every change.
  private busy = new Set<string>();
  private autoTried = new Set<string>();
  // `<account>:<id>` of approved extensions this device tried to install by
  // itself this session.
  private installTried = new Set<string>();
  // Ids installing by themselves now.
  private autoInstalling = new Set<string>();
  // `<account>:<id>` installed here this session while already approved:
  // the person chose it here, so it turning on by itself needs no note.
  private installedApproved = new Set<string>();
  // `<account>:<id>` of extensions stopped here because the server refused
  // their token.
  private ended = new Set<string>();

  constructor(store: Store, { fs = null, fetch: fetchFn, sandbox = workerSandbox, frame = sandboxedFrame, autoUpdate = false }: HostOptions = {}) {
    super();
    this.autoUpdates = autoUpdate;
    this.store = store;
    this.fs = fs;
    this.fetchFn = fetchFn || store.fetchFn || globalThis.fetch.bind(globalThis);
    this.makeSandbox = sandbox;
    this.makeFrame = frame;
    registerHost(store, this);
    this.records = new RecordCopy(store);
    store.extensionSender = this.recordSender();
    // The app makes the host after the first screen, so screens already
    // drawn read it again. Before subscribing, as this change is not one
    // the host itself acts on.
    store.changed();
    store.subscribe(() => this.storeChanged());
    // The session can end before the host exists, as when the server refuses
    // it at start.
    if (!store.signedIn) this.signedOut();
  }

  // Lifecycle ----------------------------------------------------------------

  // Started with no session, though none is known to have ended here: a
  // keychain that failed may give the token at the next start. The tokens
  // stay until a session ends or someone signs in.
  private unread = false;

  private signedOut() {
    this.unread = !this.loaded && this.store.read("session_ended") == null;
    if (!this.unread) this.revokeAll();
    this.loaded = false;
  }

  // The last sync that saved_sync.ts was told of.
  private savedSyncedAt: Date | null = null;
  private storeChanged() {
    if (!this.store.signedIn) { this.signedOut(); return; }
    if (this.unread) { this.unread = false; this.revokeAll(); }
    if (!this.loaded && this.store.hasWorkspace) { this.load(); return; }
    if (this.loaded && this.store.accountId !== this.account) {
      this.account = this.store.accountId;
      for (const id of [...this.running.keys()]) this.stop(id);
      for (const id of this.installed.keys()) this.errors.delete(id);
      this.startedEnabled = false;
      this.readInstalled();
      this.startOwn();
      this.rescan();
      void this.autoUpdate(true);
    } else if (this.loaded && this.folder !== this.scanned) {
      this.rescan();
    } else if (this.loaded) {
      this.followApprovals();
      this.keepOrder();
      this.nameTabs();
      void this.autoUpdate();
      this.followOwn();
    }
    if (this.syncWaiters.length && this.syncedState()) {
      for (const resolve of this.syncWaiters.splice(0)) resolve();
    }
    if (this.store.syncedAt !== this.savedSyncedAt && this.running.has("saved")) {
      this.savedSyncedAt = this.store.syncedAt;
      void import("../saved_sync").then((m) => m.afterSync(this.store)).catch(() => {});
    }
    if (this.changeQueued) return;
    this.changeQueued = true;
    queueMicrotask(() => {
      this.changeQueued = false;
      this.broadcast("change", null);
    });
  }

  // Reads what is installed and starts what is enabled.
  async load() {
    if (this.loaded) return;
    this.loaded = true;
    this.startedEnabled = false;
    this.account = this.store.accountId;
    this.readInstalled();
    this.startOwn();
    await this.scanFolder();
    this.startEnabled();
    this.changed();
    void this.autoUpdate(true);
  }

  // The open workspace's installs. Copies saved before installs were kept
  // per workspace go to the workspace open when this first runs, and to
  // each workspace that has them turned on, so none is turned off.
  private readInstalled() {
    if (this.store.read("ext_installed") !== null) {
      const accounts = [this.store.accountId, ...this.storedKeys("ext_enabled:").map((k) => k.slice("ext_enabled:".length))];
      for (const id of this.list("ext_installed")) {
        const saved = this.store.read(`ext:${id}`);
        const origin = this.store.read(`ext_origin:${id}`);
        for (const account of new Set(accounts)) {
          if (!saved || (account !== this.store.accountId && !this.list(`ext_enabled:${account}`).includes(id))) continue;
          const list = `ext_installed:${account}`;
          if (!this.store.read(`ext:${account}:${id}`)) {
            this.store.write(`ext:${account}:${id}`, saved);
            this.store.write(`ext_origin:${account}:${id}`, origin);
          }
          this.setList(list, [...new Set([...this.list(list), id])]);
        }
        this.store.write(`ext:${id}`, null);
        this.store.write(`ext_origin:${id}`, null);
      }
      this.store.write("ext_installed", null);
    }
    this.installed.clear();
    for (const id of this.list(this.installedKey)) {
      const saved = this.store.read(this.key("ext", id));
      if (!saved) continue;
      try {
        const { manifest, code, official } = JSON.parse(saved);
        // Installs saved before the flag existed count as official only while no custom index is set.
        const fromServer = typeof official === "boolean" ? official : this.indexIsOfficial;
        this.installed.set(id, { manifest: validateManifest(manifest), code: String(code), source: "index", official: fromServer });
      } catch (e) {
        this.errors.set(id, (e as Error).message);
      }
    }
  }

  // An enabled extension whose folder is gone is disabled so its token is
  // revoked; one whose manifest now asks for more than it was granted waits
  // to be enabled again. While a desktop workspace has no folder yet its
  // folder extensions are unknown, so nothing starts and nothing is disabled.
  // The same goes for a folder still being read; its scan runs this at the end.
  private startEnabled() {
    if (this.scanning) return;
    this.startedEnabled = true;
    if (this.fs && this.store.vault?.available && !this.store.vault.enabled) return;
    for (const id of this.list(this.enabledKey)) {
      // Gone from this device only, so the other devices keep it.
      if (!this.installed.has(id)) { void this.turnOffHere(id); continue; }
      if (!this.store.read(this.key("ext_token", id))) { this.errors.set(id, "Enable it again to give it a token."); continue; }
      this.start(id);
    }
    this.followApprovals();
  }

  // The synced approvals by id, or null until this workspace's preferences
  // have come from the server: before that they are the defaults, and an
  // empty list would turn everything off.
  private approvals(): Record<string, Approval> | null {
    const me = this.store.me;
    if (!me || !this.store.syncedAt || me.account?.id !== this.store.accountId) return null;
    const value = me.account.preferences?.extensions;
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value as Record<string, any>).flatMap(([id, a]) => {
      if (!a || typeof a !== "object" || typeof a.source !== "string") return [];
      const scopes = Array.isArray(a.scopes) ? a.scopes.filter((s: unknown) => typeof s === "string") : [];
      return [[id, { scopes, source: a.source, ...(typeof a.choice === "string" ? { choice: a.choice } : {}), ...(typeof a.at === "string" ? { at: a.at } : {}) }]];
    }));
  }

  // The member's `extension_state` preference, or null until this
  // workspace's preferences have come from the server: before that it reads
  // as empty, and a write from it would start a second device over.
  private syncedState(): Record<string, unknown> | null {
    const me = this.store.me;
    if (!me || !this.store.syncedAt || me.account?.id !== this.store.accountId) return null;
    const value = me.account.preferences?.extension_state;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  }

  private syncWaiters: (() => void)[] = [];

  private whenSynced() {
    if (this.syncedState()) return Promise.resolve();
    if (this.store.offline) return Promise.reject(new Error(NOT_SYNCED));
    return new Promise<void>((resolve, reject) => {
      const done = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(() => {
        this.syncWaiters = this.syncWaiters.filter((w) => w !== done);
        reject(new Error(NOT_SYNCED));
      }, SYNC_WAIT);
      this.syncWaiters.push(done);
    });
  }

  // One extension's part of `extension_state`: `state` is what it saved
  // with `state.set`, or `sealed` the same encrypted, and `tray` what the
  // member answered to its tray rows, which the host writes.
  private partOf(id: string, part: StatePart): Record<string, unknown> | null {
    const all = this.syncedState();
    if (!all) return null;
    const value = (all[id] as Record<string, unknown> | undefined)?.[part];
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  }

  // Where notes are end-to-end encrypted, an extension that reads them could
  // copy their text into its state, so the state is sealed on this device
  // with the notes' key. Its id puts the extension and the member into the
  // associated data, so a server cannot move it to another of either.
  private stateRecordId(extensionId: string) {
    return `extension_state|${extensionId}|${this.store.me?.user?.id ?? ""}`;
  }

  private async readState(extensionId: string): Promise<Record<string, unknown>> {
    const sealed = this.partOf(extensionId, "sealed");
    if (!sealed?.ciphertext) return this.partOf(extensionId, "state") ?? {};
    const row = { id: this.stateRecordId(extensionId), extension_id: CORE, collection: "pages", ciphertext: sealed.ciphertext, key_version: sealed.key_version } as StoredRecord;
    const opened = await keysFor(this.store).open(row);
    return opened.data && typeof opened.data === "object" ? opened.data as Record<string, unknown> : {};
  }

  private async writeState(extensionId: string, values: Record<string, unknown>) {
    if (!(await this.store.api.sealing?.encrypts("pages"))) return this.savePart(extensionId, "state", values);
    // Each seal differs, so an unchanged state would otherwise be sent again.
    if (this.partOf(extensionId, "sealed")?.ciphertext && JSON.stringify(await this.readState(extensionId)) === JSON.stringify(values)) return;
    const { ciphertext, key_version } = await keysFor(this.store).seal(CORE, "pages", this.stateRecordId(extensionId), values);
    this.savePart(extensionId, "sealed", { ciphertext, key_version });
  }

  // Each write starts from the current preference, since the server replaces
  // the whole of it.
  private savePart(id: string, part: StatePart, value: Record<string, unknown>) {
    const all = this.syncedState();
    if (!all) throw new Error(NOT_SYNCED);
    const kept = all[id];
    const { state: _s, sealed: _e, ...mine } = kept && typeof kept === "object" && !Array.isArray(kept) ? kept as Record<string, unknown> : {};
    const extension = part === "tray" ? { ...(kept as Record<string, unknown>), tray: value } : { ...mine, [part]: value };
    const next = { ...all, [id]: extension };
    const json = JSON.stringify(next);
    if (json === JSON.stringify(all)) return;
    if (new TextEncoder().encode(json).length > STATE_TOTAL_LIMIT) throw new Error("Extensions have saved too much state for this account");
    void this.store.updatePreferences({ extension_state: next });
    this.changed();
  }

  private approve(id: string, approval: Approval | null) {
    const me = this.store.me;
    if (!me || me.account?.id !== this.store.accountId) return;
    const value = me.account.preferences?.extensions;
    const known = !!value && typeof value === "object" && !Array.isArray(value) && id in value;
    if (!approval && !known) return;
    // One saved without a time stays without, so it keeps its place in ordered().
    const saved = this.approvals()?.[id];
    const at = saved ? saved.at : new Date().toISOString();
    this.store.setExtensionApprovals({ [id]: approval && { ...approval, ...(at ? { at } : {}) } });
  }

  // Extensions this device enabled before approvals synced have none, which
  // would read as turned off elsewhere. While the member's `extensions`
  // preference has never been written (null, not an empty map), they are
  // approved with their manifest's scopes that the token was granted, and
  // their source, and stay on. Once it exists, it decides, so all of them
  // are written at once. One without a token does not run here and gets no
  // approval. When each was turned on is not known, so they have no `at`,
  // and ordered() sorts them by name.
  private seedApprovals(approved: Record<string, Approval>) {
    if (this.store.me?.account?.preferences?.extensions != null) return;
    const seeded: Record<string, Approval> = {};
    for (const id of this.list(this.enabledKey)) {
      if (!this.installed.has(id) || !this.store.read(this.key("ext_token", id))) continue;
      const granted = this.list(this.key("ext_scopes", id));
      seeded[id] = { scopes: this.asksOf(id).filter((s) => granted.includes(s)), source: this.sourceOf(id), ...this.choiceField(id, this.choiceOf(id)) };
    }
    if (!Object.keys(seeded).length) return;
    Object.assign(approved, seeded);
    this.store.setExtensionApprovals(seeded);
  }

  // Where the installed copy came from; an approval holds only for the same source.
  private sourceOf(id: string) {
    const ext = this.installed.get(id);
    if (!ext) return "";
    if (ext.source === "folder") return "folder";
    return ext.official ? "official" : `index ${this.originOf(id)}`;
  }

  // Turns off here what another device turned off, and turns on what
  // another device enabled when this device has the same code asking for
  // no more than was approved. A copy that asks for more waits for the
  // person to enable it.
  private followApprovals() {
    if (this.scanning || !this.store.signedIn || (this.fs && this.store.vault?.available && !this.store.vault.enabled)) return;
    const approved = this.approvals();
    if (!approved) return;
    this.seedApprovals(approved);
    this.clearNotes(approved);
    const here = this.list(this.enabledKey);
    for (const id of here) {
      if (this.busy.has(id)) continue;
      const approval = approved[id];
      // The scope option was changed on another device, so this device's
      // token takes the scopes of the new one.
      if (approval) {
        const choice = approval.choice;
        // A copy here without that option, such as an older version, keeps its token.
        const offered = !!this.installed.get(id)?.manifest.scopeChoices?.options.some((o) => o.id === choice);
        const changed = offered && this.store.read(this.key("ext_token", id)) && this.store.read(this.key("ext_choice", id)) !== choice;
        if (changed && this.approvalCovers(id, approval)) this.regrant(id, choice ?? null).catch((e) => { this.errors.set(id, (e as Error).message); this.changed(); });
        continue;
      }
      // Turned off elsewhere, so enabling it there again turns it on here
      // again, with its note.
      this.autoTried.delete(`${this.store.accountId}:${id}`);
      this.installedApproved.delete(`${this.store.accountId}:${id}`);
      // The device that turned it off took its MCP tools away, so enabling it
      // here must register them again.
      const registered = this.key("ext_registered", id);
      const version = this.installed.get(id)?.manifest.version;
      if (version && this.store.read(registered) === version) this.store.write(registered, `${version} without tools`);
      this.errors.delete(id);
      void this.turnOffHere(id);
      // An older app turned only this one off: a part left on would bring it back.
      for (const part of this.partsOf(id)) if (approved[part]) void this.disable(part);
    }
    for (const [id, approval] of Object.entries(approved)) {
      const ext = this.installed.get(id);
      const tried = `${this.store.accountId}:${id}`;
      if (!ext && !this.busy.has(id) && !this.installTried.has(tried)) {
        this.installTried.add(tried);
        void this.autoInstall(id, approval);
      }
      if (!ext || here.includes(id) || this.busy.has(id) || this.autoTried.has(tried)) continue;
      this.autoTried.add(tried);
      if (this.approvalCovers(id, approval)) void this.autoEnable(id);
      else this.announce({ id, name: ext.manifest.name, enabled: false });
    }
  }

  // The copy here comes from the approved source and asks for no more than
  // was approved, with the approved scope option.
  private approvalCovers(id: string, approval: Approval) {
    const ext = this.installed.get(id);
    return !!ext && approval.source === this.sourceOf(id) && effectiveScopes(ext.manifest, approval.choice).every((s) => approval.scopes.includes(s));
  }

  // The member's approval of the extension, with its scope option, when it
  // covers `manifest` from where it is installed, or would be from the
  // current index; else null, and the person is asked.
  approvalFor(manifest: Manifest): { choice?: string } | null {
    const approval = this.approvals()?.[manifest.id];
    if (!approval) return null;
    const source = this.installed.has(manifest.id) ? this.sourceOf(manifest.id) : this.indexIsOfficial ? "official" : `index ${this.indexUrl}`;
    if (approval.source !== source || !effectiveScopes(manifest, approval.choice).every((s) => approval.scopes.includes(s))) return null;
    return approval.choice ? { choice: approval.choice } : {};
  }

  // The scope option `choice` picks for the extension, or null for its default.
  // This device's own token says what it was minted with; before it has
  // one, the synced approval does.
  choiceOf(id: string): string | null {
    return this.store.read(this.key("ext_choice", id)) || this.approvals()?.[id]?.choice || null;
  }

  // The scopes the extension's token gets with `choice`, or with its current option.
  scopesOf(id: string, choice: string | null = this.choiceOf(id)) {
    const ext = this.installed.get(id);
    return ext ? tokenScopes(ext.manifest, choice) : [];
  }

  // Those and its parts' scopes: what the person allowed, which is kept as
  // `ext_scopes` and in the approval.
  private asksOf(id: string, choice: string | null = this.choiceOf(id)) {
    const ext = this.installed.get(id);
    return ext ? effectiveScopes(ext.manifest, choice) : [];
  }

  // The approval's `choice`, for a manifest that asks a scope question.
  private choiceField(id: string, choice: string | null): { choice?: string } {
    const choices = this.installed.get(id)?.manifest.scopeChoices;
    if (!choices) return {};
    return { choice: choices.options.some((o) => o.id === choice) ? choice! : choices.default };
  }

  // Installs here an extension turned on on another device, when it comes
  // from the official index, asks for no more than was approved, and its
  // code matches the index's hash. Otherwise, or when the index can't be
  // read, nothing is installed and its tab offers Install. Following the
  // approvals then turns it on.
  private async autoInstall(id: string, approval: Approval) {
    if (!this.mayAutoInstall(id, approval)) return;
    const account = this.store.accountId;
    this.autoInstalling.add(id);
    try {
      const entry = (await this.index()).find((e) => e.id === id);
      if (!entry?.sha256 || this.store.accountId !== account || this.installed.has(id)) return;
      const manifest = await this.preview(entry);
      if (!effectiveScopes(manifest, approval.choice).every((s) => approval.scopes.includes(s))) return;
      if (this.store.accountId !== account || this.installed.has(id)) return;
      await this.install(entry, manifest);
      // Not chosen here, so turning it on still gets the other-devices note.
      this.installedApproved.delete(`${account}:${id}`);
    } catch {
      // The tab's Install line stays for the person to try.
    } finally {
      this.autoInstalling.delete(id);
      this.changed();
    }
  }

  private mayAutoInstall(id: string, approval: Approval) {
    return approval.source === "official" && this.indexIsOfficial && !this.store.read(this.key("ext_removed", id));
  }

  // Whether this device is still finding out if the extension runs here:
  // the account's approvals have not loaded, or it is on elsewhere and is
  // being installed or turned on here by itself.
  arriving(id: string): boolean {
    if (this.running.has(id)) return false;
    if (isOwn(id)) return !this.ownRead;
    if (this.busy.has(id) || this.autoInstalling.has(id)) return true;
    if (this.list(this.enabledKey).includes(id)) return this.installed.has(id) && !this.errors.has(id);
    const approvals = this.approvals();
    if (!approvals) return true;
    const approval = approvals[id];
    if (!approval) return false;
    const tried = `${this.store.accountId}:${id}`;
    if (!this.installed.has(id)) return !this.installTried.has(tried) && this.mayAutoInstall(id, approval);
    return !this.autoTried.has(tried) && this.approvalCovers(id, approval);
  }

  // Set once the extension has been on here for the person, who then gets no
  // note when it turns on by itself after they sign in again.
  private notedKey(id: string) { return this.key("ext_auto_noted", `${this.store.me?.user?.id}:${id}`); }

  // One no longer approved says so again when another device turns it on.
  private notesFor: unknown = null;
  private clearNotes(approved: Record<string, Approval>) {
    const extensions = this.store.me!.account!.preferences?.extensions;
    if (extensions === this.notesFor) return;
    this.notesFor = extensions;
    const prefix = this.notedKey("");
    for (const key of this.storedKeys(prefix)) if (!approved[key.slice(prefix.length)]) this.store.write(key, null);
  }

  private async autoEnable(id: string) {
    const account = this.store.accountId;
    const noted = this.store.read(this.notedKey(id));
    try {
      await this.enable(id, true);
    } catch (e) {
      if (this.store.accountId === account) { this.errors.set(id, (e as Error).message); this.changed(); }
      return;
    }
    if (this.store.accountId !== account) return;
    if (noted || this.installedApproved.has(`${account}:${id}`)) return;
    this.announce({ id, name: this.installed.get(id)?.manifest.name ?? id, enabled: true });
  }

  private announce(detail: AutoEnable) {
    if (this.wholeOf(detail.id)) return;
    this.dispatchEvent(new CustomEvent<AutoEnable>("auto-enable", { detail }));
  }

  // Ids whose new version is being installed now, which Settings shows as
  // "Updating…".
  updating = new Set<string>();
  private updatesCheckedAt = 0;

  // Official extensions from the server's own index move to a new version
  // by themselves, at start and at most every UPDATE_CHECK_MS after, unless
  // that version asks for more access: those keep their Update button. The
  // server adds "Updated <name> to <version>" to the notifications list.
  async autoUpdate(force = false) {
    if (!this.autoUpdates || (!force && Date.now() - this.updatesCheckedAt < UPDATE_CHECK_MS)) return;
    // Before the account has loaded, the next sync checks again.
    if (!this.indexIsOfficial || !this.store.manager || !this.approvals()) {
      if (force) this.updatesCheckedAt = 0;
      return;
    }
    this.updatesCheckedAt = Date.now();
    let entries: IndexEntry[];
    try { entries = await this.index(); } catch { return; }
    await this.joinParts(entries);
    const due = this.updates(entries).filter((entry) => this.installed.get(entry.id)?.official && !this.updating.has(entry.id));
    for (const entry of due) if (this.unsaved.has(entry.id)) this.heldUpdates.set(entry.id, entry);
    await this.updateEach(due.filter((entry) => !this.heldUpdates.has(entry.id)), (entry) => this.updateOfficial(entry));
  }

  private async updateOfficial(entry: IndexEntry) {
    const next = await this.preview(entry);
    const current = this.installed.get(entry.id);
    if (!current) return;
    const enabled = this.list(this.enabledKey);
    // Access the person gave to one of its parts already is not asked for again.
    const given = Object.keys(next.parts).filter((part) => enabled.includes(part) && this.installed.get(part)?.official).flatMap((part) => this.list(this.key("ext_scopes", part)));
    const choice = this.choiceOf(entry.id);
    const added = manifestChanges(current.manifest, next, choice).scopesAdded;
    const own = tokenScopes(next, choice);
    if (added.some((s) => own.includes(s) || !given.includes(s))) return;
    // Installing restarts the extension and redraws its views, which would
    // drop a form being filled in; it waits until that form is left.
    if (this.unsaved.has(entry.id)) { this.heldUpdates.set(entry.id, entry); return; }
    const on = added.length > 0 && enabled.includes(entry.id);
    // Its own token stays as it is, so it isn't turned off and on again,
    // which another window of the app would see.
    const asked = effectiveScopes(next, choice);
    if (on) this.store.write(this.key("ext_scopes", entry.id), JSON.stringify(asked));
    await this.install(entry, next);
    if (on) this.approve(entry.id, { scopes: asked, source: this.sourceOf(entry.id), ...this.choiceField(entry.id, choice) });
  }

  // The extension `id` is a part of, when that one is on here and names it.
  // Both come from the same place, so no other copy can claim to be a part.
  private wholeOf(id: string): Manifest | null {
    const whole = this.wholeNaming(id);
    return whole && this.list(this.enabledKey).includes(whole.id) ? whole : null;
  }

  // The same whether that one is on or off.
  wholeNaming(id: string): Manifest | null {
    const whole = this.installed.get(this.installed.get(id)?.manifest.partOf ?? "")?.manifest;
    return whole && this.partsOf(whole.id).includes(id) ? whole : null;
  }

  // The installed extensions that `id` names as its parts, name it too and
  // come from the same place.
  private partsOf(id: string): string[] {
    return Object.keys(this.installed.get(id)?.manifest.parts ?? {}).filter((part) => this.installed.get(part)?.manifest.partOf === id && this.sourceOf(part) === this.sourceOf(id));
  }

  // An extension that was on by itself before it became a part of another
  // brings that one on, with no question, and the other's tab opens on it
  // the first time. Parts whose turning on stopped half-way come on too; one
  // that is off for another reason was turned off in an older app.
  private async joinParts(entries: IndexEntry[]) {
    for (const { id, partOf } of entries) {
      const whole = partOf && entries.find((e) => e.id === partOf);
      if (!whole || this.installed.get(id)?.source === "folder") continue;
      const on = (which: string) => this.list(this.enabledKey).includes(which);
      try {
        if (on(whole.id)) { if (this.store.read(this.key("ext_joining", whole.id))) await this.enableParts(whole.id); }
        else if (on(id) && this.installed.get(id)?.official && this.approvals()?.[id] && !this.arriving(whole.id) && this.installed.get(whole.id)?.official !== false) {
          await this.install(whole);
          await this.enable(whole.id);
          this.store.write(this.key("ext_first", whole.id), id);
        }
      } catch (e) {
        console.warn(`${whole.name}: ${(e as Error).message}`);
      }
    }
  }

  // Turns on the parts of `id` that are off, installing them from the index
  // it came from. A part that asks for more than `id` names stays off, and
  // each while the person hasn't allowed what `id` asks for.
  private async enableParts(id: string) {
    const parts = Object.entries(this.installed.get(id)?.manifest.parts ?? {});
    if (!parts.length || this.missingScopes(id).length) return;
    const joining = this.key("ext_joining", id);
    this.store.write(joining, "1");
    for (const [part, allowed] of parts) {
      if (this.list(this.enabledKey).includes(part) || this.arriving(part)) continue;
      const copy = this.installed.get(part);
      if (copy && this.sourceOf(part) !== this.sourceOf(id)) throw new Error(`Uninstall the other copy of ${copy.manifest.name} first`);
      if (copy?.manifest.partOf !== id) {
        const entry = this.fromThisIndex(id) && (await this.index()).find((e) => e.id === part);
        if (!entry) throw new Error(`The extension index has no ${part}`);
        await this.install(entry);
      }
      if (this.asksOf(part).some((s) => !allowed.includes(s))) throw new Error(`${this.installed.get(part)!.manifest.name} asks for more access`);
      await this.enable(part);
    }
    this.store.write(joining, null);
  }

  // The part the tab of `id` opens on the first time (joinParts). Opening
  // either tab is that first time.
  takeFirst(id: string): string | null {
    const key = this.key("ext_first", this.installed.get(id)?.manifest.partOf ?? id);
    const part = this.store.read(key);
    if (part) this.store.write(key, null);
    return part === id ? null : part;
  }

  // Views of each extension that show a changed form, and updates waiting
  // for them to close or move on.
  private unsaved = new Map<string, Set<object>>();
  private heldUpdates = new Map<string, IndexEntry>();

  // Called by a view of `id` whenever its form becomes changed or not, and
  // with false when the view closes.
  setUnsaved(id: string, view: object, dirty: boolean) {
    const views = this.unsaved.get(id) ?? new Set<object>();
    if (dirty) views.add(view);
    else views.delete(view);
    if (views.size) { this.unsaved.set(id, views); return; }
    this.unsaved.delete(id);
    const entry = this.heldUpdates.get(id);
    if (!entry) return;
    this.heldUpdates.delete(id);
    void this.updateEach([entry], (e) => this.updateOfficial(e));
  }

  // Runs `update` for each entry one after another, with every one of them
  // marked as updating from the start. A failed one keeps its Update button,
  // and its row in Settings says why.
  async updateEach(entries: IndexEntry[], update: (entry: IndexEntry) => Promise<unknown>) {
    for (const entry of entries) this.updating.add(entry.id);
    this.changed();
    for (const entry of entries) {
      try {
        await update(entry);
      } catch (e) {
        const message = `Couldn't update to ${entry.version}: ${(e as Error).message}`;
        console.warn(`${entry.name}: ${message}`);
        if (this.installed.has(entry.id)) this.errors.set(entry.id, message);
      }
      this.updating.delete(entry.id);
      this.changed();
    }
  }

  // The extensions folder last scanned, so a workspace switch or a newly
  // chosen workspace folder brings in that folder's extensions.
  private scanned: string | null = null;
  private scanning = false;
  // A switch can start a scan before the last one has ended. Only the newest
  // counts, also when both read the same folder.
  private scans = 0;

  private async scanFolder() {
    const dir = this.folder;
    const scan = ++this.scans;
    this.scanned = dir;
    this.scanning = !!dir;
    if (!dir || !this.fs) return;
    const newest = () => scan === this.scans;
    try { await this.readFolder(dir, this.fs, newest); } finally { if (newest()) this.scanning = false; }
  }

  // Extensions unpacked into the workspace folder: <folder>/.aquamarine/extensions/<name>/.
  private async readFolder(dir: string, fs: LocalFs, newest: () => boolean) {
    let entries;
    try { entries = await fs.readDir(dir); } catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory) continue;
      try {
        const manifest = validateManifest(JSON.parse(await fs.readText(`${dir}/${entry.name}/manifest.json`)));
        const code = await fs.readText(`${dir}/${entry.name}/${manifest.main}`);
        if (!newest()) return;
        if (code.length > CODE_LIMIT) throw new Error(`${manifest.main} is larger than ${CODE_LIMIT / 1024} KB`);
        // A file dropped into the folder must not take over an installed
        // extension's token and data.
        if (this.installed.has(manifest.id)) throw new Error(`${manifest.name} is already installed. Remove that copy to load this one.`);
        this.installed.set(manifest.id, { manifest, code, source: "folder", official: false });
      } catch (e) {
        if (!newest()) return;
        this.errors.set(entry.name, (e as Error).message);
        this.folderKeys.add(entry.name);
      }
    }
  }

  async rescan() {
    for (const [id, ext] of this.installed) if (ext.source === "folder") { this.stop(id); this.installed.delete(id); }
    await this.scanFolder();
    this.startEnabled();
    this.changed();
  }

  get folder() {
    const vault = this.store.vault;
    return this.fs && vault?.enabled ? `${vault.path}/${FOLDER}` : null;
  }

  states(): ExtensionState[] {
    const enabled = this.list(this.enabledKey);
    return [...this.installed.values()]
      .map(({ manifest, source, official }) => ({ id: manifest.id, manifest, source, official, origin: source === "index" && !official ? this.originOf(manifest.id) : null, enabled: enabled.includes(manifest.id), running: this.running.has(manifest.id), error: [manifest.id, ...this.partsOf(manifest.id)].map((id) => this.errors.get(id)).find(Boolean) || null }))
      .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  }

  // What Settings, Encryption lists: the extensions and the own collections.
  encryptable(): ExtensionState[] {
    return [...this.states(), ...this.ownRunning().map(({ id }): ExtensionState => ({ id, manifest: this.running.get(id)!.manifest, source: "index", official: true, origin: null, enabled: true, running: true, error: null }))];
  }

  // Folders in the workspace folder, and saved installs, that did not load
  // as extensions.
  folderErrors(): { name: string; folder: boolean; message: string }[] {
    return [...this.errors.entries()].filter(([key]) => !this.installed.has(key)).map(([name, message]) => ({ name, folder: this.folderKeys.has(name), message }));
  }

  // Index and install --------------------------------------------------------

  get indexUrl() {
    return this.store.read("ext_index_url") || `${this.store.server}/extensions/index.json`;
  }

  // The server's own index lists the extensions shipped with Aquamarine.
  get indexIsOfficial() {
    return !this.store.read("ext_index_url");
  }

  setIndexUrl(url: string) {
    const trimmed = url.trim();
    if (trimmed && !secureAddress(trimmed)) throw new Error("The index address must start with https:// (http:// only on this computer, the local network or Tailscale)");
    this.store.write("ext_index_url", trimmed || null);
    this.changed();
  }

  private lastIndex: { url: string; entries: IndexEntry[] } | null = null;
  // Requests under way, by address, so callers at the same time share one.
  private indexReads = new Map<string, Promise<IndexEntry[]>>();

  index(): Promise<IndexEntry[]> {
    const url = this.indexUrl;
    let read = this.indexReads.get(url);
    if (!read) {
      read = this.readIndex(url).finally(() => this.indexReads.delete(url));
      this.indexReads.set(url, read);
    }
    return read;
  }

  private async readIndex(url: string) {
    const entries = validateIndex(await (await this.fetchOk(url, AbortSignal.timeout(20000))).json());
    // The address may have changed while this was on its way.
    if (url === this.indexUrl) this.lastIndex = { url, entries };
    return entries;
  }

  // What the index read last calls an extension that isn't installed. After
  // the address changes, that is the old index until the new one was read.
  missingName(id: string): string | undefined {
    if (isOwn(id)) return this.running.has(id) ? undefined : "Collection";
    if (this.installed.has(id)) return undefined;
    return this.lastIndex?.entries.find((e) => e.id === id)?.name.trim() || undefined;
  }

  // Reads the index for missingName, unless it was read already.
  async learnNames() {
    if (this.lastIndex?.url === this.indexUrl) return;
    try { await this.index(); } catch { return; }
    this.changed();
  }

  // Reads the index for the names of saved tabs whose extension is missing
  // here: a tab that isn't opened has no view to ask for its name. Once for
  // each address and connection, as the store changes often.
  private namedFrom: string | null = null;
  private nameTabs() {
    const layout = normalizeLayout(this.store.preferences.layout);
    const missing = [...layout.tabs, ...leaves(layout).flatMap((n) => (n.type === "leaf" ? n.widgets : []))].some(({ route }) => {
      const id = route?.startsWith("ext/") && parseExtRoute(route).extensionId;
      return id && !isOwn(id) && !this.installed.has(id) && !this.arriving(id);
    });
    const url = missing && this.startedEnabled && !this.store.offline ? this.indexUrl : null;
    if (url === this.namedFrom) return;
    this.namedFrom = url;
    if (url) void this.learnNames();
  }

  // Index entries that are newer than the copy installed from this same
  // index, or that an app from before parts installed without them.
  updates(entries: IndexEntry[]): IndexEntry[] {
    return entries.filter((entry) => {
      const ext = this.installed.get(entry.id);
      if (!ext || !this.fromThisIndex(entry.id) || entry.version == null) return false;
      const newer = compareVersions(entry.version, ext.manifest.version);
      const { partOf, parts } = ext.manifest;
      return newer > 0 || (newer === 0 && ((entry.partOf ?? null) !== partOf || entries.some((e) => e.partOf === entry.id && !(e.id in parts))));
    });
  }

  // Index entries for an extension installed from another index. Installing
  // one replaces that copy, so it is never offered as an update.
  replacements(entries: IndexEntry[]): IndexEntry[] {
    return entries.filter((entry) => this.installed.get(entry.id)?.source === "index" && !this.fromThisIndex(entry.id));
  }

  private originOf(id: string) {
    return this.store.read(this.key("ext_origin", id));
  }

  private fromThisIndex(id: string) {
    const ext = this.installed.get(id);
    if (ext?.source !== "index") return false;
    return ext.official ? this.indexIsOfficial : !this.indexIsOfficial && this.originOf(id) === this.indexUrl;
  }

  // The manifest an entry would install, to show what it changes first.
  async preview(entry: IndexEntry) {
    const manifest = validateManifest(await (await this.fetchOk(this.entryFile(entry, "manifest.json"))).json());
    if (manifest.id !== entry.id) throw new Error(`The index lists ${entry.id} but its manifest says ${manifest.id}`);
    return manifest;
  }

  private entryBase(entry: IndexEntry) {
    const base = new URL(entry.url.endsWith("/") ? entry.url : `${entry.url}/`, this.indexUrl);
    if (!secureAddress(base.href)) throw new Error("Extensions install over https only (http only from this computer, the local network or Tailscale)");
    return base;
  }

  // A file of the entry, at an address that changes with each version. The
  // server sends a year-long max-age, and a CDN in front of it may ignore
  // the request's no-cache and keep serving the last version's file.
  private entryFile(entry: IndexEntry, path: string) {
    const url = new URL(path, this.entryBase(entry));
    // The hash is the code's alone, so a new manifest shows only in the version.
    const version = [entry.version, entry.sha256].filter(Boolean).join("-");
    if (version) url.searchParams.set("v", version);
    return url.href;
  }

  // `reviewed` is the manifest the person was shown; a different set of
  // scopes or tools by now is refused.
  async install(entry: IndexEntry, reviewed?: Manifest) {
    const manifest = await this.preview(entry);
    const current = this.installed.get(manifest.id);
    if (current?.source === "folder") throw new Error(`${manifest.name} is already loaded from the extensions folder`);
    if (reviewed && Object.values(manifestChanges(reviewed, manifest, this.choiceOf(manifest.id))).some((list) => list.length)) {
      throw new Error(`${manifest.name} changed since you reviewed it. Try again.`);
    }
    const code = await (await this.fetchOk(this.entryFile(entry, manifest.main))).text();
    if (code.length > CODE_LIMIT) throw new Error(`${manifest.main} is larger than ${CODE_LIMIT / 1024} KB`);
    if (entry.sha256 && await sha256Hex(code) !== entry.sha256) throw new Error(`${manifest.name}'s code doesn't match the index`);
    // A copy from another index starts with no token, registration or
    // settings.
    if (current && !this.fromThisIndex(manifest.id)) this.revokeHere(manifest.id);
    // An enabled extension's new data and tools go to the server first, so a
    // version the server refuses leaves the installed one in place.
    if (current && this.list(this.enabledKey).includes(manifest.id) && this.store.read(this.key("ext_registered", manifest.id)) !== manifest.version) {
      try { await this.registerData(manifest); } catch (e) { throw new Error(`The server refused ${manifest.name} ${manifest.version}: ${(e as Error).message}`); }
    }
    const official = this.indexIsOfficial;
    this.store.write(this.key("ext", manifest.id), JSON.stringify({ manifest, code, official }));
    this.setList(this.installedKey, [...new Set([...this.list(this.installedKey), manifest.id])]);
    this.installed.set(manifest.id, { manifest, code, source: "index", official });
    if (this.approvals()?.[manifest.id]) this.installedApproved.add(`${this.store.accountId}:${manifest.id}`);
    this.store.write(this.key("ext_origin", manifest.id), official ? null : this.indexUrl);
    this.store.write(this.key("ext_removed", manifest.id), null);
    this.errors.delete(manifest.id);
    if (current && this.running.has(manifest.id)) { this.stop(manifest.id, true); this.start(manifest.id); }
    this.changed();
    return manifest;
  }

  async uninstall(id: string) {
    const ext = this.installed.get(id);
    if (!ext) return;
    if (ext.source === "folder") throw new Error("Remove its folder from the extensions folder to uninstall it");
    for (const part of this.partsOf(id)) await this.uninstall(part);
    // Only this device's copy goes: the approval stays, so the person's
    // other devices keep it on, and so does its registration while they do.
    this.busy.add(id);
    try {
      await this.turnOffHere(id);
    } finally {
      this.busy.delete(id);
    }
    this.autoTried.delete(`${this.store.accountId}:${id}`);
    const approvals = this.approvals();
    // The server keeps the records and the synced state, so installing it
    // again brings them back.
    if (approvals && !approvals[id] && this.store.read(this.key("ext_registered", id))) {
      try { await this.store.api.delete(`/extensions/${id}`); } catch { /* its MCP tools stay until it is uninstalled again */ }
    }
    // Another device may drop its tools while it is gone from here, so
    // installing it again registers them again.
    this.store.write(this.key("ext_registered", id), null);
    this.installed.delete(id);
    this.errors.delete(id);
    this.store.write(this.key("ext", id), null);
    this.store.write(this.key("ext_origin", id), null);
    this.dropSettings(this.key("ext_settings", id));
    // Kept out of the installs this device makes by itself until the person
    // installs it here again.
    this.store.write(this.key("ext_removed", id), "1");
    this.setList(this.installedKey, this.list(this.installedKey).filter((i) => i !== id));
    this.changed();
  }

  // Index pages and extension files are fetched without the user's token.
  private async fetchOk(url: string, signal: AbortSignal | null = null) {
    // Static hosts often send no Cache-Control, and the web view would then
    // keep offering a stale index and never show an update.
    const response = await this.fetchFn(url, { cache: "no-cache", headers: { Accept: "application/json, text/javascript" }, signal });
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    return response;
  }

  // Enable and disable -------------------------------------------------------

  // Mints a token with the manifest's scopes and those of the scope option
  // `choice` (by default the current one), then starts the extension.
  // The person's own enable also approves it for their other devices; one
  // that follows an approval leaves it as it was.
  async enable(id: string, followed = false, choice: string | null = this.choiceOf(id)) {
    const ext = this.installed.get(id);
    if (!ext) throw new Error("That extension is not installed");
    const owned = !this.busy.has(id);
    this.busy.add(id);
    const picked = this.choiceField(id, choice);
    const scopes = this.scopesOf(id, picked.choice ?? null);
    const asked = this.asksOf(id, picked.choice ?? null);
    // Fixed now: the token is kept for the workspace it was minted in.
    const account = this.store.accountId;
    const key = (name: string) => this.key(name, id);
    const moved = () => {
      if (this.store.accountId !== account) throw new Superseded();
    };
    try {
      if (this.store.read(key("ext_registered")) !== ext.manifest.version) await this.registerData(ext.manifest, scopes);
      moved();
      if (!this.store.read(key("ext_token"))) {
        const device = await this.store.api.post<{ id: string; token: string }>("/settings/devices", {
          name: `${ext.manifest.name} (extension)`, kind: "extension", extension_id: id, scopes
        });
        if (this.store.accountId !== account) {
          // Minted for the workspace left: revoked, not kept under the next one.
          new Api({ server: this.store.server!, token: device.token, fetch: this.store.fetchFn }).delete("/session").catch(() => {});
          throw new Superseded();
        }
        this.store.write(key("ext_token"), device.token);
        this.store.write(key("ext_device"), device.id);
        this.store.write(key("ext_scopes"), JSON.stringify(asked));
        this.store.write(key("ext_choice"), picked.choice ?? null);
      }
      if (!followed) this.approve(id, { scopes: asked, source: this.sourceOf(id), ...picked });
      this.setList(this.enabledKey, [...new Set([...this.list(this.enabledKey), id])]);
      this.store.write(this.notedKey(id), "1");
    } finally {
      if (owned) this.busy.delete(id);
    }
    // Turned on again, so an earlier end of access no longer applies.
    this.ended.delete(key("ended"));
    this.errors.delete(id);
    this.start(id);
    this.changed();
    // On the person's other devices, each part follows its own approval.
    if (!followed) await this.enableParts(id);
  }

  // Scopes an enabled extension's manifest asks for beyond its token's, as
  // after an update; it does not start until they are granted.
  missingScopes(id: string) {
    const ext = this.installed.get(id);
    if (!ext || !this.list(this.enabledKey).includes(id)) return [];
    const granted = this.list(this.key("ext_scopes", id));
    return this.asksOf(id).filter((s) => !granted.includes(s));
  }

  // A new token with the manifest's scopes in place of the old one.
  async grantScopes(id: string) {
    if (!(await this.regrant(id, this.choiceOf(id), false))) throw this.stillSwitching(id);
  }

  // Changes the scope option the person picked: a new token with its
  // scopes, the declaration sent again with the person's own workflows of
  // the extension limited to them, and the approval for the other devices.
  async setScopeChoice(id: string, choice: string) {
    if (!this.list(this.enabledKey).includes(id)) throw new Error("Turn it on to change what it can reach");
    if (!(await this.regrant(id, choice, false))) throw this.stillSwitching(id);
  }

  private stillSwitching(id: string) {
    return new Error(`${this.installed.get(id)?.manifest.name ?? id} is still turning on or off. Try again in a moment.`);
  }

  // False when the extension is already turning on or off here, and nothing was done.
  private async regrant(id: string, choice: string | null, followed = true) {
    if (this.busy.has(id)) return false;
    this.busy.add(id);
    try {
      await this.turnOffHere(id);
      // The device that changed the choice already sent the declaration.
      if (!followed) this.store.write(this.key("ext_registered", id), null);
      await this.enable(id, followed, choice);
    } finally {
      this.busy.delete(id);
    }
    return true;
  }

  // Stops the extension on every device of the person, revokes this
  // device's token and takes its MCP tools away. Its collections stay
  // registered, so its records are kept.
  async disable(id: string): Promise<void> {
    this.busy.add(id);
    // Its parts first: one left on alone would bring it back (joinParts).
    const parts = this.partsOf(id).map((part) => this.disable(part));
    try {
      this.approve(id, null);
      await this.turnOffHere(id);
    } finally {
      this.busy.delete(id);
      // While busy, screens read it as still arriving.
      this.changed();
    }
    await Promise.all(parts);
    await this.pauseWorkflows(id);
    const ext = this.installed.get(id);
    const registered = this.key("ext_registered", id);
    if (ext?.manifest.tools.length && this.store.read(registered) === ext.manifest.version) {
      const { manifest } = ext;
      try {
        await this.store.api.put(`/extensions/${id}`, { name: manifest.name, version: manifest.version, collections: manifest.collections, tools: [] });
        // Not the version, so enabling registers the tools again.
        this.store.write(registered, `${manifest.version} without tools`);
      } catch { /* the tools stay until it is enabled and disabled again, or uninstalled */ }
    }
  }

  // The member's workflows of an extension they turned off stop with it.
  // Turning it on again resumes none: the extension asks with `ensure`.
  private async pauseWorkflows(id: string) {
    if (!this.installed.get(id)?.manifest.workflows.length) return;
    try { await this.store.api.pauseExtensionWorkflows(id); } catch { /* they keep running until it is turned off again */ }
  }

  // Stops it and revokes this device's token, leaving the other devices
  // and the server's registration alone.
  private async turnOffHere(id: string) {
    this.stop(id);
    this.ended.delete(this.key("ended", id));
    this.setList(this.enabledKey, this.list(this.enabledKey).filter((i) => i !== id));
    const device = this.store.read(this.key("ext_device", id));
    for (const name of TOKEN_KEYS) this.store.write(this.key(name, id), null);
    this.changed();
    if (device) {
      try { await this.store.api.deleteDevice(device); } catch { /* the token is dropped locally either way */ }
    }
  }

  // Sign-out: every extension token on this device goes with the user's,
  // in every workspace, running or not, and so do extension settings and
  // the lists of what is on.
  private revokeAll() {
    for (const id of [...this.running.keys()]) this.stop(id);
    this.ended.clear();
    for (const key of this.storedKeys("ext_token:")) {
      const token = this.store.read(key);
      if (token && this.store.server) new Api({ server: this.store.server, token, fetch: this.store.fetchFn }).delete("/session").catch(() => {});
      const rest = key.slice("ext_token:".length);
      for (const name of TOKEN_KEYS) this.store.write(`${name}:${rest}`, null);
    }
    for (const key of [...this.storedKeys("ext_settings:"), ...[...unstored.keys()].filter((k) => k.startsWith("ext_settings:"))]) this.dropSettings(key);
    // The approvals of whoever signs in next decide what is on.
    for (const key of this.storedKeys("ext_enabled:")) this.store.write(key, null);
    this.deckNames = [];
    this.autoTried.clear();
    this.installTried.clear();
    this.installedApproved.clear();
  }

  // Other workspaces keep their own copy, so only this one's token goes.
  private revokeHere(id: string) {
    this.stop(id);
    const token = this.store.read(this.key("ext_token", id));
    if (token && this.store.server) new Api({ server: this.store.server, token, fetch: this.store.fetchFn }).delete("/session").catch(() => {});
    for (const name of [...TOKEN_KEYS, "ext_registered"]) this.store.write(this.key(name, id), null);
    this.dropSettings(this.key("ext_settings", id));
    this.setList(this.enabledKey, this.list(this.enabledKey).filter((i) => i !== id));
  }

  private dropSettings(key: string) {
    dropText(key);
    this.store.write(key, null);
    this.store.write(settingsAt(key), null);
  }

  private storedKeys(prefix: string) {
    const storage = this.store.storage as { length?: number; key?(i: number): string | null };
    const keys: string[] = [];
    for (let i = 0; i < (storage.length ?? 0); i++) {
      const key = storage.key?.(i);
      if (key?.startsWith(prefix)) keys.push(key);
    }
    return keys;
  }

  private key(name: string, id: string) { return `${name}:${this.store.accountId}:${id}`; }
  private get enabledKey() { return `ext_enabled:${this.store.accountId}`; }
  private get installedKey() { return `ext_installed:${this.store.accountId}`; }

  private start(id: string) {
    const ext = this.installed.get(id);
    const token = this.store.read(this.key("ext_token", id));
    if (!ext || !token || this.running.has(id) || this.ended.has(this.key("ended", id))) return;
    const { manifest } = ext;
    const granted = this.list(this.key("ext_scopes", id));
    const added = this.asksOf(id).filter((s) => !granted.includes(s));
    if (added.length) { this.errors.set(id, `It now asks for ${added.join(", ")} and stays off until you choose Allow access.`); return; }
    const api = new Api({
      server: this.store.server!, token, account: this.store.accountId, fetch: this.store.fetchFn,
      onUnauthenticated: () => this.accessEnded(id, token)
    });
    // An extension granted notes or calendar access reads and writes them
    // decrypted, as the app does; the keys never enter its frame.
    api.sealing = this.store.api.sealing;
    const sandbox = this.makeSandbox(ext.code, {
      manifest: { id: manifest.id, name: manifest.name, version: manifest.version, collections: Object.fromEntries(Object.entries(manifest.collections).map(([name, c]) => [name, c.schema])), readings: manifest.readings },
      methods: Object.keys(METHOD_SCOPES), appVersion: APP_VERSION, apiVersion: API_VERSION
    });
    const running: Running = { manifest, sandbox, api, widgets: new Map(), commands: new Map(), views: new Map(), ready: false, tray: null, readings: new Set(), tasksRead: new Map(), notesSending: new Map(), style: "", seq: 0, pending: new Map(), commandsRunning: 0, lateToasts: [], viewsRendering: 0, answering: null };
    this.running.set(id, running);
    sandbox.onMessage((m) => this.receive(running, m));
    // Its writes kept while it was not running here go now.
    this.sendBlocked.delete(id);
    if (this.store.extensionWrites(id).length) void this.store.flush();
    if (this.store.read(this.key("ext_registered", id)) !== manifest.version) {
      this.registerData(manifest).catch((e) => { this.errors.set(id, `The server did not take its data: ${(e as Error).message}`); }).then(() => this.changed());
    }
    if (manifest.scopes.includes("read:notes")) void this.warnPlainCollections(manifest);
  }

  // The server no longer takes its token, as after the person was removed
  // from the workspace or signed the token out. It stops until the person
  // chooses Reconnect; a new token is never minted unasked.
  private accessEnded(id: string, token: string) {
    if (this.store.read(this.key("ext_token", id)) !== token || this.ended.has(this.key("ended", id))) return;
    this.ended.add(this.key("ended", id));
    this.stop(id);
    this.errors.set(id, "Its access ended.");
    this.changed();
  }

  // Whether Reconnect is offered: one with scopes waiting for approval goes
  // through Allow access instead.
  canReconnect(id: string) {
    return this.ended.has(this.key("ended", id)) && this.list(this.enabledKey).includes(id) && !this.missingScopes(id).length;
  }

  // A new token with the scopes approved for the old one that the current
  // manifest still declares, and the extension started again. A scope an
  // update dropped is dropped from the approval too.
  async reconnect(id: string) {
    const ext = this.installed.get(id);
    if (!ext || !this.canReconnect(id)) throw new Error("It can't reconnect. Turn it off and on again.");
    if (this.busy.has(id)) throw this.stillSwitching(id);
    this.busy.add(id);
    // Fixed now: the token is kept for the workspace it was minted in.
    const account = this.store.accountId;
    const key = (name: string) => this.key(name, id);
    try {
      const old = this.store.read(key("ext_device"));
      const declared = this.asksOf(id);
      const asked = this.list(key("ext_scopes")).filter((s) => declared.includes(s));
      const scopes = this.scopesOf(id).filter((s) => asked.includes(s));
      const api = this.store.api;
      const device = await api.post<{ id: string; token: string }>("/settings/devices", {
        name: `${ext.manifest.name} (extension)`, kind: "extension", extension_id: id, scopes
      });
      if (this.store.accountId !== account) {
        new Api({ server: this.store.server!, token: device.token, fetch: this.store.fetchFn }).delete("/session").catch(() => {});
        throw new Superseded();
      }
      this.store.write(key("ext_scopes"), JSON.stringify(asked));
      this.store.write(key("ext_token"), device.token);
      this.store.write(key("ext_device"), device.id);
      if (old && old !== device.id) api.deleteDevice(old).catch(() => { /* it is refused already */ });
    } finally {
      this.busy.delete(id);
    }
    this.ended.delete(key("ended"));
    this.errors.delete(id);
    this.start(id);
    this.changed();
  }

  // The server refuses its writes to a plain collection while notes are end
  // to end encrypted, so it could not store decrypted note text in the clear.
  private async warnPlainCollections(manifest: Manifest) {
    const keys = keysFor(this.store);
    try { await keys.ready(); } catch { return; }
    if (!keys.encrypted(CORE, "pages")) return;
    const plain = Object.keys(manifest.collections).filter((name) => !keys.encrypted(manifest.id, name));
    if (!plain.length) return;
    this.errors.set(manifest.id, `Notes are end-to-end encrypted, so it cannot save ${plain.join(", ")} until you encrypt them under Settings, Encryption.`);
    this.changed();
  }

  // Tells the server the collections, tools and references the manifest
  // declares, so it can store the extension's records, offer its MCP tools
  // and search the records by title, and
  // limits the person's own workflows of it to `scopes`. The server takes
  // only the scopes of one of `scope_choices`.
  private async registerData(manifest: Manifest, scopes = tokenScopes(manifest, this.choiceOf(manifest.id))) {
    const key = this.key("ext_registered", manifest.id);
    if (!Object.keys(manifest.collections).length && !manifest.workflows.length) {
      // A version that no longer declares data takes its MCP tools away.
      if (this.store.read(key)) { await this.store.api.delete(`/extensions/${manifest.id}`); this.store.write(key, null); }
      return;
    }
    const choices = manifest.scopeChoices?.options.map((o) => tokenScopes(manifest, o.id)) ?? [];
    await this.store.api.put(`/extensions/${manifest.id}`, { name: manifest.name, version: manifest.version, description: manifest.description, capture: manifest.capture, collections: manifest.collections, tools: manifest.tools, workflows: manifest.workflows, scopes, scope_choices: choices, references: manifest.references });
    if (manifest.workflows.length) await this.store.api.setExtensionWorkflowScopes(manifest.id, scopes);
    this.store.write(key, manifest.version);
  }

  // Changes when the server may list different collections.
  registered(): string {
    return [...[...this.installed.keys()].map((id) => `${id}@${this.store.read(this.key("ext_registered", id))}`), ...this.ownRunning().map((c) => `${c.id}@${c.order}`)].join(" ");
  }

  // `restarting`: it starts again at once, so nothing is told it stopped and
  // its tabs stay listed.
  private stop(id: string, restarting = false) {
    const ext = this.running.get(id);
    if (!ext) return;
    ext.sandbox.terminate();
    for (const p of ext.pending.values()) { clearTimeout(p.timer); p.reject(new Error("the extension was stopped")); }
    this.running.delete(id);
    // Disabling, updating, removing and an account switch all stop it.
    for (const key of this.renders.keys()) if (key.startsWith(`${id}\n`)) this.renders.delete(key);
    if (!restarting) this.changed();
  }

  // Own collections ------------------------------------------------------------

  // The server has said which there are, or that it has none.
  private ownRead = false;
  // The request whose answer counts, when it failed, and what it was for.
  private ownAsk = 0;
  private ownFailed: { at: number; synced: Date | null; unreachable: boolean } | null = null;
  private ownVersion = 0;

  private ownRunning() {
    return [...this.running.values()].flatMap((ext) => ext.own ?? []);
  }

  // Those this device last heard of at once, then the server's.
  private startOwn() {
    this.ownRead = false;
    this.takeOwn(ownList(this.kept("own_collections")).map(({ tab: _tab, last: _last, ...c }: OwnCollection & { tab?: unknown }) => c));
    void this.readOwn();
  }

  private kept(part: "own_collections"): unknown {
    try { return JSON.parse(this.store.read(this.store.copyKey(part)) ?? "[]"); } catch { return []; }
  }

  private followOwn() {
    const failed = this.ownFailed;
    const again = failed && !this.store.offline && failed.synced !== this.store.syncedAt && (failed.unreachable || Date.now() - failed.at > OWN_RETRY_MS);
    if (again || this.ownVersion !== this.store.collectionsVersion) void this.readOwn();
  }

  async readOwn() {
    const { store } = this;
    const { generation } = store;
    const mine = ++this.ownAsk;
    this.ownVersion = store.collectionsVersion;
    this.ownFailed = null;
    const current = () => mine === this.ownAsk && !store.stale(generation);
    try {
      const list = ownList(await store.api.get<unknown>("/collections"));
      if (!current()) return;
      this.ownRead = true;
      this.takeOwn(list);
      if (list.some((c) => c.key_version != null)) void this.followKeys(list);
    } catch (e) {
      if (!current()) return;
      const status = e instanceof ApiError ? e.status : 0;
      // An older server has none. It isn't asked again before the next start.
      if (status === 404) {
        this.ownRead = true;
        this.takeOwn([]);
      } else this.ownFailed = { at: Date.now(), synced: store.syncedAt, unreachable: !status };
    }
    this.changed();
  }

  ownCollection(id: string): OwnCollection | null {
    return this.running.get(id)?.own ?? null;
  }

  private async followKeys(list: OwnCollection[]) {
    const keys = keysFor(this.store);
    const held = () => list.filter((c) => keys.holds(c.id, OWN_RECORDS)).length;
    const before = held();
    const { followKeys } = await import("./own_sealed");
    await followKeys(this.store, list);
    // What showed that it has no key is read again.
    if (held() !== before) this.store.extensionRecordsVersion++;
    if (list.some((c) => c.key_version === 0 && this.ownCollection(c.id)?.key_version === 0 && keys.version(c.id, OWN_RECORDS))) await this.readOwn();
    this.changed();
  }

  // Changes an own collection's name or fields (PATCH /collections/:id), or
  // with `dry` answers what would no longer be seen. The values of an
  // end-to-end encrypted one are moved on this device.
  async changeOwn(id: string, ops: FieldOps & Record<string, unknown>, dry: true): Promise<Loses>;
  async changeOwn(id: string, ops: FieldOps & Record<string, unknown>, dry?: false): Promise<void>;
  async changeOwn(id: string, ops: FieldOps & Record<string, unknown>, dry = false): Promise<Loses | void> {
    const { generation } = this.store;
    const moves = dry || !!ops.restore?.length || !!ops.change?.some((c) => c.type);
    const sealed = moves && this.ownCollection(id)?.key_version ? await import("./own_sealed") : null;
    if (sealed) await this.needOwnKey(this.ownCollection(id)!, keysFor(this.store));
    if (dry) return sealed ? sealed.changeSealed(this, id, ops, true) : this.store.api.patch<Loses>(`/collections/${id}`, { ...ops, dry });
    const own = await (sealed ? sealed.changeSealed(this, id, ops, false) : this.store.api.patch<OwnCollection>(`/collections/${id}`, ops));
    if (this.store.stale(generation)) return;
    // A list asked for before this is out of date.
    this.ownAsk++;
    this.takeOwn(this.ownRunning().map((c) => (c.id === id ? own : c)));
    this.changed();
  }

  // The whole data of the record `row` after a write of `changes`, as this
  // device seals it.
  private async merged(ext: Running, row: Pick<StoredRecord, "id" | "data">, changes: Record<string, unknown>): Promise<Record<string, unknown>> {
    const own = this.ownCollection(ext.manifest.id);
    return withChanges(row, changes, own ? await (await import("./own_sealed")).settled(this, own, row.data ?? {}, changes) : undefined);
  }

  // What a sealed write to an own collection was made for: the server refuses
  // it once the fields are others. Read before the data is merged, so that a
  // change of the fields in between is refused too.
  private fieldsOf(id: string) {
    const own = this.ownCollection(id);
    return own && { fields: own.order };
  }

  // Refuses in words an encrypted own collection whose key isn't here. One
  // that waits for its first key may get it from this device now.
  private async needOwnKey(own: OwnCollection, keys: CollectionKeys) {
    if ((own.key_version === 0 || own.key_version !== keys.version(own.id, OWN_RECORDS)) && !this.store.offline) await this.followKeys([own]);
    if (keys.holds(own.id, OWN_RECORDS)) return;
    throw new ApiError(403, keys.version(own.id, OWN_RECORDS)
      ? `This device has no key for ${own.name}. Approve this device from one that has the key, or ask a member who holds it to share it.`
      : `${own.name} takes no records yet: it waits for its encryption key. Open Aquamarine on a computer that has your account key.`);
  }

  // Why a link or a tab of an own collection has nothing to open.
  ownMissing() {
    return this.ownRead ? "This collection was deleted." : "This collection isn't on this device yet.";
  }

  // Runs `list` and no other own collection. One whose fields changed is read
  // again: the server moves no record's time for that.
  private takeOwn(list: OwnCollection[]) {
    const { store } = this;
    let moved = false;
    for (const { id } of this.ownRunning()) if (!list.some((c) => c.id === id)) this.stop(id, true);
    for (const own of list) {
      const before = this.running.get(own.id);
      if (before?.own && JSON.stringify(before.own) === JSON.stringify(own)) continue;
      const manifest = ownManifest(own);
      // The running map keeps its order.
      this.running.set(own.id, {
        manifest, own, sandbox: SILENT, get api() { return store.api; }, widgets: new Map(), commands: new Map(), views: ownViews(own), ready: true, tray: null, readings: new Set(),
        tasksRead: new Map(), notesSending: new Map(), style: "", seq: 0, pending: new Map(), commandsRunning: 0, lateToasts: [], viewsRendering: 0, answering: null
      });
      if (before?.own && fieldsMoved(before.own, own)) {
        moved = true;
        void this.records.outdated(own.id, OWN_RECORDS, this.recordsWaiting(own.id, OWN_RECORDS));
      }
      if (!before && store.extensionWrites(own.id).length) void store.flush();
    }
    // With the tab of each, which is drawn before this code has loaded (kept_views.ts).
    const text = list.length ? JSON.stringify(list.map((c) => ({ ...c, tab: ownView(c) }))) : null;
    if (store.read(store.copyKey("own_collections")) !== text) store.writeCopy("own_collections", text);
    if (moved) store.extensionRecordsVersion++;
  }

  // Messages -------------------------------------------------------------------

  private receive(ext: Running, m: any) {
    if (!m || typeof m !== "object" || this.running.get(ext.manifest.id) !== ext) return;
    switch (m.t) {
      case "call":
        this.call(ext, m.method, Array.isArray(m.args) ? m.args : []).then(
          (value) => ext.sandbox.post({ t: "result", id: m.id, value: value ?? null }),
          (e) => ext.sandbox.post({ t: "result", id: m.id, error: { message: e.message, ...(e instanceof ScopeError ? { scope: e.scope } : {}) } })
        );
        break;
      case "register":
        this.register(ext, m.what, m.def);
        break;
      case "result": {
        const p = ext.pending.get(m.id);
        if (!p) return;
        ext.pending.delete(m.id);
        clearTimeout(p.timer);
        m.error ? p.reject(new Error(String(m.error.message || "failed"))) : p.resolve(m.value);
        break;
      }
      case "error":
        this.errors.set(ext.manifest.id, String(m.message));
        this.changed();
        break;
      case "ready":
        ext.ready = true;
        this.keepViews();
        this.changed();
        break;
    }
  }

  private register(ext: Running, what: unknown, def: unknown) {
    try {
      if (what === "tray") return this.offerTray(ext, def);
      if (what === "toast") return this.lateToast(ext, def as ViewResult["toast"]);
      const d = obj(def, "registration");
      if (what === "reading") {
        const id = str(d.id, "reading id");
        if (!ext.manifest.readings.some((r) => r.keyword === id)) throw new Error(`reading ${id} must be a keyword in the manifest's readings`);
        ext.readings.add(id);
        return this.changed();
      }
      if (what === "style") {
        ext.style = extensionStyle(ext.manifest.id, d.css);
        restyleFrames();
        return;
      }
      const name = str(d.name, "name").slice(0, 60);
      if (what === "widget") {
        const kind = str(d.kind, "widget kind");
        if (!KIND.test(kind)) throw new Error("widget kind must be lowercase letters, digits and dashes");
        if (ext.widgets.size >= 10) throw new Error("an extension may register at most 10 widgets");
        ext.widgets.set(kind, { extensionId: ext.manifest.id, kind, name });
      } else if (what === "view") {
        const id = str(d.id, "view id");
        if (!KIND.test(id)) throw new Error("view id must be lowercase letters, digits and dashes");
        if (ext.views.size >= 5) throw new Error("an extension may register at most 5 views");
        const icon = Object.hasOwn(VIEW_ICONS, String(d.icon)) ? String(d.icon) : "box";
        const [collection, listing] = Object.entries(ext.manifest.collections).map(([key, c]) => [key, c.listing] as const).find(([, l]) => l?.view === id) ?? [];
        ext.views.set(id, {
          extensionId: ext.manifest.id, id, name, icon, wide: d.wide === true, ...(d.ink === true && { ink: true }),
          ...(collection && listing && { listing: { collection, name: listing.name, icon: listing.icon, ...(listing.new && { form: { singular: listing.singular, path: listing.new } }) } })
        });
        if (ext.ready) this.keepViews();
      } else if (what === "command") {
        const id = str(d.id, "command id");
        if (!KIND.test(id)) throw new Error("command id must be lowercase letters, digits and dashes");
        if (ext.commands.size >= 20) throw new Error("an extension may register at most 20 commands");
        ext.commands.set(id, { extensionId: ext.manifest.id, extensionName: ext.manifest.name, id, name });
      }
      this.changed();
    } catch (e) {
      this.errors.set(ext.manifest.id, (e as Error).message);
      this.changed();
    }
  }

  private lateToast(ext: Running, def: ViewResult["toast"]) {
    const left = ext.lateToasts.findIndex(({ until }) => until > Date.now());
    if (left < 0) throw new Error("views.toast shows one toast for each command or action the person started, within five minutes");
    const toast = viewToast(def, LATE_TOAST_LIMIT);
    if (!toast) throw new Error("a toast needs text");
    ext.lateToasts.splice(left, 1);
    const { failed, undo } = toast;
    // The person may be on another screen by now.
    const text = `${ext.manifest.name}: ${toast.text}`;
    const [view] = ext.views.keys();
    if (!undo || !view) return void notice({ kind: failed ? "failed" : "done", text });
    const run = async () => {
      if (this.running.get(ext.manifest.id) !== ext) throw new Error(NOT_RUNNING);
      await this.viewAction(ext.manifest.id, view, undo.action, { value: undo.value }, "");
    };
    if (failed || undo.label !== "Undo") notice({ kind: failed ? "failed" : "done", text, action: { label: undo.label, run: () => void attempt(run) } });
    else notice({ text, undo: { run, until: undoWindow() } });
  }

  // `null` withdraws the row. With `solo`, the row only shows in a workspace
  // with one member, for a question whose answer is the person's own.
  private offerTray(ext: Running, def: unknown) {
    if (def === null) {
      ext.tray = null;
      return this.changed();
    }
    const d = obj(def, "tray row");
    const id = str(d.id, "tray row id");
    if (!KIND.test(id)) throw new Error("tray row id must be lowercase letters, digits and dashes");
    const offer: TrayOffer = {
      extensionId: ext.manifest.id, extensionName: ext.manifest.name, id,
      text: str(d.text, "tray row text").slice(0, 200),
      placeholder: typeof d.placeholder === "string" ? d.placeholder.slice(0, 80) : ""
    };
    if (d.solo !== true) {
      ext.tray = offer;
      return this.changed();
    }
    void this.store.alone().then((alone) => {
      if (!alone || this.running.get(ext.manifest.id) !== ext) return;
      ext.tray = offer;
      this.changed();
    });
  }

  // Null until synced, so this device shows no row that "Stop asking" on
  // another device turned off.
  private trayAnswers(id: string): TrayAnswers | null {
    const saved = this.partOf(id, "tray");
    if (!saved) return null;
    const hidden = saved.hidden as Partial<NonNullable<TrayAnswers["hidden"]>> | null | undefined;
    return {
      notNow: Number(saved.notNow) || 0,
      stopped: saved.stopped === true,
      hidden: typeof hidden?.id === "string" && typeof hidden.on === "string" ? { id: hidden.id, on: hidden.on } : null
    };
  }

  private saveTrayAnswers(id: string, change: (answers: TrayAnswers) => TrayAnswers) {
    const answers = this.trayAnswers(id);
    if (answers) this.savePart(id, "tray", { ...change(answers) });
  }

  // The rows Today's tray shows: none from an extension the person told to
  // stop, or after "Not now" twice in a row, and none hidden for today.
  trayRows(today: string): TrayOffer[] {
    return [...this.running.values()].flatMap((ext) => {
      const offer = ext.tray;
      if (!offer) return [];
      const answers = this.trayAnswers(ext.manifest.id);
      if (!answers || answers.stopped || answers.notNow >= TRAY_NOT_NOW_LIMIT) return [];
      if (answers.hidden?.id === offer.id && answers.hidden.on === today) return [];
      return [offer];
    });
  }

  async answerTray(extensionId: string, rowId: string, text: string) {
    const ext = this.running.get(extensionId);
    if (!ext) throw new Error(NOT_RUNNING);
    if (ext.tray?.id !== rowId) throw new Error("That question was replaced. Look in the tray again.");
    ext.answering = rowId;
    try {
      await this.ask(ext, { t: "tray", row: rowId, text: text.slice(0, 4000) }, COMMAND_TIMEOUT);
    } finally {
      ext.answering = null;
    }
    if (ext.tray?.id === rowId) ext.tray = null;
    this.saveTrayAnswers(extensionId, (a) => ({ ...a, notNow: 0, hidden: null }));
    this.changed();
  }

  trayNotNow(extensionId: string, rowId: string, today: string) {
    this.saveTrayAnswers(extensionId, (a) => ({ ...a, notNow: a.notNow + 1, hidden: { id: rowId, on: today } }));
  }

  trayStop(extensionId: string) {
    this.saveTrayAnswers(extensionId, (a) => ({ ...a, stopped: true }));
  }

  // The answers are words from the person's notes (note_words.ts).
  private savedProposals() {
    const { stored, memory } = noteWords("people-proposals", this.store.accountId ?? "");
    const listed = (saved: object | null): PeopleProposal[] => (Array.isArray(saved) ? saved.filter((p) => p && typeof p.extensionId === "string" && typeof p.id === "string" && typeof p.text === "string" && typeof p.day === "string").map((p) => ({ question: "", places: [], ...p })) : []);
    return { stored: listed(stored), memory: listed(memory) };
  }
  private changeProposals(out: (p: PeopleProposal) => boolean, added: PeopleProposal[] = []) {
    const account = this.store.accountId ?? "";
    changeRows("people-proposals", account, this.savedProposals(), out, added, keysFor(this.store).notesPlainIn(account), Infinity);
    this.changed();
  }

  // The answers to list in Today's tray: today's, from an extension still
  // running with People, which can still reach People.
  peopleProposals(today: string): PeopleProposal[] {
    if (!this.running.has("people")) return [];
    const { stored, memory } = this.savedProposals();
    return [...stored, ...memory].filter((p) => p.day === today && this.running.has(p.extensionId) && this.reachesPeople(p.extensionId, true));
  }

  // Today's tray rows for them. Loaded from here and not from the tray,
  // where an import() puts host's preload list in the startup bundle.
  peopleProposalView() {
    return import("../screens/people_proposals");
  }

  // After Add or Not now, or a day later.
  endPeopleProposal(extensionId: string, id: string) {
    this.changeProposals((p) => p.extensionId === extensionId && p.id === id);
  }

  private reachesPeople(extensionId: string, write: boolean) {
    const scopes = this.scopesOf(extensionId);
    return write
      ? scopes.includes("write:extensions:people") || scopes.includes("write:extensions")
      : scopes.includes("read:extensions:people") || scopes.includes("read:extensions");
  }

  // People's records for the list an extension's answer started, read and
  // written with People's own token while that extension may reach them.
  async peopleRecords(extensionId: string, method: "records.list" | "records.get" | "records.create" | "records.update" | "records.delete", args: unknown[]) {
    const people = this.running.get("people");
    const ext = this.running.get(extensionId);
    if (!people || !ext) throw new Error(NOT_RUNNING);
    const write = !["records.list", "records.get"].includes(method);
    if (!this.reachesPeople(extensionId, write)) throw new ScopeError(ext.manifest.name, write ? "write:extensions:people" : "read:extensions:people");
    const result = await HANDLERS[method].call(this, people, ["people", ...args]);
    if (write) this.store.recordsWritten();
    return result;
  }

  // Tells the extension whose answer it was what happened to its people.
  peopleEvent(extensionId: string, data: unknown) {
    this.running.get(extensionId)?.sandbox.post({ t: "event", name: "people", data });
  }

  private ask(ext: Running, message: Record<string, unknown>, timeout = CALL_TIMEOUT) {
    return new Promise<unknown>((resolve, reject) => {
      const id = ++ext.seq;
      const timer = setTimeout(() => { ext.pending.delete(id); reject(new Error(`${ext.manifest.name} did not answer in time`)); }, timeout);
      ext.pending.set(id, { resolve, reject, timer });
      ext.sandbox.post({ ...message, id });
    });
  }

  private broadcast(name: string, data: unknown) {
    for (const ext of this.running.values()) ext.sandbox.post({ t: "event", name, data });
  }

  // Which page is open is workspace state: only extensions with
  // read:workspace hear about it.
  viewChanged(view: View) {
    for (const ext of this.running.values()) {
      if (ext.manifest.scopes.includes("read:workspace")) ext.sandbox.post({ t: "event", name: "view", data: view });
    }
  }

  // Widgets and commands -----------------------------------------------------

  widgetKind(entry: WidgetEntry) { return `ext:${entry.extensionId}:${entry.kind}`; }

  widgets(): WidgetEntry[] {
    return [...this.running.values()].flatMap((ext) => [...ext.widgets.values()]);
  }

  widget(kind: string): WidgetEntry | null {
    const [prefix, extensionId, extKind] = kind.split(":");
    if (prefix !== "ext") return null;
    return this.running.get(extensionId)?.widgets.get(extKind) || null;
  }

  commands(): CommandEntry[] {
    return [...this.running.values()].flatMap((ext) => [...ext.commands.values()]);
  }

  // Readings ------------------------------------------------------------------

  // The extension readings whose keyword starts `text`: the first word,
  // in any case, then a space or nothing. Nothing is sent to an extension
  // to find these.
  readingsFor(text: string): ExtensionReading[] {
    const m = /^\s*([A-Za-z][A-Za-z0-9-]{1,19})(?:\s|$)/.exec(text);
    if (!m) return [];
    const word = m[1].toLowerCase();
    return [...this.running.values()].flatMap((ext) => ext.manifest.readings
      .filter((r) => r.keyword === word && ext.readings.has(r.keyword))
      .map((r) => ({ extensionId: ext.manifest.id, extensionName: ext.manifest.name, keyword: r.keyword, name: r.name })));
  }

  // The line above the chips for a reading, or null when it has none or
  // takes longer than READING_PREVIEW_MS. The extension gets the text after
  // the keyword, and only when the text starts with it.
  async previewReading(reading: ExtensionReading, text: string): Promise<{ head: string; parts: string[] } | null> {
    const ext = this.running.get(reading.extensionId);
    const rest = readingText(reading, text);
    if (!ext || rest == null) return null;
    try {
      const value = await this.ask(ext, { t: "reading", reading: reading.keyword, step: "preview", text: rest }, READING_PREVIEW_MS);
      if (typeof value === "string") return { head: value.slice(0, 200), parts: [] };
      if (!value || typeof value !== "object") return null;
      const v = value as Record<string, unknown>;
      const parts = Array.isArray(v.parts) ? v.parts.filter((p): p is string => typeof p === "string").slice(0, 6).map((p) => p.slice(0, 80)) : [];
      return typeof v.head === "string" && v.head ? { head: v.head.slice(0, 200), parts } : null;
    } catch {
      return null;
    }
  }

  // Runs a reading on Enter, as a command the person started, so it may
  // open a route. Fails with the extension's message.
  async runReading(reading: ExtensionReading, text: string) {
    const ext = this.running.get(reading.extensionId);
    if (!ext) throw new Error(NOT_RUNNING);
    const rest = readingText(reading, text);
    if (rest == null || !ext.readings.has(reading.keyword)) throw new Error("The extension was updated and no longer has that reading");
    this.started(ext);
    try {
      await this.ask(ext, { t: "reading", reading: reading.keyword, step: "run", text: rest }, COMMAND_TIMEOUT);
    } finally {
      this.finished(ext);
    }
  }

  // Whether `recordId` is one of the extension's own records, which is all
  // `ui.history` may open the History of.
  async ownsRecord(extensionId: string, recordId: string): Promise<boolean> {
    const ext = this.running.get(extensionId);
    if (!ext || !RECORD_ID.test(recordId)) return false;
    for (const collection of Object.keys(ext.manifest.collections)) {
      try {
        if (await HANDLERS["records.get"].call(this, ext, [collection, recordId])) return true;
      } catch {
        // Not in this collection.
      }
    }
    return false;
  }

  // The kind of record `ui.marks` lists the changes of, or null when the
  // extension's scopes don't read that kind. Without `kind`, a note or task
  // is found by its id and anything else is taken as an event.
  marksKind(extensionId: string, recordId: string, kind = ""): "page" | "task" | "event" | null {
    if (!this.running.has(extensionId) || !RECORD_ID.test(recordId)) return null;
    const found = kind === "note" ? "page" : kind === "task" || kind === "event" ? kind : kind ? null
      : this.store.pages.has(recordId) ? "page" : this.store.tasks.has(recordId) ? "task" : "event";
    const scope = { page: "read:notes", task: "read:tasks", event: "read:calendar" } as const;
    return found && this.scopesOf(extensionId).includes(scope[found]) ? found : null;
  }

  async runCommand(extensionId: string, command: string) {
    const ext = this.running.get(extensionId);
    if (!ext) throw new Error(NOT_RUNNING);
    if (!ext.commands.has(command)) throw new Error("The extension was updated and no longer has that command");
    this.started(ext);
    try {
      await this.ask(ext, { t: "command", command }, COMMAND_TIMEOUT);
    } finally {
      this.finished(ext);
    }
  }

  // Tabs render again when the last running command or action ends, once
  // for all the records it wrote.
  private started(ext: Running) {
    ext.commandsRunning++;
    ext.lateToasts = [...ext.lateToasts, { until: Date.now() + LATE_TOAST_MS }].slice(-LATE_TOASTS);
    this.store.holdRecords();
  }

  private finished(ext: Running) {
    ext.commandsRunning--;
    if (this.store.releaseRecords()) this.changed();
  }

  // The widget's HTML for what the active tab shows. `view` goes along only
  // with read:workspace, `note` only with read:notes. `size` is the size
  // class of the pane the widget sits in.
  async render(extensionId: string, kind: string, view: View, size: TileSize = "full"): Promise<string> {
    const ext = this.running.get(extensionId);
    if (!ext?.widgets.has(kind)) return "";
    const note = view.pageId && ext.manifest.scopes.includes("read:notes") ? this.store.pages.get(view.pageId) || null : null;
    const shown = ext.manifest.scopes.includes("read:workspace") ? view : NO_VIEW;
    const html = await this.ask(ext, { t: "render", kind, ctx: { view: shown, note, size } });
    return typeof html === "string" ? html.slice(0, RENDER_LIMIT) : "";
  }

  // Views ----------------------------------------------------------------------

  // The extension's `ui.style` sheet, for its own views and widgets.
  styleOf(id: string) {
    return this.running.get(id)?.style ?? "";
  }

  // In the order of ordered(), so an update, which starts the extension again, keeps its place.
  // One turned on here whose code has not run yet, at start or while an
  // update swaps in its new version, lists the tabs it registered when it
  // last ran.
  views(): ViewEntry[] {
    if (!this.loaded) return keptViews(this.store);
    return [...this.extensionViews(), ...this.ownRunning().flatMap((c) => [...this.running.get(c.id)!.views.values()])];
  }

  private extensionViews(): ViewEntry[] {
    const kept = keptExtensionViews(this.store);
    return this.ordered().flatMap((id) => {
      const ext = this.running.get(id);
      if (ext?.ready || !this.drawsKept(id)) return [...(ext?.views.values() ?? [])].map((v) => this.placed(v));
      return kept.filter((v) => v.extensionId === id);
    });
  }

  // A part's view, by the name of the extension it is part of while that is on.
  private placed(view: ViewEntry): ViewEntry {
    const whole = this.wholeOf(view.extensionId);
    return whole ? { ...view, name: whole.name, within: whole.id } : view;
  }

  // The running copy of the extension that registered `viewId`, which a
  // view renders from; a new object after an update or a restart.
  viewCopy(id: string, viewId: string): object | null {
    const ext = this.running.get(id);
    return ext?.views.has(viewId) ? ext : null;
  }

  // Until startEnabled has run, every extension turned on here may start;
  // after it, only those it started.
  private drawsKept(id: string) {
    return (!this.startedEnabled || this.running.has(id)) && this.installed.has(id) && !this.errors.has(id)
      && !this.ended.has(this.key("ended", id)) && this.list(this.enabledKey).includes(id);
  }

  private keepViews() {
    const next = JSON.stringify(this.extensionViews());
    if (this.store.read(keptViewsKey(this.store.accountId)) !== next) this.store.write(keptViewsKey(this.store.accountId), next);
  }

  // The approvals the kept tabs were last put in order by.
  private orderedBy: unknown = null;

  // Every extension may have run before the first sync, so the kept tabs
  // take the order of the approvals that came with it, or with a later one.
  private keepOrder() {
    if (!this.startedEnabled || !this.approvals()) return;
    const extensions = this.store.me!.account!.preferences?.extensions;
    if (extensions === this.orderedBy) return;
    this.orderedBy = extensions;
    const order = this.ordered();
    const place = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
    const kept = keptExtensionViews(this.store);
    const next = [...kept].sort((a, b) => place(a.extensionId) - place(b.extensionId));
    if (next.some((v, i) => v !== kept[i])) this.store.write(keptViewsKey(this.store.accountId), JSON.stringify(next));
  }

  // Installed ids in the order they were first turned on in the workspace,
  // the same on every device and every load. A new device installs them in
  // the order their downloads finish, so that order is used only for ones
  // never turned on. Ones turned on before the time was kept come first,
  // by name. Until the approvals have come from the server, the tabs keep
  // the order they were last shown in here.
  ordered(): string[] {
    const approved = this.approvals();
    const last = approved ? [] : [...new Set(keptExtensionViews(this.store).map((v) => v.extensionId))];
    const key = (id: string, i: number): [number, string | number] => {
      if (!approved) return last.includes(id) ? [0, last.indexOf(id)] : [1, i];
      const a = approved[id];
      if (!a) return [2, i];
      return a.at ? [1, a.at] : [0, this.installed.get(id)?.manifest.name.toLowerCase() ?? id];
    };
    return [...this.installed.keys()].map((id, i) => ({ id, k: key(id, i) }))
      .sort((x, y) => x.k[0] - y.k[0] || (x.k[1] < y.k[1] ? -1 : x.k[1] > y.k[1] ? 1 : 0))
      .map(({ id }) => id);
  }

  // The collections of a running extension, which its views' ink can be on.
  collectionsOf(extensionId: string): string[] {
    return Object.keys(this.running.get(extensionId)?.manifest.collections ?? {});
  }

  viewEntry(extensionId: string, viewId: string): ViewEntry | null {
    if (!this.loaded) return keptView(this.store, extensionId, viewId);
    const ext = this.running.get(extensionId);
    if (ext?.ready || !this.drawsKept(extensionId)) {
      const view = ext?.views.get(viewId);
      return view ? this.placed(view) : null;
    }
    return keptView(this.store, extensionId, viewId);
  }

  // The view's HTML for `path`, the part of the route after the view.
  async renderView(extensionId: string, viewId: string, path: string, size: TileSize = "full"): Promise<string> {
    const ext = this.running.get(extensionId);
    if (!ext) throw new Error(NOT_RUNNING);
    if (ext.own) return "";
    if (!ext.views.has(viewId)) throw new Error(NO_VIEW_LEFT);
    if (!VIEW_PATH.test(path)) throw new Error("That address is not one this tab knows");
    ext.viewsRendering++;
    try {
      const html = await this.ask(ext, { t: "view", view: viewId, ctx: { path, size } }, VIEW_TIMEOUT);
      return typeof html === "string" ? html.slice(0, RENDER_LIMIT) : "";
    } finally {
      ext.viewsRendering--;
    }
  }

  // Runs a view's action for something the person did, and answers the
  // path to show next and any status line to show.
  async viewAction(extensionId: string, viewId: string, name: string, data: Record<string, unknown>, path: string): Promise<ViewOutcome> {
    const ext = this.running.get(extensionId);
    if (!ext) throw new Error(NOT_RUNNING);
    if (!ext.views.has(viewId)) throw new Error(NO_VIEW_LEFT);
    this.started(ext);
    try {
      const result = await this.ask(ext, { t: "action", view: viewId, name, data, ctx: { path } }, COMMAND_TIMEOUT) as ViewResult | null;
      const go = result && typeof result.go === "string" ? result.go : path;
      return { path: VIEW_PATH.test(go) ? go : path, toast: viewToast(result?.toast) };
    } finally {
      this.finished(ext);
    }
  }

  // The last render of each tab address, in memory only, so a tab opened
  // again shows it at once while the new render loads. Newest last.
  private renders = new Map<string, { version: string; html: string }>();

  keptRender(extensionId: string, viewId: string, path: string): string | null {
    const ext = this.running.get(extensionId);
    const key = renderKey(extensionId, viewId, path);
    const kept = this.renders.get(key);
    if (!kept) return null;
    this.renders.delete(key);
    if (!ext || kept.version !== ext.manifest.version || !this.keepsRenders(ext)) return null;
    this.renders.set(key, kept);
    return kept.html;
  }

  keepRender(extensionId: string, viewId: string, path: string, html: string) {
    const ext = this.running.get(extensionId);
    if (!ext || !this.keepsRenders(ext)) return;
    const key = renderKey(extensionId, viewId, path);
    this.renders.delete(key);
    this.renders.set(key, { version: ext.manifest.version, html });
    if (this.renders.size > KEPT_RENDERS) this.renders.delete(this.renders.keys().next().value!);
  }

  // Never one that may show end-to-end encrypted records or notes, nor one
  // from before this device knows which collections are encrypted.
  private keepsRenders(ext: Running) {
    const keys = keysFor(this.store);
    if (!keys.loaded) return false;
    // A part and its whole draw from each other's records too.
    const { id } = ext.manifest;
    return [ext.manifest, this.wholeOf(id), ...this.partsOf(id).map((part) => this.installed.get(part)!.manifest)].every((m) => !m
      || (!Object.keys(m.collections).some((name) => keys.encrypted(m.id, name)) && !(m.scopes.includes("read:notes") && keys.encrypted(CORE, "pages"))));
  }

  // References -----------------------------------------------------------------

  // What running extensions let notes refer to, in the order they started.
  // A reference without a prefix names links only, so it is left out.
  references(): ReferenceEntry[] {
    return this.allReferences().filter((r) => r.prefix);
  }

  private allReferences(): ReferenceEntry[] {
    // Own collections last: a shared prefix is an extension's first.
    return [...this.running.values()].sort((a, b) => Number(!!a.own) - Number(!!b.own)).flatMap((ext) => ext.manifest.references.map((r) => ({ ...r, extensionId: ext.manifest.id, extensionName: ext.manifest.name })));
  }

  // The claim a reference link belongs to: the one whose prefix starts its
  // label, else the extension's first.
  referenceFor(extensionId: string, label: string): ReferenceEntry | null {
    const claims = this.allReferences().filter((r) => r.extensionId === extensionId);
    return claims.find((r) => r.prefix && label.startsWith(r.prefix)) || claims[0] || null;
  }

  // Records whose text matches `query`, for the picker. The host reads them
  // as the extension, so an encrypted collection is searched on the device.
  async findReferences(entry: ReferenceEntry, query: string, limit = REFERENCE_LIMIT): Promise<ReferenceMatch[]> {
    const ext = this.running.get(entry.extensionId);
    if (!ext) return [];
    const rows = await HANDLERS["records.list"].call(this, ext, [entry.collection, { query: query.trim() || undefined, limit }]) as StoredRecord[];
    const text = (data: Record<string, unknown> | undefined, key: string | null) => (key && typeof data?.[key] === "string" ? (data[key] as string).trim() : "");
    return (Array.isArray(rows) ? rows : []).flatMap((row) => {
      const title = text(row.data, entry.title);
      return title ? [{ id: row.id, title, subtitle: text(row.data, entry.subtitle) || null }] : [];
    });
  }

  // Whether a record of the claim's collection can be made from its title
  // alone: the schema requires no other field.
  canCreateReference(entry: ReferenceEntry) {
    const required = this.running.get(entry.extensionId)?.manifest.collections[entry.collection]?.schema.required;
    return this.running.has(entry.extensionId) && (!Array.isArray(required) || required.every((f) => f === entry.title));
  }

  // Those of `data` that the claim's collection has a field of their type
  // for: another version of the extension may have none.
  referenceFields(entry: ReferenceEntry, data: Record<string, unknown>): Record<string, unknown> {
    const { properties = {} } = (this.running.get(entry.extensionId)?.manifest.collections[entry.collection]?.schema ?? {}) as { properties?: Record<string, { type?: unknown }> };
    return Object.fromEntries(Object.entries(data).filter(([name, value]) => properties[name]?.type === (Array.isArray(value) ? "array" : typeof value)));
  }

  // A record named `title` in the claim's collection, with `data` in its
  // other fields, made as the extension, so an encrypted collection is sealed
  // on the device.
  async createReference(entry: ReferenceEntry, title: string, data: Record<string, unknown> = {}): Promise<ReferenceMatch | null> {
    const id = await this.createRecord(entry.extensionId, entry.collection, { ...data, [entry.title]: title });
    return id == null ? null : { id, title, subtitle: null };
  }

  deleteReference(entry: ReferenceEntry, recordId: string) {
    return this.deleteRecord(entry.extensionId, entry.collection, recordId);
  }

  // Study got its terms after some workspaces had encrypted their courses, which
  // hold the same names: those are not kept in plain text beside them.
  private async sealTerms() {
    const keys = keysFor(this.store);
    await keys.ready();
    if (!keys.encrypted("study", "courses") || keys.encrypted("study", "terms")) return;
    await keys.moveToNewKey("study", "terms");
    if (!keys.encrypted("study", "terms")) throw new Error("The term couldn't be encrypted, so it wasn't saved.");
  }

  // A record made as the extension, so an encrypted collection is sealed on
  // the device. Null while the extension isn't running. `id`: a UUID.
  async createRecord(extensionId: string, collection: string, data: Record<string, unknown>, id?: string, tags?: string[]): Promise<string | null> {
    const ext = this.running.get(extensionId);
    if (!ext) return null;
    const row = await HANDLERS["records.create"].call(this, ext, [collection, data, id || tags ? { ...(id && { id }), ...(tags && { tags }) } : undefined]) as StoredRecord;
    this.store.extensionRecordsVersion++;
    this.changed();
    return row.id;
  }

  // Whether the person has turned the extension off or removed it here.
  turnedOff(id: string): boolean {
    return !!this.store.read(this.key("ext_removed", id)) || (this.installed.has(id) && !this.list(this.enabledKey).includes(id));
  }

  // Installs and starts an official extension that asks for no scopes or is
  // part of the app, for a core feature that keeps its data there (PDF
  // highlights in "highlights") or its workflow ("meetings").
  // The person's action that needs it is the consent; there is no prompt.
  async ensureOfficial(id: string) {
    if (this.running.has(id)) return;
    if (!this.installed.has(id)) {
      if (!this.indexIsOfficial) throw new Error("This needs the server's own extension index");
      const entry = (await this.index()).find((e) => e.id === id);
      if (!entry) throw new Error(`The extension index has no ${id}`);
      const manifest = await this.install(entry);
      if (manifest.scopes.length && !builtIn(id)) throw new Error(`${manifest.name} asks for access, so it must be turned on in Settings`);
    }
    if (!this.running.has(id)) await this.enable(id);
  }

  // The records of `collection` as the extension reads them, with an
  // encrypted collection's records opened on the device. Empty while the
  // extension isn't running. `whole`: a list that this device reads whole, as
  // it always does an encrypted one, answers all from `offset` on.
  async collectionRecords(extensionId: string, collection: string, opts: { query?: string; filter?: Record<string, unknown>; tag?: string; limit?: number; offset?: number; whole?: boolean } = {}): Promise<StoredRecord[]> {
    const ext = this.running.get(extensionId);
    if (!ext) return [];
    const { whole, ...options } = opts;
    return await HANDLERS["records.list"].call(this, ext, [collection, { ...options, ...(whole && { [WHOLE]: true }) }]) as StoredRecord[];
  }

  // One record, or null when it's gone or the extension isn't running.
  async record(extensionId: string, collection: string, recordId: string): Promise<StoredRecord | null> {
    const ext = this.running.get(extensionId);
    if (!ext) return null;
    return (HANDLERS["records.get"].call(this, ext, [collection, recordId]) as Promise<StoredRecord>).catch((e) => {
      if ((e as Error).message === "not found") return null;
      throw e;
    });
  }

  async deleteRecord(extensionId: string, collection: string, recordId: string) {
    const ext = this.running.get(extensionId);
    if (!ext) return;
    await HANDLERS["records.delete"].call(this, ext, [collection, recordId]);
    this.store.extensionRecordsVersion++;
    this.changed();
  }

  // The same with its links as they are stored, to merge it with another.
  async storedRecord(extensionId: string, collection: string, recordId: string): Promise<StoredRecord> {
    const ext = this.running.get(extensionId);
    if (!ext) throw new Error("Turn the extension on to change its records.");
    return this.stored(ext, collection, recordId);
  }

  // How many items each list of a record may have.
  limits(extensionId: string, collection: string): Record<string, number> {
    const { properties = {} } = (this.running.get(extensionId)?.manifest.collections[collection]?.schema ?? {}) as { properties?: Record<string, { maxItems?: number }> };
    return Object.fromEntries(Object.entries(properties).flatMap(([name, field]) => (field.maxItems ? [[name, field.maxItems]] : [])));
  }

  // Whether a record that a merge hides has the file. It keeps it, as Undo
  // shows the record again.
  private async hiddenHolds(ext: Running, fileId: string) {
    const name = ext.manifest.id;
    if (!mergedPairs().length || !ext.manifest.collections[name]) return false;
    const keys = keysFor(this.store);
    const hidden = (await keys.readAll(ext.api, name, name, true)).filter((row) => isHidden(row.id));
    return (await keys.openAll(hidden)).some((row) => JSON.stringify(row.data ?? {}).includes(fileId));
  }

  // The collections running extensions declare, for saved views
  // (views/generic/sources.ts): each with its schema and the field its
  // reference claim titles records by, when it has one. `listing` is null
  // until the extension has registered the view it names. `moved`: what became
  // of the fields an own collection no longer shows (own.ts).
  collections(): { extensionId: string; extensionName: string; collection: string; schema: Record<string, unknown>; title: string | null; listing: Listing | null; moved?: Record<string, string | null>; removed?: OwnCollection["removed"] }[] {
    return [...this.running.values()].flatMap((ext) => Object.entries(ext.manifest.collections).map(([collection, def]) => ({
      extensionId: ext.manifest.id,
      extensionName: ext.manifest.name,
      collection,
      schema: def.schema,
      title: ext.manifest.references.find((r) => r.collection === collection)?.title ?? null,
      listing: def.listing && ext.views.has(def.listing.view) ? def.listing : null,
      ...(ext.own && { moved: movedFields(ext.own), removed: ext.own.removed })
    })));
  }

  // Changes some of a record's fields as its extension, so an encrypted
  // collection is sealed on the device.
  async updateRecord(extensionId: string, collection: string, recordId: string, data: Record<string, unknown>, tags?: string[]) {
    const ext = this.running.get(extensionId);
    if (!ext) throw new Error("Turn the extension on to change its records.");
    await HANDLERS["records.update"].call(this, ext, [collection, recordId, data, tags && { tags }]);
    this.store.extensionRecordsVersion++;
    this.changed();
  }

  // Records notes can refer to that carry tag `name`, grouped by the
  // collection's claim, for the tag's page.
  async tagged(name: string): Promise<{ entry: ReferenceEntry; records: ReferenceMatch[] }[]> {
    const groups = await Promise.all(this.references().map(async (entry) => {
      const ext = this.running.get(entry.extensionId);
      if (!ext) return null;
      const rows = await (HANDLERS["records.list"].call(this, ext, [entry.collection, { tag: name, limit: REFERENCE_LIMIT }]) as Promise<StoredRecord[]>).catch(() => []);
      const records = (Array.isArray(rows) ? rows : []).map((row) => {
        const title = entry.title && typeof row.data?.[entry.title] === "string" ? (row.data[entry.title] as string).trim() : "";
        return { id: row.id, title: title || "Untitled", subtitle: null };
      });
      return records.length ? { entry, records } : null;
    }));
    return groups.filter((g) => g != null);
  }

  // One of an extension's images as a data: URL, for the app to draw where
  // the view placed `ui.image`.
  // With `size`, a thumbnail that small is kept instead of the whole image,
  // so a long list holds small pictures.
  async image(extensionId: string, handle: string, size?: number): Promise<string> {
    const thumbKey = `${extensionId} ${handle} ${size}`;
    const hit = size ? THUMB_CACHE.get(thumbKey) : cached(extensionId, handle);
    if (hit) return hit;
    let full = cached(extensionId, handle);
    if (!full) {
      full = await this.openFile(extensionId, handle);
      if (!size) return remember(extensionId, handle, full);
    }
    const thumb = await thumbnail(full, size!);
    return thumb === full ? full : keep(THUMB_CACHE, THUMB_CACHE_SIZE, thumbKey, thumb);
  }

  // An image `files.put` stored, opened on this device: one of the
  // extension's own files, or a workspace file it attached.
  private async openFile(extensionId: string, handle: string): Promise<string> {
    const attached = ATTACHMENT_HANDLE.exec(handle);
    if (!attached) {
      const row = await this.store.api.get<{ ciphertext: string }>(`/extensions/${extensionId}/files/${fileHandle(handle).fileId}`);
      return openImage(extensionId, handle, row.ciphertext);
    }
    const files = this.store.attachments;
    if (!files.get(attached[1].toLowerCase())) await files.load();
    const file = files.get(attached[1].toLowerCase());
    if (!file) throw new Error("not found");
    if (!IMAGE_TYPE.test(file.content_type)) throw new Error("the file is not an image");
    return `data:${file.content_type};base64,${base64(await files.bytes(file))}`;
  }

  // `files.put` with `attach`: the image as a workspace file, the way a
  // note's image is kept, so a note can show it and a published note can
  // carry it. Sealed under the notes' key where notes are encrypted.
  private async attachImage(image: unknown, name: unknown): Promise<{ handle: string; name: string }> {
    const m = typeof image === "string" ? IMAGE_URL.exec(image) : null;
    if (!m) throw new Error("the image must be a base64 data: URL of a PNG, JPEG, WebP or GIF");
    const extension = m[1].slice("image/".length).replace("jpeg", "jpg");
    const wanted = typeof name === "string" ? name.split(/[\\/]/).pop()!.trim() : "";
    const file = new File([Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0))], wanted || `image.${extension}`, { type: m[1] });
    const files = this.store.attachments;
    const { placed, failed } = await files.importFiles([{ name: file.name, file }]);
    if (failed.length) throw new Error(failed[0].reason);
    const made = files.find(placed.get(file.name.toLowerCase()) ?? "");
    if (!made) throw new Error("the image could not be stored");
    return { handle: `attachment:${made.id}`, name: made.name };
  }

  // Notes that refer to an extension's record: the server finds them in the
  // bodies it can read, this device in the encrypted bodies it decrypted.
  async mentioning(extensionId: string, recordId: string): Promise<Page[]> {
    return notesLinking(this.store, `${extensionId}/${recordId}`);
  }

  // Encrypted records of running extensions that link `ref`, through the
  // fields their manifest's `links` name. The server finds the others.
  async sealedRecordsLinking(ref: string): Promise<Backlink[]> {
    const { thingsIn } = await import("../shared_links");
    const found = await Promise.all([...this.running.values()].flatMap((ext) => ext.manifest.links.map(async (link) => {
      const keys = await this.collectionKeys(ext, link.collection);
      if (!keys) return [];
      // What one record links and how its backlink reads, or null when it
      // names no record to show.
      const entry = (id: string, data: Record<string, unknown>) => {
        const target = link.record ? [data[link.record]].flat()[0] : id;
        if (typeof target !== "string" || !/^[\w-]{1,64}$/.test(target)) return null;
        const title = typeof data[link.title] === "string" ? (data[link.title] as string).replace(/\s+/g, " ").trim() : "";
        const label = title.length > 80 ? `${title.slice(0, 79)}…` : title || ext.manifest.name;
        return { refs: [...link.fields.flatMap((f) => refsIn(data[f])), ...thingsIn(data)], target: `${ext.manifest.id}/${target}`, label };
      };
      const rows = await linkIndexFor(this.store).linking({
        key: `${ext.manifest.id}/${link.collection} ${JSON.stringify(link)}`,
        api: ext.api,
        path: recordsPath(ext, link.collection),
        extensionId: ext.manifest.id,
        collection: link.collection,
        keys,
        entry
      }, ref).catch(() => []);
      return rows.map((e) => ({ ref: kept(e.target), label: e.label, kind: "record" as const }));
    })));
    return found.flat();
  }

  // The current label of a linked record, or null when it cannot be read:
  // the extension is off, the record is gone, or its key is locked.
  async currentReferenceLabel(extensionId: string, recordId: string, label: string): Promise<string | null> {
    recordId = kept(recordId);
    const core = parseCoreRef(`${extensionId}/${recordId}`);
    if (core) return coreLabel(this.store, core.kind, core.id);
    const entry = this.referenceFor(extensionId, label);
    const ext = this.running.get(extensionId);
    if (!entry || !ext) return null;
    try {
      const row = await HANDLERS["records.get"].call(this, ext, [entry.collection, recordId]) as StoredRecord | null;
      const title = row?.data?.[entry.title];
      return typeof title === "string" && title.trim() ? referenceLabel(entry.prefix, title.trim()) : null;
    } catch {
      return null;
    }
  }

  // What a record holds, or null when it cannot be read.
  async recordData(extensionId: string, recordId: string): Promise<Record<string, unknown> | null> {
    const entry = this.referenceFor(extensionId, "");
    const ext = this.running.get(extensionId);
    if (!entry || !ext) return null;
    const row = await HANDLERS["records.get"].call(this, ext, [entry.collection, kept(recordId)]) as StoredRecord | null;
    return row?.data ?? null;
  }

  // The same from this device's copy, without a request. Null also when the
  // copy lacks the record or this device can't open it.
  async heldReferenceLabel(extensionId: string, recordId: string, label: string): Promise<string | null> {
    const entry = this.referenceFor(extensionId, label);
    if (!entry || !this.running.has(extensionId)) return null;
    try {
      const row = await this.records.row(extensionId, entry.collection, kept(recordId));
      const keys = keysFor(this.store);
      if (!row || (row.ciphertext != null && !keys.holds(extensionId, entry.collection, row.key_version))) return null;
      const title = (await keys.open(row)).data?.[entry.title];
      return typeof title === "string" && title.trim() ? referenceLabel(entry.prefix, title.trim()) : null;
    } catch {
      return null;
    }
  }

  // API ------------------------------------------------------------------------

  // Checks the scope, then runs the method. Public so tests can call it as
  // the sandbox would.
  async call(ext: Running | string, method: unknown, args: unknown[]): Promise<unknown> {
    const running = typeof ext === "string" ? this.running.get(ext) : ext;
    if (!running) throw new Error("the extension is not running");
    if (typeof method !== "string" || !Object.hasOwn(METHOD_SCOPES, method)) throw new Error(`unknown method ${JSON.stringify(method)}`);
    // `<extension>/<collection>` names one of a part, or of the extension it
    // is part of, which it may read with that one's own token.
    if (method === "records.list" || method === "records.get") {
      const [other, name] = String(args[0]).split("/");
      const own = running.manifest.id;
      const owner = name && (this.wholeOf(other)?.id === own || this.wholeOf(own)?.id === other) && this.running.get(other);
      if (owner) return this.withoutText(running, owner, name, args[1], await this.call(owner, method, [name, ...args.slice(1)]));
    }
    const scope = METHOD_SCOPES[method];
    if (scope && !running.manifest.scopes.includes(scope)) throw new ScopeError(running.manifest.name, scope);
    if (PLAIN_WRITES.has(method) && running.manifest.scopes.includes("read:notes")) await this.refusePlainCopy(method);
    const savedItem = running.manifest.id === "saved" && RECORD_WRITES.has(method);
    // A deleted item's note is archived, and only the item names it.
    const before = savedItem && method === "records.delete" ? await this.record("saved", String(args[0]), String(args[1])).catch(() => null) : null;
    // A new address or title isn't kept as plain text where notes are encrypted.
    // An item with an id is a deleted one that Undo brings back.
    const given = args[2] as { id?: unknown; title?: unknown } | null | undefined;
    if (savedItem && (method === "records.create" ? !given?.id : method === "records.update" && given?.title)) await (await import("../saved")).sealItems(this.store);
    const result = await HANDLERS[method].call(this, running, args);
    // The text of a saved page is in a note, which the extension can't read.
    if (running.manifest.id === "saved" && method === "records.list") {
      const { query } = (args[1] ?? {}) as { query?: unknown };
      if (typeof query === "string" && query.trim()) return (await import("../saved_search")).withTextMatches(this.store, query, result as StoredRecord[]);
    }
    if (RECORD_WRITES.has(method)) this.store.recordsWritten();
    if (savedItem) {
      const [itemId, data] = method === "records.create" ? [(result as StoredRecord).id, args[1]] : [String(args[1]), args[2]];
      void import("../saved").then((m) => m.itemWritten(this.store, method, itemId, data, before?.data)).catch(() => {});
    }
    return result;
  }

  // What an extension without read:notes gets of `rows` it read from one that
  // has it. Where notes or those records are end-to-end encrypted, it could
  // write their text into a task, an event or a plain record. So the official
  // pair's whole gets only what it draws, with a stand-in for each deck's
  // name that the app fills in on the page (enhance.ts), and any other nothing.
  private async withoutText(reader: Running, owner: Running, collection: string, options: unknown, rows: unknown) {
    const { id: other, name } = owner.manifest;
    if (reader.manifest.scopes.includes("read:notes") || !this.scopesOf(other).includes("read:notes")) return rows;
    const keys = keysFor(this.store);
    // Not known counts as encrypted.
    try { await keys.ready(); } catch { /* read below */ }
    if (!keys.stateUnknown && !keys.encrypted(CORE, "pages") && !keys.encrypted(other, collection)) return rows;
    const { query, filter } = (options ?? {}) as { query?: unknown; filter?: unknown };
    if (!this.installed.get(reader.manifest.id)?.official || query || filter) throw new Error(`${name} can hold text of end-to-end encrypted notes, so ${reader.manifest.name} cannot read it`);
    const list = [rows].flat() as StoredRecord[];
    const deck = (row: StoredRecord) => (typeof row.data?.deck === "string" ? row.data.deck : "");
    // In order of name, as the reader sorts by the stand-ins.
    for (const text of [...new Set(list.map(deck))].sort((a, b) => a.localeCompare(b))) if (text && !this.deckNames.includes(text)) this.deckNames.push(text);
    const drawn = list.map((row) => ({
      id: row.id, created_at: row.created_at, updated_at: row.updated_at,
      data: { ...Object.fromEntries(DRAWN.filter((k) => row.data?.[k] != null).map((k) => [k, row.data![k]])), ...(deck(row) && { deck: `\uE000${String(this.deckNames.indexOf(deck(row))).padStart(5, "0")}\uE001` }) }
    }));
    return Array.isArray(rows) ? drawn : drawn[0];
  }

  private deckNames: string[] = [];

  // `text` of a page with the names in place of their stand-ins.
  withNames(text: string) {
    return text.replace(/\uE000(\d+)\uE001/g, (_, at) => this.deckNames[Number(at)] ?? "");
  }

  // Mirrors the server: while notes are end-to-end encrypted, an extension
  // that reads them writes nothing the server keeps as plain text.
  private async refusePlainCopy(method: string) {
    const keys = keysFor(this.store);
    await keys.ready();
    if (!keys.encrypted(CORE, "pages")) return;
    if (method.startsWith("calendar.") && keys.encrypted(CORE, "calendar_events")) return;
    throw new Error(`notes are end-to-end encrypted, so an extension that reads them cannot use ${method}`);
  }

  private async fetchPage(ext: Running, id: string) {
    const known = this.store.pages.get(id);
    if (known && known.body != null) return known;
    const page = await ext.api.page(id);
    this.store.pages.set(id, page);
    return page;
  }

  // `subtasks`: those made with the task, which the list here may already
  // hold beside ones added since.
  private adoptTask({ subtasks, ...task }: Task & { subtasks?: Task[] }): Task {
    if (subtasks) {
      const list = this.store.subtasks.get(task.id);
      this.store.subtasks.set(task.id, list?.length ? list.map((t) => subtasks.find((s) => s.id === t.id) ?? t) : subtasks);
    }
    // Subtasks stay out of the task lists, as in the store, and in their
    // parent's list when this device has it whole.
    if (task.parent_id == null) this.store.tasks.set(task.id, task);
    else {
      const list = this.store.subtasks.get(task.parent_id);
      if (list) this.store.subtasks.set(task.parent_id, list.some((t) => t.id === task.id) ? list.map((t) => (t.id === task.id ? task : t)) : [...list, task]);
    }
    this.store.changed();
    return task;
  }

  private dropTask(taskId: string) {
    this.store.tasks.delete(taskId);
    this.store.subtasks.delete(taskId);
    for (const [parent, list] of this.store.subtasks) if (list.some((t) => t.id === taskId)) this.store.subtasks.set(parent, list.filter((t) => t.id !== taskId));
    this.store.changed();
    return null;
  }

  // Sends a write at once when no write `waits` says comes first. Otherwise,
  // or when the server cannot be reached or a task's notes changed at every
  // try, `queue` puts it in an outbox and answers with the row as this device
  // has it; `queue` answering undefined means the device can't tell what the
  // write would do, so it fails as it would have online.
  private async sendOrQueue<T>(waits: boolean, send: () => Promise<T>, queue: () => T | undefined): Promise<T> {
    let failure: unknown = new ApiError(0, UNREACHABLE);
    if (!this.store.offline && !waits) {
      try {
        return await send();
      } catch (e) {
        if (!(e instanceof ApiError && (e.status === 0 || (e.status === 409 && e.data?.task)))) throw e;
        failure = e;
      }
    }
    const row = queue();
    if (row === undefined) throw failure;
    return row;
  }

  // Task writes go with the extension's own session, which the server lets
  // delete only the tasks it made, so queued ones wait in the record outbox
  // (under TASKS) in order with its record writes. `local` is the task as
  // the write leaves it, null once deleted, or undefined when this device
  // doesn't hold it or, for a delete, can't show the extension made it.
  private writeTask(ext: Running, write: ExtensionRecordWrite, local: () => Task | null | undefined): Promise<Task | null> {
    return this.sendOrQueue<Task | null>(this.store.extensionWrites(write.ext).length > 0, async () => {
      const task = await this.sendRecordWrite(ext, write) as unknown as Task | null;
      return task ? this.adoptTask(task) : this.dropTask(write.record);
    }, () => {
      const task = local();
      if (task === undefined) return undefined;
      this.store.queueExtensionWrite(write);
      return task ? this.adoptTask(task) : this.dropTask(write.record);
    });
  }

  // Note writes queue in the store's own page outbox, so a body edited
  // meanwhile on another device or here merges line by line on the way, and
  // an encrypted note is sealed as the app's own edits are.
  private async writeNote(ext: Running, send: () => Promise<Page>, queue: () => Page | Promise<Page> | undefined): Promise<Page> {
    return await this.sendOrQueue<Page | Promise<Page>>(this.store.extensionWrites(ext.manifest.id).length > 0, async () => {
      const page = await send();
      this.store.pages.set(page.id, page);
      this.store.changed();
      return page;
    }, queue);
  }

  // Record writes ---------------------------------------------------------------

  // Ids in an extension's collection with a write still queued.
  private recordsWaiting(ext: string, collection: string) {
    return new Set(this.store.extensionWrites(ext, collection).map((w) => w.record));
  }

  // Collections a list was read from the server for in this session, and
  // the whole-collection lists running behind the device's copy.
  private listsRead = new Set<string>();
  private copyRefreshes = new Map<string, { version: number }>();
  private copyListKey(extId: string, collection: string) { return `${this.store.server}|${this.store.accountId}|${extId}/${collection}`; }
  private listRead(extId: string, collection: string) { this.listsRead.add(this.copyListKey(extId, collection)); }

  // True when the copy answers this list. Until a list from the server has
  // been read in this session, a copy holding the whole collection answers
  // a tab's render at once, and one list of the whole collection runs
  // behind it; tabs render again only when that list changed the copy.
  // Behind a copy that holds only part, such as one only ever listed with a
  // filter, that list fills it for the next start. Later lists, and those
  // from commands and actions, which may write from what they read, go to
  // the server first.
  private async listsBehindCopy(ext: Running, collection: string, keys: CollectionKeys | null) {
    if (!ext.viewsRendering || ext.commandsRunning) return false;
    const extId = ext.manifest.id;
    const key = this.copyListKey(extId, collection);
    if (this.listsRead.has(key)) return false;
    const whole = await this.records.whole(extId, collection);
    // Another list may have finished while the copy loaded.
    if (this.listsRead.has(key)) return false;
    // Records synced since that list was sent need another.
    const running = this.copyRefreshes.get(key);
    if (running && running.version === this.store.extensionRecordsVersion) return whole;
    const mine = { version: this.store.extensionRecordsVersion };
    this.copyRefreshes.set(key, mine);
    const sent = this.records.now();
    const generation = this.store.generation;
    const ours = () => this.copyRefreshes.get(key) === mine && !this.store.stale(generation);
    const done = (read: boolean, reread: boolean) => {
      this.copyRefreshes.delete(key);
      if (read) this.listsRead.add(key);
      if (reread && whole) { this.store.extensionRecordsVersion++; this.changed(); }
    };
    void (async () => {
      const rows = keys ? await keys.readAll(ext.api, extId, collection) : await ext.api.get<StoredRecord[]>(recordsPath(ext, collection), {});
      if (!ours()) return;
      if (!Array.isArray(rows)) return done(false, false);
      // Rows this device wrote or read since the list was sent keep that version.
      const kept = new Set([...this.recordsWaiting(extId, collection), ...this.records.touchedSince(extId, collection, sent)]);
      const changed = await this.records.took(extId, collection, rows, !!keys || rows.length < LIST_LIMIT, kept);
      if (ours()) done(true, changed);
    })().catch((e) => {
      // Any failure but no connection reaches the extension from its next list.
      if (ours()) done(!(e instanceof ApiError && e.unreachable), !(e instanceof ApiError && e.unreachable));
    });
    return whole;
  }

  // One record with its links as they are stored where it is encrypted.
  private async stored(ext: Running, name: unknown, recordId: string): Promise<StoredRecord> {
    const row = await this.rowOf(ext, name, recordId);
    const keys = await this.collectionKeys(ext, name) ?? (row.ciphertext != null ? await this.sealedKeys(ext, name) : null);
    return keys ? keys.open(row) : row;
  }

  // Sends a record write at once when none of the extension's is queued
  // before it, so the server's refusal reaches the extension as before.
  // Otherwise, or when there is no connection to the server, the write queues in the
  // store's outbox and answers with the record as this device now has it.
  private async writeRecord(ext: Running, write: ExtensionRecordWrite, local: () => Promise<StoredRecord | null> | StoredRecord | null): Promise<StoredRecord | null> {
    const { ext: extId, collection, record } = write;
    if (!this.store.offline && !this.store.extensionWrites(extId).length) {
      try {
        const row = await this.sendRecordWrite(ext, write);
        if (write.op === "delete") await this.records.remove(extId, collection, record);
        else if (row) await this.records.put(extId, collection, { ...row, extension_id: extId, collection });
        return row;
      } catch (e) {
        if (write.op === "update" && e instanceof ApiError && e.status === 404) await this.records.remove(extId, collection, record);
        if (e instanceof ApiError && e.data?.merged_into) throw new Error(MERGED);
        // A server that answered with an error still tells the extension.
        if (!(e instanceof ApiError && e.status === 0)) throw e;
      }
    }
    const row = await local();
    this.store.queueExtensionWrite(write);
    if (write.op === "delete") await this.records.remove(extId, collection, record);
    else if (row) await this.records.put(extId, collection, row);
    return row;
  }

  // `queued`: the write waited in the outbox, so an update to an encrypted
  // record or of a task's notes was made on a copy the server may have
  // changed since.
  private async sendRecordWrite(ext: Running, write: ExtensionRecordWrite, queued = false) {
    const path = write.collection === TASKS ? "/tasks" : `/extensions/${write.ext}/records/${write.collection}`;
    if (write.op === "create") {
      const made: StoredRecord & { merged?: number } = write.body?.fields ? await this.sendSealedCreate(ext, write, path)
        : await ext.api.post<StoredRecord>(path, ext.own ? { ...write.body, ...this.keptOf(write.record) } : write.body);
      if (mergedGone.has(write.record)) await (await import("../deleted_merges")).afterUndo(this.store, write.record, made.merged);
      return made;
    }
    if (write.op === "update") {
      try {
        if (write.base_notes != null) {
          // The app's session reads it: the extension may only have write:tasks.
          const current = queued ? await this.store.api.task(write.record) : undefined;
          return await this.store.sendNotes(ext.api, write.record, write, write.body!, current) as unknown as StoredRecord;
        }
        return await (write.changes ? this.sendSealedUpdate(ext, write, queued) : ext.api.patch<StoredRecord>(`${path}/${write.record}`, write.body));
      } catch (e) {
        throw e instanceof ApiError && e.status === 404 ? deleted(write.collection, e.data) : e;
      }
    }
    const files = mergedPairs().some(([, into]) => into === write.record) ? await (await import("../deleted_merges")).beforeDelete(this.store, ext.api, write) : "";
    const answer = await ext.api.delete<{ kept?: unknown } | null>(`${path}/${write.record}${files}`);
    if (ext.own && typeof answer?.kept === "string") this.keepDeleted(write.record, { kept: answer.kept });
    return null;
  }

  // What a deleted record of an own collection held of removed fields, for the
  // Undo that makes it again: `kept` as the server gave it, which only the
  // server reads, or for an encrypted one the values, as its key can be gone
  // by then. In memory, and `kept` in the outbox while the Undo waits there.
  private deletedRows = new Map<string, { kept: string } | { hidden: Record<string, unknown> }>();

  private keepDeleted(record: string, was: { kept: string } | { hidden: Record<string, unknown> }) {
    this.deletedRows.delete(record);
    this.deletedRows.set(record, was);
    if (this.deletedRows.size > DELETED_KEPT) this.deletedRows.delete(this.deletedRows.keys().next().value!);
  }

  private keptOf(record: string) {
    const was = this.deletedRows.get(record);
    return was && "kept" in was ? { kept: was.kept } : {};
  }

  private hiddenOf(record: string) {
    const was = this.deletedRows.get(record);
    return was && "hidden" in was ? was.hidden : {};
  }

  // An encrypted record is replaced whole, and the server refuses the
  // replacement once the record changed after the copy it was merged on.
  // The write's own fields are then merged into the server's copy and sent
  // again, so another device's change to other fields stays.
  private async sendSealedUpdate(ext: Running, write: ExtensionRecordWrite, merge: boolean) {
    const path = `/extensions/${write.ext}/records/${write.collection}/${write.record}`;
    let body = write.body;
    for (let attempt = 0; ; attempt++) {
      if (merge) body = await this.mergeSealedUpdate(ext, write, path);
      try {
        return await ext.api.patch<StoredRecord>(path, body);
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 409) || e.data?.merged_into || attempt >= 2) throw e;
        if (e.data?.fields_changed) await this.readOwn();
        merge = true;
      }
    }
  }

  // A new record of an own collection, made again for the fields that the
  // collection has now when they changed since.
  private async sendSealedCreate(ext: Running, write: ExtensionRecordWrite, path: string) {
    let body = write.body!;
    for (let attempt = 0; ; attempt++) {
      try {
        return await ext.api.post<StoredRecord>(path, body);
      } catch (e) {
        if (!(e instanceof ApiError && e.data?.fields_changed) || attempt >= 2) throw e;
        await this.readOwn();
        const keys = keysFor(this.store);
        const made = await keys.open({ id: write.record, extension_id: write.ext, collection: write.collection, ...write.body } as StoredRecord);
        const fields = this.fieldsOf(write.ext);
        // What it holds of fields removed before is no newer value.
        const known = write.body!.fields as string[];
        const [sent, hidden] = [true, false].map((is) => Object.fromEntries(Object.entries(made.data ?? {}).filter(([field]) => known.includes(field) === is)));
        body = { ...write.body, ...await keys.seal(write.ext, write.collection, write.record, await this.merged(ext, { id: write.record, data: hidden! }, sent!)), ...fields };
      }
    }
  }

  private async mergeSealedUpdate(ext: Running, write: ExtensionRecordWrite, path: string) {
    const keys = keysFor(this.store);
    const at = { extension_id: write.ext, collection: write.collection };
    const row = await ext.api.get<StoredRecord>(path);
    const current = await keys.open({ ...row, ...at });
    const own = await keys.open({ ...row, ...at, ...write.changes });
    const fields = this.fieldsOf(write.ext);
    const merged = await this.merged(ext, current, own.data ?? {});
    const { ciphertext, key_version } = await keys.seal(write.ext, write.collection, write.record, merged);
    const tags = (write.body as { tags?: string[] } | undefined)?.tags;
    return { ciphertext, key_version, ...(tags && { tags }), ...fields, base_updated_at: row.updated_at };
  }

  // Extensions whose session the server stopped taking: their queued writes
  // wait until they start again.
  private sendBlocked = new Set<string>();

  // Sends the writes the store's outbox kept for extensions.
  private recordSender(): ExtensionRecordSender {
    return {
      // The server refuses a write to an own collection that was deleted, so it doesn't wait for ever.
      ready: (ext) => (this.running.has(ext) || (isOwn(ext) && this.loaded && this.ownRead)) && !this.sendBlocked.has(ext),
      send: async (write) => {
        const ext = this.running.get(write.ext);
        if (!ext && isOwn(write.ext) && this.ownRead) throw deleted(write.collection);
        if (!ext) throw new ExtensionNotReady();
        let row: StoredRecord | null;
        try {
          row = await this.sendRecordWrite(ext, write, true);
        } catch (e) {
          if (e instanceof ApiError && e.unauthenticated) {
            this.sendBlocked.add(write.ext);
            throw new ExtensionNotReady();
          }
          // A create whose answer was lost, or a delete of a record gone already.
          if (e instanceof ApiError && ((write.op === "create" && e.status === 409 && !e.data?.fields_changed) || (write.op === "delete" && e.status === 404))) return;
          throw e;
        }
        // The server's version, unless a later write to the record still waits.
        const later = this.store.extensionWrites(write.ext, write.collection).some((w) => w !== write && w.record === write.record);
        if (!row || later) return;
        if (write.collection === TASKS) this.adoptTask(row as unknown as Task);
        else await this.records.put(write.ext, write.collection, { ...row, extension_id: write.ext, collection: write.collection });
      },
      refused: (write) => {
        // The task goes back to the server's version, or goes.
        if (write.collection === TASKS) {
          this.running.get(write.ext)?.tasksRead.delete(write.record);
          if (write.op === "create") this.dropTask(write.record);
          else void this.store.api.task(write.record).then(({ subtasks: _, ...task }) => this.adoptTask(task), (e) => {
            if (e instanceof ApiError && e.status === 404) this.dropTask(write.record);
          });
          return;
        }
        void this.records.forget(write.ext, write.collection, write.record).then(() => {
          this.store.extensionRecordsVersion++;
          this.store.changed();
        });
      }
    };
  }

  // Calendar events --------------------------------------------------------------

  // Each extension's events as this device last read or wrote them. Kept in
  // memory only: an encrypted calendar's text must not be stored plain.
  private eventCopies = new Map<string, { full: boolean; listed: Set<string>; rows: Map<string, CalendarEvent> }>();

  private eventCopy(ext: string) {
    const key = `${this.store.server}|${this.store.accountId}|${ext}`;
    let copy = this.eventCopies.get(key);
    if (!copy) this.eventCopies.set(key, (copy = { full: false, listed: new Set(), rows: new Map() }));
    return copy;
  }

  // Ids of events with a write still in the store's outbox.
  private eventsWaiting() {
    return new Set(this.store.outbox.flatMap((e) => (e.kind.startsWith("event.") && "id" in e ? [String(e.id)] : [])));
  }

  // A list the server answered, of one record's events or of all of them.
  // Events with a queued write keep this device's version.
  private tookEvents(ext: string, rows: CalendarEvent[], record: string | null) {
    const copy = this.eventCopy(ext);
    const waiting = this.eventsWaiting();
    const full = record == null && rows.length < EVENT_LIST_LIMIT;
    if (record != null || full) {
      for (const [eventId, e] of copy.rows) if (!waiting.has(eventId) && (record == null || ofRecord(e, record))) copy.rows.delete(eventId);
    }
    for (const e of rows) if (!waiting.has(e.id)) copy.rows.set(e.id, e);
    if (record != null) copy.listed.add(record);
    copy.full ||= full;
  }

  // Waits behind any event write already queued.
  private writeEvent<T>(send: () => Promise<T>, queue: () => T): Promise<T> {
    return this.sendOrQueue(this.eventsWaiting().size > 0, send, queue);
  }

  // One of the extension's own events, from this device's copy when the
  // server cannot say.
  private async ownEvent(ext: Running, eventId: unknown) {
    const wanted = str(eventId, "id");
    const known = this.eventCopy(ext.manifest.id).rows.get(wanted);
    if (known && this.eventsWaiting().has(wanted)) return known;
    let event: CalendarEvent | undefined;
    try {
      // By id, since the list of all of an extension's events stops at 200.
      event = (await this.store.api.extensionEvents(ext.manifest.id, { id: wanted })).find((e) => e.id === wanted);
    } catch (e) {
      if (known && e instanceof ApiError && e.unreachable) return known;
      throw e;
    }
    if (!event) throw new Error(`${ext.manifest.name} has no event ${JSON.stringify(eventId)}`);
    return event;
  }

  // One record as the server has it, or this device while a write to it waits or
  // the server can't be reached: a sealed one stays sealed.
  private async rowOf(ext: Running, name: unknown, recordId: string): Promise<StoredRecord> {
    const extId = ext.manifest.id;
    const collection = String(name);
    const wanted = id(recordId);
    const path = `${recordsPath(ext, name)}/${wanted}`;
    let row: StoredRecord | null;
    if (this.recordsWaiting(extId, collection).has(wanted)) row = await this.records.row(extId, collection, wanted);
    else {
      try {
        row = await ext.api.get<StoredRecord>(path);
        if (row) await this.records.put(extId, collection, row);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) {
          await this.records.remove(extId, collection, wanted);
          throw new ApiError(404, "not found");
        }
        row = e instanceof ApiError && e.unreachable ? await this.records.row(extId, collection, wanted) : null;
        if (!row) throw e;
      }
    }
    if (!row) throw new Error("not found");
    return row;
  }

  // The device's keys when collection `name` is end-to-end encrypted. When
  // the list cannot load, the plain path runs; the server refuses plain
  // data for an encrypted collection, so nothing leaks that way.
  private async collectionKeys(ext: Running, name: unknown) {
    const keys = keysFor(this.store);
    const own = this.ownCollection(ext.manifest.id);
    try { await keys.ready(); } catch (e) {
      if (own?.key_version != null) throw e;
      return null;
    }
    // The server can have said so before the keys were loaded for it: nothing
    // readable is sent meanwhile.
    if (own?.key_version == null && !keys.encrypted(ext.manifest.id, String(name))) return null;
    if (own && !keys.holds(own.id, OWN_RECORDS)) await this.needOwnKey(own, keys);
    return keys;
  }

  // For rows that came back sealed on the plain path: another device turned
  // encryption on since the list loaded, or loading the keys failed. Throws
  // the loading error rather than handing the extension empty records.
  private async sealedKeys(ext: Running, name: unknown) {
    const keys = keysFor(this.store);
    await keys.ready(true);
    if (!keys.encrypted(ext.manifest.id, String(name))) throw new Error(`${ext.manifest.id}'s ${String(name)} are encrypted, but the server did not say so`);
    return keys;
  }

  // An assistant change that adds a record to an end-to-end encrypted
  // collection, sealed here under an id this device picks; null for any other
  // change. The keys are loaded again first, so a key another device moved to
  // is used rather than failing the change on the server. Only the fields the
  // collection declares are sealed: the server drops any others before it
  // checks the proposal against the schema. `earlier`: records sealed for
  // the same bulk accept, which are not stored yet.
  // An update, which only a workflow run on a device proposes, is merged
  // here into the record as it is now, as the server merges a plain one, and
  // sealed under its id; the server refuses it when the record changed since.
  // `readAt`: for a device run's update, the record's updated_at as the
  // device sent it, which it must still have.
  async sealProposedRecord(tool: string, args: Record<string, unknown>, earlier: ProposedRecord[] = [], readAt?: string) {
    const found = this.writes(tool);
    if (!found) return null;
    const { manifest, collection, action } = found;
    const keys = keysFor(this.store);
    await keys.ready(true);
    if (!keys.encrypted(manifest.id, collection)) return null;
    const ext = this.running.get(manifest.id);
    if (!ext) throw new Error(`Turn on ${manifest.name} to accept this. Its records are end-to-end encrypted, and the running extension encrypts them.`);
    const declared = (manifest.collections[collection]?.schema as { properties?: Record<string, unknown> } | null)?.properties ?? {};
    const values = Object.fromEntries(Object.entries(args).filter(([key]) => key !== "id" && key !== "tags" && (Object.hasOwn(declared, key) || !!ext.own && Object.hasOwn(ext.own.removed, key))));
    if (action === "update") {
      const row = await this.stored(ext, collection, String(args.id));
      if (readAt && !sameInstant(readAt, row.updated_at)) throw new ApiError(409, RECORD_READ_STALE, { read_stale: true });
      const merged = await this.merged(ext, row, values);
      return { ...(await keys.seal(manifest.id, collection, row.id, merged)), base_updated_at: row.updated_at };
    }
    const record = await keys.seal(manifest.id, collection, crypto.randomUUID(), ext.own ? await this.merged(ext, { id: "" }, values) : values);
    earlier.push({ extension: manifest.id, collection, values });
    return record;
  }

  // Whether `sealProposedRecord` encrypts for `tool`, by what this device
  // knows now. True while it doesn't know.
  sealsProposed(tool: string) {
    const found = this.writes(tool);
    const keys = keysFor(this.store);
    return !!found && (keys.stateUnknown || keys.encrypted(found.manifest.id, found.collection));
  }

  private writes(tool: string) {
    return [...this.installed.values(), ...[...this.running.values()].filter((ext) => ext.own)].flatMap(({ manifest }) =>
      manifest.tools
        .filter((t) => (t.action === "create" || t.action === "update") && `${manifest.id.replace(/-/g, "_")}_${t.name}` === tool)
        .map((t) => ({ manifest, collection: t.collection, action: t.action })))[0];
  }

  // People's people as a device workflow run is sent them, decrypted here:
  // each one's id, name, `close` and updated_at. Null unless People runs here
  // and its people are end-to-end encrypted, which is when the server cannot
  // read them.
  async sealedPeople() {
    const ext = this.running.get("people");
    const keys = ext && await this.collectionKeys(ext, "people");
    if (!ext || !keys) return null;
    const rows = await keys.openAll(await keys.readAll(ext.api, "people", "people"));
    return rows.map((row) => {
      const { name, close } = row.data ?? {};
      return {
        id: row.id,
        name: typeof name === "string" ? name : "",
        close: close && typeof close === "object" && !Array.isArray(close) ? close as Record<string, unknown> : null,
        updated_at: row.updated_at
      };
    });
  }

  // An extension collection's records as a device workflow run is sent them,
  // decrypted here. Null unless the extension runs here and the collection is
  // end-to-end encrypted, which is when the server cannot read them.
  async sealedRecords(extension: string, collection: string) {
    const rows = await this.openedRecords(extension, collection);
    return rows && rows.map((row) => ({ id: row.id, data: (row.data ?? {}) as Record<string, unknown>, updated_at: row.updated_at }));
  }

  // The same records whole.
  async openedRecords(extension: string, collection: string): Promise<StoredRecord[] | null> {
    const ext = this.running.get(extension);
    const keys = ext && await this.collectionKeys(ext, collection);
    if (!ext || !keys) return null;
    return followLinks((await keys.openAll(await keys.readAll(ext.api, extension, collection)) as StoredRecord[]).map((row) => shownRecord(ext, row)));
  }

  // Storage helpers ----------------------------------------------------------

  private list(key: string): string[] {
    try { const v = JSON.parse(this.store.read(key) || "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; }
  }
  private setList(key: string, ids: string[]) { this.store.write(key, ids.length ? JSON.stringify(ids) : null); }

  changed() {
    this.dispatchEvent(new Event("change"));
    this.store.changed();
  }
}

// The "System" folder being made, so two calls at once make one.
const systemFolderMaking = new WeakMap<Store, Promise<string>>();

// Stores with a render queued for note bodies that `notes.get` fetched.
const bodiesArriving = new WeakSet<Store>();
const BODIES_SETTLE = 50;

// A task that a write returned. An extension that read the task before may
// still write from that older text, so only a first copy is remembered.
function firstCopy<T extends Task | null>(ext: Running, task: T): T {
  if (task && !ext.tasksRead.has(task.id)) ext.tasksRead.set(task.id, task);
  return task;
}

// The server's words for a change to a hidden record name the kept one by its id.
const MERGED = "Not saved: this was merged into another record. Change that one instead.";
const ofRecord = (e: CalendarEvent, record: string) => kept(e.record_id ?? "") === record;

// Records read here, with each link to a hidden record made one to the kept
// record, as the server does in what it can read.
async function followLinks<T extends Pick<StoredRecord, "id" | "data"> & { stored?: unknown }>(rows: T[]): Promise<T[]> {
  return mergedPairs().length || rows.some((r) => r.stored) ? (await import("../merges")).readFollowed(rows as (T & { stored?: Record<string, unknown> })[]) : rows;
}

// What an extension saves of a record, with the links to hidden records that it
// read as they are stored.
const asStored = async (recordId: string, data: Record<string, unknown>, made = false) => (hiddenLinks.has(recordId) ? (await import("../deleted_merges")).asStored(recordId, data, made) : data);

// The data of the sealed record `row` with `changes`, of which a null one
// goes, or as `own` has settled both for an own collection. A link they leave
// alone stays as it is stored.
async function withChanges(row: Pick<StoredRecord, "id" | "data">, changes: Record<string, unknown>, own?: Record<string, unknown>) {
  const data = own ?? Object.fromEntries(Object.entries({ ...row.data, ...changes }).filter(([, v]) => v != null));
  return mergedPairs().length ? (await import("../merges")).unfollowed(row.id, row.data, data) : data;
}

// One handler per method in spec.json; `this` is the host. The check after
// the table fails the build's tests when the spec names a method with none.
const HANDLERS: Record<string, Handler> = {
  // An extension may make the note it finds missing.
  async "notes.list"(_ext, [options]) {
    const kind = options == null ? "page" : obj(options, "options").kind ?? "page";
    if (kind !== "page" && kind !== "canvas") throw new Error('kind must be "page" or "canvas"');
    await this.store.allNotes();
    if (kind === "page") return this.store.pageList.map(withoutBody);
    return [...this.store.pages.values()]
      .filter((p) => p.kind === "canvas" && !p.archived_at)
      .sort((a, b) => Date.parse(b.updated_at ?? "") - Date.parse(a.updated_at ?? ""))
      .map(withoutBody);
  },
  async "notes.get"(ext, [pageId]) {
    const known = this.store.pages.get(id(pageId))?.body != null;
    const page = await this.fetchPage(ext, id(pageId));
    // A view drawn before this body arrived renders again with it, once for
    // the bodies that arrive together. Reads from commands and actions, such
    // as a count over every note, do not. Deferred so the answer reaches the
    // extension before the render asks for it.
    if (!known && page.body != null && ext.views.size && !ext.commandsRunning && !bodiesArriving.has(this.store)) {
      bodiesArriving.add(this.store);
      setTimeout(() => { bodiesArriving.delete(this.store); this.store.extensionRecordsVersion++; this.changed(); }, BODIES_SETTLE);
    }
    return page;
  },
  async "notes.words"(ext, [pageId]) { return wordCount((await this.fetchPage(ext, id(pageId))).body ?? ""); },
  async "notes.search"(_ext, [query]) {
    await this.store.allNotes();
    return this.store.localSearch(str(query, "query")).pages.map(withoutBody);
  },
  async "notes.mentioning"(ext, [recordId]) { return (await this.mentioning(ext.manifest.id, id(recordId))).map(withoutBody); },
  async "notes.create"(ext, [attrs]) {
    const a = pick(attrs, ["title", "body", "parent_id", "kind"], "note");
    if (a.kind != null && a.kind !== "page" && a.kind !== "canvas") throw new Error('kind must be "page" or "canvas"');
    const kind = a.kind === "canvas" ? "canvas" : "page";
    const parent = a.parent_id == null ? null : folderId(this.store, a.parent_id);
    const title = str(a.title, "title");
    const body = typeof a.body === "string" ? a.body : "";
    // Picked here, so the id the extension keeps is the note's for good.
    const pageId = crypto.randomUUID();
    return this.writeNote(ext, () => ext.api.createPage(title, body, parent, kind, pageId), () => this.store.createPage(title, body, parent, kind, pageId));
  },
  async "notes.systemFolder"(ext) {
    await this.store.allNotes();
    const known = this.store.systemFolder();
    if (known) return known.id;
    const store = this.store;
    let making = systemFolderMaking.get(store);
    if (!making) {
      const pageId = crypto.randomUUID();
      const made: Promise<Page> = this.writeNote(ext, () => ext.api.createPage(SYSTEM_FOLDER, "", null, "folder", pageId), () => store.createPage(SYSTEM_FOLDER, "", null, "folder", pageId));
      making = made.then((folder) => folder.id).finally(() => systemFolderMaking.delete(store));
      systemFolderMaking.set(store, making);
    }
    return making;
  },
  async "notes.update"(ext, [pageId, attrs]) {
    const a = pick(attrs, ["title", "body", "tag_names", "parent_id"], "changes");
    if (a.parent_id != null) a.parent_id = folderId(this.store, a.parent_id);
    const wanted = id(pageId);
    // Offline, only a note this device holds, so the change merges with its body.
    return this.writeNote(ext, () => ext.api.updatePage(wanted, a), () => (this.store.pages.has(wanted) ? this.store.updatePage(wanted, a as Partial<Page>) : undefined));
  },
  // Through the app's own archive, so the note goes to Archived and the
  // app's Undo restores it. A person's action only, never a background
  // pass, and never a folder or a published note.
  async "notes.archive"(ext, [pageId]) {
    if (!ext.commandsRunning) throw new Error("notes.archive only works while one of the extension's commands or a view's action runs");
    const wanted = id(pageId);
    const page = this.store.pages.get(wanted) ?? await this.fetchPage(ext, wanted);
    if (!isNoteOrCanvas(page)) throw new Error("only a note or a canvas can be archived");
    if (page.archived_at) return withoutBody(page);
    if (page.publication?.live) throw new Error("a published note is archived by the person, who confirms taking it offline");
    const archived = await this.store.archivePage(wanted);
    const title = noteTitle(page);
    undoNote(`Archived ${title}`, () => this.store.restorePage(wanted), () => this.store.archivePage(wanted));
    return withoutBody(archived ?? page);
  },
  "tasks.list"(ext) {
    ext.tasksRead = new Map(this.store.tasks);
    const tasks = [...this.store.tasks.values()];
    return [...tasks.filter((t) => !isClosed(t)), ...tasks.filter(isClosed)];
  },
  "tasks.get"(ext, [taskId]) {
    const task = this.store.tasks.get(id(taskId));
    if (!task) throw new Error("no such task");
    ext.tasksRead.set(task.id, task);
    return task;
  },
  async "tasks.create"(ext, [attrs]) {
    const { subtasks: titles, ...a } = taskAttrs(ext, pick(attrs, [...TASK_FIELDS, "parent_id", "subtasks"], "task"));
    str(a.title, "title");
    const subtasks = newSubtasks(titles);
    if (subtasks.length && a.parent_id != null) throw new Error("a subtask can't have subtasks");
    if (a.parent_id != null) a.parent_id = this.store.serverId(id(a.parent_id));
    // Picked here, so a create sent twice makes one task.
    const taskId = crypto.randomUUID();
    const now = new Date().toISOString();
    const task = await this.writeTask(ext, { ext: ext.manifest.id, collection: TASKS, record: taskId, op: "create", body: { ...a, id: taskId, ...(subtasks.length && { subtasks }) } },
      () => {
        // The server puts it under the top task and refuses a parent it doesn't have.
        const parent = a.parent_id == null ? null : this.store.knownTask(a.parent_id);
        if (parent === undefined) return undefined;
        const made = { status: "inbox", position: 1e9, priority: 0, tags: [], created_at: now, updated_at: now, extension_id: ext.manifest.id };
        return {
          ...made, ...a, ...(parent && { parent_id: parent.parent_id ?? parent.id }), id: taskId,
          ...(subtasks.length && { subtasks_done: 0, subtasks_total: subtasks.length, subtasks: subtasks.map((s) => ({ ...made, ...s, parent_id: taskId })) })
        } as unknown as Task;
      });
    if (task) ext.tasksRead.set(task.id, task);
    // A new task has no subtasks but those added from now on.
    if (task && task.parent_id == null && !this.store.subtasks.has(task.id)) this.store.subtasks.set(task.id, []);
    return task;
  },
  async "tasks.update"(ext, [taskId, attrs]) {
    const a = taskAttrs(ext, pick(attrs, TASK_FIELDS, "changes"));
    const wanted = id(taskId);
    // Merging changes the notes in the body it is given.
    const write = (edit = {}) => this.writeTask(ext, { ext: ext.manifest.id, collection: TASKS, record: wanted, op: "update", body: { ...a }, ...edit }, () => {
      const known = this.store.tasks.get(wanted);
      return known && ({ ...known, ...a, id: wanted, updated_at: new Date().toISOString() } as Task);
    });
    const base = ext.tasksRead.get(wanted) ?? this.store.tasks.get(wanted);
    const notes = a.notes as string | null | undefined;
    if (notes === undefined || !base) return firstCopy(ext, await write());
    // Its next change may be made on these notes, before the answer or after
    // it, without the lines they were merged with. The copy keeps the older
    // updated_at, so that change is merged too.
    const copy: Task = { ...base, notes: notes ?? "" };
    ext.tasksRead.set(wanted, copy);
    const before = ext.notesSending.get(wanted);
    let settle!: (saved: Task) => void;
    const sending = { copy, saved: new Promise<Task>((resolve) => { settle = resolve; }) };
    ext.notesSending.set(wanted, sending);
    const last = await before?.saved;
    const from = last && before!.copy === base ? last : base;
    // A refused change leaves the next one based on what it was made on.
    let saved = from;
    try {
      const task = await write({ base_notes: from.notes ?? "", base_updated_at: from.updated_at });
      if (task) saved = (task.notes ?? "") === copy.notes ? task : copy;
      return task;
    } finally {
      if (ext.tasksRead.get(wanted) === copy) ext.tasksRead.set(wanted, saved);
      if (ext.notesSending.get(wanted) === sending) ext.notesSending.delete(wanted);
      settle(saved);
    }
  },
  async "tasks.complete"(ext, [taskId]) { return firstCopy(ext, this.adoptTask(await ext.api.completeTask(id(taskId)))); },
  async "tasks.reopen"(ext, [taskId]) { return firstCopy(ext, this.adoptTask(await ext.api.reopenTask(id(taskId)))); },
  // Through the extension's own token, which the server lets delete only the
  // tasks that token made; offline, only one this device knows it made.
  async "tasks.delete"(ext, [taskId]) {
    const wanted = id(taskId);
    await this.writeTask(ext, { ext: ext.manifest.id, collection: TASKS, record: wanted, op: "delete" },
      () => (this.store.tasks.get(wanted)?.extension_id === ext.manifest.id ? null : undefined)).catch((e: unknown) => {
      throw e instanceof ApiError && e.status === 404 ? new Error(`${ext.manifest.name} has no task ${JSON.stringify(wanted)}`) : e;
    });
  },
  // Calendar events go through the app's own session, which seals their
  // text when the workspace encrypts its calendar, naming the extension so
  // Activity credits it; the host keeps each extension to its own events.
  // While the server cannot be reached, writes
  // queue in the outbox, and a list is answered only for what this device
  // has read, so an extension never takes "none" for an event it can't see.
  async "calendar.list"(ext, [options]) {
    const o = options == null ? {} : obj(options, "options");
    const record = o.record_id == null ? null : kept(id(o.record_id));
    const extId = ext.manifest.id;
    const copy = this.eventCopy(extId);
    const fromCopy = () => [...copy.rows.values()].filter((e) => record == null || ofRecord(e, record));
    let rows: CalendarEvent[];
    try {
      rows = await this.store.api.extensionEvents(extId, record == null ? {} : { record_id: record });
    } catch (e) {
      if (!(e instanceof ApiError && e.unreachable) || !(copy.full || (record != null && copy.listed.has(record)))) throw e;
      return fromCopy();
    }
    this.tookEvents(extId, rows, record);
    if (rows.some((e) => "stored" in e)) await followLinks(rows.map((e) => ({ id: e.id, data: { record_id: e.record_id }, stored: (e as { stored?: unknown }).stored })));
    const waiting = this.eventsWaiting();
    return [...copy.rows.keys()].some((eventId) => waiting.has(eventId)) ? fromCopy() : rows;
  },
  async "calendar.create"(ext, [attrs]) {
    const a = await eventAttrs(attrs);
    str(a.title, "title");
    // An event with an id is a deleted one that Undo makes again.
    const was = (attrs as { id?: unknown }).id;
    if (typeof was === "string" && hiddenLinks.has(was)) Object.assign(a, await asStored(was, { record_id: a.record_id }, true));
    const body = { location: "", meeting_url: "", description: "", ...a, extension_id: ext.manifest.id };
    const rows = this.eventCopy(ext.manifest.id).rows;
    // Picked here, so a create sent twice makes one event.
    const eventId = crypto.randomUUID();
    const made = await this.writeEvent(() => this.store.api.forExtension(ext.manifest.id).createEvent(body, eventId), () => {
      this.store.createEvent(body, eventId);
      return { source: "aquamarine", ...body, id: eventId } as CalendarEvent;
    });
    rows.set(made.id, made);
    return made;
  },
  async "calendar.update"(ext, [eventId, attrs]) {
    const current = await this.ownEvent(ext, eventId);
    const a = await eventAttrs(attrs);
    if (hiddenLinks.has(current.id)) Object.assign(a, await asStored(current.id, a as Record<string, unknown>));
    const text = ["title", "location", "meeting_url", "description"].some((f) => f in a)
      ? { title: current.title, location: current.location ?? "", meeting_url: current.meeting_url ?? "", description: current.description ?? "", record_refs: current.record_refs ?? [] }
      : {};
    const changes = { ...text, ...a };
    const event = await this.writeEvent(() => this.store.api.forExtension(ext.manifest.id).updateEvent(current.id, changes), () => {
      this.store.updateEvent(current.id, changes);
      return { ...current, ...changes } as CalendarEvent;
    });
    this.eventCopy(ext.manifest.id).rows.set(event.id, event);
    return event;
  },
  async "calendar.delete"(ext, [eventId]) {
    const current = await this.ownEvent(ext, eventId);
    await this.writeEvent(async () => { await this.store.api.forExtension(ext.manifest.id).deleteEvent(current.id); return null; }, () => { this.store.deleteEvent(current.id); return null; });
    this.eventCopy(ext.manifest.id).rows.delete(current.id);
  },
  "routines.list"() { return this.store.routineList; },
  "routines.get"(_ext, [routineId]) {
    const routine = this.store.routines.get(id(routineId));
    if (!routine) throw new Error("no such routine");
    return routine;
  },
  async "routines.start"(ext, [routineId]) {
    const run = await ext.api.startRun(id(routineId));
    this.store.changed();
    return run;
  },
  "reports.time"(ext, [range]) {
    if (!ext.manifest.scopes.includes("read:tasks")) throw new ScopeError(ext.manifest.name, "read:tasks");
    const a = range == null ? {} : pick(range, ["from", "to"], "range");
    const day = (v: unknown, name: string) => {
      if (v == null) return undefined;
      if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`${name} must be a date such as 2027-03-01`);
      return v;
    };
    return ext.api.timeReport(day(a.from, "from"), day(a.to, "to"));
  },
  async "tags.list"() {
    const uses: TagUse[] = await this.store.api.tagUses();
    return uses.filter((t) => t.uses > 0).sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name)).map((t) => ({ name: t.name, count: t.uses }));
  },
  async "workspace.info"(ext) {
    const timezone = this.store.pref("timezone");
    const keys = keysFor(this.store);
    const known = await keys.ready().then(() => true, () => false);
    const encrypted = known ? Object.keys(ext.manifest.collections).filter((name) => keys.encrypted(ext.manifest.id, name)) : [];
    return { name: this.store.workspaceName, user: this.store.userName, timezone, currency: workspaceCurrency(timezone), ai_off: !this.store.aiEnabled, encrypted };
  },
  "workspace.layout"() { return this.store.preferences.layout ?? null; },
  "workspace.dateFormat"() { return this.store.pref("date_format") || "day_month"; },
  "workspace.solo"() { return this.store.alone(); },
  "workspace.view"() { return this.view?.() || NO_VIEW; },
  "workspace.open"(ext, [route]) {
    if (!ext.commandsRunning) throw new Error("workspace.open only works while one of the extension's commands runs");
    const r = str(route, "route");
    if (!ROUTE.test(r)) throw new Error("route must look like today or page/<id>");
    this.open?.(r);
  },
  // Any click in the app would do for the browser, so the extension must
  // also be running something the person started.
  async "clipboard.write"(ext, [text]) {
    if (!ext.commandsRunning || !activated()) throw new Error("clipboard.write only works right after a click, while one of the extension's commands or a view's action runs");
    await navigator.clipboard.writeText(str(text, "text"));
    notice({ text: "Copied" });
  },
  // The server refuses an extension's own token here, so these go with the
  // member's session, for a workflow the manifest declares.
  async "workflows.ensure"(ext, [key]) {
    if (!ext.commandsRunning) throw new Error("workflows.ensure only works while one of the extension's commands or a view's action runs");
    const declared = manifestWorkflow(ext, key);
    return workflowStatus(await this.store.api.ensureWorkflow(ext.manifest.id, declared.id, this.scopesOf(ext.manifest.id)), !this.store.aiEnabled);
  },
  async "workflows.status"(ext, [key]) {
    const found = await extensionWorkflow(this, ext, key);
    const aiOff = !this.store.aiEnabled;
    if (found) return workflowStatus(found, aiOff);
    return { set_up: false, ai_off: aiOff, enabled: false, runs_on: manifestWorkflow(ext, key).runs_on === "device" ? "device" : "server", due: false, last_run: null, waiting: 0 } satisfies ExtensionWorkflowStatus;
  },
  async "workflows.pause"(ext, [key]) {
    if (!ext.commandsRunning) throw new Error("workflows.pause only works while one of the extension's commands or a view's action runs");
    const found = await extensionWorkflow(this, ext, key);
    if (!found) throw new Error("the workflow is not set up: call workflows.ensure first");
    return workflowStatus(await this.store.api.updateWorkflow(found.id, { enabled: false }), !this.store.aiEnabled);
  },
  async "workflows.run"(ext, [key]) {
    if (!ext.commandsRunning) throw new Error("workflows.run only works while one of the extension's commands or a view's action runs");
    const found = await extensionWorkflow(this, ext, key);
    if (!found) throw new Error("the workflow is not set up: call workflows.ensure first");
    await startWorkflowRun(this.store, found);
  },
  async "workflows.open"(ext, [key]) {
    if (!ext.commandsRunning) throw new Error("workflows.open only works while one of the extension's commands or a view's action runs");
    const found = await extensionWorkflow(this, ext, key);
    if (!found) throw new Error("the workflow is not set up: call workflows.ensure first");
    this.open?.(`workflows?workflow=${found.id}`);
  },
  // Newest first: an earlier change to a note a later one edited again is
  // refused as edited since until the later one is undone. A change the
  // server refuses, such as one whose note was edited since, is reported,
  // not thrown.
  async "workflows.undoLast"(ext, [key]) {
    if (!ext.commandsRunning) throw new Error("workflows.undoLast only works while one of the extension's commands or a view's action runs");
    const found = await extensionWorkflow(this, ext, key);
    if (!found) throw new Error("the workflow is not set up: call workflows.ensure first");
    const result: UndoLastResult = { undone: 0, failed: [] };
    const last = found.last_run;
    if (!last) return result;
    const runs: AiRun[] = await this.store.api.workflowRuns(found.id);
    const run = runs.find((r) => r.id === last.id);
    const actions = (run?.actions ?? []).filter((a) => a.status === "applied" && a.undoable).reverse();
    const undone: AiAction[] = [];
    for (const action of actions) {
      try {
        undone.push(await this.store.api.undoAiAction(action.id));
        result.undone++;
      } catch (e) {
        if (!(e instanceof ApiError)) throw e;
        const noteId = typeof action.arguments?.id === "string" ? action.arguments.id : action.result?.id ?? null;
        const title = (noteId && this.store.pages.get(noteId)?.title) || action.summary;
        result.failed.push({ note_id: noteId, title, reason: e.message });
      }
    }
    noticePartly(undone);
    if (result.undone) void this.store.sync();
    return result;
  },
  async "settings.get"(ext) {
    const key = this.key("ext_settings", ext.manifest.id);
    const held = unstored.get(key);
    // Another window can have saved newer ones since.
    const kept = held && !(Number(this.store.read(settingsAt(key))) > held.at) ? held.text : this.store.read(key);
    const text = kept && await openText(this.store.accountId!, key, kept);
    try { return obj(JSON.parse(text || "{}"), "settings"); } catch { return {}; }
  },
  async "settings.set"(ext, [values]) {
    const json = JSON.stringify(obj(values, "settings"));
    if (json.length > SETTINGS_LIMIT) throw new Error(`settings are larger than ${SETTINGS_LIMIT / 1024} KB`);
    const key = this.key("ext_settings", ext.manifest.id);
    // An extension that reads notes may copy their text into its settings.
    const at = nextOrder(Number(this.store.read(settingsAt(key))) || 0);
    await keepText(this.store, this.store.accountId!, key, json, at, (kept) => {
      // Stored late, they don't replace another window's newer ones; as in storeDraft (reply_send.ts).
      if (Number(this.store.read(settingsAt(key))) > at) return;
      this.store.write(key, kept);
      // The settings are saved even when their order doesn't fit in storage.
      try { this.store.write(settingsAt(key), at); } catch { /* storage full */ }
    });
    return JSON.parse(json);
  },
  async "state.get"(ext) {
    await this.whenSynced();
    return this.readState(ext.manifest.id);
  },
  async "state.set"(ext, [values]) {
    const json = JSON.stringify(obj(values, "state"));
    if (new TextEncoder().encode(json).length > STATE_LIMIT) throw new Error(`state is larger than ${STATE_LIMIT / 1024} KB`);
    await this.whenSynced();
    await this.writeState(ext.manifest.id, JSON.parse(json));
    return JSON.parse(json);
  },
  // An end-to-end encrypted collection reaches the server as ciphertext:
  // this device decrypts what it reads, searches it here, and encrypts
  // what it writes.
  // Read as People, with a scope from the extension's scope option, which
  // `call` does not check.
  async "people.closeness"(ext) {
    const scopes = this.scopesOf(ext.manifest.id);
    if (!scopes.includes("read:extensions:people") && !scopes.includes("read:extensions")) throw new ScopeError(ext.manifest.name, "read:extensions:people");
    const people = this.running.get("people");
    if (!people) return [];
    const rows = await HANDLERS["records.list"].call(this, people, ["people", { limit: 500 }]) as StoredRecord[];
    return rows.flatMap((r) => {
      const d = r.data ?? {};
      const label = (d.close as { kind?: unknown } | undefined)?.kind;
      return typeof label === "string" && label.trim() && typeof d.name === "string" && !d.archived ? [{ id: r.id, name: d.name, label: label.trim() }] : [];
    }).sort((a, b) => a.name.localeCompare(b.name));
  },
  "people.propose"(ext, [text, options]) {
    if (!this.reachesPeople(ext.manifest.id, true)) throw new ScopeError(ext.manifest.name, "write:extensions:people");
    const o = obj(options, "options");
    const id = str(o.id, "id");
    if (ext.answering !== id) throw new Error("people.propose only works while that tray row answer runs");
    const answer = str(text, "text").trim().slice(0, 2000);
    const places = Array.isArray(o.places) ? o.places.filter((p: unknown): p is string => typeof p === "string").map((p) => p.slice(0, 200)).slice(0, 10) : [];
    if (!answer || !this.running.has("people")) return false;
    const day = this.store.today?.date ?? "";
    const question = ext.tray?.id === id ? ext.tray.text : "";
    this.changeProposals((p: PeopleProposal) => p.day !== day || (p.extensionId === ext.manifest.id && p.id === id), [{ extensionId: ext.manifest.id, id, question, text: answer, places, day }]);
    return true;
  },
  async "records.list"(ext, [name, options]) {
    const o = options == null ? {} : obj(options, "options");
    const path = recordsPath(ext, name);
    const found = (rows: StoredRecord[]) => (WHOLE in o ? rows.slice(narrow.offset) : search(rows, narrow));
    const tag = typeof o.tag === "string" && o.tag.trim() ? o.tag : undefined;
    const narrow = {
      query: typeof o.query === "string" ? o.query : undefined, filter: o.filter == null ? undefined : (await followLinks([{ id: "", data: obj(o.filter, "filter") }]))[0]!.data, tag,
      limit: typeof o.limit === "number" ? o.limit : undefined, offset: typeof o.offset === "number" ? o.offset : undefined
    };
    const opened = async (keys: CollectionKeys, rows: StoredRecord[]) => found(await followLinks((await keys.openAll(rows) as StoredRecord[]).map((r) => shownRecord(ext, r))));
    const onDevice = async (keys: CollectionKeys) => opened(keys, await keys.readAll(ext.api, ext.manifest.id, String(name)));
    const extId = ext.manifest.id;
    const collection = String(name);
    let keys = await this.collectionKeys(ext, name);
    // Answered from this device's copy while a write to the collection is
    // queued, so the view shows it, and while the server cannot be reached.
    const waiting = this.recordsWaiting(extId, collection);
    const fromCopy = async () => {
      const rows = (await this.records.rows(extId, collection)).filter((r: StoredRecord) => !isHidden(r.id)).map((r: StoredRecord) => ({ ...r, extension_id: extId, collection }));
      const sealed = rows.some((r: StoredRecord) => r.ciphertext != null);
      const opened: StoredRecord[] = sealed ? await (keys ?? await this.sealedKeys(ext, name)).openAll(rows) : rows;
      return found(await followLinks(opened.map((r) => shownRecord(ext, r))));
    };
    if (await this.listsBehindCopy(ext, collection, keys)) return fromCopy();
    try {
      // The words of a search may go to the server only once it is known that
      // it can read the collection. Until then this device's copy answers, or
      // the loading error does.
      const known = keysFor(this.store);
      if (!keys && (narrow.query || narrow.filter) && (known.stateUnknown || known.encrypted(extId, collection))) {
        await known.ready(true);
        if (known.encrypted(extId, collection)) keys = known;
      }
      if (keys) {
        const rows = await keys.readAll(ext.api, extId, collection);
        await this.records.took(extId, collection, rows, true, waiting);
        this.listRead(extId, collection);
        return waiting.size ? fromCopy() : opened(keys, rows);
      }
      const query: Record<string, string> = {};
      if (typeof o.query === "string" && o.query) query.query = o.query;
      if (o.filter != null) query.filter = JSON.stringify(obj(o.filter, "filter"));
      if (tag) query.tag = tag;
      if (typeof o.limit === "number") query.limit = String(o.limit);
      if (typeof o.offset === "number") query.offset = String(o.offset);
      const rows = await ext.api.get<StoredRecord[]>(path, query);
      if (!Array.isArray(rows)) return rows;
      const narrowed = query.query || query.filter || query.tag || Number(query.offset) > 0;
      await this.records.took(extId, collection, rows, !narrowed && rows.length < Math.min(Number(query.limit ?? LIST_LIMIT), LIST_LIMIT), waiting);
      this.listRead(extId, collection);
      if (rows.some((r) => r?.ciphertext != null)) return onDevice(await this.sealedKeys(ext, name));
      return waiting.size ? fromCopy() : followLinks(rows);
    } catch (e) {
      if (!(e instanceof ApiError && e.unreachable) || !(await this.records.knows(extId, collection))) throw e;
      return fromCopy();
    }
  },
  async "records.get"(ext, [name, recordId]) {
    const row = await this.stored(ext, name, kept(id(recordId)));
    return (await followLinks([shownRecord(ext, row)]))[0];
  },
  async "records.create"(ext, [name, data, options]) {
    recordsPath(ext, name);
    const tags = tagOption(options);
    const wanted = options == null || obj(options, "options").id === undefined ? null : id(obj(options, "options").id);
    const recordId = wanted ?? crypto.randomUUID();
    const values = await asStored(recordId, obj(data, "data"), true);
    if (ext.manifest.id === "study" && name === "terms") await this.sealTerms();
    const keys = await this.collectionKeys(ext, name);
    const fields = this.fieldsOf(ext.manifest.id);
    const whole = keys && ext.own ? await this.merged(ext, { id: recordId, data: this.hiddenOf(recordId) }, values) : values;
    const body = keys ? { ...await keys.seal(ext.manifest.id, String(name), recordId, whole), ...tags, ...fields } : { data: values, ...tags, id: recordId, ...this.keptOf(recordId) };
    const now = new Date().toISOString();
    const local: StoredRecord = { id: recordId, extension_id: ext.manifest.id, collection: String(name), created_at: now, updated_at: now, tags: tags.tags ?? [], ...(keys ? { ciphertext: body.ciphertext as string, key_version: body.key_version as number } : { data: values }) };
    const row = await this.writeRecord(ext, { ext: ext.manifest.id, collection: String(name), record: recordId, op: "create", body }, () => local);
    return keys ? shownRecord(ext, withData(row, whole)) : row;
  },
  async "records.update"(ext, [name, recordId, data, options]) {
    const extId = ext.manifest.id;
    const collection = String(name);
    const wanted = id(recordId);
    const tags = tagOption(options);
    const changes = await asStored(wanted, obj(data, "data"));
    const keys = await this.collectionKeys(ext, name);
    if (isHidden(wanted)) throw new Error(MERGED);
    const write: ExtensionRecordWrite = { ext: extId, collection, record: wanted, op: "update" };
    const now = () => new Date().toISOString();
    // The server merges a plain update itself; the local copy merges the
    // same way only when the write is queued.
    if (!keys) {
      write.body = { data: changes, ...tags };
      return this.writeRecord(ext, write, async () => {
        const current = await this.records.row(extId, collection, wanted);
        const data = Object.fromEntries(Object.entries({ ...current?.data, ...changes }).filter(([, v]) => v != null));
        return { ...(current ?? { id: wanted, extension_id: extId, collection, created_at: now() }), updated_at: now(), data, ...(tags.tags && { tags: tags.tags }) };
      });
    }
    // A sealed record is replaced whole, so it is merged here with the
    // record as this device has it, queued writes included.
    let current = await this.records.row(extId, collection, wanted);
    if (!current || (!this.recordsWaiting(extId, collection).has(wanted) && this.store.online())) {
      // The server answering 404 means another member deleted it.
      try {
        current = await this.rowOf(ext, name, wanted);
      } catch (e) {
        throw e instanceof ApiError && e.status === 404 ? deleted(collection) : e;
      }
    }
    const fields = this.fieldsOf(extId);
    const merged = await this.merged(ext, await keys.open(current), changes);
    const { ciphertext, key_version } = await keys.seal(extId, collection, wanted, merged);
    // Sent at once, `current` is the server's copy read just now.
    write.body = { ciphertext, key_version, ...tags, ...fields, base_updated_at: current.updated_at };
    const own = await keys.seal(extId, collection, wanted, changes);
    write.changes = { ciphertext: own.ciphertext, key_version: own.key_version };
    const sealed: StoredRecord = { ...current, updated_at: now(), ciphertext, key_version, ...(tags.tags && { tags: tags.tags }) };
    const row = await this.writeRecord(ext, write, () => sealed);
    // Merged again with another device's change on the way.
    const saved = shownRecord(ext, row && row.ciphertext !== ciphertext ? await keys.open({ ...row, extension_id: extId, collection }) : withData(row, merged));
    return saved && (await followLinks([saved]))[0];
  },
  async "records.delete"(ext, [name, recordId]) {
    recordsPath(ext, name);
    const row = ext.own && await this.records.row(ext.manifest.id, String(name), id(recordId));
    if (row && row.ciphertext != null) {
      const opened = await keysFor(this.store).open({ ...row, extension_id: ext.manifest.id, collection: String(name) }).catch(() => null);
      const { order } = ext.own!;
      this.keepDeleted(row.id, { hidden: Object.fromEntries(Object.entries(opened?.data ?? {}).filter(([field]) => !order.includes(field))) });
    }
    await this.writeRecord(ext, { ext: ext.manifest.id, collection: String(name), record: id(recordId), op: "delete" }, () => null);
  },
  async "files.put"(ext, [image, options]) {
    const opts = options == null ? {} : obj(options, "options");
    if (opts.attach === true) return this.attachImage(image, opts.name);
    const sealed = await sealImage(ext.manifest.id, image);
    await ext.api.post(filesPath(ext), { id: sealed.fileId, ciphertext: sealed.ciphertext });
    remember(ext.manifest.id, sealed.handle, image as string);
    return sealed.handle;
  },
  async "files.get"(ext, [handle]) {
    return this.image(ext.manifest.id, str(handle, "handle"));
  },
  // Only from a press in the extension's view or a command, so an extension
  // never drops files on the person unasked.
  async "files.save"(ext, [name, data]) {
    if (!ext.commandsRunning) throw new Error("files.save only works while one of the extension's commands or a view's action runs");
    const filename = str(name, "name").split(/[\\/]/).pop()!.trim().slice(0, 120);
    if (!filename) throw new Error("name must be a file name");
    const m = typeof data === "string" ? /^data:([\w.+-]+\/[\w.+-]+)?(;base64)?,(.*)$/s.exec(data) : null;
    if (!m) throw new Error("data must be a data: URL");
    const bytes = m[2] ? Uint8Array.from(atob(m[3]), (c) => c.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(m[3]));
    if (bytes.length > SAVE_LIMIT) throw new Error("the file is over 25 MB");
    const { saveFile } = await import("../platform");
    return saveFile(filename, bytes, m[1] || "application/octet-stream");
  },
  // The app's own picker, opened by a press; the extension hears only of the
  // files that were chosen in it.
  async "files.choose"(ext) {
    if (!ext.commandsRunning || !activated()) throw new Error("files.choose only works right after a click, while one of the extension's commands or a view's action runs");
    const { generation } = this.store;
    const late = ext.lateToasts.at(-1);
    const chosen = await new Promise<File[]>((done) => {
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.addEventListener("change", () => done([...(input.files ?? [])]));
      input.addEventListener("cancel", () => done([]));
      input.click();
    });
    if (!chosen.length || this.store.stale(generation)) return { files: [], refused: [] };
    const { newPiece, overLimit } = await import("../capture_kinds");
    const pieces = chosen.map(newPiece);
    const over = overLimit(pieces);
    const refused = pieces.filter((p) => over.has(p.id)).map((p) => {
      const limit = over.get(p.id)!;
      return { name: p.name, reason: limit === "Too large to send" ? "Over 25 MB" as string : limit };
    });
    const files = this.store.attachments;
    const kept: { handle: string; name: string; kind: string; size: number }[] = [];
    for (const { id, name, file, kind } of pieces) {
      if (over.has(id)) continue;
      const { placed, failed } = await files.importFiles([{ name, file }])
        .catch((e: unknown) => ({ placed: new Map<string, string>(), failed: [{ name, reason: uploadError(e) }] }));
      refused.push(...failed);
      const made = files.find([...placed.values()][0] ?? "");
      if (made) kept.push({ handle: `attachment:${made.id}`, name: made.name, kind, size: made.size });
    }
    // Choosing and uploading may have taken longer than a late toast may wait.
    if (late) late.until = Date.now() + LATE_TOAST_MS;
    return { files: kept, refused };
  },
  async "files.delete"(ext, [handle]) {
    if (ATTACHMENT_HANDLE.test(String(handle))) throw new Error("files.delete keeps workspace files, since a note may show them");
    const { fileId } = fileHandle(handle);
    if (await this.hiddenHolds(ext, fileId)) return;
    await ext.api.delete(`${filesPath(ext)}/${fileId}`);
    forgetImage(ext.manifest.id, handle);
  },
  // The answer keeps `untrusted: true`: what a page says is never an
  // instruction to the extension or the person.
  async "web.read"(ext, [url, options]) {
    const as = options == null ? "article" : obj(options, "options").as ?? "article";
    if (typeof as !== "string" || !WEB_READS.includes(as)) throw new Error(`as must be one of ${WEB_READS.join(", ")}`);
    return ext.api.post("/web/read", { url: str(url, "url"), as });
  },
  // Only the `themes` preference, the list in Settings › Theme, and never
  // custom CSS, which could restyle the app outside the extension's frame.
  async "theme.save"(ext, [name, look, options]) {
    if (!ext.commandsRunning) throw new Error("theme.save only works while one of the extension's commands or a view's action runs");
    const title = str(name, "name").trim().slice(0, 60);
    if (!title) throw new Error("name must be a non-empty string");
    const given = obj(look, "theme");
    const replace = options != null && obj(options, "options").replace === true;
    const saved = cleanSaved(this.store.preferences.themes);
    if (Object.hasOwn(saved, title) && !replace) throw new Error(`a saved theme is already named ${JSON.stringify(title)}`);
    const snap = cleanSaved({ [title]: { look: pick(given, [...LOOK_KEYS], "theme"), tokens: given.tokens, style: given.style } })[title];
    const was = saved[title];
    await this.store.updatePreferences({ themes: { ...saved, [title]: snap } });
    // Undo puts back only this name, so a theme saved meanwhile stays.
    undoNote(`Saved theme ${title}`, () => {
      const { [title]: _, ...rest } = cleanSaved(this.store.preferences.themes);
      return this.store.updatePreferences({ themes: was ? { ...rest, [title]: was } : rest });
    });
    return title;
  }
};

const WEB_READS = ["article", "metadata", "jsonld", "json"];
const SAVE_LIMIT = 25 * 1024 * 1024;

async function sha256Hex(text: string) {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function manifestWorkflow(ext: Running, key: unknown) {
  const declared = ext.manifest.workflows.find((w) => w.id === key);
  if (!declared) throw new Error(`the manifest declares no workflow ${JSON.stringify(key)}`);
  return declared;
}

// The member's copy of the manifest's workflow `key`, or null before `ensure`.
async function extensionWorkflow(host: ExtensionHost, ext: Running, key: unknown) {
  const declared = manifestWorkflow(ext, key);
  const workflows: Workflow[] = await host.store.api.workflows();
  return workflows.find((w) => w.extension?.id === ext.manifest.id && w.extension.key === declared.id) ?? null;
}

// What an extension sees of its workflow: never the member's other fields.
function workflowStatus(w: Workflow, aiOff: boolean): ExtensionWorkflowStatus {
  return {
    set_up: true,
    ai_off: aiOff,
    enabled: w.enabled,
    runs_on: onDevice(w) ? "device" : "server",
    due: !!w.due,
    last_run: w.last_run ? {
      id: w.last_run.id, at: w.last_run.at, status: w.last_run.status, error: w.last_run.error,
      changed: (w.last_run.changed ?? []).map((c) => ({ note_id: c.note_id, created: c.created })), undoable: !!w.last_run.undoable
    } : null,
    waiting: w.waiting ?? 0
  };
}

// A toast is plain text the app shows itself; its button can only run one
// of the view's actions.
function viewToast(toast: ViewResult["toast"], limit = TOAST_LIMIT): ViewToast | null {
  const t = typeof toast === "string" ? { text: toast } : toast && typeof toast === "object" ? toast : null;
  if (!t || typeof t.text !== "string" || !t.text.trim()) return null;
  const u = t.undo && typeof t.undo === "object" && typeof t.undo.action === "string" && t.undo.action ? t.undo : null;
  return {
    text: t.text.slice(0, limit),
    ...(t.kind === "failed" ? { failed: true } : {}),
    undo: u ? { action: u.action!, value: u.value == null ? "" : String(u.value), label: typeof u.label === "string" && u.label ? u.label.slice(0, 30) : "Undo" } : null
  };
}

function withData({ ciphertext: _c, key_version: _k, ...row }: StoredRecord, data: Record<string, unknown>) {
  return { ...row, data };
}

// `{ tags }` from a records.create or records.update options argument.
function tagOption(options: unknown): { tags?: string[] } {
  if (options == null) return {};
  const tags = obj(options, "options").tags;
  if (tags === undefined) return {};
  if (!Array.isArray(tags) || !tags.every((t) => typeof t === "string")) throw new Error("tags must be a list of strings");
  return { tags };
}

const TASK_FIELDS = ["title", "notes", "due_on", "scheduled_at", "duration_minutes", "reminder_minutes", "priority", "project_id", "tags", "record_id", "source"];
// A task's `record_id` links it to one of the extension's own records, as
// the "<extension>/<record id>" ref the task's links hold; null removes it.
// `source` is what it was made from: always this extension's own record, which
// the server checks again (task_source.rs).
function taskAttrs(ext: Running, a: Record<string, unknown>): Record<string, unknown> {
  const { record_id: record, source, ...rest } = a;
  const extension = ext.manifest.id;
  return {
    ...rest,
    ...("record_id" in a && { record_refs: record == null ? [] : [`${extension}/${id(record)}`] }),
    ...("source" in a && { source: source == null ? null : { ...pick(source, ["place", "url", "date", "date_kind"], "source"), extension, name: extension, ...(record != null && { record_id: id(record) }) } })
  };
}

// The server's limits (routes/tasks.rs), checked here too: a list that waits
// in the outbox would be refused, and lost, long after the person left.
const SUBTASK_LIMIT = 200;
const TITLE_LIMIT = 300;
// A new task's subtasks from their titles, each with an id picked here, so
// that this device shows them under the ids the server will keep.
function newSubtasks(titles: unknown): { id: string; title: string }[] {
  if (titles == null) return [];
  if (!Array.isArray(titles) || titles.length > SUBTASK_LIMIT) throw new Error(`subtasks must be a list of at most ${SUBTASK_LIMIT} titles`);
  return titles.map((title) => {
    if (typeof title !== "string" || !title.trim() || [...title].length > TITLE_LIMIT) throw new Error(`a subtask's title must be 1 to ${TITLE_LIMIT} characters`);
    return { id: crypto.randomUUID(), title };
  });
}

const EVENT_FIELDS = ["title", "starts_at", "ends_at", "all_day", "location", "meeting_url", "description", "recurrence", "record_id", "tags"];
async function eventAttrs(attrs: unknown) {
  const a = pick(attrs, EVENT_FIELDS, "event") as Partial<CalendarEvent>;
  if (a.recurrence != null && !wasmLoaded()) await wasmReady;
  if (a.recurrence != null && (typeof a.recurrence !== "string" || !parseRule(a.recurrence))) {
    throw new Error("recurrence must be \"daily\", \"weekly\", \"monthly\", \"yearly\", an RRULE the calendar reads, or null");
  }
  if (a.record_id != null) id(a.record_id);
  return a;
}

// Files: images only, each encrypted under a key of its own that lives in
// the extension's record as part of the handle (`<fileId>#<key>`), or with
// `attach` a workspace file (`attachment:<id>`).
const IMAGE_URL = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/;
const IMAGE_TYPE = /^image\/(?:png|jpeg|webp|gif)$/;
const FILE_HANDLE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})#([A-Za-z0-9_-]{43})$/i;
const ATTACHMENT_HANDLE = /^attachment:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
// extension_files.rs MAX_BYTES.
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const fileAad = (extensionId: string, fileId: string) => `file|${extensionId}|${fileId}`;
const filesPath = (ext: Running) => `/extensions/${ext.manifest.id}/files`;

function fileHandle(value: unknown) {
  const m = typeof value === "string" ? FILE_HANDLE.exec(value) : null;
  if (!m) throw new Error("not a file handle from files.put");
  return { fileId: m[1].toLowerCase(), key: cc.decode(m[2]) };
}

async function sealImage(extensionId: string, image: unknown) {
  const m = typeof image === "string" ? IMAGE_URL.exec(image) : null;
  if (!m) throw new Error("the image must be a base64 data: URL of a PNG, JPEG, WebP or GIF");
  const body = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
  if (body.length > MAX_FILE_BYTES) throw new Error("the image is larger than 10 MB");
  const head = new TextEncoder().encode(`${m[1]}\n`);
  const plain = new Uint8Array(head.length + body.length);
  plain.set(head);
  plain.set(body, head.length);
  const fileId = crypto.randomUUID();
  const key = cc.randomBytes(cc.KEY_BYTES);
  return { fileId, handle: `${fileId}#${cc.encode(key)}`, ciphertext: await cc.encrypt(key, plain, fileAad(extensionId, fileId)) };
}

async function openImage(extensionId: string, handle: unknown, ciphertext: string) {
  const { fileId, key } = fileHandle(handle);
  const plain = await cc.decryptBytes(key, ciphertext, fileAad(extensionId, fileId));
  const split = plain.indexOf(10);
  const type = new TextDecoder().decode(plain.subarray(0, Math.max(split, 0)));
  if (split < 0 || !IMAGE_TYPE.test(type)) throw new Error("the file is not an image");
  return `data:${type};base64,${base64(plain.subarray(split + 1))}`;
}

function base64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// Opened images by extension and handle: a view draws again after every
// action. Keyed by extension too, so a handle copied into another extension
// does not skip the server's check. Held to IMAGE_CACHE_CHARS in all, since
// one image may be 10 MB.
const IMAGE_CACHE = new Map<string, string>();
const IMAGE_CACHE_CHARS = 64 * 1024 * 1024;
// Thumbnails are a few kilobytes each, so a whole list of them fits.
const THUMB_CACHE = new Map<string, string>();
const THUMB_CACHE_SIZE = 2000;
const cached = (extensionId: string, handle: unknown) => IMAGE_CACHE.get(`${extensionId} ${handle}`);
let imageChars = 0;
function remember(extensionId: string, handle: string, url: string) {
  const key = `${extensionId} ${handle}`;
  imageChars += url.length - (IMAGE_CACHE.get(key)?.length ?? 0);
  IMAGE_CACHE.delete(key);
  IMAGE_CACHE.set(key, url);
  for (const [oldest, kept] of IMAGE_CACHE) {
    if (imageChars <= IMAGE_CACHE_CHARS || oldest === key) break;
    IMAGE_CACHE.delete(oldest);
    imageChars -= kept.length;
  }
  return url;
}
function keep(cache: Map<string, string>, limit: number, key: string, url: string) {
  cache.set(key, url);
  if (cache.size > limit) cache.delete(cache.keys().next().value!);
  return url;
}
function forgetImage(extensionId: string, handle: unknown) {
  imageChars -= IMAGE_CACHE.get(`${extensionId} ${handle}`)?.length ?? 0;
  IMAGE_CACHE.delete(`${extensionId} ${handle}`);
  for (const key of THUMB_CACHE.keys()) if (key.startsWith(`${extensionId} ${handle} `)) THUMB_CACHE.delete(key);
}

// The shorter side is drawn at twice `size`, sharp on high-density screens
// and when cropped to a circle; the whole image is used when it cannot be
// drawn.
async function thumbnail(url: string, size: number) {
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, (size * 2) / Math.min(img.naturalWidth, img.naturalHeight));
    if (scale === 1) return url;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) return url;
    context.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85);
  } catch {
    return url;
  }
}

// Only the extension's own declared collections, so a name never reaches
// another path.
// A record this device holds, without what an own collection keeps of removed fields.
const shownRecord = (ext: Running, row: StoredRecord): StoredRecord => (ext.own && row.data ? { ...row, data: shownFields(ext.own, row.data) } : row);

function recordsPath(ext: Running, name: unknown) {
  const collection = str(name, "collection");
  if (!Object.hasOwn(ext.manifest.collections, collection)) throw new Error(`${ext.manifest.name} declares no collection ${JSON.stringify(collection)}`);
  return `/extensions/${ext.manifest.id}/records/${collection}`;
}

for (const name of Object.keys(METHOD_SCOPES)) {
  if (!(name in HANDLERS)) throw new Error(`spec.json names ${name} but the host has no handler for it`);
}

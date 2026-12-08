// Installs, runs and polices extensions. Each enabled extension runs in a
// sandbox and reaches the app only through messages this host answers
// after checking the extension's scopes. Reads are served from the store;
// anything that goes to the server uses a token minted for that extension
// with just its scopes, and the sandbox never sees the token.
//
// Storage: `ext_installed` (ids installed from an index), `ext:<id>` (that
// extension's manifest and code), `ext_origin:<id>` (the custom index it came
// from), `ext_index_url`.
// The server binds an extension's token to one workspace, so enabling and
// settings are per workspace: `ext_settings:<account>:<id>`, `ext_enabled:<account>`, `ext_token:<account>:<id>`,
// `ext_device:<account>:<id>`, `ext_scopes:<account>:<id>` (the scopes the
// person granted), `ext_registered:<account>:<id>` (the manifest version
// whose collections and tools the server last took),
// `ext_auto_noted:<account>:<id>` (the device said it turned on by itself).
// `ext_enabled` lists what runs on this device. The member's `extensions`
// preference syncs what they enabled, with the scopes and source approved;
// a device that has the same code turns those on by itself.
import spec from "./spec.json";
import { validateManifest, validateIndex, compareVersions, APP_VERSION, API_VERSION, type Manifest, type IndexEntry } from "./manifest";
import { workerSandbox, type Sandbox, type SandboxFactory } from "./sandbox";
import { sandboxedFrame, type FrameFactory } from "./frame_host";
import { Api, ApiError, secureAddress, type PersonalSummaryAnswer, type PersonalSummaryPlan } from "../api";
import { applyEdits, headings } from "./sections";
import type { Store } from "../store";
import type { LocalFs } from "../platform";
import type { CalendarEvent, ExtensionWorkflowStatus, Page, TagUse, Task, Workflow } from "../types";
import { CORE, keysFor, search, type CollectionKeys, type StoredRecord } from "../collection_keys";
import type { View } from "../screens/widgets";
import type { TileSize } from "../ui/responsive";
import { referenceLabel } from "../references";
import { coreLabel, notesLinking, parseCoreRef, type Backlink } from "../links";
import { linkIndexFor, refsIn } from "../link_index";
import * as cc from "../collection_crypto";
import { hostFor, registerHost } from "./hosts";

const CODE_LIMIT = 512 * 1024;
const RENDER_LIMIT = 200 * 1024;
const SETTINGS_LIMIT = 64 * 1024;
const CALL_TIMEOUT = 5000;
// A command may read every note; a render must not hold a pane that long.
const COMMAND_TIMEOUT = 120_000;
// A view usually reads its records from the server before it answers.
const VIEW_TIMEOUT = 20_000;
const NOT_RUNNING = "The extension is turned off or was removed";
const NO_VIEW_LEFT = "The extension was updated and no longer has this tab";
const VIEW_ICONS = ["chef-hat", "users", "book", "heart", "star", "box"];
// A path inside a view: empty, or segments of letters, digits, dashes and underscores.
const VIEW_PATH = /^([\w-]+(\/[\w-]+)*)?$/;
const FOLDER = ".aquamarine/extensions";
const KIND = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ROUTE = /^[\w-]+(\/[\w-]+)*$/;
const REFERENCE_LIMIT = 8;
const LINK_SCAN_LIMIT = 500;
const PERSONAL = "personal";
// The route refuses more notes, or more characters in all, and cuts each
// note's body to SUMMARY_NOTE_CHARS.
const SUMMARY_NOTES = 40;
const SUMMARY_CHARS = 300_000;
const SUMMARY_NOTE_CHARS = 20_000;
// Pages, and relationships, the write step may open, and their text in all;
// the route cuts each page body and relationship summary to these.
const SUMMARY_OPEN = 8;
const SUMMARY_OPEN_CHARS = 200_000;
const SUMMARY_PAGE_CHARS = 100_000;
const SUMMARY_RELATIONSHIP_CHARS = 20_000;

// Cut by code point, as the route counts; cutting by UTF-16 unit could
// leave half a surrogate pair, which the route cannot parse.
const cutChars = (text: string, max: number) => Array.from(text).slice(0, max).join("");
// How far back a note change is still sent.
const SUMMARY_DAYS = 30;

function localDay(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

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
export interface ViewEntry { extensionId: string; id: string; name: string; icon: string }
export type ReferenceEntry = Manifest["references"][number] & { extensionId: string; extensionName: string };
// `saved` is the name written into the note when it must not be the title.
export interface ReferenceMatch { id: string; title: string; subtitle: string | null; saved?: string }
// What a view's action may answer: a path in the same view to open, and a
// status line, optionally with a button that runs another action.
export interface ViewResult { go?: string; toast?: string | { text?: string; undo?: { action?: string; value?: unknown; label?: string } } }
export interface ViewToast { text: string; undo: { action: string; value: string; label: string } | null }
export interface ViewOutcome { path: string; toast: ViewToast | null }
const TOAST_LIMIT = 200;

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
// is changed.
export function manifestChanges(before: Manifest, after: Manifest) {
  const added = (a: string[], b: string[]) => b.filter((x) => !a.includes(x));
  const names = (m: Manifest) => m.tools.map((t) => t.name);
  const toolsChanged = after.tools.filter((t) => before.tools.some((o) => o.name === t.name && (o.collection !== t.collection || o.action !== t.action))).map((t) => t.name);
  // A workflow's instructions run unattended as the member, so new or
  // changed ones are named too.
  const declared = (m: Manifest) => new Map((m.workflows ?? []).map((w) => [w.id, JSON.stringify(w)]));
  const was = declared(before);
  return {
    scopesAdded: added(before.scopes, after.scopes),
    scopesRemoved: added(after.scopes, before.scopes),
    toolsAdded: added(names(before), names(after)),
    toolsRemoved: added(names(after), names(before)),
    toolsChanged,
    workflowsChanged: [...declared(after)].filter(([id, w]) => was.get(id) !== w).map(([id]) => after.workflows.find((w) => w.id === id)!.name)
  };
}

// One entry of the synced `extensions` preference.
interface Approval { scopes: string[]; source: string }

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
  seq: number;
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>;
  // Commands the person started that have not finished; workspace.open
  // only works while one runs.
  commandsRunning: number;
}

const NO_VIEW: View = { route: "", pageId: null };
const TOKEN_KEYS = ["ext_token", "ext_device", "ext_scopes"];

export interface HostOptions {
  fs?: LocalFs | null;
  fetch?: typeof globalThis.fetch;
  sandbox?: SandboxFactory;
  frame?: FrameFactory;
}

// Handlers reach the host's private helpers, so `this` is typed loosely.
type Handler = (this: any, ext: Running, args: unknown[]) => unknown;

const METHOD_SCOPES: Record<string, string | null> = Object.fromEntries(spec.methods.map((m) => [m.name, m.scope]));
// Methods that send text to a store the server keeps in the clear. Deletes
// carry no text; records check their own collection on the server.
const PLAIN_WRITES = new Set(spec.methods.filter((m) => ["write:tasks", "write:calendar", "write:routines"].includes(m.scope ?? "") && m.name !== "calendar.delete").map((m) => m.name));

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

export interface ProposedRecord { extension: string; collection: string; values: Record<string, unknown> }

export { hostFor };

export class ExtensionHost extends EventTarget {
  store: Store;
  fs: LocalFs | null;
  fetchFn: typeof globalThis.fetch;
  makeSandbox: SandboxFactory;
  makeFrame: FrameFactory;
  installed = new Map<string, Installed>();
  running = new Map<string, Running>();
  errors = new Map<string, string>();
  loaded = false;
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

  constructor(store: Store, { fs = null, fetch: fetchFn, sandbox = workerSandbox, frame = sandboxedFrame }: HostOptions = {}) {
    super();
    this.store = store;
    this.fs = fs;
    this.fetchFn = fetchFn || store.fetchFn || globalThis.fetch.bind(globalThis);
    this.makeSandbox = sandbox;
    this.makeFrame = frame;
    registerHost(store, this);
    store.subscribe(() => this.storeChanged());
  }

  // Lifecycle ----------------------------------------------------------------

  private storeChanged() {
    if (!this.store.signedIn) {
      this.revokeAll();
      this.loaded = false;
      return;
    }
    if (!this.loaded && this.store.hasWorkspace) { this.load(); return; }
    if (this.loaded && this.store.accountId !== this.account) {
      this.account = this.store.accountId;
      for (const id of [...this.running.keys()]) this.stop(id);
      for (const id of this.installed.keys()) this.errors.delete(id);
      this.rescan();
    } else if (this.loaded && this.folder !== this.scanned) {
      this.rescan();
    } else if (this.loaded) {
      this.followApprovals();
    }
    void this.dailySummary();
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
    this.account = this.store.accountId;
    this.installed.clear();
    for (const id of this.list("ext_installed")) {
      const saved = this.store.read(`ext:${id}`);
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
    await this.scanFolder();
    this.startEnabled();
    this.changed();
  }

  // An enabled extension whose folder is gone is disabled so its token is
  // revoked; one whose manifest now asks for more than it was granted waits
  // to be enabled again. While a desktop workspace has no folder yet its
  // folder extensions are unknown, so nothing starts and nothing is disabled.
  private startEnabled() {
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
      return [[id, { scopes, source: a.source }]];
    }));
  }

  private approve(id: string, approval: Approval | null) {
    const me = this.store.me;
    if (!me || me.account?.id !== this.store.accountId) return;
    const value = me.account.preferences?.extensions;
    const known = !!value && typeof value === "object" && !Array.isArray(value) && id in value;
    if (!approval && !known) return;
    this.store.setExtensionApproval(id, approval);
  }

  // Extensions this device enabled before approvals synced have none, which
  // would read as turned off elsewhere. While the member's `extensions`
  // preference has never been written (null, not an empty map), they are
  // approved with their manifest's scopes that the token was granted, and
  // their source, and stay on. Once it exists, it decides.
  private seedApprovals(approved: Record<string, Approval>) {
    if (this.store.me?.account?.preferences?.extensions != null) return;
    for (const id of this.list(this.enabledKey)) {
      const ext = this.installed.get(id);
      if (approved[id] || !ext) continue;
      const granted = this.list(this.key("ext_scopes", id));
      const approval = { scopes: ext.manifest.scopes.filter((s) => granted.includes(s)), source: this.sourceOf(id) };
      approved[id] = approval;
      this.approve(id, approval);
    }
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
    if (!this.store.signedIn || (this.fs && this.store.vault?.available && !this.store.vault.enabled)) return;
    const approved = this.approvals();
    if (!approved) return;
    this.seedApprovals(approved);
    const here = this.list(this.enabledKey);
    for (const id of here) {
      if (approved[id] || this.busy.has(id)) continue;
      // Turned off elsewhere, so enabling it there again turns it on here again.
      this.autoTried.delete(`${this.store.accountId}:${id}`);
      // The device that turned it off took its MCP tools away, so enabling it
      // here must register them again.
      const registered = this.key("ext_registered", id);
      const version = this.installed.get(id)?.manifest.version;
      if (version && this.store.read(registered) === version) this.store.write(registered, `${version} without tools`);
      void this.turnOffHere(id);
    }
    for (const [id, approval] of Object.entries(approved)) {
      const ext = this.installed.get(id);
      const tried = `${this.store.accountId}:${id}`;
      if (!ext || here.includes(id) || this.busy.has(id) || this.autoTried.has(tried)) continue;
      this.autoTried.add(tried);
      const same = approval.source === this.sourceOf(id) && ext.manifest.scopes.every((s) => approval.scopes.includes(s));
      if (same) void this.autoEnable(id);
      else this.announce({ id, name: ext.manifest.name, enabled: false });
    }
  }

  private async autoEnable(id: string) {
    const account = this.store.accountId;
    try {
      await this.enable(id, true);
    } catch (e) {
      if (this.store.accountId === account) { this.errors.set(id, (e as Error).message); this.changed(); }
      return;
    }
    if (this.store.accountId !== account) return;
    const noted = this.key("ext_auto_noted", id);
    if (this.store.read(noted)) return;
    this.store.write(noted, "1");
    this.announce({ id, name: this.installed.get(id)?.manifest.name ?? id, enabled: true });
  }

  private announce(detail: AutoEnable) {
    this.dispatchEvent(new CustomEvent<AutoEnable>("auto-enable", { detail }));
  }

  // The extensions folder last scanned, so a workspace switch or a newly
  // chosen workspace folder brings in that folder's extensions.
  private scanned: string | null = null;

  // Extensions unpacked into the workspace folder: <folder>/.aquamarine/extensions/<name>/.
  async scanFolder() {
    const dir = this.folder;
    this.scanned = dir;
    if (!dir || !this.fs) return;
    let entries;
    try { entries = await this.fs.readDir(dir); } catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory) continue;
      try {
        const manifest = validateManifest(JSON.parse(await this.fs.readText(`${dir}/${entry.name}/manifest.json`)));
        const code = await this.fs.readText(`${dir}/${entry.name}/${manifest.main}`);
        if (code.length > CODE_LIMIT) throw new Error(`${manifest.main} is larger than ${CODE_LIMIT / 1024} KB`);
        // A file dropped into the folder must not take over an installed
        // extension's token and data.
        if (this.installed.has(manifest.id)) throw new Error(`${manifest.name} is already installed. Remove that copy to load this one.`);
        this.installed.set(manifest.id, { manifest, code, source: "folder", official: false });
      } catch (e) {
        this.errors.set(entry.name, `${entry.name}: ${(e as Error).message}`);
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
      .map(({ manifest, source, official }) => ({ id: manifest.id, manifest, source, official, origin: source === "index" && !official ? this.originOf(manifest.id) : null, enabled: enabled.includes(manifest.id), running: this.running.has(manifest.id), error: this.errors.get(manifest.id) || null }))
      .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  }

  // Problems with folders that did not load as extensions.
  folderErrors() {
    return [...this.errors.entries()].filter(([id]) => !this.installed.has(id)).map(([, message]) => message);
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
    if (trimmed && !secureAddress(trimmed)) throw new Error("The index address must start with https:// (http:// only on this computer or the local network)");
    this.store.write("ext_index_url", trimmed || null);
    this.changed();
  }

  async index(): Promise<IndexEntry[]> {
    return validateIndex(await (await this.fetchOk(this.indexUrl)).json());
  }

  // Index entries that are newer than the copy installed from this same index.
  updates(entries: IndexEntry[]): IndexEntry[] {
    return entries.filter((entry) => {
      const ext = this.installed.get(entry.id);
      return ext && this.fromThisIndex(entry.id) && entry.version != null && compareVersions(entry.version, ext.manifest.version) > 0;
    });
  }

  // Index entries for an extension installed from another index. Installing
  // one replaces that copy, so it is never offered as an update.
  replacements(entries: IndexEntry[]): IndexEntry[] {
    return entries.filter((entry) => this.installed.get(entry.id)?.source === "index" && !this.fromThisIndex(entry.id));
  }

  private originOf(id: string) {
    return this.store.read(`ext_origin:${id}`);
  }

  private fromThisIndex(id: string) {
    const ext = this.installed.get(id);
    if (ext?.source !== "index") return false;
    return ext.official ? this.indexIsOfficial : !this.indexIsOfficial && this.originOf(id) === this.indexUrl;
  }

  // The manifest an entry would install, to show what it changes first.
  async preview(entry: IndexEntry) {
    const manifest = validateManifest(await (await this.fetchOk(new URL("manifest.json", this.entryBase(entry)).href)).json());
    if (manifest.id !== entry.id) throw new Error(`The index lists ${entry.id} but its manifest says ${manifest.id}`);
    return manifest;
  }

  private entryBase(entry: IndexEntry) {
    const base = new URL(entry.url.endsWith("/") ? entry.url : `${entry.url}/`, this.indexUrl);
    if (!secureAddress(base.href)) throw new Error("Extensions install over https only (http only from this computer or the local network)");
    return base;
  }

  // `reviewed` is the manifest the person was shown; a different set of
  // scopes or tools by now is refused.
  async install(entry: IndexEntry, reviewed?: Manifest) {
    const base = this.entryBase(entry);
    const manifest = await this.preview(entry);
    const current = this.installed.get(manifest.id);
    if (current?.source === "folder") throw new Error(`${manifest.name} is already loaded from the extensions folder`);
    if (reviewed && Object.values(manifestChanges(reviewed, manifest)).some((list) => list.length)) {
      throw new Error(`${manifest.name} changed since you reviewed it. Try again.`);
    }
    const code = await (await this.fetchOk(new URL(manifest.main, base).href)).text();
    if (code.length > CODE_LIMIT) throw new Error(`${manifest.main} is larger than ${CODE_LIMIT / 1024} KB`);
    // A copy from another index starts with no token, registration or
    // settings in any workspace.
    if (current && !this.fromThisIndex(manifest.id)) this.revokeEverywhere(manifest.id);
    // An enabled extension's new data and tools go to the server first, so a
    // version the server refuses leaves the installed one in place.
    if (current && this.list(this.enabledKey).includes(manifest.id) && this.store.read(this.key("ext_registered", manifest.id)) !== manifest.version) {
      try { await this.registerData(manifest); } catch (e) { throw new Error(`The server refused ${manifest.name} ${manifest.version}: ${(e as Error).message}`); }
    }
    const official = this.indexIsOfficial;
    this.store.write(`ext:${manifest.id}`, JSON.stringify({ manifest, code, official }));
    this.setList("ext_installed", [...new Set([...this.list("ext_installed"), manifest.id])]);
    this.installed.set(manifest.id, { manifest, code, source: "index", official });
    this.store.write(`ext_origin:${manifest.id}`, official ? null : this.indexUrl);
    this.errors.delete(manifest.id);
    if (current && this.running.has(manifest.id)) { this.stop(manifest.id); this.start(manifest.id); }
    this.changed();
    return manifest;
  }

  async uninstall(id: string) {
    const ext = this.installed.get(id);
    if (!ext) return;
    if (ext.source === "folder") throw new Error("Remove its folder from the extensions folder to uninstall it");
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
    // The server keeps the records, so installing it again brings them back.
    if (approvals && !approvals[id] && this.store.read(this.key("ext_registered", id))) {
      try { await this.store.api.delete(`/extensions/${id}`); } catch { /* its MCP tools stay until it is uninstalled again */ }
    }
    // Another device may drop its tools while it is gone from here, so
    // installing it again registers them again.
    this.store.write(this.key("ext_registered", id), null);
    this.installed.delete(id);
    this.errors.delete(id);
    this.store.write(`ext:${id}`, null);
    this.store.write(`ext_origin:${id}`, null);
    for (const key of this.storedKeys("ext_settings:")) if (key.endsWith(`:${id}`)) this.store.write(key, null);
    this.setList("ext_installed", this.list("ext_installed").filter((i) => i !== id));
    this.changed();
  }

  // Index pages and extension files are fetched without the user's token.
  private async fetchOk(url: string) {
    // Static hosts often send no Cache-Control, and the web view would then
    // keep offering a stale index and never show an update.
    const response = await this.fetchFn(url, { cache: "no-cache", headers: { Accept: "application/json, text/javascript" } });
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    return response;
  }

  // Enable and disable -------------------------------------------------------

  // Mints a token with the manifest's scopes, then starts the extension.
  // The person's own enable also approves it for their other devices; one
  // that follows an approval leaves it as it was.
  async enable(id: string, followed = false) {
    const ext = this.installed.get(id);
    if (!ext) throw new Error("That extension is not installed");
    const owned = !this.busy.has(id);
    this.busy.add(id);
    try {
      if (this.store.read(this.key("ext_registered", id)) !== ext.manifest.version) await this.registerData(ext.manifest);
      if (!this.store.read(this.key("ext_token", id))) {
        const device = await this.store.api.post<{ id: string; token: string }>("/settings/devices", {
          name: `${ext.manifest.name} (extension)`, kind: "extension", extension_id: id, scopes: ext.manifest.scopes
        });
        this.store.write(this.key("ext_token", id), device.token);
        this.store.write(this.key("ext_device", id), device.id);
        this.store.write(this.key("ext_scopes", id), JSON.stringify(ext.manifest.scopes));
      }
      if (!followed) this.approve(id, { scopes: ext.manifest.scopes, source: this.sourceOf(id) });
      this.setList(this.enabledKey, [...new Set([...this.list(this.enabledKey), id])]);
    } finally {
      if (owned) this.busy.delete(id);
    }
    this.errors.delete(id);
    this.start(id);
    this.changed();
  }

  // Scopes an enabled extension's manifest asks for beyond its token's, as
  // after an update; it does not start until they are granted.
  missingScopes(id: string) {
    const ext = this.installed.get(id);
    if (!ext || !this.list(this.enabledKey).includes(id)) return [];
    const granted = this.list(this.key("ext_scopes", id));
    return ext.manifest.scopes.filter((s) => !granted.includes(s));
  }

  // A new token with the manifest's scopes in place of the old one.
  async grantScopes(id: string) {
    this.busy.add(id);
    try {
      await this.turnOffHere(id);
      await this.enable(id);
    } finally {
      this.busy.delete(id);
    }
  }

  // Stops the extension on every device of the person, revokes this
  // device's token and takes its MCP tools away. Its collections stay
  // registered, so its records are kept.
  async disable(id: string) {
    this.busy.add(id);
    try {
      this.approve(id, null);
      await this.turnOffHere(id);
    } finally {
      this.busy.delete(id);
    }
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
    this.setList(this.enabledKey, this.list(this.enabledKey).filter((i) => i !== id));
    const device = this.store.read(this.key("ext_device", id));
    for (const name of TOKEN_KEYS) this.store.write(this.key(name, id), null);
    this.changed();
    if (device) {
      try { await this.store.api.deleteDevice(device); } catch { /* the token is dropped locally either way */ }
    }
  }

  // Sign-out: every extension token on this device goes with the user's,
  // in every workspace, running or not, and so do extension settings.
  private revokeAll() {
    for (const id of [...this.running.keys()]) this.stop(id);
    for (const key of this.storedKeys("ext_token:")) {
      const token = this.store.read(key);
      if (token && this.store.server) new Api({ server: this.store.server, token, fetch: this.store.fetchFn }).delete("/session").catch(() => {});
      const rest = key.slice("ext_token:".length);
      for (const name of TOKEN_KEYS) this.store.write(`${name}:${rest}`, null);
    }
    for (const key of this.storedKeys("ext_settings:")) this.store.write(key, null);
  }

  private revokeEverywhere(id: string) {
    this.stop(id);
    for (const key of this.storedKeys("ext_token:").filter((k) => k.endsWith(`:${id}`))) {
      const token = this.store.read(key);
      if (token && this.store.server) new Api({ server: this.store.server, token, fetch: this.store.fetchFn }).delete("/session").catch(() => {});
      const rest = key.slice("ext_token:".length);
      for (const name of TOKEN_KEYS) this.store.write(`${name}:${rest}`, null);
    }
    for (const prefix of ["ext_registered:", "ext_settings:"]) {
      for (const key of this.storedKeys(prefix).filter((k) => k.endsWith(`:${id}`))) this.store.write(key, null);
    }
    for (const key of this.storedKeys("ext_enabled:")) this.setList(key, this.list(key).filter((i) => i !== id));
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

  private start(id: string) {
    const ext = this.installed.get(id);
    const token = this.store.read(this.key("ext_token", id));
    if (!ext || !token || this.running.has(id)) return;
    const { manifest } = ext;
    const granted = this.list(this.key("ext_scopes", id));
    const added = manifest.scopes.filter((s) => !granted.includes(s));
    if (added.length) { this.errors.set(id, `It now asks for ${added.join(", ")} and stays off until you choose Allow access.`); return; }
    const api = new Api({ server: this.store.server!, token, account: this.store.accountId, fetch: this.store.fetchFn });
    // An extension granted notes or calendar access reads and writes them
    // decrypted, as the app does; the keys never enter its frame.
    api.sealing = this.store.api.sealing;
    const sandbox = this.makeSandbox(ext.code, {
      manifest: { id: manifest.id, name: manifest.name, version: manifest.version, collections: Object.fromEntries(Object.entries(manifest.collections).map(([name, c]) => [name, c.schema])) },
      methods: Object.keys(METHOD_SCOPES), appVersion: APP_VERSION, apiVersion: API_VERSION
    });
    const running: Running = { manifest, sandbox, api, widgets: new Map(), commands: new Map(), views: new Map(), seq: 0, pending: new Map(), commandsRunning: 0 };
    this.running.set(id, running);
    sandbox.onMessage((m) => this.receive(running, m));
    if (this.store.read(this.key("ext_registered", id)) !== manifest.version) {
      this.registerData(manifest).catch((e) => { this.errors.set(id, `The server did not take its data: ${(e as Error).message}`); this.changed(); });
    }
    if (manifest.scopes.includes("read:notes")) void this.warnPlainCollections(manifest);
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

  // Tells the server the collections and tools the manifest declares, so
  // it can store the extension's records and offer its MCP tools.
  private async registerData(manifest: Manifest) {
    const key = this.key("ext_registered", manifest.id);
    if (!Object.keys(manifest.collections).length && !manifest.workflows.length) {
      // A version that no longer declares data takes its MCP tools away.
      if (this.store.read(key)) { await this.store.api.delete(`/extensions/${manifest.id}`); this.store.write(key, null); }
      return;
    }
    await this.store.api.put(`/extensions/${manifest.id}`, { name: manifest.name, version: manifest.version, collections: manifest.collections, tools: manifest.tools, workflows: manifest.workflows, scopes: manifest.scopes });
    this.store.write(key, manifest.version);
  }

  private stop(id: string) {
    const ext = this.running.get(id);
    if (!ext) return;
    ext.sandbox.terminate();
    for (const p of ext.pending.values()) { clearTimeout(p.timer); p.reject(new Error("the extension was stopped")); }
    this.running.delete(id);
    this.changed();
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
        this.changed();
        break;
    }
  }

  private register(ext: Running, what: unknown, def: unknown) {
    try {
      const d = obj(def, "registration");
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
        const icon = VIEW_ICONS.includes(String(d.icon)) ? String(d.icon) : "box";
        ext.views.set(id, { extensionId: ext.manifest.id, id, name, icon });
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

  async runCommand(extensionId: string, command: string) {
    const ext = this.running.get(extensionId);
    if (!ext) throw new Error(NOT_RUNNING);
    if (!ext.commands.has(command)) throw new Error("The extension was updated and no longer has that command");
    ext.commandsRunning++;
    try {
      await this.ask(ext, { t: "command", command }, COMMAND_TIMEOUT);
    } finally {
      ext.commandsRunning--;
    }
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

  views(): ViewEntry[] {
    return [...this.running.values()].flatMap((ext) => [...ext.views.values()]);
  }

  viewEntry(extensionId: string, viewId: string): ViewEntry | null {
    return this.running.get(extensionId)?.views.get(viewId) || null;
  }

  // The view's HTML for `path`, the part of the route after the view.
  async renderView(extensionId: string, viewId: string, path: string, size: TileSize = "full"): Promise<string> {
    const ext = this.running.get(extensionId);
    if (!ext) throw new Error(NOT_RUNNING);
    if (!ext.views.has(viewId)) throw new Error(NO_VIEW_LEFT);
    if (!VIEW_PATH.test(path)) throw new Error("That address is not one this tab knows");
    const html = await this.ask(ext, { t: "view", view: viewId, ctx: { path, size } }, VIEW_TIMEOUT);
    return typeof html === "string" ? html.slice(0, RENDER_LIMIT) : "";
  }

  // Runs a view's action for something the person did, and answers the
  // path to show next and any status line to show.
  async viewAction(extensionId: string, viewId: string, name: string, data: Record<string, unknown>, path: string): Promise<ViewOutcome> {
    const ext = this.running.get(extensionId);
    if (!ext) throw new Error(NOT_RUNNING);
    if (!ext.views.has(viewId)) throw new Error(NO_VIEW_LEFT);
    ext.commandsRunning++;
    try {
      const result = await this.ask(ext, { t: "action", view: viewId, name, data, ctx: { path } }, COMMAND_TIMEOUT) as ViewResult | null;
      const go = result && typeof result.go === "string" ? result.go : path;
      return { path: VIEW_PATH.test(go) ? go : path, toast: viewToast(result?.toast) };
    } finally {
      ext.commandsRunning--;
    }
  }

  // References -----------------------------------------------------------------

  // What running extensions let notes refer to, in the order they started.
  references(): ReferenceEntry[] {
    return [...this.running.values()].flatMap((ext) => ext.manifest.references.map((r) => ({ ...r, extensionId: ext.manifest.id, extensionName: ext.manifest.name })));
  }

  // The claim a reference link belongs to: the one whose prefix starts its
  // label, else the extension's first.
  referenceFor(extensionId: string, label: string): ReferenceEntry | null {
    const claims = this.references().filter((r) => r.extensionId === extensionId);
    return claims.find((r) => label.startsWith(r.prefix)) || claims[0] || null;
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

  // A record named `title` in the claim's collection, made as the
  // extension, so an encrypted collection is sealed on the device.
  async createReference(entry: ReferenceEntry, title: string): Promise<ReferenceMatch | null> {
    const ext = this.running.get(entry.extensionId);
    if (!ext) return null;
    const row = await HANDLERS["records.create"].call(this, ext, [entry.collection, { [entry.title]: title }, undefined]) as StoredRecord;
    this.store.extensionRecordsVersion++;
    this.changed();
    return { id: row.id, title, subtitle: null };
  }

  // Personal's daily update. Notes changed since the last run go to the
  // user's model through /ai/personal_summary, which keeps none of the text;
  // the answer is saved here as Personal's records, so an encrypted
  // collection is sealed on this device. Only the official extension may
  // ask for it: the records it reads back summarise every note, which a
  // look-alike without read:notes must not get.
  private summarising = false;

  async dailySummary() {
    const now = new Date();
    const installed = this.installed.get(PERSONAL);
    const ext = this.running.get(PERSONAL);
    // Before the first sync the pages are this device's snapshot.
    if (this.summarising || !ext || installed?.source !== "index" || !installed.official || !this.store.aiEnabled || !this.store.syncedAt) return;
    const key = this.key("ext_settings", PERSONAL);
    const settings = () => { try { return JSON.parse(this.store.read(key) || "{}") as Record<string, any>; } catch { return {}; } };
    const today = localDay(now);
    const start = settings();
    if (!start.daily || (!start.requested && start.last?.day === today)) return;
    this.summarising = true;
    const account = this.store.accountId;
    // Each note version already summarised, by id, kept out of the
    // extension's settings. A version is marked only after a run succeeds,
    // and a note that syncs in late with an older date is still unmarked.
    const sentKey = `personal_summary_sent:${this.store.accountId}`;
    const floor = now.getTime() - SUMMARY_DAYS * 86_400_000;
    let sent: Record<string, string> = {};
    try { sent = JSON.parse(this.store.read(sentKey) || "{}"); } catch { /* start over */ }
    let outcome: { error?: string; changed: number; kept: number };
    try {
      const run = await this.summarise(ext, sent, floor);
      sent = Object.fromEntries(Object.entries({ ...sent, ...run.sent }).filter(([, at]) => Date.parse(at) > floor));
      this.store.write(sentKey, JSON.stringify(sent));
      outcome = { changed: run.changed, kept: run.kept };
    } catch (e) {
      outcome = { error: (e as Error).message || "The update failed.", changed: 0, kept: 0 };
    } finally {
      this.summarising = false;
    }
    // The settings and sent notes are the workspace's, not the one opened since.
    if (this.store.accountId !== account) return;
    // Written on failure too, so a broken model is tried once a day, not on every change.
    this.store.write(key, JSON.stringify({ ...settings(), requested: null, last: { day: today, at: now.toISOString(), ...outcome } }));
    if (outcome.changed) this.store.extensionRecordsVersion++;
    this.changed();
  }

  // Oldest changes first, so a backlog over SUMMARY_NOTES or SUMMARY_CHARS
  // carries over to the next day instead of being skipped.
  private async summarise(ext: Running, done: Record<string, string>, floor: number) {
    const call = (method: string, args: unknown[]) => HANDLERS[method].call(this, ext, args) as Promise<any>;
    const notes = [...this.store.pages.values()]
      .filter((p) => (p.kind ?? "page") === "page" && !p.template && !p.archived_at && p.updated_at && Date.parse(p.updated_at) > floor && done[p.id] !== p.updated_at)
      .sort((a, b) => Date.parse(a.updated_at!) - Date.parse(b.updated_at!))
      .slice(0, SUMMARY_NOTES);
    // A note deleted since the last sync is skipped; any other failure ends the run.
    const pagesLoaded = await Promise.all(notes.map((p) => this.store.loadPage(p.id).catch((e) => {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    })));
    // `order` is every note looked at, `at[i]` where loaded note i sits in it.
    const order: Page[] = [];
    const at: number[] = [];
    const loaded: { id: string; title: string; body: string; updated_at: string | null }[] = [];
    let total = 0;
    for (const [i, note] of notes.entries()) {
      const page = pagesLoaded[i];
      const body = typeof page?.body === "string" ? cutChars(page.body.trim(), SUMMARY_NOTE_CHARS) : "";
      const title = (page?.title ?? "").trim();
      const size = Array.from(title).length + Array.from(body).length;
      if (body && total + size > SUMMARY_CHARS) break;
      order.push(note);
      if (!body) continue;
      total += size;
      at.push(order.length - 1);
      loaded.push({ id: note.id, title, body, updated_at: note.updated_at ?? null });
    }
    // Marks the notes up to the first of `loaded` not sent, so the rest go next time.
    const sentUpTo = (count: number) => Object.fromEntries(order.slice(0, count < loaded.length ? at[count] : order.length).map((n) => [n.id, n.updated_at!]));
    if (!loaded.length) return { changed: 0, kept: 0, sent: sentUpTo(0) };

    // The route takes at most 200 pages and 200 relationships.
    const [pages, relationships, briefings] = await Promise.all(["pages", "relationships", "briefing"].map((c) => call("records.list", [c, { limit: 200 }]))) as StoredRecord[][];
    const peopleExt = this.running.get("people");
    const people = peopleExt
      ? (await (HANDLERS["records.list"].call(this, peopleExt, ["people", { limit: 500 }]) as Promise<StoredRecord[]>).catch(() => []))
      : [];
    const brief = briefings[0] ?? null;
    const s = (v: unknown) => (typeof v === "string" ? v : "");
    const request = {
      pages: pages.map((r) => ({ id: r.id, title: s(r.data?.title), section: s(r.data?.section), summary: s(r.data?.summary), headings: headings(s(r.data?.body)) })),
      relationships: relationships.map((r) => ({ id: r.id, ref: s(r.data?.ref), kind: s(r.data?.kind), since: s(r.data?.since) || null })),
      people: people.flatMap((r) => (s(r.data?.name) ? [{ ref: `people/${r.id}`, name: s(r.data?.name) }] : []))
    };
    // The plan step sees the index and names what to open; the write step
    // gets that text and answers the changes.
    const ask = async (batch: typeof loaded) => {
      const plan = await this.store.api.personalSummary<PersonalSummaryPlan>({ step: "plan", notes: batch, ...request });
      let budget = SUMMARY_OPEN_CHARS;
      const open = (ids: string[], text: (id: string) => string, max: number) => {
        const picked = new Map<string, string>();
        for (const id of ids.slice(0, SUMMARY_OPEN)) {
          const body = cutChars(text(id).trim(), max);
          const size = Array.from(body).length;
          if (size > budget) break;
          budget -= size;
          picked.set(id, body);
        }
        return picked;
      };
      const record = (rows: StoredRecord[], field: string) => (id: string) => s(rows.find((r) => r.id === id)?.data?.[field]);
      const openPages = open(plan.pages ?? [], record(pages, "body"), SUMMARY_PAGE_CHARS);
      const openRelationships = open(plan.relationships ?? [], record(relationships, "summary"), SUMMARY_RELATIONSHIP_CHARS);
      return this.store.api.personalSummary<PersonalSummaryAnswer>({
        step: "write",
        notes: batch,
        pages: request.pages.map((p) => (openPages.has(p.id) ? { ...p, body: openPages.get(p.id) } : p)),
        relationships: request.relationships.map((r) => (openRelationships.has(r.id) ? { ...r, summary: openRelationships.get(r.id) } : r)),
        people: request.people,
        briefing: brief ? { id: brief.id, body: s(brief.data?.body) } : null
      });
    };
    // An answer cut off at the model's output limit, or a request too big
    // for the route, is tried once more with the first half of the notes.
    let batch = loaded;
    let answer: PersonalSummaryAnswer;
    try {
      answer = await ask(batch);
    } catch (e) {
      if (!(e instanceof ApiError) || ![413, 502].includes(e.status) || batch.length < 2) throw e;
      batch = loaded.slice(0, Math.ceil(loaded.length / 2));
      answer = await ask(batch);
    }
    const sent = sentUpTo(batch.length);

    // Refs and sources add to what the record had; the model sees neither.
    // Caps are the manifest's.
    const union = (old: unknown, add: string[], cap: number) => [...new Set([...(Array.isArray(old) ? old : []), ...add])].slice(-cap);
    const clean = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== "" && !(Array.isArray(v) && !v.length)));
    // A relationship summary less than half as long as a long one likely
    // dropped part of it, so it keeps its old version. Pages change by
    // section, so the sections the model left out stay as they were.
    const shrunk = (old: unknown, next: string) => typeof old === "string" && old.length > 1000 && next.length < old.length / 2;
    let changed = 0;
    let kept = 0;
    // A new page named like one already there is skipped: a run that failed
    // part way through sends the same notes again the next day.
    const titled = (t: unknown) => s(t).trim().toLowerCase();
    const titles = new Set(pages.map((r) => titled(r.data?.title)));
    for (const p of answer.pages ?? []) {
      const old = p.id ? pages.find((r) => r.id === p.id) : null;
      if (!old && titles.has(titled(p.title))) continue;
      titles.add(titled(p.title));
      const body = applyEdits(s(old?.data?.body), p.edits ?? []);
      // Over the manifest's maxLength the save would fail every run.
      if (body.length > SUMMARY_PAGE_CHARS) { kept++; continue; }
      const data = clean({ title: p.title, section: p.section, summary: p.summary ?? s(old?.data?.summary), body, refs: union(old?.data?.refs, p.refs, 100), sources: union(old?.data?.sources, p.sources, 500) });
      await (old ? call("records.update", ["pages", old.id, data]) : call("records.create", ["pages", data]));
      changed++;
    }
    for (const r of answer.relationships ?? []) {
      const old = r.id ? relationships.find((x) => x.id === r.id) : null;
      if (!old && relationships.some((x) => x.data?.ref === r.ref)) continue;
      if (old && shrunk(old.data?.summary, r.summary)) { kept++; continue; }
      const data = clean({ ref: r.ref, kind: r.kind, since: r.since, summary: r.summary, sources: union(old?.data?.sources, r.sources, 500) });
      await (old ? call("records.update", ["relationships", old.id, data]) : call("records.create", ["relationships", data]));
      changed++;
    }
    if (answer.briefing?.trim()) {
      await (brief ? call("records.update", ["briefing", brief.id, { body: answer.briefing }]) : call("records.create", ["briefing", { body: answer.briefing }]));
      changed++;
    }
    return { changed, kept, sent };
  }

  async deleteReference(entry: ReferenceEntry, recordId: string) {
    const ext = this.running.get(entry.extensionId);
    if (!ext) return;
    await HANDLERS["records.delete"].call(this, ext, [entry.collection, recordId]);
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
      const row = await this.store.api.get<{ ciphertext: string }>(`/extensions/${extensionId}/files/${fileHandle(handle).fileId}`);
      full = await openImage(extensionId, handle, row.ciphertext);
      if (!size) return remember(extensionId, handle, full);
    }
    const thumb = await thumbnail(full, size!);
    return thumb === full ? full : keep(THUMB_CACHE, THUMB_CACHE_SIZE, thumbKey, thumb);
  }

  // Notes that refer to an extension's record: the server finds them in the
  // bodies it can read, this device in the encrypted bodies it decrypted.
  async mentioning(extensionId: string, recordId: string): Promise<Page[]> {
    return notesLinking(this.store, `${extensionId}/${recordId}`);
  }

  // Records of running extensions that link `ref`, through the fields their
  // manifest's `links` name. Each collection is read as its extension, so
  // encrypted records are searched on the device; only the newest
  // LINK_SCAN_LIMIT of each are looked at.
  async recordsLinking(ref: string): Promise<Backlink[]> {
    const found = await Promise.all([...this.running.values()].flatMap((ext) => ext.manifest.links.map(async (link) => {
      // What one record links and how its backlink reads, or null when it
      // names no record to show.
      const entry = (id: string, data: Record<string, unknown>) => {
        const target = link.record ? [data[link.record]].flat()[0] : id;
        if (typeof target !== "string" || !/^[\w-]{1,64}$/.test(target)) return null;
        const title = typeof data[link.title] === "string" ? (data[link.title] as string).replace(/\s+/g, " ").trim() : "";
        const label = title.length > 80 ? `${title.slice(0, 79)}…` : title || ext.manifest.name;
        return { refs: link.fields.flatMap((f) => refsIn(data[f])), target: `${ext.manifest.id}/${target}`, label };
      };
      const keys = await this.collectionKeys(ext, link.collection);
      if (keys) {
        const rows = await linkIndexFor(this.store).linking({
          key: `${ext.manifest.id}/${link.collection} ${JSON.stringify(link)}`,
          api: ext.api,
          path: recordsPath(ext, link.collection),
          extensionId: ext.manifest.id,
          collection: link.collection,
          keys,
          entry
        }, ref).catch(() => []);
        return rows.map((e) => ({ ref: e.target, label: e.label, kind: "record" as const }));
      }
      const rows = await (HANDLERS["records.list"].call(this, ext, [link.collection, { limit: LINK_SCAN_LIMIT }]) as Promise<StoredRecord[]>).catch(() => []);
      return (Array.isArray(rows) ? rows : []).flatMap((row) => {
        const e = entry(row.id, row.data || {});
        return e && e.refs.includes(ref) ? [{ ref: e.target, label: e.label, kind: "record" as const }] : [];
      });
    })));
    return found.flat();
  }

  // The current label of a linked record, or null when it cannot be read:
  // the extension is off, the record is gone, or its key is locked.
  async currentReferenceLabel(extensionId: string, recordId: string, label: string): Promise<string | null> {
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

  // API ------------------------------------------------------------------------

  // Checks the scope, then runs the method. Public so tests can call it as
  // the sandbox would.
  async call(ext: Running | string, method: unknown, args: unknown[]): Promise<unknown> {
    const running = typeof ext === "string" ? this.running.get(ext) : ext;
    if (!running) throw new Error("the extension is not running");
    if (typeof method !== "string" || !Object.hasOwn(METHOD_SCOPES, method)) throw new Error(`unknown method ${JSON.stringify(method)}`);
    const scope = METHOD_SCOPES[method];
    if (scope && !running.manifest.scopes.includes(scope)) throw new ScopeError(running.manifest.name, scope);
    if (PLAIN_WRITES.has(method) && running.manifest.scopes.includes("read:notes")) await this.refusePlainCopy(method);
    return HANDLERS[method].call(this, running, args);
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

  private adoptTask(task: Task) {
    this.store.tasks.set(task.id, task);
    this.store.changed();
    return task;
  }

  // The device's keys when collection `name` is end-to-end encrypted. When
  // the list cannot load, the plain path runs; the server refuses plain
  // data for an encrypted collection, so nothing leaks that way.
  private async collectionKeys(ext: Running, name: unknown) {
    const keys = keysFor(this.store);
    try { await keys.ready(); } catch { return null; }
    return keys.encrypted(ext.manifest.id, String(name)) ? keys : null;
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
  async sealProposedRecord(tool: string, args: Record<string, unknown>, earlier: ProposedRecord[] = []) {
    const found = [...this.installed.values()].flatMap(({ manifest }) =>
      manifest.tools
        .filter((t) => t.action === "create" && `${manifest.id.replace(/-/g, "_")}_${t.name}` === tool)
        .map((t) => ({ manifest, collection: t.collection })))[0];
    if (!found) return null;
    const { manifest, collection } = found;
    const keys = keysFor(this.store);
    await keys.ready(true);
    if (!keys.encrypted(manifest.id, collection)) return null;
    const ext = this.running.get(manifest.id);
    if (!ext) throw new Error(`Turn on ${manifest.name} to accept this. Its records are end-to-end encrypted, and the running extension encrypts them.`);
    const declared = (manifest.collections[collection]?.schema as { properties?: Record<string, unknown> } | null)?.properties ?? {};
    const values = Object.fromEntries(Object.entries(args).filter(([key]) => key !== "id" && key !== "tags" && Object.hasOwn(declared, key)));
    const others = earlier.filter((r) => r.extension === manifest.id && r.collection === collection).map((r) => r.values);
    if (manifest.id === PERSONAL) await this.refusePersonalDuplicate(ext, collection, values, others);
    const record = await keys.seal(manifest.id, collection, crypto.randomUUID(), values);
    earlier.push({ extension: manifest.id, collection, values });
    return record;
  }

  // The assistant cannot read encrypted Personal records, so it may propose
  // one that is already there.
  private async refusePersonalDuplicate(ext: Running, collection: string, values: Record<string, unknown>, others: Record<string, unknown>[]) {
    const rows = await (HANDLERS["records.list"].call(this, ext, [collection, { limit: 200 }]) as Promise<StoredRecord[]>);
    const data = [...rows.map((row) => row.data || {}), ...others];
    const same = (a: unknown, b: unknown) => typeof a === "string" && typeof b === "string" && a.trim().toLowerCase() === b.trim().toLowerCase();
    if (collection === "briefing" && data.length) throw new Error("Personal already has a briefing. Skip this change and edit the briefing in Personal.");
    if (collection === "relationships" && data.some((d) => d.ref === values.ref)) throw new Error("Personal already has a relationship with this person. Skip this change.");
    if (collection === "pages" && data.some((d) => same(d.title, values.title))) throw new Error(`Personal already has a page called "${String(values.title).trim()}". Skip this change.`);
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

// One handler per method in spec.json; `this` is the host. The check after
// the table fails the build's tests when the spec names a method with none.
const HANDLERS: Record<string, Handler> = {
  "notes.list"() { return this.store.pageList.map(withoutBody); },
  "notes.get"(ext, [pageId]) { return this.fetchPage(ext, id(pageId)); },
  "notes.search"(_ext, [query]) { return this.store.localSearch(str(query, "query")).pages.map(withoutBody); },
  async "notes.mentioning"(ext, [recordId]) { return (await this.mentioning(ext.manifest.id, id(recordId))).map(withoutBody); },
  async "notes.create"(ext, [attrs]) {
    const a = pick(attrs, ["title", "body"], "note");
    const page = await ext.api.createPage(str(a.title, "title"), typeof a.body === "string" ? a.body : "");
    this.store.pages.set(page.id, page);
    this.store.changed();
    return page;
  },
  async "notes.update"(ext, [pageId, attrs]) {
    const page = await ext.api.updatePage(id(pageId), pick(attrs, ["title", "body", "tag_names"], "changes"));
    this.store.pages.set(page.id, page);
    this.store.changed();
    return page;
  },
  "tasks.list"() {
    const tasks = [...this.store.tasks.values()];
    return [...tasks.filter((t) => t.status !== "done"), ...tasks.filter((t) => t.status === "done")];
  },
  "tasks.get"(_ext, [taskId]) {
    const task = this.store.tasks.get(id(taskId));
    if (!task) throw new Error("no such task");
    return task;
  },
  async "tasks.create"(ext, [attrs]) {
    const a = pick(attrs, ["title", "notes", "due_on", "scheduled_at", "priority", "project_id", "tags"], "task");
    str(a.title, "title");
    return this.adoptTask(await ext.api.createTask(a as Partial<Task>));
  },
  async "tasks.update"(ext, [taskId, attrs]) {
    const a = pick(attrs, ["title", "notes", "due_on", "scheduled_at", "priority", "project_id", "tags"], "changes");
    return this.adoptTask(await ext.api.updateTask(id(taskId), a as Partial<Task>));
  },
  async "tasks.complete"(ext, [taskId]) { return this.adoptTask(await ext.api.completeTask(id(taskId))); },
  async "tasks.reopen"(ext, [taskId]) { return this.adoptTask(await ext.api.reopenTask(id(taskId))); },
  // Calendar events go through the app's own session, which seals their
  // text when the workspace encrypts its calendar; the host keeps each
  // extension to its own events.
  async "calendar.list"(ext, [options]) {
    const o = options == null ? {} : obj(options, "options");
    return this.store.api.extensionEvents(ext.manifest.id, o.record_id == null ? {} : { record_id: id(o.record_id) });
  },
  async "calendar.create"(ext, [attrs]) {
    const a = eventAttrs(attrs);
    str(a.title, "title");
    return this.store.api.createEvent({ location: "", meeting_url: "", description: "", ...a, extension_id: ext.manifest.id });
  },
  async "calendar.update"(ext, [eventId, attrs]) {
    const current = await ownEvent(this.store, ext, eventId);
    const a = eventAttrs(attrs);
    const text = ["title", "location", "meeting_url", "description"].some((f) => f in a)
      ? { title: current.title, location: current.location ?? "", meeting_url: current.meeting_url ?? "", description: current.description ?? "", record_refs: current.record_refs ?? [] }
      : {};
    return this.store.api.updateEvent(current.id, { ...text, ...a });
  },
  async "calendar.delete"(ext, [eventId]) {
    await this.store.api.deleteEvent((await ownEvent(this.store, ext, eventId)).id);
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
  async "tags.list"() {
    const uses: TagUse[] = await this.store.api.tagUses();
    return uses.filter((t) => t.uses > 0).sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name)).map((t) => ({ name: t.name, count: t.uses }));
  },
  "workspace.info"() { return { name: this.store.workspaceName, user: this.store.userName, timezone: this.store.pref("timezone") }; },
  "workspace.layout"() { return this.store.preferences.layout ?? null; },
  "workspace.view"() { return this.view?.() || NO_VIEW; },
  "workspace.open"(ext, [route]) {
    if (!ext.commandsRunning) throw new Error("workspace.open only works while one of the extension's commands runs");
    const r = str(route, "route");
    if (!ROUTE.test(r)) throw new Error("route must look like today or page/<id>");
    this.open?.(r);
  },
  // The server refuses an extension's own token here, so these go with the
  // member's session, for a workflow the manifest declares.
  async "workflows.ensure"(ext, [key]) {
    if (!ext.commandsRunning) throw new Error("workflows.ensure only works while one of the extension's commands or a view's action runs");
    const declared = manifestWorkflow(ext, key);
    return workflowStatus(await this.store.api.ensureWorkflow(ext.manifest.id, declared.id));
  },
  async "workflows.status"(ext, [key]) {
    const declared = manifestWorkflow(ext, key);
    const workflows: Workflow[] = await this.store.api.workflows();
    const found = workflows.find((w) => w.extension?.id === ext.manifest.id && w.extension.key === declared.id);
    return found ? workflowStatus(found) : null;
  },
  "settings.get"(ext) {
    try { return JSON.parse(this.store.read(`ext_settings:${this.store.accountId}:${ext.manifest.id}`) || "{}"); } catch { return {}; }
  },
  "settings.set"(ext, [values]) {
    const json = JSON.stringify(obj(values, "settings"));
    if (json.length > SETTINGS_LIMIT) throw new Error(`settings are larger than ${SETTINGS_LIMIT / 1024} KB`);
    this.store.write(`ext_settings:${this.store.accountId}:${ext.manifest.id}`, json);
    if (ext.manifest.id === PERSONAL) queueMicrotask(() => void this.dailySummary());
    return JSON.parse(json);
  },
  // An end-to-end encrypted collection reaches the server as ciphertext:
  // this device decrypts what it reads, searches it here, and encrypts
  // what it writes.
  async "records.list"(ext, [name, options]) {
    const o = options == null ? {} : obj(options, "options");
    const path = recordsPath(ext, name);
    const tag = typeof o.tag === "string" && o.tag.trim() ? o.tag : undefined;
    const onDevice = async (keys: CollectionKeys) => search(await keys.openAll(await keys.readAll(ext.api, ext.manifest.id, String(name))), {
      query: typeof o.query === "string" ? o.query : undefined, filter: o.filter == null ? undefined : obj(o.filter, "filter"), tag,
      limit: typeof o.limit === "number" ? o.limit : undefined, offset: typeof o.offset === "number" ? o.offset : undefined
    });
    const keys = await this.collectionKeys(ext, name);
    if (keys) return onDevice(keys);
    const query: Record<string, string> = {};
    if (typeof o.query === "string" && o.query) query.query = o.query;
    if (o.filter != null) query.filter = JSON.stringify(obj(o.filter, "filter"));
    if (tag) query.tag = tag;
    if (typeof o.limit === "number") query.limit = String(o.limit);
    if (typeof o.offset === "number") query.offset = String(o.offset);
    const rows = await ext.api.get<StoredRecord[]>(path, query);
    if (Array.isArray(rows) && rows.some((r) => r?.ciphertext != null)) return onDevice(await this.sealedKeys(ext, name));
    return rows;
  },
  async "records.get"(ext, [name, recordId]) {
    const row = await ext.api.get<StoredRecord>(`${recordsPath(ext, name)}/${id(recordId)}`).catch((e) => {
      throw e instanceof ApiError && e.status === 404 ? new Error("not found") : e;
    });
    const keys = await this.collectionKeys(ext, name) ?? (row?.ciphertext != null ? await this.sealedKeys(ext, name) : null);
    return keys ? keys.open(row) : row;
  },
  async "records.create"(ext, [name, data, options]) {
    const path = recordsPath(ext, name);
    const tags = tagOption(options);
    const wanted = options == null || obj(options, "options").id === undefined ? null : id(obj(options, "options").id);
    const keys = await this.collectionKeys(ext, name);
    if (!keys) return ext.api.post(path, { data: obj(data, "data"), ...tags, ...(wanted && { id: wanted }) });
    const values = obj(data, "data");
    const row = await ext.api.post<StoredRecord>(path, { ...await keys.seal(ext.manifest.id, String(name), wanted ?? crypto.randomUUID(), values), ...tags });
    return withData(row, values);
  },
  async "records.update"(ext, [name, recordId, data, options]) {
    const path = `${recordsPath(ext, name)}/${id(recordId)}`;
    const tags = tagOption(options);
    const keys = await this.collectionKeys(ext, name);
    if (!keys) return ext.api.patch(path, { data: obj(data, "data"), ...tags });
    const current = await keys.open(await ext.api.get<StoredRecord>(path));
    const merged = Object.fromEntries(Object.entries({ ...current.data, ...obj(data, "data") }).filter(([, v]) => v != null));
    const { ciphertext, key_version } = await keys.seal(ext.manifest.id, String(name), current.id, merged);
    const row = await ext.api.patch<StoredRecord>(path, { ciphertext, key_version, ...tags });
    return withData(row, merged);
  },
  async "records.delete"(ext, [name, recordId]) { await ext.api.delete(`${recordsPath(ext, name)}/${id(recordId)}`); },
  async "files.put"(ext, [image]) {
    const sealed = await sealImage(ext.manifest.id, image);
    await ext.api.post(filesPath(ext), { id: sealed.fileId, ciphertext: sealed.ciphertext });
    remember(ext.manifest.id, sealed.handle, image as string);
    return sealed.handle;
  },
  async "files.get"(ext, [handle]) {
    const hit = cached(ext.manifest.id, handle);
    if (hit) return hit;
    const row = await ext.api.get<{ ciphertext: string }>(`${filesPath(ext)}/${fileHandle(handle).fileId}`);
    return remember(ext.manifest.id, handle as string, await openImage(ext.manifest.id, handle, row.ciphertext));
  },
  async "files.delete"(ext, [handle]) {
    await ext.api.delete(`${filesPath(ext)}/${fileHandle(handle).fileId}`);
    forgetImage(ext.manifest.id, handle);
  }
};

function manifestWorkflow(ext: Running, key: unknown) {
  const declared = ext.manifest.workflows.find((w) => w.id === key);
  if (!declared) throw new Error(`the manifest declares no workflow ${JSON.stringify(key)}`);
  return declared;
}

// What an extension sees of its workflow: never the member's other fields.
function workflowStatus(w: Workflow): ExtensionWorkflowStatus {
  const keyed = !!w.key && !w.key.expired;
  return {
    enabled: w.enabled,
    runs_on: w.runs_on === "device" && !keyed ? "device" : "server",
    due: !!w.due,
    last_run: w.last_run ? { at: w.last_run.at, status: w.last_run.status, error: w.last_run.error } : null
  };
}

// A toast is plain text the app shows itself; its button can only run one
// of the view's actions.
function viewToast(toast: ViewResult["toast"]): ViewToast | null {
  const t = typeof toast === "string" ? { text: toast } : toast && typeof toast === "object" ? toast : null;
  if (!t || typeof t.text !== "string" || !t.text.trim()) return null;
  const u = t.undo && typeof t.undo === "object" && typeof t.undo.action === "string" && t.undo.action ? t.undo : null;
  return {
    text: t.text.slice(0, TOAST_LIMIT),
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

const EVENT_FIELDS = ["title", "starts_at", "ends_at", "all_day", "location", "meeting_url", "description", "recurrence", "record_id", "tags"];
function eventAttrs(attrs: unknown) {
  const a = pick(attrs, EVENT_FIELDS, "event") as Partial<CalendarEvent>;
  if (a.recurrence != null && a.recurrence !== "yearly") throw new Error("recurrence must be \"yearly\" or null");
  if (a.record_id != null) id(a.record_id);
  return a;
}

async function ownEvent(store: Store, ext: Running, eventId: unknown) {
  const wanted = str(eventId, "id");
  // By id, since the list of all of an extension's events stops at 200.
  const event = (await store.api.extensionEvents(ext.manifest.id, { id: wanted })).find((e) => e.id === wanted);
  if (!event) throw new Error(`${ext.manifest.name} has no event ${JSON.stringify(eventId)}`);
  return event;
}

// Files: images only, each encrypted under a key of its own that lives in
// the extension's record as part of the handle (`<fileId>#<key>`).
const IMAGE_URL = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/;
const IMAGE_TYPE = /^image\/(?:png|jpeg|webp|gif)$/;
const FILE_HANDLE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})#([A-Za-z0-9_-]{43})$/i;
const MAX_FILE_BYTES = 1024 * 1024;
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
  if (body.length > MAX_FILE_BYTES) throw new Error("the image is larger than 1 MB");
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
  let s = "";
  for (let i = split + 1; i < plain.length; i += 0x8000) s += String.fromCharCode(...plain.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(s)}`;
}

// Opened images by extension and handle: a view draws again after every
// action. Keyed by extension too, so a handle copied into another extension
// does not skip the server's check.
const IMAGE_CACHE = new Map<string, string>();
const IMAGE_CACHE_SIZE = 100;
// Thumbnails are a few kilobytes each, so a whole list of them fits.
const THUMB_CACHE = new Map<string, string>();
const THUMB_CACHE_SIZE = 2000;
const cached = (extensionId: string, handle: unknown) => IMAGE_CACHE.get(`${extensionId} ${handle}`);
function remember(extensionId: string, handle: string, url: string) {
  return keep(IMAGE_CACHE, IMAGE_CACHE_SIZE, `${extensionId} ${handle}`, url);
}
function keep(cache: Map<string, string>, limit: number, key: string, url: string) {
  cache.set(key, url);
  if (cache.size > limit) cache.delete(cache.keys().next().value!);
  return url;
}
function forgetImage(extensionId: string, handle: unknown) {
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
function recordsPath(ext: Running, name: unknown) {
  const collection = str(name, "collection");
  if (!Object.hasOwn(ext.manifest.collections, collection)) throw new Error(`${ext.manifest.name} declares no collection ${JSON.stringify(collection)}`);
  return `/extensions/${ext.manifest.id}/records/${collection}`;
}

for (const name of Object.keys(METHOD_SCOPES)) {
  if (!(name in HANDLERS)) throw new Error(`spec.json names ${name} but the host has no handler for it`);
}

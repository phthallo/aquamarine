import { createSignal, onMount, For, Show } from "solid-js";
import type { Store } from "../../store";
import type { AccessEdit, AgentAccess, AiAction, Device } from "../../types";
import { AddRow } from "~/ui/add-row";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import { Facts } from "~/ui/facts";
import { Switch, SwitchControl, SwitchLabel, SwitchThumb } from "~/ui/switch";
import { ApiError } from "../../api";
import { dropped } from "../../keep_focus";
import { attempt, errorText, notice, noticePartly } from "../../notify";
import { fmtDate, fmtRelative, workspaceDate } from "../../format";
import { shownSummary } from "../../ai_session";
import { CORE, keysFor } from "../../collection_keys";
import { hostFor } from "../../extensions/hosts";
import { confirm } from "../confirm";
import { openExternal } from "../../platform";
import { openedAgent, setOpenedAgent } from "../../access_words";
import { useNow } from "../../solid";
import { AgentInstructions } from "./agent_instructions";
import { AccessFields, accessWords, edited, LevelControl, levelIn, reachesNothing } from "./agent_access";
import { AllowedRows, allowedLines } from "./agent_allowed";
import { removeItem, Row, Secret, SettingsList, SwitchRow, undoAdd, useLoad, usePaging } from "./row";

const SHARES = "Lets an MCP client with this token see the screen you are on, your Now task and what changed since you were last here";

// 0 is never.
const IDLE_DAYS = [[30, "30 days"], [90, "90 days"], [365, "1 year"], [0, "Never"]] as const;
const EXPIRY_DAYS = [7, 30, 90, 365];

// Scope families a token with keys can be given, as `read:<family>` and `write:<family>`.
type Family = "notes" | "calendar" | "extensions";
const familyScopes = (family: Family, write: boolean) => write ? [`read:${family}`, `write:${family}`] : [`read:${family}`];
const SUGGEST: AgentAccess = { level: "suggest", areas: {} };

const extensionName = (store: Store, id: string) => hostFor(store)?.encryptable().find((s) => s.id === id)?.manifest.name || id;

// The area and verb of the scopes that aren't `<verb>:<area>`.
const OTHER_SCOPES: Record<string, [string, string]> = {
  "browser:tasks": ["browser tasks", "run"],
  "propose:workflows": ["workflows", "suggest"],
  "write:settings:theme": ["saved themes", "add"]
};

// What each area allows, such as ["notes", ["read", "change"]]. The area of
// `read:extensions:recipes` is "extensions:recipes".
function scopeAreas(d: Device) {
  const verbs = new Map<string, string[]>();
  for (const scope of d.scopes || []) {
    const colon = scope.indexOf(":");
    const [area, verb] = OTHER_SCOPES[scope] || [scope.slice(colon + 1), scope.slice(0, colon)];
    verbs.set(area, [...(verbs.get(area) || []), verb === "write" ? "change" : verb]);
  }
  return [...verbs];
}

// "notes (read and change)", "Recipes extension (read)".
function areaName(store: Store, [area, verbs]: [string, string[]]) {
  const [family, id] = area.split(":");
  return `${family === "extensions" && id ? `${extensionName(store, id)} extension` : area} (${verbs.join(" and ")})`;
}
// More than this many are counted in the row and listed when it is opened.
const AREAS_IN_LINE = 2;

function areaList(store: Store, d: Device) {
  const areas = scopeAreas(d);
  if (areas.length <= AREAS_IN_LINE) return undefined;
  return (
    <details>
      <summary aria-label={`Limited to ${areas.length} areas, ${label(d)}`}>Limited to {areas.length} areas</summary>
      <ul><For each={areas}>{(area) => <li>{areaName(store, area)}</li>}</For></ul>
    </details>
  );
}

// "Firefox on Linux" from a user agent; the raw string is kept for its tooltip.
export function browserName(agent: string | null) {
  if (!agent) return "Browser";
  const browser = /Edg\//.test(agent) ? "Edge" : /OPR\/|Opera/.test(agent) ? "Opera" : /Firefox\//.test(agent) ? "Firefox"
    : /Chrome\/|CriOS\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "Browser";
  const system = /Android/.test(agent) ? "Android" : /iPhone|iPad|iPod/.test(agent) ? "iOS" : /Windows/.test(agent) ? "Windows"
    : /Mac OS X|Macintosh/.test(agent) ? "macOS" : /CrOS/.test(agent) ? "ChromeOS" : /Linux/.test(agent) ? "Linux" : null;
  return system ? `${browser} on ${system}` : browser;
}

const label = (d: Device) => d.kind === "browser" ? browserName(d.user_agent) : d.name || (d.kind === "extension" ? "Extension" : "Device");
// This device first, then the most recently used.
const byUse = (a: Device, b: Device) => Number(b.current) - Number(a.current) || (b.last_used_at || b.created_at).localeCompare(a.last_used_at || a.created_at);

// A collection as people know it, such as "People's people".
function collectionName(store: Store, ext: string, collection: string) {
  if (ext === CORE) return collection === "pages" ? "Notes" : "Calendar event text";
  return `${extensionName(store, ext)}'s ${collection}`;
}

function meta(store: Store, d: Device) {
  const parts = [d.current ? "This device" : `added ${fmtRelative(d.created_at)}`];
  if (d.last_used_at) parts.push(`used ${fmtRelative(d.last_used_at)}${d.last_used_ip ? ` from ${d.last_used_ip}` : ""}`);
  if (d.expires_at) parts.push(`expires ${fmtDate(workspaceDate(d.expires_at))}`);
  const areas = d.access ? [] : scopeAreas(d);
  if (!d.access && d.scopes && !areas.length) parts.push("no access");
  else if (areas.length && areas.length <= AREAS_IN_LINE) parts.push(`limited to ${areas.map((a) => areaName(store, a)).join(", ")}`);
  if (d.collection_keys?.length) parts.push(`keys for ${d.collection_keys.map((k) => collectionName(store, k.extension_id, k.collection)).join(", ")}`);
  if (d.kind === "browser" && d.ip_address && !d.last_used_ip) parts.push(`from ${d.ip_address}`);
  return parts.join(", ");
}

// Device tokens and browser sessions of the signed-in identity. A new
// token is shown once, right after it is made.
export function Devices(props: { store: Store }) {
  const { value: list, setValue: setDevices, error, load } = useLoad(() => props.store.api.devices());
  const devices = (): Device[] => list() || [];
  const [token, setToken] = createSignal<string | null>(null);
  const [adding, setAdding] = createSignal(SUGGEST);
  const api = () => props.store.api;
  const keys = () => keysFor(props.store);
  // Signing out warns about a device approved for the account key, which
  // needs the key list read.
  onMount(() => { keys().ready(true).catch(() => {}); });

  // Runners have their own group. Extensions make their own tokens, so
  // theirs sit apart, folded, under the ones the member made.
  const apps = () => devices().filter((d) => d.kind !== "browser" && d.kind !== "runner" && d.kind !== "extension").sort(byUse);
  const extensions = () => devices().filter((d) => d.kind === "extension").sort(byUse);
  const browsers = () => devices().filter((d) => d.kind === "browser").sort(byUse);
  async function add(name: string) {
    if (reachesNothing(adding())) return "Choose at least one kind of access.";
    try {
      const device = await api().createDevice(name, adding());
      setToken(device.token || null);
      setDevices([device, ...devices()]);
      setAdding(SUGGEST);
      undoAdd(`Added ${name}`, async () => {
        await api().deleteDevice(device.id);
        setDevices(devices().filter((d) => d.id !== device.id));
        setToken(null);
      }, { made: device, keys: ["access", "idle_days", "share_context"], read: () => api().devices() });
    } catch (e) {
      return errorText(e);
    }
  }

  // What was asked for, until the server answers. The answer goes into the
  // device in place: a new object in the list would draw its row again and
  // close an open list of areas.
  const [asked, setAsked] = createSignal<Record<string, boolean | undefined>>({});
  const shares = (d: Device) => asked()[d.id] ?? !!d.share_context;
  async function shareContext(d: Device, on: boolean) {
    setAsked({ ...asked(), [d.id]: on });
    await attempt(async () => {
      await whileSignedIn(d, () => api().shareContext(d.id, on));
      d.share_context = on;
      // Shows it when "Try again" in the failure note got this answer.
      setAsked({ ...asked() });
    });
    // A later click may still be waiting for its answer.
    if (asked()[d.id] === on) setAsked({ ...asked(), [d.id]: undefined });
  }

  // What was changed for an agent and has no answer yet, oldest first. Its
  // row shows them at once, on what the server last answered. The device
  // keeps its object, as above.
  type Change = { device: Device; access?: AccessEdit; idleDays?: number };
  const [unsaved, setUnsaved] = createSignal<Change[]>([]);
  const changesOf = (d: Device) => unsaved().filter((c) => c.device === d);
  const accessOf = (d: Device) => changesOf(d).reduce((access, c) => (c.access ? edited(access, c.access) : access), d.access!);
  // Full access has none, so a change of level can bring it or take it.
  const idleDays = (d: Device) => changesOf(d).reduce((days, c) => c.idleDays ?? days, d.idle_days);
  // One at a time, so the last choice is the one that stays.
  let saving: Promise<unknown> = Promise.resolve();
  function change(change: Change) {
    const d = change.device;
    setUnsaved([...unsaved(), change]);
    saving = saving.then(async () => {
      if (devices().includes(d)) await attempt(() => whileSignedIn(d, async () => {
        if (change.access) {
          const { access, idle_days } = await api().changeAccess(d.id, change.access);
          Object.assign(d, { access, idle_days });
        } else {
          await api().setIdleDays(d.id, change.idleDays!);
          d.idle_days = change.idleDays;
        }
      }));
      setUnsaved(unsaved().filter((c) => c !== change));
    });
  }

  // Takes a row off the list when the server no longer has its session.
  async function whileSignedIn(d: Device, save: () => Promise<unknown>) {
    try {
      await save();
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e;
      const focus = besideRow(d);
      setDevices(devices().filter((x) => x !== d));
      focus();
      notice({ kind: "failed", text: `${label(d)} was already signed out.` });
    }
  }

  // What was answered for each agent, read again after a change of it: the device keeps
  // its object, as above.
  const now = useNow();
  const [allowed, setAllowed] = createSignal<Record<string, Device["allowed"]>>({});
  const shownOf = (d: Device): Device => ({ ...d, allowed: d.id in allowed() ? allowed()[d.id] : d.allowed });
  const readAllowed = () => attempt(async () => setAllowed(Object.fromEntries((await api().devices()).map((d) => [d.id, d.allowed]))));

  // Each row's own control: an agent's line, or the Sign out of a plain row.
  const controls = new Map<Device, HTMLElement>();
  const own = (d: Device) => (el: HTMLElement) => { controls.set(d, el); };
  // Focuses the row after `d`'s, or the one before, once `d`'s has gone.
  function besideRow(d: Device) {
    const group = controls.get(d)?.closest(".group");
    const rows = [...controls.values()].filter((el) => el.isConnected && group?.contains(el))
      .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    const at = rows.indexOf(controls.get(d)!);
    return () => {
      controls.delete(d);
      const next = [...rows.slice(at + 1), ...rows.slice(0, Math.max(at, 0)).reverse()].find((el) => el.isConnected);
      if (dropped()) (next ?? group?.querySelector<HTMLElement>(".add-row input"))?.focus();
    };
  }

  async function signOut(d: Device) {
    const keyDevice = keys().identity?.devices.some((x) => x.id === d.id && x.approved);
    const body = keyDevice ? "This device was approved for the account key and may still hold it. To remove its access to encrypted data, revoke it under Settings, Encryption instead." : undefined;
    let focus = () => {};
    await removeItem(d, setDevices, { title: `Sign out ${label(d)}?`, body, action: "Sign out" }, async () => {
      await api().deleteDevice(d.id);
      focus = besideRow(d);
    }, () => focus());
  }

  // Signs a token that carries keys out and moves every collection it had a
  // key for to a new key, so a copy of the old key opens nothing written
  // later. Approved devices are revoked under Encryption instead.
  async function revokeAndRekey(d: Device) {
    const held = [...new Set((d.collection_keys || []).map((k) => `${k.extension_id}/${k.collection}`))];
    const names = held.map((pair) => collectionName(props.store, ...(pair.split("/") as [string, string])));
    const ok = await confirm(`Sign out ${label(d)} and replace its keys?`, {
      body: `${held.includes(`${CORE}/pages`) ? await keys().versionsMoved() : ""}${names.join(", ")} get new keys and are re-encrypted on this device. Every other device and token that keeps access gets the new keys.`,
      action: "Sign out and replace keys", danger: true
    });
    if (!ok) return;
    // The token is signed out with the last one, so a failure part way
    // leaves it listed here to try again.
    await attempt(async () => {
      for (const [i, pair] of held.entries()) {
        const [ext, c] = pair.split("/");
        await keys().moveToNewKey(ext, c, i === held.length - 1 ? [d.id] : []);
      }
    });
    load();
  }

  const connectDocs = () => new URL("/docs/mcp#connecting", props.store.server || location.origin).href;
  function openConnectDocs(e: MouseEvent) {
    e.preventDefault();
    attempt(() => openExternal(connectDocs()));
  }

  return (
    <>
      <div class="group">
        <h2>Apps and tokens</h2>
        <AgentInstructions store={props.store} />
        <SettingsList items={list() && apps()} error={error()} retry={load} empty="No device tokens" label="Apps and tokens">{(d) => d.access ? (
          <details class="agent" ref={(el) => { if (openedAgent() === d.id) { el.open = true; setOpenedAgent(null); onMount(() => requestAnimationFrame(() => el.scrollIntoView?.({ block: "nearest" }))); } }}>
            <summary ref={own(d)}>
              <span class="agent-name">
                <span class="agent-label">{label(d)}</span>
                <span class="hint">{d.last_used_at ? `used ${fmtRelative(d.last_used_at)}` : "never used"}</span>
              </span>
              <span class="hint">{accessWords(accessOf(d), allowedLines(shownOf(d), now()).length)}</span>
            </summary>
            <AccessFields access={accessOf(d)} full={d.access.level === "full" || accessOf(d).level === "full"} keys={d.carries_keys} extension={(id) => extensionName(props.store, id)} onChange={(access) => change({ device: d, access })} />
            <AllowedRows store={props.store} device={shownOf(d)} own={(area) => levelIn(accessOf(d), area)} reload={readAllowed} />
            <Show when={idleDays(d) != null}>
              <Row label="Sign out when unused for" for={`idle-${d.id}`}>
                <select id={`idle-${d.id}`} value={idleDays(d)} onChange={(e) => change({ device: d, idleDays: Number(e.currentTarget.value) })}>
                  <For each={IDLE_DAYS}>{([days, name]) => <option value={days}>{name}</option>}</For>
                </select>
              </Row>
            </Show>
            <SwitchRow label="Share context" title={SHARES} checked={shares(d)} onChange={(on) => shareContext(d, on)} />
            <Row label="Token" hint={meta(props.store, d)}>
              <div class="row">
                <Show when={d.carries_keys && d.collection_keys?.length && keys().desktop}>
                  <Button size="sm" variant="outline" onClick={() => revokeAndRekey(d)}>Replace keys</Button>
                </Show>
                <Button size="sm" variant="outline" onClick={() => signOut(d)}>Sign out</Button>
              </div>
            </Row>
          </details>
        ) : (
          <Row label={label(d)} hint={meta(props.store, d)} detail={areaList(props.store, d)}>
            <div class="row">
              <Show when={!d.current}>
                <Switch class="row share-context" checked={shares(d)} onChange={(on) => shareContext(d, on)} title={SHARES}>
                  <SwitchControl size="sm"><SwitchThumb /></SwitchControl>
                  <SwitchLabel>Share context</SwitchLabel>
                </Switch>
              </Show>
              <Show when={!d.current && d.carries_keys && d.collection_keys?.length && keys().desktop}>
                <Button size="sm" variant="outline" onClick={() => revokeAndRekey(d)}>Replace keys</Button>
              </Show>
              <Show when={!d.current}><Button ref={own(d)} size="sm" variant="outline" onClick={() => signOut(d)}>Sign out</Button></Show>
            </div>
          </Row>
        )}</SettingsList>
        <AddRow label="Add a device token" placeholder="Device name, such as Work laptop" maxLength={60} onAdd={add} details={() => (
            <AccessFields access={adding()} full extension={(id) => extensionName(props.store, id)} onChange={(edit) => setAdding(edited(adding(), edit))} />
        )} />
        {/* Under the add row, so the list above it stays where it was. */}
        <Show when={token()}>
          <Row label="New token" hint="Shown once" block>
            <Secret value={token()!} />
          </Row>
        </Show>
        <div class="row"><a class="text-sm" href={connectDocs()} onClick={openConnectDocs}>Connect an AI client</a></div>
        <Show when={extensions().length}>
          <details class="token-group">
            <summary>Extension tokens ({extensions().length})</summary>
            <For each={extensions()}>{(d) => (
              <Row label={label(d)} hint={meta(props.store, d)} detail={areaList(props.store, d)}>
                <Button ref={own(d)} size="sm" variant="outline" onClick={() => signOut(d)}>Sign out</Button>
              </Row>
            )}</For>
          </details>
        </Show>
      </div>
      <Show when={browsers().length}>
        <div class="group">
          <h2>Browsers</h2>
          <For each={browsers()}>{(d) => (
            <Row label={label(d)} hint={meta(props.store, d)}>
              <Show when={!d.current}><Button ref={own(d)} size="sm" variant="outline" onClick={() => signOut(d)}>Sign out</Button></Show>
            </Row>
          )}</For>
        </div>
      </Show>
    </>
  );
}

// How an MCP client connects, tokens that carry keys to end-to-end
// encrypted collections, and the changes MCP clients made, which can be
// undone here.
export function McpAccess(props: { store: Store }) {
  const api = () => props.store.api;
  const keys = () => keysFor(props.store);
  const [changes, setChanges] = createSignal<AiAction[]>([]);
  const [encrypted, setEncrypted] = createSignal<[string, string][]>([]);
  const [token, setToken] = createSignal<string | null>(null);
  const [chosen, setChosen] = createSignal<string[]>([]);
  const [writes, setWrites] = createSignal(false);
  const [days, setDays] = createSignal(30);
  const loadChanges = () => attempt(async () => setChanges(await api().mcpChanges()));
  const loadKeys = async () => {
    try { await keys().ready(true); setEncrypted(keys().encryptedCollections().filter(([e, c]) => keys().holds(e, c))); } catch { setEncrypted([]); }
  };
  onMount(() => { loadChanges(); loadKeys(); });

  async function undo(change: AiAction) {
    const ok = await attempt(async () => {
      const undone = await api().undoAiAction(change.id);
      setChanges(changes().map((c) => c.id === undone.id ? undone : c));
      noticePartly([undone]);
    });
    if (!ok) loadChanges();
  }

  async function addKeyToken(name: string) {
    const collections = encrypted().filter(([ext, c]) => chosen().includes(`${ext}/${c}`));
    if (!collections.length) return "Choose at least one collection.";
    try {
      // Pages and calendar events are reached through the notes and calendar scopes.
      const families = [...new Set(collections.map(([ext, c]): Family => ext !== CORE ? "extensions" : c === "pages" ? "notes" : "calendar"))];
      const scopes = families.flatMap((f) => familyScopes(f, writes()));
      const made = await keys().createKeyToken(name, collections, scopes, new Date(Date.now() + days() * 86_400_000));
      setToken(made.token);
      setChosen([]);
    } catch (e) {
      return errorText(e);
    }
  }

  const address = () => new URL("/mcp", props.store.server || location.origin).href;
  const paging = usePaging(changes);

  return (
    <>
      <div class="group">
        <h2>MCP clients</h2>
        <p class="group-hint">Servers your AI calls are under{" "}<a href="#/settings/models-and-tools/mcp-servers">MCP servers</a>.</p>
        <Row label="Server address" hint="Give it to an MCP client." block>
          <Secret value={address()} />
        </Row>
        <Row label="Device token">
          <a href="#/settings/sign-in-and-devices">Apps and tokens</a>
        </Row>
        <Show when={encrypted().length && keys().desktop}>
          <AddRow label="Add an MCP token with keys" placeholder="Client name" maxLength={60} onAdd={addKeyToken} details={() => (
              <>
                <For each={encrypted()}>{([ext, c]) => (
                  <label class="row">
                    <input type="checkbox" checked={chosen().includes(`${ext}/${c}`)}
                      onChange={(e) => setChosen(e.currentTarget.checked ? [...chosen(), `${ext}/${c}`] : chosen().filter((x) => x !== `${ext}/${c}`))} />
                    {collectionName(props.store, ext, c)}
                  </label>
                )}</For>
                <Row label="Access">
                  <LevelControl label="Access" levels={["read", "change"]} value={writes() ? "change" : "read"} onChange={(level) => setWrites(level === "change")} />
                </Row>
                <label class="row">Expires in
                  <select value={days()} onChange={(e) => setDays(Number(e.currentTarget.value))}>
                    <For each={EXPIRY_DAYS}>{(n) => <option value={n}>{n} days</option>}</For>
                  </select>
                </label>
              </>
          )} />
        </Show>
        <Show when={token()}>
          <Row label="New token" hint="Shown once" block>
            <Secret value={token()!} />
          </Row>
        </Show>
      </div>
      <div class="group">
        <h2>Changes they made</h2>
        <For each={paging.shown()} fallback={<EmptyState size="line" title="No changes yet" />}>{(c) => (
          <Row label={shownSummary(c.summary)} detail={<Facts of={[c.client, fmtRelative(c.created_at)]} />}>
            <Show when={c.undoable} fallback={<span class="hint">{c.status === "undone" ? "Undone" : ""}</span>}>
              <Button size="sm" variant="outline" onClick={() => undo(c)}>Undo</Button>
            </Show>
          </Row>
        )}</For>
        {paging.pager("Changes")}
      </div>
    </>
  );
}

import { createSignal, onMount, For, Show } from "solid-js";
import type { Store } from "../../store";
import type { AiAction, Device } from "../../types";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { fmtDate, fmtRelative } from "../../format";
import { CORE, keysFor } from "../../collection_keys";
import { hostFor } from "../../extensions/hosts";
import { confirm } from "../confirm";
import { openExternal } from "../../platform";
import { AddForm, removeItem, Row, Secret, SettingsList, useLoad, usePaging } from "./row";

const EXPIRY_DAYS = [7, 30, 90, 365];

// Scope families a limited token can be given, as `read:<family>` and `write:<family>`.
const FAMILIES = [["notes", "Notes"], ["calendar", "Calendar"], ["extensions", "Extensions"]] as const;
type Family = typeof FAMILIES[number][0];
const familyScopes = (family: Family, write: boolean) => write ? [`read:${family}`, `write:${family}`] : [`read:${family}`];
// Workflow scopes a limited token can be given, each on its own.
const WORKFLOW_SCOPES = [["run:workflows", "Start"], ["propose:workflows", "Propose"]] as const;

// "notes (read and change), calendar (read)".
function scopeSummary(scopes: string[]) {
  const verbs = new Map<string, string[]>();
  for (const scope of scopes) {
    const [verb, family] = scope.split(":");
    verbs.set(family, [...(verbs.get(family) || []), verb === "write" ? "change" : verb]);
  }
  return [...verbs].map(([family, v]) => `${family} (${v.join(" and ")})`).join(", ");
}

// "Firefox on Linux" from a user agent; the raw string is kept for its tooltip.
function browserName(agent: string | null) {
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
  const name = hostFor(store)?.states().find((s) => s.id === ext)?.manifest.name || ext;
  return `${name}'s ${collection}`;
}

function meta(store: Store, d: Device) {
  const parts = [d.current ? "This device" : `added ${fmtRelative(d.created_at)}`];
  if (d.last_used_at) parts.push(`used ${fmtRelative(d.last_used_at)}${d.last_used_ip ? ` from ${d.last_used_ip}` : ""}`);
  if (d.expires_at) parts.push(`expires ${fmtDate(new Date(d.expires_at))}`);
  if (d.scopes) parts.push(d.scopes.length ? `limited to ${scopeSummary(d.scopes)}` : "no access");
  if (d.collection_keys?.length) parts.push(`keys for ${d.collection_keys.map((k) => collectionName(store, k.extension_id, k.collection)).join(", ")}`);
  if (d.kind === "browser" && d.ip_address && !d.last_used_ip) parts.push(`from ${d.ip_address}`);
  return parts.join(", ");
}

// Device tokens and browser sessions of the signed-in identity. A new
// token is shown once, right after it is made.
export function Devices(props: { store: Store }) {
  const { value: list, setValue: setDevices, error, load } = useLoad(() => props.store.api.devices());
  const devices = (): Device[] => list() || [];
  const [name, setName] = createSignal("");
  const [adding, setAdding] = createSignal(false);
  const [token, setToken] = createSignal<string | null>(null);
  const [limited, setLimited] = createSignal(false);
  // 0 no access, 1 read, 2 read and change.
  const [levels, setLevels] = createSignal<Partial<Record<Family, number>>>({});
  const level = (f: Family) => levels()[f] || 0;
  const setLevel = (f: Family, n: number) => setLevels({ ...levels(), [f]: n });
  const [workflowScopes, setWorkflowScopes] = createSignal<string[]>([]);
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
  async function add(e: SubmitEvent) {
    e.preventDefault();
    const scopes = limited() ? [...FAMILIES.flatMap(([f]) => level(f) ? familyScopes(f, level(f) === 2) : []), ...WORKFLOW_SCOPES.map(([s]) => s).filter((s) => workflowScopes().includes(s))] : undefined;
    if (scopes && !scopes.length) return attempt(() => { throw new Error("Choose at least one kind of access."); });
    const ok = await attempt(async () => {
      const device = await api().createDevice(name().trim(), scopes);
      setToken(device.token || null);
      setDevices([device, ...devices()]);
    });
    if (ok) { setName(""); setLimited(false); setLevels({}); setWorkflowScopes([]); setAdding(false); }
  }

  async function signOut(d: Device) {
    const keyDevice = keys().identity?.devices.some((x) => x.id === d.id && x.approved);
    const body = keyDevice ? "This device was approved for the account key and may still hold it. To remove its access to encrypted data, revoke it under Settings, Encryption instead." : undefined;
    await removeItem(d, setDevices, { title: `Sign out ${label(d)}?`, body, action: "Sign out" }, () => api().deleteDevice(d.id));
  }

  // Signs a token that carries keys out and moves every collection it had a
  // key for to a new key, so a copy of the old key opens nothing written
  // later. Approved devices are revoked under Encryption instead.
  async function revokeAndRekey(d: Device) {
    const held = [...new Set((d.collection_keys || []).map((k) => `${k.extension_id}/${k.collection}`))];
    const names = held.map((pair) => collectionName(props.store, ...(pair.split("/") as [string, string])));
    const ok = await confirm(`Sign out ${label(d)} and replace its keys?`, {
      body: `${names.join(", ")} get new keys and are re-encrypted on this device. Every other device and token that keeps access gets the new keys.`,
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
        <Show when={token()}>
          <Row label="New token" hint="It is shown once." block>
            <Secret value={token()!} />
          </Row>
        </Show>
        <SettingsList items={list() && apps()} error={error()} retry={load} empty="No device tokens" label="Apps and tokens">{(d) => (
          <Row label={label(d)} hint={meta(props.store, d)}>
            <div class="row">
              <Show when={!d.current && d.carries_keys && d.collection_keys?.length && keys().desktop}>
                <Button size="sm" variant="outline" onClick={() => revokeAndRekey(d)}>Replace keys</Button>
              </Show>
              <Show when={!d.current}><Button size="sm" variant="outline" onClick={() => signOut(d)}>Sign out</Button></Show>
            </div>
          </Row>
        )}</SettingsList>
        <AddForm label="Add device token" open={adding()} onOpen={() => setAdding(true)}>
          <Row label="New device token" block>
            <form class="stack tight" onSubmit={add}>
              <input type="text" value={name()} placeholder="Device name" aria-label="Device name" maxLength={60} onInput={(e) => setName(e.currentTarget.value)} />
              <div class="check-list" role="radiogroup" aria-label="Access">
                <label class="row"><input type="radio" name="device-access" checked={!limited()} onChange={() => setLimited(false)} /> Full access</label>
                <label class="row"><input type="radio" name="device-access" checked={limited()} onChange={() => setLimited(true)} /> Limited access</label>
              </div>
              <Show when={limited()}>
                <div class="check-list">
                  <For each={FAMILIES}>{([f, title]) => (
                    <div class="row" role="group" aria-label={title}>
                      <span style={{ "min-width": "6rem" }}>{title}</span>
                      <label class="row"><input type="checkbox" checked={level(f) >= 1} onChange={(e) => setLevel(f, e.currentTarget.checked ? 1 : 0)} /> Read</label>
                      <label class="row"><input type="checkbox" checked={level(f) === 2} onChange={(e) => setLevel(f, e.currentTarget.checked ? 2 : 1)} /> Change</label>
                    </div>
                  )}</For>
                  <div class="row" role="group" aria-label="Workflows">
                    <span style={{ "min-width": "6rem" }}>Workflows</span>
                    <For each={WORKFLOW_SCOPES}>{([scope, title]) => (
                      <label class="row"><input type="checkbox" checked={workflowScopes().includes(scope)} onChange={(e) => setWorkflowScopes(e.currentTarget.checked ? [...workflowScopes(), scope] : workflowScopes().filter((s) => s !== scope))} /> {title}</label>
                    )}</For>
                  </div>
                </div>
              </Show>
              <div class="form-actions">
                <Button size="sm" type="submit">Create</Button>
                <Button size="sm" variant="outline" type="button" onClick={() => setAdding(false)}>Cancel</Button>
              </div>
            </form>
          </Row>
        </AddForm>
        <div class="row"><a class="text-sm" href={connectDocs()} onClick={openConnectDocs}>Connect an AI client</a></div>
        <Show when={extensions().length}>
          <details class="token-group">
            <summary>Extension tokens ({extensions().length})</summary>
            <For each={extensions()}>{(d) => (
              <Row label={label(d)} hint={meta(props.store, d)}>
                <Button size="sm" variant="outline" onClick={() => signOut(d)}>Sign out</Button>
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
              <Show when={!d.current}><Button size="sm" variant="outline" onClick={() => signOut(d)}>Sign out</Button></Show>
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
  const [adding, setAdding] = createSignal(false);
  const [keyName, setKeyName] = createSignal("");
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
    });
    if (!ok) loadChanges();
  }

  async function addKeyToken(e: SubmitEvent) {
    e.preventDefault();
    const collections = encrypted().filter(([ext, c]) => chosen().includes(`${ext}/${c}`));
    if (!collections.length) return attempt(() => { throw new Error("Choose at least one collection."); });
    const ok = await attempt(async () => {
      // Pages and calendar events are reached through the notes and calendar scopes.
      const families = [...new Set(collections.map(([ext, c]): Family => ext !== CORE ? "extensions" : c === "pages" ? "notes" : "calendar"))];
      const scopes = families.flatMap((f) => familyScopes(f, writes()));
      const made = await keys().createKeyToken(keyName().trim() || "MCP client", collections, scopes, new Date(Date.now() + days() * 86_400_000));
      setToken(made.token);
    });
    if (ok) { setKeyName(""); setChosen([]); setAdding(false); }
  }

  const address = () => new URL("/mcp", props.store.server || location.origin).href;
  const paging = usePaging(changes);

  return (
    <>
      <div class="group">
        <h2>MCP clients</h2>
        <p class="group-hint">Apps that reach this workspace. The servers your AI calls are under <a href="#/settings/models-and-tools/mcp-servers">MCP servers</a>.</p>
        <Row label="Server address" hint="Give an MCP client this address and a device token." block>
          <Secret value={address()} />
        </Row>
        <Row label="Device token" hint="Make one under Apps and tokens.">
          <a href="#/settings/sign-in-and-devices">Apps and tokens</a>
        </Row>
        <Show when={token()}>
          <Row label="New token" hint="It is shown once." block>
            <Secret value={token()!} />
          </Row>
        </Show>
        <Show when={encrypted().length && keys().desktop}>
          <AddForm label="Add MCP token with keys" open={adding()} onOpen={() => setAdding(true)}>
            <Row label="New MCP token with keys" hint="Sent only in the Authorization header." block>
              <form class="stack tight" onSubmit={addKeyToken}>
                <input type="text" value={keyName()} placeholder="Client name" aria-label="Client name" maxLength={60} onInput={(e) => setKeyName(e.currentTarget.value)} />
                <For each={encrypted()}>{([ext, c]) => (
                  <label class="row">
                    <input type="checkbox" checked={chosen().includes(`${ext}/${c}`)}
                      onChange={(e) => setChosen(e.currentTarget.checked ? [...chosen(), `${ext}/${c}`] : chosen().filter((x) => x !== `${ext}/${c}`))} />
                    {collectionName(props.store, ext, c)}
                  </label>
                )}</For>
                <label class="row"><input type="checkbox" checked={writes()} onChange={(e) => setWrites(e.currentTarget.checked)} /> Can change records</label>
                <label class="row">Expires in
                  <select value={days()} onChange={(e) => setDays(Number(e.currentTarget.value))}>
                    <For each={EXPIRY_DAYS}>{(n) => <option value={n}>{n} days</option>}</For>
                  </select>
                </label>
                <div class="form-actions">
                  <Button size="sm" type="submit">Create</Button>
                  <Button size="sm" variant="outline" type="button" onClick={() => setAdding(false)}>Cancel</Button>
                </div>
              </form>
            </Row>
          </AddForm>
        </Show>
      </div>
      <div class="group">
        <h2>Changes they made</h2>
        <For each={paging.shown()} fallback={<div class="row empty">No changes yet</div>}>{(c) => (
          <Row label={c.summary} hint={`${c.client}, ${fmtRelative(c.created_at)}`}>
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

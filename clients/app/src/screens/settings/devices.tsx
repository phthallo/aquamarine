import { createSignal, onMount, For, Show } from "solid-js";
import type { Store } from "../../store";
import type { AiAction, Device } from "../../types";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { fmtDate, fmtRelative } from "../../format";
import { CORE, keysFor } from "../../collection_keys";
import { confirm } from "../confirm";
import { LoadState, Row, useLoad } from "./row";

const EXPIRY_DAYS = [7, 30, 90, 365];

// Device tokens and browser sessions of the signed-in identity. A new
// token is shown once, right after it is made.
export function Devices(props: { store: Store }) {
  const { value: list, setValue: setDevices, error, load } = useLoad(() => props.store.api.devices());
  const devices = (): Device[] => list() || [];
  const [name, setName] = createSignal("");
  const [token, setToken] = createSignal<string | null>(null);
  const [changes, setChanges] = createSignal<AiAction[]>([]);
  const [encrypted, setEncrypted] = createSignal<[string, string][]>([]);
  const [keyName, setKeyName] = createSignal("");
  const [chosen, setChosen] = createSignal<string[]>([]);
  const [writes, setWrites] = createSignal(false);
  const [days, setDays] = createSignal(30);
  const api = () => props.store.api;
  const keys = () => keysFor(props.store);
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

  const apps = () => devices().filter((d) => d.kind === "device");
  const browsers = () => devices().filter((d) => d.kind === "browser");
  const label = (d: Device) => d.kind === "device" ? d.name || "Device" : (d.user_agent || "Browser").slice(0, 60);
  const meta = (d: Device) => {
    const parts = [`added ${fmtRelative(d.created_at)}`];
    if (d.last_used_at) parts.push(`used ${fmtRelative(d.last_used_at)}${d.last_used_ip ? ` from ${d.last_used_ip}` : ""}`);
    if (d.expires_at) parts.push(`expires ${fmtDate(new Date(d.expires_at))}`);
    if (d.collection_keys?.length) parts.push(`keys for ${d.collection_keys.map((k) => `${k.extension_id}/${k.collection}`).join(", ")}`);
    if (d.kind === "browser" && d.ip_address) parts.unshift(d.ip_address);
    if (d.current) parts.push("this one");
    return parts.join(", ");
  };
  async function add(e: SubmitEvent) {
    e.preventDefault();
    const ok = await attempt(async () => {
      const device = await api().createDevice(name().trim());
      setToken(device.token || null);
      setDevices([device, ...devices()]);
    });
    if (ok) setName("");
  }

  async function addKeyToken(e: SubmitEvent) {
    e.preventDefault();
    const collections = encrypted().filter(([ext, c]) => chosen().includes(`${ext}/${c}`));
    if (!collections.length) return attempt(() => { throw new Error("Choose at least one collection."); });
    const ok = await attempt(async () => {
      // Pages and calendar events are reached through the notes and calendar scopes.
      const families = [...new Set(collections.map(([ext, c]) => ext !== CORE ? "extensions" : c === "pages" ? "notes" : "calendar"))];
      const scopes = families.flatMap((f) => writes() ? [`read:${f}`, `write:${f}`] : [`read:${f}`]);
      const made = await keys().createKeyToken(keyName().trim() || "MCP client", collections, scopes, new Date(Date.now() + days() * 86_400_000));
      setToken(made.token);
      setDevices([made.device, ...devices()]);
    });
    if (ok) { setKeyName(""); setChosen([]); }
  }

  async function signOut(d: Device) {
    const keyDevice = keys().identity?.devices.some((x) => x.id === d.id && x.approved);
    const body = keyDevice ? "This device was approved for the account key and may still hold it. To cut it off from encrypted data, revoke it under Account key instead." : undefined;
    if (!(await confirm(`Sign out ${label(d)}?`, { body, action: "Sign out", danger: true }))) return;
    if (await attempt(() => api().deleteDevice(d.id))) setDevices(devices().filter((x) => x.id !== d.id));
  }

  // Signs a token that carries keys out and moves every collection it had a
  // key for to a new key, so a copy of the old key opens nothing written
  // later. Approved devices are revoked under Account key instead.
  async function revokeAndRekey(d: Device) {
    const held = [...new Set((d.collection_keys || []).map((k) => `${k.extension_id}/${k.collection}`))];
    const ok = await confirm(`Revoke ${label(d)} and re-key?`, {
      body: `${held.join(", ")} get new keys and are re-encrypted on this device. Every other device and token that keeps access gets the new keys.`,
      action: "Revoke and re-key", danger: true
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

  return (
    <div class="group">
      <h2>Devices</h2>
      <Show when={token()}>
        <Row label="New token" hint="Paste it into the app or MCP client. It is shown once." block>
          <div class="token">{token()}</div>
        </Row>
      </Show>
      <Show when={!list()}><LoadState error={error()} retry={load} /></Show>
      <For each={apps()}>{(d) => (
        <Row label={label(d)} hint={meta(d)}>
          <div class="row">
            <Show when={!d.current && d.carries_keys && d.collection_keys?.length && keys().desktop}>
              <Button size="sm" variant="destructive" onClick={() => revokeAndRekey(d)}>Revoke and re-key</Button>
            </Show>
            <Show when={!d.current}><Button size="sm" variant="outline" onClick={() => signOut(d)}>Sign out</Button></Show>
          </div>
        </Row>
      )}</For>
      <Row label="New device token" hint="For another desktop, a phone or the browser extension.">
        <form class="row" onSubmit={add}>
          <input type="text" value={name()} placeholder="Device name" aria-label="Device name" maxLength={60} onInput={(e) => setName(e.currentTarget.value)} />
          <Button size="sm" type="submit">Create</Button>
        </form>
      </Row>
      <Show when={encrypted().length && keys().desktop}>
        <Row label="New MCP token with keys" hint="Reads only the end-to-end encrypted collections you choose. Sent only in the Authorization header." block>
          <form class="stack tight" onSubmit={addKeyToken}>
            <input type="text" value={keyName()} placeholder="Client name" aria-label="Client name" maxLength={60} onInput={(e) => setKeyName(e.currentTarget.value)} />
            <For each={encrypted()}>{([ext, c]) => (
              <label class="row">
                <input type="checkbox" checked={chosen().includes(`${ext}/${c}`)}
                  onChange={(e) => setChosen(e.currentTarget.checked ? [...chosen(), `${ext}/${c}`] : chosen().filter((x) => x !== `${ext}/${c}`))} />
                {ext === CORE ? (c === "pages" ? "Note bodies" : "Calendar event text") : `${ext}/${c}`}
              </label>
            )}</For>
            <label class="row"><input type="checkbox" checked={writes()} onChange={(e) => setWrites(e.currentTarget.checked)} /> Can change records</label>
            <label class="row">Expires in
              <select value={days()} onChange={(e) => setDays(Number(e.currentTarget.value))}>
                <For each={EXPIRY_DAYS}>{(n) => <option value={n}>{n} days</option>}</For>
              </select>
            </label>
            <Button size="sm" type="submit">Create</Button>
          </form>
        </Row>
      </Show>
      <Show when={changes().length}>
        <h2 class="spaced">Changes from MCP clients</h2>
        <For each={changes()}>{(c) => (
          <Row label={c.summary} hint={`${c.client}, ${fmtRelative(c.created_at)}`}>
            <Show when={c.undoable} fallback={<span class="hint">{c.status === "undone" ? "Undone" : ""}</span>}>
              <Button size="sm" variant="outline" onClick={() => undo(c)}>Undo</Button>
            </Show>
          </Row>
        )}</For>
      </Show>
      <Show when={browsers().length}>
        <h2 class="spaced">Browsers</h2>
        <For each={browsers()}>{(d) => (
          <Row label={label(d)} hint={meta(d)}>
            <Show when={!d.current}><Button size="sm" variant="outline" onClick={() => signOut(d)}>Sign out</Button></Show>
          </Row>
        )}</For>
      </Show>
    </div>
  );
}

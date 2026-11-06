import { createSignal, onMount, For, Show } from "solid-js";
import type { Store } from "../../store";
import type { AiAction, Device } from "../../types";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { fmtRelative } from "../../format";
import { confirm } from "../confirm";
import { Row } from "./row";

// Device tokens and browser sessions of the signed-in identity. A new
// token is shown once, right after it is made.
export function Devices(props: { store: Store }) {
  const [devices, setDevices] = createSignal<Device[]>([]);
  const [name, setName] = createSignal("");
  const [token, setToken] = createSignal<string | null>(null);
  const [changes, setChanges] = createSignal<AiAction[]>([]);
  const api = () => props.store.api;
  const load = () => attempt(async () => setDevices(await api().devices()));
  const loadChanges = () => attempt(async () => setChanges(await api().mcpChanges()));
  onMount(() => { load(); loadChanges(); });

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
    if (d.last_used_at) parts.push(`used ${fmtRelative(d.last_used_at)}`);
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

  async function signOut(d: Device) {
    if (!(await confirm(`Sign out ${label(d)}?`, { action: "Sign out", danger: true }))) return;
    if (await attempt(() => api().deleteDevice(d.id))) setDevices(devices().filter((x) => x.id !== d.id));
  }

  return (
    <div class="group">
      <h2>Devices</h2>
      <Show when={token()}>
        <Row label="New token" hint="Paste it into the app. It is shown once." block>
          <div class="token">{token()}</div>
        </Row>
      </Show>
      <For each={apps()}>{(d) => (
        <Row label={label(d)} hint={meta(d)}>
          <Show when={!d.current}><Button size="sm" variant="destructive" onClick={() => signOut(d)}>Sign out</Button></Show>
        </Row>
      )}</For>
      <Row label="New device token" hint="For another desktop, a phone or the browser extension.">
        <form class="row" onSubmit={add}>
          <input type="text" value={name()} placeholder="Device name" maxLength={60} onInput={(e) => setName(e.currentTarget.value)} />
          <Button size="sm" type="submit">Create</Button>
        </form>
      </Row>
      <Show when={changes().length}>
        <h2 style={{ "margin-top": "16px" }}>Changes from MCP clients</h2>
        <For each={changes()}>{(c) => (
          <Row label={c.summary} hint={`${c.client}, ${fmtRelative(c.created_at)}`}>
            <Show when={c.undoable} fallback={<span class="hint">{c.status === "undone" ? "Undone" : ""}</span>}>
              <Button size="sm" variant="outline" onClick={() => undo(c)}>Undo</Button>
            </Show>
          </Row>
        )}</For>
      </Show>
      <Show when={browsers().length}>
        <h2 style={{ "margin-top": "16px" }}>Browsers</h2>
        <For each={browsers()}>{(d) => (
          <Row label={label(d)} hint={meta(d)}>
            <Show when={!d.current}><Button size="sm" variant="outline" onClick={() => signOut(d)}>Sign out</Button></Show>
          </Row>
        )}</For>
      </Show>
    </div>
  );
}

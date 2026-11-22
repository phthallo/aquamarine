import { createResource, createSignal, For, Show } from "solid-js";
import { BadgeCheck } from "lucide-solid";
import { Button } from "~/ui/button";
import { useStore } from "../../solid";
import type { Store } from "../../store";
import { Row } from "./row";
import { attempt, note } from "../../notify";
import { confirm } from "../confirm";
import { hostFor, type ExtensionState } from "../../extensions/host";
import { CollectionEncryption } from "./collection_encryption";
import type { IndexEntry } from "../../extensions/manifest";

// Scopes that reach beyond the family name suggests.
const LABELS: Record<string, string> = {
  "read:settings": "Read settings, devices, members and connections",
  "write:settings": "Change settings, devices, tokens, members and connections",
  "read:workspace": "Read the workspace's name, layout and open page",
  "write:workspace": "Change the workspace's name and preferences"
};

// "read:notes" as a sentence fragment for the permission prompt.
export function scopeLabel(scope: string) {
  const [verb, family] = scope.split(":");
  return LABELS[scope] || `${verb === "write" ? "Change" : "Read"} ${family}`;
}

// Marks an extension that ships with Aquamarine, from the server's own index.
function Verified() {
  return <span class="verified" title="Official extension from Aquamarine"><BadgeCheck size={15} aria-hidden="true" /><span class="sr-only">Official</span></span>;
}

// The row to bring into view, for links that open settings on one extension.
function reveal(el: HTMLElement) {
  requestAnimationFrame(() => {
    el.scrollIntoView({ block: "center" });
    el.classList.add("flash");
  });
}

export function Extensions(props: { store: Store; focus?: string }) {
  const store = useStore(props.store);
  const host = () => (store(), hostFor(props.store));
  const states = () => host()?.states() || [];
  const [index, { refetch }] = createResource(async () => {
    const h = hostFor(props.store);
    if (!h) return [] as IndexEntry[];
    try { return await h.index(); } catch (e) { note((e as Error).message, "error"); return [] as IndexEntry[]; }
  });
  const available = () => (index() || []).filter((entry) => !states().some((s) => s.id === entry.id));
  const updateFor = (id: string) => host()?.updates(index() || []).find((entry) => entry.id === id);
  const [indexUrl, setIndexUrl] = createSignal<string | null>(null);
  let revealed = false;

  async function enable(state: ExtensionState) {
    const scopes = state.manifest.scopes;
    const body = scopes.length ? `It asks to: ${scopes.map(scopeLabel).join(", ").toLowerCase()}. It gets a token with only these scopes.` : "It asks for no access to your data.";
    if (await confirm(`Enable ${state.manifest.name}?`, { body, action: "Enable" })) await attempt(() => host()!.enable(state.id));
  }
  // An update that asks for more access stays stopped until it is allowed.
  async function allowNewScopes(id: string, name: string) {
    const added = host()!.missingScopes(id);
    if (!added.length) return;
    const body = `It now also asks to: ${added.map(scopeLabel).join(", ").toLowerCase()}. It stays off until you allow this.`;
    if (await confirm(`Allow ${name} more access?`, { body, action: "Allow" })) await attempt(() => host()!.grantScopes(id));
  }

  async function update(entry: IndexEntry) {
    if (await attempt(() => host()!.install(entry))) await allowNewScopes(entry.id, entry.name);
  }

  async function uninstall(state: ExtensionState) {
    if (await confirm(`Uninstall ${state.manifest.name}?`, { body: "Its token is revoked and its settings on this device are removed.", action: "Uninstall", danger: true })) await attempt(() => host()!.uninstall(state.id));
  }
  async function saveIndex(e: Event) {
    e.preventDefault();
    await attempt(() => host()!.setIndexUrl(indexUrl() ?? ""));
    setIndexUrl(null);
    refetch();
  }

  return (
    <div class="group" id="extensions">
      <h2>Extensions</h2>
      <For each={states()} fallback={<Row label="None installed" hint="Install one from the list below, or unpack one into the extensions folder."><span /></Row>}>{(state) => (
        <Row
          ref={(el) => { if (!revealed && state.id === props.focus) { revealed = true; reveal(el); } }}
          label={<>{state.manifest.name} {state.manifest.version}<Show when={state.official}> <Verified /></Show></>}
          hint={[state.manifest.description, state.manifest.scopes.length ? state.manifest.scopes.map(scopeLabel).join(", ") : "No data access", state.source === "folder" ? "From the extensions folder" : null, state.error].filter(Boolean).join(" · ")}
        >
          <div class="row">
            <Show when={updateFor(state.id)}>{(entry) => <Button size="sm" onClick={() => update(entry())}>Update to {entry().version}</Button>}</Show>
            <Show when={state.enabled && host()!.missingScopes(state.id).length}><Button size="sm" onClick={() => allowNewScopes(state.id, state.manifest.name)}>Allow access</Button></Show>
            <Show when={state.enabled} fallback={<Button size="sm" onClick={() => enable(state)}>Enable</Button>}>
              <Button size="sm" variant="outline" onClick={() => attempt(() => host()!.disable(state.id))}>Disable</Button>
            </Show>
            <Show when={state.source === "index"}><Button size="sm" variant="outline" onClick={() => uninstall(state)}>Uninstall</Button></Show>
          </div>
        </Row>
      )}</For>
      <For each={host()?.folderErrors() || []}>{(message) => <Row label="Folder skipped" hint={message}><span /></Row>}</For>
      <Show when={props.store.signedIn}><CollectionEncryption store={props.store} states={states()} /></Show>
      <Row label="Community index" hint={index.loading ? "Loading" : `${available().length} available at ${host()?.indexUrl || ""}`} block>
        <Show when={indexUrl() == null} fallback={
          <form class="row" onSubmit={saveIndex}>
            <input type="url" aria-label="Index URL, empty for the server's own" placeholder="https://…/index.json" value={indexUrl()!} onInput={(e) => setIndexUrl(e.currentTarget.value)} />
            <Button size="sm" type="submit">Save</Button>
            <Button size="sm" variant="outline" type="button" onClick={() => setIndexUrl(null)}>Cancel</Button>
          </form>
        }>
          <div class="ext-index">
            <For each={available()}>{(entry) => (
              <div class="row ext-entry">
                <div><strong>{entry.name}</strong><Show when={host()?.indexIsOfficial}> <Verified /></Show><div class="hint">{[entry.description, entry.author && `by ${entry.author}`].filter(Boolean).join(" · ")}</div></div>
                <Button size="sm" variant="outline" onClick={() => attempt(() => host()!.install(entry))}>Install</Button>
              </div>
            )}</For>
            <div class="row">
              <Button size="sm" variant="outline" onClick={() => refetch()}>Refresh</Button>
              <Button size="sm" variant="outline" onClick={() => setIndexUrl(props.store.read("ext_index_url") || "")}>Change index</Button>
              <Show when={host()?.folder}><Button size="sm" variant="outline" onClick={() => attempt(() => host()!.rescan())}>Rescan folder</Button></Show>
            </div>
          </div>
        </Show>
      </Row>
      <Show when={host()?.folder}>{(folder) => <Row label="Extensions folder" hint="Unpacked extensions here load on start."><span class="muted">{folder()}</span></Row>}</Show>
    </div>
  );
}

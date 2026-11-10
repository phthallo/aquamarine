import { createResource, For, Show } from "solid-js";
import type { Store } from "../../store";
import type { ExtensionState } from "../../extensions/host";
import { keysFor } from "../../collection_keys";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { confirm } from "../confirm";
import { Row } from "./row";

// Per collection: turn on end-to-end encryption. The records are
// re-encrypted on this device and the server keeps only ciphertext.
export function CollectionEncryption(props: { store: Store; states: ExtensionState[] }) {
  const keys = () => keysFor(props.store);
  const collections = () => props.states.filter((s) => s.enabled).flatMap((s) => Object.keys(s.manifest.collections).map((c) => ({ state: s, collection: c })));
  // Holds the error message when loading failed.
  const [loaded, { refetch }] = createResource(() => collections().length > 0, async () => {
    try { await keys().ready(true); return true; } catch (e) { return e instanceof Error ? e.message : "Could not reach the server"; }
  });

  async function encrypt(state: ExtensionState, collection: string) {
    const ok = await confirm(`Encrypt ${state.manifest.name}'s ${collection} end to end?`, {
      body: "Records are encrypted on this device. The server can no longer search them or check them against the schema, and MCP clients need a token that carries the key. Devices without the key cannot open them until you send them the key from Devices.",
      action: "Encrypt"
    });
    if (ok && await attempt(() => keys().moveToNewKey(state.id, collection))) refetch();
  }

  const hint = (id: string, collection: string) => {
    if (loaded.loading) return "Loading";
    const state = loaded();
    if (state !== true) return state || "Could not reach the server";
    const version = keys().version(id, collection);
    if (version == null) return "Encrypted on the server";
    return keys().holds(id, collection) ? `End-to-end encrypted, key ${version}` : `End-to-end encrypted, key ${version}; this device has no key`;
  };

  return (
    <Show when={collections().length}>
      <h2 style={{ "margin-top": "16px" }}>Extension data encryption</h2>
      <Show when={loaded() === true && keys().keychainUnavailable}>
        <p class="muted">This system has no keychain, so this device keeps its key in app storage, where a copy of the disk can read it.</p>
      </Show>
      <For each={collections()}>{({ state, collection }) => (
        <Row label={`${state.manifest.name}: ${collection}`} hint={hint(state.id, collection)}>
          <Show when={loaded() === true && !keys().encrypted(state.id, collection)}>
            <Button size="sm" variant="outline" onClick={() => encrypt(state, collection)}>Encrypt end to end</Button>
          </Show>
        </Row>
      )}</For>
    </Show>
  );
}

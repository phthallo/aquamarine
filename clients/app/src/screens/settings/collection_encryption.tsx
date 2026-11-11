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
      body: "Records are encrypted on this device. The server can no longer search them or check them against the schema, and MCP clients need a token that carries the key. Every member's account key gets the key; devices you approved under Account key can open them.",
      action: "Encrypt"
    });
    if (ok && await attempt(() => keys().moveToNewKey(state.id, collection))) refetch();
  }

  async function rekey(state: ExtensionState, collection: string) {
    const ok = await confirm(`Move ${state.manifest.name}'s ${collection} to a new key?`, {
      body: "Records are re-encrypted on this device. Everyone who holds the current key gets the new one; a device or token signed out since then does not.",
      action: "Move to a new key"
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
      <For each={collections()}>{({ state, collection }) => (
        <Row label={`${state.manifest.name}: ${collection}`} hint={hint(state.id, collection)}>
          <Show when={loaded() === true && keys().desktop && !keys().encrypted(state.id, collection)}>
            <Button size="sm" variant="outline" onClick={() => encrypt(state, collection)}>Encrypt end to end</Button>
          </Show>
          <Show when={loaded() === true && keys().desktop && keys().encrypted(state.id, collection) && keys().holds(state.id, collection)}>
            <Button size="sm" variant="outline" onClick={() => rekey(state, collection)}>Move to a new key</Button>
          </Show>
        </Row>
      )}</For>
    </Show>
  );
}

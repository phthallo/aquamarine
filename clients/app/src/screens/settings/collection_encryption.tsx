import { createResource, createSignal, For, Show } from "solid-js";
import type { Store } from "../../store";
import type { ExtensionState } from "../../extensions/host";
import { isOwn } from "../../extensions/kept_views";
import { keysFor } from "../../collection_keys";
import { UNREACHABLE } from "../../api";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { confirm } from "../confirm";
import { Row } from "./row";
import { collectionHint, FALLBACK_NOTICE, ServerKeyCopies } from "./workflow_keys";
import type { WorkflowKeyEntry } from "../../types";

// "People" for People's `people`, "Gifts in People" for its `gifts`.
function collectionName(extension: string, id: string, collection: string) {
  if (isOwn(id)) return extension;
  const words = collection.replace(/[_-]+/g, " ").trim();
  if ([id, extension.toLowerCase()].includes(words.toLowerCase())) return extension;
  return `${words[0]!.toUpperCase()}${words.slice(1)} in ${extension}`;
}

// Per collection: turn on end-to-end encryption. The records are
// re-encrypted on this device and the server keeps only ciphertext.
export function CollectionEncryption(props: { store: Store; states: ExtensionState[]; copies: WorkflowKeyEntry[]; onCopiesChange: () => void }) {
  const keys = () => keysFor(props.store);
  const collections = () => props.states.filter((s) => s.enabled).flatMap((s) => Object.keys(s.manifest.collections).map((c) => ({ state: s, collection: c })));
  // Holds the error message when loading failed.
  const [loaded, { refetch }] = createResource(() => collections().length > 0, async () => {
    try { await keys().ready(true); return true; } catch (e) { return e instanceof Error ? e.message : UNREACHABLE; }
  });

  async function encrypt(state: ExtensionState, collection: string) {
    const ok = await confirm(`Encrypt ${collectionName(state.manifest.name, state.id, collection)} end to end?`, {
      body: `Records are encrypted on this device. The server can no longer search them or check them against the schema, and MCP clients need a token that carries the key. Every member's account key gets the key, and devices you approved under Account key can open the records. ${isOwn(state.id) ? "The values of removed fields are deleted now, not after 30 days. " : ""}${FALLBACK_NOTICE}`,
      action: "Encrypt"
    });
    if (ok) await move(state, collection);
  }
  // The collection being re-encrypted, which takes a while; every button
  // is disabled until it ends.
  const [moving, setMoving] = createSignal<string | null>(null);
  const isMoving = (id: string, collection: string) => moving() === `${id}:${collection}`;
  async function move(state: ExtensionState, collection: string) {
    if (moving()) return;
    setMoving(`${state.id}:${collection}`);
    try {
      if (await attempt(() => keys().moveToNewKey(state.id, collection))) refetch();
    } finally {
      setMoving(null);
    }
  }

  async function rekey(state: ExtensionState, collection: string) {
    const ok = await confirm(`Move ${collectionName(state.manifest.name, state.id, collection)} to a new key?`, {
      body: "Records are re-encrypted on this device. Everyone who holds the current key gets the new one. A device or token signed out since then does not.",
      action: "Move to a new key"
    });
    if (ok) await move(state, collection);
  }

  // One line for the whole section; a collection's own row says only what
  // differs from it.
  const status = () => {
    if (loaded.loading) return "Loading";
    const state = loaded();
    if (state !== true) return state || UNREACHABLE;
    const all = collections().length;
    const sealed = collections().filter(({ state, collection }) => keys().encrypted(state.id, collection)).length;
    if (sealed === 0) return "Extension records are encrypted on the server, not end to end.";
    if (sealed === all) return "Extension records are end-to-end encrypted.";
    return `${sealed} of ${all} extension collections are end-to-end encrypted. The rest are encrypted on the server.`;
  };
  const hint = (id: string, collection: string) => (loaded() === true ? collectionHint(keys(), props.copies, id, collection, "") : "");

  return (
    <Show when={collections().length}>
      <h2 class="spaced">Extension data encryption</h2>
      <p class="group-hint">{status()}</p>
      <details class="token-group">
      <summary>Each collection ({collections().length})</summary>
      <For each={collections()}>{({ state, collection }) => (<>
        <Row label={collectionName(state.manifest.name, state.id, collection)} hint={hint(state.id, collection)}>
          <Show when={loaded() === true && keys().desktop && !keys().encrypted(state.id, collection)}>
            <Button size="sm" variant="outline" disabled={moving() != null} onClick={() => encrypt(state, collection)}>{isMoving(state.id, collection) ? "Encrypting" : "Encrypt end to end"}</Button>
          </Show>
          <Show when={loaded() === true && keys().desktop && keys().encrypted(state.id, collection) && keys().holds(state.id, collection)}>
            <Button size="sm" variant="outline" disabled={moving() != null} onClick={() => rekey(state, collection)}>{isMoving(state.id, collection) ? "Re-encrypting" : "Move to a new key"}</Button>
          </Show>
        </Row>
        <Show when={keys().version(state.id, collection) !== 0}><ServerKeyCopies store={props.store} extensionId={state.id} collection={collection} copies={props.copies} onChange={props.onCopiesChange} /></Show>
      </>)}</For>
      </details>
    </Show>
  );
}

import { For, Show } from "solid-js";
import type { Store } from "../../store";
import type { CollectionKeys } from "../../collection_keys";
import type { WorkflowKey, WorkflowKeyEntry } from "../../types";
import { Button } from "~/ui/button";
import { attempt } from "../../notify";
import { fmtDayMonth } from "../../format";
import { dayOf } from "../../zone";
import { confirm } from "../confirm";

// "Notes", "Notes and Calendar", "Notes, Calendar and People people notes".
export function keyLabels(key: WorkflowKey) {
  const names = key.collections.map((c) => c.label);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

// "6 Jan 2027", the day on the workspace's clock.
export function endDay(iso: string, tz?: string) {
  const [y, m, d] = dayOf(new Date(iso), tz).split("-").map(Number);
  const day = fmtDayMonth(new Date(y, m - 1, d));
  return /\d{4}/.test(day) ? day : `${day} ${y}`;
}

// For the workflow's row and its form.
export function keyHint(key: WorkflowKey, tz?: string) {
  return key.expired
    ? `Access to encrypted ${keyLabels(key)} ended ${endDay(key.expires_at, tz)}`
    : `Reads encrypted ${keyLabels(key)} until ${endDay(key.expires_at, tz)}`;
}

// Asks, then deletes the server's copies of a workflow's keys. Resolves
// true once they are deleted.
export async function removeWorkflowKey(store: Store, workflowId: string, name: string, action: "Turn off" | "Remove") {
  const ok = await confirm(`${action === "Remove" ? "Remove" : "Turn off"} the server's key for "${name}"?`, {
    body: "A run reading with it stops. Text already sent to the AI model is not recalled. To make a copy someone may have kept useless, move the collection to a new key in Settings > Encryption.",
    action, danger: true
  });
  return ok && attempt(() => store.api.removeWorkflowKey(workflowId));
}

const covers = (e: WorkflowKeyEntry, extensionId: string, collection: string) =>
  e.collections.some((c) => c.extension_id === extensionId && c.collection === collection);

// A collection's row in Settings > Encryption. `plain`: the hint while it
// is not end-to-end encrypted.
export function collectionHint(keys: CollectionKeys, copies: WorkflowKeyEntry[], extensionId: string, collection: string, plain: string) {
  const version = keys.version(extensionId, collection);
  if (version == null) return plain;
  const read = copies.some((e) => !e.expired && covers(e, extensionId, collection)) ? ". The server can read it for workflows" : "";
  return `End-to-end encrypted, key ${version}${read}${keys.holds(extensionId, collection) ? "" : ". This device has no key"}`;
}

// Under a collection's row in Settings > Encryption: each workflow whose
// runs can read it with a copy the server holds.
export function ServerKeyCopies(props: { store: Store; extensionId: string; collection: string; copies: WorkflowKeyEntry[]; onChange: () => void }) {
  const mine = () => props.copies.filter((e) => covers(e, props.extensionId, props.collection));
  const workflow = (e: WorkflowKeyEntry) => (e.owner_name && e.owner_name !== props.store.userName ? `${e.owner_name}'s workflow "${e.workflow_name}"` : `the workflow "${e.workflow_name}"`);
  const line = (e: WorkflowKeyEntry) => {
    const day = endDay(e.expires_at, props.store.timezone);
    return e.expired ? `The server's copy of this key for ${workflow(e)} ended on ${day}.` : `The server holds a copy of this key for ${workflow(e)} until ${day}.`;
  };
  async function remove(e: WorkflowKeyEntry) {
    if (await removeWorkflowKey(props.store, e.workflow_id, e.workflow_name, "Remove")) props.onChange();
  }
  return (
    <For each={mine()}>{(e) => (
      <div class="row">
        <div class="hint">{line(e)}</div>
        <Show when={e.removable}><Button size="sm" variant="outline" onClick={() => remove(e)}>Remove</Button></Show>
      </div>
    )}</For>
  );
}

// The server fallback for workflows: while a member's devices are off, the
// server runs their workflows with a copy of the collection keys. Each
// encrypted collection has a switch, "Run workflows while my devices are
// off", on by default. A copy is only made on a desktop that holds the whole
// account key, in its native dialog.
import type { Store } from "./store";
import type { Workflow, WorkflowKeyHolder } from "./types";
import { keysFor, type CollectionKeys, type WorkflowKeyAsk } from "./collection_keys";
import { KeyError } from "./account_keys";
import { attempt, errorText, notice } from "./notify";

// What a copy made by default is given: the longest time the server allows,
// no permission to search after reading, and the workflow's own "save after
// read" choice.
export const FALLBACK_DAYS = 90;
const RENEW_WITHIN_MS = 14 * 86_400_000;

// The member's `workflow_fallback` preference, so a switch follows them to
// every device: "<extension_id>|<collection>" is false when off, missing when on.
function switches(store: Store): Record<string, unknown> {
  const value = store.preferences.workflow_fallback;
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export const fallbackOn = (store: Store, extensionId: string, collection: string) => switches(store)[`${extensionId}|${collection}`] !== false;

export function setFallback(store: Store, extensionId: string, collection: string, on: boolean) {
  const id = `${extensionId}|${collection}`;
  const rest = Object.fromEntries(Object.entries(switches(store)).filter(([k]) => k !== id));
  attempt(() => store.updatePreferences({ workflow_fallback: on ? rest : { ...rest, [id]: false } }));
}

// A workflow that reads encrypted collections: it runs on the member's
// devices, which decrypt the notes for it, follows instructions, and sends
// nothing out (the server refuses a copy to one that fetches pages or uses
// remote servers).
export const readsOnDevice = (w: Workflow) => w.runs_on === "device" && !w.tool && !w.fetches && !w.remote_server_ids?.length;

// The encrypted collections a copy made on this device covers by default:
// those it holds whose switch is on.
export const fallbackCollections = (store: Store, keys: CollectionKeys = keysFor(store)) =>
  keys.encryptedCollections().filter(([e, c]) => keys.holds(e, c) && fallbackOn(store, e, c));

// Waits for a desktop to give it a copy: no live copy yet, and an encrypted
// collection whose switch is on.
export const waitsForCopy = (store: Store, w: Workflow, keys: CollectionKeys = keysFor(store)) =>
  w.enabled && readsOnDevice(w) && !(w.key && !w.key.expired) && keys.encryptedCollections().some(([e, c]) => fallbackOn(store, e, c));

// Whether a run of the workflow can read the collection, so that a copy for
// it needs that collection's key. The server limits an extension's workflow
// to the tools its scopes allow and lists the collections they reach
// (`device_context.collections`); a member's own workflow has every tool.
export const reaches = (w: Workflow, extensionId: string, collection: string) =>
  w.device_context?.collections?.some(([e, c]) => e === extensionId && c === collection) ?? true;

type Ask = { workflow: Workflow; ask: WorkflowKeyAsk };

// A new copy for a workflow that has none, with the default choices.
function newCopy(store: Store, w: Workflow, holder: WorkflowKeyHolder, shared: boolean, keys: CollectionKeys): Ask | null {
  const collections = fallbackCollections(store, keys).filter(([e, c]) => reaches(w, e, c));
  if (!w.enabled || !readsOnDevice(w) || w.key || !collections.length) return null;
  return {
    workflow: w,
    ask: {
      workflow_id: w.id, workflow_name: w.name, collections, days: FALLBACK_DAYS, provider_host: holder.provider_host ?? "",
      holder_public_key: holder.public_key, web_search: false, search_host: holder.search_host, saves: w.level === "auto", shared,
      search_after_read: false, save_after_read: !!w.save_after_read && w.level === "auto"
    }
  };
}

// A renewal of a copy that ends within 14 days or has ended, with the
// copy's own choices, for the collections this device holds whose switch is on.
function renewal(store: Store, w: Workflow, holder: WorkflowKeyHolder, shared: boolean, keys: CollectionKeys, now: number): Ask | null {
  const key = w.key;
  if (!key || !w.enabled || w.tool || w.fetches || w.remote_server_ids?.length) return null;
  if (!key.expired && Date.parse(key.expires_at) - now > RENEW_WITHIN_MS) return null;
  // Without web search set up, a copy that could search can't be stated again as it was.
  if (key.web_search && !holder.search_host) return null;
  const collections = key.collections
    .map((c): [string, string] => [c.extension_id, c.collection])
    .filter(([e, c]) => keys.holds(e, c) && fallbackOn(store, e, c) && reaches(w, e, c));
  if (!collections.length) return null;
  return {
    workflow: w,
    ask: {
      workflow_id: w.id, workflow_name: w.name, collections, days: FALLBACK_DAYS, provider_host: holder.provider_host ?? "",
      holder_public_key: holder.public_key, web_search: key.web_search, search_host: holder.search_host, saves: w.level === "auto", shared,
      search_after_read: key.search_after_read && key.web_search, save_after_read: key.save_after_read && w.level === "auto"
    }
  };
}

// Workspaces asked for this app start, and those being asked now.
const started = new Set<string>();
const asking = new Set<string>();

// Once per workspace and app start, on a desktop that holds the whole key:
// one dialog for every workflow saved elsewhere that has no copy yet, and
// for every copy that ends within 14 days. Copies whose choices differ are
// asked for in a dialog each. Until the keys are unlocked here, or with AI
// off, nothing counts as asked: the next call tries again.
export async function askForCopies(store: Store, now = Date.now()) {
  const account = store.accountId;
  if (!account || started.has(account) || asking.has(account)) return;
  asking.add(account);
  const keys = keysFor(store);
  try {
    await keys.ready();
    if (!keys.grantsWorkflowKeys || !store.aiEnabled) return;
    started.add(account);
    if (!keys.encryptedCollections().length) return;
    const { members } = await store.api.members();
    const shared = members.length > 1;
    // In a shared workspace only an owner or admin may give the server a key.
    if (shared && !store.manager) return;
    const holder = await store.api.workflowKeyHolder();
    if (!holder.provider_host) return;
    const asks = (await store.api.workflows())
      .map((w) => newCopy(store, w, holder, shared, keys) ?? renewal(store, w, holder, shared, keys, now))
      .filter((a): a is Ask => !!a);
    const groups = new Map<string, Ask[]>();
    for (const a of asks) {
      const { collections, web_search, search_after_read, save_after_read } = a.ask;
      const id = JSON.stringify([collections, web_search, search_after_read, save_after_read]);
      groups.set(id, [...(groups.get(id) ?? []), a]);
    }
    for (const group of groups.values()) await grant(store, keys, group);
  } catch {
    // A server without a key holder, or one that can't be reached, is asked again at the next start.
  } finally {
    asking.delete(account);
  }
}

async function grant(store: Store, keys: CollectionKeys, group: Ask[]) {
  let grants;
  try {
    grants = await keys.workflowKeys(group.map((a) => a.ask));
  } catch (e) {
    if (!(e instanceof KeyError && e.kind === "declined")) notice({ kind: "failed", text: errorText(e) });
    return;
  }
  for (const [i, { workflow }] of group.entries()) {
    try {
      await store.api.grantWorkflowKey(workflow.id, grants[i]);
    } catch (e) {
      notice({ kind: "failed", text: `${workflow.name} has no server key: ${errorText(e)}` });
    }
  }
}

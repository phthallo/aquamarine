import { createResource, createSignal, For, onCleanup, Show } from "solid-js";
import { Info } from "lucide-solid";
import type { Store } from "../../store";
import { keysFor, type CollectionKeys } from "../../collection_keys";
import type { WorkflowKey, WorkflowKeyEntry, WorkflowKeyHolder } from "../../types";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "~/ui/popover";
import { Switch as Toggle, SwitchControl, SwitchThumb } from "~/ui/switch";
import { attempt } from "../../notify";
import { fmtDayMonth } from "../../format";
import { dayOf } from "../../zone";
import { useStore } from "../../solid";
import { fallbackOn, setFallback } from "../../workflow_fallback";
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

// "a", "a and b", "a, b and c".
const listed = (items: string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

// The workspace's AI model host, read once per store.
const holders = new WeakMap<Store, Promise<WorkflowKeyHolder | null>>();
const holderOf = (store: Store) => {
  let holder = holders.get(store);
  if (!holder) holders.set(store, (holder = store.api.workflowKeyHolder().catch(() => null)));
  return holder;
};

// The names of the member's runners that report they run workflows, read
// once per store until `forgetRunners`. A session that can't list runners has none.
const runnerNames = new WeakMap<Store, Promise<string[]>>();
const workingRunners = (store: Store) => {
  let names = runnerNames.get(store);
  if (!names) runnerNames.set(store, (names = store.api.runners().then((list) => list.filter((r) => r.runs_workflows).map((r) => r.name), () => [])));
  return names;
};
export const forgetRunners = (store: Store) => runnerNames.delete(store);

const SWITCH = "Run workflows while my devices are off";

// The sentence in each encrypt confirm.
export const FALLBACK_NOTICE = `While your devices are off, the server can run your workflows with a copy of the key that your desktop app gives it. To stop that, turn off "${SWITCH}" under the collection.`;

// What the info button next to the switch says. `hosts`: where runs send
// what they read, from the workflows' copies and the workspace's AI model.
export function FallbackInfo(props: { hosts: string[] }) {
  const [open, setOpen] = createSignal(false);
  // Opened by a click, a tap or the keyboard: it stays until closed the same way or with Escape.
  let pinned = false;
  let pressing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const hover = (on: boolean) => {
    if (pinned) return;
    clearTimeout(timer);
    timer = setTimeout(() => setOpen(on), on ? 0 : 150);
  };
  const mouse = (e: PointerEvent, on: boolean) => { if (e.pointerType === "mouse") hover(on); };
  function change(next: boolean) {
    clearTimeout(timer);
    const click = pressing;
    pressing = false;
    // A click on a popover opened by hovering keeps it open.
    if (!next && click && !pinned) {
      pinned = true;
      return;
    }
    pinned = next;
    setOpen(next);
  }
  const host = () => (props.hosts.length ? ` at ${listed(props.hosts)}` : "");
  return (
    <Popover open={open()} onOpenChange={change} placement="bottom-start">
      <PopoverTrigger as={IconButton} size="sm" label="About running workflows while your devices are off" title=""
        onPointerDown={() => (pressing = true)} onPointerEnter={(e: PointerEvent) => mouse(e, true)} onPointerLeave={(e: PointerEvent) => mouse(e, false)}>
        <Info size={14} aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent class="fallback-info w-96" onOpenAutoFocus={(e: Event) => { if (!pinned) e.preventDefault(); }}
        onPointerEnter={(e: PointerEvent) => mouse(e, true)} onPointerLeave={(e: PointerEvent) => mouse(e, false)}>
        <p>When none of your devices or runners is online, workflows run on the server instead. While this is on, the server stores:</p>
        <ul class="list-disc pl-5">
          <li>A copy of this collection's key, which anyone who controls the server can use to read every record here, other members' too. Backups made in that time keep it.</li>
          <li>Each run's reply, unencrypted. It can quote what the run read.</li>
          <li>What a run writes to encrypted notes, unencrypted, for at most 30 days, until one of your devices encrypts it.</li>
          <li>Tasks and events a run creates, unencrypted, like all tasks.</li>
        </ul>
        <p>During a run, the records it reads are decrypted in the server's memory and sent to your AI model{host()}. They are not stored.</p>
        <p>While one of your runners is online, it runs them and the server doesn't.</p>
      </PopoverContent>
    </Popover>
  );
}

// Under an end-to-end encrypted collection's row: whether the server may run
// this member's workflows with a copy of its key. Off deletes the copies
// this member may remove, which for an owner or admin is every member's.
function FallbackSwitch(props: { store: Store; extensionId: string; collection: string; copies: WorkflowKeyEntry[]; onChange: () => void }) {
  const store = useStore(props.store);
  const [holder] = createResource(() => holderOf(props.store));
  const [runners] = createResource(() => workingRunners(props.store));
  const runnerLine = () => {
    const names = runners() ?? [];
    if (!names.length) return null;
    return names.length === 1 ? `Your runner ${names[0]} runs workflows when your other devices are off.` : `Your runners ${listed(names)} run workflows when your other devices are off.`;
  };
  const covering = () => props.copies.filter((e) => covers(e, props.extensionId, props.collection));
  const hosts = () => [...new Set([holder()?.provider_host, ...covering().map((e) => e.provider_host)].filter((h): h is string => !!h))];
  const on = () => (store(), fallbackOn(props.store, props.extensionId, props.collection));
  async function set(next: boolean) {
    if (next) return setFallback(props.store, props.extensionId, props.collection, true);
    const removed = covering().filter((e) => e.removable);
    if (removed.length) {
      const names = listed(removed.map((e) => `"${e.workflow_name}"`));
      const ok = await confirm("Stop running workflows on the server?", {
        body: `The server's key ${removed.length === 1 ? "copy" : "copies"} for ${names} ${removed.length === 1 ? "is" : "are"} deleted, including for any other collection ${removed.length === 1 ? "it covers" : "they cover"}. Runs wait for one of your devices.`,
        action: "Turn off", danger: true
      });
      if (!ok) return;
      const done = await attempt(async () => { for (const e of removed) await props.store.api.removeWorkflowKey(e.workflow_id); });
      props.onChange();
      if (!done) return;
    }
    setFallback(props.store, props.extensionId, props.collection, false);
  }
  return (
    <>
      <div class="row">
        <div class="row">
          <span>{SWITCH}</span>
          <FallbackInfo hosts={hosts()} />
        </div>
        <span class="switch-cell">
          <Toggle checked={on()} onChange={set}>
            <SwitchControl size="sm" label={SWITCH}><SwitchThumb /></SwitchControl>
          </Toggle>
        </span>
      </div>
      <Show when={runnerLine()}>{(line) => <div class="row"><div class="hint">{line()}</div></div>}</Show>
    </>
  );
}

// Under a collection's row in Settings > Encryption: the switch for the
// server fallback while it is end-to-end encrypted, then each workflow whose
// runs can read it with a copy the server holds.
export function ServerKeyCopies(props: { store: Store; extensionId: string; collection: string; copies: WorkflowKeyEntry[]; onChange: () => void }) {
  const store = useStore(props.store);
  const encrypted = () => (store(), keysFor(props.store).encrypted(props.extensionId, props.collection));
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
    <>
      <Show when={encrypted()}>
        <FallbackSwitch store={props.store} extensionId={props.extensionId} collection={props.collection} copies={props.copies} onChange={props.onChange} />
      </Show>
      <For each={mine()}>{(e) => (
        <div class="row">
          <div class="hint">{line(e)}</div>
          <Show when={e.removable}><Button size="sm" variant="outline" onClick={() => remove(e)}>Remove</Button></Show>
        </div>
      )}</For>
    </>
  );
}

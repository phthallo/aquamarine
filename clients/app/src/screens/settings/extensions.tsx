import { createEffect, createResource, createSignal, For, Show } from "solid-js";
import { BadgeCheck } from "lucide-solid";
import { Button } from "~/ui/button";
import { Chip, type ChipTone } from "~/ui/chip";
import { EmptyState } from "~/ui/empty-state";
import { Switch, SwitchControl, SwitchThumb } from "~/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogTitle, openDialog } from "~/ui/dialog";
import { useStore } from "../../solid";
import type { Store } from "../../store";
import { LoadState, MoreMenu, Row } from "./row";
import { attempt, notice } from "../../notify";
import { confirm } from "../confirm";
import { confirmPause } from "./workflows";
import { builtIn } from "../../extensions/hosts";
import { hostFor, manifestChanges, type ExtensionHost, type ExtensionState } from "../../extensions/host";
import { chosenOption, effectiveScopes, narrowScope, type IndexEntry, type Manifest } from "../../extensions/manifest";
import { checkFields } from "../../ui/check_fields";
import { Facts } from "~/ui/facts";
import "../../styles/later/extension.css";

// Scopes that reach beyond the family name suggests.
const LABELS: Record<string, string> = {
  "read:settings": "Read settings, devices, members and connections",
  "write:settings": "Change settings, devices, tokens, members and connections",
  "write:settings:theme": "Add saved themes",
  "read:workspace": "Read the workspace's name, layout and open page",
  "write:workspace": "Change the workspace's name and preferences",
  "read:extensions": "Read every extension's records",
  "write:extensions": "Change every extension's records"
};

// The server lets only managers register (enable) or remove an extension,
// so a member could install one and then neither enable nor remove it.
export const MANAGERS_ONLY = "Only the workspace owner and admins can change these.";

// "read:notes" as a sentence fragment for the permission prompt. A scope
// limited to one extension names it with `name`.
export function scopeLabel(scope: string, name: (id: string) => string = (id) => id) {
  const narrow = narrowScope(scope);
  if (narrow) return `${narrow.verb === "write" ? "Change" : "Read"} ${name(narrow.extension)}'s records`;
  const [verb, family] = scope.split(":");
  return LABELS[scope] || `${verb === "write" ? "Change" : "Read"} ${family}`;
}

const labelIn = (host: ExtensionHost) => (scope: string) => scopeLabel(scope, (id) => host.installed.get(id)?.manifest.name ?? id);

function asks(host: ExtensionHost, scopes: string[]) {
  return scopes.length ? `It asks to: ${scopes.map(labelIn(host)).join(", ").toLowerCase()}. It can do only these things.` : "It asks for no access to your data.";
}

// The manifest's scope question, one radio per option with what it allows
// and what it can't do, and the permissions the picked option gives.
// Resolves the option picked, or null when the dialog was dismissed.
function chooseScopes(host: ExtensionHost, manifest: Manifest, title: string, action: string): Promise<string | null> {
  const choices = manifest.scopeChoices!;
  const current = host.choiceOf(manifest.id);
  return openDialog<string | null>((close) => {
    const [picked, setPicked] = createSignal(choices.options.some((o) => o.id === current) ? current! : choices.default);
    return (
      <Dialog open onOpenChange={(open) => { if (!open) close(null); }}>
        <DialogContent class="confirm" closeButton={false}>
          <DialogTitle>{title}</DialogTitle>
          <form class="stack" onSubmit={(e) => { e.preventDefault(); close(picked()); }}>
            <fieldset class="scope-choice">
              <legend>{choices.question}</legend>
              <For each={choices.options}>{(option) => (
                <label class="scope-option">
                  <input type="radio" name="scope-choice" value={option.id} checked={picked() === option.id} onChange={() => setPicked(option.id)} />
                  <span class="stack">
                    <span>{option.label}</span>
                    <span class="muted">{option.allows}</span>
                    <span class="muted">{option.limits}</span>
                  </span>
                </label>
              )}</For>
            </fieldset>
            <DialogDescription>{asks(host, effectiveScopes(manifest, picked()))}</DialogDescription>
            <div class="form-actions">
              <Button type="submit">{action}</Button>
              <Button variant="outline" onClick={() => close(null)}>Cancel</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    );
  });
}

// The prompt before an extension gets access, listing the scopes its token
// gets. A manifest with a scope question asks it instead, and one that asks
// for nothing goes ahead without a prompt unless `always`. Resolves null
// when dismissed, else the option picked, if any.
async function approve(host: ExtensionHost, manifest: Manifest, title: string, action: string, always = false): Promise<{ choice?: string } | null> {
  if (manifest.scopeChoices) {
    const choice = await chooseScopes(host, manifest, title, action);
    return choice ? { choice } : null;
  }
  const scopes = effectiveScopes(manifest, null);
  if (!scopes.length && !always) return {};
  return await confirm(title, { body: asks(host, scopes), action }) ? {} : null;
}

// What the member already approved, such as on another device, isn't asked again.
// A part comes on with the extension it is in.
export async function confirmEnable(host: ExtensionHost, manifest: Manifest) {
  const whole = host.wholeNaming(manifest.id);
  if (whole) return confirmEnable(host, whole);
  if (manifest.partOf && host.installed.get(manifest.id)?.official) {
    let entry: IndexEntry | undefined;
    if (!await attempt(async () => { entry = (await host.index()).find((e) => e.id === manifest.partOf); })) return;
    if (entry) return installAndEnable(host, entry);
  }
  const approved = host.approvalFor(manifest) ?? await approve(host, manifest, `Enable ${manifest.name}?`, "Enable");
  if (approved) await attempt(() => host.enable(manifest.id, false, approved.choice));
}

// Install turns the extension on, so the access prompt comes first. A link
// from outside the app (`fromLink`) always asks, even for an extension that
// needs no access or that the member approved before.
export async function installAndEnable(host: ExtensionHost, entry: IndexEntry, fromLink = false) {
  let manifest: Manifest | undefined;
  if (!await attempt(async () => { manifest = await host.preview(entry); })) return;
  const title = `Install ${manifest!.name}?`;
  const approved = fromLink ? await approve(host, manifest!, title, "Install", true) : host.approvalFor(manifest!) ?? await approve(host, manifest!, title, "Install");
  if (!approved) return;
  if (!await attempt(() => host.install(entry, manifest))) return;
  await attempt(() => host.enable(manifest!.id, false, approved.choice));
}

// `?install=<id>` in the page's address, from the server's extension
// gallery: asks to install that extension from the server's own index.
// The address loses the parameter first, so a reload or Back asks no more.
export async function installFromAddress(host: ExtensionHost, index: IndexEntry[], manager: boolean) {
  const url = new URL(location.href);
  const id = url.searchParams.get("install");
  if (id == null) return;
  url.searchParams.delete("install");
  history.replaceState(history.state, "", url);
  if (host.installed.has(id)) return;
  if (!manager) return notice({ kind: "failed", text: MANAGERS_ONLY });
  if (!host.indexIsOfficial) return notice({ kind: "failed", text: `Not installed: this device installs extensions from ${indexHost(host.indexUrl)}` });
  const named = index.find((e) => e.id === id && !builtIn(id));
  const entry = index.find((e) => e.id === named?.partOf) ?? named;
  if (!entry) return notice({ kind: "failed", text: "This server has no such extension" });
  await installAndEnable(host, entry, true);
}

// A new answer mints a new token and limits its workflows to the new scopes.
async function changeScopes(host: ExtensionHost, manifest: Manifest) {
  const choice = await chooseScopes(host, manifest, `Change what ${manifest.name} can reach?`, "Save");
  if (choice && choice !== host.choiceOf(manifest.id)) await attempt(() => host.setScopeChoice(manifest.id, choice));
}

// Marks an extension that ships with Aquamarine, from the server's own index.
function Verified() {
  return <span class="verified" title="Official extension from Aquamarine"><BadgeCheck size={16} aria-hidden="true" /><span class="sr-only">Official</span></span>;
}

function indexHost(url: string) {
  try { return new URL(url).host; } catch { return url; }
}

// Where an installed copy came from.
function sourceOf(state: ExtensionState) {
  if (state.source === "folder") return "From the workspace folder";
  if (state.official) return "From the official index";
  return state.origin ? `From ${indexHost(state.origin)}` : "From a custom index";
}

// Asks before an update, listing what it changes in where the extension
// comes from, what it may read and change, and the AI tools it adds.
function reviewUpdate(host: ExtensionHost, state: ExtensionState, next: Manifest): Promise<boolean> {
  const c = manifestChanges(state.manifest, next, host.choiceOf(state.id));
  const label = labelIn(host);
  const lines: [ChipTone, string, string][] = [
    ...c.scopesAdded.map((s): [ChipTone, string, string] => ["warn", "Adds", label(s)]),
    ...c.scopesRemoved.map((s): [ChipTone, string, string] => ["neutral", "Removes", label(s)]),
    ...c.toolsAdded.map((t): [ChipTone, string, string] => ["warn", "Adds", `AI tool ${t}`]),
    ...c.toolsRemoved.map((t): [ChipTone, string, string] => ["neutral", "Removes", `AI tool ${t}`]),
    ...c.toolsChanged.map((t): [ChipTone, string, string] => ["warn", "Changes", `AI tool ${t}`]),
    ...c.workflowsChanged.map((w): [ChipTone, string, string] => ["warn", "Changes", `workflow ${w}`])
  ];
  return openDialog<boolean>((close) => (
    <Dialog open onOpenChange={(open) => { if (!open) close(false); }}>
      <DialogContent class="confirm" closeButton={false}>
        <DialogTitle>Update {state.manifest.name} to {next.version}?</DialogTitle>
        <ul class="update-changes">
          <li><Chip>Source</Chip> Unchanged, {sourceOf(state).toLowerCase()}</li>
          <For each={lines} fallback={<li><Chip>Access</Chip> No change to access or AI tools</li>}>{([tone, verb, text]) => <li><Chip tone={tone}>{verb}</Chip> {text}</li>}</For>
        </ul>
        <div class="form-actions">
          <Button onClick={() => close(true)}>Update</Button>
          <Button variant="outline" onClick={() => close(false)}>Cancel</Button>
        </div>
      </DialogContent>
    </Dialog>
  ));
}

// The row to bring into view, for links that open settings on one extension.
function reveal(el: HTMLElement) {
  requestAnimationFrame(() => {
    el.scrollIntoView({ block: "center" });
    el.classList.add("flash");
  });
}

export function Extensions(props: { store: Store; focus?: string | undefined }) {
  const store = useStore(props.store);
  const host = () => (store(), hostFor(props.store));
  // A copy from the workspace folder is its developer's to manage.
  // A part has the row of the extension it is in. It has its own only while
  // it is on without that one, as before both have updated, or when that
  // one doesn't name it.
  const states = () => {
    const all = host()?.states() || [];
    const inOther = (s: ExtensionState) => {
      const whole = host()!.wholeNaming(s.id);
      return whole ? !s.enabled || all.some((o) => o.enabled && o.id === whole.id) : !!s.manifest.partOf && s.official && !s.enabled;
    };
    return all.filter((s) => (!builtIn(s.id) || s.source === "folder") && !inOther(s));
  };
  const withParts = (state: ExtensionState) => [state.id, ...Object.keys(state.manifest.parts)];
  // Fetched once the host is made, which can be after this section opens.
  const [index, { refetch }] = createResource(host, async (h) => {
    try { return await h.index(); } catch (e) { notice({ kind: "failed", text: (e as Error).message }); return [] as IndexEntry[]; }
  });
  const installed = (id: string) => states().some((s) => s.id === id);
  // Installed is the one place to manage an extension, so it leaves this list.
  const available = () => (index() || []).filter((entry) => !entry.partOf && !installed(entry.id) && !builtIn(entry.id));
  const updateFor = (id: string) => host()?.updates(index() || []).find((entry) => entry.id === id);
  let revealed = false;

  // An update that asks for more access stays stopped until it is allowed.
  async function allowNewScopes(id: string, name: string) {
    const added = host()!.missingScopes(id);
    if (!added.length) return;
    const body = `It now also asks to: ${added.map(labelIn(host()!)).join(", ").toLowerCase()}. It stays off until you allow this.`;
    if (await confirm(`Allow ${name} more access?`, { body, action: "Allow" })) await attempt(() => host()!.grantScopes(id));
  }

  // The dialog lists what the update changes, so choosing Update also grants
  // the scopes it adds.
  // With `quiet`, an update that changes no access, tools or workflows goes
  // ahead without the dialog.
  async function update(state: ExtensionState, entry: IndexEntry, quiet = false) {
    let next: Manifest | undefined;
    if (!await attempt(async () => { next = await host()!.preview(entry); })) return;
    const same = quiet && !Object.values(manifestChanges(state.manifest, next!, host()!.choiceOf(state.id))).some((list) => list.length);
    if (!same && !await reviewUpdate(host()!, state, next!)) return;
    if (!await attempt(() => host()!.install(entry, next))) return;
    if (host()!.missingScopes(entry.id).length) await attempt(() => host()!.grantScopes(entry.id));
  }

  const updates = () => states().flatMap((state) => { const entry = updateFor(state.id); return entry ? [[state, entry] as const] : []; });
  // Every row says "Updating…" at once, then moves to its new version.
  async function updateAll() {
    const pending = new Map(updates().map(([state, entry]) => [entry.id, state]));
    await host()!.updateEach([...pending.keys()].map((id) => updateFor(id)!), (entry) => update(pending.get(entry.id)!, entry, true));
  }

  async function replace(state: ExtensionState, entry: IndexEntry) {
    const body = `It replaces the copy ${sourceOf(state).toLowerCase()}, stays off until you enable it, and can then read the records that copy saved.`;
    if (await confirm(`Install ${entry.name} from ${indexHost(host()!.indexUrl)}?`, { body, action: "Install", danger: true })) await attempt(() => host()!.install(entry));
  }

  // Turning it off pauses the workflows it set up for the member, so each
  // running one asks first.
  async function turnOff(state: ExtensionState) {
    const running = await props.store.api.workflows().then((list) => list.filter((w) => w.enabled && w.extension?.id === state.id), () => []);
    for (const w of running) if (!await confirmPause(w)) return;
    await attempt(() => host()!.disable(state.id));
  }

  async function uninstall(state: ExtensionState) {
    const body = state.enabled ? "It stays on for your other devices. To turn it off everywhere, use its switch." : "Its settings on this device are removed.";
    if (await confirm(`Uninstall ${state.manifest.name} from this device?`, { body, action: "Uninstall here", danger: true })) await attempt(() => host()!.uninstall(state.id));
  }
  // The row is one line; what it is and what it may reach open from its menu.
  const details = (state: ExtensionState) => openDialog<void>((close) => (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent class="confirm">
        <DialogTitle>{state.manifest.name} {state.manifest.version}<Show when={state.official}> <Verified /></Show></DialogTitle>
        <Show when={state.manifest.description}><DialogDescription>{state.manifest.description}</DialogDescription></Show>
        <p class="muted"><Facts of={access(state)} /></p>
        <Show when={state.manifest.capture}><p class="muted">From capture: {state.manifest.capture}</p></Show>
        <Show when={state.enabled && state.manifest.blueprints.length}>
          <div class="group">
            <For each={state.manifest.blueprints}>{(blueprint) => (
              <Row label={blueprint.name} hint={blueprint.description}>
                <Button size="sm" variant="outline" onClick={() => { close(); void attempt(async () => (await import("../../importers/ui")).addBlueprint(props.store, host()!, state.manifest, blueprint)); }}>Add</Button>
              </Row>
            )}</For>
          </div>
        </Show>
      </DialogContent>
    </Dialog>
  ));
  // What it may read and change, as two short lists, then where a copy
  // that is not the official one came from.
  const access = (state: ExtensionState) => {
    const labels = effectiveScopes(state.manifest, host()!.choiceOf(state.id)).map(labelIn(host()!));
    const after = (verb: string) => labels.filter((l) => l.startsWith(`${verb} `)).map((l) => l.slice(verb.length + 1));
    const reads = after("Read");
    const changes = after("Change");
    const other = labels.filter((l) => !/^(Read|Change) /.test(l));
    return [
      reads.length && `Reads ${reads.join(", ")}`,
      changes.length && `Changes ${changes.join(", ")}`,
      ...other,
      !labels.length && "No data access",
      !state.official && sourceOf(state)
    ];
  };
  const replacementFor = (id: string) => host()?.replacements(index() || []).find((entry) => entry.id === id);
  createEffect(() => {
    const list = index();
    // Waits for the member's role as well as the index.
    if (list && !index.loading && store().me) void installFromAddress(host()!, list, store().manager);
  });

  return (
    <>
      <div class="group" id="extensions">
        <div class="group-head">
          <h2>Installed</h2>
          <Show when={updates().length > 1}><Button size="sm" variant="outline" onClick={updateAll}>Update all</Button></Show>
        </div>
        <Show when={!store().manager}><div class="muted">{MANAGERS_ONLY}</div></Show>
        <For each={states()} fallback={<EmptyState size="line" title="No extensions installed" />}>{(state) => (
          <Row
            ref={(el) => { if (!revealed && withParts(state).includes(props.focus ?? "")) { revealed = true; reveal(el); } }}
            label={<>{state.manifest.name} <span class="muted">{state.manifest.version}</span><Show when={state.error}><span class="row-warning">{state.error}</span></Show></>}
          >
            <div class="row">
              <Show when={updateFor(state.id)}>{(entry) => (
                <Show when={!host()!.updating.has(state.id)} fallback={<span class="muted" role="status">Updating…</span>}>
                  <Button size="sm" variant="outline" onClick={() => host()!.updateEach([entry()], (e) => update(state, e))}>Update to {entry().version}</Button>
                </Show>
              )}</Show>
              <Show when={replacementFor(state.id)}>{(entry) => <Button size="sm" variant="outline" disabled={!store().manager} onClick={() => replace(state, entry())}>Install from {indexHost(host()!.indexUrl)}</Button>}</Show>
              <Show when={state.enabled && withParts(state).some((id) => host()!.canReconnect(id))}><Button size="sm" onClick={() => attempt(async () => { for (const id of withParts(state)) if (host()!.canReconnect(id)) await host()!.reconnect(id); })}>Reconnect</Button></Show>
              <Show when={state.enabled && host()!.missingScopes(state.id).length}><Button size="sm" disabled={!store().manager} onClick={() => allowNewScopes(state.id, state.manifest.name)}>Allow access</Button></Show>
              <Show when={state.enabled && state.manifest.scopeChoices}>{(choices) => (
                <Button size="sm" variant="outline" disabled={!store().manager} title={store().manager ? choices().question : MANAGERS_ONLY}
                  aria-label={`${choices().question} ${chosenOption(state.manifest, host()!.choiceOf(state.id))!.label}. Change`}
                  onClick={() => changeScopes(host()!, state.manifest)}>{chosenOption(state.manifest, host()!.choiceOf(state.id))!.label}</Button>
              )}</Show>
              <Switch title="On for all your devices" checked={state.enabled} disabled={!state.enabled && !store().manager}
                onChange={() => { if (state.enabled) void turnOff(state); else void confirmEnable(host()!, state.manifest); }}>
                <SwitchControl size="sm" label={`${state.manifest.name} on for all your devices`}><SwitchThumb /></SwitchControl>
              </Switch>
              <MoreMenu label={`${state.manifest.name} actions`} actions={[
                { label: "Details", run: () => void details(state) },
                state.source === "index" && { label: "Uninstall here", run: () => uninstall(state), disabled: !store().manager, title: store().manager ? undefined : MANAGERS_ONLY }
              ]} />
            </div>
          </Row>
        )}</For>
        <For each={host()?.folderErrors() || []}>{(skipped) => <Row label={skipped.folder ? `${skipped.name} folder` : skipped.name} hint={`Not loaded: ${skipped.message}`} />}</For>
      </div>
      <div class="group">
        <h2>Available</h2>
        <Show when={!index.loading} fallback={<LoadState error={null} retry={() => {}} />}>
          <For each={available()} fallback={<EmptyState size="line" title="Nothing else to install" />}>{(entry) => (
            <Row label={entry.name} hint={entry.description} detail={entry.author && `by ${entry.author}`}>
              <Button size="sm" variant="outline" disabled={!store().manager} onClick={() => installAndEnable(host()!, entry)}>Install</Button>
            </Row>
          )}</For>
        </Show>
        <div class="row add"><Button size="sm" variant="ghost" class="edge" onClick={() => refetch()}>Refresh</Button></div>
      </div>
    </>
  );
}

// Where extensions come from: the index URL and the local folder.
export function ExtensionSources(props: { store: Store }) {
  const store = useStore(props.store);
  const host = () => (store(), hostFor(props.store));
  const [indexUrl, setIndexUrl] = createSignal<string | null>(null);
  async function saveIndex(e: Event) {
    e.preventDefault();
    if (!checkFields(e.currentTarget as HTMLFormElement)) return;
    if (await attempt(() => host()!.setIndexUrl(indexUrl() ?? ""))) setIndexUrl(null);
  }
  return (
    <Show when={host()}>
      <div class="group">
        <h2>Sources</h2>
        <Row label="Index" hint={indexUrl() == null ? host()!.indexUrl : "Leave it empty for the server's own."}>
          <Show when={indexUrl() != null} fallback={<Button size="sm" variant="outline" onClick={() => setIndexUrl(props.store.read("ext_index_url") || "")}>Change</Button>}>
            <form class="field" onSubmit={saveIndex} noValidate>
              <div class="row">
                <input type="url" aria-label="Index URL" placeholder="https://…/index.json" value={indexUrl()!} onInput={(e) => setIndexUrl(e.currentTarget.value)} ref={(el) => queueMicrotask(() => { el.focus(); el.select(); })} />
                <Button size="sm" type="submit">Save</Button>
                <Button size="sm" variant="outline" type="button" onClick={() => setIndexUrl(null)}>Cancel</Button>
              </div>
            </form>
          </Show>
        </Row>
        <Show when={host()!.folder}>{(folder) => (
          <Row label="Folder" hint={folder()}>
            <Button size="sm" variant="outline" onClick={() => attempt(() => host()!.rescan())}>Rescan</Button>
          </Row>
        )}</Show>
      </div>
    </Show>
  );
}

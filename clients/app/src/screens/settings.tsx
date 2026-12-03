import { createEffect, createResource, createSignal, For, Show, Switch, Match, type JSX } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Screen } from "./shell";
import { Button } from "~/ui/button";
import { attempt } from "../notify";
import { fmtRelative } from "../format";
import { newWorkspace } from "./gate";
import { confirm, confirmLeave } from "./confirm";
import { shortList } from "./takedown";
import { ApiError } from "../api";
import { Row } from "./settings/row";
import { Members } from "./settings/members";
import { Devices } from "./settings/devices";
import { AccountKey } from "./settings/account_key";
import { Passkeys } from "./settings/passkeys";
import { Webhooks } from "./settings/webhooks";
import { Export } from "./settings/export";
import { Import } from "./settings/import";
import { AskKey } from "./settings/ask_key";
import { AiSettingsPanel } from "./settings/ai";
import { Tags } from "./settings/tags";
import { Connections } from "./settings/connections";
import { Extensions } from "./settings/extensions";
import { ThemeEditor } from "./settings/theme";
import { Domains } from "./settings/domains";
import { About } from "./settings/about";
import { PREFERENCE_GROUPS } from "../preference_fields.js";
import { PreferenceControl, type PreferenceField } from "./preference_control";

export const SETTINGS_GROUPS = [
  { name: "You", tabs: ["Appearance", "Theme", "General", "Notifications", "AI"] },
  { name: "Workspace", tabs: ["Workspace", "Tags", "Integrations", "Data"] },
  { name: "Account", tabs: ["Account", "About"] }
] as const;
export type SettingsTab = (typeof SETTINGS_GROUPS)[number]["tabs"][number];
export const SETTINGS_TABS: readonly SettingsTab[] = SETTINGS_GROUPS.flatMap((g) => g.tabs);
// The tab's name in a route and in an element id.
export const settingsTabSlug = (tab: string) => tab.toLowerCase().replace(/ /g, "-");
// Routes of tabs that were merged into another one.
const MERGED_TABS: Record<string, SettingsTab> = { preferences: "General", workday: "General", "search-answers": "AI" };

// Module-level so the chosen tab survives leaving and reopening Settings.
const [tab, setTab] = createSignal<SettingsTab>("Appearance");

type Group = { name: string; fields: PreferenceField[] };
const groups = PREFERENCE_GROUPS as Group[];

function Control(props: { store: Store; field: PreferenceField }) {
  const store = useStore(props.store);
  return (
    <PreferenceControl
      field={props.field}
      id={`pref-${props.field.key}`}
      value={store().preferences[props.field.key]}
      onChange={(value) => attempt(() => props.store.updatePreferences({ [props.field.key]: value }))}
    />
  );
}

// Custom CSS is on the Theme tab, after the colours it overrides. Theme
// and accent are set there by the presets and the colour overrides.
export const onThemeTab = (field: PreferenceField) => field.type === "css" || field.key === "custom_css_in_extensions";
const setByTheme = (field: PreferenceField) => field.key === "theme" || field.key === "accent";

// Every member sees workspace settings; the server lets only the owner and
// admins change them.
function ManagersOnly(props: { store: Store; children: JSX.Element }) {
  const store = useStore(props.store);
  return (
    <>
      <Show when={!store().manager}><div class="muted">Only the workspace owner and admins can change these.</div></Show>
      <fieldset class="plain" disabled={!store().manager}>{props.children}</fieldset>
    </>
  );
}

function Fields(props: { store: Store; group: string; title?: string; only?: (field: PreferenceField) => boolean; hint?: string; workspace?: boolean; children?: JSX.Element }) {
  const fields = () => (groups.find((g) => g.name === props.group)?.fields || []).filter(props.only || (() => true));
  const rows = () => (
    <>
      <For each={fields()}>{(field) => (
        <Row label={field.label} for={`pref-${field.key}`} hint={field.type === "css" ? props.hint ?? field.hint : field.hint} block={field.type === "css"}><Control store={props.store} field={field} /></Row>
      )}</For>
      {props.children}
    </>
  );
  return (
    <div class="group">
      <Show when={props.title}><h2>{props.title}</h2></Show>
      <Show when={props.workspace} fallback={rows()}><ManagersOnly store={props.store}>{rows()}</ManagersOnly></Show>
    </div>
  );
}

export async function confirmSignOut(store: Store) {
  const ok = store.pending ? await confirmLeave(store, "Sign out") : await confirm("Sign out of this device?", { action: "Sign out", danger: true });
  if (ok) store.signOut();
}

export function Settings(props: { store: Store; extension?: string }) {
  const store = useStore(props.store);
  const vault = () => store().vault;
  const vaultStatus = () => {
    const v = vault();
    return v.error ? v.error : v.busy ? "Writing" : v.mirroredAt ? `Mirrored ${fmtRelative(v.mirroredAt.toISOString())}` : "Not mirrored yet";
  };
  // The old folder keeps its files; the workspace mirrors into the new one.
  async function chooseVault() {
    const path = await vault().fs.pickFolder("Move the workspace to another folder");
    if (path) await attempt(() => vault().open(path));
  }
  const signOut = () => confirmSignOut(props.store);
  const [members] = createResource(() => tab() === "Workspace" && !store().offline, () => props.store.api.members().catch(() => null));
  const owner = () => members()?.members.some((m) => m.you && m.role === "owner") ?? false;
  async function deleteWorkspace() {
    const offline = (urls: string[]) =>
      `${urls.length === 1 ? "1 published page goes" : `${urls.length} published pages go`} offline permanently: ${shortList(urls)}.`;
    const shown = [...store().pages.values()].filter((p) => p.publication?.live).map((p) => store().publicUrl(p.publication!));
    const title = `Delete the workspace "${store().workspaceName}" and everything in it for every member?`;
    if (!(await confirm(title, { body: shown.length ? offline(shown) : undefined, action: "Delete workspace", danger: true }))) return;
    await attempt(async () => {
      try {
        await props.store.deleteWorkspace();
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 409)) throw e;
        // The local page list can be partial; the server names every live page.
        const urls: string[] = (e.data?.publications || []).map((p: { url: string }) => p.url);
        if (urls.some((u) => !shown.includes(u)) &&
          !(await confirm(title, { body: offline(urls), action: "Delete workspace", danger: true }))) return;
        await props.store.deleteWorkspace(true);
      }
    });
  }
  function onKey(e: KeyboardEvent) {
    const i = SETTINGS_TABS.indexOf(tab());
    if (e.key === "ArrowDown" || e.key === "ArrowRight") setTab(SETTINGS_TABS[(i + 1) % SETTINGS_TABS.length]);
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") setTab(SETTINGS_TABS[(i + SETTINGS_TABS.length - 1) % SETTINGS_TABS.length]);
    else return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }
  return (
    <>
      <header><h1>Settings</h1></header>
      <div class="settings-body">
        <div class="settings-tabs" role="tablist" aria-label="Settings sections" aria-orientation="vertical" onKeyDown={onKey}>
          <For each={SETTINGS_GROUPS}>{(group) => (
            <div class="settings-tab-group" role="presentation">
              <div class="settings-tab-heading" aria-hidden="true">{group.name}</div>
              <For each={group.tabs}>{(name) => (
                <button
                  type="button" role="tab" id={`settings-tab-${settingsTabSlug(name)}`} aria-controls="settings-panel"
                  aria-selected={tab() === name} tabIndex={tab() === name ? 0 : -1} onClick={() => setTab(name)}
                  ref={(el) => createEffect(() => {
                    // At narrow widths the tabs scroll sideways; keep the chosen one in view.
                    if (tab() === name) requestAnimationFrame(() => el.scrollIntoView?.({ block: "nearest", inline: "nearest" }));
                  })}
                >{name}</button>
              )}</For>
            </div>
          )}</For>
        </div>
        <div class="settings-panel" id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${settingsTabSlug(tab())}`}>
          <Switch>
            <Match when={tab() === "Appearance"}>
              <Fields store={props.store} group="Appearance" only={(f) => !onThemeTab(f) && !setByTheme(f)} />
            </Match>
            <Match when={tab() === "Theme"}>
              <div class="group"><ThemeEditor store={props.store} /></div>
              <Fields store={props.store} group="Appearance" only={onThemeTab} hint="Loads after the colours above. Hover a colour's name for its variable, such as --bg." />
            </Match>
            <Match when={tab() === "General"}>
              <Fields store={props.store} group="Workday" workspace />
              <Fields store={props.store} group="Preferences" />
            </Match>
            <Match when={tab() === "Notifications"}><Fields store={props.store} group="Notifications" workspace /></Match>
            <Match when={tab() === "Tags"}><div class="group"><Tags store={props.store} /></div></Match>
            <Match when={tab() === "AI"}>
              <AiSettingsPanel store={props.store} />
              <Fields store={props.store} group="Search answers" title="Search answers" workspace><AskKey store={props.store} /></Fields>
            </Match>
            <Match when={tab() === "Workspace"}>
              <div class="group">
                <Row label={store().accounts.length > 1 ? "Workspace" : store().workspaceName} hint={store().userName}>
                  <div class="row">
                    <Show when={store().accounts.length > 1}>
                      <select aria-label="Switch workspace" onChange={async (e) => {
                        const select = e.currentTarget;
                        if (await confirmLeave(props.store, "Switch")) props.store.switchWorkspace(select.value);
                        else select.value = props.store.accountId ?? "";
                      }}>
                        <For each={store().accounts}>{(a) => <option value={a.id} selected={a.id === store().accountId}>{a.name}</option>}</For>
                      </select>
                    </Show>
                    <Button size="sm" variant="outline" onClick={() => newWorkspace(props.store)}>New workspace</Button>
                  </div>
                </Row>
                <Show when={vault()?.enabled}>
                  <Row label="Folder" hint={vaultStatus()}>
                    <div class="row">
                      <span class="folder-path" title={vault().path}>{vault().displayPath(vault().path)}</span>
                      <Button size="sm" variant="outline" onClick={() => attempt(() => vault().fs.openFolder(vault().path))}>Open</Button>
                      <Button size="sm" variant="outline" onClick={chooseVault}>Change</Button>
                      <Show when={vault().error}>
                        <Button size="sm" variant="outline" onClick={() => vault().run()} disabled={vault().busy}>Try again</Button>
                      </Show>
                    </div>
                  </Row>
                </Show>
              </div>
              <Members store={props.store} />
              <Domains store={props.store} />
              <div class="group">
                <h2>Sync</h2>
                <Row label="Server"><span class="muted">{store().server}</span></Row>
                <Row label="Last sync" hint={store().error}>
                  <div class="row">
                    <span class="muted">{store().syncedAt ? fmtRelative(store().syncedAt!.toISOString()) : "never"}</span>
                    <Button size="sm" variant="outline" onClick={() => props.store.refresh()} disabled={store().syncing}>{store().syncing ? "Syncing" : "Sync now"}</Button>
                  </div>
                </Row>
              </div>
              <Show when={owner()}>
                <div class="group">
                  <h2>Danger</h2>
                  <Row label="Delete this workspace" hint="Its tasks and notes are deleted and every member loses access.">
                    <Button size="sm" variant="destructive" onClick={deleteWorkspace}>Delete workspace</Button>
                  </Row>
                </div>
              </Show>
            </Match>
            <Match when={tab() === "Account"}>
              <div class="group">
                <Row label={`Signed in as ${store().userName}`}>
                  <Button size="sm" variant="outline" onClick={signOut}>Sign out</Button>
                </Row>
              </div>
              <Devices store={props.store} />
              <AccountKey store={props.store} />
              <Passkeys store={props.store} />
            </Match>
            <Match when={tab() === "Integrations"}>
              <ManagersOnly store={props.store}>
                <div class="group">
                  <h2>Connections</h2>
                  <Connections store={props.store} />
                </div>
                <Webhooks store={props.store} />
              </ManagersOnly>
              <Extensions store={props.store} focus={props.extension} />
            </Match>
            <Match when={tab() === "Data"}>
              <div class="group">
                <h2>Export</h2>
                <Export store={props.store} />
              </div>
              <div class="group">
                <h2>Import</h2>
                <Import store={props.store} />
              </div>
            </Match>
            <Match when={tab() === "About"}><About store={props.store} /></Match>
          </Switch>
        </div>
      </div>
    </>
  );
}

// `settings/<tab>` opens on that tab, named in lower case as in the route.
// `settings/integrations/<extension id>` also scrolls to that extension.
export function settingsScreen(store: Store, initial?: string): Screen {
  const [name, extension] = (initial || "").split("/");
  const slug = name?.toLowerCase();
  const match = slug && (MERGED_TABS[slug] ?? SETTINGS_TABS.find((t) => settingsTabSlug(t) === slug));
  if (match) setTab(match);
  const focus = match === "Integrations" && extension ? decodeURIComponent(extension) : undefined;
  return mountScreen(() => <Settings store={store} extension={focus} />, "page settings");
}

import { For, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Screen } from "./shell";
import { Button } from "~/ui/button";
import { attempt } from "../notify";
import { fmtRelative } from "../format";
import { openExternal } from "../platform";
import { newWorkspace } from "./gate";
import { confirm } from "./confirm";
import { Row } from "./settings/row";
import { Members } from "./settings/members";
import { Devices } from "./settings/devices";
import { Passkeys } from "./settings/passkeys";
import { Webhooks } from "./settings/webhooks";
import { Export } from "./settings/export";
import { Import } from "./settings/import";
import { AskKey } from "./settings/ask_key";
import { Tags } from "./settings/tags";
import { Connections } from "./settings/connections";
import { Extensions } from "./settings/extensions";
import { PREFERENCE_GROUPS } from "../preference_fields.js";
import { PreferenceControl, type PreferenceField } from "./preference_control";

function Control(props: { store: Store; field: PreferenceField }) {
  const store = useStore(props.store);
  return (
    <PreferenceControl
      field={props.field}
      value={store().preferences[props.field.key]}
      onChange={(value) => attempt(() => props.store.updatePreferences({ [props.field.key]: value }))}
    />
  );
}

export function Settings(props: { store: Store }) {
  const store = useStore(props.store);
  const vault = () => store().vault;
  const vaultStatus = () => {
    const v = vault();
    return v.error ? v.error : v.busy ? "Writing" : v.mirroredAt ? `Mirrored ${fmtRelative(v.mirroredAt.toISOString())}` : "Not mirrored yet";
  };
  async function chooseVault() {
    const path = await vault().fs.pickFolder();
    if (path) await attempt(() => vault().open(path));
  }
  async function signOut() {
    if (await confirm("Sign out of this device?", { action: "Sign out", danger: true })) props.store.signOut();
  }
  async function deleteWorkspace() {
    const ok = await confirm(`Delete the workspace "${store().workspaceName}" and everything in it for every member?`, { action: "Delete workspace", danger: true });
    if (ok) await attempt(() => props.store.deleteWorkspace());
  }
  return (
    <>
      <header><h1>Settings</h1></header>
      <div class="group">
        <h2>Workspace</h2>
        <Row label={store().workspaceName} hint={store().userName}>
          <div class="row">
            <Show when={store().accounts.length > 1}>
              <select onChange={(e) => props.store.switchWorkspace(e.currentTarget.value)}>
                <For each={store().accounts}>{(a) => <option value={a.id} selected={a.id === store().accountId}>{a.name}</option>}</For>
              </select>
            </Show>
            <Button size="sm" variant="outline" onClick={() => newWorkspace(props.store)}>New workspace</Button>
          </div>
        </Row>
      </div>
      <For each={PREFERENCE_GROUPS as { name: string; fields: PreferenceField[] }[]}>{(group) => (
        <div class="group">
          <h2>{group.name}</h2>
          <For each={group.fields}>{(field) => (
            <Row label={field.label} hint={field.hint} block={field.type === "css"}><Control store={props.store} field={field} /></Row>
          )}</For>
          <Show when={group.name === "Ask"}><AskKey store={props.store} /></Show>
        </div>
      )}</For>
      <div class="group">
        <h2>Tags</h2>
        <Tags store={props.store} />
      </div>
      <div class="group">
        <h2>Integrations</h2>
        <Connections store={props.store} />
      </div>
      <Extensions store={props.store} />
      <div class="group">
        <h2>Export</h2>
        <Export store={props.store} />
      </div>
      <div class="group">
        <h2>Import</h2>
        <Import store={props.store} />
      </div>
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
      <Show when={vault()?.available}>
        <div class="group">
          <h2>Local vault</h2>
          <Show
            when={vault().enabled}
            fallback={
              <Row label="Folder" hint="Markdown files that open as an Obsidian vault. Edits there sync back.">
                <Button size="sm" variant="outline" onClick={chooseVault}>Choose folder</Button>
              </Row>
            }
          >
            <Row label="Folder" hint={vaultStatus()}>
              <div class="row">
                <span class="muted">{vault().path}</span>
                <Button size="sm" variant="outline" onClick={() => vault().run()} disabled={vault().busy}>Mirror now</Button>
                <Button size="sm" variant="outline" onClick={() => vault().close()}>Stop</Button>
              </div>
            </Row>
          </Show>
        </div>
      </Show>
      <Members store={props.store} />
      <Devices store={props.store} />
      <Passkeys store={props.store} />
      <Webhooks store={props.store} />
      <div class="group">
        <h2>Account</h2>
        <Row label={`Signed in as ${store().userName}`}>
          <Button size="sm" variant="destructive" onClick={signOut}>Sign out</Button>
        </Row>
        <Row label="Delete this workspace" hint="Only the owner can. Tasks, pages and members go with it.">
          <Button size="sm" variant="destructive" onClick={deleteWorkspace}>Delete workspace</Button>
        </Row>
      </div>
    </>
  );
}

export function settingsScreen(store: Store): Screen {
  return mountScreen(() => <Settings store={store} />, "page settings");
}

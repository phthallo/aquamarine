import { For, Show, Switch, Match } from "solid-js";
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
import { PREFERENCE_GROUPS, timezoneOptions } from "../preference_fields.js";
import { Export } from "./settings/export";
import { Import } from "./settings/import";
import { AskKey } from "./settings/ask_key";
import { Tags } from "./settings/tags";
import { Connections } from "./settings/connections";

type Option = [string, string];
interface PreferenceField {
  key: string;
  label: string;
  type: string;
  hint?: string;
  options?: Option[];
  min?: number;
  max?: number;
  unit?: string;
}

function Control(props: { store: Store; field: PreferenceField }) {
  const store = useStore(props.store);
  const current = () => store().preferences[props.field.key];
  const set = (value: unknown) => attempt(() => props.store.updatePreferences({ [props.field.key]: value }));
  const chosen = () => (Array.isArray(current()) ? (current() as string[]) : []);
  const options = () => (props.field.type === "timezone" ? (timezoneOptions(current() as string) as Option[]) : props.field.options || []);
  return (
    <Switch fallback={<input type="text" value={(current() as string) || ""} onChange={(e) => set(e.currentTarget.value)} />}>
      <Match when={props.field.type === "segment"}>
        <span class="segment">
          <For each={props.field.options}>{([value, label]) => (
            <button type="button" aria-pressed={current() === value} onClick={() => set(value)}>{label}</button>
          )}</For>
        </span>
      </Match>
      <Match when={props.field.type === "select" || props.field.type === "timezone"}>
        <select onChange={(e) => set(e.currentTarget.value)}>
          <For each={options()}>{([value, label]) => <option value={value} selected={value === current()}>{label}</option>}</For>
        </select>
      </Match>
      <Match when={props.field.type === "accent"}>
        <div class="swatches">
          <For each={props.field.options}>{([name, color]) => (
            <button type="button" class="swatch" style={{ background: color }} aria-pressed={current() === name} aria-label={name} title={name} onClick={() => set(name)} />
          )}</For>
        </div>
      </Match>
      <Match when={props.field.type === "checks"}>
        <div class="checks">
          <For each={props.field.options}>{([value, label]) => (
            <label>
              <input
                type="checkbox"
                checked={chosen().includes(value)}
                onChange={(e) => set(e.currentTarget.checked ? [...chosen(), value] : chosen().filter((v) => v !== value))}
              />
              {label}
            </label>
          )}</For>
        </div>
      </Match>
      <Match when={props.field.type === "time"}>
        <input type="time" value={(current() as string) || ""} onChange={(e) => set(e.currentTarget.value)} />
      </Match>
      <Match when={props.field.type === "number"}>
        <span class="unit">
          <input type="number" min={props.field.min} max={props.field.max} value={(current() as number) ?? ""} onChange={(e) => set(Number(e.currentTarget.value))} />
          {props.field.unit}
        </span>
      </Match>
      <Match when={props.field.type === "check"}>
        <input type="checkbox" checked={current() === true} onChange={(e) => set(e.currentTarget.checked)} />
      </Match>
      <Match when={props.field.type === "css"}>
        <textarea rows={4} spellcheck={false} value={(current() as string) || ""} onChange={(e) => set(e.currentTarget.value)} />
      </Match>
    </Switch>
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
              <Row label="Folder" hint="Notes and tasks are kept as Markdown in the folder and open as an Obsidian vault. Notes edited there are sent to the server.">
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
      </div>
    </>
  );
}

export function settingsScreen(store: Store): Screen {
  return mountScreen(() => <Settings store={store} />, "page settings");
}

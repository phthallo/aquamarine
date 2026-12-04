import { Show, type JSX } from "solid-js";
import { useStore } from "../../solid";
import type { Store } from "../../store";
import { attempt } from "../../notify";
import { PREFERENCE_GROUPS } from "../../preference_fields.js";
import { PreferenceControl, type PreferenceField } from "../preference_control";
import { Row } from "./row";

// Every member sees workspace settings; the server lets only the owner and
// admins change them.
export function ManagersOnly(props: { store: Store; children: JSX.Element }) {
  const store = useStore(props.store);
  return (
    <>
      <Show when={!store().manager}><div class="muted">Only the workspace owner and admins can change these.</div></Show>
      <fieldset class="plain" disabled={!store().manager}>{props.children}</fieldset>
    </>
  );
}

const FIELDS = (PREFERENCE_GROUPS as { fields: PreferenceField[] }[]).flatMap((g) => g.fields);

export function prefField(name: string): PreferenceField {
  const field = FIELDS.find((f) => f.key === name);
  if (!field) throw new Error(`No preference named ${name}`);
  return field;
}

const save = (store: Store, name: string, value: unknown) => attempt(() => store.updatePreferences({ [name]: value }));

// One workspace preference's control, saved as it changes.
export function Pref(props: { store: Store; name: string; label?: string }) {
  const store = useStore(props.store);
  return (
    <PreferenceControl field={prefField(props.name)} id={`pref-${props.name}`} label={props.label}
      value={store().preferences[props.name]} onChange={(value) => save(props.store, props.name, value)} />
  );
}

// A settings line for one preference.
export function PrefRow(props: { store: Store; name: string; label?: string; hint?: string | null; block?: boolean }) {
  const field = () => prefField(props.name);
  return (
    <Row label={props.label ?? field().label} for={`pref-${props.name}`} hint={props.hint === undefined ? field().hint : props.hint} block={props.block}>
      <Pref store={props.store} name={props.name} />
    </Row>
  );
}

// A yes/no preference as a labelled checkbox, for lines that list several.
export function PrefCheck(props: { store: Store; name: string; label: string }) {
  const store = useStore(props.store);
  return (
    <label class="check">
      <input type="checkbox" id={`pref-${props.name}`} checked={store().preferences[props.name] === true} onChange={(e) => save(props.store, props.name, e.currentTarget.checked)} />
      {props.label}
    </label>
  );
}

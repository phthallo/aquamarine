import { For, Show, createUniqueId } from "solid-js";

// One setting of the Display menu: its name and a select.
export function Setting(props: { label: string; value: string | undefined; options: { id: string; label: string }[]; none?: string; onChange: (value: string | undefined) => void }) {
  const id = createUniqueId();
  return (
    <div class="gview-setting">
      <label for={id}>{props.label}</label>
      <select id={id} onChange={(e) => props.onChange(e.currentTarget.value || undefined)}>
        <Show when={props.none}><option value="" selected={!props.value}>{props.none}</option></Show>
        <For each={props.options}>{(o) => <option value={o.id} selected={o.id === props.value}>{o.label}</option>}</For>
      </select>
    </div>
  );
}

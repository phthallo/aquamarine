import { For, Switch, Match } from "solid-js";
import { timezoneOptions } from "../preference_fields.js";

// The control for one workspace preference, as `preference_fields.js`
// describes it. Settings and onboarding both build their forms from it.

export type Option = [string, string];

export interface PreferenceField {
  key: string;
  label: string;
  type: string;
  hint?: string;
  options?: Option[];
  min?: number;
  max?: number;
  unit?: string;
}

export function PreferenceControl(props: { field: PreferenceField; value: unknown; onChange: (value: unknown) => void }) {
  const current = () => props.value;
  const set = (value: unknown) => { if (JSON.stringify(value) !== JSON.stringify(current())) props.onChange(value); };
  // A number outside min and max is brought inside; one that does not parse
  // saves nothing and the saved value comes back.
  const setNumber = (input: HTMLInputElement) => {
    const text = input.value.trim();
    let n = text ? Number(text) : NaN;
    if (Number.isFinite(n)) {
      if (props.field.min != null) n = Math.max(n, props.field.min);
      if (props.field.max != null) n = Math.min(n, props.field.max);
      set(n);
    }
    input.value = String(Number.isFinite(n) ? n : current() ?? "");
  };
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
          <input type="number" min={props.field.min} max={props.field.max} value={(current() as number) ?? ""} onChange={(e) => setNumber(e.currentTarget)} />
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

// The fields with these keys, in this order, from any group.
export function fieldsFor(groups: { fields: PreferenceField[] }[], keys: string[]): PreferenceField[] {
  const all = groups.flatMap((g) => g.fields);
  return keys.map((key) => all.find((f) => f.key === key)).filter((f): f is PreferenceField => f != null);
}

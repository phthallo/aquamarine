import { createSignal, For, Switch, Match } from "solid-js";
import { cssProblem } from "../theme_edit";
import { TimezonePicker } from "./timezone_picker";
import { Segmented } from "~/ui/segmented";
import { ColorSwatches } from "~/ui/color-swatches";
import { Switch as Toggle, SwitchControl, SwitchThumb } from "~/ui/switch";
import "../styles/later/settings_screen.css";

// The control for one workspace preference, as `preference_fields.js`
// describes it. Settings and onboarding both build their forms from it.

export type Option = [string, string];

export interface PreferenceField {
  key: string;
  label: string;
  type: string;
  hint?: string;
  options?: Option[];
  // "checks" only: one-letter toggles in a row, each named in full for screen readers.
  letters?: boolean;
  min?: number;
  max?: number;
  unit?: string;
}

// `id` goes on the control; a group of buttons or checkboxes is also
// labelled by the element with id `<id>-label`. `label` names a control that
// shares a line with others and has no label of its own.
export function PreferenceControl(props: { field: PreferenceField; value: unknown; id?: string | undefined; label?: string | undefined; onChange: (value: unknown) => void }) {
  const labelledBy = () => (props.id && !props.label ? `${props.id}-label` : undefined);
  const role = () => (props.id ? "group" : undefined);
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
  const options = () => props.field.options || [];
  return (
    <Switch fallback={<input type="text" id={props.id} value={(current() as string) || ""} onChange={(e) => set(e.currentTarget.value)} />}>
      <Match when={props.field.type === "segment"}>
        <Segmented id={props.id} label={props.label} labelledBy={labelledBy()} options={options()} value={current() as string | undefined} onChange={set} />
      </Match>
      <Match when={props.field.type === "timezone"}>
        <TimezonePicker id={props.id} label={props.field.label} value={(current() as string) || Intl.DateTimeFormat().resolvedOptions().timeZone} onChange={set} />
      </Match>
      <Match when={props.field.type === "select"}>
        <select id={props.id} aria-label={props.label} onChange={(e) => set(e.currentTarget.value)}>
          <For each={options()}>{([value, label]) => <option value={value} selected={value === current()}>{label}</option>}</For>
        </select>
      </Match>
      <Match when={props.field.type === "accent"}>
        <ColorSwatches
          id={props.id}
          label={props.label}
          labelledBy={labelledBy()}
          colors={options().map(([name]) => name)}
          fill={(name) => options().find(([n]) => n === name)?.[1] ?? ""}
          value={(current() as string) || ""}
          onChange={set}
        />
      </Match>
      <Match when={props.field.type === "checks"}>
        <div class="checks" classList={{ letters: !!props.field.letters }} id={props.id} role={role()} aria-labelledby={labelledBy()}>
          <For each={props.field.options}>{([value, label]) => (
            <label title={props.field.letters ? label : undefined}>
              <input
                type="checkbox"
                aria-label={props.field.letters ? value[0].toUpperCase() + value.slice(1) : undefined}
                checked={chosen().includes(value)}
                onChange={(e) => set(e.currentTarget.checked ? [...chosen(), value] : chosen().filter((v) => v !== value))}
              />
              {props.field.letters ? <span aria-hidden="true">{label[0]}</span> : label}
            </label>
          )}</For>
        </div>
      </Match>
      <Match when={props.field.type === "time"}>
        <input type="time" id={props.id} aria-label={props.label} value={(current() as string) || ""} onChange={(e) => set(e.currentTarget.value)} />
      </Match>
      <Match when={props.field.type === "number"}>
        <span class="unit">
          <input type="number" inputMode="decimal" id={props.id} aria-label={props.label} min={props.field.min} max={props.field.max} value={(current() as number) ?? ""} onChange={(e) => setNumber(e.currentTarget)} />
          {props.field.unit}
        </span>
      </Match>
      <Match when={props.field.type === "check"}>
        <Toggle class="pref-switch" checked={current() === true} onChange={set}><SwitchControl size="sm" inputId={props.id} label={props.label}><SwitchThumb /></SwitchControl></Toggle>
      </Match>
      <Match when={props.field.type === "css"}>
        <CssField id={props.id} value={(current() as string) || ""} onChange={set} />
      </Match>
    </Switch>
  );
}

// Saved on change even when broken; the line under it says where.
function CssField(props: { id?: string | undefined; value: string; onChange: (css: string) => void }) {
  const [problem, setProblem] = createSignal(cssProblem(props.value));
  const problemId = `css-problem-${props.id ?? "custom"}`;
  return (
    <>
      <textarea
        id={props.id} class="css-editor" rows={6} spellcheck={false} aria-describedby={problemId}
        placeholder={".note h1 {\n  color: var(--accent);\n}"}
        value={props.value}
        onInput={(e) => setProblem(cssProblem(e.currentTarget.value))}
        onChange={(e) => props.onChange(e.currentTarget.value)}
      />
      <div class="row-warning" id={problemId} role="status">{problem() ?? ""}</div>
    </>
  );
}

// The fields with these keys, in this order, from any group.
export function fieldsFor(groups: { fields: PreferenceField[] }[], keys: string[]): PreferenceField[] {
  const all = groups.flatMap((g) => g.fields);
  return keys.map((key) => all.find((f) => f.key === key)).filter((f): f is PreferenceField => f != null);
}

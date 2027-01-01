import { For, Match, Show, Switch } from "solid-js";
import type { Store } from "../../store";
import type { ToolProperty, WorkflowTool } from "../../types";
import { RecordField, recordKind } from "./record_field";

// What the form holds for each argument: an input's text, or a checkbox's state.
export type ToolValues = Record<string, string | boolean>;

// "list": an array of strings, typed as one line separated by commas.
// "record": the id of a record, chosen by its name.
type Kind = "record" | "select" | "checkbox" | "number" | "text" | "textarea" | "list" | "json";

// As in the extension forms (`fieldKind` in extensions/ui.js).
const LONG_TEXT = 200;

function typeOf(prop: ToolProperty) {
  const types = (Array.isArray(prop.type) ? prop.type : [prop.type]).filter((t) => t && t !== "null");
  return types.length === 1 ? types[0] : undefined;
}

// A property the form has no input for is written as JSON.
function kindOf(prop: ToolProperty): Kind {
  if (Array.isArray(prop.enum)) return prop.enum.every((v) => ["string", "number", "boolean"].includes(typeof v)) ? "select" : "json";
  const type = typeOf(prop);
  if (type === "boolean") return "checkbox";
  if (type === "integer" || type === "number") return "number";
  if (type === "string" && recordKind(prop)) return "record";
  if (type === "string") return prop["x-input"] === "textarea" || (prop.maxLength ?? 0) > LONG_TEXT ? "textarea" : "text";
  if (type === "array" && prop.items && typeof prop.items === "object" && typeOf(prop.items) === "string" && !prop.items.enum) return "list";
  return "json";
}

const labelOf = (key: string, prop: ToolProperty) => prop.title || (key.charAt(0).toUpperCase() + key.slice(1)).replace(/[_-]+/g, " ");

// The record that the tool is about first, then the required arguments, in the
// order `required` lists them, then the others in the properties' order: a
// server may list the properties alphabetically, which puts "ends_at" before "starts_at".
function fieldsOf(tool: WorkflowTool) {
  const required = tool.input_schema?.required ?? [];
  const fields = Object.entries(tool.input_schema?.properties ?? {}).map(([key, given]) => {
    const prop: ToolProperty = given && typeof given === "object" ? given : {};
    return { key, prop, kind: kindOf(prop), label: labelOf(key, prop), required: required.includes(key) };
  });
  const rank = (key: string) => required.indexOf(key);
  const about = fields.filter((f) => f.key === "id" && f.kind === "record");
  const rest = fields.filter((f) => !about.includes(f));
  return [...about, ...rest.filter((f) => f.required).sort((a, b) => rank(a.key) - rank(b.key)), ...rest.filter((f) => !f.required)];
}

// The inputs' values for `saved` arguments, or for the schema's defaults.
export function toolValues(tool: WorkflowTool, saved?: Record<string, unknown> | null): ToolValues {
  const values: ToolValues = {};
  for (const { key, prop, kind } of fieldsOf(tool)) {
    const value = saved && key in saved ? saved[key] : prop.default;
    if (kind === "checkbox") values[key] = value === true;
    else if (kind === "list") values[key] = Array.isArray(value) ? value.join(", ") : "";
    else if (kind === "json") values[key] = value === undefined ? "" : JSON.stringify(value, null, 2);
    else if (kind === "select") values[key] = prop.enum!.includes(value) ? String(value) : "";
    else values[key] = value == null ? "" : String(value);
  }
  return values;
}

// What is wrong with one argument, shown at its input.
export interface FieldProblem { key: string; text: string }

// The argument that a server's refusal starts with: "Note: This note wasn't found."
export function refusedField(tool: WorkflowTool | undefined, message: string): FieldProblem | null {
  const text = message.replace(/^Step \d+: /, "");
  const f = tool && fieldsOf(tool).find((f) => f.kind === "record" && text.startsWith(`${f.label}: `));
  return f ? { key: f.key, text: text.slice(f.label.length + 2) } : null;
}

// The arguments to save, typed as the schema says, or what is wrong with the
// first input that can't be read, with its `key` where the input shows it. An
// optional input left empty is left out, and so is an optional checkbox left unchecked unless it is on by default.
export function toolArguments(tool: WorkflowTool, values: ToolValues): { arguments: Record<string, unknown> } | { error: string; key?: string } {
  const out: Record<string, unknown> = {};
  for (const { key, prop, kind, label, required } of fieldsOf(tool)) {
    if (kind === "checkbox") {
      const on = values[key] === true;
      if (on || required || prop.default === true) out[key] = on;
      continue;
    }
    const text = String(values[key] ?? "").trim();
    if (!text) {
      if (required) return { error: `${label} is required.`, ...(kind === "record" && { key }) };
      continue;
    }
    if (kind === "number") {
      const number = Number(text);
      if (!Number.isFinite(number)) return { error: `${label} must be a number.` };
      if (typeOf(prop) === "integer" && !Number.isInteger(number)) return { error: `${label} must be a whole number.` };
      out[key] = number;
    } else if (kind === "list") {
      out[key] = text.split(",").map((item) => item.trim()).filter(Boolean);
    } else if (kind === "select") {
      out[key] = prop.enum!.find((v) => String(v) === text);
    } else if (kind === "json") {
      try {
        out[key] = JSON.parse(text);
      } catch {
        return { error: `${label} must be valid JSON.` };
      }
    } else {
      out[key] = text;
    }
  }
  return { arguments: out };
}

// One input for each argument of `tool`, the required ones first.
// `ids`: what the inputs' ids start with, unique to each step of the form.
// `step`: the step they are in, from 1.
export function ToolFields(props: { store: Store; step: number; problem?: FieldProblem | null; tool: WorkflowTool; values: ToolValues; onChange: (key: string, value: string | boolean) => void; ids?: string }) {
  const text = (key: string) => String(props.values[key] ?? "");
  const fields = () => fieldsOf(props.tool);
  return (
    <Show when={fields().length}>
      <div class="ai-fields">
        <For each={fields()}>{(f, i) => {
          const set = (e: { currentTarget: { value: string } }) => props.onChange(f.key, e.currentTarget.value);
          const placeholder = f.required ? undefined : "Optional";
          // The description sits outside the label, so it is not read as the input's name.
          const id = `${props.ids ?? "workflow-argument"}-${i()}`;
          const described = f.prop.description ? `${id}-hint` : undefined;
          const hint = <Show when={f.prop.description}><span class="hint" id={`${id}-hint`}>{f.prop.description}</span></Show>;
          return (
            <Show when={f.kind !== "checkbox"} fallback={
              <div class="field wide">
                <label class="check"><input type="checkbox" aria-describedby={described} checked={props.values[f.key] === true} onChange={(e) => props.onChange(f.key, e.currentTarget.checked)} />{f.label}</label>
                {hint}
              </div>
            }>
              <div class="field" classList={{ wide: f.kind === "textarea" || f.kind === "json" }}>
                <label class="label" for={id}>{f.label}</label>
                <Switch>
                  <Match when={f.kind === "record"}>
                    <RecordField store={props.store} id={id} kind={recordKind(f.prop)!} prop={f.prop} label={f.label} required={f.required} value={text(f.key)} step={props.step}
                      error={props.problem?.key === f.key ? props.problem.text : undefined} describedBy={described} onChange={(value) => props.onChange(f.key, value)} />
                  </Match>
                  <Match when={f.kind === "select"}>
                    <select id={id} aria-describedby={described} required={f.required} value={text(f.key)} onChange={set}>
                      <option value="">{f.required ? "" : "None"}</option>
                      <For each={f.prop.enum}>{(v) => <option value={String(v)} selected={String(v) === text(f.key)}>{String(v)}</option>}</For>
                    </select>
                  </Match>
                  <Match when={f.kind === "number"}>
                    <input type="number" inputMode={(f.prop.minimum ?? -1) >= 0 ? "decimal" : undefined} id={id} aria-describedby={described} required={f.required} placeholder={placeholder} step={typeOf(f.prop) === "integer" ? 1 : "any"} min={f.prop.minimum} max={f.prop.maximum} value={text(f.key)} onInput={set} />
                  </Match>
                  <Match when={f.kind === "text"}>
                    <input type="text" id={id} aria-describedby={described} required={f.required} placeholder={placeholder} maxLength={f.prop.maxLength} value={text(f.key)} onInput={set} />
                  </Match>
                  <Match when={f.kind === "list"}>
                    <input type="text" id={id} aria-describedby={described} required={f.required} placeholder={f.required ? "Separate with commas" : "Optional, separate with commas"} value={text(f.key)} onInput={set} />
                  </Match>
                  <Match when={f.kind === "textarea"}>
                    <textarea id={id} aria-describedby={described} rows={4} required={f.required} placeholder={placeholder} maxLength={f.prop.maxLength} value={text(f.key)} onInput={set} />
                  </Match>
                  <Match when={f.kind === "json"}>
                    <textarea id={id} aria-describedby={described} rows={4} required={f.required} placeholder={f.required ? "JSON" : "JSON, optional"} spellcheck={false} value={text(f.key)} onInput={set} />
                  </Match>
                </Switch>
                {hint}
              </div>
            </Show>
          );
        }}</For>
      </div>
    </Show>
  );
}

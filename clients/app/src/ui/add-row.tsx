import { createSignal, createUniqueId, onMount, Show, type JSX } from "solid-js";
import { Button } from "./button";
import "../styles/later/settings_screen.css";

// What an add returns: nothing when it worked, or the error to show under
// the field.
export type AddOutcome = string | null | undefined | void;

export type AddRowProps = {
  // The field's accessible name, and its placeholder unless one is given.
  label: string;
  placeholder?: string;
  type?: "text" | "url" | "email" | "password";
  submit?: string;
  autocomplete?: string;
  maxLength?: number;
  // Focus the field when the row first shows, for a list that opens to add.
  autofocus?: boolean;
  // Text that was typed before, and each change of it, for a form that keeps
  // what is typed after its screen is left.
  initial?: string;
  onText?: (value: string) => void;
  // Fields that follow from the first one, shown once it has text. They are
  // made once, and get the field's text as it changes; fill them with
  // `derived` so a value the user typed is kept. Their values are read from
  // the form in `onAdd`.
  details?: (value: () => string) => JSX.Element;
  onAdd: (value: string, form: HTMLFormElement) => Promise<AddOutcome> | AddOutcome;
};

// The last row of a list: a field and Add. Enter adds; the field empties
// and keeps focus for the next one, and an error shows under it on a line
// that is always there, so nothing on the page moves when one appears.
export function AddRow(props: AddRowProps) {
  const [value, setValue] = createSignal(props.initial ?? "");
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const errorId = createUniqueId();
  let input!: HTMLInputElement;
  onMount(() => { if (props.autofocus) input.focus(); });

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    const text = value().trim();
    if (!text || busy()) return;
    const form = e.currentTarget as HTMLFormElement;
    setBusy(true);
    try {
      const outcome = await props.onAdd(text, form);
      if (outcome) { setError(outcome); return; }
      setError("");
      setValue("");
      form.reset();
      input.focus();
    } catch (err) {
      setError((err as Error)?.message || "That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form class="row add add-row" onSubmit={submit} aria-busy={busy()} noValidate>
      <div class="add-row-line">
        <input
          ref={input}
          type={props.type ?? "text"}
          value={value()}
          placeholder={props.placeholder ?? props.label}
          aria-label={props.label}
          aria-invalid={error() ? true : undefined}
          aria-describedby={errorId}
          autocomplete={props.autocomplete ?? "off"}
          enterkeyhint="done"
          spellcheck={false}
          maxLength={props.maxLength}
          onInput={(e) => { setValue(e.currentTarget.value); setError(""); props.onText?.(e.currentTarget.value); }}
        />
        <Button variant="outline" type="submit" disabled={!value().trim()} aria-disabled={busy() || undefined}>{props.submit ?? "Add"}</Button>
      </div>
      <Show when={props.details && !!value().trim()}>
        <div class="add-row-details">{props.details!(() => value().trim())}</div>
      </Show>
      <div class="add-row-error" id={errorId} role="alert">{error()}</div>
    </form>
  );
}

// A detail field that follows the add field until the user types in it:
// spread its result on the input.
export function derived(derive: () => string) {
  const [typed, setTyped] = createSignal<string | null>(null);
  return {
    get value() { return typed() ?? derive(); },
    onInput: (e: InputEvent & { currentTarget: HTMLInputElement }) => setTyped(e.currentTarget.value)
  };
}

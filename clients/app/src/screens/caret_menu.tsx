import { For, Show, type JSX } from "solid-js";

// The row after ArrowDown or ArrowUp in a list of `n`, or null for any
// other key.
export function stepIndex(key: string, index: number, n: number): number | null {
  if (!n) return null;
  if (key === "ArrowDown") return (index + 1) % n;
  if (key === "ArrowUp") return (index - 1 + n) % n;
  return null;
}

// A list of choices at the caret. On a touch screen it is docked above the
// toolbar instead, since below the caret it would sit under the keyboard.
export function CaretMenu<T>(props: {
  label: string;
  items: T[];
  row: (item: T, index: () => number) => JSX.Element;
  index: number;
  onHover: (i: number) => void;
  onPick: (i: number) => void;
  at: { top: number; left: number } | null;
  head?: JSX.Element;
  empty?: JSX.Element;
  // A heading to show above the item, for the first item of a group.
  group?: (item: T, index: number) => string | undefined;
}) {
  return (
    <div
      class="ref-picker"
      classList={{ docked: !props.at }}
      role="listbox"
      aria-label={props.label}
      style={props.at ? { top: `${props.at.top}px`, left: `${props.at.left}px` } : undefined}
      onMouseDown={(e) => e.preventDefault()}
    >
      {props.head}
      <For each={props.items}>{(item, i) => (
        <>
          <Show when={props.group?.(item, i())}>{(name) => <div class="ref-head" role="presentation">{name()}</div>}</Show>
          <div role="option" class="ref-option" aria-selected={i() === props.index} onMouseEnter={() => props.onHover(i())} onClick={() => props.onPick(i())}>
            {props.row(item, i)}
          </div>
        </>
      )}</For>
      <Show when={!props.items.length}>{props.empty}</Show>
    </div>
  );
}

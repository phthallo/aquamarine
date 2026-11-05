import { Show, type JSX } from "solid-js";

// One settings line: a label with an optional hint on the left, the control
// on the right. `block` stacks them for wide controls.
export function Row(props: { label: JSX.Element; hint?: string | null; block?: boolean; ref?: (el: HTMLDivElement) => void; children: JSX.Element }) {
  return (
    <div class={props.block ? "row block" : "row"} ref={props.ref}>
      <div>
        <label>{props.label}</label>
        <Show when={props.hint}><div class="hint">{props.hint}</div></Show>
      </div>
      {props.children}
    </div>
  );
}

import { Show, type JSX } from "solid-js";
import { DuskField } from "./dusk_field";

// An empty pane: a small tile of the brand texture, what is missing, and the
// one action that fills it. size="line" is the one-line form for widgets,
// cards and lists inside a pane. Load errors use LoadState instead.
export function EmptyState(props: { title: string; children?: JSX.Element; action?: JSX.Element; size?: "line"; class?: string }) {
  return (
    <Show when={props.size === "line"} fallback={
      <div class="empty-state" role="status">
        <DuskField class="empty-state-art" />
        <div class="empty-state-text">
          <p class="empty-state-title">{props.title}</p>
          {props.children && <p>{props.children}</p>}
          {props.action}
        </div>
      </div>
    }>
      <div class={props.class ? `empty empty-line ${props.class}` : "empty empty-line"} role="status">{props.title}{props.action}</div>
    </Show>
  );
}

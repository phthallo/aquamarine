import type { JSX } from "solid-js";
import { DuskField } from "./dusk_field";

// An empty pane: a small tile of the brand texture, what is missing, and the
// one action that fills it. Small widget fallbacks keep the plain .empty line.
export function EmptyState(props: { title: string; children?: JSX.Element; action?: JSX.Element }) {
  return (
    <div class="empty-state" role="status">
      <DuskField class="empty-state-art" />
      <div class="empty-state-text">
        <p class="empty-state-title">{props.title}</p>
        {props.children && <p>{props.children}</p>}
        {props.action}
      </div>
    </div>
  );
}

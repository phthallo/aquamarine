import { Show, type JSX } from "solid-js";
import { Button } from "./button";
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

// Above the rows that come close to a search that nothing matches.
export const NoExactMatches = () => <EmptyState size="line" title="No exact matches" />;

// What a search or filters that match nothing leave in a list's place, as
// extensions/ui.js words it too. Pass `onClear` only while no search field is
// on screen, or no words are in it: the field has its own clear button.
export function NothingMatches(props: { words?: string | undefined; filters?: boolean | undefined; onClear?: (() => void) | false | undefined }) {
  const words = () => props.words?.trim();
  return (
    <EmptyState size="line"
      title={words() ? `Nothing matches “${words()}”${props.filters ? " with these filters" : ""}` : "Nothing matches these filters"}
      action={props.onClear && <Button variant="link" size="sm" onClick={props.onClear}>Clear filters</Button>} />
  );
}

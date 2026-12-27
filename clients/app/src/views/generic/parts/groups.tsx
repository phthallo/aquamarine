import { For, type JSX } from "solid-js";

// Items under a heading per group, with how many each has. `attach` gets a
// group's element, for a board to take drops on.
export function Groups<G extends { label: string; items: unknown[] }>(props: { groups: G[]; class: string; attach?: (el: HTMLElement, group: G) => void; children: (group: G) => JSX.Element }) {
  return (
    <For each={props.groups}>{(g) => (
      <section class={props.class} aria-label={`${g.label}, ${g.items.length}`} ref={(el) => props.attach?.(el, g)}>
        <h2><span>{g.label}</span><span class="count">{g.items.length}</span></h2>
        {props.children(g)}
      </section>
    )}</For>
  );
}

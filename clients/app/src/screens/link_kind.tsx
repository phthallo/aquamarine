// What a linked record is, beside its title: its kind, or what both hold,
// with an icon.
import { Show, type Component } from "solid-js";
import { render, Dynamic } from "solid-js/web";
import { Globe, Paperclip, Workflow, type LucideProps } from "lucide-solid";
import type { Backlink } from "../links";
import { linkWords } from "../link_search";

const ICONS: Record<string, Component<LucideProps>> = { address: Globe, file: Paperclip, workflow: Workflow };
const iconOf = (link: Backlink) => ICONS[link.through ?? link.kind];

// `lower`: as the list of a note's links has its kinds.
export function LinkKind(props: { link: Backlink; lower?: boolean }) {
  const words = () => (props.lower ? linkWords(props.link).toLowerCase() : linkWords(props.link));
  return (
    <Show when={words()}>
      <span class="kind"><Dynamic component={iconOf(props.link)} size={12} aria-hidden="true" />{words()}</span>
    </Show>
  );
}

// The icon as HTML, for a list in an extension's view.
export function linkIcon(link: Backlink): string {
  const holder = document.createElement("span");
  const dispose = render(() => <Dynamic component={iconOf(link)} size={12} aria-hidden="true" />, holder);
  const html = holder.innerHTML;
  dispose();
  return html;
}

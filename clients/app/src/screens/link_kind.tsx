// What a linked record is, beside its title: its kind, or what both hold,
// with an icon.
import { Show, type Component } from "solid-js";
import { render, Dynamic } from "solid-js/web";
import { Globe, Paperclip, type LucideProps } from "lucide-solid";
import type { Backlink } from "../links";
import { linkWords } from "../link_search";

const ICONS: Record<string, Component<LucideProps>> = { address: Globe, file: Paperclip };
const iconOf = (link: Backlink) => ICONS[link.through ?? link.kind];

export function LinkKind(props: { link: Backlink }) {
  return (
    <Show when={linkWords(props.link)}>
      <span class="kind"><Dynamic component={iconOf(props.link)} size={12} aria-hidden="true" />{linkWords(props.link)}</span>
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

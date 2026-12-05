import { createSignal, For, onCleanup, Show, type Accessor } from "solid-js";
import { CalendarDays, Ellipsis, FileText, ListChecks, Sun } from "lucide-solid";
import type { Icon } from "./palette";

// Fixed, whatever order the sidebar is in.
const LINKS: [string, string, Icon][] = [
  ["today", "Today", Sun],
  ["tasks", "Lists", ListChecks],
  ["calendar", "Calendar", CalendarDays]
];

// Keeps `prop` on the root element at `el`'s height, 0px while it is not
// shown, for fixed elements that sit above it. Returns the stop.
export function trackHeight(el: HTMLElement, prop: string): () => void {
  const root = document.documentElement;
  const set = () => root.style.setProperty(prop, `${Math.round(el.getBoundingClientRect().height)}px`);
  set();
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(set) : null;
  observer?.observe(el);
  return () => {
    observer?.disconnect();
    root.style.removeProperty(prop);
  };
}

// True while the on-screen keyboard is up, from the --kb-inset that
// ui/keyboard-inset.ts keeps on the root. Its listener was added first, so
// it has run by the time this one reads the value.
function keyboardUp(): Accessor<boolean> {
  const [up, setUp] = createSignal(false);
  const view = window.visualViewport;
  if (!view) return up;
  const read = () => setUp(parseFloat(document.documentElement.style.getPropertyValue("--kb-inset")) > 0);
  view.addEventListener("resize", read);
  view.addEventListener("scroll", read);
  onCleanup(() => {
    view.removeEventListener("resize", read);
    view.removeEventListener("scroll", read);
  });
  return up;
}

// The phone's main navigation along the bottom edge. Today, Lists and
// Calendar are links like the sidebar's; Notes opens the drawer at the note
// tree and More opens the sheet with the rest.
export function BottomNav(props: {
  route: string;
  trayOpen: boolean;
  moreOpen: boolean;
  // What the AI is doing, shown on More: short text and its spoken form.
  badge?: { text: string; label: string };
  onNotes(): void;
  onMore(): void;
}) {
  const keyboard = keyboardUp();
  const head = () => props.route.split("/")[0];
  const notes = () => head() === "page" || head() === "pages";
  return (
    <nav class="bottom-nav" aria-label="Main" hidden={props.trayOpen || keyboard()} ref={(el) => onCleanup(trackHeight(el, "--bnav-h"))}>
      <For each={LINKS}>{([route, label, Glyph]) => (
        <a href={`#/${route}`} aria-current={head() === route ? "page" : undefined}><Glyph size={20} aria-hidden="true" /><span>{label}</span></a>
      )}</For>
      <button type="button" aria-current={notes() ? "page" : undefined} onClick={() => props.onNotes()}><FileText size={20} aria-hidden="true" /><span>Notes</span></button>
      <button type="button" class="more" aria-haspopup="dialog" aria-expanded={props.moreOpen ? "true" : "false"} aria-label={props.badge ? `More, ${props.badge.label}` : "More"} onClick={() => props.onMore()}>
        <Ellipsis size={20} aria-hidden="true" /><span>More</span>
        <Show when={props.badge}>{(b) => <span class="badge" aria-hidden="true">{b().text}</span>}</Show>
      </button>
    </nav>
  );
}

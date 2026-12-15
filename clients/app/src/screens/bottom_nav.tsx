import { createSignal, For, onCleanup, Show, type Accessor, type JSX } from "solid-js";
import { CalendarDays, Ellipsis, FileText, ListChecks, Plus, Sun } from "lucide-solid";
import { IconButton } from "../ui/icon-button";
import type { Icon } from "./palette";

// Fixed, whatever order the sidebar is in. The last item lists the routes
// that mark the link as current: an open note counts as Notes.
const LINKS: [string, string, Icon, string[]][] = [
  ["today", "Today", Sun, ["today"]],
  ["tasks", "Lists", ListChecks, ["tasks"]],
  ["calendar", "Calendar", CalendarDays, ["calendar"]],
  ["pages", "Notes", FileText, ["pages", "page"]]
];
export const BOTTOM_ROUTES = LINKS.map(([route]) => route);

// Keeps `prop` on the root element at `el`'s height, 0px while it is not
// shown, for fixed elements that sit above it. Returns the stop.
function trackHeight(el: HTMLElement, prop: string): () => void {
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

// The phone's main navigation along the bottom edge: links like the
// sidebar's, with the capture button in the middle.
export function BottomNav(props: {
  route: string;
  trayOpen: boolean;
  onCapture(): void;
}) {
  const keyboard = keyboardUp();
  const head = () => props.route.split("/")[0];
  const link = ([route, label, Glyph, current]: (typeof LINKS)[number]) => (
    <a href={`#/${route}`} aria-current={current.includes(head()) ? "page" : undefined}><Glyph size={20} aria-hidden="true" /><span>{label}</span></a>
  );
  return (
    <nav class="bottom-nav" aria-label="Main" data-bottom-chrome hidden={props.trayOpen || keyboard()} ref={(el) => onCleanup(trackHeight(el, "--bnav-h"))}>
      <For each={LINKS.slice(0, 2)}>{link}</For>
      <button type="button" class="capture" aria-label="Capture" onClick={() => props.onCapture()}><span><Plus size={24} aria-hidden="true" /></span></button>
      <For each={LINKS.slice(2)}>{link}</For>
    </nav>
  );
}

// What the open note puts in the phone's More sheet in place of its own row
// of controls: the mode switch, and its options menu, which opens under
// More's button.
export interface NoteMore {
  mode: JSX.Element;
  // Unset while the note has no options: not saved yet, or archived.
  openOptions: ((anchor: DOMRect) => void) | undefined;
}
export const [noteMore, setNoteMore] = createSignal<NoteMore | null>(null);

// More's button for the phone's top bar, with what the AI is doing as a badge.
export function MoreButton(props: {
  open: boolean;
  badge?: { text: string; label: string } | undefined;
  onOpen(): void;
  ref?: (el: HTMLButtonElement) => void;
}) {
  return (
    <IconButton size="touch" class="more" ref={props.ref} label={props.badge ? `More, ${props.badge.label}` : "More"} title="More" aria-haspopup="dialog" aria-expanded={props.open ? "true" : "false"} onClick={() => props.onOpen()}>
      <Ellipsis size={18} aria-hidden="true" />
      <Show when={props.badge}>{(b) => <span class="badge" aria-hidden="true">{b().text}</span>}</Show>
    </IconButton>
  );
}

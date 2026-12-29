import { createEffect, createSignal, For, onCleanup, Show, type Accessor, type JSX } from "solid-js";
import { CalendarDays, Ellipsis, FileText, ListChecks, MessageSquare, Plus, Sun } from "lucide-solid";
import { IconButton } from "../ui/icon-button";
import { tip } from "../ui/tip";
import type { Icon } from "./palette";

// Fixed, whatever order the sidebar is in. The last item lists the routes
// that mark the link as current: an open note counts as Notes.
const LINKS: [string, string, Icon, string[]][] = [
  ["today", "Today", Sun, ["today"]],
  ["tasks", "Lists", ListChecks, ["tasks"]],
  ["channels", "Channels", MessageSquare, ["channels"]],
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

// True while the on-screen keyboard is up, from the data-keyboard that
// ui/keyboard-inset.ts keeps on the root.
function keyboardUp(): Accessor<boolean> {
  const root = document.documentElement;
  const [up, setUp] = createSignal(root.hasAttribute("data-keyboard"));
  const observer = new MutationObserver(() => setUp(root.hasAttribute("data-keyboard")));
  observer.observe(root, { attributes: true, attributeFilter: ["data-keyboard"] });
  onCleanup(() => observer.disconnect());
  return up;
}

// The phone's main navigation along the bottom edge: links like the
// sidebar's, with the capture button among them.
export function BottomNav(props: {
  route: string;
  trayOpen: boolean;
  onCapture(): void;
  // What waits in Needs you, in words (needsWords); "" for none. Today's
  // link shows a dot for it.
  needs?: string;
  // The workspace can have no channels, as its notes are encrypted.
  noChannels?: boolean;
}) {
  const keyboard = keyboardUp();
  let capture!: HTMLButtonElement;
  // The bar is hidden while the keyboard is up, so a tray closed by then
  // cannot hand focus back to the button. The button gets it once the bar shows.
  let wasOpen = false, returning = false;
  createEffect(() => {
    const open = props.trayOpen;
    returning = !open && (wasOpen || returning);
    wasOpen = open;
    if (!returning || keyboard()) return;
    returning = false;
    queueMicrotask(() => { if (document.activeElement === document.body) capture.focus(); });
  });
  const head = () => props.route.split("/")[0];
  const before = () => LINKS.slice(0, 3).filter(([route]) => route !== "channels" || !props.noChannels);
  const link = ([route, label, Glyph, current]: (typeof LINKS)[number]) => {
    const waiting = () => (route === "today" ? props.needs ?? "" : "");
    return (
      <a href={`#/${route}`} aria-current={current.includes(head()) ? "page" : undefined} aria-label={waiting() ? `${label}, ${waiting()}` : undefined} ref={(el) => { if (route === "today") tip(el, waiting, "top"); }}>
        <span class="glyph"><Glyph size={20} aria-hidden="true" /><Show when={waiting()}><span class="presence-dot" aria-hidden="true" /></Show></span><span>{label}</span>
      </a>
    );
  };
  return (
    <nav class="bottom-nav" aria-label="Main" data-bottom-chrome hidden={keyboard()} ref={(el) => onCleanup(trackHeight(el, "--bnav-h"))}>
      <For each={before()}>{link}</For>
      <button type="button" class="capture" aria-label="Capture" aria-expanded={props.trayOpen ? "true" : head() === "today" ? undefined : "false"} ref={(el) => { capture = el; }} onClick={() => props.onCapture()}><span><Plus size={20} aria-hidden="true" /></span></button>
      <For each={LINKS.slice(3)}>{link}</For>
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
      <Ellipsis size={16} aria-hidden="true" />
      <Show when={props.badge}>{(b) => <span class="badge" aria-hidden="true">{b().text}</span>}</Show>
    </IconButton>
  );
}

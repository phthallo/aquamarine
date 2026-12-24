// The app's keyboard shortcuts: one list that the key handlers, menus,
// tooltips, palette and Settings all read, with the member's own keys applied.
import { createSignal } from "solid-js";
import { isTyping, screenKey } from "./keys";
import { desktopKeys, inTauri } from "./platform";

export const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

// Keys are written "Mod+Shift+K": Mod is Command on a Mac and Ctrl
// elsewhere, and Ctrl is only a Mac's own Control key.
export function keyLabel(keys: string) {
  const parts = keys.split("+").map((p) => (p === "Plus" ? "+" : p));
  if (!isMac()) return parts.map((p) => (p === "Mod" ? "Ctrl" : p)).join("+");
  const mac: Record<string, string> = { Mod: "⌘", Alt: "⌥", Shift: "⇧", Ctrl: "⌃" };
  return parts.map((p) => mac[p] ?? p).join("");
}

export type ShortcutGroup = "App" | "Go to" | "Lists" | "Notes";
// "app" works everywhere. "lists" and "notes" are never in use together, so
// the same keys can do one thing in each.
type Where = "app" | "lists" | "notes";
export interface Shortcut { id: string; label: string; group: ShortcutGroup; where: Where; keys: () => string }

const desktop = (keys: string, web = "") => () => (desktopKeys() ? keys : web);
const row = (group: ShortcutGroup, where: Where) => (id: string, label: string, keys: string | (() => string)): Shortcut =>
  ({ id, label, group, where, keys: typeof keys === "string" ? () => keys : keys });
const app = row("App", "app");
const go = row("Go to", "app");
const list = row("Lists", "lists");
const note = row("Notes", "notes");

// The one that can't be turned off: it opens the palette, which reaches
// Settings and everything else.
export const SEARCH = "search";

export const SHORTCUTS: readonly Shortcut[] = [
  // On a Mac, Option+K types a character.
  app(SEARCH, "Search and commands", () => (isMac() ? "Mod+K" : "Alt+K")),
  app("capture", "Capture", desktop("Mod+N", "Alt+N")),
  app("ask", "Ask AI", "Mod+J"),
  app("sidebar", "Collapse sidebar", "Mod+\\"),
  app("undo", "Undo", "Mod+Z"),
  app("redo", "Redo", "Mod+Shift+Z"),
  app("sync", "Sync now", desktop("Mod+R")),
  app("new-tab", "New tab", desktop("Mod+T")),
  app("close-tab", "Close tab", desktop("Mod+W")),
  app("reopen-tab", "Reopen closed tab", desktop("Mod+Shift+T")),
  app("shortcuts", "Keyboard shortcuts", "?"),
  go("today", "Today", desktop("Mod+1", "Alt+1")),
  go("calendar", "Calendar", desktop("Mod+2", "Alt+2")),
  go("tasks", "Lists", desktop("Mod+3", "Alt+3")),
  go("pages", "Notes", desktop("Mod+4", "Alt+4")),
  list("next", "Next item", "J"),
  list("previous", "Previous item", "K"),
  list("focus", "Focus on the task", "F"),
  list("move", "Move the focused item", "M"),
  list("search-collection", "Search the list or collection", "/"),
  note("find", "Find and replace", "Mod+F"),
  note("link", "Insert link", "Mod+Shift+K"),
  note("bold", "Bold", "Mod+B"),
  note("italic", "Italic", "Mod+I"),
  note("writing", "Writing mode", "Mod+Shift+Enter"),
  note("mode", "Switch between reading and editing", "Mod+E"),
  note("comments", "Comments", "Alt+C"),
  // The rest in the order of the editor's toolbar.
  note("strike", "Strikethrough", "Mod+Shift+X"),
  note("code", "Code", "Mod+`"),
  note("paragraph", "Paragraph", "Mod+Alt+0"),
  note("h1", "Heading 1", "Mod+Alt+1"),
  note("h2", "Heading 2", "Mod+Alt+2"),
  note("h3", "Heading 3", "Mod+Alt+3"),
  note("bullet", "Bulleted list", "Mod+Shift+8"),
  note("ordered", "Numbered list", "Mod+Shift+7"),
  note("task", "Task list", "Mod+Shift+9"),
  note("quote", "Quote", "Mod+Shift+."),
  note("left", "Align left", "Mod+Shift+L"),
  note("center", "Align centre", "Mod+Shift+E"),
  note("right", "Align right", "Mod+Shift+R")
];
const BY_ID = new Map(SHORTCUTS.map((s) => [s.id, s]));

// An extension's command, which starts without keys.
const EXTENSION = "ext:";
export const extensionShortcut = (extensionId: string, commandId: string) => `${EXTENSION}${extensionId}:${commandId}`;
const whereOf = (id: string): Where => BY_ID.get(id)?.where ?? "app";
const defaultOf = (id: string) => BY_ID.get(id)?.keys() ?? "";
const overlap = (a: Where, b: Where) => a === b || a === "app" || b === "app";

// The keys the member chose, by shortcut; "" is off.
export type ShortcutKeys = Readonly<Record<string, string>>;
const [chosen, setChosen] = createSignal<ShortcutKeys>({}, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
export const chosenShortcuts = chosen;
export function setShortcuts(value: unknown) {
  const entries = value && typeof value === "object" ? Object.entries(value).filter(([, keys]) => typeof keys === "string") : [];
  setChosen(Object.fromEntries(entries) as ShortcutKeys);
}

const PUNCTUATION: Record<string, string> = {
  Backslash: "\\", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Semicolon: ";",
  Quote: "'", Comma: ",", Period: ".", Slash: "/", Backquote: "`"
};

// The keys pressed, as the list writes them; null for a modifier alone and
// for keys that are typing a character. With a modifier, digits and
// punctuation go by their place on the keyboard, because Shift and Option
// change the character.
export function chordOf(e: KeyboardEvent): string | null {
  if (e.isComposing || e.keyCode === 229 || e.getModifierState?.("AltGraph")) return null;
  const mac = isMac();
  if (e.metaKey && !mac) return null;
  if (["Control", "Alt", "Shift", "Meta", "OS", "AltGraph", "CapsLock", "Process", "Unidentified"].includes(e.key)) return null;
  const mods = [(mac ? e.metaKey : e.ctrlKey) && "Mod", mac && e.ctrlKey && "Ctrl", e.altKey && "Alt"].filter((m): m is string => !!m);
  const held = mods.length > 0;
  if (e.key === "Dead" && !held) return null;
  let key: string | undefined;
  let shift = e.shiftKey;
  // A letter's place counts only when the key gives no Latin letter: another
  // alphabet, a dead key, or Option on a Mac. Other layouts have punctuation there.
  const placed = e.key === "Dead" || (e.key.length === 1 && ((mac && e.altKey) || /[^\x00-\x7f]/.test(e.key)));
  if (/^[a-z]$/i.test(e.key)) key = e.key.toUpperCase();
  else if (placed && /^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  // Dvorak has "." on a letter's place, with ">" above it as in the US layout.
  else if (held && shift && e.key === ">") key = ".";
  else if (held && /^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (held && PUNCTUATION[e.code]) key = PUNCTUATION[e.code];
  else if (e.key === " ") key = "Space";
  else if (e.key.length === 1) {
    key = e.key === "+" ? "Plus" : e.key;
    if (!held) shift = false;
  } else if (e.key !== "Dead") key = e.key;
  if (!key) return null;
  return [...mods, ...(shift ? ["Shift"] : []), key].join("+");
}

// The keys a browser never hands to a page.
const BROWSER = /^(Mod\+([1-9TWNQ]|Shift\+[TWNPQ])|F5|F11|F12)$/;
// Keys that type, move, select or edit wherever there is text or a list.
const FIXED = /^(Mod\+[ACVXSZY]|Mod\+Shift\+[VZ]|X|F6|(Shift|Alt)\+F\d+)$/;
// A Mac's own keys, with Control as macOS text fields use it.
const MAC_FIXED = /^(Mod\+[QHM[\]]|Ctrl\+[ABDEFHKNOPTV]|Alt\+D)$/;
const NAMED = /(^|\+)(Tab|Escape|Space|Enter|Backspace|Delete|Insert|Home|End|PageUp|PageDown|ContextMenu|Arrow\w+)$/;
const ENTER = /^Mod\+(Alt\+)?(Shift\+)?Enter$/;
const HELD = /^(Mod|Ctrl|Alt)\+/;
const FUNCTION = /^F\d+$/;

// Why shortcut `id` can't have these keys on this device; null when it can.
export function refusal(id: string, keys: string): string | null {
  if (keys === defaultOf(id) || (id === "redo" && keys === "Mod+Y")) return null;
  if (keys.startsWith("Ctrl+") && !isMac()) return "These keys only work on a Mac. Press other keys.";
  if (!inTauri() && BROWSER.test(keys)) return `The browser uses ${keyLabel(keys)}. Press other keys.`;
  if (FIXED.test(keys) || (isMac() && MAC_FIXED.test(keys)) || (NAMED.test(keys) && (!ENTER.test(keys) || keys === "Mod+Enter")))
    return `${keyLabel(keys)} has a fixed use. Press other keys.`;
  if (whereOf(id) === "notes" && !HELD.test(keys) && !FUNCTION.test(keys)) return `Shortcuts in notes need ${isMac() ? "⌘, ⌥ or ⌃" : "Ctrl or Alt"}.`;
  return null;
}

// Every shortcut's keys on this device, each key given out once per place.
// Search comes first, then the member's keys, then the defaults that are
// still free. The member's keys follow the account, so some can be unusable
// here, such as Ctrl+T in a browser; those fall back to the default.
function resolve(own: ShortcutKeys): Map<string, string> {
  const out = new Map<string, string>();
  const free = (id: string, keys: string) => ![...out].some(([other, k]) => k === keys && overlap(whereOf(id), whereOf(other)));
  const usable = (id: string) => !!own[id] && !refusal(id, own[id]) && free(id, own[id]);
  out.set(SEARCH, usable(SEARCH) ? own[SEARCH]! : defaultOf(SEARCH));
  const rest = SHORTCUTS.filter((s) => s.id !== SEARCH);
  for (const s of rest) if (own[s.id] === "") out.set(s.id, ""); else if (usable(s.id)) out.set(s.id, own[s.id]!);
  for (const s of rest) if (!out.has(s.id)) out.set(s.id, free(s.id, s.keys()) ? s.keys() : "");
  for (const id of Object.keys(own)) if (id.startsWith(EXTENSION) && usable(id)) out.set(id, own[id]!);
  return out;
}

let cache: { own: ShortcutKeys; device: string; keys: Map<string, string> } | undefined;
function current() {
  const own = chosen();
  const device = `${isMac()} ${inTauri()} ${desktopKeys()}`;
  if (cache?.own !== own || cache.device !== device) cache = { own, device, keys: resolve(own) };
  return cache.keys;
}

// A shortcut's keys now, or undefined when it is off. Tracked.
export const keysOf = (id: string): string | undefined => current().get(id) || undefined;
// A route has the id of the Go to shortcut that opens it.
export const isRoute = (id: string) => BY_ID.get(id)?.group === "Go to";
// A tooltip with its keys: "New tab (Ctrl+T)".
export function withKeys(label: string, id: string) {
  const keys = keysOf(id);
  return keys ? `${label} (${keyLabel(keys)})` : label;
}

const find = (keys: string, where: Where) => [...current()].find(([id, k]) => k === keys && whereOf(id) === where)?.[0];

export const listShortcut = (e: KeyboardEvent) => find(chordOf(e) ?? "none", "lists");
export const noteShortcut = (e: KeyboardEvent) => find(chordOf(e) ?? "none", "notes");

// Whether a key press is a shortcut's, with its keys now or its usual ones.
// An editor's library must not give it another meaning.
export function claimed(e: KeyboardEvent) {
  const keys = chordOf(e);
  return !!keys && !FIXED.test(keys) && ([...current().values()].includes(keys) || SHORTCUTS.some((s) => s.keys() === keys));
}

// The app-wide shortcut a key press asks for. Keys that would type a
// character count only where nothing takes text.
export function appShortcut(e: KeyboardEvent): string | undefined {
  const keys = chordOf(e);
  if (!keys) return undefined;
  if (!HELD.test(keys) && !FUNCTION.test(keys) && !screenKey(e)) return undefined;
  if (isMac() && keys.startsWith("Alt+") && isTyping(e.target)) return undefined;
  if (keys === "Mod+Y" && keysOf("redo") === defaultOf("redo")) return "redo";
  return find(keys, "app");
}

// The other shortcuts that have these keys where `id` would use them.
export const clashes = (id: string, keys: string) =>
  [...current()].filter(([other, k]) => other !== id && k === keys && overlap(whereOf(id), whereOf(other))).map(([other]) => other);

// The member's keys after giving `id` new ones ("" turns it off, null puts
// the default back). Whatever the member gave them to is turned off. One that
// has them by default is not stored: resolve() drops it while they are taken,
// and another device can have other defaults.
export function assigned(id: string, keys: string | null): Record<string, string> {
  const next = { ...chosen() };
  const wanted = keys ?? defaultOf(id);
  if (wanted) for (const other of clashes(id, wanted)) {
    if (other.startsWith(EXTENSION)) delete next[other];
    else if (next[other] === wanted) next[other] = "";
  }
  if (wanted === defaultOf(id)) delete next[id];
  else next[id] = wanted;
  return next;
}
export const defaultKeys = defaultOf;

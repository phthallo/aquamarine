import { createSignal, createEffect, createMemo, lazy, on, onCleanup, For, Index, Match, Show, Suspense, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import { Sun, Repeat, FileText, Search, Bell, BellDot, Plus, Settings, Timer, RefreshCw, CloudOff, NotebookPen, Rows3, FolderPlus, RotateCw, Moon, SunMoon, FolderOpen, MessageSquare, SquarePlus, LogOut, ArrowLeftRight, CircleStop, SquareCheck, Menu, Folder, Inbox, MessageCircle, X, LayoutGrid, Circle, ChevronDown } from "lucide-solid";
import { hostFor, viewIdsOf, whenHost } from "../extensions/hosts";
import { extensionViewsFrom, sameExtView } from "../ext_routes";
import { needsWords } from "../needs_words";
import { keptViews } from "../extensions/kept_views";
import { useStore } from "../solid";
import { QUIET_CHANGE, type Store } from "../store";
import type { Page, Project, Routine, Task } from "../types";
import { DayTray } from "./today_tray";
import { OfflineLine, changesWaiting, offlineLine, riskWarning } from "./offline_line";
import { MAX_PICKED, NOTE_TEXT, createPicks, markWords, pointedRef, pointTargets, recordAt, trackPointer, type Pointed, type TextPoint, type Words } from "../point_context";
import type { TextLookups } from "../point_text";
import { selectedRefs } from "../views/selection";
import { mergeContext } from "../ai_session";
import { askMode, setAnchoredAsk, setAskMode } from "../ask_mode";
import type { Register } from "./ai_anchored";
import { keepScreenContext, screenContext, trackScreenContext } from "../screen_context";
import { reportRouteFrom } from "../screen_report";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { addText, holdsText, setComposeEntry } from "~/ui/composer";
import { askEntry, navEntry } from "../entry_point";
import { IconButton } from "~/ui/icon-button";
import { tip } from "~/ui/tip";
import { SplitIconButton } from "~/ui/split-icon-button";
import { Logo } from "~/ui/logo";
import { COARSE, NARROW, PHONE_BAR_TIGHT, TOUCH_PHONE, useMedia } from "~/ui/responsive";
import { fmtRelative, isoDate, noteTitle } from "../format";
import { attempt, notice, redoLast, skipTask, undoLast } from "../notify";
import { isClosed } from "../task_status";
import { contextTask, trackContextTask } from "../context_task";
import { PageTree } from "./page_tree";
import { WorkspaceList } from "./workspace_list";
import { Popover, PopoverTrigger, PopoverContent } from "~/ui/popover";
import { dayWords, isMac, isPaletteKey, keyLabel, paletteKeys, taskDetail, type Command, type Icon, type PaletteItem } from "./palette";
import { HeadSearch, type HeadSearchHandle } from "./head_search";
import { PathCrumbs, onReveal } from "./path_crumbs";
import type { TreeHandle } from "./page_tree";
import "../styles/app_head.css";
import { extensionCommands } from "../actions/extension";
import { SETTINGS_TABS, confirmSignOut, settingsTabSlug } from "./settings_tabs";
import { checkServerVersion, copyDiagnostics, updateAvailable, versionsTitle } from "./settings/version";
import { Bug, CalendarDays, CalendarRange, ChartColumn, Columns2, Ellipsis, Keyboard, LayoutDashboard, LayoutTemplate, Library, PanelLeftClose, PanelLeftOpen, Pencil, Redo2, SquareX, Trash2, Undo2, History, Bot } from "lucide-solid";
import { weekStart } from "../calendar";
import { newFromTemplate } from "./templates";
import { confirmLeave } from "./confirm";
import { desktopKeys, inTauri, OPEN_NOTIFICATION, openExternal, reloadApp } from "../platform";
import { takeNotificationPath } from "../web_boot";
import { calendarScreen, pageScreen, preloadRoutes, screenFor, tagRoute, viewRoute, viewsScreen } from "./routes";
import { currentRoute } from "../merged_routes";
import { menuAt, menuTarget, offeredMenu, type MenuAt } from "../menu_target";
import { focusScreen, forgetFocus, watchFocus } from "../focus_return";
import { taskSheet } from "./tasks";
import { deleteWorkspace } from "./takedown";
import { workspace } from "./workspace";
import { COLLECTIONS, NAV, viewIcon } from "./nav";
import { todayDraft } from "../tray_draft";
import { draggable } from "../dnd";
import { activePane, inAi, isTyping, listKey, screenKey } from "../keys";
import { clickOpener, doubleClickMs, doubleClickOpensTab } from "../click_open";
import { inExtensions, sidebarLinks, SidebarNav, SidebarResizer, sidebarWidth, type NavItem } from "./sidebar";
import { EINK_NO_TABS, einkOn, onDisplayChange } from "../eink";
import { hideCutRows } from "../eink_rows";
import { BOTTOM_ROUTES, BottomNav, MoreButton, noteMore } from "./bottom_nav";
import { followLauncher } from "./launcher_target";
import { nextTask } from "../next_task";

// The web page has <base href="/client/">, which a bare "#/route" would
// resolve against, leaving an address the server does not serve.
const hashUrl = (route: string) => `${location.pathname}${location.search}#/${route}`;
// Where Back and Forward show, history_nav replaces this to number each entry.
let pushRoute = (route: string) => { location.hash = `#/${route}`; };
const prefetchSettings = () => preloadRoutes(["settings"]);

// Loaded apart from the startup scripts (script/bundle-size.mjs): the AI
// surfaces only with the AI on, the notifications panel, the menus of a tag
// and a record and the workspace dialogs once opened.
const AiBar = lazy(() => import("./ai_bar").then((m) => ({ default: m.AiBar })));
const AnchoredAi = lazy(() => import("./ai_anchored").then((m) => ({ default: m.AnchoredAi })));
const RecordMenu = lazy(() => import("./record_menu").then((m) => ({ default: m.RecordMenu })));
const TagMenu = lazy(() => import("./tag_menu").then((m) => ({ default: m.TagMenu })));
const Notifications = lazy(() => import("./notifications").then((m) => ({ default: m.Notifications })));
const NewWorkspaceDialog = lazy(() => import("./gate").then((m) => ({ default: m.NewWorkspaceDialog })));
const prefetchNotifications = () => void Notifications.preload();

// What the shell builds into the active tab. Solid screens mount under this
// contract too.
export interface Screen {
  el: HTMLElement;
  update?: () => void;
  // Shows another route in place and answers true, or answers false to be
  // rebuilt for it.
  show?: (route: string) => boolean;
  dispose?: () => void;
  shortcut?: (e: KeyboardEvent) => boolean;
  // The screen's own actions, listed first in the palette.
  commands?: () => Command[];
  // Puts focus where typing on the screen starts, such as a note's body.
  // False when the screen has no such place.
  focus?: () => boolean;
  // Settles once the screen has painted its content, for a screen that
  // paints after it mounts (an extension's frame). The screen before it
  // stays on show until then, or until SWAP_WAIT_MS.
  ready?: Promise<void>;
}

// How long a screen that is not ready yet waits before it is shown anyway,
// with its own Loading line. The screen before it stays until then rather
// than give way to a frame that has not drawn.
export const SWAP_WAIT_MS = 2000;

// Puts `next` in `main` in place of what is there. With `stage`, a `next`
// with `ready` is laid out hidden first, so the screen before it stays
// painted until then. Answers a function that finishes the swap at once,
// for a newer route.
export function swapScreen(main: HTMLElement, next: Screen, stage: boolean, done: () => void): () => void {
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    next.el.classList.remove("screen-staged");
    // Taking a frame out of the page reloads it, so the staged screen stays put.
    if (next.el.parentNode === main) {
      for (const child of [...main.childNodes]) if (child !== next.el) child.remove();
    } else main.replaceChildren(next.el);
    main.scrollTop = 0;
    done();
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const shown = main.firstElementChild;
  if (!stage || !next.ready || !shown) { finish(); return finish; }
  shown.classList.add("screen-covering");
  next.el.classList.add("screen-staged");
  main.append(next.el);
  timer = setTimeout(finish, SWAP_WAIT_MS);
  // Two frames after: the new screen's own frame paints its first render
  // a frame or so after it says it has one.
  const afterPaint = () => requestAnimationFrame(() => requestAnimationFrame(finish));
  next.ready.then(afterPaint, finish);
  return finish;
}

export interface Nav {
  go(path: string): void;
  replace(path: string): void;
  task(id: string): void;
  newTask(patch?: Partial<Task>): void;
  // Opens a routine; `start` begins a run at once, for a Start button.
  routine(id: string, start?: boolean): void;
  page(id: string): void;
  // A new page, made in `parentId` (a folder or section) once it is saved.
  newPage(title?: string, parentId?: string): void;
  // Opens today's daily note, making it when there is none yet.
  daily(): void;
  capture(): void;
  openTab(path: string, extra?: Record<string, unknown>): void;
  // Opens a tab's route the way the click in progress asks: in the current
  // tab, or a new tab on a double click. Outside a click, in a new tab.
  open(path: string, extra?: Record<string, unknown>): void;
  // Brings forward the pane widget of `kind`, adding it when none is open.
  widget?(kind: string): void;
  // Focuses the composer with its words read as a question for the AI.
  ai?(): void;
  // Shows the whole of one AI conversation.
  aiThread?(thread: string): void;
}

// Reached from a task or the palette, and from the sidebar once shown there.
// The palette and notifications open over the app from the sidebar header.
const MORE: [string, string, Icon][] = [
  ["pages", "Notes", FileText],
  ["focus", "Focus", Timer],
  ["activity", "Activity", History],
  ["workflows", "Workflows and agents", Bot]
];

// A browser keeps Mod+N and Mod+digit, so the web app takes Alt+N and
// Alt+1 to 4. Matched by code: on a Mac, Option with a digit or N types a
// character, so there they apply only outside text fields. AltGr arrives
// as Ctrl+Alt and is left alone.
function webKey(e: KeyboardEvent): string | null {
  if (desktopKeys() || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  if (isMac() && isTyping(e.target)) return null;
  if (e.code === "KeyN") return "n";
  return /^Digit([1-9])$/.exec(e.code)?.[1] ?? null;
}

// The hash route the shell showed when it last closed, which its cleanup
// takes off the address.
let lastRoute: string | null = null;
export const closedOnRoute = () => lastRoute;

// The routes the digit keys open, in key order.
const KEYED = [...NAV.map(([route]) => route), "pages"];
const navKeys = (route: string) => {
  const digit = KEYED.indexOf(route) + 1;
  if (!digit) return undefined;
  return desktopKeys() ? `Mod+${digit}` : `Alt+${digit}`;
};
const captureKeys = () => (desktopKeys() ? "Mod+N" : "Alt+N");

// The signed-in app: sidebar on the left and the workspace (tabs, panes and
// the active tab's screen) in the content column, routed by the URL hash so
// back and forward work. The hash is always the active tab's route.
export function Shell(props: { store: Store }) {
  const s = props.store;
  const store = useStore(s);
  // Before the extension host is made, saved tabs and the address read the
  // tabs kept from the last run (ext_routes.ts).
  extensionViewsFrom((id) => viewIdsOf(s, id));
  // The sync line also counts quiet writes waiting to send.
  const outbox = useStore(s, [QUIET_CHANGE]);
  const offline = createMemo(() => store().offline);
  const line = offlineLine(offline);
  // The store is offline when the server can't be reached, also while the
  // device has a connection.
  const offlineWord = createMemo(() => { store(); return navigator.onLine === false ? "Offline" : "Can't sync"; });
  // Both flags can outlast the changes, which may have been sent since.
  const warned = riskWarning(createMemo(() => (store().withheld || store().outboxAtRisk) && outbox().pending > 0), offline);
  // For screen readers, without the count, which would be read at every
  // change. The end of a break is only said after the line or the warning
  // showed, so a short break is silent.
  let broken = "";
  const connection = createMemo<string>((said) => {
    if (offline()) {
      // The device's connection is back before the first sync, so the word
      // the break started with decides what its end is called.
      if (line.shown() || warned()) broken ||= offlineWord();
      if (line.shown()) return offlineWord();
      return broken && said === broken ? said : "";
    }
    if (!broken) return said;
    const back = broken === "Offline" ? "Back online" : "Syncing again";
    broken = "";
    return back;
  }, "");
  const [route, setRoute] = createSignal("");
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [newWorkspaceOpen, setNewWorkspaceOpen] = createSignal(false);
  const newWorkspaceAsked = createMemo<boolean>((asked) => asked || newWorkspaceOpen(), false);
  let closed = false;
  onCleanup(() => { closed = true; });
  const renameWorkspace = () => attempt(async () => {
    const gate = await import("./gate");
    if (!closed) gate.renameWorkspace(s);
  });
  // The header's search field on the desktop; on a phone the top bar turns
  // into the field while `phoneSearch` is on.
  let headSearch: HeadSearchHandle | undefined;
  const [phoneSearch, setPhoneSearch] = createSignal(false);
  const [searchUsed, setSearchUsed] = createSignal(false);
  // Saved views' commands load once search is first used, so their code stays out of startup.
  const [viewCommands, setViewCommands] = createSignal<PaletteItem[]>([]);
  createEffect(on(searchUsed, (used) => {
    if (used) void import("../views/generic/screen").then((m) => setViewCommands(m.savedViewCommands(s, nav)));
  }));
  const openSearch = () => {
    setSearchUsed(true);
    if (narrow()) setPhoneSearch(true);
    else headSearch?.focus();
  };
  // The field's words, when it has focus: Ctrl+J asks them.
  const searchWords = () => {
    const field = narrow() ? document.querySelector<HTMLInputElement>(".head-search.phone input") : headSearch?.input();
    return field && document.activeElement === field ? field.value.trim() : "";
  };
  const [keysOpen, setKeysOpen] = createSignal(false);
  // The whole of one conversation, opened from an answer's "Open in AI".
  const [aiOpen, setAiOpen] = createSignal(false);
  // Today's tray docked under the current page. Where the page shows
  // today's tray on screen, its write box takes focus instead; a Today page
  // stepped to another day, or in a pane a narrow screen hides, does not.
  // Focus is taken in the same tap, so a phone's keyboard comes up with it.
  const [chatOpen, setChatOpen] = createSignal(false);
  const draft = todayDraft(s);
  const todayBox = (pane: Element = ws.el) => [...pane.querySelectorAll<HTMLTextAreaElement>(".today-tray[data-today] textarea")]
    .find((el) => !el.closest(".workspace.narrow .leaf:not(.pane-on)") && el.checkVisibility?.() !== false);
  function openTray() {
    const box = todayBox(ws.main) ?? todayBox();
    if (box) box.focus();
    else setChatOpen(true);
  }
  const narrowQuery = window.matchMedia?.(NARROW);
  const [narrow, setNarrow] = createSignal(!!narrowQuery?.matches);
  const onNarrow = () => setNarrow(!!narrowQuery?.matches);
  narrowQuery?.addEventListener("change", onNarrow);
  onCleanup(() => narrowQuery?.removeEventListener("change", onNarrow));
  // The phone layout as one root attribute, so that CSS for phones keys off
  // `:root[data-phone="on"]` rather than repeating the media query.
  createEffect(() => { document.documentElement.dataset.phone = narrow() ? "on" : "off"; });
  onCleanup(() => { delete document.documentElement.dataset.phone; });
  trackScreenContext(route);
  // Wide windows ask beside what the question is about (AnchoredAi, which
  // the owner restored on 2026-12-19); its pill and point arrive once it
  // loads, and a Ctrl+J before then waits for them.
  const anchored = () => s.aiEnabled && !narrow();
  let pill: Parameters<Register> | undefined;
  type Asked = Pointed[] | "focus" | { prepared: string } | { text: string; field: Element };
  let waiting: Asked | undefined;
  const toAnchored = (what: Asked, again = false) => {
    if (!pill) waiting = what;
    else if (what === "focus") pill[0]();
    else if (Array.isArray(what)) pill[1](what, again);
    else if ("prepared" in what) pill[0](what.prepared);
    else pill[2](what.text, what.field);
  };
  const registerAnchored: Register = (...given) => {
    pill = given;
    if (waiting) toAnchored(waiting);
    waiting = undefined;
  };
  createEffect(() => {
    setAnchoredAsk(anchored());
    if (!anchored()) pill = waiting = undefined;
  });
  // Puts the composer in ask mode, on narrow windows and wherever Today's shows.
  const askIn = () => {
    if (!inAi(document.activeElement) && !document.activeElement?.closest(".today-tray")) keepScreenContext(route());
    setAiOpen(false);
    setAskMode(true);
    openTray();
  };
  // A question about no record in particular leaves a closed conversation
  // about one, which stays in the full view and History. On a wide window
  // the pill takes it, unless the main pane shows Today's write box: the open
  // pill would cover the timeline above that box.
  const openAi = () => {
    if (anchored()) return todayBox(ws.main) ? askIn() : toAnchored("focus");
    if (s.ai.thread.label && !askMode()) s.ai.branch();
    askIn();
  };
  // Asks in a new thread of its own about the records.
  const askAbout = (targets: Pointed[], again = false) => {
    if (anchored()) return toAnchored(targets, again);
    const [first, ...rest] = targets;
    if (!first) return;
    const others = rest.length ? rest.map((p) => p.label) : undefined;
    asked = s.ai.branch({ context: rest.reduce((c, p) => mergeContext(c, p.context), first.context), label: first.label, kind: first.kind, others, route: first.route, spot: first.spot, noteText: targets.some((p) => p.noteText) }).id;
    askIn();
  };
  // Words typed in the search field, asked in a thread of their own: on a
  // wide window its card hangs under the field.
  const askWords = (text: string) => {
    const field = narrow() ? null : headSearch?.input()?.closest(".head-search");
    headSearch?.clear();
    setPhoneSearch(false);
    if (anchored() && field) return toAnchored({ text, field });
    const thread = s.ai.branch({ route: route() });
    void s.ai.ask(text, screenContext(route()), thread.id);
    askIn();
  };
  // Closed without a message, that thread goes, so the next one isn't about the record.
  let asked: string | undefined;
  createEffect(on(askMode, (open) => {
    if (open || !asked) return;
    const thread = s.ai.find(asked);
    asked = undefined;
    if (thread && !thread.runs.length && !thread.busy && !thread.queued.length) s.ai.close(thread.id);
  }, { defer: true }));
  onCleanup(s.ai.onAskAbout((ref, label, kind) => {
    const pointed = pointedRef(ref, label, route(), document, kind);
    if (pointed) askAbout([pointed]);
  }));
  const pointer = trackPointer();
  onCleanup(pointer.stop);
  // Ctrl+J over a note's words: a date, a person, another note, a tag or
  // a link, else the sentence (point_text.ts). A selection there is asked
  // about as it is, from the composer.
  const noteWords: TextPoint = (el, from, sentence) => {
    const text = el.closest(NOTE_TEXT);
    const selection = document.getSelection();
    if (!text || (selection && !selection.isCollapsed && text.contains(selection.anchorNode))) return null;
    // Read now: the caret and the pointer move on while the module loads.
    const caret = selection?.rangeCount && selection.anchorNode ? { node: selection.anchorNode, offset: selection.anchorOffset } : null;
    const at = pointer.point();
    return import("../point_text").then((m) => {
      const where = from === "pointer"
        ? { el, spot: at ? m.caretAt(document, at.x, at.y) : null, sentence }
        : { ...m.caretSpot(caret), caret: true, sentence };
      return m.noteTarget(where, route(), noteLookups());
    });
  };
  const noteLookups = (): TextLookups => {
    const host = hostFor(s);
    const { today, order } = s.logContext("");
    const [head, id] = route().split("/");
    return {
      today,
      order,
      pages: () => s.pageList,
      page: head === "page" ? id : undefined,
      record: (extension, recordId, label) => {
        const entry = host?.referenceFor(extension, label);
        if (!entry) return null;
        const name = entry.prefix && label.startsWith(entry.prefix) ? label.slice(entry.prefix.length) : label;
        return { ref: `record:${extension}/${entry.collection}/${recordId}`, label: name, kind: entry.extensionName };
      },
      people: async (word) => {
        if (!host) return [];
        const found = await Promise.all(host.references().map(async (entry) => (await host.findReferences(entry, word).catch(() => []))
          .map((m) => ({ ref: `record:${entry.extensionId}/${entry.collection}/${m.id}`, label: m.title, kind: entry.extensionName }))));
        return found.flat();
      }
    };
  };
  // The words asked about stay tinted while their thread is the one shown.
  let markedThread: string | undefined;
  const markAsked = (words: Words | undefined) => {
    markWords(words);
    markedThread = words ? s.ai.thread.id : undefined;
  };
  createEffect(on(store, () => {
    if (markedThread !== undefined && (s.ai.thread.id !== markedThread || !s.ai.find(markedThread))) markAsked(undefined);
  }, { defer: true }));
  createEffect(on(route, () => markAsked(undefined), { defer: true }));
  onCleanup(() => markWords(null));

  // Shift+click picks records for Ctrl+J; a plain click or Escape drops
  // them. The press is stopped too, so it neither starts a drag nor, on the
  // calendar, a new event.
  const picks = createPicks();
  createEffect(on(store, () => queueMicrotask(picks.paint), { defer: true }));
  const pickable = (e: MouseEvent) => {
    const target = e.target as Element;
    if (!s.aiEnabled || e.button !== 0 || !e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || isTyping(target)) return null;
    // A list that selects several rows takes Shift+click for a range; Ctrl+J asks about what it selected.
    if (target.closest("[data-select-list]")) return null;
    return recordAt(target);
  };
  const onPickPress = (e: PointerEvent) => {
    if (!pickable(e)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  // Space on a button clicks it on key up; after Shift+Space picked it, that click is dropped.
  let spacePicked = false;
  const onSpaceUp = (e: KeyboardEvent) => { if (e.key === " ") nextTask(() => (spacePicked = false)); };
  const onPickClick = (e: MouseEvent) => {
    if (spacePicked && e.detail === 0) {
      spacePicked = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const record = pickable(e);
    if (record) {
      e.preventDefault();
      e.stopPropagation();
      picks.toggle(record.dataset.ref!);
    } else if (!e.shiftKey && !inAi(e.target)) picks.clear();
  };
  document.addEventListener("pointerdown", onPickPress, true);
  document.addEventListener("click", onPickClick, true);
  document.addEventListener("keyup", onSpaceUp, true);
  onCleanup(() => {
    document.removeEventListener("pointerdown", onPickPress, true);
    document.removeEventListener("click", onPickClick, true);
    document.removeEventListener("keyup", onSpaceUp, true);
    picks.clear();
  });
  // The thread opened in full; the conversation closes with it.
  const [expanded, setExpanded] = createSignal<string>();
  const expand = (id: string) => { setExpanded(id); setAiOpen(true); };
  createEffect(() => {
    store();
    const id = expanded();
    if (id && aiOpen() && !s.ai.find(id)) setAiOpen(false);
  });
  const [notifOpen, setNotifOpen] = createSignal(false);
  // The sidebar as a drawer over the content, on narrow screens.
  const [drawer, setDrawer] = createSignal(false);
  // The drawer's nav rows as handles and switches, from Edit in its head.
  const [editing, setEditing] = createSignal(false);
  let editButton: HTMLButtonElement | undefined;
  const doneEditing = () => { setEditing(false); editButton?.focus(); };
  createEffect(() => { if (!drawer() || !narrow()) setEditing(false); });
  // The phone's sheet for what the desktop status bar holds.
  const [moreOpen, setMoreOpen] = createSignal(false);
  // The sheet's widget list, folded each time the sheet opens.
  const [widgetsOpen, setWidgetsOpen] = createSignal(false);
  createEffect(() => { if (!moreOpen()) setWidgetsOpen(false); });
  let screen: Screen | null = null;
  let pendingTitle: string | null = null;
  let pendingParent: string | null = null;
  // A pick in the palette until the next press: the screen it opens takes focus.
  let fromPalette = false;
  const pressed = () => { fromPalette = false; };
  document.addEventListener("pointerdown", pressed, true);
  document.addEventListener("keydown", pressed, true);
  onCleanup(() => {
    document.removeEventListener("pointerdown", pressed, true);
    document.removeEventListener("keydown", pressed, true);
  });

  const goNow = (path: string) => pushRoute(path);
  const opener = clickOpener({
    enabled: () => doubleClickOpensTab(s.preferences) && !window.matchMedia?.(TOUCH_PHONE).matches,
    delay: () => doubleClickMs(s.preferences),
    // Through the tab, not the hash: a click that flushes this open may
    // switch tabs before the hashchange arrives.
    current: (t) => { if (t.extra || t.path !== route()) ws.showInTab(t.path, t.extra); },
    newTab: (t) => ws.openTab(t.path, t.extra)
  });
  const nav: Nav = {
    go: (path) => opener.open({ path }, () => goNow(path)),
    // Changes the URL for the current screen without rebuilding it.
    replace: (path) => {
      history.replaceState(null, "", hashUrl(path));
      setRoute(path);
      ws.setTabRoute(path);
    },
    task: (id) => taskSheet(s, id),
    newTask: (patch) => import("./task_editor").then((m) => m.taskEditor(s, { patch })),
    routine: (id, start) => nav.go(start ? `routines/${id}/start` : `routines/${id}`),
    page: (id) => nav.go(`page/${id}`),
    newPage: (title, parentId) => {
      pendingTitle = title || null;
      pendingParent = parentId || null;
      if (route() === "page/new") navigate(true);
      else nav.go("page/new");
    },
    daily: () => attempt(async () => nav.page((await s.dailyPage()).id)),
    capture: () => openTray(),
    openTab: (path, extra) => ws.openTab(path, extra),
    open: (path, extra) => opener.open({ path, extra }, () => ws.openTab(path, extra)),
    widget: (kind) => void ws.openWidget(kind),
    ai: () => openAi(),
    aiThread: (thread) => expand(thread)
  };
  followLauncher(nav);
  const [eink, setEink] = createSignal(einkOn());
  onCleanup(onDisplayChange(() => setEink(einkOn())));
  createEffect(() => { if (eink()) onCleanup(hideCutRows()); });
  // Back and Forward show in every client, browser tabs included. A phone
  // has its own Back, so its bar leaves them out for the title's room, but
  // the history still starts: Android's Back steps through it. An e-ink
  // phone has no Back gesture, so its bar keeps Back, and below
  // PHONE_BAR_TIGHT drops Forward so the title fits. The Nomad keeps both.
  const coarse = useMedia(COARSE);
  const historyShown = () => eink() || !(narrow() && coarse());
  // Loading starts the numbering again, so after a sign-in Back stops there.
  let historyModule: Promise<typeof import("../ui/history-buttons")> | undefined;
  const loadHistory = () => (historyModule ??= import("../ui/history-buttons").then((m) => {
    if (!closed) pushRoute = m.startHistory(isMac(), desktopKeys(), s);
    return m;
  }));
  void loadHistory();
  const HistoryButtons = lazy(() => loadHistory().then((m) => ({ default: m.HistoryButtons })));
  const barTight = useMedia(PHONE_BAR_TIGHT);
  // Empty buttons keep the room while the code loads, so the tabs don't move.
  const historyRoom = (size: "md" | "touch", backOnly: boolean) => <div class="history-buttons" aria-hidden="true"><span class="icon-btn" data-size={size} /><Show when={!backOnly}><span class="icon-btn" data-size={size} /></Show></div>;
  const historyControls = (size: "md" | "touch" = "md", backOnly = false) => (
    <Show when={historyShown()}>
      <Suspense fallback={historyRoom(size, backOnly)}><HistoryButtons size={size} backOnly={backOnly} /></Suspense>
    </Show>
  );
  // On an e-ink display the Notes screen is the notes list, so the Notes
  // panel beside it closes and the Notes link shows in the icon column.
  const notesScreenOnly = () => eink() && route().split("/")[0] === "pages" && !narrow();
  const noTabsQuery = window.matchMedia?.(EINK_NO_TABS);
  const [noTabs, setNoTabs] = createSignal(!!noTabsQuery?.matches);
  const onNoTabs = () => setNoTabs(!!noTabsQuery?.matches);
  noTabsQuery?.addEventListener("change", onNoTabs);
  onCleanup(() => noTabsQuery?.removeEventListener("change", onNoTabs));
  // Launched without a route: the saved active tab decides what opens.
  const sidebar = sidebarWidth(s, notesScreenOnly);
  const toggleInStrip = () => ws.stripAtLeft() && !(eink() && noTabs());
  // First in the tab strip, or in the icon column when no strip starts at the
  // left edge or an e-ink display hides the strip. None while the panel can't open.
  const sidebarToggle = () => {
    const label = () => (sidebar.collapsed() ? "Expand sidebar" : "Collapse sidebar");
    return (
      <Show when={!notesScreenOnly()}>
        <IconButton class="sidebar-toggle" label={label()} title={`${label()} (${keyLabel("Mod+\\")})`} aria-expanded={sidebar.collapsed() ? "false" : "true"} onClick={sidebar.toggle}>
          <Show when={sidebar.collapsed()} fallback={<PanelLeftClose size={16} aria-hidden="true" />}><PanelLeftOpen size={16} aria-hidden="true" /></Show>
        </IconButton>
      </Show>
    );
  };
  const ws = workspace(s, nav, { onTabChange, restoreTab: !location.hash, lead: () => <>{sidebarToggle()}{historyControls()}</> });

  // The docked tray closes once Today's own box is on screen. That box has the
  // same draft, and takes the focus if the docked one had it.
  createEffect(() => {
    if (!chatOpen()) return;
    const observer = new MutationObserver(() => {
      const box = todayBox();
      if (!box) return;
      const focused = !!document.activeElement?.matches(".app > .today-tray.docked textarea");
      setChatOpen(false);
      if (focused) box.focus();
    });
    observer.observe(ws.el, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    onCleanup(() => observer.disconnect());
  });

  // Shared text (ui/composer.tsx `compose`) lands in the tray's box, unsent.
  // Text that waited registers here before the screen is drawn, and a docked
  // tray draws its box after the signal, so each step waits a frame.
  const fillTray = (text: string) => requestAnimationFrame(() => {
    const focused = document.activeElement;
    const box = focused instanceof HTMLTextAreaElement && focused.closest(".today-tray") ? focused : ws.main.ownerDocument.querySelector<HTMLTextAreaElement>(".today-tray textarea");
    if (box) addText(box, text);
  });
  onCleanup(setComposeEntry((text) => requestAnimationFrame(() => {
    // Text for the note, even when the box was last left asking the AI.
    setAskMode(false);
    openTray();
    if (text) fillTray(text);
  })));
  // A widget's question, unsent. With the AI off the box writes to the note,
  // so it opens without the question, which is no note entry.
  onCleanup(askEntry.set((question) => requestAnimationFrame(() => {
    if (!s.aiEnabled) return openTray();
    // The open conversation takes the pill's place.
    setAiOpen(false);
    waiting = undefined;
    // Which box takes a question depends on what shows, and Today's box comes
    // only with the day's data, so a repeat goes back to the box that has it.
    const held = question && [...document.querySelectorAll<HTMLTextAreaElement>(".today-tray textarea, .ai-pill-ask textarea")].find((box) => holdsText(box, question));
    if (held) {
      held.focus();
      if (document.activeElement === held) {
        if (held.closest(".today-tray")) setAskMode(true);
        return;
      }
    }
    if (anchored() && !todayBox(ws.main)) return toAnchored({ prepared: question });
    openAi();
    if (question) fillTray(question);
  })));
  onCleanup(navEntry.set((run) => requestAnimationFrame(() => run(nav))));

  // The active tab moved: show its route, rebuilding when the hash already
  // matches (two tabs can share a route with different filters).
  function onTabChange() {
    const tab = ws.activeTab;
    if (tab.route === route() || tab.route === routeFromHash()) navigate(true);
    else {
      // Shown now, not at the hashchange: when the hash changes again before
      // that event, it reads the newer hash, and a newer hash equal to the
      // old route would then leave this tab showing a route it is not at.
      pushRoute(tab.route);
      navigate();
    }
    hostFor(s)?.viewChanged(ws.view());
  }
  reportRouteFrom(() => ws.view().route);
  whenHost(s, (host) => {
    host.view = () => ws.view();
    host.open = (path) => nav.go(path);
  });

  function build(path: string, tab: any): Screen {
    const [head, id] = path.split("/");
    if (head === "tasks" && tab?.filter) {
      return viewsScreen(s, nav, id, {
        scope: "local",
        filter: tab.filter,
        onFilter: (filter) => ws.setTabFilter(filter),
        onView: (view) => nav.replace(`tasks/${view}`)
      });
    }
    if (path === "calendar" && /^\d{4}-\d{2}-\d{2}$/.test(String(tab?.filter?.date))) {
      return calendarScreen(s, nav, tab.filter.date, (date) => ws.setTabFilter(date ? { date } : undefined));
    }
    if (head === "page" && id === "new") {
      const title = pendingTitle;
      const parent = pendingParent;
      pendingTitle = pendingParent = null;
      return pageScreen(s, nav, null, title || undefined, parent || undefined);
    }
    return screenFor(s, nav, path);
  }

  function routeFromHash() {
    const path = location.hash.replace(/^#\/?/, "");
    return path || s.pref("start_page") || "today";
  }

  // Finishes a swap still waiting for its screen, before the next one starts.
  let finishSwap: (() => void) | null = null;
  function navigate(force = false) {
    const next = routeFromHash();
    const merged = currentRoute(next);
    if (merged.route !== next) {
      // The old address leaves the history: Back would only come here again,
      // and the tab change below reads the address.
      history.replaceState(null, "", hashUrl(merged.route));
      ws.showInTab(merged.route, merged.filter ? { filter: merged.filter } : {});
      return;
    }
    if (next === route() && screen && !force) return;
    finishSwap?.();
    const hadFocus = ws.main.contains(document.activeElement);
    const arriving = fromPalette;
    fromPalette = false;
    forgetFocus();
    if (!force && screen?.show?.(next)) {
      setRoute(next);
      ws.setRoute(next);
      ws.main.scrollTop = 0;
      arrive(hadFocus, arriving);
      return;
    }
    // Only a tab replacing another tab stays up while the next one starts.
    // Other screens go first, so one that saves as it closes (a note) has
    // saved before the next one reads.
    let old = screen;
    if (!next.startsWith("ext/") || !route().startsWith("ext/")) { old?.dispose?.(); old = null; }
    setRoute(next);
    ws.setRoute(next);
    screen = build(next, ws.activeTab);
    finishSwap = swapScreen(ws.main, screen, !!old, () => {
      finishSwap = null;
      old?.dispose?.();
      arrive(hadFocus, arriving);
    });
  }
  // Opened from the palette, a screen takes focus where typing starts, else
  // on its heading, as one opened from a control on the old screen does.
  function arrive(hadFocus: boolean, fromPalette: boolean) {
    if (fromPalette && screen?.focus?.()) return;
    if (hadFocus || fromPalette) focusScreen(ws.main);
  }
  // The skip link lands on the screen's heading, so the next Tab is the
  // screen's first control. A note's own headings are the editor's.
  function skipToMain(e: MouseEvent) {
    e.preventDefault();
    const heading = [...ws.main.querySelectorAll<HTMLElement>("h1")].find((h) => !h.closest("[contenteditable]"));
    const to = heading ?? ws.main;
    if (!to.hasAttribute("tabindex")) to.tabIndex = -1;
    to.focus();
  }

  function keydown(e: KeyboardEvent) {
    // The page editor handles its own formatting keys, such as Mod-Shift-k.
    if (e.defaultPrevented) return;
    // A dialog over the drawer, such as the workspace sheet, takes its own Escape.
    if (e.key === "Escape" && drawer() && !document.querySelector("[role=dialog]")) {
      e.preventDefault();
      if (editing()) doneEditing();
      else setDrawer(false);
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    const web = webKey(e);
    const captureKey = web === "n" || (desktopKeys() && mod && e.key === "n");
    // A sheet leaves the page usable, so the app's keys still work beside it.
    if (document.querySelector("dialog[open], [role=dialog]:not([data-nonmodal])")) return;
    // The key that opened the tray closes it, also from its write box.
    if (captureKey && chatOpen()) {
      e.preventDefault();
      setChatOpen(false);
      return;
    }
    // By code, so layouts that type \ with AltGr match too. Shift+Mod+\ is
    // left to the source editor's matching bracket.
    if (mod && e.code === "Backslash" && !e.altKey && !e.shiftKey && !narrow()) {
      e.preventDefault();
      sidebar.toggle();
      return;
    }
    // Outside text fields, Undo and Redo walk the list of library changes.
    if (mod && !e.altKey && (e.key.toLowerCase() === "z" || e.key.toLowerCase() === "y") && !isTyping(e.target) && !inAi(e.target)) {
      e.preventDefault();
      if (e.key.toLowerCase() === "y" || e.shiftKey) void redoLast();
      else void undoLast();
      return;
    }
    if (mod && e.key.toLowerCase() === "j" && !e.altKey && !e.shiftKey && !s.aiEnabled) {
      // With AI off the AI key goes to search, as the search key does.
      e.preventDefault();
      openSearch();
      return;
    }
    if (mod && e.key.toLowerCase() === "j" && s.aiEnabled) {
      e.preventDefault();
      const words = searchWords();
      if (words) return askWords(words);
      // From the whole conversation it folds away; elsewhere it asks about
      // the records picked, selected or under the pointer, if any: beside
      // them on a wide window, from the composer on a narrow one.
      // A frame relays its keys from its iframe.
      const fromAi = inAi(e.target);
      const active = document.activeElement;
      // From a box with words in it the key asks about them, not what is under the pointer.
      const drafting = active instanceof HTMLTextAreaElement && !!active.value.trim();
      const marked = picks.pointed(route());
      const picked = marked.length ? marked : selectedRefs().slice(0, MAX_PICKED).flatMap((ref) => pointedRef(ref, "", route()) ?? []);
      const found = picked.length || !drafting ? pointTargets({ picked, under: pointer.element(), focused: fromAi ? null : active, route: route(), text: noteWords }) : [];
      picks.clear();
      const ask = (targets: Pointed[]) => {
        if (targets.length) {
          askAbout(targets, true);
          markAsked(targets.length === 1 ? targets[0]!.words : undefined);
        } else if (aiOpen() && fromAi) setAiOpen(false);
        else openAi();
      };
      if (found instanceof Promise) void found.then(ask);
      else ask(found);
      return;
    }
    // Typing to the AI is not a screen shortcut.
    if ((e.target as Element | null)?.closest?.("[data-ai-ui]")) return;
    if (e.key === "Escape" && picks.size) {
      e.preventDefault();
      picks.clear();
      return;
    }
    // Before the list keys, where Space checks a task off.
    if (e.key === " " && e.shiftKey && !mod && !e.altKey && s.aiEnabled && screenKey(e)) {
      const record = recordAt(document.activeElement);
      if (record) {
        e.preventDefault();
        spacePicked = true;
        picks.toggle(record.dataset.ref!);
        return;
      }
    }
    if (screen?.shortcut?.(e)) return;
    if (ws.shortcut(e)) return;
    if (listKey(e, activePane(ws.main), { focusTask: (id) => attempt(async () => { await s.startFocus(id); nav.go("focus"); }) })) return;
    if (isPaletteKey(e)) {
      e.preventDefault();
      openSearch();
    } else if (e.key === "?" && !mod && !e.altKey && screenKey(e)) {
      e.preventDefault();
      setKeysOpen(true);
    } else if (captureKey) {
      e.preventDefault();
      openTray();
    } else if (desktopKeys() && mod && e.key === "r") {
      e.preventDefault();
      s.refresh();
    } else {
      const digit = web ?? (desktopKeys() && mod ? e.key : null);
      if (digit && digit >= "1" && digit <= String(KEYED.length)) {
        e.preventDefault();
        nav.go(KEYED[Number(digit) - 1]);
      }
    }
  }

  // Tag chips sit inside rows and cards that open on click, so the chip is
  // caught in the capture phase before the row's own handler runs.
  // Project chips open that project's tasks the same way.
  function tagClick(e: MouseEvent) {
    const chip = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-tag], [data-project]");
    if (!chip) return;
    const { tag, project } = chip.dataset;
    if (!tag && !project) return;
    e.preventDefault();
    e.stopPropagation();
    if (tag) openTag(tag);
    else nav.open("tasks/list", { filter: { project_id: project } });
  }
  // A tag whose delete is held has no page to open (Store.holdTagDelete).
  function openTag(tag: string) {
    if (s.heldTags.has(tag)) notice({ text: `#${tag} was deleted.` });
    else nav.go(tagRoute(tag));
  }

  // Right-clicking a chip opens the tag's colour menu instead of the row's own menu.
  const [tagMenu, setTagMenu] = createSignal<{ name: string; x: number; y: number; within: Element | null } | null>(null);
  function tagContextMenu(e: MouseEvent) {
    const at = e.target as HTMLElement | null;
    if (at?.closest?.("input, textarea")) return;
    const chip = at?.closest<HTMLElement>("[data-tag], [data-tag-menu]");
    const name = chip?.dataset.tag || chip?.dataset.tagMenu;
    // A calendar block carries its tag too; it gets the record menu, which links to the colour.
    if (!name || chip!.dataset.ref) return;
    e.preventDefault();
    e.stopPropagation();
    // A modal dialog blocks pointer events and focus outside itself, so the menu has to open inside it.
    setTagMenu({ name, x: e.clientX, y: e.clientY, within: chip!.closest("[role=dialog]") });
  }

  // Runs after every row's own menu, which marks the event handled.
  const [recordMenu, setRecordMenu] = createSignal<MenuAt | null>(null);
  function recordContextMenu(e: MouseEvent) {
    if (e.defaultPrevented || !(e.target instanceof Element)) return;
    const selection = document.getSelection();
    if (selection && !selection.isCollapsed && selection.containsNode(e.target, true)) return;
    const target = offeredMenu(e) ?? menuTarget(e.target);
    if (!target) return;
    e.preventDefault();
    setRecordMenu(menuAt(e, target));
  }
  // A tab's menu, before the menu an extension's tab has of its own.
  function tabContextMenu(e: MouseEvent) {
    const target = e.target instanceof Element ? menuTarget(e.target) : null;
    if (target?.kind !== "tab" && target?.kind !== "pane-tab") return;
    e.preventDefault();
    e.stopPropagation();
    setRecordMenu(menuAt(e, target));
  }
  const tabs = { route: (i: number) => ws.layout.tabs[i]?.route, close: (i: number) => ws.closeTab(i) };

  const pressStart = (e: MouseEvent) => opener.mousedown(e);
  const clickStart = (e: MouseEvent) => opener.track(e);
  const clickEnd = (e: MouseEvent) => opener.release(e);
  // Links to a route open through the same click rules as `nav.go`. On the
  // document, after the drag module's listener, which cancels the click
  // that ends a drag.
  function linkClick(e: MouseEvent) {
    const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[href^="#/"]') : null;
    if (!link || e.defaultPrevented) return;
    // This runs before a button inside the link, such as a row's ⋯, can
    // take the click itself.
    const button = (e.target as Element).closest("button");
    if (button && link.contains(button)) return;
    if (opener.open({ path: link.getAttribute("href")!.slice(2) }, () => {})) e.preventDefault();
  }
  // The served page has <base href="/client/">, so a "#/…" link no handler
  // took would leave the app. Runs in the bubble phase, after every handler.
  function linkFallback(e: MouseEvent) {
    const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[href^="#/"]') : null;
    if (!link || e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    location.hash = link.getAttribute("href")!;
  }

  // The desktop webview refuses to leave the app, so a link elsewhere (in a
  // note, a model's reply or a published page's preview) opens in the
  // system browser. Runs last, after handlers that take a click themselves.
  function externalClick(e: MouseEvent) {
    const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>("a[href]") : null;
    if (!link || e.defaultPrevented || !inTauri()) return;
    const url = new URL(link.href, location.href);
    if (url.origin === location.origin || !/^(https?|mailto):$/.test(url.protocol)) return;
    e.preventDefault();
    void attempt(() => openExternal(url.href));
  }

  const onHashChange = () => navigate();
  document.addEventListener("click", externalClick);
  window.addEventListener("mousedown", pressStart, true);
  window.addEventListener("click", clickStart, true);
  window.addEventListener("click", clickEnd);
  document.addEventListener("click", linkClick, true);
  window.addEventListener("click", linkFallback);
  window.addEventListener("hashchange", onHashChange);
  document.addEventListener("keydown", keydown);
  document.addEventListener("click", tagClick, true);
  document.addEventListener("contextmenu", tagContextMenu, true);
  document.addEventListener("contextmenu", tabContextMenu, true);
  window.addEventListener("contextmenu", recordContextMenu);
  const unwatchFocus = watchFocus();
  const untrackTask = trackContextTask();
  if (!location.hash) history.replaceState(null, "", hashUrl(routeFromHash()));
  navigate();

  createEffect(on(store, () => {
    screen?.update?.();
    ws.update();
  }, { defer: true }));

  onCleanup(() => {
    finishSwap?.();
    screen?.dispose?.();
    opener.dispose();
    unwatchFocus();
    untrackTask();
    window.removeEventListener("mousedown", pressStart, true);
    window.removeEventListener("click", clickStart, true);
    window.removeEventListener("click", clickEnd);
    document.removeEventListener("click", linkClick, true);
    window.removeEventListener("click", linkFallback);
    document.removeEventListener("click", externalClick);
    window.removeEventListener("hashchange", onHashChange);
    document.removeEventListener("keydown", keydown);
    document.removeEventListener("click", tagClick, true);
    document.removeEventListener("contextmenu", tagContextMenu, true);
    document.removeEventListener("contextmenu", tabContextMenu, true);
    window.removeEventListener("contextmenu", recordContextMenu);
    lastRoute = location.hash;
    history.replaceState(null, "", location.pathname);
  });

  const head = () => route().split("/")[0];
  const activePage = () => (head() === "page" ? route().split("/")[1] : null);
  let tree: TreeHandle | undefined;
  // Where a new note or folder from the sidebar or the palette goes: the
  // folder focused in the tree (a focused note's folder), else the folder of
  // the note open in the active pane, else the top level. Notes never hold
  // new items.
  const currentFolder = (): string | null => {
    const focused = tree?.current();
    if (focused !== undefined) return focused;
    const open = activePage();
    return (open && open !== "new" && s.pages.get(s.serverId(open))?.parent_id) || null;
  };
  const newNoteHere = () => {
    const parent = currentFolder();
    if (parent) tree?.expand(parent);
    nav.newPage(undefined, parent ?? undefined);
  };
  const newFolderHere = () => tree?.create("folder", currentFolder());
  // A folder to show once the Notes panel, closed when it was asked for, has its tree again.
  let revealing: string | undefined;
  const registerTree = (handle: TreeHandle) => {
    tree = handle;
    const id = revealing;
    revealing = undefined;
    if (id) handle.reveal(id);
  };
  const revealFolder = (id: string) => {
    revealing = id;
    if (narrow()) setDrawer(true);
    else if (sidebar.collapsed()) sidebar.toggle();
    // Unless opening the panel mounted a tree, which took it.
    queueMicrotask(() => { if (revealing && tree) registerTree(tree); });
  };
  onCleanup(onReveal(revealFolder));
  // Dragged narrow, the desktop sidebar is the rail alone; the drawer keeps everything.
  const panelClosed = () => (sidebar.collapsed() || notesScreenOnly()) && !narrow();
  const openLink = (path: string) => {
    const merged = currentRoute(path);
    nav.openTab(merged.route, merged.filter && { filter: merged.filter });
  };
  const builtinItems: NavItem[] = [
    ...NAV.map(([route, label, icon]) => (route === "today" ? { route, label, icon, waiting: () => (store(), needsWords(s)) } : { route, label, icon })),
    ...([["routines", "Routines", Repeat], ["inbox", "Unscheduled", Inbox], ...MORE, ["search", "Search", Search]] as typeof NAV).map(([route, label, icon]) => ({ route, label, icon, optional: true }))
  ];
  // The same objects come back while nothing changed, so the list keeps its rows.
  const navItems = createMemo<NavItem[]>((prev) => {
    // A listed view is reached from its tile, whose name and icon its link
    // takes once the person shows it.
    const views = (store(), hostFor(s)?.views() ?? keptViews(s)).map((v): NavItem => ({
      route: viewRoute(v.extensionId, v.id), label: v.listing?.name ?? v.name, icon: viewIcon(v.listing?.icon ?? v.icon), extensionId: v.extensionId,
      ...(v.listing && { optional: true, under: COLLECTIONS.route })
    }));
    const reuse = views.map((v) => prev.find((p) => p.route === v.route && p.label === v.label && p.icon === v.icon && p.under === v.under) || v);
    const next = [...builtinItems, ...(views.some((v) => v.under) ? [COLLECTIONS] : []), ...reuse];
    return next.length === prev.length && next.every((item, i) => item === prev[i]) ? prev : next;
  }, []);
  // The phone's More sheet starts with the sidebar's Extensions section, then
  // lists what the bottom and top bars don't show. Focus has its own row
  // there, with the running timer.
  const sideLinks = sidebarLinks(store, navItems);
  const moreExtensions = createMemo(() => sideLinks.visible().filter(inExtensions));
  const moreItems = [...MORE.map(([route]) => route), "routines", "inbox"]
    .filter((route) => route !== "focus" && !BOTTOM_ROUTES.includes(route))
    .map((route) => builtinItems.find((item) => item.route === route)!);
  const listedView = createMemo(() => navItems().find((item) => item.under && route().startsWith("ext/") && sameExtView(route(), item.route)));
  const bellLabel = () => (store().attentionCount ? `Notifications, ${store().attentionCount} new` : "Notifications");
  // Both bells: the glyph's own dot says something is new; the number is in
  // the tooltip, the name and the panel. The tooltip stands in for the title.
  const bellTitle = () => (store().attentionCount ? "" : undefined);
  // In the sidebar's icon column the tooltip always names it, as on the icons above.
  const bellTip = (placement: "right" | "bottom") => (el: HTMLElement) => tip(el, () => (placement === "right" || store().attentionCount ? bellLabel() : ""), placement);
  const bellGlyph = (size: number) => (
    <Show when={store().attentionCount} fallback={<Bell size={size} aria-hidden="true" />}><BellDot size={size} class="bell-dot" aria-hidden="true" /></Show>
  );
  // Following a notification closes the popup it came from.
  const popNav: Nav = {
    ...nav,
    go: (p) => { closePopups(); nav.go(p); },
    task: (id) => { closePopups(); nav.task(id); },
    openTab: (p, extra) => { closePopups(); nav.openTab(p, extra); }
  };
  function closePopups() { setNotifOpen(false); setDrawer(false); setMoreOpen(false); setPhoneSearch(false); }
  window.addEventListener("hashchange", closePopups);
  onCleanup(() => window.removeEventListener("hashchange", closePopups));
  // A system notification the member clicked (reminder_alerts.ts, sw/notify.ts).
  const openPath = (path: string) => void import("./notifications").then((m) => m.followClicked(s, popNav, path));
  const onNotification = (e: Event) => openPath((e as CustomEvent<string>).detail);
  window.addEventListener(OPEN_NOTIFICATION, onNotification);
  onCleanup(() => window.removeEventListener(OPEN_NOTIFICATION, onNotification));
  const clicked = takeNotificationPath();
  if (clicked) openPath(clicked);

  const checkVersion = () => { if (document.visibilityState === "visible") checkServerVersion(s); };
  checkVersion();
  document.addEventListener("visibilitychange", checkVersion);
  onCleanup(() => document.removeEventListener("visibilitychange", checkVersion));

  const go = (label: string, glyph: string | Icon, path: string, keys?: string): PaletteItem => ({ label, kind: "Go", glyph, keys, run: () => nav.go(path) });
  const SETTINGS_ALIASES: Record<string, string[]> = { Data: ["export", "import", "backup", "download"] };
  const desktop = (keys: string) => (desktopKeys() ? keys : undefined);
  const THEMES: [string, string, Icon, string[]][] = [
    ["light", "Light theme", Sun, ["light mode"]],
    ["dark", "Dark theme", Moon, ["dark mode", "night"]],
    ["system", "Match system theme", SunMoon, ["auto theme"]]
  ];
  // Commands for the task row focused before the palette opened.
  function contextTaskCommands(): PaletteItem[] {
    const id = contextTask();
    const task = id ? s.tasks.get(id) : undefined;
    if (!task || isClosed(task)) return [];
    return [{ label: "Mark as won't do", kind: "Do", glyph: X, aliases: ["skip task", "not planned", "cancel task"], run: () => void skipTask(s, task.id) }];
  }
  // Everything the palette lists: the current screen's actions first, then
  // the app's, then records to open. `suggested` picks the actions offered
  // before anything is typed: New note, New task, the screen's first action
  // and Settings.
  function commands(): PaletteItem[] {
    const st = store();
    const focus = st.runningFocus;
    const vault = st.vault;
    return [
      ...(screen?.commands?.() || []).map((c, i) => ({ ...c, kind: "This page", suggested: i === 0 ? 3 : undefined })),
      ...[...NAV, ...MORE].map(([key, label, glyph]) => go(label, glyph, key, navKeys(key))),
      { ...go("Settings", Settings, "settings"), suggested: 4 },
      ...SETTINGS_TABS.map((tab) => ({ ...go(`Settings: ${tab}`, Settings, `settings/${settingsTabSlug(tab)}`), aliases: SETTINGS_ALIASES[tab] })),
      go("Search", Search, "search"),
      ...(navItems().includes(COLLECTIONS) ? [go("Collections", Library, "collections")] : []),
      ...(st.operator ? [{ ...go("Server stats", ChartColumn, "server-stats"), aliases: ["admin", "analytics", "crash reports"] }] : []),
      { label: "Unscheduled", kind: "Go", glyph: Inbox, aliases: ["inbox"], run: () => nav.open("tasks/list", { filter: { status: "inbox" } }) },
      { label: "Notifications", kind: "Go", glyph: Bell, run: () => setNotifOpen(true) },
      { label: "Capture", kind: "Do", glyph: MessageCircle, keys: captureKeys(), aliases: ["journal", "log my day", "quick add"], run: openTray },
      { label: "New task", kind: "Do", glyph: SquareCheck, aliases: ["add task"], suggested: 2, run: () => nav.newTask() },
      ...contextTaskCommands(),
      { label: "New note", kind: "Do", glyph: Plus, aliases: ["new page", "new file"], suggested: 1, run: newNoteHere },
      { label: "New canvas", kind: "Do", glyph: LayoutDashboard, aliases: ["whiteboard", "board"], run: () => nav.page(s.createPage("Canvas", "", null, "canvas").id) },
      { label: "New note from template", kind: "Do", glyph: LayoutTemplate, aliases: ["template"], run: () => newFromTemplate(s, nav) },
      { label: "New project", kind: "Do", glyph: Folder, run: () => import("./projects").then((m) => m.projectEditor(s)).then((id) => id && nav.open("tasks/list", { filter: { project_id: id } })) },
      { label: "New folder", kind: "Do", glyph: FolderPlus, run: newFolderHere },
      { label: "New section", kind: "Do", glyph: Rows3, run: () => tree?.create("section") },
      { label: "Daily note", kind: "Do", glyph: NotebookPen, aliases: ["journal", "today's note"], run: () => nav.daily() },
      { label: "Weekly note", kind: "Do", glyph: CalendarRange, aliases: ["this week's note", "week note"], run: () => attempt(async () => {
        const start = weekStart(s.today?.date || isoDate(new Date()), s.pref("week_start") === "sunday");
        nav.page((await s.weeklyPageFor(start)).id);
      }) },
      { label: "New tab", kind: "Do", glyph: SquarePlus, keys: desktop("Mod+T"), run: () => ws.openTab(s.pref("start_page") || "today") },
      { label: "Close tab", kind: "Do", glyph: SquareX, keys: desktop("Mod+W"), run: () => ws.closeActive() },
      { label: "Reopen closed tab", kind: "Do", glyph: History, keys: desktop("Mod+Shift+T"), aliases: ["restore tab", "undo close tab"], run: () => { if (!ws.reopenTab()) notice({ text: "No closed tab to reopen" }); } },
      ...(narrow() ? [] : [{ label: "Split right", kind: "Do", glyph: Columns2, aliases: ["side by side", "new pane"], run: () => void ws.splitRight() }]),
      ...(narrow() ? [] : [{ label: sidebar.collapsed() ? "Expand sidebar" : "Collapse sidebar", kind: "Do", glyph: sidebar.collapsed() ? PanelLeftOpen : PanelLeftClose, keys: "Mod+\\", aliases: ["toggle sidebar", "hide sidebar", "show sidebar"], run: sidebar.toggle }]),
      { label: "Undo", kind: "Do", glyph: Undo2, keys: "Mod+Z", run: () => void undoLast() },
      { label: "Redo", kind: "Do", glyph: Redo2, keys: "Mod+Shift+Z", run: () => void redoLast() },
      ...(s.aiEnabled ? [{ label: "Ask AI", kind: "Do", glyph: MessageSquare, keys: "Mod+J", aliases: ["assistant"], run: openAi }] : []),
      focus
        ? { label: "Stop focus session", kind: "Do", glyph: CircleStop, aliases: ["timer"], run: () => attempt(() => s.finishFocus(focus.id, "stopped")) }
        : { label: "Start focus session", kind: "Do", glyph: Timer, aliases: ["timer", "pomodoro"], run: () => attempt(async () => { await s.startFocus(s.currentBlockTask?.id || null); nav.go("focus"); }) },
      ...THEMES.filter(([value]) => value !== (s.pref("theme") || "system")).map(([theme, label, glyph, aliases]) => ({
        label, kind: "Do", glyph, aliases, run: () => attempt(() => s.updatePreferences({ theme }))
      })),
      { label: "Sync now", kind: "Do", glyph: RefreshCw, keys: desktop("Mod+R"), run: async () => { await s.refresh(); line.show(); } },
      { label: "Reload app", kind: "Do", glyph: RotateCw, aliases: ["reload client", "restart", "refresh window"], run: reloadApp },
      { label: "Keyboard shortcuts", kind: "Go", glyph: Keyboard, keys: "?", aliases: ["keys", "hotkeys", "help"], run: () => setKeysOpen(true) },
      { label: "Copy diagnostics", kind: "Do", glyph: Bug, aliases: ["version", "bug report", "debug"], run: () => copyDiagnostics(s) },
      ...(vault?.enabled && vault.fs.openFolder ? [{ label: "Open workspace folder", kind: "Do", glyph: FolderOpen, aliases: ["files", "reveal"], run: () => attempt(() => vault.fs.openFolder!(vault.path)) }] : []),
      ...st.accounts.filter((a: { id: string }) => a.id !== s.accountId).map((a: { id: string; name: string }) => ({
        label: `Switch to ${a.name}`, kind: "Workspace", glyph: ArrowLeftRight, run: async () => { if (await confirmLeave(s, "Switch")) s.switchWorkspace(a.id); }
      })),
      { label: "New workspace", kind: "Workspace", glyph: Plus, run: () => setNewWorkspaceOpen(true) },
      { label: "Sign out", kind: "Do", glyph: LogOut, aliases: ["log out"], run: () => confirmSignOut(s) },
      ...(hostFor(s)?.views() ?? keptViews(s)).map((v) => go(v.name, viewIcon(v.icon), viewRoute(v.extensionId, v.id))),
      ...extensionCommands(s),
      ...viewCommands(),
      ...(s.pageList as Page[]).map((p) => ({ label: noteTitle(p), aliases: [p.title, ...dayWords(p.title)], kind: "Note", glyph: p.icon || FileText, run: () => nav.page(p.id), of: { "data-ref": `page:${p.id}` } })),
      ...st.projectList.map((p: Project) => ({ label: p.name, kind: "Project", glyph: Folder, run: () => nav.open("tasks/list", { filter: { project_id: p.id } }), of: { "data-ref": `project:${p.id}` } })),
      ...(s.routineList as Routine[]).map((r) => ({ label: r.name, kind: "Routine", glyph: r.icon || Repeat, run: () => nav.routine(r.id), of: { "data-routine": r.id } })),
      ...(s.openTasks as Task[]).map((t) => ({ label: t.title, aliases: dayWords(t.due_on), kind: "Task", detail: () => taskDetail(s, t), glyph: Circle, run: () => taskSheet(s, t.id), of: { "data-ref": `task:${t.id}` } }))
    ];
  }
  // The app-wide shortcuts, from the palette's own entries so the two agree.
  const shortcuts = (): { label: string; keys: string; also?: string | undefined }[] => [
    { label: "Search and commands", keys: paletteKeys(), also: s.aiEnabled ? undefined : "Mod+J" },
    { label: "Insert link (editor)", keys: "Mod+Shift+K" },
    { label: "Move the focused item", keys: "M" },
    ...commands().flatMap((c) => (c.keys ? [{ label: c.label, keys: c.keys }] : []))
  ];
  const current = (key: string) => (head() === key ? "page" : undefined);
  const queued = () => outbox().pending - outbox().notSaved.length;
  const syncLabel = () => {
    const st = outbox();
    const refused = st.notSaved.length;
    const waiting = changesWaiting(queued()) + (refused ? `, ${refused} not saved` : "");
    if (st.offline) return `${offlineWord()}${waiting}`;
    if (st.error) return "Sync failed";
    if (st.syncing) return "Syncing";
    return st.syncedAt ? `Synced ${fmtRelative(st.syncedAt.toISOString())}${waiting}` : "";
  };
  // Opens the first record the server refused to make, where it can be retried.
  const showNotSaved = () => {
    const first = store().notSaved[0];
    if (first) (first.kind === "page" ? nav.page(first.id) : nav.task(first.id));
  };
  // Why the last sync failed, as a sentence. Offline says so on its own.
  const syncReason = () => {
    const st = store();
    if (st.offline || !st.error) return "";
    const text = String(st.error).trim();
    return /[.!?]$/.test(text) ? text : `${text}.`;
  };
  // The AI at work, as the desktop status bar's pill and a dot on the phone's
  // More. Waiting changes are counted once, on Today's Needs you.
  const aiActivity = () => {
    const ai = store().ai;
    if (aiOpen() || !store().aiEnabled || !ai.working) return null;
    return "Working…";
  };
  const aiBadge = () => (aiActivity() ? { text: "", label: "AI working" } : undefined);
  let side: HTMLElement | undefined;
  let moreButton: HTMLButtonElement | undefined;
  let afterMore: (() => void) | undefined;
  let app: HTMLDivElement | undefined;
  let workspaceButton: HTMLButtonElement | undefined;
  // Escape returns focus to the workspace name; a click elsewhere keeps it there.
  let escapedMenu = false;
  // The path's first segment on the desktop, the drawer's head on a phone.
  const workspaceSwitcher = (o: { logo?: boolean } = {}) => (
    <button class="workspace" ref={(el) => { if (!workspaceButton?.isConnected) workspaceButton = el; }} aria-haspopup="dialog" aria-expanded={menuOpen() ? "true" : "false"} onClick={(e) => { workspaceButton = e.currentTarget; setMenuOpen(!menuOpen()); }} title={`Switch workspace: ${store().workspaceName || "Workspace"}`} aria-label={`Switch workspace: ${store().workspaceName || "Workspace"}${store().me?.invitations?.length ? ", pending invitation" : ""}`}>
      <Show when={o.logo !== false}><Logo size={18} /></Show>
      <span class="name">{store().workspaceName || "Workspace"}</span>
      <Show when={store().me?.invitations?.length}><span class="invite-dot" role="img" aria-label="Pending invitation" /></Show>
      <ChevronDown size={12} class="caret" aria-hidden="true" />
    </button>
  );
  const sideNav = () => <SidebarNav store={s} items={navItems()} route={route()} go={nav.go} openTab={openLink} editing={editing()} collapsed={!narrow()} alsoShown={eink() && !narrow() ? ["pages"] : undefined} />;
  const moreRow = (item: NavItem) => (
    <a class="more-row" href={`#/${item.route}`} aria-current={sideLinks.isCurrent(item, route()) ? "page" : undefined}>
      <Dynamic component={item.icon as Icon} size={18} aria-hidden="true" /><span class="label">{item.label}</span>
    </a>
  );
  // The desktop panel labels New note; the drawer's Notes heading keeps icons.
  const noteActions = (o: { labelled?: boolean } = {}) => <>
    <SplitIconButton label="New note" menuLabel="More new items" labelled={!!o.labelled} onClick={newNoteHere} items={[
      { label: "Note", icon: Plus, run: newNoteHere },
      { label: "Daily note", icon: CalendarDays, run: () => nav.daily() },
      { label: "Canvas", icon: LayoutDashboard, run: () => { const parent = currentFolder(); if (parent) tree?.expand(parent); nav.page(s.createPage("Canvas", "", parent, "canvas").id); } },
      { label: "Section", icon: Rows3, run: () => tree?.create("section") },
    ]}><Plus size={o.labelled || narrow() ? 14 : 16} aria-hidden="true" /></SplitIconButton>
    <IconButton label="New folder" onClick={newFolderHere}><FolderPlus size={narrow() ? 14 : 16} /></IconButton>
  </>;
  const notesTree = (o: { labelled?: boolean } = {}) => <div class="tree"><PageTree store={s} nav={nav} active={activePage()} favorites pointAtNewNote={!!o.labelled} register={registerTree} /></div>;
  // The phone's drawer, under the screens' labelled links.
  const notesSection = () => (
    <>
      <div class="tree-head">Notes{noteActions()}</div>
      {notesTree()}
    </>
  );
  // The desktop panel: a row of note actions over the tree. The workspace
  // name and search are in the header row above.
  const notesPanel = () => (
    <>
      <div class="note-actions" role="toolbar" aria-label="Note actions">{noteActions({ labelled: true })}</div>
      {notesTree({ labelled: true })}
    </>
  );
  const workspaceMenu = () => (
    <WorkspaceList store={store()} current={s.accountId} focus={!narrow()} onPick={async (a) => { setMenuOpen(false); if (a.id !== s.accountId && await confirmLeave(s, "Switch")) s.switchWorkspace(a.id); }}>
      <For each={store().me?.invitations || []}>{(invite) => (
        <div class="workspace-invitation">
          <span class="name">{invite.account_name}<span class="hint">Invitation</span></span>
          <Button size="sm" onClick={async () => { setMenuOpen(false); if (await confirmLeave(s, "Switch")) void attempt(() => s.acceptInvitation(invite.id)); }}>Join</Button>
          <Button size="sm" variant="ghost" onClick={() => void attempt(() => s.declineInvitation(invite.id))}>Decline</Button>
        </div>
      )}</For>
      <div class="workspace-actions">
        <button type="button" onClick={() => { setMenuOpen(false); setNewWorkspaceOpen(true); }}><Plus size={14} aria-hidden="true" />New workspace…</button>
        <button type="button" onClick={() => { setMenuOpen(false); nav.go(`settings/${settingsTabSlug("Workspace")}`); }}><Settings size={14} aria-hidden="true" />Workspace settings</button>
        <Show when={store().manager && !store().offline}>
          <button type="button" onClick={() => { setMenuOpen(false); void renameWorkspace(); }}><Pencil size={14} aria-hidden="true" />Rename workspace…</button>
        </Show>
        {/* Deleting the only workspace leaves nothing to switch to; Settings still offers it. */}
        <Show when={store().me?.account?.role === "owner" && !store().offline && store().accounts.length > 1}>
          <button type="button" class="danger" onClick={() => { setMenuOpen(false); void deleteWorkspace(s); }}><Trash2 size={14} aria-hidden="true" />Delete workspace…</button>
        </Show>
      </div>
    </WorkspaceList>
  );

  return (
    <div class="app" ref={app} classList={{ "drawer-open": drawer() }} style={{ "--sidebar": `${sidebar.width()}px` }}>
      <a class="skip-link" href="#main" onClick={skipToMain}>Skip to main content</a>
      <header class="mobile-bar" classList={{ searching: narrow() && phoneSearch() }}>
        <Show when={narrow() && phoneSearch()} fallback={<>
          {historyControls("touch", barTight())}
          <IconButton size="touch" label="Open sidebar" onClick={() => setDrawer(true)} aria-expanded={drawer() ? "true" : "false"}><Menu size={18} /></IconButton>
          <div class="title-slot" classList={{ offline: line.shown() }}>
            {ws.switcher}
            <Show when={line.shown()}><OfflineLine word={offlineWord()} waiting={queued()} /></Show>
          </div>
          <IconButton size="touch" class="bell" label={bellLabel()} title={bellTitle()} ref={bellTip("bottom")} aria-haspopup="dialog" aria-expanded={notifOpen() ? "true" : "false"} onPointerDown={prefetchNotifications} onClick={() => setNotifOpen(true)}>
            {bellGlyph(18)}
          </IconButton>
          <IconButton size="touch" class="search-open" label="Search and commands" onClick={openSearch}><Search size={18} /></IconButton>
          <MoreButton open={moreOpen()} badge={aiBadge()} onOpen={() => setMoreOpen(true)} ref={(el) => (moreButton = el)} />
        </>}>
          <HeadSearch phone store={s} nav={nav} commands={commands} ask={askWords}
            onCancel={() => { setPhoneSearch(false); document.querySelector<HTMLElement>(".mobile-bar .search-open")?.focus(); }}
            onClose={(picked) => { fromPalette = !!picked; setPhoneSearch(false); }} />
        </Show>
      </header>
      <Show when={!narrow()}>
        <header class="app-head">
          <span class="app-head-logo" aria-hidden="true"><Logo size={18} /></span>
          <PathCrumbs store={s} route={route} listed={listedView()?.label} workspace={workspaceSwitcher({ logo: false })} reveal={revealFolder} />
          <HeadSearch store={s} nav={nav} commands={commands} ask={askWords} register={(h) => (headSearch = h)}
            onFocus={() => setSearchUsed(true)} onClose={(picked) => { fromPalette = !!picked; }} />
        </header>
      </Show>
      {/* The narrow banner below says it there; each row's notice is not a live region. */}
      <Show when={!narrow()}>
        <div class="sr-only" role="status">{store().notSaved.length ? `${store().notSaved.length === 1 ? "1 change" : `${store().notSaved.length} changes`} not saved` : ""}</div>
      </Show>
      <div class="sr-only" role="status">{connection()}</div>
      <Show when={narrow() && (syncReason() || store().notSaved.length)}>
        <div class="sync-banner" role="status">
          <Switch>
            <Match when={syncReason()}>
              <span>Sync failed: {syncReason()}</span>
              <Button size="sm" variant="ghost" onClick={async () => { await s.refresh(); line.show(); }}>Retry</Button>
            </Match>
            <Match when={store().notSaved.length}>{(n) => <>
              <span>{n() === 1 ? "1 change" : `${n()} changes`} not saved</span>
              <Button size="sm" variant="ghost" onClick={showNotSaved}>Show</Button>
            </>}</Match>
          </Switch>
        </div>
      </Show>
      <div class="drawer-scrim" onClick={() => setDrawer(false)} aria-hidden="true" />
      {/* display: contents, so the sidebar and its resize handle are both grid
          items of .app and both inside this landmark. */}
      <aside class="side-landmark">
        <div class="side" classList={{ rail: !narrow(), "panel-closed": panelClosed() }} ref={(el) => { side = el; }}>
          <Show when={!narrow()} fallback={
            <>
              <div class="head">
                {workspaceSwitcher()}
                <Button ref={editButton} size="sm" variant="ghost" class="side-edit" onClick={() => (editing() ? doneEditing() : setEditing(true))}>{editing() ? "Done" : "Edit"}</Button>
              </div>
              {sideNav()}
              {notesSection()}
            </>
          }>
            {/* Desktop: the screens as a column of icons, Notes in the panel beside it. */}
            <div class="side-rail">
              <div class="rail-nav">{sideNav()}</div>
              <div class="rail-end">
                <Show when={!toggleInStrip()}>{historyControls()}{sidebarToggle()}</Show>
                <Popover open={notifOpen()} onOpenChange={setNotifOpen} placement="right-end">
                  <PopoverTrigger as={IconButton} label={bellLabel()} title="" ref={bellTip("right")} onPointerEnter={prefetchNotifications} onFocus={prefetchNotifications}>
                    {bellGlyph(16)}
                  </PopoverTrigger>
                  {/* Focus starts on the panel, not on Mark all read, which would outrank the heading. */}
                  <PopoverContent class="notif-pop w-[360px]" trapFocus onOpenAutoFocus={(e: Event) => { e.preventDefault(); document.querySelector<HTMLElement>(".notif-pop")?.focus({ preventScroll: true }); }}>
                    <Notifications store={s} nav={popNav} />
                  </PopoverContent>
                </Popover>
              </div>
            </div>
            <Show when={!panelClosed()}>
              <div class="side-panel">{notesPanel()}</div>
            </Show>
          </Show>
        </div>
        {/* Outside .side, which clips, so it can sit in the gap beside it. */}
        <Show when={!notesScreenOnly()}><SidebarResizer width={sidebar.width()} set={sidebar.set} /></Show>
      </aside>
      <main class="content" id="main">{ws.el}</main>
      {/* Before the day's data loads (offline, a failed sync) it is this device's date. */}
      <Show when={chatOpen() && (store().today?.date || isoDate(new Date()))} keyed>{(date) => (
        <DayTray store={s} nav={nav} date={date} offset={0} draft={draft()} route={route} docked sheet={narrow()} onClose={() => setChatOpen(false)} />
      )}</Show>
      {/* A conversation opened in full from its answer. */}
      <Show when={aiOpen() && store().aiEnabled}>
        <AiBar store={s} nav={nav} route={route} onClose={() => setAiOpen(false)} thread={expanded()} />
      </Show>
      <Show when={anchored()}>
        <AnchoredAi store={s} nav={nav} route={route} register={registerAnchored} onExpand={expand} chatOpen={aiOpen()} />
      </Show>
      <Show when={!narrow()}>
        <footer class="status">
          <button class={store().offline ? "sync offline" : store().error ? "sync error" : "sync"} onClick={() => s.refresh()} title={`${store().error || "Sync now"}\n${versionsTitle()}`}>
            <Show when={store().offline} fallback={<RefreshCw size={12} class={store().syncing ? "spin" : ""} aria-hidden="true" />}><CloudOff size={12} aria-hidden="true" /></Show>
            <Show when={syncReason()} fallback={syncLabel()}><span class="reason">Sync failed: {syncReason()}</span></Show>
          </button>
          <Show when={updateAvailable()}>
            <button type="button" class="update" title={`Reload to get the latest version. ${versionsTitle()}`} onClick={reloadApp}><span class="dot" aria-hidden="true" />Reload to update</button>
          </Show>
          <span class="spacer" />
          <Show when={aiActivity()}>{(text) => (
            <button type="button" class="ai-working" title={`Show the conversation (${keyLabel("Mod+J")})`} onClick={() => setAiOpen(true)}>{text()}</button>
          )}</Show>
          <Show when={store().runningFocus}>{(f) => (
            <a href="#/focus" aria-current={current("focus")} class="running" {...draggable({ type: "route", route: "focus" }, "Focus")}><Timer size={12} aria-hidden="true" />{f().task_title || "Focus"}</a>
          )}</Show>
          <a href="#/settings" aria-current={current("settings")} title="Settings" aria-label="Settings" onPointerEnter={prefetchSettings} onFocus={prefetchSettings} {...draggable({ type: "route", route: "settings" }, "Settings")}><Settings size={13} aria-hidden="true" /></a>
        </footer>
      </Show>
      <Show when={narrow()}>
        <BottomNav route={route()} trayOpen={chatOpen()} onCapture={() => { if (chatOpen()) setChatOpen(false); else openTray(); }} needs={(store(), needsWords(s))} />
      </Show>
      <Dialog open={moreOpen()} onOpenChange={setMoreOpen}>
        {/* A menu opened from the sheet opens once the sheet has given focus back. */}
        <DialogContent class="more-sheet" sheet={false} onCloseAutoFocus={() => { const run = afterMore; afterMore = undefined; run?.(); }}>
          <DialogTitle>More</DialogTitle>
          <Show when={noteMore()}>{(note) => (
            <section class="more-note" aria-label="This note">
              {note().mode}
              <Show when={note().openOptions}>{(open) => (
                <button type="button" class="more-row" onClick={() => {
                  const anchor = moreButton?.getBoundingClientRect();
                  if (anchor) afterMore = () => open()(anchor);
                  setMoreOpen(false);
                }}><Ellipsis size={18} aria-hidden="true" /><span class="label">Note options</span></button>
              )}</Show>
            </section>
          )}</Show>
          <nav class="more-list" aria-label="More" onClick={(e) => { if ((e.target as Element).closest("a")) setMoreOpen(false); }}>
            <For each={moreExtensions()}>{(item) => moreRow(item)}</For>
            <Show when={moreExtensions().length}><hr /></Show>
            <Show when={store().aiEnabled}>
              <button type="button" class="more-row" onClick={() => { setMoreOpen(false); openAi(); }}>
                <MessageSquare size={18} aria-hidden="true" /><span class="label">AI</span>
                <Show when={aiActivity()}>{(text) => <span class="meta">{text()}</span>}</Show>
              </button>
            </Show>
            <a class="more-row" href="#/focus" aria-current={current("focus")}>
              <Timer size={18} aria-hidden="true" /><span class="label">Focus</span>
              <Show when={store().runningFocus}>{(f) => <span class="meta running">{f().task_title || "Running"}</span>}</Show>
            </a>
            <For each={moreItems}>{(item) => moreRow(item)}</For>
            <a class="more-row" href="#/settings" aria-current={current("settings")}>
              <Settings size={18} aria-hidden="true" /><span class="label">Settings</span>
            </a>
            <Show when={updateAvailable()}>
              <button type="button" class="more-row" onClick={reloadApp}><span class="update-dot" aria-hidden="true" /><span class="label">Reload to update</span></button>
            </Show>
          </nav>
          <section class="more-tabs" aria-labelledby="more-tabs-head">
            <h3 id="more-tabs-head">Open tabs</h3>
            <ul>
              <Index each={ws.tabs()}>{(tab, i) => (
                <li>
                  <button type="button" class="more-row" aria-current={tab().active ? "true" : undefined} onClick={() => { setMoreOpen(false); ws.activateTab(i); }}><span class="label">{tab().label}</span></button>
                  <IconButton label={`Close ${tab().label}`} onClick={() => ws.closeTab(i)}><X size={16} /></IconButton>
                </li>
              )}</Index>
            </ul>
            <button type="button" class="more-row" onClick={() => { setMoreOpen(false); ws.newTab(); }}><SquarePlus size={18} aria-hidden="true" /><span class="label">New tab</span></button>
            <button type="button" class="more-row" aria-expanded={widgetsOpen() ? "true" : "false"} onClick={() => setWidgetsOpen(!widgetsOpen())}><LayoutGrid size={18} aria-hidden="true" /><span class="label">Add widget…</span></button>
            <Show when={widgetsOpen()}>
              <ul class="more-widgets" aria-label="Widgets">
                <For each={ws.widgetKinds()}>{(w) => (
                  <li><button type="button" class="more-row" onClick={() => { setMoreOpen(false); void ws.addWidget(w.kind); }}><span class="label">{w.name}</span></button></li>
                )}</For>
              </ul>
            </Show>
          </section>
          <section class="more-sync" classList={{ error: !!syncReason(), offline: store().offline }} aria-label="Sync">
            <Show when={store().offline} fallback={<RefreshCw size={14} class={store().syncing ? "spin" : ""} aria-hidden="true" />}><CloudOff size={14} aria-hidden="true" /></Show>
            <p>
              <span>{syncLabel() || "Not synced yet"}</span>
              <Show when={syncReason()}><span class="reason">{syncReason()}</span></Show>
            </p>
            <Button size="sm" variant="link" onClick={() => s.refresh()}>Sync now</Button>
          </section>
          <button type="button" class="more-row" onClick={() => { setMoreOpen(false); void confirmSignOut(s); }}><LogOut size={18} aria-hidden="true" /><span class="label">Sign out</span></button>
        </DialogContent>
      </Dialog>

      <Dialog open={narrow() && notifOpen()} onOpenChange={setNotifOpen}>
        <DialogContent class="notif-sheet">
          <Notifications store={s} nav={popNav} Title={DialogTitle} />
        </DialogContent>
      </Dialog>

      {/* Desktop: a menu under the workspace name. Phones: a sheet. */}
      <Popover open={!narrow() && menuOpen()} onOpenChange={setMenuOpen} anchorRef={() => workspaceButton} placement="bottom-start" gutter={4}>
        <PopoverContent class="workspace-menu" aria-label="Workspaces" arrowKeys onInteractOutside={(e: Event) => { if (workspaceButton?.contains(e.target as Node)) e.preventDefault(); }} onEscapeKeyDown={() => { escapedMenu = true; }} onCloseAutoFocus={(e: Event) => { e.preventDefault(); if (escapedMenu) workspaceButton?.focus(); escapedMenu = false; }}>
          {workspaceMenu()}
        </PopoverContent>
      </Popover>
      <Dialog open={narrow() && menuOpen()} onOpenChange={setMenuOpen}>
        {/* The filter waits for a tap, so the keyboard does not cover the list on open. */}
        <DialogContent class="workspace-sheet" sheet={false} onOpenAutoFocus={(e: Event) => { const sheet = document.querySelector<HTMLElement>(".workspace-sheet"); if (sheet?.querySelector(".workspace-filter")) { e.preventDefault(); sheet.focus(); } }}>
          <DialogTitle>Workspaces</DialogTitle>
          {workspaceMenu()}
        </DialogContent>
      </Dialog>
      <Show when={newWorkspaceAsked()}>
        <Suspense><NewWorkspaceDialog store={s} open={newWorkspaceOpen()} onOpenChange={setNewWorkspaceOpen} /></Suspense>
      </Show>
      <Dialog open={keysOpen()} onOpenChange={setKeysOpen}>
        <DialogContent class="shortcuts">
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <Show when={keysOpen()}>
            <div class="stack tight">
              <For each={shortcuts()}>{(k) => <div class="row" style={{ "justify-content": "space-between" }}><span>{k.label}</span><span><kbd>{keyLabel(k.keys)}</kbd><Show when={k.also}>{(also) => <>{" "}<kbd>{keyLabel(also())}</kbd></>}</Show></span></div>}</For>
            </div>
          </Show>
        </DialogContent>
      </Dialog>
      <Show when={tagMenu()} keyed>{(m) => (
        <TagMenu store={s} name={m.name} x={m.x} y={m.y} within={m.within} onClose={() => setTagMenu(null)} onOpen={() => { setTagMenu(null); openTag(m.name); }} />
      )}</Show>
      <Show when={recordMenu()} keyed>{(m) => (
        <RecordMenu store={s} nav={nav} at={m} tabs={tabs} onClose={() => setRecordMenu(null)} onTag={(name) => setTagMenu({ name, x: m.x, y: m.y, within: m.within })} />
      )}</Show>
    </div>
  );
}

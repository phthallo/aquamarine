import { createSignal, createEffect, createMemo, on, onCleanup, For, Index, Match, Show, Suspense, Switch } from "solid-js";
import { lazy } from "../lazy";
import { Dynamic } from "solid-js/web";
import { Sun, Repeat, FileText, Search, Bell, BellDot, Plus, Settings, Timer, RefreshCw, CloudOff, NotebookPen, Rows3, FolderPlus, RotateCw, Moon, SunMoon, FolderOpen, MessageSquare, SquarePlus, LogOut, ArrowLeftRight, CircleStop, SquareCheck, Menu, Folder, Inbox, SquarePen, X, LayoutGrid, Circle, ChevronDown } from "lucide-solid";
import { hostFor, viewIdsOf, whenHost } from "../extensions/hosts";
import { extensionViewsFrom, parseExtRoute, sameExtView } from "../ext_routes";
import { needsWords } from "../needs_words";
import { useStore } from "../solid";
import { QUIET_CHANGE, type Store } from "../store";
import type { DayPick } from "./day_picker";
import type { Page, Project, Routine, Task } from "../types";
import { DayTray } from "./today_tray";
import { OfflineLine, changesWaiting, offlineLine, riskWarning } from "./offline_line";
import { MAX_PICKED, NOTE_TEXT, createPicks, markWords, pointedRef, pointTargets, recordAt, trackPointer, type Pointed, type TextPoint, type Words } from "../point_context";
import type { TextLookups } from "../point_text";
import { selectedRefs } from "../views/selection";
import { hasContent, mergeContext } from "../ai_session";
import { hasDraft } from "../ai_drafts";
import { askMode, setAnchoredAsk, setAskMode, setChatFocus } from "../ask_mode";
import type { Register } from "./ai_anchored";
import { holdScreenContext, keepScreenContext, screenContext, trackScreenContext } from "../screen_context";
import { reportRouteFrom } from "../screen_report";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { addText, holdsText } from "~/ui/composer";
import { askEntry, navEntry } from "../entry_point";
import { IconButton } from "~/ui/icon-button";
import { tip } from "~/ui/tip";
import { SplitIconButton } from "~/ui/split-icon-button";
import { Logo } from "~/ui/logo";
import { COARSE, NARROW, PHONE_BAR_TIGHT, TOUCH_PHONE, useMedia } from "~/ui/responsive";
import { fmtRelative, noteTitle } from "../format";
import { attempt, changesAt, notice, redoLast, Refused, skipTask, undoIn, undoLast, undoNote } from "../notify";
import { isClosed } from "../task_status";
import { contextTask, trackContextTask } from "../context_task";
import { PageTree } from "./page_tree";
import { WorkspaceList } from "./workspace_list";
import { Popover, PopoverTrigger, PopoverContent } from "~/ui/popover";
import { dayWords, taskDetail, type Command, type Icon, type PaletteItem } from "./palette";
import { SEARCH, appShortcut, isMac, isRoute, keysOf, withKeys } from "../shortcuts";
import { HeadSearch, type HeadSearchHandle } from "./head_search";
import { NextEvent, RunningFocus } from "./head_status";
import { PathCrumbs, onReveal } from "./path_crumbs";
import type { TreeHandle } from "./page_tree";
import "../styles/app_head.css";
import { extensionCommands, runExtensionShortcut } from "../actions/extension";
import { SETTINGS_TABS, confirmSignOut, settingsTabSlug } from "./settings_tabs";
import { checkServerVersion, copyDiagnostics, updateAvailable, versionsTitle } from "./settings/version";
import { Bug, CalendarDays, CalendarRange, ChartColumn, Columns2, Ellipsis, Keyboard, LayoutDashboard, LayoutTemplate, Library, PanelLeftClose, PanelLeftOpen, Pencil, Redo2, SquareX, Trash2, Undo2, History, Bot, Plug } from "lucide-solid";
import { weekStart } from "../calendar";
import { newFromTemplate } from "./templates";
import { confirmLeave } from "./confirm";
import { desktopKeys, inTauri, OPEN_NOTIFICATION, openExternal, reloadApp } from "../platform";
import { takeNotificationPath } from "../web_boot";
import { calendarScreen, pageScreen, preloadRoutes, screenFor, tagRoute, viewRoute, viewsScreen } from "./routes";
import { currentRoute } from "../merged_routes";
import { menuAt, menuTarget, offeredMenu, type MenuAt } from "../menu_target";
import { focusScreen, forgetFocus, holdAsked, watchFocus } from "../focus_return";
import { taskSheet } from "./tasks";
import { deleteWorkspace } from "./takedown";
import { workspace } from "./workspace";
import { COLLECTIONS, NAV, viewIcon } from "./nav";
import { setChannelPanel } from "../channel_panel";
import { collectionPlace, ownViews } from "../view_routes";
import { todayDraft } from "../tray_draft";
import { placesMoved } from "../one_place";
import { draggable } from "../dnd";
import { activePane, inAi, inFrameField, isTyping, listKey, screenKey } from "../keys";
import { screenUrl, takeAppLinks } from "../app_links";
import { clickOpener, doubleClickMs, doubleClickOpensTab } from "../click_open";
import { channelsShown, inExtensions, isShown, setShown, sidebarLinks, SidebarNav, SidebarResizer, sidebarWidth, type NavItem } from "./sidebar";
import { EINK_NO_TABS, einkOn, onDisplayChange } from "../eink";
import { hideCutRows } from "../eink_rows";
import { BOTTOM_ROUTES, BottomNav, MoreButton, noteMore } from "./bottom_nav";
import { followLauncher } from "./launcher_target";
import { nextTask } from "../next_task";
import { todayOf } from "../needs_keys";

// Where Back and Forward show, history_nav replaces this to number each entry.
let pushRoute = (route: string) => { location.hash = `#/${route}`; };
// It also stops the events of an address that Back only passed. A window runs
// its listeners in the order they were added, so this one comes first.
let hashChanged: ((e: HashChangeEvent) => void) | undefined;
window.addEventListener("hashchange", (e) => hashChanged?.(e));
const prefetchSettings = () => preloadRoutes(["settings"]);

// Loaded apart from the startup scripts (script/bundle-size.mjs): the AI
// surfaces only with the AI on, the notifications panel, the menus of a tag
// and a record and the workspace dialogs once opened.
const AnchoredAi = lazy(() => import("./ai_anchored").then((m) => ({ default: m.AnchoredAi })));
const RecordMenu = lazy(() => import("./record_menu").then((m) => ({ default: m.RecordMenu })));
const DayPicker = lazy(() => import("./day_picker").then((m) => ({ default: m.DayPicker })));
const TagMenu = lazy(() => import("./tag_menu").then((m) => ({ default: m.TagMenu })));
const Notifications = lazy(() => import("./notifications").then((m) => ({ default: m.Notifications })));
const ChannelList = lazy(() => import("./channels").then((m) => ({ default: m.ChannelList })));
const ShortcutList = lazy(() => import("./shortcut_list").then((m) => ({ default: m.ShortcutList })));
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
  // Puts the cursor in the card of one AI conversation. Answers false when no
  // such card is open on this screen.
  aiReply?(thread: string): boolean;
}

// Reached from a task or the palette, and from the sidebar once shown there.
// The palette and notifications open over the app from the sidebar header.
const MORE: [string, string, Icon][] = [
  ["pages", "Notes", FileText],
  ["focus", "Focus", Timer],
  ["activity", "Activity", History],
  ["workflows", "Workflows and agents", Bot]
];

// The hash route the shell showed when it last closed, which its cleanup
// takes off the address.
let lastRoute: string | null = null;
export const closedOnRoute = () => lastRoute;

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
  let topSearch: HeadSearchHandle | undefined;
  const [phoneSearch, setPhoneSearch] = createSignal(false);
  const [searchUsed, setSearchUsed] = createSignal(false);
  // Saved views' commands load once search is first used, so their code stays out of startup.
  const [viewCommands, setViewCommands] = createSignal<PaletteItem[]>([]);
  createEffect(on(searchUsed, (used) => {
    if (used) void import("../views/generic/screen").then((m) => setViewCommands(m.savedViewCommands(s, nav)));
  }));
  const openSearch = () => {
    setSearchUsed(true);
    if (narrow()) return setPhoneSearch(true);
    // A pane over the whole window, or a note in writing mode, covers the field.
    ws.leaveFull();
    document.querySelector<HTMLElement>(".writing-exit")?.click();
    headSearch?.focus();
  };
  const searchShown = () => (narrow() ? topSearch : headSearch);
  // The field's words, when it has focus: Ctrl+J asks them.
  const searchWords = () => {
    const field = searchShown()?.input();
    return field && document.activeElement === field ? field.value.trim() : "";
  };
  const [keysOpen, setKeysOpen] = createSignal(false);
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
  const anchored = createMemo(() => store().aiEnabled && !narrow());
  let pill: Parameters<Register> | undefined;
  type Asked = Pointed[] | "focus" | { prepared: string } | { text: string; field: Element; said: boolean };
  let waiting: Asked | undefined;
  const toAnchored = (what: Asked, again = false) => {
    if (!pill) waiting = what;
    else if (what === "focus") pill[0]();
    else if (Array.isArray(what)) pill[1](what, again);
    else if ("prepared" in what) pill[0](what.prepared);
    else pill[2](what.text, what.field, what.said);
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
    setAskMode(true);
    openTray();
  };
  // The box of the AI chat widget, where it is on the screen.
  const chatBox = () => {
    const box = ws.el.querySelector<HTMLTextAreaElement>(".ai-chat textarea");
    return box && !box.closest(".workspace.narrow .leaf:not(.pane-on)") && box.checkVisibility?.() !== false ? box : null;
  };
  // Shows a conversation in the AI chat widget: the open one, or a new one
  // beside the main view.
  const expand = (id: string) => {
    const conversation = s.ai.openInChat(id).runs.at(-1)?.conversation_id;
    setChatOpen(false);
    setAskMode(false);
    setChatFocus(true);
    holdScreenContext();
    void ws.openWidget("ai-chat", conversation ? { conversation } : {});
  };
  createEffect(on(() => ws.full(), placesMoved, { defer: true }));
  // `fresh`: about nothing on the screen, so it starts a conversation instead
  // of going on with the one that shows, unless that has the focus.
  const openAi = (fresh = false) => {
    const chat = chatBox();
    const shown = s.ai.find(chat ? s.ai.chatId : anchored() ? s.ai.boxId : s.ai.active);
    if (fresh && shown && hasContent(shown) && !document.activeElement?.closest(".ai-chat, .today-tray, .ai-answer")) {
      if (chat) {
        if (!inAi(document.activeElement)) keepScreenContext(route());
        if (!chat.closest(".leaf.full")) ws.leaveFull();
        // No card could show its words on a narrow window.
        if (anchored() || !hasDraft(shown.id)) s.ai.openInChat();
        return void setChatFocus(true);
      }
      const [answerIn, setAnswerIn] = draft().answerIn;
      const typed = draft().text[0]().trim();
      const words = answerIn() && [null, "ask"].includes(draft().picked[0]()) && !draft().pieces[0]().length && !draft().links[0]().length ? typed : "";
      if (!anchored()) {
        // One card shows there, so the conversation stays while it waits.
        if (s.ai.onPhone && (words || s.ai.waits(shown))) return askIn();
        setAnswerIn(null);
        s.ai.branch();
      } else if (answerIn() || !typed) {
        setAnswerIn(null);
        if (words) draft().text[1]("");
        s.ai.leaveBox(words);
      }
      // Else Today's box, on another screen, keeps its conversation and words.
    }
    if (!chat) return askNew();
    if (!inAi(document.activeElement)) keepScreenContext(route());
    // Another pane in full screen covers the box.
    if (!chat.closest(".leaf.full")) ws.leaveFull();
    chat.focus();
  };
  // A question about no record in particular leaves a closed conversation
  // about one, which stays in History. On a wide window the pill takes it,
  // unless the main pane shows Today's write box and no full screen pane
  // covers it: the open pill would cover the timeline above that box.
  const askNew = () => {
    const box = todayBox(ws.main);
    if (anchored()) return box && (!ws.full() || box.closest(".leaf.full")) ? askIn() : toAnchored("focus");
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
  // wide window its card hangs under the field. `said`: the search's row says
  // that highlighted text goes too. Otherwise the words can be held here,
  // while they are still in the field, and the answer is false.
  const askWords = (text: string, said: boolean): boolean | Promise<boolean> => {
    const { selection } = screenContext(route());
    if (!selection || said) return sendWords(text, said);
    const press = ++askPress, from = route();
    return s.ai.holds(selection, said).then((held) => {
      if (held) return false;
      return press !== askPress || route() !== from || searchShown()?.input()?.value.trim() !== text || sendWords(text, said);
    });
  };
  const sendWords = (text: string, said: boolean) => {
    const field = narrow() ? null : headSearch?.input()?.closest(".head-search");
    headSearch?.clear();
    setPhoneSearch(false);
    if (anchored() && field) toAnchored({ text, field, said });
    else {
      const thread = s.ai.branch({ route: route() });
      void s.ai.ask(text, screenContext(route()), thread.id, undefined, said);
      askIn();
    }
    return true;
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
  // Counts Ctrl+J, which can wait for the words under the pointer.
  let askPress = 0;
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
      record: async (extension, recordId, label) => {
        const entry = host?.referenceFor(extension, label);
        if (!host || !entry) return null;
        const id = `${extension}/${entry.collection}/${recordId}`;
        const held = await host.heldReferenceLabel(extension, recordId, label);
        // The card opens with the link's words, and the thread gets the name when it comes.
        if (!held) void host.currentReferenceLabel(extension, recordId, label).then((name) => { if (name) s.ai.named(id, name.slice(entry.prefix.length)); });
        return { ref: `record:${id}`, label: held?.slice(entry.prefix.length) ?? "", kind: entry.extensionName };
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
  // A new note without a title takes focus in its title, wherever it was started.
  let untitledOpening = false;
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
      history.replaceState(null, "", screenUrl(path));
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
      untitledOpening = !title;
      if (route() === "page/new") navigate(true);
      else nav.go("page/new");
    },
    daily: () => attempt(async () => nav.page((await s.dailyPage()).id)),
    capture: () => openTray(),
    openTab: (path, extra) => ws.openTab(path, extra),
    open: (path, extra) => opener.open({ path, extra }, () => ws.openTab(path, extra)),
    widget: (kind) => void ws.openWidget(kind),
    ai: () => openAi(),
    aiThread: (thread) => expand(thread),
    aiReply: (thread) => pill?.[4](thread) ?? false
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
    hashChanged = m.hashChanged;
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
        <IconButton class="sidebar-toggle" label={label()} title={withKeys(label(), "sidebar")} aria-expanded={sidebar.collapsed() ? "false" : "true"} onClick={sidebar.toggle}>
          <Show when={sidebar.collapsed()} fallback={<PanelLeftClose size={16} aria-hidden="true" />}><PanelLeftOpen size={16} aria-hidden="true" /></Show>
        </IconButton>
      </Show>
    );
  };
  const ws = workspace(s, nav, { onTabChange, restoreTab: !location.hash, lead: () => <>{sidebarToggle()}{historyControls()}</>,
    closeOver: () => !document.activeElement?.matches(".ai-chat textarea") && !!pill?.[3]() });

  // The answer a phone showed before a reload; on Today, Today's own tray shows it.
  createEffect(() => {
    if (narrow() && store().ai.cardWaiting && route().split("/")[0] !== "today" && !todayBox()) setChatOpen(true);
  });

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

  // A question that waited registers here before the screen is drawn, and a
  // docked tray draws its box after the signal, so each step waits a frame.
  const fillTray = (text: string) => requestAnimationFrame(() => {
    const focused = document.activeElement;
    const box = focused instanceof HTMLTextAreaElement && focused.closest(".today-tray") ? focused : ws.main.ownerDocument.querySelector<HTMLTextAreaElement>(".today-tray textarea");
    if (box) addText(box, text);
  });
  // A widget's question, unsent. With the AI off the box writes to the note,
  // so it opens without the question, which is no note entry.
  onCleanup(askEntry.set((question) => requestAnimationFrame(() => {
    if (!s.aiEnabled) return openTray();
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
    askNew();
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
    return screenFor(s, nav, path, true);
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
      history.replaceState(null, "", screenUrl(merged.route));
      ws.showInTab(merged.route, merged.filter ? { filter: merged.filter } : {});
      return;
    }
    if (next === route() && screen && !force) return;
    const tabFilter = (history.state as { tabFilter?: Record<string, unknown> } | null)?.tabFilter;
    if (tabFilter && !force) {
      // Used once: the tab holds the filter from here on.
      history.replaceState({ ...history.state, tabFilter: undefined }, "");
      return ws.showInTab(next, { filter: tabFilter });
    }
    finishSwap?.();
    const hadFocus = ws.main.contains(document.activeElement);
    const arriving = fromPalette || (untitledOpening && next === "page/new");
    fromPalette = untitledOpening = false;
    forgetFocus();
    if (!force && screen?.show?.(next)) {
      setRoute(next);
      ws.setRoute(next);
      ws.main.scrollTop = 0;
      arrive(hadFocus, arriving);
      return;
    }
    // Only an extension's tab or Collections stays up while a tab starts.
    // Other screens go first, so one that saves as it closes (a note) has
    // saved before the next one reads.
    let old = screen;
    const extension = (path: string) => /^(ext|collections)(\/|$)/.test(path);
    if (!extension(next) || next === COLLECTIONS.route || !extension(route())) { old?.dispose?.(); old = null; }
    setRoute(next);
    ws.setRoute(next);
    screen = build(next, ws.activeTab);
    finishSwap = swapScreen(ws.main, screen, !!old, () => {
      finishSwap = null;
      old?.dispose?.();
      arrive(hadFocus, arriving);
    });
  }
  // Opened from the palette or as a new note, a screen takes focus where
  // typing starts, else on its heading, as one opened from a control on the
  // old screen does.
  function arrive(hadFocus: boolean, toType: boolean) {
    if (toType && screen?.focus?.()) return;
    if (hadFocus || toType) focusScreen(ws.main);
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
    // The page editor handles its own formatting keys, such as Insert link.
    if (e.defaultPrevented) return;
    // Escape in an input method cancels the word being composed.
    if (e.key === "Escape" && e.isComposing) return;
    // A dialog over the drawer, such as the workspace sheet, takes its own Escape.
    if (e.key === "Escape" && drawer() && !document.querySelector("[role=dialog]")) {
      e.preventDefault();
      if (editing()) doneEditing();
      else setDrawer(false);
      return;
    }
    const key = appShortcut(e);
    // A sheet leaves the page usable, so the app's keys still work beside it.
    // Tab can't leave a modal dialog, so the Undo of the note on screen keeps its key.
    // A select has no typing to undo, and keeps focus after a choice.
    const typing = (isTyping(e.target) && !(e.target instanceof HTMLSelectElement)) || inFrameField.has(e);
    const dialog = [...document.querySelectorAll("dialog[open], [role=dialog]:not([data-nonmodal])")].at(-1);
    if (dialog) {
      if (key === "undo" && !e.repeat && !typing && undoIn(dialog)) e.preventDefault();
      return;
    }
    // The key that opened the tray closes it, also from its write box.
    if (key === "capture" && chatOpen()) {
      e.preventDefault();
      setChatOpen(false);
      return;
    }
    if (key === "sidebar" && !narrow()) {
      e.preventDefault();
      sidebar.toggle();
      return;
    }
    // Outside text fields, Undo and Redo walk the list of library changes, one
    // for each press. The AI's changes are on it, so also in an answer. An empty
    // write box with no typing of its own to undo counts as outside, and so does
    // one that holds only what Undo put back.
    const untyped = e.target instanceof HTMLTextAreaElement && e.target.dataset.untyped === e.target.value;
    if ((key === "undo" || key === "redo") && (untyped || !typing)) {
      e.preventDefault();
      if (!e.repeat) void (key === "redo" ? redoLast : undoLast)(inThisNote());
      return;
    }
    // Search opens from the AI's fields too. With AI off, the AI key opens it.
    if (key === SEARCH || (key === "ask" && !s.aiEnabled)) {
      e.preventDefault();
      openSearch();
      return;
    }
    if (key === "ask") {
      e.preventDefault();
      if (searchWords()) return searchShown()!.ask();
      holdAsked();
      // It asks about the records picked, selected or under the pointer, if
      // any: beside them on a wide window, from the composer on a narrow one.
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
        } else if (askMode() && !drafting && active?.matches(".today-tray .composer textarea")) setAskMode(false);
        else openAi(true);
      };
      // Dropped once the person pressed the key again or left the screen.
      const press = ++askPress, from = route();
      if (found instanceof Promise) void found.then((targets) => { if (press === askPress && route() === from) ask(targets); });
      else ask(found);
      return;
    }
    // Typing to the AI is not a screen shortcut. Its chat widget is a pane like
    // the others, so the keys for panes, tabs and the app still work there.
    if (inAi(e.target)) {
      const inPane = !!(e.target as Element).closest(".ai-chat");
      if (e.key === "Escape" ? ws.full() : inPane && (e.ctrlKey || e.metaKey || e.altKey || /^F\d/.test(e.key))) {
        if (!ws.shortcut(e) && key) runKey(key, e);
      }
      return;
    }
    if (e.key === "Escape" && picks.size) {
      e.preventDefault();
      picks.clear();
      return;
    }
    // Before the list keys, where Space checks a task off.
    if (e.key === " " && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && s.aiEnabled && screenKey(e)) {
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
    if (listKey(e, activePane(ws.main), { focusTask })) return;
    if (key) runKey(key, e);
  }
  function runKey(key: string, e: KeyboardEvent) {
    if (key === "shortcuts") setKeysOpen(true);
    else if (key === "capture") openTray();
    else if (key === "sync") void s.refresh();
    else if (isRoute(key)) nav.go(key);
    else if (!runExtensionShortcut(s, key)) return;
    e.preventDefault();
  }

  // The focus key of a list row. One stray letter starts it, so it offers Undo.
  function focusTask(id: string) {
    return attempt(async () => {
      const running = s.runningFocus;
      const paused = !!s.tasks.get(s.serverId(id))?.paused_at;
      const from = route();
      const session = await s.startFocus(id);
      nav.go("focus");
      if (running) return;
      undoNote(session.task_title ? `Started focus on ${session.task_title}` : "Started focus", async () => {
        const now = s.serverId(session.id);
        // A session started on another device, for any task, can take this one's place.
        if (s.runningFocus?.id !== now || s.serverId(s.runningFocus.task_id ?? "") !== s.serverId(id)) throw new Refused("That focus session has already ended.");
        await s.finishFocus(now, "stopped", paused ? "pause" : undefined);
        if (route() === "focus") nav.go(from);
      });
    });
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
  const [dayPick, setDayPick] = createSignal<DayPick | null>(null);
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
  document.addEventListener("click", linkClick, true);
  window.addEventListener("hashchange", onHashChange);
  document.addEventListener("keydown", keydown);
  document.addEventListener("click", tagClick, true);
  document.addEventListener("contextmenu", tagContextMenu, true);
  document.addEventListener("contextmenu", tabContextMenu, true);
  window.addEventListener("contextmenu", recordContextMenu);
  // Before clickEnd, so a note link it opens still counts as this click.
  const leaveAppLinks = takeAppLinks(s, nav);
  window.addEventListener("click", clickEnd);
  const unwatchFocus = watchFocus();
  const untrackTask = trackContextTask();
  if (!location.hash) history.replaceState(null, "", screenUrl(routeFromHash()));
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
    leaveAppLinks();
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
  // The route shown in the pane with the keyboard.
  const keyboardRoute = () => ws.paneRoute() ?? route();
  changesAt(keyboardRoute);
  // With the keyboard in a note's pane, whether a change was made in that
  // note. A note made on this device takes the server's id later.
  const inThisNote = () => {
    const [shown, id] = keyboardRoute().split("/");
    if (shown !== "page" || !id) return undefined;
    return (at: string) => {
      const [screen, other = ""] = at.split("/");
      return screen === "page" && s.serverId(other) === s.serverId(id);
    };
  };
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
  const inChannels = () => route().split("/")[0] === "channels";
  createEffect(() => setChannelPanel(!narrow() && !panelClosed()));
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
    // A listed view is reached from its tab on Collections, whose name and
    // icon its link takes once the person shows it.
    const views = (store(), ownViews(s)).map((v): NavItem => ({
      route: viewRoute(v.extensionId, v.id), label: v.listing?.name ?? v.name, icon: viewIcon(v.listing?.icon ?? v.icon), extensionId: v.extensionId,
      ...(v.listing && { optional: true, under: COLLECTIONS.route })
    }));
    const reuse = views.map((v) => prev.find((p) => p.route === v.route && p.label === v.label && p.icon === v.icon && p.under === v.under) || v);
    const builtin = channelsShown(s) ? builtinItems : builtinItems.filter((item) => item.route !== "channels");
    const next = [...builtin, ...(views.some((v) => v.under) ? [COLLECTIONS] : []), ...reuse];
    return next.length === prev.length && next.every((item, i) => item === prev[i]) ? prev : next;
  }, []);
  createEffect(() => {
    if (store().me?.account.channels && s.meFromServer && channelsShown(s) && !isShown(s, "channels")) setShown(s, "channels", true);
  });
  // The phone's More sheet starts with the sidebar's Extensions section, then
  // lists what the bottom and top bars don't show. Focus has its own row
  // there, with the running timer.
  const sideLinks = sidebarLinks(store, navItems);
  const moreExtensions = createMemo(() => sideLinks.visible().filter(inExtensions));
  const moreItems = [...MORE.map(([route]) => route), "routines", "inbox"]
    .filter((route) => route !== "focus" && !BOTTOM_ROUTES.includes(route))
    .map((route) => builtinItems.find((item) => item.route === route)!);
  // The collection's own place, for a saved view of it.
  const place = createMemo(() => (store(), collectionPlace(s, route())));
  const listedView = createMemo(() => navItems().find((item) => item.under && place().startsWith("ext/") && sameExtView(place(), item.route)));
  const missingName = () => (store(), route().startsWith("ext/") ? hostFor(s)?.missingName(parseExtRoute(route()).extensionId) : undefined);
  const bellLabel = () => (store().attentionCount ? `Notifications, ${store().attentionCount} new` : "Notifications");
  // Both bells: the glyph's own dot says something is new; the number is in
  // the tooltip, the name and the panel. The tooltip stands in for the title.
  const bellTitle = () => (store().attentionCount ? "" : undefined);
  const bellGlyph = () => (
    <Show when={store().attentionCount} fallback={<Bell size={16} aria-hidden="true" />}><BellDot size={16} class="bell-dot" aria-hidden="true" /></Show>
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
  const SCREEN_ALIASES: Record<string, string[]> = { workflows: ["weekly summary", "every monday", "repeat", "automation", "automate", "schedule"] };
  const SETTINGS_ALIASES: Record<string, string[]> = { Workday: ["notifications", "quiet", "reminders"], Data: ["export", "import", "backup", "download"] };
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
      ...[...NAV, ...MORE].map(([key, label, glyph]) => ({ ...go(label, glyph, key, isRoute(key) ? keysOf(key) : undefined), aliases: SCREEN_ALIASES[key] })),
      { ...go("Settings", Settings, "settings"), suggested: 4 },
      ...SETTINGS_TABS.map((tab) => ({ ...go(`Settings: ${tab}`, Settings, `settings/${settingsTabSlug(tab)}`), aliases: SETTINGS_ALIASES[tab] })),
      go("Search", Search, "search"),
      ...(navItems().includes(COLLECTIONS) ? [go("Collections", Library, "collections")] : []),
      ...(st.operator ? [{ ...go("Server stats", ChartColumn, "server-stats"), aliases: ["admin", "analytics", "crash reports"] }] : []),
      { label: "Unscheduled", kind: "Go", glyph: Inbox, aliases: ["inbox"], run: () => nav.open("tasks/list", { filter: { status: "inbox" } }) },
      { label: "Notifications", kind: "Go", glyph: Bell, run: () => setNotifOpen(true) },
      { label: "Capture", kind: "Do", glyph: SquarePen, keys: keysOf("capture"), aliases: ["journal", "log my day", "quick add"], run: openTray },
      { label: "New task", kind: "Do", glyph: SquareCheck, aliases: ["add task"], suggested: 2, run: () => nav.newTask() },
      ...contextTaskCommands(),
      { label: "New note", kind: "Do", glyph: Plus, aliases: ["new page", "new file"], suggested: 1, run: newNoteHere },
      { label: "New canvas", kind: "Do", glyph: LayoutDashboard, aliases: ["whiteboard", "board"], run: () => nav.page(s.createPage("Canvas", "", null, "canvas").id) },
      { label: "New note from template", kind: "Do", glyph: LayoutTemplate, aliases: ["template"], run: () => newFromTemplate(s, nav) },
      ...(s.pagesSealed ? [] : [{ label: "Connect an agent", kind: "Do", glyph: Plug, run: () => attempt(async () => { (await import("./connect_agent")).connectAgent(s, "general", "General"); }) }]),
      { label: "New project", kind: "Do", glyph: Folder, run: () => import("./projects").then((m) => m.projectEditor(s)).then((id) => id && nav.open("tasks/list", { filter: { project_id: id } })) },
      { label: "New folder", kind: "Do", glyph: FolderPlus, run: newFolderHere },
      { label: "New section", kind: "Do", glyph: Rows3, run: () => tree?.create("section") },
      { label: "Daily note", kind: "Do", glyph: NotebookPen, aliases: ["journal", "today's note"], run: () => nav.daily() },
      { label: "Weekly note", kind: "Do", glyph: CalendarRange, aliases: ["this week's note", "week note"], run: () => attempt(async () => {
        const start = weekStart(todayOf(s), s.pref("week_start") === "sunday");
        nav.page((await s.weeklyPageFor(start)).id);
      }) },
      { label: "New tab", kind: "Do", glyph: SquarePlus, keys: keysOf("new-tab"), run: () => ws.openTab(s.pref("start_page") || "today") },
      { label: "Close tab", kind: "Do", glyph: SquareX, keys: keysOf("close-tab"), run: () => ws.closeActive() },
      { label: "Reopen closed tab", kind: "Do", glyph: History, keys: keysOf("reopen-tab"), aliases: ["restore tab", "undo close tab"], run: () => { if (!ws.reopenTab()) notice({ text: "No closed tab to reopen" }); } },
      ...(narrow() ? [] : [{ label: "Split right", kind: "Do", glyph: Columns2, aliases: ["side by side", "new pane"], run: () => void ws.splitRight() }]),
      ...(narrow() ? [] : [{ label: sidebar.collapsed() ? "Expand sidebar" : "Collapse sidebar", kind: "Do", glyph: sidebar.collapsed() ? PanelLeftOpen : PanelLeftClose, keys: keysOf("sidebar"), aliases: ["toggle sidebar", "hide sidebar", "show sidebar"], run: sidebar.toggle }]),
      { label: "Undo", kind: "Do", glyph: Undo2, keys: keysOf("undo"), run: () => void undoLast(inThisNote()) },
      { label: "Redo", kind: "Do", glyph: Redo2, keys: keysOf("redo"), run: () => void redoLast(inThisNote()) },
      ...(s.aiEnabled ? [{ label: "Ask AI", kind: "Do", glyph: MessageSquare, keys: keysOf("ask"), aliases: ["assistant"], run: openAi }] : []),
      focus
        ? { label: "Stop focus session", kind: "Do", glyph: CircleStop, aliases: ["timer"], run: () => attempt(() => s.finishFocus(focus.id, "stopped")) }
        : { label: "Start focus session", kind: "Do", glyph: Timer, aliases: ["timer", "pomodoro"], run: () => attempt(async () => { await s.startFocus(s.currentBlockTask?.id || null); nav.go("focus"); }) },
      ...THEMES.filter(([value]) => value !== (s.pref("theme") || "system")).map(([theme, label, glyph, aliases]) => ({
        label, kind: "Do", glyph, aliases, run: () => attempt(() => s.updatePreferences({ theme }))
      })),
      { label: "Sync now", kind: "Do", glyph: RefreshCw, keys: keysOf("sync"), run: async () => { await s.refresh(); line.show(); } },
      { label: "Reload app", kind: "Do", glyph: RotateCw, aliases: ["reload client", "restart", "refresh window"], run: reloadApp },
      { label: "Keyboard shortcuts", kind: "Go", glyph: Keyboard, keys: keysOf("shortcuts"), aliases: ["keys", "hotkeys", "help"], run: () => setKeysOpen(true) },
      { label: "Copy diagnostics", kind: "Do", glyph: Bug, aliases: ["version", "bug report", "debug"], run: () => copyDiagnostics(s) },
      ...(vault?.enabled && vault.fs.openFolder ? [{ label: "Open workspace folder", kind: "Do", glyph: FolderOpen, aliases: ["files", "reveal"], run: () => attempt(() => vault.fs.openFolder!(vault.path)) }] : []),
      ...st.accounts.filter((a: { id: string }) => a.id !== s.accountId).map((a: { id: string; name: string }) => ({
        label: `Switch to ${a.name}`, kind: "Workspace", glyph: ArrowLeftRight, run: async () => { if (await confirmLeave(s, "Switch")) s.switchWorkspace(a.id); }
      })),
      { label: "New workspace", kind: "Workspace", glyph: Plus, run: () => setNewWorkspaceOpen(true) },
      { label: "Sign out", kind: "Do", glyph: LogOut, aliases: ["log out"], run: () => confirmSignOut(s) },
      ...ownViews(s).map((v) => ({ ...go(v.name, viewIcon(v.icon), viewRoute(v.extensionId, v.id)), about: hostFor(s)?.installed.get(v.extensionId)?.manifest.description ?? v.about })),
      ...extensionCommands(s),
      ...viewCommands(),
      ...(s.pageList as Page[]).map((p) => ({ label: noteTitle(p), aliases: [p.title, ...dayWords(p.title)], kind: "Note", glyph: p.icon || FileText, run: () => nav.page(p.id), of: { "data-ref": `page:${p.id}` } })),
      ...st.projectList.map((p: Project) => ({ label: p.name, kind: "Project", glyph: Folder, run: () => nav.open("tasks/list", { filter: { project_id: p.id } }), of: { "data-ref": `project:${p.id}` } })),
      ...(s.routineList as Routine[]).map((r) => ({ label: r.name, kind: "Routine", glyph: r.icon || Repeat, run: () => nav.routine(r.id), of: { "data-routine": r.id } })),
      ...(s.openTasks as Task[]).map((t) => ({ label: t.title, aliases: dayWords(t.due_on), kind: "Task", detail: () => taskDetail(s, t), glyph: Circle, run: () => taskSheet(s, t.id), of: { "data-ref": `task:${t.id}` } }))
    ];
  }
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
  const notSavedText = () => `${store().notSaved.length === 1 ? "1 change" : `${store().notSaved.length} changes`} not saved`;
  // Why the last sync failed, as a sentence. Offline says so on its own.
  const syncReason = () => {
    const st = store();
    if (st.offline || !st.error) return "";
    const text = String(st.error).trim();
    return /[.!?]$/.test(text) ? text : `${text}.`;
  };
  // The AI at work, as the desktop status bar's pill and a dot on the phone's
  // More. Waiting changes are counted once, on Today's Needs you.
  // A run that the AI chat widget shows is not announced a second time.
  const working = () => store().ai.threads.find((t) => t.busy && !(t.id === s.ai.chatId && chatBox()));
  const aiActivity = () => (store().aiEnabled && working() ? "Working…" : null);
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
  const sideNav = () => <SidebarNav store={s} items={navItems()} route={place()} go={nav.go} openTab={openLink} editing={editing()} collapsed={!narrow()} alsoShown={eink() && !narrow() ? ["pages"] : undefined} />;
  const moreRow = (item: NavItem) => (
    <a class="more-row" href={`#/${item.route}`} aria-current={sideLinks.isCurrent(item, route()) ? "page" : undefined}>
      <Dynamic component={item.icon as Icon} size={16} aria-hidden="true" /><span class="label">{item.label}</span>
    </a>
  );
  // The desktop panel labels New note; the drawer's Notes heading keeps icons.
  const noteActions = (o: { labelled?: boolean } = {}) => <>
    <SplitIconButton label="New note" menuLabel="More new items" labelled={!!o.labelled} onClick={newNoteHere} items={[
      { label: "Note", icon: Plus, run: newNoteHere },
      { label: "Daily note", icon: CalendarDays, run: () => nav.daily() },
      { label: "Canvas", icon: LayoutDashboard, run: () => { const parent = currentFolder(); if (parent) tree?.expand(parent); nav.page(s.createPage("Canvas", "", parent, "canvas").id); } },
      { label: "Section", icon: Rows3, run: () => tree?.create("section") },
    ]}><Plus size={16} aria-hidden="true" /></SplitIconButton>
    <IconButton label="New folder" onClick={newFolderHere}><FolderPlus size={16} /></IconButton>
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
        <button type="button" onClick={() => { setMenuOpen(false); setNewWorkspaceOpen(true); }}><Plus size={16} aria-hidden="true" />New workspace…</button>
        <button type="button" onClick={() => { setMenuOpen(false); nav.go(`settings/${settingsTabSlug("Workspace")}`); }}><Settings size={16} aria-hidden="true" />Workspace settings</button>
        <Show when={store().manager && !store().offline}>
          <button type="button" onClick={() => { setMenuOpen(false); void renameWorkspace(); }}><Pencil size={16} aria-hidden="true" />Rename workspace…</button>
        </Show>
        {/* Deleting the only workspace leaves nothing to switch to; Settings still offers it. */}
        <Show when={store().me?.account?.role === "owner" && !store().offline && store().accounts.length > 1}>
          <button type="button" class="danger" onClick={() => { setMenuOpen(false); void deleteWorkspace(s); }}><Trash2 size={16} aria-hidden="true" />Delete workspace…</button>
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
          <IconButton size="touch" label="Open sidebar" onClick={() => setDrawer(true)} aria-expanded={drawer() ? "true" : "false"}><Menu size={16} /></IconButton>
          <div class="title-slot" classList={{ offline: line.shown() }}>
            {ws.switcher}
            <Show when={line.shown()}><OfflineLine word={offlineWord()} waiting={queued()} /></Show>
          </div>
          <IconButton size="touch" class="bell" label={bellLabel()} title={bellTitle()} ref={(el) => tip(el, () => (store().attentionCount ? bellLabel() : ""), "bottom")} aria-haspopup="dialog" aria-expanded={notifOpen() ? "true" : "false"} onPointerDown={prefetchNotifications} onClick={() => setNotifOpen(true)}>
            {bellGlyph()}
          </IconButton>
          <IconButton size="touch" class="search-open" label="Search and commands" onClick={openSearch}><Search size={16} /></IconButton>
          <MoreButton open={moreOpen()} badge={aiBadge()} onOpen={() => setMoreOpen(true)} ref={(el) => (moreButton = el)} />
        </>}>
          <HeadSearch phone store={s} nav={nav} commands={commands} ask={askWords} selected={() => screenContext(route()).selection} register={(h) => (topSearch = h)}
            onCancel={() => { setPhoneSearch(false); document.querySelector<HTMLElement>(".mobile-bar .search-open")?.focus(); }}
            onClose={(picked) => { fromPalette = !!picked; setPhoneSearch(false); }} />
        </Show>
      </header>
      <Show when={!narrow()}>
        {/* A pane shown full screen covers it. */}
        <header class="app-head" inert={ws.full()}>
          <span class="app-head-logo" aria-hidden="true"><Logo size={18} /></span>
          <PathCrumbs store={s} route={route} listed={listedView()?.label} missing={missingName()} workspace={workspaceSwitcher({ logo: false })} reveal={revealFolder} />
          <HeadSearch store={s} nav={nav} commands={commands} ask={askWords} selected={() => screenContext(route()).selection} register={(h) => (headSearch = h)}
            onFocus={() => setSearchUsed(true)} onClose={(picked) => { fromPalette = !!picked; }} />
          <div class="head-status">
            <div class="head-status-row">
              <NextEvent store={s} nav={nav} />
              <RunningFocus store={s} current={!!current("focus")} minutesOnly={eink()} />
              {ws.widgetPicker}
              <Popover open={notifOpen()} onOpenChange={setNotifOpen} placement="bottom-end">
                <PopoverTrigger as={IconButton} label={bellLabel()} title="" ref={(el: HTMLElement) => tip(el, bellLabel, "bottom")} onPointerEnter={prefetchNotifications} onFocus={prefetchNotifications}>
                  {bellGlyph()}
                </PopoverTrigger>
                {/* Focus starts on the panel, not on Mark all read, which would outrank the heading. */}
                <PopoverContent class="notif-pop w-[360px]" trapFocus onOpenAutoFocus={(e: Event) => { e.preventDefault(); document.querySelector<HTMLElement>(".notif-pop")?.focus({ preventScroll: true }); }}>
                  <Notifications store={s} nav={popNav} />
                </PopoverContent>
              </Popover>
            </div>
          </div>
        </header>
      </Show>
      {/* Also for the narrow banner below, which writing mode hides; each row's notice is not a live region. */}
      <div class="sr-only" role="status">{narrow() && syncReason() ? `Sync failed: ${syncReason()}` : store().notSaved.length ? notSavedText() : ""}</div>
      <div class="sr-only" role="status">{connection()}</div>
      <Show when={narrow() && (syncReason() || store().notSaved.length)}>
        <div class="sync-banner">
          <Switch>
            <Match when={syncReason()}>
              <span>Sync failed: {syncReason()}</span>
              <Button size="sm" variant="ghost" onClick={async () => { await s.refresh(); line.show(); }}>Retry</Button>
            </Match>
            <Match when={store().notSaved.length}>
              <span>{notSavedText()}</span>
              <Button size="sm" variant="ghost" onClick={showNotSaved}>Show</Button>
            </Match>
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
              <Show when={!toggleInStrip()}><div class="rail-end">{historyControls()}{sidebarToggle()}</div></Show>
            </div>
            <Show when={!panelClosed()}>
              <div class="side-panel">
                <Show when={inChannels()} fallback={notesPanel()}><Suspense><ChannelList store={s} route={route()} /></Suspense></Show>
              </div>
            </Show>
          </Show>
        </div>
        {/* Outside .side, which clips, so it can sit in the gap beside it. */}
        <Show when={!notesScreenOnly()}><SidebarResizer width={sidebar.width()} set={sidebar.set} /></Show>
      </aside>
      <main class="content" id="main">{ws.el}</main>
      {/* Before the day's data loads (offline, a failed sync) it is the date in the workspace's zone. */}
      <Show when={chatOpen() && todayOf(store())} keyed>{(date) => (
        <DayTray store={s} nav={nav} date={date} offset={0} draft={draft()} route={route} docked sheet={narrow()} onClose={() => setChatOpen(false)} />
      )}</Show>
      <Show when={anchored()}>
        <AnchoredAi store={s} nav={nav} route={route} full={ws.full()} register={registerAnchored} onExpand={expand} />
      </Show>
      <Show when={!narrow()}>
        <footer class="status">
          <button class={store().offline ? "sync offline" : store().error ? "sync error" : "sync"} onClick={() => s.refresh()} title={`${store().error || "Sync now"}\n${versionsTitle()}`}>
            <Show when={store().offline} fallback={<RefreshCw size={16} class={store().syncing ? "spin" : ""} aria-hidden="true" />}><CloudOff size={16} aria-hidden="true" /></Show>
            <Show when={syncReason()} fallback={syncLabel()}><span class="reason">Sync failed: {syncReason()}</span></Show>
          </button>
          <Show when={updateAvailable()}>
            <button type="button" class="update" title={`Reload to get the latest version. ${versionsTitle()}`} onClick={reloadApp}><span class="dot" aria-hidden="true" />Reload to update</button>
          </Show>
          <span class="spacer" />
          <Show when={aiActivity()}>{(text) => (
            <button type="button" class="ai-working" title="Show the conversation" onClick={() => { const at = working(); if (at) expand(at.id); }}>{text()}</button>
          )}</Show>
          <a href="#/settings" aria-current={current("settings")} title="Settings" aria-label="Settings" onPointerEnter={prefetchSettings} onFocus={prefetchSettings} {...draggable({ type: "route", route: "settings" }, "Settings")}><Settings size={16} aria-hidden="true" /></a>
        </footer>
      </Show>
      <Show when={narrow()}>
        <BottomNav route={route()} trayOpen={chatOpen()} onCapture={() => { if (chatOpen()) setChatOpen(false); else openTray(); }} needs={(store(), needsWords(s))} noChannels={!channelsShown(store())} />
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
                }}><Ellipsis size={16} aria-hidden="true" /><span class="label">Note options</span></button>
              )}</Show>
            </section>
          )}</Show>
          <nav class="more-list" aria-label="More" onClick={(e) => { if ((e.target as Element).closest("a")) setMoreOpen(false); }}>
            <For each={moreExtensions()}>{(item) => moreRow(item)}</For>
            <Show when={moreExtensions().length}><hr /></Show>
            <Show when={store().aiEnabled}>
              <button type="button" class="more-row" onClick={() => { const at = working(); setMoreOpen(false); if (at) expand(at.id); else openAi(); }}>
                <MessageSquare size={16} aria-hidden="true" /><span class="label">AI</span>
                <Show when={aiActivity()}>{(text) => <span class="meta">{text()}</span>}</Show>
              </button>
            </Show>
            <a class="more-row" href="#/focus" aria-current={current("focus")}>
              <Timer size={16} aria-hidden="true" /><span class="label">Focus</span>
              <Show when={store().runningFocus}>{(f) => <span class="meta running">{f().task_title || "Running"}</span>}</Show>
            </a>
            <For each={moreItems}>{(item) => moreRow(item)}</For>
            <a class="more-row" href="#/settings" aria-current={current("settings")}>
              <Settings size={16} aria-hidden="true" /><span class="label">Settings</span>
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
                  <IconButton size="sm" label={`Close ${tab().label}`} onClick={() => ws.closeTab(i)}><X size={16} /></IconButton>
                </li>
              )}</Index>
            </ul>
            <button type="button" class="more-row" onClick={() => { setMoreOpen(false); ws.newTab(); }}><SquarePlus size={16} aria-hidden="true" /><span class="label">New tab</span></button>
            <button type="button" class="more-row" aria-expanded={widgetsOpen() ? "true" : "false"} onClick={() => setWidgetsOpen(!widgetsOpen())}><LayoutGrid size={16} aria-hidden="true" /><span class="label">Add widget…</span></button>
            <Show when={widgetsOpen()}>
              <ul class="more-widgets" aria-label="Widgets">
                <For each={ws.widgetKinds()}>{(w) => (
                  <li><button type="button" class="more-row" onClick={() => { setMoreOpen(false); void ws.addWidget(w.kind); }}><span class="label">{w.name}</span></button></li>
                )}</For>
              </ul>
            </Show>
          </section>
          <section class="more-sync" classList={{ error: !!syncReason(), offline: store().offline }} aria-label="Sync">
            <Show when={store().offline} fallback={<RefreshCw size={16} class={store().syncing ? "spin" : ""} aria-hidden="true" />}><CloudOff size={16} aria-hidden="true" /></Show>
            <p>
              <span>{syncLabel() || "Not synced yet"}</span>
              <Show when={syncReason()}><span class="reason">{syncReason()}</span></Show>
            </p>
            <Button size="sm" variant="link" onClick={() => s.refresh()}>Sync now</Button>
          </section>
          <button type="button" class="more-row" onClick={() => { setMoreOpen(false); void confirmSignOut(s); }}><LogOut size={16} aria-hidden="true" /><span class="label">Sign out</span></button>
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
            <Suspense><ShortcutList store={s} onClose={() => setKeysOpen(false)} /></Suspense>
          </Show>
        </DialogContent>
      </Dialog>
      <Show when={tagMenu()} keyed>{(m) => (
        <TagMenu store={s} name={m.name} x={m.x} y={m.y} within={m.within} onClose={() => setTagMenu(null)} onOpen={() => { setTagMenu(null); openTag(m.name); }} />
      )}</Show>
      <Show when={recordMenu()} keyed>{(m) => (
        <RecordMenu store={s} nav={nav} at={m} tabs={tabs} onClose={() => setRecordMenu(null)} onTag={(name) => setTagMenu({ name, x: m.x, y: m.y, within: m.within })} onDay={setDayPick} />
      )}</Show>
      <Show when={dayPick()} keyed>{(pick) => <DayPicker store={s} pick={pick} onClose={() => setDayPick(null)} />}</Show>
    </div>
  );
}

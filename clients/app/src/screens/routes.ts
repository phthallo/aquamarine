import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import { currentRoute } from "../merged_routes";
import { isOwn } from "../extensions/kept_views";
import { isMissingChunk, missingChunk } from "../chunks";
import * as today from "./today";

export const ROUTE_NAMES: Record<string, string> = {
  today: "Today", tasks: "Lists", calendar: "Calendar", routines: "Routines", pages: "Notes", settings: "Settings",
  collections: "Collections", channels: "Channels",
  focus: "Focus", search: "Search", "server-stats": "Server stats", activity: "Activity", workflows: "Workflows and agents"
};

// The route of a tag's summary screen. Tag names may contain "/".
export function tagRoute(name: string) {
  return `tag/${encodeURIComponent(name)}`;
}

export { viewRoute } from "../ext_routes";

// Every screen but Today, the usual start page, loads on first visit,
// keeping it out of the bundle parsed at launch; main.tsx loads the start
// page's screen at once and the usual ones when the app is idle. Until then
// the screen is an empty page of the same size. The loaded screen's element
// takes the placeholder's place, so CSS child selectors on screen roots
// still match.
const LOAD = {
  today: () => Promise.resolve(today),
  calendar: () => import("./calendar"),
  pages: () => import("./pages"),
  search: () => import("./search"),
  collections: () => import("./collections"),
  collectionView: () => import("./collection_view"),
  views: () => import("./views"),
  tag: () => import("./tag"),
  savedView: () => import("../views/generic/screen"),
  routines: () => import("./routines"),
  focus: () => import("./focus"),
  settings: () => import("./settings"),
  serverStats: () => import("./server_stats"),
  activity: () => import("./activity"),
  workflows: () => import("./workflows_screen"),
  extensionView: () => import("../extensions/view"),
  own: () => import("./own_collection"),
  channels: () => import("./channels")
};

// The module behind each top-level route, for preloading.
const ROUTE_MODULES: Record<string, keyof typeof LOAD> = {
  collections: "collections",
  today: "today", calendar: "calendar", pages: "pages", page: "pages", search: "search", tasks: "views", tag: "tag",
  routines: "routines", focus: "focus", settings: "settings", "server-stats": "serverStats", ext: "extensionView",
  view: "savedView", activity: "activity", workflows: "workflows", channels: "channels"
};

export function preloadRoutes(paths: string[]) {
  for (const path of paths) void LOAD[ROUTE_MODULES[currentRoute(path).route.split("/")[0]] ?? "today"]().catch(() => {});
}

export function lazyScreen(load: () => Promise<Screen>): Screen {
  const placeholder = document.createElement("div");
  placeholder.className = "page";
  let inner: Screen | null = null;
  let disposed = false;
  let focusWanted = false;
  const loaded = load();
  loaded.then((screen) => {
    if (disposed) return screen.dispose?.();
    inner = screen;
    // Still laid out under the screen on show (swapScreen).
    if (placeholder.classList.contains("screen-staged")) screen.el.classList.add("screen-staged");
    placeholder.replaceWith(screen.el);
    if (focusWanted) screen.focus?.();
  }, (e) => {
    if (!isMissingChunk(e)) throw e;
    void missingChunk();
  });
  return {
    get el() { return inner?.el ?? placeholder; },
    update: () => inner?.update?.(),
    show: (route) => inner?.show?.(route) ?? false,
    ready: loaded.then((screen) => screen.ready, () => undefined),
    dispose: () => { disposed = true; inner?.dispose?.(); },
    shortcut: (e) => inner?.shortcut?.(e) ?? false,
    commands: () => inner?.commands?.() ?? [],
    focus: () => {
      if (inner) return inner.focus?.() ?? false;
      focusWanted = true;
      return true;
    }
  };
}

type Build = (store: Store, nav: Nav) => Screen;
const SCREENS: Record<string, Build> = {
  collections: (store, nav) => lazyScreen(async () => (await LOAD.collections()).collectionsScreen(store, nav)),
  today: (store, nav) => lazyScreen(async () => (await LOAD.today()).todayScreen(store, nav)),
  calendar: (store, nav) => lazyScreen(async () => (await LOAD.calendar()).calendarScreen(store, nav)),
  pages: (store, nav) => lazyScreen(async () => (await LOAD.pages()).pagesScreen(store, nav)),
  search: (store, nav) => lazyScreen(async () => (await LOAD.search()).searchScreen(store, nav)),
  routines: (store, nav) => lazyScreen(async () => (await LOAD.routines()).routinesScreen(store, nav))
};

// The task lists, the calendar on a day and a new note, as the shell builds
// them from the tab's own state.
export const viewsScreen = (...args: Parameters<typeof import("./views").viewsScreen>) =>
  lazyScreen(async () => (await LOAD.views()).viewsScreen(...args));
export const calendarScreen = (...args: Parameters<typeof import("./calendar").calendarScreen>) =>
  lazyScreen(async () => (await LOAD.calendar()).calendarScreen(...args));
// The editor's chunk loads beside the screen's rather than after it.
export const pageScreen = (...args: Parameters<typeof import("./pages").pageScreen>) => {
  void import("./rich_editor").catch(() => {});
  return lazyScreen(async () => (await LOAD.pages()).pageScreen(...args));
};

// The view of an extension, or the page of a collection made without one.
export const extScreen = (...args: Parameters<typeof import("../extensions/view").extensionViewScreen>) =>
  lazyScreen(async () => (isOwn(args[2].slice(4)) ? (await LOAD.own()).ownCollectionScreen(...args) : (await LOAD.extensionView()).extensionViewScreen(...args)));

// The screen for a plain route: one the shell shows in the main view, or a
// pane embeds as a widget. Routes that need the tab's own state (a filtered
// task list, a new page) are built by the shell. Only in the main view
// (`main`) does a tab of a tag or a collection change the address.
export function screenFor(store: Store, nav: Nav, path: string, main = false): Screen {
  const merged = currentRoute(path);
  if (merged.filter) return viewsScreen(store, nav, merged.route.split("/")[1], { scope: "local", filter: merged.filter });
  path = merged.route;
  const [head, id] = path.split("/");
  if (head === "routines" && id) return lazyScreen(async () => (await LOAD.routines()).routineRunScreen(store, nav, id, path.split("/")[2] === "start"));
  if (head === "focus") return lazyScreen(async () => (await LOAD.focus()).focusScreen(store, nav, id || undefined));
  if (head === "tasks") return id === "view" ? viewsScreen(store, nav, undefined, { saved: path.split("/")[2] }) : viewsScreen(store, nav, id);
  if (head === "settings") return lazyScreen(async () => (await LOAD.settings()).settingsScreen(store, path.slice("settings/".length), nav));
  // `activity/<record type>/<id>` is one record's History.
  if (head === "activity") return lazyScreen(async () => (await LOAD.activity()).activityScreen(store, nav, path.split("/").slice(1)));
  if (head.split("?")[0] === "workflows") return lazyScreen(async () => (await LOAD.workflows()).workflowsScreen(store, nav, path.split("?")[1] ?? ""));
  if (head === "channels") return lazyScreen(async () => (await LOAD.channels()).channelsScreen(store, nav, path));
  if (head === "server-stats") return lazyScreen(async () => (await LOAD.serverStats()).serverStatsScreen(store));
  if (head === "page" && id && id !== "new") return pageScreen(store, nav, id);
  if (head === "pages" && id) return lazyScreen(async () => (await LOAD.pages()).pagesScreen(store, nav, id));
  if (head === "tag" && id) return lazyScreen(async () => (await LOAD.tag()).tagScreen(store, nav, decodeURIComponent(id), { main, saved: path.split("/")[2] === "view" ? path.split("/")[3] : undefined }));
  if (head === "view") return lazyScreen(async () => (id ? (await LOAD.savedView()).savedViewScreen(store, nav, id) : (await LOAD.savedView()).savedViewsScreen(store, nav)));
  if (head === "collections" && id) return lazyScreen(async () => (await LOAD.collectionView()).collectionViewScreen(store, nav, path));
  if (head === "search" && id) return lazyScreen(async () => (await LOAD.search()).searchScreen(store, nav, decodeURIComponent(id)));
  if (head === "ext") return extScreen(store, nav, path, main);
  return (SCREENS[head] || SCREENS.today)(store, nav);
}

import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import { todayScreen } from "./today";
import { calendarScreen } from "./calendar";
import { pagesScreen, pageScreen } from "./pages";
import { searchScreen } from "./search";
import { viewsScreen } from "./views";
import { tagScreen } from "./tag";
import { extensionViewScreen } from "../extensions/view";
import { currentRoute } from "../merged_routes";
import { isMissingChunk, missingChunk } from "../chunks";

export const ROUTE_NAMES: Record<string, string> = {
  today: "Today", tasks: "Lists", calendar: "Calendar", routines: "Routines", pages: "Notes", settings: "Settings",
  focus: "Focus", search: "Search", "server-stats": "Server stats"
};

// Screens off the usual start pages load on first visit, keeping them out of
// the bundle parsed at launch. The loaded screen's element takes the
// placeholder's place, so CSS child selectors on screen roots still match.
function lazyScreen(load: () => Promise<Screen>): Screen {
  const placeholder = document.createElement("div");
  let inner: Screen | null = null;
  let disposed = false;
  load().then((screen) => {
    if (disposed) return screen.dispose?.();
    inner = screen;
    placeholder.replaceWith(screen.el);
  }, (e) => {
    if (!isMissingChunk(e)) throw e;
    void missingChunk();
  });
  return {
    get el() { return inner?.el ?? placeholder; },
    update: () => inner?.update?.(),
    dispose: () => { disposed = true; inner?.dispose?.(); },
    shortcut: (e) => inner?.shortcut?.(e) ?? false
  };
}

const SCREENS: Record<string, (store: Store, nav: Nav) => Screen> = {
  today: todayScreen, calendar: calendarScreen, pages: pagesScreen, search: searchScreen,
  routines: (store, nav) => lazyScreen(async () => (await import("./routines")).routinesScreen(store, nav))
};

// The screen for a plain route: one the shell shows in the main view, or a
// pane embeds as a widget. Routes that need the tab's own state (a filtered
// task list, a new page) are built by the shell.
export function screenFor(store: Store, nav: Nav, path: string): Screen {
  const merged = currentRoute(path);
  if (merged.filter) return viewsScreen(store, nav, merged.route.split("/")[1], { scope: "local", filter: merged.filter });
  path = merged.route;
  const [head, id] = path.split("/");
  if (head === "routines" && id) return lazyScreen(async () => (await import("./routines")).routineRunScreen(store, nav, id, path.split("/")[2] === "start"));
  if (head === "focus") return lazyScreen(async () => (await import("./focus")).focusScreen(store, nav, id || undefined));
  if (head === "tasks") return viewsScreen(store, nav, id);
  if (head === "settings") return lazyScreen(async () => (await import("./settings")).settingsScreen(store, path.slice("settings/".length)));
  if (head === "server-stats") return lazyScreen(async () => (await import("./server_stats")).serverStatsScreen(store));
  if (head === "page" && id && id !== "new") return pageScreen(store, nav, id);
  if (head === "tag" && id) return tagScreen(store, nav, decodeURIComponent(id));
  if (head === "search" && id) return searchScreen(store, nav, decodeURIComponent(id));
  if (head === "ext") return extensionViewScreen(store, nav, path);
  return (SCREENS[head] || todayScreen)(store, nav);
}

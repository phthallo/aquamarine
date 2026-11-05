import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import { todayScreen } from "./today";
import { inboxScreen } from "./inbox";
import { calendarScreen } from "./calendar";
import { routinesScreen, routineRunScreen } from "./routines";
import { pagesScreen, pageScreen } from "./pages";
import { projectsScreen } from "./projects";
import { settingsScreen } from "./settings";
import { focusScreen } from "./focus";
import { notificationsScreen } from "./notifications";
import { searchScreen } from "./search";
import { reportScreen } from "./report";
import { viewsScreen } from "./views";
import { tagScreen } from "./tag";
import { extensionViewScreen } from "../extensions/view";

export const ROUTE_NAMES: Record<string, string> = {
  today: "Today", inbox: "Inbox", tasks: "Tasks", calendar: "Calendar", projects: "Projects", routines: "Routines", pages: "Pages", settings: "Settings",
  focus: "Focus", notifications: "Notifications", search: "Search", report: "Report"
};

const SCREENS: Record<string, (store: Store, nav: Nav) => Screen> = {
  today: todayScreen, inbox: inboxScreen, calendar: calendarScreen, projects: projectsScreen, routines: routinesScreen, pages: pagesScreen, settings: (store) => settingsScreen(store),
  notifications: notificationsScreen, search: searchScreen, report: reportScreen
};

// The screen for a plain route: one the shell shows in the main view, or a
// pane embeds as a widget. Routes that need the tab's own state (a filtered
// task list, a new page) are built by the shell.
export function screenFor(store: Store, nav: Nav, path: string): Screen {
  const [head, id] = path.split("/");
  if (head === "routines" && id) return routineRunScreen(store, nav, id);
  if (head === "focus") return focusScreen(store, nav, id || undefined);
  if (head === "tasks") return viewsScreen(store, nav, id);
  if (head === "settings") return settingsScreen(store, id);
  if (head === "page" && id && id !== "new") return pageScreen(store, nav, id);
  if (head === "tag" && id) return tagScreen(store, nav, decodeURIComponent(id));
  if (head === "search" && id) return searchScreen(store, nav, decodeURIComponent(id));
  if (head === "ext") return extensionViewScreen(store, nav, path);
  return (SCREENS[head] || todayScreen)(store, nav);
}

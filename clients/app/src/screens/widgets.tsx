import { Show, Suspense, type Component, type JSX } from "solid-js";
import { lazy } from "../lazy";
import { Portal } from "solid-js/web";
import type { Store } from "../store";
import type { Nav } from "./shell";
import { leaves, normalizeLayout, type Widget } from "../layout";
import { noteTitle } from "../format";
import { ArrowUpRight, Ellipsis } from "lucide-solid";
import { focusName, settingsAnchor } from "~/ui/bar_title";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { IconButton } from "~/ui/icon-button";
import type { TileSize } from "~/ui/responsive";

// The widgets load when a pane first shows one, which keeps them out of the
// startup scripts.
const paneWidgets = () => import("./pane_widgets");
const TocWidget = lazy(() => paneWidgets().then((m) => ({ default: m.TocWidget })));
const LinksWidget = lazy(() => paneWidgets().then((m) => ({ default: m.LinksWidget })));
const TagsWidget = lazy(() => paneWidgets().then((m) => ({ default: m.TagsWidget })));
const CalendarWidget = lazy(() => paneWidgets().then((m) => ({ default: m.CalendarWidget })));
const WeekWidget = lazy(() => paneWidgets().then((m) => ({ default: m.WeekWidget })));
const WeekReportWidget = lazy(() => paneWidgets().then((m) => ({ default: m.WeekReportWidget })));
const RoutineWidget = lazy(() => paneWidgets().then((m) => ({ default: m.RoutineWidget })));
const CountsWidget = lazy(() => paneWidgets().then((m) => ({ default: m.CountsWidget })));
const ProjectsWidget = lazy(() => paneWidgets().then((m) => ({ default: m.ProjectsWidget })));
const RecentWidget = lazy(() => paneWidgets().then((m) => ({ default: m.RecentWidget })));
const taskList = () => import("./task_list_widget");
const savedView = () => import("../views/generic/screen");
const activityWidgets = () => import("./activity_widgets");
const workingNow = () => import("./working_now");
const aiChat = () => import("./ai_chat_widget");
const screenWidget = () => import("./screen_widget");
const recordWidgets = () => import("./record_widgets");
const TasksWidget = lazy(() => taskList().then((m) => ({ default: m.TasksWidget })));
const SavedViewWidget = lazy(() => savedView().then((m) => ({ default: m.SavedViewWidget })));
const ActivityWidget = lazy(() => activityWidgets().then((m) => ({ default: m.ActivityWidget })));
const NeedsWidget = lazy(() => activityWidgets().then((m) => ({ default: m.NeedsWidget })));
const WorkingWidget = lazy(() => workingNow().then((m) => ({ default: m.WorkingWidget })));
const AiChatWidget = lazy(() => aiChat().then((m) => ({ default: m.AiChatWidget })));
const NoteWidget = lazy(() => screenWidget().then((m) => ({ default: m.NoteWidget })));
const TaskWidget = lazy(() => recordWidgets().then((m) => ({ default: m.TaskWidget })));

// The file of each widget that is not in pane_widgets.
const OWN_FILE: Record<string, () => Promise<unknown>> = {
  tasks: taskList, "saved-view": savedView, activity: activityWidgets, needs: activityWidgets,
  working: workingNow, "ai-chat": aiChat, note: screenWidget, task: recordWidgets
};

// Fetches the widgets ahead of a pick, so that the new pane is not empty
// while they load. A failure is left for the pane to report.
export function preloadWidgets() {
  paneWidgets().catch(() => {});
}

// Fetches the widgets that docked panes show at the start. A device opening
// the account for the first time learns of its panes only as they are drawn,
// so it fetches the common ones anyway.
export function preloadSavedPanes(store: Store) {
  if (!store.me) return void (store.signedIn && preloadWidgets());
  for (const n of leaves(normalizeLayout(store.preferences.layout))) {
    const kind = n.type === "leaf" && n.widgets[n.active]?.kind;
    if (kind && widgetByKind(kind)) (OWN_FILE[kind] ?? paneWidgets)().catch(() => {});
  }
}

// Asks which page, task or routine a widget shows. Resolves with the
// config fields to save, or null. `title` stands for "Pin a note".
export async function pickRecord(store: Store, needs: "page" | "task" | "routine", title?: string): Promise<Partial<Widget> | null> {
  return (await paneWidgets()).pickRecord(store, needs, title);
}

// What the active tab shows, for widgets that follow the open note.
export interface View {
  route: string;
  pageId: string | null;
}

export interface WidgetTools {
  save(): void;
}

export interface WidgetProps {
  store: Store;
  nav: Nav;
  config: Widget;
  view: () => View;
  tools: WidgetTools;
  // The size class of the pane the widget sits in.
  size: () => TileSize;
  // The pane's header, for the widget's own controls.
  head: () => HTMLElement | undefined;
}

export interface WidgetDef {
  kind: string;
  name: string;
  // The widget's Lucide icon as SVG path data (ISC licence).
  icon: string;
  // A record the person picks when adding the widget.
  needs?: "page" | "task" | "routine";
  // Offered only while the AI is on.
  ai?: true;
  component: Component<WidgetProps> & { preload?: () => Promise<unknown> };
}

// Widgets for the panes around the main view. Each takes the store, the
// shell's nav, the widget's saved config and `view`, a function returning
// what the active tab shows.
export const WIDGETS: WidgetDef[] = [
  { kind: "toc", name: "Table of contents", icon: "M3 12h.01M3 18h.01M3 6h.01M8 12h13M8 18h13M8 6h13", component: TocWidget },
  { kind: "links", name: "Links", icon: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71", component: LinksWidget },
  { kind: "tags", name: "Tags", icon: "M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42zM7.5 7.5h.01", component: TagsWidget },
  { kind: "calendar", name: "Calendar", icon: "M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z", component: CalendarWidget },
  { kind: "week", name: "This week", icon: "M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01", component: WeekWidget },
  { kind: "week-report", name: "Week report", icon: "M3 3v16a2 2 0 0 0 2 2h16M18 17V9M13 17V5M8 17v-3", component: WeekReportWidget },
  { kind: "tasks", name: "Task list", icon: "M3 17l2 2 4-4M3 7l2 2 4-4M13 6h8M13 12h8M13 18h8", component: TasksWidget },
  { kind: "note", name: "Note", icon: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7zM14 2v4a2 2 0 0 0 2 2h4M10 9H8M16 13H8M16 17H8", needs: "page", component: NoteWidget },
  { kind: "task", name: "Task", icon: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0zM9 12l2 2 4-4", needs: "task", component: TaskWidget },
  { kind: "routine", name: "Routine", icon: "M17 2l4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3", needs: "routine", component: RoutineWidget },
  { kind: "counts", name: "Counts", icon: "M4 9h16M4 15h16M10 3L8 21M16 3l-2 18", component: CountsWidget },
  { kind: "recent", name: "Recent notes", icon: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5M12 7v5l4 2", component: RecentWidget },
  { kind: "projects", name: "Projects", icon: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z", component: ProjectsWidget },
  { kind: "saved-view", name: "Saved view", icon: "M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z", component: SavedViewWidget },
  { kind: "activity", name: "Activity", icon: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5M12 7v5l4 2", component: ActivityWidget },
  { kind: "needs", name: "Needs you", icon: "M22 12h-6l-2 3h-4l-2-3H2M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z", component: NeedsWidget },
  { kind: "working", name: "Working now", icon: "M21 12a9 9 0 1 1-6.22-8.56", component: WorkingWidget },
  { kind: "ai-chat", name: "AI chat", icon: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z", ai: true, component: AiChatWidget }
];

export function widgetByKind(kind: string) {
  return WIDGETS.find((w) => w.kind === kind) || null;
}

export function WidgetIcon(props: { def: WidgetDef }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={props.def.icon} /></svg>;
}

// The title shown in a widget's header: the record's name where one is picked.
export function widgetTitle(store: Store, widget: Widget) {
  const def = widgetByKind(widget.kind);
  if (!def) return widget.kind;
  if (def.needs === "page") { const page = store.pages.get(store.serverId(widget.page_id!)); return page?.title ? noteTitle(page) : def.name; }
  if (def.needs === "routine") return store.routines.get(widget.routine_id!)?.name || def.name;
  if (widget.kind === "saved-view" && widget.view_id) return (store.preferences.saved_views as Record<string, { name?: string }> | undefined)?.[widget.view_id]?.name || "Saved view";
  return def.name;
}

// The one way out of a widget to the screen it summarises: an icon in the
// pane's header.
export function OpenButton(props: { head: () => HTMLElement | undefined; label: string; onOpen: () => void }) {
  return (
    <Show when={props.head()}>{(el) => (
      <Portal mount={el()}>
        <IconButton label={props.label} title={props.label} onClick={props.onOpen}><ArrowUpRight size={16} /></IconButton>
      </Portal>
    )}</Show>
  );
}

// A widget's view settings: one ⋯ button in the pane's header, with the
// settings of the screen the widget comes from. The items draw only while
// the menu is open, so they can come from the screen's lazy chunk.
export function WidgetMenu(props: { head: () => HTMLElement | undefined; label?: string; children: JSX.Element }) {
  return (
    <Show when={props.head()}>{(el) => (
      <Portal mount={el()}>
        <DropdownMenu getAnchorRect={settingsAnchor}>
          <DropdownMenuTrigger as={IconButton} class="widget-settings" label={props.label ?? "View settings"}><Ellipsis size={16} aria-hidden="true" /></DropdownMenuTrigger>
          <DropdownMenuContent class="widget-settings-menu" onCloseAutoFocus={focusName}><Suspense>{props.children}</Suspense></DropdownMenuContent>
        </DropdownMenu>
      </Portal>
    )}</Show>
  );
}

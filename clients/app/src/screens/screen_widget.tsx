import { createEffect, createSignal, on, onCleanup } from "solid-js";
import { Dynamic } from "solid-js/web";
import { useStore } from "../solid";
import { currentRoute } from "../merged_routes";
import type { NotesView } from "../notes_view";
import type { TaskOwner } from "../views/task_filters";
import { lazyScreen, screenFor, tagRoute, viewsScreen } from "./routes";
import { widgetByKind, type WidgetDef, type WidgetProps } from "./widgets";

// A whole screen (Today, Projects, a routine...) in a pane, so anything the
// sidebar opens as a tab can also sit beside the main view or stack as a
// tab in another pane. The calendar, Lists and Notes keep their view
// settings in the pane's config, apart from their screens'.
function ScreenWidget(props: WidgetProps) {
  const route = props.config.route || "today";
  const [head, id] = route.split("/");
  if (head === "calendar" && !id) {
    // The calendar screen's week, where the Calendar widget starts on its month.
    props.config.calendar ??= { mode: "week" };
    return <Dynamic component={widgetByKind("calendar")!.component} {...props} />;
  }
  if (head === "tasks" && !currentRoute(route).filter) return <ListsScreen {...props} picked={id === "view" ? undefined : id} />;
  if (head === "pages") return <NotesScreen {...props} folder={id} />;
  if (head === "tag" && id) return <TagScreen {...props} name={decodeURIComponent(id)} />;
  if (head === "ext") return <CollectionScreen {...props} route={route} />;
  return <RouteScreen {...props} route={route} />;
}

function CollectionScreen(props: WidgetProps & { route: string }) {
  const config = props.config;
  const onSaved = (id: string | null) => { if (id) config.view_id = id; else delete config.view_id; props.tools.save(); };
  const screen = lazyScreen(async () => (await import("../extensions/view")).extensionViewScreen(props.store, props.nav, props.route, false, { saved: config.view_id, onSaved }));
  return <Mounted {...props} screen={screen} />;
}

function TagScreen(props: WidgetProps & { name: string }) {
  const onRename = (name: string) => { props.config.route = tagRoute(name); props.tools.save(); };
  const screen = lazyScreen(async () => (await import("./tag")).tagScreen(props.store, props.nav, props.name, { onRename }));
  return <Mounted {...props} screen={screen} />;
}

function ListsScreen(props: WidgetProps & { picked: string | undefined }) {
  const config = props.config;
  const [owner, setOwner] = createSignal<TaskOwner | undefined>(config.owner);
  const save = () => props.tools.save();
  const screen = viewsScreen(props.store, props.nav, config.view ?? props.picked, {
    scope: "local",
    filter: config.filter,
    onFilter: (filter) => { config.filter = filter; save(); },
    saved: config.view_id,
    onSaved: (id) => { if (id) config.view_id = id; else delete config.view_id; save(); },
    onView: (view) => { config.view = view; save(); },
    get owner() { return owner(); },
    onOwner: (next) => { setOwner(next); config.owner = next; save(); }
  });
  return <Mounted {...props} screen={screen} />;
}

function NotesScreen(props: WidgetProps & { folder: string | undefined }) {
  const [view, setView] = createSignal(props.config.notes_view);
  const pane = { view, head: props.head, setView: (next: NotesView) => { setView(next); props.config.notes_view = next; props.tools.save(); } };
  const screen = lazyScreen(async () => (await import("./pages")).pagesScreen(props.store, props.nav, props.folder, pane));
  return <Mounted {...props} screen={screen} />;
}

// A note or canvas in a pane: the same screen its tab shows, so the page
// view decides how a page of each kind opens and edits.
export function NoteWidget(props: WidgetProps) {
  return <RouteScreen {...props} route={`page/${props.config.page_id}`} />;
}

function RouteScreen(props: WidgetProps & { route: string }) {
  return <Mounted {...props} screen={screenFor(props.store, props.nav, props.route)} />;
}

function Mounted(props: WidgetProps & { screen: ReturnType<typeof screenFor> }) {
  const store = useStore(props.store);
  const screen = props.screen;
  createEffect(on(store, () => screen.update?.(), { defer: true }));
  onCleanup(() => screen.dispose?.());
  return <div class="widget-body screen">{screen.el}</div>;
}

// Lucide "layout-template".
export const SCREEN_WIDGET: WidgetDef = {
  kind: "screen",
  name: "Screen",
  icon: "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 14a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM16 12h3a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2z",
  component: ScreenWidget
};

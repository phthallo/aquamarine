import { createEffect, on, onCleanup } from "solid-js";
import { useStore } from "../solid";
import { screenFor } from "./routes";
import type { WidgetDef, WidgetProps } from "./widgets";

// A whole screen (Today, Projects, a routine...) in a pane, so anything the
// sidebar opens as a tab can also sit beside the main view or stack as a
// tab in another pane.
function ScreenWidget(props: WidgetProps) {
  return <RouteScreen {...props} route={props.config.route || "today"} />;
}

// A note or canvas in a pane: the same screen its tab shows, so the page
// view decides how a page of each kind opens and edits.
export function NoteWidget(props: WidgetProps) {
  return <RouteScreen {...props} route={`page/${props.config.page_id}`} />;
}

function RouteScreen(props: WidgetProps & { route: string }) {
  const store = useStore(props.store);
  const screen = screenFor(props.store, props.nav, props.route);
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

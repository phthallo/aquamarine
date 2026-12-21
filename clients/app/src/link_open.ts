// Opening what a link stands for, and opening a note's graph. Kept apart
// from the graph widget so the note footer can do both without loading it.
import type { Store } from "./store";
import type { GraphNode } from "./link_graph";
import type { Nav } from "./screens/shell";
import { openRecord } from "./screens/open_reference";
import { tagRoute } from "./screens/routes";

// A note screen's nav has no tabs; a new-tab click opens the note there.
export type GraphNav = Pick<Nav, "page" | "newPage" | "go"> & Partial<Pick<Nav, "openTab" | "widget">>;

// Opens a note, a new note for a missing one, a tag's notes, or the task,
// event or record.
export function openNode(store: Store, nav: GraphNav, node: GraphNode, newTab: boolean) {
  if (node.kind === "note") return newTab && nav.openTab ? nav.openTab(`page/${node.id}`) : nav.page(node.id);
  if (node.kind === "missing") return nav.newPage(node.label);
  if (node.kind === "tag") return nav.go(tagRoute(node.id.slice("tag:".length)));
  const slash = node.id.indexOf("/");
  openRecord(store, nav, node.id.slice(0, slash), node.id.slice(slash + 1), node.label);
}

// Below this the graph opens as a sheet from the bottom.
export const PHONE = "(max-width: 599.98px)";

// The graph of note `pageId`: the Links widget, opened or brought forward,
// where the workspace has panes; a bottom sheet on a phone, or a dialog
// where there are no panes.
export function showGraph(store: Store, nav: GraphNav, pageId: string): Promise<void> {
  if (nav.widget && !window.matchMedia?.(PHONE).matches) {
    nav.widget("links");
    return Promise.resolve();
  }
  return import("./screens/link_graph_widget").then((m) => m.openGraph(store, nav, pageId));
}

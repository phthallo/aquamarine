import { Show, type JSX } from "solid-js";
import { Puzzle } from "lucide-solid";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "~/ui/context-menu";
import type { FrameMenuItem } from "./frame_host";

// The extension behind a widget kind (ext:<id>:<kind>) or a route (ext/<id>/…).
export function extensionOf(kindOrRoute: string | null | undefined) {
  const match = /^ext[:/]([^:/]+)[:/]/.exec(kindOrRoute || "");
  return match ? match[1] : null;
}

// The items an extension view gave for the record its frame now stands
// for, set just before the app's menu opens on the frame.
export const frameRecordMenus = new WeakMap<HTMLElement, { items: FrameMenuItem[]; pick(index: number): void }>();

export function extensionSettingsRoute(extensionId: string) {
  return `settings/extensions/${encodeURIComponent(extensionId)}`;
}

// A right-click menu leading to the extension's settings, around something
// an extension added. Anything else renders as is.
export function ExtensionMenu(props: { extensionId: string | null; go(path: string): void; children: JSX.Element }) {
  return (
    <Show when={props.extensionId} fallback={props.children}>{(id) => (
      <ContextMenu>
        <ContextMenuTrigger as="div" class="menu-scope">{props.children}</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onSelect={() => props.go(extensionSettingsRoute(id()))}><Puzzle size={14} />Extension settings</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    )}</Show>
  );
}

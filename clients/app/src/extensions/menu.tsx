import { Show, type JSX } from "solid-js";
import { Puzzle } from "lucide-solid";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "~/ui/context-menu";

// The extension behind a widget kind (ext:<id>:<kind>) or a route (ext/<id>/…).
export function extensionOf(kindOrRoute: string | null | undefined) {
  const match = /^ext[:/]([^:/]+)[:/]/.exec(kindOrRoute || "");
  return match ? match[1] : null;
}

export function extensionSettingsRoute(extensionId: string) {
  return `settings/integrations/${encodeURIComponent(extensionId)}`;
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

import { Show, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "~/ui/context-menu";
import { extensionSettings } from "../actions/extension";
import { isOwn } from "./kept_views";
import type { FrameMenuItem } from "./frame_host";

export { extensionSettingsRoute } from "../actions/extension";

// The extension behind a widget kind (ext:<id>:<kind>) or a route (ext/<id>/…).
// An own collection has none.
export function extensionOf(kindOrRoute: string | null | undefined) {
  const match = /^ext[:/]([^:/]+)[:/]/.exec(kindOrRoute || "");
  return match && !isOwn(match[1]) ? match[1] : null;
}

// The items an extension view gave for the record its frame now stands
// for, set just before the app's menu opens on the frame.
export const frameRecordMenus = new WeakMap<HTMLElement, { items: FrameMenuItem[]; pick(index: number): void }>();

export function ExtensionSettingsItem(props: { extensionId: string; go(path: string): void }) {
  const action = () => extensionSettings(props.extensionId, props.go);
  return <ContextMenuItem onSelect={() => action().run()}><Dynamic component={action().glyph} size={16} />{action().label}</ContextMenuItem>;
}

// A right-click menu leading to the extension's settings, around something
// an extension added. Anything else renders as is.
export function ExtensionMenu(props: { extensionId: string | null; go(path: string): void; children: JSX.Element }) {
  return (
    <Show when={props.extensionId} fallback={props.children}>{(id) => (
      <ContextMenu>
        <ContextMenuTrigger as="div" class="menu-scope">{props.children}</ContextMenuTrigger>
        <ContextMenuContent>
          <ExtensionSettingsItem extensionId={id()} go={props.go} />
        </ContextMenuContent>
      </ContextMenu>
    )}</Show>
  );
}

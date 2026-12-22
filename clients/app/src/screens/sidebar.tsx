import { createSignal, For, Show, onCleanup, type JSX } from "solid-js";
import { ArrowDown, ArrowUp, Eye, EyeOff, GripVertical, PanelTop, Plus } from "lucide-solid";
import { Glyph, type Icon } from "./palette";
import type { Store } from "../store";
import { useStore } from "../solid";
import { draggable, dropTarget, markAt, type Payload } from "../dnd";
import { nextTask } from "../next_task";
import { ExtensionSettingsItem } from "../extensions/menu";
import { attempt } from "../notify";
import { einkOn } from "../eink";
import { moveTask, routeDestination } from "../task_drop";
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger
} from "~/ui/context-menu";
import { Switch, SwitchControl, SwitchLabel, SwitchThumb } from "~/ui/switch";
import { IconButton } from "~/ui/icon-button";
import { tip } from "~/ui/tip";
import { canonicalExtRoute, sameExtView } from "../ext_routes";

export interface NavItem {
  route: string;
  label: string;
  icon: string | Icon;
  // Set when an extension added the item.
  extensionId?: string;
  // Left out of the sidebar until the person shows it.
  optional?: boolean;
  // What waits there in words, such as what needs the person on Today: a dot
  // shows, and the words are in the tooltip and the link's name. Empty shows
  // nothing.
  waiting?: () => string;
}

// Widths are of the whole sidebar: the rail plus the Notes panel beside it.
export const RAIL_WIDTH = 56;
const WIDTH_DEFAULT = RAIL_WIDTH + 228;
// The panel's note actions (New note with its label, its menu and New folder)
// need a 180px panel.
const WIDTH_MIN = RAIL_WIDTH + 180;
// On a touch screen or in the e-ink look those buttons are 44px or wider,
// whatever width another device saved.
const TOUCH_WIDTH = RAIL_WIDTH + 256;
const touch = () => einkOn() || (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches);
const widthMin = () => (touch() ? TOUCH_WIDTH : WIDTH_MIN);
const widthDefault = () => (touch() ? TOUCH_WIDTH : WIDTH_DEFAULT);
const WIDTH_MAX = 520;
// Dragged narrower than this, the Notes panel closes and the rail stays.
const COLLAPSE_BELOW = RAIL_WIDTH + 100;

// The member's `sidebar` preference, so the layout follows them to every device.
interface Saved { order?: string[]; hidden?: string[]; shown?: string[]; width?: number | undefined }
const COLLAPSED = "aquamarine.sidebar-collapsed";

function saved(store: Store): Saved {
  const value = store.preferences.sidebar;
  return value && typeof value === "object" && !Array.isArray(value) ? value as Saved : {};
}

// Saved extension routes may be in the old long form (ext/people/people),
// and Agents may be saved from when it had its own entry.
function list(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v) => typeof v === "string").map((r) => (r.startsWith("ext/") ? canonicalExtRoute(r) : r === "agents" ? "workflows" : r)))];
}

function save(store: Store, change: Saved) {
  attempt(() => store.updatePreferences({ sidebar: { ...saved(store), ...change } }));
}

// The sidebar's links, in the order the person set, without the ones they
// hid. While `editing`, every item shows with a drag handle and a switch
// that shows or hides it.
export function SidebarNav(props: {
  store: Store;
  items: NavItem[];
  route: string;
  go(path: string): void;
  openTab(path: string): void;
  editing?: boolean;
  // Icons only: the label shows as a tooltip.
  collapsed?: boolean;
  // Optional links shown on this device whatever the saved preference says.
  alsoShown?: string[] | undefined;
}) {
  const store = useStore(props.store);
  const order = () => list(saved(store()).order);
  const hidden = () => list(saved(store()).hidden);
  const shown = () => [...list(saved(store()).shown), ...(props.alsoShown ?? [])];

  // Items not in the saved order (new ones, or from a new extension) go after
  // the ordered ones, in their default order.
  const sorted = () => {
    const rank = new Map(order().map((r, i) => [r, i]));
    return props.items
      .map((item, i) => ({ item, i }))
      .sort((a, b) => (rank.get(a.item.route) ?? order().length + a.i) - (rank.get(b.item.route) ?? order().length + b.i))
      .map(({ item }) => item);
  };
  const isHidden = (item: NavItem) => (item.optional ? !shown().includes(item.route) : hidden().includes(item.route));
  const visible = () => sorted().filter((item) => !isHidden(item));
  const hiddenItems = () => sorted().filter(isHidden);
  // Extension tabs sit in their own section and only reorder among themselves.
  const fromExtension = (item: NavItem) => !!item.extensionId;
  // The rows on screen: hidden ones too while editing.
  const listed = () => (props.editing ? sorted() : visible());
  const beside = (item: NavItem) => listed().filter((other) => fromExtension(other) === fromExtension(item));
  const builtinRows = () => listed().filter((item) => !fromExtension(item));
  const extensionRows = () => listed().filter(fromExtension);

  function setVisible(item: NavItem, on: boolean) {
    const key = item.optional ? "shown" : "hidden";
    const rest = (item.optional ? list(saved(store()).shown) : hidden()).filter((r) => r !== item.route);
    save(props.store, { [key]: on === !!item.optional ? [...rest, item.route] : rest });
  }

  // Moves `route` to just before `before` (or to the end), counting hidden
  // items too so they come back where they were.
  function move(route: string, before: string | null) {
    const routes = sorted().map((item) => item.route).filter((r) => r !== route);
    const at = before ? routes.indexOf(before) : routes.length;
    routes.splice(at < 0 ? routes.length : at, 0, route);
    save(props.store, { order: routes });
  }
  function shift(item: NavItem, by: -1 | 1) {
    const list = beside(item).map((i) => i.route);
    const i = list.indexOf(item.route);
    const j = i + by;
    if (i < 0 || j < 0 || j >= list.length) return;
    // Past the neighbour when moving down, before it when moving up.
    move(item.route, by === 1 ? (list[j + 1] ?? null) : list[j]);
  }

  // ext/goals/time is Goals' Time view, not a path in Goals.
  const active = (route: string) => (props.route === route || (route.startsWith("ext/") ? props.route.startsWith("ext/") && sameExtView(props.route, route) : props.route.startsWith(`${route}/`)) ? "page" : undefined);
  const isItem = (payload: Payload): payload is Extract<Payload, { type: "route" }> =>
    payload.type === "route" && props.items.some((item) => item.route === payload.route);
  const sameSection = (payload: Extract<Payload, { type: "route" }>, item: NavItem) =>
    props.items.some((other) => other.route === payload.route && fromExtension(other) === fromExtension(item));

  function target(el: HTMLElement, item: NavItem) {
    const below = (e: MouseEvent) => {
      const rect = el.getBoundingClientRect();
      return e.clientY > rect.top + rect.height / 2;
    };
    const clear = () => { el.classList.remove("drop-into"); markAt([el], null); };
    // A task dropped on Unscheduled or Today moves there.
    const takesTask = (payload: Payload) => payload.type === "task" && routeDestination(item.route, props.store) !== null;
    const off = dropTarget(el, {
      accepts: (payload) => takesTask(payload) || (isItem(payload) && payload.route !== item.route && sameSection(payload, item)),
      over: (payload, e) => {
        if (takesTask(payload)) el.classList.add("drop-into");
        else markAt([el], below(e) ? 1 : 0);
      },
      leave: clear,
      drop: (payload, e) => {
        if (payload.type === "task") {
          const to = routeDestination(item.route, props.store);
          if (payload.task_id && to) attempt(() => moveTask(props.store, payload.task_id!, to));
          return;
        }
        if (!isItem(payload) || !sameSection(payload, item)) return;
        const list = beside(item).map((i) => i.route);
        const at = list.indexOf(item.route);
        move(payload.route, below(e) ? (list[at + 1] ?? null) : item.route);
      }
    });
    onCleanup(off);
  }

  const row = (item: NavItem) => {
    const section = () => beside(item);
    const waiting = () => item.waiting?.() ?? "";
    const named = () => (waiting() ? `${item.label}, ${waiting()}` : undefined);
    return (
      <ContextMenu>
        <ContextMenuTrigger
          as="a"
          href={`#/${item.route}`}
          aria-current={active(item.route)}
          aria-label={named()}
          ref={(el: HTMLElement) => {
            target(el, item);
            // In the icon column the name shows only here; .label names the link.
            tip(el, () => (props.collapsed ? named() ?? item.label : waiting()), "right");
          }}
          {...draggable({ type: "route", route: item.route }, item.label)}
        >
          <Glyph of={item.icon} /><span class="label">{item.label}</span>
          <Show when={waiting()}><span class="presence-dot" aria-hidden="true" /></Show>
        </ContextMenuTrigger>
        <ContextMenuContent sheet={item.label}>
          <ContextMenuItem onSelect={() => props.openTab(item.route)}><PanelTop size={14} />Open in new tab</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem disabled={section()[0] === item} onSelect={() => shift(item, -1)}><ArrowUp size={14} />Move up</ContextMenuItem>
          <ContextMenuItem disabled={section()[section().length - 1] === item} onSelect={() => shift(item, 1)}><ArrowDown size={14} />Move down</ContextMenuItem>
          <ContextMenuItem disabled={visible().length === 1} onSelect={() => setVisible(item, false)}><EyeOff size={14} />Hide</ContextMenuItem>
          <Show when={hiddenItems().length}>
            <ContextMenuSub overlap gutter={4}>
              <ContextMenuSubTrigger><Eye size={14} />Show hidden</ContextMenuSubTrigger>
              <ContextMenuSubContent>
                <For each={hiddenItems()}>{(h) => (
                  <ContextMenuItem onSelect={() => setVisible(h, true)}>{h.label}</ContextMenuItem>
                )}</For>
              </ContextMenuSubContent>
            </ContextMenuSub>
          </Show>
          <Show when={item.extensionId}>{(id) => (
            <>
              <ContextMenuSeparator />
              <ExtensionSettingsItem extensionId={id()} go={props.go} />
            </>
          )}</Show>
        </ContextMenuContent>
      </ContextMenu>
    );
  };

  const editRow = (item: NavItem) => {
    const on = () => !isHidden(item);
    return (
      <div class="nav-edit" ref={(el) => target(el, item)}>
        <IconButton
          class="nav-handle"
          label={`Move ${item.label}`}
          title="Drag, or use the up and down arrow keys"
          {...draggable({ type: "route", route: item.route }, item.label)}
          onKeyDown={(e) => {
            const by = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
            if (!by) return;
            e.preventDefault();
            const handle = e.currentTarget;
            shift(item, by);
            // The list re-sorts by moving this row, which drops its focus.
            nextTask(() => handle.focus());
          }}
        ><GripVertical size={16} /></IconButton>
        <Glyph of={item.icon} />
        <Switch class="nav-show" checked={on()} disabled={on() && visible().length === 1} onChange={(next) => setVisible(item, next)}>
          <SwitchLabel>{item.label}</SwitchLabel>
          <SwitchControl size="sm"><SwitchThumb /></SwitchControl>
        </Switch>
      </div>
    );
  };
  const rows = (item: NavItem) => <Show when={props.editing} fallback={row(item)}>{editRow(item)}</Show>;
  // Only managers can install, so members get no entry that leads nowhere.
  const canAdd = () => store().manager && !props.editing;
  return (
    <>
      <nav classList={{ editing: props.editing }}><For each={builtinRows()}>{rows}</For></nav>
      <Show when={extensionRows().length || canAdd()}>
        <div class="tree-head" id="side-extensions">Extensions</div>
        <nav classList={{ editing: props.editing }} aria-labelledby="side-extensions">
          <For each={extensionRows()}>{rows}</For>
          <Show when={canAdd()}>
            <a class="nav-add" href="#/settings/extensions" ref={(el) => tip(el, () => (props.collapsed ? "Add extensions" : ""), "right")}>
              <Glyph of={Plus} /><span class="label">Add extensions</span>
            </a>
          </Show>
        </nav>
      </Show>
    </>
  );
}

// The sidebar's width, as the `--sidebar` the app grid reads. A drag is
// saved once, on release. Past COLLAPSE_BELOW it snaps to the icon rail, and
// the last full width is kept for when it is dragged open again.
// Collapsed is kept per device, and the drag and the toggle share it; the
// width follows the member. `hidden`: the panel is closed for now (the e-ink
// Notes gallery), without changing what is saved.
export function sidebarWidth(store: Store, hidden: () => boolean = () => false) {
  const live = useStore(store);
  const [dragged, setDragged] = createSignal<number | null>(null);
  const [closed, setClosed] = createSignal((() => { try { return localStorage.getItem(COLLAPSED) === "1"; } catch { return false; } })());
  const keep = (value: boolean) => {
    setClosed(value);
    try { localStorage.setItem(COLLAPSED, value ? "1" : "0"); } catch { /* storage unavailable */ }
  };
  const full = () => {
    const px = Number(saved(live()).width);
    return px >= WIDTH_MIN && px <= WIDTH_MAX ? Math.max(px, widthMin()) : widthDefault();
  };
  const collapsed = () => {
    const px = dragged();
    return px === null ? closed() : px === RAIL_WIDTH;
  };
  const width = () => (collapsed() || hidden() ? RAIL_WIDTH : dragged() ?? full());
  const set = (px: number, done: boolean) => {
    const rail = px < COLLAPSE_BELOW;
    const next = rail ? RAIL_WIDTH : Math.round(Math.min(WIDTH_MAX, Math.max(widthMin(), px)));
    if (!done) return setDragged(next);
    setDragged(null);
    keep(rail);
    if (!rail) save(store, { width: next === widthDefault() ? undefined : next });
  };
  return { width, collapsed, set, toggle: () => keep(!collapsed()) };
}

// A handle on the sidebar's right edge. Double-click goes back to the default.
export function SidebarResizer(props: { width: number; set(px: number, save: boolean): void }): JSX.Element {
  function down(e: PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    const start = { x: e.clientX, width: props.width };
    el.setPointerCapture(e.pointerId);
    document.documentElement.classList.add("resizing-sidebar");
    const move = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) props.set(start.width + ev.clientX - start.x, false); };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      props.set(start.width + ev.clientX - start.x, true);
      document.documentElement.classList.remove("resizing-sidebar");
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }
  return (
    <div
      class="side-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuenow={props.width}
      aria-valuemin={RAIL_WIDTH}
      aria-valuemax={WIDTH_MAX}
      tabIndex={0}
      onPointerDown={down}
      onDblClick={() => props.set(widthDefault(), true)}
      onKeyDown={(e) => {
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        e.preventDefault();
        const right = e.key === "ArrowRight";
        // One step past the narrowest width collapses to the rail, and one step out of the rail opens it.
        if (!right && props.width <= widthMin()) return props.set(RAIL_WIDTH, true);
        if (right && props.width === RAIL_WIDTH) return props.set(widthMin(), true);
        props.set(props.width + (right ? 16 : -16), true);
      }}
    />
  );
}

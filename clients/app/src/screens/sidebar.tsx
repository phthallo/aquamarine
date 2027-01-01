import { createMemo, createSignal, For, onMount, Show, onCleanup, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { ArrowDown, ArrowUp, Ellipsis, Eye, EyeOff, GripVertical, PanelTop, Plus } from "lucide-solid";
import { Glyph, type Icon } from "./palette";
import type { Store } from "../store";
import { useStore } from "../solid";
import { draggable, dropTarget, markAt, type Payload } from "../dnd";
import { nextTask } from "../next_task";
import { inDemo } from "../extensions/hosts";
import { ExtensionSettingsItem } from "../extensions/menu";
import { isOwn } from "../extensions/kept_views";
import { attempt } from "../notify";
import { einkOn } from "../eink";
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger
} from "~/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "~/ui/dropdown-menu";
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
  // The app's own link in the Extensions section, first there until moved.
  heads?: boolean;
  // Left out of the sidebar until the person shows it.
  optional?: boolean;
  // The route of the link that is current for this one while it is left out.
  under?: string;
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

// ext/goals/time is Goals' Time view, not a path in Goals.
const isAt = (current: string, route: string) =>
  current === route || (route.startsWith("ext/") ? current.startsWith("ext/") && sameExtView(current, route) : current.startsWith(`${route}/`));

export const isShown = (store: Store, route: string) => list(saved(store).shown).includes(route);
export function setShown(store: Store, route: string, on: boolean) {
  const rest = list(saved(store).shown).filter((r) => r !== route);
  save(store, { shown: on ? [...rest, route] : rest });
}

// Whether Channels is among the links here and in the phone's bar: not while
// the person is alone in the workspace with no agent and nothing in a channel.
// It stays once it was shown, which `shown` keeps, while their own order has
// it, or as the only link they left. Until the server answered for a workspace
// it is left out, so that it never shows and goes again; an older server
// doesn't say, and it shows.
export function channelsShown(store: Store): boolean {
  const account = store.me?.account;
  const { order, hidden, shown } = saved(store);
  return !store.pagesSealed && !!account?.preferences
    && (account.channels !== false || [...list(order), ...list(shown)].includes("channels")
      || (!list(shown).length && ["today", "calendar", "tasks"].every((route) => list(hidden).includes(route))));
}

export const inExtensions = (item: NavItem) => !!(item.extensionId || item.heads);

// What the sidebar and the phone's More sheet show of `items`, by the
// person's saved order and choices.
export function sidebarLinks(store: () => Store, items: () => NavItem[], alsoShown: () => string[] = () => []) {
  // Items not in the saved order (new ones, or from a new extension) go after
  // the ordered ones, in their default order.
  const sorted = () => {
    const order = list(saved(store()).order);
    const rank = new Map(order.map((r, i) => [r, i]));
    const at = (item: NavItem, i: number) => rank.get(item.route) ?? (item.heads ? -1 : order.length + i);
    return items()
      .map((item, i) => ({ item, at: at(item, i) }))
      .sort((a, b) => a.at - b.at)
      .map(({ item }) => item);
  };
  const isHidden = (item: NavItem) => (item.optional
    ? !isShown(store(), item.route) && !alsoShown().includes(item.route)
    : list(saved(store()).hidden).includes(item.route));
  const isCurrent = (item: NavItem, route: string) =>
    isAt(route, item.route) || items().some((other) => other.under === item.route && isAt(route, other.route) && isHidden(other));
  return { sorted, isHidden, visible: () => sorted().filter((item) => !isHidden(item)), isCurrent };
}

// Stands for Add extensions among the column's icons.
const ADD = Symbol("Add extensions");

// Which of `count` icons, by index, stay in a column with room for `slots`.
// The More button takes one slot, and the current icon is always kept.
function keptIcons(slots: number, count: number, current: number): number[] {
  const all = Array.from({ length: count }, (_, i) => i);
  if (count <= slots) return all;
  const kept = all.slice(0, Math.max(1, slots - 1));
  if (current >= kept.length) kept[kept.length - 1] = current;
  return kept;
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
  const { sorted, isHidden, visible, isCurrent } = sidebarLinks(store, () => props.items, () => props.alsoShown ?? []);
  const hiddenItems = () => sorted().filter(isHidden);
  // The rows on screen: hidden ones too while editing.
  const listed = () => (props.editing ? sorted() : visible());
  // The Extensions section's links only reorder among themselves.
  const beside = (item: NavItem) => listed().filter((other) => inExtensions(other) === inExtensions(item));
  const builtinRows = () => listed().filter((item) => !inExtensions(item));
  const extensionRows = () => listed().filter(inExtensions);

  function setVisible(item: NavItem, on: boolean) {
    if (item.optional) return setShown(props.store, item.route, on);
    const rest = list(saved(store()).hidden).filter((r) => r !== item.route);
    save(props.store, { hidden: on ? rest : [...rest, item.route] });
  }

  // How many icons the column has room for, measured from its rows. Layout
  // sizes, which the app preview's scale leaves alone.
  const [slots, setSlots] = createSignal(Infinity);
  let first: HTMLElement | undefined;
  const measure = () => {
    const column = first?.parentElement;
    if (!column || !props.collapsed) return setSlots(Infinity);
    const rows = column.querySelectorAll<HTMLElement>("nav > :is(a, button)");
    const row = rows[0]?.offsetHeight;
    if (!row) return setSlots(Infinity);
    const last = [...column.querySelectorAll<HTMLElement>("nav")].at(-1)!;
    const padding = last.offsetTop + last.offsetHeight - first!.offsetTop - rows.length * row;
    setSlots(Math.floor((column.clientHeight - padding) / row));
  };
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
  onCleanup(() => observer?.disconnect());
  onMount(() => { if (first?.parentElement) observer?.observe(first.parentElement); });
  // Add extensions counts as an icon, after the last link.
  const icons = () => [...builtinRows(), ...extensionRows()];
  const kept = createMemo(() => {
    const all = icons();
    const keep = keptIcons(slots(), all.length + (canAdd() ? 1 : 0), all.findIndex((item) => isCurrent(item, props.route)));
    return new Set<NavItem | typeof ADD>(keep.map((i) => all[i] ?? ADD));
  });
  const more = () => icons().filter((item) => !kept().has(item));
  const folds = () => more().length > 0 || (canAdd() && !kept().has(ADD));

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

  const isItem = (payload: Payload): payload is Extract<Payload, { type: "route" }> =>
    payload.type === "route" && props.items.some((item) => item.route === payload.route);
  const sameSection = (payload: Extract<Payload, { type: "route" }>, item: NavItem) =>
    props.items.some((other) => other.route === payload.route && inExtensions(other) === inExtensions(item));

  function target(el: HTMLElement, item: NavItem) {
    const below = (e: MouseEvent) => {
      const rect = el.getBoundingClientRect();
      return e.clientY > rect.top + rect.height / 2;
    };
    const clear = () => { el.classList.remove("drop-into"); markAt([el], null); };
    // A task dropped on Unscheduled or Today moves there.
    const takesTask = (payload: Payload) => payload.type === "task" && ["inbox", "today"].includes(item.route);
    const off = dropTarget(el, {
      accepts: (payload) => takesTask(payload) || (isItem(payload) && payload.route !== item.route && sameSection(payload, item)),
      over: (payload, e) => {
        if (takesTask(payload)) el.classList.add("drop-into");
        else markAt([el], below(e) ? 1 : 0);
      },
      leave: clear,
      drop: (payload, e) => {
        if (payload.type === "task") {
          void attempt(async () => {
            const { draggedTask, moveTask, routeDestination } = await import("../task_drop");
            await moveTask(props.store, payload.task_id!, routeDestination(item.route, props.store)!, draggedTask(props.store, payload));
          });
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

  const nameOf = (item: NavItem) => [item.label, item.waiting?.()].filter(Boolean).join(", ");
  const row = (item: NavItem) => {
    const section = () => beside(item);
    const waiting = () => item.waiting?.() ?? "";
    const named = () => (waiting() ? nameOf(item) : undefined);
    return (
      <ContextMenu>
        <ContextMenuTrigger
          as="a"
          href={`#/${item.route}`}
          aria-current={isCurrent(item, props.route) ? "page" : undefined}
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
          <ContextMenuItem onSelect={() => props.openTab(item.route)}><PanelTop size={16} />Open in new tab</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem disabled={section()[0] === item} onSelect={() => shift(item, -1)}><ArrowUp size={16} />Move up</ContextMenuItem>
          <ContextMenuItem disabled={section()[section().length - 1] === item} onSelect={() => shift(item, 1)}><ArrowDown size={16} />Move down</ContextMenuItem>
          <ContextMenuItem disabled={visible().length === 1} onSelect={() => setVisible(item, false)}><EyeOff size={16} />Hide</ContextMenuItem>
          <Show when={hiddenItems().length}>
            <ContextMenuSub overlap gutter={4}>
              <ContextMenuSubTrigger><Eye size={16} />Show hidden</ContextMenuSubTrigger>
              <ContextMenuSubContent>
                <For each={hiddenItems()}>{(h) => (
                  <ContextMenuItem onSelect={() => setVisible(h, true)}>{h.label}</ContextMenuItem>
                )}</For>
              </ContextMenuSubContent>
            </ContextMenuSub>
          </Show>
          <Show when={!isOwn(item.extensionId ?? "") && item.extensionId}>{(id) => (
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
  function canAdd() { return store().manager && !props.editing && !inDemo(props.store); }
  // The icons with no room, in a menu at the column's end.
  const moreMenu = () => {
    const [open, setOpen] = createSignal(false);
    const waiting = () => more().filter((item) => item.waiting?.());
    const name = () => ["More", ...waiting().map(nameOf)].join(", ");
    // The click follows the link, so it closes the menu: Kobalte would close it
    // on the press before. Kobalte takes Space, which follows no link, itself.
    const link = (path: string, children: JSX.Element) => (
      <DropdownMenuItem as="a" class="text-inherit hover:no-underline" href={`#/${path}`} closeOnSelect={false} onClick={() => setOpen(false)}
        onKeyDown={(e: KeyboardEvent & { currentTarget: HTMLElement }) => { if (e.key === " ") e.currentTarget.click(); }}>{children}</DropdownMenuItem>
    );
    return (
      <Show when={folds()}>
        <DropdownMenu placement="right-end" open={open()} onOpenChange={setOpen}>
          <DropdownMenuTrigger as="button" type="button" class="nav" aria-label={name()} ref={(el: HTMLElement) => tip(el, name, "right")}>
            <Glyph of={Ellipsis} />
            <Show when={waiting().length}><span class="presence-dot" aria-hidden="true" /></Show>
          </DropdownMenuTrigger>
          <DropdownMenuContent sheet="More">
            <For each={more()}>{(item) => link(item.route, <><Dynamic component={item.icon as Icon} size={16} aria-hidden="true" />{nameOf(item)}</>)}</For>
            <Show when={canAdd() && !kept().has(ADD)}>
              <Show when={more().length}><DropdownMenuSeparator /></Show>
              {link("settings/extensions", <><Plus size={16} aria-hidden="true" />Add extensions</>)}
            </Show>
          </DropdownMenuContent>
        </DropdownMenu>
      </Show>
    );
  };
  const hasExtensions = () => extensionRows().length > 0 || canAdd();
  return (
    <>
      <nav ref={(el) => { first = el; observer?.observe(el); }} classList={{ editing: props.editing }}>
        <For each={builtinRows().filter((item) => kept().has(item))}>{rows}</For>
        <Show when={!hasExtensions()}>{moreMenu()}</Show>
      </nav>
      <Show when={hasExtensions()}>
        <div class="tree-head" id="side-extensions">Extensions</div>
        <nav ref={(el) => observer?.observe(el)} classList={{ editing: props.editing }} aria-labelledby="side-extensions">
          <For each={extensionRows().filter((item) => kept().has(item))}>{rows}</For>
          <Show when={canAdd() && kept().has(ADD)}>
            <a class="nav-add" href="#/settings/extensions" ref={(el) => tip(el, () => (props.collapsed ? "Add extensions" : ""), "right")}>
              <Glyph of={Plus} /><span class="label">Add extensions</span>
            </a>
          </Show>
          {moreMenu()}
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

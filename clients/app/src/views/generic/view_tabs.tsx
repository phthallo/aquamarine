import { createEffect, createMemo, createSignal, For, on, Show, type JSX } from "solid-js";
import { lazy } from "../../lazy";
import { Dynamic } from "solid-js/web";
import { CalendarPlus, Copy, Ellipsis, PanelTop, Pencil, Plus, Trash2 } from "lucide-solid";
import "../../styles/view_tabs.css";
import { useStore } from "../../solid";
import type { Store } from "../../store";
import type { Nav } from "../../screens/shell";
import { ActionMenuItems } from "../../actions/menu";
import { SEPARATOR, type Action, type Icon, type MenuEntry } from "../../actions/action";
import { pushRoute, replaceHash } from "../../history_nav";
import { signalPer } from "../../signal_per";
import { notice } from "../../notify";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { EmptyState } from "~/ui/empty-state";
import { filtersOn } from "~/ui/filter-button";
import { IconButton } from "~/ui/icon-button";
import { Tabs, type TabDrop, type TabItem } from "~/ui/tabs";
import { duplicateView, feedable, roomForView, savedView, type ViewPatch } from "./saved";
import { KIND_ICONS } from "./kinds";
import type { SavedView, ViewSource } from "./types";

// The row of tabs over a list, a collection or a tag page: the screen's own
// tabs, then the member's saved views of what it shows, "Add a view", and at
// the end Filter, Display and the chosen tab's menu.

const screen = () => import("./screen");
const ViewBody = lazy(() => screen().then((m) => ({ default: m.ViewBody })));

// An arrow key held down opens only the tab it stops on.
const ARROW_MS = 150;
let opening: ReturnType<typeof setTimeout> | undefined;
// The route a tab is opening. Focus goes to the chosen tab of its screen,
// unless something else is opened first.
let fromTab: string | null = null;
addEventListener("hashchange", () => { if (location.hash !== `#/${fromTab}`) fromTab = null; });

export const stayHere = () => clearTimeout(opening);

// `now`: at once, without the rest of an arrow key or the wait for a double click.
export interface Pick { replace: boolean; now?: boolean }

export function openFromTab(nav: Nav, route: string, { replace, now }: Pick) {
  clearTimeout(opening);
  const from = location.hash;
  const go = () => {
    if (location.hash !== from || from === `#/${route}`) return;
    fromTab = route;
    if (replace) replaceHash(route);
    else if (now) pushRoute(route);
    else nav.go(route);
  };
  if (replace && !now) opening = setTimeout(go, ARROW_MS);
  else go();
}

export interface OwnTab extends TabItem { menu?: (() => MenuEntry[]) | undefined }

// Filter or Display, as the item it is in More where the row has no room for
// its button.
export interface RowTool { label: string; icon: Icon; count?: number; run: () => void }

// The end of the row, for the open view: `el` takes its buttons and `offer`
// their items. `closed` puts the focus on More after a panel whose own button
// is not shown.
export interface RowSlot { el: HTMLElement; offer: (tools: () => RowTool[]) => void; closed: () => void }

export function ViewTabs(props: {
  store: Store;
  nav: Nav;
  id: string;
  label: string;
  // The screen's own tabs. The first one stands in for a view that is deleted.
  own: OwnTab[];
  views: SavedView[];
  value: string;
  onPick: (id: string, how: Pick) => void;
  // Whether the screen goes on to where a view that left the row is now.
  onLeft?: ((view: SavedView) => boolean) | undefined;
  onNewTab?: ((id: string) => void) | undefined;
  // What a new view starts from, and the sources it can show (all without).
  preset: () => ViewPatch;
  sources?: ViewSource[] | undefined;
  // The tag that every view of this row is narrowed to.
  tag?: string | undefined;
  // What "Add a view" offers beside a new view.
  add?: MenuEntry[] | undefined;
  drop?: ((id: string) => TabDrop | undefined) | undefined;
  attach?: ((id: string, el: HTMLButtonElement) => void) | undefined;
  // Where the open view puts its Filter and Display.
  controls: (slot: RowSlot) => void;
  // The Filter and Display of the screen's own tabs, and their items in More.
  children?: JSX.Element;
  tools?: RowTool[] | undefined;
}) {
  let root!: HTMLDivElement;
  const store = props.store;
  const chosen = createMemo(() => props.value);
  const view = (id: string) => props.views.find((v) => v.id === id);
  const items = (): TabItem[] => [...props.own, ...props.views.map((v) => ({ id: v.id, label: v.name, icon: KIND_ICONS[v.kind] }))];

  // Deleted from this row, whose notice already says so and offers Undo.
  let mine: string | null = null;
  // Pressed at once, while the screen it opens is still on its way.
  const [pressed, setPressed] = signalPer<string | null>(chosen, null);
  const value = () => pressed() ?? chosen();
  function pick(id: string, { replace, second }: { replace: boolean; second?: boolean }) {
    mine = null;
    if (id === value()) {
      // The second click of a double click opens a new tab, so this one stays
      // where it was. Any other on the screen's own chosen tab puts back what
      // that tab stands for, such as the open tasks.
      if (second && id !== chosen()) setPressed(null);
      else if (second || id !== chosen() || view(id)) return;
    } else setPressed(id);
    props.onPick(id, { replace });
  }

  const chosenTab = () => root.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
  const focusTab = (id: string) => requestAnimationFrame(() => root.querySelector<HTMLElement>(`[data-tab="${CSS.escape(id)}"]`)?.focus());
  createEffect(on(chosen, () => {
    // Back or Forward moved the choice away from the tab in use.
    if (root.querySelector('[role="tablist"]')!.contains(document.activeElement)) chosenTab()?.focus();
    if (!fromTab || location.hash !== `#/${fromTab}`) return;
    fromTab = null;
    // focusScreen looks for this before the heading.
    const tab = chosenTab();
    tab?.setAttribute("autofocus", "");
    tab?.addEventListener("focus", () => tab.removeAttribute("autofocus"), { once: true });
  }));

  // The open view left the row: deleted here, by an Undo or on another device.
  const generation = store.generation;
  let last: SavedView | undefined;
  createEffect(() => {
    const now = view(chosen());
    if (now) return void (last = now);
    if (!last || last.id !== chosen() || store.stale(generation)) return;
    const left = savedView(store, last.id);
    if (left && props.onLeft?.(left)) return;
    if (mine !== last.id && !left) notice({ text: `${last.name} was deleted` });
    props.onPick(props.own[0]!.id, { replace: true, now: true });
  });

  async function add() {
    if (!roomForView(store)) return;
    const { newViewDialog } = await screen();
    if (store.stale(generation)) return;
    const made = await newViewDialog(store, props.preset(), { sources: props.sources, tag: props.tag });
    if (made) show(made);
  }
  function show(made: SavedView) {
    pick(made.id, { replace: false });
    focusTab(made.id);
  }
  async function remove(gone: SavedView) {
    const m = await screen();
    if (store.stale(generation)) return;
    const next = chosen() === gone.id ? props.own[0]!.id : chosen();
    mine = gone.id;
    if (await m.removeView(store, gone)) focusTab(next);
    else mine = null;
  }
  const menuOf = (id: string): MenuEntry[] => {
    const v = view(id);
    if (!v) return props.own.find((t) => t.id === id)?.menu?.() ?? [];
    return [
      { label: "Rename", glyph: Pencil, run: () => void screen().then((m) => m.renameView(store, v)) },
      { label: "Duplicate", glyph: Copy, run: () => { const made = duplicateView(store, v); if (made) show(made); } },
      ...(feedable(v) ? [{ label: "Calendar feed", glyph: CalendarPlus, run: () => void screen().then((m) => m.feedDialog(store, v)) }] : []),
      SEPARATOR,
      { label: "Delete", glyph: Trash2, danger: true, run: () => void remove(v) }
    ];
  };
  const entries = () => menuOf(chosen());
  // One action needs no ⋯ button beside the row.
  const contextOf = (id: string): MenuEntry[] => {
    const own = menuOf(id);
    return own.length || !props.onNewTab ? own : [{ label: "Open in new tab", glyph: PanelTop, run: () => props.onNewTab!(id) }];
  };
  const name = () => items().find((t) => t.id === chosen())?.label;
  const addEntries = (): MenuEntry[] => (props.add?.length ? [{ label: "New view", glyph: Plus, run: () => void add() }, ...props.add] : [{ label: "Add a view", glyph: Plus, run: () => void add() }]);
  const Add = () => (
    <Show when={props.add?.length} fallback={<IconButton class="view-add" label="Add a view" onClick={() => void add()}><Plus size={16} aria-hidden="true" /></IconButton>}>
      <DropdownMenu>
        <DropdownMenuTrigger as={IconButton} class="view-add" label="Add a view"><Plus size={16} aria-hidden="true" /></DropdownMenuTrigger>
        <DropdownMenuContent>
          <ActionMenuItems entries={addEntries} />
        </DropdownMenuContent>
      </DropdownMenu>
    </Show>
  );
  const [offered, setOffered] = createSignal<() => RowTool[]>(() => []);
  const tools = () => (view(chosen()) ? offered()() : props.tools ?? offered()());
  const slot = (el: HTMLElement): RowSlot => ({
    el,
    offer: (next) => setOffered(() => next),
    closed: () => queueMicrotask(() => { if (document.activeElement === document.body) root.querySelector<HTMLElement>(".tab-more > button")?.focus(); })
  });
  // First Filter and Display, then "+" and the chosen tab's menu too, then the
  // word More (styles/view_tabs.css).
  const fold = {
    steps: 3,
    mark: (step: number) => (step ? filtersOn(tools().reduce((n, t) => n + (t.count ?? 0), 0)) : ""),
    items: (step: number) => (
      <>
        <For each={tools()}>{(t) => (
          <DropdownMenuItem aria-label={t.count ? `${t.label}, ${filtersOn(t.count)}` : undefined} onSelect={() => t.run()}>
            <Dynamic component={t.icon} size={16} aria-hidden="true" />{t.label}<Show when={t.count}><span class="presence-dot" aria-hidden="true" /></Show>
          </DropdownMenuItem>
        )}</For>
        <Show when={step > 1}>
          <ActionMenuItems entries={() => [...addEntries(), ...(entries().length ? [{ label: `${name()} actions`, glyph: Ellipsis, items: entries().filter((e): e is Action => e !== SEPARATOR) }] : [])]} />
        </Show>
      </>
    )
  };
  return (
    <div class="view-tabs" ref={root}>
      <Tabs id={props.id} label={props.label} items={items()} value={value()} onChange={pick} onNewTab={props.onNewTab}
        menu={contextOf} drop={props.drop} attach={props.attach} end={<Add />} fold={fold} />
      <div class="view-controls">
        <div class="view-tools">
          <div class="view-slot" ref={(el) => props.controls(slot(el))} />
          <Show when={!view(chosen())}>{props.children}</Show>
        </div>
        <Show when={entries().length}>
          <DropdownMenu placement="bottom-end">
            <DropdownMenuTrigger as={IconButton} label={`${name()} actions`}><Ellipsis size={16} aria-hidden="true" /></DropdownMenuTrigger>
            <DropdownMenuContent sheet={name()}><ActionMenuItems entries={entries} /></DropdownMenuContent>
          </DropdownMenu>
        </Show>
      </div>
    </div>
  );
}

// What the tab panel of tab `value` carries.
export const viewPanel = (id: string, value: string) => ({ role: "tabpanel", id: `${id}-panel`, "aria-labelledby": `${id}-${value}` }) as const;

// What stands in for a view that isn't there. Until the server has answered,
// this device can't tell one it hasn't synced from a deleted one.
export function NoView(props: { store: Store; children: (title: string) => JSX.Element }) {
  const s = useStore(props.store);
  const title = () => (s().offline || (!s().meFromServer && s().error) ? "This view can't be loaded" : s().meFromServer ? "This view was deleted" : "");
  return <Show when={title()} keyed>{(title) => props.children(title)}</Show>;
}

// The view of the chosen tab, with its Filter and Display in the row above.
export function OpenView(props: { store: Store; nav: Nav; id: string; slot: RowSlot | undefined; tag?: string | undefined; rowShown?: (() => boolean) | undefined }) {
  const s = useStore(props.store);
  const view = createMemo(() => (s(), savedView(props.store, props.id)));
  return (
    <Show when={view()?.id} keyed fallback={<NoView store={props.store}>{(title) => <EmptyState size="line" title={title} />}</NoView>}>
      {(id) => {
        let last = view()!;
        const own = () => (view()?.id === id ? (last = view()!) : last);
        return <ViewBody store={props.store} nav={props.nav} view={own()} controls={() => props.slot} tag={props.tag} rowShown={props.rowShown} />;
      }}
    </Show>
  );
}

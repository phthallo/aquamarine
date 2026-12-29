import { batch, createSignal, For, onCleanup, onMount, Show, type Component, type JSX } from "solid-js"
import type { LucideProps } from "lucide-solid"

import type { MenuEntry } from "~/actions/action"
import { dropInto, type Payload } from "~/dnd"
import { ownMenu } from "~/menu_target"
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from "~/ui/dropdown-menu"
import { TabMenuItem } from "~/ui/tab_menu_item"
import { cutLabel, tabForKey, watchTabs } from "~/ui/tab_row"
import { tip } from "~/ui/tip"
import { cn } from "~/lib/utils"

export interface TabItem<T extends string = string> {
  id: T
  label: string
  // Shown in the Tiles look, and in the More menu.
  icon?: Component<LucideProps> | undefined
  // How many the page holds, beside the label. 0 or "" shows nothing.
  count?: number | string | undefined
  // How many wait there: a dot, with the number, or the words for it, in the
  // tooltip and the name. 0 or "" shows nothing. A count shows in the dot's
  // place, and the words then stand for both in the name.
  dot?: number | string | undefined
  disabled?: boolean | undefined
  // A project's colour (its `c-` class), as a dot before the label.
  color?: string | undefined
}

// What a tab takes from a drag. A drag that rests on More opens it, so that
// the tabs in it can be reached.
export interface TabDrop { accepts: (p: Payload) => boolean; drop: (p: Payload) => void }

// The tabs of a page. The `tabs` preference picks their look, Text or Tiles
// (styles/app/tabs.css). The panel is the caller's: it has role="tabpanel", the
// id `panel` answers, and aria-labelledby `<id>-<item id>`.
export function Tabs<T extends string>(props: {
  id: string
  label: string
  items: readonly TabItem<T>[]
  value: T
  // `replace`: an arrow key chose it, so it takes the place of the current
  // step in the history. With onNewTab, a click on the chosen tab is told too:
  // `second` says it is the second of a double click.
  onChange: (value: T, how: { replace: boolean; second?: boolean }) => void
  // The panel's id, `<id>-panel` unless each tab has its own.
  panel?: (id: T) => string
  // Ctrl+click, ⌘+click and middle-click, where a tab leads to a route.
  onNewTab?: ((id: T) => void) | undefined
  // A tab's right-click menu.
  menu?: (id: T) => MenuEntry[]
  drop?: ((id: T) => TabDrop | undefined) | undefined
  // Runs on a tab's element as it is made, inside its owner.
  attach?: ((id: T, el: HTMLButtonElement) => void) | undefined
  // After the last tab and More, such as "Add a view".
  end?: JSX.Element
  // Controls that move into More where the row is too narrow for them, in
  // `steps`: its parent's data-fold has the step reached. `items` are the menu
  // rows that stand in for them, and `mark` says what a dot on More is for.
  fold?: { steps: number; items: (step: number) => JSX.Element; mark?: (step: number) => string }
  // "text" keeps the Text look whatever the preference.
  look?: "text"
  class?: string
}) {
  let row!: HTMLDivElement
  let list!: HTMLDivElement
  const [hidden, setHidden] = createSignal<string[]>([])
  const [step, setStep] = createSignal(0)
  const [moreOpen, setMoreOpen] = createSignal(false)
  const ids = () => props.items.map((t) => t.id)
  const item = (id: string) => props.items.find((t) => t.id === id)
  const choose = (id: T, replace = false) => { if (id !== props.value) props.onChange(id, { replace }) }

  onMount(() => onCleanup(watchTabs(row, (tabs: HTMLElement[], at: number) => batch(() => { setHidden(tabs.map((el) => el.dataset.tab!)); setStep(at) }), props.fold?.steps)))

  function keydown(e: KeyboardEvent) {
    const to = tabForKey(e, list) as HTMLElement | null
    if (!to) return
    e.preventDefault()
    to.focus()
    choose(to.dataset.tab as T, true)
  }

  const Icon = (own: { item: TabItem; size: number }) => (
    <Show when={own.item.icon} keyed>{(Glyph) => <Glyph size={own.size} class="tab-icon" aria-hidden="true" />}</Show>
  )
  const Dot = (own: { item: TabItem }) => <Show when={own.item.color}>{(c) => <span class={`dot c-${c()}`} aria-hidden="true" />}</Show>
  const Marks = (own: { item: TabItem }) => (
    <>
      <Show when={own.item.count}>{" "}<span class="count">{own.item.count}</span></Show>
      <Show when={own.item.dot && !own.item.count}><span class="presence-dot" aria-hidden="true" /></Show>
    </>
  )
  const nameOf = (t: TabItem) => (t.dot ? [t.label, typeof t.dot === "string" ? 0 : t.count, t.dot].filter(Boolean).join(", ") : undefined)
  const hiddenDots = () => [...hidden().map(item).filter((t) => t?.dot).map((t) => nameOf(t!)), props.fold?.mark?.(step())].filter(Boolean)
  // The tab that Tab reaches.
  const stop = () => (item(props.value) ?? props.items.find((t) => !t.disabled))?.id
  // Keyed by id, so that a tab keeps its element and the focus when its
  // label, count or dot changes.
  const Tab = (own: { id: T }) => {
    let last!: TabItem<T>
    const t = () => (last = (item(own.id) as TabItem<T> | undefined) ?? last)
    const chosen = () => props.value === own.id
    const click = (e: MouseEvent) => {
      if (!props.onNewTab) choose(own.id)
      else if (e.ctrlKey || e.metaKey) props.onNewTab(own.id)
      else props.onChange(own.id, { replace: false, second: e.detail === 2 })
    }
    const attach = (el: HTMLButtonElement) => {
      tip(el, () => [cutLabel(el), t().dot].filter(Boolean).join(", "), "top")
      if (props.menu) ownMenu(el, () => props.menu!(own.id))
      props.attach?.(own.id, el)
      const drop = props.drop?.(own.id)
      if (drop) onCleanup(dropInto(el, { ...drop, accepts: (p) => !el.hidden && drop.accepts(p) }))
      // Its tab is gone, deleted here or on another device: the chosen one
      // takes the focus it had.
      onCleanup(() => { if (document.activeElement === el) queueMicrotask(() => list.querySelector<HTMLElement>('[tabindex="0"]')?.focus()) })
    }
    // Only the chosen tab's panel is sure to be on the page.
    return (
      <button ref={attach}
        type="button" role="tab" id={`${props.id}-${own.id}`} data-tab={own.id} aria-label={nameOf(t())}
        aria-selected={chosen()} aria-controls={chosen() ? props.panel?.(own.id) ?? `${props.id}-panel` : undefined}
        tabindex={stop() === own.id ? 0 : -1} disabled={t().disabled} onClick={click}
        // Without this the browser starts to scroll with the middle button.
        onMouseDown={(e) => { if (e.button === 1 && props.onNewTab) e.preventDefault() }}
        onAuxClick={(e) => { if (e.button === 1) props.onNewTab?.(own.id) }}>
        <Icon item={t()} size={16} />
        <Dot item={t()} />
        <span data-bold={t().label}><span class="tab-label">{t().label}</span></span>
        <Marks item={t()} />
      </button>
    )
  }

  const MoreItem = (own: { id: T; tab: TabItem<T> }) => (
    <TabMenuItem row={() => row} close={() => setMoreOpen(false)} onPick={() => choose(own.id)}
      onNewTab={props.onNewTab && (() => props.onNewTab!(own.id))} menu={props.menu && (() => props.menu!(own.id))} drop={props.drop?.(own.id)}
      label={nameOf(own.tab)} disabled={own.tab.disabled}>
      <Icon item={own.tab} size={14} />
      <Dot item={own.tab} />
      {own.tab.label}
      <Marks item={own.tab} />
    </TabMenuItem>
  )

  // A keyboard drag has no button down, and can't rest here.
  const attachMore = (el: HTMLElement) => onCleanup(dropInto(el, {
    accepts: (p, e) => e.buttons > 0 && hidden().some((id) => props.drop?.(id as T)?.accepts(p)),
    rest: () => setMoreOpen(true),
    drop: () => {}
  }))

  return (
    <div ref={row} class={cn("tab-row", props.class)} data-look={props.look}>
      <div ref={list} role="tablist" aria-label={props.label} onKeyDown={keydown}>
        <For each={ids()}>{(id) => <Tab id={id} />}</For>
      </div>
      {/* tab_row.js shows it when a tab doesn't fit. */}
      <div class="tab-more" hidden>
        <DropdownMenu open={moreOpen()} onOpenChange={setMoreOpen}>
          <DropdownMenuTrigger ref={attachMore} aria-label={hiddenDots().length ? `More, ${hiddenDots().join(", ")}` : undefined}>
            <span class="tab-more-label">More</span>
            <Show when={hiddenDots().length}><span class="presence-dot" aria-hidden="true" /></Show>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <For each={hidden()}>{(id) => (
              <Show when={item(id)}>{(t) => <MoreItem id={id as T} tab={t() as TabItem<T>} />}</Show>
            )}</For>
            <Show when={step()}>
              <Show when={hidden().length}><DropdownMenuSeparator /></Show>
              {props.fold!.items(step())}
            </Show>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {props.end}
    </div>
  )
}

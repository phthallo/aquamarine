import { createSignal, For, onCleanup, onMount, Show, type Component } from "solid-js"
import type { LucideProps } from "lucide-solid"

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/ui/dropdown-menu"
import { cutLabel, tabForKey, watchTabs } from "~/ui/tab_row"
import { tip } from "~/ui/tip"
import { cn } from "~/lib/utils"

export interface TabItem<T extends string = string> {
  id: T
  label: string
  // Shown in the Tiles look, and in the More menu.
  icon?: Component<LucideProps> | undefined
  // How many the page holds, beside the label. 0 shows nothing.
  count?: number | undefined
  // How many wait there: a dot, with the number, or the words for it, in the
  // tooltip and the name. 0 or "" shows nothing.
  dot?: number | string | undefined
  disabled?: boolean | undefined
}

// The tabs of a page. The `tabs` preference picks their look, Text or Tiles
// (styles/app/tabs.css). The panel is the caller's: it has role="tabpanel", the
// id `panel` answers, and aria-labelledby `<id>-<item id>`.
export function Tabs<T extends string>(props: {
  id: string
  label: string
  items: readonly TabItem<T>[]
  value: T
  // `replace`: an arrow key chose it, so it takes the place of the current
  // step in the history.
  onChange: (value: T, how: { replace: boolean }) => void
  // The panel's id, `<id>-panel` unless each tab has its own.
  panel?: (id: T) => string
  // "text" keeps the Text look whatever the preference.
  look?: "text"
  class?: string
}) {
  let row!: HTMLDivElement
  let list!: HTMLDivElement
  const [hidden, setHidden] = createSignal<string[]>([])
  const ids = () => props.items.map((t) => t.id)
  const item = (id: string) => props.items.find((t) => t.id === id)
  const choose = (id: T, replace = false) => { if (id !== props.value) props.onChange(id, { replace }) }

  onMount(() => onCleanup(watchTabs(row, (tabs: HTMLElement[]) => setHidden(tabs.map((el) => el.dataset.tab!)))))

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
  const Marks = (own: { item: TabItem }) => (
    <>
      <Show when={own.item.count}>{" "}<span class="count">{own.item.count}</span></Show>
      <Show when={own.item.dot}><span class="presence-dot" aria-hidden="true" /></Show>
    </>
  )
  const nameOf = (t: TabItem) => (t.dot ? [t.label, t.count, t.dot].filter(Boolean).join(", ") : undefined)
  // Keyed by id, so that a tab keeps its element and the focus when its
  // label, count or dot changes.
  const Tab = (own: { id: T }) => {
    let last!: TabItem<T>
    const t = () => (last = (item(own.id) as TabItem<T> | undefined) ?? last)
    const chosen = () => props.value === own.id
    return (
      <button ref={(el) => tip(el, () => [cutLabel(el), t().dot].filter(Boolean).join(", "), "top")}
        type="button" role="tab" id={`${props.id}-${own.id}`} data-tab={own.id} aria-label={nameOf(t())}
        aria-selected={chosen()} aria-controls={props.panel?.(own.id) ?? `${props.id}-panel`}
        tabindex={chosen() ? 0 : -1} disabled={t().disabled} onClick={() => choose(own.id)}>
        <Icon item={t()} size={16} />
        <span class="tab-label">{t().label}</span>
        <Marks item={t()} />
      </button>
    )
  }

  return (
    <div ref={row} class={cn("tab-row", props.class)} data-look={props.look}>
      <div ref={list} role="tablist" aria-label={props.label} onKeyDown={keydown}>
        <For each={ids()}>{(id) => <Tab id={id} />}</For>
      </div>
      {/* tab_row.js shows it when a tab doesn't fit. */}
      <div class="tab-more" hidden>
        <DropdownMenu>
          <DropdownMenuTrigger>
            More
            <Show when={hidden().some((id) => item(id)?.dot)}><span class="presence-dot" aria-hidden="true" /></Show>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <For each={hidden()}>{(id) => (
              <Show when={item(id)}>{(t) => (
                <DropdownMenuItem aria-label={nameOf(t())} disabled={!!t().disabled} onSelect={() => choose(id as T)}>
                  <Icon item={t()} size={14} />
                  {t().label}
                  <Marks item={t()} />
                </DropdownMenuItem>
              )}</Show>
            )}</For>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}

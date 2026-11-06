import { For, Show, onCleanup, type Component } from "solid-js"
import { Ellipsis, type LucideProps } from "lucide-solid"

import { AdaptiveButton } from "~/ui/adaptive-button"
import { Button } from "~/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/ui/dropdown-menu"
import { atMost, useTileSize, type TileSize } from "~/ui/responsive"
import { cn } from "~/lib/utils"

export interface Action {
  label: string
  run: () => void
  icon?: Component<LucideProps>
  title?: string
  disabled?: boolean
  pressed?: boolean
  // For an action that opens something next to the bar.
  expanded?: boolean
  primary?: boolean
  // The largest tile size at which the action moves into the menu, or
  // "never" to keep it on the bar. An action with an icon that collapses at
  // "compact" or "never" shows only its icon at "medium" and smaller.
  collapse?: TileSize | "never"
}

const ICON_ONLY: Partial<Record<TileSize, TileSize>> = { compact: "medium" }

function inMenu(action: Action, size: TileSize) {
  const at = action.collapse ?? "compact"
  return at !== "never" && atMost(size, at)
}

const BarAction = (props: { action: Action }) => {
  const variant = () => (props.action.primary ? "default" : "outline") as "default" | "outline"
  return (
    <Show when={props.action.icon} fallback={
      <Button size="sm" variant={variant()} title={props.action.title} disabled={props.action.disabled} aria-pressed={props.action.pressed} aria-expanded={props.action.expanded} onClick={() => props.action.run()}>{props.action.label}</Button>
    }>{(icon) => (
      <AdaptiveButton label={props.action.label} icon={icon()} variant={variant()} title={props.action.title} disabled={props.action.disabled} aria-pressed={props.action.pressed} aria-expanded={props.action.expanded}
        iconOnly={props.action.collapse === "never" ? "medium" : ICON_ONLY[props.action.collapse ?? "compact"]} onClick={() => props.action.run()} />
    )}</Show>
  )
}

// A row of actions that fits its tile: labels give way to icons, then the
// actions move into a "More" menu, so the row never wraps or scrolls.
export const OverflowMenu = (props: { actions: Action[]; label?: string; class?: string }) => {
  let el: HTMLDivElement | undefined
  const size = useTileSize(() => el)
  // Keyed by label so a rebuilt actions array keeps the same buttons and
  // menu items, and the focused one keeps focus.
  const byLabel = (label: string) => props.actions.find((a) => a.label === label)
  const shown = () => props.actions.filter((a) => !inMenu(a, size())).map((a) => a.label)
  const hidden = () => props.actions.filter((a) => inMenu(a, size())).map((a) => a.label)
  // A picked action runs once the menu has closed and Kobalte has focused
  // the trigger, which it does after onCloseAutoFocus whatever the handler
  // does. Run earlier, focus the action moves (a rename field, a dialog) is
  // taken back by the trigger. The timer runs it if the close never reports.
  let pending: (() => void) | undefined
  let fallback: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    clearTimeout(fallback)
    const run = pending
    pending = undefined
    run?.()
  }
  const pick = (action: Action) => {
    pending = () => action.run()
    fallback = setTimeout(flush, 400)
  }
  onCleanup(flush)
  return (
    <div ref={el} class={cn("overflow-menu", props.class)}>
      <For each={shown()}>{(label) => (
        <Show when={byLabel(label)}>{(a) => <BarAction action={a()} />}</Show>
      )}</For>
      <Show when={hidden().length}>
        <DropdownMenu>
          <DropdownMenuTrigger as={Button} size="sm" variant="outline" class="overflow-more" aria-label={props.label ?? "More actions"} title={props.label ?? "More actions"}>
            <Ellipsis size={16} aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent onCloseAutoFocus={() => queueMicrotask(flush)}>
            <For each={hidden()}>{(label) => (
              <Show when={byLabel(label)}>{(a) => (
                <DropdownMenuItem disabled={a().disabled} title={a().title} onSelect={() => pick(a())}>
                  <Show when={a().icon}>{(icon) => { const Icon = icon(); return <Icon size={14} aria-hidden="true" /> }}</Show>
                  {a().label}
                </DropdownMenuItem>
              )}</Show>
            )}</For>
          </DropdownMenuContent>
        </DropdownMenu>
      </Show>
    </div>
  )
}

import { For, Show, type Component } from "solid-js"
import { ChevronDown, Ellipsis, type LucideProps } from "lucide-solid"

import { AdaptiveButton } from "~/ui/adaptive-button"
import { Button } from "~/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/ui/dropdown-menu"
import { atMost, NARROW, useMedia, useTileSize, type TileSize } from "~/ui/responsive"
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
  // The bar's main action: filled outside the phone layout, placed last
  // after the "More" menu, and never moved into it.
  primary?: boolean
  // Related actions in a menu beside the button, making it a split button.
  options?: Omit<Action, "options" | "collapse" | "primary">[]
  // The largest tile size at which the action moves into the menu, or
  // "never" to keep it on the bar. An action with an icon that collapses at
  // "compact" or "never" shows only its icon at "medium" and smaller.
  // "full" keeps it in the menu at every size.
  collapse?: TileSize | "never"
}

const ICON_ONLY: Partial<Record<TileSize, TileSize>> = { compact: "medium" }

function inMenu(action: Action, size: TileSize) {
  const at = action.collapse ?? "compact"
  return !action.primary && at !== "never" && atMost(size, at)
}

const MenuIcon = (props: { icon?: Component<LucideProps> | undefined }) => (
  <Show when={props.icon}>{(icon) => { const Icon = icon(); return <Icon size={14} aria-hidden="true" /> }}</Show>
)

const BarAction = (props: { action: Action }) => {
  // The phone layout's bottom bar has the filled add button, so a header's
  // main action there is quiet.
  const phone = useMedia(NARROW)
  const variant = () => (props.action.primary ? (phone() ? "ghost" : "default") : "outline") as "default" | "outline" | "ghost"
  const button = () => (
    <Show when={props.action.icon} fallback={
      <Button size="sm" variant={variant()} title={props.action.title} disabled={props.action.disabled} aria-pressed={props.action.pressed} aria-expanded={props.action.expanded} onClick={() => props.action.run()}>{props.action.label}</Button>
    }>{(icon) => (
      <AdaptiveButton label={props.action.label} icon={icon()} variant={variant()} title={props.action.title} disabled={props.action.disabled} aria-pressed={props.action.pressed} aria-expanded={props.action.expanded}
        iconOnly={props.action.primary ? "compact" : props.action.collapse === "never" ? "medium" : ICON_ONLY[props.action.collapse ?? "compact"]} onClick={() => props.action.run()} />
    )}</Show>
  )
  return (
    <Show when={props.action.options?.length} fallback={button()}>
      <div class="split-btn" role="group" aria-label={props.action.label}>
        {button()}
        <DropdownMenu>
          <DropdownMenuTrigger as={Button} size="sm" variant={variant()} class="split-more" aria-label={`${props.action.label} options`} title={`${props.action.label} options`}>
            <ChevronDown size={14} aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <For each={props.action.options}>{(o) => (
              <DropdownMenuItem {...(o.disabled !== undefined && { disabled: o.disabled })} title={o.title} onSelect={() => o.run()}>
                <MenuIcon icon={o.icon} />
                {o.label}
              </DropdownMenuItem>
            )}</For>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </Show>
  )
}

// A row of actions that fits its tile: labels give way to icons, then the
// actions move into a "More" menu, so the row never wraps or scrolls. The
// primary action stays last, after the menu.
export const OverflowMenu = (props: { actions: Action[]; label?: string; class?: string }) => {
  let el: HTMLDivElement | undefined
  const size = useTileSize(() => el)
  // Keyed by label so a rebuilt actions array keeps the same buttons and
  // menu items, and the focused one keeps focus.
  const byLabel = (label: string) => props.actions.find((a) => a.label === label)
  const shown = (primary: boolean) => props.actions.filter((a) => !!a.primary === primary && !inMenu(a, size())).map((a) => a.label)
  const hidden = () => props.actions.filter((a) => inMenu(a, size())).map((a) => a.label)
  return (
    <div ref={el} class={cn("overflow-menu", props.class)}>
      <For each={shown(false)}>{(label) => (
        <Show when={byLabel(label)}>{(a) => <BarAction action={a()} />}</Show>
      )}</For>
      <Show when={hidden().length}>
        <DropdownMenu>
          <DropdownMenuTrigger as={Button} size="sm" variant="ghost" class="overflow-more" aria-label={props.label ?? "More actions"} title={props.label ?? "More actions"}>
            <Ellipsis size={16} aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <For each={hidden()}>{(label) => (
              <Show when={byLabel(label)}>{(a) => (
                <DropdownMenuItem {...(a().disabled !== undefined && { disabled: a().disabled })} title={a().title} onSelect={() => byLabel(label)?.run()}>
                  <MenuIcon icon={a().icon} />
                  {a().label}
                </DropdownMenuItem>
              )}</Show>
            )}</For>
          </DropdownMenuContent>
        </DropdownMenu>
      </Show>
      <For each={shown(true)}>{(label) => (
        <Show when={byLabel(label)}>{(a) => <BarAction action={a()} />}</Show>
      )}</For>
    </div>
  )
}

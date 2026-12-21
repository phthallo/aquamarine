import { Show, splitProps, type Component, type JSX } from "solid-js"
import type { LucideProps } from "lucide-solid"

import { Button, type ButtonProps } from "~/ui/button"
import { atMost, useTileSize, type TileSize } from "~/ui/responsive"
import { cn } from "~/lib/utils"

type AdaptiveButtonProps = Omit<ButtonProps, "children"> & {
  label: string
  icon: Component<LucideProps>
  // The largest tile size at which only the icon shows. The label stays
  // the accessible name and becomes the tooltip.
  iconOnly?: TileSize | undefined
  title?: string | undefined
  disabled?: boolean | undefined
  onClick?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>
  "aria-pressed"?: boolean | "true" | "false" | undefined
}

const AdaptiveButton = (props: AdaptiveButtonProps) => {
  const [local, others] = splitProps(props, ["label", "icon", "iconOnly", "title", "class", "variant", "size"])
  let el: HTMLButtonElement | undefined
  const size = useTileSize(() => el)
  const iconOnly = () => atMost(size(), local.iconOnly ?? "compact")
  // Folded, an outline button becomes a ghost circle and a pressed one keeps
  // the ghost variant's 1px pressed edge. The accent button stays filled: it
  // is the screen's main action (spec 2.18).
  const ghost = () => iconOnly() && local.variant !== "default"
  return (
    <Button
      ref={el}
      variant={ghost() ? "ghost" : local.variant ?? "outline"}
      size={local.size ?? "sm"}
      class={cn("adaptive-btn", iconOnly() && "icon-only", ghost() && "rounded-full", local.class)}
      aria-label={iconOnly() ? local.label : undefined}
      title={local.title ?? (iconOnly() ? local.label : undefined)}
      {...others}
    >
      <local.icon size={14} aria-hidden="true" />
      <Show when={!iconOnly()}><span>{local.label}</span></Show>
    </Button>
  )
}

export { AdaptiveButton }

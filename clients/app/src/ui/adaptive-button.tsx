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
  iconOnly?: TileSize
  title?: string
  disabled?: boolean
  onClick?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>
  "aria-pressed"?: boolean | "true" | "false"
}

const AdaptiveButton = (props: AdaptiveButtonProps) => {
  const [local, others] = splitProps(props, ["label", "icon", "iconOnly", "title", "class", "variant", "size"])
  let el: HTMLButtonElement | undefined
  const size = useTileSize(() => el)
  const iconOnly = () => atMost(size(), local.iconOnly ?? "compact")
  return (
    <Button
      ref={el}
      variant={local.variant ?? "outline"}
      size={local.size ?? "sm"}
      class={cn("adaptive-btn", iconOnly() && "icon-only", local.class)}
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
export type { AdaptiveButtonProps }

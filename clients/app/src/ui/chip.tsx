import type { JSX } from "solid-js"
import { Show, splitProps } from "solid-js"

import { X } from "lucide-solid"

import { cn } from "~/lib/utils"

type ChipTone = "neutral" | "accent" | "warn" | "danger" | "ok"

// Other button attributes apply to a clickable chip, so it can be a popover or menu trigger.
type ChipProps = Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "title" | "class" | "children"> & {
  tone?: ChipTone
  size?: "sm" | "md"
  // Makes the chip a toggle button.
  pressed?: boolean
  onClick?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>
  // A removable chip is a group: its label, then a remove button.
  removable?: boolean
  onRemove?: () => void
  removeLabel?: string
  title?: string | undefined
  class?: string
  children?: JSX.Element
}

const Chip = (props: ChipProps) => {
  const [local, others] = splitProps(props, ["tone", "size", "pressed", "onClick", "removable", "onRemove", "removeLabel", "title", "class", "children"])
  const attrs = () => ({
    class: cn("chip", local.class),
    "data-tone": local.tone ?? "neutral",
    "data-size": local.size ?? "sm",
    title: local.title
  })
  return (
    <Show
      when={local.removable}
      fallback={
        <Show when={local.onClick || local.pressed !== undefined} fallback={<span {...attrs()}>{local.children}</span>}>
          <button type="button" {...others} {...attrs()} aria-pressed={local.pressed} onClick={local.onClick}>{local.children}</button>
        </Show>
      }
    >
      <span {...attrs()}>
        <span>{local.children}</span>
        <button type="button" class="chip-remove" aria-label={local.removeLabel ?? "Remove"} title={local.removeLabel ?? "Remove"} onClick={() => local.onRemove?.()}>
          <X size={12} />
        </button>
      </span>
    </Show>
  )
}

export { Chip }
export type { ChipProps, ChipTone }

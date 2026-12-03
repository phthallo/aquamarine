import type { JSX } from "solid-js"
import { splitProps } from "solid-js"

import { cn } from "~/lib/utils"

type IconButtonSize = "sm" | "md" | "touch"

type IconButtonProps = Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> & {
  label: string
  pressed?: boolean
  size?: IconButtonSize
}

const IconButton = (props: IconButtonProps) => {
  const [local, others] = splitProps(props, ["label", "pressed", "size", "class", "title", "type"])
  return (
    <button
      type={local.type ?? "button"}
      class={cn("icon-btn", local.class)}
      data-size={local.size ?? "md"}
      aria-label={local.label}
      title={local.title ?? local.label}
      aria-pressed={local.pressed === undefined ? undefined : local.pressed}
      {...others}
    />
  )
}

export { IconButton }
export type { IconButtonProps, IconButtonSize }

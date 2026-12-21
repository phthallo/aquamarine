import type { JSX, ValidComponent } from "solid-js"
import { splitProps } from "solid-js"

import type { PolymorphicProps } from "@kobalte/core"
import * as SwitchPrimitive from "@kobalte/core/switch"

import { cn } from "~/lib/utils"

type SwitchProps = SwitchPrimitive.SwitchRootProps & { class?: string | undefined }

// Positioned, so Kobalte's hidden input is placed inside the switch: focus
// and scrollIntoView then scroll the pane the switch is in.
const Switch = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, SwitchProps>
) => {
  const [local, others] = splitProps(props as SwitchProps, ["class"])
  return <SwitchPrimitive.Root class={cn("relative", local.class)} {...others} />
}

type SwitchControlProps = SwitchPrimitive.SwitchControlProps & {
  class?: string | undefined
  children?: JSX.Element
  size?: "sm" | "md"
  // Accessible name for a switch with no SwitchLabel.
  label?: string | undefined
  // Id of the input, for a <label for> outside the switch.
  inputId?: string | undefined
}

const SwitchControl = <T extends ValidComponent = "input">(
  props: PolymorphicProps<T, SwitchControlProps>
) => {
  const [local, others] = splitProps(props as SwitchControlProps, ["class", "children", "size", "label", "inputId"])
  return (
    <>
      <SwitchPrimitive.Input
        {...(local.inputId !== undefined && { id: local.inputId })}
        aria-label={local.label}
        class={cn(
          "[&:focus-visible+div]:outline-2 [&:focus-visible+div]:outline-offset-2 [&:focus-visible+div]:outline-(--focus)",
          local.class
        )}
      />
      <SwitchPrimitive.Control
        class={cn(
          "group inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-md border-2 border-transparent bg-input transition-[color,background-color,box-shadow] data-[size=sm]:h-5 data-[size=sm]:w-9 data-[disabled]:cursor-default data-[checked]:bg-primary data-[disabled]:bg-(--key) data-[disabled]:data-[checked]:bg-(--key-pressed)",
          local.class
        )}
        data-size={local.size ?? "md"}
        {...others}
      >
        {local.children}
      </SwitchPrimitive.Control>
    </>
  )
}

type SwitchThumbProps = SwitchPrimitive.SwitchThumbProps & { class?: string | undefined }

const SwitchThumb = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, SwitchThumbProps>
) => {
  const [local, others] = splitProps(props as SwitchThumbProps, ["class"])
  return (
    <SwitchPrimitive.Thumb
      class={cn(
        "pointer-events-none block size-5 translate-x-0 rounded-sm bg-background ring-0 transition-transform group-data-[disabled]:bg-(--ink-3) data-[checked]:translate-x-5 group-data-[size=sm]:size-4 group-data-[size=sm]:data-[checked]:translate-x-4",
        local.class
      )}
      {...others}
    />
  )
}

type SwitchLabelProps = SwitchPrimitive.SwitchLabelProps & { class?: string | undefined }

const SwitchLabel = <T extends ValidComponent = "label">(
  props: PolymorphicProps<T, SwitchLabelProps>
) => {
  const [local, others] = splitProps(props as SwitchLabelProps, ["class"])
  return (
    <SwitchPrimitive.Label
      class={cn(
        "text-sm font-medium leading-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-70",
        local.class
      )}
      {...others}
    />
  )
}

// A hint under the switch, read as the switch's description.
const SwitchDescription = SwitchPrimitive.Description

export { Switch, SwitchControl, SwitchThumb, SwitchLabel, SwitchDescription }

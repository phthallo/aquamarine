// Which button where:
// - Buttons are flat: default (accent fill), outline and secondary (a 1px
//   border) and destructive. One accent button per area, for its main action.
// - Header toolbars use outline for secondary actions: view pickers,
//   filters and OverflowMenu actions alike.
// - Icon-only controls are ghost circles: IconButton, a "More" trigger,
//   steppers, and a header button whose label folds away in a small tile.
//   A folded filter that is set keeps the 1px pressed edge.
// - Ghost with a label is for low-rank actions in rows, cards and dialogs
//   (Dismiss, Undo, Restore), not for header actions.
// - Pressed buttons take the pressed fill; latched ones (aria-pressed) take
//   it with a 1px edge. Those state rules sit with .btn in application.css,
//   under .ui-key.
// - AI entry points take the style of their neighbours, never a style of
//   their own.
// - Colours come from the theme tokens in ui.css, never literal values.
import type { JSX, ValidComponent } from "solid-js"
import { splitProps } from "solid-js"

import * as ButtonPrimitive from "@kobalte/core/button"
import type { PolymorphicProps } from "@kobalte/core/polymorphic"
import type { VariantProps } from "class-variance-authority"
import { cva } from "class-variance-authority"

import { cn } from "~/lib/utils"

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-(--radius-key) border border-transparent font-(--btn-weight) transition-[color,background-color,box-shadow,filter] duration-150 ease-out disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        // Brightened on hover, like .btn-primary and .btn-danger.
        default: "ui-key-accent bg-primary text-primary-foreground hover:brightness-[1.08]",
        destructive: "ui-key-danger bg-destructive text-destructive-foreground hover:brightness-[1.08]",
        "danger-quiet": "bg-transparent text-[color:var(--danger)] hover:bg-accent disabled:text-(--ink-3)",
        // Preflight is not loaded, so the backgrounds are explicit.
        // The ink mixes into the opaque fill, like .btn:hover.
        outline: "border-(--line-strong) bg-(--bg) text-(--ink) hover:bg-[color-mix(in_srgb,var(--ink)_6%,var(--bg))] aria-pressed:bg-selected aria-pressed:text-selected-foreground",
        secondary: "border-(--line-strong) bg-(--bg) text-(--ink) hover:bg-[color-mix(in_srgb,var(--ink)_6%,var(--bg))] aria-pressed:bg-selected aria-pressed:text-selected-foreground",
        ghost: "bg-transparent text-(--ink-2) hover:bg-accent hover:text-accent-foreground disabled:text-(--ink-3) aria-pressed:bg-selected aria-pressed:text-selected-foreground aria-pressed:shadow-[inset_0_0_0_1px_var(--line-strong)]",
        // Colours and hover come from .link in application.css, which
        // extensions/ui.js emits too.
        link: "link"
      },
      size: {
        // Sizes come from the --btn-* tokens in application.css, shared with .btn.
        default: "h-(--btn-h) px-(--btn-pad) text-(length:--btn-text)",
        sm: "h-(--btn-h-sm) px-(--btn-pad-sm) text-(length:--btn-text-sm)",
        lg: "h-(--btn-h-lg) px-(--btn-pad) text-(length:--btn-text)",
        icon: "size-(--btn-h)"
      }
    },
    // After the sizes, so an inline link drops the button height and padding.
    compoundVariants: [
      { variant: "link", class: "h-auto p-0" },
      // .ui-key takes the shared state rules in application.css; icon-only buttons are circles.
      { variant: ["default", "destructive", "outline", "secondary"], size: ["default", "sm", "lg"], class: "ui-key" },
      { variant: ["default", "destructive", "outline", "secondary"], size: "icon", class: "rounded-full" }
    ],
    defaultVariants: {
      variant: "default",
      size: "default"
    }
  }
)

type LinkTone = "accent" | "quiet" | "danger" | "warn"

type ButtonProps<T extends ValidComponent = "button"> = ButtonPrimitive.ButtonRootProps<T> &
  VariantProps<typeof buttonVariants> & {
    class?: string | undefined
    children?: JSX.Element
    // Text colour of variant="link".
    tone?: LinkTone
  }

const Button = <T extends ValidComponent = "button">(
  props: PolymorphicProps<T, ButtonProps<T>>
) => {
  const [local, others] = splitProps(props as ButtonProps, ["variant", "tone", "size", "class"])
  return (
    <ButtonPrimitive.Root
      class={cn(buttonVariants({ variant: local.variant, size: local.size }), local.class)}
      data-variant={local.variant ?? "default"}
      data-tone={local.variant === "link" ? local.tone ?? "accent" : undefined}
      {...others}
    />
  )
}

export { Button, buttonVariants }
export type { ButtonProps }

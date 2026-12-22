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
import { createEffect, createMemo, onCleanup, splitProps } from "solid-js"

import * as ButtonPrimitive from "@kobalte/core/button"
import type { PolymorphicProps } from "@kobalte/core/polymorphic"
import type { VariantProps } from "class-variance-authority"
import { cva } from "class-variance-authority"

import { cn } from "~/lib/utils"
import { tip } from "~/ui/tip"

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-(--radius-key) border border-transparent font-(--btn-weight) transition-[color,background-color,box-shadow,filter] duration-150 ease-out disabled:pointer-events-none data-disabled:cursor-default [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        // Brightened on hover, like .btn-primary and .btn-danger.
        default: "ui-key-accent bg-primary text-primary-foreground hover:brightness-[1.08]",
        destructive: "ui-key-danger bg-destructive text-destructive-foreground hover:brightness-[1.08]",
        "danger-quiet": "bg-transparent text-[color:var(--danger)] hover:bg-accent data-disabled:text-(--ink-3) data-disabled:hover:bg-transparent",
        // Preflight is not loaded, so the backgrounds are explicit.
        // The ink mixes into the opaque fill, like .btn:hover.
        outline: "border-(--line-strong) bg-(--bg) text-(--ink) hover:bg-[color-mix(in_srgb,var(--ink)_6%,var(--bg))] aria-pressed:bg-selected aria-pressed:text-selected-foreground",
        secondary: "border-(--line-strong) bg-(--bg) text-(--ink) hover:bg-[color-mix(in_srgb,var(--ink)_6%,var(--bg))] aria-pressed:bg-selected aria-pressed:text-selected-foreground",
        ghost: "bg-transparent text-(--ink-2) hover:bg-accent hover:text-accent-foreground data-disabled:text-(--ink-3) data-disabled:hover:bg-transparent data-disabled:hover:text-(--ink-3) aria-pressed:bg-selected aria-pressed:text-selected-foreground aria-pressed:shadow-[inset_0_0_0_1px_var(--line-strong)]",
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

// `title` on a disabled button says why it is disabled. A browser hides the
// title of a `disabled` button from the pointer and the keyboard, so that one
// is aria-disabled instead: it takes focus and shows the reason, and a press
// does nothing else.
const Button = <T extends ValidComponent = "button">(
  props: PolymorphicProps<T, ButtonProps<T>>
) => {
  const [local, others] = splitProps(
    props as ButtonProps<"button"> & Pick<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "ref" | "title" | "disabled" | "onClick" | "aria-label" | "aria-disabled">,
    ["variant", "tone", "size", "class", "ref", "title", "disabled", "onClick", "aria-disabled"]
  )
  // An icon's title can be only its name again. A memo, so that props computed
  // again with the same reason don't hide its tooltip.
  const reason = createMemo(() => (local.disabled && local.title !== others["aria-label"] && local.title) || undefined)
  let el!: HTMLButtonElement
  // A finger or an e-ink pen gets no tooltip, so its tap shows the reason as a note.
  let tapped = false
  const down = (e: PointerEvent) => { tapped = e.pointerType !== "mouse" }
  createEffect(() => {
    if (!reason()) return
    tip(el, () => reason() ?? "")
    el.addEventListener("pointerdown", down)
    onCleanup(() => el.removeEventListener("pointerdown", down))
  })
  const explained = (): JSX.ButtonHTMLAttributes<HTMLButtonElement> & { "data-disabled"?: string } => {
    const why = reason()
    if (!why) return local["aria-disabled"] === undefined ? {} : { "aria-disabled": local["aria-disabled"] }
    return { "aria-disabled": "true", "data-disabled": "", "aria-description": why }
  }
  const click = (e: MouseEvent & { currentTarget: HTMLButtonElement; target: Element }) => {
    const why = reason()
    if (why) {
      e.preventDefault()
      e.stopPropagation()
      if (tapped) void import("../notify").then((m) => m.notice({ kind: "warning", text: why }))
      tapped = false
      return
    }
    const run = local.onClick
    if (typeof run === "function") run(e)
    else run?.[0](run[1], e)
  }
  return (
    <ButtonPrimitive.Root
      ref={(node: HTMLButtonElement) => {
        el = node
        if (typeof local.ref === "function") local.ref(node)
      }}
      class={cn(buttonVariants({ variant: local.variant, size: local.size }), local.class)}
      data-variant={local.variant ?? "default"}
      data-tone={local.variant === "link" ? local.tone ?? "accent" : undefined}
      {...others}
      title={reason() ? undefined : local.title}
      disabled={!!local.disabled && !reason()}
      onClick={click}
      {...explained()}
    />
  )
}

export { Button, buttonVariants }
export type { ButtonProps }

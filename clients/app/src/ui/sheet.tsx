import { createEffect, createSignal, onCleanup, Show, type JSX } from "solid-js"

import * as DialogPrimitive from "@kobalte/core/dialog"
import { X } from "lucide-solid"

import { cn } from "~/lib/utils"
import { IconButton } from "~/ui/icon-button"
import { useMedia } from "~/ui/responsive"

import "../styles/sheet.css"

// Wide windows show a sheet along the right edge; narrower ones along the
// bottom (WIDE_WIDTH in responsive.ts).
const WIDE = "(min-width: 1100px)"

// A record or an answer shown beside the screen without taking it over:
// no scrim, the page stays usable, and focus stays where it was, such as
// in the composer that made the record. Escape inside it and Close close
// it. `avoid` is an element it stops above, such as that composer, so the
// box stays in view. Colours and sizes come from the `--uc-*` tokens in
// sheet.css.
export function Sheet(props: {
  open: boolean
  onClose: () => void
  // Names the sheet for screen readers, and heads it unless `head` is given.
  title: string
  head?: JSX.Element
  children?: JSX.Element
  // The buttons along its foot.
  actions?: JSX.Element
  avoid?: (() => Element | undefined) | undefined
  class?: string
}) {
  const wide = useMedia(WIDE)
  const [lift, setLift] = createSignal(0)
  let content: HTMLElement | undefined
  createEffect(() => {
    if (!props.open) return
    const target = props.avoid?.()
    if (!target) { setLift(0); return }
    const place = () => {
      const r = target.getBoundingClientRect()
      if (!r.height) { setLift(0); return }
      // A side sheet stops above the box only where the box is under it.
      const left = content?.getBoundingClientRect().left ?? (wide() ? innerWidth - 420 : 0)
      setLift(r.right > left ? Math.max(0, innerHeight - r.top) : 0)
    }
    place()
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null
    observer?.observe(target)
    addEventListener("resize", place)
    onCleanup(() => { observer?.disconnect(); removeEventListener("resize", place) })
  })
  return (
    <DialogPrimitive.Root open={props.open} onOpenChange={(open) => { if (!open) props.onClose() }} modal={false}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content ref={(el) => (content = el)}
          class={cn("uc-sheet-panel", props.class)} data-side={wide() ? "right" : "bottom"} data-nonmodal="" style={`--uc-sheet-lift: ${lift()}px`}
          aria-label={props.title}
          onOpenAutoFocus={(e: Event) => e.preventDefault()}
          onCloseAutoFocus={(e: Event) => e.preventDefault()}
          onInteractOutside={(e: Event) => e.preventDefault()}>
          <div class="uc-sheet-head">
            <Show when={props.head} fallback={<DialogPrimitive.Title class="uc-sheet-title">{props.title}</DialogPrimitive.Title>}>{props.head}</Show>
            <DialogPrimitive.CloseButton as={IconButton} label="Close" size="sm" class="uc-sheet-close"><X size={16} aria-hidden="true" /></DialogPrimitive.CloseButton>
          </div>
          <div class="uc-sheet-body">{props.children}</div>
          <Show when={props.actions}><div class="uc-sheet-actions">{props.actions}</div></Show>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

import { Show, type JSX } from "solid-js"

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
// in a write box. Escape inside it and Close close it. Colours and sizes come
// from the `--uc-*` tokens in sheet.css.
export function Sheet(props: {
  open: boolean
  onClose: () => void
  // Names the sheet for screen readers, and heads it unless `head` is given.
  title: string
  head?: JSX.Element
  children?: JSX.Element
  // The buttons along its foot.
  actions?: JSX.Element
  class?: string
}) {
  const wide = useMedia(WIDE)
  return (
    <DialogPrimitive.Root open={props.open} onOpenChange={(open) => { if (!open) props.onClose() }} modal={false}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          class={cn("uc-sheet-panel", props.class)} data-side={wide() ? "right" : "bottom"} data-nonmodal=""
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

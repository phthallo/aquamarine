import type { Component, JSX, ValidComponent } from "solid-js"
import { createSignal, onCleanup, Show, splitProps } from "solid-js"
import { render } from "solid-js/web"

import * as DialogPrimitive from "@kobalte/core/dialog"
import type { PolymorphicProps } from "@kobalte/core/polymorphic"
import { X } from "lucide-solid"

import { cn } from "~/lib/utils"
import { Button } from "~/ui/button"
import { IconButton } from "~/ui/icon-button"
import { NARROW, useMedia } from "~/ui/responsive"

const Dialog = DialogPrimitive.Root

const DialogPortal: Component<DialogPrimitive.DialogPortalProps> = (props) => {
  const [, rest] = splitProps(props, ["children"])
  return (
    <DialogPrimitive.Portal {...rest}>
      <div class="fixed inset-0 z-(--z-modal) flex items-start justify-center sm:items-center">
        {props.children}
      </div>
    </DialogPrimitive.Portal>
  )
}

type DialogOverlayProps<T extends ValidComponent = "div"> =
  DialogPrimitive.DialogOverlayProps<T> & { class?: string | undefined }

const DialogOverlay = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, DialogOverlayProps<T>>
) => {
  const [, rest] = splitProps(props as DialogOverlayProps, ["class"])
  return (
    <DialogPrimitive.Overlay
      class={cn(
        "fixed inset-0 z-(--z-modal) bg-(--scrim) duration-150 ease-out data-[expanded]:animate-in data-[closed]:animate-out data-[closed]:fade-out-0 data-[expanded]:fade-in-0",
        props.class
      )}
      {...rest}
    />
  )
}

// Asks to close the dialog, as Escape does, so an editor asks about what is unsaved.
const DialogCancel = (props: { label?: string | undefined; variant: "outline" | "ghost"; size?: "default" | "sm" | undefined }) => (
  <DialogPrimitive.CloseButton as={Button} class="cancel" variant={props.variant} size={props.size} aria-label={props.label ?? "Cancel"}>{props.label ?? "Cancel"}</DialogPrimitive.CloseButton>
)

const FOCUSABLE = ":is(input, textarea, select, button):not(:disabled), a[href], [contenteditable=true], [tabindex='0']"

type DialogContentProps<T extends ValidComponent = "div"> =
  DialogPrimitive.DialogContentProps<T> & {
    class?: string | undefined
    children?: JSX.Element
    closeButton?: boolean
    // "launcher": the palette, search and AI bar. A field across the top, no
    // close button (Escape and the backdrop close it), pinned near the top.
    variant?: "default" | "launcher"
    // Below NARROW, fill the screen with a header holding Cancel and
    // `sheetAction`. Defaults to on, except for the launcher and for dialogs
    // without a close button: a confirm's own buttons are its only way out.
    sheet?: boolean
    // The label of the dialog's main action in the sheet header, which
    // submits the dialog's form. Without it the header holds only Close.
    sheetAction?: string | undefined
  }

const LAUNCHER =
  "launcher flex flex-col max-w-[640px] max-h-[76vh] overflow-hidden gap-0 p-0 top-[12vh] translate-y-0 data-[expanded]:animate-none data-[closed]:animate-none"

const DialogContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, DialogContentProps<T>>
) => {
  const [local, rest] = splitProps(props as DialogContentProps, ["class", "children", "closeButton", "variant", "sheet", "sheetAction", "onOpenAutoFocus", "onCloseAutoFocus"])
  const launcher = () => props.variant === "launcher"
  const narrow = useMedia(NARROW)
  const sheet = () => narrow() && (local.sheet ?? (!launcher() && local.closeButton !== false))
  // Through the form's own submit button, so it does nothing while that is disabled.
  const submit = (e: MouseEvent) => {
    const form = (e.currentTarget as HTMLElement).closest("[role=dialog]")?.querySelector("form")
    const button = form?.querySelector<HTMLButtonElement>("button[type=submit]")
    if (button) button.click()
    else form?.requestSubmit()
  }
  // The header action is disabled whenever the form's own submit button is,
  // and filled only when that is.
  const [blocked, setBlocked] = createSignal(false)
  const [outline, setOutline] = createSignal(false)
  const watchSubmit = (el: HTMLElement) => {
    let observer: MutationObserver | undefined
    let disposed = false
    // The button is attached to the dialog only after the ref runs.
    queueMicrotask(() => {
      const dialog = el.closest("[role=dialog]")
      if (disposed || !dialog) return
      const read = () => {
        const button = dialog.querySelector<HTMLButtonElement>("form button[type=submit]")
        setBlocked(!!button?.disabled)
        setOutline(button?.dataset.variant === "outline")
      }
      read()
      observer = new MutationObserver(read)
      observer.observe(dialog, { subtree: true, childList: true, attributes: true, attributeFilter: ["disabled", "data-variant"] })
    })
    onCleanup(() => { disposed = true; observer?.disconnect() })
  }
  // Kobalte hands focus back to a DialogTrigger on close. A dialog opened
  // without one (an editor, capture) sends it back to what had it on open,
  // unless whatever closed the dialog moved it somewhere else.
  let before: HTMLElement | null = null
  const opened = (e: Event) => {
    before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    local.onOpenAutoFocus?.(e)
    if (e.defaultPrevented || !sheet()) return
    // The header is first in the order of focus, as on screen, but the dialog
    // opens on its content.
    e.preventDefault()
    const dialog = e.currentTarget as HTMLElement
    const first = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].find((el) => !el.closest(".sheet-head") && el.checkVisibility?.() !== false)
    ;(first ?? dialog).focus({ preventScroll: true })
  }
  const closed = (e: Event) => {
    local.onCloseAutoFocus?.(e)
    queueMicrotask(() => {
      const at = document.activeElement
      if ((!at || at === document.body) && before?.isConnected) before.focus()
    })
  }
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        class={cn(
          // Centering uses the translate property, so the enter and exit keyframes only fade and scale.
          "fixed left-1/2 top-1/2 z-(--z-modal) grid max-h-dvh w-full max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto border border-transparent bg-background p-6 shadow-lg duration-200 ease-out data-[expanded]:animate-in data-[closed]:animate-out data-[closed]:duration-150 data-[closed]:fade-out-0 data-[expanded]:fade-in-0 data-[closed]:zoom-out-[0.98] data-[expanded]:zoom-in-[0.96] sm:rounded-xl",
          launcher() && LAUNCHER,
          // A confirm on a phone stays a card, clear of the screen's edges,
          // and no card covers the whole height of the window.
          !launcher() && !sheet() && "w-[calc(100%-2rem)] max-h-[85dvh] rounded-xl",
          props.class
        )}
        data-fullscreen={sheet() ? "" : undefined}
        data-dialog=""
        onOpenAutoFocus={opened}
        onCloseAutoFocus={closed}
        {...rest}
      >
        <Show when={sheet()}>
          <div class="sheet-head">
            <DialogCancel variant="ghost" label={local.sheetAction ? "Cancel" : "Close"} />
            <Show when={local.sheetAction}>
              <Button class="sheet-action" variant={outline() ? "outline" : "default"} onClick={submit} disabled={blocked()} ref={watchSubmit}>{local.sheetAction}</Button>
            </Show>
          </div>
        </Show>
        {props.children}
        <Show when={!sheet() && (props.closeButton ?? !launcher())}>
        <DialogPrimitive.CloseButton as={IconButton} label="Close" aria-label="Close" size="sm" class="absolute right-4 top-4 pointer-coarse:right-2 pointer-coarse:top-2">
          <X size={16} />
        </DialogPrimitive.CloseButton>
        </Show>
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

type DialogTitleProps<T extends ValidComponent = "h2"> = DialogPrimitive.DialogTitleProps<T> & {
  class?: string | undefined
}

const DialogTitle = <T extends ValidComponent = "h2">(
  props: PolymorphicProps<T, DialogTitleProps<T>>
) => {
  const [, rest] = splitProps(props as DialogTitleProps, ["class"])
  return (
    <DialogPrimitive.Title
      class={cn("text-xl font-semibold leading-none tracking-tight", props.class)}
      {...rest}
    />
  )
}

type DialogDescriptionProps<T extends ValidComponent = "p"> =
  DialogPrimitive.DialogDescriptionProps<T> & {
    class?: string | undefined
  }

const DialogDescription = <T extends ValidComponent = "p">(
  props: PolymorphicProps<T, DialogDescriptionProps<T>>
) => {
  const [, rest] = splitProps(props as DialogDescriptionProps, ["class"])
  return (
    <DialogPrimitive.Description
      class={cn("text-sm text-muted-foreground", props.class)}
      {...rest}
    />
  )
}

// Mounts a dialog outside any screen and resolves with the value passed to
// close, which also unmounts it. Only the first close counts.
function openDialog<T = void>(view: (close: (value: T) => void) => JSX.Element): Promise<T> {
  return new Promise((resolve) => {
    let done = false
    const dispose = render(() => view((value) => {
      if (done) return
      done = true
      queueMicrotask(dispose)
      resolve(value)
    }), document.createElement("div"))
  })
}

export {
  Dialog,
  DialogCancel,
  DialogContent,
  DialogTitle,
  DialogDescription,
  openDialog
}

import type { Component, JSX, ValidComponent } from "solid-js"
import { Show, splitProps } from "solid-js"
import { render } from "solid-js/web"

import * as DialogPrimitive from "@kobalte/core/dialog"
import type { PolymorphicProps } from "@kobalte/core/polymorphic"

import { cn } from "~/lib/utils"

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
        "fixed inset-0 z-(--z-modal) bg-background/80 duration-150 ease-out data-[expanded]:animate-in data-[closed]:animate-out data-[closed]:fade-out-0 data-[expanded]:fade-in-0",
        props.class
      )}
      {...rest}
    />
  )
}

type DialogContentProps<T extends ValidComponent = "div"> =
  DialogPrimitive.DialogContentProps<T> & {
    class?: string | undefined
    children?: JSX.Element
    closeButton?: boolean
    // "launcher": the palette, search and AI bar. A field across the top, no
    // close button (Escape and the backdrop close it), pinned near the top.
    variant?: "default" | "launcher"
  }

const LAUNCHER =
  "launcher flex flex-col max-w-[640px] max-h-[76vh] overflow-hidden gap-0 p-0 top-[12vh] translate-y-0 data-[expanded]:animate-none data-[closed]:animate-none"

const DialogContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, DialogContentProps<T>>
) => {
  const [local, rest] = splitProps(props as DialogContentProps, ["class", "children", "closeButton", "variant", "onOpenAutoFocus", "onCloseAutoFocus"])
  const launcher = () => props.variant === "launcher"
  // Kobalte hands focus back to a DialogTrigger on close. A dialog opened
  // without one (an editor, capture) sends it back to what had it on open,
  // unless whatever closed the dialog moved it somewhere else.
  let before: HTMLElement | null = null
  const opened = (e: Event) => {
    before = document.activeElement instanceof HTMLElement ? document.activeElement : null
    local.onOpenAutoFocus?.(e)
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
          "fixed left-1/2 top-1/2 z-(--z-modal) grid max-h-screen w-full max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto border bg-background p-6 shadow-lg duration-200 ease-out data-[expanded]:animate-in data-[closed]:animate-out data-[closed]:duration-150 data-[closed]:fade-out-0 data-[expanded]:fade-in-0 data-[closed]:zoom-out-[0.98] data-[expanded]:zoom-in-[0.96] sm:rounded-lg",
          launcher() && LAUNCHER,
          props.class
        )}
        onOpenAutoFocus={opened}
        onCloseAutoFocus={closed}
        {...rest}
      >
        {props.children}
        <Show when={props.closeButton ?? !launcher()}>
        <DialogPrimitive.CloseButton class="absolute right-4 top-4 inline-flex size-6 cursor-pointer appearance-none items-center justify-center rounded-sm border-0 bg-transparent p-0 text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground disabled:pointer-events-none">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="size-4"
          >
            <path d="M18 6l-12 12" />
            <path d="M6 6l12 12" />
          </svg>
          <span class="sr-only">Close</span>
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
  DialogContent,
  DialogTitle,
  DialogDescription,
  openDialog
}

import type { Component, ValidComponent } from "solid-js"
import { createSignal, onCleanup, splitProps } from "solid-js"

import type { PolymorphicProps } from "@kobalte/core/polymorphic"
import * as PopoverPrimitive from "@kobalte/core/popover"

import { cn } from "~/lib/utils"
import { arrowKeys, tabStops } from "./arrow_keys"
import { menuPadding } from "./safe_edges"

const PopoverTrigger = PopoverPrimitive.Trigger

const Popover: Component<PopoverPrimitive.PopoverRootProps> = (props) => {
  return <PopoverPrimitive.Root gutter={4} overflowPadding={menuPadding()} {...props} />
}

type PopoverContentProps<T extends ValidComponent = "div"> =
  PopoverPrimitive.PopoverContentProps<T> & {
    class?: string | undefined
    // Where to mount it instead of the body, such as the dialog it opens in.
    mount?: Node | undefined
    // A popover that works as a menu or a row of buttons: the arrow keys,
    // Home and End move between them, and Tab past either end closes it.
    arrowKeys?: boolean | undefined
    // A popover that holds a form: Tab and Shift+Tab go round its controls,
    // as in a dialog, so nothing typed is lost to a close on focus outside.
    trapFocus?: boolean | undefined
    onKeyDown?: ((e: KeyboardEvent) => void) | undefined
  }

function wrapTab(e: KeyboardEvent, content: HTMLElement) {
  if (e.key !== "Tab" || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return
  const stops = tabStops(content)
  const target = e.target as HTMLElement
  const edge = e.shiftKey ? stops[0] : stops.at(-1)
  if (stops.length && target !== edge && stops.includes(target)) return
  e.preventDefault()
  ;(e.shiftKey ? stops.at(-1) : stops[0])?.focus()
}

// Menu-like popovers only: one that holds a form may lose what was typed in
// it when it closes.
function keys(e: KeyboardEvent, content: HTMLElement) {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return
  if (e.key !== "Tab") return void arrowKeys(e, content)
  // The content is portalled to the end of the page, so Tab past its last
  // stop would leave the focus nowhere. It closes as Escape does instead,
  // which puts the focus back on the trigger. A filled search field keeps
  // its Escape for clearing the search.
  const target = e.target as HTMLElement
  if (target instanceof HTMLInputElement && target.value) return
  const stops = tabStops(content)
  if (stops.indexOf(target) !== (e.shiftKey ? 0 : stops.length - 1)) return
  e.preventDefault()
  content.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
}

const PopoverContent = <T extends ValidComponent = "div">(
  props: PolymorphicProps<T, PopoverContentProps<T>>
) => {
  const [local, others] = splitProps(props as PopoverContentProps, ["class", "mount", "arrowKeys", "trapFocus", "onKeyDown"])
  return (
    <PopoverPrimitive.Portal {...(local.mount !== undefined && { mount: local.mount })}>
      <PopoverPrimitive.Content
        onKeyDown={(e: KeyboardEvent & { currentTarget: HTMLElement }) => {
          local.onKeyDown?.(e)
          if (local.arrowKeys) keys(e, e.currentTarget)
          else if (local.trapFocus) wrapTab(e, e.currentTarget)
        }}
        class={cn(
          "z-(--z-popover) w-72 origin-[var(--kb-popover-content-transform-origin)] rounded-lg border border-transparent bg-popover p-(--card-pad) text-popover-foreground shadow-md outline-none duration-100 ease-out data-[expanded]:animate-in data-[closed]:animate-out data-[closed]:duration-150 data-[closed]:fade-out-0 data-[expanded]:fade-in-0 data-[closed]:zoom-out-[0.97] data-[expanded]:zoom-in-95",
          local.class
        )}
        {...others}
      />
    </PopoverPrimitive.Portal>
  )
}

// A popover that also shows while a mouse rests on its trigger or on it.
// Spread `root`, `trigger` and `content` onto the three parts. Shown by
// hovering, it leaves the focus where it is. A click, a tap or the keyboard
// moves the focus into it, and it stays until closed the same way or with Escape.
function createHoverPopover() {
  const [open, setOpen] = createSignal(false)
  let pinned = false
  let pressing = false
  let returnFocus = false
  let timer: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(timer))
  const mouse = (e: PointerEvent, on: boolean) => {
    if (e.pointerType !== "mouse" || pinned) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      returnFocus = false
      setOpen(on)
    }, on ? 0 : 150)
  }
  const onOpenChange = (next: boolean) => {
    clearTimeout(timer)
    const click = pressing
    pressing = false
    // A click on a popover opened by hovering keeps it open.
    if (!next && click && !pinned) {
      pinned = true
      return
    }
    returnFocus = pinned
    pinned = next
    setOpen(next)
  }
  const hover = {
    onPointerEnter: (e: PointerEvent) => mouse(e, true),
    onPointerLeave: (e: PointerEvent) => mouse(e, false),
  }
  return {
    root: { get open() { return open() }, onOpenChange },
    trigger: { ...hover, onPointerDown: () => { pressing = true } },
    content: {
      ...hover,
      onOpenAutoFocus: (e: Event) => { if (!pinned) e.preventDefault() },
      onCloseAutoFocus: (e: Event) => { if (!returnFocus) e.preventDefault() },
    },
  }
}

export { Popover, PopoverTrigger, PopoverContent, createHoverPopover }

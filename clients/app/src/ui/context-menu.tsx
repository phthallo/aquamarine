import type { JSX, ValidComponent } from "solid-js"
import { createSignal, onCleanup, splitProps } from "solid-js"

import * as ContextMenuPrimitive from "@kobalte/core/context-menu"
import { useMenuContext } from "@kobalte/core/menu"
import type { PolymorphicProps } from "@kobalte/core/polymorphic"

import { cn } from "~/lib/utils"
import { nextTask } from "~/next_task"
import { MenuDeferProvider, createMenuDefer, useMenuDefer } from "~/ui/menu-defer"
import { menuItem, menuSubTrigger, menuSurface, useMenuSheet, useSubChevron, useSubPlacement } from "~/ui/menu-styles"
import { menuPadding } from "~/ui/safe_edges"

const ContextMenu = (props: ContextMenuPrimitive.ContextMenuRootProps) => <ContextMenuPrimitive.Root overflowPadding={menuPadding()} {...props} />

type TriggerProps<T extends ValidComponent = "div"> = ContextMenuPrimitive.ContextMenuTriggerProps<T> & { onPointerDown?: (e: PointerEvent) => void }

// A finger's hold opens the menu through ui/press.ts at the app's one hold
// time, as the `contextmenu` it sends on the lift. Kobalte's own long press
// starts at pointerdown unless the trigger is disabled then, so it is,
// for that one event.
const ContextMenuTrigger = <T extends ValidComponent = "div">(props: PolymorphicProps<T, TriggerProps<T>>) => {
  const [local, rest] = splitProps(props as TriggerProps, ["disabled", "onPointerDown"])
  const [finger, setFinger] = createSignal(false)
  const down = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") {
      setFinger(true)
      queueMicrotask(() => setFinger(false))
    }
    local.onPointerDown?.(e)
  }
  return <ContextMenuPrimitive.Trigger data-menu-hold disabled={local.disabled || finger()} onPointerDown={down} {...rest} />
}

const ContextMenuSub = (props: ContextMenuPrimitive.ContextMenuSubProps) => {
  const placement = useSubPlacement()
  return <ContextMenuPrimitive.Sub {...placement()} {...props} />
}

type ContentProps<T extends ValidComponent = "div"> = ContextMenuPrimitive.ContextMenuContentProps<T> & {
  class?: string | undefined
  // The record's title, on top of the menu where it is a sheet (phones).
  sheet?: string | undefined
}

const TEXT_FIELD = "textarea, [contenteditable]:not([contenteditable='false']), input:not([type=button], [type=checkbox], [type=color], [type=file], [type=hidden], [type=image], [type=radio], [type=range], [type=reset], [type=submit])"
const redispatched = new WeakSet<Event>()

// While a menu is open Kobalte sets pointer-events: none on the body, so a
// second right-click lands on <html>, no trigger sees it and the browser
// shows its own menu. This finds what was under the pointer and hands the
// click to it once the open menu has closed. Text fields keep the browser's
// menu. Rendered inside the content, so it listens only while the menu is shown.
function ReopenElsewhere() {
  const menu = useMenuContext()
  const reopen = (e: MouseEvent) => {
    if (redispatched.has(e)) return
    const body = document.body
    const blocked = body.style.pointerEvents
    body.style.pointerEvents = ""
    const target = document.elementFromPoint?.(e.clientX, e.clientY) ?? (e.target as Element)
    body.style.pointerEvents = blocked
    if (target.closest("[role=menu]")) { e.preventDefault(); return }
    menu.close(true)
    if (target.closest(TEXT_FIELD)) return
    e.preventDefault()
    e.stopPropagation()
    const { clientX, clientY, screenX, screenY } = e
    nextTask(() => {
      if (!target.isConnected) return
      const again = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, composed: true, button: 2, buttons: 2, clientX, clientY, screenX, screenY })
      redispatched.add(again)
      target.dispatchEvent(again)
    })
  }
  document.addEventListener("contextmenu", reopen, true)
  onCleanup(() => document.removeEventListener("contextmenu", reopen, true))
  return null
}

const ContextMenuContent = <T extends ValidComponent = "div">(props: PolymorphicProps<T, ContentProps<T>>) => {
  const [local, rest] = splitProps(props as ContentProps & { children?: JSX.Element }, ["class", "onCloseAutoFocus", "children", "sheet"])
  const menu = createMenuDefer()
  return (
    <MenuDeferProvider value={menu}>
      <ContextMenuPrimitive.Portal>
        <ContextMenuPrimitive.Content
          class={cn(menuSurface,local.class)}
          onCloseAutoFocus={(e: Event) => { local.onCloseAutoFocus?.(e); menu.closed() }}
          {...useMenuSheet(() => local.sheet)}
          {...rest}
        >
          <ReopenElsewhere />
          {local.children}
        </ContextMenuPrimitive.Content>
      </ContextMenuPrimitive.Portal>
    </MenuDeferProvider>
  )
}

type ItemProps<T extends ValidComponent = "div"> = ContextMenuPrimitive.ContextMenuItemProps<T> & { class?: string | undefined; danger?: boolean }

const ContextMenuItem = <T extends ValidComponent = "div">(props: PolymorphicProps<T, ItemProps<T>>) => {
  const [local, rest] = splitProps(props as ItemProps, ["class", "danger", "onSelect"])
  const defer = useMenuDefer()
  return (
    <ContextMenuPrimitive.Item
      class={menuItem(local.danger, local.class)}
      // An item that keeps the menu open gets no close to wait for.
      onSelect={() => { const run = local.onSelect; if (run) props.closeOnSelect === false ? run() : defer(run) }}
      {...rest}
    />
  )
}

type SeparatorProps<T extends ValidComponent = "hr"> = ContextMenuPrimitive.ContextMenuSeparatorProps<T> & { class?: string | undefined }

const ContextMenuSeparator = <T extends ValidComponent = "hr">(props: PolymorphicProps<T, SeparatorProps<T>>) => {
  const [, rest] = splitProps(props as SeparatorProps, ["class"])
  return <ContextMenuPrimitive.Separator class={cn("-mx-1 my-1 h-px bg-border", props.class)} {...rest} />
}

type SubTriggerProps<T extends ValidComponent = "div"> = ContextMenuPrimitive.ContextMenuSubTriggerProps<T> & {
  class?: string | undefined
  children?: JSX.Element
}

const ContextMenuSubTrigger = <T extends ValidComponent = "div">(props: PolymorphicProps<T, SubTriggerProps<T>>) => {
  const [, rest] = splitProps(props as SubTriggerProps, ["class", "children"])
  const chevron = useSubChevron()
  return (
    <ContextMenuPrimitive.SubTrigger
      class={cn(menuSubTrigger, props.class)}
      {...rest}
    >
      {props.children}
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class={chevron()}>
        <path d="M9 6l6 6l-6 6" />
      </svg>
    </ContextMenuPrimitive.SubTrigger>
  )
}

const ContextMenuSubContent = <T extends ValidComponent = "div">(props: PolymorphicProps<T, ContentProps<T>>) => {
  const [, rest] = splitProps(props as ContentProps, ["class"])
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.SubContent class={cn(menuSurface,props.class)} {...rest} />
    </ContextMenuPrimitive.Portal>
  )
}

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent
}

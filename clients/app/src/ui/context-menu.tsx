import type { JSX, ValidComponent } from "solid-js"
import { splitProps } from "solid-js"

import * as ContextMenuPrimitive from "@kobalte/core/context-menu"
import type { PolymorphicProps } from "@kobalte/core/polymorphic"

import { cn } from "~/lib/utils"
import { MenuDeferProvider, createMenuDefer, useMenuDefer } from "~/ui/menu-defer"

const ContextMenu = ContextMenuPrimitive.Root
const ContextMenuTrigger = ContextMenuPrimitive.Trigger
const ContextMenuSub = ContextMenuPrimitive.Sub

const content =
  "z-50 min-w-40 max-h-[70vh] overflow-y-auto origin-[var(--kb-menu-content-transform-origin)] rounded-md border bg-popover p-1 text-popover-foreground shadow-md duration-150 ease-out data-[expanded]:animate-in data-[closed]:animate-out data-[closed]:duration-100 data-[closed]:fade-out-0 data-[expanded]:fade-in-0 data-[closed]:zoom-out-[0.97] data-[expanded]:zoom-in-95"

type ContentProps<T extends ValidComponent = "div"> = ContextMenuPrimitive.ContextMenuContentProps<T> & { class?: string | undefined }

const ContextMenuContent = <T extends ValidComponent = "div">(props: PolymorphicProps<T, ContentProps<T>>) => {
  const [local, rest] = splitProps(props as ContentProps, ["class", "onCloseAutoFocus"])
  const menu = createMenuDefer()
  return (
    <MenuDeferProvider value={menu}>
      <ContextMenuPrimitive.Portal>
        <ContextMenuPrimitive.Content
          class={cn(content, local.class)}
          onCloseAutoFocus={(e: Event) => { local.onCloseAutoFocus?.(e); menu.closed() }}
          {...rest}
        />
      </ContextMenuPrimitive.Portal>
    </MenuDeferProvider>
  )
}

type ItemProps<T extends ValidComponent = "div"> = ContextMenuPrimitive.ContextMenuItemProps<T> & { class?: string | undefined }

const ContextMenuItem = <T extends ValidComponent = "div">(props: PolymorphicProps<T, ItemProps<T>>) => {
  const [local, rest] = splitProps(props as ItemProps, ["class", "onSelect"])
  const defer = useMenuDefer()
  return (
    <ContextMenuPrimitive.Item
      class={cn(
        "relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none transition-colors focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
        local.class
      )}
      // An item that keeps the menu open gets no close to wait for.
      onSelect={() => { const run = local.onSelect; if (run) props.closeOnSelect === false ? run() : defer(run) }}
      {...rest}
    />
  )
}

type SeparatorProps<T extends ValidComponent = "hr"> = ContextMenuPrimitive.ContextMenuSeparatorProps<T> & { class?: string | undefined }

const ContextMenuSeparator = <T extends ValidComponent = "hr">(props: PolymorphicProps<T, SeparatorProps<T>>) => {
  const [, rest] = splitProps(props as SeparatorProps, ["class"])
  return <ContextMenuPrimitive.Separator class={cn("-mx-1 my-1 h-px bg-muted", props.class)} {...rest} />
}

type SubTriggerProps<T extends ValidComponent = "div"> = ContextMenuPrimitive.ContextMenuSubTriggerProps<T> & {
  class?: string | undefined
  children?: JSX.Element
}

const ContextMenuSubTrigger = <T extends ValidComponent = "div">(props: PolymorphicProps<T, SubTriggerProps<T>>) => {
  const [, rest] = splitProps(props as SubTriggerProps, ["class", "children"])
  return (
    <ContextMenuPrimitive.SubTrigger
      class={cn(
        "flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none focus:bg-accent data-[expanded]:bg-accent",
        props.class
      )}
      {...rest}
    >
      {props.children}
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="ml-auto size-4">
        <path d="M9 6l6 6l-6 6" />
      </svg>
    </ContextMenuPrimitive.SubTrigger>
  )
}

const ContextMenuSubContent = <T extends ValidComponent = "div">(props: PolymorphicProps<T, ContentProps<T>>) => {
  const [, rest] = splitProps(props as ContentProps, ["class"])
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.SubContent class={cn(content, props.class)} {...rest} />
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

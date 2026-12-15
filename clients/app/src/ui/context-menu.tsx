import type { JSX, ValidComponent } from "solid-js"
import { splitProps } from "solid-js"

import * as ContextMenuPrimitive from "@kobalte/core/context-menu"
import type { PolymorphicProps } from "@kobalte/core/polymorphic"

import { cn } from "~/lib/utils"
import { MenuDeferProvider, createMenuDefer, useMenuDefer } from "~/ui/menu-defer"
import { menuItem, menuSubTrigger, menuSurface, useSubChevron, useSubPlacement } from "~/ui/menu-styles"

const ContextMenu = ContextMenuPrimitive.Root
const ContextMenuTrigger = ContextMenuPrimitive.Trigger
const ContextMenuSub = (props: ContextMenuPrimitive.ContextMenuSubProps) => {
  const placement = useSubPlacement()
  return <ContextMenuPrimitive.Sub {...placement()} {...props} />
}

type ContentProps<T extends ValidComponent = "div"> = ContextMenuPrimitive.ContextMenuContentProps<T> & { class?: string | undefined }

const ContextMenuContent = <T extends ValidComponent = "div">(props: PolymorphicProps<T, ContentProps<T>>) => {
  const [local, rest] = splitProps(props as ContentProps, ["class", "onCloseAutoFocus"])
  const menu = createMenuDefer()
  return (
    <MenuDeferProvider value={menu}>
      <ContextMenuPrimitive.Portal>
        <ContextMenuPrimitive.Content
          class={cn(menuSurface,local.class)}
          onCloseAutoFocus={(e: Event) => { local.onCloseAutoFocus?.(e); menu.closed() }}
          {...rest}
        />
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

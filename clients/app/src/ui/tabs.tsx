import type { JSX, ValidComponent } from "solid-js"
import { splitProps } from "solid-js"

import type { PolymorphicProps } from "@kobalte/core"
import * as TabsPrimitive from "@kobalte/core/tabs"

import { cn } from "~/lib/utils"

// Kobalte tabs: role=tablist/tab/tabpanel, arrow keys along the orientation,
// Home and End, and only the selected panel mounted.
const Tabs = TabsPrimitive.Root

type TabsListProps = TabsPrimitive.TabsListProps & { class?: string | undefined; children?: JSX.Element }

const TabsList = <T extends ValidComponent = "div">(props: PolymorphicProps<T, TabsListProps>) => {
  const [local, others] = splitProps(props as TabsListProps, ["class"])
  return <TabsPrimitive.List class={cn("tabs-list", local.class)} {...others} />
}

type TabsTriggerProps = TabsPrimitive.TabsTriggerProps & { class?: string | undefined; children?: JSX.Element }

const TabsTrigger = <T extends ValidComponent = "button">(props: PolymorphicProps<T, TabsTriggerProps>) => {
  const [local, others] = splitProps(props as TabsTriggerProps, ["class"])
  return <TabsPrimitive.Trigger class={cn("tabs-trigger", local.class)} {...others} />
}

type TabsContentProps = TabsPrimitive.TabsContentProps & { class?: string | undefined; children?: JSX.Element }

const TabsContent = <T extends ValidComponent = "div">(props: PolymorphicProps<T, TabsContentProps>) => {
  const [local, others] = splitProps(props as TabsContentProps, ["class"])
  return <TabsPrimitive.Content class={cn("tabs-content", local.class)} {...others} />
}

export { Tabs, TabsList, TabsTrigger, TabsContent }

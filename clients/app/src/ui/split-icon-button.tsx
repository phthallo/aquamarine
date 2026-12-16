import { For, type Component, type JSX } from "solid-js"
import { ChevronDown, type LucideProps } from "lucide-solid"

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/ui/dropdown-menu"
import { IconButton } from "~/ui/icon-button"
import { cn } from "~/lib/utils"

export interface SplitIconItem {
  label: string
  icon: Component<LucideProps>
  run: () => void
}

// A quiet icon button with a narrow chevron beside it that opens a menu of
// related actions, aligned to the chevron's right edge.
export const SplitIconButton = (props: {
  label: string
  menuLabel: string
  onClick: () => void
  items: SplitIconItem[]
  children: JSX.Element
  class?: string
}) => (
  <div class={cn("split-icon-btn", props.class)} role="group">
    <IconButton label={props.label} onClick={() => props.onClick()}>{props.children}</IconButton>
    <DropdownMenu placement="bottom-end">
      <DropdownMenuTrigger as={IconButton} label={props.menuLabel} class="split-icon-more">
        <ChevronDown size={12} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <For each={props.items}>{(item) => (
          <DropdownMenuItem onSelect={() => item.run()}>
            <item.icon size={14} aria-hidden="true" />
            {item.label}
          </DropdownMenuItem>
        )}</For>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
)

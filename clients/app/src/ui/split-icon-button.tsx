import { For, Show, type Component, type JSX } from "solid-js"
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
// related actions, aligned to the chevron's right edge. `labelled` shows the
// label as text after the icon, and the pair fills its row.
export const SplitIconButton = (props: {
  label: string
  menuLabel: string
  onClick: () => void
  items: SplitIconItem[]
  children: JSX.Element
  labelled?: boolean
  class?: string
}) => (
  <div class={cn("split-icon-btn", props.labelled && "labelled", props.class)} role="group">
    <Show when={props.labelled} fallback={<IconButton label={props.label} onClick={() => props.onClick()}>{props.children}</IconButton>}>
      <button type="button" class="icon-btn split-icon-text" onClick={() => props.onClick()}>
        {props.children}<span>{props.label}</span>
      </button>
    </Show>
    <DropdownMenu placement="bottom-end">
      <DropdownMenuTrigger as={IconButton} size={props.labelled ? "md" : "sm"} label={props.menuLabel} class="split-icon-more">
        <ChevronDown size={12} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <For each={props.items}>{(item) => (
          <DropdownMenuItem onSelect={() => item.run()}>
            <item.icon size={16} aria-hidden="true" />
            {item.label}
          </DropdownMenuItem>
        )}</For>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
)

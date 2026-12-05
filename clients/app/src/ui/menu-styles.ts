import { cn } from "~/lib/utils"

// Shared by the dropdown and context menus, their submenus and the overflow menu.
export const menuSurface =
  "z-(--z-popover) min-w-40 max-h-[70vh] overflow-y-auto origin-[var(--kb-menu-content-transform-origin)] rounded-md border bg-popover p-1 text-popover-foreground shadow-md duration-100 ease-out data-[expanded]:animate-in data-[closed]:animate-out data-[closed]:duration-150 data-[closed]:fade-out-0 data-[expanded]:fade-in-0 data-[closed]:zoom-out-[0.97] data-[expanded]:zoom-in-95"

// Spacing follows the density tokens: 32px rows at comfortable, 24px at compact.
const ROW = "min-h-[calc(var(--row)_-_8px)] gap-(--space) px-(--space) py-[calc(var(--space)_-_2px)]"

const ITEM =
  `relative flex cursor-default select-none items-center ${ROW} rounded-sm text-sm outline-none transition-colors focus:bg-(--option-active) focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50`

const DANGER = "text-[color:var(--danger)] focus:text-[color:var(--danger)]"

export const menuItem = (danger: boolean | undefined, extra?: string) => cn(ITEM, danger && DANGER, extra)

export const menuSubTrigger =
  `flex cursor-default select-none items-center ${ROW} rounded-sm text-sm outline-none focus:bg-(--option-active) data-[expanded]:bg-(--option-active)`

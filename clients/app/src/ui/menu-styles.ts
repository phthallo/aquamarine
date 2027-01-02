import { cn } from "~/lib/utils"
import { nextTask } from "~/next_task"
import { COARSE, NARROW, useMedia } from "~/ui/responsive"
import { menuPadding } from "~/ui/safe_edges"

// Attributes for a menu's content: on a phone a record's menu is a sheet
// along the bottom edge with the record's `title` on top. Its styles
// (press.css) load with the touch layer, which a touch screen loads at
// startup.
export function useMenuSheet(title: () => string | undefined) {
  const narrow = useMedia(NARROW)
  const coarse = useMedia(COARSE)
  const sheet = () => (narrow() && coarse() ? title() : undefined)
  return { get "data-menu-sheet"() { return sheet() }, get "aria-label"() { return sheet() } }
}

// For a menu's onOpenAutoFocus: its first item is picked at once. After the
// menu's own focus, which picks none.
export function pickFirst(e: Event) {
  const menu = e.currentTarget as HTMLElement
  nextTask(() => menu.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true }))
}

// A menu opens on pointerdown and shows at the window's top left for a moment
// before it moves to its button, so letting go there could pick whatever item
// lay under the pointer. Menus ignore the pointer (chrome.css) until that
// press ends or moves.
const STILL_PX = 4
let pressed: PointerEvent | undefined
const setPressed = (e?: PointerEvent) => {
  pressed = e
  document.documentElement.toggleAttribute("data-press-still", !!e)
}
addEventListener("pointerdown", (e) => setPressed((e.target as Element).closest?.("[role=menu]") ? undefined : e), true)
addEventListener("pointermove", (e) => { if (pressed && Math.hypot(e.clientX - pressed.clientX, e.clientY - pressed.clientY) > STILL_PX) setPressed() }, true)
for (const type of ["pointerup", "pointercancel"] as const) addEventListener(type, () => { if (pressed) setPressed() }, true)

// Shared by the dropdown and context menus, their submenus and the overflow menu.
export const menuSurface =
  "z-(--z-popover) min-w-40 max-w-[calc(100vw_-_16px_-_var(--safe-left)_-_var(--safe-right))] max-h-[min(70vh,var(--kb-popper-content-available-height,70vh))] overflow-x-hidden overflow-y-auto origin-[var(--kb-menu-content-transform-origin)] rounded-lg border border-transparent bg-popover p-1.5 text-popover-foreground shadow-md duration-100 ease-out data-[expanded]:animate-in data-[closed]:animate-out data-[closed]:duration-150 data-[closed]:fade-out-0 data-[expanded]:fade-in-0 data-[closed]:zoom-out-[0.97] data-[expanded]:zoom-in-95"

// Spacing follows the density tokens: 32px rows at comfortable, 24px at
// compact, and at least 44px to touch.
const ROW = "min-h-[calc(var(--row)_-_8px)] pointer-coarse:min-h-11 gap-(--space) px-(--space) py-[calc(var(--space)_-_2px)]"

const ITEM =
  `relative flex cursor-default select-none items-center ${ROW} rounded-md text-sm outline-none focus:bg-(--option-active) focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:text-(--ink-3)`

const DANGER = "text-[color:var(--danger)] focus:text-[color:var(--danger)]"

export const menuItem = (danger: boolean | undefined, extra?: string) => cn(ITEM, danger && DANGER, extra)

export const menuSubTrigger =
  `flex cursor-default select-none items-center ${ROW} rounded-md text-sm outline-none focus:bg-(--option-active) data-[expanded]:bg-(--option-active)`

// A submenu beside its trigger, flipping to the other side and sliding up
// when it doesn't fit. On phones it drops below its trigger at the menu's
// width, over the items under it, as there is no room beside.
export function useSubPlacement() {
  const narrow = useMedia(NARROW)
  const shared = () => ({ flip: true, slide: true, overlap: true, overflowPadding: menuPadding() })
  return () => narrow()
    ? { placement: "bottom-start" as const, gutter: 0, sameWidth: true, ...shared() }
    : { placement: "right-start" as const, gutter: 4, ...shared() }
}

// The submenu trigger's chevron points where the submenu opens.
export function useSubChevron() {
  const narrow = useMedia(NARROW)
  return () => cn("ml-auto", narrow() && "rotate-90")
}

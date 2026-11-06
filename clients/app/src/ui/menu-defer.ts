import { createContext, onCleanup, useContext } from "solid-js"

// Kobalte focuses a menu's trigger once the menu has closed, whatever the
// content's onCloseAutoFocus handler does. A picked item that moves focus
// (a rename field, a dialog) would lose it to the trigger, so items run
// after that. The timer runs one if the close never reports.
const FALLBACK_MS = 400

type MenuDefer = { defer(run: () => void): void }

const MenuDeferContext = createContext<MenuDefer>()

export function createMenuDefer() {
  let pending: (() => void) | undefined
  let fallback: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    clearTimeout(fallback)
    const run = pending
    pending = undefined
    run?.()
  }
  onCleanup(flush)
  return {
    defer(run: () => void) {
      flush()
      pending = run
      fallback = setTimeout(flush, FALLBACK_MS)
    },
    // For the content's onCloseAutoFocus: runs after Kobalte's own handling.
    closed() {
      queueMicrotask(flush)
    }
  }
}

export const MenuDeferProvider = MenuDeferContext.Provider

// How an item runs its onSelect: after its menu has handed back focus, or at
// once outside one of these menus.
export function useMenuDefer(): (run: () => void) => void {
  const menu = useContext(MenuDeferContext)
  return (run) => (menu ? menu.defer(run) : run())
}

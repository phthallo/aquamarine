// Arrow keys, Home and End move the focus between the buttons and links of a
// menu-like group, such as a popover's actions or a row of tiles. Returns
// whether it moved the focus.

export const TABBABLE = "button:not(:disabled), a[href], input:not([type=hidden]):not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]"

export function tabStops(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>(TABBABLE)].filter((el) => el.tabIndex >= 0 && !el.closest("[hidden], [inert]"))
}

export function arrowKeys(e: KeyboardEvent, container: HTMLElement) {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return false
  if ((e.target as HTMLElement).closest("input, select, textarea, [contenteditable=true]")) return false
  const items = tabStops(container).filter((el) => !el.matches("input, select, textarea"))
  if (!items.length) return false
  const now = items.indexOf(e.target as HTMLElement)
  const back = now < 0 ? -1 : now - 1
  const next = { ArrowDown: now + 1, ArrowRight: now + 1, ArrowUp: back, ArrowLeft: back, Home: 0, End: items.length - 1 }[e.key]
  if (next === undefined) return false
  e.preventDefault()
  items[(next + items.length) % items.length]?.focus()
  return true
}

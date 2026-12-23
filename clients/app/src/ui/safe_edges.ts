const EDGE = 8

// How many pixels of each edge of the window the system's bars cover: the
// --safe-* values of styles/app/shell.css, which read as "max(0px, 24px)".
export function safeEdges() {
  const style = getComputedStyle(document.documentElement)
  const side = (name: string) => Math.max(0, ...(style.getPropertyValue(`--safe-${name}`).match(/[\d.]+(?=px)/g) ?? []).map(Number))
  return { top: side("top"), right: side("right"), bottom: side("bottom"), left: side("left") }
}

// Keeps a menu or popover clear of the bars and 8px from the window's edges.
// Kobalte's type asks for one number, but it only hands the value on to
// Floating UI, which takes one per side.
export function menuPadding(): number {
  const { top, right, bottom, left } = safeEdges()
  return { top: top + EDGE, right: right + EDGE, bottom: bottom + EDGE, left: left + EDGE } as unknown as number
}

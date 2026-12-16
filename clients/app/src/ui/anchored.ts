import { autoUpdate, computePosition, flip, offset, shift, size, type Placement, type ReferenceElement } from "@floating-ui/dom"

// The panes of a tiled layout. A menu stays inside the anchor's pane when it fits there.
const PANE = ".leaf"
const EDGE = 8
// Below this the menu may leave its pane rather than shrink further.
const MIN_HEIGHT = 120

// The anchor for a point or line of text, such as the caret: `rect` is read
// each time the menu is placed, and the menu follows `context` as it scrolls.
export function rectAnchor(rect: () => { left: number; top: number; bottom: number } | null, context: Element): ReferenceElement {
  let last = { left: 0, top: 0, bottom: 0 }
  return {
    contextElement: context,
    getBoundingClientRect() {
      last = rect() ?? last
      return new DOMRect(last.left, last.top, 0, last.bottom - last.top)
    },
  }
}

// Places a position: fixed element by its anchor and keeps it there while
// either moves: on the `placement` side, on the other side when it doesn't
// fit, slid along to stay inside the anchor's pane and the visible viewport
// (above an on-screen keyboard), and no taller than the room it has, which
// it reads as --available-height. Returns a function that stops it.
export function anchor(reference: ReferenceElement, floating: HTMLElement, placement: Placement = "bottom-start"): () => void {
  const context = reference instanceof Element ? reference : reference.contextElement
  const pane = context?.closest(PANE) ?? undefined
  floating.style.visibility = "hidden"
  const place = async () => {
    const inPane = pane?.isConnected ? pane : undefined
    const middleware = [
      offset(4),
      flip({ padding: EDGE, ...(inPane && { boundary: inPane }) }),
      shift({ padding: EDGE, ...(inPane && { boundary: inPane }) }),
      size({
        padding: EDGE,
        apply({ availableHeight }) {
          floating.style.setProperty("--available-height", `${Math.max(MIN_HEIGHT, Math.floor(availableHeight))}px`)
        },
      }),
    ]
    const { x, y } = await computePosition(reference, floating, { placement, strategy: "fixed", middleware })
    Object.assign(floating.style, { left: `${Math.round(x)}px`, top: `${Math.round(y)}px`, visibility: "" })
  }
  const stop = autoUpdate(reference, floating, place, { elementResize: typeof ResizeObserver === "function" })
  return () => {
    stop()
    for (const p of ["left", "top", "visibility", "--available-height"]) floating.style.removeProperty(p)
  }
}

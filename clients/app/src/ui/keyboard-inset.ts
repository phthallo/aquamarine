// Keeps --kb-inset on the root element at the height of the window that the
// on-screen keyboard covers, as a length (0px without a keyboard), so fixed
// bars and sheets can pad by it, and data-keyboard on the root while the
// keyboard is up. Returns a function that stops it.
//
// The keyboard covers the page when only the visual viewport shrinks under
// it. Android's app resizes the window instead (adjustResize): nothing is
// covered and --kb-inset stays 0px, so the keyboard shows as the window
// growing much shorter than it has been at this width while a field has
// focus. A rotation changes the width, so it never counts.
import { nextTask } from "../next_task"

const SHRINK_PX = 150

function editable(el: Element | null) {
  if (!(el instanceof HTMLElement)) return false
  if (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "IFRAME") return true
  return el instanceof HTMLInputElement && !/^(button|checkbox|radio|range|color|file|submit|reset|image|hidden)$/.test(el.type)
}

export function watchKeyboardInset(): () => void {
  const root = document.documentElement
  const view = window.visualViewport
  const tallest = new Map<number, number>()
  let covered = 0
  const update = () => {
    // Pinch zoom shrinks the visual viewport too; only a keyboard does at scale 1.
    if (view && view.scale === 1) covered = Math.max(0, Math.round(window.innerHeight - view.height - view.offsetTop))
    root.style.setProperty("--kb-inset", `${covered}px`)
    const most = Math.max(tallest.get(window.innerWidth) ?? 0, window.innerHeight)
    tallest.set(window.innerWidth, most)
    const resized = most - window.innerHeight > SHRINK_PX && editable(document.activeElement)
    root.toggleAttribute("data-keyboard", covered > 0 || resized)
  }
  // Focus moving from one field to the next leaves one before entering the other.
  let queued = false
  let stopped = false
  const later = () => {
    if (queued) return
    queued = true
    nextTask(() => { queued = false; if (!stopped) update() })
  }
  update()
  view?.addEventListener("resize", update)
  view?.addEventListener("scroll", update)
  window.addEventListener("resize", update)
  document.addEventListener("focusin", update)
  document.addEventListener("focusout", later)
  return () => {
    stopped = true
    view?.removeEventListener("resize", update)
    view?.removeEventListener("scroll", update)
    window.removeEventListener("resize", update)
    document.removeEventListener("focusin", update)
    document.removeEventListener("focusout", later)
    root.style.removeProperty("--kb-inset")
    root.removeAttribute("data-keyboard")
  }
}

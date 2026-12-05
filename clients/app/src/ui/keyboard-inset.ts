// Keeps --kb-inset on the root element at the height of the window that the
// on-screen keyboard covers, as a length (0px without a keyboard), so fixed
// bars and sheets can pad by it. Returns a function that stops it.
export function watchKeyboardInset(): () => void {
  const root = document.documentElement
  const set = (px: number) => root.style.setProperty("--kb-inset", `${px}px`)
  const view = window.visualViewport
  if (!view) {
    set(0)
    return () => root.style.removeProperty("--kb-inset")
  }
  const update = () => {
    // Pinch zoom shrinks the visual viewport too; only a keyboard does at scale 1.
    if (view.scale !== 1) return
    set(Math.max(0, Math.round(window.innerHeight - view.height - view.offsetTop)))
  }
  update()
  view.addEventListener("resize", update)
  view.addEventListener("scroll", update)
  return () => {
    view.removeEventListener("resize", update)
    view.removeEventListener("scroll", update)
    root.style.removeProperty("--kb-inset")
  }
}

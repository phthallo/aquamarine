import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { Portal } from "solid-js/web"

import { lazy } from "../lazy"
import { einkOn, onDisplayChange } from "../eink"

const ScrollPageBar = lazy(() => import("./pager").then((m) => ({ default: m.ScrollPageBar })))

// On an e-ink display a screen turns a page at a time. The bar sits below the
// scrolling pane, not in it, so it stays in place. `pane` finds that pane
// from `from`, an element of the screen. `scroller`: a part of the screen that
// scrolls in place of the pane. `foot`: see ScrollPageBar.
export function PanePageBar(props: { from: () => HTMLElement | undefined; pane: string; scroller?: HTMLElement | null | undefined; foot?: () => HTMLElement | null | undefined }) {
  const [eink, setEink] = createSignal(einkOn())
  onCleanup(onDisplayChange(() => setEink(einkOn())))
  const [pane, setPane] = createSignal<HTMLElement | null>(null)
  // The screen is drawn before the shell puts it in the pane.
  createEffect(() => {
    if (!eink()) return
    let frame = 0
    const find = () => {
      const from = props.from()
      if (from?.isConnected) setPane(from.closest<HTMLElement>(props.pane))
      else frame = requestAnimationFrame(find)
    }
    frame = requestAnimationFrame(find)
    onCleanup(() => cancelAnimationFrame(frame))
  })
  return <Show when={eink() && pane()?.parentElement}>{(body) => (
    <Portal mount={body()}>
      <Show when={props.scroller ?? pane()} keyed>{(scroller) => <ScrollPageBar scroller={scroller} foot={props.foot} />}</Show>
    </Portal>
  )}</Show>
}

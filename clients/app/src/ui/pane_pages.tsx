import { createSignal, onCleanup, onMount, Show } from "solid-js"
import { Portal } from "solid-js/web"

import { einkOn, onDisplayChange } from "../eink"
import { lazy } from "../lazy"

const ScrollPageBar = lazy(() => import("../screens/note_gallery").then((m) => ({ default: m.ScrollPageBar })))

// On an e-ink display a screen turns a page at a time. The bar sits below the
// scrolling pane, not in it, so it stays in place. `scroller`: a part of the
// screen that scrolls in place of the pane.
export function PanePages(props: { scroller?: HTMLElement | null | undefined; covered?: () => number }) {
  let marker!: HTMLSpanElement
  const [eink, setEink] = createSignal(einkOn())
  onCleanup(onDisplayChange(() => setEink(einkOn())))
  const [pane, setPane] = createSignal<HTMLElement | null>(null)
  // The screen is drawn before the shell puts it in the pane.
  onMount(() => { const frame = requestAnimationFrame(() => setPane(marker.closest<HTMLElement>(".main"))); onCleanup(() => cancelAnimationFrame(frame)) })
  return (
    <>
      <span ref={marker} hidden />
      <Show when={eink() && pane()?.parentElement}>{(body) => (
        <Portal mount={body()}>
          <Show when={props.scroller ?? pane()} keyed>{(scroller) => <ScrollPageBar scroller={scroller} covered={props.covered} />}</Show>
        </Portal>
      )}</Show>
    </>
  )
}

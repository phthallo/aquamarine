import { createEffect, on, onCleanup, onMount } from "solid-js"

import { Button } from "~/ui/button"

// The button under a long list's rows. It also asks for the next page by
// itself once it scrolls within a screen of view; the button stays for
// keyboards and screen readers. `shown` changes with each page, which
// watches the button again so one still near the screen loads the next.
export function MoreButton(props: { label: string; shown: number; onMore: () => void; disabled?: boolean; class?: string }) {
  let el!: HTMLButtonElement
  onMount(() => {
    if (typeof IntersectionObserver === "undefined") return
    const watch = new IntersectionObserver((entries) => {
      if (!props.disabled && entries.some((e) => e.isIntersecting)) props.onMore()
    }, { rootMargin: "100% 0px" })
    createEffect(on(() => props.shown, () => { watch.disconnect(); watch.observe(el) }))
    onCleanup(() => watch.disconnect())
  })
  return (
    <Button ref={el} variant="link" size="sm" class={props.class ?? "h-auto p-0"} disabled={props.disabled} onClick={() => props.onMore()}>
      {props.label}
    </Button>
  )
}

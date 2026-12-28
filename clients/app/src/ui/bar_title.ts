import { createSignal, type JSX } from "solid-js"

// The title in a phone's top bar. `barFree` while it only names the screen: a
// screen can then put a menu of its own there with `setTitleMenu`, in place of
// a heading in the page. With several panes the title is the menu of panes.
export const [barFree, setBarFree] = createSignal(false)
export const [titleMenu, setTitleMenu] = createSignal<(() => JSX.Element) | null>(null)

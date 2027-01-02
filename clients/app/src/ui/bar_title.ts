import { createSignal, type JSX } from "solid-js"

// The title in a phone's top bar. `barFree` while it only names the screen: a
// screen can then put a menu of its own there with `setTitleMenu`, in place of
// a heading in the page. With several panes the title is the menu of panes.
export const [barFree, setBarFree] = createSignal(false)
export const [titleMenu, setTitleMenu] = createSignal<(() => JSX.Element) | null>(null)

// A widget's settings open from its button in the pane's header or, on a
// narrow screen without that header, from the menu of panes. They then show
// under the name in the bar and give the focus back to it.
const name = () => document.querySelector<HTMLElement>(".pane-pick")
export const settingsAnchor = (button?: HTMLElement) => (button?.offsetParent ? button : name() ?? button)?.getBoundingClientRect()
export const focusName = () => { if (document.activeElement === document.body) name()?.focus() }

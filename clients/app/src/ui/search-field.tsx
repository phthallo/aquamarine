import { Show, splitProps, type JSX } from "solid-js"
import { Search, X } from "lucide-solid"

import { cn } from "~/lib/utils"
import { IconButton } from "~/ui/icon-button"

type SearchFieldProps = Omit<JSX.InputHTMLAttributes<HTMLInputElement>, "type" | "class" | "value" | "onInput" | "aria-label" | "children" | "ref"> & {
  label: string
  value: string
  // What is typed, and "" from the clear button.
  onValue: (value: string) => void
  ref?: (el: HTMLInputElement) => void
  // On the field, which takes its width from its place.
  class?: string
  // After the clear button, such as the keys that open the field.
  children?: JSX.Element
}

// The one search field: its icon, the words and a button that clears them.
// Other attributes go to the input.
export const SearchField = (props: SearchFieldProps) => {
  let input!: HTMLInputElement
  const [local, others] = splitProps(props, ["label", "value", "onValue", "ref", "class", "children"])
  return (
    // A press beside the input would drop focus to the page before the input gets it.
    <label class={cn("search-field", local.class)} onMouseDown={(e) => { if (e.target !== input) e.preventDefault() }}>
      <Search size={16} aria-hidden="true" />
      <input type="search" enterkeyhint="search" aria-label={local.label} value={local.value}
        onInput={(e) => local.onValue(e.currentTarget.value)} {...others} ref={(el) => { input = el; local.ref?.(el) }} />
      <Show when={local.value}>
        <IconButton size="sm" label="Clear search" onClick={() => { local.onValue(""); input.focus() }}><X size={16} aria-hidden="true" /></IconButton>
      </Show>
      {local.children}
    </label>
  )
}

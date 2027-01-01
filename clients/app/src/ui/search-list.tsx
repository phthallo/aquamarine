import { createEffect, createMemo, createSignal, createUniqueId, For, on, Show } from "solid-js"

import { SearchField } from "~/ui/search-field"

// `text` is what a search looks in, the label when left out.
export type SearchOption = { value: string; label: string; hint?: string; text?: string }

const fold = (s: string) => s.toLowerCase().replace(/[_/\s]+/g, " ").trim()

// The content of a popover that picks one of many options by typing part of
// it. `limit` is how many show at once, for lists as long as a workspace's notes.
// `last` stays under whatever is found.
export function SearchList(props: { open: boolean; label: string; placeholder: string; empty: string; options: SearchOption[]; value: string; limit?: number; last?: SearchOption | undefined; onChoose: (value: string) => void }) {
  const [query, setQuery] = createSignal("")
  const [active, setActive] = createSignal(0)
  const folded = createMemo(() => props.options.map((o) => ({ ...o, text: fold(o.text ?? o.label) })))
  const shown = createMemo((): SearchOption[] => {
    const words = fold(query()).split(" ").filter(Boolean)
    const found = words.length ? folded().filter((o) => words.every((w) => o.text.includes(w))) : folded()
    return [...found.slice(0, props.limit), ...(props.last ? [props.last] : [])]
  })
  let list!: HTMLUListElement
  const listId = `list-${createUniqueId()}`

  const scrollTo = (i: number) => list.querySelector(`[data-index="${i}"]`)?.scrollIntoView?.({ block: "nearest" })
  // Not on mount: a popover opened again while it closes keeps its content.
  createEffect(on(() => props.open, (open) => {
    if (!open) return
    setQuery("")
    setActive(Math.max(0, shown().findIndex((o) => o.value === props.value)))
    queueMicrotask(() => scrollTo(active()))
  }))
  function move(by: number) {
    const n = shown().length
    if (!n) return
    const next = Math.min(n - 1, Math.max(0, active() + by))
    setActive(next)
    scrollTo(next)
  }
  function keydown(e: KeyboardEvent) {
    if (e.key === "ArrowDown") { e.preventDefault(); move(1) }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1) }
    else if (e.key === "PageDown") { e.preventDefault(); move(10) }
    else if (e.key === "PageUp") { e.preventDefault(); move(-10) }
    else if (e.key === "Enter") {
      e.preventDefault()
      const option = shown()[active()]
      if (option) props.onChoose(option.value)
    }
  }
  return (
    <>
      <SearchField
        class="tz-search"
        role="combobox"
        label={`Search ${props.label.toLowerCase()}`}
        aria-expanded="true"
        aria-controls={listId}
        aria-activedescendant={shown()[active()] ? `${listId}-${active()}` : undefined}
        placeholder={props.placeholder}
        autofocus
        value={query()}
        onValue={(text) => { setQuery(text); setActive(0); list.scrollTop = 0 }}
        onKeyDown={keydown}
      />
      <ul class="tz-list" role="listbox" id={listId} aria-label={props.label} ref={list}>
        <For each={shown()}>{(o, i) => (
          <li
            role="option"
            id={`${listId}-${i()}`}
            data-index={i()}
            aria-selected={o.value === props.value}
            classList={{ active: i() === active() }}
            onPointerMove={() => setActive(i())}
            onClick={() => props.onChoose(o.value)}
          >
            <span class="name">{o.label}</span>
            <Show when={o.hint}><span class="offset">{o.hint}</span></Show>
          </li>
        )}</For>
      </ul>
      <Show when={!shown().length}><p class="tz-empty">{props.empty}</p></Show>
    </>
  )
}

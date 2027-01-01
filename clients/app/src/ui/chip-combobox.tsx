import { For, Show, createMemo, createSignal, onCleanup, type Component } from "solid-js"
import { Dynamic } from "solid-js/web"
import { X } from "lucide-solid"

import { floatList } from "~/screens/float_list"

type ChipIcon = Component<{ size?: number; "aria-hidden"?: boolean | "true" }>

type ChipOption = { value: string; label: string; icon?: ChipIcon | null; class?: string | undefined; add?: boolean }

// How a chosen value shows as a chip.
type ChipView = { label: string; icon?: ChipIcon | null | undefined; class?: string }

type BaseProps = {
  id: string
  class?: string
  placeholder?: string | undefined
  value: string[]
  onChange: (values: string[]) => void
  // Sizes the input to its text.
  fit?: boolean
  chip?: (value: string) => ChipView
  // Makes the chip's label a button that opens the value.
  onOpen?: (value: string) => void
}

// Known values, filtered as the person types, with the typed text offered as
// a new value when it matches none. Without `multiple` the input holds the one
// value and typing edits it directly. `hash` drops a leading # from what is
// typed, for values that are tags.
type FixedProps = BaseProps & { options: string[]; multiple?: boolean; hash?: boolean }

// Options found as the person types; always several values, never new ones.
type SearchProps = BaseProps & { search: (query: string) => Promise<ChipOption[]>; onPick?: (option: ChipOption) => void }

type ChipComboboxProps = FixedProps | SearchProps

const SEARCH_DELAY_MS = 150

const ChipCombobox = (props: ChipComboboxProps) => {
  const fixed = () => ("options" in props ? props : null)
  const searching = () => ("search" in props ? props : null)
  const multiple = () => !fixed() || !!fixed()!.multiple

  // What is typed in multiple mode; in single mode the value itself is the text.
  const [text, setText] = createSignal("")
  const [open, setOpen] = createSignal(false)
  const [active, setActive] = createSignal(0)
  const [found, setFound] = createSignal<ChipOption[]>([])
  let input!: HTMLInputElement

  const clean = (s: string) => (fixed()?.hash ? s.trim().replace(/^#/, "") : s.trim())
  const chosen = () => (multiple() ? props.value : [])
  const shown = () => (multiple() ? text() : props.value[0] || "")
  const typed = () => clean(shown())
  const view = (value: string): ChipView => props.chip?.(value) ?? { label: value }

  const listed = createMemo((): ChipOption[] => {
    const f = fixed()
    if (!f) return found()
    const q = typed().toLowerCase()
    const matches = f.options.filter((o) => !chosen().includes(o) && (!q || o.toLowerCase().includes(q)))
    const fresh = typed() !== "" && !f.options.some((o) => o.toLowerCase() === q) && !chosen().includes(typed())
    return [
      ...matches.map((value) => ({ value, label: value, class: props.chip?.(value).class })),
      ...(fresh ? [{ value: typed(), label: typed(), add: true }] : [])
    ]
  })
  const expanded = () => open() && listed().length > 0

  let timer: ReturnType<typeof setTimeout> | undefined
  let asked = 0
  onCleanup(() => clearTimeout(timer))
  function search(query: string) {
    const s = searching()
    if (!s) return
    clearTimeout(timer)
    const n = ++asked
    timer = setTimeout(() => {
      s.search(query).then((options) => {
        if (n !== asked) return
        setFound(options)
        setActive(0)
      })
    }, SEARCH_DELAY_MS)
  }

  function commit(values: string[]) {
    props.onChange(values)
    setActive(0)
  }
  function pick(option: ChipOption) {
    const v = fixed() ? clean(option.value) : option.value
    if (!v) return
    searching()?.onPick?.(option)
    if (multiple()) {
      commit([...chosen().filter((c) => c !== v), v])
      setText("")
      search("")
      // The list can hang over a form's buttons, so it goes once it was used.
      if (searching()) setOpen(false)
    } else {
      commit([v])
      setOpen(false)
    }
  }
  function remove(value: string) {
    commit(chosen().filter((c) => c !== value))
  }
  function onInput(value: string) {
    setOpen(true)
    if (searching()) {
      setText(value)
      search(value)
      return
    }
    setActive(0)
    if (!multiple()) {
      commit(clean(value) ? [clean(value)] : [])
      return
    }
    // A comma commits what came before it, so a pasted list becomes chips.
    const parts = value.split(",")
    const rest = parts.pop()!
    if (parts.length) {
      const next = [...chosen()]
      for (const p of parts) { const v = clean(p); if (v && !next.includes(v)) next.push(v) }
      commit(next)
    }
    setText(rest)
  }
  function keydown(e: KeyboardEvent) {
    const list = listed()
    if (e.key === "ArrowDown") {
      e.preventDefault()
      setOpen(true)
      setActive((a) => Math.min(a + 1, list.length - 1))
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      setActive((a) => Math.max(a - 1, 0))
    } else if (e.key === "Enter") {
      // With nothing to pick, Enter still submits the form.
      const item = open() ? list[active()] : undefined
      const typedNew = fixed() ? typed() : ""
      if (!item && !typedNew) return
      e.preventDefault()
      pick(item ?? { value: typedNew, label: typedNew })
    } else if (e.key === "Escape") {
      if (!open()) return
      // The dialog's own Escape listener sits on document, so stopPropagation
      // alone does not reach it; it skips events already default-prevented.
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
    } else if (e.key === "Backspace" && multiple() && !text() && chosen().length) {
      remove(chosen()[chosen().length - 1])
    }
  }

  const icon = (Icon: ChipIcon) => <span class="ref-icon"><Dynamic component={Icon} size={12} aria-hidden="true" /></span>

  return (
    <div class={props.class ? `pick ${props.class}` : "pick"} id={`${props.id}-field`}>
      <div class="box" onClick={() => { input.focus(); setOpen(true) }}>
        <For each={chosen()}>{(value) => (
          <span class={view(value).class || "chip"} data-tag-menu={fixed()?.hash ? value : undefined}>
            <Show when={props.onOpen} fallback={<span>{view(value).label}</span>}>{(openValue) => (
              <button type="button" class="chip-open" onClick={(e) => { e.stopPropagation(); openValue()(value) }}>
                <Show when={view(value).icon}>{(Icon) => icon(Icon())}</Show>
                {view(value).label}
              </button>
            )}</Show>
            <button type="button" class="chip-remove" aria-label={`Remove ${view(value).label}`} onClick={(e) => { e.stopPropagation(); remove(value); input.focus() }}><X size={12} /></button>
          </span>
        )}</For>
        <input
          type="text"
          id={props.id}
          ref={input}
          value={shown()}
          placeholder={chosen().length ? undefined : props.placeholder}
          style={props.fit ? { width: `${(shown() || (chosen().length ? "" : props.placeholder || "")).length + 1}ch` } : undefined}
          autocomplete="off"
          role="combobox"
          aria-expanded={expanded()}
          aria-controls={`${props.id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={expanded() ? `${props.id}-opt-${active()}` : undefined}
          onInput={(e) => onInput(e.currentTarget.value)}
          onFocus={() => { setOpen(true); search(text()) }}
          onBlur={() => setOpen(false)}
          onKeyDown={keydown}
        />
      </div>
      <Show when={expanded()}>
        <ul id={`${props.id}-list`} ref={floatList} role="listbox" onMouseDown={(e) => e.preventDefault()}>
          <For each={listed()}>{(item, i) => (
            <li id={`${props.id}-opt-${i()}`} role="option" aria-selected={i() === active()} classList={{ add: !!item.add }} onMouseEnter={() => setActive(i())} onClick={() => pick(item)}>
              <Show when={!item.add} fallback={<>Add “{item.label}”</>}>
                <Show when={item.icon}>{(Icon) => icon(Icon())}</Show>
                <span class={item.class}>{item.label}</span>
              </Show>
            </li>
          )}</For>
        </ul>
      </Show>
    </div>
  )
}

export { ChipCombobox }
export type { ChipComboboxProps, ChipOption, ChipView, ChipIcon }

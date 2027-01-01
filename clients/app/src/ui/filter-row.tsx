import { createMemo, createSignal, For, Show, untrack, type JSX } from "solid-js"
import { ArrowLeft, Check, ChevronDown, ChevronRight, Plus } from "lucide-solid"

import { arrowKeys, tabStops } from "~/ui/arrow_keys"
import { Button } from "~/ui/button"
import { Chip } from "~/ui/chip"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/ui/dropdown-menu"
import { menuItem, useMenuSheet } from "~/ui/menu-styles"
import { Popover, PopoverContent, PopoverTrigger } from "~/ui/popover"
import "../styles/filter_row.css"

export interface FilterField {
  key: string
  label: string
  // With the one that filters nothing.
  choices: readonly (readonly [value: string, name: string, chip?: string])[]
  value: string
  // Its chip, while it is set. Not `known`: what it names is gone.
  chip?: { words: string; known: boolean } | undefined
  pick: (value: string) => void
  clear: () => void
  // Its one choice stands for it in the menu of "+ Filter", as "Archived" does.
  single?: boolean | undefined
  // Under the choices, such as dates: drawn once, so it reads what it shows
  // itself. `close` closes the menu.
  more?: ((close: () => void) => JSX.Element) | undefined
}

// Words that no field reads, and what to do with them.
export interface UnreadWords { words: string; actions: { label: string; run: () => void }[] }

// A field of plain choices. `off` filters nothing, and each option is its
// chip's words unless it names others.
export function choiceField(f: { key: string; label: string; any: string; off?: string; options: FilterField["choices"]; value: string; pick: (value: string) => void }): FilterField {
  const off = f.off ?? ""
  const choices: FilterField["choices"] = [["", f.any], ...f.options]
  const now = choices.find(([value]) => value === f.value)
  return {
    key: f.key, label: f.label, choices, value: f.value, pick: f.pick, clear: () => f.pick(off),
    chip: f.value === off ? undefined : { words: now ? now[2] ?? now[1] : `${f.label}: deleted`, known: !!now }
  }
}

// A choice in a menu. `pressed` leaves room for the check.
export const FilterChoice = (props: { pressed?: boolean; value?: string; onPick: () => void; children: JSX.Element }) => (
  <button type="button" class={menuItem(false, "filter-choice")} aria-pressed={props.pressed} data-choice={props.value} onClick={() => props.onPick()}>
    <Show when={props.pressed !== undefined}><span class="filter-tick"><Show when={props.pressed}><Check size={12} aria-hidden="true" /></Show></span></Show>
    <span class="name">{props.children}</span>
  </button>
)

// The menu of one field's choices, or of the `fields` with each one's choices
// as a second page. `trigger` opens it.
function FilterMenu(props: { title: string; fields: FilterField[]; field?: FilterField | undefined; all: FilterField[]; trigger: JSX.Element; open: boolean; setOpen: (open: boolean) => void }) {
  const [page, setPage] = createSignal<string | null>(null)
  const field = () => props.field ?? props.all.find((f) => f.key === page())
  const sheet = useMenuSheet(() => props.title)
  let content!: HTMLElement
  const focus = (selector: string) => (content.querySelector<HTMLElement>(selector) ?? tabStops(content)[0])?.focus()
  const PRESSED = '[data-choice][aria-pressed="true"]'
  const show = (key: string) => { setPage(key); focus(PRESSED) }
  const back = () => {
    const from = page()
    setPage(null)
    focus(`[data-field="${CSS.escape(from!)}"]`)
  }
  const pick = (f: FilterField, value: string) => {
    props.setOpen(false)
    if (value !== f.value) f.pick(value)
  }
  const keys = (e: KeyboardEvent) => {
    const at = e.target as HTMLElement
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || at.matches("input")) return
    if (e.key === "ArrowRight" && at.dataset.field) { e.preventDefault(); show(at.dataset.field) }
    else if (e.key === "ArrowLeft" && page()) { e.preventDefault(); back() }
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") e.preventDefault()
    else if (e.key.length === 1 && e.key !== " ") {
      // A letter goes to the next row that starts with it.
      const rows = tabStops(content).filter((el) => el.matches("button")) as HTMLElement[]
      const from = rows.indexOf(at) + 1
      const next = [...rows.slice(from), ...rows.slice(0, from)].find((el) => el.textContent!.replace(/^#/, "").toLowerCase().startsWith(e.key.toLowerCase()))
      if (next) { e.preventDefault(); next.focus() }
    } else arrowKeys(e, content)
  }
  return (
    <Popover open={props.open} onOpenChange={(open) => { if (open) setPage(null); props.setOpen(open) }} placement="bottom-start">
      {props.trigger}
      <PopoverContent ref={(el: HTMLElement) => { content = el }} class="filter-menu" {...sheet} aria-label={field()?.label ?? props.title} onKeyDown={keys}
        onOpenAutoFocus={(e: Event) => { e.preventDefault(); focus(PRESSED) }}>
        <Show when={field()?.key} keyed fallback={
          <For each={props.fields.map((f) => f.key)}>{(key) => {
            const f = () => props.all.find((x) => x.key === key)!
            const only = () => f().single ? f().choices.find(([value]) => value !== f().value) : undefined
            return (
              <Show when={only()} fallback={
                <button type="button" class={menuItem(false, "filter-choice")} data-field={key} onClick={() => show(key)}>
                  <span class="name">{f().label}</span><ChevronRight size={12} class="ml-auto" aria-hidden="true" />
                </button>
              }>{(choice) => <FilterChoice onPick={() => pick(f(), choice()[0])}>{choice()[2] ?? choice()[1]}</FilterChoice>}</Show>
            )
          }}</For>
        }>{(_) => {
          // Kept through a change that takes the field away.
          const f = createMemo<FilterField>((last) => field() ?? last, field()!)
          return (
            <>
              <Show when={page()}>
                <button type="button" class={menuItem(false, "filter-choice filter-back")} aria-label={`Back from ${f().label}`} onClick={back}><ArrowLeft size={16} aria-hidden="true" /><span class="name">{f().label}</span></button>
              </Show>
              {/* By value, so that a sync keeps the focus. */}
              <For each={f().choices.map(([value]) => value)}>{(value) => <FilterChoice value={value} pressed={f().value === value} onPick={() => pick(f(), value)}>{f().choices.find((c) => c[0] === value)?.[1]}</FilterChoice>}</For>
              {untrack(() => f().more?.(() => props.setOpen(false)))}
            </>
          )
        }}</Show>
      </PopoverContent>
    </Popover>
  )
}

// The filters of a list in one row: what searches it, a chip for each field
// that is set, "+ Filter" and Clear.
export function FilterRow(props: {
  fields: FilterField[]
  // The search field and what stands beside it.
  search?: JSX.Element
  // Filters to set with one press, shown while none is.
  presets?: { words: string; run: () => void }[] | undefined
  unread?: UnreadWords[] | undefined
  // Starts with the menu of "+ Filter" open.
  adding?: boolean | undefined
  onClear?: (() => void) | undefined
  // A filter is set that has no chip, such as one by a field that is gone.
  hidden?: boolean | undefined
}) {
  let row!: HTMLDivElement
  const at = (key: string) => props.fields.find((f) => f.key === key)
  // The menu that is open: a field's, or "" for the one of "+ Filter".
  const [open, setOpen] = createSignal<string | null>(props.adding ? "" : null)
  // A field keeps its chip while its menu is open, as a date is typed anew.
  const set = createMemo(() => props.fields.filter((f) => f.chip || open() === f.key).map((f) => f.key), [], { equals: (a, b) => a.join("\n") === b.join("\n") })
  const unset = () => props.fields.filter((f) => !f.chip && f.choices.length > 1)
  const add = () => unset().length > 0 || open() === ""
  // The chip that is now at this place, else the last, else "+ Filter".
  const focus = (n: number, part = ".chip-words") => queueMicrotask(() => {
    const chips = row.querySelectorAll<HTMLElement>(`:scope > .filter-chip ${part}`)
    ;(chips[n] ?? row.querySelector<HTMLElement>(":scope > .filter-add") ?? chips[chips.length - 1])?.focus()
  })
  const change = (key: string, n: number, next: boolean) => {
    setOpen(next ? key : null)
    // Its chip went with the choice.
    if (!next) queueMicrotask(() => { if (!set().includes(key)) focus(n) })
  }
  return (
    <div ref={row} role="group" aria-label="Filters" class="filter-row">
      {props.search}
      <Show when={!set().length}>
        <For each={props.presets}>{(p) => <Chip size="md" class="filter-chip" onClick={() => { p.run(); focus(0) }}>{p.words}</Chip>}</For>
      </Show>
      <For each={set()}>{(key, n) => {
        const f = createMemo<FilterField>((last) => at(key) ?? last, at(key)!)
        const words = () => f().chip?.words ?? f().label
        const Words = () => <><span class="name">{words()}</span><Show when={f().choices.length}><ChevronDown size={12} aria-hidden="true" /></Show></>
        return (
          <Chip size="md" class="filter-chip" tone={f().chip?.known === false ? "warn" : "neutral"} removable removeLabel={`Remove ${words()}`} onRemove={() => { f().clear(); focus(n(), ".chip-remove") }}>
            <Show when={f().choices.length} fallback={<span class="chip-words" title={words()}><Words /></span>}>
              <FilterMenu title={f().label} fields={[]} field={f()} all={props.fields} open={open() === key} setOpen={(next) => change(key, n(), next)} trigger={
                <PopoverTrigger as="button" type="button" class="chip-words" title={words()} aria-label={words().startsWith(f().label) ? undefined : `${f().label}: ${words()}`}>
                  <Words />
                </PopoverTrigger>
              } />
            </Show>
          </Chip>
        )
      }}</For>
      <For each={props.unread}>{(run, n) => (
        <DropdownMenu>
          <DropdownMenuTrigger as={Chip} size="md" tone="warn" onClick={() => {}} aria-label={`Not read: ${run.words}`} title={run.words}><span class="name">{run.words}</span></DropdownMenuTrigger>
          <DropdownMenuContent>
            <For each={run.actions}>{(action) => <DropdownMenuItem onSelect={() => { action.run(); queueMicrotask(() => (row.querySelectorAll<HTMLElement>(":scope > .chip[data-tone=warn]:not(.filter-chip)")[n()] ?? row.querySelector<HTMLElement>(":scope > .filter-add"))?.focus()) }}>{action.label}</DropdownMenuItem>}</For>
          </DropdownMenuContent>
        </DropdownMenu>
      )}</For>
      <Show when={add()}>
        <FilterMenu title="Filter" fields={unset()} all={props.fields} open={open() === ""} setOpen={(next) => { setOpen(next ? "" : null); if (!next) queueMicrotask(() => { if (!add()) focus(set().length) }) }} trigger={
          <PopoverTrigger as={Button} size="sm" variant="ghost" class="filter-add"><Plus size={16} aria-hidden="true" />Filter</PopoverTrigger>
        } />
      </Show>
      <Show when={props.onClear && (props.hidden || props.fields.some((f) => f.chip))}>
        <Button size="sm" variant="ghost" onClick={() => { props.onClear!(); queueMicrotask(() => (row.querySelector<HTMLElement>(":scope > .filter-add") ?? row.querySelector("input"))?.focus()) }}>Clear</Button>
      </Show>
    </div>
  )
}

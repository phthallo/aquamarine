import { createComputed, createMemo, createSignal, For, on, Show, untrack, type JSX } from "solid-js"

import { TIME_PASSED } from "~/event_times"
import { doneLabel, kindsOf, PAST, pastOfAll, setVerb, summaryText, type Verb } from "~/ai_session"
import { pressAccept } from "~/keep_focus"
import { leftOutText, linked, UsesPassed, usesTexts, withUsers } from "~/linked_changes"
import type { AiAction } from "~/types"
import { cn } from "~/lib/utils"
import { Check, Undo2, X } from "lucide-solid"
import type { MenuEntry } from "~/actions/action"
import { ownMenu } from "~/menu_target"
import { Button } from "~/ui/button"
import { Results, type ResultsProps } from "~/ui/result-row"
import { useNow } from "~/solid"
import { wasmLoaded, wasmReady } from "~/wasm"

import "../styles/change-set.css"

// One run's changes, decided as one set: accept all or the ticked ones,
// dismiss, undo all. A change that uses what another makes is unticked
// with it and ticked again with it. With "foot" the first SHOWN of them show
// and the rest on request, except a change that removes or publishes something,
// has a warning or does what the app has no word for, which always has its row.
// Changes to another service are always listed, since what they send can't be
// taken back. Colours and spacing come from the `--uc-*` tokens in
// change-set.css, which a theme can set.

const SHOWN = 3
const RISKY = /^(Archive|Delete|Merge|Publish|Remove|Unpublish)$/
const risky = (action: AiAction) => {
  const { verb } = kindsOf([action])[0]
  // An extension can name its delete tool as it likes.
  return !!action.wait_reason || RISKY.test(verb) || !PAST[verb]
}

export type ChangeSetProps = {
  // What the set is called while changes wait: "Add 3 tasks". With `fold` it
  // is only its name for a screen reader.
  label: string
  // With "foot": a line under the label.
  under?: JSX.Element
  // The run's changes as they are now, in the order the run made them.
  actions: AiAction[]
  // One change's row. `tick` goes first in it; null when nothing is ticked.
  item: (action: AiAction, tick: JSX.Element | null) => JSX.Element
  decide: (actions: AiAction[], verb: Verb) => unknown
  // A decision is under way: the buttons wait.
  busy?: boolean
  // Progress and failures of the last decision.
  status?: JSX.Element
  // The set is a dialog's whole content and the dialog scrolls: every row
  // is listed, and accepting is the dialog's filled button.
  inDialog?: boolean
  // "foot": the label as the set's title, the rows, then the buttons in a
  // row of their own after them, with `trailing` at the row's end. "head" (the
  // default, in a dialog): label and buttons in one line.
  layout?: "head" | "foot"
  // The rows are ResultRows.
  results?: boolean
  // With "foot": how many rows show at first, 3 unless given.
  shown?: number
  // With "foot": the rows are ResultRows, and one button closes all of it to a
  // line. One change alone has its buttons on its row.
  fold?: { open: boolean; toggle?: (() => void) | undefined; line: ResultsProps["line"] } | undefined
  // With "foot": the buttons go above the rows, for rows that can be long.
  buttonsFirst?: boolean
  // "quiet": neutral ticks, ink on the strong line, for a page where the
  // buttons must outrank them.
  ticks?: "accent" | "quiet"
  // Accepting, or Dismiss once the time has passed, is the filled button:
  // the page's focal action.
  primary?: boolean
  // Whether the time a change is for has passed (event_times.ts).
  passed?: (action: AiAction, now: number) => boolean
  // Changes that come while the set is on the page start unticked, as the
  // person may not see them before they accept.
  arrivals?: "unticked" | undefined
  // Why the last decision refused a change, which then always has its row.
  refused?: ((action: AiAction) => string | undefined) | undefined
  // The two buttons' own words, for a set of one change. `dismissFirst`: as a
  // question, with neither button filled.
  verbs?: { accept: string; dismiss: string; dismissFirst?: boolean } | undefined
  // False: no rows, as when the one change is the title itself.
  list?: boolean
  // Links to changes of the set that another place on the screen decides
  // (one_place.ts), which are not among `actions`.
  leads?: JSX.Element
  trailing?: JSX.Element
  // The ticks, for a set that is taken off the page and drawn again.
  kept?: Ticks | undefined
  class?: string
  ref?: (el: HTMLElement) => void
}

// The changes unticked, and those whose time has been looked at.
export function createTicks() {
  const [cleared, setCleared] = createSignal<ReadonlySet<string>>(new Set())
  return { cleared, setCleared, seen: new Set<string>() }
}
export type Ticks = ReturnType<typeof createTicks>

export function ChangeSet(props: ChangeSetProps) {
  const now = useNow()
  const proposed = () => props.actions.filter((a) => a.status === "proposed")
  // `passed` can't tell for a repeating event until the WebAssembly loads.
  const [ready, setReady] = createSignal(wasmLoaded())
  if (!ready()) void wasmReady.then(() => setReady(true))
  const past = createMemo(() => (ready(), proposed().filter((a) => props.passed?.(a, now()))))
  const passed = createMemo(() => proposed().length > 0 && past().length === proposed().length)
  const uses = createMemo(() => usesTexts(proposed(), past()))
  // A change whose time has already passed when it comes to the card starts
  // unticked, unless that leaves none. A tick never changes by itself later.
  const late = () => {
    const ids = withUsers(props.actions, past().map((a) => a.id))
    return proposed().every((a) => ids.has(a.id)) ? [] : [...ids]
  }
  const { cleared, setCleared, seen } = untrack(() => props.kept) ?? createTicks()
  const [fresh, setFresh] = createSignal<ReadonlySet<string>>(new Set())
  createComputed(on([() => props.actions, ready], ([actions, known], was) => {
    const joined = late().filter((id) => !seen.has(id))
    const came = was && props.arrivals === "unticked" ? actions.filter((a) => !was[0].some((o) => o.id === a.id) && !seen.has(a.id)).map((a) => a.id) : []
    if (came.length) setFresh(new Set([...fresh(), ...came]))
    joined.push(...came)
    if (known) for (const a of actions) seen.add(a.id)
    if (joined.length) setCleared(new Set([...cleared(), ...joined]))
  }))
  const unseen = () => proposed().filter((a) => fresh().has(a.id) && unticked().has(a.id))
  // The last change left has no tick, so its buttons are for it.
  const unticked = (): ReadonlySet<string> => (proposed().length < 2 ? new Set() : cleared())
  const applied = () => props.actions.filter((a) => a.status === "applied")
  const undoable = () => applied().filter((a) => a.undoable)
  const ticked = () => proposed().filter((a) => !unticked().has(a.id))
  const foot = () => props.layout === "foot"
  const settled = () => !proposed().length && !props.leads && applied().length === props.actions.length
  const title = createMemo(() => (settled() && doneLabel(props.label)) || props.label)
  const toggle = (action: AiAction, on: boolean) => {
    const next = new Set(cleared())
    const moved = [action.id, ...linked(props.actions, action.id, on)]
    for (const id of moved) {
      on ? next.delete(id) : next.add(id)
      seen.add(id)
    }
    setCleared(next)
  }
  const tick = (action: AiAction) => {
    if (action.status !== "proposed" || proposed().length < 2) return null
    // Goes too once this is the last change left here.
    return (
      <Show when={proposed().length > 1}><input
        type="checkbox"
        class="uc-tick"
        checked={!unticked().has(action.id)}
        aria-label={`Include ${summaryText(action)}`}
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => toggle(action, e.currentTarget.checked)}
      /></Show>
    )
  }
  const acceptLabel = () => props.verbs?.accept ?? setVerb(ticked(), proposed())
  const dismissLabel = () => props.verbs?.dismiss ?? "Dismiss"
  const leftOut = () => {
    const out = proposed().filter((a) => unticked().has(a.id))
    const own = out.filter((a) => past().includes(a))
    return own.length ? leftOutText(own, out.filter((a) => uses().has(a.id))) : null
  }
  // The rows say this themselves, where they show.
  const notice = () => <Show when={(listed().length < props.actions.length) && (passed() ? TIME_PASSED : leftOut())}>{(text) => <p class="wait-reason passed">{text()}</p>}</Show>
  const accept = (e: MouseEvent) => {
    const set = e.currentTarget instanceof Element ? e.currentTarget.closest(".uc-set") : null
    return pressAccept(e, () => props.decide(ticked(), "apply"), () => set?.querySelector<HTMLElement>(`:is(.uc-head, .uc-foot) button${props.inDialog ? ":not(:has(~ .accept))" : ""}`) ?? set?.querySelector<HTMLElement>(".ai-decide button") ?? null)
  }
  const asks = () => !!props.verbs?.dismissFirst
  // A dialog ends with its main button, as a form does.
  const dismissFirst = () => asks() || !!props.inDialog
  const main = () => (!asks() && (props.inDialog || props.primary) ? "default" : "outline")
  const dismiss = () => <Button variant={(passed() && !props.fold) || asks() ? main() : "ghost"} size="sm" onClick={() => props.decide(proposed(), "reject")}>{dismissLabel()}</Button>
  // One change alone has them on its row.
  const decides = () => proposed().length > 0 && !(props.fold && props.actions.length === 1)
  const undoes = () => undoable().length > 1 || (!!props.inDialog && undoable().length > 0)
  const buttons = () => (
    <>
      <Show when={!foot() && !settled() && applied().length}>
        <span class="uc-done">{applied().length} {pastOfAll(applied())}</span>
      </Show>
      {/* Rows outside a dialog carry their own Undo, so the set adds one
          only for two or more. A dialog's rows have none. */}
      <Show when={!props.busy && undoes()}>
        <Button variant="ghost" size="sm" onClick={() => props.decide(undoable(), "undo")}>{undoable().length > 1 ? "Undo all" : "Undo"}</Button>
      </Show>
      <Show when={!props.busy && decides()}>
        <span class="uc-decide">
          <Show when={dismissFirst()}>{dismiss()}</Show>
          <Button variant={passed() ? "ghost" : main()} size="sm" class="accept" disabled={!ticked().length} onClick={accept}>{acceptLabel()}</Button>
          <Show when={!dismissFirst()}>{dismiss()}</Show>
        </span>
      </Show>
    </>
  )
  const [all, setAll] = createSignal(false)
  const listed = createMemo(() => (!foot() || all() || props.actions.some((a) => a.remote) ? props.actions : props.actions.filter((a, i) => i < (props.shown ?? SHOWN) || risky(a) || props.refused?.(a))))
  let items: HTMLUListElement | undefined
  // The buttons of the list go once pressed, so the first change that they
  // act on takes the focus.
  const showAll = (from: AiAction) => {
    setAll(true)
    items?.querySelectorAll<HTMLElement>(".uc-tick")[props.actions.filter((a) => a.status === "proposed").indexOf(from)]?.focus()
  }
  const rows = () => (
    <UsesPassed.Provider value={uses}>
      <For each={listed()}>{(action) => props.item(action, tick(action))}</For>
    </UsesPassed.Provider>
  )
  const more = () => (
    <Show when={props.actions.length > listed().length || unseen().length}>
      <div class="uc-rest">
        <Show when={props.actions.length - listed().length}>{(n) => (
          <Button variant="link" size="sm" tone="quiet" onClick={() => showAll(props.actions.find((a) => !listed().includes(a))!)}>Show {n()} more</Button>
        )}</Show>
        <Show when={unseen().length}>{(n) => (
          <Button variant="link" size="sm" tone="quiet" onClick={() => {
            const [first] = unseen()
            setCleared(new Set([...cleared()].filter((id) => !fresh().has(id))))
            setFresh(new Set<string>())
            showAll(first)
          }}>Tick {n()} new</Button>
        )}</Show>
      </div>
    </Show>
  )
  const list = () => <><ul class={props.results ? "uc-items uc-result-list" : "uc-items"} ref={items}>{rows()}</ul>{more()}</>
  const ends = () => (
    <>
      {buttons()}
      {props.leads}
      <Show when={props.trailing}><span class="uc-trailing">{props.trailing}</span></Show>
    </>
  )
  // Right-clicking the set offers the same decisions as its buttons.
  const menu = (): MenuEntry[] => {
    if (props.busy) return []
    const out: MenuEntry[] = []
    if (proposed().length) {
      if (ticked().length) out.push({ label: acceptLabel(), glyph: Check, run: () => props.decide(ticked(), "apply") })
      out.push({ label: dismissLabel(), glyph: X, run: () => props.decide(proposed(), "reject") })
    }
    if (undoable().length) out.push({ label: undoable().length > 1 ? "Undo all" : "Undo", glyph: Undo2, run: () => props.decide(undoable(), "undo") })
    return out
  }
  return (
    <section class={cn("uc-set", props.class)} ref={(el) => { ownMenu(el, menu); props.ref?.(el) }} aria-label={title()} data-settled={proposed().length || props.leads ? undefined : ""} data-layout={foot() ? "foot" : undefined} data-ticks={props.ticks === "quiet" ? "quiet" : undefined}>
      <Show when={foot()} fallback={<>
        <div class="uc-head">
          <span class="uc-label" title={title()}>{title()}</span>
          {buttons()}
        </div>
        {notice()}
        {props.status}
        {list()}
      </>}>
        <Show when={props.fold} fallback={<>
          <p class="uc-label">{title()}</p>
          {props.under}
          {notice()}
          <Show when={props.list !== false && !props.buttonsFirst}>{list()}</Show>
          <div class="uc-foot">{ends()}</div>
          {props.status}
          <Show when={props.list !== false && props.buttonsFirst}>{list()}</Show>
        </>}>{(fold) => (
          <Results open={fold().open} onToggle={fold().toggle} line={fold().line} listed={listed().length > 0} rows={rows()} list={(el) => { items = el }}
            footed={decides() || undoes() || !!props.leads || !!props.trailing} foot={<div class="uc-foot">{ends()}</div>}>
            {more()}
            {notice()}
            {props.status}
          </Results>
        )}</Show>
      </Show>
    </section>
  )
}

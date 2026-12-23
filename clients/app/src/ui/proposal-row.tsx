import { createMemo, createSignal, Show, splitProps, useContext, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"
import { Check, ChevronRight, Undo2, X } from "lucide-solid"
import type { MenuEntry } from "~/actions/action"
import { ownMenu } from "~/menu_target"

import type { Store } from "~/store"
import type { AiAction } from "~/types"
import { acceptVerb, type Verb } from "~/ai_session"
import { TIME_PASSED, timePassed } from "~/event_times"
import { UsesPassed } from "~/linked_changes"
import { openNeeds } from "~/needs"
import { useNow, useStore } from "~/solid"
import { Button } from "~/ui/button"
import { IconButton } from "~/ui/icon-button"

const OBJECTS: Record<string, string> = { tasks: "task", events: "event", notes: "note", routines: "routine", notify: "notification" }

// The accept button's words: "Add task", "Apply edit", "Add people". A
// message to another person is sent from its card in Needs you only.
export function acceptLabel(action: AiAction) {
  if (action.reply) return "Open in Needs you"
  const verb = acceptVerb(action)
  if (verb === "Accept") return verb
  if (verb === "Apply") return "Apply edit"
  const object = OBJECTS[action.tool.split("_")[0]] ?? action.summary.match(/^([^:]+):/)?.[1].toLowerCase()
  return object ? `${verb} ${object}` : verb
}

// Why a workflow's change that would have been saved at once waits for
// a decision, while it waits.
export function heldReason(action: AiAction) {
  return action.status === "proposed" ? action.wait_reason ?? null : null
}

export function usePassed(store: Store, action: () => AiAction) {
  const live = useStore(store)
  const now = useNow()
  return createMemo(() => timePassed(live(), action(), now()))
}

// Why accepting a set leaves this change out: its time has passed, or it
// uses an event whose time has.
export function TimePassed(props: { store: Store; action: AiAction; id?: string }) {
  const passed = usePassed(props.store, () => props.action)
  const uses = useContext(UsesPassed)
  return <Show when={passed() ? TIME_PASSED : uses().get(props.action.id)}>{(text) => <span id={props.id} class="wait-reason passed">{text()}</span>}</Show>
}

type DecideProps = {
  store: Store
  action: AiAction
  icons?: boolean | undefined
  // Awaited before the decision is sent, such as edits still saving.
  before?: (() => Promise<unknown>) | undefined
}

// Accept and Dismiss for a proposal, or Undo once accepted. Clicks stay off
// the row they sit in, which opens its record.
export function Decide(props: DecideProps) {
  const [busy, setBusy] = createSignal(false)
  const passed = usePassed(props.store, () => props.action)
  const run = async (e: MouseEvent, verb: Verb) => {
    e.stopPropagation()
    if (busy()) return
    if (verb === "apply" && props.action.reply) return openNeeds()
    setBusy(true)
    await props.before?.()
    await props.store.ai.decide(props.action, verb)
    setBusy(false)
  }
  return (
    <span class="ai-decide" data-passed={passed() ? "" : undefined} onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
      <Show when={props.action.status === "proposed"} fallback={
        <Show when={props.action.status === "applied" && props.action.undoable}>
          <Button variant="ghost" size="sm" disabled={busy()} onClick={(e: MouseEvent) => run(e, "undo")}>Undo</Button>
        </Show>
      }>
        <Show when={props.icons} fallback={
          <>
            <Button variant={passed() ? "ghost" : "outline"} size="sm" class="accept" disabled={busy()} onClick={(e: MouseEvent) => run(e, "apply")}>{acceptLabel(props.action)}</Button>
            <Button variant={passed() ? "outline" : "ghost"} size="sm" disabled={busy()} onClick={(e: MouseEvent) => run(e, "reject")}>Dismiss</Button>
          </>
        }>
          <IconButton class="accept" label={passed() ? `${acceptLabel(props.action)}. ${TIME_PASSED}` : acceptLabel(props.action)} disabled={busy()} onClick={(e) => run(e, "apply")}>{props.action.reply ? <ChevronRight size={14} /> : <Check size={14} />}</IconButton>
          <IconButton label="Dismiss" disabled={busy()} onClick={(e) => run(e, "reject")}><X size={14} /></IconButton>
        </Show>
      </Show>
    </span>
  )
}

type ProposalRowProps = Omit<JSX.HTMLAttributes<HTMLElement>, "children" | "ref"> & DecideProps & {
  as?: "div" | "li"
  name: JSX.Element
  state?: JSX.Element
  // Drawn after the buttons, such as the action's arguments.
  children?: JSX.Element
}

// One proposed change: its name, its state, then Decide.
export function ProposalRow(props: ProposalRowProps) {
  const [local, others] = splitProps(props, ["as", "name", "state", "children", "store", "action", "icons", "before"])
  // Right-clicking the row offers Decide's own buttons.
  const decide = (verb: Verb) => async () => { await local.before?.(); await local.store.ai.decide(local.action, verb) }
  const menu = (): MenuEntry[] => {
    const a = local.action
    if (a.status === "proposed") return [a.reply ? { label: acceptLabel(a), glyph: ChevronRight, run: openNeeds } : { label: acceptLabel(a), glyph: Check, run: decide("apply") },{ label: "Dismiss", glyph: X, run: decide("reject") }]
    return a.status === "applied" && a.undoable ? [{ label: "Undo", glyph: Undo2, run: decide("undo") }] : []
  }
  return (
    <Dynamic component={local.as ?? "div"} data-status={local.action.status} ref={(el: HTMLElement) => ownMenu(el, menu)} {...others}>
      {local.name}
      {local.state}
      <Decide store={local.store} action={local.action} icons={local.icons} before={local.before} />
      <TimePassed store={local.store} action={local.action} />
      <Show when={heldReason(local.action)}>{(reason) => <span class="wait-reason">{reason()}</span>}</Show>
      {local.children}
    </Dynamic>
  )
}

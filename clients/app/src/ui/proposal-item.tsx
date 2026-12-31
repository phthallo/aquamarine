import { createSignal, Show, splitProps, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"
import { Check, ChevronRight, Undo2, X } from "lucide-solid"
import type { MenuEntry } from "~/actions/action"
import { ownMenu } from "~/menu_target"
import type { Store } from "~/store"
import type { AiAction } from "~/types"
import type { BulkVerb, Verb } from "~/ai_session"
import { openNeeds } from "~/needs"
import { Refused } from "~/notify"
import { createPlace, PlaceProvider, ROW, usePlaced } from "~/one_place"
import { acceptLabel, dismissLabel, TimePassed, undos, idsOf, undoably, accepting, decideWithUndo, type DecideProps, Decide } from "./proposal-row"

// Why a workflow's change that would have been saved at once waits for
// a decision, while it waits. One that takes values out of sight says which.
export function heldReason(action: AiAction) {
  return action.status === "proposed" && !action.collection?.loses ? action.wait_reason ?? null : null
}

// `store.ai.bulk`, with an accepted set as one entry on the Ctrl+Z list.
// `before` is awaited first, as in `decideWithUndo`.
export async function bulkWithUndo(store: Store, key: string, actions: AiAction[], verb: BulkVerb, retry = false, before?: () => Promise<unknown>): Promise<void> {
  const here = store.ai.fromHere()
  if (verb === "undo" || retry) await accepting.get(key)?.catch(() => {})
  if (store.ai.bulks.get(key)?.running || accepting.has(key)) return
  const undo = verb === "undo" && undos.get(idsOf(actions))
  if (undo) return void await undo()
  const run = async () => {
    await before?.()
    if (here()) await store.ai.bulk(key, actions, verb, retry)
  }
  if (verb !== "apply") return run()
  const done = undoably(store, actions, run, async (applied) => {
    const failed = await store.ai.bulk(key, applied, "undo")
    // One that failed for another reason, such as no connection, can be tried again.
    const again = failed.find((f) => !f.refused)
    if (again) throw new Error(again.error)
    if (failed.length) throw new Refused(failed[0].error)
  })
  accepting.set(key, done)
  try {
    await done
  } finally {
    accepting.delete(key)
  }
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
  const [el, setEl] = createSignal<HTMLElement>()
  const place = usePlaced() ?? createPlace(ROW, el)
  // Right-clicking the row offers Decide's own buttons.
  const decide = (verb: Verb) => () => decideWithUndo(local.store, local.action, verb, local.before)
  const menu = (): MenuEntry[] => {
    const a = local.action
    if (a.status === "proposed") return place.elsewhere(a.id) ? [] : [a.reply ? { label: acceptLabel(a, local.store), glyph: ChevronRight, run: openNeeds } : { label: acceptLabel(a, local.store), glyph: Check, run: decide("apply") },{ label: dismissLabel(a), glyph: X, run: decide("reject") }]
    return a.status === "applied" && a.undoable ? [{ label: "Undo", glyph: Undo2, run: decide("undo") }] : []
  }
  return (
    <Dynamic component={local.as ?? "div"} data-status={local.action.status} ref={(row: HTMLElement) => { ownMenu(row, menu); setEl(row) }} {...others}>
      {local.name}
      {local.state}
      <PlaceProvider value={place}><Decide store={local.store} action={local.action} icons={local.icons} before={local.before} /></PlaceProvider>
      <TimePassed store={local.store} action={local.action} />
      <Show when={heldReason(local.action)}>{(reason) => <span class="wait-reason">{reason()}</span>}</Show>
      {local.children}
    </Dynamic>
  )
}

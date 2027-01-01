import { createSignal, createUniqueId, Show, splitProps, type JSX } from "solid-js"
import { Check, ChevronRight, Undo2, X } from "lucide-solid"
import type { MenuEntry } from "~/actions/action"
import { ownMenu } from "~/menu_target"
import type { Store } from "~/store"
import type { AiAction } from "~/types"
import type { BulkVerb, Verb } from "~/ai_session"
import { openNeeds } from "~/needs"
import { Refused } from "~/notify"
import { createPlace, PlaceProvider, ROW, usePlaced, type Place } from "~/one_place"
import { acceptLabel, DISMISS, TimePassed, undos, sets, idsOf, undoably, accepting, decideWithUndo, type DecideProps, Decide } from "./proposal-row"

// Why a workflow's change that would have been saved at once waits for
// a decision, while it waits. One that takes values out of sight says which.
export function heldReason(action: AiAction) {
  return action.status === "proposed" && !action.collection?.loses ? action.wait_reason ?? null : null
}

// `store.ai.bulk`, with an accepted set as one entry on the Ctrl+Z list.
// `before` is awaited first, as in `decideWithUndo`. Answers false when the
// Undo on that list failed, which has said why.
export async function bulkWithUndo(store: Store, key: string, actions: AiAction[], verb: BulkVerb, retry = false, before?: () => Promise<unknown>): Promise<boolean | void> {
  const here = store.ai.fromHere()
  if (verb === "undo" || retry) await accepting.get(key)?.catch(() => {})
  if (store.ai.bulks.get(key)?.running || accepting.has(key)) return
  const undo = verb === "undo" && undos.get(idsOf(actions))
  if (undo) return undo()
  // Without `before` it runs at once, so a second press finds it running.
  const run = async () => {
    if (before) await before()
    if (here()) await store.ai.bulk(key, actions, verb, retry)
  }
  if (verb !== "apply") return run()
  const last = retry ? sets.get(key) : undefined
  const first = last?.actions.some((a) => actions.some((b) => b.id === a.id)) ? last : undefined
  const done = undoably(store, first?.actions ?? actions, run, async (applied) => {
    const failed = await store.ai.bulk(key, applied, "undo")
    // One that failed for another reason, such as no connection, can be tried again.
    const again = failed.find((f) => !f.refused)
    if (again) throw new Error(again.error)
    if (failed.length) throw new Refused(failed[0].error)
  }, key)
  first?.forget()
  accepting.set(key, done)
  try {
    await done
  } finally {
    accepting.delete(key)
  }
}

// Right-clicking a change offers the buttons of its row.
export function decideMenu(el: HTMLElement, place: Place, props: DecideProps) {
  const decide = (verb: Verb) => () => decideWithUndo(props.store, props.action, verb, props.before)
  ownMenu(el, (): MenuEntry[] => {
    const a = props.action
    if (a.status === "proposed") return place.elsewhere(a.id) ? [] : [{ label: acceptLabel(a), ...(a.reply ? { glyph: ChevronRight, run: openNeeds } : { glyph: Check, run: decide("apply") }) }, { label: DISMISS, glyph: X, run: decide("reject") }]
    return a.status === "applied" && a.undoable ? [{ label: "Undo", glyph: Undo2, run: decide("undo") }] : []
  })
}

type ProposalRowProps = Omit<JSX.HTMLAttributes<HTMLElement>, "children" | "ref"> & DecideProps & {
  content: JSX.Element
}

// A proposed change on a record that it changes: what it does, then Decide.
export function ProposalRow(props: ProposalRowProps) {
  const [local, others] = splitProps(props, ["content", "store", "action", "icons", "before"])
  const [el, setEl] = createSignal<HTMLElement>()
  const place = usePlaced() ?? createPlace(ROW, el)
  const content = createUniqueId()
  return (
    <div data-status={local.action.status} ref={(row) => { decideMenu(row, place, local); setEl(row) }} {...others}>
      <span id={content} style={{ display: "contents" }}>{local.content}</span>
      <PlaceProvider value={place}><Decide {...local} describedBy={local.action.status === "proposed" ? content : undefined} /></PlaceProvider>
      <TimePassed store={local.store} action={local.action} />
      <Show when={heldReason(local.action)}>{(reason) => <span class="wait-reason">{reason()}</span>}</Show>
    </div>
  )
}

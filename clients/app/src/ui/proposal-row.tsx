import { createMemo, createSignal, lazy, Show, splitProps, Suspense, useContext, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"
import { Check, ChevronRight, Undo2, X } from "lucide-solid"
import type { MenuEntry } from "~/actions/action"
import { ownMenu } from "~/menu_target"

import type { Store } from "~/store"
import type { AiAction } from "~/types"
import { acceptVerb, countLabel, doneText, makesView, ownVerbs, summaryText, type BulkVerb, type Verb } from "~/ai_session"
import { ApiError } from "~/api"
import { TIME_PASSED, timePassed } from "~/event_times"
import { UsesPassed } from "~/linked_changes"
import { openNeeds } from "~/needs"
import { pressAccept } from "~/keep_focus"
import { NOTHING, notice, partly, Refused, silentUndo } from "~/notify"
import { createPlace, drawsIn, PlaceProvider, ROW, usePlaced } from "~/one_place"
import { useNow, useStore } from "~/solid"
import { Button } from "~/ui/button"
import { IconButton } from "~/ui/icon-button"

const OBJECTS: Record<string, string> = { tasks: "task", events: "event", notes: "note", routines: "routine", notify: "notification", views: "view" }

// The accept button's words: "Add task", "Apply edit", "Add people". A
// message to another person is sent from its card in Needs you only.
export function acceptLabel(action: AiAction) {
  if (action.reply) return "Open in Needs you"
  const own = ownVerbs(action)
  if (own) return own.accept
  const verb = acceptVerb(action)
  if (verb === "Accept") return verb
  if (verb === "Apply") return "Apply edit"
  const object = OBJECTS[action.tool.split("_")[0]] ?? action.summary.match(/^([^:]+):/)?.[1].toLowerCase()
  return object ? `${verb} ${object}` : verb
}

const dismissLabel = (action: AiAction) => ownVerbs(action)?.dismiss ?? "Dismiss"

// Why a workflow's change that would have been saved at once waits for
// a decision, while it waits. One that takes values out of sight says which.
export function heldReason(action: AiAction) {
  return action.status === "proposed" && !action.collection?.loses ? action.wait_reason ?? null : null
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

// The Undo of each accepted change or set that Ctrl+Z can still reach, by
// the ids of its actions. The card's Undo runs the same one, so that the
// change leaves the Ctrl+Z list with it.
const undos = new Map<string, () => Promise<boolean>>()
const idsOf = (actions: AiAction[]) => actions.map((a) => a.id).sort().join()

const namesOf = (actions: AiAction[]) => (actions.length === 1 ? summaryText(actions[0]) : countLabel(actions))

// Runs `accept` with its changes on the Ctrl+Z list from the start, and Undo
// waits for it to end: a press before then would undo an older change.
function undoably<T>(store: Store, actions: AiAction[], accept: () => Promise<T>, undo: (applied: AiAction[]) => Promise<void>): Promise<T> {
  const own = actions.filter((a) => !a.remote)
  if (!own.length) return accept()
  const here = store.ai.fromHere()
  let ended = false
  let listed = true
  let key = ""
  // Without the ones that failed or were undone from their own rows since.
  const applied = () => own.map((a) => store.ai.latest(a)).filter((a) => a.status === "applied" && a.undoable)
  const forget = () => {
    listed = false
    undos.delete(key)
  }
  const running = accept().finally(() => {
    ended = true
    key = idsOf(applied())
    if (key && listed) undos.set(key, takeBack)
  })
  const takeBack = silentUndo(namesOf(own), async () => {
    await running.catch(() => {})
    const left = applied()
    try {
      if (left.length) await undo(left)
    } catch (e) {
      if (e instanceof Refused) forget()
      throw e
    }
    forget()
    return left.length && here() ? partly(left.map((a) => store.ai.latest(a)), namesOf(left)) : NOTHING
  }, undefined, { dropped: forget, stale: () => ended && !applied().length })
  // A tab the person may not see comes or changes, so a notice says so.
  if (own.some(makesView)) void running.then(() => {
    const done = applied()
    if (done.length && here()) notice({ text: done.length > 1 ? doneText(done) : summaryText(done[0]).replace(/^(Add|Change)\b/, (verb) => (verb === "Add" ? "Added" : "Changed")), action: { label: "Undo", run: () => void takeBack() } })
  }, () => {})
  return running
}

// Accepts still running, by the action's id or the set's key. A row or a set
// offers Undo before its accept ends, and the Undo that takes the change off
// the Ctrl+Z list is known only then.
const accepting = new Map<string, Promise<unknown>>()

// Undoes one change. Answers what the server left, as it was edited since.
export async function undoOne(store: Store, id: string, text?: string) {
  const here = store.ai.fromHere()
  try {
    const undone = await store.api.undoAiAction(id)
    here(undone)
    return partly([undone], text)
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 409)) throw e
    here(e.data?.action)
    throw new Refused(e.message, { cause: e.data?.action })
  }
}

// `store.ai.decide`, with an accepted change on the Ctrl+Z list. `before` is
// awaited first, such as edits still saving.
export async function decideWithUndo(store: Store, action: AiAction, verb: Verb, before?: () => Promise<unknown>): Promise<boolean> {
  const here = store.ai.fromHere()
  if (verb === "apply") {
    const done = undoably(store, [action], async () => {
      await before?.()
      return here() && store.ai.decide(store.ai.latest(action), "apply")
    }, async () => {
      await undoOne(store, action.id)
      await store.ai.reload([action])
    })
    accepting.set(action.id, done)
    try {
      return await done
    } finally {
      accepting.delete(action.id)
    }
  }
  if (verb === "undo") {
    await accepting.get(action.id)?.catch(() => false)
    const undo = undos.get(action.id)
    if (undo) return undo()
  }
  await before?.()
  return here() && store.ai.decide(store.ai.latest(action), verb)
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

const Leads = lazy(() => import("~/one_place_links").then((m) => ({ default: m.Leads })))

type DecideProps = {
  store: Store
  action: AiAction
  icons?: boolean | undefined
  // Awaited before the decision is sent, such as edits still saving.
  before?: (() => Promise<unknown>) | undefined
}

// Accept and Dismiss for a proposal, or Undo once accepted. Clicks stay off
// the row they sit in, which opens its record. Where another place on the
// screen has them (one_place.ts), a link to it.
export function Decide(props: DecideProps) {
  const [el, setEl] = createSignal<HTMLElement>()
  const place = usePlaced() ?? createPlace(ROW, el)
  drawsIn(place, el, () => (props.action.status === "proposed" ? [props.action.id] : []))
  return (
    <Show when={props.action.status === "proposed" && place.elsewhere(props.action.id)} fallback={<DecideButtons {...props} ref={setEl} />}>
      <span class="ai-decide" ref={setEl}><Suspense><Leads place={place} actions={[props.action]} /></Suspense></span>
    </Show>
  )
}

function DecideButtons(props: DecideProps & { ref: (el: HTMLElement) => void }) {
  const [busy, setBusy] = createSignal(false)
  const passed = usePassed(props.store, () => props.action)
  const run = async (e: MouseEvent, verb: Verb) => {
    e.stopPropagation()
    if (busy()) return
    if (verb === "apply" && props.action.reply) return openNeeds()
    const { id } = props.action
    const row = e.currentTarget instanceof Element ? e.currentTarget.closest(".uc-set, .ai-items") : null
    const decide = async () => {
      setBusy(true)
      await decideWithUndo(props.store, props.action, verb, props.before)
      setBusy(false)
    }
    if (verb === "apply") await pressAccept(e, decide, () => row?.querySelector<HTMLElement>(`[data-ai-action="${id}"] .ai-decide button`) ?? null)
    else await decide()
  }
  return (
    <span class="ai-decide" ref={props.ref} data-passed={passed() ? "" : undefined} onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
      <Show when={props.action.status === "proposed"} fallback={
        <Show when={props.action.status === "applied" && props.action.undoable}>
          <Button variant="ghost" size="sm" disabled={busy()} onClick={(e: MouseEvent) => run(e, "undo")}>Undo</Button>
        </Show>
      }>
        <Show when={props.icons} fallback={
          <>
            <Button variant={passed() ? "ghost" : "outline"} size="sm" class="accept" disabled={busy()} onClick={(e: MouseEvent) => run(e, "apply")}>{acceptLabel(props.action)}</Button>
            <Button variant={passed() ? "outline" : "ghost"} size="sm" disabled={busy()} onClick={(e: MouseEvent) => run(e, "reject")}>{dismissLabel(props.action)}</Button>
          </>
        }>
          <IconButton class="accept" label={passed() ? `${acceptLabel(props.action)}. ${TIME_PASSED}` : acceptLabel(props.action)} disabled={busy()} onClick={(e) => run(e, "apply")}>{props.action.reply ? <ChevronRight size={12} /> : <Check size={12} />}</IconButton>
          <IconButton label={dismissLabel(props.action)} disabled={busy()} onClick={(e) => run(e, "reject")}><X size={16} /></IconButton>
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
  const [el, setEl] = createSignal<HTMLElement>()
  const place = usePlaced() ?? createPlace(ROW, el)
  // Right-clicking the row offers Decide's own buttons.
  const decide = (verb: Verb) => () => decideWithUndo(local.store, local.action, verb, local.before)
  const menu = (): MenuEntry[] => {
    const a = local.action
    if (a.status === "proposed") return place.elsewhere(a.id) ? [] : [a.reply ? { label: acceptLabel(a), glyph: ChevronRight, run: openNeeds } : { label: acceptLabel(a), glyph: Check, run: decide("apply") },{ label: dismissLabel(a), glyph: X, run: decide("reject") }]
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

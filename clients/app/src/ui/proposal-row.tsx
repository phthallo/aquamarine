import { createMemo, createSignal, Show, Suspense, useContext } from "solid-js"
import { lazy } from "~/lazy"
import { Check, ChevronRight, X } from "lucide-solid"

import type { Store } from "~/store"
import type { AiAction } from "~/types"
import { acceptVerb, countLabel, doneText, itemLabel, makesView, summaryText, type Verb } from "~/ai_session"
import { ApiError } from "~/api"
import { TIME_PASSED, timePassed } from "~/event_times"
import { UsesPassed } from "~/linked_changes"
import { openNeeds } from "~/needs"
import { pressAccept } from "~/keep_focus"
import { NOTHING, notice, partly, Refused, silentUndo } from "~/notify"
import { createPlace, drawsIn, ROW, usePlaced } from "~/one_place"
import { useNow, useStore } from "~/solid"
import { Button } from "~/ui/button"
import { IconButton } from "~/ui/icon-button"

// The accept button's word. A message to another person is sent from its card
// in Needs you only.
export const acceptLabel = (action: AiAction) => (action.reply ? "Open in Needs you" : acceptVerb(action))
export const DISMISS = "Dismiss"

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
export const undos = new Map<string, () => Promise<boolean>>()
// By the key of a set, its changes and how its Undo leaves the list, for "Try
// again", whose one Undo takes back the whole set.
export const sets = new Map<string, { actions: AiAction[]; forget: () => void }>()
export const idsOf = (actions: AiAction[]) => actions.map((a) => a.id).sort().join()

const namesOf = (actions: AiAction[]) => (actions.length === 1 ? summaryText(actions[0]) : countLabel(actions))

// Runs `accept` with its changes on the Ctrl+Z list from the start, and Undo
// waits for it to end: a press before then would undo an older change.
export function undoably<T>(store: Store, actions: AiAction[], accept: () => Promise<T>, undo: (applied: AiAction[]) => Promise<void>, set?: string): Promise<T> {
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
    if (set && sets.get(set)?.forget === forget) sets.delete(set)
  }
  if (set) sets.set(set, { actions: own, forget })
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
      if (e instanceof Refused && !applied().length) forget()
      throw e
    }
    forget()
    return left.length && here() ? partly(left.map((a) => store.ai.latest(a)), namesOf(left)) : NOTHING
  }, undefined, { dropped: forget, again: () => applied().length > 0, stale: () => !listed || (ended && !applied().length) })
  // A tab the person may not see comes or changes, so a notice says so.
  if (own.some(makesView)) void running.then(() => {
    const done = applied()
    if (done.length && here()) notice({ text: done.length > 1 ? doneText(done) : summaryText(done[0]).replace(/^(Add|Change|Schedule)\b/, (verb) => (verb === "Add" ? "Added" : `${verb}d`)), action: { label: "Undo", run: () => void takeBack() } })
  }, () => {})
  return running
}

// Accepts still running, by the action's id or the set's key. A row or a set
// offers Undo before its accept ends, and the Undo that takes the change off
// the Ctrl+Z list is known only then.
export const accepting = new Map<string, Promise<unknown>>()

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

const Leads = lazy(() => import("~/one_place_links").then((m) => ({ default: m.Leads })))

export type DecideProps = {
  store: Store
  action: AiAction
  icons?: boolean | undefined
  // Accept without its fill, where several rows with their own buttons share a screen.
  quiet?: boolean | undefined
  // Awaited before the decision is sent, such as edits still saving.
  before?: (() => Promise<unknown>) | undefined
  // What the change is called, which tells its buttons apart from others'.
  name?: string | undefined
  // The id of the line that says what the change sets: two changes can have
  // the same name.
  describedBy?: string | undefined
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
  const name = () => props.name ?? itemLabel(props.action)
  const run = async (e: MouseEvent, verb: Verb) => {
    e.stopPropagation()
    if (busy()) return
    if (verb === "apply" && props.action.reply) return openNeeds()
    const { id } = props.action
    const row = e.currentTarget instanceof Element ? e.currentTarget.closest(".uc-set") : null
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
          <Button variant="link" tone="quiet" size="sm" class="uc-result-act" aria-label={`Undo ${name()}`} aria-describedby={props.describedBy} disabled={busy()} onClick={(e: MouseEvent) => run(e, "undo")}>Undo</Button>
        </Show>
      }>
        <Show when={props.icons} fallback={
          <>
            <Button variant={passed() ? "ghost" : props.quiet ? "outline" : "default"} size="sm" class="accept" aria-label={`${acceptLabel(props.action)} ${name()}`} aria-describedby={props.describedBy} disabled={busy()} onClick={(e: MouseEvent) => run(e, "apply")}>{acceptLabel(props.action)}</Button>
            <Button variant="ghost" size="sm" aria-label={`${DISMISS} ${name()}`} aria-describedby={props.describedBy} disabled={busy()} onClick={(e: MouseEvent) => run(e, "reject")}>{DISMISS}</Button>
          </>
        }>
          <IconButton class="accept" label={`${acceptLabel(props.action)} ${name()}${passed() ? `. ${TIME_PASSED}` : ""}`} aria-describedby={props.describedBy} disabled={busy()} onClick={(e) => run(e, "apply")}>{props.action.reply ? <ChevronRight size={12} /> : <Check size={12} />}</IconButton>
          <IconButton label={`${DISMISS} ${name()}`} aria-describedby={props.describedBy} disabled={busy()} onClick={(e) => run(e, "reject")}><X size={16} /></IconButton>
        </Show>
      </Show>
    </span>
  )
}

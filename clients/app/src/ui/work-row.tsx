import { createComputed, createEffect, createMemo, For, on, Show, type Accessor, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"
import { Bot, MessageSquare, Workflow } from "lucide-solid"

import { Button } from "~/ui/button"

import "../styles/work-row.css"

// The rows of one list, each kept by its item's id, so new facts about an
// item leave its row, the focus in it and its bar as they are. When the
// row that holds the focus goes, the focus moves to the row after it, else
// the one before it, else to `after`: to the row and not to its Stop, which
// a second press would set off. A row that takes the lost one's place, with
// another id but the same `group`, gets it before any of these. A row that
// moves up the list leaves the document for a moment, which drops its focus,
// so the focus is put back.
export function WorkList<T extends { id: string; group?: string | undefined }>(props: {
  items: T[]
  class: string
  after?: () => HTMLElement | null | undefined
  children: (item: Accessor<T>) => JSX.Element
}) {
  let list: HTMLUListElement | undefined
  let lost = false
  let heir: string | undefined
  let held: HTMLElement | undefined
  const keys = createMemo(() => props.items.map(({ id, group }) => ({ id, group })))
  const ids = createMemo(() => keys().map((key) => key.id))
  // A computed runs before the rows change.
  createComputed<{ id: string; group?: string | undefined }[]>((before) => {
    const now = keys()
    const at = list ? [...list.children].findIndex((row) => row.contains(document.activeElement)) : -1
    held = at >= 0 ? document.activeElement as HTMLElement : undefined
    const kept = (id: string) => now.some((key) => key.id === id)
    const gone = before[at]
    if (gone && !kept(gone.id)) {
      lost = true
      const same = gone.group && now.find((key) => key.group === gone.group)
      heir = (same || [...before.slice(at + 1), ...before.slice(0, at).reverse()].find((key) => kept(key.id)))?.id
    }
    return now
  }, [])
  createEffect(on(ids, (now) => {
    if (!lost) {
      if (held?.isConnected && document.activeElement !== held) held.focus({ preventScroll: true })
      return
    }
    lost = false
    const row = heir ? list?.children[now.indexOf(heir)] as HTMLElement | undefined : props.after?.()
    if (!row) return
    row.tabIndex = -1
    row.focus()
  }))
  return (
    <ul class={props.class} ref={list}>
      <For each={ids()}>{(id) => {
        const item = createMemo<T>((last) => props.items.find((i) => i.id === id) ?? last!)
        return props.children(item)
      }}</For>
    </ul>
  )
}

// Who did a piece of work: a workflow, an agent, or the AI the member asked.
export type WorkWriter = "workflow" | "agent" | "ai"

export const WRITERS = {
  workflow: { icon: Workflow, label: "Workflow" },
  agent: { icon: Bot, label: "Agent" },
  ai: { icon: MessageSquare, label: "You asked" },
}

const WriterIcon = (props: { kind: WorkWriter }) => (
  <span class="uc-work-icon" data-writer={props.kind} role="img" aria-label={WRITERS[props.kind].label}>
    <Dynamic component={WRITERS[props.kind].icon} size={16} aria-hidden="true" />
  </span>
)

// The rows of work in progress and of work that ended share one grid
// (work-row.css): icon, name, result, time. In a narrow container the time
// goes. A row's other lines start where the name does.

// One piece of AI work in progress: how far along it is in the result's
// column, Stop in the time's. While it runs, a moving bar is its last line;
// the bar has no end because a run's length is not known ahead, so without
// motion the word "Running" stands in for it.
export type WorkRowProps = {
  writer: WorkWriter
  name: string
  // Quiet facts after the name, such as the writer where the name is another.
  facts: string[]
  // How far along, such as "3 changes" and "2 min", or "next run 16:00". The
  // last is left out first where the line is short.
  meta: string[]
  // Opens what the work is on, where that can be opened.
  onOpen?: (() => void) | undefined
  // Running now, rather than waiting for its next run.
  live: boolean
  // The latest steps, oldest first.
  steps?: string[]
  // Steps taken before the ones `steps` lists.
  earlierSteps?: number
  onStop: () => void
  // The agent that handed this work on, and how to open their plan note.
  from?: { name: string; onPlan?: (() => void) | undefined } | undefined
  stopping?: boolean
}

// A piece of AI work that ended: its name, what came of it and when, and a
// second line with the change or the error where there is one. `runs` is how
// many the row stands for. `more` counts the changes `detail` doesn't name.
// `also` follows `detail` and stays whole when `detail` is cut.
export function FinishedRow(props: {
  writer: WorkWriter
  name: string
  runs?: number | undefined
  facts: string[]
  result: string
  tone?: "quiet" | "review" | "failed" | undefined
  when: string
  detail?: string | undefined
  also?: string
  more?: number
  onOpen: () => void
}) {
  return (
    <li>
      <button type="button" class="uc-work-row uc-work-ended" data-tone={props.tone} data-lines={props.detail ? 2 : 1} onClick={() => props.onOpen()}>
        <WriterIcon kind={props.writer} />
        <span class="uc-work-name">
          <span class="uc-work-called">
            <span class="uc-work-title">{props.name}</span>
            <Show when={(props.runs ?? 1) > 1}>
              <span class="uc-work-fact" aria-hidden="true">×{props.runs}</span>
              <span class="sr-only">{props.runs} runs</span>
            </Show>
          </span>
          <For each={props.facts}>{(fact) => <span class="uc-work-fact">{fact}</span>}</For>
        </span>
        <Show when={props.result}><span class="uc-work-result">{props.result}</span></Show>
        <span class="uc-work-when">{props.when}</span>
        <Show when={props.detail}>
          <span class="uc-work-detail"><span>{props.detail}</span><Show when={props.also}><span> {props.also}</span></Show><Show when={props.more}><span class="uc-work-more">, and {props.more} more</span></Show></span>
        </Show>
      </button>
    </li>
  )
}

export function WorkRow(props: WorkRowProps) {
  return (
    <li class="uc-work-row uc-work">
      <WriterIcon kind={props.writer} />
      <p class="uc-work-name">
        <span class="uc-work-called">
          <Show when={props.onOpen} fallback={<span class="uc-work-title">{props.name}</span>}>
            <button type="button" class="uc-work-title uc-work-open" onClick={() => props.onOpen?.()}><span>{props.name}</span></button>
          </Show>
        </span>
        <For each={props.facts}>{(fact) => <span class="uc-work-fact">{fact}</span>}</For>
      </p>
      <p class="uc-work-meta"><For each={props.meta}>{(fact) => <span>{fact}</span>}</For></p>
      {/* Not `disabled`, which would drop the focus. */}
      <Button variant="outline" size="sm" class="uc-work-stop" aria-disabled={props.stopping || undefined} aria-label={`Stop ${props.name}`} onClick={() => { if (!props.stopping) props.onStop() }}>
        Stop
      </Button>
      <Show when={props.from}>
        {(from) => (
          <p class="uc-work-from">
            <span>From {from().name}</span>
            <Show when={from().onPlan}>
              <button type="button" class="uc-work-open" onClick={() => from().onPlan?.()}>plan note</button>
            </Show>
          </p>
        )}
      </Show>
      <Show when={props.steps?.length}>
        <Show when={props.earlierSteps}><p class="uc-work-earlier">{props.earlierSteps} earlier</p></Show>
        <ol class="uc-work-steps" start={(props.earlierSteps ?? 0) + 1}>
          <For each={props.steps}>{(step, i) => <li aria-current={props.live && i() === props.steps!.length - 1 ? "step" : undefined}>{step}</li>}</For>
        </ol>
      </Show>
      <Show when={props.live}>
        <div class="meter uc-work-bar" role="progressbar" aria-label={`${props.name}, running`}><span class="meter-fill" /></div>
        <p class="uc-work-running">Running</p>
      </Show>
    </li>
  )
}

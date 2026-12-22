import { createComputed, createEffect, createMemo, For, on, Show, type Accessor, type JSX } from "solid-js"

import { cn } from "~/lib/utils"
import { Button } from "~/ui/button"

import "../styles/work-row.css"

// The rows of one list, each kept by its item's id, so new facts about an
// item leave its row, the focus in it and its bar as they are. When the
// row that holds the focus goes, the focus moves to the row after it, else
// the one before it, else to `after`: to the row and not to its Stop, which
// a second press would set off.
export function WorkList<T extends { id: string }>(props: {
  items: T[]
  class: string
  after?: () => HTMLElement | null | undefined
  children: (item: Accessor<T>) => JSX.Element
}) {
  let list: HTMLUListElement | undefined
  let lost = false
  let heir: string | undefined
  const ids = createMemo(() => props.items.map((item) => item.id))
  // A computed runs before the rows change.
  createComputed<string[]>((before) => {
    const now = ids()
    const at = list ? [...list.children].findIndex((row) => row.contains(document.activeElement)) : -1
    if (at >= 0 && !now.includes(before[at])) {
      lost = true
      heir = [...before.slice(at + 1), ...before.slice(0, at).reverse()].find((id) => now.includes(id))
    }
    return now
  }, [])
  createEffect(on(ids, (now) => {
    if (!lost) return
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

// One piece of AI work in progress: the writer's dot and name, what it is
// doing, how far along it is, Stop, and the steps it has taken, the latest
// one bold while it runs. While it runs, a moving bar under the first line;
// the bar has no end because a run's length is not known ahead, so without
// motion the word "Running" stands in for it. `compact` (phones, narrow
// tiles) puts the time and the writer under the title and leaves the steps
// out. Colours and spacing come from the `--uc-*` tokens in work-row.css.
export type WorkRowProps = {
  // The writer's hue, beside its name: a CSS colour.
  hue: string
  writer: string
  // Empty where the writer's name says it all.
  title: string
  // How far along, such as "3 changes" and "2 min", or "next run 16:00".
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
  compact?: boolean
  class?: string
}

// A piece of AI work that ended: its title and when, over what came of it.
// `tone` marks an outcome that waits for the member, or a failure; `writer`
// is given where the title doesn't say who did it.
export function FinishedRow(props: { title: string; when: string; writer?: string | undefined; outcome: string; tone?: "review" | "failed" | undefined; onOpen: () => void }) {
  return (
    <li>
      <button type="button" class="uc-work-ended" onClick={() => props.onOpen()}>
        <span class="uc-work-ended-title">{props.title}</span>
        <span class="uc-work-when">{props.when}</span>
        <span class="uc-work-result">
          <Show when={props.writer}><span>{props.writer}</span></Show>
          <span class={cn("uc-work-outcome", props.tone)}>{props.outcome}</span>
        </span>
      </button>
    </li>
  )
}

export function WorkRow(props: WorkRowProps) {
  const name = () => props.title || props.writer
  const title = (text: () => string) => (
    <Show when={props.onOpen} fallback={<span class="uc-work-title">{text()}</span>}>
      <button type="button" class="uc-work-title uc-work-open" onClick={() => props.onOpen?.()}>{text()}</button>
    </Show>
  )
  const meta = (writer: () => string) => (
    <span class="uc-work-meta">
      <Show when={props.live}><span class="uc-work-running">Running</span></Show>
      <For each={props.meta}>{(fact) => <span>{fact}</span>}</For>
      {/* Last, so it is the first left out where the line is short. */}
      <Show when={writer()}><span class="uc-work-by">{writer()}</span></Show>
    </span>
  )
  return (
    <li class={cn("uc-work", props.compact && "compact", props.class)} style={{ "--uc-work-hue": props.hue }}>
      <div class="uc-work-head">
        <span class="uc-dot" aria-hidden="true" />
        <Show when={props.compact} fallback={
          <>
            <p class="uc-work-what"><b>{props.writer}</b><Show when={props.title}>{title(() => props.title)}</Show></p>
            {meta(() => "")}
          </>
        }>
          <p class="uc-work-what">{title(name)}{meta(() => (props.title ? props.writer : ""))}</p>
        </Show>
        {/* Not `disabled`, which would drop the focus. */}
        <Button variant="outline" size="sm" class="uc-work-stop" aria-disabled={props.stopping || undefined} aria-label={`Stop ${name()}`} onClick={() => { if (!props.stopping) props.onStop() }}>
          Stop
        </Button>
      </div>
      <Show when={props.live}>
        <div class="meter uc-work-bar" role="progressbar" aria-label={`${name()}, running`}><span class="meter-fill" /></div>
      </Show>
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
      <Show when={!props.compact && props.steps?.length}>
        <Show when={props.earlierSteps}><p class="uc-work-earlier">{props.earlierSteps} earlier</p></Show>
        <ol class="uc-work-steps" start={(props.earlierSteps ?? 0) + 1}>
          <For each={props.steps}>{(step, i) => <li aria-current={props.live && i() === props.steps!.length - 1 ? "step" : undefined}>{step}</li>}</For>
        </ol>
      </Show>
    </li>
  )
}

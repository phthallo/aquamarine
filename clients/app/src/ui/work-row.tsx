import { For, Show } from "solid-js"

import { cn } from "~/lib/utils"
import { Button } from "~/ui/button"

import "../styles/work-row.css"

// One piece of AI work in progress: the writer's dot and name, what it is
// doing, how far along it is, Stop, and the steps it has taken, the latest
// one bold while it runs. While it runs, a moving bar under the first line; the bar has
// no end because a run's length is not known ahead. `compact` (phones,
// narrow tiles) puts the writer and the time above the title and leaves
// the steps out. Colours and spacing come from the `--uc-*` tokens in
// work-row.css.
export type WorkRowProps = {
  // The writer's hue, beside its name: a CSS colour.
  hue: string
  writer: string
  title: string
  // How far along, such as "3 changes · 2 min" or "next run 16:00".
  meta: string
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

export function WorkRow(props: WorkRowProps) {
  const name = () => props.title || props.writer
  const title = () => (
    <Show when={props.onOpen} fallback={<span class="uc-work-title">{props.title}</span>}>
      <button type="button" class="uc-work-title uc-work-open" onClick={() => props.onOpen?.()}>{props.title}</button>
    </Show>
  )
  const stop = () => (
    <Button variant="outline" size="sm" class="uc-work-stop" disabled={props.stopping} aria-label={`Stop ${name()}`} onClick={() => props.onStop()}>
      Stop
    </Button>
  )
  return (
    <li class={cn("uc-work", props.compact && "compact", props.live && "live", props.class)} style={{ "--uc-work-hue": props.hue }}>
      <div class="uc-work-head">
        <span class="uc-dot" style={{ background: props.hue }} aria-hidden="true" />
        <Show when={props.compact} fallback={
          <p class="uc-work-what"><b class="uc-writer">{props.writer}</b><Show when={props.title}><span class="uc-work-sep"> · </span>{title()}</Show></p>
        }>
          <p class="uc-work-what"><span class="uc-work-meta">{props.writer} · {props.meta}</span><Show when={props.title}>{title()}</Show></p>
        </Show>
        <Show when={!props.compact}><span class="uc-work-meta">{props.meta}</span></Show>
        {stop()}
      </div>
      <Show when={props.from}>
        {(from) => (
          <p class="uc-work-from">
            From {from().name}
            <Show when={from().onPlan}>
              <span class="uc-work-sep"> · </span>
              <button type="button" class="uc-work-open" onClick={() => from().onPlan?.()}>plan note</button>
            </Show>
          </p>
        )}
      </Show>
      <Show when={props.live}>
        <div class="meter uc-work-bar" role="progressbar" aria-label={`${name()}, running`}><span class="meter-fill" /></div>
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

import { createMemo, onCleanup, Show, type Accessor, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"
import { ArrowUpRight, Link, Mail, type LucideProps } from "lucide-solid"
import type { Store } from "~/store"
import type { TaskSource } from "~/types"
import { fmtDayLabel, fmtFullDate, fmtTime, fmtWeekday, localDay } from "~/format"
import { hostFor } from "~/extensions/hosts"
import { openExtensionUrl } from "~/extensions/open_url"
import { attempt } from "~/notify"
import { inTauri, openExternal } from "~/platform"
import { viewIcon } from "~/screens/nav"
import { openRecord } from "~/screens/open_reference"
import { useNow, useStore } from "~/solid"
import { tip } from "~/ui/tip"
import { dayOf } from "~/zone"
import { GithubMark } from "~/ui/brand-marks"

import "../styles/task_source.css"

// Slack's mark in its own colours, as its brand guidelines require.
const SlackMark = () => (
  <svg viewBox="0 0 122.8 122.8" aria-hidden="true">
    <path fill="#E01E5A" d="M25.8 77.6c0 7.1-5.8 12.9-12.9 12.9S0 84.7 0 77.6s5.8-12.9 12.9-12.9h12.9v12.9zm6.5 0c0-7.1 5.8-12.9 12.9-12.9s12.9 5.8 12.9 12.9v32.3c0 7.1-5.8 12.9-12.9 12.9s-12.9-5.8-12.9-12.9V77.6z" />
    <path fill="#36C5F0" d="M45.2 25.8c-7.1 0-12.9-5.8-12.9-12.9S38.1 0 45.2 0s12.9 5.8 12.9 12.9v12.9H45.2zm0 6.5c7.1 0 12.9 5.8 12.9 12.9s-5.8 12.9-12.9 12.9H12.9C5.8 58.1 0 52.3 0 45.2s5.8-12.9 12.9-12.9h32.3z" />
    <path fill="#2EB67D" d="M97 45.2c0-7.1 5.8-12.9 12.9-12.9s12.9 5.8 12.9 12.9-5.8 12.9-12.9 12.9H97V45.2zm-6.5 0c0 7.1-5.8 12.9-12.9 12.9s-12.9-5.8-12.9-12.9V12.9C64.7 5.8 70.5 0 77.6 0s12.9 5.8 12.9 12.9v32.3z" />
    <path fill="#ECB22E" d="M77.6 97c7.1 0 12.9 5.8 12.9 12.9s-5.8 12.9-12.9 12.9-12.9-5.8-12.9-12.9V97h12.9zm0-6.5c-7.1 0-12.9-5.8-12.9-12.9s5.8-12.9 12.9-12.9h32.3c7.1 0 12.9 5.8 12.9 12.9s-5.8 12.9-12.9 12.9H77.6z" />
  </svg>
)

const Icon = (props: { of: (p: LucideProps) => JSX.Element }) => <Dynamic component={props.of} size={14} aria-hidden="true" />

// A service without a mark here is named in the line instead.
const MARKS: Record<string, () => JSX.Element> = {
  slack: SlackMark,
  github: () => <GithubMark />,
  gmail: () => <Icon of={Mail} />,
  fastmail: () => <Icon of={Mail} />
}
const markOf = (source: TaskSource) => (source.service && Object.hasOwn(MARKS, source.service) ? MARKS[source.service] : undefined)

const WORDS: Record<string, string> = {
  sent: "sent", received: "received", review_requested: "review requested", assigned: "assigned", opened: "opened", added: "added", set: "set", renews: "renews", last_spoke: "last spoke"
}

const LONG_AGO = 7

// The date as a time for today, a weekday for the past week, else a date, and
// whole, both in the member's time zone and date format. A day has no time.
export function sourceDate(at: string, zone: string | undefined, timeFormat: string, now: number): { short: string; full: string } | null {
  const isDay = /^\d{4}-\d\d-\d\d$/.test(at)
  if (!isDay && Number.isNaN(Date.parse(at))) return null
  const today = dayOf(new Date(now), zone)
  const day = isDay ? at : dayOf(new Date(at), zone)
  const date = localDay(day)
  if (Number.isNaN(date.getTime())) return null
  const days = Math.round((localDay(today).getTime() - date.getTime()) / 86_400_000)
  const time = isDay ? "" : fmtTime(at, timeFormat, zone)
  return {
    short: days === 0 ? time || "today" : days > 0 && days < LONG_AGO ? fmtWeekday(date) : fmtDayLabel(date, today),
    full: [fmtFullDate(date), time].filter(Boolean).join(", ")
  }
}

const PRESS = 500

// A finger held on the date shows it whole. The row, which takes a hold as
// the start of a drag or its menu, doesn't see this one.
function held(el: HTMLElement, show: () => void, hide: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let was = false
  const end = () => clearTimeout(timer)
  const down = (e: PointerEvent) => {
    was = false
    if (e.pointerType !== "touch") return
    e.stopPropagation()
    timer = setTimeout(() => { was = true; show() }, PRESS)
  }
  // The lift ends in a click, which would open the task.
  const click = (e: MouseEvent) => {
    if (!was) return
    was = false
    e.preventDefault()
    e.stopPropagation()
  }
  const menu = (e: Event) => {
    if (!was && !timer) return
    e.preventDefault()
    e.stopPropagation()
  }
  const elsewhere = (e: Event) => { if (!el.contains(e.target as Node)) hide() }
  el.addEventListener("pointerdown", down)
  for (const type of ["pointerup", "pointercancel"]) el.addEventListener(type, end)
  el.addEventListener("click", click)
  el.addEventListener("contextmenu", menu)
  document.addEventListener("pointerdown", elsewhere, true)
  onCleanup(() => { end(); document.removeEventListener("pointerdown", elsewhere, true) })
}

function When(props: { store: Store; at: string; kind: string }) {
  const store = useStore(props.store)
  const now = useNow()
  const date = createMemo(() => sourceDate(props.at, store().timezone, store().timeFormat, now()))
  return (
    <Show when={WORDS[props.kind] ? date() : null}>{(d) => (
      <span class="date" ref={(el) => { const t = tip(el, () => d().full); held(el, t.show, t.hide) }}>{WORDS[props.kind]} {d().short}</span>
    )}</Show>
  )
}

// An extension that isn't installed here is only known by its id.
const nameOf = (source: TaskSource, installed: string | undefined) => (source.extension ? installed ?? source.name.charAt(0).toUpperCase() + source.name.slice(1) : source.name)

const hashNav = { go: (route: string) => { window.location.hash = `#/${route}` } }

// `quote`: a press on the words shows or hides the message itself.
export function sourceLine(store: Store, source: Accessor<TaskSource>, open: Accessor<boolean | undefined>, quote?: { shown: Accessor<boolean>; toggle: () => void }): JSX.Element {
  const live = useStore(store)
  const extension = () => source().extension
  const states = () => (live(), extension() ? hostFor(store)?.states().find((s) => s.id === extension()) : undefined)
  const view = () => (states(), hostFor(store)?.views().find((v) => v.extensionId === extension()))
  const called = () => nameOf(source(), states()?.manifest.name)
  const mark = () => markOf(source())
  const hasDate = () => !!source().date && !!WORDS[source().date_kind ?? ""]
  // What the item is, in the service's own words, as plain text. A name's comma
  // is cut with it, so that none starts a line.
  const what = () => {
    const s = source()
    const number = s.kind && s.number ? `${s.kind === "pull_request" ? "PR" : "issue"} #${s.number}` : ""
    const slash = number && s.place ? s.place.indexOf("/") + 1 : 0
    const channel = !!s.person && !!s.place?.startsWith("#")
    // The name stands in for a mark, or for all that is missing.
    const named = !s.person && !s.place && !s.subject || !extension() && !mark()
    const comma = (more: unknown) => (more ? "," : "")
    return (
      <>
        <Show when={named}>{called()}{comma(s.person || s.place || s.subject || hasDate())} </Show>
        <Show when={s.person}><span class="cut person"><bdi>{s.person}</bdi>{comma(!channel && (s.place || s.subject || hasDate()))}</span>{channel ? " in " : " "}</Show>
        <Show when={s.place}>
          <span class="cut"><span class="owner">{s.place!.slice(0, slash)}</span><bdi>{s.place!.slice(slash)}</bdi>{number ? "" : comma(s.subject || hasDate())}</span>{" "}
          <Show when={number}>{number}{comma(s.subject || hasDate())} </Show>
        </Show>
        <Show when={s.subject}><span class="cut"><bdi>{s.subject}</bdi>{comma(hasDate())}</span>{" "}</Show>
      </>
    )
  }
  const words = () => (
    <>
      <span class="mark" role={mark() ? "img" : undefined} aria-label={mark() ? source().name : undefined}>
        {extension() ? <Icon of={viewIcon(view()?.listing?.icon ?? view()?.icon ?? "")} /> : mark()?.() ?? <Icon of={Link} />}
      </span>
      <span class="said">
        {what()}
        <Show when={hasDate()}><When store={store} at={source().date!} kind={source().date_kind!} /></Show>
      </span>
    </>
  )
  return (
    <>
      <Show when={extension() && source().record_id} fallback={quote ? <button type="button" class="from" aria-expanded={quote.shown()} onClick={quote.toggle}>{words()}</button> : <span class="from">{words()}</span>}>{(record) => (
        <button type="button" class="from" onClick={(e) => { e.stopPropagation(); openRecord(store, hashNav, extension()!, record()) }}>{words()}</button>
      )}</Show>
      <Show when={open() && source().url}>{sourceOpen(store, source)}</Show>
    </>
  )
}

// The row around it opens, finishes, drags or picks its task. None of them may
// see a press here, so it ends at the arrow, before the listeners on the
// document that Solid and the drags use.
const own = (e: Event) => e.stopPropagation()

export function sourceOpen(store: Store, source: Accessor<TaskSource>): JSX.Element {
  const live = useStore(store)
  const name = () => {
    const { extension } = source()
    return nameOf(source(), (live(), extension ? hostFor(store)?.states().find((s) => s.id === extension)?.manifest.name : undefined))
  }
  const click = (e: MouseEvent) => {
    e.stopPropagation()
    const { extension, url } = source()
    if (!extension && !inTauri()) return
    e.preventDefault()
    void (extension ? openExtensionUrl(url!) : attempt(() => openExternal(url!)))
  }
  return (
    <a class="source-open" href={source().url} target="_blank" rel="noopener noreferrer" draggable={false}
      aria-label={`Open in ${name()}`} title={`Open in ${name()}`}
      on:click={click} on:pointerdown={own} on:touchstart={own} on:contextmenu={own} on:dblclick={own}
      on:keydown={(e) => { if (e.key === "Enter" || e.key === " ") own(e) }}><ArrowUpRight size={16} aria-hidden="true" /></a>
  )
}

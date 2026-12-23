import { children, createUniqueId, Show, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"
import { Bell, CalendarDays, ChevronDown, LayoutGrid, Plug, UserRound } from "lucide-solid"

import { WRITERS } from "~/ui/work-row"

import "../styles/notice-row.css"

// The rows of the notifications panel, on the same line as a Working now row
// (ui/work-row.tsx): icon, name, result, time. What the row says is under it,
// then its answers. `aside` takes the time's place on hover and focus.

export type NoticeSource = "workflow" | "agent" | "ai" | "client" | "member" | "extension" | "event" | "notice"

const SOURCES = {
  ...WRITERS,
  ai: { icon: WRITERS.ai.icon, label: "AI" },
  client: { icon: Plug, label: "MCP client" },
  member: { icon: UserRound, label: "Member" },
  extension: { icon: LayoutGrid, label: "Extension" },
  event: { icon: CalendarDays, label: "Event" },
  notice: { icon: Bell, label: "" },
}

export type NoticeRowProps = {
  source: NoticeSource
  // The source's word for a screen reader, where it is not the usual one.
  sourceLabel?: string | undefined
  name: string
  // What came of it, after the name.
  result?: string | undefined
  tone?: "quiet" | "review" | "failed" | undefined
  detail?: string | undefined
  when?: string | undefined
  unread?: boolean | undefined
  // It waits for the person: the name is bold.
  strong?: boolean | undefined
  onOpen?: (() => void) | undefined
  // Set on a row that opens to a list under it.
  expanded?: boolean | undefined
  answers?: JSX.Element
  aside?: JSX.Element
  ref?: ((el: HTMLElement) => void) | undefined
}

export function NoticeRow(props: NoticeRowProps) {
  const detail = createUniqueId()
  // Made once: reading either prop makes new elements.
  const answers = children(() => props.answers)
  const aside = children(() => props.aside)
  const spoken = () => `${props.unread ? "Unread: " : ""}${props.sourceLabel ?? SOURCES[props.source].label} `.trimStart()
  return (
    <div ref={props.ref} class="uc-notice" data-tone={props.tone} data-strong={props.strong ? "" : undefined} data-open={props.onOpen ? "" : undefined}>
      <span class="uc-notice-icon" aria-hidden="true"><Dynamic component={SOURCES[props.source].icon} size={16} /></span>
      <Dynamic component={props.onOpen ? "button" : "p"} class="uc-notice-line" {...(props.onOpen ? { type: "button", "data-row": "" } : {})}
        aria-expanded={props.expanded} aria-describedby={props.onOpen && props.detail ? detail : undefined} onClick={() => props.onOpen?.()}>
        <span class="sr-only">{spoken()}</span>
        <span class="uc-notice-name">{props.name}</span>
        <Show when={props.result}>{" "}<span class="uc-notice-result">{props.result}</span></Show>
      </Dynamic>
      <span class="uc-notice-end">
        <Show when={props.when}><span class="uc-notice-when">{props.when}</span></Show>
        <Show when={props.expanded !== undefined}><ChevronDown size={16} aria-hidden="true" /></Show>
        <Show when={aside()}><span class="uc-notice-aside">{aside()}</span></Show>
      </span>
      <Show when={props.detail}><p class="uc-notice-detail" id={detail}>{props.detail}</p></Show>
      <Show when={answers()}><div class="uc-notice-answers">{answers()}</div></Show>
    </div>
  )
}

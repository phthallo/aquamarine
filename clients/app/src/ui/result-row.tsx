import { children, For, Show, splitProps, type Component, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"
import { ChevronDown } from "lucide-solid"

import { cn } from "~/lib/utils"
import { Button } from "~/ui/button"

import "../styles/result-row.css"

export type ResultIcon = Component<{ size?: number; "aria-hidden"?: "true" }>

// A record that a piece of work is about, one row for each: its icon, its name
// and its value. While it waits for the member the name is bold, the value is
// under it, and the row has a tick or the buttons that decide it; once done
// the name is quiet, the value bold, and the row has one action. The caller
// gives the words; nothing here knows what the work or the record is.
type RowAttributes = Omit<JSX.HTMLAttributes<HTMLLIElement>, "children">
export type ResultRowProps = RowAttributes & {
  icon: ResultIcon
  name: string
  // Opens the record. Without it the name is plain text.
  onOpen?: (() => void) | undefined
  // What the name's button is called, where the name alone doesn't tell it apart.
  openLabel?: string | undefined
  // In place of the name: a field that edits it, or a longer text.
  field?: JSX.Element
  // The id of the line with the state, which describes the row's buttons.
  stateId?: string | undefined
  // How the record is now.
  state?: string | undefined
  // The values that the state replaced, struck through.
  was?: string[] | undefined
  // Said beside the state in quiet ink.
  note?: string | undefined
  // A field of the value, before the rest of it and a comma.
  lead?: JSX.Element
  // "off": taken back. "ask": waits for the member.
  tone?: "off" | "ask" | undefined
  // Whether to take it with the others that wait.
  tick?: JSX.Element
  // `name`: what the button is called where its label alone is ambiguous.
  action?: { label: string; name?: string | undefined; run: (e: MouseEvent) => void } | undefined
  // The buttons that decide a waiting record, in place of `action`. On a
  // narrow row they go under the words.
  buttons?: JSX.Element
  // Under the row's words, such as the details of a record that nothing opens.
  children?: JSX.Element
  // Under all of it, as wide as the row, such as a preview.
  below?: JSX.Element
}

const OWN = ["icon", "name", "onOpen", "openLabel", "field", "stateId", "state", "was", "note", "lead", "tone", "tick", "action", "buttons", "children", "below"] as const

export function ResultRow(given: ResultRowProps) {
  const [props, others] = splitProps(given, OWN)
  const name = () => <span class="uc-result-words" title={props.name}>{props.name}</span>
  const field = children(() => props.field), lead = children(() => props.lead)
  return (
    <li {...others} class={cn("uc-result", others.class)} data-tone={props.tone}>
      {props.tick}
      <Dynamic component={props.icon} size={16} aria-hidden="true" />
      <div class="uc-result-body">
        <Show when={!field()} fallback={field()}>
          <Show when={props.onOpen} fallback={<span class="uc-result-name">{name()}</span>}>
            <button type="button" class="uc-result-name" aria-label={props.openLabel} onClick={() => props.onOpen?.()}>{name()}</button>
          </Show>
        </Show>
        <Show when={props.state || props.was?.length || props.note || lead()}>
          <p class="uc-result-state" id={props.stateId}>
            {lead()}<Show when={lead() && (props.state || props.note)}>,</Show>
            <Show when={props.state}><b>{props.state}</b></Show>
            <For each={props.was}>{(was) => <>{" "}<span class="sr-only">instead of </span><s>{was}</s></>}</For>
            <Show when={props.note}>{" "}<span>{props.note}</span></Show>
          </p>
        </Show>
        {props.children}
      </div>
      <Show when={props.action}>{(action) => (
        <Button variant="link" tone={props.tone === "ask" ? "accent" : "quiet"} size="sm" class="uc-result-act" aria-label={action().name} onClick={(e: MouseEvent) => action().run(e)}>{action().label}</Button>
      )}</Show>
      {props.buttons}
      {props.below}
    </li>
  )
}

// Rows on their own, where nothing closes them.
export const ResultList = (props: { children?: JSX.Element; ref?: ((el: HTMLUListElement) => void) | undefined }) => <ul class="uc-result-list" ref={props.ref}>{props.children}</ul>

// The answers to choose from, one row for each: a press sends it. `detail` is
// what tells an answer from one of the same name, in quiet ink.
export const Choices = (props: { label: string; disabled?: boolean | undefined; of: { label: string; detail?: string | undefined; run: () => void; key?: string | undefined }[] }) => (
  <ul class="uc-result-list uc-choices" aria-label={props.label}>
    <For each={props.of}>{(choice) => <li><button type="button" disabled={props.disabled} data-key={choice.key} onClick={() => choice.run()}>{choice.label}<Show when={choice.detail}>{" "}<small>{choice.detail}</small></Show></button></li>}</For>
  </ul>
)

// Rows with what stands under them, which one button closes to a line of its
// icon, name and state, and opens again. It is the same button in both, so the
// focus stays on it: a chevron at the end of the line of `foot`, or of the
// first row where there is no such line, and the whole line when closed.
export type ResultsProps = {
  open: boolean
  // None for rows within something that closes as a whole.
  onToggle?: (() => void) | undefined
  // What the closed line says. Two lists on one screen are told apart by
  // `of`, which only a screen reader gets.
  // `asks`: it waits for the member, so its name is what stands out.
  line: { icon: ResultIcon; name?: string | undefined; state?: string | undefined; asks?: boolean | undefined }
  of?: string
  // ResultRows.
  rows?: JSX.Element
  list?: ((el: HTMLUListElement) => void) | undefined
  // Whether there are any.
  listed: boolean
  // Buttons for all of it, such as "Undo all", and whether there are any.
  foot?: JSX.Element
  footed?: boolean
  // Quiet text and the like, between the rows and the buttons.
  children?: JSX.Element
}

export function Results(props: ResultsProps) {
  const called = () => [[props.line.name, props.line.state].filter(Boolean).join(" "), props.of].filter(Boolean).join(", ")
  return (
    <div class="uc-results" data-open={props.open ? "" : undefined} data-bare={props.footed ? undefined : ""} data-asks={props.line.asks ? "" : undefined}>
      <Show when={props.open}>
        <Show when={props.listed}><ResultList ref={props.list}>{props.rows}</ResultList></Show>
        {props.children}
      </Show>
      <div class="uc-result-foot">
        <Show when={props.open && props.footed}>{props.foot}</Show>
        <Show when={props.onToggle}>
        {/* Open, its name is a label: in a live region the words would be read
            a second time, after the rows. */}
        <button type="button" class="uc-result-toggle" aria-expanded={props.open} aria-label={props.open ? called() : undefined} onClick={() => props.onToggle?.()}>
          <Show when={!props.open}>
            <span class="uc-result-line">
              <Dynamic component={props.line.icon} size={16} aria-hidden="true" />
              <Show when={props.line.name}><span class="uc-result-short">{props.line.name}</span></Show>{" "}
              <Show when={props.line.state}><b>{props.line.state}</b></Show>
            </span>
            <Show when={props.of}><span class="sr-only">, {props.of}</span></Show>
          </Show>
          <ChevronDown size={16} aria-hidden="true" />
        </button>
        </Show>
      </div>
    </div>
  )
}

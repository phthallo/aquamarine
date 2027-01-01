import { For, Show, type Component, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"
import { ChevronDown } from "lucide-solid"

import { Button } from "~/ui/button"

import "../styles/result-row.css"

export type ResultIcon = Component<{ size?: number; "aria-hidden"?: "true" }>

// What came out of a piece of work, one row for each record: its icon, its
// name in quiet ink, its state in bold, and one action. The caller gives the
// words; nothing here knows what the work or the record is.
export type ResultRowProps = {
  icon: ResultIcon
  name: string
  // Opens the record. Without it the name is plain text.
  onOpen?: (() => void) | undefined
  // What the name's button is called, where the name alone doesn't tell it apart.
  openLabel?: string | undefined
  // How the record is now.
  state?: string | undefined
  // The values that the state replaced, struck through.
  was?: string[] | undefined
  // Said beside the state in quiet ink.
  note?: string | undefined
  // "off": taken back. "ask": waits for the member.
  tone?: "off" | "ask" | undefined
  // `name`: what the button is called where its label alone is ambiguous.
  action?: { label: string; name?: string | undefined; run: (e: MouseEvent) => void } | undefined
  // Under the row's words, such as the details of a record that nothing opens.
  children?: JSX.Element
}

export function ResultRow(props: ResultRowProps) {
  const name = () => <span class="uc-result-words" title={props.name}>{props.name}</span>
  return (
    <li class="uc-result" data-tone={props.tone}>
      <Dynamic component={props.icon} size={16} aria-hidden="true" />
      <div class="uc-result-body">
        <Show when={props.onOpen} fallback={<span class="uc-result-name">{name()}</span>}>
          <button type="button" class="uc-result-name" aria-label={props.openLabel} onClick={() => props.onOpen?.()}>{name()}</button>
        </Show>
        <Show when={props.state || props.was?.length || props.note}>
          <p class="uc-result-state">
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
    </li>
  )
}

// Rows on their own, where nothing closes them.
export const ResultList = (props: { children?: JSX.Element }) => <ul class="uc-result-list">{props.children}</ul>

// Rows with what stands under them, which one button closes to a line of its
// icon, name and state, and opens again. It is the same button in both, so the
// focus stays on it: a chevron at the end of the line of `foot`, or of the
// first row where there is no such line, and the whole line when closed.
export type ResultsProps = {
  open: boolean
  onToggle: () => void
  // What the closed line says. Two lists on one screen are told apart by
  // `of`, which only a screen reader gets.
  line: { icon: ResultIcon; name?: string | undefined; state?: string | undefined }
  of?: string
  // ResultRows.
  rows?: JSX.Element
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
    <div class="uc-results" data-open={props.open ? "" : undefined} data-bare={props.footed ? undefined : ""}>
      <Show when={props.open}>
        <Show when={props.listed}><ResultList>{props.rows}</ResultList></Show>
        {props.children}
      </Show>
      <div class="uc-result-foot">
        <Show when={props.open && props.footed}>{props.foot}</Show>
        {/* Open, its name is a label: in a live region the words would be read
            a second time, after the rows. */}
        <button type="button" class="uc-result-toggle" aria-expanded={props.open} aria-label={props.open ? called() : undefined} onClick={() => props.onToggle()}>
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
      </div>
    </div>
  )
}

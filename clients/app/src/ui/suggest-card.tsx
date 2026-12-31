import { createSignal, For, Show, type Component, type JSX } from "solid-js"
import { Ellipsis, type LucideProps } from "lucide-solid"

import { Button } from "~/ui/button"
import { cn } from "~/lib/utils"
import "../styles/later/note_editor.css"

// The parts a note suggestion is shown with: the card it is acted on from
// and the row that stands for it in the margin. Colours, radius and spacing
// come from the `--sg-*` tokens in app.css, which a theme can set.

export interface CardAction {
  label: string
  run: () => void
  disabled?: boolean
  // Highlighted by the arrow keys while focus stays in the editor.
  active?: boolean
  // The ids of the text that says what a label such as "Link" acts on.
  describedBy?: string | undefined
}

// A label of up to this many characters, wide ones too, fits the button's
// three lines on the narrowest card.
const LABEL_FITS = 24

// One primary action, Dismiss, then the rest behind "More options", always
// in that order.
export function SuggestCard(props: {
  label: string
  icon: Component<LucideProps>
  head: JSX.Element
  children?: JSX.Element
  primary?: CardAction | null
  dismiss?: CardAction | null
  more?: CardAction[]
  // Shown at the end of the "More options" list, such as the ask box.
  extra?: JSX.Element
  role?: "dialog" | "group"
  class?: string
  onKeyDown?: (e: KeyboardEvent) => void
}) {
  const [expanded, setExpanded] = createSignal(false)
  const hasMore = () => !!props.more?.length || !!props.extra
  return (
    <section class={cn("sg-card", props.class)} role={props.role ?? "group"} aria-label={props.label} onKeyDown={props.onKeyDown}>
      <div class="sg-head">
        <props.icon class="sg-icon" aria-hidden="true" />
        {props.head}
      </div>
      <Show when={props.children}><div class="sg-body">{props.children}</div></Show>
      <Show when={props.primary || props.dismiss || hasMore()}>
        <div class="sg-actions">
          <Show when={props.primary}>{(p) => (
            <Button size="sm" class="sg-btn" data-active={p().active ? "" : undefined} disabled={p().disabled} aria-describedby={p().describedBy} onClick={() => p().run()}><span class="sg-btn-label" title={p().label.length > LABEL_FITS ? p().label : undefined}>{p().label}</span></Button>
          )}</Show>
          <Show when={props.dismiss}>{(d) => (
            <Button size="sm" variant="ghost" class="sg-btn sg-quiet" data-active={d().active ? "" : undefined} onClick={() => d().run()}>{d().label}</Button>
          )}</Show>
          <Show when={hasMore()}>
            <Button size="sm" variant="ghost" class="sg-btn sg-quiet sg-more" aria-label="More options" aria-expanded={expanded()} onClick={() => setExpanded(!expanded())}><Ellipsis /></Button>
          </Show>
        </div>
      </Show>
      <Show when={expanded()}>
        <div class="sg-more-list" role="group" aria-label="More options">
          <For each={props.more ?? []}>{(a) => (
            <button type="button" class="sg-item" data-active={a.active ? "" : undefined} disabled={a.disabled} onClick={() => a.run()}>{a.label}</button>
          )}</For>
          {props.extra}
        </div>
      </Show>
    </section>
  )
}

export const SuggestTitle = (props: { value: string; placeholder: string; onInput: (value: string) => void; ref?: (el: HTMLInputElement) => void }) => (
  <input class="sg-title" type="text" aria-label="Title" placeholder={props.placeholder} value={props.value} onInput={(e) => props.onInput(e.currentTarget.value)} ref={props.ref} />
)

export const SuggestText = (props: { children: JSX.Element; id?: string; title?: string | undefined }) => <span class="sg-text" id={props.id} title={props.title}>{props.children}</span>

// A field the suggestion filled in. `blank` is one it left for the person
// to fill, drawn dashed.
export function SuggestChip(props: { children: JSX.Element; icon?: Component<LucideProps>; blank?: boolean; label?: string | undefined; onClick?: () => void }) {
  const inner = () => <>
    <Show when={props.icon}>{(icon) => { const I = icon(); return <I class="sg-chip-icon" aria-hidden="true" /> }}</Show>
    {props.children}
  </>
  return (
    <Show when={props.onClick} fallback={<span class="sg-chip" data-blank={props.blank ? "" : undefined}>{inner()}</span>}>
      <button type="button" class="sg-chip" data-blank={props.blank ? "" : undefined} aria-label={props.label} onClick={() => props.onClick?.()}>{inner()}</button>
    </Show>
  )
}

export const SuggestNote = (props: { children: JSX.Element; id?: string }) => <div class="sg-note" id={props.id}>{props.children}</div>

// A menu item inside a card, for suggestions with several ways to act.
export const SuggestItem = (props: { label: string; active?: boolean; onHover?: () => void; onClick: () => void }) => (
  <button type="button" role="menuitem" class="sg-item" data-active={props.active ? "" : undefined} onMouseEnter={() => props.onHover?.()} onClick={() => props.onClick()}>{props.label}</button>
)

// The margin's stand-in for a suggestion, level with its line. `compact`
// shows only the dot where the margin is too narrow for the label.
export function SuggestRow(props: { label: string; top: number; icon: Component<LucideProps>; open?: boolean; compact?: boolean; onPick: (el: HTMLElement) => void }) {
  return (
    <button type="button" class="sg-row" style={{ top: `${props.top}px` }} data-open={props.open ? "" : undefined} data-compact={props.compact ? "" : undefined}
      aria-label={props.label} title={props.compact ? props.label : undefined} onMouseDown={(e) => e.preventDefault()} onClick={(e) => props.onPick(e.currentTarget)}>
      <props.icon class="sg-row-icon" aria-hidden="true" />
      <Show when={!props.compact}><span class="sg-row-label">{props.label}</span></Show>
    </button>
  )
}

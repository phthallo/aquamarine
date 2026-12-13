import { createSignal, For, Show, type Component, type JSX } from "solid-js"
import { Ellipsis, type LucideProps } from "lucide-solid"

import { Button } from "~/ui/button"
import { BodyClass } from "~/ui/body-class"
import { cn } from "~/lib/utils"

// The parts a note suggestion is shown with: the card it is acted on from
// and the row that stands for it in the margin. Colours, radius and spacing
// come from the `--sg-*` tokens in app.css, which a theme can set.

export interface CardAction {
  label: string
  run: () => void
  disabled?: boolean
  // Highlighted by the arrow keys while focus stays in the editor.
  active?: boolean
}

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
      <Show when={props.role === "dialog"}><BodyClass name="capture-hidden" /></Show>
      <div class="sg-head">
        <props.icon class="sg-icon" aria-hidden="true" />
        {props.head}
      </div>
      <Show when={props.children}><div class="sg-body">{props.children}</div></Show>
      <Show when={props.primary || props.dismiss || hasMore()}>
        <div class="sg-actions">
          <Show when={props.primary}>{(p) => (
            <Button size="sm" class="sg-btn" data-active={p().active ? "" : undefined} disabled={p().disabled} onClick={() => p().run()}>{p().label}</Button>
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

export const SuggestText = (props: { children: JSX.Element; title?: string | undefined }) => <span class="sg-text" title={props.title}>{props.children}</span>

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

export const SuggestNote = (props: { children: JSX.Element }) => <div class="sg-note">{props.children}</div>

// A menu item inside a card, for suggestions with several ways to act.
export const SuggestItem = (props: { label: string; active?: boolean; onHover?: () => void; onClick: () => void }) => (
  <button type="button" role="menuitem" class="sg-item" data-active={props.active ? "" : undefined} onMouseEnter={() => props.onHover?.()} onClick={() => props.onClick()}>{props.label}</button>
)

// The margin's stand-in for a suggestion, level with its line. `question`
// marks one that needs an answer before anything can be made; `compact`
// shows only the dot where the margin is too narrow for the label.
export function SuggestRow(props: { label: string; top: number; icon: Component<LucideProps>; question?: boolean; open?: boolean; compact?: boolean; quiet?: boolean; onPick: (el: HTMLElement) => void }) {
  return (
    <button type="button" class="sg-row" style={{ top: `${props.top}px` }} data-question={props.question ? "" : undefined} data-open={props.open ? "" : undefined} data-quiet={props.quiet ? "" : undefined} data-compact={props.compact ? "" : undefined}
      aria-label={props.label} title={props.compact ? props.label : undefined} onMouseDown={(e) => e.preventDefault()} onClick={(e) => props.onPick(e.currentTarget)}>
      <Show when={props.question} fallback={<props.icon class="sg-row-icon" aria-hidden="true" />}><span class="sg-dot" aria-hidden="true" /></Show>
      <Show when={!props.compact}><span class="sg-row-label">{props.label}</span></Show>
    </button>
  )
}

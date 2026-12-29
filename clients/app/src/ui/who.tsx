import { For, Show } from "solid-js"

import { tip } from "~/ui/tip"
import "../styles/who.css"

const TINTS = ["blue", "amber", "green", "violet", "teal", "rose"]

const letters = (name: string) => {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  return words.slice(0, 2).map((w) => [...w][0]!.toUpperCase()).join("") || "?"
}

const tint = (name: string) => TINTS[[...name].reduce((sum, c) => (sum * 31 + c.codePointAt(0)!) % 9973, 7) % TINTS.length]

// A member as a circle and an agent as a rounded square, with initials. The
// name is beside it.
export const WhoPicture = (props: { name: string; agent: boolean; size?: "sm" }) => (
  <span class={`who c-${tint(props.name)}`} data-agent={props.agent ? "" : undefined} data-size={props.size} aria-hidden="true">{letters(props.name)}</span>
)

// At most `max` pictures and how many more there are, with every name in the tooltip.
export const WhoStack = (props: { label: string; people: readonly { name: string; agent: boolean }[]; max: number }) => {
  const names = () => `${props.label}: ${props.people.map((p) => (p.agent ? `${p.name} (agent)` : p.name)).join(", ")}`
  return (
    <Show when={props.people.length}>
      <span class="who-stack" role="img" aria-label={names()} ref={(el) => tip(el, names)}>
        <For each={props.people.slice(0, props.max)}>{(p) => <WhoPicture name={p.name} agent={p.agent} size="sm" />}</For>
        <Show when={props.people.length > props.max}><span class="who-more">+{props.people.length - props.max}</span></Show>
      </span>
    </Show>
  )
}

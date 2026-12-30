import { For, type JSX } from "solid-js"

// Facts about one thing, set apart by space: two at most in a line, and one
// under the other where they don't fit beside each other. Styled by
// `.fact-line` in application.css.
export function Facts(props: { of: (JSX.Element | false | null | undefined | 0 | "")[] }) {
  const lines = () => {
    const facts = props.of.filter(Boolean) as JSX.Element[]
    return facts.flatMap((_, i) => (i % 2 ? [] : [facts.slice(i, i + 2)]))
  }
  // The spaces are for screen readers and copied text; the gap is CSS.
  return <For each={lines()}>{(line, n) => <span class="fact-line"><For each={line}>{(fact, i) => <>{n() || i() ? " " : ""}<span>{fact}</span></>}</For></span>}</For>
}

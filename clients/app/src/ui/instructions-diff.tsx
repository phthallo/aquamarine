import { For } from "solid-js"

import { cn } from "~/lib/utils"

import "../styles/instructions-diff.css"

export type DiffLine = { sign: " " | "-" | "+"; text: string }

// The lines of `after` against `before`, by longest common subsequence:
// removed lines first, then the added ones that replace them.
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split("\n")
  const b = after.split("\n")
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!)
    }
  }
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ sign: " ", text: a[i]! })
      i++
      j++
    } else if (j >= b.length || (i < a.length && lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
      out.push({ sign: "-", text: a[i]! })
      i++
    } else {
      out.push({ sign: "+", text: b[j]! })
      j++
    }
  }
  return out
}

// A workflow's instructions before and after a proposed change, line by
// line in mono. The − and + signs carry the meaning; the tints repeat it.
export function InstructionsDiff(props: { before: string; after: string; class?: string }) {
  const lines = () => lineDiff(props.before, props.after)
  return (
    <pre class={cn("uc-idiff", props.class)} aria-label="Changes to the instructions">
      <For each={lines()}>{(line) => (
        <span class="uc-idiff-line" data-sign={line.sign}>
          <span class="uc-idiff-sign" aria-label={line.sign === "-" ? "Removed" : line.sign === "+" ? "Added" : undefined}>
            {line.sign === "-" ? "−" : line.sign}
          </span>
          <span class="uc-idiff-text">{line.text || " "}</span>
        </span>
      )}</For>
    </pre>
  )
}

import { createSignal, Show } from "solid-js"
import type { Store } from "~/store"
import type { TaskSource } from "~/types"

// What a task was made from, wherever a task is shown. The part itself
// (task-source.tsx) loads with the first task that has a source, since the
// app starts with these rows. Its line keeps its height until then.
const [parts, setParts] = createSignal<typeof import("./task-source")>()
let asked = false
const load = () => {
  if (!asked) {
    asked = true
    import("./task-source").then((m) => setParts(() => m), () => { asked = false })
  }
  return parts()
}

type SourceProps = { store: Store | undefined; source: TaskSource | null | undefined }

// The mark, the person and place, then the date. `open`: the arrow to the page
// outside ends the line, where the row has no right end of its own. `whole`:
// also the repository's owner, which a narrow list leaves out.
export function SourceLine(props: SourceProps & { open?: boolean; whole?: boolean }) {
  return (
    <Show when={props.store && props.source}>{(source) => (
      <div class="task-source" data-whole={props.whole ? "" : undefined}>
        <Show when={load()}>{(m) => m().sourceLine(props.store!, source, () => props.open)}</Show>
      </div>
    )}</Show>
  )
}

export function SourceOpen(props: SourceProps) {
  return (
    <Show when={props.store && props.source?.url ? props.source : null}>{(source) => (
      <Show when={load()}>{(m) => m().sourceOpen(props.store!, source)}</Show>
    )}</Show>
  )
}

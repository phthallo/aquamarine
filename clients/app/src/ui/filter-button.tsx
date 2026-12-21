import { Show } from "solid-js"
import { ListFilter } from "lucide-solid"

import { Button } from "~/ui/button"
import { tip } from "~/ui/tip"

export const filtersOn = (n: number) => (n ? `${n} ${n === 1 ? "filter" : "filters"} on` : "")

// A header toolbar's Filter key. A dot says filters are set; the number is in
// the tooltip and the accessible name.
export const FilterButton = (props: { count: number; expanded: boolean; label?: boolean; onClick: () => void }) => (
  <Button size="sm" variant="outline" class={props.count ? "filter-btn on" : "filter-btn"} aria-expanded={props.expanded ? "true" : "false"}
    aria-label={props.count ? `Filters, ${filtersOn(props.count)}` : "Filters"} title={props.count ? undefined : "Filters"}
    ref={(el: HTMLButtonElement) => tip(el, () => filtersOn(props.count))} onClick={() => props.onClick()}>
    <ListFilter size={14} aria-hidden="true" />
    <Show when={props.label ?? true}><span class="label">Filter</span></Show>
    <Show when={props.count}><span class="presence-dot" aria-hidden="true" /></Show>
  </Button>
)

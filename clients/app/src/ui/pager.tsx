import { createSignal, onCleanup, onMount, Show } from "solid-js"
import { ChevronLeft, ChevronRight } from "lucide-solid"

import { Button } from "~/ui/button"
import { cn } from "~/lib/utils"

// Item paging, for screens drawn a page at a time instead of scrolled, as on
// an e-ink display. The first page may hold fewer items than the rest (a
// header row takes its space), so pages are counted from both sizes.
export interface PageSizes { first: number; rest: number }

export function pageCount(items: number, sizes: PageSizes) {
  if (items <= sizes.first) return 1
  return 1 + Math.ceil((items - sizes.first) / Math.max(1, sizes.rest))
}

// The page that holds item `index`. After a resize changes the sizes, the
// page that holds the item shown first before it keeps that item in view.
export function pageOf(index: number, sizes: PageSizes) {
  if (index < sizes.first) return 0
  return 1 + Math.floor((index - sizes.first) / Math.max(1, sizes.rest))
}

// The index of the first item on `page`.
export function pageStart(page: number, sizes: PageSizes) {
  return page <= 0 ? 0 : sizes.first + (page - 1) * sizes.rest
}

// Previous, "Page N of M" and Next. `page` counts from 0. `count` replaces
// the page count, as a calendar shows the hours on the page. Bottom chrome:
// a status note that would cover it moves up off it (notify.ts).
export const PageBar = (props: {
  page: number; pages: number; onPage: (page: number) => void;
  label?: string; previous?: string; next?: string; count?: string; class?: string
}) => (
  <nav class={cn("page-bar", props.class)} aria-label={props.label ?? "Pages"} data-bottom-chrome>
    <Button variant="outline" disabled={props.page <= 0} onClick={() => props.onPage(props.page - 1)}>
      <ChevronLeft aria-hidden="true" />{props.previous ?? "Previous"}
    </Button>
    <span class="page-bar-count" aria-live="polite">{props.count ?? `Page ${props.page + 1} of ${props.pages}`}</span>
    <Button variant="outline" disabled={props.page >= props.pages - 1} onClick={() => props.onPage(props.page + 1)}>
      {props.next ?? "Next"}<ChevronRight aria-hidden="true" />
    </Button>
  </nav>
)

// A page in a scrolled pane is its height less this, so the last line of one
// page is the first of the next and no row is cut off between them.
const SCROLL_OVERLAP = 48

// Pages through a scrolling pane by its height, for a display that redraws
// slowly. Shown only while the pane's content is taller than the pane.
// `covered`: how much of the pane's end a bar that stays in place hides.
export function scrollPages(scrollTop: number, scrollHeight: number, clientHeight: number, covered = 0) {
  const step = Math.max(1, clientHeight - covered - SCROLL_OVERLAP)
  const pages = scrollHeight <= clientHeight + 1 ? 1 : 1 + Math.ceil((scrollHeight - clientHeight) / step)
  const page = scrollTop + clientHeight >= scrollHeight - 1 ? pages - 1 : Math.min(pages - 1, Math.round(scrollTop / step))
  return { page, pages, step }
}

export function ScrollPageBar(props: { scroller: HTMLElement; covered?: (() => number) | undefined }) {
  const [state, setState] = createSignal({ page: 0, pages: 1, step: 1 })
  const measure = () => {
    const s = props.scroller
    setState(scrollPages(s.scrollTop, s.scrollHeight, s.clientHeight, props.covered?.()))
  }
  onMount(() => {
    const s = props.scroller
    const sizes = new ResizeObserver(measure)
    const watch = () => { sizes.disconnect(); sizes.observe(s); for (const child of s.children) sizes.observe(child) }
    // Screens swap the pane's children, so the new ones are watched too.
    const swaps = new MutationObserver(watch)
    swaps.observe(s, { childList: true })
    watch()
    s.addEventListener("scroll", measure, { passive: true })
    measure()
    onCleanup(() => { sizes.disconnect(); swaps.disconnect(); s.removeEventListener("scroll", measure) })
  })
  const turn = (page: number) => {
    const top = page >= state().pages - 1 ? props.scroller.scrollHeight : page * state().step
    props.scroller.scrollTo({ top, behavior: "instant" })
  }
  return (
    <Show when={state().pages > 1}>
      <PageBar class="scroll-page-bar" page={state().page} pages={state().pages} onPage={turn} />
    </Show>
  )
}

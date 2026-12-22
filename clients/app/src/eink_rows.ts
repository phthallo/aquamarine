// An e-ink display shows whole rows only: a widget that scrolls hides the row
// its bottom edge cuts through until it is scrolled to. An extension's widget
// scrolls inside its own frame, which this cannot reach.

// A widget's body, and the lists that scroll by themselves inside one: the
// calendar's coming events, a board's cards and a day of This week.
const PANES = ".widget-body:not(.ext-frame-host), .widget-body :is(.cal-agenda, .vcards, .witems)";
// Taller than this is a group of rows, or one long text, which stays.
const ROW = 120;
// Only a row's padding, not its text, is below the edge.
const SLACK = 4;

// The top of the highest row that crosses `edge`, or null.
function cutRow(el: Element, edge: number): number | null {
  let top: number | null = null;
  for (const child of el.children) {
    const r = child.getBoundingClientRect();
    if (r.height === 0 || r.top >= edge || r.bottom <= edge + SLACK) continue;
    if (getComputedStyle(child).position === "sticky") continue;
    const at = r.height <= ROW ? r.top : cutRow(child, edge);
    if (at != null && (top == null || at < top)) top = at;
  }
  return top;
}

function fit(pane: HTMLElement) {
  let hidden = 0;
  if (pane.scrollHeight > pane.clientHeight + 1) {
    const edge = pane.getBoundingClientRect().top + pane.clientTop + pane.clientHeight;
    const top = cutRow(pane, edge);
    // A tile shorter than two rows shows what it can.
    if (top != null && edge - top < pane.clientHeight * 0.6) hidden = Math.ceil(edge - top);
  }
  const clip = hidden ? `inset(0 0 ${hidden}px)` : "";
  if (pane.style.clipPath !== clip) pane.style.clipPath = clip;
}

// Starts watching every widget; returns what stops it and shows the rows again.
export function hideCutRows(): () => void {
  let frame = 0;
  const panes = new Set<HTMLElement>();
  const sizes = new ResizeObserver(() => later());
  const update = () => {
    frame = 0;
    const found = new Set(document.querySelectorAll<HTMLElement>(PANES));
    for (const pane of panes) if (!found.has(pane)) { sizes.unobserve(pane); panes.delete(pane); }
    for (const pane of found) {
      if (!panes.has(pane)) { sizes.observe(pane); panes.add(pane); }
      fit(pane);
    }
  };
  const later = () => { frame ||= requestAnimationFrame(update); };
  const changes = new MutationObserver(later);
  changes.observe(document.body, { childList: true, characterData: true, subtree: true });
  document.addEventListener("scroll", later, { capture: true, passive: true });
  later();
  return () => {
    cancelAnimationFrame(frame);
    changes.disconnect();
    sizes.disconnect();
    document.removeEventListener("scroll", later, { capture: true });
    for (const pane of panes) pane.style.clipPath = "";
  };
}

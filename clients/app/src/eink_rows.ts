// An e-ink display shows whole rows only: a widget that scrolls hides the row
// its bottom edge cuts through until it is scrolled to (ui/cut_rows.js). An
// extension's widget scrolls inside its own frame, where frame.js does it, and
// a note's page ends on a whole line (ui/pager.tsx).
import { fitRows } from "./ui/cut_rows.js";

// A widget's body, and the lists that scroll by themselves inside one: the
// calendar's coming events, a board's cards and a day of This week.
const PANES = ".widget-body:not(.ext-frame-host, [data-paged]), .widget-body :is(.cal-agenda, .vcards, .witems)";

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
      fitRows(pane);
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

import { onCleanup } from "solid-js";
import { dragging } from "../dnd";

// The days' blocks are one Tab stop: the block last focused, else the first.
// Up and Down go through a day by time, Left and Right to the nearest time on
// the next day that has any, Home and End to the day's ends. "+N" is a stop at
// its time, as its list holds the blocks that don't show. What else is on a
// block, such as a task's tick, is in what the block opens or its menu.

// `at`: the distance from the first hour; all-day items come before it.
interface Stop { el: HTMLElement; at: number }
const ALL_DAY = -1e6;

// A block's own button, or those of a proposed all-day event, which opens nothing.
function controls(block: HTMLElement) {
  if (block.matches("button")) return [block];
  const open = block.querySelector<HTMLElement>(":scope > .open");
  return open ? [open] : [...block.querySelectorAll<HTMLElement>("button")];
}

function stopsOf(week: HTMLElement): Stop[][] {
  const rows = week.querySelectorAll(":scope > .allday");
  return [...week.querySelectorAll<HTMLElement>(":scope > .col")].map((col, day) => {
    const allDay = [...(rows[day]?.children ?? [])].flatMap((b) => controls(b as HTMLElement)).map((el, i) => ({ el, at: ALL_DAY + i }));
    const blocks = [...col.querySelectorAll<HTMLElement>(":scope > :is(.block, .block-more)")]
      // On e-ink the hours of the other pages are cut off.
      .filter((b) => !col.classList.contains("paged") || (b.offsetTop + b.offsetHeight > 0 && b.offsetTop < col.clientHeight))
      .sort((a, b) => a.offsetTop - b.offsetTop || a.offsetLeft - b.offsetLeft);
    return [...allDay, ...blocks.flatMap((b) => controls(b).map((el) => ({ el, at: b.offsetTop })))];
  });
}

// Returns what sets the Tab stop again, for a change that adds no block.
export function calendarKeys(week: HTMLElement) {
  let last: HTMLElement | undefined;
  const rove = () => {
    const all = stopsOf(week).flat().map((s) => s.el);
    const now = last && all.includes(last) ? last : all[0];
    for (const b of week.querySelectorAll<HTMLElement>(":scope > :is(.allday, .col) button")) b.tabIndex = b === now ? 0 : -1;
  };
  const watch = new MutationObserver(rove);
  watch.observe(week, { childList: true, subtree: true });
  onCleanup(() => watch.disconnect());
  week.addEventListener("focusin", (e) => {
    const el = e.target as HTMLElement;
    if (!stopsOf(week).some((day) => day.some((s) => s.el === el))) return;
    last = el;
    rove();
  });
  week.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !/^(Arrow|Home$|End$)/.test(e.key)) return;
    const days = stopsOf(week);
    const at = days.findIndex((day) => day.some((s) => s.el === e.target));
    // While a block is dragged or its end is moved, the keys are the drag's.
    if (at < 0 || dragging() || week.querySelector(".selecting")) return;
    e.preventDefault();
    const day = days[at]!;
    const i = day.findIndex((s) => s.el === e.target);
    const beside = (step: 1 | -1) => {
      const next = (step > 0 ? days.slice(at + 1) : days.slice(0, at).reverse()).find((d) => d.length);
      const away = (s: Stop) => Math.abs(s.at - day[i]!.at);
      return next?.reduce((a, b) => (away(b) < away(a) ? b : a));
    };
    const moves: Record<string, () => Stop | undefined> = { ArrowUp: () => day[i - 1], ArrowDown: () => day[i + 1], Home: () => day[0], End: () => day.at(-1), ArrowLeft: () => beside(-1), ArrowRight: () => beside(1) };
    moves[e.key]?.()?.el.focus();
  });
  return rove;
}

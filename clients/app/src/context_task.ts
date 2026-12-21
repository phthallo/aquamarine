// The task row that had focus last, so a palette command can act on it.
// Focus in the search box, a menu or a dialog keeps it; focus anywhere else
// replaces or forgets it. Timeline rows carry data-task-id, list rows
// data-ref="task:<id>".
const KEEP = ".head-search, [role=dialog], [role=alertdialog], [role=menu], [role=listbox], [data-popper-positioner]";
const ROW = "[data-task-id], [data-ref^='task:']";

let current: string | null = null;

export function trackContextTask() {
  const focused = (e: FocusEvent) => {
    const el = e.target;
    if (!(el instanceof Element) || el.closest(KEEP)) return;
    const row = el.closest<HTMLElement>(ROW);
    current = row?.dataset.taskId ?? row?.dataset.ref?.slice("task:".length) ?? null;
  };
  document.addEventListener("focusin", focused);
  return () => {
    document.removeEventListener("focusin", focused);
    current = null;
  };
}

export const contextTask = () => current;

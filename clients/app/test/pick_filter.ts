import { fireEvent } from "@solidjs/testing-library";

// Sets a filter as the member does: with the chip of the field when it has
// one, else in the menu of "+ Filter". `label` is the field's name.
export function openFilter(root: ParentNode, label: string) {
  const row = root.querySelector<HTMLElement>(".filter-row")!;
  const words = [...row.querySelectorAll<HTMLElement>("button.chip-words")].find((b) => (b.getAttribute("aria-label") ?? b.textContent)!.startsWith(label));
  const trigger = words ?? row.querySelector<HTMLElement>(".filter-add")!;
  trigger.focus();
  if (trigger.getAttribute("aria-expanded") !== "true") fireEvent.click(trigger);
  if (!words) fireEvent.click([...document.querySelectorAll<HTMLElement>(".filter-menu[data-expanded] [data-field]")].find((b) => b.textContent === label)!);
  return document.querySelector<HTMLElement>(".filter-menu[data-expanded]")!;
}

export function pickFilter(root: ParentNode, label: string, choice: string) {
  fireEvent.click([...openFilter(root, label).querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === choice)!);
}

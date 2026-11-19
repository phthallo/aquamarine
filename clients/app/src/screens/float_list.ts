import { onCleanup } from "solid-js";

// Places a field's suggestion list as an overlay anchored to the field, so
// opening it never changes the height of the sheet around it. Applies only
// where the stylesheet makes the list `position: fixed`; elsewhere the list
// keeps its normal place. Call it from the list's ref.
export function floatList(list: HTMLElement) {
  const anchor = () => list.parentElement?.querySelector<HTMLElement>(".box") ?? list.parentElement;
  let first = true;
  function place() {
    const box = anchor();
    if (!list.isConnected || !box || getComputedStyle(list).position !== "fixed") return;
    // A transformed ancestor (the dialog) becomes the containing block of a
    // fixed element, so its origin is measured instead of assumed.
    if (first) list.style.animation = "none";
    list.style.top = "0px";
    list.style.left = "0px";
    const origin = list.getBoundingClientRect();
    const a = box.getBoundingClientRect();
    const below = window.innerHeight - a.bottom - 12;
    const above = a.top - 12;
    const up = below < 160 && above > below;
    list.style.width = `${a.width}px`;
    list.style.maxHeight = `${Math.max(96, Math.min(220, up ? above : below))}px`;
    list.style.transformOrigin = up ? "bottom" : "top";
    const top = up ? a.top - 4 - list.getBoundingClientRect().height : a.bottom + 4;
    list.style.top = `${top - origin.top}px`;
    list.style.left = `${a.left - origin.left}px`;
    if (first) list.style.animation = "";
    first = false;
  }
  queueMicrotask(place);
  window.addEventListener("scroll", place, true);
  window.addEventListener("resize", place);
  const resized = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
  resized?.observe(list);
  onCleanup(() => {
    window.removeEventListener("scroll", place, true);
    window.removeEventListener("resize", place);
    resized?.disconnect();
  });
}

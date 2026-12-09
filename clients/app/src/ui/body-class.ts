import { onCleanup } from "solid-js";

// Classes on <body> that several mounted parts can hold at once, for page
// rules such as hiding the capture button. Each class goes when its last
// holder is disposed.
const holders = new Map<string, number>();

export function holdBodyClass(name: string) {
  holders.set(name, (holders.get(name) ?? 0) + 1);
  document.body.classList.add(name);
  onCleanup(() => {
    const left = (holders.get(name) ?? 1) - 1;
    holders.set(name, left);
    if (!left) document.body.classList.remove(name);
  });
}

// The same, from inside a part's markup: held while it is mounted.
export function BodyClass(props: { name: string }) {
  holdBodyClass(props.name);
  return null;
}

// A field that takes typed text, where the keyboard toolbar shows on a phone.
const TYPED = ":is(input, textarea, select, [contenteditable]):not([type=checkbox], [type=radio], [type=button], [type=submit], [type=range], [contenteditable=false])";

// Sets `typing` on <body> while such a field has focus, until disposed.
export function trackTyping() {
  const set = () => document.body.classList.toggle("typing", !!document.activeElement?.matches(TYPED));
  // focusout fires before the next element has focus.
  const later = () => queueMicrotask(set);
  document.addEventListener("focusin", set);
  document.addEventListener("focusout", later);
  set();
  onCleanup(() => {
    document.removeEventListener("focusin", set);
    document.removeEventListener("focusout", later);
    document.body.classList.remove("typing");
  });
}

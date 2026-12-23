// jsdom has no CSS.supports; nothing is measured there.
const sizesItself = globalThis.CSS?.supports?.("field-sizing", "content") ?? true;

// Sets a textarea's height from its text in browsers without `field-sizing`
// (Firefox, and Chrome before 123). An empty field goes back to the height
// its CSS gives it.
export function fitText(el: HTMLTextAreaElement) {
  if (sizesItself) return;
  if (!el.value) { el.style.height = ""; return; }
  // A copy is measured, because shrinking the field itself moves the lists and
  // pages around it, and one near its end would lose its scroll position.
  const copy = el.cloneNode() as HTMLTextAreaElement;
  // Firefox leaves an empty last line out of the copy's height.
  copy.value = `${el.value} `;
  copy.style.cssText = `position: fixed; visibility: hidden; overflow: hidden; box-sizing: border-box; width: ${el.offsetWidth}px; height: 0`;
  el.after(copy);
  el.style.height = `${copy.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  copy.remove();
}

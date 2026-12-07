// jsdom has no CSS.supports; nothing is measured there.
const sizesItself = globalThis.CSS?.supports?.("field-sizing", "content") ?? true;

// Sets a textarea's height from its text in browsers without `field-sizing`
// (Firefox). An empty field goes back to the height its CSS gives it.
export function fitText(el: HTMLTextAreaElement) {
  if (sizesItself) return;
  el.style.height = "";
  if (!el.value) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
}

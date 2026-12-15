import { problemOf } from "../extensions/field_problem.js";

type Checked = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const checked = (el: unknown): el is Checked =>
  el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement;

// Checks a form the browser is told not to check (`noValidate`), in place of
// its bubbles: each field that fails what its markup asks for (`required`,
// `type="url"` and the rest) gets the reason under it, in the words
// extension forms use, and the first takes focus. A reason goes once its
// field is fixed. True when every field passes.
export function checkFields(form: HTMLFormElement): boolean {
  let first: Checked | null = null;
  for (const el of Array.from(form.elements).filter(checked)) {
    clear(el);
    if (!el.willValidate || el.checkValidity()) continue;
    const message = document.createElement("small");
    message.className = "error";
    message.setAttribute("role", "alert");
    message.id = `${el.id || el.name || "field"}-problem-${Math.random().toString(36).slice(2, 8)}`;
    message.textContent = String(problemOf(el));
    // Under its field, or under a one-line form (field and Save) in a `.field`.
    (el.closest(".field") ?? form).append(message);
    el.setAttribute("aria-invalid", "true");
    el.setAttribute("aria-errormessage", message.id);
    first ??= el;
  }
  if (!form.dataset.checked) {
    form.dataset.checked = "";
    form.addEventListener("input", (e) => {
      const el = e.target;
      if (checked(el) && el.getAttribute("aria-invalid") === "true" && el.checkValidity()) clear(el);
    });
  }
  first?.focus();
  return !first;
}

function clear(el: Element) {
  document.getElementById(el.getAttribute("aria-errormessage") ?? "")?.remove();
  el.removeAttribute("aria-errormessage");
  el.removeAttribute("aria-invalid");
}

import "../styles/hand-note.css";

// A hand-drawn note: real text beside an arrow that points up, at a control
// elsewhere on screen. Only an empty state whose action sits somewhere else
// uses one. Callers import this module when a note shows, so it, its styles
// and its font stay out of the app's startup. It has no Solid imports, because
// a chunk that shares Solid splits the shared chunks and costs startup more.
const ARROW = `<svg viewBox="0 0 30 44" aria-hidden="true"><path d="M8 42c7.4-8.6 9.8-21.4 8-37"/><path d="M10.6 11.8c1.9-2.4 3.6-4.8 5.4-7.4 1.7 2.6 3.4 5 5.4 7.2"/></svg>`;

export function drawHandNote(host: HTMLElement, text: string) {
  const p = document.createElement("p");
  p.textContent = text;
  host.replaceChildren(p);
  host.insertAdjacentHTML("beforeend", ARROW);
}

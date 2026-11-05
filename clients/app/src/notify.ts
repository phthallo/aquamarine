// A short status line at the bottom of the window, for saves and failures.

let noteTimer: ReturnType<typeof setTimeout> | undefined;

// `action` adds a button, such as Undo; the line then stays up longer.
export function note(text: string, kind = "", action?: { label: string; run: () => void }) {
  let el = document.getElementById("note");
  if (!el) {
    el = document.createElement("div");
    el.id = "note";
    el.setAttribute("role", "status");
    document.body.append(el);
  }
  const shown = el;
  shown.textContent = text;
  if (action) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = action.label;
    button.addEventListener("click", () => { shown.hidden = true; action.run(); }, { once: true });
    shown.append(button);
  }
  shown.className = `note ${kind}`;
  shown.hidden = false;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { shown.hidden = true; }, action ? 8000 : kind === "error" || kind === "warning" ? 6000 : 2500);
}

// Runs an action and shows an API failure as a note. Resolves true on success.
export async function attempt(action: () => unknown) {
  try {
    await action();
    return true;
  } catch (e) {
    note((e as Error)?.message || "That didn't work. Try again.", "error");
    return false;
  }
}

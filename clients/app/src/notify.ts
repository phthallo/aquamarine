// A short status line at the bottom of the window, for saves and failures.

let noteTimer: ReturnType<typeof setTimeout> | undefined;

export function note(text: string, kind = "") {
  let el = document.getElementById("note");
  if (!el) {
    el = document.createElement("div");
    el.id = "note";
    el.setAttribute("role", "status");
    document.body.append(el);
  }
  el.textContent = text;
  el.className = `note ${kind}`;
  el.hidden = false;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { el.hidden = true; }, kind === "error" || kind === "warning" ? 6000 : 2500);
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

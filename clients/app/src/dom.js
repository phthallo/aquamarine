// Builds an element: h("button.btn-primary", { onclick }, "Save").
// Children may be strings, nodes, arrays, or null.
export function h(tag, attrs = {}, ...children) {
  if (typeof attrs === "string" || attrs instanceof Node || Array.isArray(attrs)) {
    children.unshift(attrs);
    attrs = {};
  }
  const [name, ...classes] = tag.split(".");
  const el = document.createElement(name || "div");
  if (classes.length) el.className = classes.join(" ");
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2), value);
    else if (key === "class") el.className = [el.className, value].filter(Boolean).join(" ");
    else if (key === "dataset") Object.assign(el.dataset, value);
    else if (key === "style" && typeof value === "object") Object.assign(el.style, value);
    else if (key in el && key !== "list" && key !== "form") el[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

export function replace(el, ...children) {
  el.replaceChildren();
  return append(el, children);
}

// Runs an action and shows an API failure as a note. Resolves true on success.
export async function attempt(action) {
  try {
    await action();
    return true;
  } catch (e) {
    note(e?.message || "That didn't work. Try again.", "error");
    return false;
  }
}

let noteTimer;
export function note(text, kind = "") {
  let el = document.getElementById("note");
  if (!el) {
    el = h("div.note", { id: "note", role: "status" });
    document.body.append(el);
  }
  el.textContent = text;
  el.className = `note ${kind}`;
  el.hidden = false;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { el.hidden = true; }, kind === "error" ? 5000 : 2500);
}

// Opens a dialog built from `body` and resolves with the value passed to
// `close`, or null when dismissed.
export function dialog(build, { className = "" } = {}) {
  return new Promise((resolve) => {
    const el = h("dialog", { class: className });
    const close = (value = null) => {
      el.close();
      el.remove();
      resolve(value);
    };
    el.addEventListener("cancel", (e) => { e.preventDefault(); close(null); });
    el.addEventListener("click", (e) => { if (e.target === el) close(null); });
    append(el, [build(close)]);
    document.body.append(el);
    el.showModal();
    el.querySelector("[autofocus]")?.focus();
  });
}

export function confirm(title, { body, action = "OK", danger = false } = {}) {
  return dialog((close) =>
    h("div.stack", [
      h("h2", title),
      body ? h("p.muted", body) : null,
      h("div.form-actions", [
        h(danger ? "button.btn-danger" : "button.btn-primary", { onclick: () => close(true), autofocus: true }, action),
        h("button.btn", { onclick: () => close(false) }, "Cancel")
      ])
    ])
  ).then((v) => v === true);
}

export function debounce(fn, ms) {
  let t;
  const run = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
  run.flush = (...args) => {
    clearTimeout(t);
    fn(...args);
  };
  run.cancel = () => clearTimeout(t);
  return run;
}

import { PRESETS, applyTheme, presetPrefs } from "./theme";

// The theme selector on the home and docs pages. The choice is kept in
// localStorage as { id, theme, css } so the inline script in the Rails
// layout (layouts/site.html.erb) can apply it before first paint.

const KEY = "aquamarine.site-theme";
const BASES = [
  { id: "system", name: "System" },
  { id: "light", name: "Light" },
  { id: "dark", name: "Dark" }
];
const presets = PRESETS.filter((p) => p.id !== "default");

function prefsFor(id: string): Record<string, unknown> {
  const preset = presets.find((p) => p.id === id);
  if (preset) return presetPrefs(preset);
  return { theme: BASES.some((b) => b.id === id) ? id : "system" };
}

function stored(): string {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? String(JSON.parse(raw).id || "system") : "system";
  } catch {
    return "system";
  }
}

function apply(id: string, remember: boolean) {
  applyTheme(document, prefsFor(id));
  if (!remember) return;
  try {
    const css = document.getElementById("theme-tokens")?.textContent || "";
    localStorage.setItem(KEY, JSON.stringify({ id, theme: document.documentElement.dataset.theme, css }));
  } catch {
    // Storage can be refused in private windows; the choice lasts for this page only.
  }
}

function option(value: string, label: string) {
  const el = document.createElement("option");
  el.value = value;
  el.textContent = label;
  return el;
}

// `?theme=<id>` previews a theme without remembering it.
const preview = new URLSearchParams(location.search).get("theme");
const current = preview && (BASES.some((b) => b.id === preview) || presets.some((p) => p.id === preview)) ? preview : stored();
apply(current, current !== preview);

for (const select of document.querySelectorAll<HTMLSelectElement>("select[data-theme-select]")) {
  const group = document.createElement("optgroup");
  group.label = "Themes";
  group.append(...presets.map((p) => option(p.id, p.name)));
  select.replaceChildren(...BASES.map((b) => option(b.id, b.name)), group);
  select.value = current;
  select.addEventListener("change", () => apply(select.value, true));
}

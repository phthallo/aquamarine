import { PRESETS, applyTheme, cleanSchemeTokens, tokenCss, presetCss, type Preset, type PresetFamily } from "./theme";
import { activeScheme, familyVariant, presetFamilies, presetPrefs } from "./theme_edit";

// The theme picker on the home and docs pages: one dropdown for the theme
// and a second for its variant when it has several. The choice is kept in
// localStorage as { id, theme, css } so the inline script in the server's
// site layout (routes/home.rs) can apply it before first paint.

const KEY = "aquamarine.site-theme";

// The Default family is built from BASES below.
const presets = PRESETS.filter((p) => p.family !== "Default");
const BASES: Preset[] = [
  { id: "system", name: "System", base: "system", tokens: {} },
  { id: "light", name: "Light", base: "light", tokens: {} },
  { id: "dark", name: "Dark", base: "dark", tokens: {} }
];
const FAMILIES: PresetFamily[] = [{ name: "Default", presets: BASES }, ...presetFamilies(presets)];

const known = (id: string) => FAMILIES.some((f) => f.presets.some((v) => v.id === id));
const familyOf = (id: string) => FAMILIES.find((f) => f.presets.some((v) => v.id === id)) || FAMILIES[0];

function prefsFor(id: string): Record<string, unknown> {
  const preset = presets.find((p) => p.id === id);
  if (preset) return presetPrefs(preset);
  return { theme: BASES.some((b) => b.id === id) ? id : "system" };
}

function stored(): string {
  try {
    const raw = localStorage.getItem(KEY);
    const id = raw ? String(JSON.parse(raw).id || "") : "";
    return known(id) ? id : "system";
  } catch {
    return "system";
  }
}

function apply(id: string, remember: boolean) {
  const prefs = prefsFor(id);
  applyTheme(document, prefs);
  // site.css gives the docs the home page colours only for the Default theme.
  document.documentElement.dataset.siteTheme = id;
  if (!remember) return;
  try {
    const css = tokenCss(cleanSchemeTokens(prefs.theme_tokens)) + "\n" + presetCss(prefs.theme_style);
    localStorage.setItem(KEY, JSON.stringify({ id, theme: document.documentElement.dataset.theme, css }));
  } catch {
    // Storage can be refused in private windows; the choice lasts for this page only.
  }
}

const SVG = "http://www.w3.org/2000/svg";
function icon(d: string) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", d);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.6");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}
const CHEVRON = "M4 6l4 4 4-4";
const CHECK = "M3.5 8.5l3 3 6-7";

interface Option { value: string; label: string }

let uid = 0;

// A listbox dropdown styled by site.css, since a native <select> opens an
// option list the page cannot style.
function dropdown(label: string, onPick: (value: string) => void) {
  const id = `theme-dropdown-${++uid}`;
  const root = document.createElement("div");
  root.className = "dropdown";

  const button = document.createElement("button");
  button.type = "button";
  button.className = "dropdown-trigger";
  button.setAttribute("aria-haspopup", "listbox");
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", id);
  const text = document.createElement("span");
  button.append(text, icon(CHEVRON));

  const list = document.createElement("ul");
  list.id = id;
  list.className = "dropdown-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", label);
  list.tabIndex = -1;
  list.hidden = true;
  root.append(button, list);

  let options: Option[] = [];
  let value = "";
  let active = 0;

  function highlight(i: number) {
    active = Math.max(0, Math.min(options.length - 1, i));
    list.querySelectorAll("li").forEach((li, n) => li.toggleAttribute("data-active", n === active));
    list.setAttribute("aria-activedescendant", `${id}-${active}`);
    list.children[active]?.scrollIntoView({ block: "nearest" });
  }

  function open() {
    if (!list.hidden) return;
    list.hidden = false;
    button.setAttribute("aria-expanded", "true");
    highlight(Math.max(0, options.findIndex((o) => o.value === value)));
    list.focus();
    document.addEventListener("pointerdown", outside);
  }

  function close(refocus: boolean) {
    if (list.hidden) return;
    list.hidden = true;
    button.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", outside);
    if (refocus) button.focus();
  }

  function outside(e: PointerEvent) {
    if (!root.contains(e.target as Node)) close(false);
  }

  function pick(i: number) {
    const option = options[i];
    close(true);
    if (option && option.value !== value) onPick(option.value);
  }

  button.addEventListener("click", () => (list.hidden ? open() : close(true)));
  root.addEventListener("focusout", (e) => {
    if (!root.contains(e.relatedTarget as Node | null)) close(false);
  });
  button.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      open();
    }
  });

  list.addEventListener("keydown", (e) => {
    const keys: Record<string, () => void> = {
      ArrowDown: () => highlight(active + 1),
      ArrowUp: () => highlight(active - 1),
      Home: () => highlight(0),
      End: () => highlight(options.length - 1),
      Enter: () => pick(active),
      " ": () => pick(active),
      Escape: () => close(true)
    };
    if (e.key === "Tab") return close(false);
    const run = keys[e.key];
    if (run) {
      e.preventDefault();
      return run();
    }
    // Typing a letter jumps to the next option that starts with it.
    if (e.key.length === 1 && /\S/.test(e.key)) {
      const ch = e.key.toLowerCase();
      for (let n = 1; n <= options.length; n++) {
        const i = (active + n) % options.length;
        if (options[i].label.toLowerCase().startsWith(ch)) return highlight(i);
      }
    }
  });

  return {
    root,
    set(next: Option[], selected: string) {
      options = next;
      value = selected;
      const current = options.find((o) => o.value === selected);
      text.textContent = current?.label || "";
      button.setAttribute("aria-label", `${label}: ${text.textContent}`);
      list.replaceChildren(...options.map((o, i) => {
        const li = document.createElement("li");
        li.id = `${id}-${i}`;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", String(o.value === selected));
        li.append(o.label, icon(CHECK));
        li.addEventListener("pointermove", () => active !== i && highlight(i));
        li.addEventListener("click", () => pick(i));
        return li;
      }));
    }
  };
}

// `?theme=<id>` previews a theme without remembering it.
const preview = new URLSearchParams(location.search).get("theme");
let current = preview && known(preview) ? preview : stored();
apply(current, current !== preview);

const renders: (() => void)[] = [];

function choose(id: string) {
  current = id;
  apply(id, true);
  renders.forEach((render) => render());
}

for (const host of document.querySelectorAll<HTMLElement>("[data-theme-picker]")) {
  const family = dropdown("Theme", (name) => {
    const scheme = activeScheme(document.documentElement.dataset.theme || "system");
    choose(familyVariant(FAMILIES.find((f) => f.name === name)!, scheme).id);
  });
  const variant = dropdown("Variant", choose);
  host.replaceChildren(family.root, variant.root);

  const render = () => {
    const f = familyOf(current);
    family.set(FAMILIES.map((x) => ({ value: x.name, label: x.name })), f.name);
    variant.set(f.presets.map((v) => ({ value: v.id, label: v.variant || v.name })), current);
    variant.root.hidden = f.presets.length < 2;
  };
  renders.push(render);
  render();
}

// The home page's copies of the app: the hero window's Today screen and
// each [data-replica] slot. The docs pages share this script, so they never
// load them. Each loads once it is near the viewport and shown, so a copy
// in a tab nobody opens, or below where a phone scrolls, is never fetched.
const todaySlot = document.querySelector<HTMLElement>("[data-app-preview]");
const slots = [...document.querySelectorAll<HTMLElement>("[data-replica]")];
if (todaySlot || slots.length) {
  const near = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const slot = entry.target as HTMLElement;
      near.unobserve(slot);
      void import("./home_preview").then((m) => (slot === todaySlot ? m.mountHomePreview(slot) : m.mountReplica(slot)));
    }
  }, { rootMargin: "200px" });
  for (const slot of [todaySlot, ...slots]) if (slot) near.observe(slot);
  // A tab's copies mount when the tab is shown, which waits on their
  // chunks. Fetching them once the tabs are near keeps a newly shown tab
  // from sitting empty while they load.
  const groups = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    groups.disconnect();
    void import("./home_preview").then((m) => m.prefetchReplicas());
  }, { rootMargin: "400px" });
  document.querySelectorAll("[data-tabs]").forEach((group) => groups.observe(group));
}

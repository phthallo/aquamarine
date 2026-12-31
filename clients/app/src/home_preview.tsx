import { render } from "solid-js/web";
import type { JSX } from "solid-js";
import base from "./styles/application.css?inline";
import app from "./styles/app.css?inline";
import kit from "./styles/ui.css?inline";
// Styles that the app loads with their screens, and the copies here need.
import extension from "./styles/later/extension.css?inline";
import gate from "./styles/later/gate.css?inline";
import calendarScreen from "./styles/later/calendar_screen.css?inline";
import noteText from "./styles/later/note_text.css?inline";
import noteEditor from "./styles/later/note_editor.css?inline";
// Today's rows import this themselves, which reaches the page, not a shadow root.
import related from "./styles/related.css?inline";
// The note footer's links and the Links widget's graph, which the app loads with them.
import noteLinks from "./styles/note_links.css?inline";
import graph from "./styles/link_graph.css?inline";
import { SAMPLE_DAY, TodayPreview } from "./ui/today_preview";
import { mountScreen } from "./home_replicas/screens";

// The home page's copies of the app (routes/home/page.html): the app's own
// screens and components, each drawn in a shadow root so the app's
// stylesheets and the site's keep out of each other. The colour tokens are
// not redefined inside: they come down from the page, so the site's theme
// picker applies. The app's :root rules for its component tokens move to
// the shadow host. Its base stylesheet's :root holds the tokens the page
// already has: the server serves the same token block.

let css: string | null = null;
let shared: CSSStyleSheet | null = null;

function appCss() {
  if (css != null) return css;
  // The kit's theme block sets some of the app's tokens again, to other values
  // (--text-3xl) or to themselves (--radius-lg: var(--radius-lg)). In the app
  // the base stylesheet's value wins; on the host the kit's would, so these
  // take the page's value.
  const own = new Set([...base.matchAll(/:root\s*\{([^}]*)\}/g)].flatMap((block) => [...block[1]!.matchAll(/--([\w-]+):/g)].map((m) => m[1]!)));
  const again = [...new Set([...kit.matchAll(/--([\w-]+):\s*(var\(--\1\))?/g)].filter((m) => m[2] || own.has(m[1]!)).map((m) => `--${m[1]}: inherit;`))].join(" ");
  const host = ":host { display: block; height: 100%; font-family: var(--app-font, var(--font)); font-size: 14px; line-height: 20px; color: var(--ink); text-align: left; font-feature-settings: \"kern\" 1, \"liga\" 1; " + again + " }";
  css = [base, ...[app, kit, extension, gate, calendarScreen, noteText, noteEditor].map((s) => s.replace(/:root\b/g, ":host")), related, noteLinks, graph, host].join("\n");
  // Browsers ignore @property in a shadow root, and Tailwind's utilities
  // read their defaults (such as --tw-border-style) from it. Registering
  // only declares those --tw-* properties for the page.
  const properties = document.createElement("style");
  properties.textContent = (kit.match(/@property\s+--tw-[\w-]+\s*\{[^}]*\}/g) || []).join("\n");
  document.head.append(properties);
  return css;
}

// Draws `view` in a shadow root on `slot`, with the app's stylesheet and
// `extra` CSS after it. Where the browser can share a stylesheet between
// roots, the app's CSS is parsed once for every copy on the page.
export function mount(slot: HTMLElement, view: () => JSX.Element, extra = "") {
  const root = slot.shadowRoot ?? slot.attachShadow({ mode: "open" });
  const own = extra.replace(/:root\b/g, ":host");
  const holder = document.createElement("div");
  // The slot is a flex row; the timeline's container query gives the
  // holder no width of its own.
  holder.style.cssText = "flex: 1; min-width: 0; height: 100%;";
  if ("adoptedStyleSheets" in root) {
    if (!shared) {
      shared = new CSSStyleSheet();
      shared.replaceSync(appCss());
    }
    const sheets = [shared];
    if (own) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(own);
      sheets.push(sheet);
    }
    root.adoptedStyleSheets = sheets;
    root.replaceChildren(holder);
  } else {
    const style = document.createElement("style");
    style.textContent = `${appCss()}\n${own}`;
    (root as ShadowRoot).replaceChildren(style, holder);
  }
  render(view, holder);
}

// The Today screen of the hero's app window (routes/home/app_hero.html).
export function mountHomePreview(slot: HTMLElement) {
  mount(slot, () => <TodayPreview day={SAMPLE_DAY} />);
}

// The copy a slot's data-replica names, from home_replicas/. The screens
// load with this module: as a chunk of their own they would share app
// modules with it, and the build would split those out of the app's
// startup chunks. The canvas, the extension pages and the scenes are larger
// and load when shown.
export function prefetchReplicas() {
  void import("./home_replicas/canvas");
  void import("./home_replicas/calendar");
  void import("./home_replicas/extensions");
  void import("./home_replicas/scenes");
}

// The copies a visitor can use (home_replicas/scenes.tsx).
const SCENES = ["sorted", "brief", "prep", "after", "tasks", "edit", "access"];

export async function mountReplica(slot: HTMLElement) {
  const name = slot.dataset.replica || "";
  if (name === "artists") return (await import("./home_replicas/canvas")).mountCanvas(slot, mount);
  if (name === "students-week") return (await import("./home_replicas/calendar")).mountCalendar(slot, mount);
  if (name === "recipe" || name === "person") return (await import("./home_replicas/extensions")).mountExtension(slot, name, mount);
  if (SCENES.includes(name)) return (await import("./home_replicas/scenes")).mountScene(slot, name, mount);
  mountScreen(slot, name, mount);
}

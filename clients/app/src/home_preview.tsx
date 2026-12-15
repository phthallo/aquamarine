import { render } from "solid-js/web";
import base from "./styles/application.css?inline";
import app from "./styles/app.css?inline";
import kit from "./styles/ui.css?inline";
import { SAMPLE_DAY, TodayPreview } from "./ui/today_preview";

// The Today screen of the home page's app window (routes/home/app_hero.html):
// the app's own timeline, drawn in a shadow root so the app's stylesheets and
// the site's keep out of each other. The colour tokens are not redefined
// inside: they come down from the page, so the site's theme picker applies.
// The app's :root rules for its component tokens move to the shadow host.
// Its base stylesheet's :root holds the colour tokens the page already has,
// apart from the button sizes, which the server's copy lacks.
export function mountHomePreview(slot: HTMLElement) {
  const root = slot.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  const buttons = (base.match(/--btn-[a-z-]+:[^;]+;/g) || []).join(" ");
  // The kit's theme block names some tokens after themselves
  // (--radius-lg: var(--radius-lg)). In the app the base stylesheet's value
  // wins; on the host that line is a cycle, so these take the page's value.
  const cycles = [...new Set([...kit.matchAll(/--([\w-]+):\s*var\(--\1\)/g)].map((m) => `--${m[1]}: inherit;`))].join(" ");
  const host = ":host { display: block; height: 100%; font-family: var(--app-font, var(--font)); font-size: 15px; line-height: 1.5; color: var(--ink); text-align: left; font-feature-settings: \"kern\" 1, \"liga\" 1, \"tnum\" 1; " + buttons + " " + cycles + " }";
  style.textContent = [base, app.replace(/:root\b/g, ":host"), kit.replace(/:root\b/g, ":host"), host].join("\n");
  // Browsers ignore @property in a shadow root, and Tailwind's utilities
  // read their defaults (such as --tw-border-style) from it. Registering
  // only declares those --tw-* properties for the page.
  const properties = document.createElement("style");
  properties.textContent = (kit.match(/@property\s+--tw-[\w-]+\s*\{[^}]*\}/g) || []).join("\n");
  document.head.append(properties);
  const mount = document.createElement("div");
  // The page shows the slot as a flex row; the timeline's container query
  // gives the mount no width of its own.
  mount.style.cssText = "flex: 1; min-width: 0; height: 100%;";
  root.append(style, mount);
  render(() => <TodayPreview day={SAMPLE_DAY} />, mount);
}

// The app icon. Inline copies take their colours from the theme through the
// .logo classes in application.css; the favicon is a data URL, which cannot
// read the page's variables, so it is redrawn with the resolved colours
// whenever the theme changes. public/icon.svg and the Rails `logo_tag` helper
// carry the same shapes.

export const FRONT = "M96 300c40 0 40-36 80-36s40 36 80 36 40-36 80-36 40 36 80 36";
export const BACK ="M96 196c40 0 40-36 80-36s40 36 80 36 40-36 80-36 40 36 80 36";

export function logoMarkup(size = 20) {
  return `<svg class="logo" viewBox="0 0 512 512" width="${size}" height="${size}" aria-hidden="true">` +
    `<rect class="logo-tile" width="512" height="512" rx="112"/>` +
    `<path class="logo-wave" d="${FRONT}"/><path class="logo-wave back" d="${BACK}"/></svg>`;
}

export function logoSvg(fill: string, ink: string) {
  const wave = `fill="none" stroke="${ink}" stroke-width="40" stroke-linecap="round"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">` +
    `<rect width="512" height="512" rx="112" fill="${fill}"/>` +
    `<path d="${FRONT}" ${wave}/><path d="${BACK}" ${wave} stroke-opacity="0.55"/></svg>`;
}

// Custom properties come back from getComputedStyle unresolved (var(),
// color-mix()), so a probe element's `color` does the resolving.
function resolved(doc: Document, variable: string) {
  const probe = doc.createElement("i");
  probe.style.cssText = `position:absolute;visibility:hidden;color:var(${variable})`;
  doc.documentElement.append(probe);
  const value = doc.defaultView?.getComputedStyle(probe).color || "";
  probe.remove();
  return /^(rgb|color|oklch|oklab|lab|lch|hsl|#)/i.test(value) ? value : "";
}

const watched = new WeakSet<Document>();

export function applyFavicon(doc: Document) {
  const fill = resolved(doc, "--accent");
  const ink = resolved(doc, "--accent-ink");
  if (!fill || !ink) return;
  let link = doc.querySelector<HTMLLinkElement>('link[rel~="icon"]');
  if (!link) {
    link = doc.createElement("link");
    link.rel = "icon";
    doc.head.append(link);
  }
  link.type = "image/svg+xml";
  link.href = `data:image/svg+xml,${encodeURIComponent(logoSvg(fill, ink))}`;

  // A "system" theme can carry a different accent per scheme.
  const media = doc.defaultView?.matchMedia?.("(prefers-color-scheme: dark)");
  if (media && !watched.has(doc)) {
    watched.add(doc);
    media.addEventListener("change", () => applyFavicon(doc));
  }
}

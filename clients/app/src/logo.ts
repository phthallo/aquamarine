// The app icon. Inline copies take their colours from the theme through the
// .logo classes in application.css; the favicon is a data URL, which cannot
// read the page's variables, so it is redrawn with the resolved colours
// whenever the theme changes. The server's icon.svg and its `browser::logo`
// carry the same shapes.

export const FRONT = "M96 300c40 0 40-36 80-36s40 36 80 36 40-36 80-36 40 36 80 36";
export const BACK ="M96 196c40 0 40-36 80-36s40 36 80 36 40-36 80-36 40 36 80 36";

export function logoMarkup(size = 20) {
  return `<svg class="logo" viewBox="0 0 512 512" width="${size}" height="${size}" aria-hidden="true">` +
    `<rect class="logo-tile" width="512" height="512" rx="112"/>` +
    `<path class="logo-wave" d="${FRONT}"/><path class="logo-wave back" d="${BACK}"/></svg>`;
}

// The brand gradient's stops (--dusk-* in application.css).
export const DUSK: [offset: number, color: string][] = [[0, "#0a1633"], [0.45, "#1e3d6e"], [0.68, "#8294a8"], [0.84, "#ebae7e"], [1, "#e66c27"]];
export const BRAND_WAVE = "#f4ede4";

// A tile in `fill`, or the brand gradient when `fill` is null.
export function logoSvg(fill: string | null, ink: string) {
  const wave = `fill="none" stroke="${ink}" stroke-width="40" stroke-linecap="round"`;
  const defs = fill ? "" : `<defs><linearGradient id="dusk" x1="0" y1="0" x2="0" y2="1">` +
    DUSK.map(([offset, color]) => `<stop offset="${offset}" stop-color="${color}"/>`).join("") + `</linearGradient></defs>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${defs}` +
    `<rect width="512" height="512" rx="112" fill="${fill || "url(#dusk)"}"/>` +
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
  // --logo-bg is set only when the tile is a plain colour (application.css).
  const plain = !!doc.defaultView?.getComputedStyle(doc.documentElement).getPropertyValue("--logo-bg").trim();
  const fill = plain ? resolved(doc, "--logo-bg") : null;
  const ink = plain ? resolved(doc, "--logo-ink") : BRAND_WAVE;
  if ((plain && !fill) || !ink) return;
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

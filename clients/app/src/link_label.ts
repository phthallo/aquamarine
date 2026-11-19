// A link whose label is its own address, or a piece of one, reads as noise:
// "%20Computer%20Science%20-%20T1%202026%20Start.pdf". These give it a
// readable label without changing the stored text.

const WEB_PAGE = new Set(["html", "htm", "php", "asp", "aspx", "jsp"]);
const MAX = 60;

// Whether `text` is the address itself rather than a name for it.
export function isRawLabel(text: string, href: string) {
  const t = text.trim();
  if (!t || !/^https?:/i.test(href)) return false;
  if (t === href || /^(https?:\/\/|www\.)/i.test(t) || /%[0-9a-f]{2}/i.test(t)) return true;
  // A tail of the address, such as "Start.pdf" or "handbook/2026".
  return /\/|\.[a-z0-9]{2,5}$/i.test(t) && safeDecode(href).endsWith(safeDecode(t));
}

// "Computer Science - T1 2026 Start (PDF)" for a file, "unsw.edu.au/handbook"
// for a page, or null when `href` is not a web address.
export function urlLabel(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  const host = url.hostname.replace(/^www\./, "");
  const last = safeDecode(url.pathname.split("/").filter(Boolean).at(-1) ?? "").replace(/\s+/g, " ").trim();
  const file = last.match(/^(.+)\.([a-z0-9]{2,5})$/i);
  if (file && !WEB_PAGE.has(file[2].toLowerCase())) {
    return `${shorten(file[1].replace(/[_+]/g, " ").trim())} (${file[2].toUpperCase()})`;
  }
  return shorten(last ? `${host}/${file ? file[1] : last}` : host);
}

function shorten(text: string) {
  return text.length > MAX ? `${text.slice(0, MAX - 1).trimEnd()}…` : text;
}

function safeDecode(text: string) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

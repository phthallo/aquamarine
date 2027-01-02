// The rules for the address of a saved page (saved.ts): when two addresses are
// one page, which may be read by the server, and the link line of an entry.
// Loaded with the first address in a capture box.
import { linkTarget, quoted } from "./editor/paste_apply";
import { referenceHref } from "./references";

export const SAVED = "saved";
const TITLE_MAX = 120;

const TRACKING = /^(utm_.*|fbclid|gclid)$/i;
// Some sites have each page after "#/" or "#!".
const HASH_PAGE = /^#[/!]/;

// The form in which two addresses of one page are equal. The Saved extension
// has the same rule (community/saved/main.js).
export function keyOf(address: string): string {
  const url = new URL(address);
  for (const name of [...url.searchParams.keys()]) if (TRACKING.test(name)) url.searchParams.delete(name);
  return `${url.host}${url.pathname.replace(/\/$/, "")}${url.search}${HASH_PAGE.test(url.hash) ? url.hash : ""}`;
}

const MAX = 2000;
const START = /(?<![a-z\d])https?:\/\//gi;
const ENDS = /[.,;:!?'*_~…’”]+$/;

// The length of the address that `text` starts with, without the bracket or
// the punctuation behind it.
function addressLength(text: string): number {
  const open = { ")": 0, "]": 0 };
  let end = text.search(/[\s\p{Cc}<>"`\\|]/u);
  if (end < 0) end = text.length;
  for (let i = 0; i < end; i++) {
    const c = text[i];
    if (c === "(") open[")"]++;
    else if (c === "[") open["]"]++;
    else if ((c === ")" || c === "]") && open[c]-- === 0) end = i;
  }
  return text.slice(0, end).replace(ENDS, "").length;
}

// The key (keyOf) of each web address in Markdown or plain text, once each. One in
// code is an example, not a link. The server has the same rules
// (crates/aquamarine-core/src/web_address.rs), tested on the same cases.
export function addressesIn(markdown: string): string[] {
  const found = new Set<string>();
  let fence = "";
  for (const line of markdown.split("\n")) {
    const [, run = "", rest = ""] = /^\s*(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (fence) {
      if (run.startsWith(fence) && !rest.trim()) fence = "";
      continue;
    }
    if (run && !(run[0] === "`" && rest.includes("`"))) { fence = run; continue; }
    const text = line.replace(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g, " ");
    START.lastIndex = 0;
    for (let at = START.exec(text); at; at = START.exec(text)) {
      const after = text.slice(at.index);
      const address = after.slice(0, addressLength(after));
      START.lastIndex = at.index + Math.max(address.length, at[0].length);
      if (address.length <= MAX && URL.canParse(address)) found.add(keyOf(address));
    }
  }
  return [...found];
}

const partsOf = (url: URL) => url.pathname.split("/").map((p) => p.replace(/\.\w+$/, "")).filter((p) => p && !/^(amp|index|default|home)$/i.test(p));
// A part that tells one page of a site from another, not a word such as "view".
const TELLING = /[-_\d]/;

// Whether `one` has a number in its query, such as that of a page or an item,
// that `two` has nowhere.
const numbered = (one: URL, two: URL) => [...one.searchParams.values()].some((value) =>
  /\d/.test(value) && ![...two.searchParams.values(), ...partsOf(two)].includes(value));

// Whether a page can also be known by another address (both from keyOf) that it
// names or was redirected to. A site may name its front page for every page, or
// send old links to a page for errors, so the part that tells the page from the
// others must be in both.
export function samePlace(key: string, other: string): boolean {
  if (key === other) return true;
  const [one, two] = [new URL(`https://${key}`), new URL(`https://${other}`)];
  if (one.pathname === two.pathname && one.search === two.search) return true;
  if (numbered(one, two) || numbered(two, one)) return false;
  const parts = partsOf(two);
  const last = partsOf(one).at(-1);
  if (last && (!one.search || TELLING.test(last)) && parts.includes(last)) return true;
  return [...one.searchParams].some(([name, value]) => TELLING.test(value)
    && (parts.includes(value) || (one.pathname === two.pathname && two.searchParams.get(name) === value)));
}

export const siteOf = (address: string) => new URL(address).hostname.replace(/^www\./, "");

// The address without its scheme, for reading: the site, then the path.
export function pathOf(address: string): string {
  const path = new URL(address).pathname.replace(/\/$/, "");
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

const SECRET_NAME = /^(.*[-_])?(token|key|apikey|sig|signature|code|secret|password|passwd|pwd|auth|session|sid|otp|jwt|ticket)$|^x-(amz|goog)-/i;
const UUID = /(^|[^\da-f])[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}([^\da-f]|$)/i;
// A long run of letters and digits, or one with "-" and "_" that a title's
// words don't look like: with capitals, small letters and digits.
const random = (text: string) => UUID.test(text)
  || (text.match(/[a-z\d]{20,}/gi) ?? []).some((run) => /\d/.test(run) && /[a-z]/i.test(run))
  || (text.match(/[\w-]{20,}/g) ?? []).some((run) => /\d/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run) && !/[-_].*[-_].*[-_]/.test(run));

// Whether the server may be asked to read the page. An address that may open
// something private by itself stays on this device, and so does one whose page
// is named after the "#", which is never sent.
export function mayRead(address: string): boolean {
  const url = new URL(address);
  if (HASH_PAGE.test(url.hash) || url.protocol !== "https:" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host.includes(".") || host.startsWith("[") || /^[\d.]+$/.test(host) || /\.(local|localhost|internal|intranet|lan|home|corp|test|arpa|onion|ts\.net)$/.test(host)) return false;
  for (const [name, value] of url.searchParams) if (SECRET_NAME.test(name) || random(value)) return false;
  return !url.pathname.split("/").some(random);
}

// What is sent of an address: never the part after "#".
export const sentOf = (address: string) => address.replace(/#.*$/, "");

const line = (words: string, target: string) => `[${words}](${target})`;
const wordsOf = (address: string) => quoted(siteOf(address) + pathOf(address), TITLE_MAX);

// An entry's line for an address, and the ones that take its place once the
// address is saved and once its title is known. `record`: "<extension>/<id>".
export const addressLine = (address: string) => line(wordsOf(address), linkTarget(address));
// The link in `body` with the target of `recordLink` but other words, and the
// same words linking the address. Null when the link is gone.
export function editedLine(body: string, recordLink: string, address: string): { from: string; to: string } | null {
  const target = recordLink.slice(recordLink.lastIndexOf("](") + 2, -1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = new RegExp(String.raw`\[((?:\\.|[^\\\]\n])*)\]\(${target}\)`).exec(body);
  return found && { from: found[0], to: line(found[1], linkTarget(address)) };
}
export function recordLine(address: string, record: string, title?: string | null) {
  const [extension, id] = record.split("/");
  return line(quoted(title ?? null, TITLE_MAX) || wordsOf(address), referenceHref(extension, id));
}

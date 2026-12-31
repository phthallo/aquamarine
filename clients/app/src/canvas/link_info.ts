// What a link card shows of its page, kept on the card in a field of this
// app's own: other programs keep the field and show the address.
import type { CanvasNode, LinkNode } from "./model";

export const LINK_FIELD = "x_aquamarine_link";
// `url`: the address these are of. A card whose address was changed elsewhere
// doesn't show another page's title. `picture`: an attachment's name.
export interface LinkInfo { url: string; title: string; site: string; picture?: string }

// As the server cuts a title (web_read.rs TITLE_CHARS).
const TEXT_MAX = 200;
const words = (v: unknown) => (typeof v === "string" ? v.slice(0, TEXT_MAX * 2).replace(/\s+/g, " ").trim().slice(0, TEXT_MAX) : "");

export function linkInfo(node: LinkNode): LinkInfo | null {
  const v = node[LINK_FIELD] as Partial<LinkInfo> | null | undefined;
  if (!v || typeof v !== "object" || v.url !== node.url) return null;
  const title = words(v.title);
  if (!title) return null;
  return { url: node.url, title, site: words(v.site) || hostOf(node.url), ...(typeof v.picture === "string" && v.picture && { picture: v.picture }) };
}

export function hostOf(url: string): string {
  try { return new URL(url).host || url; } catch { return url; }
}

// The address in what was typed or pasted, with https:// where the scheme was
// left out, or null when it is none.
export function addressIn(typed: string): string | null {
  const text = typed.trim();
  if (!text || /\s/.test(text)) return null;
  const whole = /^https?:\/\//i.test(text);
  try {
    const url = new URL(whole ? text : `https://${text}`);
    return whole || (url.hostname.includes(".") && !url.username) ? (whole ? text : `https://${text}`) : null;
  } catch {
    return null;
  }
}

const WIDTH = 240;
// With room for a picture, and without.
const TALL = 212;
const FLAT = 64;
const LINE = 20;
const CHARS = 30;
const flat = (title: string) => FLAT + LINE * Math.min(2, Math.floor(Math.max(0, title.length - 1) / CHARS));

export const linkSize = (picture: boolean) => ({ width: WIDTH, height: picture ? TALL : FLAT });

// The card once its page was read, or with `info` null when it can't be. It
// takes the height its picture or title needs, unless someone sized it.
export function withInfo(node: CanvasNode, url: string, info: LinkInfo | null): CanvasNode {
  if (node.type !== "link" || node.url !== url) return node;
  const height = node.width === WIDTH && node.height === TALL && !info?.picture ? flat(info?.title ?? "")
    : info?.picture && node.height <= FLAT ? TALL : node.height;
  if (!info && height === node.height) return node;
  return { ...node, height, ...(info && { [LINK_FIELD]: { ...info } }) };
}

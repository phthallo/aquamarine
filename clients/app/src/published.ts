import "../../../app/assets/stylesheets/application.css";
import "./styles/published.css";
import { render } from "./markdown";
import { applyTheme, snapshotPrefs, type ThemeSnapshot } from "./theme";
import { logoMarkup } from "./logo";

// A published page, rendered from the JSON Rails puts in the page. Links
// were already resolved on the server; anything private arrives as plain
// text.

interface View {
  title: string;
  body: string;
  look: ThemeSnapshot;
  display: Record<string, boolean>;
  author: string | null;
  edited_at: string | null;
  published_at: string | null;
  properties: Record<string, string | string[]> | null;
  counts: { words: number; characters: number; backlinks: number } | null;
}

const BADGE_KEY = "aquamarine.badge";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: (Node | string)[]) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  node.append(...children);
  return node;
}

function date(iso: string) {
  const at = new Date(iso);
  return el("time", { datetime: iso, title: at.toLocaleString() }, at.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }));
}

function plural(n: number, word: string) {
  return `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
}

// Gives each heading an id and returns them for the table of contents.
function headings(body: HTMLElement) {
  const used = new Set<string>();
  return [...body.querySelectorAll<HTMLHeadingElement>("h1, h2, h3")].map((h) => {
    const base = (h.textContent || "").trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "section";
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    h.id = id;
    return { id, level: Number(h.tagName[1]), text: h.textContent || "" };
  });
}

function badgeHidden() {
  try {
    return localStorage.getItem(BADGE_KEY) === "hidden";
  } catch {
    return false;
  }
}

function badge() {
  const close = el("button", { type: "button", class: "published-badge-close", "aria-label": "Hide badge" }, "×");
  const link = el("a", { href: "/" }, "Written with Aquamarine");
  link.insertAdjacentHTML("afterbegin", logoMarkup(14));
  const box = el("div", { class: "published-badge" }, link, close);
  close.addEventListener("click", () => {
    box.remove();
    try {
      localStorage.setItem(BADGE_KEY, "hidden");
    } catch {
      // Private windows may refuse storage; the badge just comes back.
    }
  });
  return box;
}

function properties(props: Record<string, string | string[]>) {
  const list = el("dl", { class: "published-properties" });
  for (const [key, value] of Object.entries(props)) {
    list.append(el("dt", {}, key), el("dd", {}, Array.isArray(value) ? value.join(", ") : value));
  }
  return list;
}

function mount(view: View, root: HTMLElement) {
  applyTheme(document, snapshotPrefs(view.look));

  const body = el("div", { class: "prose" });
  body.innerHTML = render(view.body, { remoteImages: "keep" });
  const toc = view.display.outline ? headings(body) : [];

  const meta = el("p", { class: "published-meta" });
  if (view.author) meta.append(el("span", {}, `By ${view.author}`));
  if (view.edited_at) meta.append(el("span", {}, "Edited ", date(view.edited_at)));
  if (view.published_at) meta.append(el("span", {}, "Published ", date(view.published_at)));

  const header = el("header", { class: "published-header" }, el("h1", { class: "published-title" }, view.title));
  if (meta.childElementCount) header.append(meta);
  const article = el("article", { class: "published-page" });
  if (view.properties && Object.keys(view.properties).length) article.append(properties(view.properties));
  article.append(body);
  if (view.counts) {
    const c = view.counts;
    article.append(el("footer", { class: "published-counts" },
      el("span", {}, plural(c.words, "word")), el("span", {}, plural(c.characters, "character")), el("span", {}, plural(c.backlinks, "backlink"))));
  }

  const layout = el("main", { class: toc.length ? "published has-toc" : "published" }, header);
  if (toc.length) {
    // Indent from the highest level used, so a page without an h1 starts flush.
    const top = Math.min(...toc.map((h) => h.level));
    const nav = el("nav", { class: "published-toc", "aria-label": "Contents" }, el("p", {}, "Contents"));
    for (const h of toc) nav.append(el("a", { href: `#${h.id}`, class: `level-${h.level - top + 1}` }, h.text));
    layout.append(nav);
  }
  layout.append(article);
  if (view.display.badge && !badgeHidden()) layout.append(badge());
  root.replaceChildren(layout);
}

const data = document.getElementById("publication");
const root = document.getElementById("published");
if (data && root) {
  const parsed = JSON.parse(data.textContent || "{}") as View | { locked: true; look: ThemeSnapshot };
  // The password form arrives as HTML; it only needs the author's look.
  if ("locked" in parsed) applyTheme(document, snapshotPrefs(parsed.look));
  else mount(parsed, root);
}

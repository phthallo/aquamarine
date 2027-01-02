// Reads cases on stdin, runs every renderer on the note before and after and
// reports each remote address that only the note after the edit has.
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
const req = createRequire("@REPO@/clients/app/package.json");
const { JSDOM } = req("jsdom");
const reqJ = createRequire(req.resolve("jsdom"));
const { parseFragment } = await import(reqJ.resolve("parse5"));
const dom = new JSDOM("<!doctype html><body></body>", { url: "https://app.example/" });
for (const k of ["window", "document", "Node", "NodeFilter", "HTMLElement", "Element", "DocumentFragment", "Text", "DOMParser", "MutationObserver", "localStorage", "getComputedStyle"]) globalThis[k] ??= k === "window" ? dom.window : dom.window[k];
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {} }); dom.window.matchMedia ??= globalThis.matchMedia;
const { readFileSync } = await import("node:fs");
globalThis.fetch = async () => new Response(readFileSync("@REPO@/clients/app/src/wasm/aquamarine_wasm_bg.wasm"), { headers: { "content-type": "application/wasm" } });
const { render, fromMarkdown, Marked, MarkdownIt } = await import("./bundle.mjs");
const viewer = MarkdownIt("commonmark", { html: true }), gfm = MarkdownIt({ html: true, linkify: true }), other = new Marked();
const LOADS = { src: 1, srcset: 1, poster: 1, background: 1, data: 1, style: 2, srcdoc: 1, href: 3, "xlink:href": 3, content: 1, action: 0 };
const remote = (out, value) => { for (const m of value.matchAll(/(?:[a-z][a-z0-9+.-]*:)?[\\/]{2}[^\s"'()<>]+|[a-z]+:[^\s"'()<>]*example[^\s"'()<>]*/gi)) { if (!/^(data|blob):/i.test(m[0])) out.add(m[0].toLowerCase().replaceAll("\\", "/")); } };
function walk(node, out) {
  if (node.attrs) for (const { name, value } of node.attrs) {
    const kind = name.startsWith("on") ? 1 : LOADS[name];
    if (!kind || (kind === 3 && !/^(link|base|image|use|script|feimage)$/i.test(node.tagName)) || (/^(src|srcset|data|poster|content|srcdoc|background)$/.test(name) && !/^(img|image|iframe|frame|script|embed|object|input|audio|video|source|track|meta|body|table|td|th|tr)$/.test(node.tagName))) continue;
    // A browser resolves these as it does an address in a page.
    if (name === "src") { const v = value.replace(/[\t\n\r]/g, "").trim(); try { const u = new URL(v, "https://app.example/"); if (u.host !== "app.example" && /^https?:/.test(u.protocol)) out.add(u.href.toLowerCase()); } catch { remote(out, v); } } else remote(out, value);
  }
  if ((node.tagName === "script" && !node.attrs.some((a) => a.name === "src")) || node.tagName === "style") { const t = (node.childNodes ?? []).map((c) => c.value ?? "").join("").trim(); if (/example/.test(t)) out.add(`${node.tagName}:${t}`); }
  for (const c of node.childNodes ?? []) walk(c, out);
  if (node.content) walk(node.content, out);
}
const ofHtml = (html) => { const out = new Set(); if (/example/i.test(html)) walk(parseFragment(html), out); return out; };
const ofEditor = (text) => { const out = new Set(); if (/example/i.test(text)) fromMarkdown(text).doc.descendants((n) => { if (n.type.name === "image") { try { const u = new URL(n.attrs.src, "https://app.example/"); if (u.host !== "app.example") out.add(u.href.toLowerCase()); } catch { remote(out, n.attrs.src); } } }); return out; };
const R = {
  editor: (t) => ofEditor(t),
  reading: (t) => ofHtml(/example/i.test(t) ? render(t, { remoteImages: "keep" }) : ""),
  "markdown-it": (t) => ofHtml(viewer.render(t)), "markdown-it gfm": (t) => ofHtml(gfm.render(t)), marked: (t) => ofHtml(other.parse(t)),
};
const all = (t, page, plain) => { const o = { published: ofHtml(page), comrak: ofHtml(plain) }; for (const k in R) { try { o[k] = R[k](t); } catch (e) { stats.threw = (stats.threw ?? 0) + 1; o[k] = new Set(); } } return o; };
const union = (o) => new Set(Object.values(o).flatMap((s) => [...s]));
const which = [];
const stats = { cases: 0, changed: 0, new: 0, base: 0, newOnly: 0, perNew: 0, perBase: 0 };
const show = Number(process.argv[2] ?? 5);
let shown = 0;
// An address that an image could use through a definition of the note before counts as there.
const defined = (text) => { const uses = [...text.matchAll(/\[([^[\]]*)\]:/g)].map((m) => `![x][${m[1].replace(/\s+/g, " ")}]\n\n`).join(""); return uses ? union(all(`${text}\n\n${uses}`, "", "")).union(union(all(`${uses}${text}`, "", ""))) : new Set(); };
for await (const line of createInterface({ input: process.stdin })) {
  const [stored, a, b, p0, pa, pb, c0, ca, cb, twin, mid] = JSON.parse(line);
  stats.cases++; if (a !== b) stats.changed++;
  const before = all(stored, p0, c0);
  const had = union(before);
  const fresh = (text, page, plain) => { const now = all(text, page, plain); const bad = []; let per = 0; which.length = 0; for (const k in now) for (const u of now[k]) { if (!had.has(u)) bad.push([k, u]); else if (!before[k].has(u)) { per++; which.push([k, u]); } } return [bad, per]; };
  let [bad, per] = fresh(a, pa, ca);
  if (twin) { const still = new Set(bad.map(([, u]) => u)); const left = twin.filter((u) => !still.has(u)); if (left.length) { stats.real = (stats.real ?? 0) + 1; console.log(JSON.stringify({ bad: left.map((u) => ["left", u]), stored, new: b, base: a })); } continue; }
  if (per) { stats.perNew++; const w = [...which]; if (!fresh(b, pb, cb)[1]) { stats.perNewOnly = (stats.perNewOnly ?? 0) + 1; if (process.argv[3] === "per" && shown++ < show) console.log(JSON.stringify({ per: true, bad: w, stored, new: a, base: b })); } }
  if (!bad.length) continue;
  const defs = defined(stored); if (mid) for (const u of union(all(...mid)).union(defined(mid[0]))) defs.add(u); bad = bad.filter(([, u]) => !defs.has(u));
  if (!bad.length) continue;
  stats.new++;
  // An address that the note before nowhere holds as text would be the run's own.
  const text = `${stored}\n${mid ? mid[0] : ""}`.toLowerCase().replaceAll("\\", "/").replaceAll("&amp;", "&").replaceAll("/?", "?");
  const own = bad.filter(([, u]) => !/^(script|style):/.test(u) && !text.includes(u.replace(/^[a-z]+:\/*/, "").replace(/%20/g, " ").replaceAll("/?", "?").replace(/\/$/, "")));
  if (own.length) { stats.runsOwn = (stats.runsOwn ?? 0) + 1; console.log(JSON.stringify({ own: true, bad: own, stored: mid ? mid[0] : stored, new: a, base: b })); }
  const was = a === b ? bad : fresh(b, pb, cb)[0].filter(([, u]) => !defs.has(u));
  const key = (u) => u.replace(/^(script|style):.*/s, "$1"), old = new Set(was.map(([, u]) => key(u)));
  const more = bad.some(([, u]) => !old.has(key(u)));
  if (bad.some(([, u]) => /^(script|style):/.test(u))) stats.script = (stats.script ?? 0) + 1;
  if (was.length) stats.base++; if (more) stats.newOnly++;
  if ((more || process.argv[3] === "base") && shown++ < show) console.log(JSON.stringify({ bad, stored: mid ? mid[0] : stored, first: mid ? stored : undefined, new: a, base: b }));
}
console.log(JSON.stringify(stats));

// Mockup kit: a design-review tool for in-app mockups. Not part of the app
// bundle. Paste this whole file into the page (Claude in Chrome's
// javascript_tool or the devtools console); see README.md.
// Running it again reuses the kit that is already there.
//
// Everything the kit draws lives in one shadow root under
// <mockup-kit-host>. A mockup hides the original element with an inline
// display:none and puts a clone after it; the original node, its listeners
// and its style attribute come back untouched on original() and clear().
(() => {
  if (window.mockupKit && window.mockupKit.kit === "mockup-kit") {
    window.mockupKit.open();
    return "mockup kit already loaded";
  }

  const STORE = "mockup-kit";
  const HOST_TAG = "mockup-kit-host";
  const mockups = new Map();
  let notes = [];
  let shownStore = {};
  let panelStore = { x: null, y: null, collapsed: false };
  let active = null;
  let mode = null;
  let editing = null;
  let seq = 0;

  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || "{}");
    notes = Array.isArray(saved.notes) ? saved.notes : [];
    shownStore = saved.shown || {};
    panelStore = { ...panelStore, ...(saved.panel || {}) };
    seq = notes.reduce((max, n) => Math.max(max, Number(String(n.id).replace(/\D/g, "")) || 0), 0);
  } catch { /* storage unavailable or corrupt: start empty */ }

  const persist = () => {
    try { localStorage.setItem(STORE, JSON.stringify({ notes, shown: shownStore, panel: panelStore })); } catch { /* ignore */ }
  };

  // ---- DOM ---------------------------------------------------------------

  const host = document.createElement(HOST_TAG);
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `
<style>
:host { all: initial; position: fixed; inset: 0; z-index: 2147483646; pointer-events: none;
  --k-bg: var(--surface, #f6f4f0); --k-bg2: var(--surface-2, #ebe6de); --k-ink: var(--ink, #0a1633);
  --k-ink2: var(--ink-2, #45536b); --k-line: var(--line, #ddd5c9); --k-accent: var(--accent, #c4520f);
  --k-accent-ink: var(--accent-ink, #fff); --k-focus: var(--focus, #1e3d6e); --k-radius: var(--radius, 6px);
  --k-shadow: var(--shadow, 0 1px 2px rgba(10,22,51,.08), 0 4px 16px rgba(10,22,51,.07));
  font: 13px/1.4 var(--font, system-ui, sans-serif); color: var(--k-ink); }
@media (prefers-color-scheme: dark) { :host { --k-bg: var(--surface, #1b1f27); --k-bg2: var(--surface-2, #232833);
  --k-ink: var(--ink, #f4ede4); --k-ink2: var(--ink-2, #b8bdc7); --k-line: var(--line, #323846); --k-focus: var(--focus, #9cc0ff); } }
* { box-sizing: border-box; }
button, textarea { font: inherit; color: inherit; }
button { cursor: pointer; border: 1px solid var(--k-line); background: var(--k-bg); border-radius: var(--k-radius); padding: 3px 9px; min-height: 26px; }
button:hover { background: var(--k-bg2); }
:focus-visible { outline: 2px solid var(--k-focus); outline-offset: 1px; }
.layer { position: fixed; inset: 0; pointer-events: none; overflow: hidden; }
.layer svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.stroke { fill: none; stroke: var(--k-accent); stroke-width: 2.5; stroke-linejoin: round; stroke-linecap: round; }
.box { fill: none; stroke: var(--k-accent); stroke-width: 1; stroke-dasharray: 4 3; opacity: .8; }
.pointed { fill: none; stroke: var(--k-accent); stroke-width: 2; }
.hover { position: fixed; border: 2px solid var(--k-accent); border-radius: 3px; background: color-mix(in srgb, var(--k-accent) 10%, transparent); display: none; }
.hover span { position: absolute; left: -2px; bottom: 100%; margin-bottom: 2px; background: var(--k-accent); color: var(--k-accent-ink); font-size: 11px; padding: 1px 5px; border-radius: 3px; white-space: nowrap; }
.marker { position: fixed; pointer-events: auto; width: 22px; height: 22px; min-height: 0; padding: 0; border-radius: 50%; border: 2px solid var(--k-bg);
  background: var(--k-accent); color: var(--k-accent-ink); font-weight: 700; font-size: 12px; line-height: 18px; text-align: center; box-shadow: var(--k-shadow); transform: translate(-50%, -50%); }
.marker:hover { background: var(--k-accent); }
.catcher { position: fixed; inset: 0; pointer-events: auto; display: none; cursor: crosshair; }
.catcher.on { display: block; }
.panel { position: fixed; right: 16px; bottom: 16px; width: 300px; max-height: calc(100vh - 32px); display: flex; flex-direction: column; pointer-events: auto;
  background: var(--k-bg); border: 1px solid var(--k-line); border-radius: var(--radius-lg, 10px); box-shadow: var(--k-shadow); }
.head { display: flex; align-items: center; gap: 8px; padding: 6px 6px 6px 12px; cursor: grab; user-select: none; touch-action: none; }
.head h2 { flex: 1; margin: 0; font-size: 13px; font-weight: 600; }
.head button { border: 0; background: transparent; width: 26px; padding: 0; }
.head button:hover { background: var(--k-bg2); }
.body { padding: 0 12px 12px; overflow: auto; display: flex; flex-direction: column; gap: 12px; }
.panel.collapsed .body { display: none; }
.mockup .name { font-weight: 600; margin-bottom: 4px; }
.mockup .desc, .hint, .meta, .vlabel { color: var(--k-ink2); font-size: 12px; }
.mockup .desc { margin: 0 0 6px; }
.seg { display: flex; flex-wrap: wrap; }
.seg button { border-radius: 0; margin-left: -1px; }
.seg button:first-child { border-radius: var(--k-radius) 0 0 var(--k-radius); margin-left: 0; }
.seg button:last-child { border-radius: 0 var(--k-radius) var(--k-radius) 0; }
.seg button[aria-pressed="true"] { background: var(--k-bg2); font-weight: 600; position: relative; border-color: var(--k-ink2); z-index: 1; }
.vlabel { margin-top: 4px; min-height: 1.4em; }
.tools { display: flex; gap: 6px; }
.tools button[aria-pressed="true"] { background: var(--k-bg2); border-color: var(--k-ink2); font-weight: 600; }
.hint { margin: 0; }
.list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.list li { display: flex; gap: 8px; align-items: flex-start; }
.list li.off .num { background: var(--k-bg2); color: var(--k-ink); }
.num { flex: none; width: 20px; height: 20px; border-radius: 50%; background: var(--k-accent); color: var(--k-accent-ink); font-weight: 700; font-size: 11px; line-height: 20px; text-align: center; }
.list .txt { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.list .meta { display: block; }
.list button { padding: 0 6px; min-height: 22px; font-size: 12px; }
.empty { color: var(--k-ink2); font-size: 12px; margin: 0; }
.foot { display: flex; gap: 6px; justify-content: flex-end; }
.primary { background: var(--k-accent); color: var(--k-accent-ink); border-color: var(--k-accent); font-weight: 600; }
.primary:hover { background: var(--k-accent); filter: brightness(.95); }
.comment { position: fixed; width: 260px; pointer-events: auto; background: var(--k-bg); border: 1px solid var(--k-line); border-radius: var(--radius-lg, 10px);
  box-shadow: var(--k-shadow); padding: 10px; display: none; flex-direction: column; gap: 8px; }
.comment.on { display: flex; }
.comment label { font-weight: 600; }
.comment .meta { margin-top: -6px; }
.comment textarea { width: 100%; min-height: 64px; resize: vertical; padding: 6px 8px; background: var(--bg, transparent); border: 1px solid var(--k-line); border-radius: var(--k-radius); }
.comment .row { display: flex; gap: 6px; justify-content: flex-end; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
</style>
<div class="layer" part="layer"><svg aria-hidden="true"><g class="drawn"></g><path class="stroke live"></path></svg><div class="hover"><span></span></div><div class="markers"></div></div>
<div class="catcher"></div>
<section class="panel" aria-labelledby="mk-title">
  <div class="head"><h2 id="mk-title">Mockups</h2><button type="button" class="collapse" aria-expanded="true" aria-label="Collapse panel">&#8211;</button></div>
  <div class="body">
    <div class="mockups"></div>
    <div class="tools" role="group" aria-label="Annotate">
      <button type="button" data-mode="point" aria-pressed="false">Point</button>
      <button type="button" data-mode="circle" aria-pressed="false">Circle</button>
    </div>
    <p class="hint" aria-live="polite"></p>
    <ol class="list" aria-label="Notes"></ol>
    <div class="foot"><button type="button" class="copy">Copy all</button><button type="button" class="done primary">Done</button></div>
  </div>
</section>
<div class="comment" role="dialog" aria-labelledby="mk-comment-label">
  <label id="mk-comment-label" for="mk-comment-text">Note</label>
  <span class="meta"></span>
  <textarea id="mk-comment-text"></textarea>
  <div class="row"><button type="button" class="cancel">Cancel</button><button type="button" class="save primary">Save</button></div>
</div>`;

  const $ = (sel) => root.querySelector(sel);
  const panel = $(".panel"), catcher = $(".catcher"), hoverBox = $(".hover"), hint = $(".hint");
  const drawn = $(".drawn"), live = $(".live"), markers = $(".markers"), list = $(".list");
  const commentBox = $(".comment"), commentText = $("textarea"), commentLabel = $("#mk-comment-label"), commentMeta = $(".comment .meta");
  const SVG = "http://www.w3.org/2000/svg";

  // Keys and pointer events from inside the kit stop at the host, so typing a
  // comment or clicking the panel never reaches the app's own listeners.
  const stopped = ["keydown", "keyup", "keypress", "pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "contextmenu", "pointermove", "mousemove", "wheel", "input", "focusin", "focusout"];
  for (const type of stopped) host.addEventListener(type, (e) => e.stopPropagation());

  // ---- helpers -----------------------------------------------------------

  const isKit = (el) => el === host || (el && host.contains(el));
  const short = (s, n = 80) => { s = (s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
  const textOf = (el) => short(el.getAttribute("aria-label") || el.getAttribute("title") || el.innerText || el.textContent || el.getAttribute("placeholder") || "");
  const box = (r) => ({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
  const pageBox = (r) => ({ x: Math.round(r.x + scrollX), y: Math.round(r.y + scrollY), width: Math.round(r.width), height: Math.round(r.height) });

  const CONTROL = "button, a[href], input, select, textarea, summary, label, [role=button], [role=link], [role=tab], [role=menuitem], [role=option], [role=treeitem], [role=checkbox], [role=switch]";

  // The element under a point. Shapes inside an icon count as the icon, and
  // the icon of a control with no text counts as the control.
  function pick(x, y) {
    for (let el of document.elementsFromPoint(x, y)) {
      if (isKit(el) || el === document.documentElement || el === document.body) continue;
      while (el.ownerSVGElement) el = el.ownerSVGElement;
      const control = el.localName === "svg" && el.parentElement && el.parentElement.closest(CONTROL);
      if (control && !(control.innerText || "").trim()) return control;
      return el;
    }
    return null;
  }

  const controlOf = (el) => {
    const control = el.parentElement && el.parentElement.closest(CONTROL);
    return control && !isKit(control) ? { selector: cssPath(control), tag: control.localName, text: textOf(control) } : null;
  };

  // A class worth keeping in a selector: no utility noise or generated hashes.
  const goodClass = (c) => /^[a-zA-Z][\w-]*$/.test(c) && !/\d{3,}|^(hl|on|active|open|hover|focus)$/.test(c) && c.length < 40;

  function step(el) {
    let s = el.localName;
    const label = el.getAttribute("aria-label");
    const cls = [...el.classList].filter(goodClass).slice(0, 3);
    if (cls.length) s += cls.map((c) => "." + CSS.escape(c)).join("");
    if (label && label.length < 60) s += `[aria-label="${label.replace(/["\\]/g, "\\$&")}"]`;
    const parent = el.parentElement;
    if (parent) {
      const same = [...parent.children].filter((c) => c.localName === el.localName);
      if (same.length > 1 && [...parent.children].filter((c) => c.matches(s)).length > 1) s += `:nth-of-type(${same.indexOf(el) + 1})`;
    }
    return s;
  }

  // A selector for el that matches only el in the document, or, with scope,
  // the path from scope (exclusive) down to el.
  function cssPath(el, scope) {
    const parts = [];
    for (let node = el; node && node.nodeType === 1 && node !== scope; node = node.parentElement) {
      if (!scope && node.id && document.querySelectorAll("#" + CSS.escape(node.id)).length === 1) {
        parts.unshift("#" + CSS.escape(node.id));
        break;
      }
      parts.unshift(step(node));
      if (!scope) {
        const found = document.querySelectorAll(parts.join(" > "));
        if (found.length === 1 && found[0] === el) break;
      }
      if (node === document.body) break;
    }
    return parts.join(" > ");
  }

  function resolveTarget(m) {
    if (m.el && m.el.isConnected) return m.el;
    const el = typeof m.target === "string" ? document.querySelector(m.target) : null;
    if (!el) throw new Error(`mockup "${m.name}": target ${m.target} is not in the page`);
    m.el = el;
    return el;
  }

  // The mockup whose shown variant (or visible original) contains el.
  function mockupOf(el) {
    for (const m of mockups.values()) {
      if (m.clone && m.clone.contains(el)) return { m, variant: m.current, scope: m.clone };
      if (!m.current && m.el && m.el.contains(el)) return { m, variant: null, scope: m.el };
    }
    return null;
  }

  const shownState = () => Object.fromEntries([...mockups.values()].map((m) => [m.name, m.current || "original"]));

  // ---- mockups -----------------------------------------------------------

  function define(name, spec) {
    if (!name || !spec || !spec.target || !Array.isArray(spec.variants)) throw new Error("define(name, { target, variants: [...] })");
    if (mockups.has(name)) original(name);
    const el = typeof spec.target === "string" ? document.querySelector(spec.target) : spec.target;
    if (!el) throw new Error(`mockup "${name}": target ${spec.target} is not in the page`);
    const m = { name, target: typeof spec.target === "string" ? spec.target : cssPath(el), el, variants: spec.variants.map((v) => ({ ...v, id: String(v.id) })), note: spec.note || "", current: null, clone: null, style: undefined };
    mockups.set(name, m);
    if (!active) active = name;
    const again = shownStore[name];
    if (again && again !== "original" && m.variants.some((v) => v.id === again)) show(name, again);
    render();
    return name;
  }

  function get(name) {
    const m = mockups.get(name);
    if (!m) throw new Error(`no mockup named "${name}"`);
    return m;
  }

  function show(name, id) {
    const m = get(name);
    if (id == null || id === "original" || id === 0) return original(name);
    const v = m.variants.find((x) => x.id === String(id));
    if (!v) throw new Error(`mockup "${name}" has no variant "${id}"`);
    const el = resolveTarget(m);
    dropClone(m);
    if (m.style === undefined) m.style = el.getAttribute("style");
    const clone = el.cloneNode(true);
    if (m.style === null) clone.removeAttribute("style"); else clone.setAttribute("style", m.style);
    if (v.html != null) clone.innerHTML = v.html;
    if (typeof v.apply === "function") v.apply(clone);
    el.style.setProperty("display", "none", "important");
    el.after(clone);
    m.clone = clone;
    m.current = v.id;
    active = name;
    shownStore[name] = v.id;
    persist();
    render();
    return v.id;
  }

  function dropClone(m) {
    if (m.clone) m.clone.remove();
    m.clone = null;
  }

  function restore(m) {
    dropClone(m);
    if (m.style === undefined || !m.el) return;
    // Chromium writes a pending inline style change back as style="" when
    // the page is serialized, even after removeAttribute, unless it is read
    // first.
    m.el.getAttribute("style");
    if (m.style === null) m.el.removeAttribute("style"); else m.el.setAttribute("style", m.style);
    m.style = undefined;
  }

  function original(name) {
    const m = get(name);
    restore(m);
    m.current = null;
    active = name;
    shownStore[name] = "original";
    persist();
    render();
    return "original";
  }

  // ---- modes -------------------------------------------------------------

  function setMode(next) {
    if (editing) closeComment(false);
    mode = mode === next ? null : next;
    catcher.classList.toggle("on", !!mode);
    hoverBox.style.display = "none";
    live.setAttribute("d", "");
    for (const b of root.querySelectorAll(".tools button")) b.setAttribute("aria-pressed", String(b.dataset.mode === mode));
    hint.textContent = mode === "point" ? "Click an element to comment on it. Esc cancels."
      : mode === "circle" ? "Drag around an area to comment on it. Esc cancels." : "";
  }

  let drag = null;
  catcher.addEventListener("pointermove", (e) => {
    if (mode === "point" && !editing) {
      const el = pick(e.clientX, e.clientY);
      if (!el) { hoverBox.style.display = "none"; return; }
      const r = el.getBoundingClientRect();
      Object.assign(hoverBox.style, { display: "block", left: r.left - 2 + "px", top: r.top - 2 + "px", width: r.width + 4 + "px", height: r.height + 4 + "px" });
      hoverBox.firstChild.textContent = el.localName + (el.classList[0] ? "." + el.classList[0] : "");
    } else if (mode === "circle" && drag) {
      drag.points.push([e.clientX, e.clientY]);
      live.setAttribute("d", pathD(drag.points, false));
    }
  });
  catcher.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    if (editing || e.button !== 0) return;
    if (mode === "circle") {
      catcher.setPointerCapture(e.pointerId);
      drag = { points: [[e.clientX, e.clientY]] };
    }
  });
  catcher.addEventListener("pointerup", (e) => {
    e.preventDefault();
    if (editing || e.button !== 0) return;
    if (mode === "point") {
      const el = pick(e.clientX, e.clientY);
      if (el) startPointNote(el);
    } else if (mode === "circle" && drag) {
      const points = drag.points;
      drag = null;
      live.setAttribute("d", "");
      const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
      const r = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
      if (r.width < 8 && r.height < 8) return;
      startCircleNote(points, r);
    }
  });
  // Point and circle modes cover the page, so the wheel scrolls whatever
  // scrollable box is under the pointer.
  catcher.addEventListener("wheel", (e) => {
    e.preventDefault();
    for (let el = pick(e.clientX, e.clientY); el; el = el.parentElement) {
      const s = getComputedStyle(el);
      if ((el.scrollHeight > el.clientHeight && /auto|scroll/.test(s.overflowY)) || (el.scrollWidth > el.clientWidth && /auto|scroll/.test(s.overflowX))) {
        el.scrollBy(e.deltaX, e.deltaY);
        return;
      }
    }
    scrollBy(e.deltaX, e.deltaY);
  }, { passive: false });

  const onKeyCapture = (e) => {
    if (e.key !== "Escape" || !(mode || editing)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (editing) closeComment(false);
    else if (drag) { drag = null; live.setAttribute("d", ""); }
    else setMode(null);
  };
  window.addEventListener("keydown", onKeyCapture, true);

  function pathD(points, close) {
    return points.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ") + (close ? " Z" : "");
  }

  function inside(points, x, y) {
    let hit = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [xi, yi] = points[i], [xj, yj] = points[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
    }
    return hit;
  }

  // Elements whose centre is inside the drawn loop and that are not much
  // bigger than the loop's box: the topmost ones and their direct children.
  function elementsIn(points, r) {
    const found = [];
    const limit = r.width * r.height * 1.3;
    for (const el of document.body.querySelectorAll("*")) {
      if (isKit(el) || el.ownerSVGElement) continue;
      const b = el.getBoundingClientRect();
      if (!b.width || !b.height || b.width * b.height > limit) continue;
      if (!inside(points, b.x + b.width / 2, b.y + b.height / 2)) continue;
      if (getComputedStyle(el).visibility === "hidden") continue;
      found.push(el);
    }
    const top = found.filter((el) => !found.some((o) => o !== el && o.contains(el)));
    return found.filter((el) => top.includes(el) || top.includes(el.parentElement)).slice(0, 12);
  }

  // ---- notes -------------------------------------------------------------

  function base(el) {
    const owner = mockupOf(el);
    const m = owner ? owner.m : (active && mockups.get(active)) || null;
    return {
      mockup: owner ? owner.m.name : null,
      variant: owner ? owner.variant || "original" : null,
      variantLabel: owner && owner.variant ? owner.m.variants.find((v) => v.id === owner.variant).label || "" : "",
      within: owner && el !== owner.scope ? cssPath(el, owner.scope) : "",
      shown: shownState(),
      activeMockup: m ? m.name : null,
    };
  }

  function startPointNote(el) {
    const r = el.getBoundingClientRect();
    const draft = {
      kind: "point",
      ...base(el),
      selector: cssPath(el),
      element: { tag: el.localName, text: textOf(el) },
      control: controlOf(el),
      viewport: box(r),
      page: pageBox(r),
      anchor: { selector: cssPath(el), dx: 0, dy: 0 },
    };
    draft._el = el;
    hoverBox.style.display = "none";
    openComment(draft, null);
  }

  function startCircleNote(points, r) {
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    let anchor = pick(cx, cy) || document.body;
    while (anchor !== document.body) {
      const a = anchor.getBoundingClientRect();
      if (a.left <= r.x + 1 && a.top <= r.y + 1 && a.right >= r.x + r.width - 1 && a.bottom >= r.y + r.height - 1) break;
      anchor = anchor.parentElement || document.body;
    }
    const a = anchor.getBoundingClientRect();
    const els = elementsIn(points, r);
    const draft = {
      kind: "circle",
      ...base(els[0] || anchor),
      viewport: box(r),
      page: pageBox(r),
      elements: els.map((el) => ({ selector: cssPath(el), tag: el.localName, text: textOf(el) })),
      anchor: { selector: cssPath(anchor), dx: Math.round(r.x - a.x), dy: Math.round(r.y - a.y) },
      path: points.map((p) => [Math.round(p[0] - r.x), Math.round(p[1] - r.y)]),
    };
    draft._el = anchor;
    openComment(draft, null);
  }

  function openComment(draft, existing) {
    editing = { draft, existing, returnTo: root.activeElement };
    const n = existing ? notes.indexOf(existing) + 1 : notes.length + 1;
    commentLabel.textContent = `Note ${n}`;
    const d = existing || draft;
    commentMeta.textContent = describeNote(d);
    commentText.value = existing ? existing.comment : "";
    commentBox.classList.add("on");
    const r = existing ? anchorRect(existing) : d.viewport;
    placeComment(r || d.viewport);
    if (!existing) drawDraft(d);
    commentText.focus();
  }

  function placeComment(r) {
    const w = 260, h = commentBox.offsetHeight || 170, gap = 8;
    let top = r.y + r.height + gap;
    if (top + h > innerHeight - 8) top = Math.max(8, r.y - h - gap);
    const left = Math.min(Math.max(8, r.x), innerWidth - w - 8);
    commentBox.style.left = left + "px";
    commentBox.style.top = top + "px";
  }

  function closeComment(save) {
    if (!editing) return;
    const { draft, existing, returnTo } = editing;
    editing = null;
    commentBox.classList.remove("on");
    draftLayer.replaceChildren();
    if (save) {
      if (existing) {
        existing.comment = commentText.value.trim();
        existing.edited = new Date().toISOString();
      } else {
        const el = draft._el;
        delete draft._el;
        const note = { id: "n" + ++seq, ...draft, comment: commentText.value.trim(), at: new Date().toISOString() };
        refs.set(note.id, el);
        notes.push(note);
        hint.textContent = `Note ${notes.length} saved.`;
      }
      persist();
    }
    if (mode) setMode(null);
    render();
    if (returnTo && returnTo.isConnected && panel.contains(returnTo)) returnTo.focus();
    else refocus((returnTo && returnTo.dataset && returnTo.dataset.key) || "point");
  }

  $(".save").addEventListener("click", () => closeComment(true));
  $(".cancel").addEventListener("click", () => closeComment(false));
  commentText.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); closeComment(true); }
  });

  function describeNote(n) {
    const where = n.mockup ? `${n.mockup} / ${n.variant === "original" ? "Original" : n.variant}` : "page";
    if (n.kind === "point") return `${where}: ${n.element.tag}${n.element.text ? ` "${n.element.text}"` : ""}`;
    return `${where}: area ${n.viewport.width}×${n.viewport.height}, ${n.elements.length} element${n.elements.length === 1 ? "" : "s"}`;
  }

  // ---- drawing -----------------------------------------------------------

  const refs = new Map();
  const draftLayer = document.createElementNS(SVG, "g");
  drawn.after(draftLayer);

  function anchorRect(n) {
    let el = refs.get(n.id);
    if (!el || !el.isConnected) {
      el = null;
      try { el = document.querySelector(n.anchor.selector); } catch { /* bad selector */ }
      if (el) refs.set(n.id, el);
    }
    if (!el) return null;
    const a = el.getBoundingClientRect();
    if (!a.width && !a.height) return null;
    if (n.kind === "point") return { x: a.x, y: a.y, width: a.width, height: a.height };
    return { x: a.x + n.anchor.dx, y: a.y + n.anchor.dy, width: n.viewport.width, height: n.viewport.height };
  }

  const visible = (n) => {
    if (!n.mockup) return true;
    const m = mockups.get(n.mockup);
    return !!m && (m.current || "original") === n.variant;
  };

  function shape(n, r, g) {
    if (n.kind === "point") {
      const rect = document.createElementNS(SVG, "rect");
      for (const [k, v] of Object.entries({ x: r.x - 2, y: r.y - 2, width: r.width + 4, height: r.height + 4, rx: 3 })) rect.setAttribute(k, v);
      rect.setAttribute("class", "pointed");
      g.append(rect);
      return;
    }
    const outline = document.createElementNS(SVG, "rect");
    for (const [k, v] of Object.entries({ x: r.x, y: r.y, width: r.width, height: r.height })) outline.setAttribute(k, v);
    outline.setAttribute("class", "box");
    const stroke = document.createElementNS(SVG, "path");
    stroke.setAttribute("class", "stroke");
    stroke.setAttribute("d", pathD(n.path.map((p) => [p[0] + r.x, p[1] + r.y]), true));
    g.append(outline, stroke);
  }

  function drawDraft(d) {
    draftLayer.replaceChildren();
    shape(d, d.viewport, draftLayer);
  }

  // Marker buttons are kept per note and only moved, so a click is not lost
  // to a redraw.
  const markerFor = new Map();
  function place() {
    drawn.replaceChildren();
    const placed = new Set();
    notes.forEach((n, i) => {
      if (!visible(n)) return;
      const r = anchorRect(n);
      if (!r) return;
      shape(n, r, drawn);
      let b = markerFor.get(n.id);
      if (!b) {
        b = document.createElement("button");
        b.type = "button";
        b.className = "marker";
        b.tabIndex = -1;
        b.addEventListener("click", () => openComment(null, n));
        markerFor.set(n.id, b);
        markers.append(b);
      }
      b.textContent = String(i + 1);
      b.setAttribute("aria-label", `Note ${i + 1}: ${n.comment || "no comment"}`);
      b.style.left = r.x + r.width + "px";
      b.style.top = r.y + "px";
      placed.add(n.id);
    });
    for (const [id, b] of markerFor) {
      if (!placed.has(id)) { b.remove(); markerFor.delete(id); }
    }
  }

  let queued = false;
  const schedule = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; place(); });
  };
  window.addEventListener("scroll", schedule, true);
  window.addEventListener("resize", schedule);
  const timer = setInterval(schedule, 1000);

  // ---- panel -------------------------------------------------------------

  // Puts focus back on the rebuilt control with the same data-key, or on
  // Point if that control is gone.
  function refocus(key) {
    if (!key) return;
    const again = [...root.querySelectorAll("[data-key]")].find((el) => el.dataset.key === key);
    (again || $(".tools button")).focus();
  }

  function render() {
    const focused = root.activeElement && panel.contains(root.activeElement) ? root.activeElement.dataset.key : null;
    const holder = $(".mockups");
    holder.replaceChildren();
    for (const m of mockups.values()) {
      const wrap = document.createElement("div");
      wrap.className = "mockup";
      wrap.dataset.name = m.name;
      const name = document.createElement("div");
      name.className = "name";
      name.id = "mk-m-" + [...mockups.keys()].indexOf(m.name);
      name.textContent = m.name;
      wrap.append(name);
      if (m.note) {
        const p = document.createElement("p");
        p.className = "desc";
        p.textContent = m.note;
        wrap.append(p);
      }
      const seg = document.createElement("div");
      seg.className = "seg";
      seg.setAttribute("role", "group");
      seg.setAttribute("aria-labelledby", name.id);
      const options = [{ id: null, label: "The page as it is" }, ...m.variants];
      options.forEach((v, i) => {
        const b = document.createElement("button");
        b.type = "button";
        b.dataset.key = `v ${m.name} ${v.id ?? ""}`;
        b.textContent = v.id ?? "Original";
        b.title = `${v.label || ""} (key ${i})`.trim();
        b.setAttribute("aria-pressed", String((m.current || null) === v.id));
        b.addEventListener("click", () => (v.id ? show(m.name, v.id) : original(m.name)));
        seg.append(b);
      });
      wrap.append(seg);
      const label = document.createElement("div");
      label.className = "vlabel";
      const cur = m.variants.find((v) => v.id === m.current);
      label.textContent = cur ? `${cur.id}: ${cur.label || ""}` : "Original";
      wrap.append(label);
      holder.append(wrap);
    }
    list.replaceChildren();
    if (!notes.length) {
      const li = document.createElement("li");
      li.className = "empty";
      li.textContent = "No notes yet.";
      list.append(li);
    }
    notes.forEach((n, i) => {
      const li = document.createElement("li");
      if (!visible(n)) li.className = "off";
      const num = document.createElement("span");
      num.className = "num";
      num.textContent = String(i + 1);
      num.setAttribute("aria-hidden", "true");
      const txt = document.createElement("div");
      txt.className = "txt";
      const meta = document.createElement("span");
      meta.className = "meta";
      meta.textContent = `${i + 1}. ${describeNote(n)}${visible(n) ? "" : " (not shown)"}`;
      const c = document.createElement("span");
      c.textContent = n.comment || "No comment";
      txt.append(meta, c);
      const edit = document.createElement("button");
      edit.type = "button";
      edit.textContent = "Edit";
      edit.dataset.key = "e " + n.id;
      edit.setAttribute("aria-label", `Edit note ${i + 1}`);
      edit.addEventListener("click", () => openComment(null, n));
      const del = document.createElement("button");
      del.type = "button";
      del.textContent = "Delete";
      del.dataset.key = "d " + n.id;
      del.setAttribute("aria-label", `Delete note ${i + 1}`);
      del.addEventListener("click", () => {
        notes.splice(notes.indexOf(n), 1);
        refs.delete(n.id);
        persist();
        hint.textContent = `Note ${i + 1} deleted.`;
        render();
      });
      li.append(num, txt, edit, del);
      list.append(li);
    });
    refocus(focused);
    schedule();
  }

  for (const b of root.querySelectorAll(".tools button")) b.addEventListener("click", () => setMode(b.dataset.mode));

  // 1-9 show a variant of the focused (or last used) mockup, 0 the original.
  panel.addEventListener("keydown", (e) => {
    if (e.target.closest && e.target.closest("textarea, input")) return;
    if (e.ctrlKey || e.metaKey || e.altKey || !/^[0-9]$/.test(e.key)) return;
    const wrap = e.target.closest && e.target.closest(".mockup");
    const name = wrap ? wrap.dataset.name : active || [...mockups.keys()][0];
    const m = name && mockups.get(name);
    if (!m) return;
    const i = Number(e.key);
    if (i === 0) original(m.name);
    else if (m.variants[i - 1]) show(m.name, m.variants[i - 1].id);
    else return;
    e.preventDefault();
    refocus(`v ${m.name} ${i ? m.variants[i - 1].id : ""}`);
  });

  const collapse = $(".collapse");
  function setCollapsed(on) {
    panelStore.collapsed = on;
    panel.classList.toggle("collapsed", on);
    collapse.setAttribute("aria-expanded", String(!on));
    collapse.setAttribute("aria-label", on ? "Expand panel" : "Collapse panel");
    collapse.innerHTML = on ? "&#43;" : "&#8211;";
    persist();
  }
  collapse.addEventListener("click", () => setCollapsed(!panelStore.collapsed));

  function movePanel(x, y) {
    const w = panel.offsetWidth, h = panel.offsetHeight;
    x = Math.min(Math.max(0, x), innerWidth - Math.min(w, 60));
    y = Math.min(Math.max(0, y), innerHeight - 36);
    Object.assign(panel.style, { left: x + "px", top: y + "px", right: "auto", bottom: "auto" });
    panelStore.x = x;
    panelStore.y = y;
  }
  const head = $(".head");
  let grab = null;
  head.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button") || e.button !== 0) return;
    const r = panel.getBoundingClientRect();
    grab = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    head.setPointerCapture(e.pointerId);
  });
  head.addEventListener("pointermove", (e) => { if (grab) movePanel(e.clientX - grab.dx, e.clientY - grab.dy); });
  head.addEventListener("pointerup", () => { if (grab) { grab = null; persist(); } });

  $(".copy").addEventListener("click", async () => {
    const md = notesMarkdown();
    let ok = false;
    try { await navigator.clipboard.writeText(md); ok = true; } catch {
      const t = document.createElement("textarea");
      t.value = md;
      root.append(t);
      t.select();
      try { ok = document.execCommand("copy"); } catch { /* ignore */ }
      t.remove();
    }
    hint.textContent = ok ? `Copied ${notes.length} note${notes.length === 1 ? "" : "s"}.` : "Copy failed: read them with mockupKit.notesMarkdown().";
  });

  const doneBtn = $(".done");
  doneBtn.addEventListener("click", () => {
    api.done = true;
    doneBtn.textContent = "Marked done";
    hint.textContent = "Marked done. You can keep adding notes.";
    window.dispatchEvent(new CustomEvent("mockupkit:done"));
  });

  // ---- output ------------------------------------------------------------

  function exportNote(n, i) {
    const { anchor, ...rest } = n;
    return { number: i + 1, ...rest, anchor };
  }

  function notesJson() {
    return JSON.stringify({ url: location.href, title: document.title, done: api.done, shown: shownState(), notes: notes.map(exportNote) }, null, 2);
  }

  function notesMarkdown() {
    const lines = [`Mockup notes for ${document.title || location.href}`, ""];
    if (!notes.length) lines.push("No notes.");
    notes.forEach((n, i) => {
      const where = n.mockup ? `${n.mockup}, ${n.variant === "original" ? "original" : `variant ${n.variant}${n.variantLabel ? ` (${n.variantLabel})` : ""}`}` : "page";
      if (n.kind === "point") {
        lines.push(`${i + 1}. [${where}] ${n.element.tag}${n.element.text ? ` "${n.element.text}"` : ""}`);
        lines.push(`   selector: ${n.selector}${n.within ? `  (in mockup: ${n.within})` : ""}`);
      } else {
        const v = n.viewport;
        lines.push(`${i + 1}. [${where}] circled area ${v.width}x${v.height} at ${v.x},${v.y} (page ${n.page.x},${n.page.y})`);
        for (const el of n.elements) lines.push(`   - ${el.tag}${el.text ? ` "${el.text}"` : ""}: ${el.selector}`);
      }
      lines.push(`   comment: ${n.comment || "(none)"}`);
    });
    return lines.join("\n");
  }

  function clear(options = {}) {
    if (editing) closeComment(false);
    for (const m of mockups.values()) restore(m);
    mockups.clear();
    window.removeEventListener("keydown", onKeyCapture, true);
    window.removeEventListener("scroll", schedule, true);
    window.removeEventListener("resize", schedule);
    clearInterval(timer);
    host.remove();
    if (!options.keepNotes) { try { localStorage.removeItem(STORE); } catch { /* ignore */ } }
    if (window.mockupKit === api) delete window.mockupKit;
    return "mockup kit removed";
  }

  const api = {
    kit: "mockup-kit",
    done: false,
    define,
    show,
    original,
    clear,
    notes: notesJson,
    notesMarkdown,
    open() { setCollapsed(false); },
  };

  document.documentElement.append(host);
  if (panelStore.x != null) movePanel(panelStore.x, panelStore.y);
  setCollapsed(!!panelStore.collapsed);
  render();
  window.mockupKit = api;
  return "mockup kit loaded";
})();

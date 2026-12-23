// @vitest-environment jsdom
import { it, expect } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { workspace } from "../src/screens/workspace";
import { leaves } from "../src/layout";
import { begin } from "../src/dnd";

const pointer = (type, x, y) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
// jsdom has no pointer capture; the divider asks for it on resize.
HTMLElement.prototype.setPointerCapture ??= () => {};
HTMLElement.prototype.releasePointerCapture ??= () => {};
const nav = { page() {}, newPage() {}, task() {}, routine() {} };
const pages = [{ id: "p1", title: "Trip", body: "# Plan", links: [], tags: [], updated_at: "2026-11-01T00:00:00Z" }];
let seed = 7;
const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const pick = (arr) => arr[rand(arr.length)];

// The tree and what is drawn from it must agree after every operation.
function check(ws, log) {
  const walk = (n) => {
    if (n.type === "split") {
      expect(n.children.length, log).toBeGreaterThan(1);
      expect(n.sizes.length, log).toBe(n.children.length);
      expect(n.sizes.reduce((a, b) => a + b, 0), log).toBeCloseTo(1);
      n.children.forEach(walk);
    } else if (n.type === "leaf") expect(n.widgets.length, log).toBeGreaterThan(0);
  };
  walk(ws.layout.root);
  expect(ws.el.children.length, log).toBe(1);
  expect(ws.el.querySelectorAll(".main").length, log).toBe(1);
  expect(ws.el.querySelectorAll(".tabs").length, log).toBe(1);
  expect(ws.el.querySelectorAll(".leaf").length, log).toBe(leaves(ws.layout).length);
  for (const leaf of ws.el.querySelectorAll(".leaf")) expect(leaf.querySelector(".leaf-head, .tabs"), log).toBeTruthy();
  const gaps = (n) => (n.type === "split" ? n.children.length - 1 + n.children.reduce((a, c) => a + gaps(c), 0) : 0);
  expect(ws.el.querySelectorAll(".divider").length, log).toBe(gaps(ws.layout.root));
  for (const el of ws.el.querySelectorAll(".leaf, .divider")) {
    for (const k of ["--x", "--y", "--w", "--h"]) expect(el.style.getPropertyValue(k), log).toMatch(/^calc\(-?[\d.]+% \+ -?[\d.]+ \* var\(--split-gap\)\)$/);
  }
  expect(document.documentElement.classList.contains("layout-drag"), log).toBe(false);
  expect(document.querySelector(".drag-ghost"), log).toBeNull();
}

it("keeps the drawn tree consistent through random drags, drops, resizes and removals", async () => {
  const server = fakeServer({ tasks: [], pages, preferences: {} });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const ws = workspace(store, nav, { onTabChange() {} });
  document.body.append(ws.el, ws.widgetPicker);
  ws.setRoute("today");
  const q = (s) => [...ws.el.querySelectorAll(s)];
  const picker = ws.widgetPicker;
  const tray = () => { if (picker.querySelector(".tray").hidden) picker.querySelector("button").click(); return [...picker.querySelectorAll(".widget-tile")]; };
  const targets = () => q(".leaf-body, .wtabs, .tab-list").map((el) => { el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 }); return el; });
  const dropOn = (from, to) => {
    const x = rand(100);
    const y = rand(100);
    if (from instanceof Element) { from.dispatchEvent(pointer("pointerdown", 0, 0)); window.dispatchEvent(pointer("pointermove", 20, 20)); } else begin(from);
    to.dispatchEvent(pointer("pointermove", x, y));
    window.dispatchEvent(pointer("pointerup", x, y));
    return `${to.className} at ${x},${y}`;
  };
  const log = [];
  for (let i = 0; i < 300; i++) {
    const op = rand(9);
    let step = "";
    if (op === 0) { const c = pick(tray().filter((c) => ["Table of contents", "Links", "Tags", "Counts", "Recent notes", "Calendar"].includes(c.textContent))); step = `chip ${c.textContent}`; c.click(); }
    else if (op === 1 && q('[aria-label="Close pane"]').length) { step = "close pane"; pick(q('[aria-label="Close pane"]')).click(); }
    else if (op === 2 && q(".divider").length) { step = "resize"; const d = pick(q(".divider")); d.dispatchEvent(pointer("pointerdown", 50, 50)); d.dispatchEvent(pointer("pointermove", 50 + rand(60) - 30, 50 + rand(60) - 30)); d.dispatchEvent(pointer("pointerup", 50, 50)); }
    else if ((op === 3 || op === 4) && q(".wtab").length) step = "widget to " + dropOn(pick(q(".wtab")), pick(targets()));
    else if (op === 5) step = "page to " + dropOn({ type: "page", page_id: "p1" }, pick(targets()));
    else if (op === 6) step = "tab to " + dropOn(pick(q(".tab")), pick(targets()));
    else if (op === 7) { step = "open tab"; ws.openTab(pick(["page/p1", "tasks/list", "inbox"])); ws.setRoute(ws.activeTab.route); }
    else { step = "close tab"; pick(q('.tab-list button[aria-label^="Close "]')).click(); ws.setRoute(ws.activeTab.route); }
    if (!picker.querySelector(".tray").hidden) picker.querySelector("button").click();
    await new Promise((r) => setTimeout(r, 0));
    log.push(step);
    check(ws, log.slice(-8).join(" > "));
  }
  ws.el.remove();
}, 60000);

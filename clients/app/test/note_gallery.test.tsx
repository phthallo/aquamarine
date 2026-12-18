// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { pagesScreen } from "../src/screens/pages";
import { saveEink } from "../src/eink";
import type { Nav, Screen } from "../src/screens/shell";

const nav = { page: vi.fn(), newPage: vi.fn(), daily: vi.fn(), openTab: vi.fn() } as unknown as Nav;
const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const edited = (minute: number) => new Date(Date.UTC(2026, 10, 1, 10, minute)).toISOString();

let open: Screen | null = null;
afterEach(() => {
  open?.dispose?.();
  open = null;
  saveEink(false);
  localStorage.removeItem("aquamarine.notes-view");
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

async function mount(pages: object[], route = "pages") {
  // The gallery loads on demand; loaded first, it draws with the screen.
  await import("../src/screens/note_gallery");
  const server = fakeServer({ pages });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  open = pagesScreen(store, nav, route.split("/")[1]);
  document.body.append(open.el);
  await wait();
  return { el: open.el, screen: open };
}

const button = (root: Element, name: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
const cardTitles = (root: Element) => [...root.querySelectorAll(".note-card .note-card-title")].map((t) => t.textContent);

describe("the Notes gallery", () => {
  it("shows cards on an e-ink display and the tree elsewhere, and keeps the view picked on this device", async () => {
    const notes = [{ id: "n1", kind: "page", title: "Plan", updated_at: edited(1) }];
    const plain = await mount(notes);
    expect([button(plain.el, "Gallery view").getAttribute("aria-pressed"), button(plain.el, "List view").getAttribute("aria-pressed")]).toEqual(["false", "true"]);
    expect(plain.el.querySelector(".page-tree")).not.toBeNull();
    expect(button(plain.el, "Gallery view").title).toBe("Gallery view");
    open!.dispose!();

    saveEink(true);
    const eink = await mount(notes);
    expect(eink.el.querySelector(".page-tree")).toBeNull();
    expect(cardTitles(eink.el)).toEqual(["Plan"]);
    button(eink.el, "List view").click();
    await wait(0);
    expect(eink.el.querySelector(".page-tree")).not.toBeNull();
    open!.dispose!();

    const again = await mount(notes);
    expect(button(again.el, "List view").getAttribute("aria-pressed")).toBe("true");
    expect(localStorage.getItem("aquamarine.notes-view")).toBe("list");
  });

  it("shows each note's start as plain text, newest first, with Encrypted for a locked note and Empty for a blank one", async () => {
    localStorage.setItem("aquamarine.notes-view", "gallery");
    const { el } = await mount([
      { id: "old", kind: "page", title: "Old", body: "", updated_at: edited(1) },
      { id: "plan", kind: "page", title: "Plan", body: "---\ntags: [home]\n---\n# Kitchen\n\n- [ ] **Call** the [[Plumber|plumber]]\n```\ncode()\n```\nThen tiles", updated_at: edited(3) },
      { id: "safe", kind: "page", title: "Safe", locked: true, updated_at: edited(2) }
    ]);
    await vi.waitFor(() => expect(el.querySelector(".note-card[data-id=plan] .note-card-text")?.textContent).toBe("Kitchen\nCall the plumber\nThen tiles"));
    expect(cardTitles(el)).toEqual(["Plan", "Safe", "Old"]);
    expect(el.querySelector(".note-card[data-id=safe]")!.textContent).toContain("Encrypted");
    await vi.waitFor(() => expect(el.querySelector(".note-card[data-id=old] .note-card-empty")?.textContent).toBe("Empty"));
    expect(el.querySelector<HTMLAnchorElement>(".note-card[data-id=plan]")!.getAttribute("href")).toBe("#/page/plan");
  });

  it("opens a folder at pages/<id> with a trail back to Notes, and shows a section's notes at its level under its name", async () => {
    localStorage.setItem("aquamarine.notes-view", "gallery");
    const { el, screen } = await mount([
      { id: "s1", kind: "section", title: "Work", parent_id: null, updated_at: edited(0) },
      { id: "f1", kind: "folder", title: "Specs", parent_id: null, updated_at: edited(0) },
      { id: "api", kind: "page", title: "API", parent_id: "f1", updated_at: edited(1) },
      { id: "memo", kind: "page", title: "Memo", parent_id: "s1", updated_at: edited(2) },
      { id: "loose", kind: "page", title: "Loose", parent_id: null, updated_at: edited(3) }
    ]);
    const folder = el.querySelector<HTMLAnchorElement>(".note-folder")!;
    expect([folder.querySelector(".note-folder-name")!.textContent, folder.getAttribute("href")]).toEqual(["Specs", "#/pages/f1"]);
    expect(cardTitles(el)).toEqual(["Loose", "Memo"]);
    expect(el.querySelector(".note-card[data-id=memo] .note-card-meta")!.textContent).toContain("Work");

    expect(screen.show!("pages/f1")).toBe(true);
    await wait(0);
    expect(el.querySelector("h1")!.textContent).toBe("Specs");
    expect(el.querySelector(".note-crumbs")!.textContent).toBe("Notes›Specs");
    expect(cardTitles(el)).toEqual(["API"]);
    screen.show!("pages");
    await wait(0);
    expect(cardTitles(el)).toEqual(["Loose", "Memo"]);
  });

  it("pages the cards on e-ink, by the bar or PageUp and PageDown, and keeps the first card of the page shown when the tablet turns", async () => {
    saveEink(true);
    const resized: (() => void)[] = [];
    vi.stubGlobal("ResizeObserver", class { constructor(fn: () => void) { resized.push(fn); } observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal("innerHeight", 2000);
    const notes = Array.from({ length: 40 }, (_, i) => ({ id: `n${i}`, kind: "page", title: `Note ${i}`, updated_at: edited(59 - i) }));
    const { el } = await mount(notes);
    const gallery = el.querySelector<HTMLElement>(".note-gallery")!;
    // The pane as a Supernote Nomad shows it at a device pixel ratio of 2.
    const turnTo = (width: number, height: number) => {
      Object.defineProperty(gallery, "clientWidth", { configurable: true, value: width });
      Object.defineProperty(gallery.parentElement!, "clientHeight", { configurable: true, value: height });
      for (const fn of resized) fn();
    };
    turnTo(670, 840);
    await wait(0);
    const count = () => el.querySelector(".page-bar-count")!.textContent;
    expect([count(), cardTitles(el).length]).toEqual(["Page 1 of 5", 8]);

    [...el.querySelectorAll<HTMLButtonElement>(".page-bar button")].find((b) => b.textContent === "Next")!.click();
    el.querySelector<HTMLElement>(".note-card")!.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true }));
    await wait(0);
    expect([count(), cardTitles(el)[0]]).toEqual(["Page 3 of 5", "Note 16"]);

    turnTo(840, 600);
    await wait(0);
    expect(count()).toBe("Page 3 of 7");
    expect(cardTitles(el)).toContain("Note 16");

    turnTo(670, 840);
    await wait(0);
    expect([count(), cardTitles(el)[0]]).toEqual(["Page 3 of 5", "Note 16"]);
  });

  it("stretches the cards under the folders to the foot of the first page", async () => {
    saveEink(true);
    const resized: (() => void)[] = [];
    vi.stubGlobal("ResizeObserver", class { constructor(fn: () => void) { resized.push(fn); } observe() {} unobserve() {} disconnect() {} });
    const notes = Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, kind: "page", title: `Note ${i}`, updated_at: edited(59 - i) }));
    const folders = ["Daily", "Other", "Projects", "System", "Writing"].map((title) => ({ id: title, kind: "folder", title, parent_id: null, updated_at: edited(0) }));
    const { el } = await mount([...folders, ...notes]);
    const gallery = await vi.waitFor(() => el.querySelector<HTMLElement>(".note-gallery") ?? Promise.reject(new Error("no gallery")));
    // The Notes screen on a Supernote Nomad held upright, with Rounded panels.
    Object.defineProperty(gallery, "clientWidth", { configurable: true, value: 669 });
    Object.defineProperty(gallery.parentElement!, "clientHeight", { configurable: true, value: 731 });
    for (const fn of resized) fn();
    await wait(0);
    const rowHeight = () => parseFloat(el.querySelector<HTMLElement>(".note-cards")!.style.gridAutoRows);
    // 731 less the 88px page bar leaves 643: two rows of three folders take
    // 168 of it, two rows of cards and the gap between them the rest.
    expect(cardTitles(el)).toHaveLength(4);
    const left = 643 - 168 - (2 * rowHeight() + 16);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(left).toBeLessThan(2);

    [...el.querySelectorAll<HTMLButtonElement>(".page-bar button")].find((b) => b.textContent === "Next")!.click();
    await wait(0);
    expect(cardTitles(el)).toHaveLength(6);
    expect(643 - (3 * rowHeight() + 32)).toBeLessThan(3);
  });

  it("fills the first page once the heading above it settles, though only the heading changed size", async () => {
    saveEink(true);
    const observers: { fn: () => void; targets: Element[] }[] = [];
    vi.stubGlobal("ResizeObserver", class {
      entry: { fn: () => void; targets: Element[] };
      constructor(fn: () => void) { this.entry = { fn, targets: [] }; observers.push(this.entry); }
      observe(target: Element) { this.entry.targets.push(target); }
      unobserve() {}
      disconnect() { this.entry.targets = []; }
    });
    const notes = Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, kind: "page", title: `Note ${i}`, updated_at: edited(59 - i) }));
    const folders = ["Daily", "Projects"].map((title) => ({ id: title, kind: "folder", title, parent_id: null, updated_at: edited(0) }));
    const { el } = await mount([...folders, ...notes]);
    const gallery = await vi.waitFor(() => el.querySelector<HTMLElement>(".note-gallery") ?? Promise.reject(new Error("no gallery")));
    const header = el.querySelector<HTMLElement>(".notes-head")!;
    Object.defineProperty(gallery, "clientWidth", { configurable: true, value: 670 });
    Object.defineProperty(gallery.parentElement!, "clientHeight", { configurable: true, value: 840 });
    // While the screen slides in, the heading pushes the gallery to the bottom of the pane.
    let top = 830;
    gallery.getBoundingClientRect = () => ({ top } as DOMRect);
    const resize = (target: Element) => { for (const o of observers) if (o.targets.includes(target)) o.fn(); };
    resize(gallery);
    await wait(0);
    expect([el.querySelectorAll(".note-folder").length, cardTitles(el)]).toEqual([2, []]);

    top = 80;
    resize(header);
    await wait(0);
    expect(cardTitles(el).length).toBeGreaterThan(0);
  });
});

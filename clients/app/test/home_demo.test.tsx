// @vitest-environment jsdom
// The home page shows a hand-written copy of the app (app_hero.html). These
// tests fail when the real sidebar or a screen's toolbar changes and the copy
// still shows the old one.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { NAV, type Nav, type Screen } from "../src/screens/shell";
import { todayScreen } from "../src/screens/today";
import { calendarScreen } from "../src/screens/calendar";
import { viewsScreen } from "../src/screens/views";
import { pagesScreen } from "../src/screens/pages";
import { AppPreview, SAMPLE_DAY } from "../src/ui/app_preview";

const demo = new DOMParser().parseFromString(
  readFileSync(resolve(fileURLToPath(import.meta.url), "../../../../crates/aquamarine-server/src/routes/home/app_hero.html"), "utf8"),
  "text/html"
);
// Sidebar items the demo shows from extensions, which NAV does not list.
const EXTENSION_ITEMS = ["People"];

const text = (el: Element) => el.textContent!.replace(/\s+/g, " ").trim();
const appLabels = (root: Element) =>
  [...root.querySelector("header")!.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? text(b));
// A demo toolbar item is a styled button span, a segment, or anything with
// data-label (icon-only items, and items whose app label differs from the
// visible text).
const demoLabels = (root: Element) =>
  [...root.querySelectorAll("[data-toolbar]")].flatMap((bar) =>
    [...bar.querySelectorAll<HTMLElement>("[data-label], .home-gbtn, .home-abtn, .home-seg > span")].map((el) => el.dataset.label ?? text(el))
  );

let store: Store;
const nav = new Proxy({}, { get: () => () => {} }) as unknown as Nav;
beforeAll(async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const server = fakeServer({});
  store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
});
afterAll(() => vi.unstubAllGlobals());

describe("home page app demo", () => {
  it("lists the app's sidebar items in order", () => {
    // The narrow layout has no note tree, so it alone keeps a Notes tab.
    const items = [...demo.querySelectorAll(".home-side-nav [role=tab]:not(.home-narrow)")].map(text).filter((t) => !EXTENSION_ITEMS.includes(t));
    expect(items).toEqual(NAV.map(([, label]) => label));
  });

  it.each([
    ["Calendar", "#home-v-cal", calendarScreen],
    ["Lists", "#home-v-lists", (s: Store, n: Nav) => viewsScreen(s, n)],
    ["Notes", "#home-v-notes [data-doc=index]", pagesScreen]
  ] as [string, string, (s: Store, n: Nav) => Screen][])("shows the %s toolbar's buttons in order", async (_name, selector, make) => {
    const screen = make(store, nav);
    document.body.append(screen.el);
    await new Promise((r) => setTimeout(r, 20));
    try {
      expect(demoLabels(demo.querySelector(selector)!)).toEqual(appLabels(screen.el));
    } finally {
      screen.dispose?.();
      screen.el.remove();
    }
  });

  // The demo's Today view is AppPreview, drawn by the site script.
  it("draws the Today toolbar's buttons in order", async () => {
    const screen = todayScreen(store, nav);
    document.body.append(screen.el);
    const preview = document.createElement("div");
    const dispose = render(() => <AppPreview day={SAMPLE_DAY} bare />, preview);
    await new Promise((r) => setTimeout(r, 20));
    try {
      expect(appLabels(preview)).toEqual(appLabels(screen.el));
    } finally {
      dispose();
      screen.dispose?.();
      screen.el.remove();
    }
  });
});

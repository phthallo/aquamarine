// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { Store } from "../src/store.js";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { workspace } from "../src/screens/workspace.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const nav = { page() {}, newPage() {}, task() {}, routine() {} };
const pages = [
  { id: "p1", title: "Trip", body: "# Plan\n\nSee [[Packing]]\n\n## Days", links: ["Packing"], tags: [], updated_at: "2026-11-01T00:00:00Z" },
  { id: "p2", title: "Packing", body: "Back to [[Trip]]", links: ["Trip"], tags: [], updated_at: "2026-11-02T00:00:00Z" }
];
const tasks = [{ id: "t1", title: "Pack", status: "inbox", position: 1, tags: ["trip"] }];

async function setup(layout) {
  const server = fakeServer({ tasks, pages, preferences: layout ? { layout } : {} });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  let changes = 0;
  const ws = workspace(store, nav, { onTabChange: () => { changes++; } });
  return { store, ws, tabChanges: () => changes };
}

describe("workspace", () => {
  it("docks widgets on each side and follows the open note", async () => {
    const { ws } = await setup({
      panes: { left: { widgets: [{ kind: "toc" }] }, right: { widgets: [{ kind: "links" }] }, top: { widgets: [{ kind: "counts" }] }, bottom: { widgets: [{ kind: "recent" }] } }
    });
    expect([...ws.el.querySelectorAll(".pane:not([hidden])")].map((p) => p.className)).toEqual(["pane left", "pane top", "pane bottom", "pane right"]);
    expect(ws.el.style.gridTemplateColumns).toBe("260px auto minmax(0, 1fr) auto 260px");
    expect(ws.el.querySelector(".pane.left .empty").textContent).toMatch(/Open a note/);
    ws.setRoute("page/p1");
    await wait(20);
    expect([...ws.el.querySelectorAll(".pane.left .toc a")].map((a) => a.textContent)).toEqual(["Plan", "Days"]);
    expect([...ws.el.querySelectorAll(".pane.right a")].map((a) => a.textContent)).toEqual(["Packing", "Packing"]);
    expect(ws.el.querySelector(".pane.bottom .recent span").textContent).toBe("Packing");
  });

  it("keeps the layout as a preference when a widget moves or a pane resizes", async () => {
    const { store, ws } = await setup({ panes: { left: { widgets: [{ kind: "tags" }], size: 300 } } });
    expect(ws.el.style.gridTemplateColumns).toBe("300px auto minmax(0, 1fr)");
    ws.el.querySelector(".widget [aria-label=Remove]").click();
    expect(ws.el.querySelector(".pane.left").hidden).toBe(true);
    expect(ws.el.style.gridTemplateColumns).toBe("minmax(0, 1fr)");
    await wait(450);
    expect(store.preferences.layout.panes.left.widgets).toEqual([]);
    expect(store.preferences.layout.panes.left.size).toBe(300);
  });

  it("opens, switches and closes tabs, reporting each change", async () => {
    const { store, ws, tabChanges } = await setup();
    ws.setRoute("today");
    ws.openTab("tasks/list", { filter: { tag: "trip" } });
    expect(ws.activeTab).toEqual({ route: "tasks/list", filter: { tag: "trip" } });
    expect([...ws.el.querySelectorAll(".tab .label")].map((t) => t.textContent)).toEqual(["Today", "#trip"]);
    expect(tabChanges()).toBe(1);
    ws.setRoute("tasks/list");
    expect(ws.activeTab.filter).toEqual({ tag: "trip" });
    ws.el.querySelector(".tab").click();
    expect(ws.activeTab.route).toBe("today");
    expect(tabChanges()).toBe(2);
    ws.closeActive();
    expect(ws.layout.tabs.map((t) => t.route)).toEqual(["tasks/list"]);
    await wait(450);
    expect(store.preferences.layout.tabs).toEqual([{ route: "tasks/list", filter: { tag: "trip" } }]);
  });
});

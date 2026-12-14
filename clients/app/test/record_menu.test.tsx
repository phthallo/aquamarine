// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { Shell } from "../src/screens/shell";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rightClick = (el: Element) => {
  const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 });
  el.dispatchEvent(e);
  return e;
};
const items = () => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].map((i) => i.textContent);
const pick = (text: string) => {
  const item = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === text)!;
  item.focus();
  item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  item.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true, cancelable: true }));
};

async function shell(hash: string) {
  const server = fakeServer({
    tasks: [{ id: "a", title: "Water the plants", status: "inbox", position: 1, tags: [] }],
    pages: [{ id: "n1", title: "Plans", body: "", kind: "page", parent_id: null, tags: [] }]
  });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  location.hash = hash;
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Shell store={store} />, root);
  await wait(30);
  return { server, store, root, dispose };
}

describe("right-clicking in the shell", () => {
  it("opens a task's actions on its row, and Mark done completes it", async () => {
    const { server, store, root, dispose } = await shell("#/tasks/list");
    const row = root.querySelector<HTMLElement>('[data-ref="task:a"]')!;
    expect(rightClick(row).defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(items()).toContain("Mark done"));
    expect(items()).toContain("Delete");
    pick("Mark done");
    await vi.waitFor(() => expect(store.tasks.get("a")?.status).toBe("done"));
    await store.flush();
    expect(server.state.tasks.find((t: { id: string }) => t.id === "a").status).toBe("done");
    dispose();
  });

  it("leaves a page tree row's own menu as the only one", async () => {
    const { root, dispose } = await shell("#/pages");
    const row = [...root.querySelectorAll<HTMLElement>(".tree-row")].find((r) => r.textContent?.includes("Plans"))!;
    rightClick(row);
    await vi.waitFor(() => expect(items().some((t) => t?.startsWith("Rename"))).toBe(true));
    expect(document.querySelectorAll("[role=menu]")).toHaveLength(1);
    dispose();
  });

  it.each([
    ["a text field", () => { const el = document.createElement("input"); el.dataset.ref = "task:a"; return el; }],
    ["a link to another site", () => { const el = document.createElement("a"); el.href = "https://example.com"; el.dataset.date = "2026-12-14"; return el; }]
  ])("keeps the browser's own menu on %s", async (_name, make) => {
    const { root, dispose } = await shell("#/tasks/list");
    const host = document.createElement("div");
    host.dataset.ref = "task:a";
    const el = make();
    host.append(el);
    root.append(host);
    expect(rightClick(el).defaultPrevented).toBe(false);
    dispose();
  });
});

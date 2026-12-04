// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { PageTree } from "../src/screens/page_tree";

const nav = { page() {}, newPage() {} };
const pages = [
  { id: "f1", title: "Work", kind: "folder", body: "", tags: [], updated_at: "2026-11-01T00:00:00Z" },
  { id: "f2", title: "Home", kind: "folder", body: "", tags: [], updated_at: "2026-11-01T00:00:00Z" }
];

async function setup() {
  const server = fakeServer({ pages });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const mount = () => {
    const root = document.createElement("div");
    document.body.append(root);
    render(() => <PageTree store={store} nav={nav} />, root);
    const row = (title: string) => [...root.querySelectorAll<HTMLElement>(".tree-row.folder")].find((r) => r.textContent?.includes(title))!;
    return { root, row };
  };
  return { store, mount };
}

describe("page tree", () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.replaceChildren();
  });

  it("keeps the folders opened in each of two trees across a reload", async () => {
    const { mount } = await setup();
    const sidebar = mount();
    const screen = mount();
    sidebar.row("Work").click();
    screen.row("Home").click();

    const reloaded = mount();
    expect(reloaded.row("Work").getAttribute("aria-expanded")).toBe("true");
    expect(reloaded.row("Home").getAttribute("aria-expanded")).toBe("true");
  });

  it("stops a rename at the server's 200-character title limit", async () => {
    const { mount } = await setup();
    const tree = mount();
    tree.row("Work").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    const input = tree.root.querySelector<HTMLInputElement>("input.rename")!;
    expect(input.maxLength).toBe(200);
  });
});

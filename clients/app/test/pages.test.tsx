// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { pageScreen } from "../src/screens/pages";
import type { Nav } from "../src/screens/shell";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = <T extends HTMLElement = HTMLInputElement>(root: Element, selector: string) => root.querySelector<T>(selector)!;
const type = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const nav = { page: vi.fn(), newPage: vi.fn(), replace: vi.fn() } as unknown as Nav;

async function open(pages: Record<string, unknown>[], id: string | null, title?: string) {
  const server = fakeServer({ pages });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const screen = pageScreen(store, nav, id, title);
  document.body.append(screen.el);
  await wait(20);
  return { server, store, screen, el: screen.el };
}

describe("page", () => {
  it("writes tags, category and date into the frontmatter and reads them back from typed frontmatter", async () => {
    const { server, screen, el } = await open([{ id: "p1", title: "Trip", body: "# Trip\n", updated_at: "2026-11-01T10:00:00Z" }], "p1");
    screen.shortcut!(new KeyboardEvent("keydown", { key: "e", ctrlKey: true }));
    type(q(el, "#page-tags"), "travel, #2026,");
    type(q(el, "#page-category"), "Planning");
    type(q(el, "#page-date"), "2026-11-20");
    expect(q<HTMLTextAreaElement>(el, "textarea.body").value).toBe("---\ntags: [travel, 2026]\ncategory: Planning\ndate: 2026-11-20\n---\n# Trip\n");

    type(q<HTMLTextAreaElement>(el, "textarea.body"), "---\ntags: [food]\n---\n# Trip\n");
    expect([...el.querySelectorAll("#page-tags-field .chip > span")].map((c) => c.textContent)).toEqual(["food"]);
    expect(q(el, "#page-category").value).toBe("");

    screen.dispose!();
    await wait(20);
    const patch = server.state.requests.find((r: { method: string; path: string }) => r.method === "PATCH" && r.path === "/pages/p1")! as { body: { body: string } };
    expect(patch.body.body).toBe("---\ntags: [food]\n---\n# Trip\n");
  });

  it("renders links and backlinks in read mode and opens a missing page as new", async () => {
    const pages = [
      { id: "p1", title: "Trip", body: "# Plan\n\nSee [[Packing]] and [[Nowhere]]\n\n## Days", links: ["Packing", "Nowhere"], updated_at: "2026-11-01T00:00:00Z" },
      { id: "p2", title: "Packing", body: "Back to [[Trip]]", links: ["Trip"], updated_at: "2026-11-01T00:00:00Z" }
    ];
    const { el } = await open(pages, "p1");
    expect([...el.querySelectorAll(".outline a")].map((a) => a.textContent)).toEqual(["Plan", "Days"]);
    expect([...el.querySelectorAll(".backlinks a")].map((a) => a.textContent)).toEqual(["Packing"]);
    q<HTMLAnchorElement>(el, 'a.wikilink[data-wiki="Packing"]').click();
    expect(nav.page).toHaveBeenCalledWith("p2");
    q<HTMLAnchorElement>(el, 'a.wikilink.missing[data-wiki="Nowhere"]').click();
    expect(nav.newPage).toHaveBeenCalledWith("Nowhere");
  });

  it("creates a new page once and moves the route to it", async () => {
    const { server, store, el } = await open([], null, "Notes");
    expect(q(el, ".title-input").value).toBe("Notes");
    type(q<HTMLTextAreaElement>(el, "textarea.body"), "first");
    await wait(900);
    type(q<HTMLTextAreaElement>(el, "textarea.body"), "first and second");
    await wait(900);
    const posts = server.state.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/pages");
    expect(posts).toHaveLength(1);
    const route = (nav.replace as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    expect(route).toMatch(/^page\/local-/);
    const id = store.serverId(route.slice("page/".length));
    expect([...store.pages.keys()]).toEqual([id]);
    expect(store.pages.get(id)?.body).toBe("first and second");
  });
});

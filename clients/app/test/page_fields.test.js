// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { Store } from "../src/store.js";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { pageScreen } from "../src/screens/pages.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const type = (input, value) => {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("page fields", () => {
  it("writes tags, category and date into the frontmatter and reads them back from typed frontmatter", async () => {
    const server = fakeServer({ pages: [{ id: "p1", title: "Trip", body: "# Trip\n", updated_at: "2026-11-01T10:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { page() {}, newPage() {}, replace() {} };
    const screen = pageScreen(store, nav, "p1");
    await wait(20);
    screen.shortcut(new KeyboardEvent("keydown", { key: "e", ctrlKey: true }));
    const el = screen.el;
    type(el.querySelector("#page-tags"), "travel, #2026");
    type(el.querySelector("#page-category"), "Planning");
    type(el.querySelector("#page-date"), "2026-11-20");
    expect(el.querySelector("textarea.body").value).toBe("---\ntags: [travel, 2026]\ncategory: Planning\ndate: 2026-11-20\n---\n# Trip\n");

    type(el.querySelector("textarea.body"), "---\ntags: [food]\n---\n# Trip\n");
    expect(el.querySelector("#page-tags").value).toBe("food");
    expect(el.querySelector("#page-category").value).toBe("");

    screen.dispose();
    await wait(20);
    const patch = server.state.requests.find((r) => r.method === "PATCH" && r.path === "/pages/p1");
    expect(patch.body.body).toBe("---\ntags: [food]\n---\n# Trip\n");
  });
});

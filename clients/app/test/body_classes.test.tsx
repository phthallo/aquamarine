// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { Shell } from "../src/screens/shell";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The capture button hides on these classes (app.css); jsdom has no layout,
// so the classes stand for what the phone shows.
describe("the classes the shell keeps on <body>", () => {
  it("holds capture-hidden while Today's tray or Settings is shown and typing while a text field has focus", async () => {
    const server = fakeServer({ tasks: [{ id: "a", title: "Plan", status: "inbox", position: 1, tags: [] }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    location.hash = "#/today";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    const has = (name: string) => document.body.classList.contains(name);
    try {
      await wait(50);
      expect(root.querySelector(".today-tray")).not.toBeNull();
      expect(has("capture-hidden")).toBe(true);

      location.hash = "#/tasks/list";
      await wait(50);
      expect(root.querySelector(".today-tray")).toBeNull();
      expect(has("capture-hidden")).toBe(false);

      location.hash = "#/settings";
      await wait(300);
      expect(has("capture-hidden")).toBe(true);
      location.hash = "#/tasks/list";
      await wait(50);
      expect(has("capture-hidden")).toBe(false);

      const field = document.createElement("input");
      const box = document.createElement("input");
      box.type = "checkbox";
      root.append(field, box);
      field.focus();
      expect(has("typing")).toBe(true);
      box.focus();
      await wait(0);
      expect(has("typing")).toBe(false);
      field.focus();
      field.blur();
      await wait(0);
      expect(has("typing")).toBe(false);
    } finally {
      dispose();
      root.remove();
    }
    expect([...document.body.classList]).toEqual([]);
  });
});

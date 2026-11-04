// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { TagsField, CategoryField } from "../src/screens/shared_fields";

async function mount(node: (store: Store, value: () => string, set: (v: string) => void) => any) {
  const server = fakeServer({ tasks: [{ id: "t1", title: "Pay rent", tags: ["home", "money"], category: "Admin" }] });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const [value, set] = createSignal("");
  const el = document.createElement("div");
  document.body.append(el);
  const dispose = render(() => node(store, value, set), el);
  return { el, value, dispose };
}

const input = (el: Element, id: string) => el.querySelector<HTMLInputElement>(id)!;
const type = (node: HTMLInputElement, text: string) => { node.value = text; node.dispatchEvent(new Event("input", { bubbles: true })); };
const key = (node: HTMLInputElement, k: string) => node.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
const chips = (el: Element) => [...el.querySelectorAll(".chip > span")].map((c) => c.textContent);
const options = (el: Element) => [...el.querySelectorAll("li")].map((li) => li.textContent);

describe("tags field", () => {
  it("offers known tags, adds the typed one, and removes the last chip with Backspace", async () => {
    const { el, value, dispose } = await mount((store, value, set) => <TagsField store={store} prefix="t" value={value()} onInput={set} />);
    const field = input(el, "#t-tags");
    field.dispatchEvent(new Event("focus"));
    expect(options(el)).toEqual(["home", "money"]);

    type(field, "mo");
    expect(options(el)).toEqual(["money", "Add “mo”"]);
    key(field, "Enter");
    expect(value()).toBe("money");
    expect(chips(el)).toEqual(["money"]);

    type(field, "garden");
    key(field, "Enter");
    expect(value()).toBe("money, garden");

    type(field, "");
    key(field, "Backspace");
    expect(value()).toBe("money");

    el.querySelector<HTMLButtonElement>(".chip button")!.click();
    expect(value()).toBe("");
    dispose();
  });
});

describe("category field", () => {
  it("edits the value as typed and fills it from a suggestion", async () => {
    const { el, value, dispose } = await mount((store, value, set) => <CategoryField store={store} prefix="t" value={value()} onInput={set} />);
    const field = input(el, "#t-category");
    type(field, "ad");
    expect(value()).toBe("ad");
    expect(options(el)).toEqual(["Admin", "Add “ad”"]);
    el.querySelector<HTMLLIElement>("li")!.click();
    expect(value()).toBe("Admin");
    expect(field.value).toBe("Admin");
    dispose();
  });
});

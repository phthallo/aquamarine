// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { TagsField, CategoryField } from "../src/screens/shared_fields";
import { RecordLinksField } from "../src/screens/record_links_field";

async function mount<T = string>(node: (store: Store, value: () => T, set: (v: T) => void) => any, initial: T = "" as T) {
  const server = fakeServer({ tasks: [{ id: "t1", title: "Pay rent", tags: ["home", "money"], category: "Admin" }, { id: "t2", title: "Water plants" }] });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const [value, set] = createSignal<T>(initial);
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

describe("record links field", () => {
  it("searches records, links the highlighted one with Enter, and opens or removes chips", async () => {
    const opened: string[] = [];
    const { el, value, dispose } = await mount<string[]>(
      (store, value, set) => <RecordLinksField store={store} id="r" value={value()} onChange={set} onOpen={(ref) => opened.push(ref)} />,
      ["aquamarine/task-t1"]
    );
    const labels = () => [...el.querySelectorAll(".chip-open")].map((c) => c.textContent);
    expect(labels()).toEqual(["Loading"]);
    await vi.waitFor(() => expect(labels()).toEqual(["Pay rent"]));

    const field = input(el, "#r");
    field.dispatchEvent(new Event("focus"));
    type(field, "wat");
    await vi.waitFor(() => expect(options(el)).toEqual(["Water plants"]));
    // Screen readers follow the highlighted option through these ids.
    expect(field.getAttribute("aria-controls")).toBe(el.querySelector("[role=listbox]")!.id);
    expect(field.getAttribute("aria-activedescendant")).toBe(el.querySelector("li[aria-selected=true]")!.id);

    key(field, "Enter");
    expect(value()).toEqual(["aquamarine/task-t1", "aquamarine/task-t2"]);
    expect(labels()).toEqual(["Pay rent", "Water plants"]);
    expect(field.value).toBe("");

    el.querySelector<HTMLButtonElement>(".chip-open")!.click();
    expect(opened).toEqual(["aquamarine/task-t1"]);

    key(field, "Backspace");
    expect(value()).toEqual(["aquamarine/task-t1"]);
    dispose();
  });
});

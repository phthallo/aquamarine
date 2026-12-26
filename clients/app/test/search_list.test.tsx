// @vitest-environment jsdom
import { it, expect, afterEach } from "vitest";
import { createSignal } from "solid-js";
import { render, cleanup } from "@solidjs/testing-library";
import { SearchList } from "../src/ui/search-list";

afterEach(cleanup);

it("starts without the last search when its popover opens again before it has closed", () => {
  const [open, setOpen] = createSignal(true);
  const options = [{ value: "a", label: "Lima" }, { value: "b", label: "Sydney" }];
  const view = render(() => <SearchList open={open()} label="Zones" placeholder="" empty="None" options={options} value="b" onChoose={() => {}} />);
  const search = view.container.querySelector("input")!;
  const rows = () => [...view.container.querySelectorAll("[role=option]")];
  search.value = "lima";
  search.dispatchEvent(new InputEvent("input", { bubbles: true }));
  expect(rows().map((o) => o.textContent)).toEqual(["Lima"]);
  setOpen(false);
  setOpen(true);
  expect(search.value).toBe("");
  expect(rows().map((o) => o.classList.contains("active"))).toEqual([false, true]);
});

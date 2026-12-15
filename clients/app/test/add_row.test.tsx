// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, fireEvent } from "@solidjs/testing-library";
import { AddRow } from "../src/ui/add-row";

const tick = () => new Promise((r) => setTimeout(r, 0));

// A list with the add row at its end, as every Settings list has.
function list(onAdd: (value: string, form: HTMLFormElement) => string | void | Promise<string | void>) {
  const { container } = render(() => (
    <div class="group">
      <div class="row">One</div>
      <div class="row">Two</div>
      <AddRow label="Add a thing" onAdd={onAdd} details={(v) => <input name="extra" aria-label="Extra" value={v().toUpperCase()} />} />
    </div>
  ));
  const field = container.querySelector<HTMLInputElement>('[aria-label="Add a thing"]')!;
  const form = field.form!;
  return { container, field, form };
}

describe("AddRow", () => {
  // Nothing is put above the add row or between its parts when it opens
  // its details or shows an error: the error line is there from the start.
  it("adds nothing before the row or its field when its details open or an error shows", async () => {
    const { container, field, form } = list(() => "That name is taken.");
    const before = [...container.querySelectorAll(".group > *")];
    const errorLine = form.querySelector("[role=alert]")!;
    expect(errorLine.textContent).toBe("");
    const fieldIndex = () => [...form.querySelectorAll("*")].indexOf(field);
    const at = fieldIndex();

    fireEvent.input(field, { target: { value: "thing" } });
    expect(form.querySelector<HTMLInputElement>('[aria-label="Extra"]')!.value).toBe("THING");
    fireEvent.submit(form);
    await tick();

    expect([...container.querySelectorAll(".group > *")]).toEqual(before);
    expect(fieldIndex()).toBe(at);
    expect(form.querySelector("[role=alert]")).toBe(errorLine);
    expect(errorLine.textContent).toBe("That name is taken.");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")).toBe(errorLine.id);

    fireEvent.input(field, { target: { value: "thing 2" } });
    expect(errorLine.textContent).toBe("");
  });

  it("sends the field and its details on Enter, then empties the field and keeps focus", async () => {
    const added: [string, string][] = [];
    const { field, form } = list((value, f) => { added.push([value, String(new FormData(f).get("extra"))]); });
    field.focus();
    fireEvent.input(field, { target: { value: "  thing  " } });
    fireEvent.submit(form);
    await tick();
    expect(added).toEqual([["thing", "THING"]]);
    expect(field.value).toBe("");
    expect(document.activeElement).toBe(field);
    expect(form.querySelector('[aria-label="Extra"]')).toBeNull();
  });

  it("sends nothing while the field is empty", async () => {
    const added: string[] = [];
    const { field, form } = list((value) => { added.push(value); });
    expect(form.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled).toBe(true);
    fireEvent.input(field, { target: { value: "   " } });
    fireEvent.submit(form);
    await tick();
    expect(added).toEqual([]);
  });
});

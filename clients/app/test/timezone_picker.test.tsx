// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { TimezonePicker } from "../src/screens/timezone_picker";

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const names = () => [...document.querySelectorAll(".tz-list li .name")].map((n) => n.textContent);

afterEach(cleanup);

describe("timezone picker", () => {
  it("narrows the list by city words or offset, and Enter picks the highlighted zone", async () => {
    const [zone, setZone] = createSignal("UTC");
    const { getByRole } = render(() => <TimezonePicker label="Timezone" value={zone()} onChange={setZone} />);
    fireEvent.click(getByRole("button", { name: "Timezone" }));
    await wait();
    const search = document.querySelector<HTMLInputElement>(".tz-search")!;

    fireEvent.input(search, { target: { value: "new york" } });
    expect(names()).toEqual(["America/New York"]);

    fireEvent.input(search, { target: { value: "kolkata gmt+5:30" } });
    expect(names()).toHaveLength(1);
    expect(names()[0]).toMatch(/^Asia\/(Kolkata|Calcutta)$/);

    fireEvent.input(search, { target: { value: "zzz" } });
    expect(document.querySelector(".tz-empty")).not.toBeNull();

    fireEvent.input(search, { target: { value: "tokyo" } });
    fireEvent.keyDown(search, { key: "Enter" });
    await wait();
    expect(zone()).toBe("Asia/Tokyo");
    expect(getByRole("button", { name: "Timezone" }).getAttribute("aria-expanded")).toBe("false");
  });
});

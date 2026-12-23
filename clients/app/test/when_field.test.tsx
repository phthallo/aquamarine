import { describe, expect, it } from "vitest";
import { createSignal } from "solid-js";
import { render } from "@solidjs/testing-library";
import { DateButton, WhenRange, parseClock } from "../src/screens/when_field";

describe("DateButton", () => {
  function mount(optional: boolean) {
    const [day, setDay] = createSignal("2026-12-24");
    // The date that the dialog around the field finds at each key press.
    const seen: string[] = [];
    const view = render(() => (
      <div onKeyDown={() => seen.push(day())}>
        <DateButton id="due" label="Due date" value={day()} onPick={setDay} {...(optional ? { onClear: () => setDay("") } : {})} />
      </div>
    ));
    const input = view.container.querySelector<HTMLInputElement>("#due")!;
    let partly = false;
    Object.defineProperty(input, "validity", { get: () => ({ badInput: partly }) });
    return {
      day, seen, input,
      type: (value: string) => { partly = !value; input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); },
      // Browsers send no input event for the deletions after the first.
      deleteRest: () => { partly = false; },
      leave: () => input.dispatchEvent(new FocusEvent("blur")),
      press: (key: string) => input.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: key === "Enter", bubbles: true }))
    };
  }

  it.each([["half typed", ""], ["typed with a year of one digit", "0002-12-24"], ["typed with the year 20", "0020-12-24"]])("keeps the date when a new one is left %s", (_name, value) => {
    const field = mount(true);
    field.type(value);
    expect(field.day()).toBe("2026-12-24");
    field.leave();
    expect([field.day(), field.input.value]).toEqual(["2026-12-24", "2026-12-24"]);
  });

  it("reads a year of two digits as one of this century when the field is left", () => {
    const field = mount(true);
    field.type("0027-02-05");
    expect(field.day()).toBe("2026-12-24");
    field.leave();
    expect([field.day(), field.input.value]).toEqual(["2027-02-05", "2027-02-05"]);
  });

  it("clears an optional date deleted with the keyboard, before Enter saves, before Escape closes, or on leaving", () => {
    for (const key of ["Enter", "Escape"]) {
      const field = mount(true);
      field.type("");
      field.deleteRest();
      field.press(key);
      expect(field.seen).toEqual([""]);
    }
    const leaving = mount(true);
    leaving.type("");
    leaving.deleteRest();
    leaving.leave();
    expect(leaving.day()).toBe("");
  });

  it("puts a required date back when it is deleted with the keyboard", () => {
    const field = mount(false);
    field.type("");
    field.deleteRest();
    field.leave();
    expect([field.day(), field.input.value]).toEqual(["2026-12-24", "2026-12-24"]);
  });
});

describe("parseClock", () => {
  it.each([
    ["9", "09:00"], ["945", "09:45"], ["9:45", "09:45"], ["9.45am", "09:45"], ["9:45 AM", "09:45"],
    ["5pm", "17:00"], ["5 p.m.", "17:00"], ["12am", "00:00"], ["12pm", "12:00"], ["1730", "17:30"], ["17:45", "17:45"], [" 0:05 ", "00:05"]
  ])("reads %s as %s", (text, time) => expect(parseClock(text)).toBe(time));

  it.each(["", "25", "9:60", "13pm", "0am", "noon", "9:4", "9-45"])("does not read %j as a time", (text) => expect(parseClock(text)).toBeNull());
});

describe("WhenRange", () => {
  function mount(start: string, end: string, options: { allDay?: boolean; timeFormat?: string } = {}) {
    const [starts, setStarts] = createSignal(start);
    const [ends, setEnds] = createSignal(end);
    const view = render(() => <WhenRange starts={starts()} ends={ends()} allDay={!!options.allDay} timeFormat={options.timeFormat} onStarts={setStarts} onEnds={setEnds} />);
    const field = (id: string) => view.container.querySelector<HTMLInputElement>(`#${id}`);
    const type = (id: string, value: string) => {
      const input = field(id)!;
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    return { starts, ends, field, type };
  }

  it("shows the times in the workspace's clock and no end date for an event within one day", () => {
    const w = mount("2026-12-10T09:45", "2026-12-10T17:45", { timeFormat: "12h" });
    expect(w.field("event-start-time")!.value).toBe("9:45 am");
    expect(w.field("event-end-time")!.value).toBe("5:45 pm");
    expect(w.field("event-end-date")).toBeNull();
  });

  it("keeps the event's length when the start date or time moves", () => {
    const w = mount("2026-12-10T09:45", "2026-12-10T10:30");
    w.type("event-start-time", "2pm");
    expect([w.starts(), w.ends()]).toEqual(["2026-12-10T14:00", "2026-12-10T14:45"]);
    w.type("event-start-date", "2026-12-12");
    expect([w.starts(), w.ends()]).toEqual(["2026-12-12T14:00", "2026-12-12T14:45"]);
  });

  it("puts an end time at or before the start on the next day and shows the end date", () => {
    const w = mount("2026-12-10T22:00", "2026-12-10T23:00");
    w.type("event-end-time", "1:30");
    expect(w.ends()).toBe("2026-12-11T01:30");
    expect(w.field("event-end-date")!.value).toBe("2026-12-11");
    w.field("event-end-time")!.dispatchEvent(new FocusEvent("focus"));
    w.type("event-end-time", "23:30");
    expect(w.ends()).toBe("2026-12-11T23:30");
  });

  it("keeps the end on the start's day while a later time is typed a character at a time", () => {
    const w = mount("2026-12-10T09:45", "2026-12-10T10:30");
    for (const typed of ["1", "17", "17:4", "17:45"]) w.type("event-end-time", typed);
    expect(w.ends()).toBe("2026-12-10T17:45");
  });

  it.each([
    ["5", "12h", "2026-12-10T17:00"], ["545", "12h", "2026-12-10T17:45"], ["11", "12h", "2026-12-10T11:00"], ["12", "12h", "2026-12-10T12:00"],
    ["5am", "12h", "2026-12-11T05:00"], ["9", "12h", "2026-12-10T21:00"], ["5", "24h", "2026-12-11T05:00"]
  ])("reads the end time %s on a %s clock after a 9:45 start as %s", (typed, timeFormat, end) => {
    const w = mount("2026-12-10T09:45", "2026-12-10T10:30", { timeFormat });
    w.type("event-end-time", typed);
    expect(w.ends()).toBe(end);
  });

  it("leaves the times alone while what is typed is not a time", () => {
    const w = mount("2026-12-10T09:45", "2026-12-10T10:30");
    w.type("event-start-time", "9:4");
    expect(w.starts()).toBe("2026-12-10T09:45");
  });

  it("shows two dates and no times for an all-day event", () => {
    const w = mount("2026-12-10T00:00", "2026-12-11T00:00", { allDay: true });
    expect(w.field("event-start-time")).toBeNull();
    expect(w.field("event-end-date")!.value).toBe("2026-12-11");
  });
});

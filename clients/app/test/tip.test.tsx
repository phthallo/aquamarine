// @vitest-environment jsdom
import { describe, it, expect, vi, onTestFinished } from "vitest";
import { render } from "solid-js/web";
import { tip } from "../src/ui/tip";
import { Dialog, DialogContent, DialogTitle } from "../src/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../src/ui/dropdown-menu";

function mount(words = "6 waiting from 3 agents") {
  const root = document.body.appendChild(document.createElement("div"));
  let button!: HTMLButtonElement;
  const dispose = render(() => <button type="button" aria-label={`Today, ${words}`} ref={(el) => { button = el; tip(el, () => words); }}>Today</button>, root);
  onTestFinished(() => { dispose(); root.remove(); });
  return button;
}

function pointer(el: Element, type: string, pointerType: string) {
  const e = new Event(type);
  Object.defineProperty(e, "pointerType", { value: pointerType });
  el.dispatchEvent(e);
}

const shown = () => document.querySelector(".tip")?.textContent;

describe("tip", () => {
  it("shows the words after a mouse rests on the control, stays while the mouse moves onto them, and hides when it leaves both", () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const button = mount();
    pointer(button, "pointerenter", "mouse");
    expect(shown()).toBeUndefined();
    vi.advanceTimersByTime(300);
    expect(shown()).toBe("6 waiting from 3 agents");
    expect(document.querySelector(".tip")!.getAttribute("aria-hidden")).toBe("true");
    pointer(button, "pointerleave", "mouse");
    pointer(document.querySelector(".tip")!, "pointerenter", "mouse");
    vi.advanceTimersByTime(1000);
    expect(shown()).toBe("6 waiting from 3 agents");
    pointer(document.querySelector(".tip")!, "pointerleave", "mouse");
    vi.advanceTimersByTime(150);
    expect(shown()).toBeUndefined();
  });

  it("shows the next control's words at once when the mouse moves along a column of icons, and waits again after a pause", () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const today = mount("Today");
    const calendar = mount("Calendar");
    pointer(today, "pointerenter", "mouse");
    vi.advanceTimersByTime(300);
    expect(shown()).toBe("Today");
    pointer(today, "pointerleave", "mouse");
    pointer(calendar, "pointerenter", "mouse");
    expect(shown()).toBe("Calendar");
    pointer(calendar, "pointerleave", "mouse");
    vi.advanceTimersByTime(1000);
    expect(shown()).toBeUndefined();
    pointer(today, "pointerenter", "mouse");
    expect(shown()).toBeUndefined();
    vi.advanceTimersByTime(300);
    expect(shown()).toBe("Today");
  });

  it("shows nothing for a touch", () => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const button = mount();
    pointer(button, "pointerenter", "touch");
    vi.advanceTimersByTime(1000);
    expect(shown()).toBeUndefined();
  });

  it("shows the words on keyboard focus, and Escape hides them", () => {
    const button = mount();
    button.focus();
    expect(shown()).toBe("6 waiting from 3 agents");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(shown()).toBeUndefined();
  });

  const hinted = (el: HTMLElement) => tip(el, () => "Opens the note");
  it.each([
    ["dialog", (change: (open: boolean) => void) => <Dialog defaultOpen onOpenChange={change}><DialogContent><DialogTitle>Edit</DialogTitle><button type="button" ref={hinted}>Note</button></DialogContent></Dialog>],
    ["menu", (change: (open: boolean) => void) => <DropdownMenu defaultOpen onOpenChange={change}><DropdownMenuTrigger>More</DropdownMenuTrigger><DropdownMenuContent><DropdownMenuItem ref={hinted}>Note</DropdownMenuItem></DropdownMenuContent></DropdownMenu>]
  ])("leaves the %s around it open on the Escape that hides it, and the next one closes it", async (role, layer) => {
    const changed = vi.fn();
    const root = document.body.appendChild(document.createElement("div"));
    const dispose = render(() => layer(changed), root);
    onTestFinished(() => { dispose(); root.remove(); });
    await vi.waitFor(() => expect(document.querySelector(`[role=${role}]`)).not.toBeNull());
    const control = [...document.querySelectorAll<HTMLElement>(`[role=${role}] button, [role=${role}] [role=menuitem]`)].find((el) => el.textContent === "Note")!;
    const escape = () => control.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    pointer(control, "pointerenter", "mouse");
    await vi.waitFor(() => expect(shown()).toBe("Opens the note"));
    escape();
    expect([shown(), changed.mock.calls]).toEqual([undefined, []]);
    escape();
    expect(changed.mock.calls).toEqual([[false]]);
  });
});

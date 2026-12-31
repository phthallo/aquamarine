import { afterEach, describe, expect, it, vi } from "vitest";
import { focusScreen, watchFocus } from "../src/focus_return";
import { keepFocus } from "../src/keep_focus";
import { screen } from "./screen_media";

// Each test's page redraws a heading when it changes; REDRAWS stops a page
// that would otherwise go on for ever, so a loop fails the test, not the run.
const REDRAWS = 50;
// Two tasks: the watcher can wait for the task after the change.
const settle = async () => {
  for (let i = 0; i < 2; i++) await new Promise((r) => setTimeout(r, 0));
};

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function heading(text: string) {
  const h1 = document.createElement("h1");
  h1.textContent = text;
  return h1;
}

describe("focus in an AI answer", () => {
  function answer(pointer: "fine" | "coarse" = "fine") {
    screen(1440, 900, pointer);
    const main = document.createElement("main");
    main.innerHTML = `<h1>Today</h1><section tabindex="-1"><button>Accept</button><input type="date"><textarea></textarea></section><textarea class="title"></textarea><div role="menu"><button>Copy</button></div>`;
    document.body.append(main);
    const box = main.querySelector("section")!;
    const reply = box.querySelector("textarea")!;
    stop = watchFocus();
    keepFocus(box, () => reply.focus());
    return { box, reply, accept: box.querySelector("button")!, date: box.querySelector("input")!, title: main.querySelector<HTMLElement>(".title")!, menu: main.querySelector<HTMLElement>("[role=menu]")! };
  }

  it("goes to its field, not the screen's heading, when the button that had it goes", async () => {
    const { accept, reply } = answer();
    accept.focus();
    accept.remove();
    await settle();
    expect(document.activeElement).toBe(reply);
  });

  it("goes to its field when the button that had it is disabled", async () => {
    const { accept, reply } = answer();
    accept.focus();
    accept.disabled = true;
    await settle();
    expect(document.activeElement).toBe(reply);
  });

  it("goes to the answer itself on touch, so no keyboard opens", async () => {
    const { accept, box } = answer("coarse");
    accept.focus();
    accept.remove();
    await settle();
    expect(document.activeElement).toBe(box);
  });

  it.each(["pressed", "tabbed to"])("stays on what was %s when the field left for it goes", async (how) => {
    const { date, title } = answer();
    date.addEventListener("blur", () => date.remove());
    date.focus();
    if (how === "pressed") title.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    // A browser runs the blur, then microtasks, and only then moves focus on,
    // unless one of those moved it already.
    date.blur();
    await Promise.resolve();
    if (document.activeElement === document.body) title.focus();
    await settle();
    expect(document.activeElement).toBe(title);
  });

  it("goes to its field when a date is chosen with the mouse in the field that has focus", async () => {
    const { date, reply } = answer();
    date.focus();
    date.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    date.remove();
    await settle();
    expect(document.activeElement).toBe(reply);
  });

  it("stays on a listed record when more of the answer arrives and draws the list again", async () => {
    const { box, reply } = answer();
    const list = document.createElement("div");
    const draw = (...ids: string[]) => { list.innerHTML = ids.map((id) => `<button data-ref="task:${id}">${id}</button>`).join(""); };
    box.prepend(list);
    draw("a", "b");
    list.querySelector<HTMLElement>("[data-ref='task:b']")!.focus();
    draw("a", "b", "c");
    await settle();
    expect(document.activeElement).toBe(list.querySelector("[data-ref='task:b']"));
    draw("a", "c");
    await settle();
    expect(document.activeElement).toBe(reply);
  });

  it("goes back to the button a menu was opened from while that button is still there", async () => {
    const { accept, menu } = answer();
    accept.focus();
    menu.querySelector("button")!.focus();
    menu.querySelector("button")!.blur();
    menu.remove();
    await settle();
    expect(document.activeElement).toBe(accept);
  });

  it("stays on the page when the person pressed it before the button went", async () => {
    const { accept } = answer();
    accept.focus();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    accept.blur();
    accept.remove();
    await settle();
    expect(document.activeElement).toBe(document.body);
  });
});

describe("focus after a row leaves a list", () => {
  // Rows as the calendar draws them: an event is one button, a task has its circle first.
  it("goes to the title of the task beside it, not to the circle that finishes it", async () => {
    const main = document.createElement("main");
    main.innerHTML = `<h1>Calendar</h1><button data-ref="event:e1">Dentist</button><div data-ref="task:t1"><button class="check-btn">Done</button><button class="open">Review slides</button></div><div data-ref="task:t2"><button class="check-btn">Done</button><button class="open">Call mum</button></div>`;
    document.body.append(main);
    stop = watchFocus();
    const leave = async (selector: string) => {
      const row = main.querySelector<HTMLElement>(selector)!;
      row.blur();
      row.closest("[data-ref]")!.remove();
      await settle();
      return document.activeElement?.textContent;
    };
    main.querySelector<HTMLElement>("[data-ref='event:e1']")!.focus();
    expect(await leave("[data-ref='event:e1']")).toBe("Review slides");
    main.querySelector<HTMLElement>("[data-ref='task:t1'] .check-btn")!.focus();
    expect(await leave("[data-ref='task:t1'] .check-btn")).toBe("Call mum");
  });
});

describe("focus on a new screen", () => {
  it("leaves a heading in a note's text to the editor, which redraws it when it is marked", async () => {
    const main = document.createElement("main");
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    editor.append(heading("Plan"));
    main.append(editor);
    document.body.append(main);
    // The editor puts back what it drew when something else changes it.
    let redraws = 0;
    new MutationObserver(() => {
      if (redraws++ < REDRAWS) editor.replaceChildren(heading("Plan"));
    }).observe(editor, { attributes: true, subtree: true });
    stop = watchFocus();

    focusScreen(main);
    await settle();
    expect(redraws).toBe(0);
    expect(editor.contains(document.activeElement)).toBe(false);
  });

  it("moves focus once per task when moving it redraws the heading", async () => {
    const main = document.createElement("main");
    const close = document.createElement("button");
    main.append(heading("Lists"), close);
    document.body.append(main);
    // A screen that draws its heading again, with a new class, just after it
    // takes focus, as an editor's own observer does. A browser drops focus to
    // the page with the element; jsdom keeps it, so the blur stands in for that.
    let redraws = 0;
    main.addEventListener("focusin", (e) => {
      if (!(e.target instanceof HTMLHeadingElement) || redraws++ >= REDRAWS) return;
      queueMicrotask(() => {
        (e.target as HTMLElement).blur();
        const next = heading("Lists");
        next.className = `drawn-${redraws}`;
        main.replaceChildren(next);
      });
    });
    stop = watchFocus();
    close.focus();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");

    // The focused control goes, so focus goes to the screen's heading.
    close.blur();
    close.remove();
    await settle();
    expect(focus.mock.calls.length).toBeLessThanOrEqual(2);
    expect(redraws).toBeLessThanOrEqual(2);
  });
});

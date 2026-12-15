// @vitest-environment jsdom
// A note's meta line names the other member who last edited it, only in a
// workspace with other members.
import { describe, it, expect } from "vitest";
import { render } from "solid-js/web";
import { NoteStatus, editedByOther } from "../src/screens/pages";
import type { Store } from "../src/store";
import type { Page } from "../src/types";

const me = (others: { user_id: string; name: string }[] | undefined) =>
  ({ me: { user: { id: "u-kim", name: "Kim" }, account: { id: "a1", name: "Home", others } } }) as unknown as Store;
const page = (edited_by?: Page["edited_by"]) => ({ id: "p1", title: "Plan", tags: [], links: [], edited_by }) as Page;
const ben = { id: "u-ben", name: "Ben" };

describe("who edited a note", () => {
  it.each([
    ["another member's edit in a shared workspace", me([{ user_id: "u-ben", name: "Ben" }]), page(ben), "Ben"],
    ["the person's own edit", me([{ user_id: "u-ben", name: "Ben" }]), page({ id: "u-kim", name: "Kim" }), null],
    ["a workspace of one", me(undefined), page(ben), null],
    ["an edit with no member behind it", me([{ user_id: "u-ben", name: "Ben" }]), page(undefined), null]
  ])("names %s", (_, store, note, expected) => {
    expect(editedByOther(store, note)).toBe(expected);
  });

  it("shows the name beside the time, and says it in full to a screen reader", () => {
    const el = document.createElement("div");
    const dispose = render(() => <NoteStatus edited={new Date().toISOString()} by="Ben" state="Saved" />, el);
    expect(el.querySelector("[aria-hidden=true]")!.textContent).toMatch(/ · Ben$/);
    expect(el.querySelector(".sr-only")!.textContent).toMatch(/^Edited .* by Ben$/);
    dispose();
  });
});

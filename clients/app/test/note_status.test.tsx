// @vitest-environment jsdom
// A note's meta line names the other member who last edited it, only in a
// workspace with other members.
import { describe, it, expect } from "vitest";
import { render } from "solid-js/web";
import { NoteStatus, editedByOther } from "../src/screens/pages";
import { Store } from "../src/store";
import type { Page } from "../src/types";
import { fakeServer, memoryStorage } from "./fake_server.js";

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

  it("stops naming the member once the server no longer does, as after a workflow's edit", async () => {
    const server = fakeServer({ pages: [{ id: "p1", title: "Plan", tags: [], links: [], edited_by: ben, updated_at: "2026-11-01T10:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    expect(store.pages.get("p1")!.edited_by).toEqual(ben);
    delete (server.state.pages[0] as { edited_by?: unknown }).edited_by;
    server.state.pages[0].updated_at = "2026-11-02T10:00:00Z";
    await store.refresh();
    expect(store.pages.get("p1")!.edited_by).toBeUndefined();
  });
});

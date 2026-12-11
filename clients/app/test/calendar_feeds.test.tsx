// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen, within } from "@solidjs/testing-library";
import { Store } from "../src/store";
import type { Sealing } from "../src/sealing";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { CalendarFeeds } from "../src/screens/settings/calendar_feeds";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const FEED = { id: "f1", name: "Holidays", host: "example.com", colour: "blue", visible: true, error: null, synced_at: null, checked_at: null };

// A workspace whose calendar encryption answers `encrypts`.
async function feeds(account: string, encrypts: () => Promise<boolean>) {
  const server = fakeServer();
  const added: string[] = [];
  const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith("/calendar_feeds")) {
      if (init.method === "POST") {
        added.push(JSON.parse(String(init.body)).url);
        return new Response(JSON.stringify(FEED), { status: 201, headers: { "content-type": "application/json" } });
      }
      return new Response("[]", { headers: { "content-type": "application/json" } });
    }
    return server.fetch(input, init);
  };
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account }), { fetch });
  store.api.sealing = { encrypts, open: async (json: unknown) => json } as unknown as Sealing;
  render(() => <CalendarFeeds store={store} />);
  const add = async () => {
    fireEvent.input(await screen.findByLabelText("Add a calendar by link"), { target: { value: "https://example.com/h.ics" } });
    fireEvent.submit(screen.getByRole("button", { name: "Add" }).closest("form")!);
  };
  return { add, added };
}

describe("calendar feed encryption notice", () => {
  it("says feeds aren't encrypted when this device can't tell whether the calendar is", async () => {
    const { add, added } = await feeds("a1", () => Promise.reject(new Error("keys did not load")));
    await add();
    expect(await screen.findByText(/Feed events aren't end-to-end encrypted/)).toBeTruthy();
    expect(added).toEqual([]);
  });

  it("says it once in each encrypted workspace", async () => {
    const first = await feeds("a1", async () => true);
    await first.add();
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Add" }));
    await vi.waitFor(() => expect(first.added).toEqual(["https://example.com/h.ics"]));
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    cleanup();

    const again = await feeds("a1", async () => true);
    await again.add();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/Feed events aren't end-to-end encrypted/)).toBeNull();
    cleanup();

    const other = await feeds("a2", async () => true);
    await other.add();
    expect(await screen.findByText(/Feed events aren't end-to-end encrypted/)).toBeTruthy();
  });
});

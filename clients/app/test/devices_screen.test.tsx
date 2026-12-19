// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { Devices } from "../src/screens/settings/devices";

afterEach(cleanup);

const device = (id: string, kind: string, extra: Record<string, unknown> = {}) => ({
  id, kind, name: null, user_agent: null, ip_address: null, last_used_at: null, created_at: "2026-12-01T10:00:00Z", current: false, ...extra
});

describe("sign-in and devices", () => {
  it("names browsers by browser and system, puts this one first, and folds extension tokens apart", async () => {
    const server = fakeServer({
      devices: [
        device("b1", "browser", { user_agent: "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0", last_used_at: "2026-12-12T10:00:00Z" }),
        device("b2", "browser", { user_agent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", current: true }),
        device("b3", "browser", { user_agent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1" }),
        device("d1", "device", { name: "Laptop" }),
        device("e1", "extension", { name: "People" }),
        device("e2", "extension", { name: "Personal" })
      ]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const { container } = render(() => <Devices store={store} />);
    await vi.waitFor(() => expect(container.querySelector(".token-group")).not.toBeNull());

    const groups = [...container.querySelectorAll<HTMLElement>(".group")];
    const labels = (root: Element) => [...root.querySelectorAll(".row > div > label")].map((l) => l.textContent);
    const browsers = groups.find((g) => g.querySelector("h2")?.textContent === "Browsers")!;
    expect(labels(browsers)).toEqual(["Chrome on Linux", "Firefox on Linux", "Safari on iOS"]);
    expect(browsers.querySelector(".hint")!.textContent).toMatch(/^This device/);
    const tokens = container.querySelector<HTMLDetailsElement>(".token-group")!;
    expect(tokens.open).toBe(false);
    expect(labels(tokens)).toEqual(["People", "Personal"]);
    // The tokens the member made are listed above, without the extensions'.
    const made = [...groups[0].querySelectorAll(".row > div > label")].filter((l) => !l.closest(".token-group, .share-context")).map((l) => l.textContent);
    expect(made).toEqual(["Laptop"]);
    store.stop();
  });

  it("turns Share context on for a token, and back off when the server refuses", async () => {
    const server = fakeServer({ devices: [device("d1", "device", { name: "Laptop" })] });
    const sent: unknown[] = [];
    let refuse = false;
    const fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PATCH" && new URL(String(url)).pathname === "/api/v1/settings/devices/d1") {
        sent.push(JSON.parse(String(init.body)));
        return refuse ? new Response(JSON.stringify({ error: "no" }), { status: 403 }) : new Response(null, { status: 204 });
      }
      return server.fetch(String(url), init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const { getByLabelText } = render(() => <Devices store={store} />);
    // The row is drawn again on each change, so the switch is found afresh.
    const share = () => getByLabelText("Share context") as HTMLInputElement;
    await vi.waitFor(() => expect(share().checked).toBe(false));
    share().click();
    await vi.waitFor(() => expect(sent).toEqual([{ share_context: true }]));
    expect(share().checked).toBe(true);
    refuse = true;
    share().click();
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    await vi.waitFor(() => expect(share().checked).toBe(true));
    store.stop();
  });
});

// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { Domains } from "../src/screens/settings/domains";

describe("custom domains", () => {
  it("shows a domain the server verified in the background without Check now", async () => {
    const server = fakeServer();
    const domain = {
      id: "d1", host: "notes.example.com", status: "pending", failure: null, checked_at: null, verified_at: null,
      records: [{ type: "TXT", name: "_aquamarine.notes.example.com", value: "aquamarine-verify=x" }], publications: []
    };
    const fetch = (url: RequestInfo | URL, init: RequestInit = {}) => new URL(String(url)).pathname.endsWith("/publishing_domains")
      ? Promise.resolve(new Response(JSON.stringify([domain]), { status: 200, headers: { "Content-Type": "application/json" } }))
      : server.fetch(url, init);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Domains store={store} />, root);
    try {
      await vi.waitFor(() => expect(root.textContent).toContain("Waiting for DNS"));
      domain.status = "verified";
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.waitFor(() => expect(root.textContent).toContain("Verified"));
      expect(root.textContent).not.toContain("Check now");
    } finally {
      dispose();
      vi.useRealTimers();
      store.stop();
    }
  });
});

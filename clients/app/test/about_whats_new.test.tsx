// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { About } from "../src/screens/settings/about";
import { openExternal } from "../src/platform.js";
import { CLIENT_VERSION } from "../src/diagnostics";

vi.mock("../src/platform.js", async (original) => ({ ...(await original<object>()), inTauri: () => false, openExternal: vi.fn() }));

describe("About, What's new", () => {
  // The server's changelog gives each release's entry its tag as the id.
  it("opens the server's changelog at this client's release", async () => {
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fakeAi(fakeServer({}), []).fetch });
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <About store={store} />, el);
    const row = [...el.querySelectorAll<HTMLElement>(".row")].find((r) => r.querySelector("label")?.textContent === "What's new")!;
    row.querySelector("button")!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(openExternal).toHaveBeenCalledWith(`https://s/changelog#v${CLIENT_VERSION.version}`);
    dispose();
    el.remove();
  });
});

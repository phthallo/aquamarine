import { describe, it, expect, vi, beforeEach } from "vitest";

const reloadApp = vi.fn();
vi.mock("../src/platform", async (original) => ({ ...(await original<typeof import("../src/platform")>()), reloadApp }));

const reject = (reason: unknown) => {
  const e = new Event("unhandledrejection") as Event & { reason: unknown };
  e.reason = reason;
  window.dispatchEvent(e);
};
const shown = () => {
  const el = document.getElementById("note");
  return el && !el.hidden ? el.textContent : null;
};
const MISSING = "Failed to fetch dynamically imported module: https://s/client/assets/sweep-old.js";

// A fresh page load: new module state, the same session storage. An earlier
// page's listeners stay, but each has already handled its missing file.
async function page() {
  vi.resetModules();
  document.body.replaceChildren();
  const chunks = await import("../src/chunks");
  chunks.watchMissingChunks();
  return chunks;
}

// The server's /version naming `commit` as the web app it hands out.
const serving = (commit: string) => async () => ({ version: "0.1.0", commit, web_commit: commit, built_at: null });

describe("a lazy file missing after a deploy", () => {
  beforeEach(() => { reloadApp.mockClear(); sessionStorage.clear(); vi.useRealTimers(); });

  it("reloads once, then asks with one Reload button if the new page is missing files too", async () => {
    await page();
    reject(new TypeError("NetworkError when attempting to fetch resource."));
    expect(reloadApp).not.toHaveBeenCalled();
    reject(new TypeError(MISSING));
    expect(reloadApp).toHaveBeenCalledOnce();
    expect(shown()).toBeNull();

    await page();
    reject(new TypeError("error loading dynamically imported module: https://s/client/assets/focus-old.js"));
    expect(reloadApp).toHaveBeenCalledOnce();
    expect(shown()).toBe("Aquamarine was updated. Reload to get the latest version.Reload");
    expect(document.querySelector("#note button.primary")?.textContent).toBe("Reload");
    // Another missing file on the same page doesn't ask again.
    document.getElementById("note")!.hidden = true;
    reject(new TypeError(MISSING));
    expect(shown()).toBeNull();
  });

  it("saves what is open before reloading into a newer build, and asks instead when the server is still on this one", async () => {
    const { CLIENT_VERSION } = await import("../src/diagnostics");
    const order: string[] = [];
    reloadApp.mockImplementation(() => order.push("reload"));
    let chunks = await page();
    chunks.reloadWith({ serverVersion: serving("0000000"), save: async () => { await Promise.resolve(); order.push("saved"); }, holdsDraft: () => false });
    reject(new TypeError(MISSING));
    await vi.waitFor(() => expect(order).toEqual(["saved", "reload"]));

    sessionStorage.clear();
    order.length = 0;
    chunks = await page();
    chunks.reloadWith({ serverVersion: serving(CLIENT_VERSION.commit), save: async () => { order.push("saved"); }, holdsDraft: () => false });
    reject(new TypeError(MISSING));
    await vi.waitFor(() => expect(shown()).toBe("Part of Aquamarine didn't load. Reload to try again.Reload"));
    expect(order).toEqual([]);
    reloadApp.mockReset();
  });

  it("asks before reloading into a newer build while a write box holds something", async () => {
    const chunks = await page();
    chunks.reloadWith({ serverVersion: serving("0000000"), save: async () => {}, holdsDraft: () => true });
    reject(new TypeError(MISSING));
    await vi.waitFor(() => expect(shown()).toBe("Aquamarine was updated. Reload to get the latest version.Reload"));
    expect(reloadApp).not.toHaveBeenCalled();
  });

  it("reloads again once the window has passed, and counts Chrome's MIME type wording", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await page();
    reject(new TypeError(MISSING));
    vi.advanceTimersByTime(61_000);
    await page();
    reject(new TypeError("Failed to load module script: Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of \"application/json\"."));
    expect(reloadApp).toHaveBeenCalledTimes(2);
  });

  it("says the tab is offline instead of reloading, and reloads for a missing file once back online", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await page();
    reject(new TypeError(MISSING));
    expect(reloadApp).not.toHaveBeenCalled();
    expect(shown()).toBe("You're offline. Reload when you're back online.Reload");
    expect(document.querySelector("#note button.primary")?.textContent).toBe("Reload");

    online.mockReturnValue(true);
    reject(new TypeError(MISSING));
    expect(reloadApp).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
  });
});

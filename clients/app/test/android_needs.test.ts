// @vitest-environment jsdom
// The Needs you widget's sign-in (src/android_needs.ts).
import { afterEach, describe, expect, it } from "vitest";
import { watchNeeds } from "../src/android_needs";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";

describe("the Needs you widget's sign-in", () => {
  afterEach(() => {
    delete window.aquamarineAndroid;
    delete window.aquamarineNeeds;
  });

  // `sent`: what the activity was given, {} to erase.
  function watch({ server = "https://s", placed = true, signedOut = false } = {}) {
    const sent: object[] = [];
    const widget = { placed };
    window.aquamarineAndroid = { needsPlaced: () => widget.placed } as unknown as NonNullable<typeof window.aquamarineAndroid>;
    window.aquamarineNeeds = { postMessage: (json) => { sent.push(JSON.parse(json)); } };
    const storage = memoryStorage({ server, account: "a1", ...(signedOut ? {} : { token: "tok" }) });
    const store = new Store(storage, { fetch: fakeServer().fetch as typeof globalThis.fetch });
    watchNeeds(store);
    return { store, sent, widget };
  }

  it("is given once, and erased on a workspace switch and on sign-out", async () => {
    const { store, sent } = watch();
    store.changed();
    expect(sent).toEqual([{ server: "https://s", token: "tok", account: "a1" }]);
    await store.switchWorkspace("a2");
    expect(sent.slice(1)).toEqual([{}, { server: "https://s", token: "tok", account: "a2" }]);
    await store.signOut();
    expect(sent.at(-1)).toEqual({});
  });

  it("is given only once a widget is placed", () => {
    const { store, sent, widget } = watch({ placed: false });
    store.changed();
    expect(sent).toEqual([]);
    widget.placed = true;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(sent).toEqual([{ server: "https://s", token: "tok", account: "a1" }]);
  });

  it("is never given for a server without https", () => {
    expect(watch({ server: "http://localhost:3000" }).sent).toEqual([]);
  });

  it("is erased when the app starts signed out", () => {
    expect(watch({ signedOut: true }).sent).toEqual([{}]);
  });
});

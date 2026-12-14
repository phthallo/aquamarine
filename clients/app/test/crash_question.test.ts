import { describe, it, expect, beforeEach } from "vitest";
import { askCrashQuestion } from "../src/crash_question";
import type { Me } from "../src/types";

// The parts of the store the question reads, changed the way a workspace
// switch changes them: `me` is replaced, then a change event fires.
class FakeStore extends EventTarget {
  signedIn = true;
  hasWorkspace = true;
  diagnosticsConsent: "granted" | "declined" | null = null;
  me: Me | null = { user: { id: "u1" }, account: { id: "a1", name: "Home", onboarded: true } } as Me;
  get needsOnboarding() { return this.me?.account?.onboarded === false; }
  subscribe(fn: () => void) {
    this.addEventListener("change", fn);
    return () => this.removeEventListener("change", fn);
  }
  set(change: Partial<Pick<FakeStore, "me" | "diagnosticsConsent">>) {
    Object.assign(this, change);
    this.dispatchEvent(new Event("change"));
  }
}

const question = () => {
  const el = document.getElementById("note");
  return el && !el.hidden && el.textContent?.includes("Send crash reports") ? el.textContent : null;
};

describe("crash question", () => {
  beforeEach(() => {
    localStorage.clear();
    document.getElementById("note")?.setAttribute("hidden", "");
  });

  it("hides while a workspace switched to needs onboarding, and comes back once it is set up", () => {
    const store = new FakeStore();
    askCrashQuestion(store, "Send crash reports to the developers");
    expect(question()).not.toBeNull();

    store.set({ me: { ...store.me!, account: { id: "a2", name: "Work", onboarded: false } } });
    expect(question()).toBeNull();

    store.set({ me: { ...store.me!, account: { id: "a2", name: "Work", onboarded: true } } });
    expect(question()).not.toBeNull();
  });

  it("is not shown while onboarding is open, and goes for good once answered elsewhere", () => {
    const store = new FakeStore();
    store.me = { ...store.me!, account: { id: "a1", name: "Home", onboarded: false } };
    askCrashQuestion(store, "Send crash reports to the developers");
    expect(question()).toBeNull();

    store.set({ diagnosticsConsent: "granted" });
    store.set({ me: { ...store.me!, account: { id: "a1", name: "Home", onboarded: true } } });
    expect(question()).toBeNull();
  });
});

import { afterEach } from "vitest";

// jsdom has no user activation; tests run as if the person just pressed
// something, and a test turns it off to check a refusal.
const activation = { isActive: true };
if (typeof navigator !== "undefined") Object.defineProperty(navigator, "userActivation", { configurable: true, value: activation });

// jsdom lays nothing out, so there is no size to observe.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// A single-fork run shares one document across test files, so what one
// test appends would show up in the next one's queries.
afterEach(() => {
  activation.isActive = true;
  if (typeof document === "undefined") return;
  document.body.replaceChildren();
  document.head.replaceChildren();
  document.documentElement.removeAttribute("style");
});

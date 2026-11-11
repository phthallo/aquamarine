import { afterEach } from "vitest";

// A single-fork run shares one document across test files, so what one
// test appends would show up in the next one's queries.
afterEach(() => {
  if (typeof document === "undefined") return;
  document.body.replaceChildren();
  document.head.replaceChildren();
  document.documentElement.removeAttribute("style");
});

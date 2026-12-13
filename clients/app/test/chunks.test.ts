import { describe, it, expect } from "vitest";
import { watchMissingChunks } from "../src/chunks";

const reject = (reason: unknown) => {
  const e = new Event("unhandledrejection") as Event & { reason: unknown };
  e.reason = reason;
  window.dispatchEvent(e);
};
const shown = () => {
  const el = document.getElementById("note");
  return el && !el.hidden ? el.textContent : null;
};

describe("a lazy file missing after a deploy", () => {
  it("asks once to reload, and stays quiet for other failures", () => {
    watchMissingChunks();
    reject(new TypeError("NetworkError when attempting to fetch resource."));
    expect(shown()).toBeNull();

    reject(new TypeError("Failed to fetch dynamically imported module: https://s/client/assets/sweep-old.js"));
    expect(shown()).toBe("Aquamarine was updated. Reload to keep using it.Reload");
    // A second missing file, in Firefox's wording, doesn't ask again.
    document.getElementById("note")!.hidden = true;
    reject(new TypeError("error loading dynamically imported module: https://s/client/assets/focus-old.js"));
    expect(shown()).toBeNull();
  });
});

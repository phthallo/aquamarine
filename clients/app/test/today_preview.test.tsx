import { afterEach, expect, test } from "vitest";
import { render } from "solid-js/web";
import type { Store } from "../src/store";
import { TimelineScreen } from "../src/screens/today_timeline";
import { NOOP_NAV, PreviewStore, SAMPLE_DAY, timelineActions } from "../src/ui/today_preview";

// Reading a member PreviewStore lacks throws, so the test fails when the
// timeline starts to read more of the store than the home page gives it.
function strict<T extends object>(target: T, path: string): T {
  return new Proxy(target, {
    get(t, key) {
      if (typeof key === "string" && !(key in t)) throw new Error(`the Today preview has no ${path}.${key}`);
      const value: unknown = Reflect.get(t, key, t);
      if (key === "ai" || key === "captureChat") return strict(value as object, `${path}.${key}`);
      return typeof value === "function" ? value.bind(t) : value;
    }
  });
}

let dispose = () => {};
afterEach(() => { dispose(); document.body.replaceChildren(); });

test("the Today timeline draws the sample day from the preview's store alone", async () => {
  const store = new PreviewStore();
  const now = store.fill(SAMPLE_DAY, "2026-12-15", "UTC");
  const el = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <TimelineScreen store={strict(store, "store") as unknown as Store} nav={NOOP_NAV} at={now} actions={timelineActions} />, el);
  await new Promise((r) => setTimeout(r, 50));
  expect(el.textContent).toContain("Book train to Montreal");
  expect(el.textContent).toContain("Call with Priya");
});

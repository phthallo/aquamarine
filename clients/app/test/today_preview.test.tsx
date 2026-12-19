import { afterAll, afterEach, expect, test } from "vitest";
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

const zone = process.env.TZ;
let dispose = () => {};
afterEach(() => { dispose(); document.body.replaceChildren(); });
afterAll(() => { process.env.TZ = zone; });

// Visitors' devices are on every zone, and the timeline reads more of the
// store on some of them.
test.each(["UTC", "Australia/Sydney", "America/Los_Angeles"])("the Today timeline draws the sample day from the preview's store alone on %s", async (tz) => {
  process.env.TZ = tz;
  expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(tz);
  const store = new PreviewStore();
  const now = store.fill(SAMPLE_DAY, "2026-12-15");
  const el = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <TimelineScreen store={strict(store, "store") as unknown as Store} nav={NOOP_NAV} at={now} best={SAMPLE_DAY.best_hours} actions={timelineActions} />, el);
  await new Promise((r) => setTimeout(r, 50));
  expect(el.textContent).toContain("Book train to Montreal");
  expect(el.textContent).toContain("Call with Priya");
  // The Best hours band runs from its line to the last row before 12:00.
  const band = [...el.querySelectorAll<HTMLElement>(".tl > [data-band]")];
  expect(band[0]!.textContent).toBe("10:00Best hours · until 12:00");
  expect(band.map((r) => r.dataset.band)).toEqual(["first", ...band.slice(1, -1).map(() => "mid"), "last"]);
  expect(band.some((r) => r.textContent!.includes("Call with Priya"))).toBe(false);
  // Today's note beside the timeline has the sample entries, not only its write box.
  expect([...el.querySelectorAll(".tray-said")].map((e) => e.textContent)).toEqual(SAMPLE_DAY.journal!.map((e) => e.text));
  expect(el.querySelector(".zone-notice")).toBeNull();
});

import { afterAll, afterEach, expect, test, vi } from "vitest";
import { render } from "solid-js/web";
import type { Store } from "../src/store";
import { TimelineScreen } from "../src/screens/today_timeline";
import { setTodayTab, todayTab } from "../src/needs";
import { NOOP_NAV, PreviewStore, SAMPLE_DAY, timelineActions } from "../src/ui/today_preview";

const loaded = vi.hoisted(() => ({ needsYou: false, fail: false }));
vi.mock("../src/screens/needs_you", () => {
  if (loaded.fail) throw new Error("Failed to fetch dynamically imported module");
  loaded.needsYou = true;
  return { default: () => "The cards" };
});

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
  expect(band[0]!.textContent).toBe("10:00Best hours, until 12:00");
  expect(band.map((r) => r.dataset.band)).toEqual(["first", ...band.slice(1, -1).map(() => "mid"), "last"]);
  expect(band.some((r) => r.textContent!.includes("Call with Priya"))).toBe(false);
  // Today's note beside the timeline has the sample entries, not only its write box.
  expect([...el.querySelectorAll(".tray-said")].map((e) => e.textContent)).toEqual(SAMPLE_DAY.journal!.map((e) => e.text));
  expect(el.querySelector(".zone-notice")).toBeNull();
});

test("the home page's Today has only the note beside the timeline, and loads no Needs you even when the app was left on it", async () => {
  const style = document.head.appendChild(document.createElement("style"));
  style.textContent = ".today-timeline { display: grid; } [hidden] { display: none; }";
  setTodayTab("needs");
  const store = new PreviewStore();
  const now = store.fill(SAMPLE_DAY, "2026-12-15");
  const el = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <TimelineScreen store={strict(store, "store") as unknown as Store} nav={NOOP_NAV} at={now} actions={timelineActions} />, el);
  document.dispatchEvent(new Event("tilechange"));
  await new Promise((r) => setTimeout(r, 50));
  setTodayTab("timeline");
  style.remove();
  expect(el.querySelector("[role=tablist]")).toBeNull();
  expect(el.querySelector<HTMLElement>(".tl-needs")!.hidden).toBe(true);
  expect(el.querySelector<HTMLElement>(".tl-main")!.hidden).toBe(false);
  expect([...el.querySelectorAll(".tray-said")]).toHaveLength(SAMPLE_DAY.journal!.length);
  expect(loaded.needsYou).toBe(false);
});

test("Needs you whose file didn't load is asked for again once back online, with the timeline still there, and Escape leaves its page", async () => {
  loaded.fail = true;
  const style = document.head.appendChild(document.createElement("style"));
  style.textContent = ".today-timeline { display: grid; }";
  const store = new PreviewStore();
  store.fill(SAMPLE_DAY, "2026-12-15");
  const el = document.body.appendChild(document.createElement("div"));
  dispose = render(() => <TimelineScreen store={store as unknown as Store} nav={NOOP_NAV} actions={timelineActions} />, el);
  setTodayTab("needs");
  await new Promise((r) => setTimeout(r, 50));
  const cards = () => el.querySelector(".tl-needs-list")?.textContent ?? "";
  expect(cards()).toBe("");
  expect(el.querySelector(".tl-main .tl")).not.toBeNull();
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(todayTab()).toBe("timeline");
  style.remove();
  document.dispatchEvent(new Event("tilechange"));
  // One load at a time: vitest can give the real file to a second one.
  await new Promise((r) => setTimeout(r, 50));
  setTodayTab("needs");
  await new Promise((r) => setTimeout(r, 50));
  loaded.fail = false;
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(cards()).toBe("The cards"));
  setTodayTab("timeline");
});
